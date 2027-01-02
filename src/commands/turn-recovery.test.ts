import { describe, expect, test } from "bun:test";
import { runAgentTurn, toolCallHash, type AgentDeps, type AgentIO } from "./agent";
import { callRound, makeDeps, okReply, scriptedProvider, type Script } from "./agent.test-helpers";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage } from "../harness/provider/types";
import {
  coerceToSchema,
  ctxGuardHint,
  endsInLoop,
  historyToolArguments,
  LoopWatch,
  MAX_STALE_STEPS,
  MAX_UNFINISHED_REPLY_NUDGES,
  nearestToolName,
  normalizeToolArguments,
  readToolArguments,
  RepeatLedger,
  resultFingerprint,
  STALE_STEPS_PER_NUDGE,
  isWaitingCommand,
  StaleSteps,
  unfinishedReply,
  unknownToolMessage,
  withoutLoop,
} from "./turn-recovery";

const J = JSON.stringify;

// --- pure helpers -----------------------------------------------------------

describe("tool arguments", () => {
  test.each([
    ["", {}],
    ["null", {}],
    ['{"a":1}', { a: 1 }],
    ['{"a":[1,2,],}', { a: [1, 2] }],
    ['{"a":"line one\nline two\t."}', { a: "line one\nline two\t." }],
    // A comma before a bracket INSIDE a string is content, not a slip.
    ['{"a":"x,}","b":1,}', { a: "x,}", b: 1 }],
    ['{"a":"say \\"hi\\",]",}', { a: 'say "hi",]' }],
  ])("%j is read", (raw, value) => {
    expect(readToolArguments(raw)).toMatchObject({ ok: true, value });
  });

  test.each(['{"command": "ls"', '{"command": "rm -rf build', "[1]", '"text"', "{command: ls}"])("%j stays broken: completing it would be a guess", (raw) => {
    expect(readToolArguments(raw).ok).toBe(false);
  });

  test("strings become numbers and booleans only where the schema wants them", () => {
    const schema = { properties: { line: { type: "integer" }, ratio: { type: "number" }, all: { type: "boolean" }, name: { type: "string" }, either: { type: ["string", "number"] } } };
    expect(coerceToSchema(schema, { line: "10", ratio: "0.5", all: "true", name: "10", either: "10", extra: "1" })).toEqual({
      line: 10, ratio: 0.5, all: true, name: "10", either: "10", extra: "1",
    });
    const odd = { line: "1.5", ratio: "ten", all: "yes" };
    expect(coerceToSchema(schema, odd)).toBe(odd);
  });

  test("text that needs no repair is passed on byte for byte, and ask_user is never coerced", () => {
    expect(normalizeToolArguments("read_file", '{ "path" : "a" }', {})).toBe('{ "path" : "a" }');
    expect(normalizeToolArguments("read_file", '{"path":', {})).toBe('{"path":');
    const schema = { properties: { irreversible: { type: "boolean" } } };
    expect(normalizeToolArguments("ask_user", '{"irreversible":"false"}', schema)).toBe('{"irreversible":"false"}');
  });

  test("broken arguments go into the history as valid JSON, and two different broken calls are not one signature", () => {
    expect(JSON.parse(historyToolArguments('{"a": "b'))).toEqual({ invalid_json: '{"a": "b' });
    expect(historyToolArguments('{"a":1}')).toBe('{"a":1}');
    expect(toolCallHash("sh", '{"command": "a')).not.toBe(toolCallHash("sh", '{"command": "b'));
  });
});

test("a tool name that is almost right gets a suggestion, and an unclear one does not", () => {
  const names = ["read_file", "search_code", "shell_exec", "flow_draft"];
  expect(nearestToolName("readFile", names)).toBe("read_file");
  expect(nearestToolName("serch_code", names)).toBe("search_code");
  expect(nearestToolName("deploy", names)).toBeUndefined();
  expect(nearestToolName("graph_a", ["graph_b", "graph_c"])).toBeUndefined();
  expect(unknownToolMessage("bun test\n</parameter", names)).toContain("run it with shell_exec");
  expect(unknownToolMessage("bun test", ["read_file"])).toBe("unknown tool: bun test");
});

test("the ctx-guard refusal names the tool that does the same, only when the session has it", () => {
  const refusal = "shell_exec refused by hook keryx.ctx-guard: Use instead:  keryx ctx read <file>";
  expect(ctxGuardHint(refusal, ["read_file"])).toContain("The read_file tool does the same");
  expect(ctxGuardHint(refusal, [])).not.toContain("read_file");
  expect(ctxGuardHint("some other error about keryx ctx read", ["read_file"])).toBe("some other error about keryx ctx read");
});

test("a fingerprint ignores timings and clock times, not counts or the error flag", () => {
  const f = (text: string, isError = true) => resultFingerprint(text, isError);
  expect(f("(fail) a [0.35ms]\n 3 fail\nat 2027-01-02T07:00:00Z")).toBe(f("(fail) a [12.1ms]\n 3 fail\nat 2027-01-02T08:11:09.5Z"));
  expect(f("3 fail")).not.toBe(f("2 fail"));
  expect(f("3 fail")).not.toBe(f("3 fail", false));
});

test("the ledger counts a result as new once, so results that alternate do not keep a loop alive", () => {
  const ledger = new RepeatLedger();
  expect(["a", "a", "b", "a", "b"].map((r) => ledger.recordResult("h", r))).toEqual([false, false, true, false, false]);
  expect([ledger.recordPossibleChange("e"), ledger.recordPossibleChange("e")]).toEqual([true, false]);
});

describe("unfinishedReply", () => {
  test.each([
    ["", "empty"],
    [" \n", "empty"],
    ["Now I will run the tests:", "announced"],
    ["The price is fixed. Now let me run the tests.", "announced"],
    ["Ok, I'll check cart.ts.", "announced"],
    ["Готово с ценой. Теперь запущу тесты.", "announced"],
    ['<tool_call>{"name":"edit"}</tool_call>', "call-as-text"],
    ["<function=read_file><parameter=path>a</parameter></function>", "call-as-text"],
  ] as const)("%j is %s", (text, kind) => {
    expect(unfinishedReply(text)).toBe(kind);
  });

  test.each([
    "All 5 tests pass.",
    "Done. Let me know if you want more changes.",
    "I will follow up if anything else comes up.",
    "I'll add tests once you confirm the format.",
    "Should I run the tests?",
    "Исправил три файла, тесты проходят.",
    "Сейчас все тесты проходят.",
    "Если нужно, сейчас запущу тесты.",
    "Models write `<tool_call>` tags as text.",
  ])("%j is a finished reply", (text) => {
    expect(unfinishedReply(text)).toBeUndefined();
  });
});

// --- the turn loop ----------------------------------------------------------

type Out = string | InteractiveToolResult;
function tool(name: string, out: (input: Record<string, unknown>, n: number) => Out, risk: "read" | "shell" | "write" | "delegate" = "read", inputSchema: Record<string, unknown> = { type: "object" }): InteractiveTool {
  let n = 0;
  return {
    definition: { name, description: name, inputSchema, risk },
    invoke: async (input) => {
      const r = out(input, n++);
      return typeof r === "string" ? { output: r, isError: false } : r;
    },
  };
}

async function run(scripts: Script[], tools: InteractiveTool[], extra: Partial<AgentDeps> = {}) {
  const { provider, requests } = scriptedProvider(scripts);
  const results: string[] = [];
  const system: string[] = [];
  const history: NormalizedMessage[] = [];
  const io: AgentIO = {
    write: () => {},
    onSystem: (t) => system.push(t),
    permissionMode: () => "trust",
    requestApproval: async (_n, _i, meta) => ({ approved: true, fingerprint: meta?.fingerprint ?? "" }),
    onToolResult: (name, r) => results.push(`${name}: ${r.output}`),
  };
  const result = await runAgentTurn(io, makeDeps(provider, { tools, ...extra }), history, "Fix the failing tests and run them");
  const nudges = history.filter((m) => m.provenance === "harness").map((m) => m.content);
  return { requests, results, system: system.join(""), history, result, nudges };
}

const say = (text: string): Script => [{ kind: "text_delta", text }, { kind: "model_end" }];
const same = (n: number, name = "probe"): Script[] => Array.from({ length: n }, (_, i) => callRound(`s${i}`, name, "{}"));
const refused = (results: string[]): number => results.filter((r) => r.includes("already tried")).length;

describe("the repeat guard", () => {
  const editThenTest = (n: number): Script[] =>
    Array.from({ length: n }, (_, i) => [callRound(`e${i}`, "edit", J({ n: i })), callRound(`t${i}`, "tests", J({ command: "bun test" }))]).flat();

  test("the same test command after every edit is never refused, also when the result stays the same", async () => {
    const r = await run([...editThenTest(6), okReply], [tool("edit", () => "ok", "write"), tool("tests", () => ({ output: "3 fail [1ms]", isError: true }))]);
    expect(refused(r.results)).toBe(0);
    expect(r.requests).toHaveLength(13);
    // Three failures in a row with an edit between them are not "an unavailable tool".
    expect(r.nudges.join()).not.toContain("is failing repeatedly");
  });

  test("a call whose result keeps changing is not a repeat", async () => {
    const r = await run([...same(6), okReply], [tool("probe", (_i, n) => `${6 - n} tests fail`)]);
    expect(refused(r.results)).toBe(0);
  });

  test("an edit that failed changes nothing, so the guard still stops the loop", async () => {
    const r = await run(editThenTest(6), [tool("edit", () => ({ output: "rejected", isError: true }), "write"), tool("tests", () => "3 fail")]);
    expect(refused(r.results)).toBeGreaterThan(0);
  });

  test("two edits undoing each other do not keep the guard open", async () => {
    const scripts = Array.from({ length: 12 }, (_, i) => [callRound(`e${i}`, "edit", J({ n: i % 2 })), callRound(`t${i}`, "tests", "{}")]).flat();
    const r = await run(scripts, [tool("edit", () => "ok", "write"), tool("tests", () => "3 fail")]);
    expect(refused(r.results)).toBeGreaterThan(0);
    expect(r.result.finishReason).toBe("no-progress");
  });

  test("an edit and the test in one batch: the test runs", async () => {
    const batch: Script = [
      { kind: "tool_call_start", toolCallId: "b1", toolName: "edit" },
      { kind: "tool_call_end", toolCallId: "b1", input: "{}" },
      { kind: "tool_call_start", toolCallId: "b2", toolName: "probe" },
      { kind: "tool_call_end", toolCallId: "b2", input: "{}" },
      { kind: "model_end" },
    ];
    const r = await run([...same(3), batch, okReply], [tool("edit", () => "ok", "write"), tool("probe", () => "3 fail")]);
    expect(refused(r.results)).toBe(0);
  });

  test("a repeated subagent stays capped whatever it returns", async () => {
    const r = await run([...same(4, "child"), okReply], [tool("child", (_i, n) => `answer ${n}`, "delegate")]);
    expect(refused(r.results)).toBe(1);
  });

  test("the first refused batch gets one nudge and the model can go on with its tools", async () => {
    const r = await run([...same(4), callRound("o", "other", "{}"), okReply], [tool("probe", () => "same"), tool("other", () => "fresh")]);
    expect(r.nudges.filter((n) => n.includes("Every call in your last reply was refused"))).toHaveLength(1);
    expect(r.results.at(-1)).toBe("other: fresh");
    expect(r.result.finishReason).toBeUndefined();
  });
});

describe("a reply that stops before the work does", () => {
  const edit = tool("edit", () => "ok");

  test.each([
    ["an empty reply", [{ kind: "model_end" }] as Script],
    ["reasoning only", [{ kind: "reasoning_delta", text: "Now I should run the tests." }, { kind: "model_end" }] as Script],
    ["an announced step", say("Now I will run the tests:")],
    ["a call typed as text", say('<tool_call>{"name":"edit","arguments":{}}</tool_call>')],
  ])("%s after tool work is answered with a nudge, and the turn goes on", async (_name, stop) => {
    const r = await run([callRound("a", "edit", "{}"), stop, callRound("b", "edit", J({ n: 2 })), okReply], [edit]);
    expect(r.requests).toHaveLength(4);
    expect(r.nudges).toHaveLength(1);
    expect(r.system).not.toContain("[stopped]");
  });

  test("the nudges are bounded, and then the operator is told that the task may not be finished", async () => {
    const r = await run([callRound("a", "edit", "{}"), [{ kind: "model_end" }]], [edit]);
    expect(r.requests).toHaveLength(2 + MAX_UNFINISHED_REPLY_NUDGES);
    expect(r.system).toContain("[stopped] The model's last reply was empty");
  });

  test("a reply that waits for a command still running in the background is left alone", async () => {
    const jobRegistry = {
      list: () => [{ jobId: "job-1", status: "running", phase: "background" }],
      drainUndelivered: () => [],
    } as unknown as NonNullable<AgentDeps["jobRegistry"]>;
    const r = await run([callRound("a", "edit", "{}"), [{ kind: "model_end" }]], [edit], { jobRegistry, completionDelivery: "wake" });
    expect(r.requests).toHaveLength(2);
    expect(r.nudges).toHaveLength(0);
  });

  test("a finished answer after tool work ends the turn in one request, without a nudge", async () => {
    const r = await run([callRound("a", "edit", "{}"), say("All tests pass. Let me know if you need more.")], [edit]);
    expect(r.requests).toHaveLength(2);
    expect(r.nudges).toHaveLength(0);
  });
});

describe("broken calls", () => {
  test("a cut-off call does not run, the model reads why, and the next request carries valid JSON", async () => {
    let ran = 0;
    const r = await run([callRound("a", "list", '{"dir": "src"'), okReply], [tool("list", () => { ran += 1; return "ran"; })]);
    expect(ran).toBe(0);
    expect(r.results[0]).toContain("not valid JSON");
    for (const m of r.requests[1]!.messages) for (const c of m.toolCalls ?? []) expect(() => JSON.parse(c.arguments)).not.toThrow();
  });

  test("the repaired arguments are the ones that are approved and run", async () => {
    const seen: unknown[] = [];
    const schema = { type: "object", properties: { line: { type: "integer" } }, required: ["line"] };
    await run([callRound("a", "rd", '{"line": "10",}'), okReply], [tool("rd", (input) => { seen.push(input); return "ok"; }, "read", schema)]);
    expect(seen).toEqual([{ line: 10 }]);
  });
});

// --- a reply that goes in circles -------------------------------------------

describe("endsInLoop", () => {
  const opening = Array.from({ length: 60 }, (_, i) => `Point ${i}: the value of item ${i * 7} is different.`).join("\n");
  test.each([
    ["one sentence", "I need to check the file again. ".repeat(200)],
    ["a long passage", `${"Wait, the test expects 10 percent, so the discount must be applied before tax. Let me look at the code. ".repeat(3)}But no.\n`.repeat(20)],
    ["text without sentences", "the same thing over and ".repeat(250)],
    ["two sentences that take turns irregularly", Array.from({ length: 150 }, (_, i) => (i % 3 === 0 || i % 7 === 0 ? "Let me check the cart module again." : "Maybe the price is wrong after all.")).join(" ")],
  ])("%s", (_name, loop) => {
    expect(endsInLoop(opening + loop)).toBe(true);
  });

  test.each([
    ["a list", Array.from({ length: 300 }, (_, i) => `- item ${i} has the same words as every other item`).join("\n")],
    ["a table", Array.from({ length: 200 }, (_, i) => `| ${i} | yes | no | unknown | ${i * 3} |`).join("\n")],
    ["short repetition", "ha ".repeat(900)],
    ["code with a common line", Array.from({ length: 120 }, (_, i) => `  expect(result${i}).toBe(${i});\n  });\n  test("case ${i}", () => {`).join("\n")],
  ])("not %s", (_name, text) => {
    expect(endsInLoop(text)).toBe(false);
  });

  test("the watch finds it in small deltas, soon after it starts, and the kept text is short", () => {
    const watch = new LoopWatch();
    let text = opening;
    watch.push(opening);
    let stoppedAt: number | undefined;
    const loop = "I need to check the file again. ".repeat(1000);
    for (let i = 0; i < loop.length && stoppedAt === undefined; i += 7) {
      text += loop.slice(i, i + 7);
      if (watch.push(loop.slice(i, i + 7))) stoppedAt = i;
    }
    expect(stoppedAt).toBeLessThan(5_000);
    const kept = withoutLoop(text);
    expect(kept.length).toBeLessThan(opening.length + 500);
    expect(kept).toContain("was removed");
  });
});

test("StaleSteps: new results, changes and steps without a look", () => {
  const stale = new StaleSteps();
  const look = (input: object, output: string): number => {
    stale.recordLook("search_code", J(input), output, false);
    return stale.endStep();
  };
  expect(look({ pattern: "alpha" }, "no matches for alpha")).toBe(0);
  expect(look({ pattern: "beta" }, "no matches for beta")).toBe(1);
  expect(stale.endStep()).toBe(1); // a step that ran nothing neither counts nor clears
  expect(look({ pattern: "gamma" }, "src/a.ts:1: gamma")).toBe(0);
  expect(look({ pattern: "alpha" }, "no matches for alpha")).toBe(1);
  stale.recordProgress();
  expect(stale.endStep()).toBe(0);
  expect(look({ pattern: "alpha" }, "no matches for alpha")).toBe(0); // the files changed, so it is worth another look
});

// --- the turn loop ----------------------------------------------------------

const ROUND_TEXT = "I should look at the file again. ";

function collecting(): { io: AgentIO; text: () => string } {
  const system: string[] = [];
  return { io: { write: () => {}, onSystem: (s) => void system.push(s), permissionMode: () => "trust" }, text: () => system.join("") };
}

describe("a model that goes in circles", () => {
  const loops = (kind: "text_delta" | "reasoning_delta"): Script => [...Array.from({ length: 2_000 }, () => ({ kind, text: ROUND_TEXT })), { kind: "model_end" as const }];

  test.each(["text_delta", "reasoning_delta"] as const)("%s: the reply is cut early, the model gets another chance and finishes", async (kind) => {
    const { provider, requests } = scriptedProvider([loops(kind), okReply]);
    const history: NormalizedMessage[] = [];
    const { io, text } = collecting();
    await runAgentTurn(io, makeDeps(provider), history, "fix it");
    expect(requests).toHaveLength(2);
    expect(text()).toContain("repeated the same text over and over");
    expect(requests[1]!.messages.at(-1)?.content).toContain("Take one concrete next step");
    expect(J(history).length).toBeLessThan(5_000);
  });

  test("when it does not stop, the turn ends after two more tries and says why", async () => {
    const { provider, requests } = scriptedProvider([loops("text_delta")]);
    const { io, text } = collecting();
    await runAgentTurn(io, makeDeps(provider), [], "fix it");
    expect(requests).toHaveLength(3);
    expect(text()).toContain("[stopped] The model keeps repeating the same text.");
  });

  function search(output: (n: number) => string): InteractiveTool {
    let n = 0;
    return {
      definition: { name: "search_code", description: "search", inputSchema: { type: "object" }, risk: "read" },
      invoke: async () => ({ output: output(n++), isError: false }),
    };
  }
  const searches = Array.from({ length: 30 }, (_, i) => callRound(`c${i}`, "search_code", J({ pattern: `word${i}` })));

  test("different calls, same result: told at every fourth step, ended at the limit", async () => {
    const { provider, requests } = scriptedProvider(searches);
    const { io, text } = collecting();
    const result = await runAgentTurn(io, makeDeps(provider, { tools: [search(() => "no matches")] }), [], "fix it");
    // The first search is news; then the limit, and one request for the summary.
    expect(requests).toHaveLength(1 + MAX_STALE_STEPS + 1);
    expect(text().match(/asking the model to change course/g)).toHaveLength(MAX_STALE_STEPS / STALE_STEPS_PER_NUDGE - 1);
    expect(text()).toContain("brought nothing new and changed no file");
    expect(result.finishReason).toBe("no-progress");
  });

  test("two results that take turns are a circle too, and results that differ are not", async () => {
    const circle = scriptedProvider(searches);
    await runAgentTurn(collecting().io, makeDeps(circle.provider, { tools: [search((n) => `match ${n % 2}`)] }), [], "fix it");
    expect(circle.requests).toHaveLength(2 + MAX_STALE_STEPS + 1);

    const work = scriptedProvider([...searches, okReply]);
    const { io, text } = collecting();
    await runAgentTurn(io, makeDeps(work.provider, { tools: [search((n) => `match ${n}`)] }), [], "fix it");
    expect(work.requests).toHaveLength(31);
    expect(text()).not.toContain("[repeat]");
  });
});

describe("a model server that stays silent", () => {
  const silent: Script = [
    { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "Ollama request timed out", detail: { serverSilent: true } } },
  ];
  test.each([["without", undefined], ["with", { wait: async () => {} }]] as const)("%s interactive recovery: one more try, then a message that says what to check", async (_n, recovery) => {
    const { provider, requests } = scriptedProvider([silent]);
    const { io, text } = collecting();
    const result = await runAgentTurn(io, makeDeps(provider), [], "go", recovery === undefined ? {} : { recovery });
    expect(requests).toHaveLength(2);
    expect(text()).toContain("KERYX_MODEL_SILENCE_TIMEOUT");
    expect(result.providerError?.kind).toBe("unavailable");
  });

  test("a server that wakes up goes on", async () => {
    const { provider, requests } = scriptedProvider([silent, okReply]);
    const { io, text } = collecting();
    const result = await runAgentTurn(io, makeDeps(provider), [], "go");
    expect(requests).toHaveLength(2);
    expect(result.providerError).toBeUndefined();
    expect(text()).not.toContain("KERYX_MODEL_SILENCE_TIMEOUT");
  });
});

test("isWaitingCommand: a command that sleeps first, for at least five seconds", () => {
  const waits = (command: string): boolean => isWaitingCommand("shell_exec", JSON.stringify({ command }));
  for (const yes of ["sleep 30 && gh run view 1", "sleep 60", " sleep 1m; cat log", "sleep 5\ncat log"]) expect(waits(yes)).toBe(true);
  for (const no of ["sleep 1 && ls", "bun test", "echo sleep 30", "sleep 30x", "sleep $N"]) expect(waits(no)).toBe(false);
  expect(isWaitingCommand("read_file", JSON.stringify({ command: "sleep 30" }))).toBe(false);
  expect(isWaitingCommand("shell_exec", "not json")).toBe(false);
});
