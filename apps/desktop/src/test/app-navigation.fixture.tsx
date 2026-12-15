import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

// This fixture runs in its own process: the production backend caches its first host connection.
registerDom();
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const cwd = "/dev/project-navigation";
let offline = false;
const reads: string[] = [];
const reviewReads: string[] = [];
/** The logins the issue reads were made with. */
const issueLogins: string[] = [];
/** While set, GitHub answers no issue read: the Issues board shows the error with its GitHub accounts link. */
let issuesUnavailable = false;
const starts: unknown[] = [];
const replies: unknown[] = [];
let refuseReply = true;
const calls: string[] = [];
const loaded: string[] = [];
const runId = "e968ba9b-c8a3-438f-a5c8-93625e427905";
const prUrl = "https://github.com/org/project/pull/12";
// AC16: a second open PR with no Flow (no Flow names its URL) and no local review.
const bareRunId = "0f3c2a51-7d4e-4b8a-9c61-2e5f0a7b9d13";
const barePrUrl = "https://github.com/org/project/pull/13";
const bareStarts: unknown[] = [];
const boardRunId = "9c8a02c5-1d65-4faa-a407-8f263f83ac53";
let boardOrigin = "";
/** The skill in #14's session has registered its attempt (it does so while the review turn runs, here once it is released). */
let boardRegistered = false;
/** Detached starts for #14; Desktop Review v3 sends none. */
const boardStarts: unknown[] = [];
/** The review turns (text naming `keryx review state open`) each session received, in order. */
const reviewTurns: Array<{ sessionId: string; text: string; meta: unknown; options: { mode?: string; maxTokens?: number } | undefined }> = [];
let pausedAuto = false;
const autoContinues: unknown[] = [];
const autoBinding = () => ({ sessionId: boardOrigin, repo: "org/project", repositoryId: "RID", viewer: "me", number: 14, reviewId: "org-project-14-me", round: 1, baseSha: boardRun.baseSha, headSha: boardRun.headSha, generation: "fixture-generation", attemptId: boardRunId });
/** Every `session/set_mode` Desktop sent, in order. */
const modeSets: Array<{ sessionId: string; modeId: string }> = [];
/** While set, a `session/prompt` answers only once it resolves: that session's turn is in flight. */
let holdPrompt: Promise<void> | undefined;
let holdBoardReviewStatus: Promise<void> | undefined;
let boardLaunchStatusReads = 0;
let confirmingBoardReview = false;
const boardPrUrl = "https://github.com/org/project/pull/14";
let origin = "";
let bareOrigin = "";
const question = (id: string, reviewer: string, text: string) => ({
  id, reviewer, question: text, options: [], allowFreeform: true,
});
let questions = [
  question("question-logic", "review-logic", "Which revision should I inspect?"),
  question("question-contract", "review-pr-contract", "Where is the backend contract?"),
];
const run = {
  id: runId, source: "manual", state: "running", phase: "Dispatching reviewers", reason: "",
  baseSha: "b".repeat(40), headSha: "a".repeat(40), createdAt: "2026-11-20T00:00:00Z",
  startedAt: "2026-11-20T00:00:01Z", finishedAt: null, result: null, coordinatorActivity: [{ kind: "status", text: "Wave 1 started" }],
};
const boardRun = { ...run, id: boardRunId, headSha: "e".repeat(40) };
const bareRun = { ...run, id: bareRunId, baseSha: "d".repeat(40), headSha: "c".repeat(40), coordinatorActivity: [] };
let account: string | null = null;
let accountConfigured = false;
let connectedNewAccount = false;
let accountListReads = 0;
let accountListGate: Promise<void> | undefined;
let accountListError: string | undefined;
/** false: an older keryx that answers `_keryx/session_flags` without `subject`. */
let storesSubject = false;
/** Sessions the older keryx has saved: it saves a new session at its first turn and refuses flags before that. */
const saved = new Set<string>();
/** The session ids `session/prompt` was sent for. */
const prompted: string[] = [];
const transcript = new Map<string, string>();
/** The session ids whose flags write the older keryx has refused (the refusal sent to the app). */
const refusedFlags: string[] = [];
let newSessions = 0;
const closeRequests: Array<{ activeTurns: number; queuedMessages: number; drafts: number }> = [];
const stoppedSessions = new Set<string>();
const stored = new Map<string, { sessionId: string; cwd: string; title: string; updatedAt: string; _meta: { keryx: Record<string, unknown> } }>();
mockWindows("project-navigation");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return cwd;
    case "plugin:app|version": return "4.3.2";
    case "settings_get": return { recentProjects: [] };
    case "projects_state": return [];
    // The native close dialog's Cancel keeps the same frontend and ACP connection.
    case "project_request_close":
      closeRequests.push((args as { work: (typeof closeRequests)[number] }).work);
      return;
    case "flows_list": return [{ id: "505", idValid: true, dir: "505-review", title: "Review flow", prUrl }];
    case "pr_info": return { url: prUrl, number: 12 };
    case "acp_start": return { keryxPath: "/fixture/keryx" };
    case "version_check": return { ok: true };
    case "github_login": connectedNewAccount = true; return null;
    case "github_accounts": {
      const request = args as {action: string; cwd?: string; login?: string};
      if (request.action === "list") {
        accountListReads++;
        await accountListGate;
        if (accountListError) throw accountListError;
        return { accounts: [
          { login: "me", active: !connectedNewAccount }, { login: "second", active: false },
          ...(connectedNewAccount ? [{ login: "new-account", active: true }] : []),
        ] };
      }
      assert.equal(request.cwd, cwd);
      if (request.action === "bind") {
        account = request.login ?? null;
        accountConfigured = true;
      }
      return { eligible: true, configured: accountConfigured, login: account };
    }
    case "acp_send": {
      const { method, id, params } = JSON.parse(String((args as {message:string}).message));
      calls.push(method);
      if (method === "session/cancel") {
        stoppedSessions.add(params.sessionId);
        return;
      }
      if (["session/load", "session/resume", "_keryx/session_shown"].includes(method)) loaded.push(String((params as { sessionId?: string }).sessionId));
      let result: unknown;
      if (method === "_keryx/session_reviews") {
        const sessionId = (params as { sessionId: string }).sessionId;
        const candidates = [{ id: runId, number: 12, sessionId: origin, revision: { baseSha: run.baseSha, headSha: run.headSha } },
          { id: bareRunId, number: 13, sessionId: bareOrigin, revision: { baseSha: bareRun.baseSha, headSha: bareRun.headSha } },
          { id: boardRunId, number: 14, sessionId: boardRegistered ? boardOrigin : "", revision: { baseSha: boardRun.baseSha, headSha: boardRun.headSha } }];
        result = account === "me" ? candidates.filter(candidate => candidate.sessionId === sessionId).map(candidate => ({
          ...candidate, key: { repo: "org/project", repositoryId: "RID", viewer: "me", number: candidate.number },
        })) : [];
      } else if (method === "session/set_mode") {
        const { sessionId, modeId } = params as { sessionId: string; modeId: string };
        modeSets.push({ sessionId, modeId });
        result = {};
      } else if (method === "session/prompt") {
        const { sessionId, prompt } = params as { sessionId: string; prompt: { text: string }[] };
        prompted.push(sessionId);
        saved.add(sessionId);
        if (params._meta?.keryx?.automaticReviewContinue) {
          autoContinues.push(params);
          await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "Checkpoint changed; refresh the review." } }));
          return;
        }
        const text = prompt[0]?.text ?? "";
        transcript.set(sessionId, text);
        // The review-orchestrator skill in that session registers its package as the PR's attempt (v2 data in
        // runs.sqlite): from then on the session's review list and the run status show it for this session.
        if (text.includes("keryx review state open")) {
          reviewTurns.push({ sessionId, text, meta: params._meta?.keryx?.automaticReviewStart, options: params._meta?.keryx?.reviewOptions });
          if (text.includes(`--pr ${prUrl} `)) origin = sessionId;
          if (text.includes(`--pr ${barePrUrl} `)) bareOrigin = sessionId;
          if (text.includes(`--pr ${boardPrUrl} `)) {
            boardOrigin = sessionId;
            if (!stored.has(sessionId)) stored.set(sessionId, { sessionId, cwd, title: "New session", updatedAt: "2026-11-20T00:00:00Z", _meta: { keryx: {} } });
          }
        }
        if (params._meta?.keryx?.automaticReviewStart) {
          const meta = params._meta.keryx;
          await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId,
            update: { sessionUpdate: "_keryx/auto_review_ack", requestId: meta.automaticReviewRequestId, action: "start",
              binding: { ...meta.automaticReviewStart, ...meta.managedReview, round: 1, generation: "generation" } } } }));
        }
        if (holdPrompt) {
          // Native acp_send enqueues immediately. The turn's actual reply can follow other RPCs.
          void holdPrompt.then(() => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id,
            result: { stopReason: stoppedSessions.delete(sessionId) ? "cancelled" : "end_turn" } })));
          return;
        }
        result = { stopReason: "end_turn" };
      } else if (method === "session/load") {
        const { sessionId } = params as { sessionId: string };
        const text = transcript.get(sessionId);
        if (text) await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
          sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } },
        } }));
        result = {};
      } else if (method === "_keryx/session_flags") {
        const { sessionId, subject } = params as { sessionId: string; subject?: Record<string, unknown> };
        if (!storesSubject && !saved.has(sessionId)) {
          await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: `session ${sessionId} not found` } }));
          refusedFlags.push(sessionId);
          return;
        }
        const flags = storesSubject && subject ? { subject } : {};
        if (storesSubject) stored.set(sessionId, { sessionId, cwd, title: "PR session " + sessionId, updatedAt: new Date(Date.now() + stored.size).toISOString(), _meta: { keryx: flags } });
        result = flags;
      } else {
        result = method === "_keryx/session_auto_review" ? { runs: pausedAuto && params.sessionId === boardOrigin ? [{ binding: autoBinding(), state: "paused", stage: "reviewing", actions: ["continue"], requests: 1, startedAt: 0, deadline: Date.now() + 600_000, elapsedMs: 1, remainingMs: 599_999 }] : [] } : method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true, automaticReviewStart: true, automaticReviewAcknowledgement: true, automaticReviewContinue: true, automaticReviewStatus: true, extensions: ["_keryx/session_reviews", "_keryx/session_review_request"] } } }
          : method === "session/new" ? { sessionId: newSessions++ ? "nav-session-" + newSessions : "nav-session" }
          : method === "session/list" ? { sessions: [...stored.values()].reverse() } : { sessions: [] };
      }
      await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    case "review_board":
      // The PR panel's detail read (the session header link opens it).
      const detailNumber = (args as { number?: number }).number;
      if (detailNumber === 12 || detailNumber === 14) return { version: 1, viewer: account ?? "me", repositoryId: "RID", number: detailNumber,
        headSha: detailNumber === 14 ? boardRun.headSha : run.headSha, fetchedAt: "2026-11-19T00:00:00Z", comments: [], reviews: [], threads: [], checks: [], warnings: [] };
      // The Reviews tab reads its own list; the board reads counted below are the Pull requests tab's.
      if ((args as {reviewsOnly?: boolean}).reviewsOnly) {
        reviewReads.push(String((args as {cwd:string}).cwd));
        // Once the session starts a review, PR #12 has a running Review in this list.
        const reviews = origin ? [{ id: "review-12", number: 12, state: "running", freshness: { kind: "current" }, onHeadMove: "ask",
          closedAt: null, latestRound: 1, reviewed: null, archived: false, findings: null, publication: null, source: "manual", flowId: null, tokens: null,
          card: { number:12,title:"Navigation proof",url:prUrl,state:"open",draft:false,author:"author",assignees:[],reviewers:["me"],decision:null,ci:"passed",headSha:run.headSha,baseSha:run.baseSha,updatedAt:"2026-11-19T00:00:00Z" },
          rounds: [{ number: 1, baseSha: run.baseSha, headSha: run.headSha, previousRunId: null, attempts: [] }] }] : [];
        return { version: 1, repo:"org/project", repositories:["org/project"], repositoryId:"RID", viewer:account ?? "me",
          fetchedAt:"2026-11-19T00:00:00Z", reviews, warnings: [] };
      }
      reads.push(String((args as {cwd:string}).cwd));
      if (offline) throw new Error("unavailable: connection lost");
      return { version: 1, repo:"org/project", repositories:["org/project"], repositoryId:"RID", viewer:account ?? "me", fetchedAt:"2026-11-19T00:00:00Z",
        warnings: [], cards: [{ number:12,title:"Navigation proof",url:prUrl,state:"open",draft:false,author:"author",assignees:[],reviewers:["me"],decision:null,ci:"passed",headSha:run.headSha,baseSha:run.baseSha, ...(origin && account === "me" && { localReview: { active: true, ready: false, runState: "running", sessionId: origin, runId } }),updatedAt:"2026-11-19T00:00:00Z" },
          { number:13,title:"Bare proof",url:barePrUrl,state:"open",draft:false,author:"author",assignees:[],reviewers:[],decision:null,ci:"passed",headSha:bareRun.headSha,baseSha:bareRun.baseSha, ...(bareOrigin && account === "me" && { localReview: { active: true, ready: false, runState: "running", sessionId: bareOrigin, runId: bareRunId } }),updatedAt:"2026-11-18T00:00:00Z" },
          { number:14,title:"Board proof",url:boardPrUrl,state:"open",draft:false,author:"author",assignees:[],reviewers:[],decision:null,ci:"passed",headSha:boardRun.headSha,baseSha:boardRun.baseSha, ...(boardRegistered && account === "me" && { localReview: { active: true, ready: false, runState: "running", sessionId: boardOrigin, runId: boardRunId } }),updatedAt:"2026-11-17T00:00:00Z" }] };
    case "review_run": {
      const { action, target } = args as { action: { kind: string; activityId?: string; activityBefore?: number; sessionId?: string }; target: { number: number } };
      if (target.number === 14) {
        if (action.kind === "start") {
          boardStarts.push(action);
          return { version: 1, runs: [{ ...boardRun, sessionId: action.sessionId }], startedRunId: boardRunId };
        }
        if (holdBoardReviewStatus && action.kind === "status" && ++boardLaunchStatusReads > 1) {
          confirmingBoardReview = true;
          await holdBoardReviewStatus;
        }
        return { version: 1, runs: boardRegistered ? [{ ...boardRun, sessionId: boardOrigin }] : [] };
      }
      if (target.number === 13) {
        if (action.kind === "start") {
          bareStarts.push(action);
          return { version: 1, runs: [{ ...bareRun, sessionId: action.sessionId }], startedRunId: bareRunId };
        }
        return { version: 1, runs: bareOrigin && (action.activityId === undefined || action.activityId === bareRunId) ? [{ ...bareRun, sessionId: bareOrigin }] : [] };
      }
      assert.equal(target.number, 12);
      if (action.activityBefore !== undefined) {
        assert.deepEqual(action, { kind: "status", activityId: runId, activityBefore: 88 });
        return { version: 1, runs: [{ ...run, coordinatorActivity: [{ kind: "status", text: "Earlier scope validated" }] }] };
      }
      if (action.kind === "start") {
        starts.push(action);
        return { version: 1, runs: [{ ...run, sessionId: action.sessionId }], startedRunId: runId };
      }
      if (action.kind === "answer") {
        replies.push(action);
        if (refuseReply) {
          refuseReply = false;
          throw new Error("unavailable: Review reply could not be sent.");
        }
        questions = questions.filter(q => q.id !== (action as { questionId?: string }).questionId);
      }
      return { version: 1, runs: origin && (action.activityId === runId || action.kind === "answer")
        ? [{ ...run, sessionId: origin, pendingQuestions: questions, coordinatorActivityBefore: 88 }] : [] };
    }
    case "review_watcher": return { version: 1, state:"disabled", events:[] };
    case "issues_request": {
      // The GitHub group's Issues list: the account is verified, then the repository's issues are read.
      const { login, action } = args as { login: string; action: string };
      if (issuesUnavailable) throw "unavailable: GitHub could not be reached.";
      issueLogins.push(login);
      const viewer = { host: "github.com", login, nodeId: "U_" + login };
      return action === "list" ? { viewer, items: [], nextCursor: null, incomplete: false } : { viewer };
    }
    default: return null;
  }
}, { shouldMockEvents:true });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("../App");
const { ToastProvider } = await import("../components/Toasts");
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
/** The board modal (Stage 4): the full Pull requests or Issues board over the window. */
const boardModal = () => host.querySelector<HTMLElement>(".overlay.github-board-modal");
/** Closes the board modal the way a person leaves it: its Close button. */
async function closeBoard() {
  const close = boardModal()?.querySelector<HTMLButtonElement>(".github-board-modal-close");
  if (close) await React.act(() => close.click());
  assert.equal(boardModal(), null, "The board modal closes");
}
async function go(label: string) {
  // The board modal covers the menu: a scenario that moves on to a module leaves the board first.
  await closeBoard();
  const button = [...host.querySelectorAll<HTMLButtonElement>("main nav button")].find(b => b.textContent?.startsWith(label));
  assert.ok(button, "Missing project view " + label);
  await React.act(() => button.click());
}
/** The GitHub side-panel group's rail button: present only while GitHub is connected. */
const githubButton = () => host.querySelector<HTMLButtonElement>('.side-group-rail button[aria-label^="GitHub"]');
/** The Pull requests indicator, on the GitHub rail button since Stage 4: its dot, and its name for a screen reader. */
const pullsIndicator = () => githubButton()?.querySelector(".side-group-dot")?.getAttribute("data-indicator");
/**
 * Opens the full Pull requests board (Stage 4: the Pull requests screen left the menu): the GitHub rail button, the
 * Pull requests sub-tab, then Expand. The module under the modal stays what it was.
 */
async function openPullRequests() {
  if (boardModal()?.querySelector("h2")?.textContent === "Pull requests") return;
  await closeBoard();
  await waitFor("the GitHub rail button (GitHub connected)", () => !!githubButton());
  if (githubButton()!.getAttribute("aria-pressed") !== "true") await React.act(() => githubButton()!.click());
  const tab = [...host.querySelectorAll<HTMLButtonElement>('.side-panel [role="tab"]')].find(b => b.textContent === "Pull requests");
  assert.ok(tab, "The GitHub group offers Pull requests");
  if (tab.getAttribute("aria-selected") !== "true") await React.act(() => tab.click());
  const expand = [...host.querySelectorAll<HTMLButtonElement>(".side-panel button")].find(b => b.textContent?.trim() === "Expand");
  assert.ok(expand, "The GitHub group offers Expand");
  await React.act(() => expand.click());
  await waitFor("the Pull requests board modal", () => boardModal()?.querySelector("h2")?.textContent === "Pull requests");
}
/** The board's own Refresh: the GitHub panel has a button of the same name. */
const refreshBoard = () => boardModal()?.querySelector<HTMLButtonElement>('button[aria-label="Refresh pull requests"]') ?? null;
/** A button inside the board modal, by its name: the module under the modal (Reviews) has its own List and Board. */
const findBoardButton = (label: string) => [...(boardModal()?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
  .find(b => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
function boardButton(label: string) {
  const button = findBoardButton(label);
  assert.ok(button, "Missing board modal button " + label);
  return button;
}
/** Runs a command palette item by its label, with the palette opened by ⌘K. */
async function runPalette(label: string) {
  await React.act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true })); });
  const option = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.querySelector(".palette-label")?.textContent === label);
  assert.ok(option, "The palette offers " + label);
  await React.act(async () => option.click());
}
/** The module shown, by its label (a tab's screen-reader count, ", 1 active flows", is left out). */
const currentView = () => host.querySelector('main nav button[aria-current="page"]')?.textContent?.split(",")[0];
/**
 * The app's short timers (up to 2 s) started while `trackTimers` is on and not yet run or cleared: a state a
 * check can wait on, so a late reaction (a notice raised some milliseconds after a refusal) has run before it.
 */
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
let tracked: Set<unknown> | null = null;
globalThis.setTimeout = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const into = tracked && (ms ?? 0) <= 2000 ? tracked : null;
  const id = realSetTimeout((...callArgs: unknown[]) => { into?.delete(id); handler(...callArgs); }, ms, ...args);
  into?.add(id);
  return id;
}) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id?: Parameters<typeof clearTimeout>[0]) => { tracked?.delete(id); realClearTimeout(id); }) as typeof clearTimeout;
function trackTimers() {
  const set = new Set<unknown>();
  tracked = set;
  return { settled: () => set.size === 0, stop: () => { tracked = null; } };
}
/** Polls until `ok` holds, flushing React between polls; fails with `what` after `ms`. */
async function waitFor(what: string, ok: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what} (title: ${host.querySelector(".titlebar")?.textContent}, last calls: ${calls.slice(-6).join(", ")})`);
    await React.act(async () => { await new Promise(resolve => realSetTimeout(resolve, 10)); });
  }
}
function findButton(label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
}
function namedButton(label: string) {
  const button = findButton(label);
  assert.ok(button, "Missing button " + label);
  return button;
}

async function chooseAccount(login: string) {
  const picker = host.querySelector<HTMLSelectElement>('[role="dialog"] select');
  assert.ok(picker);
  assert.deepEqual([...picker.options].map(option => option.value), ["", "me", "second", "new-account"]);
  await React.act(() => {
    picker.value = login;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await React.act(() => namedButton("Use account").click());
  assert.equal(account, login);
}
try {
  await React.act(async () => root.render(<ToastProvider><App /></ToastProvider>));
  await waitFor("local project rail", () => !!findButton("Add a project"));
  await React.act(() => namedButton("Add a project").click());
  const modal = [...host.querySelectorAll('[role="dialog"]')].find(item => item.querySelector("h2")?.textContent === "Add Project");
  assert.ok(modal, "Project rail opens Add Project");
  const cancelProject = [...modal.querySelectorAll("button")].find(button => button.textContent === "Cancel");
  assert.ok(cancelProject);
  await React.act(() => cancelProject.click());
  const deadline = Date.now() + 2500;
  while (host.querySelector("textarea")?.disabled !== false && Date.now() < deadline) {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  const composer = host.querySelector<HTMLTextAreaElement>("textarea");
  assert.ok(composer && !composer.disabled, "ACP session composer is ready");
  const { getPrefs, setPrefs } = await import("../lib/prefs");
  const previousPanel = getPrefs().sidePanel;
  await React.act(() => setPrefs({ sidePanel: "session", sidePanelSub: { session: "overview" } }));
  const runtime = () => host.querySelector('section[aria-label="Runtime"]');
  await waitFor("the Info panel shows the app and connected CLI versions", () =>
    runtime()?.textContent?.includes("Keryx Desktop4.3.2Keryx CLI1.0.0") === true);
  assert.ok(runtime()?.textContent?.includes("ConnectionLocal"));
  assert.doesNotMatch(host.querySelector(".usage-footer")!.textContent!, /Desktop|CLI/);
  // D7: no binding yet, and gh's active account is "me", so GitHub is connected with no board viewer. The GitHub group's
  // Issues read with gh's active login, as the Issues screen did before Stage 4.
  await waitFor("GitHub is connected through gh's active account", () => !!githubButton());
  await React.act(() => setPrefs({ sidePanel: "github", sidePanelSub: { ...getPrefs().sidePanelSub, github: "issues" } }));
  await waitFor("the group's Issues read with gh's active login", () => issueLogins.includes("me"));
  assert.ok(issueLogins.every(login => login === "me"), "No other login reads the issues");
  await React.act(() => setPrefs({ sidePanel: previousPanel, sidePanelSub: { ...getPrefs().sidePanelSub, github: "pulls" } }));
  assert.ok(host.textContent?.includes("Choose a GitHub account"));
  await React.act(() => namedButton("Manage GitHub accounts").click());
  assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Integrations");
  const beforeRefresh = accountListReads;
  let finishList!: () => void;
  accountListGate = new Promise(resolve => { finishList = resolve; });
  const refreshAccounts = namedButton("Refresh accounts");
  await React.act(() => {
    refreshAccounts.click();
    refreshAccounts.click();
  });
  assert.ok(refreshAccounts.disabled);
  await React.act(() => refreshAccounts.click());
  assert.equal(accountListReads, beforeRefresh + 1);
  await React.act(() => finishList());
  assert.equal(refreshAccounts.disabled, false);
  for (const message of [
    "Unknown command: accounts. Run `keryx review --help` for the list.",
    "unavailable: The selected Keryx CLI did not return a valid Review response. Check the CLI version in Settings.",
    "unavailable: The selected Keryx CLI did not return a valid Review response.",
  ]) {
    accountListError = message;
    await React.act(() => refreshAccounts.click());
    assert.ok(host.querySelector('[role="alert"]')?.textContent?.includes("choose Bundled keryx"));
    assert.ok(namedButton("Connect account").disabled);
  }
  accountListError = undefined;
  await React.act(() => refreshAccounts.click());
  await React.act(() => namedButton("Connect account").click());
  assert.ok(connectedNewAccount && host.textContent?.includes("@new-account"));
  await React.act(() => namedButton("Close Settings").click());
  await chooseAccount("me");
  assert.equal(host.querySelector(".usage-footer .project-github-account")?.textContent, "GitHub · @me");
  assert.ok(host.querySelector('.side-group-rail button[aria-label="Session"]'));
  assert.equal(host.querySelector('.titlebar-right button[aria-label="Activity"]'), null);
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "Keep this unsent draft");
    composer.dispatchEvent(new Event("input", { bubbles:true }));
  });
  // Review warms once for the active gh account and once after onboarding binds it.
  const accountReads = [cwd, cwd];
  assert.deepEqual(reads, accountReads);
  // Stage 4: the Pull requests indicator is the GitHub rail button's (dot and name); the menu has only the Reviews dot.
  assert.equal(pullsIndicator(), "attention", "Review requests reach the GitHub rail button on Sessions");
  assert.equal(githubButton()?.getAttribute("aria-label"), "GitHub, Review or changes requested");
  assert.equal(host.querySelectorAll("main nav .review-tab-dot:not(.reviews-tab-dot)").length, 0, "The menu has no Pull requests dot");
  assert.ok(reviewReads.length > 0, "The Reviews list is read while its tab is hidden");
  assert.equal(host.querySelector("nav .reviews-tab-dot"), null, "No Review waits on the viewer");
  const hiddenReviewReads = reviewReads.length;
  const press = (key: string) => React.act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true })); });
  await press("3");
  assert.equal(currentView(), "Reviews");
  assert.ok(host.textContent?.includes("No Keryx reviews yet"));
  assert.ok(reviewReads.length > hiddenReviewReads, "Showing the Reviews tab reads the list again");
  // AC1: ⌘5 and ⌘6 (Issues and Metaproject before Stage 4) name no module any more: the view stays.
  await press("5");
  assert.equal(currentView(), "Reviews", "⌘5 opens nothing");
  await press("6");
  assert.equal(currentView(), "Reviews", "⌘6 opens nothing");
  // AC3: while GitHub is connected, Choose a pull request opens the GitHub group on Pull requests; the module stays Reviews.
  assert.equal(host.querySelector(".side-panel"), null, "The side panel starts closed");
  await React.act(() => namedButton("Choose a pull request").click());
  assert.equal(currentView(), "Reviews", "The module stays Reviews");
  assert.equal(host.querySelector(".side-panel .side-group-title")?.textContent, "GitHub");
  assert.equal(host.querySelector('.side-panel [role="tab"][aria-selected="true"]')?.textContent, "Pull requests");
  assert.equal(githubButton()?.getAttribute("aria-pressed"), "true");
  assert.ok(host.querySelector('.side-panel button[aria-label="#12, Navigation proof, Open"]'), "The group lists the PRs from the layer");
  await openPullRequests();
  assert.equal(host.querySelector('.titlebar-right button[aria-label="Activity"]'), null);
  assert.ok(boardModal()?.textContent?.includes("Navigation proof"));
  const browserLink = () => boardModal()?.querySelector<HTMLAnchorElement>('a[aria-label="Open on GitHub: PR #12"]');
  assert.equal(browserLink()?.href, prUrl);
  // R1-m11: the PR board's own toggles; the Reviews module under the modal has buttons of the same names.
  await React.act(() => boardButton("List").click());
  assert.equal(boardButton("List").getAttribute("aria-pressed"), "true", "The PR board shows its list");
  assert.equal(browserLink()?.href, prUrl);
  assert.ok(boardButton("Open in session for #12"));
  await React.act(() => boardButton("Board").click());
  assert.equal(boardButton("Board").getAttribute("aria-pressed"), "true", "The PR board shows its columns again");
  // The board is a modal over the module it was opened on: Reviews stays the module, and the session view stays hidden.
  assert.equal(currentView(), "Reviews");
  assert.ok(composer.closest("[hidden]"));
  assert.equal(boardModal()?.contains(composer), false);
  await closeBoard();
  await React.act(() => namedButton("Settings").click());
  assert.equal(host.querySelector('main .project-views'), null);
  assert.equal(githubButton(), null, "Settings has no rail");
  await React.act(() => namedButton("Close Settings").click());
  assert.equal(currentView(), "Reviews", "Settings returns to the module under the board");
  assert.equal(githubButton()?.getAttribute("aria-label"), "GitHub, Review or changes requested");
  // R1-M2: Settings opened from inside the board modal (the Issues board's GitHub accounts link) keeps the board. It is not
  // drawn over Settings; Back shows it again over the same module, and focus stays in it, not on the Sessions composer.
  await go("Sessions");
  issuesUnavailable = true;
  await runPalette("Open issue board");
  await waitFor("the Issues board offers its GitHub accounts link", () => !!findBoardButton("GitHub accounts"));
  await React.act(() => boardButton("GitHub accounts").click());
  assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Integrations");
  assert.equal(boardModal(), null, "The board modal is not drawn over Settings");
  issuesUnavailable = false;
  await React.act(() => namedButton("Close Settings").click());
  assert.equal(currentView(), "Sessions", "Back returns to the module under the board");
  assert.equal(boardModal()?.querySelector("h2")?.textContent, "Issues", "Back shows the board modal again");
  // Back's focus restore runs on the next frame: by the frame after it, focus must still be inside the board modal.
  await React.act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  await React.act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  assert.notEqual(document.activeElement, composer, "Back does not move focus to the composer under the board modal");
  assert.ok(boardModal()?.contains(document.activeElement), "Focus stays in the board modal");
  await closeBoard();
  // F-001: a palette command that leaves Settings for a panel or a board goes there, not back: the board kept under Settings
  // is dropped, not drawn again over the panel, and the board asked for is the one shown.
  const keepIssuesBoardUnderSettings = async () => {
    issuesUnavailable = true;
    await runPalette("Open issue board");
    await waitFor("the Issues board offers its GitHub accounts link", () => !!findBoardButton("GitHub accounts"));
    await React.act(() => boardButton("GitHub accounts").click());
    assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Integrations");
    assert.equal(boardModal(), null, "The kept board is not drawn over Settings");
    issuesUnavailable = false;
  };
  await keepIssuesBoardUnderSettings();
  await runPalette("Show session panel");
  assert.equal(currentView(), "Sessions", "Show session panel leaves Settings");
  assert.equal(boardModal(), null, "The board kept under Settings does not come back over the session panel");
  assert.equal(host.querySelector(".side-panel .side-group-title")?.textContent, "Session");
  await keepIssuesBoardUnderSettings();
  await runPalette("Open pull request board");
  assert.equal(boardModal()?.querySelector("h2")?.textContent, "Pull requests", "The board asked for is shown, not the kept one");
  await closeBoard();
  // F-001: Settings opened from Project Settings (its Manage GitHub accounts link) returns there on Back. A palette command
  // that leaves Settings for a panel or a board does not reopen Project Settings over it.
  const projectSettingsDialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .find(dialog => dialog.querySelector("h2")?.textContent === "Project Settings");
  const integrationsFromProjectSettings = async () => {
    await React.act(() => host.querySelector<HTMLButtonElement>(".project-switcher")!.click());
    const menuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === "Project Settings");
    assert.ok(menuItem, "The project menu offers Project Settings");
    await React.act(() => menuItem.click());
    const manage = [...(projectSettingsDialog()?.querySelectorAll("button") ?? [])].find(button => button.textContent?.trim() === "Manage GitHub accounts");
    assert.ok(manage, "Project Settings offers Manage GitHub accounts");
    await React.act(() => manage.click());
    assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Integrations");
    assert.equal(projectSettingsDialog(), undefined, "Project Settings is closed while Settings is shown");
  };
  await integrationsFromProjectSettings();
  await React.act(() => namedButton("Close Settings").click());
  const reopened = projectSettingsDialog();
  assert.ok(reopened, "Back returns to Project Settings");
  await React.act(() => [...reopened.querySelectorAll("button")].find(button => button.textContent?.trim() === "Close")!.click());
  assert.equal(projectSettingsDialog(), undefined);
  await integrationsFromProjectSettings();
  await runPalette("Open pull requests");
  assert.equal(projectSettingsDialog(), undefined, "Project Settings does not reopen over the GitHub group");
  assert.equal(host.querySelector(".side-panel .side-group-title")?.textContent, "GitHub");
  await integrationsFromProjectSettings();
  await runPalette("Open pull request board");
  assert.equal(projectSettingsDialog(), undefined, "Project Settings does not reopen over the board");
  assert.equal(boardModal()?.querySelector("h2")?.textContent, "Pull requests", "The board asked for is shown");
  await closeBoard();
  // F-006: leaving Settings any other way (here ⌘2) drops the Project Settings return, so a later Settings session opened
  // elsewhere (⌘,) goes back to its own module on Back, without Project Settings over it.
  await integrationsFromProjectSettings();
  await press("2");
  assert.equal(currentView(), "Flows", "⌘2 leaves Settings for Flows");
  assert.equal(projectSettingsDialog(), undefined, "Project Settings is not reopened over Flows");
  await press(",");
  assert.equal(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent, "Appearance", "⌘, opens Settings");
  await React.act(() => namedButton("Close Settings").click());
  assert.equal(currentView(), "Flows", "Back returns to Flows");
  assert.equal(projectSettingsDialog(), undefined, "Back from a later Settings session does not reopen Project Settings");
  await go("Sessions");
  // R1-M3: Settings has no rail, no side panel and no board modal. The palette's side-panel and board commands leave it
  // first, as Back does, so the group or the board they open is shown.
  await React.act(() => namedButton("Settings").click());
  await runPalette("Show session panel");
  assert.equal(currentView(), "Sessions", "Show session panel leaves Settings for the module it was opened from");
  assert.equal(host.querySelector(".side-panel .side-group-title")?.textContent, "Session");
  await React.act(() => namedButton("Settings").click());
  await runPalette("Open pull request board");
  assert.equal(currentView(), "Sessions", "Open pull request board leaves Settings");
  assert.equal(boardModal()?.querySelector("h2")?.textContent, "Pull requests", "The board modal is shown");
  await closeBoard();
  await React.act(() => namedButton("Settings").click());
  await runPalette("Open pull requests");
  assert.equal(currentView(), "Sessions", "Open pull requests leaves Settings");
  assert.equal(host.querySelector(".side-panel .side-group-title")?.textContent, "GitHub");
  assert.equal(host.querySelector('.side-panel [role="tab"][aria-selected="true"]')?.textContent, "Pull requests");
  await go("Flows");
  assert.equal(pullsIndicator(), "attention", "Flows keeps the project notice");
  offline = true;
  await openPullRequests();
  assert.equal(currentView(), "Flows", "The board opens over Flows");
  assert.deepEqual(reads, accountReads, "Opening the board reads nothing: the layer holds the snapshot");
  assert.ok(boardModal()?.textContent?.includes("Navigation proof"));
  const refresh = refreshBoard();
  assert.ok(refresh && !refresh.disabled);
  await React.act(() => refresh.click());
  assert.ok(boardModal()?.textContent?.includes("Last available snapshot"));
  assert.ok(boardModal()?.textContent?.includes("Navigation proof"));
  assert.deepEqual(reads, [...accountReads, cwd]);
  await go("Sessions");
  const current = host.querySelector<HTMLTextAreaElement>("textarea");
  assert.ok(current && !current.disabled);
  assert.equal(current.closest("[hidden]"), null);
  assert.equal(current.value, "Keep this unsent draft");
  offline = false;
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(current, `Сделай адаптивное ревью ${prUrl} с review-orchestrator`);
    current.dispatchEvent(new Event("input", { bubbles:true }));
  });
  const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
  await React.act(() => send.click());
  const dialog = document.querySelector('.review-launch-overlay [role="dialog"]')!;
  assert.ok(dialog?.textContent?.includes("Run review"));
  assert.equal(dialog.querySelector<HTMLSelectElement>('select[aria-label="Pull request"]')!.value, "12");
  assert.equal(starts.length, 0, "Preparing a review never starts the detached worker");
  const apply = [...dialog.querySelectorAll("button")].find(button => button.textContent === "Start review");
  assert.ok(apply && !apply.disabled);
  await React.act(() => apply.click());
  // AC6 (Desktop Review v3): Apply sends the review turn into this same session and starts no detached worker.
  await waitFor("the review turn reaches the requesting session", () => reviewTurns.length === 1);
  assert.deepEqual(starts, [], "Apply sends no review_run start");
  assert.equal(reviewTurns[0]!.sessionId, "nav-session"); // length checked above
  const firstTurn = reviewTurns[0]!.text;
  for (const part of ["review-orchestrator", prUrl, `--base ${run.baseSha} --head ${run.headSha}`, "keryx review state open", "--session nav-session",
    "--source desktop", "Flow 505", `Request: Сделай адаптивное ревью ${prUrl} с review-orchestrator`]) {
    assert.ok(firstTurn.includes(part), `The review turn names ${part}`);
  }
  assert.ok(!calls.includes("_keryx/session_review_request"), "No v2 launch receipt is written");
  // AC9: the attempt the skill registered for this session (v2 data) shows in the session review card.
  await waitFor("the session review card shows the registered attempt", () => /2 questions are waiting for a reply/.test(host.textContent ?? ""));
  // The running round is pinned above the composer, not the last transcript item, and stays compact until expanded.
  await waitFor("the running round's card is pinned above the composer", () => !!host.querySelector(".composer-dock .session-review-pinned .session-review-item"));
  assert.equal(host.querySelector(".transcript .session-review-item"), null, "A running round is not in the transcript");
  assert.equal([...host.querySelectorAll("summary")].find(summary => summary.textContent === "Review activity"), undefined, "Compact by default");
  await React.act(() => host.querySelector<HTMLButtonElement>('.session-review-toggle[aria-expanded="false"]')!.click());
  const activity = [...host.querySelectorAll("summary")].find(summary => summary.textContent === "Review activity");
  assert.ok(activity);
  await React.act(() => activity.click());
  await React.act(() => namedButton("Load earlier activity").click());
  assert.match(host.querySelector('[aria-label="Coordinator activity"]')?.textContent ?? "", /Earlier scope validated.*Wave 1 started/);
  assert.equal(findButton("Load earlier activity"), undefined);
  await React.act(() => namedButton("Back to latest activity").click());
  assert.doesNotMatch(host.querySelector('[aria-label="Coordinator activity"]')?.textContent ?? "", /Earlier scope validated/);
  const contract = [...host.querySelectorAll<HTMLFieldSetElement>(".session-review-activity fieldset")]
    .find(field => field.querySelector("legend")?.textContent === "review-pr-contract");
  assert.ok(contract);
  const replyField = contract.querySelector<HTMLTextAreaElement>("textarea");
  const replyButton = contract.querySelector<HTMLButtonElement>('button[type="submit"]');
  assert.ok(replyField && replyButton);
  assert.ok(!current.disabled, "An active review leaves the regular chat composer available");
  const note = "Read the pinned contract in the backend checkout.";
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(replyField, note);
    replyField.dispatchEvent(new Event("input", { bubbles:true }));
  });
  await React.act(() => replyButton.click());
  assert.equal(replyField.value, note, "A failed send keeps the draft for the same review question");
  assert.match(host.textContent ?? "", /Review reply could not be sent/);
  await React.act(() => replyButton.click());
  const reply = { kind: "answer", id: runId, questionId: "question-contract", answer: note };
  assert.deepEqual(replies, [reply, reply]);
  assert.match(host.textContent ?? "", /1 question is waiting for a reply/);
  assert.deepEqual(prompted, ["nav-session"], "Answers and status reads send no turn: the review turn is the only one");
  await openPullRequests();
  // The board learns of the session's registered attempt from its next read (v2 data on the card slot).
  await React.act(() => refreshBoard()!.click());
  await waitFor("#12's slot shows the registered attempt", () => /^Review · (running|needs your answer)$/.test(host.querySelector('[aria-label="Keryx work for #12"] [data-slot="review"]')?.textContent ?? ""));
  assert.match(host.querySelector('[aria-label="Keryx work for #12"] [data-slot="review"]')?.textContent ?? "", /^Review · (running|needs your answer)$/);
  // The card opens the exact ACP conversation that started this review.
  const countBeforeReopen = newSessions;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reviewAction = [...host.querySelectorAll<HTMLButtonElement>("button[aria-label]")]
      .find(b => /^Review · (running|needs your answer) for #12$/.test(b.getAttribute("aria-label") ?? ""));
    assert.ok(reviewAction, "The PR card offers its review");
    await React.act(async () => { reviewAction.click(); });
    // Opening the session navigates out of the board modal, which closes.
    await waitFor("the originating review session opens", () => !boardModal() && currentView() === "Sessions");
    assert.equal(newSessions, countBeforeReopen, "Reopening the review creates no new session");
    await openPullRequests();
  }

  // "Open in session" with an older keryx: a new session opens, the PR URL waits in the composer, a notice says the binding was not saved.
  const shownComposer = () => [...host.querySelectorAll<HTMLTextAreaElement>("textarea")].find(t => !t.closest("[hidden]"));
  const opened = () => calls.filter(method => method === "session/new").length;
  const firstOpen = opened();
  const turnsBeforeOpen = prompted.length;
  const timers = trackTimers();
  await React.act(() => namedButton("Open in session for #12").click());
  await waitFor("the composer holds the PR URL", () => shownComposer()?.value === prUrl);
  assert.equal(opened(), firstOpen + 1);
  assert.equal(prompted.length, turnsBeforeOpen, "The PR URL is not sent");
  // keryx has not saved the new session yet: it refuses the binding, which waits for the first turn without a notice.
  const flagWrites = () => calls.filter(method => method === "_keryx/session_flags").length;
  // TP-R4-006: every notice element added from here on, with the turns sent when it appeared.
  const notSaved = /did not save the pull request binding/;
  const notices: number[] = [];
  const watcher = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node instanceof Element && node.matches(".notice") && notSaved.test(node.textContent ?? "")) notices.push(prompted.length - turnsBeforeOpen);
    }
  });
  watcher.observe(host, { childList: true, subtree: true });
  // Wait on states, not on time: keryx refused the binding, and every short timer the app started since the
  // press has run, so a notice raised some time after the refusal is there before the check.
  await waitFor("keryx refused the first binding attempt and the app's timers ran", () => refusedFlags.length > 0 && timers.settled(), 4000);
  timers.stop();
  await React.act(async () => {});
  assert.ok(!notSaved.test(host.textContent ?? ""), "No notice before keryx has saved the session");
  const refusedWrites = flagWrites();
  // The first turn saves the session; the binding is tried again after it and keryx answers without subject.
  await React.act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  await waitFor("the notice that the binding was not saved", () => /did not save the pull request binding/.test(host.textContent ?? ""));
  assert.equal(prompted.length, turnsBeforeOpen + 1, "One turn was sent");
  assert.ok(flagWrites() > refusedWrites, "The binding was tried again after the turn");
  const olderTurns = [...prompted];
  // A keryx that stores the subject: the second press opens a bound session, the third opens the same one.
  storesSubject = true;
  await openPullRequests();
  await React.act(() => namedButton("Open in session for #12").click());
  await waitFor("keryx stores the bound session", () => stored.size === 1 && shownComposer()?.value === prUrl);
  watcher.disconnect();
  assert.deepEqual(notices, [1], "The older keryx's notice appeared once, after the first turn");
  assert.equal(opened(), firstOpen + 2);
  await openPullRequests();
  await waitFor("#12 counts its bound session", () => !!findButton("Session for #12"));
  await React.act(() => namedButton("Session for #12").click());
  await waitFor("the session header names PR #12", () => host.querySelector(".titlebar")?.textContent?.includes("PR org/project#12") === true);
  assert.equal(opened(), firstOpen + 2, "Open in session again reuses the bound session");
  // /review without a target in the PR-bound session preselects the PR.
  const draft = shownComposer()!;
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, "/review");
    draft.dispatchEvent(new Event("input", { bubbles:true }));
  });
  await React.act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  await waitFor("the launch dialog", () => !!document.querySelector('.review-launch-overlay [role="dialog"]')?.textContent?.includes("Run review"));
  const launch = document.querySelector('.review-launch-overlay [role="dialog"]');
  assert.ok(launch && launch.textContent?.includes("Run review"));
  assert.equal(launch.querySelector<HTMLInputElement>("input.text-input")?.value, prUrl);
  assert.equal(launch.querySelector<HTMLSelectElement>('select[aria-label="Pull request"]')?.value, "12");
  await React.act(() => [...launch.querySelectorAll("button")].find(button => button.textContent === "Cancel")!.click());
  // The menu's New session creates another session bound to the same PR.
  await openPullRequests();
  await React.act(() => namedButton("More sessions for #12").click());
  const menuNew = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "New session");
  assert.ok(menuNew);
  await React.act(() => menuNew.click());
  await waitFor("keryx stores the second bound session", () => stored.size === 2);
  assert.equal(opened(), firstOpen + 3);
  assert.ok([...stored.values()].every(entry => (entry._meta.keryx.subject as { number?: number } | undefined)?.number === 12));
  // Stage 2: the session header opens the item modal over Sessions (no nav change to Pull requests).
  const itemModal = () => host.querySelector<HTMLElement>('.overlay[data-size="wide"]');
  const closeItemModal = () => itemModal()?.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
  await waitFor("the header links the new session's PR", () => !!findButton("PR org/project#12"));
  await React.act(() => namedButton("PR org/project#12").click());
  await waitFor("the PR item modal opens", () => !!itemModal()?.querySelector(".review-detail-panel"));
  assert.ok(host.querySelector('main nav button[aria-current="page"]')?.textContent?.startsWith("Sessions"));
  assert.ok(closeItemModal());
  await React.act(() => closeItemModal()!.click());
  await waitFor("the PR item modal closes", () => !itemModal());
  await React.act(() => namedButton("PR org/project#12").click());
  await waitFor("the PR item modal opens again from a second header press", () => !!itemModal()?.querySelector(".review-detail-panel"));
  await React.act(() => closeItemModal()!.click());
  await waitFor("the PR item modal closes again", () => !itemModal());

  // AC16: PR without Flow and review -> Open in session -> /review -> review link on the card.
  await openPullRequests();
  const bareSlot = (slot: string) => host.querySelector(`[aria-label="Keryx work for #13"] [data-slot="${slot}"] button`)?.textContent;
  assert.equal(bareSlot("review"), "Run review", "#13 has no local review");
  assert.equal(bareSlot("flow"), "Create Flow", "#13 has no Flow");
  assert.equal(bareSlot("session"), "Open in session", "#13 has no bound session");
  const beforeBare = opened();
  await React.act(() => namedButton("Open in session for #13").click());
  await waitFor("keryx stores #13's bound session", () => [...stored.values()].some(entry => (entry._meta.keryx.subject as { number?: number } | undefined)?.number === 13));
  await waitFor("the composer holds #13's URL", () => shownComposer()?.value === barePrUrl);
  assert.equal(opened(), beforeBare + 1, "Open in session creates one session");
  const bareSessions = [...stored.values()].filter(entry => (entry._meta.keryx.subject as { number?: number } | undefined)?.number === 13);
  assert.equal(bareSessions.length, 1, "The new session is bound to #13");
  const bareSession = bareSessions[0]!.sessionId; // length checked above
  assert.deepEqual(bareSessions[0]!._meta.keryx.subject, { kind: "pr", repo: "org/project", number: 13, url: barePrUrl, repositoryId: "RID" });
  assert.equal(shownComposer()?.value, barePrUrl, "The composer holds the PR URL");
  assert.ok(host.querySelector(".titlebar")?.textContent?.includes("PR org/project#13"));
  // Pressing it again, from another session, opens the same session: no second session/new.
  await openPullRequests();
  // "latest" opens the newest of #12's two bound sessions: the one the menu created.
  const newest12 = [...stored.values()].filter(entry => (entry._meta.keryx.subject as { number?: number } | undefined)?.number === 12)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!.sessionId; // two are stored, asserted above
  await React.act(() => namedButton("2 sessions for #12").click());
  await waitFor("the newest #12 session is shown", () => loaded.at(-1) === newest12
    && host.querySelector(".titlebar")?.textContent?.includes("PR org/project#12") === true);
  await openPullRequests();
  assert.equal(bareSlot("session"), "Session");
  const loadsBefore = loaded.length;
  await React.act(() => namedButton("Session for #13").click());
  await waitFor("#13's bound session is shown again", () => loaded.length > loadsBefore
    && host.querySelector(".titlebar")?.textContent?.includes("PR org/project#13") === true);
  assert.equal(opened(), beforeBare + 1, "The second press reuses the bound session");
  assert.equal(stored.size, 3);
  assert.deepEqual(loaded.slice(loadsBefore), [bareSession], "The bound session is shown again");
  assert.equal(shownComposer()?.value, barePrUrl, "Its unsent draft is still there");
  assert.ok(host.querySelector(".titlebar")?.textContent?.includes("PR org/project#13"));
  // /review without a target preselects the bound PR.
  const bareDraft = shownComposer()!;
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(bareDraft, "/review");
    bareDraft.dispatchEvent(new Event("input", { bubbles:true }));
  });
  await React.act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  await waitFor("the launch dialog for #13", () => !!document.querySelector('.review-launch-overlay [role="dialog"]')?.textContent?.includes("Run review"));
  const bareLaunch = document.querySelector('.review-launch-overlay [role="dialog"]');
  assert.ok(bareLaunch && bareLaunch.textContent?.includes("Run review"));
  assert.equal(bareLaunch.querySelector<HTMLInputElement>("input.text-input")?.value, barePrUrl);
  assert.equal(bareLaunch.querySelector<HTMLSelectElement>('select[aria-label="Pull request"]')?.value, "13");
  const bareApply = [...bareLaunch.querySelectorAll("button")].find(button => button.textContent === "Start review");
  assert.ok(bareApply && !bareApply.disabled);
  await React.act(() => bareApply.click());
  await waitFor("the launch dialog closes after the review turn", () => reviewTurns.length === 2 && !document.querySelector('.review-launch-overlay [role="dialog"]'));
  assert.deepEqual(bareStarts, [], "Apply sends no review_run start");
  assert.equal(reviewTurns[1]!.sessionId, bareSession, "The review turn goes into #13's bound session"); // length checked above
  for (const part of ["review-orchestrator", barePrUrl, `--base ${bareRun.baseSha} --head ${bareRun.headSha}`, "keryx review state open", `--session ${bareSession}`]) {
    assert.ok(reviewTurns[1]!.text.includes(part), `#13's review turn names ${part}`);
  }
  assert.ok(!reviewTurns[1]!.text.includes("Request:"), "A bare /review carries no request line");
  // The attempt the skill registered is the card's review link once the board reads again.
  await openPullRequests();
  await React.act(() => refreshBoard()!.click());
  await waitFor("#13's review slot shows the registered attempt", () => bareSlot("review") === "Review · running");
  assert.equal(bareSlot("flow"), "Create Flow");
  assert.equal(bareSlot("session"), "Session");
  assert.deepEqual(prompted, [...olderTurns, bareSession], "Neither the PR URL nor /review is sent as a prompt; the review turn is");
  const openBeforeBoardLaunch = newSessions;
  // AC5: Run review on the board opens a new session bound to #14 (none is bound yet) and sends the review turn there.
  // The turn stays in flight until `releasePrompt`, so a second Run review meets a busy session (AC8).
  let releasePrompt!: () => void;
  holdPrompt = new Promise(resolve => { releasePrompt = resolve; });
  let releaseBoardReviewStatus!: () => void;
  await React.act(() => namedButton("Run review for #14").click());
  await waitFor("the board launch dialog", () => !!document.querySelector('.review-launch-overlay [role="dialog"]')?.textContent?.includes("Run review"));
  const selectInDialog = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.review-launch-overlay [role="dialog"] button')].find(button => button.textContent === label)!.click();
  const startInDialog = () => selectInDialog("Start review");
  const tokenInput = [...document.querySelectorAll(".review-launch-overlay label")].find(label => label.textContent?.startsWith("Token limit"))!.querySelector("input")!;
  const setLimit = (value: string) => React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(tokenInput, value);
    tokenInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const beforeCappedReview = prompted.length;
  await React.act(() => selectInDialog("Manual"));
  await setLimit("8000");
  assert.equal(tokenInput.getAttribute("aria-invalid"), "true");
  assert.equal([...document.querySelectorAll<HTMLButtonElement>('.review-launch-overlay [role="dialog"] button')].find(button => button.textContent === "Start review")?.disabled, true);
  await React.act(() => startInDialog());
  assert.match(document.querySelector('.review-launch-overlay [role="dialog"]')?.textContent ?? "", /cannot enforce a hard token limit/);
  assert.equal(newSessions, openBeforeBoardLaunch);
  assert.equal(prompted.length, beforeCappedReview);
  await React.act(() => selectInDialog("Auto"));
  assert.equal(tokenInput.getAttribute("aria-invalid"), "false", "The negotiated Auto host enforces the token cap");
  holdBoardReviewStatus = new Promise(resolve => { releaseBoardReviewStatus = resolve; });
  await React.act(() => startInDialog());
  // The review start shows its session: the launch dialog and the board modal both close.
  await waitFor("the board launch sends its review turn and closes", () => !!boardOrigin && !document.querySelector('.review-launch-overlay [role="dialog"]')
    && !boardModal());
  assert.equal(newSessions, openBeforeBoardLaunch + 1);
  assert.deepEqual(boardStarts, [], "Run review sends no review_run start");
  assert.deepEqual(reviewTurns.slice(2).map(turn => turn.sessionId), [boardOrigin]);
  assert.deepEqual(modeSets.filter(set => set.sessionId === boardOrigin), []);
  assert.equal(reviewTurns[2]?.options?.mode, "auto");
  assert.equal(reviewTurns[2]?.options?.maxTokens, 8000);
  assert.deepEqual(reviewTurns[2]?.meta, { sessionId: boardOrigin, repo: "org/project", repositoryId: "RID", viewer: "me",
    number: 14, baseSha: boardRun.baseSha, headSha: boardRun.headSha });
  assert.ok(!modeSets.some(set => set.sessionId === bareSession), "A typed /review leaves its session's mode alone");
  for (const part of ["review-orchestrator", boardPrUrl, `--base ${boardRun.baseSha} --head ${boardRun.headSha}`, "keryx review state open", `--session ${boardOrigin}`]) {
    assert.ok(reviewTurns[2]!.text.includes(part), `#14's review turn names ${part}`); // three turns asserted above
  }
  await waitFor("the new session is bound to #14", () => host.querySelector(".titlebar")?.textContent?.includes("PR org/project#14") === true);
  // AC8: a turn already accepted for this PR exposes its existing round, before its package is registered.
  const turnsWhileBusy = prompted.length;
  await waitFor("the review history call is pending after launch", () => confirmingBoardReview);
  await openPullRequests();
  assert.ok(findButton("Review · running for #14"), "The accepted review updates the PR row before the pending history read");
  await React.act(() => releaseBoardReviewStatus());
  holdBoardReviewStatus = undefined;
  await React.act(() => namedButton("Review · running for #14").click());
  await waitFor("the running review opens its original session", () => !boardModal() && host.querySelector(".titlebar")?.textContent?.includes("PR org/project#14") === true);
  assert.equal(document.querySelector('.review-launch-overlay [role="dialog"]'), null);
  assert.equal(prompted.length, turnsWhileBusy, "A busy session gets no second turn");
  assert.deepEqual(boardStarts, [], "A busy session starts no detached worker");
  assert.equal(newSessions, openBeforeBoardLaunch + 1, "The busy session is reused, not replaced");
  const composerWhileWorking = host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  function editComposer(text: string) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(composerWhileWorking, text);
    composerWhileWorking.dispatchEvent(new Event("input", { bubbles: true }));
  }
  await React.act(() => editComposer("Queued follow-up"));
  await React.act(() => composerWhileWorking.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await waitFor("message queued behind the running review", () => host.querySelector(".queue-panel")?.textContent?.includes("Queued follow-up") === true);
  await React.act(() => editComposer("Unsent draft"));
  await React.act(() => host.querySelector<HTMLButtonElement>("button.project-switcher")!.click());
  const closeProject = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes("Close project"));
  assert.ok(closeProject);
  await React.act(() => closeProject.click());
  await waitFor("the native close warning receives the active work", () => closeRequests.length === 1);
  assert.equal(closeRequests[0]?.activeTurns, 1);
  assert.equal(closeRequests[0]?.queuedMessages, 1);
  assert.equal(closeRequests[0]?.drafts, 1);
  assert.ok(host.querySelector("button.project-switcher"), "Keeping it open retains the running project");
  assert.ok(host.querySelector('button[aria-label="Stop"]'), "Cancel leaves the original turn working");
  assert.equal(composerWhileWorking.value, "Unsent draft");
  await React.act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
  await waitFor("the session receives explicit cancellation", () => stoppedSessions.has(boardOrigin));
  holdPrompt = undefined;
  boardRegistered = true;
  pausedAuto = true;
  await React.act(async () => { releasePrompt(); });
  await waitFor("the review turn finishes", () => !host.querySelector('button[aria-label="Stop"]'));
  assert.equal(prompted.length, turnsWhileBusy, "Stop leaves the next message queued.");
  assert.match(host.textContent ?? "", /Stopped\./);
  const resumeQueue = namedButton("Resume queue");
  await React.act(() => resumeQueue.click());
  await waitFor("resuming the queue sends exactly one prompt", () => prompted.length === turnsWhileBusy + 1);
  await waitFor("the queued turn finishes", () => !host.querySelector('button[aria-label="Stop"]'));
  await waitFor("the bound paused Auto review", () => !![...host.querySelectorAll<HTMLButtonElement>('[aria-label="Auto review status"] button')].find(button => button.textContent === "Continue" && !button.disabled));
  const continueAuto = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Auto review status"] button')].find(button => button.textContent === "Continue");
  assert.ok(continueAuto);
  await React.act(() => continueAuto.click());
  await waitFor("the bound Continue reaches ACP", () => autoContinues.length === 1);
  const continued = autoContinues[0] as { sessionId: string; _meta: { keryx: Record<string, unknown> } };
  assert.equal(continued.sessionId, boardOrigin);
  assert.match(String(continued._meta.keryx.automaticReviewRequestId), /^[A-Za-z0-9_-]{1,128}$/);
  const { automaticReviewRequestId: _requestId, ...continueMeta } = continued._meta.keryx;
  assert.deepEqual(continueMeta, { managedReview: { reviewId: "org-project-14-me", round: 1, baseSha: boardRun.baseSha, headSha: boardRun.headSha }, automaticReviewContinue: true, automaticReviewBinding: autoBinding() });
  await waitFor("the server refusal is visible", () => host.textContent?.includes("Checkpoint changed; refresh the review.") === true);
  pausedAuto = false;
  const boardComposer = host.querySelector<HTMLTextAreaElement>(".composer textarea");
  assert.ok(boardComposer && !boardComposer.disabled);
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(boardComposer, "How is the review going?");
    boardComposer.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await React.act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  assert.equal(prompted.at(-1), boardOrigin, "Ordinary follow-up is sent to the board review's conversation");
  await React.act(() => root.render(null));
  localStorage.removeItem("keryx.session-reviews.v1:" + cwd);
  await React.act(async () => root.render(<ToastProvider><App /></ToastProvider>));
  await waitFor("the reopened Desktop is connected", () => !!host.querySelector<HTMLTextAreaElement>(".composer textarea:not([disabled])"));
  await openPullRequests();
  await waitFor("the board has the persisted review origin", () => !!findButton("Review · running for #14"));
  const beforeColdOpen = newSessions;
  const beforeColdLoad = loaded.length;
  await React.act(() => namedButton("Review · running for #14").click());
  await waitFor("the original session is restored without Desktop review storage", () =>
    !boardModal() && host.querySelector(".titlebar")?.textContent?.includes("Review #14") === true);
  assert.equal(newSessions, beforeColdOpen);
  // The bound session is now the newest stored one, so the reopened window may already show it: no second load then.
  assert.ok(loaded.slice(beforeColdLoad).every(id => id === boardOrigin) && loaded.at(-1) === boardOrigin, "The original session is the one shown");
  assert.match(host.textContent ?? "", /How is the review going\?/);
  assert.equal(localStorage.getItem("keryx.session-reviews.v1:" + cwd), null);
  await waitFor("the reopened session shows its registered review", () => /^Review #14 /.test(host.querySelector('.session-review-activity [role="status"]')?.textContent ?? ""));
  await go("Sessions");
  await React.act(() => host.querySelector<HTMLButtonElement>(".project-switcher")!.click());
  const projectSettings = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === "Project Settings");
  assert.ok(projectSettings);
  await React.act(() => projectSettings.click());
  await chooseAccount("second");
  // The account switch remounts the board: the header request handled earlier is gone and does not reopen the panel.
  await openPullRequests();
  await waitFor("the board of the second account", () => boardModal()?.textContent?.includes("Signed in as second") === true);
  assert.equal(host.querySelector(".review-detail-panel"), null, "A handled header focus is not replayed by a remounted board");
  await go("Sessions");
  assert.equal(host.querySelector(".usage-footer .project-github-account")?.textContent, "GitHub · @second");
  assert.equal(host.querySelector(".session-review-activity"), null, "Another account cannot see the previous account's review");
  assert.equal(getPrefs().sidePanel, "github", "The GitHub group is still open");
  await React.act(() => namedButton("GitHub · @second").click());
  await React.act(() => namedButton("Disconnect from project").click());
  assert.equal(host.querySelector(".usage-footer .project-github-account")?.textContent, "GitHub · Not connected");
  // GitHub is no longer connected (an explicit skip): the GitHub group and its rail button go, and the open group closes.
  await waitFor("the GitHub group closes with the connection", () => !githubButton() && !host.querySelector(".side-panel"));
  assert.equal(getPrefs().sidePanel, null);
  // AC3: Reviews says GitHub is not connected and offers an account; AC1: ⌘4 is Metaproject, ⌘5 and ⌘6 open nothing.
  await press("3");
  assert.equal(currentView(), "Reviews");
  const reviewsScreen = () => host.querySelector('.project-content .view:not([hidden])');
  assert.equal(reviewsScreen()?.querySelector("h3")?.textContent, "GitHub is not connected");
  assert.ok([...reviewsScreen()!.querySelectorAll("button")].some(button => button.textContent === "Choose an account"));
  await press("4");
  assert.equal(currentView(), "Metaproject");
  await press("5");
  await press("6");
  assert.equal(currentView(), "Metaproject");
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
