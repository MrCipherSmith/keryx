// Work that began with a Telegram message asks to its end, over the real `keryx acp --profile shell` server: the child it
// starts or messages, the turn that answers the child, and a nested shell. The child is a fake process that asks for one
// command; Telegram is a fake binding. The Hub's half is in `child-channel-hub-share.test.ts`.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, resolveRequest } from "../assistant/broker";
import { assistantRightsPath, ensureAssistantDir } from "../assistant/paths";
import { assistantMayAnswer } from "../assistant/request-answer";
import type { PermissionMode } from "../commands/permission-mode";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";
import type { InboundMeta, PressedApproval } from "../remote/client";
import { BRIEF, claudeSessionOf, report, testConfig } from "./child-channel.test-helpers";
import { claudeAnswers, claudeAsking, interactiveClaude } from "./child-channel-gate.test-helpers";
import { KERYX_ACP_EXTENSION_METHODS as M } from "./profile";
import { ACP_CLIENT_METHODS } from "./protocol";
import type { AcpServerOptions } from "./server";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, driveTurn, removeFixtureFiles, shellHarness, textRound, toolRound, updateOf } from "./shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "./telegram-session";
import { TERMINAL_CONTINUATION_LINE } from "./terminal-result";

const T = 60_000;
const cleanups: (() => Promise<void> | void)[] = [];
// A test may end while its child's last turn still runs; closing the server waits for that turn, longer than a hook's
// usual 5 s on a loaded machine.
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  removeFixtureFiles();
}, T);

type Call = readonly [tool: string, input: unknown];
/** One call, or several of one turn, each after the result of the one before. */
type Script = Call | readonly Call[];
const isCall = (script: Script): script is Call => typeof script[0] === "string";
const managed = (agent = "claude"): Call => ["spawn_subagent", { task: "notes", brief: BRIEF, runtime: { kind: "external", agent, managed: true } }];
const tellChild: Call = ["child_send", { to: "@claude-1", message: { contract_version: "1.0.0", kind: "continue", body: "go on" } }];
const shell = (command: string): Call => ["shell_exec", { command }];
/** What the turn that answers a child runs: the session's mode allows it even right after a child's text, which is outside text. */
const STATUS = "git status --short";
const ranStatus = (frames: readonly Frame[]): boolean => callsOf(frames, "shell_exec").updates.some((update) => update.status === "completed");

/** The words that have a subagent make `call`: its task reaches the model inside keryx's own text. */
const doing = (call: Call): string => `DO(${Buffer.from(JSON.stringify(call)).toString("base64")})`;
const calledIn = (said: string): Call | undefined => {
  const found = /DO\(([\w+/=]+)\)/.exec(said)?.[1];
  return found === undefined ? undefined : (JSON.parse(Buffer.from(found, "base64").toString("utf8")) as Call);
};

/**
 * A model that answers by what it was just told, so the order in which turns interleave does not matter: a line in
 * `script` gets its call, a child's message gets `onChild`, a tool result gets a closing word.
 */
function scriptedModel(script: Readonly<Record<string, Script>>, onChild: (nth: number) => Call | undefined): ProviderPort {
  let calls = 0;
  let messages = 0;
  let rest: readonly Call[] = [];
  const reply = (request: NormalizedRequest) => {
    const last = request.messages.at(-1);
    const said = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
    let call: Call | undefined;
    if (last?.role !== "user") [call, ...rest] = rest;
    else if (said.includes("<child-message")) call = onChild(messages++);
    else {
      const next = script[said.trim()] ?? calledIn(said);
      [call, ...rest] = next === undefined ? [] : isCall(next) ? [next] : next;
    }
    return call === undefined ? textRound("ok") : toolRound(`call-${++calls}`, call[0], call[1]);
  };
  return {
    describe: () => ({ capabilities: { streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (request: NormalizedRequest, opts: { attemptId: string }) =>
      (async function* () {
        for (const [sequence, event] of reply(request).entries()) yield { ...event, sequence, attemptId: opts.attemptId };
      })(),
  } as unknown as ProviderPort;
}

const isAsk = (frame: Frame): boolean => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission;
const titleOf = (frame: Frame): string => ((frame.params as { toolCall?: { title?: string } } | undefined)?.toolCall?.title ?? "");
/** The command a question of the session itself is about. */
const commandOf = (frame: Frame): unknown => (frame.params as { toolCall?: { rawInput?: { command?: unknown } } } | undefined)?.toolCall?.rawInput?.command;

async function connect(input: {
  mode: PermissionMode;
  script: Readonly<Record<string, Script>>;
  onChild?: (nth: number) => Call | undefined;
  assistant?: AcpServerOptions["assistant"];
  /** The command the child asks for; `touch child-<turn>` when absent. */
  childRuns?: string;
  /** The child writes a file where it would run a command; with `edits`, it replaces that text in it. */
  childWrites?: { file: string; content: string; edits?: string };
  /** The topic can ask approval questions; without it, the background service is an older one. */
  topicAsks?: boolean;
}) {
  let onLine!: (text: string, meta: InboundMeta) => Promise<void>;
  const topic: string[] = [];
  const cards: { prompt: string; denyOnly: boolean; ms: number; openInDesktop: boolean; inDesktop: boolean; claim: (decision: "allow" | "deny") => boolean; signal: AbortSignal }[] = [];
  const { childWrites } = input;
  const asWrite = (cwd: string) => (line: string): string => {
    const message = JSON.parse(line) as { type?: string; request?: Record<string, unknown> };
    if (childWrites === undefined || message.type !== "control_request") return line;
    return JSON.stringify({ ...message, request: { ...message.request, ...(childWrites.edits === undefined ? { tool_name: "Write", input: { file_path: path.join(cwd, childWrites.file), content: childWrites.content } } : { tool_name: "Edit", input: { file_path: path.join(cwd, childWrites.file), old_string: childWrites.edits, new_string: childWrites.content } }) } });
  };
  const spawn = interactiveClaude((call, n) => ({ transform: asWrite(call.cwd), lines: claudeAsking(claudeSessionOf(call.argv) ?? "s", [input.childRuns ?? `touch child-${n + 1}`], JSON.stringify(report("DONE"))) }));
  const h = shellHarness({
    storedMode: input.mode,
    clientCapabilities: { _meta: { keryx: { managedChildren: true, terminal: true, terminalResults: true } } },
    serverOptions: {
      // A provider keryx routes subagents to, named only: no call leaves the process.
      providerId: "ollama",
      modelId: "fixture",
      provider: scriptedModel(input.script, input.onChild ?? (() => undefined)),
      ...(input.assistant === undefined ? {} : { assistant: input.assistant }),
      childChannelDeps: { spawn, env: { PATH: process.env.PATH ?? "" }, gate: async () => ({ ok: true, config: testConfig({ isolation: "shared" }) }) },
      telegramBindingTestOnly: { create: (binding) => {
        onLine = binding.onLine;
        return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { topic.push(text); return true; },
          ...(input.topicAsks !== true ? {} : { desktopApprovals: true, askApproval: (prompt: string, ms: number, o: { denyOnly?: boolean; openInDesktop?: boolean; inDesktop?: boolean; signal: AbortSignal; claim: (answer: PressedApproval) => boolean }) => {
            cards.push({ prompt, denyOnly: o.denyOnly === true, ms, openInDesktop: o.openInDesktop === true, inDesktop: o.inDesktop === true, claim: (decision) => o.claim({ decision, fromId: 42 }), signal: o.signal });
            return new Promise<never>(() => {});
          } }) };
      } },
    },
  });
  cleanups.push(() => h.end());
  expect(Bun.spawnSync(["git", "-C", h.projectDir, "init", "-q"]).exitCode).toBe(0);
  await h.initialize();
  const { sessionId } = await h.newSession();
  const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
  await h.waitFor((frame) => frame.id === attach);

  const answered = new Set<unknown>();
  let updateId = 0;
  const asks = (): string[] => h.frames.filter(isAsk).map(titleOf);
  /** The next question nobody answered yet. */
  const nextAsk = async (): Promise<Frame> => {
    const ask = await h.waitFor((frame) => isAsk(frame) && !answered.has(frame.id));
    answered.add(ask.id);
    return ask;
  };
  const answer = (ask: Frame, optionId: "allow_once" | "reject_once"): void => h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId } } });
  return {
    h, sessionId, topic, cards, spawn, asks, nextAsk, answer,
    /** A prompt typed in the app, its questions allowed; how many there were. */
    desktop: async (text: string): Promise<number> => {
      const { asks: raised } = await driveTurn(h, sessionId, text);
      for (const ask of raised) answered.add(ask.id);
      return raised.length;
    },
    /** A Telegram message; its turn runs on, and `done` waits for its end. */
    telegram: (text: string): { done: Promise<void> } => {
      const id = ++updateId;
      const turn = onLine(text, { updateId: id, threadId: 123, fromId: 42, receivedAt: Date.now() });
      return { done: turn.then(async () => { await h.waitFor((frame) => { const update = updateOf(frame); return update.sessionUpdate === "_keryx/telegram/turn" && update["phase"] === "finished" && update["updateId"] === id; }); }) };
    },
    /** A prompt with keryx's own fields beside it: a text the assistant passed on, or the results of a Run. */
    marked: (text: string, keryx: Record<string, unknown>): { done: Promise<void> } => {
      const id = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text }], _meta: { keryx } });
      return { done: h.waitFor((frame) => frame.id === id && frame.method === undefined).then(() => undefined) };
    },
    /** What the n-th child turn was told about its command. */
    childTold: async (n: number): Promise<string | undefined> => {
      await until(() => spawn.calls[n] !== undefined && claudeAnswers(spawn.calls[n]!).size > 0);
      return claudeAnswers(spawn.calls[n]!).get("request-0")?.behavior;
    },
    childWakesDone: (n: number): Promise<void> => until(() => h.frames.filter((frame) => frame.method === M.childWake && (frame.params as { finished?: boolean } | undefined)?.finished === true).length >= n),
  };
}

type Connected = Awaited<ReturnType<typeof connect>>;

async function until(ready: () => boolean): Promise<void> {
  const end = Date.now() + 15_000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await Bun.sleep(5);
  }
}

for (const mode of ["trust", "auto"] as const) {
  describe(`a Desktop session set to ${mode}`, () => {
    test("a Telegram message that starts a child asks for the start, for the child's command and in the turn that answers the child", async () => {
      const c = await connect({ mode, script: { "start a child": managed() }, onChild: (n) => (n === 0 ? shell(STATUS) : undefined) });
      const turn = c.telegram("start a child");
      c.answer(await c.nextAsk(), "allow_once");
      await turn.done;
      // The turn is over; the child's question still comes, in the app and as a notice in the topic.
      const childAsk = await c.nextAsk();
      expect(titleOf(childAsk)).toBe("@claude-1: run touch child-1");
      expect((childAsk.params as { toolCall: { _meta: { keryx: { child: unknown } } } }).toolCall._meta.keryx.child).toMatchObject({ name: "claude-1" });
      expect(c.topic.filter((text) => text.startsWith("A permission request waits in Keryx Desktop."))).toEqual([
        "A permission request waits in Keryx Desktop. It starts another agent.",
        "A permission request waits in Keryx Desktop. Update the Keryx background service to answer requests here.",
      ]);
      expect(claudeAnswers(c.spawn.calls[0]!).size).toBe(0);
      c.answer(childAsk, "reject_once");
      expect(await c.childTold(0)).toBe("deny");

      const wakeAsk = await c.nextAsk();
      expect(commandOf(wakeAsk)).toBe(STATUS);
      c.answer(wakeAsk, "reject_once");
      await c.childWakesDone(1);
      expect(ranStatus(c.h.frames)).toBe(false);
      expect(c.asks()).toHaveLength(3);
    }, T);

    test("the same work started in Desktop runs without a question, a Telegram turn in the same session or not", async () => {
      const c = await connect({ mode, script: { "start a child": managed(), "from telegram": shell("touch from-telegram") }, onChild: (n) => (n === 0 ? shell(STATUS) : undefined) });
      expect(await c.desktop("start a child")).toBe(0);
      expect(await c.childTold(0)).toBe("allow");
      await until(() => ranStatus(c.h.frames));
      await until(() => c.h.frames.filter((frame) => frame.method === M.childWake).length % 2 === 0);
      expect(c.asks()).toHaveLength(0);

      const turn = c.telegram("from telegram");
      const ask = await c.nextAsk();
      expect(commandOf(ask)).toBe("touch from-telegram");
      c.answer(ask, "allow_once");
      await turn.done;
      // Desktop to the same child, after the Telegram turn: still the session's mode.
      const [runId] = childIds(c.h.frames);
      c.h.request(M.childSend, { sessionId: c.sessionId, runId, text: "go on" });
      expect(await c.childTold(1)).toBe("allow");
      expect(c.asks()).toHaveLength(1);
    }, T);

    test("a Telegram message to a child started in Desktop asks for that turn of the child and what follows it, and for no other", async () => {
      const c = await connect({ mode, script: { "start a child": managed(), "tell it": tellChild }, onChild: (n) => (n === 1 ? shell(STATUS) : undefined) });
      await c.desktop("start a child");
      expect(await c.childTold(0)).toBe("allow");
      await until(() => c.h.frames.some((frame) => (frame.params as { event?: { status?: string } } | undefined)?.event?.status === "idle"));
      await until(() => !c.h.frames.some((frame) => frame.method === M.childWake) || c.h.frames.filter((frame) => frame.method === M.childWake).length % 2 === 0);
      expect(c.asks()).toHaveLength(0);

      const turn = c.telegram("tell it");
      c.answer(await c.nextAsk(), "allow_once");
      await turn.done;
      const childAsk = await c.nextAsk();
      expect(titleOf(childAsk)).toBe("@claude-1: run touch child-2");
      c.answer(childAsk, "allow_once");
      expect(await c.childTold(1)).toBe("allow");
      const wakeAsk = await c.nextAsk();
      expect(commandOf(wakeAsk)).toBe(STATUS);
      const before = c.asks().length;
      c.answer(wakeAsk, "reject_once");
      await until(() => c.h.frames.filter((frame) => frame.method === M.childWake).length % 2 === 0);

      const [runId] = childIds(c.h.frames);
      c.h.request(M.childSend, { sessionId: c.sessionId, runId, text: "go on" });
      expect(await c.childTold(2)).toBe("allow");
      expect(c.asks()).toHaveLength(before);
    }, T);

    test("a turn typed in Desktop keeps the session's mode when it reads the answer of a child Telegram started", async () => {
      const c = await connect({ mode, script: { "start a child": managed(), "wait for it": [["child_wait", { timeoutSec: 10 }], shell(STATUS)] } });
      const turn = c.telegram("start a child");
      c.answer(await c.nextAsk(), "allow_once");
      await turn.done;
      const childAsk = await c.nextAsk();
      const typed = c.h.request("session/prompt", { sessionId: c.sessionId, prompt: [{ type: "text", text: "wait for it" }] });
      await until(() => callsOf(c.h.frames, "child_wait").announced.length > 0);
      c.answer(childAsk, "allow_once");
      await c.h.waitFor((frame) => frame.id === typed);
      expect(callsOf(c.h.frames, "child_wait").updates.map((update) => JSON.stringify(update)).join("")).toContain("claude-1");
      expect(ranStatus(c.h.frames)).toBe(true);
      expect(c.asks()).toHaveLength(2);
    }, T);

    test("a text the assistant passes on asks as its sender must be asked, and one that does not say where it began asks too", async () => {
      const c = await connect({ mode, script: { work: shell(STATUS) } });
      await c.marked("work", { source: "assistant", workOrigin: "session" }).done;
      expect(c.asks()).toHaveLength(0);
      expect(ranStatus(c.h.frames)).toBe(true);
      for (const said of [{ workOrigin: "telegram" }, { workOrigin: "hub" }, { workOrigin: "unknown" }, { workOrigin: "desktop" }, {}]) {
        const turn = c.marked("work", { source: "assistant", ...said });
        const ask = await c.nextAsk();
        expect(commandOf(ask)).toBe(STATUS);
        c.answer(ask, "reject_once");
        await turn.done;
      }
      // The origin is the assistant's to give: beside a prompt typed in the app it says nothing.
      await c.marked("work", { workOrigin: "telegram" }).done;
      expect(c.asks()).toHaveLength(5);
    }, T);

    test("a child that work the assistant passed on from Telegram starts asks as well", async () => {
      const c = await connect({ mode, script: { "start a child": managed() } });
      const turn = c.marked("start a child", { source: "assistant", workOrigin: "telegram" });
      c.answer(await c.nextAsk(), "allow_once");
      await turn.done;
      const childAsk = await c.nextAsk();
      expect(titleOf(childAsk)).toBe("@claude-1: run touch child-1");
      expect((childAsk.params as { toolCall: { _meta: { keryx: { reasons: unknown } } } }).toolCall._meta.keryx.reasons).toMatchObject({ startedFrom: "telegram" });
      c.answer(childAsk, "allow_once");
      expect(await c.childTold(0)).toBe("allow");
    }, T);

    test("the turn that takes the result of a Run asks once it has read the answer of a child Telegram started", async () => {
      const c = await connect({ mode, script: { "start a child": managed(), [TERMINAL_CONTINUATION_LINE]: [shell(STATUS), ["child_wait", { timeoutSec: 10 }], shell("git log")] } });
      const turn = c.telegram("start a child");
      c.answer(await c.nextAsk(), "allow_once");
      await turn.done;
      const childAsk = await c.nextAsk();
      c.marked("a run ended", { terminalResults: [{ runId: "run-1", command: "ls", state: "exited", exitCode: 0, durationMs: 1, output: "a run ended" }] });
      await until(() => callsOf(c.h.frames, "child_wait").announced.length > 0);
      expect(ranStatus(c.h.frames)).toBe(true);
      expect(c.asks()).toHaveLength(2);
      c.answer(childAsk, "allow_once");
      const ask = await c.nextAsk();
      expect(commandOf(ask)).toBe("git log");
      c.answer(ask, "reject_once");
    }, T);

    test("a nested keryx shell opens in the session's mode from Desktop and asks from Telegram", async () => {
      const c = await connect({ mode, script: { "open one": shell("keryx shell"), "open one from telegram": shell("keryx shell --auto") } });
      const opened = () => c.h.frames.filter((frame) => frame.method === M.delegateTerminal).map((frame) => (frame.params as { argv: string[] }).argv);
      await c.desktop("open one");
      expect(opened()).toEqual([["keryx", "shell", `--${mode}`]]);
      const turn = c.telegram("open one from telegram");
      c.answer(await c.nextAsk(), "allow_once");
      await turn.done;
      expect(opened()[1]).toEqual(["keryx", "shell", "--ask"]);
    }, T);

    test("an agent that cannot ask is refused to a Telegram message with the reason, and nobody is asked", async () => {
      const c = await connect({ mode, script: {
        "antigravity": managed("antigravity-cli"),
        "grok": managed("grok-build"),
        "one shot": ["spawn_subagent", { task: "look around", runtime: { kind: "external", agent: "claude", sandbox: "read-only" } }],
      } });
      for (const text of ["antigravity", "grok", "one shot"]) await c.telegram(text).done;
      expect(c.asks()).toHaveLength(0);
      expect(c.spawn.calls).toHaveLength(0);
      const said = callsOf(c.h.frames, "spawn_subagent").updates.map((update) => JSON.stringify(update)).join("\n");
      expect(said).toContain("antigravity-cli has no way to ask for permission");
      expect(said).toContain("grok-build has no way to ask for permission");
      expect(said).toContain("a one-shot external agent cannot ask for permission");
    }, T);
  });
}

test("a child's brief that does not validate is refused before anyone is asked, and the corrected call is asked once", async () => {
  const [tool, good] = managed();
  const call = (acceptance: unknown): Call => [tool, { ...(good as object), brief: { ...BRIEF, acceptance_criteria: acceptance } }];
  const c = await connect({ mode: "trust", script: { "start a child": [call([]), call([{ id: "AC1", text: "a" }, { id: "AC1", text: "b" }]), managed()] } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "reject_once");
  await turn.done;
  const refused = callsOf(c.h.frames, "spawn_subagent").updates.filter((update) => update.status === "failed").map((update) => JSON.stringify(update));
  // The two invalid ones, then the one the owner refused.
  expect(refused).toHaveLength(3);
  expect(refused[0]).toContain("invalid-brief");
  expect(refused[1]).toContain("id AC1 is used by more than one criterion");
  expect(c.asks()).toHaveLength(1);
}, T);

// ---- work the owner asked the assistant for from Telegram: what risks something asks, the rest follows the mode ---------

const patchOf = (file: string): Call => ["apply_patch", { patch: `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n` }];
const ROUTINE: readonly Call[] = [shell("touch x"), patchOf("a.ts"), shell("bun test")];
/** What raises a card, and what the card says it does. */
const RISKY: readonly (readonly [Call, string])[] = [
  [shell("rm x"), "deletes files"],
  [shell("git push"), "pushes to git"],
  [shell("cat .env"), "touches credentials"],
  [["read_file", { path: ".env" }], "touches credentials"],
  [patchOf("package.json"), "decides what a package manager"],
  [shell("claude -p x"), "starts another agent"],
];
const reasonsOf = (ask: Frame): Record<string, unknown> => (ask.params as { toolCall: { _meta: { keryx: { reasons: Record<string, unknown> } } } }).toolCall._meta.keryx.reasons;

async function begunByAssistant(mode: PermissionMode, over: Partial<Parameters<typeof connect>[0]> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-owner-risk-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const script: Record<string, Script> = { ...over.script };
  const calls = [...ROUTINE, ...RISKY.map(([call]) => call)];
  calls.forEach((call, i) => { script[`own ${i}`] = call; script[`sub ${i}`] = ["spawn_subagent", { task: doing(call), label: "helper", mode: "general" }]; });
  const c = await connect({ ...over, mode, script, assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } });
  for (const file of ["a.ts", "package.json", ".env"]) writeFileSync(path.join(c.h.projectDir, file), "old\n");
  return { ...c, dir };
}

for (const mode of ["trust", "auto"] as const) {
  for (const route of ["own", "sub"] as const) {
    test(`${mode}, ${route === "own" ? "the session's own calls" : "an in-process subagent's calls"}: routine work raises no card, each risky call raises one only the owner answers`, async () => {
      const c = await begunByAssistant(mode);
      for (const i of ROUTINE.keys()) await c.marked(`${route} ${i}`, { source: "assistant", workOrigin: "assistant" }).done;
      expect(c.asks()).toEqual([]);
      for (const [i, [, why]] of RISKY.entries()) {
        const turn = c.marked(`${route} ${ROUTINE.length + i}`, { source: "assistant", workOrigin: "assistant" });
        const ask = await c.nextAsk();
        expect(reasonsOf(ask)).toMatchObject({ startedFrom: "assistant", ownerRisk: expect.stringContaining(why) });
        await until(() => listPending(c.dir).length === 1);
        const row = listPending(c.dir)[0]!;
        expect(row.operatorOnly).toBe(true);
        expect(row.ownerRisk).toContain(why);
        expect(assistantMayAnswer(row, undefined, c.dir)).toMatchObject({ ok: false, reason: expect.stringContaining(why) });
        c.answer(ask, "reject_once");
        await turn.done;
        await until(() => listPending(c.dir).length === 0);
      }
      expect(c.asks()).toHaveLength(RISKY.length);
      expect(existsSync(path.join(c.h.projectDir, "x"))).toBe(true);
    }, T);
  }

  for (const [what, over, card] of [
    ["touch x", { childRuns: "touch x" }, undefined],
    ["bun test", { childRuns: "bun test" }, undefined],
    ["a source edit", { childWrites: { file: "a.ts", edits: "old", content: "new" } }, undefined],
    ["rm x", { childRuns: "rm x" }, "deletes files"],
    ["cat .env", { childRuns: "cat .env" }, "touches credentials"],
    ["claude -p x", { childRuns: "claude -p x" }, "starts another agent"],
    ["an edit of package.json", { childWrites: { file: "package.json", edits: "old", content: "new" } }, "decides what a package manager"],
  ] as const) {
    test(`${mode}, a managed child: its start raises a card, and ${what} ${card === undefined ? "none" : "one"}`, async () => {
      const c = await begunByAssistant(mode, { ...over, script: { "start a child": managed() } });
      const turn = c.marked("start a child", { source: "assistant", workOrigin: "assistant" });
      const started = await c.nextAsk();
      expect(reasonsOf(started)).toMatchObject({ ownerRisk: "starts another agent" });
      c.answer(started, "allow_once");
      await turn.done;
      if (card !== undefined) {
        const ask = await c.nextAsk();
        expect(reasonsOf(ask)).toMatchObject({ ownerRisk: expect.stringContaining(card) });
        await until(() => listPending(c.dir).length === 1);
        expect(assistantMayAnswer(listPending(c.dir)[0]!, undefined, c.dir).ok).toBe(false);
        c.answer(ask, "reject_once");
      }
      expect(await c.childTold(0)).toBe(card === undefined ? "allow" : "deny");
      expect(c.asks()).toHaveLength(card === undefined ? 1 : 2);
    }, T);
  }

  test(`${mode}: the same calls written in the session's own topic ask for every change`, async () => {
    const c = await begunByAssistant(mode);
    for (const i of [...ROUTINE.keys(), ...[0, 1, 2, 4, 5].map((n) => n + ROUTINE.length)]) {
      const turn = c.telegram(`own ${i}`);
      const ask = await c.nextAsk();
      expect(reasonsOf(ask)).toMatchObject({ startedFrom: "telegram" });
      c.answer(ask, "reject_once");
      await turn.done;
    }
    expect(existsSync(path.join(c.h.projectDir, "x"))).toBe(false);
  }, T);
}

test("in a session set to ask, work the assistant passed on asks as typed work does, and the assistant may answer what it may answer", async () => {
  const c = await begunByAssistant("ask", { script: { tests: shell("bun test") } });
  const turn = c.marked("tests", { source: "assistant", workOrigin: "assistant" });
  const ask = await c.nextAsk();
  await until(() => listPending(c.dir).length === 1);
  const row = listPending(c.dir)[0]!;
  expect(row.operatorOnly).toBeUndefined();
  // The assistant answers it before the owner is shown a card (assistant-hold.ts).
  expect(row.ownerAsked).toBe(true);
  expect(assistantMayAnswer(row, undefined, c.dir)).toEqual({ ok: true });
  c.answer(ask, "reject_once");
  await turn.done;
}, T);

test("a rights file that keeps a kind of request for the owner wins over Trust", async () => {
  const c = await begunByAssistant("trust");
  ensureAssistantDir(c.dir);
  writeFileSync(assistantRightsPath(c.dir), JSON.stringify({ version: 1, classes: { "project-shell": "never" } }), { mode: 0o444 });
  const turn = c.marked("own 0", { source: "assistant", workOrigin: "assistant" });
  const ask = await c.nextAsk();
  expect(reasonsOf(ask)).toMatchObject({ ownerRisk: expect.stringContaining("your rights file") });
  c.answer(ask, "reject_once");
  await turn.done;
  await c.marked("own 1", { source: "assistant", workOrigin: "assistant" }).done;
  expect(c.asks()).toHaveLength(1);
}, T);

test("in a session set to ask a managed start is refused before anyone is asked, as it was", async () => {
  const c = await connect({ mode: "ask", script: { "start a child": managed() } });
  await c.telegram("start a child").done;
  expect(c.asks()).toHaveLength(0);
  expect(c.spawn.calls).toHaveLength(0);
}, T);

test("a child's question nobody answers is denied after the Telegram turn's own wait, and its card and the topic are told", async () => {
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, assistant: { env: { KERYX_ASSISTANT: "0" }, permissionWaitMs: 400 } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  expect(await c.childTold(0)).toBe("deny");
  await until(() => c.h.frames.some((frame) => frame.method === "$/cancel_request" && JSON.stringify(frame.params).includes(JSON.stringify(childAsk.id))));
  expect(c.topic.some((text) => text.includes("was not answered in time"))).toBe(true);
  expect(claudeAnswers(c.spawn.calls[0]!).get("request-0")?.message).toContain("nobody answered");
  // An answer that comes now changes nothing.
  c.answer(childAsk, "allow_once");
  await Bun.sleep(20);
  expect(claudeAnswers(c.spawn.calls[0]!).get("request-0")?.behavior).toBe("deny");
}, T);

for (const [what, begin] of [
  ["a turn that takes over a Telegram child's answer", async (c: Connected) => {
    const turn = c.telegram("start a child");
    c.answer(await c.nextAsk(), "allow_once");
    await turn.done;
    c.answer(await c.nextAsk(), "allow_once");
  }],
  ["work the assistant passed on from Telegram", async (c: Connected) => { c.marked("work", { source: "assistant", workOrigin: "telegram" }); }],
] as const) {
  test(`${what} waits for its question as a Telegram turn does, and no longer`, async () => {
    const c = await connect({ mode: "trust", script: { "start a child": managed(), work: shell(STATUS) }, onChild: (n) => (n === 0 ? shell(STATUS) : undefined), assistant: { env: { KERYX_ASSISTANT: "0" }, permissionWaitMs: 600 } });
    await begin(c);
    const ask = await c.nextAsk();
    expect(commandOf(ask)).toBe(STATUS);
    await until(() => c.h.frames.some((frame) => frame.method === "$/cancel_request" && JSON.stringify(frame.params).includes(JSON.stringify(ask.id))));
    await until(() => callsOf(c.h.frames, "shell_exec").updates.some((update) => update.status === "failed"));
    expect(ranStatus(c.h.frames)).toBe(false);
  }, T);
}

test("the owner alone answers what work from Telegram asks, wherever it runs, and what typed work asks is as it was", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-work-origin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await connect({ mode: "ask", script: { work: shell(STATUS) }, assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } });
  const held: unknown[] = [];
  for (const workOrigin of ["telegram", "session"]) {
    const turn = c.marked("work", { source: "assistant", workOrigin });
    const ask = await c.nextAsk();
    await until(() => listPending(dir).length === 1);
    held.push(listPending(dir)[0]!.operatorOnly);
    c.answer(ask, "reject_once");
    await turn.done;
    await until(() => listPending(dir).length === 0);
  }
  expect(held).toEqual([true, undefined]);
}, T);

test("a child's question can be answered where the turn's are, and the first answer closes the card", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-work-origin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  await until(() => listPending(dir).some((row) => JSON.stringify(row.args).includes("touch child-1")));
  const row = listPending(dir).find((pending) => JSON.stringify(pending.args).includes("touch child-1"))!;
  // It is a child's text: the operator is told so, and only the operator answers it.
  expect(row).toMatchObject({ tool: "shell_exec", untrustedOrigin: true, reason: "@claude-1: run touch child-1" });
  resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
  expect(await c.childTold(0)).toBe("allow");
  await until(() => c.h.frames.some((frame) => frame.method === "$/cancel_request" && JSON.stringify(frame.params).includes(JSON.stringify(childAsk.id))));
}, T);

test("a child's edit comes to the owner's card as an edit, with what it changes", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-work-origin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, childWrites: { file: "notes.txt", content: "one line\n" }, assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  await until(() => listPending(dir).some((row) => row.tool === "apply_patch"));
  const row = listPending(dir).find((pending) => pending.tool === "apply_patch")!;
  expect(row).toMatchObject({ kind: "edit", untrustedOrigin: true });
  expect((JSON.parse(String(row.args)) as { patch: string }).patch).toContain("+++ b/notes.txt\n@@ -0,0 +1,1 @@\n+one line\n");
  c.answer(childAsk, "reject_once");
  expect(await c.childTold(0)).toBe("deny");
}, T);

test("a child's edit keryx cannot be sure of is still an edit on the owner's card, shown as the child wrote it", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-work-origin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, childWrites: { file: "missing.txt", edits: "not there", content: "new" }, assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  await until(() => listPending(dir).some((row) => row.tool === "Edit"));
  const row = listPending(dir).find((pending) => pending.tool === "Edit")!;
  expect(row.kind).toBe("edit");
  expect(String(row.args)).toContain("not there");
  c.answer(childAsk, "reject_once");
  expect(await c.childTold(0)).toBe("deny");
}, T);

test("stopping the child withdraws its open question", async () => {
  const c = await connect({ mode: "trust", script: { "start a child": managed() } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  const [runId] = childIds(c.h.frames);
  c.h.request(M.childStop, { sessionId: c.sessionId, runId });
  await until(() => c.h.frames.some((frame) => frame.method === "$/cancel_request" && JSON.stringify(frame.params).includes(JSON.stringify(childAsk.id))));
  expect(claudeAnswers(c.spawn.calls[0]!).get("request-0")?.behavior).not.toBe("allow");
}, T);

test("a request of a child of work typed in Desktop is told in the attached topic as well", async () => {
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, topicAsks: true, childRuns: "sudo touch typed" });
  const id = c.h.prompt(c.sessionId, "start a child");
  const childAsk = await c.nextAsk();
  await c.h.waitFor((frame) => frame.id === id && frame.method === undefined);
  await until(() => c.topic.some((line) => line.startsWith("A permission request waits in Keryx Desktop.")));
  expect(c.topic.join("\n")).not.toContain("touch typed");
  c.answer(childAsk, "allow_once");
  expect(await c.childTold(0)).toBe("allow");
}, T);

test("a press that reaches the server after Detach allows nothing, and Desktop still can", async () => {
  const c = await connect({ mode: "ask", script: { "make it": ["shell_exec", { command: "touch late" }] }, topicAsks: true });
  // Typed in Desktop: Detach stops a turn that came from the topic, but not this one.
  const id = c.h.prompt(c.sessionId, "make it");
  const ask = await c.nextAsk();
  await until(() => c.cards.length > 0);
  const detach = c.h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "detach", sessionId: c.sessionId });
  await c.h.waitFor((frame) => frame.id === detach);
  expect(c.cards[0]!.claim("allow")).toBe(false);
  expect(existsSync(path.join(c.h.projectDir, "late"))).toBe(false);
  c.answer(ask, "allow_once");
  await c.h.waitFor((frame) => frame.id === id && frame.method === undefined);
  expect(existsSync(path.join(c.h.projectDir, "late"))).toBe(true);
}, T);

test("a child that starts another agent gets no buttons in the topic, which says that the request waits; the assistant sees it as a launch", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-work-origin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, topicAsks: true, childRuns: "hc run --bg claude", assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 5, deadlineMs: 10_000 } });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  await until(() => c.topic.some((line) => line.includes("It starts another agent.")));
  expect(c.cards.some((card) => card.prompt.includes("hc run"))).toBe(false);
  expect(c.topic.join("\n")).not.toContain("hc run");
  await until(() => listPending(dir).some((row) => String(row.args).includes("hc run")));
  expect(listPending(dir).find((row) => String(row.args).includes("hc run"))!.class).toBe("agent-launch-unbounded");
  c.answer(childAsk, "reject_once");
  expect(await c.childTold(0)).toBe("deny");
}, T);

/** The run ids of the managed children the client was shown. */
function childIds(frames: readonly Frame[]): string[] {
  const ids = frames
    .map((frame) => (frame.params as { event?: { id?: string; managed?: boolean } } | undefined)?.event)
    .flatMap((event) => (event?.managed === true && event.id !== undefined ? [event.id] : []));
  return [...new Set(ids)];
}

test("a child's question gets buttons in the topic, says whose it is, and an Allow there runs the child's command", async () => {
  const c = await connect({ mode: "trust", script: { "start a child": managed() }, topicAsks: true });
  const turn = c.telegram("start a child");
  c.answer(await c.nextAsk(), "allow_once");
  await turn.done;
  const childAsk = await c.nextAsk();
  await until(() => c.cards.some((card) => card.prompt.includes("touch child-1")));
  const card = c.cards.find((shown) => shown.prompt.includes("touch child-1"))!;
  expect(card.prompt).toStartWith("@claude-1, a child agent, wants to run a command.\nIt follows text from outside (a page, a tool or a child agent). Check it with care.\nOther arguments:\n");
  // The folder it runs in is part of what is allowed.
  expect(card.prompt).toMatch(/\| .*cwd.*\n(\| .*\n)*\ntouch child-1$/);
  // Its request has a limit of its own and is denied then, so the topic must not send the reader to Desktop.
  expect(card).toMatchObject({ denyOnly: false, ms: 300_000, openInDesktop: false, inDesktop: true });
  expect(card.claim("allow")).toBe(true);
  expect(await c.childTold(0)).toBe("allow");
  expect(card.claim("deny")).toBe(false);
  await until(() => c.h.frames.some((frame) => frame.method === "$/cancel_request" && JSON.stringify(frame.params).includes(JSON.stringify(childAsk.id))));
}, T);
