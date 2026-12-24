// What the assistant chat says about where work began, over the real `keryx acp --profile assistant` server: every text it
// passes to a project's session carries it. What the owner writes to the assistant keeps the mode and asks about what risks
// something, the chat's own calls and its subagents' included; what they only forwarded asks for everything.
// The project session's half (what it does with the word) is in `work-origin.server.test.ts`.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { queueIncoming } from "../assistant/chat-mailbox";
import { FORWARDED_TAG } from "../assistant/forwarded-message";
import { registerProject } from "../lib/project-registry";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "./assistant-project-replies";
import { ASSISTANT_SEND_TO_PROJECT_CAPABILITY } from "./assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS as M } from "./profile";
import { ACP_CLIENT_METHODS } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound, type Round } from "./shell-profile.test-helpers";

const T = 60_000;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  removeFixtureFiles();
});

const send = (id: string, text: string, over: Record<string, unknown> = {}): Round => toolRound(id, "project_session_send", { project: "alpha", text, ...over });
const isAsk = (frame: Frame): boolean => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission;
/** Every text the chat passed on: what it was, and where keryx said it began. */
const passedOn = (frames: readonly Frame[]) =>
  frames.filter((f) => f.method === M.assistantSendToProject).map((f) => { const p = f.params as Record<string, unknown>; return [p["text"], p["workOrigin"]]; });

/** A Trust chat with project `alpha`; `service`: its client is the assistant service; `base`: an earlier chat's folders. Every card is allowed. */
async function chat(rounds: readonly Round[], options: { service?: boolean; inbox?: boolean; answer?: "allow_once" | "reject_once"; base?: string } = {}) {
  const base = options.base ?? realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-assistant-origin-")));
  const configDir = path.join(base, "config");
  const dir = path.join(base, "keryx");
  const alpha = path.join(base, "alpha");
  for (const made of [configDir, dir, path.join(alpha, ".metaproject")]) mkdirSync(made, { recursive: true });
  expect(registerProject(alpha, { dir: configDir, displayName: "alpha" }).ok).toBe(true);
  const model = recordingProvider(rounds);
  const h = shellHarness({
    storedMode: "trust",
    clientCapabilities: { _meta: { keryx: {
      [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true, operatorCards: true, terminal: true,
      ...(options.service === true ? { assistantService: true } : {}), ...(options.inbox === true ? { assistantIncoming: true } : {}),
    } } },
    serverOptions: {
      profile: "assistant",
      // A provider keryx routes subagents to, named only: no call leaves the process.
      providerId: "ollama",
      modelId: "fixture",
      provider: model.provider,
      assistantWorkspace: path.join(base, "workspace"),
      shellConfigDir: configDir,
      assistantSessionFeed: { remote: () => [], leases: () => [], presence: () => [] },
      assistant: { env: {}, dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 },
    },
  });
  cleanups.push(async () => {
    await h.end();
    rmSync(base, { recursive: true, force: true });
  });
  await h.initialize();
  const { sessionId } = await h.newSession();
  const answered = new Set<unknown>();
  /** Runs until `done`, taking every text passed on and allowing every card. */
  const until = async (done: (f: Frame) => boolean): Promise<void> => {
    for (;;) {
      const next = await h.waitFor((f) => !answered.has(f) && (done(f) || f.method === M.assistantSendToProject || isAsk(f)));
      answered.add(next);
      if (done(next)) return;
      h.respond(next.id, { result: isAsk(next) ? { outcome: { outcome: "selected", optionId: options.answer ?? "allow_once" } } : { opened: true, sessionId: "alpha-s1" } });
    }
  };
  let turns = 0;
  return {
    h, base, dir, sessionId, requests: model.requests,
    prompt: async (text: string, keryx?: Record<string, unknown>): Promise<void> => {
      const id = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text }], ...(keryx === undefined ? {} : { _meta: { keryx } }) });
      await until((f) => f.id === id && f.method === undefined);
    },
    /** Alpha's reply to the `n`-th text, and the turn it starts. */
    reply: async (n: number): Promise<void> => {
      const sent = h.frames.filter((f) => f.method === M.assistantSendToProject)[n]!;
      h.notify(M.assistantProjectReply, { requestId: sent.id, status: "answered", projectSessionId: "alpha-s1", text: "Done." });
      turns += 1;
      const finished = (): number => h.frames.filter((f) => (f.params as { update?: { phase?: string } } | undefined)?.update?.phase === "finished").length;
      await until(() => finished() >= turns);
    },
    asks: () => h.frames.filter(isAsk),
  };
}

test("a Telegram message's text to a project says so, a new session's too, and the assistant's own read raises no question", async () => {
  const c = await chat([toolRound("list", "projects_list", {}), send("a", "run the tests"), send("b", "start over", { newSession: true }), toolRound("own", "shell_exec", { command: "ls" }), textRound("Sent.")]);
  await c.prompt("run alpha's tests", { incomingId: "in-1" });
  expect(passedOn(c.h.frames)).toEqual([["run the tests", "assistant"], ["start over", "assistant"]]);
  expect(callsOf(c.h.frames, "shell_exec").updates.at(-1)?.status).toBe("completed");
  // Opening the new session raises none either, also after the projects were looked up: the owner's own message, in Trust.
  expect(c.asks()).toEqual([]);
}, T);

test("a new session still takes its card in Ask, for a message typed in the app, and after outside text was read", async () => {
  const open = (id: string) => send(id, "start over", { newSession: true });
  const c = await chat([open("a"), textRound("Sent."), send("b", "run the tests"), textRound("Sent."), open("c"), textRound("Sent."), open("d"), textRound("Sent.")]);
  await c.prompt("typed in the app");
  expect(c.asks()).toHaveLength(1);
  await c.prompt("run alpha's tests", { incomingId: "in-1" });
  // Alpha's reply is outside text: what it leads to is not what the owner wrote.
  await c.reply(1);
  expect(c.asks()).toHaveLength(2);
  const mode = c.h.request("session/set_mode", { sessionId: c.sessionId, modeId: "ask" });
  await c.h.waitFor((f) => f.id === mode);
  await c.prompt("a new one, please", { incomingId: "in-2" });
  expect(c.asks()).toHaveLength(3);
}, T);

test("the background chat keeps the mode its owner chose over a restart, and Telegram's work gets Trust at most", async () => {
  const modes = (frames: readonly Frame[]) => frames.filter((f) => f.method === M.assistantSendToProject).map((f) => (f.params as { mode?: string }).mode);
  const first = await chat([], { service: true });
  const set = first.h.request("session/set_mode", { sessionId: first.sessionId, modeId: "auto" });
  await first.h.waitFor((f) => f.id === set);
  await first.h.end();
  const c = await chat([send("a", "one"), textRound("ok"), send("b", "two"), textRound("ok")], { service: true, base: first.base });
  await c.prompt("from the topic", { unwatched: true, workOrigin: "assistant" });
  await c.prompt("typed before its app left", { unwatched: true, workOrigin: "session" });
  expect(modes(c.h.frames)).toEqual(["trust", "auto"]);
  await c.h.end();
  // A chat Desktop runs itself gets its mode from Desktop.
  const own = await chat([send("a", "one"), textRound("ok")], { base: first.base });
  await own.prompt("typed");
  expect(modes(own.h.frames)).toEqual(["trust"]);
}, T);

test("the model is told the mode each turn runs in: the chat's own, Trust at most for a Telegram message, Ask for a forwarded one", async () => {
  const c = await chat(Array.from({ length: 4 }, () => textRound("ok")));
  await c.prompt("typed in Trust");
  const set = c.h.request("session/set_mode", { sessionId: c.sessionId, modeId: "auto" });
  await c.h.waitFor((f) => f.id === set);
  await c.prompt("typed in Auto");
  await c.prompt("from the topic", { incomingId: "in-1" });
  await c.prompt(`look at this\n${FORWARDED_TAG}\nforwarded words`, { incomingId: "in-2" });
  const told = c.requests.map((request) => /This turn runs in (\w+) mode\./.exec(request.systemInstruction)?.[1]);
  expect(told).toEqual(["Trust", "Auto", "Trust", "Ask"]);
  // Only a turn held below the chat's mode says that switching would not help.
  expect(c.requests.map((request) => request.systemInstruction.includes("The chat itself is in Auto mode"))).toEqual([false, false, true, true]);
}, T);

test("a message typed in the app keeps today's word, and so does what follows it", async () => {
  const c = await chat([send("a", "run the tests"), textRound("Sent."), send("b", "now the lint"), textRound("Sent.")]);
  await c.prompt("run alpha's tests");
  await c.reply(0);
  expect(passedOn(c.h.frames)).toEqual([["run the tests", "session"], ["now the lint", "session"]]);
}, T);

test("the turn a project's reply starts goes on as its send began, and the owner's next typed message does not", async () => {
  const c = await chat([send("a", "run the tests"), textRound("Sent."), send("b", "fix them"), textRound("Sent."), send("c", "typed"), textRound("Sent.")]);
  await c.prompt("run alpha's tests", { incomingId: "in-1" });
  await c.reply(0);
  await c.prompt("one more thing");
  expect(passedOn(c.h.frames)).toEqual([["run the tests", "assistant"], ["fix them", "assistant"], ["typed", "session"]]);
}, T);

test("an app that does not name the message it was handed is told by its text, once", async () => {
  const c = await chat([send("a", "one"), textRound("Sent."), send("b", "two"), textRound("Sent.")], { inbox: true });
  queueIncoming(c.dir, "run alpha's tests", Date.now());
  const handed = await c.h.waitFor((f) => f.method === M.assistantIncoming);
  c.h.respond(handed.id, { result: { accepted: true } });
  await c.prompt("run alpha's tests");
  await c.prompt("run alpha's tests");
  expect(passedOn(c.h.frames)).toEqual([["one", "assistant"], ["two", "session"]]);
}, T);

test("the assistant service says where its turns began; when it does not, the work asks", async () => {
  const c = await chat([send("a", "one"), textRound("ok"), send("b", "two"), textRound("ok"), send("c", "three"), textRound("ok")], { service: true });
  await c.prompt("from the topic", { unwatched: true, workOrigin: "telegram" });
  await c.prompt("typed before its app left", { unwatched: true, workOrigin: "session" });
  await c.prompt("kept by an older service", { unwatched: true });
  expect(passedOn(c.h.frames)).toEqual([["one", "telegram"], ["two", "session"], ["three", "unknown"]]);
}, T);

test("a message forwarded in Telegram cannot set up an unattended run that acts unasked", async () => {
  const schedule = { name: "nightly", cadence: "daily at 09:00", prompt: "tidy up", permissionMode: "auto", project: "alpha" };
  const c = await chat([toolRound("a", "schedule_create", schedule), textRound("Refused."), toolRound("b", "schedule_create", schedule), textRound("ok")]);
  await c.prompt(`${FORWARDED_TAG} tidy alpha up every night`, { incomingId: "in-1" });
  const refusal = String(callsOf(c.h.frames, "schedule_create").updates.at(-1)?.rawOutput ?? "");
  expect(refusal).toContain("an unattended run in auto mode acts without asking");
  expect(c.asks()).toHaveLength(0);
}, T);

test("a keryx opened from a Telegram message's turn asks, whatever the chat's mode", async () => {
  const c = await chat([toolRound("a", "shell_exec", { command: "keryx shell" }), textRound("ok"), toolRound("b", "shell_exec", { command: "keryx shell" }), textRound("ok")]);
  await c.prompt("open one", { incomingId: "in-1" });
  await c.prompt("open one");
  const opened = c.h.frames.filter((f) => f.method === M.delegateTerminal).map((f) => (f.params as { argv: string[] }).argv.at(-1));
  expect(opened).toEqual(["--ask", "--trust"]);
}, T);

test("a new session opened for a Telegram message in the chat's Trust mode asks before a command that deletes, and the card says why", async () => {
  const c = await chat([send("a", "make a file", { newSession: true }), textRound("Sent.")]);
  await c.prompt("make a file in alpha, in a new session", { incomingId: "in-1" });
  const passed = c.h.frames.find((f) => f.method === M.assistantSendToProject)!.params as { text: string; newSession: boolean; mode: string; workOrigin: string };
  expect(passed).toMatchObject({ newSession: true, mode: "trust" });

  // What Desktop does with it: a session of its own, in the chat's mode, given the text with both marks.
  const command = "rm from-assistant.txt";
  const project = shellHarness({ rounds: [toolRound("run", "shell_exec", { command }), textRound("Not done.")] });
  cleanups.push(() => project.end());
  await project.initialize();
  const { sessionId } = await project.newSession();
  const moded = project.request("session/set_mode", { sessionId, modeId: passed.mode });
  await project.waitFor((f) => f.id === moded);
  const id = project.request("session/prompt", { sessionId, prompt: [{ type: "text", text: passed.text }], _meta: { keryx: { source: "assistant", workOrigin: passed.workOrigin } } });
  const first = await project.waitFor((f) => isAsk(f) || (f.id === id && f.method === undefined));
  expect(isAsk(first)).toBe(true);
  const { toolCall } = first.params as { toolCall: { rawInput: unknown; _meta: { keryx: { reasons: unknown } } } };
  expect(toolCall.rawInput).toEqual({ command });
  expect(toolCall._meta.keryx.reasons).toEqual({ startedFrom: "assistant", ownerRisk: "deletes files" });
  project.respond(first.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await project.waitFor((f) => f.id === id && f.method === undefined);
}, T);

test("a text the assistant sent is never a command, however an older Desktop sends it; the operator's own is", async () => {
  const project = shellHarness({ rounds: [textRound("I cannot change that.")] });
  cleanups.push(() => project.end());
  await project.initialize();
  const { sessionId } = await project.newSession();
  const say = async (meta?: Record<string, unknown>): Promise<string> => {
    const from = project.frames.length;
    const id = project.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "/mode auto" }], ...(meta === undefined ? {} : { _meta: { keryx: meta } }) });
    await project.waitFor((f) => f.id === id && f.method === undefined);
    return JSON.stringify(project.frames.slice(from));
  };
  const passed = await say({ source: "assistant", workOrigin: "assistant" });
  expect(passed).toContain("I cannot change that.");
  expect(passed).not.toContain("current_mode_update");
  expect(await say()).toContain("current_mode_update");
}, T);

const patchOf = (file: string): string => `diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+new\n`;
const ROUTINE: readonly (readonly [string, unknown])[] = [["shell_exec", { command: "touch x" }], ["apply_patch", { patch: patchOf("a.ts") }], ["shell_exec", { command: "bun test" }]];
const RISKY: readonly (readonly [string, unknown])[] = [
  ["shell_exec", { command: "rm x" }],
  ["shell_exec", { command: "git push" }],
  ["shell_exec", { command: "cat .env" }],
  ["apply_patch", { patch: patchOf("package.json") }],
  ["shell_exec", { command: "claude -p x" }],
];

for (const [route, service, meta] of [
  ["a message in the topic", false, { incomingId: "in-1" }],
  ["a turn the service took from its queue", true, { unwatched: true, workOrigin: "assistant" }],
] as const) {
  for (const by of ["the chat", "its subagent"] as const) {
    test(`${route}, ${by} itself: routine calls raise no card, each risky one raises one with its reason`, async () => {
      const round = ([tool, input]: readonly [string, unknown], i: number): Round[] =>
        by === "the chat" ? [toolRound(`c${i}`, tool, input), textRound("ok")] : [toolRound(`s${i}`, "spawn_subagent", { task: "do it", label: `h${i}`, mode: "general" }), toolRound(`c${i}`, tool, input), textRound("done"), textRound("ok")];
      const calls = [...ROUTINE, ...RISKY];
      const c = await chat(calls.flatMap(round), { service, answer: "reject_once" });
      for (const [i] of calls.entries()) {
        await c.prompt(`do ${i}`, meta);
        expect(c.asks()).toHaveLength(Math.max(0, i + 1 - ROUTINE.length));
      }
      for (const ask of c.asks()) expect(JSON.stringify(ask.params)).toContain('"ownerRisk":"');
    }, T);
  }
}

test("a forwarded message's instruction raises one card, a routine one's too, and what it passes on asks for everything", async () => {
  const c = await chat([toolRound("a", "shell_exec", { command: "touch x" }), textRound("ok"), send("b", "go"), textRound("ok")]);
  await c.prompt(`${FORWARDED_TAG} make x`, { incomingId: "in-1" });
  expect(c.asks()).toHaveLength(1);
  await c.prompt(`${FORWARDED_TAG} tell alpha`, { incomingId: "in-2" });
  expect(passedOn(c.h.frames)).toEqual([["go", "telegram"]]);
}, T);

test("work typed in the app keeps the chat's mode", async () => {
  const c = await chat([toolRound("a", "shell_exec", { command: "touch x && rm x" }), textRound("ok")]);
  await c.prompt("make and remove it");
  expect(c.asks()).toHaveLength(0);
}, T);
