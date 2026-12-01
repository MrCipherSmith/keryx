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
const boardReads: string[] = [];
const linked: string[] = [];
mockWindows("ssh-workspace");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return target;
    case "projects_state": return availableLocal ? [{ cwd: availableLocal, activity: "busy", visible: false }] : [];
    case "project_request_close": target = availableLocal; disconnects++; return;
    case "acp_stop": stops++; return;
    case "project_switch": target = (args as { cwd: string }).cwd; return;
    case "project_register": registered.push((args as { cwd: string }).cwd); return;
    case "flows_list":
      assert.equal((args as {cwd: string}).cwd, ssh.path);
      return [{ id: "245", dir: "245-remote", idValid: true, title: "SSH workspace flow", status: "ready" }];
    case "github_accounts":
      return (args as {action: string}).action === "list" ? { accounts: [] } : { configured: true, eligible: true, login: "remote-reader" };
    case "review_board": {
      assert.equal((args as {cwd: string}).cwd, ssh.path);
      const reviews = (args as {reviewsOnly?: boolean}).reviewsOnly;
      boardReads.push(reviews ? "reviews" : "pull requests");
      return { version: 1, repo: "remote/project", repositories: ["remote/project"], repositoryId: "remote-id",
        viewer: "remote-reader", fetchedAt: "2026-11-28T00:00:00Z", warnings: [], reviews: [], cards: [], truncated: false };
    }
    case "ssh_list_folders": {
      const {host, path} = args as {host: string; path: string};
      assert.equal(host, ssh.host);
      assert.ok([ssh.path, "/srv"].includes(path));
      return {path, parent: path === ssh.path ? "/srv" : "/", folders: ["docs"]};
    }
    case "linked_projects": {
      const request = args as {cwd: string; action: string; target?: string};
      if (request.action === "add") {
        assert.equal(request.cwd, ssh.path);
        linked.push(request.target!);
      }
      return {projects: [], warnings: []};
    }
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
  await React.act(async () => btn.click());
}
async function clickNamed(label: string, selector = "button") {
  const item = [...host.querySelectorAll<HTMLButtonElement>(selector)].find(el => el.textContent?.trim() === label);
  assert.ok(item, label);
  await React.act(async () => item.click());
}
async function disconnect() {
  await click(".project-switcher");
  const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === "Disconnect from SSH");
  assert.ok(item);
  await React.act(async () => item.click());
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
  assert.equal(initialize?._meta?.keryx?.terminalResults, true);
  assert.equal(initialize?._meta?.keryx?.prepareReview, true);
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "ssh-round", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Test reply\n\n```sh\npwd\n```\n\n[Image](/srv/image.png)" } },
    } }));
    await new Promise(resolve => setTimeout(resolve, 60));
  });
  assert.ok(host.querySelector(".code-copy"));
  assert.ok(host.querySelector(".code-run"), "A user can run the code block in the remote terminal");
  assert.deepEqual(reads, []);
  assert.deepEqual(recent, []);
  const remoteButton = host.querySelector('nav.rail [aria-label="project, SSH to qa-host"]');
  const localButton = host.querySelector('nav.rail [aria-label="project, working"]');
  assert.ok(remoteButton?.querySelector(".rail-ssh-badge"));
  assert.ok(localButton);
  assert.equal(localButton.querySelector(".rail-ssh-badge"), null);
  const views = [...host.querySelectorAll<HTMLButtonElement>(".project-views button")];
  assert.deepEqual(views.map(button => button.textContent?.split(",")[0]), ["Sessions", "Flows", "Reviews", "Pull requests", "Issues", "Metaproject"]);
  await React.act(() => views[1]!.click());
  assert.match(host.querySelector('.project-content .view:not([hidden])')?.textContent ?? "", /SSH workspace flow/);
  await React.act(() => views[2]!.click());
  assert.ok(boardReads.includes("reviews"), "The Reviews tab reads the SSH checkout");
  await React.act(() => views[3]!.click());
  assert.ok(boardReads.includes("pull requests"), "Pull requests reads the same checkout");
  await React.act(() => views[0]!.click());
  await click(".project-switcher");
  await clickNamed("Project Settings", '[role="menuitem"]');
  await clickNamed("Add folder…");
  await clickNamed("Parent folder");
  await clickNamed("Choose folder");
  assert.deepEqual(linked, ["/srv"], "Linked checkouts are picked on the same SSH host");
  await clickNamed("Close", '[role="dialog"] button');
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
  await disconnect();
  assert.equal(disconnects, 1);
  assert.equal(target, local);
  assert.equal(stops, originalStops, "Native closes the exact project view after confirmation.");
  availableLocal = null;
  target = null;
  await React.act(() => root.render(null));
  await renderApp();
  await click('.recent[title="qa-host:/srv/project"]');
  await React.act(() => root.render(null));
  await renderApp();
  await disconnect();
  assert.equal(disconnects, 2);
  assert.equal(target, null);
  await React.act(() => root.render(null));
  await renderApp();
  assert.ok(host.querySelector(".welcome-open"), "Without an open local project, Disconnect returns to Welcome.");
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
