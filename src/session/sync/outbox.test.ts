import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  enqueueOutboxEntry,
  listOutboxEntries,
  OUTBOX_BACKOFF_CAP_MS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_ERROR_MESSAGE_CHARS,
  outboxBackoffDelayMs,
  readOutboxEntry,
  recordOutboxBlocked,
  recordOutboxFailure,
  removeOutboxEntry,
  removeOutboxEntryIfUnchanged,
} from "./outbox";

let dataDir = "";

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-sync-outbox-")));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const outboxDir = () => path.join(dataDir, "sync", "outbox");
const DIR_A = "/data/sessions/project-a/session-1";
const input = (sessionDir = DIR_A, sessionId = "session-1") => ({ sessionId, sessionDir, projectPath: "/work/project-a" });
const at = (n: number) => `2026-12-07T00:00:0${n}.000Z`;

describe("outbox entries", () => {
  test("enqueue creates a pending entry that survives a re-read", () => {
    const created = enqueueOutboxEntry(input(), dataDir, () => at(1));
    expect(created).toMatchObject({
      schemaVersion: 1,
      sessionId: "session-1",
      sessionDir: DIR_A,
      projectPath: "/work/project-a",
      enqueuedAt: at(1),
      attempts: 0,
      status: "pending",
    });
    expect(created.revision.length).toBeGreaterThan(0);
    expect("nextAttemptAt" in created).toBe(false);
    expect("lastError" in created).toBe(false);
    expect(readOutboxEntry(DIR_A, dataDir)).toEqual(created);
  });

  test("the file holds only the documented keys", () => {
    enqueueOutboxEntry(input(), dataDir, () => at(1));
    recordOutboxFailure(DIR_A, "retrying", { code: "net", message: "down", nextAttemptAt: at(5) }, dataDir, () => at(2));
    const [name] = readdirSync(outboxDir());
    const stored = JSON.parse(readFileSync(path.join(outboxDir(), name!), "utf8")) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual(
      ["attempts", "enqueuedAt", "lastError", "nextAttemptAt", "projectPath", "revision", "schemaVersion", "sessionDir", "sessionId", "status"].sort(),
    );
    expect(Object.keys(stored.lastError as object).sort()).toEqual(["at", "code", "message"]);
  });

  test("a bare entry has no key beyond the identifiers and counters", () => {
    enqueueOutboxEntry(input(), dataDir);
    const [name] = readdirSync(outboxDir());
    const stored = JSON.parse(readFileSync(path.join(outboxDir(), name!), "utf8")) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual(
      ["attempts", "enqueuedAt", "projectPath", "revision", "schemaVersion", "sessionDir", "sessionId", "status"].sort(),
    );
  });

  test("enqueue of an existing entry refreshes time and revision but keeps the backoff", () => {
    const first = enqueueOutboxEntry(input(), dataDir, () => at(1));
    recordOutboxFailure(DIR_A, "retrying", { code: "net", message: "down", nextAttemptAt: at(9) }, dataDir, () => at(2));
    const second = enqueueOutboxEntry(input(), dataDir, () => at(3));
    expect(second.revision).not.toBe(first.revision);
    expect(second.enqueuedAt).toBe(at(3));
    expect(second).toMatchObject({
      attempts: 1,
      status: "retrying",
      nextAttemptAt: at(9),
      lastError: { code: "net", message: "down", at: at(2) },
    });
  });

  test("two session directories with the same session id do not collide", () => {
    const dirB = "/data/sessions/project-b/session-1";
    enqueueOutboxEntry(input(DIR_A, "same-id"), dataDir);
    enqueueOutboxEntry(input(dirB, "same-id"), dataDir);
    expect(readdirSync(outboxDir())).toHaveLength(2);
    expect(readOutboxEntry(DIR_A, dataDir)?.sessionDir).toBe(DIR_A);
    expect(readOutboxEntry(dirB, dataDir)?.sessionDir).toBe(dirB);
    removeOutboxEntry(DIR_A, dataDir);
    expect(readOutboxEntry(dirB, dataDir)).toBeDefined();
  });

  test("an id with path characters cannot leave the folder", () => {
    const hostile = "/data/sessions/../../etc/passwd";
    enqueueOutboxEntry(input(hostile, "../../escape"), dataDir);
    const names = readdirSync(outboxDir());
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f]{64}\.json$/);
    expect(readdirSync(path.join(dataDir, "sync"))).toEqual(["outbox"]);
  });

  test("enqueue refuses empty identifiers and writes nothing", () => {
    expect(() => enqueueOutboxEntry({ ...input(), sessionId: "" }, dataDir)).toThrow(TypeError);
    expect(() => enqueueOutboxEntry({ ...input(), sessionDir: "" }, dataDir)).toThrow(TypeError);
    expect(() => enqueueOutboxEntry({ ...input(), projectPath: "" }, dataDir)).toThrow(TypeError);
    expect(listOutboxEntries(dataDir)).toEqual({ entries: [], skipped: 0 });
  });

  test("the file and its directory are owner-only and no temporary file remains", () => {
    enqueueOutboxEntry(input(), dataDir);
    enqueueOutboxEntry(input(), dataDir);
    const names = readdirSync(outboxDir());
    expect(names).toHaveLength(1);
    expect(names[0]!.endsWith(".json")).toBe(true);
    if (process.platform === "win32") return;
    expect(statSync(outboxDir()).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(outboxDir(), names[0]!)).mode & 0o777).toBe(0o600);
  });
});

describe("listing", () => {
  test("an absent folder lists as empty", () => {
    expect(listOutboxEntries(dataDir)).toEqual({ entries: [], skipped: 0 });
  });

  test("lists oldest first and skips and counts unusable files without throwing", () => {
    enqueueOutboxEntry(input("/s/2", "two"), dataDir, () => at(2));
    enqueueOutboxEntry(input("/s/1", "one"), dataDir, () => at(1));
    writeFileSync(path.join(outboxDir(), `${"a".repeat(64)}.json`), "{not json");
    writeFileSync(path.join(outboxDir(), `${"b".repeat(64)}.json`), JSON.stringify({ schemaVersion: 1 }));
    mkdirSync(path.join(outboxDir(), "a-directory"));
    writeFileSync(path.join(outboxDir(), "stray.tmp"), "x");
    const listing = listOutboxEntries(dataDir);
    expect(listing.entries.map((entry) => entry.sessionId)).toEqual(["one", "two"]);
    expect(listing.skipped).toBe(2);
  });

  test("a well-formed file under a name that is not the hash of its directory is skipped", () => {
    enqueueOutboxEntry(input(), dataDir);
    const [name] = readdirSync(outboxDir());
    const body = readFileSync(path.join(outboxDir(), name!), "utf8");
    writeFileSync(path.join(outboxDir(), `${"d".repeat(64)}.json`), body);
    expect(listOutboxEntries(dataDir)).toMatchObject({ skipped: 1 });
    expect(listOutboxEntries(dataDir).entries).toHaveLength(1);
  });

  test("a corrupt file reads as absent and the next enqueue replaces it", () => {
    enqueueOutboxEntry(input(), dataDir);
    const [name] = readdirSync(outboxDir());
    writeFileSync(path.join(outboxDir(), name!), "garbage");
    expect(readOutboxEntry(DIR_A, dataDir)).toBeUndefined();
    const fresh = enqueueOutboxEntry(input(), dataDir);
    expect(fresh.attempts).toBe(0);
    expect(readOutboxEntry(DIR_A, dataDir)).toEqual(fresh);
  });
});

describe("recording results", () => {
  test("a failed attempt increments attempts and sets status, error and next time; the revision stays", () => {
    const created = enqueueOutboxEntry(input(), dataDir, () => at(1));
    const one = recordOutboxFailure(DIR_A, "retrying", { code: "net", message: "down", nextAttemptAt: at(5) }, dataDir, () => at(2));
    expect(one).toMatchObject({
      attempts: 1,
      status: "retrying",
      nextAttemptAt: at(5),
      lastError: { code: "net", message: "down", at: at(2) },
      revision: created.revision,
      enqueuedAt: at(1),
    });
    const two = recordOutboxFailure(DIR_A, "failing", { code: "net", message: "still down" }, dataDir, () => at(3));
    expect(two).toMatchObject({ attempts: 2, status: "failing", lastError: { message: "still down", at: at(3) } });
    expect("nextAttemptAt" in (two ?? {})).toBe(false);
    expect(readOutboxEntry(DIR_A, dataDir)).toEqual(two);
  });

  test("the stored message is clipped to 500 characters", () => {
    enqueueOutboxEntry(input(), dataDir);
    const long = "x".repeat(OUTBOX_MAX_ERROR_MESSAGE_CHARS + 300);
    const entry = recordOutboxFailure(DIR_A, "retrying", { code: "big", message: long }, dataDir);
    expect(entry?.lastError?.message).toHaveLength(500);
    expect(readOutboxEntry(DIR_A, dataDir)?.lastError?.message).toBe("x".repeat(500));
    const short = recordOutboxFailure(DIR_A, "retrying", { code: "small", message: "ok" }, dataDir);
    expect(short?.lastError?.message).toBe("ok");
  });

  test("a blocked result sets status, error and next time and leaves attempts unchanged", () => {
    enqueueOutboxEntry(input(), dataDir, () => at(1));
    recordOutboxFailure(DIR_A, "retrying", { code: "net", message: "down" }, dataDir);
    const blocked = recordOutboxBlocked(DIR_A, { code: "auth", message: "token refused", nextAttemptAt: at(8) }, dataDir, () => at(4));
    expect(blocked).toMatchObject({
      attempts: 1,
      status: "blocked",
      nextAttemptAt: at(8),
      lastError: { code: "auth", message: "token refused", at: at(4) },
    });
  });

  test("recording against a session with no entry does nothing", () => {
    expect(recordOutboxFailure(DIR_A, "retrying", { code: "c", message: "m" }, dataDir)).toBeUndefined();
    expect(recordOutboxBlocked(DIR_A, { code: "c", message: "m" }, dataDir)).toBeUndefined();
    expect(listOutboxEntries(dataDir).entries).toEqual([]);
  });
});

describe("removal", () => {
  test("conditional remove deletes the entry when the revision still matches", () => {
    const entry = enqueueOutboxEntry(input(), dataDir);
    expect(removeOutboxEntryIfUnchanged(DIR_A, entry.revision, dataDir)).toBe(true);
    expect(readOutboxEntry(DIR_A, dataDir)).toBeUndefined();
    expect(readdirSync(outboxDir())).toEqual([]);
    expect(removeOutboxEntryIfUnchanged(DIR_A, entry.revision, dataDir)).toBe(false);
  });

  test("conditional remove with a moved revision keeps the entry and resets it to pending", () => {
    const first = enqueueOutboxEntry(input(), dataDir, () => at(1));
    recordOutboxFailure(DIR_A, "retrying", { code: "net", message: "down", nextAttemptAt: at(9) }, dataDir);
    const second = enqueueOutboxEntry(input(), dataDir, () => at(3));
    expect(removeOutboxEntryIfUnchanged(DIR_A, first.revision, dataDir)).toBe(false);
    const kept = readOutboxEntry(DIR_A, dataDir);
    expect(kept).toMatchObject({ revision: second.revision, enqueuedAt: at(3), attempts: 0, status: "pending" });
    expect("nextAttemptAt" in (kept ?? {})).toBe(false);
    expect("lastError" in (kept ?? {})).toBe(false);
  });

  test("unconditional remove reports whether it removed", () => {
    enqueueOutboxEntry(input(), dataDir);
    expect(removeOutboxEntry(DIR_A, dataDir)).toBe(true);
    expect(removeOutboxEntry(DIR_A, dataDir)).toBe(false);
  });
});

describe("backoff", () => {
  test("starts at 5 s, doubles and caps at 15 minutes", () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 40].map((attempt) => outboxBackoffDelayMs(attempt, 0));
    expect(values).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000, 640_000, 900_000, 900_000, 900_000]);
    expect(OUTBOX_BACKOFF_CAP_MS).toBe(900_000);
  });

  test("jitter only shortens the delay and never passes the cap", () => {
    expect(outboxBackoffDelayMs(1, 1)).toBe(3_750);
    expect(outboxBackoffDelayMs(3, 0.5)).toBe(17_500);
    expect(outboxBackoffDelayMs(20, 1)).toBeLessThanOrEqual(OUTBOX_BACKOFF_CAP_MS);
    expect(outboxBackoffDelayMs(2, 7)).toBe(outboxBackoffDelayMs(2, 1));
    expect(outboxBackoffDelayMs(2, -3)).toBe(outboxBackoffDelayMs(2, 0));
    expect(outboxBackoffDelayMs(2, Number.NaN)).toBe(outboxBackoffDelayMs(2, 0));
  });

  test("an attempt below one is treated as the first", () => {
    expect(outboxBackoffDelayMs(0, 0)).toBe(5_000);
    expect(outboxBackoffDelayMs(-4, 0)).toBe(5_000);
  });

  test("the attempt bound is five", () => {
    expect(OUTBOX_MAX_ATTEMPTS).toBe(5);
  });
});
