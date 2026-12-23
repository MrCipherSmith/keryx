// What the assistant chat says about where work began, over the real `keryx acp --profile assistant` server: every text it
// passes to a project's session carries it, and work that began with a Telegram message is held to asking wherever it goes.
// The project session's half (what it does with the word) is in `work-origin.server.test.ts`.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { queueIncoming } from "../assistant/chat-mailbox";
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

/** A Trust chat with project `alpha`; `service`: its client is the assistant service. Every card is allowed. */
async function chat(rounds: readonly Round[], options: { service?: boolean; inbox?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-assistant-origin-")));
  const configDir = path.join(base, "config");
  const dir = path.join(base, "keryx");
  const alpha = path.join(base, "alpha");
  for (const made of [configDir, dir, path.join(alpha, ".metaproject")]) mkdirSync(made, { recursive: true });
  expect(registerProject(alpha, { dir: configDir, displayName: "alpha" }).ok).toBe(true);
  const h = shellHarness({
    storedMode: "trust",
    clientCapabilities: { _meta: { keryx: {
      [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true, operatorCards: true, terminal: true,
      ...(options.service === true ? { assistantService: true } : {}), ...(options.inbox === true ? { assistantIncoming: true } : {}),
    } } },
    serverOptions: {
      profile: "assistant",
      provider: recordingProvider(rounds).provider,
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
      h.respond(next.id, { result: isAsk(next) ? { outcome: { outcome: "selected", optionId: "allow_once" } } : { opened: true, sessionId: "alpha-s1" } });
    }
  };
  let turns = 0;
  return {
    h, dir, sessionId,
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
  const c = await chat([toolRound("own", "shell_exec", { command: "ls" }), send("a", "run the tests"), send("b", "start over", { newSession: true }), textRound("Sent.")]);
  await c.prompt("run alpha's tests", { incomingId: "in-1" });
  expect(passedOn(c.h.frames)).toEqual([["run the tests", "telegram"], ["start over", "telegram"]]);
  expect(callsOf(c.h.frames, "shell_exec").updates.at(-1)?.status).toBe("completed");
  // Only the new session's own card, which the operator has in every mode.
  expect(c.asks().map((ask) => JSON.stringify(ask.params)).filter((ask) => ask.includes('"ls"'))).toEqual([]);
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
  expect(passedOn(c.h.frames)).toEqual([["run the tests", "telegram"], ["fix them", "telegram"], ["typed", "session"]]);
}, T);

test("an app that does not name the message it was handed is told by its text, once", async () => {
  const c = await chat([send("a", "one"), textRound("Sent."), send("b", "two"), textRound("Sent.")], { inbox: true });
  queueIncoming(c.dir, "run alpha's tests", Date.now());
  const handed = await c.h.waitFor((f) => f.method === M.assistantIncoming);
  c.h.respond(handed.id, { result: { accepted: true } });
  await c.prompt("run alpha's tests");
  await c.prompt("run alpha's tests");
  expect(passedOn(c.h.frames)).toEqual([["one", "telegram"], ["two", "session"]]);
}, T);

test("the assistant service says where its turns began; when it does not, the work asks", async () => {
  const c = await chat([send("a", "one"), textRound("ok"), send("b", "two"), textRound("ok"), send("c", "three"), textRound("ok")], { service: true });
  await c.prompt("from the topic", { unwatched: true, workOrigin: "telegram" });
  await c.prompt("typed before its app left", { unwatched: true, workOrigin: "session" });
  await c.prompt("kept by an older service", { unwatched: true });
  expect(passedOn(c.h.frames)).toEqual([["one", "telegram"], ["two", "session"], ["three", "unknown"]]);
}, T);

test("a Telegram message cannot set up an unattended run that acts unasked", async () => {
  const schedule = { name: "nightly", cadence: "daily at 09:00", prompt: "tidy up", permissionMode: "auto", project: "alpha" };
  const c = await chat([toolRound("a", "schedule_create", schedule), textRound("Refused."), toolRound("b", "schedule_create", schedule), textRound("ok")]);
  await c.prompt("tidy alpha up every night", { incomingId: "in-1" });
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

test("a new session opened for a Telegram message in the chat's Trust mode asks before its command, and the card says why", async () => {
  const c = await chat([send("a", "make a file", { newSession: true }), textRound("Sent.")]);
  await c.prompt("make a file in alpha, in a new session", { incomingId: "in-1" });
  const passed = c.h.frames.find((f) => f.method === M.assistantSendToProject)!.params as { text: string; newSession: boolean; mode: string; workOrigin: string };
  expect(passed).toMatchObject({ newSession: true, mode: "trust" });

  // What Desktop does with it: a session of its own, in the chat's mode, given the text with both marks.
  const command = "touch from-assistant.txt && ls";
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
  expect(toolCall._meta.keryx.reasons).toEqual({ startedFrom: "telegram" });
  expect(existsSync(path.join(project.projectDir, "from-assistant.txt"))).toBe(false);
  project.respond(first.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await project.waitFor((f) => f.id === id && f.method === undefined);
  expect(existsSync(path.join(project.projectDir, "from-assistant.txt"))).toBe(false);
}, T);
