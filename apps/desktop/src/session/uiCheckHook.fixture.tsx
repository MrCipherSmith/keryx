// The check of UI changes as the real `useAcpSession` hook sends it, with keryx and the host faked over Tauri's
// IPC mocks. Run as its own process (UiCheckHook.dom.test.tsx), so the mocks cannot leak into other test files.
// One script: with the project's setting on, a turn that changed the UI is followed by the check, and the check by
// nothing; no check while the setting is off, for a turn that changed no UI, was stopped, or has a queued message.
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "../test/dom";

registerDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { UI_CHECK } = await import("./uiCheck");

type Json = Record<string, unknown>;
let selfCheck = true;
/** What the agent does in each turn, and how the turn ends. */
let edits = "src/App.tsx";
/** Only the next turn edits that file; the ones after it edit no UI. */
let editsOnce = false;
let stopReason = "end_turn";
const prompts: string[] = [];
let calls = 0;
const send = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));

mockWindows("ui-check");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Json;
    if (cmd === "browser_project") return { selfCheck };
    if (cmd === "panel_mcp_entry") return { name: "keryx-panels", command: "/fixture/app", args: [], env: [] };
    if (cmd === "acp_start") return { keryxPath: "/fixture/keryx" };
    if (cmd === "version_check") return { ok: true };
    if (cmd !== "acp_send") return null;
    const { method, params, id } = JSON.parse(String(a.message)) as { method?: string; params: Json; id?: number };
    if (method === undefined || id === undefined) return null;
    if (method === "session/prompt") {
      prompts.push((params.prompt as { text: string }[])[0]!.text);
      // As keryx's own agent does it.
      const toolCallId = `t${++calls}`;
      const patch = `--- a/${edits}\n+++ b/${edits}\n@@ -1 +1 @@\n-a\n+b\n`;
      const update = { sessionUpdate: "tool_call", toolCallId, title: "apply_patch", name: "apply_patch", kind: "edit", status: "in_progress", rawInput: { patch } };
      const done = { sessionUpdate: "tool_call_update", toolCallId, status: "completed" };
      if (editsOnce) edits = "src/server.ts";
      await send({ method: "session/update", params: { sessionId: params.sessionId, update } });
      await send({ method: "session/update", params: { sessionId: params.sessionId, update: done } });
      await send({ id, result: { stopReason } });
      return null;
    }
    const answer =
      method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, extensions: [] } } }
        : method === "session/list" ? { sessions: [] }
        : method === "session/new" ? { sessionId: "s1" }
        : {};
    await send({ id, result: answer });
    return null;
  },
  { shouldMockEvents: true },
);

const { useAcpSession } = await import("./useAcpSession");
let session!: ReturnType<typeof useAcpSession>;
function Workspace() {
  session = useAcpSession("/fixture/ui-check");
  return null;
}
const root = createRoot(document.body.appendChild(document.createElement("div")));
const settle = () => React.act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); });
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 500 && !check(); i++) await settle();
  assert.ok(check(), `never reached: ${what}`);
}
/** Send `texts` (all but the first are queued); the prompts keryx got until the session is quiet. */
async function turn(...texts: string[]): Promise<string[]> {
  prompts.length = 0;
  await React.act(async () => {
    assert.ok(session.sendPrompt(texts[0]!));
    for (const t of texts.slice(1)) assert.ok(session.queuePrompt(t, "s1"));
  });
  for (let i = 0; i < 40; i++) await settle();
  return [...prompts];
}

try {
  await React.act(async () => root.render(React.createElement(Workspace)));
  await waitFor(() => session.state.phase === "ready" && session.state.sessionId === "s1", "ready");
  assert.deepEqual(await turn("make it blue"), ["make it blue", UI_CHECK]);
  assert.deepEqual(await turn("again"), ["again", UI_CHECK]);
  edits = "src/server.ts";
  assert.deepEqual(await turn("fix the server"), ["fix the server"]);
  edits = "src/App.tsx";
  stopReason = "cancelled";
  assert.deepEqual(await turn("stopped"), ["stopped"]);
  stopReason = "end_turn";
  // The check waits for the last of the user's own messages.
  assert.deepEqual(await turn("one", "two"), ["one", "two", UI_CHECK]);
  // Also when only the first of them changed the UI.
  editsOnce = true;
  assert.deepEqual(await turn("one", "two"), ["one", "two", UI_CHECK]);
  assert.deepEqual(await turn("three"), ["three"]);
  editsOnce = false;
  edits = "src/App.tsx";
  selfCheck = false;
  assert.deepEqual(await turn("off"), ["off"]);
  console.log("ui check: ok");
} finally {
  await React.act(async () => root.unmount());
  clearMocks();
  await unregisterDom();
}
process.exit(0);
