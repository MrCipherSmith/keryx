import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSession } from "../store";
import { enqueueOutboxEntry, readOutboxEntry, recordOutboxBlocked, recordOutboxFailure } from "./outbox";
import { SESSION_SYNC_STATE_FILE, writeSessionSyncState, writeSessionSyncStop } from "./state";
import { sessionSyncStatus } from "./status";

/**
 * The state `keryx sessions list` shows, derived from the records the real
 * outbox and sync-state writers leave. No network and no Hub: this reads files.
 */

const roots: string[] = [];

function fixture(): { dataDir: string; dir: string; ref: { sessionId: string; sessionDir: string; projectPath: string } } {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-sync-status-"));
  roots.push(root);
  const dataDir = path.join(root, "data");
  const cwd = path.join(root, "checkout");
  mkdirSync(cwd, { recursive: true });
  const handle = createSession({ cwd, dataDir, provider: "fixture-provider", model: "fixture-model" });
  return { dataDir, dir: handle.dir, ref: { sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath } };
}

const at = (iso: string) => () => iso;
const SYNCED = { hubUrl: "https://hub.example", hubProjectId: "project-1", hubSessionId: "hub-session-1", generation: 0, seq: 4, contextVersion: 1, prefixDigest: "a".repeat(64) };
const outboxFile = (dataDir: string, dir: string): string =>
  path.join(dataDir, "sync", "outbox", `${createHash("sha256").update(dir).digest("hex")}.json`);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sessionSyncStatus", () => {
  test("no record at all is none", () => {
    const { dataDir, dir } = fixture();
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "none" });
  });

  test("a queued turn is pending, with zero attempts and the time it was queued", () => {
    const { dataDir, dir, ref } = fixture();
    enqueueOutboxEntry(ref, dataDir, at("2030-01-01T00:00:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "pending", attempts: 0, at: "2030-01-01T00:00:00.000Z" });
  });

  test("a sync state without an entry is synced, at the last acknowledged upload", () => {
    const { dataDir, dir } = fixture();
    writeSessionSyncState(dir, SYNCED, at("2030-01-02T00:00:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "synced", at: "2030-01-02T00:00:00.000Z" });
  });

  test("a synced session with a new queued turn is pending again", () => {
    const { dataDir, dir, ref } = fixture();
    writeSessionSyncState(dir, SYNCED, at("2030-01-02T00:00:00.000Z"));
    enqueueOutboxEntry(ref, dataDir, at("2030-01-03T00:00:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toMatchObject({ state: "pending", at: "2030-01-03T00:00:00.000Z" });
  });

  test("retrying and failing carry the last error's code, message, time and the attempt count", () => {
    const { dataDir, dir, ref } = fixture();
    enqueueOutboxEntry(ref, dataDir, at("2030-01-01T00:00:00.000Z"));
    recordOutboxFailure(dir, "retrying", { code: "transport", message: "the Hub did not answer", nextAttemptAt: "2030-01-01T00:00:10.000Z" }, dataDir, at("2030-01-01T00:00:05.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({
      state: "retrying", reason: "transport", detail: "the Hub did not answer", attempts: 1, at: "2030-01-01T00:00:05.000Z",
    });
    recordOutboxFailure(dir, "failing", { code: "not-found", message: "the Hub does not know this session", nextAttemptAt: "2030-01-01T00:20:00.000Z" }, dataDir, at("2030-01-01T00:05:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({
      state: "failing", reason: "not-found", detail: "the Hub does not know this session", attempts: 2, at: "2030-01-01T00:05:00.000Z",
    });
  });

  test("blocked names what blocks it and does not count an attempt", () => {
    const { dataDir, dir, ref } = fixture();
    enqueueOutboxEntry(ref, dataDir, at("2030-01-01T00:00:00.000Z"));
    recordOutboxBlocked(dir, { code: "token-missing", message: "no token in the environment", nextAttemptAt: "2030-01-01T00:15:00.000Z" }, dataDir, at("2030-01-01T00:00:01.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({
      state: "blocked", reason: "token-missing", detail: "no token in the environment", attempts: 0, at: "2030-01-01T00:00:01.000Z",
    });
  });

  test("a stop record is stopped whatever the outbox holds", () => {
    const { dataDir, dir, ref } = fixture();
    writeSessionSyncState(dir, SYNCED, at("2030-01-02T00:00:00.000Z"));
    writeSessionSyncStop(dir, { code: "session-deleted", message: "deleted on the Hub" }, undefined, at("2030-01-04T00:00:00.000Z"));
    const stopped = { state: "stopped", reason: "session-deleted", detail: "deleted on the Hub", at: "2030-01-04T00:00:00.000Z" } as const;
    expect(sessionSyncStatus(dir, { dataDir })).toEqual(stopped);
    enqueueOutboxEntry(ref, dataDir);
    expect(readOutboxEntry(dir, dataDir)).toBeDefined();
    expect(sessionSyncStatus(dir, { dataDir })).toEqual(stopped);
  });

  test("a record that cannot be read counts as absent and never throws", () => {
    const { dataDir, dir, ref } = fixture();
    // A damaged sync state alone: nothing is known.
    writeFileSync(path.join(dir, SESSION_SYNC_STATE_FILE), "{ not json");
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "none" });
    // With a usable entry beside it the entry still shows.
    enqueueOutboxEntry(ref, dataDir);
    expect(sessionSyncStatus(dir, { dataDir }).state).toBe("pending");
    // A damaged entry beside a usable state: the state shows.
    writeSessionSyncState(dir, SYNCED);
    writeFileSync(outboxFile(dataDir, dir), "[1, 2");
    expect(readOutboxEntry(dir, dataDir)).toBeUndefined();
    expect(sessionSyncStatus(dir, { dataDir }).state).toBe("synced");
    // Both damaged, and a directory that does not exist.
    writeFileSync(path.join(dir, SESSION_SYNC_STATE_FILE), "\u0000");
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "none" });
    expect(sessionSyncStatus(path.join(dir, "no-such-session"), { dataDir })).toEqual({ state: "none" });
    // A data directory that is a file.
    const blocker = path.join(path.dirname(dataDir), "not-a-directory");
    writeFileSync(blocker, "");
    expect(sessionSyncStatus(dir, { dataDir: blocker })).toEqual({ state: "none" });
  });
});
