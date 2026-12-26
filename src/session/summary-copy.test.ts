// `preservation/SUMMARY`: a listing reads each session's summary, not its history.
import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commitHistoryCheckpoint, readPendingHistory, readPendingSummary } from "./preservation";
import { createSession, listSessions, loadArchive, persistHistory, renameSession } from "./store";

const dirs: string[] = [];
const temp = (): string => { const dir = mkdtempSync(path.join(tmpdir(), "keryx-summary-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const history = (n: number) => ({ "context.jsonl": `c${n}`, "archive.jsonl": `a${n}`, "transcript.jsonl": `c${n}`, "summary.json": `summary ${n} día 🚀\n` });
const copyFile = (dir: string): string => path.join(dir, "preservation", "SUMMARY");
const generationFile = (dir: string, id: string): string => path.join(dir, "preservation", "generations", `${id}.json`);

function readsOf<T>(run: () => T): { value: T; files: string[]; bytes: number } {
  const spy = spyOn(fs, "readFileSync");
  try {
    const value = run();
    const files = spy.mock.calls.map(([file]) => String(file));
    return { value, files, bytes: spy.mock.results.reduce((sum, result) => sum + Buffer.byteLength(String(result.value)), 0) };
  } finally {
    spy.mockRestore();
  }
}

test("a listing reads no history, however long it is; a store without copies reads it once", () => {
  const dataDir = temp();
  const cwd = temp();
  const handles = Array.from({ length: 5 }, (_, i) =>
    persistHistory(createSession({ cwd, dataDir }), [{ role: "user", content: `task ${i}` }, { role: "assistant", content: "word ".repeat(40_000) }]));
  const generations = (files: string[]): number => files.filter((file) => file.includes(`${path.sep}generations${path.sep}`)).length;

  const saved = readsOf(() => listSessions(cwd, dataDir));
  expect(saved.value.map((s) => s.title).sort()).toEqual(["task 0", "task 1", "task 2", "task 3", "task 4"]);
  expect(generations(saved.files)).toBe(0);
  expect(saved.files.length).toBeLessThanOrEqual(3 * handles.length);
  expect(saved.bytes).toBeLessThan(2_000 * handles.length);

  // Sessions an earlier version saved have no copy: the first listing writes it.
  for (const handle of handles) rmSync(copyFile(handle.dir));
  const first = readsOf(() => listSessions(cwd, dataDir));
  expect(generations(first.files)).toBe(handles.length);
  expect(first.value).toEqual(saved.value);
  const second = readsOf(() => listSessions(cwd, dataDir));
  expect(generations(second.files)).toBe(0);
  expect(second.value).toEqual(saved.value);
});

test("the copy is used only for the generation the marker names", () => {
  const dir = temp();
  commitHistoryCheckpoint(dir, history(1));
  const older = readFileSync(copyFile(dir));
  commitHistoryCheckpoint(dir, history(2));
  // An earlier version, or a writer that stopped after the marker, leaves the previous copy behind.
  writeFileSync(copyFile(dir), older);
  expect(readPendingSummary(dir)).toBe(history(2)["summary.json"]);
  expect(readsOf(() => readPendingSummary(dir)).files.some((file) => file.includes("generations"))).toBe(false);
});

test("a copy that is damaged in any way is not used and is written again", () => {
  const dir = temp();
  const id = commitHistoryCheckpoint(dir, history(1));
  const good = readFileSync(copyFile(dir), "utf8");
  const damaged = ["", "\0".repeat(good.length), good.slice(0, 65), good.slice(0, -1), `${good}x`, good.replace("summary 1", "summary 7"), good.replace(id, "0".repeat(64)), "{}"];
  for (const text of damaged) {
    writeFileSync(copyFile(dir), text);
    expect(readPendingSummary(dir)).toBe(history(1)["summary.json"]);
    expect(readFileSync(copyFile(dir), "utf8")).toBe(good);
  }
});

test("a copy that cannot be written fails neither a save nor a listing, and leaves nothing behind", () => {
  const dir = temp();
  commitHistoryCheckpoint(dir, history(1));
  rmSync(copyFile(dir));
  fs.mkdirSync(path.join(copyFile(dir), "taken"), { recursive: true });
  expect(readPendingSummary(dir)).toBe(history(1)["summary.json"]);
  commitHistoryCheckpoint(dir, history(2));
  expect(readPendingSummary(dir)).toBe(history(2)["summary.json"]);
  expect(readdirSync(path.join(dir, "preservation")).sort()).toEqual(["CURRENT", "HISTORY", "SUMMARY", "generations"]);
});

test("a generation that is gone or cut short is noticed as before; the transcript read refuses every damaged one", () => {
  const dir = temp();
  const id = commitHistoryCheckpoint(dir, history(1));
  const body = readFileSync(generationFile(dir, id), "utf8");
  writeFileSync(generationFile(dir, id), body.slice(0, -1));
  expect(() => readPendingSummary(dir)).toThrow("hash mismatch");
  rmSync(generationFile(dir, id));
  expect(() => readPendingSummary(dir)).toThrow("snapshot unreadable");
  // Same size, other bytes: the summary is still the committed one, and the history is still refused.
  writeFileSync(generationFile(dir, id), body.replace("a1", "zz"));
  expect(statSync(generationFile(dir, id)).size).toBe(Buffer.byteLength(body));
  expect(readPendingSummary(dir)).toBe(history(1)["summary.json"]);
  expect(() => readPendingHistory(dir)).toThrow("hash mismatch");
});

test("a session with a damaged history is listed and its transcript is not loaded from it", () => {
  const dataDir = temp();
  const cwd = temp();
  const handle = renameSession(persistHistory(createSession({ cwd, dataDir }), [{ role: "user", content: "first" }]), "named");
  const id = readFileSync(path.join(handle.dir, "preservation", "HISTORY"), "utf8");
  const file = generationFile(handle.dir, id);
  writeFileSync(file, readFileSync(file, "utf8").replace("first", "fIrst"));
  expect(listSessions(cwd, dataDir).map((s) => s.title)).toEqual(["named"]);
  expect(() => loadArchive(cwd, handle.summary.id, dataDir)).toThrow("hash mismatch");
});

test("a save stopped before its mirrors is listed as committed", () => {
  const dir = temp();
  commitHistoryCheckpoint(dir, history(1));
  expect(() => commitHistoryCheckpoint(dir, history(2), () => { throw new Error("killed"); })).toThrow("killed");
  expect(readFileSync(path.join(dir, "summary.json"), "utf8")).toBe(history(1)["summary.json"]);
  expect(readPendingSummary(dir)).toBe(history(2)["summary.json"]);
});
