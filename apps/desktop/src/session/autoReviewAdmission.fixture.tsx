import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "../test/dom";

registerDom();
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const timers = new Map<number, () => void>();
let nextTimer = -1;
globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
  if (ms !== 30_000) return realSetTimeout(fn, ms, ...args);
  const id = nextTimer--;
  timers.set(id, fn);
  return id;
}) as typeof setTimeout;
globalThis.clearTimeout = ((id?: unknown) => {
  if (typeof id === "number" && timers.delete(id)) return;
  realClearTimeout(id as Parameters<typeof clearTimeout>[0]);
}) as typeof clearTimeout;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
type Prompt = { id: number; params: { _meta: { keryx: { automaticReviewRequestId: string } } } };
const prompts: Prompt[] = [];
let onPrompt: (() => void) | undefined;
const send = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));
mockWindows("auto-admission");
mockIPC(async (cmd, args) => {
  if (cmd === "acp_start") return { keryxPath: "/fixture/keryx" };
  if (cmd === "version_check") return { ok: true };
  if (cmd !== "acp_send") return null;
  const { method, id, params } = JSON.parse(String((args as { message: string }).message));
  if (id === undefined) return null;
  if (method === "session/prompt") { prompts.push({ id, params }); onPrompt?.(); return null; }
  const result = method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: {
    profile: "shell", liveSessions: true, automaticReviewStart: true, automaticReviewContinue: true, automaticReviewAcknowledgement: true,
  } } } : method === "session/list" ? { sessions: [] } : method === "session/new" ? { sessionId: "s" } : {};
  await send({ id, result });
  return null;
}, { shouldMockEvents: true });

const { useAcpSession } = await import("./useAcpSession");
let session!: ReturnType<typeof useAcpSession>;
function Workspace() { session = useAcpSession("/fixture/auto"); return null; }
const root = createRoot(document.createElement("div"));
const key = { repo: "org/repo", viewer: "me", repositoryId: "R", number: 1 };
const managed = { reviewId: "review", baseSha: "a".repeat(40), headSha: "b".repeat(40) };
const binding = { ...key, ...managed, sessionId: "s", round: 4, generation: "old", attemptId: "attempt" };
const options = { mode: "auto" as const, adaptive: true, modelPools: { strong: [], middle: [], light: [] } };
async function begin(action: "start" | "continue") {
  let signal!: () => void;
  const sent = new Promise<void>(resolve => { signal = resolve; });
  onPrompt = signal;
  let result!: Promise<boolean>;
  await React.act(async () => {
    result = Promise.resolve(action === "start" ? session.sendManagedReviewPrompt("review", "s", managed, undefined, options, key)
      : session.sendAutomaticReviewContinue("continue", "s", { ...managed, round: 4 }, undefined, binding));
    void result.catch(() => {});
    await sent;
  });
  onPrompt = undefined;
  const prompt = prompts.at(-1);
  assert.ok(prompt);
  return { result, prompt };
}
async function ack(prompt: Prompt, action: "start" | "continue", ackBinding: object) {
  await React.act(async () => send({ method: "session/update", params: { sessionId: "s", update: {
    sessionUpdate: "_keryx/auto_review_ack", requestId: prompt.params._meta.keryx.automaticReviewRequestId, action, binding: ackBinding,
  } } }));
}
async function end(prompt: Prompt, error?: string) {
  await React.act(async () => send(error ? { id: prompt.id, error: { code: -32602, message: error } }
    : { id: prompt.id, result: { stopReason: "end_turn" } }));
}
try {
  await React.act(async () => root.render(<Workspace />));
  for (let i = 0; i < 500 && !(session.state.phase === "ready" && session.state.sessionId); i++) {
    await React.act(async () => { await new Promise<void>(resolve => realSetTimeout(resolve, 0)); });
  }
  assert.equal(session.state.sessionId, "s");
  let turn = await begin("start");
  await end(turn.prompt, "checkpoint refused");
  await assert.rejects(turn.result, /checkpoint refused/);
  assert.equal(timers.size, 0);

  turn = await begin("continue");
  let settled = false;
  void turn.result.then(() => { settled = true; }, () => { settled = true; });
  await ack(turn.prompt, "continue", { ...binding, round: 5, generation: "new" });
  assert.equal(settled, false, "a different round must not admit Continue");
  await ack(turn.prompt, "continue", { ...binding, generation: "new" });
  assert.equal(await turn.result, true);
  assert.equal(timers.size, 0);
  await end(turn.prompt);

  turn = await begin("start");
  const timer = [...timers.values()][0];
  assert.ok(timer);
  await React.act(async () => timer());
  await assert.rejects(turn.result, /acknowledgement timed out/);
  assert.equal(timers.size, 0);
  await ack(turn.prompt, "start", { ...key, ...managed, sessionId: "s", round: 9, generation: "new" });
  await end(turn.prompt);

  turn = await begin("start");
  await React.act(async () => emit("acp://exit", { code: null, stderrTail: "connection lost" }));
  await assert.rejects(turn.result, /keryx exited/);
  assert.equal(timers.size, 0);
  console.log("auto admission scenarios complete");
} finally {
  await React.act(async () => root.unmount());
  clearMocks();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  await unregisterDom();
}
