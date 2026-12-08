// `keryx sessions list` — the LIVE column and the `live` JSON field (flow 271, AC10).
//
// A session leased by a heartbeating shell reads `live`, one whose holder is on
// this host with a live pid but an old heartbeat reads `stale`, and an unleased
// one reads blank / null. The lease state is produced by writing `owner.json`
// directly, so no timer or second process is involved.
//
// Isolation: every test points `KERYX_DATA_DIR` at a fresh temp directory, so
// nothing here reads or writes the developer's real sessions.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSession, sessionDir, shortSessionId } from "../session";
import { SESSION_LEASE_STALE_MS, sessionLeasePath, type SessionLeaseOwner } from "../session/lease";
import { enqueueOutboxEntry, recordOutboxBlocked, recordOutboxFailure } from "../session/sync/outbox";
import { SESSION_SYNC_STATE_FILE, writeSessionSyncState, writeSessionSyncStop } from "../session/sync/state";
import { sessionsCommand } from "./sessions";

let dataDir: string;
let projectDir: string;
let previousDataDir: string | undefined;
let logged: string[];
let restoreLog: () => void;

function captureConsole(): () => void {
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  return () => {
    console.log = originalLog;
  };
}

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-list-data-")));
  projectDir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-list-proj-")));
  previousDataDir = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = dataDir;
  logged = [];
  restoreLog = captureConsole();
  process.exitCode = 0;
});

afterEach(() => {
  restoreLog();
  if (previousDataDir === undefined) {
    delete process.env.KERYX_DATA_DIR;
  } else {
    process.env.KERYX_DATA_DIR = previousDataDir;
  }
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
  process.exitCode = 0;
});

function seedSession(title: string): string {
  return createSession({ cwd: projectDir, title, provider: "fake-provider", model: "fixture-model" }).summary.id;
}

/**
 * Lease `sessionId` for another instance: this host, a live pid (ours), a
 * foreign instance id so it never reads as `mine`, heartbeating `ageMs` ago.
 */
function leaseFor(sessionId: string, ageMs: number): void {
  const lockPath = sessionLeasePath(projectDir, sessionId);
  mkdirSync(lockPath, { recursive: true });
  const at = new Date(Date.now() - ageMs).toISOString();
  const owner: SessionLeaseOwner = {
    schemaVersion: 1,
    token: randomUUID(),
    pid: process.pid,
    host: hostname(),
    instanceId: randomUUID(),
    name: null,
    acquiredAt: at,
    heartbeatAt: at,
  };
  writeFileSync(path.join(lockPath, "owner.json"), JSON.stringify(owner));
}

async function runSessions(args: string[]): Promise<void> {
  const originalCwd = process.cwd();
  process.chdir(projectDir);
  try {
    await sessionsCommand(args);
  } finally {
    process.chdir(originalCwd);
  }
}

function seedThree(): { liveId: string; staleId: string; freeId: string } {
  const freeId = seedSession("nobody holds this");
  const staleId = seedSession("hung holder");
  const liveId = seedSession("open elsewhere");
  leaseFor(liveId, 0);
  leaseFor(staleId, SESSION_LEASE_STALE_MS * 4);
  return { liveId, staleId, freeId };
}

describe("keryx sessions list: text another machine may have written", () => {
  test("control sequences in a session's provider, model and title are printed as text", async () => {
    const esc = "\u001b";
    createSession({ cwd: projectDir, title: `t${esc}[2J‮`, provider: `p${esc}[2J`, model: "m‮" });

    await runSessions(["list"]);

    const table = logged.join("\n");
    expect(table).toContain("p\\x1b[2J/m\\u202e ");
    expect(table).toContain("t\\x1b[2J\\u202e");
    expect(table).not.toContain(esc);
    expect(table).not.toContain("‮");
  });
});

describe("keryx sessions list — LIVE (flow 271, AC10)", () => {
  test("the table shows live, stale and blank in the LIVE column", async () => {
    const { liveId, staleId, freeId } = seedThree();

    await runSessions(["list"]);

    const header = logged.find((line) => line.startsWith("ID"));
    expect(header).toBeDefined();
    const liveCol = (header as string).indexOf("LIVE");
    const modelCol = (header as string).indexOf("MODEL");
    expect(liveCol).toBeGreaterThan(0);
    expect(modelCol).toBeGreaterThan(liveCol);

    const cell = (id: string): string => {
      const row = logged.find((line) => line.startsWith(shortSessionId(id)));
      expect(row).toBeDefined();
      return (row as string).slice(liveCol, modelCol).trim();
    };
    expect(cell(liveId)).toBe("live");
    expect(cell(staleId)).toBe("stale");
    expect(cell(freeId)).toBe("");
  });

  test("--json carries live: \"live\" | \"stale\" | null on every row", async () => {
    const { liveId, staleId, freeId } = seedThree();

    await runSessions(["list", "--json"]);

    const payload = JSON.parse(logged.join("\n")) as { sessions: { id: string; live: unknown }[] };
    const live = new Map(payload.sessions.map((s) => [s.id, s.live]));
    expect(payload.sessions.length).toBe(3);
    expect(payload.sessions.every((s) => "live" in s)).toBe(true);
    expect(live.get(liveId)).toBe("live");
    expect(live.get(staleId)).toBe("stale");
    expect(live.get(freeId)).toBeNull();
  });

  test("an unreadable lease shows ? (null in --json) and does not fail the listing (review F6)", async () => {
    const { liveId } = seedThree();
    const brokenId = seedSession("unreadable lease");
    // ENOTDIR: the lease path resolves through a regular file.
    const blocker = path.join(projectDir, "not-a-dir");
    writeFileSync(blocker, "");
    symlinkSync(path.join(blocker, "active.lease"), sessionLeasePath(projectDir, brokenId));

    await runSessions(["list"]);
    const header = logged.find((line) => line.startsWith("ID")) as string;
    const liveCol = header.indexOf("LIVE");
    const modelCol = header.indexOf("MODEL");
    const cell = (id: string): string =>
      (logged.find((line) => line.startsWith(shortSessionId(id))) as string).slice(liveCol, modelCol).trim();
    expect(cell(brokenId)).toBe("?");
    expect(cell(liveId)).toBe("live");

    logged = [];
    await runSessions(["list", "--json"]);
    const payload = JSON.parse(logged.join("\n")) as { sessions: { id: string; live: unknown }[] };
    expect(payload.sessions.length).toBe(4);
    expect(payload.sessions.find((s) => s.id === brokenId)?.live).toBeNull();
    expect(process.exitCode).toBe(0);
  });

  test("a title with escape, bidi or zero-width characters is printed escaped, never raw", async () => {
    const id = seedSession("fork \u001b[2J\u202eevil\u200b");

    await runSessions(["list"]);

    const row = logged.find((line) => line.startsWith(shortSessionId(id))) as string;
    expect(row).toBeDefined();
    // eslint-disable-next-line no-control-regex -- the point is that no control character reaches the terminal
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(row)).toBe(false);
    expect(row).toContain("fork ");
  });

  test("help describes the LIVE column", async () => {
    await runSessions(["--help"]);
    expect(logged.join("\n")).toContain("LIVE");
  });
});

// The SYNC column and the `sync` JSON field (hub-session-sync 7). The states are
// produced by the real outbox and sync-state writers; no Hub is involved because
// a listing reads files only.
describe("keryx sessions list — SYNC", () => {
  const SYNCED = { hubUrl: "https://hub.example", hubProjectId: "project-1", hubSessionId: "hub-session-1", generation: 0, seq: 2, contextVersion: 1, prefixDigest: "a".repeat(64) };
  const NEXT = "2030-01-01T00:15:00.000Z";
  const dirOf = (id: string): string => sessionDir(projectDir, id);
  const queue = (id: string): void => {
    enqueueOutboxEntry({ sessionId: id, sessionDir: dirOf(id), projectPath: projectDir });
  };

  function seedEveryState(): Record<"none" | "pending" | "synced" | "retrying" | "failing" | "blocked" | "stopped", string> {
    const ids = {
      none: seedSession("never synced"),
      pending: seedSession("waits to be sent"),
      synced: seedSession("on the hub"),
      retrying: seedSession("failed once"),
      failing: seedSession("keeps failing"),
      blocked: seedSession("no token"),
      stopped: seedSession("deleted there"),
    };
    queue(ids.pending);
    writeSessionSyncState(dirOf(ids.synced), SYNCED);
    queue(ids.retrying);
    recordOutboxFailure(dirOf(ids.retrying), "retrying", { code: "transport", message: "the Hub did not answer", nextAttemptAt: NEXT });
    queue(ids.failing);
    recordOutboxFailure(dirOf(ids.failing), "failing", { code: "not-found", message: "the Hub does not know this session", nextAttemptAt: NEXT });
    queue(ids.blocked);
    recordOutboxBlocked(dirOf(ids.blocked), { code: "token-missing", message: "the token variable is not set", nextAttemptAt: NEXT });
    writeSessionSyncState(dirOf(ids.stopped), SYNCED);
    writeSessionSyncStop(dirOf(ids.stopped), { code: "session-deleted", message: "deleted on the Hub" });
    return ids;
  }

  test("the table shows the state in a SYNC column between MODEL and TITLE, blank for a session that never synced", async () => {
    const ids = seedEveryState();

    await runSessions(["list"]);

    const header = logged.find((line) => line.startsWith("ID")) as string;
    const modelCol = header.indexOf("MODEL");
    const syncCol = header.indexOf("SYNC");
    const titleCol = header.indexOf("TITLE");
    expect(syncCol).toBeGreaterThan(modelCol);
    expect(titleCol).toBeGreaterThan(syncCol);
    for (const [state, id] of Object.entries(ids)) {
      const row = logged.find((line) => line.startsWith(shortSessionId(id))) as string;
      expect(row).toBeDefined();
      expect(row.slice(syncCol, titleCol).trim()).toBe(state === "none" ? "" : state);
    }
  });

  test("no listed session has a sync state: the table has no SYNC column and the title starts where it does without sync", async () => {
    const id = seedSession("never synced");

    await runSessions(["list"]);

    const header = logged.find((line) => line.startsWith("ID")) as string;
    expect(header).toBe(`${"ID".padEnd(10)}${"UPDATED".padEnd(22)}${"MSGS".padEnd(6)}${"LIVE".padEnd(7)}${"MODEL".padEnd(24)}TITLE`);
    const row = logged.find((line) => line.startsWith(shortSessionId(id))) as string;
    expect(row.slice(header.indexOf("TITLE"))).toBe("never synced");

    // One session with a state brings the column back for every row.
    queue(id);
    logged = [];
    await runSessions(["list"]);
    expect(logged.find((line) => line.startsWith("ID"))).toContain("SYNC");
  });

  test("failing, blocked and stopped have a second line with the reason and the last error; the other states have none", async () => {
    const ids = seedEveryState();

    await runSessions(["list"]);

    const under = (id: string): string | undefined => {
      const next = logged[logged.findIndex((line) => line.startsWith(shortSessionId(id))) + 1];
      return next !== undefined && next.trimStart().startsWith("! sync") ? next.trim() : undefined;
    };
    expect(under(ids.failing)).toBe("! sync failing: not-found: the Hub does not know this session");
    expect(under(ids.blocked)).toBe("! sync blocked: token-missing: the token variable is not set");
    expect(under(ids.stopped)).toBe("! sync stopped: session-deleted: deleted on the Hub");
    for (const quiet of [ids.none, ids.pending, ids.synced, ids.retrying]) expect(under(quiet)).toBeUndefined();
    expect(logged.filter((line) => line.includes("! sync"))).toHaveLength(3);
  });

  test("--json carries sync: null for a session that never synced and { state, reason, detail, attempts, at } otherwise", async () => {
    const ids = seedEveryState();

    await runSessions(["list", "--json"]);

    const payload = JSON.parse(logged.join("\n")) as { sessions: { id: string; sync: Record<string, unknown> | null }[] };
    const sync = new Map(payload.sessions.map((row) => [row.id, row.sync]));
    expect(payload.sessions.every((row) => "sync" in row)).toBe(true);
    expect(sync.get(ids.none)).toBeNull();
    expect(sync.get(ids.pending)).toMatchObject({ state: "pending", attempts: 0 });
    expect(Object.keys(sync.get(ids.pending)!)).toEqual(["state", "attempts", "at"]);
    expect(sync.get(ids.synced)).toMatchObject({ state: "synced" });
    expect(sync.get(ids.retrying)).toMatchObject({ state: "retrying", reason: "transport", detail: "the Hub did not answer", attempts: 1 });
    expect(sync.get(ids.failing)).toMatchObject({ state: "failing", reason: "not-found", detail: "the Hub does not know this session", attempts: 1 });
    expect(Object.keys(sync.get(ids.failing)!)).toEqual(["state", "reason", "detail", "attempts", "at"]);
    expect(sync.get(ids.blocked)).toMatchObject({ state: "blocked", reason: "token-missing", detail: "the token variable is not set", attempts: 0 });
    expect(sync.get(ids.stopped)).toMatchObject({ state: "stopped", reason: "session-deleted", detail: "deleted on the Hub" });
    for (const value of sync.values()) {
      if (value !== null) expect(typeof value.at).toBe("string");
    }
  });

  test("a sync state or an outbox entry that cannot be read does not fail the listing: the session reads as never synced", async () => {
    const ids = seedEveryState();
    writeFileSync(path.join(dirOf(ids.synced), SESSION_SYNC_STATE_FILE), "{ not json");
    const entryFile = path.join(dataDir, "sync", "outbox", `${createHash("sha256").update(dirOf(ids.pending)).digest("hex")}.json`);
    writeFileSync(entryFile, "[1, 2");

    await runSessions(["list"]);
    const header = logged.find((line) => line.startsWith("ID")) as string;
    const cell = (id: string): string =>
      (logged.find((line) => line.startsWith(shortSessionId(id))) as string).slice(header.indexOf("SYNC"), header.indexOf("TITLE")).trim();
    expect(cell(ids.synced)).toBe("");
    expect(cell(ids.pending)).toBe("");
    expect(cell(ids.failing)).toBe("failing");

    logged = [];
    await runSessions(["list", "--json"]);
    const payload = JSON.parse(logged.join("\n")) as { sessions: { id: string; sync: unknown }[] };
    expect(payload.sessions).toHaveLength(7);
    expect(payload.sessions.find((row) => row.id === ids.synced)?.sync).toBeNull();
    expect(payload.sessions.find((row) => row.id === ids.pending)?.sync).toBeNull();
    expect(process.exitCode).toBe(0);
  });

  test("an error message with escape or bidi characters is printed escaped under the row, never raw", async () => {
    const id = seedSession("hostile error");
    queue(id);
    recordOutboxFailure(dirOf(id), "failing", { code: "transport", message: "refused \u001b[2J\u202eby the peer", nextAttemptAt: NEXT });

    await runSessions(["list"]);

    const line = logged.find((candidate) => candidate.includes("! sync failing")) as string;
    expect(line).toBeDefined();
    // eslint-disable-next-line no-control-regex -- the point is that no control character reaches the terminal
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(line)).toBe(false);
    expect(line).toContain("transport: refused ");
  });

  test("help describes the SYNC column, its states and the sync subcommand", async () => {
    await runSessions(["--help"]);
    const help = logged.join("\n");
    expect(help).toContain("keryx sessions sync [<id>] [--json]");
    expect(help).toContain("SYNC");
    for (const state of ["pending", "synced", "retrying", "failing", "blocked", "stopped"]) expect(help).toContain(`"${state}"`);
    for (const mode of ["off", "manual", "auto"]) expect(help).toContain(mode);
    expect(help).toContain("checkout root");
  });
});
