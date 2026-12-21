// Apps attaching to the assistant service (ADR-0002, slice 2): the service multiplexes them onto its one connection to
// the chat. The chat is a real ACP server in this process behind a child's line protocol; the apps are in-process
// attachments, and one test goes through the socket and `keryx assistant attach`'s pipe.

import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { listMirror, queueIncoming } from "../assistant/chat-mailbox";
import { readServiceState, serviceSocketPath } from "../assistant/service-state";
import { attachToService } from "../commands/assistant";
import { until } from "../remote/remote.test-helpers";
import { type AssistantService, interruptedNote, type ServiceFrame, startAssistantService } from "./assistant-service";
import { type Box, heldProvider, inProcessChat, newBox } from "./assistant-service.test-helpers";
import { recordingProvider, removeFixtureFiles, textRound, toolRound } from "./shell-profile.test-helpers";

const FAST = { backoffMs: [5], stableMs: 60_000, desktopChatOpen: () => false } as const;
const ASK_FORMAT = toolRound("q1", "ask_user", { question: "Which report format?", options: [{ id: "short", label: "Short" }, { id: "full", label: "Full" }] });

/** An app attached in this process: what it received, and requests it sends with their answers. */
function attachApp(service: AssistantService) {
  const received: ServiceFrame[] = [];
  const attachment = service.attach({ send: (frame) => received.push(frame) });
  let seq = 0;
  const request = async (method: string, params: Record<string, unknown>): Promise<ServiceFrame> => {
    seq += 1;
    const id = `app-req-${seq}`;
    attachment.receive({ jsonrpc: "2.0", id, method, params });
    await until(() => received.some((frame) => frame.id === id && frame.method === undefined), `the answer to ${method}`, 10_000);
    return received.find((frame) => frame.id === id && frame.method === undefined) as ServiceFrame;
  };
  const updates = (): Array<{ sessionUpdate?: string; content?: { text?: string }; _meta?: { keryx?: { replay?: boolean } } }> =>
    received.filter((frame) => frame.method === "session/update").map((frame) => frame.params?.["update"] as never);
  const texts = (kind: string): string => updates().filter((u) => u.sessionUpdate === kind).map((u) => u.content?.text ?? "").join("");
  const requests = (method: string): ServiceFrame[] => received.filter((frame) => frame.method === method && frame.id !== undefined);
  return { received, attachment, request, updates, texts, requests };
}

const mirrorTexts = (box: Box): string[] => listMirror(box.dir).map((entry) => entry.text);

let box: Box | undefined;
let service: AssistantService | undefined;
afterEach(async () => {
  await service?.stop();
  service = undefined;
  removeFixtureFiles();
  if (box !== undefined) rmSync(box.base, { recursive: true, force: true });
  box = undefined;
});

/** Open the hosted chat as Desktop does: `session/new` names it, `session/load` shows it. */
async function openChat(app: ReturnType<typeof attachApp>) {
  const named = await app.request("session/new", { cwd: "~", mcpServers: [] });
  return app.request("session/load", { sessionId: (named.result as { sessionId: string }).sessionId, cwd: "~", mcpServers: [] });
}

test("an app attaches: it gets the chat's own initialize, opens the hosted chat with its history, and detaching ends nothing", async () => {
  box = newBox();
  const b = box;
  const model = recordingProvider([textRound("Hi from Telegram's turn."), textRound("Still here after the app left.")]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  queueIncoming(b.dir, "hello from Telegram");
  await until(() => mirrorTexts(b).some((t) => t.includes("Hi from Telegram's turn.")), "the Telegram turn");
  await service.idle();

  const watcher = attachApp(service);
  const app = attachApp(service);
  expect(service.status().attached).toBe(2);
  const init = await app.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  expect((init.result as { _meta?: { keryx?: { profile?: string } } })._meta?.keryx?.profile).toBe("assistant");
  // The id the app kept from its own chat is not the hosted one: unknown, so it opens "a new" one, which is this chat.
  const stale = await app.request("session/load", { sessionId: "an-old-desktop-session", cwd: "~", mcpServers: [] });
  expect(stale.error?.code).toBe(-32002);
  const opened = await app.request("session/new", { cwd: "~", mcpServers: [] });
  expect((opened.result as { sessionId?: string }).sessionId).toBe(service.status().sessionId);
  // It only names the chat that was already there and tells the app to load it; the replay comes with the load, once.
  expect((opened.result as { _meta?: { keryx?: { hostedChat?: boolean } } })._meta?.keryx?.hostedChat).toBe(true);
  expect(app.texts("user_message_chunk")).toBe("");
  await app.request("session/load", { sessionId: service.status().sessionId, cwd: "~", mcpServers: [] });
  expect(app.texts("user_message_chunk").split("hello from Telegram")).toHaveLength(2);
  // "New chat" in an app that shows the chat replays nothing over it.
  await app.request("session/new", { cwd: "~", mcpServers: [] });
  expect(app.texts("user_message_chunk").split("hello from Telegram")).toHaveLength(2);
  // The replay went to the app that opened the chat, not to the other one.
  expect(app.texts("user_message_chunk")).toContain("hello from Telegram");
  expect(app.texts("agent_message_chunk")).toContain("Hi from Telegram's turn.");
  expect(app.updates().filter((u) => u.sessionUpdate === "user_message_chunk").every((u) => u._meta?.keryx?.replay === true)).toBe(true);
  expect(watcher.texts("agent_message_chunk")).not.toContain("Hi from Telegram's turn.");

  app.attachment.detach();
  watcher.attachment.detach();
  expect(service.status().attached).toBe(0);
  queueIncoming(b.dir, "anyone there?");
  await until(() => mirrorTexts(b).some((t) => t.includes("Still here after the app left.")), "the chat to go on");
}, 20_000);

test("an app's prompt joins the queue and is answered to it; the other apps see the line and the reply", async () => {
  box = newBox();
  const b = box;
  const model = recordingProvider([textRound("Answer for the app.")]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  const typing = attachApp(service);
  const other = attachApp(service);
  for (const app of [typing, other]) {
    await app.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    await openChat(app);
  }
  const sessionId = service.status().sessionId as string;
  const reply = await typing.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "from the desktop" }], _meta: { keryx: { unwatched: true } } });
  expect((reply.result as { stopReason?: string }).stopReason).toBe("end_turn");
  expect(typing.texts("agent_message_chunk")).toContain("Answer for the app.");
  // The app that typed it is not echoed its own line; the other app is shown it.
  expect(typing.texts("user_message_chunk")).not.toContain("from the desktop");
  expect(other.texts("user_message_chunk")).toContain("from the desktop");
  expect(other.texts("agent_message_chunk")).toContain("Answer for the app.");
  // Not a Telegram turn: nothing is mirrored, and an app cannot mark its own turn unwatched.
  expect(JSON.stringify(model.requests[0]?.messages)).toContain("from the desktop");
}, 20_000);

test("an app that attaches during a turn sees the turn so far and its open card, answers it, and the turn goes on", async () => {
  box = newBox();
  const b = box;
  const model = recordingProvider([ASK_FORMAT, textRound("Short report, done.")]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  queueIncoming(b.dir, "make me a report");
  await until(() => model.requests.length === 1, "the Telegram turn to ask its question");
  await new Promise((resolve) => setTimeout(resolve, 100));

  const late = attachApp(service);
  await late.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const opened = await openChat(late);
  // Not refused as busy: the reload shows the running turn, beginning with the line that started it.
  expect(opened.error).toBeUndefined();
  expect(late.texts("user_message_chunk")).toContain("make me a report");
  await until(() => late.requests("_keryx/ask_user").length === 1, "the open card");
  const card = late.requests("_keryx/ask_user")[0] as ServiceFrame;
  late.attachment.receive({ jsonrpc: "2.0", id: card.id, result: { outcome: "answered", answers: ["short"] } });
  await until(() => late.texts("agent_message_chunk").includes("Short report, done."), "the turn to finish live");
  await until(() => mirrorTexts(b).some((t) => t.includes("Short report, done.")), "the reply in Telegram");
  expect(JSON.stringify(model.requests[1]?.messages)).toContain("short");
}, 20_000);

test("two apps hold the same card: the first answer settles it, the other app's card is withdrawn, and a late answer is dropped", async () => {
  box = newBox();
  const b = box;
  const model = recordingProvider([ASK_FORMAT, textRound("Got it.")]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  const first = attachApp(service);
  const second = attachApp(service);
  for (const app of [first, second]) {
    await app.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    await openChat(app);
  }
  queueIncoming(b.dir, "make me a report");
  await until(() => first.requests("_keryx/ask_user").length === 1 && second.requests("_keryx/ask_user").length === 1, "the card in both apps");
  const card = first.requests("_keryx/ask_user")[0] as ServiceFrame;
  second.attachment.receive({ jsonrpc: "2.0", id: card.id, result: { outcome: "answered", answers: ["full"] } });
  await until(() => first.received.some((f) => f.method === "$/cancel_request" && f.params?.["requestId"] === card.id), "the card to leave the other app");
  first.attachment.receive({ jsonrpc: "2.0", id: card.id, result: { outcome: "answered", answers: ["short"] } });
  await until(() => mirrorTexts(b).some((t) => t.includes("Got it.")), "the turn to finish");
  const asked = JSON.stringify(model.requests[1]?.messages);
  expect(asked).toContain("full");
  expect(asked).not.toContain("\"short\"");
  expect(second.received.some((f) => f.method === "$/cancel_request")).toBe(false);
}, 20_000);

test("an app's turn while the chat process restarts: it gets an error, stays attached, and the next prompt runs on the new process", async () => {
  box = newBox();
  const b = box;
  const held = heldProvider(recordingProvider([textRound("never said")]).provider);
  const after = recordingProvider([textRound("New process here.")]);
  const children: ReturnType<typeof inProcessChat>[] = [];
  service = startAssistantService({
    ...FAST,
    dir: b.dir,
    cwd: b.base,
    spawn: () => {
      const child = inProcessChat(b, children.length === 0 ? held.provider : after.provider);
      children.push(child);
      return child.conn;
    },
  });
  await until(() => service!.status().state === "running", "the chat");
  const app = attachApp(service);
  await app.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  await openChat(app);
  const sessionId = service.status().sessionId as string;
  const pending = app.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "long job" }] });
  await until(() => held.asked() === 1, "the turn to start");
  children[0]?.conn.kill();
  const failed = await pending;
  expect(failed.error?.message).toContain("ended");
  await until(() => service!.status().state === "running" && children.length === 2, "the new process");
  const reply = await app.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "again" }] });
  expect((reply.result as { stopReason?: string }).stopReason).toBe("end_turn");
  expect(app.texts("agent_message_chunk")).toContain("New process here.");
  // An app's turn is its own: the app was told, so no "restarted" note goes to Telegram for it.
  expect(mirrorTexts(b)).not.toContain(interruptedNote("long job"));
}, 20_000);

test("`keryx assistant attach` pipes an app's stdio to the service socket; without a service it fails and says so", async () => {
  box = newBox();
  const b = box;
  const socketPath = serviceSocketPath(b.dir);
  const errors: string[] = [];
  const offline = await attachToService(socketPath, { input: new PassThrough(), output: { write: () => true }, logError: (line) => errors.push(line) });
  expect(offline).toBe(1);
  expect(errors.join("\n")).toContain("the assistant service is not running");

  const model = recordingProvider([textRound("unused")]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, socketPath, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => existsSync(socketPath) && service!.status().state === "running", "the socket");
  const input = new PassThrough();
  let out = "";
  const piped = attachToService(socketPath, { input, output: { write: (chunk) => (out += chunk.toString()) }, logError: (line) => errors.push(line) });
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
  await until(() => out.includes('"id":1'), "the initialize answer through the socket");
  expect(out).toContain('"profile":"assistant"');
  await until(() => service!.status().attached === 1, "the app to count as attached");
  expect(readServiceState(b.dir)?.attached).toBe(1);
  input.end();
  expect(await piped).toBe(0);
  await until(() => service!.status().attached === 0, "the app to detach");
  expect(service.status().state).toBe("running");

  await service.stop();
  service = undefined;
  expect(existsSync(socketPath)).toBe(false);
  expect(path.basename(socketPath)).toBe("service.sock");
}, 20_000);
