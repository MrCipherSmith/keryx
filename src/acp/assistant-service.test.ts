// The assistant service's chat host (ADR-0002): queue, supervision, restarts. The "child" is either a real ACP server
// in this process behind the same line protocol a child process speaks, or a scripted fake for the supervisor's edges.
// The real child process is covered by test/scenarios/assistant/service.scenario.test.ts.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listMirror, queueIncoming } from "../assistant/chat-mailbox";
import type { SessionFeedDeps } from "../assistant/session-feed";
import { readServiceState, serviceChatPath } from "../assistant/service-state";
import type { ProviderPort } from "../harness/provider/types";
import { until } from "../remote/remote.test-helpers";
import { type AssistantService, type ChatConnection, interruptedNote, startAssistantService } from "./assistant-service";
import { acpModelChoice } from "./models";
import { runAcpServer, type AcpServerOptions } from "./server";
import { recordingProvider, removeFixtureFiles, textRound, toolRound, type Round } from "./shell-profile.test-helpers";

const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };

interface Box {
  base: string;
  dir: string;
  dataDir: string;
}

function newBox(): Box {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-svc-")));
  const dir = path.join(base, "keryx");
  const dataDir = path.join(base, "data");
  mkdirSync(dir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return { base, dir, dataDir };
}

/** A line queue that ends: what a child's stdout is to the host. */
function lineQueue() {
  const items: string[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push(line: string) {
      items.push(line);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    iterable: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (items.length > 0) yield items.shift() as string;
          if (ended) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      },
    } as AsyncIterable<string>,
  };
}

/** A real ACP server in the assistant profile, in this process, behind a child's line protocol. `kill()` is a crash. */
function inProcessChat(box: Box, provider: ProviderPort, extra: Partial<AcpServerOptions> = {}) {
  const input = lineQueue();
  const output = lineQueue();
  let dead = false;
  let resolveExit: (how: string) => void = () => undefined;
  const exited = new Promise<string>((resolve) => {
    resolveExit = resolve;
  });
  const shutdown = new AbortController();
  const done = runAcpServer({
    input: input.iterable,
    write: (chunk) => {
      if (dead) return;
      for (const line of chunk.split("\n")) if (line.trim() !== "") output.push(line);
    },
    logError: () => undefined,
    provider,
    providerId: "test",
    modelId: "test-model",
    profile: "assistant",
    dataDir: box.dataDir,
    hooksEnv: { KERYX_HOOKS: "off" },
    keryxMcp: { configured: () => false, start: () => undefined },
    assistantWorkspace: path.join(box.base, "workspace"),
    shellConfigDir: box.dir,
    assistantSessionFeed: NO_FEED,
    assistant: { env: {}, dir: box.dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 },
    shutdown: shutdown.signal,
    ...extra,
  });
  const end = (how: string): void => {
    if (dead) return;
    dead = true;
    output.end();
    resolveExit(how);
    shutdown.abort();
    input.end();
  };
  void done.then(() => end("code 0"));
  const conn: ChatConnection = {
    pid: 0,
    send: (line) => {
      if (!dead) input.push(`${line}\n`);
    },
    lines: output.iterable,
    exited,
    terminate: () => end("code 143"),
    kill: () => end("signal SIGKILL"),
  };
  return { conn, done };
}

/** A provider whose every round waits until `release`, or until its turn is aborted. */
function heldProvider(inner: ProviderPort): { provider: ProviderPort; asked: () => number; release: () => void } {
  let asked = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    asked: () => asked,
    release,
    provider: {
      ...inner,
      stream: (request, opts) => ({
        async *[Symbol.asyncIterator]() {
          asked += 1;
          await Promise.race([gate, new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve()))]);
          if (opts.signal?.aborted === true) return;
          yield* inner.stream(request, opts);
        },
      }),
    },
  };
}

/** A scripted child: `answer` gets each frame the host sends and may reply; `push` sends a frame to the host. */
function fakeChild(answer: (frame: Record<string, unknown>, reply: (frame: Record<string, unknown>) => void) => void) {
  const output = lineQueue();
  const sent: Record<string, unknown>[] = [];
  let resolveExit: (how: string) => void = () => undefined;
  const exited = new Promise<string>((resolve) => {
    resolveExit = resolve;
  });
  const reply = (frame: Record<string, unknown>): void => output.push(JSON.stringify({ jsonrpc: "2.0", ...frame }));
  const conn: ChatConnection = {
    pid: 4321,
    send: (line) => {
      const frame = JSON.parse(line) as Record<string, unknown>;
      sent.push(frame);
      answer(frame, reply);
    },
    lines: output.iterable,
    exited,
    terminate: () => {
      output.end();
      resolveExit("code 143");
    },
    kill: () => {
      output.end();
      resolveExit("signal SIGKILL");
    },
  };
  return { conn, sent, push: reply };
}

/** Answers the handshake the way a server does: initialize, then a new session `s1`. */
const handshakeAnswers = (frame: Record<string, unknown>, reply: (frame: Record<string, unknown>) => void): boolean => {
  if (frame["method"] === "initialize") {
    reply({ id: frame["id"], result: { protocolVersion: 1 } });
    return true;
  }
  if (frame["method"] === "session/new") {
    reply({ id: frame["id"], result: { sessionId: "s1" } });
    return true;
  }
  return false;
};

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
  expect(sentPrompts.every((p) => JSON.stringify(p.params._meta) === JSON.stringify({ keryx: { unwatched: true } }))).toBe(true);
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
