// Project work through the apps attached to the assistant service (ADR-0002, slice 5). First the service alone, with a
// scripted chat process: which app gets a request, and what happens when it leaves. Then the real assistant server
// behind it: what the tools say as Desktop comes and goes, from a Telegram message to the project's reply.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { listMirror, queueIncoming } from "../assistant/chat-mailbox";
import { registerProject } from "../lib/project-registry";
import { until } from "../remote/remote.test-helpers";
import { type AssistantService, type ServiceFrame, startAssistantService } from "./assistant-service";
import { attachApp, type Box, fakeChild, handshakeAnswers, inProcessChat, newBox, openChat } from "./assistant-service.test-helpers";
import { KERYX_ACP_EXTENSION_METHODS as M } from "./profile";
import { parseScheduleDraft, PREPARE_SCHEDULE_METHOD } from "./schedule-draft";
import { recordingProvider, removeFixtureFiles, type Round, textRound, toolRound } from "./shell-profile.test-helpers";

const T = 20_000;
const FAST = { backoffMs: [5], stableMs: 60_000, desktopChatOpen: () => false } as const;
/** What a current Keryx Desktop declares, and one that only sends. */
const DESKTOP = {
  assistantSendToProject: true,
  assistantProjectReplies: true,
  assistantSetSessionModel: true,
  assistantSessionControl: true,
  assistantSendTargetSession: true,
  assistantSendToProjectAnswerMs: 75_000,
};
const OLD_DESKTOP = { assistantSendToProject: true };

let box: Box | undefined;
let service: AssistantService | undefined;
afterEach(async () => {
  await service?.stop();
  service = undefined;
  removeFixtureFiles();
  if (box !== undefined) rmSync(box.base, { recursive: true, force: true });
  box = undefined;
});

type App = ReturnType<typeof attachApp>;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

/** An app that opened the chat, declaring `flags`. */
async function desktop(flags: Record<string, unknown>): Promise<App> {
  const app = attachApp(service as AssistantService);
  await app.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true }, _meta: { keryx: { operatorCards: true, ...flags } } } });
  await openChat(app);
  return app;
}
const sends = (app: App): ServiceFrame[] => app.requests(M.assistantSendToProject);
const answer = (app: App, id: unknown, result: unknown): void => app.attachment.receive({ jsonrpc: "2.0", id: id as string, result });
const mirrored = (): string[] => listMirror(box!.dir).map((entry) => entry.text);

// ---- the service alone ---------------------------------------------------------------------------------------------

/** A service over scripted chat processes, one per start; `child()` is the one running now. */
async function scripted() {
  box = newBox();
  const children: ReturnType<typeof fakeChild>[] = [];
  service = startAssistantService({
    ...FAST,
    dir: box.dir,
    cwd: box.base,
    spawn: () => {
      const child = fakeChild((frame, reply) => {
        if (!handshakeAnswers(frame, reply) && frame["id"] !== undefined && frame["method"] !== undefined) reply({ id: frame["id"], result: {} });
      });
      children.push(child);
      return child.conn;
    },
  });
  await until(() => service!.status().state === "running", "the chat");
  const child = (): ReturnType<typeof fakeChild> => children.at(-1)!;
  return {
    children,
    child,
    ask: (id: string, params: Record<string, unknown> = {}): void => child().push({ id, method: M.assistantSendToProject, params: { sessionId: "s1", project: "/work/alpha", text: "run it", newSession: false, ...params } }),
    /** What the chat was told about the app that does project work, oldest first. */
    told: () => child().sent.filter((f) => f["method"] === M.assistantProjectClient).map((f) => (f["params"] as { capabilities: unknown }).capabilities),
    answers: (id: string) => child().sent.filter((f) => f["id"] === id && f["method"] === undefined),
    replies: () => child().sent.filter((f) => f["method"] === M.assistantProjectReply).map((f) => f["params"] as Record<string, unknown>),
  };
}

test("the chat is told what the first capable app declared, keeps it while others come and go, and then the next one's", async () => {
  const s = await scripted();
  const plain = await desktop({});
  expect(s.told()).toEqual([]);
  const first = await desktop(OLD_DESKTOP);
  // Only the project flags: neither its files nor its operator cards.
  expect(s.told()).toEqual([OLD_DESKTOP]);
  const second = await desktop(DESKTOP);
  plain.attachment.detach();
  // Another view of the same app opens the chat again.
  await first.request("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { keryx: OLD_DESKTOP } } });
  await openChat(first);
  expect(s.told()).toEqual([OLD_DESKTOP]);
  first.attachment.detach();
  expect(s.told()).toEqual([OLD_DESKTOP, DESKTOP]);
  second.attachment.detach();
  expect(s.told()).toEqual([OLD_DESKTOP, DESKTOP, null]);
}, T);

test("an app that has not opened the chat does no project work, and an app cannot say who does", async () => {
  const s = await scripted();
  const app = attachApp(service!);
  await app.request("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { keryx: DESKTOP } } });
  app.attachment.receive({ jsonrpc: "2.0", method: M.assistantProjectClient, params: { capabilities: DESKTOP } });
  expect(s.told()).toEqual([]);
}, T);

test("a request goes to one app, once: not to the other, not to one that opens the chat later, and only its own app answers", async () => {
  const s = await scripted();
  const first = await desktop(DESKTOP);
  const second = await desktop(DESKTOP);
  s.ask("send-1");
  await until(() => sends(first).length === 1, "the request");
  const third = await desktop(DESKTOP);
  expect([sends(second).length, sends(third).length]).toEqual([0, 0]);
  answer(second, "send-1", { opened: true, sessionId: "theirs" });
  expect(s.answers("send-1")).toEqual([]);
  answer(first, "send-1", { opened: true, sessionId: "a-1" });
  answer(first, "send-1", { opened: true, sessionId: "again" });
  expect(s.answers("send-1").map((f) => f["result"])).toEqual([{ opened: true, sessionId: "a-1" }]);
}, T);

test("an app that leaves before it answers leaves the outcome unknown, and the request goes to nobody else", async () => {
  const s = await scripted();
  const first = await desktop(DESKTOP);
  const second = await desktop(DESKTOP);
  s.ask("send-1");
  await until(() => sends(first).length === 1, "the request");
  first.attachment.detach();
  expect((s.answers("send-1")[0]?.["error"] as { code: number }).code).toBe(-32000);
  await settle();
  expect(sends(second)).toEqual([]);
}, T);

test("a request that finds no app is refused with nothing sent", async () => {
  const s = await scripted();
  s.ask("send-1");
  await until(() => s.answers("send-1").length === 1, "the refusal");
  expect(s.answers("send-1")[0]?.["result"]).toMatchObject({ opened: false });
}, T);

test("a withdrawn request is withdrawn from its app only, and its late answer still reaches the chat", async () => {
  const s = await scripted();
  const first = await desktop(DESKTOP);
  const second = await desktop(DESKTOP);
  s.ask("send-1");
  await until(() => sends(first).length === 1, "the request");
  s.child().push({ method: "$/cancel_request", params: { requestId: "send-1" } });
  await until(() => first.received.some((f) => f.method === "$/cancel_request"), "the withdrawal");
  expect(second.received.some((f) => f.method === "$/cancel_request")).toBe(false);
  answer(first, "send-1", { opened: true, sessionId: "a-1" });
  expect(s.answers("send-1")).toHaveLength(1);
}, T);

test("a reply counts from the app that took the text; when that app leaves first the chat hears that none will come", async () => {
  const s = await scripted();
  const first = await desktop(DESKTOP);
  const second = await desktop(DESKTOP);
  for (const id of ["send-1", "send-2", "refused"]) s.ask(id);
  s.ask("asked", { text: "", ask: true, question: "how far?" });
  await until(() => sends(first).length === 4, "the requests");
  answer(first, "send-1", { opened: true, sessionId: "a-1" });
  answer(first, "send-2", { opened: true, sessionId: "a-1", queued: true });
  answer(first, "refused", { opened: false, reason: "path-missing" });
  answer(first, "asked", { opened: true, sessionId: "a-1", ask: { answer: "half" } });
  const reply = (app: App, requestId: string): void =>
    app.attachment.receive({ jsonrpc: "2.0", method: M.assistantProjectReply, params: { requestId, status: "answered", projectSessionId: "a-1", text: "Done." } });
  reply(second, "send-1");
  expect(s.replies()).toEqual([]);
  reply(first, "send-1");
  reply(first, "send-1");
  expect(s.replies().map((r) => [r["requestId"], r["status"]])).toEqual([["send-1", "answered"]]);
  first.attachment.detach();
  expect(s.replies().slice(1)).toEqual([{ requestId: "send-2", status: "closed", reason: "Keryx Desktop, which ran the session, was closed first", projectSessionId: "a-1" }]);
}, T);

test("a stop of the service lets every app go and tells the chat nothing about its sessions: they work on", async () => {
  const s = await scripted();
  const app = await desktop(DESKTOP);
  s.ask("send-1");
  await until(() => sends(app).length === 1, "the request");
  answer(app, "send-1", { opened: true, sessionId: "a-1" });
  const stopping = service!.stop();
  app.attachment.detach();
  await stopping;
  expect(s.replies()).toEqual([]);
}, T);

test("a reply that overtakes its answer is passed on, and is not awaited again", async () => {
  const s = await scripted();
  const app = await desktop(DESKTOP);
  s.ask("send-1");
  await until(() => sends(app).length === 1, "the request");
  app.attachment.receive({ jsonrpc: "2.0", method: M.assistantProjectReply, params: { requestId: "send-1", status: "answered", text: "Done." } });
  answer(app, "send-1", { opened: true, sessionId: "a-1" });
  app.attachment.detach();
  expect(s.replies().map((r) => r["status"])).toEqual(["answered"]);
}, T);

test("a restarted chat process knows the app and its projects from the start; an open send is withdrawn, and the owner hears if it went out", async () => {
  const s = await scripted();
  const app = await desktop(DESKTOP);
  app.attachment.receive({ jsonrpc: "2.0", method: M.assistantDesktopProjects, params: { projects: [{ path: "/work/alpha" }] } });
  s.ask("taken");
  s.ask("asked", { text: "", ask: true, question: "how far?" });
  s.ask("earlier");
  await until(() => sends(app).length === 3, "the requests");
  answer(app, "earlier", { opened: true, sessionId: "a-1" });
  s.child().conn.kill();
  await until(() => s.children.length === 2 && service!.status().state === "running", "the new process");
  const init = s.child().sent.find((f) => f["method"] === "initialize")?.["params"] as { clientCapabilities: { _meta: { keryx: Record<string, unknown> } } };
  expect(init.clientCapabilities._meta.keryx).toMatchObject(DESKTOP);
  expect(init.clientCapabilities._meta.keryx["operatorCards"]).toBeUndefined();
  expect(s.child().sent.filter((f) => f["method"] === M.assistantDesktopProjects).map((f) => f["params"])).toEqual([{ projects: [{ path: "/work/alpha" }] }]);
  expect(app.received.filter((f) => f.method === "$/cancel_request").map((f) => f.params?.["requestId"])).toEqual(["taken", "asked"]);
  answer(app, "taken", { opened: true, sessionId: "a-1" });
  answer(app, "asked", { opened: true, sessionId: "a-1" });
  expect(mirrored().filter((text) => text.includes("giving work to"))).toEqual([
    "⚠️ The assistant restarted while it was giving work to alpha. The text reached its session, so check alpha before you ask for it again.",
  ]);
  expect(s.answers("taken")).toEqual([]);
  // An errand's reply outlives the process that sent the text.
  app.attachment.receive({ jsonrpc: "2.0", method: M.assistantProjectReply, params: { requestId: "earlier", status: "answered", text: "Done." } });
  expect(s.replies().map((r) => r["requestId"])).toEqual(["earlier"]);
}, T);

test("after a restart the owner hears what a late answer says was done, by the kind of request, and nothing when nothing was", async () => {
  const s = await scripted();
  const app = await desktop(DESKTOP);
  const STOP = { text: "", stop: true, projectSessionId: "a-1" };
  const MODEL = { text: "", setModel: true, projectSessionId: "a-1", model: "p/m" };
  const cases: Array<[id: string, params: Record<string, unknown>, result: Record<string, unknown>, told?: string]> = [
    ["switched", MODEL, { opened: true, model: { value: "p/m", applied: true } }, "switching the model in alpha. The model was switched, so"],
    ["not-switched", MODEL, { opened: true, model: { value: "p/m", applied: false, reason: "no key" } }],
    ["model-unsaid", MODEL, { opened: true }, "switching the model in alpha. Whether that was carried out is unknown, so"],
    ["stopped", STOP, { opened: true, stop: { stopped: true } }, "stopping work in alpha. The running turn was stopped, so"],
    ["not-stopped", STOP, { opened: true, stop: { stopped: false } }],
    ["stop-unsaid", STOP, { opened: true }, "stopping work in alpha. Whether that was carried out is unknown, so"],
    ["stopped-sent", { ...STOP, text: "next" }, { opened: true, stop: { stopped: true } }, "stopping work in alpha. The running turn was stopped and the text reached its session, so"],
    ["stopped-not-sent", { ...STOP, text: "next" }, { opened: true, sent: false, stop: { stopped: true } }, "stopping work in alpha. The running turn was stopped, but the text did not reach its session, so"],
    ["only-sent", { ...STOP, text: "next" }, { opened: true, stop: { stopped: false } }, "stopping work in alpha. No turn was running there, and the text reached its session, so"],
    ["neither", { ...STOP, text: "next" }, { opened: true, sent: false, stop: { stopped: false } }],
    ["not-opened", {}, { opened: false, reason: "cancelled" }],
  ];
  for (const [id, params] of cases) s.ask(id, params);
  await until(() => sends(app).length === cases.length, "the requests");
  s.child().conn.kill();
  await until(() => s.children.length === 2 && service!.status().state === "running", "the new process");
  for (const [id, , result, told] of cases) {
    const before = mirrored();
    answer(app, id, result);
    const added = mirrored().filter((text) => !before.includes(text));
    expect([id, added]).toEqual([id, told === undefined ? [] : [`⚠️ The assistant restarted while it was ${told} check alpha before you ask for it again.`]]);
  }
}, T);

test("the service stops with a request open: the owner hears once that its outcome is unknown, and nothing about an ask", async () => {
  const s = await scripted();
  const app = await desktop(DESKTOP);
  s.ask("open");
  s.ask("asked", { text: "", ask: true, question: "how far?" });
  await until(() => sends(app).length === 2, "the requests");
  await service!.stop();
  answer(app, "open", { opened: true, sessionId: "a-1" });
  app.attachment.detach();
  expect(mirrored().filter((text) => text.includes("alpha"))).toEqual([
    "⚠️ The assistant stopped while it was giving work to alpha. Whether that was carried out is unknown, so check alpha before you ask for it again.",
  ]);
}, T);

test("the project list is the project app's: another app's does not replace it, and the last one stays when the app leaves", async () => {
  const s = await scripted();
  const lists = () => s.child().sent.filter((f) => f["method"] === M.assistantDesktopProjects).map((f) => (f["params"] as { projects: { path: string }[] }).projects[0]?.path);
  const state = (app: App, at: string): void => app.attachment.receive({ jsonrpc: "2.0", method: M.assistantDesktopProjects, params: { projects: [{ path: at }] } });
  const first = await desktop(DESKTOP);
  const second = await desktop(DESKTOP);
  state(first, "/one");
  state(second, "/two");
  expect(lists()).toEqual(["/one"]);
  first.attachment.detach();
  second.attachment.detach();
  expect(lists()).toEqual(["/one", "/two"]);
}, T);

// ---- the real assistant server behind the service --------------------------------------------------------------------

const projectSend = (id: string, over: Record<string, unknown> = {}): Round => toolRound(id, "project_session_send", { project: "alpha", text: "run the tests", ...over });

/** The hosted chat with project `alpha`; `results()` is what the model was given back. */
async function hosted(rounds: readonly Round[]) {
  box = newBox();
  const b = box;
  const alpha = path.join(b.base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
  expect(registerProject(alpha, { dir: b.dir, displayName: "alpha" }).ok).toBe(true);
  const model = recordingProvider(rounds);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  return {
    alpha,
    model,
    telegram: (text: string) => queueIncoming(b.dir, text),
    /** Everything the model has read, once it has been asked `n` times. */
    read: async (n: number): Promise<string> => {
      await until(() => model.requests.length >= n, `model call ${n}`, 10_000);
      return JSON.stringify(model.requests[n - 1]?.messages);
    },
  };
}
const trust = (app: App) => app.request("session/set_mode", { sessionId: service!.status().sessionId, modeId: "trust" });
const cards = (app: App): ServiceFrame[] => app.requests("session/request_permission");

test("with no Desktop every tool says Desktop must be open, before any card, and the first call after it attaches works", async () => {
  const ask = toolRound("q", "ask_user", { question: "Ready?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] });
  const c = await hosted([
    projectSend("a"),
    toolRound("b", "project_session_stop", { project: "alpha", sessionId: "a-1" }),
    toolRound("c", "project_session_ask", { project: "alpha", question: "how far?" }),
    toolRound("d", "project_session_set_model", { project: "alpha", model: "p/m" }),
    ask,
    projectSend("e"),
    textRound("Sent."),
  ]);
  c.telegram("run alpha's tests");
  const refused = await c.read(5);
  for (const tool of ["project_session_send", "project_session_stop", "project_session_ask", "project_session_set_model"]) {
    expect(refused).toContain(`${tool} refused: no Keryx Desktop is attached`);
  }
  // Desktop opens in the middle of the turn: the same turn's next send reaches it.
  const app = await desktop(DESKTOP);
  await trust(app);
  await until(() => app.requests(M.askUser).length === 1, "the question");
  answer(app, app.requests(M.askUser)[0]?.id, { outcome: "answered", answers: ["yes"] });
  await until(() => sends(app).length === 1, "the send");
  expect(sends(app)[0]?.params).toMatchObject({ project: c.alpha, text: "run the tests", newSession: false, mode: "trust", workOrigin: "assistant" });
  answer(app, sends(app)[0]?.id, { opened: true, sessionId: "a-1" });
  expect(await c.read(7)).toContain('\\"sent\\":true');
}, T);

test("Telegram's message, the send, the project's reply, an ask, a model switch and a stop go through Desktop in the background chat", async () => {
  const c = await hosted([
    projectSend("a"),
    textRound("Sent, I will report back."),
    toolRound("b", "project_session_ask", { project: "alpha", question: "how far?" }),
    toolRound("c", "project_session_set_model", { project: "alpha", model: "p/m" }),
    toolRound("d", "project_session_stop", { project: "alpha" }),
    textRound("Alpha's tests pass."),
  ]);
  const app = await desktop(DESKTOP);
  await trust(app);
  c.telegram("run alpha's tests");
  const take = async (n: number, result: Record<string, unknown>): Promise<Record<string, unknown>> => {
    await until(() => sends(app).length === n, `request ${n}`, 10_000);
    const frame = sends(app)[n - 1]!;
    answer(app, frame.id, { opened: true, sessionId: "a-1", ...result });
    return frame.params as Record<string, unknown>;
  };
  await take(1, {});
  await service!.idle();
  app.attachment.receive({ jsonrpc: "2.0", method: M.assistantProjectReply, params: { requestId: sends(app)[0]?.id, status: "answered", projectSessionId: "a-1", text: "All 12 pass." } });
  expect(await c.read(3)).toContain("All 12 pass.");
  expect(await take(2, { ask: { answer: "all done", status: { busy: false } } })).toMatchObject({ ask: true, question: "how far?" });
  // The reply is another session's text, so what changes something after it asks on a card, in every mode.
  const allow = async (n: number): Promise<void> => {
    await until(() => cards(app).length === n, `card ${n}`, 10_000);
    const card = cards(app)[n - 1]!;
    const options = (card.params as { options: { optionId: string; kind: string }[] }).options;
    answer(app, card.id, { outcome: { outcome: "selected", optionId: options.find((o) => o.kind === "allow_once")?.optionId } });
  };
  await allow(1);
  expect(await take(3, { model: { value: "p/m", applied: true } })).toMatchObject({ setModel: true, projectSessionId: "a-1", model: "p/m" });
  await allow(2);
  expect(await take(4, { stop: { stopped: false, queueLength: 0, queuePaused: false } })).toMatchObject({ stop: true, projectSessionId: "a-1" });
  await until(() => mirrored().some((text) => text.includes("Alpha's tests pass.")), "the report in Telegram", 10_000);
}, 40_000);

test("Desktop closed while the send's card is open: the confirmed send is refused with nothing sent", async () => {
  const c = await hosted([projectSend("a"), textRound("Not sent.")]);
  const app = await desktop(DESKTOP);
  // A second app without project sends holds the same card.
  const plain = await desktop({});
  await app.request("session/set_mode", { sessionId: service!.status().sessionId, modeId: "ask" });
  c.telegram("run alpha's tests");
  await until(() => cards(plain).length === 1, "the card");
  app.attachment.detach();
  answer(plain, cards(plain)[0]?.id, { outcome: { outcome: "selected", optionId: "allow_once" } });
  expect(await c.read(2)).toContain("no Keryx Desktop is attached");
  expect([...sends(app), ...sends(plain)]).toEqual([]);
}, T);

test("Desktop closed before it answered: the chat is told the outcome is unknown, and Desktop coming back is sent nothing", async () => {
  const c = await hosted([projectSend("a"), textRound("Unknown.")]);
  const app = await desktop(DESKTOP);
  await trust(app);
  c.telegram("run alpha's tests");
  await until(() => sends(app).length === 1, "the send");
  app.attachment.detach();
  const back = await desktop(DESKTOP);
  const told = await c.read(2);
  expect(told).toContain("whether the text reached a session is unknown; check sessions_list before sending it again");
  expect(told).not.toContain("late answer");
  await service!.idle();
  expect(sends(back)).toEqual([]);
}, T);

test("an older Desktop sends, and is named as too old for the rest", async () => {
  const c = await hosted([projectSend("a"), toolRound("b", "project_session_stop", { project: "alpha", sessionId: "a-1" }), toolRound("c", "project_session_set_model", { project: "alpha", model: "p/m" }), textRound("ok")]);
  const app = await desktop(OLD_DESKTOP);
  await trust(app);
  c.telegram("run alpha's tests");
  await until(() => sends(app).length === 1, "the send");
  answer(app, sends(app)[0]?.id, { opened: true, sessionId: "a-1" });
  const told = await c.read(4);
  expect(told).toContain("this Keryx Desktop is too old to ask or stop a project session");
  expect(told).toContain("this Keryx Desktop is too old to change a session's model");
  expect(told).not.toContain("comes back to you by itself");
}, T);

// ---- the task editor -------------------------------------------------------------------------------------------------

const TASK = { project: "alpha", name: "overview", cadence: "daily at 09:00", prompt: "Look at the open pull requests." };
const editorAsks = (app: App): ServiceFrame[] => app.requests(PREPARE_SCHEDULE_METHOD);
const typed = (app: App, text: string): void => {
  app.attachment.receive({ jsonrpc: "2.0", id: `typed-${text}`, method: "session/prompt", params: { sessionId: service!.status().sessionId, prompt: [{ type: "text", text }] } });
};

test("a task agreed in the background chat opens in the editor of the app it was typed in, and in no other", async () => {
  const c = await hosted([toolRound("a", "schedule_editor", TASK), textRound("The editor is open.")]);
  const other = await desktop({ ...DESKTOP, prepareSchedule: true });
  const app = await desktop({ ...DESKTOP, prepareSchedule: true });
  typed(app, "Yes, open it.");
  await until(() => editorAsks(app).length === 1, "the request to open the editor");
  const ask = editorAsks(app)[0]!;
  expect(parseScheduleDraft(ask.params)).toMatchObject({ project: c.alpha, request: { name: "overview", cadence: "0 9 * * *", provider: "test", model: "test-model" } });
  answer(other, ask.id, { prepared: false });
  answer(app, ask.id, { prepared: true });
  expect(await c.read(2)).toContain("Nothing is stored yet");
  expect(editorAsks(other)).toEqual([]);
  // No operator card is behind the service, so none of the tools that store a schedule is offered.
  const offered = c.model.requests[0]!.tools!.map((tool) => tool.name).filter((name) => name.startsWith("schedule_"));
  expect(offered.sort()).toEqual(["schedule_editor", "schedule_list"]);
}, T);

test("no editor opens for a message from Telegram, or in an app that has none; one that leaves before it answers opened none", async () => {
  const c = await hosted([
    toolRound("a", "schedule_editor", TASK), textRound("Repeat it in the app."),
    toolRound("b", "schedule_editor", TASK), textRound("No editor."),
    toolRound("c", "schedule_editor", TASK), textRound("It left."),
  ]);
  const old = await desktop(DESKTOP);
  const app = await desktop({ ...DESKTOP, prepareSchedule: true });
  c.telegram("open it");
  expect(await c.read(2)).toContain("did not come from the app");
  await service!.idle();
  typed(old, "open it");
  expect(await c.read(4)).toContain("could not open the editor");
  await service!.idle();
  typed(app, "open it");
  await until(() => editorAsks(app).length === 1, "the request to open the editor");
  app.attachment.detach();
  expect((await c.read(6)).split("could not open the editor").length - 1).toBe(2);
  expect(editorAsks(old)).toEqual([]);
}, T);
