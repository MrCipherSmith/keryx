import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { issueCollectionKey, useIssueCollection, type IssueCollectionParams, type IssuesSnapshot } from "../issues/useIssueCollection";
import { useKeyedState } from "./keyedState";

/** The board's side of the layer's issues (not in spec §7.3: what `IssuesBoard` needs beyond the snapshot). */
export interface IssuesBoardHandle {
  /** The key of the collection the layer holds (`issueCollectionKey`), or null before a board handed one over. */
  key: string | null;
  /** The collection as the board shows it: only what was read since it was last shown, as when the board remounted. */
  snapshot: IssuesSnapshot | null;
  loading: boolean;
  error: string;
  /**
   * The board is shown with `params`. The collection the layer holds is read again from page one while its snapshot is
   * kept for the layer (`issues.snapshot`); another collection replaces it.
   */
  show(params: IssueCollectionParams): void;
  /** What the shown board reads changed (source, Project, filters): the layer reads that collection instead. */
  take(params: IssueCollectionParams): void;
  /** The shown board's handler for a refused read (it leaves for a notice); returns the detach. */
  setDenied(denied: (reason: string) => void): () => void;
  load(append?: boolean): Promise<void>;
  /** Access was lost: the collection and the kept snapshot are dropped. */
  invalidate(message: string): void;
  setSnapshot: Dispatch<SetStateAction<IssuesSnapshot | null>>;
}

/** `GitHubWorkspace.issues` (spec §7.3), with the board's handle as `board`. */
export interface GitHubIssues {
  /** The last snapshot read, kept between visits until a newer read replaces it. */
  snapshot: IssuesSnapshot | null;
  loading: boolean;
  error: string | null;
  refresh(): void;
  loadMore(): void;
  board: IssuesBoardHandle;
}

/**
 * The project window's issue collection: the board hands over what it reads, and the layer keeps the snapshot between
 * visits. A change of `accountKey` (the board login, the project) drops the collection and its snapshot.
 */
export function useIssuesStore(accountKey: string): GitHubIssues {
  const [params, setParams] = useKeyedState<IssueCollectionParams | null>(accountKey, () => null);
  // The snapshot of an earlier visit while the board reads its collection again.
  const [kept, setKept] = useKeyedState<IssuesSnapshot | null>(accountKey, () => null);
  const deniedBy = useRef<((reason: string) => void) | null>(null);
  const invalidateHeld = useRef<(reason: string) => void>(() => {});
  // A refused read drops the collection, as the board's unmount did, then lets a shown board leave for its notice.
  const denied = useCallback((reason: string) => {
    invalidateHeld.current(reason);
    deniedBy.current?.(reason);
  }, []);
  const collection = useIssueCollection(params, denied);
  const { load, restart, setSnapshot } = collection;
  const invalidate = useCallback((message: string) => {
    setKept(null);
    collection.invalidate(message);
  }, [collection.invalidate, setKept]);
  invalidateHeld.current = invalidate;
  const held = useRef({ params, snapshot: collection.snapshot });
  held.current = { params, snapshot: collection.snapshot };

  const show = useCallback((next: IssueCollectionParams) => {
    const current = held.current;
    if (current.params && issueCollectionKey(current.params) === issueCollectionKey(next)) {
      const shown = current.snapshot;
      setKept(old => shown ?? old);
      restart();
    } else {
      setKept(null);
      setParams(next);
    }
  }, [restart, setKept, setParams]);
  const take = useCallback((next: IssueCollectionParams) => {
    const current = held.current.params;
    if (current && issueCollectionKey(current) === issueCollectionKey(next)) return;
    setKept(null);
    setParams(next);
  }, [setKept, setParams]);
  const setDenied = useCallback((next: (reason: string) => void) => {
    deniedBy.current = next;
    return () => { if (deniedBy.current === next) deniedBy.current = null; };
  }, []);
  const refresh = useCallback(() => void load(), [load]);
  const loadMore = useCallback(() => void load(true), [load]);

  return {
    snapshot: collection.snapshot ?? kept, loading: collection.busy, error: collection.error || null, refresh, loadMore,
    board: {
      key: collection.key, snapshot: collection.snapshot, loading: collection.busy, error: collection.error,
      show, take, setDenied, load, invalidate, setSnapshot,
    },
  };
}

export interface IssueCollection {
  snapshot: IssuesSnapshot | null;
  busy: boolean;
  error: string;
  load(append?: boolean): Promise<void>;
  invalidate(message: string): void;
  setSnapshot: Dispatch<SetStateAction<IssuesSnapshot | null>>;
}

/**
 * A shown board's collection read through the layer: handed over while the board is mounted, and read back only once
 * handed over and only for this very collection, so the board renders exactly as when it read the collection itself.
 * Null outside a layer.
 */
export function useLayerIssueCollection(board: IssuesBoardHandle | undefined, params: IssueCollectionParams,
  denied: (reason: string) => void): IssueCollection | null {
  const key = issueCollectionKey(params);
  const latest = useRef(params);
  latest.current = params;
  const setDenied = board?.setDenied;
  const show = board?.show;
  const take = board?.take;
  useLayoutEffect(() => setDenied?.(denied), [setDenied, denied]);
  const [handed, setHanded] = useState(false);
  useLayoutEffect(() => {
    if (!show || !take) return;
    if (handed) take(latest.current);
    else show(latest.current);
    setHanded(true);
    // `handed` only tells the first hand-over (a show) from later ones; its own change hands nothing over.
  }, [show, take, key]);
  if (!board) return null;
  const mine = handed && board.key === key;
  return {
    snapshot: mine ? board.snapshot : null, busy: mine ? board.loading : true, error: mine ? board.error : "",
    load: board.load, invalidate: board.invalidate, setSnapshot: board.setSnapshot,
  };
}
