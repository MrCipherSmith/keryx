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
const removedProjects: string[] = [];
let initialize: { fs?: { readTextFile: boolean }; _meta?: { keryx?: Record<string, unknown> } } | undefined;
let session: { cwd?: string; mcpServers?: unknown[] } | undefined;
const reads: string[] = [];
const boardReads: string[] = [];
const githubReads: { surface: string; login: string }[] = [];
/**
 * Every GitHub read made from the moment the host's account list reported the bound account unavailable (null before
 * that): the window between that answer and the app's reaction to it counts too.
 */
let readsAfterAccountLoss: { surface: string; login: string }[] | null = null;
function recordRead(read: { surface: string; login: string }) {
  githubReads.push(read);
  readsAfterAccountLoss?.push(read);
}
let binding = "remote-reader";
let accountAvailable = true;
let discoverable = false;
const linked: string[] = [];
const originIssue = {
  ref: { host: "github.com", nodeId: "I_origin", repositoryId: "R_1", owner: "remote", repo: "project", number: 7, url: "https://github.com/remote/project/issues/7" },
  title: "Source issue of the Flow", state: "open", author: "remote-reader", assignees: [], labels: [],
  createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", body: "Body",
};
mockWindows("ssh-workspace");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return target;
    case "projects_state": return availableLocal ? [{ cwd: availableLocal, activity: "busy", visible: false }] : [];
    case "project_request_close": target = availableLocal; disconnects++; return;
    case "acp_stop": stops++; return;
    case "project_switch": target = (args as { cwd: string }).cwd; return;
    case "project_register": registered.push((args as { cwd: string }).cwd); return;
    case "ssh_github_repositories": {
      assert.equal((args as {cwd: string}).cwd, projectTarget(ssh));
      return discoverable ? ["remote/project"] : [];
    }
    case "flows_list":
      assert.equal((args as {cwd: string}).cwd, ssh.path);
      return [{ id: "245", dir: "245-remote", idValid: true, title: "SSH workspace flow", status: "ready", hasIssue: true }];
    case "github_accounts": {
      const request = args as { action: string; cwd?: string; login?: string; boundLogin?: string };
      if (!request.cwd && request.action === "list") return { accounts: [{ login: "mac-user", active: true }, { login: "mac-second", active: false }] };
      assert.equal(request.cwd, projectTarget(ssh));
      if (request.action === "bind") {
        assert.equal(request.login, "remote-second");
        binding = request.login;
      }
      if (request.action === "list") {
        assert.equal(request.boundLogin, binding);
        if (!accountAvailable) readsAfterAccountLoss ??= [];
        return { limited: true, accounts: [
          { login: "remote-reader", active: true, state: "success" },
          ...(accountAvailable ? [{ login: "remote-second", active: false, state: "success" }] : []),
        ] };
      }
      return { configured: true, eligible: discoverable, login: binding };
    }
    case "issues_request": {
      const request = args as { cwd: string; login: string; action: string; localGithub?: { repository: string; login: string } };
      assert.equal(request.cwd, ssh.path);
      if (request.action === "origin") {
        assert.equal(request.login, "remote-reader");
        assert.equal(request.localGithub, undefined);
        recordRead({ surface: "issue origin", login: request.login });
        return { viewer: { host: "github.com", login: request.login, nodeId: request.login }, issue: originIssue };
      }
      if (request.action === "comments") return { viewer: { host: "github.com", login: request.login, nodeId: request.login }, items: [], nextCursor: null };
      if (request.action === "workspace" || request.action === "open-session") {
        // Issue work from the issue-origin modal: the host account, read on the host (no local browsing account).
        assert.equal(request.localGithub, undefined);
        recordRead({ surface: `issue ${request.action}`, login: request.login });
        return { projects: [{ cwd: ssh.path }], flows: [], checkout: { cwd: ssh.path } };
      }
      if (request.login.startsWith("mac-")) assert.deepEqual(request.localGithub, { repository: "remote/project", login: request.login });
      recordRead({ surface: "issues", login: request.login });
      return { viewer: { host: "github.com", login: request.login, nodeId: request.login }, items: [], nextCursor: null, incomplete: false };
    }
    case "review_board": {
      assert.equal((args as {cwd: string}).cwd, ssh.path);
      const {reviewsOnly: reviews, localGithub} = args as {reviewsOnly?: boolean; localGithub?: { repository: string; login: string }};
      const surface = reviews ? "reviews" : "pull requests";
      boardReads.push(surface);
      if (localGithub) assert.equal(localGithub.repository, "remote/project");
      const login = localGithub?.login ?? binding;
      recordRead({ surface, login });
      return { version: 1, repo: "remote/project", repositories: ["remote/project"], repositoryId: "remote-id",
        viewer: login, fetchedAt: "2026-11-28T00:00:00Z", warnings: [], reviews: [], cards: [], truncated: false };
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
    case "settings_get": return { recentProjects: [], removedProjects };
    case "project_remove":
      removedProjects.push((args as { cwd: string }).cwd);
      await emit("projects://catalog", { recentProjects: [], removedProjects: [...removedProjects] });
      return true;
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
/** Polls until `ok` holds, flushing React between polls. */
async function waitFor(what: string, ok: () => boolean) {
  const end = Date.now() + 1500;
  while (!ok() && Date.now() < end) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.ok(ok(), "Timed out waiting for: " + what);
}
/** The GitHub side-panel group's rail button: present only while GitHub is connected (Stage 4). */
const githubButton = () => host.querySelector<HTMLButtonElement>('.side-group-rail button[aria-label^="GitHub"]');
const boardModal = () => host.querySelector<HTMLElement>(".overlay.github-board-modal");
/** The visible module's content. */
const shownView = () => host.querySelector('.project-content .view:not([hidden])')?.textContent ?? "";
/** Project Settings through the project menu (the title's account button is on Reviews only since Stage 4). */
async function openProjectSettings() {
  await click(".project-switcher");
  await clickNamed("Project Settings", '[role="menuitem"]');
}
/** The title bar's palette button (the Project menu's button shares its class). */
const PALETTE = 'button[aria-label="Commands and sessions"]';
/** The palette's item labels, read with the palette open; Esc closes it again. */
async function paletteLabels() {
  await click(PALETTE);
  const labels = [...host.querySelectorAll('[role="option"] .palette-label')].map(label => label.textContent);
  assert.ok(labels.includes("Go to Reviews"), "The palette is open");
  await React.act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.equal(host.querySelector('[aria-label="Command palette"]'), null, "Esc closes the palette");
  return labels;
}
/**
 * Opens the full Issues board from the palette (Stage 4: Issues left the menu). The palette, unlike the GitHub group's
 * Issues sub-tab, reads nothing before the board does, so the issue reads that follow are the board's.
 */
async function openIssueBoard() {
  await click(PALETTE);
  const option = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.querySelector(".palette-label")?.textContent === "Open issue board");
  assert.ok(option, "The palette offers Open issue board while GitHub is connected");
  await React.act(async () => option.click());
  await waitFor("the Issues board modal", () => boardModal()?.querySelector("h2")?.textContent === "Issues");
}
async function closeBoard() {
  const close = boardModal()?.querySelector<HTMLButtonElement>(".github-board-modal-close");
  assert.ok(close, "The board modal is open");
  await React.act(async () => close.click());
  assert.equal(boardModal(), null);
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
  // The Schedules screen does not show a remote project's tasks.
  assert.equal(initialize?._meta?.keryx?.prepareSchedule, undefined);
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
  const remoteButton = host.querySelector('nav.rail [aria-label="Remote workspace, SSH to qa-host"]');
  const localButton = host.querySelector('nav.rail [aria-label="project, working"]');
  assert.ok(remoteButton?.querySelector(".rail-ssh-badge"));
  assert.ok(localButton);
  assert.equal(localButton.querySelector(".rail-ssh-badge"), null);
  const views = [...host.querySelectorAll<HTMLButtonElement>(".project-views button")];
  assert.deepEqual(views.map(button => button.textContent?.split(",")[0]), ["Sessions", "Flows", "Reviews", "Metaproject"]);
  await React.act(() => views[1]!.click());
  assert.match(shownView(), /SSH workspace flow/);
  assert.equal(host.querySelector(".titlebar .project-github-account"), null, "No account button in the title on Flows");
  await React.act(() => views[2]!.click());
  assert.ok(boardReads.includes("reviews"), "The Reviews tab reads the SSH checkout");
  // Reading through this computer with no GitHub repository known yet: before Stage 4 the Pull requests screen said
  // "Choose a GitHub repository". Now there is no GitHub group (§7.2 ssh-browsing-unavailable) while Reviews works with
  // the host account (AC3) and shows it in the title; Project Settings is reached through the project menu.
  assert.equal(githubButton(), null, "No GitHub group without this computer's repository");
  assert.equal(boardReads.includes("pull requests"), false, "Nothing reads pull requests while GitHub is not connected");
  assert.match(host.querySelector(".titlebar")?.textContent ?? "", /GitHub · @remote-reader on qa-host/);
  assert.doesNotMatch(shownView(), /GitHub is not connected|unavailable on qa-host/);
  assert.equal([...host.querySelectorAll("button")].find(button => button.textContent === "Choose a pull request"), undefined,
    "Choose a pull request is offered only while GitHub is connected");
  // R1-M4 (a): instead of a dead end, Reviews' empty list says why no pull request can be chosen and leads to Project Settings.
  const reviewsEmpty = () => host.querySelector('.project-content .view:not([hidden]) .empty-state');
  await waitFor("Reviews' empty list", () => !!reviewsEmpty());
  assert.equal(reviewsEmpty()?.querySelector("h3")?.textContent, "No Keryx reviews yet");
  assert.equal(reviewsEmpty()?.querySelector(".empty-body")?.textContent,
    "Pull requests are read through this computer, which has no GitHub account or repository for this project yet.");
  assert.deepEqual([...reviewsEmpty()!.querySelectorAll(".empty-actions button")].map(button => button.textContent), ["Project Settings"]);
  assert.ok(!(await paletteLabels()).includes("Open issue board"), "The palette offers no board while GitHub is not connected");
  // Its action opens Project Settings, where this computer's account and the repository are chosen.
  await clickNamed("Project Settings", ".project-content .view:not([hidden]) .empty-actions button");
  const localPicker = [...host.querySelectorAll<HTMLSelectElement>('[role="dialog"] select')]
    .find(select => select.parentElement?.textContent?.startsWith("GitHub account on this computer"));
  assert.ok(localPicker, "Local accounts can be selected even when the remote CLI considers the checkout ineligible");
  const repository = host.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(repository);
  await React.act(async () => {
    localPicker.value = "mac-second";
    localPicker.dispatchEvent(new Event("change", { bubbles: true }));
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(repository, "https://github.com/remote/project.git");
    repository.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickNamed("Save GitHub connection", '[role="dialog"] button');
  await clickNamed("Close", '[role="dialog"] button');
  // This computer's account and repository: GitHub is connected, the group appears and pull requests are read with them.
  await waitFor("the GitHub group appears", () => !!githubButton());
  await waitFor("pull requests read with this computer's account", () =>
    githubReads.some(read => read.surface === "pull requests" && read.login === "mac-second"));
  const issuesBefore = githubReads.length;
  await openIssueBoard();
  await waitFor("the Issues board reads with this computer's account", () =>
    githubReads.slice(issuesBefore).some(read => read.surface === "issues" && read.login === "mac-second"));
  assert.ok(githubReads.slice(issuesBefore).every(read => read.login === "mac-second"), "The board reads with no other account");
  await closeBoard();
  // The group's head names the account it reads with, and that it is this computer's.
  await React.act(() => githubButton()!.click());
  assert.match(host.querySelector(".side-panel .github-panel-account")?.textContent ?? "", /^@mac-secondthis computer$/);
  await React.act(() => views[1]!.click());
  await click('.flow-card-main[title="SSH workspace flow"]');
  await clickNamed("Actions");
  await clickNamed("Open source issue");
  // Stage 2: issue-origin opens in the item modal with the host account (not the local browsing login).
  const endOrigin = Date.now() + 1500;
  while (!githubReads.some(read => read.surface === "issue origin" && read.login === "remote-reader") && Date.now() < endOrigin) {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  assert.ok(githubReads.some(read => read.surface === "issue origin" && read.login === "remote-reader"));
  assert.ok(host.querySelector('.overlay[data-size="wide"]'), "the item modal stays over Flows");
  // "Open session" in the issue-origin modal runs with the host account and is not blocked by local browsing.
  const endIssue = Date.now() + 1500;
  while (!host.textContent?.includes("Source issue of the Flow") && Date.now() < endIssue) {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  await clickNamed("Open session", '.overlay[data-size="wide"] button');
  const endWork = Date.now() + 1500;
  while (!githubReads.some(read => read.surface === "issue workspace") && Date.now() < endWork) {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  assert.ok(githubReads.some(read => read.surface === "issue workspace" && read.login === "remote-reader"),
    "Open session from the issue-origin modal reads the workspace with the host account");
  assert.ok(!host.querySelector('.overlay[data-size="wide"]')?.textContent?.includes("Use the SSH host connection"),
    "issue work from the issue-origin modal is not blocked by local browsing");
  const closeModal = host.querySelector<HTMLButtonElement>('.overlay[data-size="wide"] button[aria-label="Close"]');
  assert.ok(closeModal);
  await React.act(() => closeModal.click());
  // The account button is in the title on Reviews only (§3.4), not on Flows; Project Settings is in the project menu.
  assert.equal(host.querySelector(".titlebar .project-github-account"), null, "No account button in the title on Flows");
  await openProjectSettings();
  const location = host.querySelector<HTMLSelectElement>('[role="dialog"] select');
  assert.ok(location);
  await React.act(async () => { location.value = "remote"; location.dispatchEvent(new Event("change", { bubbles: true })); });
  await clickNamed("Save GitHub connection", '[role="dialog"] button');
  await clickNamed("Close", '[role="dialog"] button');
  discoverable = true;
  await React.act(async () => { window.dispatchEvent(new Event("focus")); });
  // The SSH host's account: the group reads with it, and the head says so without "this computer".
  await waitFor("the group head names the host account", () =>
    host.querySelector(".side-panel .github-panel-account")?.textContent === "@remote-reader");
  const hostIssuesBefore = githubReads.length;
  await openIssueBoard();
  await waitFor("the Issues board reads with the host account", () =>
    githubReads.slice(hostIssuesBefore).some(read => read.surface === "issues" && read.login === "remote-reader"));
  await closeBoard();
  await React.act(() => views[2]!.click());
  await clickNamed("GitHub · @remote-reader on qa-host");
  const pick = [...host.querySelectorAll<HTMLSelectElement>('[role="dialog"] select')]
    .find(select => select.parentElement?.textContent?.startsWith("GitHub account on qa-host"));
  assert.ok(pick);
  assert.equal(pick.value, "remote-reader");
  assert.deepEqual([...pick.options].map(option => option.value), ["", "remote-reader", "remote-second"]);
  await React.act(async () => { pick.value = "remote-second"; pick.dispatchEvent(new Event("change", { bubbles: true })); });
  await clickNamed("Use account", '[role="dialog"] button');
  // Reviews' title and the GitHub group's head both follow the new account.
  assert.match(host.querySelector(".titlebar")?.textContent ?? "", /GitHub · @remote-second on qa-host/);
  await waitFor("the group head names the new account", () =>
    host.querySelector(".side-panel .github-panel-account")?.textContent === "@remote-second");
  await openIssueBoard();
  await waitFor("the Issues board reads with the new account", () =>
    githubReads.some(read => read.surface === "issues" && read.login === "remote-second"));
  for (const surface of ["issues", "pull requests", "reviews"]) {
    assert.ok(githubReads.some(read => read.surface === surface && read.login === "remote-second"), surface);
  }
  accountAvailable = false;
  await React.act(async () => { window.dispatchEvent(new Event("focus")); });
  // The bound account is gone from the host: Reviews shows the SSH screen, and the GitHub group (Pull requests and Issues
  // before Stage 4 showed the same screen) closes and leaves the rail, taking the open Issues board with it.
  await waitFor("the GitHub group leaves with the host account", () => !githubButton() && !host.querySelector(".side-panel"));
  assert.equal(boardModal(), null, "The board modal closes when GitHub stops being connected");
  const readsAfterClosing = githubReads.length;
  assert.equal(host.querySelector('main nav button[aria-current="page"]')?.textContent?.split(",")[0], "Reviews");
  assert.match(shownView(), /@remote-second is unavailable on qa-host/);
  assert.ok(!(await paletteLabels()).includes("Open issue board"), "No board without the host account");
  await React.act(() => views[1]!.click());
  await React.act(() => views[2]!.click());
  assert.match(shownView(), /@remote-second is unavailable on qa-host/);
  assert.equal(githubReads.length, readsAfterClosing, "Nothing reads GitHub once the group and the board have closed");
  // R1-m12: from the host's answer that the binding is unavailable on, including before the app reacted to it, no read
  // falls back to another account (the active gh account on the host, or this computer's).
  assert.ok(readsAfterAccountLoss, "The host reported the bound account unavailable");
  assert.deepEqual(readsAfterAccountLoss.filter(read => read.login !== "remote-second"), [],
    "Nothing falls back to another account when the binding is unavailable");
  readsAfterAccountLoss = null;
  accountAvailable = true;
  await React.act(async () => { window.dispatchEvent(new Event("focus")); });
  await React.act(() => views[0]!.click());
  await click(".project-switcher");
  await clickNamed("Project Settings", '[role="menuitem"]');
  await clickNamed("Add folder…");
  await clickNamed("Parent folder");
  await clickNamed("Choose folder");
  assert.deepEqual(linked, ["/srv"], "Linked checkouts are picked on the same SSH host");
  await clickNamed("Close", '[role="dialog"] button');
  await click(".project-switcher");
  await clickNamed("Manage Projects", '[role="menuitem"]');
  assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Projects");
  assert.match(host.querySelector('[aria-label="Local projects"]')?.textContent ?? "", /Saved|In background/);
  assert.match(host.querySelector('[aria-label="SSH projects"]')?.textContent ?? "", /Remote workspaceOpen/);
  await click('[aria-label="SSH projects"] [aria-label="Rename"]');
  const rename = host.querySelector<HTMLFormElement>('[role="dialog"] form')!;
  assert.ok(rename);
  const input = rename.querySelector("input")!;
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Renamed SSH");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await React.act(() => rename.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(host.querySelector(".project-switcher .truncate")?.textContent, "Renamed SSH");
  assert.ok(host.querySelector('nav.rail [aria-label="Renamed SSH, SSH to qa-host"] .rail-ssh-badge'));
  await click('[aria-label="Local projects"] [aria-label="Remove from Keryx"]');
  await clickNamed("Cancel", '[role="dialog"] button');
  assert.deepEqual(removedProjects, []);
  await click('button[aria-label="Close Settings"]');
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
  assert.ok(host.querySelector('.recent[title="qa-host:/srv/project"]'));
  await clickNamed("Settings");
  await clickNamed("Projects", '[role="tab"]');
  await click('[aria-label="SSH projects"] [aria-label="Remove from Keryx"]');
  await clickNamed("Remove from Keryx", '[role="dialog"] button');
  assert.deepEqual(removedProjects, [projectTarget(ssh)]);
  assert.equal(host.querySelector('[aria-label="SSH projects"]'), null);
  await click('button[aria-label="Close Settings"]');
  assert.equal(host.querySelector('.recent[title="qa-host:/srv/project"]'), null);
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
