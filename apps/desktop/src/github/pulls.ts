import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mentionsViewer } from "../../../../src/review/board-addressed-replies";
import type { DeskRevision, DeskRunKey, DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import { localBadge, type BadgeCard, type LocalBadge } from "../../../../src/review/board-badges";
import { errMessage } from "../lib/format";
import type { fetchReviewBoard, fetchReviewDetail, fetchReviewRepositories } from "../platform/review";
import type { subscribeSessionReview } from "../platform/reviewRuns";
import type { reviewWatcher, ReviewWatcherAction, ReviewWatcherKey, ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { LocalGitHubRead } from "../platform/githubAccounts";
import { EMPTY_FILTERS, needsViewerAttention, stateQuery, type Filters, type ReviewPeriod } from "../review/model";
import { sessionBadge } from "../review/prWork";
import type { ReviewDetailSnapshot } from "../review/ReviewDetailTypes";
import { readReplies, subscribeReviewReads } from "../review/reviewReadState";
import type { ReviewBoardSnapshot, ReviewBoardState, ReviewCard } from "../review/types";
import { sameRange, type RunObserver } from "../review/useReviewRuns";
import { useKeyedState } from "./keyedState";

export type ReviewTabIndicator = "attention" | "watching" | null;

/** One read of the board's scope, as `RepositoryBoard` held it (ReviewBoard.tsx at 925cff9fa). */
export interface PullsReadState {
  scope: string;
  snapshot: ReviewBoardSnapshot | null;
  error: string;
  loading: boolean;
  /** The snapshot is a cached fallback from an earlier visit to this scope, not the result of the latest request. */
  stale?: boolean;
}

export function badgesEqual(a: LocalBadge | undefined, b: LocalBadge | undefined) {
  return !!a?.active === !!b?.active && !!a?.ready === !!b?.ready && a?.progress?.wave === b?.progress?.wave
    && a?.sessionId === b?.sessionId && a?.runId === b?.runId && a?.source === b?.source
    && a?.published?.verdict === b?.published?.verdict && !!a?.published === !!b?.published
    && a?.awaitingAnswer === b?.awaitingAnswer && a?.publicationPending === b?.publicationPending
    && a?.runState === b?.runState && a?.outdated?.headSha === b?.outdated?.headSha && a?.outdated?.state === b?.outdated?.state && a?.outdated?.round === b?.outdated?.round && a?.progress?.completed === b?.progress?.completed
    && a?.progress?.finished === b?.progress?.finished && a?.progress?.planned === b?.progress?.planned;
}

export function unreadIds(board: ReviewBoardSnapshot, card: ReviewCard) {
  if (!card.addressedReplyIds?.length) return card.addressedReplyIds ?? [];
  const readIds = readReplies(board.viewer, board.repositoryId, card.number, card.addressedReplyIds);
  return card.addressedReplyIds.filter(id => !readIds.has(id));
}
const unreadCount = (board: ReviewBoardSnapshot, card: ReviewCard) => unreadIds(board, card).length;
const attentionNumbers = (board: ReviewBoardSnapshot) =>
  new Set(board.cards.filter(card => needsViewerAttention(card, board.viewer, unreadCount(board, card))).map(card => card.number));
/** A load of this scope holds every open PR, so it replaces the carried attention set. */
const holdsAllOpen = (state: string, period?: number) => !period && (state === "open" || state === "all");
export const DEFAULT_SCOPE = `${stateQuery(EMPTY_FILTERS.state)}/`;
interface BoardScope { state: ReviewBoardState; period?: ReviewPeriod | undefined }
const DEFAULT_BOARD_SCOPE: BoardScope = { state: stateQuery(EMPTY_FILTERS.state) };
type PendingBadges = Map<number, Pick<ReviewCard, "baseSha" | "headSha" | "localReview">>;

/** The Pull requests board's UI, attached to the store while the board is mounted. */
export interface PullsBoardView {
  /**
   * A load settled with `snapshot`, called synchronously in the load's callback as the board did it. On an identity
   * change the view first clears its private view; it then takes the saved filters and grouping of a new filter key,
   * keeps the selection only while its PR is listed and forgets a dismissed warning when there is none. Returns the
   * filters it leaves in place when it set any: they decide whether a load of every open PR (the seed) follows.
   */
  loaded(snapshot: ReviewBoardSnapshot, identityChanged: boolean): Filters | undefined;
  /** Access was lost: the view clears its private view and forgets its filter key. */
  accessLost(): void;
}

export interface PullsStoreOptions {
  cwd: string;
  /** The board's login (`viewers.board`); a read for another account is refused by `load`. */
  expectedViewer?: string | undefined;
  /** Reading through this computer: part of the key, as the board's remount key was. */
  localGitHub?: LocalGitHubRead | undefined;
  load: typeof fetchReviewBoard;
  /** Reading through this computer: no session review badges and no watcher target. */
  viewOnly: boolean;
  /** Where the board is mounted today; a disabled store reads nothing and holds nothing. */
  enabled: boolean;
  subscribeSessionReview: typeof subscribeSessionReview;
}

/**
 * The pull request read machine moved out of `RepositoryBoard` (ReviewBoard.tsx:152–377, 483–513 at 925cff9fa).
 * Everything is keyed by the account and repository: a key change resets it all and reads again, as the board's
 * remount did. The board's UI state stays in the board, which attaches a view and hands over its scope.
 */
export function usePullsStore({ cwd, expectedViewer, localGitHub, load, viewOnly, enabled, subscribeSessionReview }: PullsStoreOptions) {
  const accountKey = JSON.stringify([enabled, cwd, expectedViewer?.toLowerCase() ?? null, localGitHub ?? null]);
  const [repo, setRepo] = useKeyedState<string | undefined>(accountKey, () => undefined);
  const storeKey = JSON.stringify([accountKey, repo ?? null]);
  const [boardScope, setBoardScope] = useKeyedState<BoardScope>(storeKey, () => DEFAULT_BOARD_SCOPE);
  // Attention entries that outlive one snapshot; the set the tab shows is derived below from this and the shown snapshot.
  const [carriedAttention, setCarriedAttention] = useKeyedState<ReadonlySet<number>>(storeKey, () => new Set());
  const [attempt, setAttempt] = useKeyedState(storeKey, () => 0);
  const [seedFor, setSeedFor] = useKeyedState<{ identity: string } | null>(storeKey, () => null);
  const [read, setRead] = useKeyedState<PullsReadState>(storeKey, () => ({ scope: DEFAULT_SCOPE, snapshot: null, error: "", loading: true }));
  const refresh = useCallback(() => setAttempt(n => n + 1), [setAttempt]);
  const snapshots = useRef(new Map<string, ReviewBoardSnapshot>());
  const identity = useRef("");
  const sequence = useRef(0);
  // The identity whose carried set was last replaced from a load that holds every open PR (open or all, no period).
  const seeded = useRef("");
  // A delayed GitHub refresh can carry older local run badges than a just-finished launch.
  const pendingBadges = useRef<PendingBadges | null>(null);
  const view = useRef<PullsBoardView | null>(null);
  const { state, period } = boardScope;
  const scope = `${state}/${period ?? ""}`;
  const latest = useRef(read);
  latest.current = read;
  const live = useRef(storeKey);

  // A new key starts from nothing, as the board's remount did. Runs before this key's first load; an answer still in
  // flight for the previous key is dropped from here on, not only once the previous key's effects are cleaned up.
  useLayoutEffect(() => {
    live.current = storeKey;
    sequence.current++;
    snapshots.current.clear();
    identity.current = "";
    seeded.current = "";
    pendingBadges.current = null;
  }, [storeKey]);

  useEffect(() => {
    if (read.snapshot) snapshots.current.set(read.scope, read.snapshot);
  }, [read]);

  const updateRunSummary = useCallback<RunObserver>((key, revision, runs) => {
    if (runs.review && (runs.review.unavailable || !sameRange(runs.review, revision))) return;
    const currentBoard = latest.current.snapshot;
    if (!currentBoard || key.repositoryId !== currentBoard.repositoryId || key.viewer !== currentBoard.viewer) return;
    // Legacy desk-run reads have only the worker history. They cannot clear a durable session round.
    const previous = currentBoard.cards.find(c => c.number === key.number && sameRange(c, revision))?.localReview;
    const workerOnly = !runs.review && !runs.startedRunId;
    if (workerOnly && sessionBadge(previous)) return;
    const localReview = runs.review ? runs.review.localReview : localBadge(runs.runs, revision);
    if (identity.current === JSON.stringify([key.repositoryId, key.viewer])) {
      const pending = pendingBadges.current?.get(key.number);
      if (!workerOnly || !pending || !sameRange(pending, revision) || !sessionBadge(pending.localReview)) {
        pendingBadges.current?.set(key.number, { ...revision, localReview });
      }
    }
    setRead(old => {
      const board = old.snapshot;
      if (!board || key.repositoryId !== board.repositoryId || key.viewer !== board.viewer) return old;
      const card = board.cards.find(c => c.number === key.number);
      if (!card || !sameRange(card, revision)) return old;
      if (workerOnly && sessionBadge(card.localReview)) return old;
      if (badgesEqual(card.localReview, localReview)) return old;
      const updated = { ...card, localReview };
      return { ...old, snapshot: { ...board, cards: board.cards.map(c => c === card ? updated : c) } };
    });
  }, [setRead]);

  useEffect(() => viewOnly || !enabled ? undefined : subscribeSessionReview((project, key, snapshot) => {
    if (project !== cwd) return;
    if (snapshot.review) {
      updateRunSummary(key, snapshot.review, snapshot);
      return;
    }
    const started = snapshot.runs.find(run => run.id === snapshot.startedRunId);
    if (started) updateRunSummary(key, started, snapshot);
  }), [cwd, updateRunSummary, viewOnly, enabled, subscribeSessionReview]);

  const noteDiscussion = useCallback((detail: ReviewDetailSnapshot) => {
    const ids = new Set<string>();
    for (const message of [...detail.comments, ...detail.reviews]) {
      if (!message.own && mentionsViewer(message.body, detail.viewer)) ids.add(message.id);
    }
    for (const thread of detail.threads) {
      const ownThread = thread.messages[0]?.own;
      for (const message of thread.messages) {
        if (!message.own && (ownThread || mentionsViewer(message.body, detail.viewer))) ids.add(message.id);
      }
    }
    setRead(old => {
      const board = old.snapshot;
      if (!board || board.viewer !== detail.viewer || board.repositoryId !== detail.repositoryId) return old;
      const card = board.cards.find(c => c.number === detail.number);
      if (!card || card.headSha !== detail.headSha) return old;
      const addressedReplyIds = [...new Set([...(detail.warnings.length ? card.addressedReplyIds ?? [] : []), ...ids])];
      if (JSON.stringify(card.addressedReplyIds ?? []) === JSON.stringify(addressedReplyIds)) return old;
      return { ...old, snapshot: { ...board, cards: board.cards.map(c => c === card ? { ...c, addressedReplyIds } : c) } };
    });
  }, [setRead]);

  const accessLost = useCallback((message: string) => {
    // A refusal seen under an earlier key concerns data that is already gone.
    if (live.current !== storeKey) return;
    // A list request started before a denied detail request cannot restore its private snapshot.
    sequence.current++;
    identity.current = "";
    seeded.current = "";
    snapshots.current.clear();
    setCarriedAttention(new Set());
    setSeedFor(null);
    pendingBadges.current = null;
    view.current?.accessLost();
    setRead((old) => ({ ...old, error: message, snapshot: null, loading: false }));
  }, [storeKey, setCarriedAttention, setSeedFor, setRead]);

  useEffect(() => {
    if (!enabled) return;
    const request = ++sequence.current;
    const badges: PendingBadges = new Map();
    pendingBadges.current = badges;
    setRead(old => scope === old.scope && old.snapshot
      ? { ...old, loading: true }
      : { scope, snapshot: null, error: "", loading: true });
    const controller = new AbortController();
    const updatedSince = period && new Date(Date.now() - period * 86_400_000).toISOString();
    void load(cwd, state, repo, controller.signal, expectedViewer, updatedSince).then((snapshot) => {
      if (request !== sequence.current) return;
      const nextIdentity = JSON.stringify([snapshot.repositoryId, snapshot.viewer]);
      const identityChanged = !!identity.current && identity.current !== nextIdentity;
      if (identityChanged) {
        snapshots.current.clear();
      } else if (badges.size) {
        snapshot = { ...snapshot, cards: snapshot.cards.map(card => {
          const update = badges.get(card.number);
          return update && sameRange(card, update) ? { ...card, localReview: update.localReview } : card;
        }) };
      }
      // A card-only refresh has no discussion bodies. Carry known replies for unchanged PRs.
      const previous = latest.current.snapshot;
      if (previous?.repositoryId === snapshot.repositoryId && previous.viewer === snapshot.viewer) {
        const replies = new Map(previous.cards.filter(c => c.addressedReplyIds?.length).map(c => [c.number, c]));
        if (replies.size) {
          snapshot = { ...snapshot, cards: snapshot.cards.map(c => {
            const prior = replies.get(c.number);
            return !c.addressedReplyIds && prior?.addressedReplyIds && sameRange(prior, c) && prior.updatedAt === c.updatedAt
              ? { ...c, addressedReplyIds: prior.addressedReplyIds } : c;
          }) };
        }
      }
      const loaded = snapshot;
      // The filters this load leaves in place: they decide whether a load of every open PR follows. Without a board the
      // default scope stays, which holds every open PR.
      const nextFilters = view.current ? view.current.loaded(loaded, identityChanged) : identityChanged ? EMPTY_FILTERS : undefined;
      // Closed/merged-only and period views can retire known requests, but cannot replace the open snapshot:
      // a new identity seen there starts from nothing and gets one open load that only seeds the set.
      if (holdsAllOpen(state, period)) {
        seeded.current = nextIdentity;
        setCarriedAttention(attentionNumbers(loaded));
        setSeedFor(null);
      } else {
        if (identity.current !== nextIdentity) {
          setCarriedAttention(new Set());
          seeded.current = "";
        }
        // Filters reset to an open scope start that load now; a seed would repeat it.
        if (nextFilters && holdsAllOpen(stateQuery(nextFilters.state), nextFilters.updatedWithin)) setSeedFor(null);
        else if (seeded.current !== nextIdentity) setSeedFor(old => old?.identity === nextIdentity ? old : { identity: nextIdentity });
      }
      pendingBadges.current = null;
      identity.current = nextIdentity;
      setRead({ scope, snapshot: loaded, error: "", loading: false });
    }).catch((cause: unknown) => {
      if (request !== sequence.current) return;
      pendingBadges.current = null;
      const message = errMessage(cause);
      if (/^unavailable:/i.test(message)) {
        setRead((old) => {
          const kept = old.scope === scope ? old.snapshot : null;
          return { scope, snapshot: kept ?? snapshots.current.get(scope) ?? null, stale: kept ? old.stale : true, error: message, loading: false };
        });
      } else {
        accessLost(message);
      }
    });
    return () => { sequence.current++; controller.abort(); };
  }, [enabled, storeKey, cwd, expectedViewer, state, period, scope, repo, attempt, load, accessLost, setRead, setCarriedAttention, setSeedFor]);

  useEffect(() => {
    if (!seedFor) return;
    let current = true;
    const controller = new AbortController();
    void load(cwd, "open", repo, controller.signal, expectedViewer).then((seed) => {
      if (!current || live.current !== storeKey) return;
      // An answer for the current, unseeded identity holds all its open PRs, whichever identity asked for it.
      const seedIdentity = JSON.stringify([seed.repositoryId, seed.viewer]);
      if (identity.current === seedIdentity && seeded.current !== seedIdentity) {
        seeded.current = seedIdentity;
        setCarriedAttention(attentionNumbers(seed));
      }
      // Set only while a seed is in flight: an unseeded identity's next load must be able to ask again.
      setSeedFor(old => old === seedFor ? null : old);
    }).catch(() => {
      // The next successful load of an unseeded identity asks again; no retry from here.
      if (current) setSeedFor(old => old === seedFor ? null : old);
    });
    return () => { current = false; controller.abort(); };
  }, [storeKey, seedFor, cwd, repo, expectedViewer, load, setCarriedAttention, setSeedFor]);

  const snapshot = read.scope === scope ? read.snapshot : null;
  const [receiptVersion, setReceiptVersion] = useState(0);
  const viewer = snapshot?.viewer;
  const repositoryId = snapshot?.repositoryId;
  useEffect(() => {
    if (viewer && repositoryId) return subscribeReviewReads(viewer, repositoryId, undefined, () => setReceiptVersion(n => n + 1));
  }, [viewer, repositoryId]);
  // Receipts and discussion notes change after the load that seeded the carried set, so the shown snapshot is judged here.
  const attention = useMemo(() => {
    const next = new Set(carriedAttention);
    if (snapshot) {
      for (const c of snapshot.cards) {
        if (needsViewerAttention(c, snapshot.viewer, unreadCount(snapshot, c))) next.add(c.number);
        else next.delete(c.number);
      }
    }
    return next;
  }, [carriedAttention, snapshot, receiptVersion]);
  // Removals seen in the shown snapshot must survive a scope switch to a view that does not replace the set.
  // A cached fallback may predate what later loads observed, so it never writes back.
  const stale = !!read.stale;
  useEffect(() => {
    if (snapshot && !stale && (attention.size !== carriedAttention.size || [...attention].some(n => !carriedAttention.has(n)))) setCarriedAttention(attention);
  }, [snapshot, stale, attention, carriedAttention, setCarriedAttention]);

  const watcherRepo = snapshot?.repo;
  const watcherRepoId = snapshot?.repositoryId;
  const watcherViewer = snapshot?.viewer;
  const target = useMemo<ReviewWatcherKey | null>(() => !viewOnly && watcherRepo && watcherRepoId && watcherViewer
    ? { repo: watcherRepo, repositoryId: watcherRepoId, viewer: watcherViewer } : null, [viewOnly, watcherRepo, watcherRepoId, watcherViewer]);

  const selectRepo = useCallback((next?: string) => setRepo(next), [setRepo]);
  const setScope = useCallback((state: ReviewBoardState, period?: ReviewPeriod) =>
    setBoardScope(old => old.state === state && old.period === period ? old : { state, period }), [setBoardScope]);
  const attachView = useCallback((next: PullsBoardView) => {
    view.current = next;
    // A board attached to a store that already holds a snapshot takes the loaded step once.
    const shown = latest.current.snapshot;
    if (shown) next.loaded(shown, false);
    return () => { if (view.current === next) view.current = null; };
  }, []);
  /** The board's 6-second badge poll: badges newer than a GitHub refresh in flight survive it. */
  const mergeBadges = useCallback((shown: ReviewBoardSnapshot, cards: readonly BadgeCard[]) => {
    const latestBadges = new Map(cards.map(card => [card.number, card]));
    if (identity.current === JSON.stringify([shown.repositoryId, shown.viewer])) {
      for (const badge of cards) pendingBadges.current?.set(badge.number, badge);
    }
    setRead(old => {
      if (old.snapshot !== shown || !old.snapshot) return old;
      let changed = false;
      const cards = old.snapshot.cards.map(card => {
        const badge = latestBadges.get(card.number);
        if (!badge || !sameRange(card, badge) || badgesEqual(card.localReview, badge.localReview)) return card;
        changed = true;
        return { ...card, localReview: badge.localReview };
      });
      return changed ? { ...old, snapshot: { ...old.snapshot, cards } } : old;
    });
  }, [setRead]);
  const identityIs = useCallback((repositoryId: string | undefined, viewer: string | undefined) =>
    identity.current === JSON.stringify([repositoryId, viewer]), []);

  return {
    key: storeKey, read, scope, snapshot, stale, attention, receiptVersion, target, repo, selectRepo, setScope, attachView,
    refresh, noteDiscussion, noteRunSnapshot: updateRunSummary, accessLost, mergeBadges, identityIs, enabled,
  };
}

/** What the dialog of `ReviewWatcher` does around one of its actions (enable, pause, resume). */
export interface WatcherActionObserver {
  started(): void;
  succeeded(): void;
  failed(message: string): void;
  settled(): void;
}

/** A status read that changes nothing keeps the held status, so it commits no render of the window. */
const sameWatcherStatus = (a: ReviewWatcherSnapshot, b: ReviewWatcherSnapshot) => JSON.stringify(a) === JSON.stringify(b);

/** How often the layer reads the watcher's state: the host polls GitHub, Desktop only reads what it did. */
export const WATCHER_READ_MS = 60_000;
export const WATCHER_DIALOG_READ_MS = 15_000;

export interface WatcherStoreOptions {
  cwd: string;
  target: ReviewWatcherKey | null;
  command: typeof reviewWatcher;
  enabled: boolean;
  /** A status read found a new successful host poll. */
  onPoll: () => void;
  /** A status read or an action was refused with `access:`. */
  onAccessLost: (reason: string) => void;
}

/**
 * The watcher state read moved out of `ReviewWatcher` (ReviewWatcher.tsx:33–84, 94–97 at 925cff9fa), keyed by the
 * target as its remount was. The dialog's actions go through the same request, so a status read never overtakes one.
 */
export function useWatcherStore({ cwd, target, command, enabled, onPoll, onAccessLost }: WatcherStoreOptions) {
  const key = JSON.stringify([enabled, cwd, target]);
  const [status, setStatus] = useKeyedState<ReviewWatcherSnapshot | null>(key, () => null);
  const [error, setError] = useKeyedState(key, () => "");
  const [dialogOpen, setDialogOpen] = useState(false);
  const pending = useRef<ReviewWatcherAction["kind"] | null>(null);
  const sequence = useRef(0);
  const previousPoll = useRef<string | null | undefined>(undefined);
  // The observer of the action in flight, so a result applied from elsewhere can settle it.
  const acting = useRef<WatcherActionObserver | null>(null);
  const callbacks = useRef({ onPoll, onAccessLost });
  callbacks.current = { onPoll, onAccessLost };

  // A new target starts as the remounted `ReviewWatcher` did: no previous poll, and nothing in flight counts.
  useLayoutEffect(() => {
    previousPoll.current = undefined;
    sequence.current++;
    pending.current = null;
    acting.current = null;
  }, [key]);

  const accept = useCallback((result: ReviewWatcherSnapshot) => {
    const last = previousPoll.current;
    previousPoll.current = result.lastSuccessAt;
    if (target && result.state === "enabled" && result.installed && result.lastSuccessAt && last !== undefined && last !== result.lastSuccessAt) {
      callbacks.current.onPoll();
    }
    setStatus(old => old && sameWatcherStatus(old, result) ? old : result);
    setError("");
  }, [target, setStatus, setError]);

  const request = useCallback(async (action: ReviewWatcherAction, observer?: WatcherActionObserver) => {
    if (!enabled) return;
    const mutation = action.kind !== "status";
    if (pending.current && (!mutation || pending.current !== "status")) return;
    const id = ++sequence.current;
    pending.current = action.kind;
    if (mutation) {
      acting.current = observer ?? null;
      observer?.started();
    }
    try {
      const result = await command(cwd, target, action);
      if (sequence.current !== id) return;
      accept(result);
      if (mutation) observer?.succeeded();
    } catch (cause) {
      if (sequence.current !== id) return;
      const message = errMessage(cause);
      if (/^access:/i.test(message)) {
        setStatus(null);
        setError(message);
        callbacks.current.onAccessLost(message);
      } else if (mutation) observer?.failed(message);
      else { setError(message); setStatus(null); }
    } finally {
      if (sequence.current === id) {
        pending.current = null;
        if (mutation) acting.current = null;
        observer?.settled();
      }
    }
  }, [enabled, command, cwd, target, accept, setStatus, setError]);

  /**
   * An action's result from elsewhere: reads in flight are dropped, and a new successful poll still counts. An action in
   * flight is dropped too, and settled here, so its dialog does not stay busy.
   */
  const applyResult = useCallback((result: ReviewWatcherSnapshot) => {
    const dropped = acting.current;
    sequence.current++;
    pending.current = null;
    acting.current = null;
    accept(result);
    dropped?.settled();
  }, [accept]);
  const reload = useCallback(() => { void request({ kind: "status" }); }, [request]);

  useEffect(() => {
    if (!enabled) return;
    void request({ kind: "status" });
    return () => { sequence.current++; pending.current = null; };
  }, [enabled, request]);

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => { if (!document.hidden) void request({ kind: "status" }); };
    const timer = window.setInterval(refresh, dialogOpen ? WATCHER_DIALOG_READ_MS : WATCHER_READ_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, dialogOpen, request]);

  const watching = !!status && status.state === "enabled" && status.installed;
  return { status, error, watching, request, reload, applyResult, setDialogOpen };
}

/** The board's side of the layer's pull requests (not in spec §7.3: what `ReviewBoard` needs beyond the snapshot). */
export interface PullsBoardHandle {
  /** The board remounts on it: today's `ProjectBoard` key (cwd, account) and `RepositoryBoard` key (repository). */
  key: string;
  /** The raw read; the board derives what it shows against its own scope, as it did. */
  read: PullsReadState;
  stale: boolean;
  repo: string | undefined;
  selectRepo(repo?: string): void;
  /** The board's state filter and period; a scope change reads again. */
  setScope(state: ReviewBoardState, period?: ReviewPeriod): void;
  /** Attaches the board's view; returns the detach. */
  attachView(view: PullsBoardView): () => void;
  /** PRs needing the viewer, carried across scopes. */
  attention: ReadonlySet<number>;
  /** Bumped when a read receipt of the shown repository changes. */
  receiptVersion: number;
  /** The watcher's and the subscriptions' target: the snapshot's repository and account, null when read-only. */
  target: ReviewWatcherKey | null;
  /** The tab indicator while the board is mounted (`pullsIndicator` is it gated by where the board is mounted). */
  indicator: ReviewTabIndicator;
  /** Extra: the store reads pull requests (where the board is mounted today); disabled, it reads and holds nothing. */
  enabled: boolean;
  /** Extra: reading through this computer: no PR watcher, no session review badges, no local reviews on the board. */
  viewOnly: boolean;
  /** Extra: the PR detail read, through this computer's account when the window reads through it. */
  loadDetail: typeof fetchReviewDetail;
  /** Extra: the repositories the board offers when its default one cannot be read. */
  listRepositories: typeof fetchReviewRepositories;
  accessLost(message: string): void;
  mergeBadges(shown: ReviewBoardSnapshot, cards: readonly BadgeCard[]): void;
  identityIs(repositoryId: string | undefined, viewer: string | undefined): boolean;
}

/** `GitHubWorkspace.pulls` (spec §7.3), with the board's handle as `board`. */
export interface GitHubPulls {
  snapshot: ReviewBoardSnapshot | null;
  loading: boolean;
  error: string | null;
  refresh(): void;
  /** From `ReviewDetail.onDiscussionLoaded`: which replies are addressed to the viewer. */
  noteDiscussion(detail: ReviewDetailSnapshot): void;
  /** From `ReviewDetail.onRunSnapshot` (a `RunObserver`). */
  noteRunSnapshot(key: DeskRunKey, revision: DeskRevision, snapshot: DeskRunSnapshot): void;
  board: PullsBoardHandle;
}

/** `GitHubWorkspace.watcher` (spec §7.3), with extras for `ReviewWatcher` and App. */
export interface GitHubWatcher {
  status: ReviewWatcherSnapshot | null;
  reload(): void;
  setDialogOpen(open: boolean): void;
  applyResult(status: ReviewWatcherSnapshot): void;
  /** Extra: the last status read's error (the snapshot is kept unless it was `access:`). */
  error: string | null;
  /** Extra: the watcher runs and its system timer is loaded, for the current target. */
  watching: boolean;
  /** Extra: background polls seen so far; the Reviews tab re-reads its list on each. */
  polls: number;
  /**
   * Extra: the dialog's actions, through the same request as the status reads. The observer is required: an action that
   * fails without `access:` is reported only to it.
   */
  request(action: ReviewWatcherAction, observer: WatcherActionObserver): Promise<void>;
}

export interface PullRequestsLayer {
  pulls: GitHubPulls;
  watcher: GitHubWatcher;
  pullsIndicator: ReviewTabIndicator | null;
}

export interface PullRequestsLayerOptions extends Omit<PullsStoreOptions, "subscribeSessionReview"> {
  /** Handed to the board as they are: the detail and repository reads that go with `load`. */
  loadDetail: typeof fetchReviewDetail;
  listRepositories: typeof fetchReviewRepositories;
  watcherCommand: typeof reviewWatcher;
  subscribeSessionReview: typeof subscribeSessionReview;
  /** A background watcher poll completed (the standalone board's `onWatcherPoll`). */
  onWatcherPoll?: (() => void) | undefined;
}

/** The pull request store, the watcher state read and the tab indicator, composed (`ReviewBoard.tsx:538–540`). */
export function usePullRequestsLayer({ watcherCommand, onWatcherPoll, loadDetail, listRepositories, ...options }: PullRequestsLayerOptions): PullRequestsLayer {
  const store = usePullsStore(options);
  const [polls, setPolls] = useState(0);
  const pollListener = useRef(onWatcherPoll);
  pollListener.current = onWatcherPoll;
  const { refresh, accessLost } = store;
  const watcherPolled = useCallback(() => {
    refresh();
    setPolls(n => n + 1);
    pollListener.current?.();
  }, [refresh]);
  const watcher = useWatcherStore({
    cwd: options.cwd, target: store.target, command: watcherCommand, enabled: options.enabled && !options.viewOnly,
    onPoll: watcherPolled, onAccessLost: accessLost,
  });
  const { enabled, viewOnly } = options;
  const { key, read, scope, stale, repo, selectRepo, setScope, attachView, attention, receiptVersion, target, mergeBadges, identityIs,
    snapshot, noteDiscussion, noteRunSnapshot } = store;
  const indicator: ReviewTabIndicator = attention.size ? "attention" : watcher.watching && target ? "watching" : null;
  const loading = enabled && (read.scope !== scope || read.loading);
  const error = (read.scope === scope ? read.error : "") || null;
  const board = useMemo<PullsBoardHandle>(() => ({
    key, read, stale, repo, selectRepo, setScope, attachView, attention, receiptVersion, target, indicator, enabled, viewOnly, loadDetail,
    listRepositories, accessLost, mergeBadges, identityIs,
  }), [key, read, stale, repo, selectRepo, setScope, attachView, attention, receiptVersion, target, indicator, enabled, viewOnly, loadDetail,
    listRepositories, accessLost, mergeBadges, identityIs]);
  const pulls = useMemo<GitHubPulls>(() => ({ snapshot, loading, error, refresh, noteDiscussion, noteRunSnapshot, board }),
    [snapshot, loading, error, refresh, noteDiscussion, noteRunSnapshot, board]);
  const { status, reload, setDialogOpen, applyResult, watching, request } = watcher;
  const readError = watcher.error || null;
  const watcherValue = useMemo<GitHubWatcher>(() => ({ status, reload, setDialogOpen, applyResult, error: readError, watching, polls, request }),
    [status, reload, setDialogOpen, applyResult, readError, watching, polls, request]);
  const pullsIndicator = enabled ? indicator : null;
  return useMemo(() => ({ pulls, watcher: watcherValue, pullsIndicator }), [pulls, watcherValue, pullsIndicator]);
}
