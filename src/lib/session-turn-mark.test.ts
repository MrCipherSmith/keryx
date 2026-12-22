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
  sessionTurnWatch,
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

test("a watch is undisturbed while nothing touches the session, and disturbed while a turn is open", () => {
  writeFileSync(path.join(dir, "context.jsonl"), "one\n");
  const quiet = sessionTurnWatch(dir);
  expect(quiet.disturbed()).toBe(false);
  expect(quiet.disturbed()).toBe(false);

  markSessionTurnOpen(dir);
  expect(quiet.disturbed()).toBe(true);
  expect(sessionTurnWatch(dir).disturbed()).toBe(true);
});

test("a watch stays disturbed after a turn that started and settled since it was taken", () => {
  writeFileSync(path.join(dir, "context.jsonl"), "one\n");
  writeFileSync(path.join(dir, "archive.jsonl"), "one\n");
  for (const name of ["context.jsonl", "archive.jsonl"]) {
    const watch = sessionTurnWatch(dir);
    markSessionTurnOpen(dir);
    writeFileSync(path.join(dir, name), "one\ntwo and more\n");
    clearSessionTurnOpen(dir);
    expect(sessionTurnOpen(dir)).toBe(false);
    expect({ name, disturbed: watch.disturbed() }).toEqual({ name, disturbed: true });
    // A watch taken after the turn settled sees a quiet session again.
    expect(sessionTurnWatch(dir).disturbed()).toBe(false);
    writeFileSync(path.join(dir, name), "one\n");
  }
});

test("a file that appears after the watch was taken disturbs it", () => {
  const watch = sessionTurnWatch(dir);
  expect(watch.disturbed()).toBe(false);
  writeFileSync(path.join(dir, "archive.jsonl"), "one\n");
  expect(watch.disturbed()).toBe(true);
});

test("a turn's late close leaves alone the mark a later turn of the same process wrote", () => {
  const first = sessionTurnMarker();
  const second = sessionTurnMarker();
  first.open(dir);
  // The next turn of this process marks the session before the first one's fallback close runs.
  second.open(dir);
  first.close();
  expect(sessionTurnOpen(dir)).toBe(true);
  second.close();
  expect(sessionTurnOpen(dir)).toBe(false);
  expect(existsSync(path.join(dir, SESSION_TURN_MARK_FILE))).toBe(false);
});
