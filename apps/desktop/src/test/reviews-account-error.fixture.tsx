import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

// R1-m9 and R1-M4 (b), in the whole app: a local project with no binding decision whose first `gh` account read (D7)
// fails. The account read state is `error`, so GitHub is not connected (no GitHub rail button, no GitHub palette items),
// and Reviews renders as before Stage 4 (owner decision 2026-12-13): the Reviews list, not a blocked screen. Its empty
// list says why no pull request can be chosen and offers Choose an account, which opens Project Settings.
// This fixture runs in its own process: the production backend caches its first host connection.
registerDom();
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const cwd = "/dev/project-account-error";
/** gh's account list failure as the backend reports it, with its category prefix (review.rs), and as people read it. */
const ghFailure = "unavailable: Could not list accounts. Check that GitHub CLI supports multiple accounts.";
const ghFailureShown = "Could not list accounts. Check that GitHub CLI supports multiple accounts.";
const reviewReads: string[] = [];
/** The `github_accounts` actions the window asked for, in order. */
const accountReads: string[] = [];
mockWindows("reviews-account-error");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return cwd;
    case "settings_get": return { recentProjects: [] };
    case "projects_state": return [];
    case "flows_list": return [];
    case "version_check": return { ok: true };
    case "acp_start": return { keryxPath: "/fixture/keryx" };
    case "review_watcher": return { version: 1, state: "disabled", events: [] };
    case "github_accounts": {
      const request = args as { action: string; cwd?: string };
      accountReads.push(request.action);
      // gh's account list fails for every reader, the D7 read among them; the project has no binding decision.
      if (request.action === "list") throw ghFailure;
      assert.equal(request.cwd, cwd);
      return { eligible: true, configured: false, login: null };
    }
    case "review_board": {
      const request = args as { cwd: string; reviewsOnly?: boolean };
      assert.ok(request.reviewsOnly, "Only the Reviews list reads: nothing reads pull requests while GitHub is not connected");
      reviewReads.push(request.cwd);
      return { version: 1, repo: "org/project", repositories: ["org/project"], repositoryId: "RID", viewer: "me",
        fetchedAt: "2026-12-13T00:00:00Z", reviews: [], warnings: [] };
    }
    case "acp_send": {
      const { method, id } = JSON.parse(String((args as { message: string }).message));
      if (id === undefined) return;
      const result = method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true } } }
        : method === "session/new" ? { sessionId: "account-error-session" }
        : method === "session/list" ? { sessions: [] } : {};
      await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    // No text from the assistant chat waits for this project view (flow 541).
    case "assistant_take_delivery": return null;
    default: return null;
  }
}, { shouldMockEvents: true });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("../App");
const { ToastProvider } = await import("../components/Toasts");
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);

/** Polls until `ok` holds, flushing React between polls. */
async function waitFor(what: string, ok: () => boolean) {
  const end = Date.now() + 2000;
  while (!ok() && Date.now() < end) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.ok(ok(), "Timed out waiting for: " + what);
}
const dialog = (title: string) => [...host.querySelectorAll('[role="dialog"]')].find(item => item.querySelector("h2")?.textContent === title);
const githubButton = () => host.querySelector('.side-group-rail button[aria-label^="GitHub"]');
const reviewsView = () => host.querySelector('.project-content .view:not([hidden])');

try {
  await React.act(async () => root.render(<ToastProvider><App /></ToastProvider>));
  await waitFor("the project menu", () => host.querySelectorAll("main nav button").length === 4);
  await waitFor("the D7 read of gh's accounts failed", () => accountReads.includes("list"));
  // The onboarding offer (no binding decision yet) opens over the window; Later puts it away.
  await waitFor("the GitHub onboarding offer", () => !!dialog("Choose a GitHub account"));
  const later = [...dialog("Choose a GitHub account")!.querySelectorAll("button")].find(button => button.textContent === "Later");
  assert.ok(later, "The onboarding offer has Later");
  await React.act(async () => later.click());
  assert.equal(dialog("Choose a GitHub account"), undefined);

  const reviews = [...host.querySelectorAll<HTMLButtonElement>("main nav button")].find(button => button.textContent?.startsWith("Reviews"));
  assert.ok(reviews);
  await React.act(async () => reviews.click());
  // Reviews renders its list (it read it), not "GitHub is not connected" and not an empty screen.
  await waitFor("the Reviews list", () => reviewsView()?.querySelector(".empty-state h3")?.textContent === "No Keryx reviews yet");
  assert.ok(reviewReads.length > 0, "Reviews read its list");
  assert.doesNotMatch(reviewsView()?.textContent ?? "", /GitHub is not connected/);
  assert.equal(githubButton(), null, "No GitHub rail button: GitHub is not connected after a failed first read");
  assert.equal([...host.querySelectorAll("button")].find(button => button.textContent === "Choose a pull request"), undefined,
    "Choose a pull request is offered only while GitHub is connected");
  // R1-M4 (b): the empty list names the failed read (F-007: without the category prefix) and offers Choose an account,
  // which opens Project Settings.
  const empty = reviewsView()!.querySelector(".empty-state")!;
  assert.equal(empty.querySelector(".empty-body")?.textContent, `GitHub could not be read for this project: ${ghFailureShown}`);
  const choose = [...empty.querySelectorAll<HTMLButtonElement>(".empty-actions button")];
  assert.deepEqual(choose.map(button => button.textContent), ["Choose an account"]);
  const readsBefore = accountReads.length;
  await React.act(async () => choose[0]!.click());
  await waitFor("Project Settings", () => !!dialog("Project Settings"));
  assert.ok(accountReads.slice(readsBefore).includes("project"), "Project Settings reads the project's account again");
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
