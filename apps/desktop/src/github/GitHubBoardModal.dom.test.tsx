import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { IssueSummary, IssueViewer } from "../../../../src/integrations/issues-contract";
import type { IssuesAction, requestIssues } from "../platform/issues";
import type { reviewRules } from "../platform/reviewRules";
import type { reviewRun } from "../platform/reviewRuns";
import type { ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";
import type { GitHubNavigation, GitHubWorkspaceDeps } from "./workspace";

// The board modal (spec §7.8): Expand opens the full board of the shown sub-tab in a `Dialog size="full"`; the board works
// inside it as it did on its screen; closing returns focus to Expand.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let useRef: typeof import("react").useRef;
let useState: typeof import("react").useState;
let Provider: typeof import("./workspace").GitHubWorkspaceProvider;
let GitHubBoardModal: typeof import("./GitHubBoardModal").GitHubBoardModal;
let GitHubPanelHead: typeof import("./GitHubPanel").GitHubPanelHead;
let ReviewBoard: typeof import("../review/ReviewBoard").ReviewBoard;
let IssuesBoard: typeof import("../issues/IssuesBoard").IssuesBoard;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let prefs: typeof import("../lib/prefs");
let providerKey = 0;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  useRef = React.useRef;
  useState = React.useState;
  ({ GitHubWorkspaceProvider: Provider } = await import("./workspace"));
  ({ GitHubBoardModal } = await import("./GitHubBoardModal"));
  ({ GitHubPanelHead } = await import("./GitHubPanel"));
  ({ ReviewBoard } = await import("../review/ReviewBoard"));
  ({ IssuesBoard } = await import("../issues/IssuesBoard"));
  ({ ToastProvider } = await import("../components/Toasts"));
  prefs = await import("../lib/prefs");
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
  localStorage.clear();
  providerKey++;
  prefs.setPrefs({ sidePanel: "github", sidePanelSub: { session: "overview", code: "changes", github: "pulls" } });
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const pr: ReviewCard = {
  number: 101, title: "Lee's change", state: "open", draft: false, url: "https://github.com/org/repo/pull/101",
  author: "lee", assignees: [], reviewers: [], ci: "passed", decision: "REVIEW_REQUIRED",
  updatedAt: "2026-11-10T01:00:00Z", headSha: "b", baseSha: "a",
};
const watcherOff: ReviewWatcherSnapshot = { version: 1, state: "disabled", installed: false, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };

function backend(): GitHubWorkspaceDeps {
  return {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => ({ eligible: true, configured: true, login: "ann" }),
    listGitHubAccounts: async () => ({ accounts: [] }),
    readGitHubAccounts: async () => ({ accounts: [] }),
    listSshGitHubAccounts: async () => ({ accounts: [] }),
    discoverSshGitHubRepositories: async () => [],
    fetchReviewBoard: async (_cwd, _state, _repo, _signal, viewer): Promise<ReviewBoardSnapshot> => ({
      version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer: viewer ?? "ann",
      fetchedAt: pr.updatedAt, cards: [pr], warnings: [],
    }),
    fetchReviewDetail: async (_cwd, _repo, number, viewer) => ({ version: 1, repositoryId: "repo1", viewer: viewer ?? "ann", number,
      headSha: pr.headSha, fetchedAt: pr.updatedAt, threads: [], reviews: [], comments: [], checks: [], warnings: [] }),
    fetchReviewRepositories: async () => ["org/repo"],
    reviewWatcher: async () => watcherOff,
    subscribeSessionReview: () => () => {},
  };
}

const noRules: typeof reviewRules = async () => { throw new Error("unavailable: no rules in this test"); };
const noRuns: typeof reviewRun = async () => ({ version: 1, runs: [] });

/** Issues in a GitHub Project (the fakes of IssuesBoard.dom.test.tsx): one issue in Todo, moves and details answered. */
const viewer: IssueViewer = { host: "github.com", login: "ann", nodeId: "U_ann" };
const issue: IssueSummary = {
  ref: { host: "github.com", nodeId: "I_a", repositoryId: "R_a", owner: "org", repo: "sample", number: 3, url: "https://github.com/org/sample/issues/3" },
  title: "Report the failing upload", state: "open", author: "sam", assignees: ["lee"], labels: ["sync"],
  createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};
const account = "keryx.issues." + JSON.stringify([viewer.host, viewer.nodeId]);
function projectIssues() {
  const moves: unknown[] = [];
  const request: typeof requestIssues = async <T,>(_cwd: string, _login: string, action: IssuesAction, args: object) => {
    if (action === "viewer") return { viewer } as T;
    if (action === "project") {
      return { viewer, items: [{ issue, itemId: "item", optionId: "todo" }], nextCursor: null, incomplete: false,
        project: { id: "p", number: 18, owner: "demo", title: "Issues test project", fieldId: "status", canWrite: true,
          options: [{ id: "todo", name: "Todo" }, { id: "done", name: "Done" }] } } as T;
    }
    if (action === "move") {
      moves.push(args);
      const optionId = "optionId" in args ? args.optionId : null;
      return { viewer, itemId: "item", optionId, outcome: "moved" } as T;
    }
    if (action === "detail") return { viewer, issue: { ...issue, body: "Steps to reproduce" } } as T;
    if (action === "comments") return { viewer, items: [], nextCursor: null } as T;
    throw new Error("Unexpected " + action);
  };
  return { moves, request };
}

/** The window's part, reduced: Expand reaches `openBoard`, which opens the board modal around the shown sub-tab's board. */
function Window({ deps, board }: { deps: GitHubWorkspaceDeps; board: (kind: "pulls" | "issues") => ReactNode }) {
  const [open, setOpen] = useState<"pulls" | "issues" | null>(null);
  const navigation = useRef<GitHubNavigation>({ openBoard: kind => setOpen(kind), openLocalIntegrations: () => {} });
  return (
    <ToastProvider>
      <Provider identity="/p" cwd="/p" deps={deps} navigation={navigation}>
        <div className="probe-head"><GitHubPanelHead onChooseAccount={() => {}} /></div>
        {open ? <GitHubBoardModal kind={open} onClose={() => setOpen(null)}>{board(open)}</GitHubBoardModal> : null}
      </Provider>
    </ToastProvider>
  );
}

const pullsBoard = () => <ReviewBoard cwd="/p" flows={[]} onOpenFlow={() => {}} rulesCommand={noRules} runCommand={noRuns} />;
function mount(board: (kind: "pulls" | "issues") => ReactNode) {
  return act(async () => { root.render(<Window key={providerKey} deps={backend()} board={board} />); });
}

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function waitFor(what: string, ok: () => boolean) {
  for (let i = 0; i < 50 && !ok(); i++) await settle();
  if (!ok()) throw new Error("Timed out waiting for " + what);
}
const modal = () => document.querySelector<HTMLElement>('.overlay.github-board-modal[data-size="full"]');
const dialogs = () => document.querySelectorAll('[role="dialog"]');
const expandButton = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".probe-head button")).find(b => b.textContent?.trim() === (prefs.getPrefs().sidePanelSub.github === "pulls" ? "Open PR board" : "Open Issues board"))!;
function button(label: string, scope: ParentNode = document) {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
  if (!found) throw new Error("Missing button " + label);
  return found;
}
const click = (element: HTMLElement) => act(async () => { element.click(); });
/**
 * Clicks Expand as a mouse does in WebKit: the click does not move focus (happy-dom's `click()` does not either), so
 * focus is still on the control used before, here another button of the head.
 */
async function expand() {
  await waitFor("the account", () => !!expandButton());
  document.querySelector<HTMLButtonElement>(".probe-head .github-panel-account")!.focus();
  await click(expandButton());
  await waitFor("the board modal", () => !!modal());
}
/** Presses a key on `target`; true when a handler took it (called preventDefault). */
async function keydown(target: EventTarget, init: KeyboardEventInit): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

describe("AC6: Expand opens the board modal of the shown sub-tab", () => {
  test("Pull requests: a full-size dialog titled Pull requests holding the board; Close returns focus to Expand", async () => {
    await mount(pullsBoard);
    await expand();
    expect(modal()!.querySelector('[role="dialog"] h2')?.textContent).toBe("Pull requests");
    await waitFor("the board's row", () => !!modal()!.querySelector('.review-list-link[data-pr-number="101"]'));
    expect(modal()!.querySelector('section[aria-label="Pull requests"]')).not.toBeNull();
    await click(button("Close", modal()!.querySelector(".dialog-head")!));
    expect(modal()).toBeNull();
    expect(document.activeElement).toBe(expandButton());
  });

  test("Issues: the Issues sub-tab opens the Issues board; Esc closes it and returns focus to Expand", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = projectIssues();
    await mount(kind => kind === "issues"
      ? <IssuesBoard cwd="/p" login="ann" request={issues.request} onSettings={() => {}} onWork={async () => {}} /> : pullsBoard());
    await expand();
    expect(modal()!.querySelector('[role="dialog"] h2')?.textContent).toBe("Issues");
    await keydown(document.body, { key: "Escape" });
    expect(modal()).toBeNull();
    expect(document.activeElement).toBe(expandButton());
  });

  test("the board's own title is hidden in the modal but drawn while it has focus (the Issues board's fallback focus target)", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(new URL("./GitHubPanel.css", import.meta.url), "utf8");
    document.head.append(style);
    try {
      prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
      const issues = projectIssues();
      await mount(kind => kind === "issues"
        ? <IssuesBoard cwd="/p" login="ann" request={issues.request} onSettings={() => {}} onWork={async () => {}} /> : pullsBoard());
      await expand();
      const title = () => modal()?.querySelector<HTMLElement>('.flows-toolbar h1[tabindex="-1"]') ?? null;
      await waitFor("the board's title", () => !!title());
      expect(getComputedStyle(title()!).position).toBe("absolute");
      await act(async () => { title()!.focus(); });
      expect(document.activeElement).toBe(title());
      // happy-dom's computed style does not apply `:focus` rules, so read the rules that match the focused title, in order:
      // the last one that places it must draw it.
      const placed = Array.from(style.sheet!.cssRules)
        .filter((rule): rule is CSSStyleRule => "selectorText" in rule && title()!.matches((rule as CSSStyleRule).selectorText))
        .map(rule => ({ position: rule.style.getPropertyValue("position"), clip: rule.style.getPropertyValue("clip") }))
        .filter(rule => rule.position !== "");
      expect(placed.at(-1)).toEqual({ position: "static", clip: "auto" });
    } finally {
      style.remove();
    }
  });
});

describe("AC6: the Pull requests board inside the modal", () => {
  test("⌘F focuses the board's search; a dialog opened over the board turns ⌘F off", async () => {
    await mount(pullsBoard);
    await expand();
    await waitFor("the board's row and its filters", () => !!modal()!.querySelector('.review-list-link[data-pr-number="101"]')
      && !button("Filters", modal()!).disabled);
    const search = modal()!.querySelector<HTMLInputElement>('input[aria-label="Search pull requests"]')!;
    let selected = 0;
    search.addEventListener("select", () => { selected++; });

    expect(await keydown(document.body, { key: "f", metaKey: true })).toBe(true);
    expect(selected).toBe(1);

    await click(button("Filters", modal()!));
    expect(dialogs().length).toBe(2);
    expect(await keydown(document.body, { key: "f", metaKey: true })).toBe(false);
    expect(selected).toBe(1);
  });

  test("Esc in the board's PR detail closes the detail first; the next Esc closes the modal", async () => {
    await mount(pullsBoard);
    await expand();
    await waitFor("the board's row", () => !!modal()!.querySelector('.review-list-link[data-pr-number="101"]'));
    await click(modal()!.querySelector<HTMLElement>('.review-list-link[data-pr-number="101"]')!);
    const detail = () => modal()?.querySelector('[aria-label="Pull request #101"]') ?? null;
    await waitFor("the detail", () => !!detail());
    // The detail opens inside the board, in the modal: no second dialog.
    expect(dialogs().length).toBe(1);

    const close = button("Close details", modal()!);
    close.focus();
    expect(await keydown(close, { key: "Escape" })).toBe(true);
    expect(detail()).toBeNull();
    expect(modal()).not.toBeNull();

    await keydown(document.body, { key: "Escape" });
    expect(modal()).toBeNull();
  });
});

describe("AC6: the Issues board with a GitHub Project inside the modal", () => {
  test("dragging a card to another Status lane changes its Project Status; choosing a card opens its detail in the board, with no second modal", async () => {
    localStorage.setItem(account + ".source", "project");
    localStorage.setItem(account + ".project", JSON.stringify({ owner: "demo", number: 18 }));
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = projectIssues();
    await mount(kind => kind === "issues"
      ? <IssuesBoard cwd="/p" login="ann" request={issues.request} onSettings={() => {}} onWork={async () => {}} /> : pullsBoard());
    await expand();
    const lane = (name: string) => modal()!.querySelector<HTMLElement>(`section.lane[aria-label="${name}"]`);
    await waitFor("the Todo lane's card", () => !!lane("Todo")?.querySelector(".flow-card"));

    const card = lane("Todo")!.querySelector<HTMLElement>("article.flow-card")!;
    expect(card.getAttribute("draggable")).toBe("true");
    const drag = (target: HTMLElement, type: string) => act(async () => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { effectAllowed: "none", dropEffect: "none", setData: () => {}, getData: () => "" } });
      target.dispatchEvent(event);
    });
    await drag(card, "dragstart");
    await drag(lane("Done")!, "dragover");
    await drag(lane("Done")!, "drop");
    await waitFor("the move", () => !!lane("Done")?.querySelector(".flow-card"));
    expect(issues.moves).toEqual([{ projectId: "p", fieldId: "status", itemId: "item", issueNodeId: "I_a", expectedOptionId: "todo", optionId: "done" }]);
    expect(lane("Todo")!.querySelector(".flow-card")).toBeNull();
    expect(modal()!.textContent).toContain("Project Status: Done");

    await click(lane("Done")!.querySelector<HTMLElement>(".flow-card-main")!);
    await waitFor("the issue detail", () => !!modal()!.querySelector("aside.issue-detail"));
    expect(dialogs().length).toBe(1);
    expect(document.querySelectorAll(".overlay").length).toBe(1);
    expect(modal()!.querySelector("aside.issue-detail")?.textContent).toContain(issue.title);
  });
});
