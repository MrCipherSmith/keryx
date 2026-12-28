import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("../App");
const { ToastProvider } = await import("../components/Toasts");
const { setPrefs } = await import("../lib/prefs");
const { rememberProject, projectTarget } = await import("../shell/projectConfig");

const cwd = "/dev/project";
const ssh = { name: "project", path: cwd, host: "qa-host", references: [] };
rememberProject(ssh);
setPrefs({ sessionSidebar: true });
Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });

let target: string | null = null;
let sessionInOtherWindow = false;
let startGate: Promise<void> | undefined;
const titles: string[] = [];
const requested: string[] = [];
const loads: string[] = [];
let newSessions = 0;
let knownSession = false;
const activityReports: { sessions: { id: string; title: string; status: string }[] }[] = [];
let turnGate: Promise<void> | undefined;
let loadGate: Promise<void> | undefined;
const saved = { sessionId: "saved", cwd, title: "Release notes", updatedAt: new Date().toISOString() };
const planning = { ...saved, sessionId: "planning", title: "Planning", updatedAt: "2024-01-01" };
const malformed = { ...planning, sessionId: "bad-title", title: {} };
mockWindows("window-title");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return target;
    case "project_activity":
      activityReports.push(args as (typeof activityReports)[number]);
      return;
    case "project_title": titles.push((args as { title: string }).title); return;
    case "window_open_project": requested.push((args as { cwd: string }).cwd); return;
    case "projects_state": return [];
    case "settings_get": return { recentProjects: [] };
    case "github_accounts": return { configured: true, eligible: false, login: null };
    case "flows_list": return [];
    case "version_check": return { ok: true };
    case "acp_start": return { keryxPath: "/fixture/keryx" };
    case "acp_send": {
      const { method, id, params } = JSON.parse(String((args as { message: string }).message));
      if (id === undefined) return;
      let result: unknown = {};
      if (method === "initialize") {
        result = { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true } } };
      } else if (method === "session/list") {
        await startGate;
        result = { sessions: knownSession ? [saved, planning, malformed] : [] };
      } else if (method === "session/load") {
        loads.push(params.sessionId);
        await loadGate;
        if (sessionInOtherWindow) {
          await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id,
            error: { code: -32603, message: "Session held elsewhere", data: { reason: "session-leased" } } }));
          return;
        }
      } else if (method === "session/prompt") {
        void turnGate?.then(() => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } })));
        return;
      } else if (method === "session/new") {
        result = { sessionId: `new-${++newSessions}` };
      }
      await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result }));
      // As keryx does: a new session is announced with a placeholder title.
      if (method === "session/new") {
        await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
          sessionId: `new-${newSessions}`, update: { sessionUpdate: "session_info_update", title: "New session" },
        } }));
      }
      return;
    }
    default: return null;
  }
}, { shouldMockEvents: true });

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
async function render(targetForWindow: string | null) {
  await React.act(async () => root.render(null));
  target = targetForWindow;
  await React.act(async () => root.render(<ToastProvider><App /></ToastProvider>));
}
async function click(name: string, selector = "button") {
  const button = [...host.querySelectorAll<HTMLButtonElement>(selector)].find(el => el.textContent?.trim().startsWith(name));
  assert.ok(button, name);
  await React.act(async () => button.click());
}
async function press(selector: string) {
  const button = host.querySelector<HTMLButtonElement>(selector);
  assert.ok(button, selector);
  await React.act(async () => button.click());
}
async function send(message: string) {
  const composer = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(composer, message);
    composer.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("button.send-btn");
}
async function until(title: string) {
  const end = Date.now() + 1500;
  while (titles.at(-1) !== title && Date.now() < end) {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  assert.equal(titles.at(-1), title);
}

try {
  await render(null);
  await until("Choose a project — Keryx");

  knownSession = true;
  await render(cwd);
  await until("Release notes — project");
  let finishTurn!: () => void;
  turnGate = new Promise(resolve => { finishTurn = resolve; });
  await send("Inspect changes");
  assert.deepEqual(activityReports.at(-1)?.sessions, [{ id: saved.sessionId, title: saved.title, status: "working" }]);
  let finishLoad!: () => void;
  loadGate = new Promise(resolve => { finishLoad = resolve; });
  await click("Planning", ".session-item");
  assert.equal(loads.at(-1), planning.sessionId, "the earlier switch is waiting for its ACP reply");
  await React.act(async () => { await emit("projects://open-session", saved.sessionId); });
  await React.act(async () => { finishLoad(); });
  loadGate = undefined;
  assert.equal(titles.at(-1), "Release notes — project", "a late load cannot replace the reselected session");
  await click("Planning", ".session-item");
  await until("Planning — project");
  await send("Draft the plan");
  await React.act(() => setPrefs({ sessionSidebar: false }));
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: saved.sessionId, update: { sessionUpdate: "session_info_update", title: 17 },
    } }));
    await new Promise(requestAnimationFrame);
  });
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({
      jsonrpc: "2.0", id: "menu-permission", method: "session/request_permission",
      params: {
        sessionId: saved.sessionId,
        toolCall: { toolCallId: "menu-tool", title: "Inspect changes", kind: "read" },
        options: [{ optionId: "reject_once", name: "Reject", kind: "reject_once" }],
      },
    }));
  });
  assert.deepEqual(activityReports.at(-1)?.sessions, [
    { id: saved.sessionId, title: saved.title, status: "permission" },
    { id: planning.sessionId, title: planning.title, status: "working" },
  ]);
  await click("Flows", ".project-views button");
  await until("Flows — project");
  await React.act(async () => window.dispatchEvent(new Event("focus")));
  await until("Flows — project");
  // A session this window does not hold is not "gone": the host's open is loaded and shown like the same-window path.
  await React.act(async () => { await emit("projects://open-session", "unknown-session"); });
  assert.equal(loads.at(-1), "unknown-session");
  await until("New session — project");
  await React.act(async () => { await emit("projects://open-session", saved.sessionId); });
  await until("Release notes — project");
  const shownApproval = () => [...document.querySelectorAll<HTMLElement>("[data-permission-card]")].find(el => !el.closest("[hidden]"));
  let approval = shownApproval();
  assert.ok(approval);
  assert.equal(host.querySelector(".conn")?.textContent, "Waiting for you", "a request that waits for the user is not called work");
  assert.ok(approval.contains(document.activeElement), "selecting another waiting session focuses its approval");
  await React.act(async () => {
    await emit("projects://open-session", saved.sessionId);
    await new Promise(requestAnimationFrame);
  });
  assert.ok(approval.contains(document.activeElement), "selecting the shown waiting session keeps its approval focused");
  // Another session is chosen and still loads: the card on screen is the old session's, so the next Enter must not reach it.
  let finishSlowLoad!: () => void;
  loadGate = new Promise(resolve => { finishSlowLoad = resolve; });
  await React.act(async () => {
    await emit("projects://open-session", "slow-session");
    await new Promise(requestAnimationFrame);
  });
  assert.equal(loads.at(-1), "slow-session");
  assert.ok(approval.isConnected, "the waiting session stays on screen until the other one has loaded");
  assert.ok(!approval.contains(document.activeElement), "choosing another session does not focus the shown session's approval");
  await React.act(async () => { finishSlowLoad(); });
  loadGate = undefined;
  await until("New session — project");
  await React.act(async () => { await emit("projects://open-session", saved.sessionId); });
  await until("Release notes — project");
  await React.act(async () => { await new Promise(requestAnimationFrame); });
  approval = shownApproval();
  assert.ok(approval);
  assert.ok(approval.contains(document.activeElement));
  await React.act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.ok(!approval.isConnected);
  assert.deepEqual(activityReports.at(-1)?.sessions, [
    { id: saved.sessionId, title: saved.title, status: "working" },
    { id: planning.sessionId, title: planning.title, status: "working" },
  ], "Escape dismisses the approval and both turns keep running");
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({
      jsonrpc: "2.0", id: "menu-question", method: "_keryx/ask_user",
      params: { sessionId: saved.sessionId, question: "Which branch?" },
    }));
  });
  const statusOfSaved = () => activityReports.at(-1)?.sessions.find(s => s.id === saved.sessionId)?.status;
  assert.equal(statusOfSaved(), "question");
  await click("Decline", ".ask-card button");
  assert.equal(statusOfSaved(), "working", "settling the question clears the menu marker during the same turn");
  await React.act(async () => { finishTurn(); });
  assert.deepEqual(activityReports.at(-1)?.sessions, []);
  await React.act(() => setPrefs({ sessionSidebar: true }));
  await click("Flows", ".project-views button");
  await until("Flows — project");
  await click("Settings", "nav.rail button");
  await until("Settings — project");
  await press('button[aria-label="Close Settings"]');
  await until("Flows — project");
  await press(".project-switcher");
  await click("Open this folder in a new window", '[role="menuitem"]');
  assert.deepEqual(requested, [cwd]);
  await until("Flows — project");

  // The new window's ACP process receives the owner refusal at startup and on explicit selection.
  sessionInOtherWindow = true;
  await render(cwd);
  await until("New session — project");
  assert.match(host.querySelector(".session-banners")?.textContent ?? "", /Release notes.+another window.+Opened a new session/);
  await click("Release notes", ".session-item");
  assert.match(host.querySelector('[role="dialog"]')?.textContent ?? "", /Release notes.+Switch to the window that holds it/);
  await until("New session — project");
  assert.deepEqual(loads, ["saved", "planning", "unknown-session", "slow-session", "saved", "saved"]);
  assert.equal(newSessions, 1);

  sessionInOtherWindow = false;
  await click("Try again", '[role="dialog"] button');
  await until("Release notes — project");
  await click("Flows", ".project-views button");
  await until("Flows — project");
  await click("Sessions", ".project-views button");
  await until("Release notes — project");
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: saved.sessionId,
      update: { sessionUpdate: "session_info_update", title: "Release checklist" },
    } }));
  });
  await until("Release checklist — project");

  // The transition with no opened session, and the same checkout name over SSH.
  knownSession = false;
  let releaseStart!: () => void;
  startGate = new Promise(resolve => { releaseStart = resolve; });
  await render(projectTarget(ssh));
  await until("No session open — project (SSH: qa-host)");
  startGate = undefined;
  await React.act(async () => releaseStart());
  await until("New session — project (SSH: qa-host)");
  await click("Flows", ".project-views button");
  await until("Flows — project (SSH: qa-host)");

  // New session with an empty one at hand shows that one; once it has a message, a new one is made.
  await click("Sessions", ".project-views button");
  const newSessionKey = () => React.act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
  });
  const before = newSessions;
  await newSessionKey();
  await newSessionKey();
  assert.equal(newSessions, before, "an empty session is reused");
  turnGate = Promise.resolve();
  await send("First message");
  await newSessionKey();
  assert.equal(newSessions, before + 1, "a used session is not reused");
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
