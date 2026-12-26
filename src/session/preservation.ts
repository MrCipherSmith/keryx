// Flow 415: immutable local evidence; queued is NOT delivered or accepted.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_TRANSCRIPT_FILE_BYTES, readConfigFile, readTranscriptFile } from "../lib/config-dir";

export type PreservationFiles = Record<string, string>;
export interface PreservationSnapshot { version: 1; files: PreservationFiles }
export interface PreservationReceipt {
  version: 1; snapshot: string; state: "pending-review"; inventory: string[];
}
const hash = (body: string): string => createHash("sha256").update(body).digest("hex");
const allowed = new Set(["context.jsonl", "archive.jsonl", "transcript.jsonl", "summary.json", "slate.json"]);
function syncDir(dir: string): void {
  // Windows directory fsync is unsupported: atomic rename, not power-loss durability.
  if (process.platform === "win32") return;
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
export function writePreservationFile(file: string, body: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try { writeFileSync(fd, body, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
  try { renameSync(tmp, file); syncDir(dir); }
  catch (error) {
    try { unlinkSync(tmp); }
    catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new AggregateError([error, cleanupError], "preservation write and cleanup failed", { cause: cleanupError });
      }
    }
    throw error;
  }
}
export function commitPreservation(dir: string, files: PreservationFiles, beforeSelect?: () => void): string {
  const sorted: PreservationFiles = {};
  for (const name of Object.keys(files).sort()) {
    if (!allowed.has(name)) throw new Error("unsupported preservation file");
    sorted[name] = files[name]!;
  }
  const body = JSON.stringify({ version: 1, files: sorted });
  if (Buffer.byteLength(body, "utf8") > MAX_TRANSCRIPT_FILE_BYTES) {
    throw new Error("preservation snapshot exceeds readable size limit");
  }
  const id = hash(body);
  const base = path.join(dir, "preservation");
  mkdirSync(path.join(base, "generations"), { recursive: true, mode: 0o700 });
  syncDir(dir); syncDir(base);
  writePreservationFile(path.join(base, "generations", `${id}.json`), body);
  beforeSelect?.(); // fault seam: pointer still names the prior complete generation
  writePreservationFile(path.join(base, "CURRENT"), id);
  return id;
}
export function readPreservation(dir: string, snapshotId?: string): PreservationSnapshot | undefined {
  const base = path.join(dir, "preservation");
  let id = snapshotId;
  if (id === undefined) {
    try { id = readFileSync(path.join(base, "CURRENT"), "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
  }
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("invalid preservation identity");
  const read = readTranscriptFile(path.join(base, "generations", `${id}.json`));
  if (!read.ok) throw new Error(`snapshot unreadable: ${read.reason}`);
  if (hash(read.text) !== id) throw new Error("snapshot hash mismatch");
  const value: unknown = JSON.parse(read.text);
  if (value === null || typeof value !== "object") throw new Error("invalid snapshot");
  const parsed = value as Partial<PreservationSnapshot>;
  if (parsed.version !== 1 || parsed.files === null || typeof parsed.files !== "object" || Array.isArray(parsed.files)) throw new Error("invalid snapshot");
  for (const [name, body] of Object.entries(parsed.files)) {
    if (!allowed.has(name) || typeof body !== "string") throw new Error("invalid snapshot file");
  }
  return parsed as PreservationSnapshot;
}
/** Caller must own the session; never restore a Slate over a successor. */
export function restorePreservedHistory(dir: string): boolean {
  const snapshot = readPreservation(dir);
  if (snapshot === undefined) return false;
  for (const [name, body] of Object.entries(snapshot.files)) {
    if (name !== "slate.json") writePreservationFile(path.join(dir, name), body);
  }
  return true;
}
export function collectPreservationFiles(dir: string, rawSlate?: string): PreservationFiles {
  const files: PreservationFiles = {};
  const committed = readPendingHistory(dir);
  if (committed !== undefined) {
    Object.assign(files, committed.files);
    delete files["slate.json"];
    if (rawSlate !== undefined) files["slate.json"] = rawSlate;
    return files;
  }
  for (const name of allowed) {
    if (name === "slate.json") continue;
    const read = readTranscriptFile(path.join(dir, name));
    if (read.ok) files[name] = read.text;
    else if (read.reason !== "absent") throw new Error(`cannot preserve ${name}: ${read.reason}`);
  }
  if (rawSlate !== undefined) files["slate.json"] = rawSlate;
  return files;
}
/** Called under Slate lock before removal. Notes remain review evidence, not Seeds. */
export function queuePreservedWrapUp(dir: string, rawSlate: string): PreservationReceipt {
  const files = collectPreservationFiles(dir, rawSlate);
  const snapshot = commitPreservation(dir, files);
  const slate = JSON.parse(rawSlate) as { seeds?: unknown[]; notes?: Record<string, unknown>; trail?: unknown[] };
  const receipt: PreservationReceipt = {
    version: 1, snapshot, state: "pending-review",
    inventory: [
      ...(slate.seeds?.length ? [`Seeds: ${slate.seeds.length}`] : []),
      ...(Object.keys(slate.notes ?? {}).length ? [`Notes require review: ${Object.keys(slate.notes ?? {}).length}`] : []),
      ...(slate.trail?.length ? [`Tool outcomes require review: ${slate.trail.length}`] : []),
      ...(files["archive.jsonl"]?.trim() ? ["Transcript retained for evidence review"] : []),
    ],
  };
  const outbox = path.join(dir, "preservation", "outbox");
  const target = path.join(outbox, `${snapshot}.json`);
  mkdirSync(outbox, { recursive: true, mode: 0o700 }); syncDir(path.dirname(outbox));
  // Atomic complete receipt first; concurrent identical captures converge on
  // identical pending content. Delivery will need a separate fenced receipt.
  writePreservationFile(target, JSON.stringify(receipt));
  return receipt;
}

/** HISTORY remains authoritative after compatibility mirroring; CURRENT can
 * independently select Slate evidence. Readers never overwrite live Slate. */
export function readPendingHistory(dir: string): PreservationSnapshot | undefined {
  const id = readHistoryMarker(dir);
  return id === undefined ? undefined : readHistoryGeneration(dir, id);
}
function readHistoryMarker(dir: string): string | undefined {
  let read = readConfigFile(path.join(dir, "preservation", "HISTORY"));
  if (!read.ok && read.reason === "absent") {
    read = readConfigFile(path.join(dir, "preservation", "MIRRORING"));
  }
  if (!read.ok) {
    if (read.reason === "absent") return undefined;
    throw new Error(`history checkpoint marker unreadable: ${read.reason}`);
  }
  return read.text;
}
function readHistoryGeneration(dir: string, id: string): PreservationSnapshot {
  const snapshot = readPreservation(dir, id);
  if (snapshot === undefined) throw new Error("history checkpoint missing");
  for (const name of ["context.jsonl", "archive.jsonl", "transcript.jsonl", "summary.json"]) {
    if (snapshot.files[name] === undefined) throw new Error(`history checkpoint missing ${name}`);
  }
  return snapshot;
}

/**
 * The committed `summary.json` text, without reading the history it was committed with.
 *
 * `preservation/SUMMARY` is a derived copy of it: a checksum line, then `<generation id> <generation
 * bytes>`, then the text. A generation is named by its content hash, so the copy is right exactly when
 * it names the generation the marker names, whichever process or version wrote either. A copy that is
 * absent, damaged or of another generation, or a generation that is gone or has another size, takes the
 * full, verified read, which writes the copy again. A generation damaged without a change of size is
 * not noticed here; `readPendingHistory`, which every transcript read goes through, still refuses it.
 */
export function readPendingSummary(dir: string): string | undefined {
  const id = readHistoryMarker(dir);
  if (id === undefined) return undefined;
  const copy = readSummaryCopy(dir, id);
  if (copy !== undefined) return copy;
  const summary = readHistoryGeneration(dir, id).files["summary.json"]!;
  writeSummaryCopy(dir, id, summary);
  return summary;
}
function summaryCopyKey(dir: string, id: string): string {
  return `${id} ${statSync(path.join(dir, "preservation", "generations", `${id}.json`)).size}\n`;
}
function readSummaryCopy(dir: string, id: string): string | undefined {
  const read = readConfigFile(path.join(dir, "preservation", "SUMMARY"));
  if (!read.ok || !/^[a-f0-9]{64}$/.test(id)) return undefined;
  const body = read.text.slice(65);
  if (!body.startsWith(`${id} `) || read.text.slice(0, 65) !== `${hash(body)}\n`) return undefined;
  try {
    const key = summaryCopyKey(dir, id);
    return body.startsWith(key) ? body.slice(key.length) : undefined;
  } catch { return undefined; } // the full read reports a missing generation
}
/** Best-effort and not fsynced: a copy lost or torn by a crash fails its checksum and is written again. */
function writeSummaryCopy(dir: string, id: string, summary: string): void {
  const file = path.join(dir, "preservation", "SUMMARY");
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const body = `${summaryCopyKey(dir, id)}${summary}`;
    writeFileSync(tmp, `${hash(body)}\n${body}`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch {
    try { unlinkSync(tmp); } catch { /* never created: a read-only store */ }
  }
}
export function commitHistoryCheckpoint(dir: string, files: PreservationFiles, beforeMirror?: () => void): string {
  for (const name of ["context.jsonl", "archive.jsonl", "transcript.jsonl", "summary.json"]) {
    if (files[name] === undefined) throw new Error(`history checkpoint missing ${name}`);
  }
  // HISTORY is the single history commit boundary. An interruption between
  // CURRENT and HISTORY retains the previous committed history.
  let previous: string | undefined;
  try { previous = readFileSync(path.join(dir, "preservation", "HISTORY"), "utf8").trim(); } catch { /* first checkpoint */ }
  const id = commitPreservation(dir, files);
  const marker = path.join(dir, "preservation", "HISTORY");
  writePreservationFile(marker, id);
  writeSummaryCopy(dir, id, files["summary.json"]!);
  beforeMirror?.();
  for (const [name, body] of Object.entries(files)) {
    if (name !== "slate.json") writePreservationFile(path.join(dir, name), body);
  }
  prunePreservationGenerations(dir, [id, ...(previous === undefined ? [] : [previous])]);
  return id;
}

/** Best-effort: a generation is dropped unless it is current, the previous history, or named by an outbox receipt. */
export function prunePreservationGenerations(dir: string, keep: readonly string[]): void {
  try {
    const base = path.join(dir, "preservation");
    const kept = new Set(keep);
    try { kept.add(readFileSync(path.join(base, "CURRENT"), "utf8").trim()); } catch { /* absent */ }
    try {
      for (const entry of readdirSync(path.join(base, "outbox"))) {
        const match = /^([a-f0-9]{64})/.exec(entry);
        if (match !== null) kept.add(match[1]!);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
    }
    for (const entry of readdirSync(path.join(base, "generations"))) {
      const match = /^([a-f0-9]{64})\.json$/.exec(entry);
      if (match === null || kept.has(match[1]!)) continue;
      try { unlinkSync(path.join(base, "generations", entry)); } catch { /* next checkpoint retries */ }
    }
  } catch { /* pruning never fails a checkpoint */ }
}
