import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  clearSessionTurnOpen,
  markSessionTurnOpen,
  SESSION_TURN_MARK_FILE,
  sessionTurnMarker,
  sessionTurnOpen,
} from "./session-turn-mark";

let root: string;
let dir: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-turn-mark-")));
  dir = path.join(root, "session");
  mkdirSync(dir);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The pid of a process that has already exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", "0"]);
  return child.pid;
}

test("a turn is open between the mark and its removal", () => {
  expect(sessionTurnOpen(dir)).toBe(false);
  markSessionTurnOpen(dir);
  expect(sessionTurnOpen(dir)).toBe(true);
  clearSessionTurnOpen(dir);
  expect(sessionTurnOpen(dir)).toBe(false);
  expect(existsSync(path.join(dir, SESSION_TURN_MARK_FILE))).toBe(false);
});

test("a mark whose writer is gone does not hold the session", () => {
  writeFileSync(path.join(dir, SESSION_TURN_MARK_FILE), JSON.stringify({ pid: deadPid(), dir, startedAt: "2026-01-01T00:00:00.000Z" }));
  expect(sessionTurnOpen(dir)).toBe(false);
});

test("a mark copied with the directory does not hold the copy", () => {
  markSessionTurnOpen(dir);
  const copy = path.join(root, "copy");
  cpSync(dir, copy, { recursive: true });
  expect(sessionTurnOpen(dir)).toBe(true);
  expect(sessionTurnOpen(copy)).toBe(false);
});

test("an unreadable mark counts as absent", () => {
  for (const body of ["", "not json", "[]", JSON.stringify({ pid: "1", dir, startedAt: "x" }), JSON.stringify({ pid: -1, dir, startedAt: "x" })]) {
    writeFileSync(path.join(dir, SESSION_TURN_MARK_FILE), body);
    expect(sessionTurnOpen(dir)).toBe(false);
  }
});

test("a live writer's mark is not removed by another process's clear", () => {
  // The parent of this test process is alive and is not this process.
  writeFileSync(path.join(dir, SESSION_TURN_MARK_FILE), JSON.stringify({ pid: process.ppid, dir, startedAt: "2026-01-01T00:00:00.000Z" }));
  clearSessionTurnOpen(dir);
  expect(sessionTurnOpen(dir)).toBe(true);
});

test("the marker clears the directory it marked, also after a switch to another session", () => {
  const other = path.join(root, "other");
  mkdirSync(other);
  const marker = sessionTurnMarker();
  marker.open(dir);
  marker.open(other);
  expect(sessionTurnOpen(dir)).toBe(false);
  expect(sessionTurnOpen(other)).toBe(true);
  marker.close();
  expect(sessionTurnOpen(other)).toBe(false);
  marker.open(undefined);
  marker.close();
});

test("a session directory that is gone neither throws nor reports a turn", () => {
  const gone = path.join(root, "gone");
  markSessionTurnOpen(gone);
  clearSessionTurnOpen(gone);
  expect(sessionTurnOpen(gone)).toBe(false);
});
