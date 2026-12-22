// The GitHub side-panel group (navigation Stage 4, spec §7.5–§7.6): compact Pull requests and Issues lists in sections,
// read through the window's GitHub layer. The full boards live in the board modal (`GitHubBoardModal`), behind the board button.

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { displayReason, issueKey, issueViewerKey, type IssueViewer } from "../../../../src/integrations/issues-contract";
import type { SessionInfo, SessionSubject } from "../acp/types";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge, Banner } from "../components/Status";
import { EmptyState, Spinner } from "../components/ui";
import { defaultFilters, issueName, STAGES, visibleRows, type Row } from "../issues/model";
import { isAccessError, type IssueCollectionParams } from "../issues/useIssueCollection";
import { errMessage, relativeTime } from "../lib/format";
import { getPrefs, setPrefs, usePrefs, type GitHubSection } from "../lib/prefs";
import { useShownSide } from "../panels/sideGroups";
import type { FlowCard } from "../platform/commands";
import type { requestIssues } from "../platform/issues";
import { reviewRules } from "../platform/reviewRules";
import type { ReviewWatcherKey } from "../platform/reviewWatcher";
import { CI_LABEL, DECISION_LABEL, EMPTY_FILTERS, filterReviews, needsViewerAttention, prState, QUICK_FILTERS, STATE_LABEL, type QuickFilter } from "../review/model";
import { prSubject, prWorkIndex, type PrWorkIndex } from "../review/prWork";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { useLayerIssueCollection } from "./issues";
import { unreadIds } from "./pulls";
import { issueSectionList, pullSectionList, subjectCard, subjectRow, toggleSection, type ListSection } from "./sections";
import { useGitHubWorkspace, type GitHubItemRef, type GitHubListContext, type GitHubWorkspace } from "./workspace";
import "./GitHubPanel.css";

export interface GitHubPanelHeadProps {
  /** Opens Project Settings, where the project's GitHub account is chosen. */
  onChooseAccount(): void;
}

/**
 * The group head's meta: the account the group reads with (and "this computer" when an SSH project reads through it),
 * and a button which opens the full board of the shown sub-tab in the board modal.
 */
export function GitHubPanelHead({ onChooseAccount }: GitHubPanelHeadProps) {
  const github = useGitHubWorkspace();
  const sub = useShownSide().github;
  const login = github.viewers.board ?? github.account.ghLogin ?? github.pulls.snapshot?.viewer ?? null;
  const account = login ? `@${login}` : "GitHub account";
  const thisComputer = github.source === "this-computer";
  const label = `GitHub · ${account}${thisComputer ? " on this computer" : ""}`;
  // The group's scope (§3.3, §7.9): the repository the lists read, known from the snapshot, or before it from the
  // repository read through this computer.
  const repository = github.pulls.snapshot?.repo ?? github.account.localGitHub?.repository ?? null;
  return (
    <>
      {repository ? <span className="github-panel-repo truncate" title={`Repository: ${repository}`}>{repository}</span> : null}
      <Button type="button" variant="ghost" size="sm" className="github-panel-account" title={`${label} · Open Project Settings`}
        onClick={onChooseAccount}>
        <Icon name="user" size={12} />
        <span className="truncate">{account}</span>
        {thisComputer ? <span className="github-panel-where">this computer</span> : null}
      </Button>
      <Button type="button" variant="ghost" size="sm" aria-haspopup="dialog"
        title={sub === "pulls" ? "Open the full pull request board" : "Open the full issue board"}
        onClick={event => {
          // WebKit does not focus a button on a mouse click; the board modal's focus trap returns focus to the control
          // that had it at open, so the board button takes it first, as `Tabs` does.
          event.currentTarget.focus();
          github.openBoard(sub);
        }}>
        <Icon name="board" size={13} />
        {sub === "pulls" ? "Open PR board" : "Open Issues board"}
      </Button>
    </>
  );
}

/**
 * The account read's failure while GitHub is connected (§7.2 :228), for the reads the group depends on: the project's
 * account and D7's `gh` read for a local project; the host's account list for one read with the host's account; this
 * computer's accounts, and the repository discovery unless a saved repository replaces it, for one read through this
 * computer (Reviews reports the host's).
 */
function accountReadError({ source, account }: GitHubWorkspace): string {
  switch (source) {
    case "project": return account.error || account.ghError;
    case "ssh-host": return account.ssh?.error || account.error;
    case "this-computer": {
      const browsing = account.browsing;
      const discoveryError = browsing?.preference.repository ? "" : browsing?.repositoryError;
      return account.error || browsing?.accountError || discoveryError || "";
    }
  }
}

export interface GitHubPanelContentProps {
  cwd: string;
  /** The subject of the session shown in Sessions (D12): its row is pinned in the "This session" strip. */
  sessionSubject?: SessionSubject | null | undefined;
  /** The login the Issues list reads with (`viewers.board`, else `account.ghLogin`); null when there is none. */
  issueLogin: string | null;
  /** The issue request, through this computer's account when the window reads through it. */
  issueRequest: typeof requestIssues;
  /** The project's Flows and sessions, for the rows' Flow and session marks. */
  flows: readonly FlowCard[];
  sessions: readonly SessionInfo[];
  /** The board modal that is open: while the Issues board holds the layer's one collection, the Issues list stands down. */
  boardOpen: "pulls" | "issues" | null;
  /** Opens Project Settings, where the project's GitHub account is chosen. */
  onChooseAccount(): void;
  /** The subscriptions read behind the watching mark (`reviewRules` status); tests pass a fake. */
  rulesCommand?: typeof reviewRules;
}

/** The group's content for the shown sub-tab: Pull requests or Issues. */
export function GitHubPanelContent(props: GitHubPanelContentProps) {
  const github = useGitHubWorkspace();
  const sub = useShownSide().github;
  // §7.2: a re-read that fails while GitHub is connected keeps the group; it says why and offers another account.
  const accountError = accountReadError(github);
  return (
    <div className="github-panel">
      {accountError ? (
        <Banner tone="warn" role="alert" className="github-panel-notice">
          <Icon name="alert" size={14} />
          <span>{displayReason(accountError)}</span>
          <Button size="sm" onClick={props.onChooseAccount}>Choose an account</Button>
        </Banner>
      ) : null}
      {sub === "pulls" ? <PullRequestList {...props} /> : <IssueList {...props} />}
    </div>
  );
}

const NO_NUMBERS: ReadonlySet<number> = new Set();

/**
 * The PRs subscribed to for the watcher's target: one status read per target, and one more each time the Pull requests
 * board modal closes, where a follow or a subscription may have changed them (the board keeps its own copy). None while
 * there is no target; while that modal is open the last read stays.
 */
function useSubscriptions(cwd: string, target: ReviewWatcherKey | null, command: typeof reviewRules, pullsBoardOpen: boolean): ReadonlySet<number> {
  const [read, setRead] = useState<{ target: ReviewWatcherKey; numbers: ReadonlySet<number> } | null>(null);
  useEffect(() => {
    if (!target || pullsBoardOpen) return;
    let live = true;
    void command(cwd, target, { kind: "status" }).then(result => {
      if (live) setRead({ target, numbers: new Set(result.subscriptions?.map(subscription => subscription.number)) });
    }, () => {
      // The watching mark is extra information on a row: a failed read shows no mark rather than a stale one.
      if (live) setRead(null);
    });
    return () => { live = false; };
  }, [cwd, target, command, pullsBoardOpen]);
  return read && read.target === target ? read.numbers : NO_NUMBERS;
}

function PullRequestList({ cwd, sessionSubject, flows, sessions, boardOpen, rulesCommand = reviewRules }: GitHubPanelContentProps) {
  const github = useGitHubWorkspace();
  const { snapshot, loading, error, refresh } = github.pulls;
  const { receiptVersion, target } = github.pulls.board;
  const [query, setQuery] = useState("");
  const [quick, setQuick] = useState<Partial<Record<QuickFilter, true>>>({});
  const collapsed = usePrefs().githubCollapsedSections;
  // The Pull requests board writes subscriptions (follow, Subscribe); its modal's closing reads them again.
  const subscriptions = useSubscriptions(cwd, target, rulesCommand, boardOpen === "pulls");
  const index = useMemo(() => prWorkIndex(flows, sessions), [flows, sessions]);
  // Judged again when a read receipt of the shown repository changes ("Mark N as read" in the item modal).
  const unread = useMemo(() => {
    const counts = new Map<number, number>();
    if (snapshot) for (const card of snapshot.cards) counts.set(card.number, unreadIds(snapshot, card).length);
    return counts;
  }, [snapshot, receiptVersion]);
  const filtered = Object.keys(quick).length > 0 || query.trim() !== "";
  const total = useMemo(() => snapshot ? filterReviews(snapshot.cards, EMPTY_FILTERS, "", snapshot.viewer).length : 0, [snapshot]);
  const visible = useMemo(() => {
    if (!snapshot) return [];
    const cards = filterReviews(snapshot.cards, { ...EMPTY_FILTERS, ...quick, needsAttention: undefined }, query, snapshot.viewer);
    return quick.needsAttention ? cards.filter(card => needsViewerAttention(card, snapshot.viewer, unread.get(card.number) ?? 0)) : cards;
  }, [snapshot, quick, query, unread]);
  const sections = useMemo(() => snapshot ? pullSectionList(visible, snapshot.viewer) : [], [snapshot, visible]);
  const pinned = subjectCard(snapshot, sessionSubject);
  const repo = snapshot?.repo ?? "";
  // ↑/↓ in the item modal walk the rows as shown: the expanded sections, in order. The pinned row opens with the same list.
  const list = useMemo<GitHubListContext>(() => ({
    kind: "pulls",
    items: sections.filter(section => !collapsed.includes(section.id))
      .flatMap(section => section.items.map((card): GitHubItemRef => ({ kind: "pr", repo, number: card.number }))),
  }), [sections, collapsed, repo]);
  const toggleQuick = (key: QuickFilter) => setQuick(old => {
    const next = { ...old };
    if (next[key]) delete next[key];
    else next[key] = true;
    return next;
  });
  const row = (card: ReviewCard, shown: ReviewBoardSnapshot) => (
    <PullRequestRow key={card.number} card={card} snapshot={shown} index={index} unread={unread.get(card.number) ?? 0}
      watched={subscriptions.has(card.number)} onOpen={() => github.open({ kind: "pr", repo: shown.repo, number: card.number }, list)} />
  );

  return (
    <>
      <div className="github-panel-toolbar">
        <label className="search-field github-panel-search">
          <Icon name="search" size={13} />
          <input type="search" aria-label="Search pull requests" placeholder="Search by title or #number" value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <IconButton size="sm" label="Refresh pull requests" title="Refresh pull requests" disabled={loading} onClick={refresh}>
          {loading ? <Spinner size={12} /> : <Icon name="refresh" size={13} />}
        </IconButton>
      </div>
      <div className="github-panel-filters" role="group" aria-label="Quick filters">
        {(Object.keys(QUICK_FILTERS) as QuickFilter[]).map(key => (
          <Button key={key} type="button" size="sm" aria-pressed={!!quick[key]} onClick={() => toggleQuick(key)}>{QUICK_FILTERS[key]}</Button>
        ))}
      </div>
      {snapshot ? <FilterSummary count={visible.length} total={total} label="pull requests" filtered={filtered}
        onClear={() => { setQuery(""); setQuick({}); }} /> : null}
      {error ? (
        <Banner tone="warn" role="alert" className="github-panel-notice">
          <Icon name="alert" size={14} />
          <span>{displayReason(error)}</span>
          <Button size="sm" onClick={refresh}>Try again</Button>
        </Banner>
      ) : null}
      {snapshot && snapshot.warnings.length > 0 ? (
        <Banner tone="neutral" role="status" className="github-panel-notice" title={snapshot.warnings.join("\n")}>
          Partial sync: some pull request data could not be read.
        </Banner>
      ) : null}
      {!snapshot && loading ? <div className="loading-row github-panel-loading" role="status"><Spinner /> Loading pull requests…</div> : null}
      {snapshot && pinned ? <PinnedStrip>{row(pinned, snapshot)}</PinnedStrip> : null}
      {snapshot ? (sections.length ? sections.map(section => (
        <SectionView key={section.id} section={section} collapsed={collapsed.includes(section.id)}>
          {section.items.map(card => row(card, snapshot))}
        </SectionView>
      )) : (
        <EmptyState icon={filtered ? "search" : "pr"} title={filtered ? "No matching pull requests" : "No open pull requests"} />
      )) : null}
    </>
  );
}

function FilterSummary({ count, total, label, filtered, onClear }: {
  count: number; total: number; label: string; filtered: boolean; onClear(): void;
}) {
  return <div className="github-panel-summary">
    <span role="status">{count} of {total} {label}</span>
    {filtered ? <Button type="button" size="sm" variant="ghost" onClick={onClear}>Clear filters</Button> : null}
  </div>;
}

/** D12: the shown session's subject, pinned above the sections. A copy: the row stays in its own section too. */
function PinnedStrip({ children }: { children: ReactNode }) {
  const headingId = useId();
  return (
    <section className="github-pinned" aria-labelledby={headingId}>
      <h3 id={headingId} className="github-pinned-head">This session</h3>
      <ul className="github-rows">{children}</ul>
    </section>
  );
}

/** A section with a folding header; the fold is kept in `githubCollapsedSections` under the section's id. */
function SectionView<T>({ section, collapsed, children }: { section: ListSection<T>; collapsed: boolean; children: ReactNode }) {
  const listId = useId();
  const toggle = useCallback((id: GitHubSection) => {
    setPrefs({ githubCollapsedSections: toggleSection(getPrefs().githubCollapsedSections, id) });
  }, []);
  return (
    <section className="github-section" data-section={section.id}>
      <h3 className="github-section-title">
        <button type="button" className="github-section-head" aria-expanded={!collapsed} aria-controls={listId} onClick={() => toggle(section.id)}>
          <Icon name={collapsed ? "chevronRight" : "chevronDown"} size={12} />
          <span className="github-section-name">{section.label}</span>
          <Badge tone="neutral">{section.items.length}</Badge>
        </button>
      </h3>
      <ul id={listId} className="github-rows" hidden={collapsed}>{collapsed ? null : children}</ul>
    </section>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One pull request (§7.5): state, number and title; then GitHub's fields and the Keryx marks. */
function PullRequestRow({ card, snapshot, index, unread, watched, onOpen }: {
  card: ReviewCard; snapshot: ReviewBoardSnapshot; index: PrWorkIndex; unread: number; watched: boolean; onOpen(): void;
}) {
  const detailsId = useId();
  const state = prState(card);
  const stateWord = STATE_LABEL[state];
  const bound = index.sessions(prSubject(card, snapshot.repo, snapshot.repositoryId));
  const flow = index.flows(card, bound)[0];
  const review = card.localReview?.active ? "Review running" : card.localReview?.ready ? "Review ready" : null;
  return (
    <li>
      {/* The name is number, title and state (§7.5); the second line is read as its description. */}
      <button type="button" className="github-row" aria-label={`#${card.number}, ${card.title}, ${stateWord}`} aria-describedby={detailsId}
        title={`${stateWord} · #${card.number} ${card.title}`} onClick={onOpen}>
        <span className="github-row-main">
          <span className="github-row-state" data-state={state}><Icon name="pr" size={13} /></span>
          <span className="github-row-id">#{card.number}</span>
          <span className="github-row-title truncate">{card.title}</span>
          {/* The glyph is the same for every state: a state other than open is also a word (DESIGN.md rule 7). */}
          {state !== "open" ? <Badge className="github-row-badge" data-mark="state">{stateWord}</Badge> : null}
        </span>
        <span className="github-row-meta" id={detailsId}>
          <span>{card.author}</span>
          {card.changeStats ? <span className="github-row-diff">+{card.changeStats.additions} −{card.changeStats.deletions}</span> : null}
          <span>{CI_LABEL[card.ci]}</span>
          {card.decision ? <span>{DECISION_LABEL[card.decision]}</span> : null}
          {snapshot.viewer && card.reviewers.some(reviewer => reviewer.toLowerCase() === snapshot.viewer.toLowerCase())
            ? <Badge tone="info" data-mark="requested">Review requested from you</Badge> : null}
          <time dateTime={card.updatedAt}>{relativeTime(card.updatedAt)}</time>
          {review ? <Badge tone="info" data-mark="review">{review}</Badge> : null}
          {flow ? <Badge data-mark="flow" title={flow.title}>Flow {flow.id}</Badge> : null}
          {bound.length ? <Badge data-mark="session">{plural(bound.length, "session", "sessions")}</Badge> : null}
          {watched ? <Badge data-mark="watching">Watching</Badge> : null}
          {unread ? <Badge tone="warn" data-mark="unread">{plural(unread, "unread reply", "unread replies")}</Badge> : null}
        </span>
      </button>
    </li>
  );
}

function IssueList({ cwd, issueLogin, issueRequest, boardOpen, sessionSubject, onChooseAccount }: GitHubPanelContentProps) {
  const localGitHub = useGitHubWorkspace().account.localGitHub ?? null;
  if (!issueLogin) {
    return (
      <EmptyState icon="user" title="No GitHub account for issues" actions={<Button onClick={onChooseAccount}>Choose an account</Button>}>
        Choose the account this project reads GitHub with.
      </EmptyState>
    );
  }
  // The Issues board holds the layer's one collection while its modal is open. This list mounts again when the modal
  // closes, which is a new show: it reads again from page one (§7.3).
  if (boardOpen === "issues") return null;
  // Keyed like the layer's issue store (its account key holds the repository read through this computer): a change the
  // store drops its collection for mounts the list again, and the new mount shows the new collection.
  return <IssueAccount key={JSON.stringify([cwd, issueLogin, localGitHub])} cwd={cwd} login={issueLogin} request={issueRequest}
    sessionSubject={sessionSubject} onChooseAccount={onChooseAccount} />;
}

interface IssueAccountProps {
  cwd: string;
  login: string;
  request: typeof requestIssues;
  sessionSubject?: SessionSubject | null | undefined;
  onChooseAccount(): void;
}

/** The account is verified before any issue is read, as the Issues board does (`AccountBoard`). */
function IssueAccount(props: IssueAccountProps) {
  const { cwd, login, request } = props;
  const [viewer, setViewer] = useState<IssueViewer | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    void request<{ viewer: IssueViewer }>(cwd, login, "viewer", {}).then(({ viewer: verified }) => {
      if (verified.login.toLowerCase() !== login.toLowerCase()) throw new Error("access: GitHub account changed.");
      if (active) setViewer(verified);
    }).catch((cause: unknown) => {
      if (active) { setViewer(null); setError(errMessage(cause)); }
    });
    return () => { active = false; };
  }, [cwd, login, request, attempt]);
  const verifyAgain = useCallback(() => { setViewer(null); setAttempt(n => n + 1); }, []);
  if (!viewer) {
    return error
      ? <IssueNotice message={error} onRetry={verifyAgain} onChooseAccount={isAccessError(error) ? props.onChooseAccount : undefined} />
      : <div className="loading-row github-panel-loading" role="status"><Spinner /> Loading GitHub account…</div>;
  }
  return <VerifiedIssues key={issueViewerKey(viewer)} {...props} viewer={viewer} verifyAgain={verifyAgain} />;
}

/** A refused read (`access:`) leaves the list for a notice; Retry verifies the account again. */
function VerifiedIssues({ viewer, verifyAgain, ...props }: IssueAccountProps & { viewer: IssueViewer; verifyAgain(): void }) {
  const [denied, setDenied] = useState("");
  const onDenied = useCallback((reason: string) => setDenied(reason), []);
  if (denied) return <IssueNotice message={denied} onRetry={verifyAgain} onChooseAccount={props.onChooseAccount} />;
  return <IssueRows {...props} viewer={viewer} onDenied={onDenied} />;
}

function IssueRows({ cwd, login, request, viewer, sessionSubject, onDenied }: IssueAccountProps & { viewer: IssueViewer; onDenied(reason: string): void }) {
  const github = useGitHubWorkspace();
  // The repository source with the default filters: the search text stays out of what is read, so typing reads nothing.
  const params = useMemo<IssueCollectionParams>(() => ({ cwd, login, source: "repository", target: null, filters: defaultFilters, viewer, request }),
    [cwd, login, viewer, request]);
  const collection = useLayerIssueCollection(github.issues.board, params, onDenied);
  const snapshot = collection?.snapshot ?? null;
  const busy = collection?.busy ?? true;
  const error = collection?.error ?? "";
  const [query, setQuery] = useState("");
  const [mine, setMine] = useState(false);
  const collapsed = usePrefs().githubCollapsedSections;
  const rows = useMemo(() => visibleRows(snapshot?.rows ?? [], { ...defaultFilters, text: query, assignee: mine ? viewer.login : "" }),
    [snapshot, query, mine, viewer.login]);
  const sections = useMemo(() => issueSectionList(rows, viewer.login), [rows, viewer.login]);
  const pinned = subjectRow(snapshot?.rows ?? [], sessionSubject);
  const list = useMemo<GitHubListContext>(() => ({
    kind: "issues",
    items: sections.filter(section => !collapsed.includes(section.id))
      .flatMap(section => section.items.map((row): GitHubItemRef => ({ kind: "issue", ref: row.issue.ref }))),
  }), [sections, collapsed]);
  const load = (more = false) => { void collection?.load(more); };
  const row = (item: Row) => <IssueRow key={issueKey(item.issue.ref)} row={item} onOpen={() => github.open({ kind: "issue", ref: item.issue.ref }, list)} />;

  return (
    <>
      <div className="github-panel-toolbar">
        <label className="search-field github-panel-search">
          <Icon name="search" size={13} />
          <input type="search" aria-label="Search issues" placeholder="Search by title or #number" value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <IconButton size="sm" label="Refresh issues" title="Refresh issues" disabled={busy} onClick={() => load()}>
          {busy ? <Spinner size={12} /> : <Icon name="refresh" size={13} />}
        </IconButton>
      </div>
      <div className="github-panel-filters" role="group" aria-label="Quick filters">
        <Button type="button" size="sm" aria-pressed={mine} title={`Issues assigned to ${viewer.login}`} onClick={() => setMine(on => !on)}>My issues</Button>
      </div>
      {snapshot ? <FilterSummary count={rows.length} total={snapshot.rows.length} label="loaded issues" filtered={!!query.trim() || mine}
        onClear={() => { setQuery(""); setMine(false); }} /> : null}
      {error ? <IssueNotice message={error} onRetry={() => load()} /> : null}
      {snapshot?.incomplete ? <Banner tone="neutral" role="status" className="github-panel-notice">GitHub returned partial results.</Banner> : null}
      {!snapshot && busy ? <div className="loading-row github-panel-loading" role="status"><Spinner /> Loading issues…</div> : null}
      {pinned ? <PinnedStrip>{row(pinned)}</PinnedStrip> : null}
      {snapshot ? (sections.length ? sections.map(section => (
        <SectionView key={section.id} section={section} collapsed={collapsed.includes(section.id)}>
          {section.items.map(row)}
        </SectionView>
      )) : (
        <EmptyState icon={query || mine ? "search" : "circleDot"}
          title={snapshot.nextCursor ? "No matching issues on the loaded pages" : query || mine ? "No matching issues" : "No open issues"} />
      )) : null}
      {snapshot?.nextCursor ? <Button className="github-load-more" size="sm" disabled={busy} onClick={() => load(true)}>Load more issues</Button> : null}
    </>
  );
}

/** One issue (§7.5): state, number and title; then up to two labels, the first assignee, and the Keryx stage. */
function IssueRow({ row, onOpen }: { row: Row; onOpen(): void }) {
  const detailsId = useId();
  const { issue } = row;
  const name = issueName(issue);
  const stateWord = issue.state === "open" ? "Open" : "Closed";
  const labels = issue.labels.slice(0, 2);
  const [assignee, ...otherAssignees] = issue.assignees;
  return (
    <li>
      <button type="button" className="github-row" aria-label={`${name}, ${issue.title}, ${stateWord}`} aria-describedby={detailsId}
        title={`${stateWord} · ${name} ${issue.title}`} onClick={onOpen}>
        <span className="github-row-main">
          <span className="github-row-state" data-state={issue.state}><Icon name={issue.state === "open" ? "circleDot" : "circleCheck"} size={13} /></span>
          <span className="github-row-id">{name}</span>
          <span className="github-row-title truncate">{issue.title}</span>
        </span>
        <span className="github-row-meta" id={detailsId}>
          {labels.map(label => <Badge key={label}>{label}</Badge>)}
          {issue.labels.length > labels.length ? <span>+{issue.labels.length - labels.length}</span> : null}
          <span>{assignee ? `${assignee}${otherAssignees.length ? ` +${otherAssignees.length}` : ""}` : "Unassigned"}</span>
          <span>{STAGES[issue.work?.stage ?? "none"]}</span>
        </span>
      </button>
    </li>
  );
}

function IssueNotice({ message, onRetry, onChooseAccount }: { message: string; onRetry(): void; onChooseAccount?: (() => void) | undefined }) {
  return (
    <Banner tone="warn" role="alert" className="github-panel-notice">
      <Icon name="alert" size={14} />
      <span>{displayReason(message)}</span>
      <Button size="sm" onClick={onRetry}>Retry</Button>
      {onChooseAccount ? <Button size="sm" onClick={onChooseAccount}>Choose an account</Button> : null}
    </Banner>
  );
}
