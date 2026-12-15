import { Banner } from "../components/Status";
import { Button, IconButton } from "../components/Button";
import { useProjectLocation } from "../project/ProjectLocation";
import { useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useToast } from "../components/Toasts";
import { WorkspaceLayout } from "../components/workspace/WorkspaceLayout";
import { Icon } from "../components/Icon";
import { EmptyState, Spinner, useOverlayOpen } from "../components/ui";
import { absoluteTime, errMessage } from "../lib/format";
import type { FlowCard } from "../platform/commands";
import { fetchReviewBadges, fetchReviewBoard, fetchReviewDetail, fetchReviewRepositories } from "../platform/review";
import { withRunBackoff } from "./runPolling";
import type { ReviewAttemptSummary, ReviewSummary, ReviewsSnapshot } from "../../../../src/review/review-entity";
import { sameRange } from "./useReviewRuns";
import { reviewRun, subscribeSessionReview } from "../platform/reviewRuns";
import { reviewWatcher } from "../platform/reviewWatcher";
import { reviewRules } from "../platform/reviewRules";
import type { PrSubscription } from "../../../../src/review/watcher-types";
import { PrSubscriptionDialog } from "./PrSubscriptionDialog";
import { ReviewWatcher } from "./ReviewWatcher";
import { ReviewDetail, type ReviewIntent } from "./ReviewDetail";
import { savedReviewAttempt } from "../reviews/model";
import { ReviewFilters, filterSummary } from "./ReviewFilters";
import { ReviewResults } from "./ReviewResults";
import type { ReviewLaunchModel } from "./ReviewLaunchDialog";
import type { PrWork } from "./PrWorkRow";
import { badgeWithSessionActivity, prReviewAction, prSubject, prWorkIndex, reviewSlotState, type PrFlowOffer } from "./prWork";
import type { SessionMark } from "../session/reducer";
import type { SessionInfo } from "../acp/types";
import { readReviewFilters, readReviewGrouping, reviewFilterKey, saveReviewFilters, saveReviewGrouping } from "./reviewFilterStorage";
import {
  EMPTY_FILTERS, GROUPING_LABEL, QUICK_FILTERS, filterReviews, stateQuery, type Filters, type Grouping, type QuickFilter,
} from "./model";
import type { ReviewCard } from "./types";
import { displayReason } from "../../../../src/integrations/issues-contract";
import { useOptionalGitHubWorkspace } from "../github/workspace";
import { DEFAULT_SCOPE, unreadIds, usePullRequestsLayer, type PullRequestsLayer, type PullsBoardView, type ReviewTabIndicator } from "../github/pulls";

export { badgesEqual, type ReviewTabIndicator } from "../github/pulls";

/**
 * What a caller inside a project window passes. The window's GitHub layer supplies the account, the pull request, detail
 * and repository reads, the read-only mode and the PR watcher.
 */
export interface ReviewBoardProps {
  cwd: string;
  active?: boolean;
  onIndicatorChange?: (indicator: ReviewTabIndicator, viewer?: string) => void;
  flows: FlowCard[];
  reviewModels?: readonly ReviewLaunchModel[];
  currentRepairModel?: ReviewLaunchModel | undefined;
  onOpenFlow: (dir: string) => void;
  /** The project's sessions (pending Subject bindings included): the session slot lists those bound to each PR. */
  sessions?: readonly SessionInfo[];
  sessionMarks?: Readonly<Record<string, SessionMark>> | undefined;
  /** Reviews has read a repository snapshot independently of this board's cached badges. */
  reviewList?: ReviewsSnapshot | null | undefined;
  onOpenSubjectSession?: PrWork["onOpenSubjectSession"];
  onCreateFlow?: PrWork["onCreateFlow"];
  /** New packages offered for linking to PR-bound sessions after Create Flow: the work row asks Link / Dismiss. */
  flowOffers?: readonly PrFlowOffer[];
  onLinkFlowOffer?: PrWork["onLinkFlowOffer"];
  onDismissFlowOffer?: PrWork["onDismissFlowOffer"];
  /**
   * Open this PR's panel on the board of `repo` (compared without case); a new `nonce` opens it again. A
   * `repo` among the board's other repositories is selected first; one the board cannot show gets a notice.
   * Once opened or refused, `onFocusHandled(nonce)` lets the owner clear the request, so a remounted board
   * cannot replay it.
   */
  focus?: { repo: string; number: number; nonce: number } | null;
  onFocusHandled?: (nonce: number) => void;
  /** Shows the PR's Review in the Reviews tab: the card's view and answer actions, and the panel's "Open in Reviews".
   * The target names this board's repository: the Reviews tab chooses its own. */
  onOpenReviewSession?: ((sessionId: string) => Promise<void>) | undefined;
  onOpenInReviews?: ((target: { repo: string; repositoryId: string; viewer: string; number: number }, intent?: ReviewIntent) => void) | undefined;
  /** The board's verified repository and account, or null before a read (the Reviews tab offers Review rules from it). */
  onIdentityChange?: ((target: { repo: string; repositoryId: string; viewer: string } | null) => void) | undefined;
  loadBadges?: typeof fetchReviewBadges;
  runCommand?: typeof reviewRun;
  rulesCommand?: typeof reviewRules;
}

/**
 * Standalone only: outside a project window (the board's own tests) the board builds its pull request layer from these.
 * Inside a window they are ignored, as the window's GitHub layer supplies each of them; window callers render
 * `ProjectReviewBoard`, whose type does not take them.
 */
interface StandaloneProps extends ReviewBoardProps {
  /** Read-only: no watcher, no session review badges, no local reviews. */
  viewOnly?: boolean;
  /** The account the reads must come from. */
  expectedViewer?: string;
  load?: typeof fetchReviewBoard;
  loadDetail?: typeof fetchReviewDetail;
  listRepositories?: typeof fetchReviewRepositories;
  watcherCommand?: typeof reviewWatcher;
  /** A background PR watcher poll completed. */
  onWatcherPoll?: (() => void) | undefined;
}

const PORTALED_DIALOG_CONTENT = "[data-review-board-dialog]";
/** Focus inside the workspace dialogs, the detail panel, or the Review rules and PR watcher dialogs portaled to the body. */
function inBoardOverlay(el: Element | null) {
  if (!el) return false;
  if (el.closest('.review-workspace [role="dialog"], .review-detail-panel')) return true;
  return !!el.closest('[role="dialog"]')?.querySelector(PORTALED_DIALOG_CONTENT);
}

const NO_SESSIONS: readonly SessionInfo[] = [];
const NO_OFFERS: readonly PrFlowOffer[] = [];

/** An older CLI can return the saved attempt through Reviews without projecting its status on the PR card. */
function withSavedReviewBadge(card: ReviewCard, attempt: ReviewAttemptSummary | undefined): ReviewCard {
  if (reviewSlotState(card.localReview) || !attempt?.reviewed || attempt.archived || !sameRange(card, attempt.reviewed) ||
      (attempt.state !== "completed" && attempt.state !== "partial" && attempt.state !== "budget")) return card;
  return { ...card, localReview: { active: false, ready: true, runState: attempt.state, runId: attempt.id,
    ...(attempt.sessionId && { sessionId: attempt.sessionId }),
    ...(attempt.source !== "existing" && { source: attempt.source }),
    ...(attempt.publication === "pending" && { publicationPending: true }),
    ...(attempt.publication === "published" && { published: {} }),
  } };
}

/**
 * The Pull requests board. Inside a project window it shows the GitHub layer's snapshot and reads through it; outside
 * one (its own tests) it runs the same pull request layer itself from its props.
 */
export function ReviewBoard(props: StandaloneProps) {
  const workspace = useOptionalGitHubWorkspace();
  return workspace ? <LayerBoard {...props} layer={workspace} /> : <StandaloneBoard {...props} />;
}

/** The board as a project window renders it: the standalone-only props are not part of its type. */
export const ProjectReviewBoard: (props: ReviewBoardProps) => ReturnType<typeof ReviewBoard> = ReviewBoard;

function StandaloneBoard(props: StandaloneProps) {
  const layer = usePullRequestsLayer({
    cwd: props.cwd, expectedViewer: props.expectedViewer, load: props.load ?? fetchReviewBoard, viewOnly: !!props.viewOnly, enabled: true,
    loadDetail: props.loadDetail ?? fetchReviewDetail, listRepositories: props.listRepositories ?? fetchReviewRepositories,
    watcherCommand: props.watcherCommand ?? reviewWatcher, subscribeSessionReview, onWatcherPoll: props.onWatcherPoll,
  });
  return <LayerBoard {...props} layer={layer} />;
}

// Remounts on the layer's key, as the board did on its project, account and repository.
function LayerBoard(props: ReviewBoardProps & { layer: PullRequestsLayer }) {
  return <RepositoryBoard key={props.layer.pulls.board.key} {...props} />;
}

function RepositoryBoard({ layer, active: tabActive = true, onIndicatorChange, cwd, flows, reviewModels, currentRepairModel, onOpenFlow, onOpenInReviews, onOpenReviewSession, onIdentityChange, sessions = NO_SESSIONS, sessionMarks, reviewList, onOpenSubjectSession, onCreateFlow, flowOffers = NO_OFFERS, onLinkFlowOffer, onDismissFlowOffer, focus, onFocusHandled, rulesCommand = reviewRules, runCommand = reviewRun, loadBadges = fetchReviewBadges }: ReviewBoardProps & {
  layer: PullRequestsLayer;
}) {
  const { pulls, watcher } = layer;
  const { read, stale, repo, selectRepo, setScope, attachView, attention: attentionPrs, receiptVersion, target: watcherTarget,
    indicator, accessLost, mergeBadges, identityIs, viewOnly, loadDetail, listRepositories } = pulls.board;
  const { refresh } = pulls;
  const toast = useToast();
  const projectIdentity = useProjectLocation().identity ?? cwd;
  const [subscriptionNumber, setSubscriptionNumber] = useState<number | null>(null);
  const [subscriptions, setSubscriptions] = useState<ReadonlySet<number>>(new Set());
  const [followed, setFollowed] = useState<ReadonlySet<number>>(new Set());
  const applySubscriptions = useCallback((items: readonly PrSubscription[] | undefined) => {
    setSubscriptions(new Set(items?.map(item => item.number)));
    setFollowed(new Set(items?.filter(item => item.follow).map(item => item.number)));
  }, []);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [query, setQuery] = useState("");
  const [filtering, setFiltering] = useState(false);
  const [dismissedWarning, setDismissedWarning] = useState("");
  const warningId = useId();
  const warningToggle = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<"board" | "list">("list");
  const [grouping, setGrouping] = useState<Grouping>("status");
  const [selected, setSelected] = useState<{ number: number; reviewIntent?: ReviewIntent } | null>(null);
  const [alternatives, setAlternatives] = useState<string[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const filterKey = useRef<string>();
  // The filter key as render reads it (Filters and the quick filters are enabled once it is known); the ref serves the
  // handlers. Kept apart so a key found without any other state change (nothing saved for it) still renders.
  const [filterKeyShown, setFilterKeyShown] = useState<string>();
  const restoreFocus = useRef(false);
  const state = stateQuery(filters.state);
  const period = filters.updatedWithin;
  const scope = `${state}/${period ?? ""}`;
  const q = useDeferredValue(query);

  const clearPrivateView = useCallback((resetState = false) => {
    setSubscriptions(new Set());
    setFollowed(new Set());
    setSubscriptionNumber(null);
    restoreFocus.current = inBoardOverlay(document.activeElement);
    setQuery("");
    setFilters((old) => resetState ? EMPTY_FILTERS : { ...EMPTY_FILTERS, state: old.state });
    setSelected(null);
    setFiltering(false);
  }, []);

  // What a load does to this board's UI, as it did in the load's callback; the store reads the board's scope.
  const boardView = useMemo<PullsBoardView>(() => ({
    loaded(loaded, identityChanged) {
      let nextFilters: Filters | undefined;
      if (identityChanged) {
        clearPrivateView(true);
        nextFilters = EMPTY_FILTERS;
      }
      const nextFilterKey = reviewFilterKey(projectIdentity, loaded.repositoryId, loaded.viewer);
      if (filterKey.current !== nextFilterKey) {
        filterKey.current = nextFilterKey;
        setFilterKeyShown(nextFilterKey);
        nextFilters = readReviewFilters(nextFilterKey);
        setFilters(nextFilters);
        setGrouping(readReviewGrouping(nextFilterKey));
      }
      setSelected(current => current && loaded.cards.some(c => c.number === current.number) ? current : null);
      if (!loaded.warnings.length) setDismissedWarning("");
      return nextFilters;
    },
    accessLost() {
      filterKey.current = undefined;
      setFilterKeyShown(undefined);
      clearPrivateView();
    },
  }), [projectIdentity, clearPrivateView]);
  useLayoutEffect(() => attachView(boardView), [attachView, boardView]);
  useLayoutEffect(() => { setScope(state, period); }, [setScope, state, period]);
  // A detached board leaves the store on the default scope.
  useLayoutEffect(() => () => setScope(stateQuery(EMPTY_FILTERS.state)), [setScope]);

  // Inside the board modal the modal's own layer does not count: only a dialog opened over the board turns these off.
  const overlayAbove = useOverlayOpen();
  useEffect(() => {
    if (restoreFocus.current && !overlayAbove()) search.current?.focus();
    restoreFocus.current = false;
  }, [read, overlayAbove]);

  useEffect(() => {
    if (!tabActive) {
      setSelected(null);
      setFiltering(false);
      return;
    }
    const focusSearch = (e: KeyboardEvent) => {
      const input = search.current;
      if (input && !input.closest("[hidden]") && !e.defaultPrevented && !overlayAbove() && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [tabActive, overlayAbove]);

  const snapshot = read.scope === scope ? read.snapshot : null;
  const revalidatedReviews = useRef("");
  useEffect(() => {
    if (!tabActive || !snapshot || !reviewList || read.loading || snapshot.repositoryId !== reviewList.repositoryId ||
        snapshot.viewer.toLowerCase() !== reviewList.viewer.toLowerCase()) return;
    const cards = new Map(snapshot.cards.map(card => [card.number, card]));
    const changed = reviewList.reviews.flatMap(review => {
      const card = cards.get(review.number);
      return card && review.card && needsReviewRevalidation(card, review, review.card)
        ? [[review.id, review.runId, review.latestRound, review.state, review.card.baseSha, review.card.headSha]] : [];
    });
    if (!changed.length) { revalidatedReviews.current = ""; return; }
    // One recheck per observed change. A newer GitHub range or a warning can still prevent a match.
    const signature = JSON.stringify([snapshot.repositoryId, snapshot.viewer, scope, changed]);
    if (revalidatedReviews.current === signature) return;
    revalidatedReviews.current = signature;
    refresh();
  }, [tabActive, snapshot, reviewList, read.loading, scope, refresh]);

  useEffect(() => {
    if (viewOnly || !tabActive || !snapshot || selected !== null) return;
    const shown = snapshot;
    const { repo, repositoryId, viewer } = shown;
    const active = shown.cards.filter(c => c.localReview?.active || c.localReview?.runState === "interrupted");
    if (!active.length) return;
    let cancelled = false;
    async function poll() {
      if (!document.hidden && !cancelled) {
        try {
          const key = { repo, repositoryId, viewer };
          const result = await withRunBackoff(runCommand, key, true, () => loadBadges(cwd, key, active));
          if (!cancelled && result) mergeBadges(shown, result.cards);
        } catch (cause) {
          const message = errMessage(cause);
          if (!cancelled && /^(access|configuration):/i.test(message)) accessLost(message);
        }
      }
      if (!cancelled) timer = window.setTimeout(poll, 6000);
    }
    let timer = window.setTimeout(poll, 6000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [accessLost, cwd, loadBadges, mergeBadges, runCommand, selected, snapshot, tabActive, viewOnly]);
  const needRepositories = read.scope === scope && !!read.error && !snapshot;
  useEffect(() => {
    if (!needRepositories) return;
    let active = true;
    void listRepositories(cwd).then((names) => {
      if (active) setAlternatives(names);
    }).catch(() => { if (active) setAlternatives([]); });
    return () => { active = false; };
  }, [cwd, needRepositories, listRepositories]);
  const viewer = snapshot?.viewer;
  const repositoryId = snapshot?.repositoryId;
  const savedForCard = useMemo(() => {
    const results = new Map<number, { attempt: ReviewAttemptSummary; revision: ReviewCard }>();
    if (reviewList && reviewList.repositoryId === repositoryId && reviewList.viewer.toLowerCase() === viewer?.toLowerCase()) {
      for (const review of reviewList.reviews) {
        const attempt = savedReviewAttempt(review);
        if (attempt && review.card && !review.archived) results.set(review.number, { attempt, revision: review.card });
      }
    }
    return (item: ReviewCard) => {
      const saved = results.get(item.number);
      return saved && sameRange(item, saved.revision) ? saved.attempt : undefined;
    };
  }, [reviewList, repositoryId, viewer]);
  const cardsWithReviews = useMemo(() => snapshot?.cards.map(card => withSavedReviewBadge(card, savedForCard(card))) ?? [], [snapshot, savedForCard]);
  const sampledCards = useMemo(() => {
    if (!snapshot) return [];
    return cardsWithReviews.map(card => {
      const origin = card.localReview?.sessionId;
      const localReview = badgeWithSessionActivity(card.localReview, origin ? sessionMarks?.[origin] : undefined);
      if (localReview !== card.localReview) card = { ...card, localReview };
      if (!card.addressedReplyIds?.length) return card;
      const ids = unreadIds(snapshot, card);
      return ids.length === card.addressedReplyIds.length ? card : { ...card, addressedReplyIds: ids };
    });
  }, [snapshot, cardsWithReviews, receiptVersion, sessionMarks]);
  const visible = useMemo(() => filterReviews(sampledCards, filters, q, snapshot?.viewer), [sampledCards, filters, q, snapshot?.viewer]);
  const quickCounts = useMemo(() => Object.fromEntries((Object.keys(QUICK_FILTERS) as QuickFilter[]).map(quick => [
    quick, filterReviews(sampledCards, { ...filters, [quick]: true }, q, snapshot?.viewer).length,
  ])) as Record<QuickFilter, number>, [sampledCards, filters, q, snapshot?.viewer]);
  const active = filterSummary(filters);
  const card = selected === null ? null : cardsWithReviews.find((c) => c.number === selected.number);
  const error = read.scope === scope ? read.error : "";
  const loading = read.scope !== scope || read.loading;
  const warningKey = snapshot?.warnings.length
    ? JSON.stringify([snapshot.repositoryId, snapshot.viewer, [...snapshot.warnings].sort()]) : "";
  const showWarning = !!warningKey && warningKey !== dismissedWarning;
  useEffect(() => {
    if (!tabActive || !watcherTarget) {
      setSubscriptionNumber(null);
      return;
    }
    let current = true;
    void rulesCommand(cwd, watcherTarget, { kind: "status" }).then(result => {
      if (current) applySubscriptions(result.subscriptions);
    }).catch(() => {});
    return () => { current = false; };
  }, [cwd, rulesCommand, tabActive, watcherTarget, applySubscriptions]);

  useEffect(() => { onIndicatorChange?.(indicator, viewer); }, [indicator, viewer, onIndicatorChange]);
  useEffect(() => () => onIndicatorChange?.(null), [onIndicatorChange]);

  function applyFilters(next: Filters) {
    setFilters(next);
    if (filterKey.current) saveReviewFilters(filterKey.current, next);
  }
  const reset = () => { applyFilters(EMPTY_FILTERS); setQuery(""); search.current?.focus(); };
  function toggleQuick(quick: QuickFilter) {
    const next = { ...filters };
    if (next[quick]) delete next[quick];
    else next[quick] = true;
    applyFilters(next);
  }
  function chooseGrouping(next: Grouping) {
    setGrouping(next);
    if (filterKey.current) saveReviewGrouping(filterKey.current, next);
  }
  // The hint counts what its reset shows: hidden cards of this snapshot, plus carried requests only when
  // the reset loads the open scope instead of this fresh one.
  const shownNumbers = new Set(visible.map(c => c.number));
  const cardNumbers = new Set(snapshot?.cards.map(c => c.number));
  const resetLoads = scope !== DEFAULT_SCOPE && !error && !stale;
  const hiddenAttention = snapshot ? [...attentionPrs].filter(n => !shownNumbers.has(n) && (resetLoads || cardNumbers.has(n))).length : 0;
  const hiddenText = `Show ${hiddenAttention} waiting on you`;

  const openDetails = useCallback((number: number) => setSelected({ number }), []);
  const reviewTrigger = useRef<HTMLButtonElement | null>(null);
  const restoreReviewFocus = useRef(false);
  useLayoutEffect(() => {
    if (selected || !restoreReviewFocus.current) return;
    const trigger = reviewTrigger.current;
    restoreReviewFocus.current = false;
    reviewTrigger.current = null;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
    else search.current?.focus();
  }, [selected]);
  const boardRepo = snapshot?.repo, boardRepositoryId = snapshot?.repositoryId, boardViewer = snapshot?.viewer;
  const openReview = useCallback((card: ReviewCard, trigger: HTMLButtonElement) => {
    trigger.focus();
    const action = prReviewAction(card);
    const openSaved = (intent: ReviewIntent) => {
      if (onOpenInReviews && boardRepo && boardRepositoryId && boardViewer) {
        onOpenInReviews({ repo: boardRepo, repositoryId: boardRepositoryId, viewer: boardViewer, number: card.number }, intent);
      } else setSelected({ number: card.number });
    };
    if (card.localReview?.sessionId && card.localReview.active && action === "view" && onOpenReviewSession) {
      void onOpenReviewSession(card.localReview.sessionId).catch(() => {
        toast({ level: "error", title: "The originating review session is unavailable in this project" });
        if (identityIs(boardRepositoryId, boardViewer)) {
          openSaved({ kind: "view", baseSha: card.baseSha, headSha: card.headSha });
        }
      });
      return;
    }
    const kind = action === "start" || action === "update" ? action : action === "answer" ? "answer" : "view";
    const reviewIntent: ReviewIntent = { kind, baseSha: card.baseSha, headSha: card.headSha };
    // Only a start runs in the PR panel; viewing or answering happens in the Reviews tab.
    if (kind === "start" || kind === "update") {
      reviewTrigger.current = trigger;
      setSelected({ number: card.number, reviewIntent });
    } else openSaved(reviewIntent);
  }, [onOpenInReviews, onOpenReviewSession, toast, boardRepo, boardRepositoryId, boardViewer, identityIs]);
  useEffect(() => { onIdentityChange?.(watcherTarget); }, [watcherTarget, onIdentityChange]);
  // A focus request waits for a snapshot of its repository, then opens the PR's panel once per nonce.
  // Another repository of this board is selected first (the board remounts on it). A repository it cannot
  // show, or a PR missing from the settled list of its repository (its state filtered out, say), is refused
  // with a notice, so the request is not left armed to open the panel later, unasked.
  const focused = useRef<number | null>(null);
  const [focusNotice, setFocusNotice] = useState("");
  useEffect(() => {
    if (!focus || focused.current === focus.nonce || !snapshot) return;
    // Every outcome marks the nonce, sets the notice (empty when the panel opens) and tells the App it is handled.
    const settle = (notice: string) => {
      focused.current = focus.nonce;
      setFocusNotice(notice);
      onFocusHandled?.(focus.nonce);
    };
    if (snapshot.repo.toLowerCase() !== focus.repo.toLowerCase()) {
      const listed = snapshot.repositories.find(name => name.toLowerCase() === focus.repo.toLowerCase());
      if (listed) selectRepo(listed);
      else settle(`${focus.repo}#${focus.number} is not in a repository this board shows (${snapshot.repositories.join(", ") || snapshot.repo}).`);
      return;
    }
    if (!snapshot.cards.some(c => c.number === focus.number)) {
      // A load in flight, or a cached fallback, may still bring the PR in: wait for the settled list.
      if (!loading && !stale) settle(`#${focus.number} is not in the current list of ${snapshot.repo}: its state may be filtered out.`);
      return;
    }
    settle("");
    setSelected({ number: focus.number });
  }, [focus, snapshot, loading, stale, onFocusHandled, selectRepo]);
  const workRepo = snapshot?.repo ?? "";
  // Indexed once per sessions and Flows change; every work row and the PR panel look up the same rule.
  const index = useMemo(() => prWorkIndex(flows, sessions), [flows, sessions]);
  const flowOffer = useMemo(() => {
    if (!flowOffers.length) return undefined;
    const bySession = new Map(flowOffers.map(offer => [offer.sessionId, offer]));
    return (bound: readonly SessionInfo[]) => bound.map(session => bySession.get(session.sessionId)).find(offer => offer !== undefined);
  }, [flowOffers]);
  const work = useMemo<PrWork>(() => ({ repo: workRepo, ...(repositoryId && { repositoryId }), viewOnly, index, onOpenFlow, onCreateFlow, onOpenSubjectSession, onOpenReviewSession,
    flowOffer, onLinkFlowOffer, onDismissFlowOffer, savedForCard }),
    [workRepo, repositoryId, viewOnly, index, onOpenFlow, onCreateFlow, onOpenSubjectSession, onOpenReviewSession, flowOffer, onLinkFlowOffer, onDismissFlowOffer, savedForCard]);
  const subscribe = useCallback((item: ReviewCard) => setSubscriptionNumber(item.number), []);
  const [followPending, setFollowPending] = useState<ReadonlySet<number>>(new Set());
  const follow = useCallback((item: ReviewCard, on: boolean) => {
    if (!watcherTarget) return;
    setFollowPending(pending => new Set(pending).add(item.number));
    void rulesCommand(cwd, watcherTarget, { kind: "follow", number: item.number, follow: on }).then(result => {
      applySubscriptions(result.subscriptions);
      if (on && !watcher.watching) toast({ level: "info", title: `Following PR #${item.number}`,
        body: "Turn on PR watcher for this repository so new commits open an update round." });
    }).catch(error => toast({ level: "error", title: on ? "Could not follow pull request" : "Could not stop following", body: errMessage(error) }))
      .finally(() => setFollowPending(pending => { const next = new Set(pending); next.delete(item.number); return next; }));
  }, [cwd, rulesCommand, watcherTarget, watcher.watching, toast, applySubscriptions]);
  const openPanelSession = (item: ReviewCard) => onOpenSubjectSession
    && (() => onOpenSubjectSession(item, "latest", prSubject(item, workRepo, repositoryId)));
  const panelFlow = (item: ReviewCard) => index.flows(item, index.sessions(prSubject(item, workRepo, repositoryId)))[0];

  const resultsScope = useRef<HTMLElement>(null);
  const [viewAnchor, setViewAnchor] = useState<number>();
  useEffect(() => {
    const anchor = viewAnchor;
    if (anchor) resultsScope.current?.querySelector<HTMLElement>(`[data-pr-number="${anchor}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [view, viewAnchor]);
  function changeView(mode: typeof view) {
    if (mode === view) return;
    const anchor = Array.from(resultsScope.current?.querySelectorAll<HTMLElement>("[data-pr-number]") ?? []).find(row => {
      const bounds = row.closest(".lane-body, .flow-list-wrap")?.getBoundingClientRect();
      const board = row.closest(".review-lanes")?.getBoundingClientRect();
      const rect = (board ? row : row.closest("tr") ?? row).getBoundingClientRect();
      const intersects = (viewport: DOMRect) =>
        (rect.bottom > viewport.top && rect.top < viewport.bottom) && (rect.right > viewport.left && rect.left < viewport.right);
      // The list row can remain visible after its title leaves the viewport.
      return bounds && (board ? intersects(bounds) && intersects(board) : rect.bottom > bounds.top && rect.top < bounds.bottom);
    })?.dataset.prNumber;
    setViewAnchor(anchor ? Number(anchor) : undefined);
    setView(mode);
  }

  return <div className="review-workspace" hidden={!tabActive}>
    <WorkspaceLayout module="pull-requests" selectionKey={tabActive && card && snapshot ? JSON.stringify([cwd, snapshot.repositoryId, snapshot.viewer, card.number]) : null}
      detailLabel="Pull request details" onClose={() => setSelected(null)} main={<section ref={resultsScope} className="flows review-board" aria-label="Pull requests">
    <div className="flows-toolbar">
      <div className="flows-heading"><h1>Pull requests</h1>{snapshot && <span className="count-label">
        {visible.length}<span className="count-word"> {visible.length === 1 ? "pull request" : "pull requests"}</span>
      </span>}
      {snapshot && hiddenAttention > 0 && <button className="review-hidden-attention" onClick={reset}
        aria-label={hiddenText + " — clears filters and search"} title={hiddenText + " — clears filters and search"}>
        <Icon name="alert" size={13} /> <span className="toolbar-label">{hiddenText}</span><span className="hint-short">{hiddenAttention} hidden</span>
      </button>}</div>
      <label className="search-field"><Icon name="search" size={14} />
        <input ref={search} type="search" aria-label="Search pull requests" placeholder="Search by title or #number"
          value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <Button size="sm" disabled={!filterKeyShown} onClick={() => setFiltering(true)} aria-haspopup="dialog"
        aria-label={"Filters" + (active.length ? " (" + active.length + ")" : "")} title={"Filters" + (active.length ? " (" + active.length + ")" : "")}>
        <Icon name="checklist" size={14} /> <span className="review-filters-label">Filters</span>{active.length > 0 && <span className="filter-count">({active.length})</span>}
      </Button>
      <div className="grow" />
      {!viewOnly && <ReviewWatcher key={JSON.stringify(watcherTarget)} target={watcherTarget} watcher={watcher} active={tabActive} />}
      <div className="segmented" role="group" aria-label="Review view">
        {(["board", "list"] as const).map((mode) => <button key={mode} aria-pressed={view === mode}
          aria-label={mode === "board" ? "Board" : "List"} title={mode === "board" ? "Board" : "List"}
          onClick={() => changeView(mode)}><Icon name={mode} size={14} /> <span className="toolbar-label">{mode === "board" ? "Board" : "List"}</span></button>)}
      </div>
      <Button size="sm" disabled={loading} onClick={refresh} aria-label="Refresh pull requests" title="Refresh pull requests">
        {loading ? <Spinner /> : <Icon name="refresh" size={15} />} <span className="toolbar-label">Refresh</span>
      </Button>
    </div>
    {(snapshot || repo || (needRepositories && alternatives.length > 0) || active.length > 0) && <div className="review-context">
      {snapshot && <>
        <Icon name="branch" size={14} />
        {snapshot.repositories.length > 1 ? <select className="select-compact" aria-label="Base repository" value={snapshot.repo}
          onChange={(e) => selectRepo(e.target.value)}>{snapshot.repositories.map((name) => <option key={name}>{name}</option>)}</select>
          : <strong>{snapshot.repo}</strong>}
        <span>Signed in as {snapshot.viewer}</span>
        <div className="review-quick-filters" role="group" aria-label="Quick filters — counts in loaded sample">
          {(Object.keys(QUICK_FILTERS) as QuickFilter[]).map(quick => <Button key={quick} type="button" size="sm"
            aria-label={QUICK_FILTERS[quick]} aria-description={`${quickCounts[quick]} ${quickCounts[quick] === 1 ? "match" : "matches"} in the loaded sample`} title="Matches in the loaded sample" aria-pressed={!!filters[quick]} disabled={!filterKeyShown} onClick={() => toggleQuick(quick)}>{QUICK_FILTERS[quick]} <span>({quickCounts[quick]})</span></Button>)}
        </div>
        {view === "board" && <label className="review-grouping">Group by
          <select className="select-compact" value={grouping} onChange={(e) => chooseGrouping(e.target.value === "role" ? "role" : "status")}>
            {(Object.keys(GROUPING_LABEL) as Grouping[]).map(value => <option key={value} value={value}>{GROUPING_LABEL[value]}</option>)}
          </select>
        </label>}
        <span className="grow" />
        <span>{error ? "Last available snapshot" : warningKey ? "Partial snapshot" : "Synced"} <time dateTime={snapshot.fetchedAt}>{absoluteTime(snapshot.fetchedAt)}</time></span>
        {warningKey && <IconButton ref={warningToggle} label="Sync details" title="Sync details"
          aria-expanded={showWarning} aria-controls={warningId} onClick={() => setDismissedWarning(showWarning ? warningKey : "")}>
          <Icon name="info" size={15} />
        </IconButton>}
      </>}
      {needRepositories && alternatives.length > 0 && <select className="select-compact" aria-label="Base repository"
        value={repo ?? ""} onChange={(e) => selectRepo(e.target.value)}>
        <option disabled value="">Choose a repository</option>
        {alternatives.map((name) => <option key={name}>{name}</option>)}
      </select>}
      {!snapshot && repo && <><strong>{repo}</strong><button className="link-btn" onClick={() => selectRepo()}>Use default repository</button></>}
      {active.length > 0 && <div className="review-active-filters">
        <IconButton label="Clear filters" title="Clear filters" onClick={() => applyFilters(EMPTY_FILTERS)}>
          <Icon name="clearFilters" size={16} />
        </IconButton>
        {active.map((label) => <span key={label}>{label}</span>)}
      </div>}
    </div>}
    {error && <Banner tone="warn" role="alert">
      <Icon name="alert" size={15} /><span>{displayReason(error)}</span>
      <Button size="sm" onClick={refresh}>Try again</Button>
    </Banner>}
    {focusNotice && <Banner tone="warn" className="review-focus-notice" role="status">
      <Icon name="alert" size={15} /><span>{focusNotice}</span>
      <IconButton label="Dismiss notice" title="Dismiss notice" onClick={() => { setFocusNotice(""); search.current?.focus(); }}>
        <Icon name="x" size={15} />
      </IconButton>
    </Banner>}
    {showWarning && snapshot && <Banner id={warningId} tone="warn" role="status">
      <Icon name="alert" size={15} /><div><strong>Partial sync</strong>{snapshot.warnings.map((w) => <div key={w}>{w}</div>)}</div>
      <IconButton className="review-dismiss-warning" label="Hide sync details" title="Hide sync details"
        onClick={() => { setDismissedWarning(warningKey); warningToggle.current?.focus(); }}>
        <Icon name="x" size={15} />
      </IconButton>
    </Banner>}
    {!snapshot && loading && <div className="review-loading" role="status"><Spinner /> Loading pull requests…</div>}
    {tabActive && snapshot && (visible.length ? <ReviewResults view={view} anchorNumber={viewAnchor} cards={visible} grouping={grouping} filters={filters} viewer={snapshot.viewer} selectedNumber={selected?.number} onOpen={openDetails} onReview={openReview} work={work}
        {...(watcherTarget && { onSubscribe: subscribe, subscriptions, onFollow: follow, followed, followPending })} /> :
      <EmptyState icon={q || active.length ? "search" : "pr"}
        title={q || active.length ? "No matching pull requests" : snapshot.warnings.length ? "No pull requests in the available data" : "No open pull requests"}
        actions={q || active.length ? <Button onClick={reset}>Reset search and filters</Button> : undefined}>
        {q || active.length ? "Try another title, number, or filter." : undefined}
      </EmptyState>)}
    </section>} detail={tabActive && card && snapshot && <ReviewDetail
      cwd={cwd} repo={snapshot.repo} repositoryId={snapshot.repositoryId} viewer={snapshot.viewer} card={card} reviewIntent={selected?.reviewIntent} viewOnly={viewOnly}
      inline onCancelBoardLaunch={() => { restoreReviewFocus.current = true; setSelected(null); }}
      reviewModels={reviewModels} onOpenSession={openPanelSession(card)}
      onOpenInReviews={onOpenInReviews && (() => onOpenInReviews({ repo: snapshot.repo, repositoryId: snapshot.repositoryId, viewer: snapshot.viewer, number: card.number }))}
      projectFlows={flows} flow={panelFlow(card)} sessionMarks={sessionMarks}
      savedAttempt={savedForCard(card)} onOpenReviewSession={onOpenReviewSession}
      load={loadDetail} rulesCommand={rulesCommand} runCommand={runCommand} onRunSnapshot={pulls.noteRunSnapshot} onDiscussionLoaded={pulls.noteDiscussion} onRefreshBoard={refresh} onAccessLost={accessLost} onOpenFlow={onOpenFlow} onClose={() => setSelected(null)} />} />
    {tabActive && watcherTarget && subscriptionNumber !== null && <PrSubscriptionDialog key={subscriptionNumber}
      cwd={cwd} target={watcherTarget} command={rulesCommand} number={subscriptionNumber}
      owned={snapshot?.cards.some(item => item.number === subscriptionNumber && item.state === "open" &&
        item.author.toLowerCase() === watcherTarget.viewer.toLowerCase()) ?? false}
      models={reviewModels} currentModel={currentRepairModel}
      watching={watcher.watching} onAccessLost={accessLost}
      onSaved={numbers => {
        setSubscriptions(new Set(numbers));
        setFollowed(old => new Set([...old].filter(number => numbers.includes(number))));
      }} onClose={() => setSubscriptionNumber(null)} />}
    {tabActive && filtering && <ReviewFilters cards={snapshot?.cards ?? []} filters={filters} onClose={() => setFiltering(false)}
      onApply={(next) => { applyFilters(next); setFiltering(false); }} />}

  </div>;
}

function needsReviewRevalidation(card: ReviewCard, review: ReviewSummary, current: ReviewCard): boolean {
  if (review.archived || review.state === "closed") return false;
  if (!sameRange(card, current)) return true;
  const badge = card.localReview;
  if (review.runId && badge?.runId !== review.runId) return true;
  switch (review.state) {
    case "running":
    case "queued":
    case "needs_answer": return !badge?.active;
    case "interrupted":
    case "time_expired": return badge?.runState !== review.state;
    case "ready":
    case "published": return review.freshness.kind === "behind" ? !badge?.outdated : !badge?.ready;
    case "stopped": return !badge?.runState || badge.active;
  }
}
