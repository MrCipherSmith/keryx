import { act, render } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import type {
  SessionLine,
  SessionTombstone,
  SyncedSession,
} from "../../../src/hub/session-sync/contract";
import { HubContext, type HubContextValue } from "../src/app/hub-context";
import type { HubLocation } from "../src/app/navigation";
import { SessionLibraryView } from "../src/features/session-library/view";

export const owner = {
  id: "cloudflare:owner",
  kind: "human" as const,
  role: "operator" as const,
  email: "owner@example.test",
  issuer: "https://team.example.test",
  subject: "owner-subject",
};
export const colleague = {
  id: "cloudflare:colleague",
  kind: "human" as const,
  role: "operator" as const,
  email: "colleague@example.test",
  issuer: "https://team.example.test",
  subject: "colleague-subject",
};
export const shared = { id: "human:operator", kind: "human" as const, role: "operator" as const };

export function session(id: string, extra: Partial<SyncedSession> = {}): SyncedSession {
  return {
    id,
    projectId: "p1",
    ownerId: owner.id,
    ownerLabel: owner.email,
    visibility: "private",
    origin: {
      installationId: "install-1",
      localSessionId: "local-" + id,
      machineLabel: "work-laptop",
      projectPath: "/work/project",
    },
    title: "Session " + id,
    provider: "provider",
    model: "model-1",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:30:00.000Z",
    messageCounts: {},
    compactionCount: 0,
    git: { remote: "origin", branch: "main", head: "0123abcdef0123abcdef", dirty: false },
    generation: 1,
    nextSeq: 0,
    prefixDigest: "digest",
    contextVersion: 1,
    contextDigest: "digest",
    uploadComplete: true,
    createdOnHubAt: "2026-12-01T09:31:00.000Z",
    syncedAt: "2026-12-01T10:00:00.000Z",
    ...extra,
  };
}

export function reply(value: unknown, status = 200) {
  return Response.json(value, { status });
}
export function failure(code: string, status: number, extra: Record<string, unknown> = {}) {
  return reply({ error: { code, message: "refused", ...extra } }, status);
}

type Call = { method: string; url: string; body?: unknown };
type Intercept = (call: Call) => Response | Promise<Response> | undefined;

/**
 * The synced-session routes of one Hub, in memory, behind `fetch`. It answers what the Hub lists for
 * the caller: the test seeds exactly the sessions that caller may see. `intercept` replaces one answer.
 */
export function fakeHub(seed: {
  sessions?: SyncedSession[];
  lines?: Record<string, SessionLine[]>;
  tombstones?: SessionTombstone[];
  listPage?: number;
}) {
  const hub = {
    sessions: [...(seed.sessions ?? [])],
    lines: { ...(seed.lines ?? {}) } as Record<string, SessionLine[]>,
    tombstones: [...(seed.tombstones ?? [])],
    calls: [] as Call[],
    intercept: undefined as Intercept | undefined,
    /** While set, every route answers with this refusal, as the Hub does for a caller whose access ended. */
    refusal: undefined as { code: string; status: number } | undefined,
    count(method: string, pattern: RegExp) {
      return hub.calls.filter((call) => call.method === method && pattern.test(call.url)).length;
    },
  };
  const answer = (call: Call): Response => {
    const url = new URL(call.url, "https://hub.invalid");
    const match = url.pathname.match(/^\/hub\/v1\/projects\/([^/]+)\/synced-sessions(?:\/([^/]+))?(?:\/(archive|visibility))?$/);
    if (!match) return failure("not-found", 404);
    if (hub.refusal) return failure(hub.refusal.code, hub.refusal.status);
    const projectId = decodeURIComponent(match[1]!);
    const id = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
    if (id === undefined) {
      const all = hub.sessions.filter((item) => item.projectId === projectId);
      const size = Math.min(Number(url.searchParams.get("limit") ?? 100), seed.listPage ?? 500);
      const from = Number(url.searchParams.get("cursor") ?? 0);
      const page = all.slice(from, from + size);
      return reply({ sessions: page, ...(from + size < all.length ? { nextCursor: String(from + size) } : {}) });
    }
    const tombstone = hub.tombstones.find((item) => item.id === id && item.projectId === projectId);
    const found = hub.sessions.find((item) => item.id === id && item.projectId === projectId);
    if (call.method === "DELETE" && match[3] === undefined) {
      if (tombstone) return reply({ tombstone });
      if (!found) return failure("not-found", 404);
      const made: SessionTombstone = {
        id,
        projectId,
        ownerId: found.ownerId,
        deleted: true,
        deletedAt: "2026-12-05T12:00:00.000Z",
        deletedBy: "owner",
      };
      hub.sessions = hub.sessions.filter((item) => item !== found);
      hub.tombstones.push(made);
      return reply({ tombstone: made });
    }
    if (tombstone) return failure("session-deleted", 410, { tombstone });
    if (!found) return failure("not-found", 404);
    if (match[3] === "visibility" && call.method === "POST") {
      const next = { ...found, visibility: (call.body as { visibility: SyncedSession["visibility"] }).visibility };
      hub.sessions = hub.sessions.map((item) => (item === found ? next : item));
      return reply({ session: next });
    }
    if (match[3] === "archive") {
      const all = hub.lines[id] ?? [];
      const fromSeq = Number(url.searchParams.get("fromSeq") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 500);
      const lines = all.slice(fromSeq, fromSeq + limit).map((line, index) => ({ seq: fromSeq + index, line }));
      const nextSeq = fromSeq + lines.length;
      return reply({ generation: found.generation, fromSeq, lines, nextSeq, hasMore: nextSeq < all.length });
    }
    return reply({ session: found });
  };
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
    };
    hub.calls.push(call);
    return (await hub.intercept?.(call)) ?? answer(call);
  });
  return Object.assign(hub, { spy, answer });
}

/**
 * The browser loses its connection, as a mounted page sees it: `navigator.onLine` turns false, the
 * window hears `offline`, and every request fails the way fetch does without a network. Returns the
 * way back online. The requests still count in `hub.calls`: they were attempted.
 */
export function goOffline(hub: { intercept: Intercept | undefined }) {
  const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
  const answered = hub.intercept;
  hub.intercept = () => {
    throw new TypeError("Failed to fetch");
  };
  act(() => void window.dispatchEvent(new Event("offline")));
  if (onlineManager.isOnline()) throw new Error("no mounted page heard the offline event: mount the library before going offline");
  return () => {
    onLine.mockReturnValue(true);
    hub.intercept = answered;
    act(() => void window.dispatchEvent(new Event("online")));
  };
}

/** The query library keeps the connection state for the whole test file; a test that went offline must not leave it so. */
export function restoreConnection() {
  onlineManager.setOnline(true);
}

/** A reply the test releases later. */
export function deferred() {
  let release: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release: (response: Response) => release(response) };
}

/**
 * Mounts the library with a location the page can change, as the application shell does: the view is
 * remounted when the project changes, and `navigate` re-renders it with the patched location.
 */
export function mountLibrary(
  principal: HubContextValue["principal"],
  start: Partial<HubLocation> = {},
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
) {
  let location: HubLocation = { projectId: "p1", tab: "library", ...start };
  const navigate = (patch: Partial<HubLocation>) => {
    location = { ...location, ...patch };
    act(() => view.rerender(tree()));
  };
  const tree = () => (
    <QueryClientProvider client={client}>
      <HubContext.Provider
        value={{
          projectId: location.projectId,
          principal,
          scopeKey: 1,
          location,
          navigate,
          refresh: async () => undefined,
        }}
      >
        <div key={location.projectId}>
          <SessionLibraryView />
        </div>
      </HubContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { view, client, navigate, location: () => location };
}
