// Assistant v2 P2, slice 2: a project session's cards close from keryx's request registry. The real `useAcpSession`
// hook, with keryx faked over Tauri's IPC mocks; run as its own process (RequestRegistry.dom.test.tsx).
//   - a `_keryx/request` update that settles a request (answered, withdrawn, expired) drops that request's card, an
//     approval and an ask_user alike, and the card is answered `cancelled` as any dropped card is;
//   - an `open` update, an update naming another request or another session, drops nothing;
//   - the v1 `_keryx/telegram/decision {phase:"closed"}` no longer drops a card (AV-2.6: only the registry closes one).
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";
registerDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
type Json = Record<string, unknown>;
const cwd = "/fixture/registry";
/** The window's answers to keryx's own requests, by request id. */
const answers = new Map<unknown, unknown>();
let nextSession = 1;
const send = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));
const inbound = (message: object) => React.act(async () => { await send(message); });
const update = (sessionId: string, fields: Json) => inbound({ method: "session/update", params: { sessionId, update: fields } });
const settled = (sessionId: string, requestId: string, state: string) =>
  update(sessionId, { sessionUpdate: "_keryx/request", requestId, request: { id: `rec-${requestId}`, kind: "permission", state, settled: { to: state, by: "keryx", where: "keryx", at: "2026-12-20T00:00:00.000Z" } } });
mockWindows("registry");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Json;
    if (cmd === "acp_start") return { keryxPath: "/fixture/keryx" };
    if (cmd === "version_check") return { ok: true };
    if (cmd !== "acp_send") return null;
    const { method, id, result } = JSON.parse(String(a.message)) as { method?: string; id?: number; result?: unknown };
    if (method === undefined) {
      if (id !== undefined) answers.set(id, result);
      return null;
    }
    if (id === undefined || method === "session/prompt") return null;
    const answer =
      method === "initialize"
        ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, extensions: ["_keryx/command"] } } }
        : method === "session/list" ? { sessions: [] }
        : method === "session/new" ? { sessionId: `s${nextSession++}` }
        : {};
    await send({ id, result: answer });
    return null;
  },
  { shouldMockEvents: true },
);
const { useAcpSession } = await import("../session/useAcpSession");
let session!: ReturnType<typeof useAcpSession>;
function Workspace() {
  session = useAcpSession(cwd);
  return null;
}
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const settle = () => React.act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); });
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 500 && !check(); i++) await settle();
  assert.ok(check(), `never reached: ${what}`);
}
const permission = (id: string, sessionId = "s1") => inbound({ id, method: "session/request_permission", params: {
  sessionId, toolCall: { toolCallId: `call-${id}`, title: "shell_exec" },
  options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
} });
const askUser = (id: string) => inbound({ id, method: "_keryx/ask_user", params: {
  sessionId: "s1", question: "Which format?", options: [{ label: "A", description: "" }, { label: "B", description: "" }], multiSelect: false,
} });
const permissionIds = () => session.permissions.map((p) => p.requestId);
let mounted = true;
try {
  await React.act(async () => root.render(<Workspace />));
  await waitFor(() => session.state.phase === "ready" && session.state.sessionId === "s1", "s1");
  // A turn in flight, as when keryx asks.
  assert.equal(session.sendPrompt("go", "s1"), true);
  await waitFor(() => session.state.busy, "the turn running");
  await permission("perm-1");
  await permission("perm-2");
  await permission("perm-3");
  await permission("perm-4");
  await waitFor(() => session.permissions.length === 4, "four approval cards");
  // `open` drops nothing; a settled update for an unknown request or another session drops nothing.
  await settled("s1", "perm-1", "open");
  await settled("s1", "nobody", "answered");
  await settled("s2", "perm-1", "answered");
  await settle();
  assert.deepEqual(permissionIds(), ["perm-1", "perm-2", "perm-3", "perm-4"]);
  // Each settled state drops its own card, answered `cancelled` back to keryx like any dropped card.
  await settled("s1", "perm-1", "answered");
  await waitFor(() => !permissionIds().includes("perm-1"), "the answered card closed");
  await settled("s1", "perm-2", "withdrawn");
  await waitFor(() => !permissionIds().includes("perm-2"), "the withdrawn card closed");
  await settled("s1", "perm-3", "expired");
  await waitFor(() => !permissionIds().includes("perm-3"), "the expired card closed");
  assert.deepEqual(permissionIds(), ["perm-4"]);
  await waitFor(() => answers.has("perm-1") && answers.has("perm-2") && answers.has("perm-3"), "the closed cards' answers");
  assert.deepEqual(answers.get("perm-2"), { outcome: { outcome: "cancelled" } });
  // The v1 decision update is gone (AV-2.6): it closes nothing; the registry's update does.
  await update("s1", { sessionUpdate: "_keryx/telegram/decision", requestId: "perm-4", phase: "closed" });
  await settle();
  assert.deepEqual(permissionIds(), ["perm-4"]);
  await settled("s1", "perm-4", "answered");
  await waitFor(() => session.permissions.length === 0, "the registry close");
  // An ask_user card goes the same way.
  await askUser("ask-1");
  await waitFor(() => session.asks.length === 1, "the question card");
  await settled("s1", "ask-1", "withdrawn");
  await waitFor(() => session.asks.length === 0, "the withdrawn question closed");
  await waitFor(() => answers.has("ask-1"), "the closed question's answer");
} finally {
  if (mounted) {
    mounted = false;
    await React.act(async () => root.unmount());
  }
  clearMocks();
  await unregisterDom();
}
