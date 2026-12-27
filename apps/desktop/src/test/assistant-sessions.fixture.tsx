import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

// This fixture runs in its own process: the production backend caches its first host connection.
registerDom();
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const cwd = "/dev/alpha";
const other = "/dev/beta";
/** Sessions the project's keryx was asked to show, in order. */
const loaded: string[] = [];
/** `project_open_session` calls, in order. */
const opened: unknown[] = [];
/** The session another view asked this one to show; the host gives it once. */
let asked: string | null = "asked-early";
/** `initialize` answers only once this resolves: the project is still opening. */
let ready = (): void => undefined;
const opening = new Promise<void>((resolve) => { ready = resolve; });
const at = "2026-12-20T10:00:00Z";
const created = (sessionId: string, name: string, projectPath: string) => ({ sessionId, name, projectPath, state: "idle", createdAt: at, updatedAt: at });

mockWindows("assistant-sessions");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return cwd;
    case "settings_get": return { recentProjects: [] };
    case "projects_state":
    case "flows_list":
    case "assistant_pending":
    case "project_live_sessions": return [];
    case "acp_start": return { keryxPath: "/fixture/keryx" };
    case "version_check": return { ok: true };
    case "github_accounts": return { accounts: [] };
    case "project_take_session": { const id = asked; asked = null; return id; }
    case "project_open_session": {
      opened.push(args);
      // The native host answers true for the project the calling view shows.
      return (args as { project: string }).project === cwd;
    }
    case "assistant_status": return {
      running: true, pid: 7, telegram: "not-configured", sourcesCovered: [], sessions: [], pending: [],
      createdSessions: [created("here", "Fix login", cwd), created("there", "Write docs", other)],
    };
    case "acp_send": {
      const { method, id, params } = JSON.parse(String((args as { message: string }).message));
      if (method === "initialize") await opening;
      if (["session/load", "session/resume", "_keryx/session_shown"].includes(method)) loaded.push(params.sessionId);
      const result = method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true } } }
        : method === "session/new" ? { sessionId: "start" }
          : method === "session/list" ? { sessions: [] } : {};
      await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    default: return null;
  }
}, { shouldMockEvents: true });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("../App");
const { ToastProvider } = await import("../components/Toasts");
const host = document.body.appendChild(document.createElement("div"));
const root = createRoot(host);
async function until(what: string, done: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!done()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}
const row = (name: string) => [...host.querySelectorAll<HTMLButtonElement>(".created-session-open")].find((b) => b.textContent?.includes(name));
/** The Assistant screen is on screen, not kept behind another view. */
const onAssistant = () => host.querySelector(".assistant-view")?.closest("[hidden]") === null;

try {
  await React.act(async () => { root.render(<ToastProvider><App /></ToastProvider>); });
  // Asked for while the project opens: it waits in the host, and is shown once keryx is ready.
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  assert.equal(asked, "asked-early");
  ready();
  await until("the session asked for while the project opened", () => loaded.includes("asked-early"));

  // Asked for later, by another project's Assistant screen.
  asked = "asked-late";
  await React.act(async () => { await emit("projects://take-session"); });
  await until("the session asked for later", () => loaded.includes("asked-late"));

  const assistant = [...host.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent?.startsWith("Assistant"));
  assert.ok(assistant, "The menu has Assistant");
  await React.act(async () => assistant.click());
  await until("the created sessions", () => row("Fix login") !== undefined);

  // Another project's session opens in that project's own view; this one stays where it is.
  await React.act(async () => row("Write docs")!.click());
  await until("the host to be asked", () => opened.length === 1);
  assert.deepEqual(opened[0], { project: other, sessionId: "there" });
  assert.equal(loaded.includes("there"), false);
  assert.equal(onAssistant(), true);

  // This project's session opens here.
  await until("the rows to work again", () => row("Fix login")?.disabled === false);
  await React.act(async () => row("Fix login")!.click());
  await until("this project's session", () => loaded.includes("here"));
  assert.equal(onAssistant(), false);
} finally {
  await React.act(async () => root.unmount());
  clearMocks();
  await unregisterDom();
}
