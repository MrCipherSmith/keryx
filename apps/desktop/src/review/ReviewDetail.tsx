import { Badge, Banner } from "../components/Status";
import { Button, IconButton } from "../components/Button";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toasts";
import { Spinner } from "../components/ui";
import { absoluteTime, errMessage, relativeTime } from "../lib/format";
import type { openExternal, FlowCard } from "../platform/commands";
import { reviewRun } from "../platform/reviewRuns";
import { PullRequestAutomation } from "./PullRequestAutomation";
import type { reviewRules } from "../platform/reviewRules";
import { launchAction } from "./ReviewRuns";
import { sameRange, useReviewRuns, type RunObserver } from "./useReviewRuns";
import { fetchReviewDetail } from "../platform/review";
import type { ReviewDetailSnapshot, ReviewMessage } from "./ReviewDetailTypes";
import type { ReviewCard } from "./types";
import { attemptRoundLabel, type ReviewAttemptSummary } from "../../../../src/review/review-entity";
import { SavedReviewFacts } from "./ReviewOutcome";
import { markRepliesRead, readReplies, subscribeReviewReads } from "./reviewReadState";
import { DiscussionMarkdown } from "./DiscussionMarkdown";
import { openReviewLink, ReviewBrowserLink, reviewUrl } from "./ReviewBrowserLink";
import { ReviewChecks } from "./ReviewChecks";
import { PanelResizer } from "./PanelResizer";
import type { ReviewLaunchModel } from "./ReviewLaunchDialog";
import { RunLaunchDialog, type ReviewIntent } from "./ReviewWorkspace";
import { badgeWithSessionActivity, prReviewAction, sessionBadge } from "./prWork";
import { takesWork } from "../flows/model";
import type { SessionMark } from "../session/reducer";
import "./ReviewDetail.css";

export type { ReviewIntent } from "./ReviewWorkspace";

interface Props {
  viewOnly?: boolean | undefined;
  reviewIntent?: ReviewIntent | undefined;
  cwd: string;
  repo: string;
  repositoryId: string;
  viewer: string;
  card: ReviewCard;
  inline?: boolean;
  width?: number;
  onResize?: (width: number) => void;
  /**
   * Stage 2 item modal: no side-panel frame, width resizer or close control (the Dialog owns those). The board keeps
   * today's framed panel when this is omitted.
   */
  embedded?: boolean;
  flow?: FlowCard | undefined;
  projectFlows?: readonly FlowCard[];
  reviewModels?: readonly ReviewLaunchModel[];
  onOpenFlow?: (dir: string) => void;
  onClose: () => void;
  onCancelBoardLaunch?: () => void;
  onAccessLost?: (reason: string) => void;
  load?: typeof fetchReviewDetail;
  openBrowser?: typeof openExternal;
  onOpenSession?: (() => void) | undefined;
  savedAttempt?: ReviewAttemptSummary | undefined;
  onOpenReviewSession?: ((id: string) => Promise<void>) | undefined;
  /** Shows this PR's Review in the Reviews tab; offered once the PR has a Review. */
  onOpenInReviews?: (() => void) | undefined;
  runCommand?: typeof reviewRun;
  onRunSnapshot?: RunObserver;
  rulesCommand?: typeof reviewRules;
  onRefreshBoard?: () => void;
  onDiscussionLoaded?: (detail: ReviewDetailSnapshot) => void;
  sessionMarks?: Readonly<Record<string, SessionMark>> | undefined;
}

function Message({ item, label, read }: { item: ReviewMessage; label: string; read: Set<string> }) {
  return <article className="review-detail-message">
    <div className="review-detail-meta discussion-byline">
      <strong>{item.author}</strong>
      {item.own && <span>You</span>}
      <span className="discussion-event">{label}</span>
      {!item.own && !read.has(item.id) && <Badge>Unread</Badge>}
      <time dateTime={item.createdAt} title={absoluteTime(item.createdAt)}><ReviewBrowserLink url={item.url}>{relativeTime(item.createdAt)}</ReviewBrowserLink></time>
    </div>
    {item.body && <DiscussionMarkdown body={item.body} />}
  </article>;
}

function Discussion({ data }: { data: ReviewDetailSnapshot }) {
  const messages = useMemo(() => [...data.comments, ...data.reviews, ...data.threads.flatMap(t => t.messages)], [data]);
  const ids = useMemo(() => messages.map(item => item.id), [messages]);
  const { viewer, repositoryId, number } = data;
  const [read, setRead] = useState(() => readReplies(viewer, repositoryId, number, ids));
  const [viewOnly, setViewOnly] = useState<Set<string>>(() => new Set());
  const toast = useToast();
  useEffect(() => {
    const refresh = () => setRead(readReplies(viewer, repositoryId, number, ids));
    refresh();
    return subscribeReviewReads(viewer, repositoryId, number, refresh);
  }, [viewer, repositoryId, number, ids]);
  const visibleRead = useMemo(() => new Set([...read, ...viewOnly]), [read, viewOnly]);
  const unread = messages.filter(item => !item.own && !visibleRead.has(item.id));
  function markRead() {
    const marked = unread.map(item => item.id);
    try {
      markRepliesRead(viewer, repositoryId, number, marked);
      setRead(previous => new Set([...previous, ...marked]));
    } catch {
      setViewOnly(previous => new Set([...previous, ...marked]));
      toast({ level: "info", title: "Read status saved for this view only" });
    }
  }

  const activity = [
    ...data.comments.map(item => ({ item, label: "Comment" })),
    ...data.reviews.map(item => ({ item, label: item.state.toLowerCase().replaceAll("_", " ") })),
  ].sort((a, b) => a.item.createdAt.localeCompare(b.item.createdAt));

  return <div className="pr-discussion">
    {data.description?.trim() && <section className="discussion-description" aria-label="Pull request description">
      <h3>Description</h3>
      <DiscussionMarkdown body={data.description} />
    </section>}
    <div className="discussion-heading"><h3>Conversation</h3>
      {unread.length > 0 && <Button size="sm" onClick={markRead}>Mark {unread.length} as read</Button>}
    </div>
    {activity.length > 0 && <section className="discussion-conversation" aria-label="Conversation">{activity.map(({ item, label }) =>
      <Message key={item.id} item={item} label={label} read={visibleRead} />)}</section>}
    {data.threads.length > 0 && <h3>Code threads <span className="discussion-count">{data.threads.length}</span></h3>}
    {data.threads.map(thread => <section key={thread.id} className="review-detail-thread">
      <header className="review-detail-meta">
        <strong className="mono">{thread.path}{thread.line !== null ? `:${thread.line}` : ""}</strong>
        <Badge data-resolved={thread.resolved}>{thread.resolved ? "Resolved" : "Unresolved"}</Badge>
        {thread.outdated && <span>Outdated</span>}
      </header>
      {thread.messages.map((item, i) => <Message key={item.id} item={item} label={i === 0 ? "Inline comment" : "Reply"} read={visibleRead} />)}
    </section>)}
    {!activity.length && !data.threads.length && <p className="review-detail-muted">{data.warnings.length ? "No discussion loaded." : "No discussion yet."}</p>}
  </div>;
}

export function ReviewDetail(props: Props) {
  return <ReviewDetailSheet key={JSON.stringify([props.cwd, props.repo, props.repositoryId, props.viewer, props.card.number])} {...props} />;
}

function ReviewDetailSheet({ cwd, repo, repositoryId, viewer, card, viewOnly, inline = false, width = 560, onResize, embedded, reviewIntent, openBrowser, onOpenSession, savedAttempt, onOpenReviewSession, onOpenInReviews, flow, projectFlows, reviewModels, onOpenFlow, onClose, onCancelBoardLaunch, onAccessLost, load = fetchReviewDetail, runCommand = reviewRun, onRunSnapshot, onRefreshBoard, rulesCommand, onDiscussionLoaded, sessionMarks }: Props) {
  const toast = useToast();
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const openingLink = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (embedded) {
      mounted.current = true;
      return () => { mounted.current = false; };
    }
    const before = document.activeElement as HTMLElement | null;
    const pane = panel.current;
    if (!inline) closeButton.current?.focus();
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!inline && pane?.contains(document.activeElement) && before?.isConnected) before.focus();
    };
  }, [embedded, inline]);

  function followLink(event: MouseEvent<HTMLElement>) {
    if (event.button > 1) return;
    const link = (event.target as Element).closest("a[href]");
    if (!link) return;
    event.preventDefault();
    const url = reviewUrl(link.getAttribute("href"));
    if (!url || openingLink.current) return;
    openingLink.current = true;
    const open = openBrowser ?? openReviewLink;
    void open(url).catch(cause => {
      if (mounted.current) toast({ level: "error", title: "Could not open link", detail: errMessage(cause) });
    }).finally(() => { openingLink.current = false; });
  }
  const [data, setData] = useState<ReviewDetailSnapshot | null>(null);
  const [launch, setLaunch] = useState<{ card: ReviewCard; fromBoard: boolean } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState<"discussion" | "checks" | "automation">("discussion");
  // Only a start reaches this panel: viewing or answering a review happens in the Reviews tab.
  const consumedLaunch = useRef<ReviewIntent>();
  const subject = useMemo(() => ({ repo, repositoryId, viewer, number: card.number }), [repo, repositoryId, viewer, card.number]);
  const rulesTarget = useMemo(() => ({ repo, repositoryId, viewer }), [repo, repositoryId, viewer]);
  // Read once (and followed while a run is active) to choose between launching and opening the Review.
  const local = useReviewRuns(cwd, subject, card.baseSha, card.headSha, false, runCommand, onRunSnapshot, onAccessLost, !viewOnly);
  function refreshDetails() {
    setRefresh(n => n + 1);
    void local.request({ kind: "status" });
  }
  const action = launchAction(local.runs, card);
  const badge = local.review && !local.review.unavailable && sameRange(card, local.review) ? local.review.localReview : card.localReview;
  const localReview = badgeWithSessionActivity(badge, badge?.sessionId ? sessionMarks?.[badge.sessionId] : undefined);
  const primary = prReviewAction({ ...card, localReview });
  // An archived run still has its Review in the Reviews tab (under Show closed), where History restores or deletes it.
  const hasSavedResult = !!savedAttempt?.reviewed;
  const hasReview = local.runs.length > 0 || primary !== "start" || hasSavedResult;
  const launchBlocked = (primary !== "update" && (primary !== "start" || hasSavedResult)) || !!local.error || local.review?.open === false || local.review?.unavailable === true;
  const reviewLinkLabel = primary === "resume" ? "Resume review" : primary === "update" ? "New review round"
    : sessionBadge(localReview) && localReview?.ready ? "View review result" : "Open in Reviews";
  const associatedFlowId = local.runs.find(run => sameRange(run, card))?.options?.flowId;
  const associatedFlow = associatedFlowId
    ? projectFlows?.find(candidate => candidate.id === associatedFlowId)
    : flow;
  const revisionChanged = (data && data.headSha !== card.headSha) || local.staleRange;
  const start = useCallback((fromBoard: boolean) => {
    if (reviewModels) setLaunch({ card, fromBoard });
    else void local.request({ kind: "start", baseSha: card.baseSha, headSha: card.headSha });
  }, [reviewModels, card, local.request]);
  // A board start is tied to the clicked revision, and consumed once after status resolves.
  // The backend validates this same range again before admitting the run.
  useEffect(() => {
    const next = reviewIntent;
    if ((next?.kind !== "start" && next?.kind !== "update") || consumedLaunch.current === next) return;
    if (local.error || card.state !== "open" || revisionChanged || next.baseSha !== card.baseSha || next.headSha !== card.headSha) {
      consumedLaunch.current = next;
      return;
    }
    if (!local.loaded) return;
    consumedLaunch.current = next;
    if (!action.open && !launchBlocked && (next.kind === "update" || !hasReview)) start(true);
  }, [action.open, card.state, card.baseSha, card.headSha, local.error, local.loaded, launchBlocked, hasReview, start, revisionChanged, reviewIntent]);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    void load(cwd, repo, card.number, viewer).then(detail => {
      if (!live) return;
      if (detail.viewer !== viewer || detail.number !== card.number || detail.repositoryId !== repositoryId) {
        throw new Error("access: The GitHub account or pull request changed. Refresh the board.");
      }
      setData(detail);
      onDiscussionLoaded?.(detail);
    }).catch(cause => {
      if (!live) return;
      const problem = errMessage(cause);
      if (/^(access|configuration):/i.test(problem)) {
        setData(null);
        onAccessLost?.(problem);
      }
      setError(problem);
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [cwd, repo, repositoryId, viewer, card.number, card.headSha, card.updatedAt, refresh, load, onAccessLost, onDiscussionLoaded]);

  return <aside id={panelId} ref={panel}
    className={embedded ? "review-detail-panel review-detail-embedded" : inline ? "review-detail-panel review-detail-inline" : "side-panel review-detail-panel"}
    style={embedded || inline ? undefined : { width }}
    aria-label={`Pull request #${card.number}`}
    onKeyDown={embedded || inline ? undefined : event => {
      // A dialog opened from the detail (a form) keeps its own Esc. A dialog that holds the panel (the board modal) does
      // not: Esc closes the detail first, and the modal on the next Esc.
      const dialog = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null;
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && (!dialog || dialog.contains(event.currentTarget))) {
        event.preventDefault();
        onClose();
      }
    }}>
    {!embedded && !inline && onResize && <PanelResizer panel={panel} panelId={panelId} width={width} label="Resize pull request details" onResize={onResize} />}
    <header className="sheet-head">
      {!embedded && <div className="sheet-head-row">
        <span className="flow-id">{repo} #{card.number}</span>
        <span className="grow" />
        {!inline && <IconButton ref={closeButton} onClick={onClose} label="Close details"><Icon name="x" size={16} /></IconButton>}
      </div>}
      {!embedded && <h2 className="sheet-title" tabIndex={inline ? -1 : undefined} data-workspace-heading={inline ? "" : undefined}>{card.title}</h2>}
      <div className="sheet-actions review-detail-actions" onClick={followLink} onAuxClick={followLink}>
        {!viewOnly && (hasReview && onOpenInReviews ? <Button size="sm" variant="primary" onClick={primary === "update" && !launchBlocked && !revisionChanged && local.loaded ? () => start(false) : onOpenInReviews}>{reviewLinkLabel}</Button>
          : card.state === "open" && <Button size="sm" variant="primary" onClick={() => start(false)}
            disabled={local.working || !local.loaded || action.open || launchBlocked || !!revisionChanged}>
            {local.working ? "Updating review…" : !local.loaded && !local.error ? "Checking review…" : action.label}
          </Button>)}
        <div className="review-action-row">
          <Button className="review-icon-action" type="button" disabled={busy} aria-label="Refresh details"
            title="Refresh details" onClick={refreshDetails}><Icon name="refresh" /></Button>
          {onOpenSession && <Button className="review-icon-action" type="button" aria-label="Open in Sessions"
            title="Open in Sessions" onClick={onOpenSession}><Icon name="chat" /></Button>}
          {!embedded && <ReviewBrowserLink className="btn review-icon-action review-pr-link" url={card.url} label="Open pull request"><Icon name="external" /></ReviewBrowserLink>}
        </div>
      </div>
      {local.error && !local.staleRange && <Banner tone="warn" as="p" role="alert">{local.error}</Banner>}
      {local.review?.unavailable && <Banner tone="warn" as="p" role="alert">The local review status could not be read. Refresh details before starting a round.</Banner>}
      {associatedFlow ? (onOpenFlow ? <button className="link-btn review-associated-flow" onClick={() => onOpenFlow(associatedFlow.dir)}>Flow #{associatedFlow.id} · {associatedFlow.title}</button>
        : <span className="review-associated-flow">Flow #{associatedFlow.id} · {associatedFlow.title}</span>)
        : associatedFlowId && <span className="review-associated-flow">Flow #{associatedFlowId}</span>}
    </header>
    {savedAttempt && <details className="review-flow-context">
      <summary>Local review · Round {attemptRoundLabel(savedAttempt)}</summary>
      <SavedReviewFacts key={savedAttempt.id} attempt={savedAttempt} currentRange={revisionChanged ? null : card} onOpenOriginSession={onOpenReviewSession} />
    </details>}
    {data?.projectContext && <details className="review-flow-context">
      <summary>{data.projectContext.totalFlows ? `Review context · ${data.projectContext.totalFlows} linked ${data.projectContext.totalFlows === 1 ? "Flow" : "Flows"}` : "Standalone review context"}</summary>
      <code>keryx review pr-context --pr {card.url}</code>
      {data.projectContext.flows.map(link => <article key={link.directory}>
        <strong>Flow #{link.id} · {link.title}</strong>
        {Object.entries(link.documents).map(([name, text]) => <details key={name}>
          <summary>{name}</summary><pre>{text}</pre>
        </details>)}
      </article>)}
    </details>}
    <div className="tabs" role="group" aria-label="Pull request details">
      <button className="tab" aria-pressed={tab === "discussion"} onClick={() => setTab("discussion")}>Discussion</button>
      <button className="tab" aria-pressed={tab === "checks"} onClick={() => setTab("checks")}>Checks</button>
      {!viewOnly && <button className="tab" aria-pressed={tab === "automation"} onClick={() => setTab("automation")}>Automation</button>}
    </div>
    <div className="sheet-body review-detail-body" onClick={tab === "checks" || tab === "discussion" ? followLink : undefined}
      onAuxClick={tab === "checks" || tab === "discussion" ? followLink : undefined} aria-busy={busy}>
      {revisionChanged && <Banner tone="warn" role="status">
        <span>The PR revision changed. Refresh the board to load the latest range.</span>
        {onRefreshBoard && <Button size="sm" onClick={onRefreshBoard}>Refresh board</Button>}
      </Banner>}
      {tab === "automation" ? <PullRequestAutomation cwd={cwd} target={rulesTarget} number={card.number} open={card.state === "open"} command={rulesCommand} onAccessLost={onAccessLost} /> : <>
      {busy && <Spinner label="Loading PR details" />}
      {error && <Banner role="alert">{error}</Banner>}
      {data && <>
        {data.warnings.map(w => <Banner as="p" key={w} role="status">{w}</Banner>)}
        <div className="review-detail-meta"><span>Read {absoluteTime(data.fetchedAt)}</span><span className="mono">{data.headSha.slice(0, 9)}</span></div>
        {tab === "discussion" ? <Discussion key={JSON.stringify([data.viewer, data.repositoryId, data.number])} data={data} /> : <ReviewChecks checks={data.checks} partial={!!data.warnings.length} />}
      </>}
      </>}
    </div>
    {launch && reviewModels && <RunLaunchDialog cwd={cwd} subject={subject} card={launch.card} stale={!!revisionChanged}
      models={reviewModels} flows={projectFlows ?? []} defaultFlow={[associatedFlow, flow].find(item => item && takesWork(item))?.id} runCommand={runCommand}
      onRunSnapshot={onRunSnapshot} onStarted={() => local.request({ kind: "status" })} onClose={reason => {
        setLaunch(null);
        if (reason === "cancel" && launch.fromBoard) onCancelBoardLaunch?.();
      }} />}
  </aside>;
}
