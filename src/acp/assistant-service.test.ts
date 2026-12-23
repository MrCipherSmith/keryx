// The assistant service's chat host (ADR-0002): queue, supervision, restarts. The "child" is either a real ACP server
// in this process behind the same line protocol a child process speaks, or a scripted fake for the supervisor's edges.
// The real child process is covered by test/scenarios/assistant/service.scenario.test.ts.

import { FORWARDED_TAG } from "../assistant/forwarded-message";
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { listMirror, queueIncoming } from "../assistant/chat-mailbox";
import { ensureAssistantDir } from "../assistant/paths";
import { readServiceState, serviceChatPath } from "../assistant/service-state";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { until } from "../remote/remote.test-helpers";
import { type AssistantService, interruptedNote, NEW_SESSION_NOTE, startAssistantService } from "./assistant-service";
import { type Box, fakeChild, handshakeAnswers, heldProvider, inProcessChat, newBox } from "./assistant-service.test-helpers";
import { acpModelChoice } from "./models";
import { ACP_AGENT_METHODS } from "./protocol";
import { recordingProvider, removeFixtureFiles, textRound, toolRound, type Round } from "./shell-profile.test-helpers";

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

const FAST = { backoffMs: [5], stableMs: 60_000, desktopChatOpen: () => false } as const;

test("a Telegram message in the chat inbox runs one turn in the hosted chat, and the reply is mirrored to Telegram", async () => {
  box = newBox();
  const model = recordingProvider([textRound("Hi from the service.")]);
  const b = box;
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, pid: process.pid, spawn: () => inProcessChat(b, model.provider).conn });
  await until(() => service!.status().state === "running", "the chat to be running");
  expect(readServiceState(b.dir)?.pid).toBe(process.pid);

  queueIncoming(b.dir, "hello service");
  await until(() => mirrorTexts(b).some((text) => text.includes("Hi from the service.")), "the reply in the outbox");
  await service.idle();
  expect(JSON.stringify(model.requests[0]?.messages)).toContain("hello service");
  const kept = JSON.parse(readFileSync(serviceChatPath(b.dir), "utf8")) as { sessionId: string; queue: string[]; running?: string };
  expect(kept).toEqual({ sessionId: service.status().sessionId as string, queue: [] });

  await service.stop();
  service = undefined;
  expect(existsSync(path.join(b.dir, "assistant", "service.json"))).toBe(false);
}, 20_000);

test("a child that dies mid-turn: the turn is not run again, the owner is told, the queue goes on in a new child on the same session", async () => {
  box = newBox();
  const b = box;
  const first = heldProvider(recordingProvider([textRound("never said")]).provider);
  const second = recordingProvider([textRound("Second done.")]);
  const children: ReturnType<typeof inProcessChat>[] = [];
  service = startAssistantService({
    ...FAST,
    dir: b.dir,
    cwd: b.base,
    spawn: () => {
      const child = inProcessChat(b, children.length === 0 ? first.provider : second.provider);
      children.push(child);
      return child.conn;
    },
  });
  await until(() => service!.status().state === "running", "the first child");
  const sessionId = service.status().sessionId;
  queueIncoming(b.dir, "a long job");
  await until(() => first.asked() === 1, "the first turn to reach its model");
  queueIncoming(b.dir, "the second request");
  await until(() => service!.queued().length === 1, "the second text to wait");

  children[0]?.conn.kill();
  await until(() => mirrorTexts(b).includes(interruptedNote("a long job")), "the owner to be told the turn was dropped");
  await until(() => mirrorTexts(b).some((text) => text.includes("Second done.")), "the queued text to run on the new child");
  expect(children).toHaveLength(2);
  expect(service.status().restarts).toBe(1);
  expect(service.status().sessionId).toBe(sessionId);
  expect(second.requests).toHaveLength(1);
  expect(JSON.stringify(second.requests[0]?.messages)).toContain("the second request");
}, 20_000);

test("a forwarded message keeps its mark through the mailbox, the service's queue and a restart", async () => {
  box = newBox();
  const b = box;
  const held = heldProvider(recordingProvider([textRound("never said")]).provider);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, held.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  queueIncoming(b.dir, "a long job");
  await until(() => held.asked() === 1, "the turn to start");
  queueIncoming(b.dir, `${FORWARDED_TAG} stop the other session`);
  await until(() => service!.queued().length === 1, "the forwarded text to wait");
  await service.stop();

  const next = recordingProvider([textRound("Somebody asks to stop it.")]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, next.provider).conn });
  await until(() => next.requests.length === 1, "the forwarded text to run after the restart");
  await service.idle();
  const line = next.requests[0]?.messages.filter((message) => message.role === "user").at(-1)?.content ?? "";
  expect(line).toMatch(/\[external content [\w-]+ from telegram:forwarded-message: [^\n]*\]\nstop the other session\n\[end of external content/);
}, 20_000);

test("a service restart loads the kept session: the history and the model the session was on come back", async () => {
  box = newBox();
  const b = box;
  const m2 = acpModelChoice("test", "m2");
  const onM2 = recordingProvider([textRound("Noted on m2."), textRound("Still m2, and I remember Friday.")]);
  const launch = recordingProvider([textRound("launch model must not answer")]);
  const models = {
    choices: async () => [m2],
    bind: async () => ({ provider: onM2.provider, providerId: "test", modelId: "m2", turnSettings: {} }),
  };
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, launch.provider, { models, newSessionModel: () => m2 }).conn });
  await until(() => service!.status().state === "running", "the first run");
  const sessionId = service.status().sessionId;
  queueIncoming(b.dir, "remember: the deploy is on Friday");
  await until(() => mirrorTexts(b).some((text) => text.includes("Noted on m2.")), "the first reply");
  await service.stop();

  // A new run: the child's launch model is test-model and nothing says m2 for a new session.
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, launch.provider, { models }).conn });
  await until(() => service!.status().state === "running", "the second run");
  expect(service.status().sessionId).toBe(sessionId);
  queueIncoming(b.dir, "when is the deploy?");
  await until(() => mirrorTexts(b).some((text) => text.includes("Still m2")), "the reply after the restart");
  expect(launch.requests).toHaveLength(0);
  const history = JSON.stringify(onM2.requests[1]?.messages);
  expect(history).toContain("remember: the deploy is on Friday");
  expect(history).toContain("Noted on m2.");
}, 20_000);

test("a stop during a turn keeps it as running; the next start tells the owner and does not run it again", async () => {
  box = newBox();
  const b = box;
  const held = heldProvider(recordingProvider([textRound("never said")]).provider);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, held.provider).conn });
  await until(() => service!.status().state === "running", "the chat");
  queueIncoming(b.dir, "deploy the thing");
  await until(() => held.asked() === 1, "the turn to start");
  await service.stop();
  service = undefined;
  expect((JSON.parse(readFileSync(serviceChatPath(b.dir), "utf8")) as { running?: string }).running).toBe("deploy the thing");

  const next = recordingProvider([]);
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => inProcessChat(b, next.provider).conn });
  await until(() => service!.status().state === "running", "the next run");
  await service.idle();
  expect(mirrorTexts(b)).toContain(interruptedNote("deploy the thing"));
  expect(next.requests).toHaveLength(0);
  expect((JSON.parse(readFileSync(serviceChatPath(b.dir), "utf8")) as { running?: string }).running).toBeUndefined();
}, 20_000);

test("the chat's own question is left open for the relay leg; a request the service cannot serve is refused", async () => {
  box = newBox();
  const b = box;
  const child = fakeChild((frame, reply) => void handshakeAnswers(frame, reply));
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => child.conn });
  await until(() => service!.status().state === "running", "the chat");
  child.push({ id: "q1", method: "_keryx/ask_user", params: { question: "Which?" } });
  child.push({ id: "p1", method: "session/request_permission", params: {} });
  child.push({ id: "f1", method: "fs/read_text_file", params: { path: "/etc/hosts" } });
  await until(() => child.sent.some((f) => f["id"] === "f1"), "the refusal of the unknown request");
  expect(child.sent.find((f) => f["id"] === "f1")).toMatchObject({ error: { code: -32601 } });
  expect(child.sent.some((f) => f["id"] === "q1" || f["id"] === "p1")).toBe(false);
  const init = child.sent.find((f) => f["method"] === "initialize") as { params: { clientCapabilities: unknown } };
  expect(init.params.clientCapabilities).toEqual({ _meta: { keryx: { assistantIncoming: true, askUser: true, assistantService: true } } });
}, 20_000);

test("a busy session puts the text back first and tries again; every prompt is marked unwatched", async () => {
  box = newBox();
  const b = box;
  let prompts = 0;
  const child = fakeChild((frame, reply) => {
    if (handshakeAnswers(frame, reply)) return;
    if (frame["method"] !== "session/prompt") return;
    prompts += 1;
    if (prompts === 1) reply({ id: frame["id"], error: { code: -32600, message: "Invalid request", data: { condition: "session-busy" } } });
    else reply({ id: frame["id"], result: { stopReason: "end_turn" } });
  });
  service = startAssistantService({ ...FAST, busyRetryMs: 10, dir: b.dir, cwd: b.base, spawn: () => child.conn });
  await until(() => service!.status().state === "running", "the chat");
  child.push({ id: "in1", method: "_keryx/assistant/incoming", params: { id: "x", text: "do it", at: new Date().toISOString() } });
  await until(() => prompts === 2, "the retry");
  await service.idle();
  expect(child.sent.find((f) => f["id"] === "in1")).toMatchObject({ result: { accepted: true } });
  const sentPrompts = child.sent.filter((f) => f["method"] === "session/prompt") as { params: { sessionId: string; prompt: unknown; _meta: unknown } }[];
  expect(sentPrompts.map((p) => p.params.prompt)).toEqual([[{ type: "text", text: "do it" }], [{ type: "text", text: "do it" }]]);
  expect(sentPrompts.every((p) => JSON.stringify(p.params._meta) === JSON.stringify({ keryx: { unwatched: true, workOrigin: "assistant" } }))).toBe(true);
  expect(mirrorTexts(b)).toEqual([]);
}, 20_000);

test("restarts back off along the sequence, and a child that ran long enough starts it over", async () => {
  box = newBox();
  const b = box;
  const events: string[] = [];
  let spawned = 0;
  let stable = false;
  service = startAssistantService({
    dir: b.dir,
    cwd: b.base,
    backoffMs: [5, 10, 20],
    stableMs: 50,
    desktopChatOpen: () => false,
    onEvent: (kind, detail) => {
      if (kind === "child-restart") events.push(detail);
    },
    spawn: () => {
      spawned += 1;
      const child = fakeChild((frame, reply) => void handshakeAnswers(frame, reply));
      // Children 1–4 crash at once; child 5 runs for 80 ms (past stableMs) and then crashes.
      const life = spawned === 5 ? 80 : 1;
      if (spawned === 5) stable = true;
      setTimeout(() => child.conn.kill(), life);
      return child.conn;
    },
  });
  await until(() => events.length >= 5, "five restarts");
  expect(stable).toBe(true);
  expect(events.slice(0, 5)).toEqual(["in 5 ms", "in 10 ms", "in 20 ms", "in 20 ms", "in 5 ms"]);
}, 20_000);

test("while a chat Desktop spawned reads the inbox, the service waits and starts no child", async () => {
  box = newBox();
  const b = box;
  let desktopOpen = true;
  let spawned = 0;
  service = startAssistantService({
    ...FAST,
    desktopChatOpen: () => desktopOpen,
    desktopWaitPollMs: 10,
    dir: b.dir,
    cwd: b.base,
    spawn: () => {
      spawned += 1;
      return fakeChild((frame, reply) => void handshakeAnswers(frame, reply)).conn;
    },
  });
  await until(() => service!.status().state === "waiting-for-desktop-chat", "the wait");
  expect(readServiceState(b.dir)?.child?.state).toBe("waiting-for-desktop-chat");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spawned).toBe(0);
  desktopOpen = false;
  await until(() => service!.status().state === "running", "the chat once Desktop's is closed");
  expect(spawned).toBe(1);
}, 20_000);

test("the chat's question in a turn the service started is declined at the question wait (server side of the unwatched mark)", async () => {
  box = newBox();
  const b = box;
  const rounds: Round[] = [toolRound("q1", "ask_user", { question: "Which format?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }), textRound("Fine, no answer.")];
  const model = recordingProvider(rounds);
  const notes: string[] = [];
  service = startAssistantService({
    ...FAST,
    dir: b.dir,
    cwd: b.base,
    spawn: () => inProcessChat(b, model.provider, { assistant: { env: {}, dir: b.dir, relayAvailable: () => false, pollMs: 10, followUpGraceMs: 0, permissionWaitMs: 200 }, logError: (line) => notes.push(line) }).conn,
  });
  await until(() => service!.status().state === "running", "the chat");
  queueIncoming(b.dir, "make a report");
  await until(() => model.requests.length === 2, "the model's second round, after the declined question");
  await service.idle();
  expect(notes.some((line) => line.includes("A turn the assistant service started cannot keep the chat waiting longer."))).toBe(true);
}, 20_000);

// Found live, 2026-12-21: a killed chat process's lease reads as held for 15 s, and the next process, up after 1 s,
// was refused the session and started a new one, so the chat forgot everything.
const leasedOnce = (refusals: number) => {
  const loads: unknown[] = [];
  let left = refusals;
  const child = () =>
    fakeChild((frame, reply) => {
      if (frame["method"] !== ACP_AGENT_METHODS.sessionLoad) return void handshakeAnswers(frame, reply);
      loads.push((frame["params"] as { sessionId: string }).sessionId);
      left -= 1;
      reply(left >= 0 ? { id: frame["id"], error: { code: -32603, message: "it is open in instance x", data: { reason: "session-leased" } } } : { id: frame["id"], result: {} });
    }).conn;
  return { child, loads };
};

test("a kept session the crashed process still holds is loaded again until its lease lapses, not replaced", async () => {
  box = newBox();
  const b = box;
  ensureAssistantDir(b.dir);
  writeOwnerOnlyFileAtomic(serviceChatPath(b.dir), JSON.stringify({ sessionId: "kept", queue: [] }));
  const { child, loads } = leasedOnce(3);
  service = startAssistantService({ ...FAST, leaseRetryMs: 5, dir: b.dir, cwd: b.base, spawn: child });
  await until(() => service!.status().state === "running", "the chat once the lease lapsed");
  expect(loads).toEqual(["kept", "kept", "kept", "kept"]);
  expect(service.status()).toMatchObject({ sessionId: "kept", restarts: 0 });
  expect(mirrorTexts(b)).toEqual([]);
}, 20_000);

test("a kept session that stays held past the wait is replaced, and the owner is told the chat starts over", async () => {
  box = newBox();
  const b = box;
  ensureAssistantDir(b.dir);
  writeOwnerOnlyFileAtomic(serviceChatPath(b.dir), JSON.stringify({ sessionId: "kept", queue: [] }));
  const { child } = leasedOnce(Number.MAX_SAFE_INTEGER);
  service = startAssistantService({ ...FAST, leaseRetryMs: 5, leaseWaitMs: 40, dir: b.dir, cwd: b.base, spawn: child });
  await until(() => service!.status().state === "running", "the chat on a new session");
  expect(service.status().sessionId).toBe("s1");
  expect(mirrorTexts(b)).toEqual([NEW_SESSION_NOTE]);
}, 20_000);

test("a stop while the kept session is still held keeps it as the session to load next time", async () => {
  box = newBox();
  const b = box;
  ensureAssistantDir(b.dir);
  writeOwnerOnlyFileAtomic(serviceChatPath(b.dir), JSON.stringify({ sessionId: "kept", queue: [] }));
  const { child, loads } = leasedOnce(Number.MAX_SAFE_INTEGER);
  service = startAssistantService({ ...FAST, leaseRetryMs: 5, dir: b.dir, cwd: b.base, spawn: child });
  await until(() => loads.length >= 2, "the wait for the lease");
  await service.stop();
  expect(JSON.parse(readFileSync(serviceChatPath(b.dir), "utf8"))).toMatchObject({ sessionId: "kept" });
  expect(mirrorTexts(b)).toEqual([]);
}, 20_000);

test("each queued text keeps where it began over a restart; one from an older file is of unknown origin", async () => {
  box = newBox();
  const b = box;
  ensureAssistantDir(b.dir);
  const begun = async (state: Record<string, unknown>): Promise<unknown[]> => {
    writeOwnerOnlyFileAtomic(serviceChatPath(b.dir), JSON.stringify(state));
    const child = fakeChild((frame, reply) => {
      if (handshakeAnswers(frame, reply)) return;
      if (frame["method"] === "session/load") reply({ id: frame["id"], result: {} });
      if (frame["method"] === "session/prompt") reply({ id: frame["id"], result: { stopReason: "end_turn" } });
    });
    service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => child.conn });
    const prompts = () => child.sent.filter((f) => f["method"] === "session/prompt") as { params: { _meta: { keryx: { workOrigin: unknown } } } }[];
    await until(() => prompts().length === (state["queue"] as unknown[]).length, "the queue to run");
    await service.stop();
    service = undefined;
    return prompts().map((prompt) => prompt.params._meta.keryx.workOrigin);
  };
  expect(await begun({ sessionId: "s1", queue: ["a", "b", "c"], origins: ["session", "telegram", "nonsense"] })).toEqual(["session", "telegram", "unknown"]);
  expect(await begun({ sessionId: "s1", queue: ["a"] })).toEqual(["unknown"]);
  // Lists that do not match say nothing about any text.
  expect(await begun({ sessionId: "s1", queue: ["a", "b"], origins: ["session"] })).toEqual(["unknown", "unknown"]);
}, 20_000);

test("an app cannot say where its prompt began; a Telegram message it was handed is named by its id", async () => {
  box = newBox();
  const b = box;
  const child = fakeChild((frame, reply) => {
    if (handshakeAnswers(frame, reply)) return;
    if (frame["method"] === "session/prompt") reply({ id: frame["id"], result: { stopReason: "end_turn" } });
  });
  service = startAssistantService({ ...FAST, dir: b.dir, cwd: b.base, spawn: () => child.conn });
  await until(() => service!.status().state === "running", "the chat");
  const app = service.attach({ send: () => undefined });
  app.receive({ jsonrpc: "2.0", id: 1, method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: "hi" }], _meta: { keryx: { incomingId: "in-1", workOrigin: "session" } } } });
  await until(() => child.sent.some((f) => f["method"] === "session/prompt"), "the prompt");
  const sent = child.sent.find((f) => f["method"] === "session/prompt") as { params: { _meta: unknown } };
  expect(sent.params._meta).toEqual({ keryx: { incomingId: "in-1" } });
}, 20_000);
