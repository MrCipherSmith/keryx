// `keryx sessions sync [<id>] [--json]` against the real Hub application in this
// process. Faults are put around the transport only; the binding is either the
// trusted copy the real resolver reads or a fixed one for the test's checkout.
//
// Isolation: every test has its own data directory and checkout under a temp
// root; the one test that goes through `sessionsCommand` points
// `KERYX_DATA_DIR` at such a directory.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hubSessionSyncSettingsPath, projectSessionSyncSettingsPath, syncedSessionPath } from "../hub/session-sync/contract";
import { bearer, origin } from "../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { shortSessionId } from "../session";
import { OUTBOX_BACKOFF_CAP_MS, enqueueOutboxEntry, listOutboxEntries, readOutboxEntry, recordOutboxFailure } from "../session/sync/outbox";
import { hubBindingResolver, type SessionSyncBinding } from "../session/sync/sender";
import {
  FIXTURE_TOKEN_ENV,
  expectHubEqualsLocal,
  hubSessionIds,
  patchSummary,
  syncWire,
  syncWorld,
  turns,
  workspace,
  type LocalSession,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "../session/sync/sender.test-support";
import { readSessionSyncState } from "../session/sync/state";
import { sessionsCommand } from "./sessions";
import { sessionsSyncCommand, type SessionsSyncDeps } from "./sessions-sync";

type Run = { code: number; out: string[]; err: string[]; text: string; wire: Wire };

const workspaces: Workspace[] = [];
/** Everything any run printed, with the secrets that must not be in it. */
const printed: string[] = [];
const secrets = new Set<string>();

function space(): Workspace {
  const ws = workspace("keryx-sessions-sync-");
  workspaces.push(ws);
  return ws;
}

/** Runs the command in `ws.cwd`, bound in `mode` (or not connected when `mode` is undefined). */
async function run(w: SyncWorld, ws: Workspace, mode: SessionSyncBinding["mode"] | undefined, args: string[], overrides: SessionsSyncDeps = {}): Promise<Run> {
  const wire = syncWire(w.h);
  const out: string[] = [];
  const err: string[] = [];
  secrets.add(w.token.value);
  secrets.add(w.h.config.operatorToken);
  const code = await sessionsSyncCommand(args, {
    cwd: ws.cwd,
    dataDir: ws.dataDir,
    env: w.env(),
    fetch: wire.fetch,
    now: () => new Date(w.h.now()),
    random: () => 0,
    collectGitState: async () => undefined,
    machineLabel: "fixture-laptop",
    resolveBinding: async (projectPath) => (mode !== undefined && projectPath === ws.cwd ? w.binding(mode) : undefined),
    write: (line) => { out.push(line); },
    writeError: (line) => { err.push(line); },
    ...overrides,
  });
  printed.push(...out, ...err);
  return { code, out, err, text: out.join("\n"), wire };
}

/**
 * Marks the session as one a person drove, the way its summary says it after an interactive turn. A session named
 * by id is sent only with that, an outbox entry or a sync state; call it after the last `write` before the first send.
 */
const driven = (local: LocalSession): LocalSession => {
  patchSummary(local.dir, { runMode: "interactive" });
  return local;
};
const refOf = (local: LocalSession) => ({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath });
/**
 * The outbox is walked oldest first, and entries queued in the same millisecond fall back to an order by a hash of
 * their directory. Each entry a test queues gets its own, later instant, so the queue is walked in the order queued.
 */
let lastQueuedAt = 0;
const queue = (ws: Workspace, local: LocalSession) => {
  lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);
  const at = new Date(lastQueuedAt).toISOString();
  return enqueueOutboxEntry(refOf(local), ws.dataDir, () => at);
};
const entryOf = (ws: Workspace, local: LocalSession) => readOutboxEntry(local.dir, ws.dataDir);
const queued = (ws: Workspace): string[] => listOutboxEntries(ws.dataDir).entries.map((entry) => entry.sessionId);
/** The line of the answer that belongs to `local`. */
const lineOf = (result: Run, local: LocalSession): string => {
  const line = result.out.find((candidate) => candidate.startsWith(shortSessionId(local.id)));
  expect(line).toBeDefined();
  return line!;
};
type Json = { schemaVersion: number; project: string; mode: string; results: Record<string, unknown>[]; refusal?: { code: string; message: string } };
const jsonOf = (result: Run): Json => JSON.parse(result.text) as Json;

beforeAll(() => setEntropyBackendEnabledForTests(true));
afterAll(() => resetEntropyGateForTests());
afterEach(() => {
  // AC13: no token value in anything the command printed, on either stream, in either format.
  const all = printed.splice(0).join("\n");
  for (const secret of secrets) expect(all).not.toContain(secret);
  for (const ws of workspaces.splice(0)) {
    for (const secret of secrets) expect(ws.syncFilesText()).not.toContain(secret);
    ws.cleanup();
  }
});

describe("keryx sessions sync: when it refuses to start", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sessions-sync-off-"); });
  afterAll(() => w?.h.close());

  test("off, an unrecognised mode and a checkout that is not connected: the message says so, exit 1, no request, the outbox untouched (AC1)", async () => {
    const ws = space();
    const cacheRoot = path.join(ws.root, "hub-cache");
    mkdirSync(path.join(cacheRoot, "bindings"), { recursive: true });
    // The trusted binding copy, where `keryx hub connect` writes it for this directory.
    const bind = (sessionSync: unknown): void => {
      const name = `${createHash("sha256").update(path.resolve(ws.cwd)).digest("hex")}.json`;
      writeFileSync(path.join(cacheRoot, "bindings", name), JSON.stringify({
        url: origin, projectId: w.projectId, checkoutId: "checkout-1", tokenEnv: FIXTURE_TOKEN_ENV, ...(sessionSync !== undefined ? { sessionSync } : {}),
      }));
    };
    const local = ws.session();
    local.write(turns(2));
    const before = queue(ws, local);
    const real = { resolveBinding: hubBindingResolver({ cacheRoot }) };

    const silent = async (args: string[], code: string, words: string): Promise<void> => {
      const result = await run(w, ws, undefined, args, real);
      expect(result.code).toBe(1);
      expect(result.text).toContain("Session sync is off");
      expect(result.text).toContain(words);
      expect(result.text).toContain("Nothing was sent");
      expect(result.text).toContain("keryx hub session-sync manual");
      expect(result.err).toEqual([]);
      expect(result.wire.log).toEqual([]);
      expect(entryOf(ws, local)).toEqual(before);
      expect(readSessionSyncState(local.dir)).toBeUndefined();
      const json = await run(w, ws, undefined, [...args, "--json"], real);
      expect(json.code).toBe(1);
      expect(jsonOf(json)).toMatchObject({ schemaVersion: 1, project: ws.cwd, mode: "off", results: [], refusal: { code } });
      expect(json.wire.log).toEqual([]);
    };

    await silent([], "not-connected", "keryx hub connect");
    await silent([local.id], "not-connected", "keryx hub connect");
    for (const stored of [undefined, "off", "always"]) {
      bind(stored);
      await silent([], "sync-off", "off for this checkout");
      await silent([local.id], "sync-off", "off for this checkout");
    }

    // The same binding file with the mode `manual` sends, so the silence above is the mode's doing.
    bind("manual");
    const sent = await run(w, ws, undefined, [], real);
    expect(sent.code).toBe(0);
    expect(lineOf(sent, local)).toContain("sent 2 lines (appended)");
    await expectHubEqualsLocal(w, local);
  });

  test("a binding that is there and cannot be read: said so, not reported as not connected, exit 1, no request, the outbox untouched", async () => {
    const ws = space();
    const cacheRoot = path.join(ws.root, "hub-cache");
    mkdirSync(path.join(cacheRoot, "bindings"), { recursive: true });
    writeFileSync(path.join(cacheRoot, "bindings", `${createHash("sha256").update(path.resolve(ws.cwd)).digest("hex")}.json`), "{ not json");
    const local = ws.session();
    local.write(turns(2));
    const before = queue(ws, local);
    const real = { resolveBinding: hubBindingResolver({ cacheRoot }) };
    for (const args of [[], [local.id]]) {
      const result = await run(w, ws, undefined, args, real);
      expect(result.code).toBe(1);
      expect(result.text).toContain("cannot be read");
      expect(result.text).toContain("Nothing was sent");
      expect(result.text).not.toContain("not connected");
      expect(result.wire.log).toEqual([]);
      expect(jsonOf(await run(w, ws, undefined, [...args, "--json"], real))).toMatchObject({ mode: "off", results: [], refusal: { code: "binding-unreadable" } });
    }
    expect(entryOf(ws, local)).toEqual(before);
  });

  test("an unknown flag is refused by name, and a second id or a short flag prints the usage with exit 1; nothing is sent", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    queue(ws, local);
    await expect(run(w, ws, "auto", ["--force"])).rejects.toThrow(/--force/);
    for (const args of [[local.id, "another"], ["-j"]]) {
      const result = await run(w, ws, "auto", args);
      expect(result.code).toBe(1);
      expect(result.err).toEqual(["Usage: keryx sessions sync [<id>] [--json]"]);
      expect(result.out).toEqual([]);
      expect(result.wire.log).toEqual([]);
    }
    expect(entryOf(ws, local)).toMatchObject({ status: "pending", attempts: 0 });
  });

  test("an id no session of this project has: exit 1, the message names it, no request", async () => {
    const ws = space();
    const elsewhere = ws.session({ cwd: ws.checkout("another-project") });
    elsewhere.write(turns(2));
    for (const id of ["no-such-session", elsewhere.id]) {
      const result = await run(w, ws, "manual", [id]);
      expect(result.code).toBe(1);
      expect(result.text).toContain(`No session "${id}" in this project`);
      expect(result.wire.log).toEqual([]);
      expect(jsonOf(await run(w, ws, "manual", [id, "--json"]))).toMatchObject({ mode: "manual", results: [], refusal: { code: "unknown-session" } });
    }
    expect(readSessionSyncState(elsewhere.dir)).toBeUndefined();
  });

  test("through `keryx sessions sync`: the subcommand is dispatched and a refusal sets the process exit code", async () => {
    const ws = space();
    const previous = { dataDir: process.env.KERYX_DATA_DIR, cwd: process.cwd(), log: console.log };
    const logged: string[] = [];
    process.env.KERYX_DATA_DIR = ws.dataDir;
    process.chdir(ws.cwd);
    console.log = (...values: unknown[]) => { logged.push(values.map(String).join(" ")); };
    try {
      process.exitCode = 0;
      // The temp checkout was never connected to a Hub.
      await sessionsCommand(["sync"]);
      expect(process.exitCode).toBe(1);
      expect(logged.join("\n")).toContain("Session sync is off");
      expect(logged.join("\n")).toContain("not connected to a Team Hub");
    } finally {
      console.log = previous.log;
      process.chdir(previous.cwd);
      if (previous.dataDir === undefined) delete process.env.KERYX_DATA_DIR;
      else process.env.KERYX_DATA_DIR = previous.dataDir;
      process.exitCode = 0;
    }
  });
});

describe("keryx sessions sync: what it sends", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sessions-sync-send-"); });
  afterAll(() => w?.h.close());

  test("without an id and nothing waiting: it says so, exit 0, no request", async () => {
    const ws = space();
    const idle = ws.session();
    idle.write(turns(2));
    for (const mode of ["manual", "auto"] as const) {
      const result = await run(w, ws, mode, []);
      expect(result.code).toBe(0);
      expect(result.out).toEqual(["Nothing to sync: no session of this project has unsent history."]);
      expect(result.wire.log).toEqual([]);
      const json = await run(w, ws, mode, ["--json"]);
      expect(json.code).toBe(0);
      expect(jsonOf(json)).toEqual({ schemaVersion: 1, project: ws.cwd, mode, results: [] });
    }
    expect(readSessionSyncState(idle.dir)).toBeUndefined();
  });

  test("without an id: every queued session of this project is sent whatever its backoff, and no other project's (AC9)", async () => {
    const ws = space();
    const fresh = ws.session();
    fresh.write(turns(3));
    const waiting = ws.session();
    waiting.write(turns(1));
    const unqueued = ws.session();
    unqueued.write(turns(2));
    const other = ws.session({ cwd: ws.checkout("another-project") });
    other.write(turns(2));
    for (const local of [fresh, waiting, other]) queue(ws, local);
    // One of them failed before and is not due for a long time.
    recordOutboxFailure(waiting.dir, "failing", { code: "transport", message: "earlier", nextAttemptAt: new Date(w.h.now() + OUTBOX_BACKOFF_CAP_MS).toISOString() }, ws.dataDir);

    const result = await run(w, ws, "manual", []);
    expect(result.code).toBe(0);
    expect(result.out).toHaveLength(2);
    expect(lineOf(result, fresh)).toContain("sent 3 lines (appended)");
    expect(lineOf(result, waiting)).toContain("sent 1 line (appended)");
    await expectHubEqualsLocal(w, fresh);
    await expectHubEqualsLocal(w, waiting);
    // What was not queued and what belongs to another project stays where it was.
    expect(queued(ws)).toEqual([other.id]);
    expect(readSessionSyncState(other.dir)).toBeUndefined();
    expect(readSessionSyncState(unqueued.dir)).toBeUndefined();
    expect(result.wire.sent("synced-sessions")).toHaveLength(2);

    const again = await run(w, ws, "manual", []);
    expect(again.out).toEqual(["Nothing to sync: no session of this project has unsent history."]);
    expect(again.wire.log).toEqual([]);
  });

  test("with an id: a session that is not queued is sent; then up to date, a context-only change and a rewrite each say what happened", async () => {
    const ws = space();
    const local = ws.session();
    const archive = turns(6);
    local.write(archive, archive.slice(4));
    driven(local);
    expect(queued(ws)).toEqual([]);

    // The full id, with no outbox entry.
    const first = await run(w, ws, "manual", [local.id]);
    expect(first.code).toBe(0);
    expect(first.out).toHaveLength(1);
    expect(lineOf(first, local)).toContain("sent 6 lines (appended)");
    await expectHubEqualsLocal(w, local);

    // The short id: nothing changed.
    const same = await run(w, ws, "manual", [shortSessionId(local.id)]);
    expect(same.code).toBe(0);
    expect(lineOf(same, local)).toContain("up to date");
    expect(same.wire.mutations()).toEqual([]);

    // A unique prefix of the id: the context window alone changed.
    local.write(archive, [{ role: "user", content: "[Compacted] a shorter window" }, ...archive.slice(5)]);
    const context = await run(w, ws, "manual", [local.id.slice(0, 6)]);
    expect(context.code).toBe(0);
    expect(lineOf(context, local)).toContain("sent 0 lines (context window updated)");
    expect(context.wire.mutations().map((exchange) => exchange.route)).toEqual(["context"]);

    // An earlier line was rewritten: the history is replaced under the next generation.
    const rewritten = turns(4);
    rewritten[1] = { role: "assistant", content: "turn 1, said differently" };
    local.write(rewritten);
    const replaced = await run(w, ws, "manual", [local.id]);
    expect(replaced.code).toBe(0);
    expect(lineOf(replaced, local)).toContain("sent 4 lines (replaced under generation 1)");
    expect(replaced.wire.mutations().map((exchange) => exchange.route)).toEqual(["replace"]);
    await expectHubEqualsLocal(w, local);
    expect(queued(ws)).toEqual([]);
  });

  test("--json: one object with schemaVersion, the project, the mode and one result per session, keys in a fixed order", async () => {
    const ws = space();
    const local = ws.session({ title: "A fixture title" });
    local.write(turns(3));
    queue(ws, local);

    const result = await run(w, ws, "auto", ["--json"]);
    expect(result.code).toBe(0);
    expect(result.out).toHaveLength(1);
    const payload = jsonOf(result);
    const state = readSessionSyncState(local.dir)!;
    expect(Object.keys(payload)).toEqual(["schemaVersion", "project", "mode", "results"]);
    expect(payload).toMatchObject({ schemaVersion: 1, project: ws.cwd, mode: "auto" });
    expect(payload.results).toEqual([{
      sessionId: local.id, shortId: shortSessionId(local.id), title: "A fixture title", outcome: "synced",
      hubSessionId: state.hubSessionId, mode: "append", linesSent: 3, contextSent: true, generation: 0, seq: 3, contextVersion: 1,
    }]);
    expect(Object.keys(payload.results[0]!)).toEqual([
      "sessionId", "shortId", "title", "outcome", "hubSessionId", "mode", "linesSent", "contextSent", "generation", "seq", "contextVersion",
    ]);
    // The table form of the same session carries the title.
    const line = lineOf(await run(w, ws, "auto", [local.id]), local);
    expect(line).toBe(`${shortSessionId(local.id)}  A fixture title  up to date`);
  });

  test("a title with escape or bidi characters is printed escaped, never raw", async () => {
    const ws = space();
    const local = ws.session({ title: "evil \u001b[2J\u202etitle" });
    local.write(turns(2));
    const line = lineOf(await run(w, ws, "manual", [driven(local).id]), local);
    // eslint-disable-next-line no-control-regex -- the point is that no control character reaches the terminal
    expect(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/.test(line)).toBe(false);
    expect(line).toContain("evil ");
    expect(line).toContain("sent 2 lines (appended)");
  });

  test("a session of an unattended run or of an external agent is refused in manual and in auto, with no request (AC10)", async () => {
    const ws = space();
    const unattended = ws.session();
    unattended.write(turns(2));
    patchSummary(unattended.dir, { runMode: "unattended" });
    const external = ws.session({ provider: "acp:fixture-agent" });
    external.write(turns(2));
    const interactive = ws.session();
    interactive.write(turns(2));

    // A session nothing shows to be interactive (no stated run mode, never queued, never synced) is refused by id as well.
    const unrecorded = ws.session();
    unrecorded.write(turns(2));
    const unconfirmed = await run(w, ws, "manual", [unrecorded.id]);
    expect(unconfirmed.code).toBe(1);
    expect(lineOf(unconfirmed, unrecorded)).toContain("not sent (unconfirmed)");
    expect(unconfirmed.wire.log).toEqual([]);

    for (const mode of ["manual", "auto"] as const) {
      for (const [local, runKind] of [[unattended, "unattended"], [external, "external-agent"]] as const) {
        const result = await run(w, ws, mode, [local.id]);
        expect(result.code).toBe(1);
        expect(lineOf(result, local)).toContain(`not sent (${runKind})`);
        expect(result.wire.log).toEqual([]);
        expect(readSessionSyncState(local.dir)).toBeUndefined();
        expect(jsonOf(await run(w, ws, mode, [local.id, "--json"])).results).toMatchObject([{ sessionId: local.id, outcome: "refused", runKind }]);
      }
      // Queued by hand: the bare command refuses both, drops their entries and still sends the interactive one.
      for (const local of [unattended, external, interactive]) queue(ws, local);
      interactive.write(turns(interactive.handle().summary.messageCount + 1));
      const all = await run(w, ws, mode, []);
      expect(all.code).toBe(1);
      expect(lineOf(all, unattended)).toContain("not sent (unattended)");
      expect(lineOf(all, external)).toContain("not sent (external-agent)");
      expect(lineOf(all, interactive)).toContain("(appended)");
      expect(queued(ws)).toEqual([]);
      // The Hub mints its own ids, so a listing cannot name the local one; the local id travels in the request body.
      expect(all.wire.mutations().every((exchange) => JSON.stringify(exchange.body).includes(unattended.id) === false)).toBe(true);
      expect(all.wire.sent("synced-sessions").length + all.wire.sent("append").length).toBeGreaterThan(0);
      expect(all.wire.mutations().every((exchange) => JSON.stringify(exchange.body).includes(external.id) === false)).toBe(true);
    }
    await expectHubEqualsLocal(w, interactive);
    expect(readSessionSyncState(unattended.dir)).toBeUndefined();
    expect(readSessionSyncState(external.dir)).toBeUndefined();
  });
});

describe("keryx sessions sync: when a session is not sent", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sessions-sync-fail-"); });
  afterAll(() => w?.h.close());

  const setHub = async (enabled: boolean): Promise<void> => {
    expect((await w.h.call(hubSessionSyncSettingsPath(), "POST", w.operator, { enabled })).status).toBe(200);
  };
  const setProject = async (enabled: boolean): Promise<void> => {
    expect((await w.h.call(projectSessionSyncSettingsPath(w.projectId), "POST", w.operator, { enabled })).status).toBe(200);
  };

  test("no token: blocked, the line names the environment variable and not a value, no request, exit 1 (AC13)", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    queue(ws, local);
    const result = await run(w, ws, "manual", [], { env: {} });
    expect(result.code).toBe(1);
    const line = lineOf(result, local);
    expect(line).toContain("blocked (token-missing)");
    expect(line).toContain(`Set the environment variable ${FIXTURE_TOKEN_ENV} to your personal Hub token.`);
    expect(result.wire.log).toEqual([]);
    expect(entryOf(ws, local)).toMatchObject({ status: "blocked", attempts: 0, lastError: { code: "token-missing" } });
    const json = jsonOf(await run(w, ws, "manual", ["--json"], { env: {} }));
    expect(json.results).toMatchObject([{ sessionId: local.id, outcome: "blocked", reason: "token-missing", tokenEnv: FIXTURE_TOKEN_ENV }]);

    // A session that was not queued is blocked the same way and is not put in the outbox by the failure.
    const direct = ws.session();
    direct.write(turns(2));
    const blockedDirect = await run(w, ws, "manual", [driven(direct).id], { env: {} });
    expect(blockedDirect.code).toBe(1);
    expect(lineOf(blockedDirect, direct)).toContain("blocked (token-missing)");
    expect(entryOf(ws, direct)).toBeUndefined();

    // With the token set the same command sends it.
    const sent = await run(w, ws, "manual", []);
    expect(sent.code).toBe(0);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("the Hub's bound on sessions per person: one create is tried, a session already on the Hub still syncs, the other new one is not tried, said once, exit 1", async () => {
    const ws = space();
    const onHub = ws.session();
    onHub.write(turns(2));
    expect((await run(w, ws, "manual", [driven(onHub).id])).code).toBe(0);
    const fresh = [ws.session(), ws.session()];
    for (const local of fresh) local.write(turns(2));
    onHub.write(turns(3));
    for (const local of [...fresh, onHub]) queue(ws, local);

    const seen: { creates: string[] } = { creates: [] };
    const wire = syncWire(w.h);
    const atTheBound: NonNullable<SessionsSyncDeps["fetch"]> = async (input, init) => {
      if (init.method === "POST" && new URL(input).pathname.endsWith("/synced-sessions")) {
        seen.creates.push(input);
        return Response.json(
          { error: { code: "quota-exceeded", message: "This person already holds as many synced sessions as one person may hold on this Hub" } },
          { status: 413 },
        );
      }
      return wire.fetch(input, init);
    };
    const result = await run(w, ws, "manual", [], { fetch: atTheBound });

    expect(result.code).toBe(1);
    expect(seen.creates).toHaveLength(1);
    expect(lineOf(result, onHub)).toContain("sent 1 line (appended)");
    const quotaLines = result.out.filter((line) => line.includes("session-quota-reached"));
    // The refused session's own line, and one line for the new session that was not tried.
    expect(quotaLines).toHaveLength(2);
    expect(result.out.filter((line) => line.includes("more new session was not sent"))).toHaveLength(1);
    expect(result.text).toContain("sessions already on the Hub were still synced");
    expect(result.text).toContain("does not free room");
    expect(result.text).toContain("Hub operator");
    expect(result.text).not.toContain("Once there is room");
    expect(result.text).not.toContain("were not tried");
    // Both new sessions stay queued, the one on the Hub is done.
    expect(entryOf(ws, onHub)).toBeUndefined();
    for (const local of fresh) expect(entryOf(ws, local)).toBeDefined();
    expect(fresh.filter((local) => readSessionSyncState(local.dir) === undefined)).toHaveLength(2);
  });

  test("the bound reached, then the Hub stops answering: the summary does not say the sessions already on the Hub were synced", async () => {
    const ws = space();
    const onHub = [ws.session(), ws.session(), ws.session()];
    for (const local of onHub) {
      local.write(turns(2));
      expect((await run(w, ws, "manual", [driven(local).id])).code).toBe(0);
    }
    const fresh = [ws.session(), ws.session()];
    for (const local of fresh) local.write(turns(2));
    for (const local of onHub) local.write(turns(3));
    for (const local of [...fresh, ...onHub]) queue(ws, local);

    const wire = syncWire(w.h);
    let refused = false;
    const boundThenSilent: NonNullable<SessionsSyncDeps["fetch"]> = async (input, init) => {
      if (!refused && init.method === "POST" && new URL(input).pathname.endsWith("/synced-sessions")) {
        refused = true;
        return Response.json({ error: { code: "quota-exceeded", message: "bound reached" } }, { status: 413 });
      }
      if (refused) throw new TypeError("fetch failed: connection refused");
      return wire.fetch(input, init);
    };
    const result = await run(w, ws, "manual", [], { fetch: boundThenSilent });

    expect(result.code).toBe(1);
    expect(result.out.filter((line) => line.includes("more new session was not sent"))).toHaveLength(1);
    expect(result.text).toContain("not tried");
    expect(result.text).not.toContain("still synced");
  });

  test("a shared credential: blocked, the line says a personal token from the Hub web application is needed, no session data is sent", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    const result = await run(w, ws, "auto", [driven(local).id], { env: { [FIXTURE_TOKEN_ENV]: w.h.config.operatorToken } });
    expect(result.code).toBe(1);
    const line = lineOf(result, local);
    expect(line).toContain("blocked (personal-identity-required)");
    expect(line).toContain("Hub web application under your own sign-in");
    expect(line).toContain(FIXTURE_TOKEN_ENV);
    expect(result.wire.mutations()).toEqual([]);
    expect(readSessionSyncState(local.dir)).toBeUndefined();
  });

  test("disabled by the administrator: the line says for the Hub, for the project, or neither when that cannot be told", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    expect((await run(w, ws, "manual", [driven(local).id])).code).toBe(0);
    local.write(turns(3));

    await setHub(false);
    try {
      const result = await run(w, ws, "manual", [local.id]);
      expect(result.code).toBe(1);
      expect(lineOf(result, local)).toContain("blocked (sync-disabled-hub)");
      expect(lineOf(result, local)).toContain("Ask the Hub administrator to enable session sync for the Hub.");
      expect(result.wire.mutations()).toEqual([]);
    } finally {
      await setHub(true);
    }

    await setProject(false);
    try {
      const result = await run(w, ws, "manual", [local.id]);
      expect(result.code).toBe(1);
      expect(lineOf(result, local)).toContain("blocked (sync-disabled-project)");
      expect(lineOf(result, local)).toContain("Ask the Hub administrator to enable session sync for this project.");
      expect(result.wire.mutations()).toEqual([]);
    } finally {
      await setProject(true);
    }

    // Disabled between the settings read and the upload, and the settings cannot be read again: which side is unknown.
    const wire = syncWire(w.h);
    const settingsReads = (): number => wire.log.filter((exchange) => exchange.route === "settings").length;
    wire.hooks.push(async (exchange) => { if (exchange.route === "append") await setHub(false); });
    wire.faults.push({ when: (exchange) => exchange.route === "settings" && settingsReads() > 1, kind: "before", times: 100 });
    try {
      const result = await run(w, ws, "manual", [local.id], { fetch: wire.fetch });
      expect(result.code).toBe(1);
      const line = lineOf(result, local);
      expect(line).toContain("blocked (sync-disabled)");
      expect(line).toContain("Ask the Hub administrator whether session sync is disabled for the Hub or for this project.");
      expect(line).not.toContain("sync-disabled-hub");
      expect(line).not.toContain("sync-disabled-project");
    } finally {
      await setHub(true);
    }

    const sent = await run(w, ws, "manual", [local.id]);
    expect(sent.code).toBe(0);
    await expectHubEqualsLocal(w, local);
  });

  test("the Hub does not answer: failed, tried again later, the queued entry counts the attempt, and a later run sends without a duplicate (AC14)", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(3));
    queue(ws, local);
    const wire = syncWire(w.h);
    // The Hub takes the lines and every reply is lost; the transport error text carries the token.
    wire.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 3, message: `lost Authorization: Bearer ${w.token.value}` });

    const result = await run(w, ws, "manual", [], { fetch: wire.fetch });
    expect(result.code).toBe(1);
    const line = lineOf(result, local);
    expect(line).toContain("failed (transport)");
    expect(line).toContain("It is tried again later.");
    expect(wire.sent("append").map((exchange) => exchange.status)).toEqual([200, 200, 200]);
    expect(entryOf(ws, local)).toMatchObject({ status: "retrying", attempts: 1, lastError: { code: "transport" } });
    const json = jsonOf(await run(w, ws, "manual", ["--json"], { fetch: async () => { throw new TypeError("connection refused"); } }));
    expect(json.results).toMatchObject([{ sessionId: local.id, outcome: "failed", code: "transport", retryable: true }]);
    expect(entryOf(ws, local)).toMatchObject({ status: "retrying", attempts: 2 });

    // The backoff does not hold the command back, and the lines the Hub already has are not added twice.
    const sent = await run(w, ws, "manual", []);
    expect(sent.code).toBe(0);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("an outcome that holds for the whole checkout ends the walk: the rest are counted and their entries untouched; a Hub that does not answer ends it at the second failure in a row", async () => {
    const ws = space();
    const locals = [ws.session(), ws.session(), ws.session()];
    for (const local of locals) {
      local.write(turns(2));
      queue(ws, local);
    }
    const untouched = (tried: Run): LocalSession[] => locals.filter((local) => !tried.out.some((line) => line.startsWith(shortSessionId(local.id))));

    // No token: the same block for every session.
    const blocked = await run(w, ws, "manual", [], { env: {} });
    expect(blocked.code).toBe(1);
    expect(blocked.out).toHaveLength(2);
    expect(blocked.out[0]).toContain("blocked (token-missing)");
    expect(blocked.out[1]).toBe("2 more sessions were not tried: the same would happen to each. They stay queued; run `keryx sessions sync` again.");
    expect(untouched(blocked)).toHaveLength(2);
    for (const local of untouched(blocked)) expect(entryOf(ws, local)).toMatchObject({ status: "pending", attempts: 0 });
    const blockedJson = jsonOf(await run(w, ws, "manual", ["--json"], { env: {} })) as Json & { notAttempted?: number };
    expect(blockedJson.results).toHaveLength(1);
    expect(blockedJson.notAttempted).toBe(2);

    // The Hub does not answer: one failure can be the session's own, so a second session is tried; the second
    // failure in a row ends the walk, and the third session is not tried and counts no failed attempt.
    let requests = 0;
    const down = await run(w, ws, "manual", [], { fetch: async () => { requests += 1; throw new TypeError("connection refused"); } });
    expect(down.code).toBe(1);
    expect(down.out).toHaveLength(3);
    expect(down.out[0]).toContain("failed (transport)");
    expect(down.out[1]).toContain("failed (transport)");
    expect(down.out[2]).toContain("1 more session was not tried");
    expect(requests).toBeGreaterThan(0);
    expect(locals.filter((local) => (entryOf(ws, local)?.attempts ?? 0) > 0)).toHaveLength(2);

    // The sessions that failed move behind the one that has not: the next run starts with it.
    const notTried = locals.find((local) => (entryOf(ws, local)?.attempts ?? 0) === 0)!;
    const downAgain = await run(w, ws, "manual", [], { fetch: async () => { throw new TypeError("connection refused"); } });
    expect(downAgain.out[0]!.startsWith(shortSessionId(notTried.id))).toBe(true);
    expect(downAgain.out[0]).toContain("failed (transport)");

    // With the token and the Hub back, the same command sends all three.
    const sent = await run(w, ws, "manual", []);
    expect(sent.code).toBe(0);
    expect(sent.out).toHaveLength(3);
    expect(queued(ws)).toEqual([]);
  });

  test("a session named by id that has no outbox entry and fails: the line says to run the command again, not that it is tried again later", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    const result = await run(w, ws, "manual", [driven(local).id], { fetch: async () => { throw new TypeError("connection refused"); } });
    expect(result.code).toBe(1);
    const line = lineOf(result, local);
    expect(line).toContain("failed (transport)");
    expect(line).not.toContain("tried again later");
    expect(line).toContain(`Nothing retries it by itself: run \`keryx sessions sync ${shortSessionId(local.id)}\` again.`);
    // Nothing queued it, so no drain and no bare run would take it up.
    expect(entryOf(ws, local)).toBeUndefined();
    // The JSON form says the same: retryable, and not queued.
    const json = jsonOf(await run(w, ws, "manual", [driven(local).id, "--json"], { fetch: async () => { throw new TypeError("connection refused"); } }));
    expect((json.results as Json[])[0]).toMatchObject({ outcome: "failed", retryable: true, queued: false });
  });

  test("deleted on the Hub: stopped with the reason, exit 1, and no later run creates it again (AC7)", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    expect((await run(w, ws, "auto", [driven(local).id])).code).toBe(0);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect((await w.h.call(syncedSessionPath(w.projectId, hubSessionId), "DELETE", bearer(w.token.value))).status).toBe(200);
    const listed = await hubSessionIds(w);

    local.write(turns(4));
    queue(ws, local);
    const result = await run(w, ws, "auto", []);
    expect(result.code).toBe(1);
    expect(lineOf(result, local)).toContain("stopped (session-deleted)");
    expect(entryOf(ws, local)).toBeUndefined();
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId, stopped: { code: "session-deleted" } });

    // Naming it retries only a size limit: a deleted session stays deleted, with no request.
    const named = await run(w, ws, "auto", [local.id]);
    expect(named.code).toBe(1);
    expect(lineOf(named, local)).toContain("stopped (session-deleted)");
    expect(named.wire.log).toEqual([]);
    expect(jsonOf(await run(w, ws, "auto", [local.id, "--json"])).results).toMatchObject([{ outcome: "stopped", code: "session-deleted" }]);
    expect(await hubSessionIds(w)).toEqual(listed);
  });

  test("a session whose summary cannot be read: failed, nothing sent, exit 1", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(2));
    queue(ws, local);
    patchSummary(local.dir, { provider: 7 });
    const result = await run(w, ws, "manual", []);
    expect(result.code).toBe(1);
    expect(lineOf(result, local)).toContain("failed (unreadable)");
    expect(result.wire.log).toEqual([]);
    expect(entryOf(ws, local)).toMatchObject({ status: "failing", lastError: { code: "unreadable" } });
  });
});

describe("keryx sessions sync: a session stopped by a size limit", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sessions-sync-limit-", () => ({ sessionSync: { maxArchiveLines: 5 } })); });
  afterAll(() => w?.h.close());

  test("the stop names the limit; the bare command does not retry it; naming the session retries once and sends when it fits", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(6));
    queue(ws, local);

    const stopped = await run(w, ws, "manual", []);
    expect(stopped.code).toBe(1);
    const line = lineOf(stopped, local);
    expect(line).toContain("stopped (sync-limit-exceeded)");
    expect(line).toContain("the maximum is 5");
    expect(line).toContain("the actual value is 6");
    expect(entryOf(ws, local)).toBeUndefined();
    expect(readSessionSyncState(local.dir)?.stopped).toMatchObject({ code: "sync-limit-exceeded" });

    // It fits now, but only naming it retries: the bare command repeats the stop without a request.
    local.write(turns(4));
    queue(ws, local);
    const bare = await run(w, ws, "manual", []);
    expect(bare.code).toBe(1);
    expect(lineOf(bare, local)).toContain("stopped (sync-limit-exceeded)");
    expect(bare.wire.log).toEqual([]);

    const named = await run(w, ws, "manual", [local.id]);
    expect(named.code).toBe(0);
    expect(lineOf(named, local)).toContain("sent 4 lines (appended)");
    expect(readSessionSyncState(local.dir)?.stopped).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });
});
