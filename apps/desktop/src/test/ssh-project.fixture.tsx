import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const { clearMocks, mockIPC, mockWindows } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const { rememberProject, projectTarget } = await import("../shell/projectConfig");
const { ToastProvider } = await import("../components/Toasts");
const { App } = await import("../App");
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const ssh = { name: "Remote workspace", path: "/srv/project", host: "qa-host", references: ["/srv/docs"] };
rememberProject({ name: "Local workspace", path: ssh.path, references: [] });
rememberProject(ssh);
let target: string | null = null;
const local = "/dev/project";
let availableLocal: string | null = local;
const { syncRailProjects } = await import("../shell/projectRail");
syncRailProjects(local, []);
const starts: unknown[] = [];
let stops = 0;
let disconnects = 0;
const recent: unknown[] = [];
const registered: unknown[] = [];
let initialize: { fs?: { readTextFile: boolean }; _meta?: { keryx?: Record<string, unknown> } } | undefined;
let session: { cwd?: string; mcpServers?: unknown[] } | undefined;
const reads: string[] = [];
mockWindows("ssh-workspace");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return target;
    case "projects_state": return availableLocal ? [{ cwd: availableLocal, activity: "busy", visible: false }] : [];
    case "project_return_local": target = availableLocal; disconnects++; return;
    case "acp_stop": stops++; return;
    case "project_switch": target = (args as { cwd: string }).cwd; return;
    case "project_register": registered.push((args as { cwd: string }).cwd); return;
    case "settings_get": return { recentProjects: [] };
    case "settings_add_recent": recent.push(args); return;
    case "version_check": return { ok: true };
    case "acp_start": starts.push(args); return { keryxPath: "ssh", canFallBack: false };
    case "local_image": reads.push(cmd); return;
    case "acp_send": {
      const { method, params, id } = JSON.parse(String((args as { message: string }).message));
      if (id === undefined) return;
      let result: unknown = {};
      if (method === "initialize") {
        initialize = params.clientCapabilities;
        result = { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, referenceFolders: true } } };
      } else if (method === "session/new") { session = params; result = { sessionId: "ssh-round" }; }
      else if (method === "session/list") result = { sessions: [] };
      await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    default: return null;
  }
}, { shouldMockEvents: true });

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
async function renderApp() { await React.act(async () => root.render(<ToastProvider><App /></ToastProvider>)); }
async function click(selector: string) {
  const end = Date.now() + 1500;
  while (!host.querySelector(selector) && Date.now() < end) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  const btn = host.querySelector<HTMLButtonElement>(selector);
  assert.ok(btn, selector);
  await React.act(() => btn.click());
}
try {
  await renderApp();
  await click(".welcome-open");
  assert.match(host.querySelector('[role="dialog"]')?.textContent ?? "", /Add Project/);
  const cancel = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Cancel");
  assert.ok(cancel);
  await React.act(() => cancel.click());
  await click('.recent[title="qa-host:/srv/project"]');
  assert.equal(target, projectTarget(ssh));
  assert.equal(starts.length, 0);
  await React.act(() => root.render(null));
  await renderApp();
  const end = Date.now() + 1500;
  while (!session && Date.now() < end) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.ok(host.querySelector('[aria-label="Remote conversation"]'));
  assert.deepEqual(registered, [null, target]);
  assert.equal((starts[0] as { sshHost: string }).sshHost, ssh.host);
  assert.equal((starts[0] as { cwd: string }).cwd, ssh.path);
  assert.deepEqual(session?.mcpServers, []);
  assert.equal(session?.cwd, ssh.path);
  assert.equal(initialize?.fs?.readTextFile, false);
  assert.deepEqual(initialize?._meta?.keryx?.referenceFolders, ssh.references);
  assert.equal(initialize?._meta?.keryx?.terminal, undefined);
  assert.equal(initialize?._meta?.keryx?.prepareReview, undefined);
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "ssh-round", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Test reply\n\n```sh\npwd\n```\n\n[Image](/srv/image.png)" } },
    } }));
    await new Promise(resolve => setTimeout(resolve, 60));
  });
  assert.ok(host.querySelector(".code-copy"));
  assert.equal(host.querySelector(".code-run"), null);
  assert.deepEqual(reads, []);
  assert.deepEqual(recent, []);
  const remoteButton = host.querySelector('nav.rail [aria-label="project, SSH to qa-host"]');
  const localButton = host.querySelector('nav.rail [aria-label="project, working"]');
  assert.ok(remoteButton?.querySelector(".rail-ssh-badge"));
  assert.ok(localButton);
  assert.equal(localButton.querySelector(".rail-ssh-badge"), null);
  const originalStops = stops;
  await click('nav.rail [aria-label="Add a project"]');
  const cancelAdd = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === "Cancel");
  assert.ok(cancelAdd);
  await React.act(() => cancelAdd.click());
  await click('nav.rail [aria-label="project, working"]');
  assert.equal(target, local);
  assert.equal(stops, originalStops);
  assert.equal(disconnects, 0);
  assert.ok(host.querySelector('[aria-label="Remote conversation"]'));
  await click(".ssh-project-bar button");
  assert.equal(disconnects, 1);
  assert.equal(target, local);
  assert.equal(stops, originalStops + 1);
  availableLocal = null;
  await click('.recent[title="qa-host:/srv/project"]');
  await React.act(() => root.render(null));
  await renderApp();
  await click(".ssh-project-bar button");
  assert.equal(disconnects, 2);
  assert.equal(target, null);
  assert.ok(host.querySelector(".welcome-open"), "Without an open local project, Disconnect returns to Welcome.");
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
