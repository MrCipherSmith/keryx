// Test support for the session sync sender and `keryx sessions sync`: a real Hub
// application in this process, a transport with faults around it (never an
// invented Hub answer), local sessions written by the real store, and a clock
// and timers the test moves by hand.

import { expect } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedMessage } from "../../harness/provider/types";
import type { HubServerConfig } from "../../hub/server";
import { syncedSessionsListPath, type SessionLine, type SyncedSession } from "../../hub/session-sync/contract";
import { bearer, createSyncHarness, origin, type Person, type SyncHarness } from "../../hub/session-sync/hub-harness.test-support";
import { commitHistoryCheckpoint, readPendingHistory } from "../preservation";
import { createSession, persistHistory, type SessionHandle } from "../store";
import { canonicalLine, prefixDigest } from "./canonical";
import { HubSyncClient, type HubSyncFetch } from "./hub-client";
import type { SessionSyncBinding, SessionSyncTimer, SessionSyncTimers } from "./sender";
import { readSessionSyncState } from "./state";
import { serializeSessionForUpload } from "./upload-serializer";

/** The environment variable the fixture bindings name. Its value is a token the Hub of the test issued. */
export const FIXTURE_TOKEN_ENV = "KERYX_FIXTURE_SYNC_TOKEN";

// ── The Hub and the person on it ────────────────────────────────────────────

export type SyncWorld = {
  h: SyncHarness;
  person: Person;
  projectId: string;
  token: { id: string; value: string };
  operator: Record<string, string>;
  binding(mode: SessionSyncBinding["mode"]): SessionSyncBinding;
  env(): Record<string, string | undefined>;
};

export async function syncWorld(prefix: string, config?: (directory: string) => Partial<HubServerConfig>): Promise<SyncWorld> {
  const h = createSyncHarness({ prefix, ...(config !== undefined ? { config } : {}) });
  const person = await h.signIn();
  const created = await h.call("/hub/v1/projects", "POST", { ...person.headers, "Idempotency-Key": randomUUID() }, { name: "Sender" });
  expect(created.status).toBeLessThan(300);
  const projectId = ((await created.json()) as { id: string }).id;
  const token = await h.createValue(person);
  return {
    h, person, projectId, token,
    operator: bearer(h.config.operatorToken),
    binding: (mode) => ({ url: origin, projectId, tokenEnv: FIXTURE_TOKEN_ENV, mode }),
    env: () => ({ [FIXTURE_TOKEN_ENV]: token.value }),
  };
}

/** A second person signed in to the same Hub, with a token of their own. The default roles file lets this address in. */
export type SyncGuest = { person: Person; token: { id: string; value: string }; env(): Record<string, string | undefined> };

export async function addGuest(w: SyncWorld, claims: Record<string, unknown> = { sub: "person-b", email: "other@example.com" }): Promise<SyncGuest> {
  const person = await w.h.signIn(claims);
  const token = await w.h.createValue(person, { name: "guest laptop" });
  return { person, token, env: () => ({ [FIXTURE_TOKEN_ENV]: token.value }) };
}

// ── The transport, with faults around it ────────────────────────────────────

export type WireExchange = {
  method: string;
  /** Last path segment: `append`, `replace`, `context`, `settings`, `synced-sessions` (create) or a session id. */
  route: string;
  body: Record<string, unknown> | undefined;
  signal: AbortSignal | undefined;
  /** Set once the Hub answered, whether or not the reply reached the client. */
  status?: number;
};

export type WireFault = {
  when: (exchange: WireExchange) => boolean;
  /**
   * `before`: the Hub never sees the request. `after`: the Hub processes it and the reply is lost.
   * `hold`: no answer at all; the request ends only when its signal is aborted.
   */
  kind: "before" | "after" | "hold";
  times: number;
  message?: string;
};

export type Wire = {
  log: WireExchange[];
  faults: WireFault[];
  /** Run before an exchange reaches the Hub. */
  hooks: ((exchange: WireExchange) => Promise<void>)[];
  fetch: HubSyncFetch;
  /** The most requests that were in flight at one moment. */
  maxInFlight(): number;
  mutations(): WireExchange[];
  sent(route: string): WireExchange[];
};

export function syncWire(h: SyncHarness): Wire {
  const log: WireExchange[] = [];
  const faults: WireFault[] = [];
  const hooks: Wire["hooks"] = [];
  let inFlight = 0;
  let most = 0;
  const exchangeWith = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const text = typeof init.body === "string" ? init.body : undefined;
    const exchange: WireExchange = {
      method: init.method ?? "GET",
      route: url.pathname.split("/").at(-1) ?? "",
      body: text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>),
      signal: init.signal ?? undefined,
    };
    log.push(exchange);
    for (const hook of hooks) await hook(exchange);
    const fault = faults.find((candidate) => candidate.times > 0 && candidate.when(exchange));
    if (fault !== undefined) fault.times -= 1;
    if (fault?.kind === "before") throw new TypeError(fault.message ?? "connection refused");
    if (fault?.kind === "hold") {
      return new Promise<Response>((_resolve, reject) => {
        const { signal } = exchange;
        if (signal === undefined) return;
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => { reject(signal.reason); });
      });
    }
    const response = await h.app.fetch(new Request(input, init));
    exchange.status = response.status;
    if (fault?.kind === "after") throw new TypeError(fault.message ?? "connection reset");
    return response;
  };
  return {
    log, faults, hooks,
    fetch: async (input, init) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      try {
        return await exchangeWith(input, init);
      } finally {
        inFlight -= 1;
      }
    },
    maxInFlight: () => most,
    mutations: () => log.filter((exchange) => exchange.method !== "GET"),
    sent: (route) => log.filter((exchange) => exchange.route === route && exchange.method === "POST"),
  };
}

// ── Local sessions, written by the real store ───────────────────────────────

export type LocalSession = {
  readonly dir: string;
  readonly id: string;
  readonly projectPath: string;
  handle(): SessionHandle;
  /** Persist the archive, and the context window when it differs from it. */
  write(archive: readonly NormalizedMessage[], context?: readonly NormalizedMessage[]): void;
};

export type Workspace = {
  readonly root: string;
  readonly dataDir: string;
  readonly cwd: string;
  session(options?: { provider?: string; cwd?: string; title?: string }): LocalSession;
  /** Another checkout under the same data directory. */
  checkout(name: string): string;
  /** The text of every file under `<dataDir>/sync`, joined. */
  syncFilesText(): string;
  cleanup(): void;
};

export function workspace(prefix: string): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  const dataDir = path.join(root, "data");
  const checkout = (name: string): string => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const cwd = checkout("checkout");
  return {
    root, dataDir, cwd, checkout,
    session(options = {}) {
      let handle = createSession({
        cwd: options.cwd ?? cwd, dataDir, provider: options.provider ?? "fixture-provider", model: "fixture-model",
        ...(options.title !== undefined ? { title: options.title } : {}),
      });
      return {
        dir: handle.dir, id: handle.summary.id, projectPath: handle.summary.projectPath,
        handle: () => handle,
        write(archive, context = archive) { handle = persistHistory(handle, context, { archive }); },
      };
    },
    syncFilesText() {
      const dir = path.join(dataDir, "sync");
      let names: string[];
      try {
        names = readdirSync(dir, { recursive: true }) as string[];
      } catch {
        return "";
      }
      return names
        .map((name) => {
          try {
            return readFileSync(path.join(dir, name), "utf8");
          } catch {
            return ""; // a directory
          }
        })
        .join("\n");
    },
    cleanup: () => { rmSync(root, { recursive: true, force: true }); },
  };
}

export const turns = (count: number, label = "turn"): NormalizedMessage[] =>
  Array.from({ length: count }, (_, index) => ({ role: index % 2 === 0 ? ("user" as const) : ("assistant" as const), content: `${label} ${index}` }));

/**
 * Puts `text` where the store reads a session's summary from: into the history checkpoint when the
 * session has one (the store reads that before the file), and into `summary.json` otherwise. Any
 * text goes, so a test can leave a summary that cannot be used.
 */
export function writeSummaryText(sessionDir: string, text: string): void {
  const checkpoint = readPendingHistory(sessionDir);
  if (checkpoint === undefined) {
    writeFileSync(path.join(sessionDir, "summary.json"), text);
    return;
  }
  commitHistoryCheckpoint(sessionDir, { ...checkpoint.files, "summary.json": text });
}

/** Rewrites a session's summary with extra fields. The summary format has `runMode`; a test sets it here to read it back. */
export function patchSummary(sessionDir: string, patch: Record<string, unknown>): void {
  const current = readPendingHistory(sessionDir)?.files["summary.json"] ?? readFileSync(path.join(sessionDir, "summary.json"), "utf8");
  writeSummaryText(sessionDir, JSON.stringify({ ...(JSON.parse(current) as Record<string, unknown>), ...patch }));
}

// ── Reading the Hub back ────────────────────────────────────────────────────

const reader = (w: SyncWorld): HubSyncClient =>
  new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: (input, init) => w.h.app.fetch(new Request(input, init)) });

/** The Hub's archive of a session, every page. */
export async function hubLines(w: SyncWorld, hubSessionId: string): Promise<{ session: SyncedSession; lines: SessionLine[] }> {
  const client = reader(w);
  const session = await client.getSession(hubSessionId);
  const lines: SessionLine[] = [];
  for (let fromSeq = 0; ; ) {
    const page = await client.readArchive(hubSessionId, { fromSeq, limit: 50 });
    lines.push(...page.lines.map((entry) => entry.line));
    fromSeq = page.nextSeq;
    if (!page.hasMore) break;
  }
  return { session, lines };
}

/** The Hub archive equals the local archive line for line: nothing missing, nothing twice. */
export async function expectHubEqualsLocal(w: SyncWorld, local: { dir: string }): Promise<void> {
  const state = readSessionSyncState(local.dir);
  expect(state).toBeDefined();
  const copy = await hubLines(w, state!.hubSessionId);
  const upload = serializeSessionForUpload(local.dir);
  expect(copy.lines.map(canonicalLine)).toEqual(upload.archive.canonical);
  expect(copy.session).toMatchObject({ nextSeq: upload.archive.lines.length, prefixDigest: prefixDigest(upload.archive.canonical), uploadComplete: true });
  expect(state!.stopped).toBeUndefined();
}

/** Every synced session the caller can list in the project. */
export async function hubSessionIds(w: SyncWorld): Promise<string[]> {
  const answer = await w.h.call(syncedSessionsListPath(w.projectId), "GET", bearer(w.token.value));
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { sessions: SyncedSession[] }).sessions.map((session) => session.id);
}

// ── Timers the test fires ───────────────────────────────────────────────────

export type FakeTimer = { callback: () => void; delayMs: number; unrefs: number; cancelled: boolean; fired: boolean };

export class FakeTimers implements SessionSyncTimers {
  readonly created: FakeTimer[] = [];

  schedule(callback: () => void, delayMs: number): SessionSyncTimer {
    const timer: FakeTimer = { callback, delayMs, unrefs: 0, cancelled: false, fired: false };
    this.created.push(timer);
    return { unref: () => { timer.unrefs += 1; }, cancel: () => { timer.cancelled = true; } };
  }

  pending(): FakeTimer[] {
    return this.created.filter((timer) => !timer.cancelled && !timer.fired);
  }

  /** Fires every pending timer the predicate takes; returns how many fired. */
  fire(take: (timer: FakeTimer) => boolean = () => true): number {
    const due = this.pending().filter(take);
    for (const timer of due) {
      timer.fired = true;
      timer.callback();
    }
    return due.length;
  }
}

const UNTIL_LIMIT_MS = 10_000;
const UNTIL_TURNS_PER_PAUSE = 200;

/**
 * Waits for a state by yielding to the event loop; fails instead of waiting forever.
 *
 * The limit is time, not a count of turns: the sender reads and writes files
 * between a signal and its upload, and a count of turns that passes in a few
 * milliseconds ends before that work does on a machine where a turn is cheap.
 * A short real pause between runs of turns lets the file work finish.
 */
export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const limit = Date.now() + UNTIL_LIMIT_MS;
  for (let turn = 1; Date.now() < limit; turn += 1) {
    if (await check()) return;
    if (turn % UNTIL_TURNS_PER_PAUSE === 0) {
      await new Promise<void>((resolve) => { setTimeout(resolve, 1); });
    } else {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
    }
  }
  throw new Error(`timed out waiting for ${what}`);
}
