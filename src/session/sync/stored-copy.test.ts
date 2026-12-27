import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeSessionSyncState, writeSessionSyncStop } from "./state";
import { storedCopyOf } from "./stored-copy";

const identifiers = { hubUrl: "https://hub.example.test", hubProjectId: "project-1", hubSessionId: "hub-session-1" };
const counters = { generation: 1, seq: 4, contextVersion: 1, prefixDigest: "digest" };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-stored-copy-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("storedCopyOf", () => {
  test("a session directory with no sync state has no stored copy", () => {
    expect(storedCopyOf(dir)).toBeUndefined();
  });

  test("a synced session reports the Hub address, project and session identifier", () => {
    writeSessionSyncState(dir, { ...identifiers, ...counters });
    expect(storedCopyOf(dir)).toEqual(identifiers);
  });

  test("a copy the Hub deleted is not reported", () => {
    writeSessionSyncState(dir, { ...identifiers, ...counters });
    writeSessionSyncStop(dir, { code: "session-deleted", message: "gone" });
    expect(storedCopyOf(dir)).toBeUndefined();
  });

  test("a copy whose syncing stopped for another reason still exists and is reported", () => {
    writeSessionSyncState(dir, { ...identifiers, ...counters });
    writeSessionSyncStop(dir, { code: "sync-limit-exceeded", message: "too large" });
    expect(storedCopyOf(dir)).toEqual(identifiers);
  });
});
