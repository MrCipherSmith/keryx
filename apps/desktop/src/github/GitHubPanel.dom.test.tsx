import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Root } from "react-dom/client";
import type { IssueSummary, IssueViewer } from "../../../../src/integrations/issues-contract";
import type { SessionInfo, SessionSubject } from "../acp/types";
import type { FlowCard } from "../platform/commands";
import type { GitHubAccount, ProjectGitHubAccount } from "../platform/githubAccounts";
import type { IssuesAction, requestIssues } from "../platform/issues";
import type { reviewRules } from "../platform/reviewRules";
import type { ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { ReviewDetailSnapshot } from "../review/ReviewDetailTypes";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";
import type { GitHubPanelContentProps } from "./GitHubPanel";
import type { GitHubWorkspace, GitHubWorkspaceDeps } from "./workspace";

// The GitHub group's lists inside the window's GitHub layer (spec §7.5, §7.6; AC10, AC18, AC20 of the spec).

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let Provider: typeof import("./workspace").GitHubWorkspaceProvider;
let useGitHubWorkspace: typeof import("./workspace").useGitHubWorkspace;
let GitHubPanelContent: typeof import("./GitHubPanel").GitHubPanelContent;
let GitHubPanelHead: typeof import("./GitHubPanel").GitHubPanelHead;
let GitHubItemModal: typeof import("./GitHubItemModal").GitHubItemModal;
let SideRail: typeof import("../panels/SideRail").SideRail;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let prefs: typeof import("../lib/prefs");
let reads: typeof import("../review/reviewReadState");
let providerKey = 0;
let seen: GitHubWorkspace[] = [];
const layer = () => seen.at(-1)!;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  ({ GitHubWorkspaceProvider: Provider, useGitHubWorkspace } = await import("./workspace"));
  ({ GitHubPanelContent, GitHubPanelHead } = await import("./GitHubPanel"));
  ({ GitHubItemModal } = await import("./GitHubItemModal"));
  ({ SideRail } = await import("../panels/SideRail"));
  ({ ToastProvider } = await import("../components/Toasts"));
  prefs = await import("../lib/prefs");
  reads = await import("../review/reviewReadState");
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
  localStorage.clear();
  seen = [];
  providerKey++;
  prefs.setPrefs({ sidePanel: "github", sidePanelSub: { session: "overview", code: "changes", github: "pulls" },
    githubCollapsedSections: ["pulls:others", "issues:others"] });
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const pr = (number: number, fields: Partial<ReviewCard> = {}): ReviewCard => ({
  number, title: `Change ${number}`, state: "open", draft: false, url: `https://github.com/org/repo/pull/${number}`,
  author: "lee", assignees: [], reviewers: [], ci: "passed", decision: "REVIEW_REQUIRED",
  updatedAt: "2026-11-10T01:00:00Z", headSha: "b", baseSha: "a", ...fields,
});
const watcherOff: ReviewWatcherSnapshot = { version: 1, state: "disabled", installed: false, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };
const noDetail = (number: number, viewer: string): ReviewDetailSnapshot => ({ version: 1, repositoryId: "repo1", viewer, number,
  headSha: "b", fetchedAt: "2026-11-10T01:00:00Z", threads: [], reviews: [], comments: [], checks: [], warnings: [] });

/**
 * A project bound to ann, its pull requests and its watcher, as the layer's platform calls see them. Mounted with a host
 * (an SSH project), the host lists `remote` and this computer lists `mac`, with one repository to read through it.
 */
function backend(cards: ReviewCard[]) {
  const state = {
    project: { eligible: true, configured: true, login: "ann" } as ProjectGitHubAccount,
    projectFailure: "",
    /** `gh`'s accounts for the D7 read of a local project with no binding decision. */
    ghAccounts: [{ login: "ann", active: true }] as GitHubAccount[],
    ghFailure: "",
    hostAccounts: [{ login: "remote", active: true }] as GitHubAccount[],
    hostFailure: "",
    desktopAccounts: [{ login: "mac", active: true }] as GitHubAccount[],
    desktopFailure: "",
    repositories: ["org/repo"],
    discoveryFailure: "",
    cards,
    boardFailure: "",
    detail: noDetail,
  };
  const boardReads: string[] = [];
  const deps: GitHubWorkspaceDeps = {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => {
      if (state.projectFailure) throw new Error(state.projectFailure);
      return { ...state.project };
    },
    listGitHubAccounts: async () => {
      if (state.desktopFailure) throw new Error(state.desktopFailure);
      return { accounts: state.desktopAccounts };
    },
    readGitHubAccounts: async () => {
      if (state.ghFailure) throw new Error(state.ghFailure);
      return { accounts: state.ghAccounts };
    },
    listSshGitHubAccounts: async () => {
      if (state.hostFailure) throw new Error(state.hostFailure);
      return { accounts: state.hostAccounts };
    },
    discoverSshGitHubRepositories: async () => {
      if (state.discoveryFailure) throw new Error(state.discoveryFailure);
      return state.repositories;
    },
    fetchReviewBoard: async (_cwd, prState, _repo, _signal, viewer): Promise<ReviewBoardSnapshot> => {
      boardReads.push(prState);
      if (state.boardFailure) throw new Error(state.boardFailure);
      return { version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer: viewer ?? "ann",
        fetchedAt: "2026-11-10T01:00:00Z", cards: state.cards, warnings: [] };
    },
    fetchReviewDetail: async (_cwd, _repo, number, viewer) => state.detail(number, viewer ?? "ann"),
    fetchReviewRepositories: async () => ["org/repo"],
    reviewWatcher: async () => watcherOff,
    subscribeSessionReview: () => () => {},
  };
  return { state, boardReads, deps };
}

const viewerOf = (login: string): IssueViewer => ({ host: "github.com", login, nodeId: "U_" + login });
const issue = (number: number, assignees: string[] = [], labels: string[] = []): IssueSummary => ({
  ref: { host: "github.com", nodeId: `I_${number}`, repositoryId: "R_a", owner: "org", repo: "repo", number, url: `https://github.com/org/repo/issues/${number}` },
  title: `Issue ${number}`, state: "open", author: "sam", assignees, labels, createdAt: "2026-11-01T00:00:00Z",
  updatedAt: `2026-11-${String(30 - number).padStart(2, "0")}T00:00:00Z`,
});

/** Issues for any account: pages of `pages`, in order; failures and calls are recorded. */
function issueBackend(pages: IssueSummary[][]) {
  const calls: Array<{ action: IssuesAction; cursor?: unknown }> = [];
  /** `viewerLogin`: the login the viewer read answers with when it is not the one asked for (another account signed in). */
  const state = { viewerFailure: "", listFailure: "", viewerLogin: "" };
  const request: typeof requestIssues = async <T,>(_cwd: string, login: string, action: IssuesAction, args: object) => {
    const cursor = "cursor" in args ? args.cursor : undefined;
    calls.push({ action, cursor });
    if (action === "viewer") {
      if (state.viewerFailure) throw new Error(state.viewerFailure);
      return { viewer: viewerOf(state.viewerLogin || login) } as T;
    }
    if (action !== "list") throw new Error("Unexpected " + action);
    if (state.listFailure) throw new Error(state.listFailure);
    const page = typeof cursor === "string" ? Number(cursor) : 0;
    const nextCursor = page + 1 < pages.length ? String(page + 1) : null;
    return { viewer: viewerOf(login), items: pages[page] ?? [], nextCursor, incomplete: false } as T;
  };
  return { calls, state, request };
}

const noRules: typeof reviewRules = async () => { throw new Error("unavailable: no rules in this test"); };

function Probe() {
  seen.push(useGitHubWorkspace());
  return null;
}

interface MountOptions extends Partial<GitHubPanelContentProps> {
  modal?: boolean;
  rail?: boolean;
  chosen?: string[];
  /** An SSH project on this host; it reads through this computer unless `readWithHostAccount` stored the host as source. */
  host?: string;
}
async function mount(deps: GitHubWorkspaceDeps, { modal = false, rail = false, chosen = [], host, ...props }: MountOptions = {}) {
  const content: GitHubPanelContentProps = {
    cwd: "/p", issueLogin: "ann", issueRequest: issueBackend([]).request, flows: [], sessions: [], boardOpen: null,
    onChooseAccount: () => { chosen.push("choose"); }, rulesCommand: noRules, ...props,
  };
  await act(async () => {
    root.render(
      <ToastProvider>
        <Provider key={providerKey} identity="/p" cwd="/p" host={host} deps={deps}>
          <Probe />
          <div className="probe-head"><GitHubPanelHead onChooseAccount={content.onChooseAccount} /></div>
          <GitHubPanelContent {...content} />
          {rail ? <SideRail /> : null}
          {modal ? <GitHubItemModal cwd="/p" hasSession={false} onMention={() => {}} onChooseAccount={() => {}}
            onIssueWork={async () => {}} issueLogin="ann" /> : null}
        </Provider>
      </ToastProvider>,
    );
  });
}

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function waitFor(what: string, ok: () => boolean) {
  for (let i = 0; i < 50 && !ok(); i++) await settle();
  if (!ok()) throw new Error("Timed out waiting for " + what);
}
const text = () => document.body.textContent ?? "";
const panel = () => document.querySelector(".github-panel")!;
const sectionNames = () => Array.from(panel().querySelectorAll(".github-section .github-section-name"), name => name.textContent);
const sectionHead = (id: string) => panel().querySelector<HTMLButtonElement>(`.github-section[data-section="${id}"] .github-section-head`)!;
const rowNames = (scope: string) => Array.from(panel().querySelectorAll(`${scope} .github-row`), row => row.getAttribute("aria-label"));
const inSection = (id: string) => rowNames(`.github-section[data-section="${id}"]`);
const pinned = () => rowNames(".github-pinned");
const buttons = (label: string) => Array.from(document.querySelectorAll("button"))
  .filter(button => button.textContent?.trim() === label || button.getAttribute("aria-label") === label);
const button = (label: string) => {
  const found = buttons(label)[0];
  if (!found) throw new Error("Missing button " + label);
  return found;
};
const click = (element: HTMLElement) => act(async () => { element.click(); });
async function type(label: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const storedCollapsed = () => {
  const raw: unknown = JSON.parse(localStorage.getItem("keryx.prefs.v1") ?? "null");
  return raw && typeof raw === "object" && "githubCollapsedSections" in raw ? raw.githubCollapsedSections : undefined;
};
const rowName = (card: ReviewCard) => `#${card.number}, ${card.title}, Open`;

describe("AC5: Pull requests sections", () => {
  const waiting = pr(102, { reviewers: ["Ann"] });
  const yours = pr(103, { author: "ann" });
  const changes = pr(104, { author: "ANN", decision: "CHANGES_REQUESTED" });
  const other = pr(101);
  const replied = pr(105, { addressedReplyIds: ["reply-1"] });
  const subject: SessionSubject = { kind: "pr", repo: "ORG/repo", number: 102, url: waiting.url };

  test("each PR is in one section by GitHub fields; an unread reply marks the row but does not move it; Others starts collapsed", async () => {
    const github = backend([other, waiting, yours, changes, replied]);
    await mount(github.deps);
    await waitFor("the rows", () => sectionNames().length > 0);
    expect(sectionNames()).toEqual(["Waiting on you", "Yours", "Others"]);
    expect(inSection("pulls:waiting")).toEqual([rowName(waiting), rowName(changes)]);
    expect(inSection("pulls:yours")).toEqual([rowName(yours)]);
    // Others is collapsed by default: its header says so and its rows are not drawn.
    expect(sectionHead("pulls:others").getAttribute("aria-expanded")).toBe("false");
    expect(inSection("pulls:others")).toEqual([]);
    expect(sectionHead("pulls:others").textContent).toContain("2");

    await click(sectionHead("pulls:others"));
    expect(inSection("pulls:others")).toEqual([rowName(other), rowName(replied)]);
    const repliedRow = panel().querySelector(`.github-row[aria-label="${rowName(replied)}"]`)!;
    expect(repliedRow.querySelector('[data-mark="unread"]')?.textContent).toBe("1 unread reply");
  });

  test("an unread reply alone lights the indicator, and its PR stays in Others", async () => {
    // Nothing else here needs the viewer: no review requested from ann, no own PR with changes requested.
    const github = backend([other, replied]);
    await mount(github.deps);
    await waitFor("the indicator", () => sectionNames().length > 0 && layer().pullsIndicator !== null);
    expect(layer().pullsIndicator).toBe("attention");
    expect(sectionNames()).toEqual(["Others"]);
    expect(sectionHead("pulls:others").textContent).toContain("2");
  });

  test("folding persists in githubCollapsedSections under the GITHUB_SECTIONS ids", async () => {
    const github = backend([other, waiting, yours]);
    await mount(github.deps);
    await waitFor("the rows", () => sectionNames().length > 0);
    expect(storedCollapsed()).toEqual(["pulls:others", "issues:others"]);
    await click(sectionHead("pulls:others"));
    await click(sectionHead("pulls:waiting"));
    expect(prefs.getPrefs().githubCollapsedSections).toEqual(["issues:others", "pulls:waiting"]);
    expect(storedCollapsed()).toEqual(["issues:others", "pulls:waiting"]);
    expect(sectionHead("pulls:waiting").getAttribute("aria-expanded")).toBe("false");
    expect(inSection("pulls:waiting")).toEqual([]);
    for (const id of prefs.getPrefs().githubCollapsedSections) expect((prefs.GITHUB_SECTIONS as readonly string[]).includes(id)).toBe(true);
    // A new window reads the same folds.
    expect(prefs.parsePrefs(localStorage.getItem("keryx.prefs.v1")).githubCollapsedSections).toEqual(["issues:others", "pulls:waiting"]);
  });

  test("the shown session's subject is pinned in This session and stays in its own section; search and quick filters leave the strip alone", async () => {
    const github = backend([other, waiting, yours]);
    await mount(github.deps, { sessionSubject: subject });
    await waitFor("the rows", () => sectionNames().length > 0);
    const strip = panel().querySelector(".github-pinned")!;
    expect(strip.querySelector("h3")?.textContent).toBe("This session");
    expect(pinned()).toEqual([rowName(waiting)]);
    expect(inSection("pulls:waiting")).toEqual([rowName(waiting)]);

    await type("Search pull requests", "#103");
    expect(sectionNames()).toEqual(["Yours"]);
    expect(pinned()).toEqual([rowName(waiting)]);
    await type("Search pull requests", "");
    await click(button("Mine"));
    expect(button("Mine").getAttribute("aria-pressed")).toBe("true");
    expect(sectionNames()).toEqual(["Yours"]);
    expect(pinned()).toEqual([rowName(waiting)]);
  });

  test("no subject, or a subject that is not in the snapshot: no strip", async () => {
    const github = backend([other, waiting]);
    await mount(github.deps, { sessionSubject: { ...subject, number: 999 } });
    await waitFor("the rows", () => sectionNames().length > 0);
    expect(panel().querySelector(".github-pinned")).toBeNull();
  });

  test("the Pull requests list has no Load more", async () => {
    const github = backend(Array.from({ length: 30 }, (_, i) => pr(200 + i, { author: "ann" })));
    await mount(github.deps);
    await waitFor("the rows", () => inSection("pulls:yours").length === 30);
    expect(text()).not.toContain("Load more");
  });

  test("the head shows the account and Expand opens the board of the shown sub-tab", async () => {
    const calls: string[] = [];
    const github = backend([waiting]);
    await act(async () => {
      root.render(
        <Provider key={providerKey} identity="/p" cwd="/p" deps={github.deps}
          navigation={{ current: { openBoard: kind => { calls.push(kind); }, openLocalIntegrations: () => {} } }}>
          <GitHubPanelHead onChooseAccount={() => { calls.push("account"); }} />
        </Provider>,
      );
    });
    await waitFor("the account", () => text().includes("@ann"));
    const expand = button("Open PR board");
    expect(expand.getAttribute("aria-haspopup")).toBe("dialog");
    await click(expand);
    await act(async () => { prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } }); });
    await click(button("Open Issues board"));
    await click(Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("@ann"))!);
    expect(calls).toEqual(["pulls", "issues", "account"]);
  });

  test("attention uses receipts, preserves other reasons, and filters can be cleared", async () => {
    prefs.setPrefs({ githubCollapsedSections: [] });
    const github = backend([pr(1, { addressedReplyIds: ["read"] }), pr(2, { addressedReplyIds: ["unread"] }),
      pr(3, { reviewers: ["ANN"] }), pr(4, { author: "ann", decision: "CHANGES_REQUESTED" }), pr(5)]);
    reads.markRepliesRead("ann", "repo1", 1, ["read"]);
    await mount(github.deps);
    await waitFor("the rows", () => inSection("pulls:others").length === 3);
    expect(text()).toContain("5 of 5 pull requests");
    expect(panel().querySelector('.github-row[aria-label^="#3,"] [data-mark="requested"]')?.textContent).toBe("Review requested from you");
    expect(panel().querySelector('.github-row[aria-label^="#5,"] [data-mark="requested"]')).toBeNull();
    await click(button("Needs attention"));
    expect(text()).toContain("3 of 5 pull requests");
    expect(inSection("pulls:others")).toEqual([rowName(github.state.cards[1]!)]);
    await act(async () => { reads.markRepliesRead("ann", "repo1", 2, ["unread"]); });
    await waitFor("receipt filtering", () => text().includes("2 of 5 pull requests"));
    await type("Search pull requests", "missing");
    expect(text()).toContain("0 of 5 pull requests");
    await click(button("Clear filters"));
    expect(text()).toContain("5 of 5 pull requests");
    expect(button("Needs attention").getAttribute("aria-pressed")).toBe("false");
    expect((document.querySelector('input[aria-label="Search pull requests"]') as HTMLInputElement).value).toBe("");
    expect(buttons("Clear filters")).toHaveLength(0);
  });

  test("the head names the repository the lists read: the snapshot's, else the one read through this computer", async () => {
    const repoShown = () => document.querySelector(".probe-head .github-panel-repo");
    await mount(backend([yours]).deps);
    await waitFor("the snapshot's repository", () => repoShown()?.textContent === "org/repo");
    expect(repoShown()?.getAttribute("title")).toContain("org/repo");
    // The account button keeps its own text: the repository sits beside it.
    expect(document.querySelector(".probe-head .github-panel-account")?.textContent).toBe("@ann");

    // Through this computer with no snapshot (the PR read failed): the repository it reads.
    const ssh = sshBackend([]);
    ssh.state.boardFailure = "unavailable: GitHub timed out";
    ssh.state.repositories = ["org/other"];
    providerKey++;
    await mount(ssh.deps, { host: "qa-host" });
    await waitFor("this computer's repository", () => layer().pulls.error !== null && repoShown()?.textContent === "org/other");
    expect(layer().pulls.snapshot).toBeNull();
  });

  test("a draft row shows its state as a visible word, not by colour alone; an open row shows none", async () => {
    prefs.setPrefs({ githubCollapsedSections: [] });
    const draft = pr(106, { author: "ann", draft: true });
    const merged = pr(107, { state: "merged" });
    // The default scope reads open PRs and drafts; a merged one reaches the panel as the shown session's pinned subject.
    await mount(backend([yours, draft, merged]).deps, { sessionSubject: { kind: "pr", repo: "org/repo", number: 107, url: merged.url } });
    await waitFor("the rows", () => inSection("pulls:yours").length === 2);
    const stateWord = (scope: string, number: number) =>
      panel().querySelector(`${scope} .github-row[aria-label^="#${number},"] [data-mark="state"]`)?.textContent ?? null;
    expect(stateWord(".github-section", 103)).toBeNull();
    expect(stateWord(".github-section", 106)).toBe("Draft");
    expect(stateWord(".github-pinned", 107)).toBe("Merged");
  });
});

describe("AC5: the rows' Keryx marks", () => {
  const rules = (subscribed: () => number[], reads: string[]): typeof reviewRules => async (_cwd, _target, action) => {
    reads.push(action.kind);
    return { version: 1, rules: [], choice: { mode: "project" }, activity: [],
      subscriptions: subscribed().map(number => ({ number, topics: [] })) };
  };
  const mark = (number: number, kind: string) =>
    panel().querySelector(`.github-row[aria-label^="#${number},"] [data-mark="${kind}"]`)?.textContent ?? null;

  test("watching, review, Flow and session marks come from the subscriptions, the local review, the project's Flows and its sessions", async () => {
    prefs.setPrefs({ githubCollapsedSections: [] });
    const watched = pr(103, { author: "ann" });
    const reviewed = pr(104, { author: "ann", localReview: { active: true, ready: false } });
    const worked = pr(105, { author: "ann" });
    const flow: FlowCard = { id: "042", idValid: true, dir: "042-fix", commandRef: "042-fix", title: "Fix the parser", status: "implementing",
      previousStatus: null, blocked: false, owner: null, prUrl: worked.url, baseBranch: null, tasksDone: 0, tasksTotal: 1, acTotal: 0,
      acConfirmed: 0, updatedAt: "2026-11-10T01:00:00Z", completionExceptions: false, error: null };
    const session = (sessionId: string): SessionInfo => ({ sessionId, cwd: "/p", updatedAt: "2026-11-10T01:00:00Z",
      _meta: { keryx: { subject: { kind: "pr", repo: "ORG/repo", number: worked.number, url: worked.url } } } });
    const reads: string[] = [];
    await mount(backend([watched, reviewed, worked]).deps,
      { rulesCommand: rules(() => [103], reads), flows: [flow], sessions: [session("s1"), session("s2")] });
    await waitFor("the Watching mark", () => mark(103, "watching") !== null);
    expect(mark(103, "watching")).toBe("Watching");
    expect(mark(104, "watching")).toBeNull();
    expect(mark(104, "review")).toBe("Review running");
    expect(mark(105, "flow")).toBe("Flow 042");
    expect(mark(105, "session")).toBe("2 sessions");
    expect([mark(103, "review"), mark(103, "flow"), mark(103, "session")]).toEqual([null, null, null]);
    expect(reads).toEqual(["status"]);
  });

  test("the Watching marks are read again when the board modal closes, where a follow or a subscription may have changed them", async () => {
    prefs.setPrefs({ githubCollapsedSections: [] });
    let subscribed: number[] = [];
    const reads: string[] = [];
    // One function for every render: only the board modal's closing may read again.
    const rulesCommand = rules(() => subscribed, reads);
    const github = backend([pr(103, { author: "ann" })]);
    await mount(github.deps, { rulesCommand });
    await waitFor("the first status read", () => reads.length === 1 && inSection("pulls:yours").length === 1);
    await settle();
    expect(mark(103, "watching")).toBeNull();

    await mount(github.deps, { rulesCommand, boardOpen: "pulls" });
    // Followed in the board modal.
    subscribed = [103];
    await mount(github.deps, { rulesCommand, boardOpen: null });
    await waitFor("the Watching mark", () => mark(103, "watching") === "Watching");
    expect(reads).toEqual(["status", "status"]);
  });
});

describe("AC5: the Issues list's account checks", () => {
  test("a viewer read refused with access: offers Choose an account; one that fails otherwise offers only Retry", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ann"])]]);
    issues.state.viewerFailure = "access: The grant was revoked";
    const chosen: string[] = [];
    await mount(backend([]).deps, { issueRequest: issues.request, chosen });
    await waitFor("the notice", () => !!panel().querySelector('[role="alert"]'));
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("The grant was revoked");
    expect(buttons("Retry")).toHaveLength(1);
    await click(button("Choose an account"));
    expect(chosen).toEqual(["choose"]);

    providerKey++;
    const unavailable = issueBackend([[issue(1, ["ann"])]]);
    unavailable.state.viewerFailure = "unavailable: GitHub did not answer";
    await mount(backend([]).deps, { issueRequest: unavailable.request });
    await waitFor("the notice", () => panel().querySelector('[role="alert"]')?.textContent?.includes("GitHub did not answer") === true);
    expect(buttons("Retry")).toHaveLength(1);
    expect(buttons("Choose an account")).toEqual([]);
  });

  test("a viewer read that answers another login reads no issues and says the account changed", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ann"])]]);
    issues.state.viewerLogin = "bob";
    await mount(backend([]).deps, { issueRequest: issues.request });
    await waitFor("the notice", () => !!panel().querySelector('[role="alert"]'));
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("GitHub account changed");
    expect(buttons("Choose an account")).toHaveLength(1);
    await settle();
    expect(issues.calls.map(call => call.action)).toEqual(["viewer"]);
  });

  test("through this computer, a change of the repository read reads the Issues list again instead of waiting for good", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" }, githubCollapsedSections: [] });
    const issues = issueBackend([[issue(1, ["mac"])]]);
    const github = sshBackend([]);
    github.state.repositories = ["org/repo", "org/other"];
    await mount(github.deps, { host: "qa-host", issueLogin: "mac", issueRequest: issues.request });
    await waitFor("the issues", () => inSection("issues:assigned").length === 1);
    expect(layer().account.localGitHub).toEqual({ login: "mac", repository: "org/repo" });
    const lists = () => issues.calls.filter(call => call.action === "list").length;
    const before = lists();

    // Project Settings saves another repository for the same login on this computer.
    await act(async () => { layer().account.browsing!.save({ source: "local", repository: "org/other" }); });
    await waitFor("the other repository's issues", () => layer().account.localGitHub?.repository === "org/other"
      && lists() === before + 1 && inSection("issues:assigned").length === 1);
    expect(text()).not.toContain("Loading issues");
  });
});

test("AC8: a collapsed Issues section's rows are not in the stepping list", async () => {
  prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
  const issues = issueBackend([[issue(1, ["ann"]), issue(2), issue(3, ["ann"])]]);
  await mount(backend([]).deps, { issueRequest: issues.request });
  await waitFor("the issues", () => inSection("issues:assigned").length === 2);
  expect(sectionHead("issues:others").getAttribute("aria-expanded")).toBe("false");
  await click(panel().querySelector<HTMLButtonElement>('.github-row[aria-label="org/repo#3, Issue 3, Open"]')!);
  expect(layer().opened?.list?.items.map(item => item.kind === "issue" ? item.ref.number : null)).toEqual([1, 3]);

  await click(sectionHead("issues:others"));
  await click(panel().querySelector<HTMLButtonElement>('.github-row[aria-label="org/repo#3, Issue 3, Open"]')!);
  expect(layer().opened?.list?.items.map(item => item.kind === "issue" ? item.ref.number : null)).toEqual([1, 3, 2]);
});

test("GitHubPanel.css: 'this computer' in the head is drawn in --fg-muted, not the hint colour", () => {
  const css = readFileSync(new URL("./GitHubPanel.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.github-panel-where\s*\{[^}]*color:\s*var\(--fg-muted\)/);
  expect(css).not.toMatch(/\.github-panel-where\s*\{[^}]*--fg-subtle/);
});

describe("AC5: Issues list", () => {
  const subject: SessionSubject = { kind: "issue", repo: "org/REPO", number: 2, url: "https://github.com/org/repo/issues/2" };

  test("sections by assignee, Others collapsed by default, the strip, and Load more while there is a next page", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ANN"], ["bug", "ui", "p1"]), issue(2, ["lee", "sam"])], [issue(3, ["ann"])]]);
    const github = backend([]);
    await mount(github.deps, { issueRequest: issues.request, sessionSubject: subject });
    await waitFor("the issues", () => sectionNames().length > 0);
    expect(issues.calls.map(call => call.action)).toEqual(["viewer", "list"]);
    expect(sectionNames()).toEqual(["Assigned to you", "Others"]);
    expect(inSection("issues:assigned")).toEqual(["org/repo#1, Issue 1, Open"]);
    expect(sectionHead("issues:others").getAttribute("aria-expanded")).toBe("false");
    expect(pinned()).toEqual(["org/repo#2, Issue 2, Open"]);
    const first = panel().querySelector('.github-row[aria-label="org/repo#1, Issue 1, Open"]')!;
    expect(first.querySelector(".github-row-meta")?.textContent).toBe("bugui+1ANNNo Flow");

    const more = button("Load more issues");
    await click(more);
    await waitFor("the second page", () => inSection("issues:assigned").length === 2);
    expect(issues.calls.at(-1)).toEqual({ action: "list", cursor: "1" });
    expect(buttons("Load more issues")).toEqual([]);
  });

  test("search and My issues filter the loaded rows without reading again", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" }, githubCollapsedSections: [] });
    const issues = issueBackend([[issue(1, ["ann"]), issue(2, ["lee"]), issue(4)]]);
    await mount(backend([]).deps, { issueRequest: issues.request });
    await waitFor("the issues", () => sectionNames().length > 0);
    expect(text()).toContain("3 of 3 loaded issues");
    const before = issues.calls.length;
    await type("Search issues", "#2");
    expect(inSection("issues:others")).toEqual(["org/repo#2, Issue 2, Open"]);
    expect(sectionNames()).toEqual(["Others"]);
    await type("Search issues", "");
    await click(button("My issues"));
    expect(sectionNames()).toEqual(["Assigned to you"]);
    expect(text()).toContain("1 of 3 loaded issues");
    await type("Search issues", "missing");
    expect(text()).toContain("0 of 3 loaded issues");
    await click(button("Clear filters"));
    expect(text()).toContain("3 of 3 loaded issues");
    expect(button("My issues").getAttribute("aria-pressed")).toBe("false");
    await settle();
    expect(issues.calls.length).toBe(before);
  });

  test("while the Issues board modal is open the list stands down; it reads again from page one when it closes", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ann"])], [issue(3, ["ann"])]]);
    const github = backend([]);
    await mount(github.deps, { issueRequest: issues.request });
    await waitFor("the issues", () => sectionNames().length > 0);
    await mount(github.deps, { issueRequest: issues.request, boardOpen: "issues" });
    expect(document.querySelector('input[aria-label="Search issues"]')).toBeNull();
    const before = issues.calls.filter(call => call.action === "list").length;
    await mount(github.deps, { issueRequest: issues.request, boardOpen: null });
    await waitFor("the re-read", () => issues.calls.filter(call => call.action === "list").length === before + 1 && sectionNames().length > 0);
    expect(issues.calls.at(-1)).toEqual({ action: "list", cursor: null });
  });

  test("with no login for issues the list offers Choose an account", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const chosen: string[] = [];
    await mount(backend([]).deps, { issueLogin: null, chosen });
    await click(button("Choose an account"));
    expect(chosen).toEqual(["choose"]);
  });
});

test("AC8: the item modal opened from a Pull requests row shows the next row of that list on ArrowDown and the previous on ArrowUp", async () => {
  prefs.setPrefs({ githubCollapsedSections: [] });
  const cards = [pr(101), pr(102, { reviewers: ["ann"] }), pr(103, { author: "ann" }), pr(104, { author: "ann" })];
  const github = backend(cards);
  await mount(github.deps, { modal: true });
  await waitFor("the rows", () => sectionNames().length === 3);
  // Display order: Waiting on you (102), Yours (103, 104), Others (101).
  await click(panel().querySelector<HTMLButtonElement>(`.github-row[aria-label="${rowName(cards[2]!)}"]`)!);
  await waitFor("the modal", () => !!document.querySelector('.overlay[data-size="wide"]'));
  expect(layer().opened?.item).toEqual({ kind: "pr", repo: "org/repo", number: 103 });
  expect(layer().opened?.list?.items.map(item => item.kind === "pr" ? item.number : null)).toEqual([102, 103, 104, 101]);
  const press = (key: string) => act(async () => {
    document.querySelector('.overlay[data-size="wide"] [role="dialog"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await press("ArrowDown");
  expect(layer().opened?.item).toEqual({ kind: "pr", repo: "org/repo", number: 104 });
  await waitFor("the next row's title", () => document.querySelector(".github-item-modal-id")?.textContent === "#104");
  await press("ArrowUp");
  await press("ArrowUp");
  expect(layer().opened?.item).toEqual({ kind: "pr", repo: "org/repo", number: 102 });
});

test("AC8: a collapsed section's rows are not in the stepping list", async () => {
  const cards = [pr(101), pr(102, { reviewers: ["ann"] })];
  await mount(backend(cards).deps, { modal: true });
  await waitFor("the rows", () => sectionNames().length === 2);
  await click(panel().querySelector<HTMLButtonElement>(`.github-row[aria-label="${rowName(cards[1]!)}"]`)!);
  expect(layer().opened?.list?.items).toEqual([{ kind: "pr", repo: "org/repo", number: 102 }]);
});

test("AC9: Mark N as read in the item modal removes the row's unread mark and turns the indicator off", async () => {
  prefs.setPrefs({ githubCollapsedSections: [] });
  const replied = pr(101, { addressedReplyIds: ["reply-1"] });
  const github = backend([replied]);
  github.state.detail = (number, viewer) => ({ ...noDetail(number, viewer),
    comments: [{ id: "reply-1", author: "bob", own: false, body: "@ann ready for another look", url: "", createdAt: replied.updatedAt }] });
  await mount(github.deps, { modal: true, rail: true });
  await waitFor("the unread mark and the indicator", () => !!panel().querySelector('[data-mark="unread"]') && layer().pullsIndicator === "attention");
  expect(document.querySelector('.side-group-rail button[aria-label^="GitHub"]')?.getAttribute("aria-label")).toBe("GitHub, Review or changes requested");

  await click(panel().querySelector<HTMLButtonElement>(`.github-row[aria-label="${rowName(replied)}"]`)!);
  await waitFor("Mark 1 as read", () => buttons("Mark 1 as read").length === 1);
  await click(button("Mark 1 as read"));
  await waitFor("the receipt to reach the row and the indicator", () => !panel().querySelector('[data-mark="unread"]') && layer().pullsIndicator === null);
  expect(reads.readReplies("ann", "repo1", 101, ["reply-1"]).has("reply-1")).toBe(true);
  expect(document.querySelector('.side-group-rail button[aria-label^="GitHub"]')?.getAttribute("aria-label")).toBe("GitHub");
  // The PR stays where GitHub's fields put it.
  expect(inSection("pulls:others")).toEqual([rowName(replied)]);
});

describe("AC12: failures in the GitHub panel", () => {
  test("a failed PR read keeps the last rows and shows the error with Try again, which reads again", async () => {
    const yours = pr(103, { author: "ann" });
    const github = backend([yours]);
    await mount(github.deps);
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    github.state.boardFailure = "unavailable: GitHub timed out";
    await click(button("Refresh pull requests"));
    await waitFor("the error", () => !!panel().querySelector('[role="alert"]'));
    const alert = panel().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("GitHub timed out");
    expect(inSection("pulls:yours")).toEqual([rowName(yours)]);

    github.state.boardFailure = "";
    const before = github.boardReads.length;
    await click(button("Try again"));
    await waitFor("the next read", () => github.boardReads.length === before + 1 && !panel().querySelector('[role="alert"]'));
    expect(inSection("pulls:yours")).toEqual([rowName(yours)]);
  });

  test("a failed Issues viewer read shows the error with Retry, which verifies again", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ann"])]]);
    issues.state.viewerFailure = "unavailable: GitHub did not answer";
    await mount(backend([]).deps, { issueRequest: issues.request });
    await waitFor("the error", () => !!panel().querySelector('[role="alert"]'));
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("GitHub did not answer");
    issues.state.viewerFailure = "";
    await click(button("Retry"));
    await waitFor("the issues", () => inSection("issues:assigned").length === 1);
    expect(panel().querySelector('[role="alert"]')).toBeNull();
  });

  test("a failed Issues list read shows the error with Retry, which reads again", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ann"])]]);
    issues.state.listFailure = "unavailable: GitHub timed out";
    await mount(backend([]).deps, { issueRequest: issues.request });
    await waitFor("the error", () => !!panel().querySelector('[role="alert"]'));
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("GitHub timed out");
    issues.state.listFailure = "";
    await click(button("Retry"));
    await waitFor("the issues", () => inSection("issues:assigned").length === 1);
  });

  test("a refused Issues read (access:) leaves for a notice with Retry and Choose an account", async () => {
    prefs.setPrefs({ sidePanelSub: { ...prefs.getPrefs().sidePanelSub, github: "issues" } });
    const issues = issueBackend([[issue(1, ["ann"])]]);
    issues.state.listFailure = "access: The grant was revoked";
    const chosen: string[] = [];
    await mount(backend([]).deps, { issueRequest: issues.request, chosen });
    await waitFor("the notice", () => buttons("Choose an account").length === 1);
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("The grant was revoked");
    await click(button("Choose an account"));
    expect(chosen).toEqual(["choose"]);
    issues.state.listFailure = "";
    await click(button("Retry"));
    await waitFor("the issues", () => inSection("issues:assigned").length === 1);
  });

  test("an account re-read failure while connected keeps the group and shows the error with Choose an account", async () => {
    const github = backend([pr(103, { author: "ann" })]);
    const chosen: string[] = [];
    await mount(github.deps, { chosen });
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    github.state.projectFailure = "unavailable: keryx did not answer";
    await act(async () => { layer().account.reload(); });
    await waitFor("the error", () => layer().account.error !== "");
    expect(layer().connected).toBe(true);
    const alert = panel().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("keryx did not answer");
    expect(inSection("pulls:yours")).toHaveLength(1);
    await click(button("Choose an account"));
    expect(chosen).toEqual(["choose"]);
  });

  test("D7: a failed gh re-read while connected keeps the group and the rows and shows gh's error with Choose an account", async () => {
    const github = backend([pr(103, { author: "ann" })]);
    github.state.project = { eligible: true, configured: false, login: null };
    const chosen: string[] = [];
    await mount(github.deps, { chosen });
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    expect(panel().querySelector('[role="alert"]')).toBeNull();
    github.state.ghFailure = "unavailable: gh did not answer";
    await act(async () => { layer().account.reload(); });
    await waitFor("the error", () => !!panel().querySelector('[role="alert"]'));
    expect(layer()).toMatchObject({ connected: true, account: { error: "", ghError: "unavailable: gh did not answer" } });
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("gh did not answer");
    expect(inSection("pulls:yours")).toHaveLength(1);
    await click(button("Choose an account"));
    expect(chosen).toEqual(["choose"]);
  });
});

/** The SSH project reads with the host's account (`ssh-host`) rather than through this computer. */
const readWithHostAccount = () => localStorage.setItem("keryx.desktop.sshGitHub./p", JSON.stringify({ source: "remote" }));
/** An SSH project's backend: the project is bound to the host's `remote` account. */
function sshBackend(cards: ReviewCard[]) {
  const github = backend(cards);
  github.state.project = { eligible: true, configured: true, login: "remote" };
  return github;
}
const focusWindow = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const railGitHub = () => document.querySelector('.side-group-rail button[aria-label^="GitHub"]');

describe("AC12: SSH account re-read failures while connected keep the group (spec §7.2)", () => {
  test("host account source: a failed host list re-read keeps the group, its rows and the open panel, and shows the error", async () => {
    readWithHostAccount();
    const github = sshBackend([pr(103, { author: "remote" })]);
    const chosen: string[] = [];
    await mount(github.deps, { host: "qa-host", rail: true, chosen });
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    expect(layer().source).toBe("ssh-host");

    github.state.hostFailure = "unavailable: qa-host did not answer";
    await focusWindow();
    await waitFor("the error", () => !!panel().querySelector('[role="alert"]'));
    expect(panel().querySelector('[role="alert"]')!.textContent).toContain("qa-host did not answer");
    expect(layer().connected).toBe(true);
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(railGitHub()).not.toBeNull();
    expect(inSection("pulls:yours")).toHaveLength(1);
    await click(button("Choose an account"));
    expect(chosen).toEqual(["choose"]);

    github.state.hostFailure = "";
    await focusWindow();
    await waitFor("the next good read", () => !panel().querySelector('[role="alert"]'));
    expect(prefs.getPrefs().sidePanel).toBe("github");
  });

  test("through this computer: a failed re-read of its accounts, then of the repositories, keeps the group and shows each error", async () => {
    const github = sshBackend([pr(103, { author: "mac" })]);
    await mount(github.deps, { host: "qa-host", rail: true });
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    expect(layer().source).toBe("this-computer");

    github.state.desktopFailure = "unavailable: gh on this computer did not answer";
    await focusWindow();
    await waitFor("the accounts error", () => panel().querySelector('[role="alert"]')?.textContent?.includes("gh on this computer did not answer") === true);
    expect(layer().connected).toBe(true);
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(railGitHub()).not.toBeNull();
    expect(inSection("pulls:yours")).toHaveLength(1);
    expect(buttons("Choose an account")).toHaveLength(1);

    github.state.desktopFailure = "";
    github.state.discoveryFailure = "unavailable: the repositories could not be read";
    await focusWindow();
    await waitFor("the repositories error", () => panel().querySelector('[role="alert"]')?.textContent?.includes("repositories could not be read") === true);
    expect(layer().connected).toBe(true);
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(inSection("pulls:yours")).toHaveLength(1);

    github.state.discoveryFailure = "";
    await focusWindow();
    await waitFor("the next good read", () => !panel().querySelector('[role="alert"]'));
  });

  test("through this computer with a saved repository, a failing repository discovery is not the group's error: no banner", async () => {
    // The group reads the repository typed in Project Settings; discovery (which fails on every read here, as on a host
    // without python3) still runs on mount and focus, but nothing the group reads depends on it.
    localStorage.setItem("keryx.desktop.sshGitHub./p", JSON.stringify({ source: "local", repository: "org/repo" }));
    const github = sshBackend([pr(103, { author: "mac" })]);
    github.state.discoveryFailure = "unavailable: python3 is not installed on qa-host";
    await mount(github.deps, { host: "qa-host", rail: true });
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    expect(layer()).toMatchObject({ source: "this-computer", connected: true,
      account: { browsing: { preference: { repository: "org/repo" }, repositoryError: "unavailable: python3 is not installed on qa-host" } } });
    const banner = () => panel().querySelector('[role="alert"]')?.textContent;
    expect(banner()).toBeUndefined();
    await focusWindow();
    await settle();
    expect(banner()).toBeUndefined();
    expect(buttons("Choose an account")).toHaveLength(0);
    // This computer's account read is still the group's: its failure is shown.
    github.state.desktopFailure = "unavailable: gh on this computer did not answer";
    await focusWindow();
    await waitFor("the accounts error", () => banner()?.includes("gh on this computer did not answer") === true);
    expect(banner()).not.toContain("python3");
  });

  test("through this computer, the host account's errors are left to Reviews: the group reads without it", async () => {
    const github = sshBackend([pr(103, { author: "mac" })]);
    github.state.hostFailure = "unavailable: qa-host did not answer";
    await mount(github.deps, { host: "qa-host" });
    await waitFor("the rows", () => inSection("pulls:yours").length === 1);
    expect(layer()).toMatchObject({ connected: true, reviewConnected: false, account: { ssh: { error: "unavailable: qa-host did not answer" } } });
    expect(panel().querySelector('[role="alert"]')).toBeNull();
  });
});
