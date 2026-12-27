// Session sync from end to end (hub-session-sync P2b): the session store, the
// turn signal, the sender, the uploader and the wire, against the real Hub
// application in this process, read back through the Hub's own routes and from
// the bytes of its database.
//
// No Hub answer is invented. A fault is put around the transport only: a request
// the Hub never sees, a reply lost after the Hub processed the request, a request
// that never answers, a Hub restarted between a request and its retry. The clock
// and the timers are the test's; nothing here sleeps.
//
// The "(ACn)" labels are the acceptance criteria of flow 531, not the
// specification's: AC6 = spec AC-7, AC7 = AC-14, AC9 = AC-27, AC10 = AC-28,
// AC11 = AC-29; AC13, AC14 and AC17 have no specification number.
//
// Every sender of this process hears every signal, as there is one signal bus.
// An installation only knows the binding of its own checkout, so a signal of
// another installation's session is nothing to it.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sessionsSyncCommand } from "../../commands/sessions-sync";
import type { NormalizedMessage } from "../../harness/provider/types";
import type { HubServerConfig } from "../../hub/server";
import {
  hubSessionSyncSettingsPath,
  projectSessionSyncSettingsPath,
  syncedSessionArchivePath,
  syncedSessionContextPath,
  syncedSessionPath,
  syncedSessionsListPath,
  type ContextResponse,
  type SessionLine,
  type SessionTombstone,
  type SyncedSession,
} from "../../hub/session-sync/contract";
import { bearer, createSyncHarness, origin, type Person, type SyncHarness } from "../../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../../security/entropy-gate";
import { sessionLeasePath } from "../lease";
import { createSession, persistHistory, type SessionHandle } from "../store";
import { canonicalLine, prefixDigest } from "./canonical";
import { buildSyncFixtureSession } from "./fixture.test-support";
import { HubSyncClient } from "./hub-client";
import { OUTBOX_BACKOFF_CAP_MS, listOutboxEntries, readOutboxEntry, type OutboxEntry } from "./outbox";
import { startSessionSyncSender, type SessionSyncBinding, type SessionSyncSender } from "./sender";
import { FakeTimers, patchSummary, syncWire, turns, until, type Wire, type WireExchange } from "./sender.test-support";
import { emitSessionSyncSignal, type SessionSyncSignalType } from "./signal";
import { SESSION_SYNC_STATE_FILE, readInstallationId, readSessionSyncState, writeSessionSyncState } from "./state";
import { serializeSessionForUpload } from "./upload-serializer";
import { sessionSyncLockPath, type UploadOutcome } from "./uploader";

const FLUSH_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ── The Hub and the two people on it ────────────────────────────────────────

type Member = { person: Person; token: string };

type World = {
  h: SyncHarness;
  projectId: string;
  operator: Record<string, string>;
  /** The person most scenarios upload as. */
  owner: Member;
  /** A second person with access to the same Hub project. */
  other: Member;
};

const worlds: World[] = [];

/** A Hub of its own for one test: nothing one scenario does to the Hub's settings or clock reaches another. */
async function hub(prefix: string, config?: (directory: string) => Partial<HubServerConfig>): Promise<World> {
  const h = createSyncHarness({ prefix, ...(config !== undefined ? { config } : {}) });
  const member = async (claims?: Record<string, unknown>): Promise<Member> => {
    const person = await h.signIn(claims);
    return { person, token: (await h.createValue(person)).value };
  };
  const owner = await member();
  const other = await member({ sub: "person-b", email: "other@example.com" });
  const created = await h.call("/hub/v1/projects", "POST", { ...owner.person.headers, "Idempotency-Key": randomUUID() }, { name: "Integration" });
  expect(created.status).toBeLessThan(300);
  const world: World = { h, projectId: ((await created.json()) as { id: string }).id, operator: bearer(h.config.operatorToken), owner, other };
  worlds.push(world);
  return world;
}

// ── An installation: a data directory, a checkout, an environment, a sender ──

type Installation = {
  readonly name: string;
  readonly member: Member;
  /** Everything this installation wrote lives under it. */
  readonly root: string;
  readonly dataDir: string;
  readonly cwd: string;
  readonly label: string;
  /** The variable its binding names; the token is read from `env` under this name and nowhere else. */
  readonly tokenEnv: string;
  readonly env: Record<string, string | undefined>;
  readonly wire: Wire;
  readonly bindings: Map<string, SessionSyncBinding>;
  readonly outcomes: UploadOutcome[];
  /** The Hub's clock: one clock for the Hub and every installation. */
  readonly now: () => Date;
  timers: FakeTimers;
  sender: SessionSyncSender;
  bind(mode: SessionSyncBinding["mode"]): void;
  /** The process ends and a new one starts on the same data directory: a NEW sender, new timers, the same wire. */
  restart(): Promise<void>;
};

const installations: Installation[] = [];
const roots: string[] = [];

function install(
  w: World,
  options: { name: string; member?: Member; mode?: SessionSyncBinding["mode"]; at?: { root: string; dataDir: string; cwd: string } },
): Installation {
  let place = options.at;
  if (place === undefined) {
    const root = mkdtempSync(path.join(tmpdir(), `keryx-sync-int-${options.name}-`));
    roots.push(root);
    place = { root, dataDir: path.join(root, "data"), cwd: path.join(root, `project-${options.name}`) };
    mkdirSync(place.cwd, { recursive: true });
  }
  const { root, dataDir, cwd } = place;
  const member = options.member ?? w.owner;
  const tokenEnv = `KERYX_FIXTURE_SYNC_TOKEN_${options.name.toUpperCase()}`;
  const env: Record<string, string | undefined> = { [tokenEnv]: member.token };
  const wire = syncWire(w.h);
  const bindings = new Map<string, SessionSyncBinding>();
  const outcomes: UploadOutcome[] = [];
  const label = `machine-${options.name}`;
  const now = (): Date => new Date(w.h.now());
  const start = (timers: FakeTimers): SessionSyncSender =>
    startSessionSyncSender({
      dataDir, env, fetch: wire.fetch, timers, now,
      random: () => 0,
      projectPaths: [cwd],
      resolveBinding: async (projectPath) => bindings.get(projectPath),
      collectGitState: async () => undefined,
      machineLabel: label,
      onOutcome: (_session, outcome) => { outcomes.push(outcome); },
    });
  const firstTimers = new FakeTimers();
  const made: Installation = {
    name: options.name, member, root, dataDir, cwd, label, tokenEnv, env, wire, bindings, outcomes, now,
    timers: firstTimers,
    sender: start(firstTimers),
    bind: (mode) => { bindings.set(cwd, { url: origin, projectId: w.projectId, tokenEnv, mode }); },
    restart: async () => {
      made.sender.stop();
      // The requests the old process had in flight have ended and its upload locks are gone.
      await until(() => !existsSync(path.join(dataDir, "sync", "locks")) || readdirSync(path.join(dataDir, "sync", "locks")).length === 0, "the stopped sender's uploads to end");
      made.timers = new FakeTimers();
      made.sender = start(made.timers);
    },
  };
  made.bind(options.mode ?? "auto");
  installations.push(made);
  return made;
}

// ── Local sessions, written by the real store ───────────────────────────────

type LocalSession = {
  readonly dir: string;
  readonly id: string;
  handle(): SessionHandle;
  /** Persist the archive, and the context window when it differs from it. */
  write(archive: readonly NormalizedMessage[], context?: readonly NormalizedMessage[]): void;
};

function localSession(inst: Installation, options: { provider?: string } = {}): LocalSession {
  let handle = createSession({ cwd: inst.cwd, dataDir: inst.dataDir, provider: options.provider ?? "fixture-provider", model: "fixture-model" });
  return {
    dir: handle.dir, id: handle.summary.id,
    handle: () => handle,
    write(archive, context = archive) { handle = persistHistory(handle, context, { archive }); },
  };
}

/** The surface states that a turn settled. The call returns nothing, at once, and made no request while it ran. */
function emit(inst: Installation, handle: SessionHandle, type: SessionSyncSignalType = "turn-completed", interactive = true): void {
  const requests = inst.wire.log.length;
  const returned: unknown = emitSessionSyncSignal({ type, handle, surface: "shell-readline", interactive });
  expect(returned).toBeUndefined();
  expect(inst.wire.log).toHaveLength(requests);
}

/** Records the turns signalled so far, fires the drain timers that are pending (never a flush deadline), and waits for the sender to be idle. */
async function drain(inst: Installation): Promise<void> {
  await inst.sender.flush(FLUSH_MS);
  inst.timers.fire((timer) => timer.delayMs !== FLUSH_MS);
  await inst.sender.flush(FLUSH_MS);
}

const entryOf = (inst: Installation, local: { dir: string }): OutboxEntry | undefined => readOutboxEntry(local.dir, inst.dataDir);
const queued = (inst: Installation): string[] => listOutboxEntries(inst.dataDir).entries.map((entry) => entry.sessionId);
const contents = (lines: readonly { content?: unknown }[]): unknown[] => lines.map((line) => line.content);
const mutationsSince = (inst: Installation, mark: number): WireExchange[] => inst.wire.log.slice(mark).filter((exchange) => exchange.method !== "GET");

// ── Reading the Hub back ────────────────────────────────────────────────────

type HubCopy = { session: SyncedSession; lines: SessionLine[]; context: ContextResponse };

/** The Hub's record of a session and its archive over all pages, as `token` may read them. */
const reader = (w: World, token: string): HubSyncClient =>
  new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => token, fetch: (input, init) => w.h.app.fetch(new Request(input, init)) });

async function hubArchive(w: World, token: string, hubSessionId: string): Promise<Omit<HubCopy, "context">> {
  const client = reader(w, token);
  const session = await client.getSession(hubSessionId);
  const lines: SessionLine[] = [];
  for (let fromSeq = 0; ; ) {
    const page = await client.readArchive(hubSessionId, { fromSeq, limit: 3 });
    expect(page.generation).toBe(session.generation);
    expect(page.lines.map((entry) => entry.seq)).toEqual(page.lines.map((_entry, index) => fromSeq + index));
    lines.push(...page.lines.map((entry) => entry.line));
    fromSeq = page.nextSeq;
    if (!page.hasMore) break;
  }
  return { session, lines };
}

/** The Hub's whole copy of a session: the record, the archive over all its pages, and the context. */
async function hubCopy(w: World, token: string, hubSessionId: string): Promise<HubCopy> {
  return { ...(await hubArchive(w, token, hubSessionId)), context: await reader(w, token).readContext(hubSessionId) };
}

/** The Hub holds exactly the local history: every archive line in order, none twice, the context, a completed upload. */
async function expectHubEqualsLocal(w: World, inst: Installation, local: { dir: string }): Promise<HubCopy> {
  const state = readSessionSyncState(local.dir);
  expect(state).toBeDefined();
  const copy = await hubCopy(w, inst.member.token, state!.hubSessionId);
  const upload = serializeSessionForUpload(local.dir);
  expect(copy.lines.map(canonicalLine)).toEqual(upload.archive.canonical);
  expect(copy.context.lines.map(canonicalLine)).toEqual(upload.context.lines.map(canonicalLine));
  expect(copy.session).toMatchObject({
    nextSeq: upload.archive.lines.length, prefixDigest: prefixDigest(upload.archive.canonical), contextDigest: upload.context.digest, uploadComplete: true,
  });
  expect(state!.stopped).toBeUndefined();
  return copy;
}

/** Every live synced session `token` may list in the project. */
async function hubSessions(w: World, token: string): Promise<SyncedSession[]> {
  const answer = await w.h.call(syncedSessionsListPath(w.projectId, { limit: 500 }), "GET", bearer(token));
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { sessions: SyncedSession[] }).sessions;
}

/** The text of every file under a directory, joined. */
function filesText(dir: string): string {
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as { name: string; parentPath: string; isFile(): boolean }[])
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name)).toString("latin1"))
    .join("\n");
}

/** `keryx sessions sync`, run in an installation's checkout with what that installation's process has. */
async function runSyncCommand(inst: Installation, args: string[]): Promise<{ code: number; out: string[]; text: string }> {
  const out: string[] = [];
  const code = await sessionsSyncCommand(args, {
    cwd: inst.cwd, dataDir: inst.dataDir, env: inst.env, fetch: inst.wire.fetch, now: inst.now,
    random: () => 0,
    collectGitState: async () => undefined,
    machineLabel: inst.label,
    resolveBinding: async (projectPath) => inst.bindings.get(projectPath),
    write: (line) => { out.push(line); },
    writeError: (line) => { out.push(line); },
  });
  return { code, out, text: out.join("\n") };
}

// ── The two-installation run (scenarios 1 and 10) ───────────────────────────

type Uploaded = { inst: Installation; local: LocalSession; messages: NormalizedMessage[]; hubSessionId: string };

/**
 * Three installations on one Hub: `a` and `c` belong to the same person, `b` to
 * another. Each has its own data directory, checkout path, installation id and
 * token variable, and each uploads one session in `auto` after a completed turn.
 */
async function uploadFromThreeInstallations(w: World): Promise<{ a: Uploaded; b: Uploaded; c: Uploaded }> {
  const one = async (name: string, member: Member): Promise<Uploaded> => {
    const inst = install(w, { name, member });
    const local = localSession(inst);
    const messages = turns(4, `${name} turn`);
    local.write(messages);
    emit(inst, local.handle());
    await drain(inst);
    const state = readSessionSyncState(local.dir);
    expect(state).toBeDefined();
    expect(queued(inst)).toEqual([]);
    return { inst, local, messages, hubSessionId: state!.hubSessionId };
  };
  return { a: await one("a", w.owner), b: await one("b", w.other), c: await one("c", w.owner) };
}

beforeAll(() => setEntropyBackendEnabledForTests(true));
afterAll(() => resetEntropyGateForTests());
afterEach(() => {
  for (const inst of installations.splice(0)) inst.sender.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const world of worlds.splice(0)) world.h.close();
});

// ── Scenario 1 (AC17) ───────────────────────────────────────────────────────

describe("two installations and one Hub", () => {
  test("each uploads its own session with its own origin, owner and private visibility; another person cannot read it; a repeated drain changes nothing; no installation appends to another's session (AC17)", async () => {
    const w = await hub("sync-int-two-");
    const { a, b, c } = await uploadFromThreeInstallations(w);
    const all = [a, b, c];

    // Separate data directories, separate checkout paths, separate installation ids.
    const installationIds = all.map(({ inst }) => readInstallationId(inst.dataDir));
    expect(installationIds.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(installationIds).size).toBe(3);
    expect(new Set(all.map(({ inst }) => inst.dataDir)).size).toBe(3);
    expect(new Set(all.map(({ inst }) => inst.cwd)).size).toBe(3);
    expect(new Set(all.map(({ hubSessionId }) => hubSessionId)).size).toBe(3);

    // On the Hub: each session under its own origin and owner, private, with the lines its installation wrote.
    const before = new Map<Uploaded, HubCopy>();
    for (const [index, up] of all.entries()) {
      const copy = await expectHubEqualsLocal(w, up.inst, up.local);
      expect(copy.session).toMatchObject({
        id: up.hubSessionId, projectId: w.projectId, ownerId: up.inst.member.person.principalId, visibility: "private", generation: 0, nextSeq: 4,
        origin: { installationId: installationIds[index]!, localSessionId: up.local.id, projectPath: up.inst.cwd, machineLabel: up.inst.label },
      });
      expect(contents(copy.lines)).toEqual(contents(up.messages));
      before.set(up, copy);
    }
    expect(w.owner.person.principalId).not.toBe(w.other.person.principalId);

    // The other person cannot read it: not the record, not the archive, not the context, and it is not in their list.
    for (const [up, stranger] of [[a, w.other], [b, w.owner], [c, w.other]] as const) {
      for (const route of [syncedSessionPath, syncedSessionArchivePath, syncedSessionContextPath]) {
        expect((await w.h.call(route(w.projectId, up.hubSessionId), "GET", bearer(stranger.token))).status).toBe(404);
      }
      expect((await hubSessions(w, stranger.token)).map((session) => session.id)).not.toContain(up.hubSessionId);
    }
    // The same person on two installations sees both of their own sessions, each with its own origin.
    expect((await hubSessions(w, w.owner.token)).map((session) => session.id).sort()).toEqual([a.hubSessionId, c.hubSessionId].sort());

    // A repeated drain: no mutating request leaves the machine and the Hub's record is the same, `syncedAt` included.
    w.h.advance(60_000);
    for (const up of all) {
      const mark = up.inst.wire.log.length;
      emit(up.inst, up.local.handle());
      emit(up.inst, up.local.handle(), "session-finalized");
      await drain(up.inst);
      // The drain did run: it asked the Hub for its settings.
      expect(up.inst.wire.log.length).toBeGreaterThan(mark);
      expect(mutationsSince(up.inst, mark)).toEqual([]);
      expect(up.inst.outcomes.at(-1)).toMatchObject({ kind: "synced", mode: "none", linesSent: 0, contextSent: false, seq: 4 });
      expect(queued(up.inst)).toEqual([]);
      expect(await hubCopy(w, up.inst.member.token, up.hubSessionId)).toEqual(before.get(up)!);
    }

    // An installation that holds another one's sync state (a session directory copied between machines) cannot write to it.
    const refusals = [
      { from: c, target: a, status: 403, outcome: { kind: "blocked", reason: "not-origin-installation" } },
      { from: b, target: a, status: 404, outcome: { kind: "failed", code: "not-found" } },
      { from: a, target: b, status: 404, outcome: { kind: "failed", code: "not-found" } },
    ] as const;
    for (const { from, target, status, outcome } of refusals) {
      const intruder = localSession(from.inst);
      intruder.write(turns(6, `${from.inst.name} intruder`));
      const stolen = readSessionSyncState(target.local.dir)!;
      writeSessionSyncState(intruder.dir, {
        hubUrl: stolen.hubUrl, hubProjectId: stolen.hubProjectId, hubSessionId: stolen.hubSessionId, generation: stolen.generation,
        seq: stolen.seq, contextVersion: stolen.contextVersion, prefixDigest: stolen.prefixDigest,
        ...(stolen.contextDigest !== undefined ? { contextDigest: stolen.contextDigest } : {}),
      });
      const mark = from.inst.wire.log.length;
      emit(from.inst, intruder.handle());
      await drain(from.inst);

      const writes = mutationsSince(from.inst, mark);
      expect(writes.length).toBeGreaterThan(0);
      // Each write carried the sender's own installation id and was refused.
      expect(writes.map((exchange) => exchange.body!.installationId)).toEqual(writes.map(() => readInstallationId(from.inst.dataDir)));
      expect(writes.map((exchange) => exchange.status)).toEqual(writes.map(() => status));
      expect(from.inst.outcomes.at(-1)).toMatchObject(outcome);
      // The entry stays with the reason; the target's Hub copy is untouched and the intruder's history is on no Hub session.
      expect(entryOf(from.inst, intruder)?.lastError?.code).toBe("reason" in outcome ? outcome.reason : outcome.code);
      expect(await hubCopy(w, target.inst.member.token, target.hubSessionId)).toEqual(before.get(target)!);
      for (const member of [w.owner, w.other]) {
        expect((await hubSessions(w, member.token)).map((session) => session.origin.localSessionId)).not.toContain(intruder.id);
      }
    }
  });

  test("the token of each person is read from the variable its binding names, and no file of either installation holds a token value (AC13)", async () => {
    const w = await hub("sync-int-token-");
    const { a, b, c } = await uploadFromThreeInstallations(w);
    const tokens = [w.owner.token, w.other.token];
    expect(new Set([a, b, c].map(({ inst }) => inst.tokenEnv)).size).toBe(3);

    // The named variable is not set. Another person's token under the default name, and the right one under an
    // unrelated name, are not looked at: nothing is requested.
    const d = install(w, { name: "d", member: w.owner });
    delete d.env[d.tokenEnv];
    d.env.KERYX_HUB_TOKEN = w.other.token;
    d.env.KERYX_FIXTURE_UNRELATED_TOKEN = w.owner.token;
    const local = localSession(d);
    local.write(turns(3, "d turn"));
    emit(d, local.handle());
    await drain(d);
    expect(d.wire.log).toEqual([]);
    expect(entryOf(d, local)).toMatchObject({ status: "blocked", lastError: { code: "token-missing" } });
    expect(d.outcomes.at(-1)).toMatchObject({ kind: "blocked", reason: "token-missing" });
    expect(readSessionSyncState(local.dir)).toBeUndefined();
    // The blocked entry is on disk now: it names no token either.
    expect(tokens.filter((token) => filesText(d.root).includes(token))).toEqual([]);

    // Set under the named variable, with the other person's token still under the default name: the session is the named one's.
    d.env[d.tokenEnv] = w.owner.token;
    w.h.advance(OUTBOX_BACKOFF_CAP_MS);
    await drain(d);
    expect(entryOf(d, local)).toBeUndefined();
    expect((await expectHubEqualsLocal(w, d, local)).session.ownerId).toBe(w.owner.person.principalId);
    expect((await hubSessions(w, w.other.token)).map((session) => session.origin.localSessionId)).toEqual([b.local.id]);

    // A transport that fails with the request's own header in its error text: the failure is recorded, the token is not.
    local.write(turns(5, "d turn"));
    d.wire.faults.push({ when: () => true, kind: "before", times: 3, message: `could not send Authorization: Bearer ${w.owner.token}` });
    emit(d, local.handle());
    await drain(d);
    expect(entryOf(d, local)).toMatchObject({ status: "retrying", attempts: 1, lastError: { code: "transport" } });
    expect(entryOf(d, local)!.lastError!.message).toContain("could not send Authorization");
    expect(tokens.filter((token) => filesText(d.root).includes(token))).toEqual([]);

    // Nothing either installation wrote holds a token: not the outbox, not a sync state, not a session file, not the checkout.
    for (const up of [a, b, c, { inst: d, hubSessionId: readSessionSyncState(local.dir)!.hubSessionId }]) {
      const text = filesText(up.inst.root);
      // The scan reads the real files: the sync state of the uploaded session is among them.
      expect(text.includes(up.hubSessionId)).toBe(true);
      expect(tokens.filter((token) => text.includes(token))).toEqual([]);
      expect(tokens.filter((token) => JSON.stringify(up.inst.outcomes).includes(token))).toEqual([]);
    }
  });
});

// ── Scenarios 2, 3 and 5: what reaches the Hub ──────────────────────────────

describe("what a completed turn puts on the Hub", () => {
  test("after one signal the Hub archive is the local archive line for line and the Hub context is the local context; a second turn appends only its lines (AC2)", async () => {
    const w = await hub("sync-int-turn-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    // A compacted session: the context window is not the archive.
    const first = turns(6, "first");
    local.write(first, first.slice(-2));

    emit(a, local.handle());
    await drain(a);
    const copy = await expectHubEqualsLocal(w, a, local);
    expect(contents(copy.lines)).toEqual(contents(first));
    expect(contents(copy.context.lines)).toEqual(contents(first.slice(-2)));
    expect(copy.session).toMatchObject({ ownerId: w.owner.person.principalId, visibility: "private", generation: 0, nextSeq: 6, contextVersion: 1 });
    expect(queued(a)).toEqual([]);

    const second = [...first, ...turns(3, "second")];
    local.write(second, second.slice(-2));
    const mark = a.wire.log.length;
    emit(a, local.handle());
    await drain(a);
    const writes = mutationsSince(a, mark);
    expect(writes.map((exchange) => exchange.route)).toEqual(["append"]);
    expect(writes[0]!.body).toMatchObject({ expectedGeneration: 0, expectedNextSeq: 6 });
    expect(contents(writes[0]!.body!.lines as SessionLine[])).toEqual(["second 0", "second 1", "second 2"]);
    const after = await expectHubEqualsLocal(w, a, local);
    expect(contents(after.lines)).toEqual(contents(second));
    expect(contents(after.context.lines)).toEqual(contents(second.slice(-2)));
    expect(after.session).toMatchObject({ generation: 0, nextSeq: 9, contextVersion: 2 });
  });

  test("history checkpoints written mid-turn with no signal queue nothing and send nothing; after the signal the Hub's last line is the finished text (AC11)", async () => {
    const w = await hub("sync-int-checkpoint-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    const question: NormalizedMessage = { role: "user", content: "What is the answer?" };
    const finished = "The answer is forty-two, and here is why.";

    // The shells persist on every history change, streamed assistant text included.
    for (const length of [7, 18, 29]) {
      local.write([question, { role: "assistant", content: finished.slice(0, length) }]);
      await drain(a);
      await drain(a);
      expect(queued(a)).toEqual([]);
      expect(a.wire.log).toEqual([]);
      expect(readSessionSyncState(local.dir)).toBeUndefined();
    }
    expect(await hubSessions(w, w.owner.token)).toEqual([]);

    local.write([question, { role: "assistant", content: finished }]);
    await drain(a);
    expect(a.wire.log).toEqual([]);
    emit(a, local.handle());
    await drain(a);

    const copy = await expectHubEqualsLocal(w, a, local);
    expect(contents(copy.lines)).toEqual([question.content, finished]);
    expect(copy.lines.at(-1)!.content).toBe(finished);
    // One upload, of the settled turn: no request ever carried a partial last line.
    const sent = a.wire.mutations().flatMap((exchange) => (exchange.body!.lines ?? []) as SessionLine[]);
    expect(contents(sent)).toEqual([question.content, finished]);
  });

  test("a rewind (the archive cut back, then different turns) opens the next generation and the Hub equals the local history (AC5)", async () => {
    const w = await hub("sync-int-rewind-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    local.write(turns(6, "before"));
    emit(a, local.handle());
    await drain(a);
    expect((await expectHubEqualsLocal(w, a, local)).session).toMatchObject({ generation: 0, nextSeq: 6, contextVersion: 1 });

    // The rewind cuts the archive back to three lines; the conversation then goes another way, past the old length.
    local.write(turns(3, "before"));
    const rewound = [...turns(3, "before"), ...turns(5, "after the rewind")];
    local.write(rewound, rewound.slice(-4));
    const mark = a.wire.log.length;
    emit(a, local.handle());
    await drain(a);

    expect(mutationsSince(a, mark).map((exchange) => exchange.route)).toEqual(["replace"]);
    expect(a.outcomes.at(-1)).toMatchObject({ kind: "synced", mode: "replace", linesSent: 8, generation: 1 });
    const copy = await expectHubEqualsLocal(w, a, local);
    expect(copy.session).toMatchObject({ generation: 1, nextSeq: 8, contextVersion: 2 });
    expect(contents(copy.lines)).toEqual(contents(rewound));
    expect(contents(copy.context.lines)).toEqual(contents(rewound.slice(-4)));
    expect(copy.context).toMatchObject({ generation: 1, contextVersion: 2 });
    expect(queued(a)).toEqual([]);
  });
});

// ── Scenario 4 (AC3, AC14): interrupted and resumed ─────────────────────────

describe("interrupted and resumed", () => {
  test("the Hub is unreachable for several turns: each signal returns at once and the entry stays; when the Hub is back the archive equals the local one with no duplicate (AC3)", async () => {
    const w = await hub("sync-int-unreachable-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    a.wire.faults.push({ when: () => true, kind: "before", times: Number.POSITIVE_INFINITY });

    for (const turn of [1, 2, 3]) {
      local.write(turns(turn * 2));
      // `emit` asserts that the call returned nothing and that no request was made while it ran.
      emit(a, local.handle());
      await drain(a);
      expect(entryOf(a, local)).toMatchObject({ sessionId: local.id, status: "retrying", attempts: turn, lastError: { code: "transport" } });
      expect(a.outcomes.at(-1)).toMatchObject({ kind: "failed", code: "transport", retryable: true });
      w.h.advance(OUTBOX_BACKOFF_CAP_MS);
    }
    // Nothing reached the Hub, and the outbox holds no history line.
    expect(a.wire.log.length).toBeGreaterThan(0);
    expect(a.wire.log.every((exchange) => exchange.status === undefined)).toBe(true);
    expect(await hubSessions(w, w.owner.token)).toEqual([]);
    expect(filesText(path.join(a.dataDir, "sync")).includes("turn 0")).toBe(false);

    a.wire.faults.length = 0;
    const mark = a.wire.log.length;
    await drain(a);
    expect(entryOf(a, local)).toBeUndefined();
    expect(mutationsSince(a, mark).map((exchange) => [exchange.route, exchange.status])).toEqual([["synced-sessions", 201], ["append", 200]]);
    const copy = await expectHubEqualsLocal(w, a, local);
    expect(contents(copy.lines)).toEqual(contents(turns(6)));
    expect(await hubSessions(w, w.owner.token)).toHaveLength(1);
  });

  test("the Hub never answers: the signal still returns at once and the entry stays; a new process delivers the history once (AC3)", async () => {
    const w = await hub("sync-int-silent-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    a.wire.faults.push({ when: () => true, kind: "hold", times: Number.POSITIVE_INFINITY });
    local.write(turns(2));
    emit(a, local.handle());
    await until(() => entryOf(a, local) !== undefined, "the turn to be recorded");
    a.timers.fire();
    await until(() => a.wire.log.length === 1, "the upload to be waiting for the Hub");

    // The request is still open and will never be answered; the next turn's signal returns and is recorded all the same.
    const revision = entryOf(a, local)!.revision;
    local.write(turns(5));
    emit(a, local.handle());
    await until(() => entryOf(a, local)?.revision !== revision, "the second turn to be recorded");
    expect(a.wire.log).toHaveLength(1);
    expect(a.wire.log[0]!.signal?.aborted).toBe(false);
    expect(entryOf(a, local)).toMatchObject({ status: "pending", attempts: 0 });

    a.wire.faults.length = 0;
    await a.restart();
    expect(existsSync(sessionSyncLockPath(local.dir, a.dataDir))).toBe(false);
    await drain(a);
    expect(entryOf(a, local)).toBeUndefined();
    expect(contents((await expectHubEqualsLocal(w, a, local)).lines)).toEqual(contents(turns(5)));
  });

  test("the reply to an append is lost after the Hub stored the lines, then the process restarts: the new sender converges with no duplicate (AC14)", async () => {
    const w = await hub("sync-int-lost-reply-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    local.write(turns(5));
    a.wire.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 3 });

    emit(a, local.handle());
    await drain(a);
    // The Hub answered every time; the client heard none of it.
    expect(a.wire.sent("append").map((exchange) => exchange.status)).toEqual([200, 200, 200]);
    expect(new Set(a.wire.sent("append").map((exchange) => exchange.body!.operationId)).size).toBe(1);
    expect(entryOf(a, local)).toMatchObject({ status: "retrying", attempts: 1, lastError: { code: "transport" } });
    const state = readSessionSyncState(local.dir)!;
    expect(state.seq).toBe(0);
    expect((await hubCopy(w, w.owner.token, state.hubSessionId)).lines).toHaveLength(5);
    // What survives the process is identifiers, counters and the last error: no history line.
    const stored = filesText(path.join(a.dataDir, "sync"));
    expect(stored.includes(local.id)).toBe(true);
    expect(stored.includes("turn 0")).toBe(false);

    await a.restart();
    w.h.advance(OUTBOX_BACKOFF_CAP_MS);
    const mark = a.wire.log.length;
    await drain(a);
    expect(entryOf(a, local)).toBeUndefined();
    expect(mutationsSince(a, mark).filter((exchange) => exchange.status === 200)).toEqual([]);
    const copy = await expectHubEqualsLocal(w, a, local);
    expect(contents(copy.lines)).toEqual(contents(turns(5)));
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId: state.hubSessionId, seq: 5 });
    expect(await hubSessions(w, w.owner.token)).toHaveLength(1);
  });

  test("a chunked upload interrupted after its first chunk is resumed by a new sender from the acknowledged line; the Hub ends with a completed upload equal to the local archive (AC14)", async () => {
    const w = await hub("sync-int-chunks-", () => ({ sessionSync: { maxRequestBytes: 2400 } }));
    const a = install(w, { name: "a" });
    const local = localSession(a);
    const archive = turns(70);
    local.write(archive, archive.slice(-2));
    a.wire.faults.push({ when: (exchange) => exchange.route === "append" && (exchange.body!.expectedNextSeq as number) > 0, kind: "before", times: 3 });

    emit(a, local.handle());
    await drain(a);
    expect(entryOf(a, local)).toMatchObject({ status: "retrying", attempts: 1, lastError: { code: "transport" } });
    const acknowledged = readSessionSyncState(local.dir)!.seq;
    expect(acknowledged).toBeGreaterThan(0);
    expect(acknowledged).toBeLessThan(70);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    const partial = await hubArchive(w, w.owner.token, hubSessionId);
    expect(partial.session).toMatchObject({ nextSeq: acknowledged, uploadComplete: false });
    expect(contents(partial.lines)).toEqual(contents(archive.slice(0, acknowledged)));

    await a.restart();
    w.h.advance(OUTBOX_BACKOFF_CAP_MS);
    const mark = a.wire.log.length;
    await drain(a);
    const writes = mutationsSince(a, mark);
    expect(writes.every((exchange) => exchange.route === "append" && exchange.status === 200)).toBe(true);
    expect(writes.length).toBeGreaterThan(1);
    expect(writes[0]!.body).toMatchObject({ expectedNextSeq: acknowledged });
    // Exactly the lines the Hub did not hold yet, each once.
    expect(contents(writes.flatMap((exchange) => exchange.body!.lines as SessionLine[]))).toEqual(contents(archive.slice(acknowledged)));
    expect(entryOf(a, local)).toBeUndefined();
    const copy = await expectHubEqualsLocal(w, a, local);
    expect(copy.session).toMatchObject({ id: hubSessionId, nextSeq: 70, uploadComplete: true });
    expect(contents(copy.lines)).toEqual(contents(archive));
  });

  test("the Hub restarts between a request and its retry: the lines it stored are not added twice, and a request it never saw is not lost (AC14)", async () => {
    const w = await hub("sync-int-hub-restart-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    let restarts = 0;
    /** The Hub goes down and comes back just before the append request with this number (from 1) reaches it. */
    const restartBeforeAppend = (number: number): void => {
      let done = false;
      a.wire.hooks.push(async (exchange) => {
        if (done || exchange.route !== "append" || a.wire.sent("append").length !== number) return;
        done = true;
        restarts += 1;
        w.h.reopen();
      });
    };

    // The Hub stored the append, its reply was lost, then it restarted: the retry is answered from what it stored.
    local.write(turns(4));
    a.wire.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 1 });
    restartBeforeAppend(2);
    emit(a, local.handle());
    await drain(a);
    expect(restarts).toBe(1);
    expect(a.wire.sent("append").map((exchange) => exchange.status)).toEqual([200, 200]);
    expect(new Set(a.wire.sent("append").map((exchange) => exchange.body!.operationId)).size).toBe(1);
    expect(entryOf(a, local)).toBeUndefined();
    expect(contents((await expectHubEqualsLocal(w, a, local)).lines)).toEqual(contents(turns(4)));

    // The request never reached the Hub, then it restarted: the retry delivers the lines.
    local.write(turns(7));
    a.wire.faults.push({ when: (exchange) => exchange.route === "append", kind: "before", times: 1 });
    restartBeforeAppend(4);
    emit(a, local.handle());
    await drain(a);
    expect(restarts).toBe(2);
    expect(a.wire.sent("append").map((exchange) => exchange.status)).toEqual([200, 200, undefined, 200]);
    expect(entryOf(a, local)).toBeUndefined();
    expect(contents((await expectHubEqualsLocal(w, a, local)).lines)).toEqual(contents(turns(7)));
    expect(await hubSessions(w, w.owner.token)).toHaveLength(1);
  });
});

// ── Scenario 6 (AC6): what never leaves the machine ─────────────────────────

describe("the fixture session on the Hub", () => {
  test("the bytes of the Hub database hold the session's ordinary lines and none of what must stay on the machine (AC6)", async () => {
    const w = await hub("sync-int-fixture-");
    const fixture = await buildSyncFixtureSession();
    try {
      const inst = install(w, { name: "fixture", at: { root: fixture.root, dataDir: fixture.dataDir, cwd: fixture.cwd } });
      emit(inst, fixture.handle);
      await drain(inst);
      expect(inst.outcomes.at(-1)).toMatchObject({ kind: "synced", mode: "append" });
      const copy = await expectHubEqualsLocal(w, inst, { dir: fixture.sessionDir });
      expect(copy.lines.length).toBeGreaterThan(3);
      expect(copy.session.origin).toMatchObject({ localSessionId: fixture.sessionId, projectPath: fixture.cwd });

      const bytes = w.h.databaseBytes();
      // The upload is in these bytes: the check below cannot pass on an empty database.
      for (const ordinary of ["Rotate the deploy key and show me the deploy log", "The key is rotated and the deploy log shows no errors.", fixture.sessionId]) {
        expect(bytes.includes(ordinary)).toBe(true);
      }

      // Everything the fixture declares forbidden. An empty list would prove nothing.
      expect(fixture.forbidden.length).toBeGreaterThan(0);
      expect(fixture.forbidden.every((value) => typeof value === "string" && value.length > 0)).toBe(true);
      expect(fixture.forbidden.filter((value) => bytes.includes(value))).toEqual([]);

      // And by name, each taken from what the builder planted.
      const lease = readFileSync(path.join(sessionLeasePath(fixture.cwd, fixture.sessionId, fixture.dataDir), "owner.json"), "utf8");
      expect(lease).toContain(fixture.markers.leaseToken);
      const { markers } = fixture;
      const named: Record<string, string> = {
        projectKey: markers.projectKey,
        leaseFile: lease,
        leaseToken: markers.leaseToken,
        leaseInstanceId: markers.leaseInstanceId,
        slate: markers.slate,
        slateArchive: markers.slateArchive,
        slateFrame: markers.slateFrame,
        spillPath: markers.spillPath,
        spillFileName: markers.spillFileName,
        spillBody: markers.spillBody,
        remoteTopic: markers.remoteTopic,
        reasoningText: markers.reasoningText,
        rawReasoningText: markers.rawReasoningText,
        replayData: markers.replayData,
        rewind: markers.rewind,
        toolResultCredential: markers.toolResultCredential,
        toolCallCredential: markers.toolCallCredential,
        rawContentCredential: markers.rawContentCredential,
        rawToolCallCredential: markers.rawToolCallCredential,
      };
      expect(Object.entries(named).filter(([, value]) => value.length === 0).map(([name]) => name)).toEqual([]);
      expect(Object.entries(named).filter(([, value]) => bytes.includes(value)).map(([name]) => name)).toEqual([]);

      // The same through the Hub's routes, where no page boundary can split a string.
      const served = JSON.stringify(copy);
      expect([...fixture.forbidden, ...Object.values(named)].filter((value) => served.includes(value))).toEqual([]);
      for (const line of [...copy.lines, ...copy.context.lines]) {
        expect(Object.keys(line)).not.toContain("reasoning");
        expect(Object.keys(line)).not.toContain("spillPath");
      }
    } finally {
      await fixture.cleanup();
    }
  });
});

// ── Scenario 7 (AC7): the Hub copy was deleted ──────────────────────────────

describe("a Hub copy that was deleted", () => {
  const deleters = {
    owner: async (w: World, hubSessionId: string): Promise<void> => {
      expect((await w.h.call(syncedSessionPath(w.projectId, hubSessionId), "DELETE", bearer(w.owner.token))).status).toBe(200);
    },
    retention: async (w: World): Promise<void> => {
      expect((await w.h.call(hubSessionSyncSettingsPath(), "POST", w.operator, { retentionDays: 30 })).status).toBe(200);
      w.h.advance(31 * DAY_MS);
      w.h.reopen(); // the sweep runs when the application starts
    },
  } as const;

  for (const deletedBy of ["owner", "retention"] as const) {
    test(`deleted by ${deletedBy === "owner" ? "its owner" : "retention"}: the next signal stops the session and removes its entry, later signals queue and send nothing, and it is never created again (AC7)`, async () => {
      const w = await hub(`sync-int-deleted-${deletedBy}-`);
      const a = install(w, { name: "a" });
      const local = localSession(a);
      local.write(turns(3));
      emit(a, local.handle());
      await drain(a);
      await expectHubEqualsLocal(w, a, local);
      const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;

      await deleters[deletedBy](w, hubSessionId);
      const tombstone = async (): Promise<SessionTombstone | undefined> => {
        const answer = await w.h.call(syncedSessionPath(w.projectId, hubSessionId), "GET", bearer(w.owner.token));
        expect(answer.status).toBe(410);
        return ((await answer.json()) as { error: { code: string; tombstone?: SessionTombstone } }).error.tombstone;
      };
      expect(await tombstone()).toMatchObject({ id: hubSessionId, deleted: true, deletedBy });
      expect(await hubSessions(w, w.owner.token)).toEqual([]);

      // The next turn: refused, recorded as stopped with the deletion as the reason, the entry gone.
      local.write(turns(5));
      emit(a, local.handle());
      await drain(a);
      expect(a.wire.log.at(-1)).toMatchObject({ route: "append", status: 410 });
      expect(a.outcomes.at(-1)).toMatchObject({ kind: "stopped", code: "session-deleted" });
      const stop = readSessionSyncState(local.dir)!;
      expect(stop).toMatchObject({ hubSessionId, stopped: { code: "session-deleted" } });
      expect(stop.stopped!.message).toContain(deletedBy === "owner" ? "by its owner" : "retention");
      expect(entryOf(a, local)).toBeUndefined();

      // Later turns and the finalizer: no request.
      const requests = a.wire.log.length;
      local.write(turns(7));
      emit(a, local.handle());
      emit(a, local.handle(), "session-finalized");
      await drain(a);
      await drain(a);
      expect(queued(a)).toEqual([]);
      expect(a.wire.log).toHaveLength(requests);

      // And no entry: in `manual` no drain would clear one, and a session that is not stopped is queued by the same signal.
      a.bind("manual");
      const control = localSession(a);
      control.write(turns(2, "control"));
      emit(a, local.handle());
      emit(a, control.handle());
      await drain(a);
      expect(queued(a)).toEqual([control.id]);
      expect(a.wire.log).toHaveLength(requests);
      a.bind("auto");
      await drain(a);
      await expectHubEqualsLocal(w, a, control);

      // Even a client that lost its record of the stop does not get the session back: the Hub refuses to create it
      // again under that origin and still holds the one tombstone.
      rmSync(path.join(local.dir, SESSION_SYNC_STATE_FILE));
      const mark = a.wire.log.length;
      emit(a, local.handle());
      await drain(a);
      expect(mutationsSince(a, mark).map((exchange) => [exchange.route, exchange.status])).toEqual([["synced-sessions", 410]]);
      expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId, stopped: { code: "session-deleted" } });
      expect(entryOf(a, local)).toBeUndefined();
      expect(await tombstone()).toMatchObject({ id: hubSessionId, deletedBy });
      // No live session of that origin: the only one listed is the control session.
      expect((await hubSessions(w, w.owner.token)).map((session) => session.origin.localSessionId)).toEqual([control.id]);
    });
  }
});

// ── Scenarios 8 and 9 (AC9, AC10): when nothing is sent ─────────────────────

describe("modes, the administrator's switch and sessions that are never synced", () => {
  test("manual: signals record the turn and make no request; `keryx sessions sync` then uploads (AC9)", async () => {
    const w = await hub("sync-int-manual-");
    const a = install(w, { name: "a", mode: "manual" });
    const local = localSession(a);
    local.write(turns(4));

    emit(a, local.handle());
    emit(a, local.handle(), "session-finalized");
    await drain(a);
    await drain(a);
    expect(a.wire.log).toEqual([]);
    expect(entryOf(a, local)).toMatchObject({ status: "pending", attempts: 0 });
    expect(readSessionSyncState(local.dir)).toBeUndefined();
    expect(await hubSessions(w, w.owner.token)).toEqual([]);

    const result = await runSyncCommand(a, []);
    expect(result.code).toBe(0);
    expect(result.text).toContain("sent 4 lines (appended)");
    expect(result.text.includes(w.owner.token)).toBe(false);
    expect(entryOf(a, local)).toBeUndefined();
    expect(contents((await expectHubEqualsLocal(w, a, local)).lines)).toEqual(contents(turns(4)));
  });

  test("disabled by the operator for the project, then for the Hub: refused with the matching reason, the entry stays, and the drain after re-enabling delivers (AC9)", async () => {
    const w = await hub("sync-int-disabled-");
    const a = install(w, { name: "a" });
    const local = localSession(a);
    local.write(turns(3));
    const switches = {
      project: (enabled: boolean) => w.h.call(projectSessionSyncSettingsPath(w.projectId), "POST", w.operator, { enabled }),
      hub: (enabled: boolean) => w.h.call(hubSessionSyncSettingsPath(), "POST", w.operator, { enabled }),
    } as const;

    emit(a, local.handle());
    for (const side of ["project", "hub"] as const) {
      expect((await switches[side](false)).status).toBe(200);
      await drain(a);
      const reason = `sync-disabled-${side}`;
      expect(a.outcomes.at(-1)).toMatchObject({ kind: "blocked", reason });
      expect(entryOf(a, local)).toMatchObject({ status: "blocked", attempts: 0, lastError: { code: reason } });
      // The command says the same and sends nothing either.
      const result = await runSyncCommand(a, [local.id]);
      expect(result.code).toBe(1);
      expect(result.text).toContain(`blocked (${reason})`);
      expect(a.wire.mutations()).toEqual([]);
      expect(readSessionSyncState(local.dir)?.stopped).toBeUndefined();
      expect(entryOf(a, local)).toMatchObject({ status: "blocked", lastError: { code: reason } });
      expect((await switches[side](true)).status).toBe(200);
      w.h.advance(OUTBOX_BACKOFF_CAP_MS);
    }
    expect(await hubSessions(w, w.owner.token)).toEqual([]);

    await drain(a);
    expect(entryOf(a, local)).toBeUndefined();
    expect(contents((await expectHubEqualsLocal(w, a, local)).lines)).toEqual(contents(turns(3)));
  });

  test("unattended and external-agent sessions: their signals write nothing, and the command refuses them by id in manual and in auto (AC10)", async () => {
    const w = await hub("sync-int-run-kinds-");
    // `manual` first: no drain clears an entry there, so an empty outbox is the signal's doing.
    const a = install(w, { name: "a", mode: "manual" });
    const unattended = localSession(a);
    unattended.write(turns(2, "unattended"));
    patchSummary(unattended.dir, { runMode: "unattended" });
    // Nothing on disk marks this one: only the surface says that no person drives it.
    const headless = localSession(a);
    headless.write(turns(2, "headless"));
    const external = localSession(a, { provider: "acp:fixture-agent" });
    external.write(turns(2, "external"));
    const interactive = localSession(a);
    interactive.write(turns(2, "interactive"));

    /** The surface did not state a person drives the first two; the third is an external agent's run record whatever the surface says. */
    const signalAll = (): void => {
      for (const type of ["turn-completed", "session-finalized"] as const) {
        emit(a, unattended.handle(), type, false);
        emit(a, headless.handle(), type, false);
        emit(a, external.handle(), type, true);
      }
    };
    signalAll();
    emit(a, interactive.handle());
    await drain(a);
    // The same sender records an interactive session's turn, so the absence of the others is the run kind's doing.
    expect(queued(a)).toEqual([interactive.id]);
    expect(a.wire.log).toEqual([]);

    a.bind("auto");
    signalAll();
    await drain(a);
    expect(queued(a)).toEqual([]);
    await expectHubEqualsLocal(w, a, interactive);
    // Every request so far belongs to the interactive session.
    expect(a.wire.sent("synced-sessions").map((exchange) => exchange.body!.localSessionId)).toEqual([interactive.id]);
    for (const local of [unattended, headless, external]) expect(readSessionSyncState(local.dir)).toBeUndefined();

    for (const mode of ["manual", "auto"] as const) {
      a.bind(mode);
      for (const [local, runKind] of [[unattended, "unattended"], [external, "external-agent"]] as const) {
        const mark = a.wire.log.length;
        const result = await runSyncCommand(a, [local.id]);
        expect(result.code).toBe(1);
        expect(result.text).toContain(`not sent (${runKind})`);
        expect(a.wire.log).toHaveLength(mark);
        expect(readSessionSyncState(local.dir)).toBeUndefined();
      }
    }
    expect((await hubSessions(w, w.owner.token)).map((session) => session.origin.localSessionId)).toEqual([interactive.id]);
    const bytes = w.h.databaseBytes();
    expect(bytes.includes("interactive 0")).toBe(true);
    expect(["unattended 0", "headless 0", "external 0"].filter((text) => bytes.includes(text))).toEqual([]);
  });
});
