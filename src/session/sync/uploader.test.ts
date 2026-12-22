import { blockedAction } from "./status";
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedMessage } from "../../harness/provider/types";
import {
  hubSessionSyncSettingsPath,
  personalTokenPath,
  projectSessionSyncSettingsPath,
  syncedSessionPath,
  syncedSessionReplacePath,
  syncedSessionVisibilityPath,
  syncedSessionsListPath,
  type ContextResponse,
  type SessionLine,
  type SyncedSession,
} from "../../hub/session-sync/contract";
import { bearer, createSyncHarness, origin, type Person, type SyncHarness } from "../../hub/session-sync/hub-harness.test-support";
import type { HubServerConfig } from "../../hub/server";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../../security/entropy-gate";
import { commitHistoryCheckpoint, readPendingHistory } from "../preservation";
import { createSession, persistHistory } from "../store";
import { canonicalLine } from "./canonical";
import { buildSyncFixtureSession } from "./fixture.test-support";
import { HubSyncClient, HubSyncRequestError, type HubSyncFetch } from "./hub-client";
import { SESSION_SYNC_STATE_FILE, clearSessionSyncState, readSessionSyncState, writeSessionSyncState } from "./state";
import { serializeSessionForUpload } from "./upload-serializer";
import {
  TRANSPORT_RESEND_DELAYS_MS,
  UPLOAD_LOCK_HEARTBEAT_MS,
  UPLOAD_LOCK_STALE_MS,
  sessionSyncLockPath,
  uploadSession,
  type UploadOutcome,
  type UploadSessionInput,
} from "./uploader";

/**
 * `uploadSession` against the real Hub application in this process. No Hub
 * answer is invented: faults are put around the transport only (a request that
 * fails before the Hub sees it, a reply lost after the Hub processed the
 * request, a request that never answers), and a second writer or an
 * administrator acts through the Hub's own routes.
 */

const INSTALLATION = "installation-one";
const DAY_MS = 24 * 60 * 60 * 1000;

// ── The Hub and the people on it ────────────────────────────────────────────

type World = {
  h: SyncHarness;
  person: Person;
  projectId: string;
  otherProjectId: string;
  token: { id: string; value: string };
  operator: Record<string, string>;
};

async function world(prefix: string, config?: (directory: string) => Partial<HubServerConfig>): Promise<World> {
  const h = createSyncHarness({ prefix, ...(config !== undefined ? { config } : {}) });
  const person = await h.signIn();
  const project = async (name: string): Promise<string> => {
    const response = await h.call("/hub/v1/projects", "POST", { ...person.headers, "Idempotency-Key": randomUUID() }, { name });
    expect(response.status).toBeLessThan(300);
    return ((await response.json()) as { id: string }).id;
  };
  return {
    h, person,
    projectId: await project("Uploader"),
    otherProjectId: await project("Elsewhere"),
    token: await h.createValue(person),
    operator: bearer(h.config.operatorToken),
  };
}

// ── The transport, with faults around it ────────────────────────────────────

type Exchange = {
  method: string;
  path: string;
  /** Last path segment: `append`, `replace`, `context`, `settings`, `synced-sessions` (create) or a session id. */
  route: string;
  body: Record<string, unknown> | undefined;
  bytes: number;
  init: RequestInit;
  /** Set once the Hub answered, whether or not the reply reached the client. */
  status?: number;
  answer?: Record<string, unknown>;
};

type Fault = {
  when: (exchange: Exchange) => boolean;
  /** `before`: the Hub never sees the request. `after`: the Hub processes it and the reply is lost. `hang`: no answer until the timeout. */
  kind: "before" | "after" | "hang";
  times: number;
  /** Text of the thrown error, to prove nothing of it leaks. */
  message?: string;
};

type Wire = {
  log: Exchange[];
  faults: Fault[];
  /** Run before an exchange reaches the Hub: a second writer or an administrator acting in between. */
  hooks: ((exchange: Exchange) => Promise<void>)[];
  fetch: HubSyncFetch;
  timeoutSignal: (milliseconds: number) => AbortSignal;
  /** The waits the uploader asked for before a resend, in order; none of them is waited. */
  waits: number[];
  sent(route: string): Exchange[];
  mutations(): Exchange[];
};

function wire(h: SyncHarness): Wire {
  const log: Exchange[] = [];
  const faults: Fault[] = [];
  const hooks: Wire["hooks"] = [];
  const controllers = new Map<AbortSignal, AbortController>();
  const fetch: HubSyncFetch = async (input, init) => {
    const url = new URL(input);
    const text = typeof init.body === "string" ? init.body : undefined;
    const exchange: Exchange = {
      method: init.method ?? "GET", path: url.pathname, route: url.pathname.split("/").at(-1) ?? "",
      body: text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>), bytes: text === undefined ? 0 : Buffer.byteLength(text, "utf8"), init,
    };
    log.push(exchange);
    for (const hook of hooks) await hook(exchange);
    const fault = faults.find((candidate) => candidate.times > 0 && candidate.when(exchange));
    if (fault !== undefined) fault.times -= 1;
    if (fault?.kind === "before") throw new TypeError(fault.message ?? "connection refused");
    if (fault?.kind === "hang") {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init.signal!;
        signal.addEventListener("abort", () => reject(signal.reason));
        controllers.get(signal)!.abort(new DOMException("The operation timed out.", "TimeoutError"));
      });
    }
    const response = await h.app.fetch(new Request(input, init));
    exchange.status = response.status;
    exchange.answer = (await response.clone().json()) as Record<string, unknown>;
    if (fault?.kind === "after") throw new TypeError(fault.message ?? "connection reset");
    return response;
  };
  return {
    log, faults, hooks, fetch, waits: [],
    timeoutSignal: () => {
      const controller = new AbortController();
      controllers.set(controller.signal, controller);
      return controller.signal;
    },
    sent: (route) => log.filter((exchange) => exchange.route === route && exchange.method === "POST"),
    mutations: () => log.filter((exchange) => exchange.method !== "GET"),
  };
}

const summaryOf = (w: Wire): string[] => w.log.map((exchange) => `${exchange.method} ${exchange.route === "synced-sessions" ? "create" : exchange.route.length === 36 ? "session" : exchange.route} ${exchange.status ?? "-"}`);

// ── Local sessions, written by the real store ───────────────────────────────

type Local = {
  dir: string;
  id: string;
  cwd: string;
  /** Persist the archive; the context is the archive unless one is given (a compacted session). */
  write(archive: readonly NormalizedMessage[], context?: readonly NormalizedMessage[]): void;
};

const roots: string[] = [];

/** The data directory every upload of this file runs under, so no test touches the real one. Locks live in it. */
const DATA = mkdtempSync(path.join(tmpdir(), "keryx-uploader-data-"));
const lockOf = (dir: string): string => sessionSyncLockPath(dir, DATA);
/** The lock of a session, with its directory present so another holder can be planted. */
const plantableLock = (dir: string): string => {
  const lock = lockOf(dir);
  mkdirSync(path.dirname(lock), { recursive: true });
  return lock;
};
/** Every file under a directory, relative and sorted. */
const filesIn = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true, withFileTypes: true }) as { name: string; parentPath: string; isFile(): boolean }[])
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();

function localSession(): Local {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-uploader-"));
  roots.push(root);
  const cwd = path.join(root, "checkout");
  mkdirSync(cwd);
  let handle = createSession({ cwd, dataDir: path.join(root, "data"), provider: "fixture-provider", model: "fixture-model" });
  return {
    dir: handle.dir, id: handle.summary.id, cwd,
    write(archive, context = archive) { handle = persistHistory(handle, context, { archive }); },
  };
}

const turns = (count: number, label = "turn"): NormalizedMessage[] =>
  Array.from({ length: count }, (_, index) => ({ role: index % 2 === 0 ? ("user" as const) : ("assistant" as const), content: `${label} ${index}` }));

const stateFile = (dir: string): string => path.join(dir, SESSION_SYNC_STATE_FILE);
const stateText = (dir: string): string | undefined => (existsSync(stateFile(dir)) ? readFileSync(stateFile(dir), "utf8") : undefined);

// ── Running an upload and reading the Hub back ──────────────────────────────

async function upload(w: World, on: Wire, local: { dir: string }, overrides: Partial<UploadSessionInput> = {}): Promise<UploadOutcome> {
  const input: UploadSessionInput = {
    sessionDir: local.dir,
    binding: { url: origin, projectId: w.projectId },
    token: () => w.token.value,
    installationId: INSTALLATION,
    machineLabel: "fixture-laptop",
    dataDir: DATA,
    fetch: on.fetch,
    timeoutSignal: on.timeoutSignal,
    now: () => new Date(w.h.now()),
    // No real clock: a wait before a resend is recorded and not waited, and its jitter is the middle of the range.
    wait: async (milliseconds) => { on.waits.push(milliseconds); },
    random: () => 0.5,
    ...overrides,
  };
  const outcome = await uploadSession(input);
  // AC13: the token is in no outcome and in no sync state file, whatever happened.
  const secret = input.token();
  if (secret !== undefined && secret.length > 0) {
    expect(JSON.stringify(outcome)).not.toContain(secret);
    expect(stateText(local.dir) ?? "").not.toContain(secret);
  }
  // The lock never outlives the call.
  if (outcome.kind !== "failed" || outcome.code !== "busy") expect(existsSync(lockOf(local.dir))).toBe(false);
  return outcome;
}

const reader = (w: World): HubSyncClient =>
  new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: (input, init) => w.h.app.fetch(new Request(input, init)) });

type HubCopy = { session: SyncedSession; lines: SessionLine[]; context: ContextResponse | undefined };

/** The Hub's copy of a session: the record, every archive page, and the context when there is one. */
async function hubCopy(w: World, hubSessionId: string): Promise<HubCopy> {
  const client = reader(w);
  const session = await client.getSession(hubSessionId);
  const lines: SessionLine[] = [];
  for (let fromSeq = 0; ; ) {
    const page = await client.readArchive(hubSessionId, { fromSeq, limit: 3 });
    expect(page.generation).toBe(session.generation);
    lines.push(...page.lines.map((entry) => entry.line));
    fromSeq = page.nextSeq;
    if (!page.hasMore) break;
  }
  let context: ContextResponse | undefined;
  try {
    context = await client.readContext(hubSessionId);
  } catch (error) {
    if (!(error instanceof HubSyncRequestError) || error.code !== "context-not-found") throw error;
  }
  return { session, lines, context };
}

/** The Hub holds exactly the local history: every archive line in order, the context, a completed upload. */
async function expectHubEqualsLocal(w: World, local: { dir: string }): Promise<HubCopy> {
  const state = readSessionSyncState(local.dir);
  expect(state).toBeDefined();
  const copy = await hubCopy(w, state!.hubSessionId);
  const local_ = serializeSessionForUpload(local.dir);
  expect(copy.lines.map(canonicalLine)).toEqual(local_.archive.canonical);
  expect(copy.session).toMatchObject({ nextSeq: local_.archive.lines.length, prefixDigest: local_.archive.prefixDigest, contextDigest: local_.context.digest, uploadComplete: true });
  expect(copy.context?.lines.map(canonicalLine)).toEqual(local_.context.lines.map(canonicalLine));
  expect(state).toMatchObject({
    hubUrl: origin, hubProjectId: w.projectId, generation: copy.session.generation, seq: copy.session.nextSeq,
    prefixDigest: copy.session.prefixDigest, contextVersion: copy.session.contextVersion, contextDigest: copy.session.contextDigest,
  });
  expect(state!.stopped).toBeUndefined();
  return copy;
}

const linesOf = (exchange: Exchange): SessionLine[] => (exchange.body?.lines ?? []) as SessionLine[];
const contextLinesOf = (exchange: Exchange): SessionLine[] => ((exchange.body?.context as { lines?: SessionLine[] } | undefined)?.lines ?? []);

beforeAll(() => setEntropyBackendEnabledForTests(true));
afterAll(() => {
  resetEntropyGateForTests();
  rmSync(DATA, { recursive: true, force: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// ── First upload and the steady state ───────────────────────────────────────

describe("upload of one session", () => {
  let w: World;
  beforeAll(async () => { w = await world("uploader-main-"); });
  afterAll(() => w?.h.close());

  test("the first upload creates a private session of the caller, and the Hub archive and context equal the serialized lines", async () => {
    const fixture = await buildSyncFixtureSession();
    try {
      const on = wire(w.h);
      const git = { remote: "git.example.test/fixture-org/fixture-repo", branch: "trunk", head: "b".repeat(40), dirty: true };
      const outcome = await upload(w, on, { dir: fixture.sessionDir }, { git });
      const local = serializeSessionForUpload(fixture.sessionDir);

      expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 201", "POST append 200"]);
      const state = readSessionSyncState(fixture.sessionDir)!;
      expect(outcome).toEqual({
        kind: "synced", hubSessionId: state.hubSessionId, mode: "append", linesSent: local.archive.lines.length, contextSent: true,
        generation: 0, seq: local.archive.lines.length, contextVersion: 1,
      });
      expect(local.archive.lines.length).toBeGreaterThan(3);

      // What was asked: no visibility, so the Hub's default applies; metadata in the contract's shape.
      const create = on.sent("synced-sessions")[0]!;
      expect(Object.keys(create.body!).sort()).toEqual(["installationId", "localSessionId", "machineLabel", "meta", "projectPath"]);
      expect(create.body).toMatchObject({
        installationId: INSTALLATION, localSessionId: fixture.sessionId, machineLabel: "fixture-laptop", projectPath: fixture.cwd,
        meta: {
          title: local.summary.title, provider: "fixture-provider", model: "fixture-model", createdAt: local.summary.createdAt!, updatedAt: local.summary.updatedAt!,
          messageCounts: { context: local.summary.messageCount, archive: local.summary.archiveMessageCount }, compactionCount: 1,
          parentSessionId: "00000000-0000-4000-8000-00000000f1f1", git,
        },
      });

      // What the Hub holds: the caller's own session, private, with exactly the serialized lines (their `ts` included).
      const copy = await expectHubEqualsLocal(w, { dir: fixture.sessionDir });
      expect(copy.session).toMatchObject({
        visibility: "private", ownerId: w.person.principalId, projectId: w.projectId, generation: 0, contextVersion: 1,
        origin: { installationId: INSTALLATION, localSessionId: fixture.sessionId, machineLabel: "fixture-laptop", projectPath: fixture.cwd },
        compactionCount: 1, git,
      });
      expect(copy.lines).toEqual(local.archive.lines as SessionLine[]);
      expect(copy.context!.lines).toEqual(local.context.lines as SessionLine[]);

      // What left the machine: no line with reasoning or a spill path, and none of the fixture's forbidden strings.
      for (const exchange of on.mutations()) {
        for (const line of [...linesOf(exchange), ...contextLinesOf(exchange)]) {
          expect(Object.keys(line)).not.toContain("reasoning");
          expect(Object.keys(line)).not.toContain("spillPath");
        }
        const sentText = JSON.stringify(exchange.body);
        for (const forbidden of fixture.forbidden) expect(sentText.includes(forbidden)).toBe(false);
      }
    } finally {
      await fixture.cleanup();
    }
  });

  test("a second upload with no change makes no mutating request", async () => {
    const local = localSession();
    local.write(turns(4));
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", mode: "append", linesSent: 4 });
    const before = await hubCopy(w, readSessionSyncState(local.dir)!.hubSessionId);

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "none", linesSent: 0, contextSent: false, generation: 0, seq: 4, contextVersion: 1 });
    expect(on.mutations()).toEqual([]);
    expect(on.log.every((exchange) => exchange.method === "GET")).toBe(true);
    expect((await expectHubEqualsLocal(w, local)).session.syncedAt).toBe(before.session.syncedAt);
  });

  test("appended turns append only the tail", async () => {
    const local = localSession();
    local.write(turns(4));
    await upload(w, wire(w.h), local);
    local.write(turns(7));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 3, contextSent: true, generation: 0, seq: 7, contextVersion: 2 });
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 200"]);
    const append = on.sent("append")[0]!;
    expect(append.body).toMatchObject({ expectedGeneration: 0, expectedNextSeq: 4, installationId: INSTALLATION });
    expect(append.body!.more).toBeUndefined();
    expect(linesOf(append).map((line) => line.content)).toEqual(["turn 4", "turn 5", "turn 6"]);
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(7);
  });

  test("a shortened archive opens the next generation and the Hub equals the local history", async () => {
    const local = localSession();
    local.write(turns(6));
    await upload(w, wire(w.h), local);
    local.write(turns(3));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "replace", linesSent: 3, contextSent: true, generation: 1, seq: 3, contextVersion: 2 });
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST replace 200"]);
    expect(on.sent("replace")[0]!.body).toMatchObject({ expectedGeneration: 0, context: { contextVersion: 2 }, meta: { messageCounts: { archive: 3 } } });
    const copy = await expectHubEqualsLocal(w, local);
    expect(copy.session.generation).toBe(1);
    expect(copy.lines).toHaveLength(3);
    expect(copy.context).toMatchObject({ generation: 1, contextVersion: 2 });
  });

  test("a rewritten earlier line opens the next generation and the Hub equals the local history", async () => {
    const local = localSession();
    local.write(turns(5));
    await upload(w, wire(w.h), local);
    const rewritten = turns(5);
    rewritten[1] = { role: "assistant", content: "turn 1, said differently" };
    local.write(rewritten);

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "replace", linesSent: 5, generation: 1, seq: 5 });
    expect(on.sent("append")).toEqual([]);
    const copy = await expectHubEqualsLocal(w, local);
    expect(copy.session.generation).toBe(1);
    expect(copy.lines[1]!.content).toBe("turn 1, said differently");
  });

  test("a change of the context alone goes through the context route and raises the context version", async () => {
    const local = localSession();
    const archive = turns(6);
    local.write(archive, archive.slice(4));
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", contextVersion: 1 });
    local.write(archive, [{ role: "user", content: "[Compacted] a shorter window" }, ...archive.slice(5)]);

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "none", linesSent: 0, contextSent: true, generation: 0, seq: 6, contextVersion: 2 });
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST context 200"]);
    expect(on.sent("context")[0]!.body).toMatchObject({ expectedGeneration: 0, installationId: INSTALLATION, context: { contextVersion: 2 } });
    const copy = await expectHubEqualsLocal(w, local);
    expect(copy.context).toMatchObject({ contextVersion: 2 });
    expect(copy.context!.lines.map((line) => line.content)).toEqual(["[Compacted] a shorter window", "turn 5"]);
  });

  test("metadata strings are clipped to the protocol's bounds, counts are whole numbers and missing times come from the clock", async () => {
    const local = localSession();
    local.write(turns(2));
    const checkpoint = readPendingHistory(local.dir)!;
    const { createdAt: _createdAt, updatedAt: _updatedAt, ...summary } = JSON.parse(checkpoint.files["summary.json"]!) as Record<string, unknown>;
    commitHistoryCheckpoint(local.dir, {
      "context.jsonl": checkpoint.files["context.jsonl"]!, "archive.jsonl": checkpoint.files["archive.jsonl"]!, "transcript.jsonl": checkpoint.files["context.jsonl"]!,
      "summary.json": JSON.stringify({ ...summary, title: "T".repeat(2500), messageCount: 2.5 }),
    });

    const outcome = await upload(w, wire(w.h), local, { machineLabel: "m".repeat(600) });
    expect(outcome).toMatchObject({ kind: "synced", linesSent: 2 });
    const { session } = await expectHubEqualsLocal(w, local);
    expect(session.title).toBe("T".repeat(2000));
    expect(session.origin.machineLabel).toBe("m".repeat(500));
    expect(session.messageCounts).toEqual({ context: 2, archive: 2 });
    expect(session.createdAt).toBe(new Date(w.h.now()).toISOString());
    expect(session.updatedAt).toBe(new Date(w.h.now()).toISOString());
    expect(session.git).toEqual({ remote: "", branch: "", head: "", dirty: false });
  });

  // ── Lost replies and stale expectations (AC4) ─────────────────────────────

  test("a lost reply on append is answered by resending the same request, and no line is added twice", async () => {
    const local = localSession();
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    local.write(turns(5));

    const on = wire(w.h);
    on.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 1 });
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 2, seq: 5 });
    const appends = on.sent("append");
    expect(appends.map((exchange) => exchange.status)).toEqual([200, 200]);
    expect(appends[1]!.body).toEqual(appends[0]!.body!);
    expect(appends[1]!.body!.operationId).toBe(appends[0]!.body!.operationId as string);
    // The second answer is the receipt of the first acceptance.
    expect(appends[1]!.answer).toEqual(appends[0]!.answer!);
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(5);
  });

  test("a reply lost for good, then a new call: the stale expectation is adopted and nothing is duplicated", async () => {
    const local = localSession();
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    local.write(turns(6));

    const lost = wire(w.h);
    lost.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 3 });
    const first = await upload(w, lost, local);
    expect(first).toMatchObject({ kind: "failed", code: "transport", retryable: true });
    expect(lost.sent("append")).toHaveLength(3);
    expect(readSessionSyncState(local.dir)).toMatchObject({ seq: 3 });

    const on = wire(w.h);
    const second = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 409"]);
    expect(on.sent("append")[0]!.body!.operationId).not.toBe(lost.sent("append")[0]!.body!.operationId as string);
    expect(second).toMatchObject({ kind: "synced", mode: "none", linesSent: 0, generation: 0, seq: 6 });
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(6);
  });

  test("stale counters with the Hub holding a prefix of the local archive: only the suffix is appended", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    const older = stateText(local.dir)!;
    local.write(turns(4));
    await upload(w, wire(w.h), local);
    writeFileSync(stateFile(local.dir), older);
    local.write(turns(7));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 409", "POST append 200"]);
    const [refused, accepted] = on.sent("append");
    expect(refused!.body).toMatchObject({ expectedNextSeq: 2 });
    expect(accepted!.body).toMatchObject({ expectedGeneration: 0, expectedNextSeq: 4 });
    expect(linesOf(accepted!).map((line) => line.content)).toEqual(["turn 4", "turn 5", "turn 6"]);
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 3, generation: 0, seq: 7 });
    expect((await expectHubEqualsLocal(w, local)).session.generation).toBe(0);
  });

  test("stale counters with the Hub holding other lines than the local archive: the archive is replaced", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    const older = stateText(local.dir)!;
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    writeFileSync(stateFile(local.dir), older);
    local.write([...turns(2), { role: "user", content: "another third turn" }, { role: "assistant", content: "and a fourth" }]);

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 409", "POST replace 200"]);
    expect(outcome).toMatchObject({ kind: "synced", mode: "replace", linesSent: 4, generation: 1, seq: 4 });
    const copy = await expectHubEqualsLocal(w, local);
    expect(copy.lines.map((line) => line.content)).toEqual(["turn 0", "turn 1", "another third turn", "and a fourth"]);
  });

  test("a stale generation after a replace: the Hub's counters are adopted and the suffix is appended", async () => {
    const local = localSession();
    local.write(turns(5));
    await upload(w, wire(w.h), local);
    const older = stateText(local.dir)!;
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    writeFileSync(stateFile(local.dir), older);
    local.write(turns(3));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST replace 409", "POST append 200"]);
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 1, generation: 1, seq: 3 });
    await expectHubEqualsLocal(w, local);
  });

  test("a writer that keeps moving the counters ends the call after three recoveries as a retryable failure", async () => {
    const local = localSession();
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    local.write(turns(4));

    const on = wire(w.h);
    // The same installation writes from elsewhere before each of the uploader's requests, through the Hub's own route.
    on.hooks.push(async (exchange) => {
      if (exchange.method !== "POST") return;
      const current = await reader(w).getSession(hubSessionId);
      const { title, provider, model, createdAt, updatedAt, messageCounts, compactionCount, git } = current;
      const answer = await w.h.call(syncedSessionReplacePath(w.projectId, hubSessionId), "POST", bearer(w.token.value), {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: current.generation, lines: [],
        context: { contextVersion: current.contextVersion + 1, lines: [] }, meta: { title, provider, model, createdAt, updatedAt, messageCounts, compactionCount, git },
      });
      expect(answer.status).toBe(200);
    });
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "failed", code: "stale-expectation", retryable: true });
    expect(on.mutations().map((exchange) => exchange.status)).toEqual([409, 409, 409, 409]);

    // Left alone, the next call converges.
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", seq: 4 });
    await expectHubEqualsLocal(w, local);
  });

  test("a deleted sync state file finds the same Hub session again and converges without a duplicate", async () => {
    const local = localSession();
    local.write(turns(4));
    await upload(w, wire(w.h), local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect(clearSessionSyncState(local.dir)).toBe(true);
    local.write(turns(5));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 200", "POST append 200"]);
    expect(on.sent("synced-sessions")[0]!.answer).toMatchObject({ created: false, session: { id: hubSessionId } });
    expect(linesOf(on.sent("append")[0]!).map((line) => line.content)).toEqual(["turn 4"]);
    expect(outcome).toMatchObject({ kind: "synced", hubSessionId, mode: "append", linesSent: 1, generation: 0, seq: 5 });
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(5);
  });

  test("a lost reply to the create request does not make a second Hub session", async () => {
    const local = localSession();
    local.write(turns(2));
    const on = wire(w.h);
    on.faults.push({ when: (exchange) => exchange.route === "synced-sessions", kind: "after", times: 1 });
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", linesSent: 2 });
    const creates = on.sent("synced-sessions");
    expect(creates.map((exchange) => exchange.status)).toEqual([201, 200]);
    expect((creates[1]!.answer!.session as SyncedSession).id).toBe((creates[0]!.answer!.session as SyncedSession).id);
    await expectHubEqualsLocal(w, local);
  });

  // ── Transport failures ────────────────────────────────────────────────────

  test("a Hub that cannot be reached is a retryable failure after three tries, and what the transport threw does not leak the token", async () => {
    const local = localSession();
    local.write(turns(2));
    const on = wire(w.h);
    on.faults.push({ when: () => true, kind: "before", times: 3, message: `could not send Authorization: Bearer ${w.token.value}` });
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "failed", code: "transport", retryable: true });
    expect(summaryOf(on)).toEqual(["GET settings -", "GET settings -", "GET settings -"]);
    expect(stateText(local.dir)).toBeUndefined();
    // One wait before each resend, none after the last try.
    expect(on.waits).toEqual([...TRANSPORT_RESEND_DELAYS_MS]);
  });

  test("the wait before a resend is jittered between half and one and a half times its value", async () => {
    const local = localSession();
    local.write(turns(2));
    const waitsWith = async (random: number): Promise<number[]> => {
      const on = wire(w.h);
      on.faults.push({ when: () => true, kind: "before", times: 3 });
      expect(await upload(w, on, local, { random: () => random })).toMatchObject({ kind: "failed", code: "transport" });
      return on.waits;
    };
    expect(TRANSPORT_RESEND_DELAYS_MS).toEqual([200, 800]);
    expect(await waitsWith(0)).toEqual([100, 400]);
    expect(await waitsWith(1)).toEqual([300, 1200]);
  });

  test("an answer that came and cannot be used is not asked for again: one request, no wait, a retryable failure", async () => {
    const local = localSession();
    local.write(turns(2));
    const on = wire(w.h);
    let requests = 0;
    // What a proxy in front of the Hub answers with: a page, with a success status.
    const proxy: HubSyncFetch = async () => {
      requests += 1;
      return new Response("<html>sign in</html>", { status: 200 });
    };
    const outcome = await upload(w, on, local, { fetch: proxy });
    expect(outcome).toMatchObject({ kind: "failed", code: "transport", retryable: true });
    expect((outcome as { message: string }).message).toContain("invalid-response");
    expect(requests).toBe(1);
    expect(on.waits).toEqual([]);
  });

  test("a request that never answers ends with the timeout and is a retryable failure", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    local.write(turns(3));
    const on = wire(w.h);
    on.faults.push({ when: (exchange) => exchange.route === "append", kind: "hang", times: 3 });
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "failed", code: "transport", retryable: true });
    expect((outcome as { message: string }).message).toContain("timeout");
    const appends = on.sent("append");
    expect(appends).toHaveLength(3);
    expect(new Set(appends.map((exchange) => exchange.body!.operationId)).size).toBe(1);
    expect(readSessionSyncState(local.dir)).toMatchObject({ seq: 2 });
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", linesSent: 1, seq: 3 });
  });

  test("one failed send is resent and the upload completes", async () => {
    const local = localSession();
    local.write(turns(2));
    const on = wire(w.h);
    on.faults.push({ when: (exchange) => exchange.route === "append", kind: "before", times: 2 });
    expect(await upload(w, on, local)).toMatchObject({ kind: "synced", linesSent: 2 });
    expect(on.sent("append").map((exchange) => exchange.status)).toEqual([undefined, undefined, 200]);
    await expectHubEqualsLocal(w, local);
  });

  // ── One upload of a session at a time ─────────────────────────────────────

  test("an upload, successful or failed, adds nothing to the session directory but the sync state file", async () => {
    const local = localSession();
    local.write(turns(2));
    const before = filesIn(local.dir);
    expect(before).not.toContain(SESSION_SYNC_STATE_FILE);
    const withState = [...before, SESSION_SYNC_STATE_FILE].sort();

    // Refused before anything is sent: the directory is untouched.
    const blocked = await upload(w, wire(w.h), local, { token: () => undefined });
    expect(blocked.kind).toBe("blocked");
    expect(filesIn(local.dir)).toEqual(before);

    // Failed half-way: the session exists on the Hub, the lines never arrive.
    const failing = wire(w.h);
    failing.faults.push({ when: (exchange) => exchange.route === "append", kind: "before", times: 100 });
    expect(await upload(w, failing, local)).toMatchObject({ kind: "failed", code: "transport" });
    expect(failing.sent("append").length).toBeGreaterThan(0);
    expect(filesIn(local.dir)).toEqual(withState);

    // While it runs the lock is held outside the session directory.
    const during: string[][] = [];
    const on = wire(w.h);
    on.hooks.push(async (exchange) => {
      if (exchange.route !== "append") return;
      expect(existsSync(lockOf(local.dir))).toBe(true);
      during.push(filesIn(local.dir));
    });
    expect(await upload(w, on, local)).toMatchObject({ kind: "synced", linesSent: 2 });
    expect(during).toEqual([withState]);
    expect(filesIn(local.dir)).toEqual(withState);
    expect(path.relative(local.dir, lockOf(local.dir)).startsWith("..")).toBe(true);
    expect(lockOf(local.dir).startsWith(path.join(DATA, "sync", "locks") + path.sep)).toBe(true);
  });

  test("while another process holds the session's lock the outcome is a retryable `busy` and nothing is sent", async () => {
    const local = localSession();
    local.write(turns(2));
    const lock = plantableLock(local.dir);
    writeFileSync(lock, "another-holder");
    const on = wire(w.h);
    expect(await upload(w, on, local)).toMatchObject({ kind: "failed", code: "busy", retryable: true });
    expect(on.log).toEqual([]);
    expect(readFileSync(lock, "utf8")).toBe("another-holder");
  });

  test("a lock left by a holder that stopped refreshing it is taken over", async () => {
    const local = localSession();
    local.write(turns(2));
    const lock = plantableLock(local.dir);
    writeFileSync(lock, "crashed-holder");
    const longAgo = new Date(Date.now() - 2 * UPLOAD_LOCK_STALE_MS);
    utimesSync(lock, longAgo, longAgo);
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", linesSent: 2 });
    expect(existsSync(lock)).toBe(false);
  });

  test("a running upload keeps its lock fresh, so a long upload is not taken for an abandoned one", async () => {
    const local = localSession();
    local.write(turns(2));
    const lock = plantableLock(local.dir);
    const longAgo = new Date(Date.now() - 2 * UPLOAD_LOCK_STALE_MS);
    const seen: number[] = [];
    const on = wire(w.h);
    on.hooks.push(async (exchange) => {
      if (exchange.route !== "append") return;
      // Mid-upload: the lock looks old, then the holder's refresh interval passes.
      utimesSync(lock, longAgo, longAgo);
      jest.advanceTimersByTime(UPLOAD_LOCK_HEARTBEAT_MS + 1);
      seen.push(statSync(lock).mtimeMs);
    });
    jest.useFakeTimers();
    try {
      expect(await upload(w, on, local)).toMatchObject({ kind: "synced", linesSent: 2 });
    } finally {
      jest.useRealTimers();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]!).toBeGreaterThan(longAgo.getTime() + UPLOAD_LOCK_STALE_MS);
  });

  test("the lock is refreshed before each request, without waiting for the refresh interval", async () => {
    const local = localSession();
    local.write(turns(2));
    const lock = plantableLock(local.dir);
    const longAgo = new Date(Date.now() - 2 * UPLOAD_LOCK_STALE_MS);
    const seen: number[] = [];
    const on = wire(w.h);
    on.hooks.push(async () => {
      // What the lock's time is when a request leaves; then it is made to look old for the next one.
      seen.push(statSync(lock).mtimeMs);
      utimesSync(lock, longAgo, longAgo);
    });
    expect(await upload(w, on, local)).toMatchObject({ kind: "synced", linesSent: 2 });
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 201", "POST append 200"]);
    expect(seen).toHaveLength(3);
    expect(seen.every((time) => time > longAgo.getTime() + UPLOAD_LOCK_STALE_MS)).toBe(true);
  });

  test("a holder whose lock was taken over mid-upload writes no state, leaves the other's lock alone and ends as `busy`", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    const before = stateText(local.dir);
    local.write(turns(5));

    const lock = plantableLock(local.dir);
    const on = wire(w.h);
    on.hooks.push(async (exchange) => {
      // While the append is on its way another process takes the lock, as it would after this one's lock went stale.
      if (exchange.route === "append") writeFileSync(lock, "the-new-holder");
    });
    const outcome = await upload(w, on, local);
    try {
      expect(outcome).toMatchObject({ kind: "failed", code: "busy", retryable: true });
      // The Hub accepted the lines; the receipt was not written over the state the new holder owns.
      expect(on.sent("append").map((exchange) => exchange.status)).toEqual([200]);
      expect(stateText(local.dir)).toBe(before);
      expect(readFileSync(lock, "utf8")).toBe("the-new-holder");
    } finally {
      rmSync(lock, { force: true });
    }

    // The next upload finds the Hub ahead of the state, adopts its counters and sends nothing twice.
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", linesSent: 0, seq: 5 });
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(5);
  });

  test("a holder whose lock was taken over records no stop either", async () => {
    const local = localSession();
    local.write(turns(2));
    const first = await upload(w, wire(w.h), local);
    const before = stateText(local.dir);
    expect((await w.h.call(syncedSessionPath(w.projectId, (first as { hubSessionId: string }).hubSessionId), "DELETE", bearer(w.token.value))).status).toBe(200);
    local.write(turns(3));

    const lock = plantableLock(local.dir);
    const on = wire(w.h);
    on.hooks.push(async (exchange) => {
      if (exchange.route === "append") writeFileSync(lock, "the-new-holder");
    });
    const outcome = await upload(w, on, local);
    try {
      expect(on.sent("append").map((exchange) => exchange.status)).toEqual([410]);
      expect(outcome).toMatchObject({ kind: "failed", code: "busy", retryable: true });
      expect(stateText(local.dir)).toBe(before);
    } finally {
      rmSync(lock, { force: true });
    }
    // With the lock its own again the refusal is recorded.
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "stopped", code: "session-deleted" });
  });

  // ── Sessions that cannot be read, and bindings that changed ───────────────

  test("a session whose files cannot be read is `unreadable` and nothing of it is sent", async () => {
    const local = localSession();
    const missing = path.join(local.dir, "..", randomUUID());
    const gone = wire(w.h);
    expect(await upload(w, gone, { dir: missing })).toMatchObject({ kind: "unreadable" });
    expect(gone.mutations()).toEqual([]);
    expect(existsSync(missing)).toBe(false);

    const empty = path.join(local.dir, "..", randomUUID());
    mkdirSync(empty);
    const on = wire(w.h);
    expect(await upload(w, on, { dir: empty })).toMatchObject({ kind: "unreadable" });
    expect(on.mutations()).toEqual([]);
  });

  test("a sync state that names another Hub or another project is `binding-changed` and no request is made", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    local.write(turns(3));
    const before = stateText(local.dir);

    for (const binding of [{ url: "https://other-hub.example", projectId: w.projectId }, { url: origin, projectId: w.otherProjectId }]) {
      const on = wire(w.h);
      const outcome = await upload(w, on, local, { binding });
      expect(outcome).toMatchObject({ kind: "blocked", reason: "binding-changed" });
      expect((outcome as { message: string }).message).toContain("another Hub");
      expect(on.log).toEqual([]);
    }
    expect(stateText(local.dir)).toBe(before!);
    // A trailing slash is the same Hub.
    expect(await upload(w, wire(w.h), local, { binding: { url: `${origin}/`, projectId: w.projectId } })).toMatchObject({ kind: "synced", linesSent: 1 });
  });

  // ── Single writer (5.3) ───────────────────────────────────────────────────

  test("a second installation gets its own Hub session, and cannot append to the first one's", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    const firstState = stateText(local.dir)!;
    const firstId = readSessionSyncState(local.dir)!.hubSessionId;

    clearSessionSyncState(local.dir);
    const second = wire(w.h);
    const own = await upload(w, second, local, { installationId: "installation-two" });
    expect(own).toMatchObject({ kind: "synced", linesSent: 2 });
    expect(second.sent("synced-sessions")[0]!.answer).toMatchObject({ created: true });
    const secondId = readSessionSyncState(local.dir)!.hubSessionId;
    expect(secondId).not.toBe(firstId);
    expect((await hubCopy(w, secondId)).session.origin.installationId).toBe("installation-two");

    writeFileSync(stateFile(local.dir), firstState);
    local.write(turns(3));
    const refused = wire(w.h);
    const outcome = await upload(w, refused, local, { installationId: "installation-two" });
    expect(outcome).toMatchObject({ kind: "blocked", reason: "not-origin-installation" });
    expect(summaryOf(refused)).toEqual(["GET settings 200", "POST append 403"]);
    expect((await hubCopy(w, firstId)).lines).toHaveLength(2);
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", hubSessionId: firstId, linesSent: 1 });
  });

  // ── Tokens (AC13) ─────────────────────────────────────────────────────────

  test("with no token the outcome is `token-missing` and no request is made", async () => {
    const local = localSession();
    local.write(turns(2));
    for (const absent of [undefined, ""]) {
      const on = wire(w.h);
      expect(await upload(w, on, local, { token: () => absent })).toMatchObject({ kind: "blocked", reason: "token-missing" });
      expect(on.log).toEqual([]);
    }
    expect(stateText(local.dir)).toBeUndefined();
  });

  test("the operator bootstrap token and the agent token are shared credentials: `personal-identity-required`, and no session data is sent", async () => {
    const local = localSession();
    local.write(turns(2));
    for (const shared of [w.h.config.operatorToken, w.h.config.agentToken]) {
      const on = wire(w.h);
      const outcome = await upload(w, on, local, { token: () => shared });
      expect(outcome).toMatchObject({ kind: "blocked", reason: "personal-identity-required" });
      expect(summaryOf(on)).toEqual(["GET settings 200"]);
    }
    expect(stateText(local.dir)).toBeUndefined();
  });

  test("a revoked personal token is `token-rejected`", async () => {
    const local = localSession();
    local.write(turns(2));
    const revoked = await w.h.createValue(w.person, { name: "to be revoked" });
    expect((await w.h.call(personalTokenPath(revoked.id), "DELETE", w.person.headers)).status).toBe(200);
    const on = wire(w.h);
    expect(await upload(w, on, local, { token: () => revoked.value })).toMatchObject({ kind: "blocked", reason: "token-rejected" });
    expect(summaryOf(on)).toEqual(["GET settings 401"]);
  });

  test("a personal token narrowed to another project is `project-scope-denied`", async () => {
    const local = localSession();
    local.write(turns(2));
    const narrowed = await w.h.createValue(w.person, { name: "narrowed", projectIds: [w.otherProjectId] });
    const on = wire(w.h);
    expect(await upload(w, on, local, { token: () => narrowed.value })).toMatchObject({ kind: "blocked", reason: "project-scope-denied" });
    expect(summaryOf(on)).toEqual(["GET settings 403"]);
  });
});

// ── Chunked uploads (AC14) ──────────────────────────────────────────────────

describe("upload in chunks under a small request limit", () => {
  const MAX_REQUEST_BYTES = 2400;
  let w: World;
  beforeAll(async () => { w = await world("uploader-chunks-", () => ({ sessionSync: { maxRequestBytes: MAX_REQUEST_BYTES } })); });
  afterAll(() => w?.h.close());

  /** A compacted session: a long archive and a context window of two lines. */
  const compacted = (local: Local, count: number, label = "turn"): void => {
    const archive = turns(count, label);
    local.write(archive, archive.slice(-2));
  };

  test("a large archive is sent in several requests, each under the limit, and the Hub ends with a completed upload", async () => {
    const local = localSession();
    compacted(local, 70);
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 70, contextSent: true, generation: 0, seq: 70 });

    const appends = on.sent("append");
    expect(appends.length).toBeGreaterThanOrEqual(3);
    expect(appends.every((exchange) => exchange.status === 200 && exchange.bytes <= MAX_REQUEST_BYTES)).toBe(true);
    expect(appends.slice(0, -1).every((exchange) => exchange.body!.more === true)).toBe(true);
    expect(appends.at(-1)!.body!.more).toBeUndefined();
    expect(appends.every((exchange) => typeof exchange.body!.resultPrefixDigest === "string")).toBe(true);
    // Each chunk expects what the receipt before it said.
    for (const [index, exchange] of appends.entries()) {
      if (index === 0) continue;
      const previous = (appends[index - 1]!.answer!.receipt) as { nextSeq: number; prefixDigest: string; uploadComplete: boolean };
      expect(exchange.body).toMatchObject({ expectedNextSeq: previous.nextSeq, expectedPrefixDigest: previous.prefixDigest });
      expect(previous.uploadComplete).toBe(false);
    }
    // The metadata goes with the last chunk only.
    expect(appends.map((exchange) => exchange.body!.meta !== undefined)).toEqual([...appends.slice(0, -1).map(() => false), true]);
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(70);
  });

  test("an upload interrupted after the first chunk resumes from the last acknowledged line without duplicates", async () => {
    const local = localSession();
    compacted(local, 70);
    const cut = wire(w.h);
    cut.faults.push({ when: (exchange) => exchange.route === "append" && (exchange.body!.expectedNextSeq as number) > 0, kind: "before", times: 3 });
    expect(await upload(w, cut, local)).toMatchObject({ kind: "failed", code: "transport", retryable: true });
    const acknowledged = (cut.sent("append")[0]!.answer!.receipt as { nextSeq: number }).nextSeq;
    expect(acknowledged).toBeGreaterThan(0);
    expect(acknowledged).toBeLessThan(70);
    // The state was written after the first receipt, before the second chunk failed.
    const state = readSessionSyncState(local.dir)!;
    expect(state.seq).toBe(acknowledged);
    expect((await hubCopy(w, state.hubSessionId)).session).toMatchObject({ nextSeq: acknowledged, uploadComplete: false });

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 70 - acknowledged, seq: 70 });
    expect(on.sent("synced-sessions")).toEqual([]);
    expect(on.sent("append")[0]!.body).toMatchObject({ expectedNextSeq: acknowledged });
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(70);
  });

  test("a replace is chunked too: the first request carries the context and the metadata, appends follow", async () => {
    const local = localSession();
    compacted(local, 4);
    await upload(w, wire(w.h), local);
    compacted(local, 60, "second take");

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "synced", mode: "replace", linesSent: 60, generation: 1, seq: 60 });
    const [replace] = on.sent("replace");
    expect(replace!.body).toMatchObject({ expectedGeneration: 0, more: true, context: { contextVersion: 2 }, meta: { messageCounts: { archive: 60 } } });
    expect(replace!.bytes).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
    expect(on.sent("append").length).toBeGreaterThanOrEqual(1);
    expect(on.sent("append").every((exchange) => exchange.body!.context === undefined && exchange.body!.expectedGeneration === 1)).toBe(true);
    expect((await expectHubEqualsLocal(w, local)).session.generation).toBe(1);
  });

  test("an interrupted upload whose remaining lines were then removed locally is completed with a closing request", async () => {
    const local = localSession();
    compacted(local, 4);
    await upload(w, wire(w.h), local);
    const archive = turns(60, "second take");
    const window = archive.slice(-2);
    local.write(archive, window);
    const cut = wire(w.h);
    cut.faults.push({ when: (exchange) => exchange.route === "append", kind: "before", times: 3 });
    expect(await upload(w, cut, local)).toMatchObject({ kind: "failed", code: "transport" });
    const state = readSessionSyncState(local.dir)!;
    expect(state).toMatchObject({ generation: 1 });
    expect((await hubCopy(w, state.hubSessionId)).session.uploadComplete).toBe(false);

    // The local archive now ends exactly where the Hub's does, with the same context: nothing is missing but the completion.
    local.write(archive.slice(0, state.seq), window);
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "GET session 200", "POST append 200"]);
    expect(on.sent("append")[0]!.body).toMatchObject({ lines: [], expectedNextSeq: state.seq });
    expect(on.sent("append")[0]!.body!.more).toBeUndefined();
    expect(outcome).toMatchObject({ kind: "synced", mode: "append", linesSent: 0, seq: state.seq });
    await expectHubEqualsLocal(w, local);
  });

  test("a context window that fits no request stops the session before any line is sent", async () => {
    const local = localSession();
    local.write(turns(70));
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    const { message } = outcome as { message: string };
    expect(message).toContain("request-bytes");
    expect(message).toContain(`the maximum is ${MAX_REQUEST_BYTES}`);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 201"]);
    expect(readSessionSyncState(local.dir)!.stopped).toMatchObject({ code: "sync-limit-exceeded", message });
  });
});

// ── Limits (AC8) ────────────────────────────────────────────────────────────

describe("limits", () => {
  let w: World;
  beforeAll(async () => { w = await world("uploader-limits-", () => ({ sessionSync: { maxLineBytes: 600, maxArchiveLines: 5 } })); });
  afterAll(() => w?.h.close());

  const noLineLeft = async (on: Wire, local: Local): Promise<void> => {
    expect(on.sent("append")).toEqual([]);
    expect(on.sent("replace")).toEqual([]);
    expect(on.sent("context")).toEqual([]);
    const copy = await hubCopy(w, readSessionSyncState(local.dir)!.hubSessionId);
    expect(copy.lines).toEqual([]);
    expect(copy.context).toBeUndefined();
  };

  test("a line over the line limit stops the session before any line is sent, naming the limit, its maximum, the actual size and the line", async () => {
    const local = localSession();
    const long = turns(3);
    long[1] = { role: "assistant", content: "x".repeat(900) };
    local.write(long);
    const actual = Buffer.byteLength(JSON.stringify(serializeSessionForUpload(local.dir).archive.lines[1]), "utf8");
    expect(actual).toBeGreaterThan(900);

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    const { message } = outcome as { message: string };
    expect(message).toContain("archive line 1");
    expect(message).toContain("line-bytes");
    expect(message).toContain("the maximum is 600");
    expect(message).toContain(`the actual value is ${actual}`);
    expect(readSessionSyncState(local.dir)!.stopped).toEqual({ code: "sync-limit-exceeded", message, at: new Date(w.h.now()).toISOString() });
    await noLineLeft(on, local);
    // The long line is still whole on the machine.
    expect(serializeSessionForUpload(local.dir).archive.lines[1]!.content).toBe("x".repeat(900));
  });

  test("a context line over the line limit stops the session and says it is a context line", async () => {
    const local = localSession();
    local.write(turns(3), [{ role: "user", content: "y".repeat(900) }]);
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(outcome).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    expect((outcome as { message: string }).message).toContain("context line 0");
    await noLineLeft(on, local);
  });

  test("an archive over the archive limit stops; later calls send nothing; an explicit retry tries once and succeeds when the session fits", async () => {
    const local = localSession();
    local.write(turns(6));
    const first = wire(w.h);
    const outcome = await upload(w, first, local);
    expect(outcome).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    const { message } = outcome as { message: string };
    expect(message).toContain("archive-lines");
    expect(message).toContain("the maximum is 5");
    expect(message).toContain("the actual value is 6");
    await noLineLeft(first, local);
    const stopped = stateText(local.dir)!;
    expect(readSessionSyncState(local.dir)!.stopped).toMatchObject({ code: "sync-limit-exceeded", message });

    // Stopped: the outcome repeats the stop, no request is made and the stop record stays as it is.
    const idle = wire(w.h);
    expect(await upload(w, idle, local)).toEqual({ kind: "stopped", code: "sync-limit-exceeded", message });
    expect(idle.log).toEqual([]);
    expect(stateText(local.dir)).toBe(stopped);

    // An explicit retry tries once; still too long, so it stops again.
    const retry = wire(w.h);
    expect(await upload(w, retry, local, { retryStopped: true })).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    expect(summaryOf(retry)).toEqual(["GET settings 200"]);
    expect(readSessionSyncState(local.dir)!.stopped).toBeDefined();

    // A retry that does not get through leaves the session stopped: the stop record survives every state write of the attempt.
    local.write(turns(4));
    const cut = wire(w.h);
    cut.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 3 });
    expect(await upload(w, cut, local, { retryStopped: true })).toMatchObject({ kind: "failed", code: "transport" });
    expect(cut.sent("append")).toHaveLength(3);
    expect(readSessionSyncState(local.dir)!.stopped).toMatchObject({ code: "sync-limit-exceeded", message });
    const stillStopped = wire(w.h);
    expect(await upload(w, stillStopped, local)).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    expect(stillStopped.log).toEqual([]);

    // The next retry learns the Hub's counters and writes them, then fails: the stop record is carried through that write.
    local.write(turns(5));
    const again = wire(w.h);
    again.faults.push({ when: (exchange) => exchange.route === "append" && exchange.body!.expectedNextSeq === 4, kind: "before", times: 3 });
    expect(await upload(w, again, local, { retryStopped: true })).toMatchObject({ kind: "failed", code: "transport" });
    // The Hub tests the archive length before the expectations: 4 lines held + 5 sent reads as 9, so the counters are read first.
    expect(summaryOf(again)).toEqual(["GET settings 200", "POST append 413", "GET session 200", "POST append -", "POST append -", "POST append -"]);
    expect(readSessionSyncState(local.dir)).toMatchObject({ seq: 4, stopped: { code: "sync-limit-exceeded", message } });

    // Once the Hub answers, the explicit retry converges and the stop is gone.
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "stopped" });
    expect(await upload(w, wire(w.h), local, { retryStopped: true })).toMatchObject({ kind: "synced", linesSent: 1, seq: 5 });
    await expectHubEqualsLocal(w, local);
  });
});

describe("a limit refusal caused by counters that are behind", () => {
  let w: World;
  beforeAll(async () => { w = await world("uploader-limit-stale-", () => ({ sessionSync: { maxArchiveLines: 5 } })); });
  afterAll(() => w?.h.close());

  test("is not a stop: the Hub's counters are adopted and the upload converges", async () => {
    const local = localSession();
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    local.write(turns(5));
    const lost = wire(w.h);
    lost.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 3 });
    expect(await upload(w, lost, local)).toMatchObject({ kind: "failed", code: "transport" });
    expect(readSessionSyncState(local.dir)).toMatchObject({ seq: 3 });

    // The Hub holds all 5 lines; the state says 3. The append of 2 reads as 7 lines on the Hub, over the limit of 5.
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 413", "GET session 200"]);
    expect(on.sent("append")[0]!.answer).toMatchObject({ error: { code: "sync-limit-exceeded", limit: { kind: "archive-lines", max: 5, actual: 7 } } });
    expect(outcome).toMatchObject({ kind: "synced", mode: "none", linesSent: 0, seq: 5 });
    expect((await expectHubEqualsLocal(w, local)).lines).toHaveLength(5);
  });
});

describe("the Hub's storage budget of one person", () => {
  const BUDGET = 2000;
  let w: World;
  beforeAll(async () => { w = await world("uploader-budget-", () => ({ sessionSync: { maxOwnerBytes: BUDGET } })); });
  afterAll(() => w?.h.close());

  test("a Hub refusal for the budget stops the session with the Hub's limit in the reason, and nothing more is sent", async () => {
    const local = localSession();
    local.write(turns(40));
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    // After the refusal the Hub's counters are read once, to rule out that stale counters caused it; no part of the upload follows.
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 201", "POST append 413", "GET session 200"]);
    const refusal = (on.sent("append")[0]!.answer!.error as { limit: { kind: string; max: number; actual: number } }).limit;
    expect(refusal).toMatchObject({ kind: "owner-bytes", max: BUDGET });
    expect(outcome).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    const { message } = outcome as { message: string };
    expect(message).toContain("owner-bytes");
    expect(message).toContain(`the maximum is ${BUDGET}`);
    expect(message).toContain(`the actual value is ${refusal.actual}`);
    const state = readSessionSyncState(local.dir)!;
    expect(state.stopped).toMatchObject({ code: "sync-limit-exceeded", message });
    expect((await hubCopy(w, state.hubSessionId)).lines).toEqual([]);

    const idle = wire(w.h);
    expect(await upload(w, idle, local)).toMatchObject({ kind: "stopped", code: "sync-limit-exceeded" });
    expect(idle.log).toEqual([]);
  });
});

// ── Deletion (AC7) ──────────────────────────────────────────────────────────

describe("a Hub copy that was deleted", () => {
  let w: World;
  beforeAll(async () => { w = await world("uploader-deleted-"); });
  afterAll(() => w?.h.close());

  const listed = async (): Promise<string[]> => {
    const answer = await w.h.call(syncedSessionsListPath(w.projectId), "GET", bearer(w.token.value));
    return ((await answer.json()) as { sessions: SyncedSession[] }).sessions.map((session) => session.id);
  };

  test("after the owner deleted it the upload stops for good: a stop record, no request on later calls, and no retry", async () => {
    const local = localSession();
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect((await w.h.call(syncedSessionPath(w.projectId, hubSessionId), "DELETE", bearer(w.token.value))).status).toBe(200);
    local.write(turns(4));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 410"]);
    expect(outcome).toMatchObject({ kind: "stopped", code: "session-deleted" });
    const { message } = outcome as { message: string };
    expect(message).toContain("deleted by its owner");
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId, seq: 3, stopped: { code: "session-deleted", message } });
    const stopped = stateText(local.dir)!;

    for (const retryStopped of [false, true]) {
      const idle = wire(w.h);
      expect(await upload(w, idle, local, { retryStopped })).toEqual({ kind: "stopped", code: "session-deleted", message });
      expect(idle.log).toEqual([]);
      expect(stateText(local.dir)).toBe(stopped);
    }
    expect(await listed()).not.toContain(hubSessionId);
  });

  test("with the sync state lost as well, the session is not created again: the create request is refused and the stop is recorded", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect((await w.h.call(syncedSessionPath(w.projectId, hubSessionId), "DELETE", bearer(w.token.value))).status).toBe(200);
    clearSessionSyncState(local.dir);
    const sessionsBefore = await listed();

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 410"]);
    expect(outcome).toMatchObject({ kind: "stopped", code: "session-deleted" });
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubUrl: origin, hubProjectId: w.projectId, hubSessionId, stopped: { code: "session-deleted" } });
    expect(await listed()).toEqual(sessionsBefore);

    const idle = wire(w.h);
    expect(await upload(w, idle, local, { retryStopped: true })).toMatchObject({ kind: "stopped", code: "session-deleted" });
    expect(idle.log).toEqual([]);
  });
});

describe("a Hub copy deleted by retention", () => {
  let w: World;
  beforeAll(async () => { w = await world("uploader-retention-"); });
  afterAll(() => w?.h.close());

  test("after the retention sweep deleted it the upload stops for good, naming retention", async () => {
    const local = localSession();
    local.write(turns(3));
    await upload(w, wire(w.h), local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect((await w.h.call(hubSessionSyncSettingsPath(), "POST", w.operator, { retentionDays: 30 })).status).toBe(200);
    w.h.advance(31 * DAY_MS);
    w.h.reopen(); // the sweep runs when the application starts
    local.write(turns(4));

    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 410"]);
    expect(on.sent("append")[0]!.answer).toMatchObject({ error: { code: "session-deleted", tombstone: { id: hubSessionId, deletedBy: "retention" } } });
    expect(outcome).toMatchObject({ kind: "stopped", code: "session-deleted" });
    expect((outcome as { message: string }).message).toContain("retention");
    expect(readSessionSyncState(local.dir)!.stopped).toMatchObject({ code: "session-deleted" });

    for (const retryStopped of [false, true]) {
      const idle = wire(w.h);
      expect(await upload(w, idle, local, { retryStopped })).toMatchObject({ kind: "stopped", code: "session-deleted" });
      expect(idle.log).toEqual([]);
    }
  });
});

// ── Other people, and a Hub that does not know the session ─────────────────

describe("refusals for who is asking and what is asked for", () => {
  let w: World;
  let member: { id: string; value: string };
  beforeAll(async () => {
    w = await world("uploader-people-");
    member = await w.h.createValue(await w.h.signIn({ sub: "person-b", email: "other@example.com" }), { name: "member laptop" });
  });
  afterAll(() => w?.h.close());

  test("a session of another person is `not-owner`, and nothing is written to it", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect((await w.h.call(syncedSessionVisibilityPath(w.projectId, hubSessionId), "POST", bearer(w.token.value), { visibility: "project" })).status).toBe(200);
    local.write(turns(3));

    const on = wire(w.h);
    const outcome = await upload(w, on, local, { token: () => member.value });
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 403"]);
    expect(outcome).toMatchObject({ kind: "blocked", reason: "not-owner" });
    expect((await hubCopy(w, hubSessionId)).lines).toHaveLength(2);
    expect(readSessionSyncState(local.dir)!.stopped).toBeUndefined();
  });

  test("a person removed from the Hub's roles is `access-denied`", async () => {
    const local = localSession();
    local.write(turns(2));
    w.h.roles([{ email: "owner@example.com", role: "operator" }]);
    try {
      const on = wire(w.h);
      expect(await upload(w, on, local, { token: () => member.value })).toMatchObject({ kind: "blocked", reason: "access-denied" });
      expect(summaryOf(on)).toEqual(["GET settings 403"]);
    } finally {
      w.h.roles([{ email: "owner@example.com", role: "operator" }, { email: "other@example.com", role: "operator" }]);
    }
  });

  test("a Hub session id the Hub does not know is a failure that a retry repeats; the session is not created again under another id", async () => {
    const local = localSession();
    local.write(turns(2));
    writeSessionSyncState(local.dir, { hubUrl: origin, hubProjectId: w.projectId, hubSessionId: randomUUID(), generation: 0, seq: 0, contextVersion: 0, prefixDigest: "e".repeat(64) });
    const on = wire(w.h);
    const outcome = await upload(w, on, local);
    expect(summaryOf(on)).toEqual(["GET settings 200", "POST replace 404"]);
    expect(outcome).toMatchObject({ kind: "failed", code: "not-found", retryable: false });
  });
});

describe("a Hub that is shut down", () => {
  test("its refusal is a retryable failure", async () => {
    const w = await world("uploader-closed-");
    try {
      const local = localSession();
      local.write(turns(2));
      w.h.app.close();
      const on = wire(w.h);
      const outcome = await upload(w, on, local);
      expect(on.log.map((exchange) => exchange.status)).toEqual([503]);
      expect(outcome).toMatchObject({ kind: "failed", code: "closed", retryable: true });
    } finally {
      w.h.close();
    }
  });
});

// ── Sync disabled by the administrator (AC9) ────────────────────────────────

describe("sync disabled by the administrator", () => {
  let w: World;
  beforeAll(async () => { w = await world("uploader-disabled-"); });
  afterAll(() => w?.h.close());

  const setHub = async (enabled: boolean): Promise<void> => {
    expect((await w.h.call(hubSessionSyncSettingsPath(), "POST", w.operator, { enabled })).status).toBe(200);
  };
  const setProject = async (enabled: boolean): Promise<void> => {
    expect((await w.h.call(projectSessionSyncSettingsPath(w.projectId), "POST", w.operator, { enabled })).status).toBe(200);
  };

  test("disabled for the Hub: blocked with that reason, and no session data is sent", async () => {
    const local = localSession();
    local.write(turns(2));
    await setHub(false);
    try {
      const on = wire(w.h);
      const outcome = await upload(w, on, local);
      expect(outcome).toMatchObject({ kind: "blocked", reason: "sync-disabled-hub" });
      expect((outcome as { message: string }).message).toContain("for this Hub by");
      expect(summaryOf(on)).toEqual(["GET settings 200"]);
      expect(stateText(local.dir)).toBeUndefined();
    } finally {
      await setHub(true);
    }
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", linesSent: 2 });
  });

  test("disabled for the project: blocked with that reason, and no session data is sent", async () => {
    const local = localSession();
    local.write(turns(2));
    await setProject(false);
    try {
      const on = wire(w.h);
      const outcome = await upload(w, on, local);
      expect(outcome).toMatchObject({ kind: "blocked", reason: "sync-disabled-project" });
      expect((outcome as { message: string }).message).toContain("Hub project");
      expect(summaryOf(on)).toEqual(["GET settings 200"]);
    } finally {
      await setProject(true);
    }
  });

  test("the Hub holds as many sessions of this person as it allows: blocked with its own reason, said in words, not stopped and not asked again in the call", async () => {
    const local = localSession();
    local.write(turns(2));
    const on = wire(w.h);
    let creates = 0;
    // What the Hub answers to a create past the per-person bound: 413, this code, no limit detail.
    const atTheBound: HubSyncFetch = async (input, init) => {
      if (init.method === "POST" && new URL(input).pathname.endsWith("/synced-sessions")) {
        creates += 1;
        return Response.json(
          { error: { code: "quota-exceeded", message: "This person already holds as many synced sessions as one person may hold on this Hub" } },
          { status: 413 },
        );
      }
      return on.fetch(input, init);
    };

    const outcome = await upload(w, on, local, { fetch: atTheBound });

    expect(outcome).toMatchObject({ kind: "blocked", reason: "session-quota-reached" });
    const { message } = outcome as { message: string };
    expect(message).toContain("as many synced sessions of yours as one person may hold");
    expect(message).toContain("deleted ones included");
    expect(message).toContain("Deleting a session does not free room");
    expect(message).not.toContain("Delete sessions you no longer need");
    const action = blockedAction("session-quota-reached", "KERYX_HUB_TOKEN");
    expect(action).toContain("does not free room");
    expect(action).toContain("Hub operator");
    expect(creates).toBe(1);
    expect(on.waits).toEqual([]);
    // Nothing is recorded against the session: it is tried again on the next sync.
    expect(stateText(local.dir)).toBeUndefined();
    expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", linesSent: 2 });
  });

  test("disabled between the settings read and the upload: the Hub's refusal is blocked with the matching reason and the session is not stopped", async () => {
    for (const [disable, reason] of [[setProject, "sync-disabled-project"], [setHub, "sync-disabled-hub"]] as const) {
      const local = localSession();
      local.write(turns(2));
      await upload(w, wire(w.h), local);
      local.write(turns(3));
      const on = wire(w.h);
      on.hooks.push(async (exchange) => { if (exchange.route === "append") await disable(false); });
      try {
        const outcome = await upload(w, on, local);
        // The side is read from the settings, once more, after the refusal.
        expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 403", "GET settings 200"]);
        expect(outcome).toMatchObject({ kind: "blocked", reason });
        expect(readSessionSyncState(local.dir)).toMatchObject({ seq: 2 });
        expect(readSessionSyncState(local.dir)!.stopped).toBeUndefined();
      } finally {
        await disable(true);
      }
      expect(await upload(w, wire(w.h), local)).toMatchObject({ kind: "synced", linesSent: 1 });
    }
  });

  test("disabled on creating the session: the same re-read names the side", async () => {
    const local = localSession();
    local.write(turns(2));
    const on = wire(w.h);
    on.hooks.push(async (exchange) => { if (exchange.route === "synced-sessions") await setProject(false); });
    try {
      expect(await upload(w, on, local)).toMatchObject({ kind: "blocked", reason: "sync-disabled-project" });
      expect(summaryOf(on)).toEqual(["GET settings 200", "POST create 403", "GET settings 200"]);
      expect(stateText(local.dir)).toBeUndefined();
    } finally {
      await setProject(true);
    }
  });

  const settingsReads = (on: Wire): number => on.log.filter((exchange) => exchange.route === "settings").length;

  test("when the settings cannot be read after the refusal the reason is the neutral one", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    local.write(turns(3));
    const on = wire(w.h);
    on.hooks.push(async (exchange) => { if (exchange.route === "append") await setHub(false); });
    on.faults.push({ when: (exchange) => exchange.route === "settings" && settingsReads(on) > 1, kind: "before", times: 100 });
    try {
      const outcome = await upload(w, on, local);
      expect(outcome).toMatchObject({ kind: "blocked", reason: "sync-disabled" });
      expect((outcome as { message: string }).message).not.toContain("for this Hub by");
      expect((outcome as { message: string }).message).not.toContain("Hub project");
      // One more read, not a retry loop.
      expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 403", "GET settings -"]);
      expect(readSessionSyncState(local.dir)!.stopped).toBeUndefined();
    } finally {
      await setHub(true);
    }
  });

  test("when the settings read enabled again after the refusal the reason is the neutral one", async () => {
    const local = localSession();
    local.write(turns(2));
    await upload(w, wire(w.h), local);
    local.write(turns(3));
    const on = wire(w.h);
    on.hooks.push(async (exchange) => {
      if (exchange.route === "append") await setProject(false);
      if (exchange.route === "settings" && settingsReads(on) > 1) await setProject(true);
    });
    try {
      expect(await upload(w, on, local)).toMatchObject({ kind: "blocked", reason: "sync-disabled" });
      expect(summaryOf(on)).toEqual(["GET settings 200", "POST append 403", "GET settings 200"]);
      expect(readSessionSyncState(local.dir)).toMatchObject({ seq: 2 });
    } finally {
      await setProject(true);
    }
  });
});
