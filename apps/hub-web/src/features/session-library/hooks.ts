import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type {
  ListSyncedSessionsResponse,
  SessionTombstone,
  SyncedSession,
} from "../../../../../src/hub/session-sync/contract";
import { useHub } from "../../app/hub-context";
import { isMissing, libraryKeys, listSessions, readArchivePage, readSession, type SessionRead } from "./api";

type ListPages = InfiniteData<ListSyncedSessionsResponse, string | undefined>;

/**
 * Every read of the library sends its request whatever the browser reports about the connection.
 * By default the query library holds a read back while the browser is offline: it then neither
 * loads nor fails, and the page has no error and no Retry to show. Sent, the request fails as a
 * connection error and reaches the states the page has for a failed read.
 *
 * Nothing reads the library again by itself when the connection returns, for two separate reasons.
 * This mode turns off the query library's own re-read on reconnection. And the library's keys
 * (`libraryKeys` in api.ts) do not start with `[scopeKey, projectId]`, so the project-wide re-read
 * that `useRemoteEvents` makes when its connection to the Hub comes back does not reach them. The
 * library reads again through Retry, the header Refresh, or a remount.
 */
const ATTEMPT_OFFLINE = { networkMode: "always" } as const;

/** The sessions the Hub lists for the caller in this project, page by page, in the Hub's order. */
export function useSyncedSessionList(projectId: string) {
  const { scopeKey } = useHub();
  return useInfiniteQuery({
    ...ATTEMPT_OFFLINE,
    queryKey: libraryKeys.list(scopeKey, projectId),
    queryFn: ({ pageParam, signal }) => listSessions(projectId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  });
}

/**
 * The listed sessions, each once, where first shown. The Hub pages by a keyset cursor and does not
 * repeat a row on a later page; the filter is there because the session id is the key of a row, and
 * a repeated id, should an answer ever carry one, would give the list two rows with one key.
 */
export function listedSessions(pages: readonly ListSyncedSessionsResponse[]): SyncedSession[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.sessions)
    .filter((session) => (seen.has(session.id) ? false : (seen.add(session.id), true)));
}

/**
 * One synced session as the Hub answers for it now.
 *
 * A 404 is the Hub's definite word that this reader has no such session: it was never shared with
 * them, or its owner made it private again, or it is gone. From then on the page holds nothing of
 * it: `data` is empty at once, the cache drops the session, its archive and its row of the list,
 * and no read is sent until the person asks through `retry`. A failure in transit or a 5xx says
 * nothing about access, so what is shown stays.
 */
export function useSyncedSession(projectId: string, sessionId: string) {
  const { scopeKey } = useHub();
  const cache = useLibraryCache(projectId);
  const [refused, setRefused] = useState<unknown>(null);
  const query = useQuery({
    ...ATTEMPT_OFFLINE,
    queryKey: libraryKeys.session(scopeKey, projectId, sessionId),
    queryFn: ({ signal }) => readSession(projectId, sessionId, signal),
    // The refused session's query was removed; enabled, it would be built and read again on every render.
    enabled: refused === null,
  });
  /** Also the way in for a 404 of another read of the same session: its archive. */
  const refuse = (error: unknown) => {
    setRefused(error);
    cache.sessionRefused(sessionId);
  };
  useEffect(() => {
    if (refused === null && isMissing(query.error)) refuse(query.error);
  }, [query.error]);
  // Read from the query too, not only from the state: the render that brings the 404 already shows nothing.
  const missing = refused ?? (isMissing(query.error) ? query.error : null);
  return {
    data: missing === null ? query.data : undefined,
    error: missing ?? query.error,
    isSuccess: missing === null && query.isSuccess,
    isPending: query.isPending,
    isFetching: query.isFetching,
    refuse,
    retry() {
      if (refused === null) void query.refetch();
      else setRefused(null);
    },
  };
}

/** The stored lines of a session, page by page from the first sequence number; never the whole archive at once. */
export function useSessionArchive(projectId: string, sessionId: string) {
  const { scopeKey } = useHub();
  const client = useQueryClient();
  const queryKey = libraryKeys.archive(scopeKey, projectId, sessionId);
  const query = useInfiniteQuery({
    ...ATTEMPT_OFFLINE,
    queryKey,
    queryFn: ({ pageParam, signal }) => readArchivePage(projectId, sessionId, pageParam, signal),
    initialPageParam: 0,
    // A page that reports more but moved nowhere would be asked again forever.
    getNextPageParam: (last) => (last.hasMore && last.nextSeq > last.fromSeq ? last.nextSeq : undefined),
  });
  /** Drops every loaded page and reads the archive again from its first line, with the session record. */
  const reload = () => {
    void client.invalidateQueries({ queryKey: libraryKeys.session(scopeKey, projectId, sessionId) });
    void client.resetQueries({ queryKey });
  };
  return { query, reload };
}

/**
 * Writes of the library's cached data. They go through the query client, not through component
 * state, so a reply that lands after its view was left still reaches the list.
 */
export function useLibraryCache(projectId: string) {
  const { scopeKey } = useHub();
  const client = useQueryClient();
  const listKey = libraryKeys.list(scopeKey, projectId);
  const editList = (edit: (sessions: SyncedSession[]) => SyncedSession[]) =>
    client.setQueryData<ListPages>(listKey, (old) =>
      old ? { ...old, pages: old.pages.map((page) => ({ ...page, sessions: edit(page.sessions) })) } : old,
    );
  /** The list is read again even while it is not on screen, so going back shows the Hub's state. */
  const rereadList = () => void client.invalidateQueries({ queryKey: listKey, refetchType: "all" });
  /**
   * Writes what the Hub confirmed for a session. A read of that session sent before the confirmation
   * may still be out, and its answer is older than the one being written: the query library would let
   * it replace this write when it lands. So that read is cancelled first. Cancelling, not reading again
   * afterwards: the confirmation is the Hub's newest word on this session, and another request would
   * add nothing to it.
   */
  const confirmed = (sessionId: string, read: SessionRead) => {
    const key = libraryKeys.session(scopeKey, projectId, sessionId);
    void client.cancelQueries({ queryKey: key });
    client.setQueryData(key, read);
  };
  return {
    sessionChanged(session: SyncedSession) {
      confirmed(session.id, { state: "live", session });
      editList((sessions) => sessions.map((item) => (item.id === session.id ? session : item)));
      rereadList();
    },
    sessionDeleted(sessionId: string, tombstone: SessionTombstone) {
      confirmed(sessionId, { state: "deleted", tombstone });
      client.removeQueries({ queryKey: libraryKeys.archive(scopeKey, projectId, sessionId) });
      editList((sessions) => sessions.filter((item) => item.id !== sessionId));
      rereadList();
    },
    /** After the Hub's 404 for a session: nothing of it stays in the cache, its row of the list included. */
    sessionRefused(sessionId: string) {
      client.removeQueries({ queryKey: libraryKeys.session(scopeKey, projectId, sessionId) });
      client.removeQueries({ queryKey: libraryKeys.archive(scopeKey, projectId, sessionId) });
      editList((sessions) => sessions.filter((item) => item.id !== sessionId));
    },
    /** After a request whose result the page does not know: the Hub's state replaces the page's. */
    reread(sessionId: string) {
      void client.invalidateQueries({ queryKey: libraryKeys.session(scopeKey, projectId, sessionId) });
      rereadList();
    },
  };
}

/**
 * The error to show for a query. A retry of a load that never succeeded clears the query's error
 * while it runs; the page keeps showing the last one until a load succeeds.
 */
export function useStickyError(error: unknown, succeeded: boolean) {
  const [kept, setKept] = useState<unknown>(null);
  useEffect(() => {
    if (error != null) setKept(error);
    else if (succeeded) setKept(null);
  }, [error, succeeded]);
  return error ?? (succeeded ? null : kept);
}

/**
 * Moves focus to a named element after the next render, for elements that mount or change with the
 * result of an action. With `within`, only while focus is still inside that area or lost to the page
 * body: a reply that lands later must not take focus from a control the person has moved to.
 *
 * A request lives for that one render. If the element is not on the page then, the request is
 * dropped: kept, it would fire whenever the element appeared later and take focus from wherever the
 * person had put it by then.
 */
export function useFocusAfterRender() {
  const elements = useRef(new Map<string, HTMLElement>());
  const wanted = useRef<{ target: string; within?: string } | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    const next = wanted.current;
    if (!next) return;
    wanted.current = null;
    const element = elements.current.get(next.target);
    if (!element) return;
    if (next.within) {
      const active = document.activeElement;
      const area = elements.current.get(next.within);
      if (active && active !== document.body && !area?.contains(active)) return;
    }
    element.focus();
  });
  return {
    focus(target: string, within?: string) {
      wanted.current = { target, within };
      setTick((tick) => tick + 1);
    },
    register: (target: string) => (element: HTMLElement | null) => {
      if (element) elements.current.set(target, element);
      else elements.current.delete(target);
    },
  };
}
