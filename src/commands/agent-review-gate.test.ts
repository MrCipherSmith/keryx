// A managed review is finished when `keryx review complete` accepts the package. Live run 10:
// the repeated-signature guard ended the turn through the no-progress branch, which skipped
// the text-only completion gate, and the model's last words were "resend the request".

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewGateSessionIds, runAgentTurn } from "./agent";
import type { AgentDeps, AgentIO, RunAgentTurnOptions } from "./agent";
import { ReviewGateAbortedError, type findReviewGateState } from "../review/completion-gate";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedEvent, NormalizedMessage, ProviderDescription, ProviderPort } from "../harness/provider/types";

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: false,
    structuredOutput: false,
    reasoningMetadata: false,
    promptCaching: false,
    vision: false,
    tokenCounting: false,
    modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

function scriptedProvider(rounds: Partial<NormalizedEvent>[][]): ProviderPort {
  let call = 0;
  return {
    describe: () => DESCRIPTION,
    stream: (_request, opts) => {
      const events = rounds[call] ?? [{ kind: "text_delta", text: "resend the request" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of events) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
}

/** {@link scriptedProvider} that also counts the model calls it answers. */
function countingProvider(rounds: Partial<NormalizedEvent>[][]): { provider: ProviderPort; calls: () => number } {
  const inner = scriptedProvider(rounds);
  let calls = 0;
  const provider: ProviderPort = {
    describe: () => inner.describe(),
    stream: (request, opts) => {
      calls += 1;
      return inner.stream(request, opts);
    },
  };
  return { provider, calls: () => calls };
}

const sameFailingCall = (id: string): Partial<NormalizedEvent>[] => [
  { kind: "tool_call_start", toolCallId: id, toolName: "probe" },
  { kind: "tool_call_end", toolCallId: id, input: JSON.stringify({ value: "same" }) },
  { kind: "model_end" },
];

const probe: InteractiveTool = {
  definition: {
    name: "probe",
    description: "fails identically on every attempt",
    inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false },
    risk: "read",
  },
  invoke: async () => ({ output: "probe failure", isError: true }),
};

function reviewHistory(): NormalizedMessage[] {
  return [
    { role: "user", content: "review PR 7435", provenance: "trusted" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "s1", name: "skill_load", arguments: JSON.stringify({ name: "review-orchestrator" }) }],
    },
    { role: "tool", content: "loaded", toolCallId: "s1" } as NormalizedMessage,
    // The package was opened before this turn began; this session's own `review status` names it, so the gate
    // recognises it (flow 460 review: a resumed review named in history is used).
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "s2", name: "shell_exec", arguments: JSON.stringify({ command: "keryx review status pr-1-all" }) }],
    },
    { role: "tool", content: "status: draft", toolCallId: "s2" } as NormalizedMessage,
  ];
}

let root: string;
let previousCwd: string;

beforeEach(async () => {
  previousCwd = process.cwd();
  root = await mkdtemp(path.join(tmpdir(), "agent-review-gate-"));
  const pkg = path.join(root, ".metaproject", "reviews", "pr-1-all");
  await mkdir(pkg, { recursive: true });
  await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ reviewId: "pr-1-all", mode: "review-flow", status: "draft" }));
  process.chdir(root);
});

afterEach(async () => {
  process.chdir(previousCwd);
  await rm(root, { recursive: true, force: true });
});

async function run(
  over: Partial<AgentDeps>,
  options: RunAgentTurnOptions = {},
  ioOver: Partial<AgentIO> = {},
): Promise<{ history: NormalizedMessage[]; system: string[]; finishReason: string | undefined }> {
  const system: string[] = [];
  const io: AgentIO = { write: () => undefined, onSystem: (t) => system.push(t), ...ioOver };
  const history = reviewHistory();
  let id = 0;
  const result = await runAgentTurn(
    io,
    {
      provider: scriptedProvider([sameFailingCall("a1"), sameFailingCall("a2"), sameFailingCall("a3"), sameFailingCall("a4")]),
      providerId: "scripted",
      modelId: "m",
      tools: [probe],
      systemInstruction: "sys",
      idSeq: () => `gate-${id++}`,
      maxRounds: 30,
      maxToolCalls: 60,
      ...over,
    },
    history,
    "continue the review",
    options,
  );
  return { history, system, finishReason: result.finishReason };
}

test("a no-progress stop in a main session with an incomplete managed review is held by the gate", async () => {
  const { history, system } = await run({});
  const nudge = history.find((m) => m.provenance === "harness" && m.content.includes("The managed review pr-1-all is not finished"));
  expect(nudge).toBeDefined();
  expect(nudge?.content).toContain("not a reason to ask the operator to resend the request");
  expect(system.join("")).toContain("[review-gate]");
});

test("AC4: the turn's abort signal reaches the gate scan, and an aborted turn is not nudged", async () => {
  const controller = new AbortController();
  let seenSignal: AbortSignal | undefined;
  // Deterministic stand-in for a scan that is still walking when the operator presses Ctrl+C: it settles only when the
  // signal it was handed aborts. A scan that was never handed the turn's signal reports an open review at once, which
  // is the nudge this test forbids.
  const reviewGateState: typeof findReviewGateState = async (_cwd, _since, _named, scanOptions) => {
    const signal = scanOptions?.signal;
    seenSignal = signal;
    if (signal === undefined) {
      return { reviewId: "pr-1-all", packageDir: path.join(root, ".metaproject", "reviews", "pr-1-all"), blockers: ["missing artifacts: report.md"] };
    }
    queueMicrotask(() => controller.abort());
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    throw new ReviewGateAbortedError();
  };
  const { history, system } = await run({ reviewGateState }, { signal: controller.signal });
  expect(seenSignal).toBe(controller.signal);
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("The managed review"))).toBe(false);
  expect(system.join("")).not.toContain("[review-gate]");
});

const openReview = (): Awaited<ReturnType<typeof findReviewGateState>> => ({
  reviewId: "pr-1-all",
  packageDir: path.join(root, ".metaproject", "reviews", "pr-1-all"),
  blockers: ["missing artifacts: report.md"],
});

test("a scan that aborts the turn and then RESOLVES the open review is not nudged (TP-004)", async () => {
  const controller = new AbortController();
  // A scan that throws AbortError is swallowed by the caller's own `.catch`; only the check after the scan can stop a
  // scan that settles normally once the signal has fired.
  const reviewGateState: typeof findReviewGateState = async () => {
    controller.abort();
    return openReview();
  };
  const { history, system } = await run({ reviewGateState }, { signal: controller.signal });
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("The managed review"))).toBe(false);
  expect(system.join("")).not.toContain("[review-gate]");
});

test("a text-only stop whose turn was aborted during the gate prints the [stopped] line (LOGIC-003)", async () => {
  const controller = new AbortController();
  const reviewGateState: typeof findReviewGateState = async () => {
    controller.abort();
    return openReview();
  };
  const textOnly = scriptedProvider([[{ kind: "text_delta", text: "all done" }, { kind: "model_end" }]]);
  const { history, system } = await run({ reviewGateState, provider: textOnly }, { signal: controller.signal });
  expect(system.join("")).toContain("[stopped] Model turn interrupted by user.");
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("The managed review"))).toBe(false);
});

test("a no-progress stop whose turn was aborted during the gate ends there, with no wrap-up (LOGIC-003 / LOGIC-R2-001)", async () => {
  const controller = new AbortController();
  let callsAtGate = -1;
  const { provider, calls: modelCalls } = countingProvider([sameFailingCall("a1"), sameFailingCall("a2"), sameFailingCall("a3"), sameFailingCall("a4")]);
  const reviewGateState: typeof findReviewGateState = async () => {
    callsAtGate = modelCalls();
    controller.abort();
    return openReview();
  };
  const { history, system, finishReason } = await run({ reviewGateState, provider }, { signal: controller.signal });
  const printed = system.join("");
  expect(callsAtGate).toBeGreaterThan(0);
  // The turn was already stopping on no progress: it is interrupted, not a clean finish.
  expect(finishReason).toBe("interrupted");
  expect(printed).toContain("[stopped] Model turn interrupted by user.");
  // The wrap-up path prints the [budget] line, asks the model again and leaves a harness "Tool loop stopped" message.
  expect(printed).not.toContain("[budget]");
  expect(history.some((m) => typeof m.content === "string" && m.content.includes("Tool loop stopped"))).toBe(false);
  expect(modelCalls()).toBe(callsAtGate);
});

test("a turn already aborted when the gate runs never calls the scan and gets no nudge (TP-004)", async () => {
  const controller = new AbortController();
  let scans = 0;
  const reviewGateState: typeof findReviewGateState = async () => {
    scans += 1;
    return openReview();
  };
  const { provider, calls: modelCalls } = countingProvider([[{ kind: "text_delta", text: "all done" }, { kind: "model_end" }]]);
  // `permissionMode` is read between the last abort check of the text-only stop and the gate: the operator presses
  // Ctrl+C in that window, so only the check ahead of the scan can keep the scan from running. The read is plan
  // follow-through's (`io.permissionMode?.() === "trust"` in runAgentTurn's text-only stop); if a change moves or drops
  // it, the first assertion below fails and points here (TP-R3-003).
  const permissionMode = () => {
    if (modelCalls() > 0) controller.abort();
    return "ask" as const;
  };
  const { history } = await run({ reviewGateState, provider }, { signal: controller.signal }, { permissionMode });
  expect(controller.signal.aborted).toBe(true);
  expect(scans).toBe(0);
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("The managed review"))).toBe(false);
});

test("an unattended run is not held: there is no one to re-prompt", async () => {
  // One more round than the others: the first refused batch is answered with a nudge, the second ends the turn.
  const provider = scriptedProvider(["a1", "a2", "a3", "a4", "a5"].map(sameFailingCall));
  const { history, finishReason } = await run({ unattended: true, provider });
  expect(history.some((m) => m.content.includes("The managed review"))).toBe(false);
  expect(finishReason).toBe("no-progress");
});

test("a Desktop single-reviewer run is not redirected into managed-review completion", async () => {
  const keys = ["KERYX_DESK_REVIEW_SHELL", "KERYX_DESK_REVIEW_PROJECT_ROOT", "KERYX_DESK_REVIEW_OPTIONS"] as const;
  const saved = keys.map(key => process.env[key]);
  process.env.KERYX_DESK_REVIEW_SHELL = "1";
  process.env.KERYX_DESK_REVIEW_PROJECT_ROOT = root;
  process.env.KERYX_DESK_REVIEW_OPTIONS = JSON.stringify({ mode: "manual", orchestrator: false, adaptive: false, modelPools: { strong: [], middle: [], light: [] } });
  try {
    const provider = scriptedProvider([[{ kind: "text_delta", text: "Ingest completed." }, { kind: "model_end" }]]);
    const { history, system } = await run({ provider, reviewGateState: async () => openReview() });
    expect(history.some(message => message.provenance === "harness" && message.content.includes("The managed review"))).toBe(false);
    expect(system.join("")).not.toContain("[review-gate]");
  } finally {
    keys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
  }
});


async function turns(lines: string[], over: Partial<AgentDeps>): Promise<{ history: NormalizedMessage[]; system: string[] }> {
  const system: string[] = [];
  const io: AgentIO = { write: () => undefined, onSystem: (t) => system.push(t) };
  const history = reviewHistory();
  let id = 0;
  for (const line of lines) {
    const rounds = Array.from({ length: 8 }, () => [{ kind: "text_delta" as const, text: "still consolidating" }, { kind: "model_end" as const }]);
    await runAgentTurn(io, { provider: scriptedProvider(rounds), providerId: "scripted", modelId: "m", tools: [probe], systemInstruction: "sys", idSeq: () => `t-${id++}`, maxRounds: 30, maxToolCalls: 60, reviewGateWait: async () => undefined, ...over }, history, line, {});
  }
  return { history, system };
}

const nudges = (history: NormalizedMessage[]): number => history.filter((m) => m.provenance === "harness" && m.content.includes("The managed review")).length;

test("the no-progress count lives with the session: a new turn does not start the nudges again", async () => {
  const { history, system } = await turns(["hello", "any news", "and now", "once more", "last try"], { reviewGateState: async () => openReview() });
  // Without session-level counters every turn nudged again and the count reached one per turn or more.
  expect(nudges(history)).toBeLessThanOrEqual(3);
  expect(system.join("")).toContain("[review-gate] Review pr-1-all is not complete");
});

test("at most one reminder per turn when nothing changed since it, so the operator's next message gets the session", async () => {
  const { history } = await turns(["hello"], { reviewGateState: async () => openReview() });
  expect(nudges(history)).toBe(1);
});

test("a message from the operator that waits is not put behind a reminder", async () => {
  const { history, system } = await turns(["hello"], { reviewGateState: async () => openReview(), hasPendingUserInput: () => true });
  expect(nudges(history)).toBe(0);
  expect(system.join("")).toContain("A message from the operator is waiting");
});

test("a no-progress nudge waits before it is sent (backoff), and the first one does not", async () => {
  const waits: number[] = [];
  await turns(["hello", "any news"], { reviewGateState: async () => openReview(), reviewGateWait: async (ms) => { waits.push(ms); } });
  expect(waits).toEqual([10_000]);
});

test("the gate is told this session's ids: its slate directory name and its hook session id", () => {
  expect(reviewGateSessionIds("/data/sessions/proj/sess-42", "hook-7")).toEqual(["sess-42", "hook-7"]);
  expect(reviewGateSessionIds(undefined, undefined)).toEqual([]);
});

const consolidationState = (): NonNullable<Awaited<ReturnType<typeof findReviewGateState>>> => ({
  reviewId: "pr-1-all",
  packageDir: ".metaproject/reviews/pr-1-all",
  blockers: ["raw observations are not reconciled"],
  rawResults: 22,
  plannedDispatches: 22,
});

async function scripted(rounds: Partial<NormalizedEvent>[][], line: string, over: Partial<AgentDeps> = {}): Promise<{ history: NormalizedMessage[]; system: string[] }> {
  const system: string[] = [];
  const io: AgentIO = { write: () => undefined, onSystem: (t) => system.push(t) };
  const history = reviewHistory();
  let id = 0;
  await runAgentTurn(io, { provider: scriptedProvider(rounds), providerId: "scripted", modelId: "m", tools: [probe], systemInstruction: "sys", idSeq: () => `s-${id++}`, maxRounds: 30, maxToolCalls: 60, reviewGateWait: async () => undefined, reviewGateState: async () => consolidationState(), ...over }, history, line, {});
  return { history, system };
}

test("a review round cut off at the output limit is said so and told the one small step, not repeated blind", async () => {
  const { history, system } = await scripted([[{ kind: "model_end", outputLimitReached: true }], [{ kind: "text_delta", text: "ok" }, { kind: "model_end" }]], "hello");
  const note = history.find((m) => m.provenance === "harness" && m.content.includes("cut off at the output limit"));
  expect(note?.content).toContain("keryx review consolidate --package .metaproject/reviews/pr-1-all");
  expect(note?.content).toContain("ONE small tool call");
  expect(system.join("")).toContain("[output limit] The model's reply was cut off at the output-token limit");
});

test("an empty round in a managed review is recorded and named, and only twice in a row", async () => {
  const empty: Partial<NormalizedEvent>[] = [{ kind: "model_end" }];
  const { history } = await scripted([empty, empty, empty, empty], "hello");
  const notes = history.filter((m) => m.provenance === "harness" && m.content.includes("Your last round was empty"));
  expect(notes).toHaveLength(2);
});

test("shell history without a package or a Desktop round does not cause a review reminder", async () => {
  const { history } = await scripted([[{ kind: "text_delta", text: "Diagnostic finished." }, { kind: "model_end" }]], "hello", {
    reviewGateState: async () => ({ ...consolidationState(), packageDir: "", blockers: ["no package"] }),
  });
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("The managed review"))).toBe(false);
});

test("an empty reply after closure does not produce a review reminder", async () => {
  const { history } = await scripted([[{ kind: "model_end" }]], "hello", { reviewGateState: async () => null });
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("Your last round was empty"))).toBe(false);
});

test("a narrated step in a managed review is answered with the command to run, not a general reminder", async () => {
  const narrated: Partial<NormalizedEvent>[] = [{ kind: "text_delta", text: "Сейчас собираю findings" }, { kind: "model_end" }];
  const { history } = await scripted([narrated, [{ kind: "text_delta", text: "Сейчас соберу findings ещё раз" }, { kind: "model_end" }]], "run the consolidation");
  const reprompts = history.filter((m) => m.provenance === "harness" && m.content.includes("The step to take is this command"));
  expect(reprompts.length).toBeGreaterThan(0);
  expect(reprompts[0]?.content).toContain("keryx review consolidate --package .metaproject/reviews/pr-1-all");
  expect(reprompts[0]?.content).not.toContain("Resend a single compliant tool call");
});

test("a tool call cut off at the output limit is not run in a managed review: the round is named as cut off", async () => {
  const cutCall: Partial<NormalizedEvent>[] = [
    { kind: "tool_call_start", toolCallId: "c1", toolName: "probe" },
    { kind: "tool_call_end", toolCallId: "c1", input: '{"value":"never closed' },
    { kind: "model_end", outputLimitReached: true },
  ];
  const { history } = await scripted([cutCall, [{ kind: "text_delta", text: "ok" }, { kind: "model_end" }]], "hello");
  expect(history.some((m) => m.role === "tool" && m.content.includes("probe failure"))).toBe(false);
  expect(history.some((m) => m.role === "tool" && m.content.includes("invalid input"))).toBe(false);
  expect(history.some((m) => m.provenance === "harness" && m.content.includes("cut off at the output limit"))).toBe(true);
});

// Flow 567: Auto mode puts a card past its own limit to a person. When the person does not confirm it, the orchestrator
// tells the model to leave the round open and end with what is missing, so the gate must accept that stop.
const MISSING = "The round stays open: readiness item 3 is not waived. Not run: mutation testing.";

async function unconfirmedCardTurn(
  mode: "ask" | "auto",
  answer: Awaited<ReturnType<NonNullable<AgentIO["requestApproval"]>>>,
  card: { tool?: string; package?: string } = {},
): Promise<{ finals: string[]; nudges: number; modelCalls: number; system: string; invoked: number }> {
  let invoked = 0;
  const name = card.tool ?? "review_waive_readiness";
  const tool: InteractiveTool = {
    definition: { name, description: "a card", inputSchema: { type: "object", properties: { package: { type: "string" } }, required: ["package"], additionalProperties: false }, risk: "write" },
    autoModeGrant: true,
    confirmation: async () => ({ card: ["Accept failing readiness item 3?"], token: "t1", autoModeRefusal: "a failing readiness item is a person's decision" }),
    invoke: async () => {
      invoked += 1;
      return { output: "waived", isError: false };
    },
  };
  const { provider, calls } = countingProvider([
    [
      { kind: "tool_call_start", toolCallId: "c1", toolName: name },
      { kind: "tool_call_end", toolCallId: "c1", input: JSON.stringify({ package: card.package ?? "pr-1-all" }) },
      { kind: "model_end" },
    ],
    [{ kind: "text_delta", text: MISSING }, { kind: "model_end" }],
    [{ kind: "text_delta", text: "Asked again." }, { kind: "model_end" }],
  ]);
  const finals: string[] = [];
  const { history, system } = await run(
    { provider, tools: [tool], reviewGateState: async () => openReview(), reviewGateWait: async () => undefined },
    {},
    { permissionMode: () => mode, requestApproval: async () => answer, onAssistantText: (text) => finals.push(text) },
  );
  const nudges = history.filter((m) => m.provenance === "harness" && m.content.includes("The managed review")).length;
  return { finals, nudges, modelCalls: calls(), system: system.join(""), invoked };
}

test.each<[string, Parameters<typeof unconfirmedCardTurn>[1], string]>([
  ["the person said no", false, "the review_waive_readiness card was not confirmed"],
  ["nobody answered", { approved: false, unanswered: "30 min" }, "nobody answered the review_waive_readiness card within 30 min"],
])("auto mode: a stop after an unconfirmed review card is final at once, with no reminder (%s)", async (_name, answer, reason) => {
  const r = await unconfirmedCardTurn("auto", answer);
  expect(r.invoked).toBe(0);
  expect(r.modelCalls).toBe(2);
  expect(r.nudges).toBe(0);
  expect(r.finals).toEqual([MISSING]);
  expect(r.system).toContain(reason);
  expect(r.system).toContain("missing artifacts: report.md");
});

test("ask mode: a card nobody answered ends the turn too, but a plain no still gets the reminder", async () => {
  const silent = await unconfirmedCardTurn("ask", { approved: false, unanswered: "30 min" });
  expect(silent.nudges).toBe(0);
  expect(silent.finals).toEqual([MISSING]);
  const refused = await unconfirmedCardTurn("ask", false);
  expect(refused.nudges).toBe(1);
  expect(refused.finals).not.toContain(MISSING);
});

test("auto mode: an unconfirmed card of another package, or a declined publication, does not release the open review", async () => {
  expect((await unconfirmedCardTurn("auto", false, { package: "pr-2-all" })).nudges).toBe(1);
  expect((await unconfirmedCardTurn("auto", false, { tool: "review_publish" })).nudges).toBe(1);
});
