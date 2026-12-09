import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { origin } from "../../hub/session-sync/hub-harness.test-support";
import type { SessionSyncErrorCode } from "../../hub/session-sync/contract";
import { createSession, shortSessionId } from "../store";
import { HubSyncClient, HubSyncRequestError, HubSyncTokenMissingError, HubSyncTransportError, type HubSyncFetch } from "./hub-client";
import {
  HUB_LIBRARY_MAX_PAGES,
  HubLibraryError,
  describeHubFailure,
  forgetHubSession,
  forgetHubSessionAndStopSync,
  listHubSessions,
  localSessionDirsOfHubSession,
  resolveHubSessionId,
  shareHubSession,
  type HubFailureReason,
  type HubLibraryTarget,
} from "./hub-library";
import { enqueueOutboxEntry, listOutboxEntries, readOutboxEntry } from "./outbox";
import { sessionSyncUploadDeps, startSessionSyncSender, syncSession } from "./sender";
import {
  FIXTURE_TOKEN_ENV,
  FakeTimers,
  addGuest,
  patchSummary,
  syncWire,
  syncWorld,
  turns,
  workspace,
  type SyncGuest,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "./sender.test-support";
import { emitSessionSyncSignal } from "./signal";
import { readSessionSyncState, writeSessionSyncState } from "./state";
import { withSessionUploadLock } from "./uploader";

/**
 * The Hub library against the real Hub application in this process, with two
 * people on it. Hub answers are never invented, except where a test names the
 * stand-in (a Hub that does not answer, a refusal the Hub of the test cannot
 * produce).
 */

let w: SyncWorld;
let guest: SyncGuest;
const workspaces: Workspace[] = [];

beforeAll(async () => {
  w = await syncWorld("hub-library-");
  guest = await addGuest(w);
});
afterAll(() => w?.h.close());
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

const space = (): Workspace => {
  const ws = workspace("keryx-hub-library-");
  workspaces.push(ws);
  return ws;
};

const ownerTarget = (wire?: Wire): HubLibraryTarget => ({
  binding: { url: origin, projectId: w.projectId, tokenEnv: FIXTURE_TOKEN_ENV },
  env: w.env(),
  fetch: wire?.fetch ?? ((input, init) => w.h.app.fetch(new Request(input, init))),
});
const guestTarget = (wire?: Wire): HubLibraryTarget => ({ ...ownerTarget(wire), env: guest.env() });

const INSTALLATION = "installation-library";
const meta = (title: string) => ({
  title, provider: "fixture-provider", model: "fixture-model",
  createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
  messageCounts: { context: 1, archive: 1 }, compactionCount: 0,
  git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: true },
});

/** A session of the first person, made on the Hub the way an upload makes it. */
async function seed(title: string, visibility: "private" | "project" = "private"): Promise<string> {
  const client = new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: (input, init) => w.h.app.fetch(new Request(input, init)) });
  const { session } = await client.createSession({
    installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "owner laptop", projectPath: "/work/repo", meta: meta(title), visibility,
  });
  return session.id;
}

async function caught(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

const idsOf = async (target: HubLibraryTarget): Promise<string[]> => (await listHubSessions(target)).rows.map((row) => row.id);
const reasonOf = (error: unknown): string | undefined => describeHubFailure(error, { tokenEnv: FIXTURE_TOKEN_ENV })?.reason;
const NO_TOKEN_IN = (text: string): void => {
  expect(text).not.toContain(w.token.value);
  expect(text).not.toContain(guest.token.value);
};

describe("two people on one project (AC5 at module level)", () => {
  test("a private session is hidden from the second person; sharing shows it, the second cannot share, un-sharing hides it again", async () => {
    const id = await seed("secret-title-marker");

    // Private: absent from the list, and every operation answers the same not-found.
    expect(await idsOf(guestTarget())).not.toContain(id);
    expect(await idsOf(ownerTarget())).toContain(id);
    for (const attempt of [() => shareHubSession(guestTarget(), id, "project"), () => forgetHubSession(guestTarget(), id)]) {
      const error = await caught(attempt);
      expect(error).toBeInstanceOf(HubSyncRequestError);
      expect(reasonOf(error)).toBe("not-found");
      const failure = describeHubFailure(error)!;
      expect(failure.message).toContain("not found or not shared with you");
      expect(failure.message).not.toContain(id);
      expect(failure.message).not.toContain("secret-title-marker");
    }
    // A session that does not exist at all answers the same words.
    const missing = describeHubFailure(await caught(() => shareHubSession(guestTarget(), randomUUID(), "project")))!;
    expect(missing.message).toBe(describeHubFailure(await caught(() => forgetHubSession(guestTarget(), id)))!.message);
    // The refused attempts changed nothing.
    expect((await listHubSessions(ownerTarget())).rows.find((row) => row.id === id)?.visibility).toBe("private");

    // Shared with the project: listed for the second person, who is not the owner.
    const shared = await shareHubSession(ownerTarget(), id, "project");
    expect(shared).toMatchObject({ id, visibility: "project" });
    const seenByGuest = (await listHubSessions(guestTarget())).rows.find((row) => row.id === id);
    expect(seenByGuest).toMatchObject({ id, title: "secret-title-marker", visibility: "project" });
    expect(seenByGuest!.ownerLabel.length).toBeGreaterThan(0);
    expect(seenByGuest!.ownerId).not.toBe(guest.person.principalId);
    expect(seenByGuest!.ownerId).toBe(w.person.principalId);
    for (const attempt of [() => shareHubSession(guestTarget(), id, "private"), () => forgetHubSession(guestTarget(), id)]) {
      const error = await caught(attempt);
      expect(reasonOf(error)).toBe("not-owner");
      expect(describeHubFailure(error)!.message).toContain("owner");
    }
    expect(await idsOf(guestTarget())).toContain(id);

    // Private again: gone for the second person, and the refusal is not-found again.
    await shareHubSession(ownerTarget(), id, "private");
    expect(await idsOf(guestTarget())).not.toContain(id);
    expect(reasonOf(await caught(() => shareHubSession(guestTarget(), id, "project")))).toBe("not-found");
  });
});

describe("listing", () => {
  test("pages until the Hub reports no next page; rows carry what a person needs to choose a session", async () => {
    const made = [await seed("page-1"), await seed("page-2"), await seed("page-3"), await seed("page-4"), await seed("page-5")];
    const wire = syncWire(w.h);
    const listing = await listHubSessions(ownerTarget(wire), { pageSize: 2, installationId: INSTALLATION });
    expect(listing.truncated).toBe(false);
    for (const id of made) expect(listing.rows.map((row) => row.id)).toContain(id);
    expect(new Set(listing.rows.map((row) => row.id)).size).toBe(listing.rows.length);
    const requests = wire.log.filter((exchange) => exchange.method === "GET");
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(requests.length).toBe(listing.pages);

    const row = listing.rows.find((entry) => entry.id === made[0])!;
    expect(row).toEqual({
      id: made[0]!, title: "page-1", ownerLabel: expect.any(String), ownerId: w.person.principalId, visibility: "private",
      machineLabel: "owner laptop", projectPath: "/work/repo", installationId: INSTALLATION, localSessionId: expect.stringMatching(/^local-/),
      syncedAt: expect.any(String), git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: true },
      generation: 0, lineCount: 0, fromThisInstallation: true,
    });
    // Without an installation identifier no row claims to come from this installation.
    expect((await listHubSessions(ownerTarget())).rows.every((entry) => entry.fromThisInstallation === false)).toBe(true);
    expect((await listHubSessions(ownerTarget(), { installationId: "another-installation" })).rows.every((entry) => entry.fromThisInstallation === false)).toBe(true);
  });

  test("the number of pages is bounded: reaching the bound is reported, never followed on", async () => {
    for (let index = 0; index < 4; index += 1) await seed(`bound-${index}`);
    const wire = syncWire(w.h);
    const listing = await listHubSessions(ownerTarget(wire), { pageSize: 1, maxPages: 2 });
    expect(listing).toMatchObject({ truncated: true, pages: 2 });
    expect(listing.rows).toHaveLength(2);
    expect(wire.log.filter((exchange) => exchange.method === "GET")).toHaveLength(2);
    expect(HUB_LIBRARY_MAX_PAGES).toBeGreaterThan(1);
    expect(Number.isSafeInteger(HUB_LIBRARY_MAX_PAGES)).toBe(true);
  });

  test("a Hub that keeps answering the same cursor does not loop forever", async () => {
    let calls = 0;
    const stuck: HubSyncFetch = async () => {
      calls += 1;
      return Response.json({ sessions: [], nextCursor: "same" });
    };
    const listing = await listHubSessions({ ...ownerTarget(), fetch: stuck }, { maxPages: 1_000 });
    expect(listing.truncated).toBe(true);
    expect(calls).toBeLessThanOrEqual(3);
  });

  test("a visibility that is not one of the two known values is listed as private, and none of its text is kept", async () => {
    const id = await seed("odd visibility");
    // What answers here stands in for anything that is not the Hub of this repository: the real page, with one field rewritten.
    const rewritten = (visibility: unknown): HubSyncFetch => async (input, init) => {
      const page = (await (await w.h.app.fetch(new Request(input, init))).json()) as { sessions: Record<string, unknown>[] };
      return Response.json({ ...page, sessions: page.sessions.map((session) => ({ ...session, visibility })) });
    };
    const visibilityThrough = async (visibility: unknown): Promise<unknown> =>
      (await listHubSessions({ ...ownerTarget(), fetch: rewritten(visibility) })).rows.find((row) => row.id === id)?.visibility;

    expect(await visibilityThrough("project")).toBe("project");
    expect(await visibilityThrough("private")).toBe("private");
    for (const odd of ["everyone\u001b[2J\u001b]0;owned\u0007", "PROJECT", "", 7, null, { toString: "project" }]) {
      expect(await visibilityThrough(odd)).toBe("private");
    }
  });

  test("an answer that is not a list is an invalid response", async () => {
    const odd: HubSyncFetch = async () => Response.json({ sessions: "none" });
    const error = await caught(() => listHubSessions({ ...ownerTarget(), fetch: odd }));
    expect(error).toBeInstanceOf(HubSyncTransportError);
    expect(reasonOf(error)).toBe("invalid-response");
  });
});

describe("forget", () => {
  const filesOf = (dir: string): Map<string, string> =>
    new Map((readdirSync(dir, { recursive: true }) as string[]).filter((name) => name !== "sync-state.json" && !name.endsWith("/")).flatMap((name) => {
      try {
        return [[name, readFileSync(path.join(dir, name), "utf8")] as [string, string]];
      } catch {
        return []; // a directory
      }
    }));

  test("the Hub copy is deleted with a tombstone, the local files stay byte for byte, the stop is recorded and nothing is sent for the session again", async () => {
    const ws = space();
    const local = ws.session();
    local.write(turns(3));
    const wire = syncWire(w.h);
    const env = w.env();
    const deps = sessionSyncUploadDeps({ dataDir: ws.dataDir, env, fetch: wire.fetch, now: () => new Date(w.h.now()), random: () => 0, collectGitState: async () => undefined });
    const binding = w.binding("auto");
    // The summary stating an interactive run is what makes the session one that is sent.
    patchSummary(local.dir, { runMode: "interactive" });
    const attempt = await syncSession(deps, binding, { sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath });
    expect(attempt.outcome).toMatchObject({ kind: "synced" });
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect(localSessionDirsOfHubSession(ws.cwd, ws.dataDir, hubSessionId)).toEqual([local.dir]);

    const before = filesOf(local.dir);
    const tombstone = await forgetHubSession(ownerTarget(wire), hubSessionId);
    expect(tombstone).toMatchObject({ id: hubSessionId, deleted: true, deletedBy: "owner" });
    // A later read answers session-deleted, for the owner only.
    const gone = await caught(() => new HubSyncClient({ hubUrl: origin, projectId: w.projectId, token: () => w.token.value, fetch: wire.fetch }).getSession(hubSessionId));
    expect(reasonOf(gone)).toBe("session-deleted");
    // The Hub answers a repeated delete by the owner with the tombstone again.
    expect(await forgetHubSession(ownerTarget(wire), hubSessionId)).toMatchObject({ id: hubSessionId, deleted: true });
    // Another person is told only that it is not found.
    expect(reasonOf(await caught(() => forgetHubSession(guestTarget(wire), hubSessionId)))).toBe("not-found");
    expect(await idsOf(ownerTarget())).not.toContain(hubSessionId);

    // Recording the stop: the state says stopped, the outbox entry is gone.
    enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);
    expect(readOutboxEntry(local.dir, ws.dataDir)).toBeDefined();
    expect(await forgetHubSessionAndStopSync(ownerTarget(wire), hubSessionId, [local.dir], ws.dataDir)).toEqual({
      kind: "forgotten", alreadyDeleted: false, localSessions: [{ sessionDir: local.dir, stopped: true }],
    });
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId, stopped: { code: "session-deleted" } });
    expect(readOutboxEntry(local.dir, ws.dataDir)).toBeUndefined();
    expect(filesOf(local.dir)).toEqual(before);

    // A later turn queues nothing and sends nothing.
    const timers = new FakeTimers();
    const requests = wire.log.length;
    const sender = startSessionSyncSender({
      dataDir: ws.dataDir, env, fetch: wire.fetch, now: () => new Date(w.h.now()), random: () => 0, timers, projectPaths: [ws.cwd],
      resolveBinding: async () => binding, collectGitState: async () => undefined, machineLabel: "fixture-laptop",
    });
    try {
      local.write(turns(5));
      emitSessionSyncSignal({ type: "turn-completed", handle: local.handle(), surface: "shell-readline", interactive: true });
      emitSessionSyncSignal({ type: "session-finalized", handle: local.handle(), surface: "shell-readline", interactive: true });
      await sender.flush(60_000);
      timers.fire((timer) => timer.delayMs !== 60_000);
      await sender.flush(60_000);
      expect(listOutboxEntries(ws.dataDir).entries).toEqual([]);
      expect(wire.log).toHaveLength(requests);
    } finally {
      sender.stop();
    }
  });

  test("a directory that has no sync state gets no stop record, and the answer says so", async () => {
    const ws = space();
    const local = ws.session();
    const hubSessionId = await seed("no-local-state");
    expect(await forgetHubSessionAndStopSync(ownerTarget(), hubSessionId, [local.dir], ws.dataDir)).toEqual({
      kind: "forgotten", alreadyDeleted: false, localSessions: [{ sessionDir: local.dir, stopped: false }],
    });
    expect(readSessionSyncState(local.dir)).toBeUndefined();
    expect(await idsOf(ownerTarget())).not.toContain(hubSessionId);
  });

  test("while the upload lock of the session is held nothing is deleted and no stop is written; once it is free the stop is recorded", async () => {
    const ws = space();
    const local = ws.session();
    const hubSessionId = await seed("held-by-an-upload");
    writeSessionSyncState(local.dir, { hubUrl: origin, hubProjectId: w.projectId, hubSessionId, generation: 0, seq: 0, contextVersion: 0, prefixDigest: "d" });
    const wire = syncWire(w.h);

    const held = await withSessionUploadLock(local.dir, ws.dataDir, () => forgetHubSessionAndStopSync(ownerTarget(wire), hubSessionId, [local.dir], ws.dataDir));
    expect(held).toEqual({ held: true, value: { kind: "upload-running" } });
    expect(wire.log).toEqual([]);
    expect(readSessionSyncState(local.dir)?.stopped).toBeUndefined();
    expect(await idsOf(ownerTarget())).toContain(hubSessionId);

    expect(await forgetHubSessionAndStopSync(ownerTarget(wire), hubSessionId, [local.dir], ws.dataDir)).toMatchObject({ kind: "forgotten", alreadyDeleted: false });
    expect(readSessionSyncState(local.dir)?.stopped?.code).toBe("session-deleted");
    // A second time: the local record says it was already deleted.
    expect(await forgetHubSessionAndStopSync(ownerTarget(wire), hubSessionId, [local.dir], ws.dataDir)).toMatchObject({ kind: "forgotten", alreadyDeleted: true });
  });
});

describe("failures are a closed set of reasons", () => {
  test("a missing token makes no request and says which variable to set, without a token in it", async () => {
    const wire = syncWire(w.h);
    const target: HubLibraryTarget = { ...ownerTarget(wire), env: {} };
    for (const attempt of [() => listHubSessions(target), () => shareHubSession(target, "x", "project"), () => forgetHubSession(target, "x")]) {
      const error = await caught(attempt);
      expect(error).toBeInstanceOf(HubSyncTokenMissingError);
      const failure = describeHubFailure(error, { tokenEnv: FIXTURE_TOKEN_ENV })!;
      expect(failure.reason).toBe("token-missing");
      expect(failure.message).toContain(FIXTURE_TOKEN_ENV);
      NO_TOKEN_IN(failure.message);
    }
    expect(wire.log).toEqual([]);
    // An empty value is no token either.
    expect(reasonOf(await caught(() => listHubSessions({ ...target, env: { [FIXTURE_TOKEN_ENV]: "" } })))).toBe("token-missing");
    expect(wire.log).toEqual([]);
  });

  test("the token is read from the environment at the time of the request", async () => {
    const env: Record<string, string | undefined> = {};
    const target: HubLibraryTarget = { ...ownerTarget(), env };
    expect(reasonOf(await caught(() => listHubSessions(target)))).toBe("token-missing");
    env[FIXTURE_TOKEN_ENV] = w.token.value;
    await listHubSessions(target);
  });

  test("a Hub that does not answer is hub-unreachable, and a token in the thrown text is cut out", async () => {
    const broken: HubSyncFetch = async () => { throw new TypeError(`connection refused while sending Bearer ${w.token.value}`); };
    const error = await caught(() => listHubSessions({ ...ownerTarget(), fetch: broken }));
    const failure = describeHubFailure(error)!;
    expect(failure.reason).toBe("hub-unreachable");
    NO_TOKEN_IN(failure.message);
    NO_TOKEN_IN(String((error as Error).message));
    const never: HubSyncFetch = async () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
    expect(reasonOf(await caught(() => forgetHubSession({ ...ownerTarget(), fetch: never }, "x")))).toBe("hub-unreachable");
  });

  test("a token the Hub does not know is token-rejected", async () => {
    const unknown = `kxp_${"u".repeat(43)}`;
    const error = await caught(() => listHubSessions({ ...ownerTarget(), env: { [FIXTURE_TOKEN_ENV]: unknown } }));
    const failure = describeHubFailure(error)!;
    expect(failure.reason).toBe("token-rejected");
    expect(failure.message).not.toContain(unknown);
  });

  test("every code the Hub can refuse with has a reason, and the fallback carries the Hub's code", () => {
    const refused = (status: number, code: SessionSyncErrorCode | undefined, message = "refused"): HubSyncRequestError =>
      new HubSyncRequestError("GET /x", status, { code, message, current: undefined, limit: undefined, tombstone: undefined });
    const table: [HubSyncRequestError, HubFailureReason][] = [
      [refused(401, "unauthorized"), "token-rejected"],
      [refused(403, "access-denied"), "access-denied"],
      [refused(403, "project-scope-denied"), "project-scope-denied"],
      [refused(404, "not-found"), "not-found"],
      [refused(403, "not-owner"), "not-owner"],
      [refused(410, "session-deleted"), "session-deleted"],
      [refused(503, "hub-busy"), "hub-busy"],
      [refused(503, "hub-stopping"), "hub-busy"],
      [refused(409, "stale-expectation"), "hub-refused"],
      [refused(500, undefined), "hub-refused"],
    ];
    for (const [error, reason] of table) expect(describeHubFailure(error)?.reason).toBe(reason);
    const fallback = describeHubFailure(refused(409, "stale-expectation"))!;
    expect(fallback).toMatchObject({ reason: "hub-refused", hubCode: "stale-expectation" });
    expect(fallback.message).toContain("stale-expectation");
    expect(describeHubFailure(new HubSyncTransportError("GET /x", "invalid-response", "not JSON"))?.reason).toBe("invalid-response");
    expect(describeHubFailure(new HubSyncTransportError("GET /x", "network", "down"))?.reason).toBe("hub-unreachable");
    expect(describeHubFailure(new HubSyncTransportError("GET /x", "timeout", ""))?.reason).toBe("hub-unreachable");
    // What is not one of these failures is not described: the caller keeps the error.
    expect(describeHubFailure(new RangeError("a bug"))).toBeUndefined();
    expect(describeHubFailure("text")).toBeUndefined();
  });

  test("the Hub's own message is cut in what a person reads, and the request address is not repeated in it", () => {
    const long = new HubSyncRequestError("GET /hub/v1/projects/p/synced-sessions", 409, { code: "stale-expectation", message: "m".repeat(2_000), current: undefined, limit: undefined, tombstone: undefined });
    const failure = describeHubFailure(long)!;
    expect(failure.message.length).toBeLessThan(600);
    expect(failure.message).not.toContain("/hub/v1/");
  });
});

describe("resolving an identifier", () => {
  const withState = (ws: Workspace, local: { dir: string }, hubSessionId: string): void => {
    writeSessionSyncState(local.dir, { hubUrl: origin, hubProjectId: w.projectId, hubSessionId, generation: 0, seq: 0, contextVersion: 0, prefixDigest: "d" });
    expect(ws).toBeDefined();
  };

  test("a local session id or a unique prefix becomes the Hub session id of its sync state; anything else is a Hub session id as it stands", () => {
    const ws = space();
    const local = ws.session();
    withState(ws, local, "hub-session-1");
    expect(resolveHubSessionId(ws.cwd, ws.dataDir, local.id)).toEqual({ kind: "local", hubSessionId: "hub-session-1", localSessionId: local.id, sessionDir: local.dir });
    expect(resolveHubSessionId(ws.cwd, ws.dataDir, local.id.slice(0, 8))).toMatchObject({ kind: "local", hubSessionId: "hub-session-1" });
    expect(resolveHubSessionId(ws.cwd, ws.dataDir, `  ${local.id}  `)).toMatchObject({ kind: "local", hubSessionId: "hub-session-1" });
    // The short form the local listing prints: the end of the identifier, not its start.
    expect(resolveHubSessionId(ws.cwd, ws.dataDir, shortSessionId(local.id))).toEqual({ kind: "local", hubSessionId: "hub-session-1", localSessionId: local.id, sessionDir: local.dir });
    const hub = randomUUID();
    expect(resolveHubSessionId(ws.cwd, ws.dataDir, hub)).toEqual({ kind: "hub", hubSessionId: hub });
    // A checkout without sessions has nothing to map.
    expect(resolveHubSessionId(ws.checkout("elsewhere"), ws.dataDir, "abc")).toEqual({ kind: "hub", hubSessionId: "abc" });
  });

  test("a prefix of several local sessions is an error naming no Hub session", () => {
    const ws = space();
    const made = Array.from({ length: 17 }, () => createSession({ cwd: ws.cwd, dataDir: ws.dataDir, provider: "fixture-provider", model: "fixture-model" }));
    const first = made.map((handle) => handle.summary.id).find((id, index, all) => all.findIndex((other) => other[0] === id[0]) !== index)!;
    const error = (() => {
      try {
        resolveHubSessionId(ws.cwd, ws.dataDir, first[0]!);
      } catch (thrown) {
        return thrown;
      }
      throw new Error("expected an error");
    })();
    expect(error).toBeInstanceOf(HubLibraryError);
    expect((error as HubLibraryError).reason).toBe("ambiguous-session-id");
    expect(describeHubFailure(error)).toMatchObject({ reason: "ambiguous-session-id" });
  });

  test("a short form shared by two local sessions is refused, and the message names both", () => {
    const ws = space();
    const ids = ["aaaaaaaa-0000-4000-8000-0000deadbeef", "bbbbbbbb-0000-4000-8000-1111deadbeef"];
    for (const id of ids) createSession({ cwd: ws.cwd, dataDir: ws.dataDir, provider: "fixture-provider", model: "fixture-model", id });
    let thrown: unknown;
    try {
      resolveHubSessionId(ws.cwd, ws.dataDir, "deadbeef");
    } catch (error) {
      thrown = error;
    }
    expect((thrown as HubLibraryError).reason).toBe("ambiguous-session-id");
    for (const id of ids) expect((thrown as HubLibraryError).message).toContain(id);
    // The full identifier of one of them is not ambiguous.
    expect(() => resolveHubSessionId(ws.cwd, ws.dataDir, ids[0]!)).toThrow(/has not been copied to the Hub/);
  });

  test("a local session that was never synced is an error, not a Hub session id; an empty identifier is refused", () => {
    const ws = space();
    const local = ws.session();
    const error = (() => {
      try {
        resolveHubSessionId(ws.cwd, ws.dataDir, local.id);
      } catch (thrown) {
        return thrown;
      }
      throw new Error("expected an error");
    })();
    expect((error as HubLibraryError).reason).toBe("session-not-synced");
    expect(() => resolveHubSessionId(ws.cwd, ws.dataDir, "  ")).toThrow(HubLibraryError);
  });
});
