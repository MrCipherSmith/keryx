import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type {
  ListSyncedSessionsResponse,
  SessionTombstone,
  SyncedSession,
} from "../../../../../src/hub/session-sync/contract";
import { useHub } from "../../app/hub-context";
import { libraryKeys, listSessions, readArchivePage, readSession, type SessionRead } from "./api";

type ListPages = InfiniteData<ListSyncedSessionsResponse, string | undefined>;

/**
 * Every read of the library sends its request whatever the browser reports about the connection.
 * By default the query library holds a read back while the browser is offline: it then neither
 * loads nor fails, and the page has no error and no Retry to show. Sent, the request fails as a
 * connection error and reaches the states the page has for a failed read. With this mode the query
 * library also does not read again by itself when the connection returns: Retry does.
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
 * The listed sessions, each once. The Hub orders by sync time, so a session synced while the person
 * pages can come back on a later page; the first place it was shown is kept.
 */
export function listedSessions(pages: readonly ListSyncedSessionsResponse[]): SyncedSession[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.sessions)
    .filter((session) => (seen.has(session.id) ? false : (seen.add(session.id), true)));
}

export function useSyncedSession(projectId: string, sessionId: string) {
  const { scopeKey } = useHub();
  return useQuery({
    ...ATTEMPT_OFFLINE,
    queryKey: libraryKeys.session(scopeKey, projectId, sessionId),
    queryFn: ({ signal }) => readSession(projectId, sessionId, signal),
  });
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
  return {
    sessionChanged(session: SyncedSession) {
      const read: SessionRead = { state: "live", session };
      client.setQueryData(libraryKeys.session(scopeKey, projectId, session.id), read);
      editList((sessions) => sessions.map((item) => (item.id === session.id ? session : item)));
      rereadList();
    },
    sessionDeleted(sessionId: string, tombstone: SessionTombstone) {
      const read: SessionRead = { state: "deleted", tombstone };
      client.setQueryData(libraryKeys.session(scopeKey, projectId, sessionId), read);
      client.removeQueries({ queryKey: libraryKeys.archive(scopeKey, projectId, sessionId) });
      editList((sessions) => sessions.filter((item) => item.id !== sessionId));
      rereadList();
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
 */
export function useFocusAfterRender() {
  const elements = useRef(new Map<string, HTMLElement>());
  const wanted = useRef<{ target: string; within?: string } | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    const next = wanted.current;
    const element = next && elements.current.get(next.target);
    if (!next || !element) return;
    wanted.current = null;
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
