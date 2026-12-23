// A project session's reply after the assistant chat's process restarted. The process that sent the text is the one Keryx
// Desktop reports to, so the next one reads the reply from the session's own files. The project session here is a real
// `keryx acp` of the shell profile; Desktop is the test, which takes the send and gives the text to that session.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AWAITED_REPLIES_MAX, AWAITED_REPLY_TRIES_MAX, type AwaitedReply, keepAwaitedReply, readAwaitedReplies, takeAwaitedReplies, updateAwaitedReply } from "../assistant/awaited-replies";
import { saveAssistantTelegramConfig } from "../assistant/config-write";
import { listDoneCards } from "../assistant/done-card";
import { readErrand, startErrand } from "../assistant/errands";
import { assistantDirPath } from "../assistant/paths";
import { TELEGRAM } from "../assistant/telegram.test-helpers";
import type { NormalizedMessage, NormalizedRequest, ProviderPort } from "../harness/provider/types";
import { registerProject } from "../lib/project-registry";
import { until } from "../remote/remote.test-helpers";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY, type ProjectReply } from "./assistant-project-replies";
import { ReplyRecovery, replyInHistory } from "./assistant-reply-recovery";
import { ASSISTANT_SEND_TARGET_SESSION_CAPABILITY, ASSISTANT_SEND_TO_PROJECT_CAPABILITY } from "./assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "./protocol";
import { sessionDir } from "../session/paths";
import { resolveProjectRoot } from "../session";
import { recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const T = 60_000;
const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const REPLY = KERYX_ACP_EXTENSION_METHODS.assistantProjectReply;
const TEXT = "run the tests and tell me the result";
const PASSED = "All 214 tests pass.";

let base: string;
let dir: string;
let alpha: string;
const open: ShellHarness[] = [];
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-reply-restart-")));
  dir = path.join(base, "broker");
  alpha = path.join(base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
});
afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
  removeFixtureFiles();
  rmSync(base, { recursive: true, force: true });
});
const end = async (h: ShellHarness): Promise<void> => {
  open.splice(open.indexOf(h), 1);
  await h.end();
};

/** `provider`, whose every answer waits for `gate` or for the turn's stop. */
const gatedBy = (gate: Promise<void>, provider: ProviderPort): ProviderPort => ({
  ...provider,
  stream: (request, options) =>
    (async function* () {
      const { signal } = options;
      await Promise.race([gate, new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }))]);
      if (signal?.aborted !== true) yield* provider.stream(request, options);
    })(),
});

/** One process of the assistant chat, over the same files each time. */
function chatProcess(rounds: readonly Round[], env: Record<string, string> = {}, seams: { shutdown?: AbortSignal; until?: Promise<void> } = {}): { h: ShellHarness; requests: NormalizedRequest[] } {
  const configDir = path.join(base, "config");
  mkdirSync(configDir, { recursive: true });
  registerProject(alpha, { dir: configDir, displayName: "alpha" });
  const { provider, requests } = recordingProvider(rounds);
  const h = shellHarness({
    clientCapabilities: { _meta: { keryx: { [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_SEND_TARGET_SESSION_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true } } },
    serverOptions: {
      profile: "assistant",
      provider: seams.until === undefined ? provider : gatedBy(seams.until, provider),
      ...(seams.shutdown === undefined ? {} : { shutdown: seams.shutdown }),
      assistantWorkspace: path.join(base, "assistant"),
      shellConfigDir: configDir,
      dataDir: path.join(base, "data"),
      assistantSessionFeed: { remote: () => [], leases: () => [], presence: () => [] },
      assistant: { dir, env: { KERYX_HOME: path.join(base, "home"), KERYX_ASSISTANT_ERRANDS: "1", ...env }, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 },
    },
  });
  open.push(h);
  return { h, requests };
}

/** A project session as Keryx Desktop runs it; its model answers once `finish` is called. */
async function projectSession() {
  let finish = (): void => undefined;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const { provider } = recordingProvider([textRound(PASSED)]);
  const h = shellHarness({ serverOptions: { profile: "shell", provider: gatedBy(gate, provider), dataDir: path.join(base, "data") } });
  open.push(h);
  await h.initialize();
  const id = h.request("session/new", { cwd: alpha, mcpServers: [] });
  const sessionId = String((await h.waitFor((f) => f.id === id)).result?.["sessionId"]);
  const take = (text: string): number => h.request("session/prompt", { sessionId, prompt: [{ type: "text", text }], _meta: { keryx: { source: "assistant" } } });
  return { h, sessionId, finish, take };
}

const followUps = (h: ShellHarness): number => updates(h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).filter((u) => u["phase"] === "finished").length;
const load = async (h: ShellHarness, sessionId: string): Promise<void> => {
  await h.initialize();
  const id = h.request("session/load", { sessionId, cwd: h.projectDir, mcpServers: [] });
  expect((await h.waitFor((f) => f.id === id)).error).toBeUndefined();
};
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The chat sends `TEXT` to the project's session, which starts working on it; then the chat's process stops. */
async function sentThenStopped(options: { errand?: string; env?: Record<string, string> } = {}) {
  const project = await projectSession();
  const { h } = chatProcess([toolRound("c1", "project_session_send", { project: "alpha", text: TEXT, ...(options.errand === undefined ? {} : { errand: options.errand }) }), textRound("Sent; I will report the result.")], options.env);
  await h.initialize();
  const { sessionId } = await h.newSession();
  const mode = h.request("session/set_mode", { sessionId, modeId: "trust" });
  await h.waitFor((f) => f.id === mode);
  const prompt = h.prompt(sessionId, "have alpha run the tests");
  const send = await h.waitFor((f) => f.method === SEND);
  const turn = project.take(TEXT);
  h.respond(send.id, { result: { opened: true, sessionId: project.sessionId, title: "tests" } });
  await h.waitFor((f) => f.id === prompt && f.method === undefined);
  const requestId = String(send.id);
  expect(readAwaitedReplies(dir)).toMatchObject([{ requestId, chatSession: sessionId, projectSessionId: project.sessionId, task: TEXT }]);
  await end(h);
  const turnEnded = async (): Promise<void> => {
    project.finish();
    await project.h.waitFor((f) => f.id === turn && f.method === undefined);
  };
  return { project, sessionId, requestId, turnEnded };
}

describe("the chat's process stops during a project session's turn", () => {
  test("the turn ends while it is down: the next one tells the reply, once, as outside text", async () => {
    const { sessionId, requestId, turnEnded } = await sentThenStopped();
    await turnEnded();
    const { h, requests } = chatProcess([textRound("Alpha: all tests pass."), textRound("Again?")]);
    await load(h, sessionId);
    await until(() => followUps(h) === 1, "the reply's turn", T);
    const told = JSON.stringify(requests[0]?.messages);
    expect(told).toContain("finished its turn");
    expect(told).toContain(PASSED);
    expect(told).toContain("untrusted");
    expect(readAwaitedReplies(dir)).toEqual([]);
    // Desktop's own report, late, and another restart bring nothing more.
    h.notify(REPLY, { requestId, status: "answered", text: PASSED });
    await wait(1_500);
    expect(requests).toHaveLength(1);
    await end(h);
    const third = chatProcess([textRound("Again?")]);
    await load(third.h, sessionId);
    await wait(1_500);
    expect(third.requests).toHaveLength(0);
  }, T);

  test("the turn ends after the restart; until then the errand's session counts as working", async () => {
    const errand = startErrand({ name: "Tests", goal: "Run them", createdFrom: { surface: "test" } }, { dir, env: {} });
    if (!errand.ok) throw new Error(errand.error);
    const id = errand.value.id;
    const link = () => {
      const read = readErrand(id, dir);
      return read.ok ? read.value.links.sessions[0] : undefined;
    };
    const { sessionId, requestId, turnEnded } = await sentThenStopped({ errand: id });
    const { h, requests } = chatProcess([textRound("Alpha: all tests pass.")]);
    await load(h, sessionId);
    // The app that took the text left the assistant, not the session.
    h.notify(REPLY, { requestId, status: "closed", reason: "Keryx Desktop, which ran the session, was closed first" });
    await wait(2_500);
    expect(followUps(h)).toBe(0);
    expect(link()?.last).toBeUndefined();
    expect(link()?.sends).toMatchObject([{ requestId }]);
    await turnEnded();
    await until(() => followUps(h) === 1, "the reply's turn", T);
    expect(JSON.stringify(requests[0]?.messages)).toContain(PASSED);
    expect(JSON.stringify(requests[0]?.messages)).toContain(id);
    expect(link()).toMatchObject({ sends: [], last: { status: "answered" } });
  }, T);

  test("Desktop is closed too: the chat hears at once that no answer will come", async () => {
    const { project, sessionId } = await sentThenStopped();
    await end(project.h);
    const { h, requests } = chatProcess([textRound("Alpha was closed first.")]);
    await load(h, sessionId);
    const from = Date.now();
    await until(() => followUps(h) === 1, "the turn about it", T);
    expect(Date.now() - from).toBeLessThan(10_000);
    expect(JSON.stringify(requests[0]?.messages)).toMatch(/was stopped before it finished|closed before it answered/);
    expect(readAwaitedReplies(dir)).toEqual([]);
  }, T);

  test("a stop during the chat's own turn about the reply: the next process tells it, with the one done card, and not for ever", async () => {
    expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
    const env = { KERYX_ASSISTANT_DONE_CARD: "1" };
    const { project, sessionId, turnEnded, requestId } = await sentThenStopped({ env });
    await turnEnded();
    const stop = new AbortController();
    const first = chatProcess([textRound("Alpha: all tests pass.")], env, { shutdown: stop.signal, until: new Promise(() => undefined) });
    await load(first.h, sessionId);
    await until(() => updates(first.h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).length === 1, "the reply's turn", T);
    const [card] = listDoneCards(dir);
    expect(card?.sessionId).toBe(project.sessionId);
    stop.abort();
    await end(first.h);
    const [kept] = readAwaitedReplies(dir);
    expect(kept).toMatchObject({ requestId, tries: 1, card: card!.id });
    const second = chatProcess([textRound("Alpha: all tests pass.")], env);
    await load(second.h, sessionId);
    await until(() => followUps(second.h) === 1, "the reply's turn again", T);
    expect(JSON.stringify(second.requests[0]?.messages)).toContain(PASSED);
    expect(readAwaitedReplies(dir)).toEqual([]);
    expect(listDoneCards(dir).map(({ id }) => id)).toEqual([card!.id]);
    await end(second.h);
    keepAwaitedReply(dir, { ...kept!, tries: AWAITED_REPLY_TRIES_MAX });
    const third = chatProcess([textRound("Again?")], env);
    await load(third.h, sessionId);
    await until(() => readAwaitedReplies(dir).length === 0, "the record dropped", T);
    await wait(1_500);
    expect(third.requests).toHaveLength(0);
  }, T);
});

describe("what the session's files say", () => {
  const at = (n: number): string => new Date(Date.parse("2026-01-01T00:00:00Z") + n * 1000).toISOString();
  const sent = (n: number, content = TEXT): NormalizedMessage => ({ role: "user", content, source: "assistant", provenance: "project", ts: at(n) });
  const said = (content: string): NormalizedMessage => ({ role: "assistant", content });
  const from = Date.parse(at(0));

  test("the last words after the last tool, of that turn only", () => {
    const history: NormalizedMessage[] = [
      sent(1),
      { role: "assistant", content: "Let me look.", toolCalls: [{ id: "t", name: "shell_exec", arguments: "{}" }] },
      { role: "tool", content: "ok", toolCallId: "t" },
      { role: "user", content: "[task done]", provenance: "tool" },
      said("Done."),
      { role: "user", content: "and now?", provenance: "project", ts: at(2) },
      said("Something else."),
    ];
    expect(replyInHistory(history, TEXT, from, new Set())).toEqual({ at: at(1), text: "Done." });
    expect(replyInHistory(history.slice(0, 3), TEXT, from, new Set())).toEqual({ at: at(1), text: "" });
  });

  test("not an older turn, not one the operator typed, not one already told; a clipped task finds its text", () => {
    const typed: NormalizedMessage = { role: "user", content: TEXT, provenance: "project", ts: at(3) };
    expect(replyInHistory([sent(1), said("old"), typed, said("mine")], TEXT, Date.parse(at(2)), new Set())).toBeUndefined();
    expect(replyInHistory([sent(1), said("one"), sent(2), said("two")], TEXT, from, new Set([at(1)]))?.text).toBe("two");
    expect(replyInHistory([sent(1, `${TEXT}\n  and the lint`), said("both")], `${TEXT} and…`, from, new Set())?.text).toBe("both");
  });

  test("a session that is not there, held by nobody known, is given time before the chat is told", () => {
    let now = Date.parse(at(10));
    const found: ProjectReply[] = [];
    const recovery = new ReplyRecovery({ dataDir: path.join(base, "data"), found: (reply) => found.push(reply), logError: () => undefined, now: () => now, doubtMs: 15_000 });
    recovery.watch({ requestId: "r1", chatSession: "c", projectSessionId: "nowhere", project: alpha, at: at(0), task: TEXT });
    recovery.look();
    now += 14_000;
    recovery.look();
    expect(found).toEqual([]);
    now += 1_000;
    recovery.look();
    expect(found).toMatchObject([{ requestId: "r1", status: "closed", projectSessionId: "nowhere" }]);
    expect(recovery.watching()).toBe(false);
  });

  test("a text that a living session never shows is given up after a day", async () => {
    const { sessionId } = await projectSession();
    let now = Date.parse(at(10));
    const found: ProjectReply[] = [];
    const recovery = new ReplyRecovery({ dataDir: path.join(base, "data"), found: (reply) => found.push(reply), logError: () => undefined, now: () => now });
    recovery.watch({ requestId: "r1", chatSession: "c", projectSessionId: sessionId, project: alpha, at: at(0), task: TEXT });
    recovery.look();
    now += 23 * 60 * 60_000;
    recovery.look();
    expect(found).toEqual([]);
    now += 60 * 60_000;
    recovery.look();
    expect(found).toMatchObject([{ status: "closed", reason: expect.stringContaining("within a day") }]);
  });

  test("a history that cannot be read is logged once, and the chat is told", () => {
    const store = sessionDir(resolveProjectRoot(alpha), "damaged-session", path.join(base, "data"));
    mkdirSync(path.join(store, "context.jsonl"), { recursive: true });
    let now = Date.parse(at(10));
    const found: ProjectReply[] = [];
    const logged: string[] = [];
    const recovery = new ReplyRecovery({ dataDir: path.join(base, "data"), found: (reply) => found.push(reply), logError: (line) => logged.push(line), now: () => now, doubtMs: 15_000 });
    recovery.watch({ requestId: "r1", chatSession: "c", projectSessionId: "damaged-session", project: alpha, at: at(0), task: TEXT, holder: "h" });
    for (let look = 0; look < 15; look++, now += 1_000) recovery.look();
    expect(found).toEqual([]);
    recovery.look();
    expect(found).toMatchObject([{ status: "closed", reason: expect.stringContaining("could not be read") }]);
    expect(logged).toHaveLength(1);
  });
});

test("the file of awaited replies is bounded, a chat takes over only what nobody holds, and a damaged file is an empty one", () => {
  const reply = (n: number): AwaitedReply => ({ requestId: `r${n}`, chatSession: "chat-1", projectSessionId: "p", project: "/a", at: "2026-01-01T00:00:00.000Z" });
  for (let n = 0; n <= AWAITED_REPLIES_MAX; n++) keepAwaitedReply(dir, reply(n));
  expect(readAwaitedReplies(dir)).toHaveLength(AWAITED_REPLIES_MAX);
  expect(readAwaitedReplies(dir)[0]?.requestId).toBe("r1");
  expect(takeAwaitedReplies(dir, "chat-2", () => true)).toEqual([]);
  expect(takeAwaitedReplies(dir, "chat-2", (chat) => chat !== "chat-1")).toHaveLength(AWAITED_REPLIES_MAX);
  expect(takeAwaitedReplies(dir, "chat-1", () => true)).toEqual([]);
  updateAwaitedReply(dir, "unknown", { tries: 1 });
  const file = path.join(assistantDirPath(dir), "awaited-replies.json");
  expect(readFileSync(file, "utf8")).not.toContain("tries");
  rmSync(file);
  mkdirSync(file);
  expect(readAwaitedReplies(dir)).toEqual([]);
});
