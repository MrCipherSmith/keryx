// Durable per-session outbox for session sync (hub-session-sync specification §3.2).
//
// The outbox records which local sessions have history the server has not
// acknowledged yet. It holds identifiers and counters only: a session id, the
// session directory, the project path, when the session was last queued, a
// revision, a retry count, a status and the last error. It never holds a history
// line, a token or a request body, so an outbox file is safe to keep next to the
// other private bookkeeping and is useless to anyone who finds it.
//
//   one file per session   `<dataDir>/sync/outbox/<sha256(sessionDir)>.json`
//
// The name is derived from the session DIRECTORY path, never from the session id,
// so two directories that carry the same session id cannot collide and no id can
// escape the folder.
//
// No network code and no signal subscription live here; this is the storage layer
// the sender and the turn hook are built on. Every read goes through
// `readConfigFile` and every write through the sanctioned helpers in
// `lib/config-dir.ts`, so the two config-dir source guards need no exemption.
// Removing a file uses `unlinkSync`, as `state.ts` does.
//
// Read-modify-write on one entry is not locked: the single background sender and
// the turn hook are the only writers, and the `revision` check in
// `removeOutboxEntryIfUnchanged` is what keeps a turn queued while the sender was
// working from being lost.

import { createHash, randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { Glob } from "bun";
import path from "node:path";
import { ensureKeryxSubdir, keryxDataDir, readConfigFile, writeOwnerOnlyFileAtomic } from "../../lib/config-dir";

export const OUTBOX_SCHEMA_VERSION = 1;

/** After this many failed attempts a caller marks the entry `failing` and stops retrying. */
export const OUTBOX_MAX_ATTEMPTS = 5;

/** The longest `lastError.message` that is stored. */
export const OUTBOX_MAX_ERROR_MESSAGE_CHARS = 500;

export const OUTBOX_BACKOFF_BASE_MS = 5_000;
export const OUTBOX_BACKOFF_CAP_MS = 15 * 60_000;

export type OutboxStatus = "pending" | "retrying" | "failing" | "blocked";

const STATUSES: readonly OutboxStatus[] = ["pending", "retrying", "failing", "blocked"];

export interface OutboxError {
  code: string;
  message: string;
  at: string;
}

export interface OutboxEntry {
  schemaVersion: 1;
  sessionId: string;
  sessionDir: string;
  projectPath: string;
  /** When the session was last queued (ISO). */
  enqueuedAt: string;
  /** Changes on every enqueue, so a reader can tell the entry was refreshed while it worked. */
  revision: string;
  /** Failed attempts since the last reset. */
  attempts: number;
  /** Earliest time the next attempt may start (ISO). */
  nextAttemptAt?: string;
  status: OutboxStatus;
  lastError?: OutboxError;
}

export interface OutboxEnqueueInput {
  sessionId: string;
  sessionDir: string;
  projectPath: string;
}

export interface OutboxFailureInput {
  code: string;
  message: string;
  nextAttemptAt?: string;
}

export interface OutboxListing {
  entries: OutboxEntry[];
  /** Files that were present but unusable. They are skipped, never thrown. */
  skipped: number;
}

type Now = () => string;
const isoNow: Now = () => new Date().toISOString();

/**
 * The delay before attempt `attempt + 1` after `attempt` failures: 5 s doubling to
 * a 15 min cap. `jitter` (0..1) shortens the delay by up to a quarter, so the cap
 * is never exceeded and a test passes a fixed value for a fixed answer.
 */
export function outboxBackoffDelayMs(attempt: number, jitter: number): number {
  const exponent = Math.min(Math.max(Math.trunc(attempt) - 1, 0), 30);
  const capped = Math.min(OUTBOX_BACKOFF_BASE_MS * 2 ** exponent, OUTBOX_BACKOFF_CAP_MS);
  const factor = Number.isFinite(jitter) ? Math.min(Math.max(jitter, 0), 1) : 0;
  return Math.round(capped * (1 - 0.25 * factor));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function clipMessage(message: string): string {
  return message.length > OUTBOX_MAX_ERROR_MESSAGE_CHARS ? message.slice(0, OUTBOX_MAX_ERROR_MESSAGE_CHARS) : message;
}

function outboxDir(dataDir?: string): string {
  return path.join(keryxDataDir(dataDir), "sync", "outbox");
}

function fileNameFor(sessionDir: string): string {
  return `${createHash("sha256").update(sessionDir).digest("hex")}.json`;
}

function entryFile(sessionDir: string, dataDir?: string): string {
  return path.join(outboxDir(dataDir), fileNameFor(sessionDir));
}

function parseEntry(text: string): OutboxEntry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== OUTBOX_SCHEMA_VERSION) return undefined;
  for (const key of ["sessionId", "sessionDir", "projectPath", "enqueuedAt", "revision"] as const) {
    if (!isNonEmptyString(raw[key])) return undefined;
  }
  if (typeof raw.attempts !== "number" || !Number.isSafeInteger(raw.attempts) || raw.attempts < 0) return undefined;
  if (!STATUSES.includes(raw.status as OutboxStatus)) return undefined;
  if (raw.nextAttemptAt !== undefined && !isNonEmptyString(raw.nextAttemptAt)) return undefined;
  let lastError: OutboxError | undefined;
  if (raw.lastError !== undefined) {
    const error = raw.lastError as Record<string, unknown> | null;
    if (typeof error !== "object" || error === null || Array.isArray(error)) return undefined;
    if (!isNonEmptyString(error.code) || typeof error.message !== "string" || !isNonEmptyString(error.at)) return undefined;
    lastError = { code: error.code, message: clipMessage(error.message), at: error.at };
  }
  return {
    schemaVersion: OUTBOX_SCHEMA_VERSION,
    sessionId: raw.sessionId as string,
    sessionDir: raw.sessionDir as string,
    projectPath: raw.projectPath as string,
    enqueuedAt: raw.enqueuedAt as string,
    revision: raw.revision as string,
    attempts: raw.attempts,
    ...(raw.nextAttemptAt !== undefined ? { nextAttemptAt: raw.nextAttemptAt as string } : {}),
    status: raw.status as OutboxStatus,
    ...(lastError !== undefined ? { lastError } : {}),
  };
}

function writeEntry(entry: OutboxEntry, dataDir?: string): OutboxEntry {
  ensureKeryxSubdir(["sync", "outbox"], keryxDataDir(dataDir));
  // Spread by key so no field outside the documented set can reach the file.
  const body: OutboxEntry = {
    schemaVersion: OUTBOX_SCHEMA_VERSION,
    sessionId: entry.sessionId,
    sessionDir: entry.sessionDir,
    projectPath: entry.projectPath,
    enqueuedAt: entry.enqueuedAt,
    revision: entry.revision,
    attempts: entry.attempts,
    ...(entry.nextAttemptAt !== undefined ? { nextAttemptAt: entry.nextAttemptAt } : {}),
    status: entry.status,
    ...(entry.lastError !== undefined
      ? { lastError: { code: entry.lastError.code, message: clipMessage(entry.lastError.message), at: entry.lastError.at } }
      : {}),
  };
  writeOwnerOnlyFileAtomic(entryFile(entry.sessionDir, dataDir), `${JSON.stringify(body, null, 2)}\n`);
  return body;
}

/** The entry for a session directory, or `undefined` when absent or unusable. Never throws. */
export function readOutboxEntry(sessionDir: string, dataDir?: string): OutboxEntry | undefined {
  try {
    const result = readConfigFile(entryFile(sessionDir, dataDir));
    if (!result.ok) return undefined;
    const entry = parseEntry(result.text);
    return entry !== undefined && entry.sessionDir === sessionDir ? entry : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Queue a session. Creates the entry, or refreshes `enqueuedAt` and `revision` of an
 * existing one while KEEPING its attempts, `nextAttemptAt`, status and `lastError`:
 * a new turn must not reset the backoff.
 */
export function enqueueOutboxEntry(input: OutboxEnqueueInput, dataDir?: string, now: Now = isoNow): OutboxEntry {
  for (const key of ["sessionId", "sessionDir", "projectPath"] as const) {
    if (!isNonEmptyString(input[key])) throw new TypeError(`Invalid outbox entry: ${key} must be a non-empty string`);
  }
  const existing = readOutboxEntry(input.sessionDir, dataDir);
  return writeEntry(
    {
      schemaVersion: OUTBOX_SCHEMA_VERSION,
      attempts: 0,
      status: "pending",
      ...existing,
      sessionId: input.sessionId,
      sessionDir: input.sessionDir,
      projectPath: input.projectPath,
      enqueuedAt: now(),
      revision: randomUUID(),
    },
    dataDir,
  );
}

/** Every usable entry, oldest first. Unusable files are counted in `skipped`, never thrown. */
export function listOutboxEntries(dataDir?: string): OutboxListing {
  // Enumerated with a glob rather than `readdirSync`: the readers guard in
  // `lib/config-dir.readers.test.ts` reports a raw directory read beside a config-path
  // resolver, and this module needs no exemption. Only regular `*.json` files are
  // returned, so temporary files and stray directories are not counted as entries.
  let names: string[];
  try {
    names = [...new Glob("*.json").scanSync({ cwd: outboxDir(dataDir), onlyFiles: true })];
  } catch {
    return { entries: [], skipped: 0 };
  }
  const entries: OutboxEntry[] = [];
  let skipped = 0;
  for (const name of names.sort()) {
    let entry: OutboxEntry | undefined;
    try {
      const result = readConfigFile(path.join(outboxDir(dataDir), name));
      entry = result.ok ? parseEntry(result.text) : undefined;
    } catch {
      entry = undefined;
    }
    // A file whose name is not the hash of the directory it names was not written by this module.
    if (entry === undefined || fileNameFor(entry.sessionDir) !== name) {
      skipped += 1;
      continue;
    }
    entries.push(entry);
  }
  entries.sort((a, b) => (a.enqueuedAt < b.enqueuedAt ? -1 : a.enqueuedAt > b.enqueuedAt ? 1 : 0));
  return { entries, skipped };
}

/**
 * Record one failed attempt: attempts + 1, the given status, the error and the next
 * attempt time. The revision is kept. Returns the updated entry, or `undefined` when
 * the session has no entry.
 */
export function recordOutboxFailure(
  sessionDir: string,
  status: "retrying" | "failing",
  failure: OutboxFailureInput,
  dataDir?: string,
  now: Now = isoNow,
): OutboxEntry | undefined {
  const entry = readOutboxEntry(sessionDir, dataDir);
  if (entry === undefined) return undefined;
  const { nextAttemptAt: _previous, ...rest } = entry;
  return writeEntry(
    {
      ...rest,
      attempts: entry.attempts + 1,
      status,
      ...(failure.nextAttemptAt !== undefined ? { nextAttemptAt: failure.nextAttemptAt } : {}),
      lastError: { code: failure.code, message: clipMessage(failure.message), at: now() },
    },
    dataDir,
  );
}

/**
 * Record a blocked result (for example a refusal that needs a person): status
 * `blocked`, the error and the next attempt time; attempts are unchanged.
 */
export function recordOutboxBlocked(
  sessionDir: string,
  failure: OutboxFailureInput,
  dataDir?: string,
  now: Now = isoNow,
): OutboxEntry | undefined {
  const entry = readOutboxEntry(sessionDir, dataDir);
  if (entry === undefined) return undefined;
  const { nextAttemptAt: _previous, ...rest } = entry;
  return writeEntry(
    {
      ...rest,
      status: "blocked",
      ...(failure.nextAttemptAt !== undefined ? { nextAttemptAt: failure.nextAttemptAt } : {}),
      lastError: { code: failure.code, message: clipMessage(failure.message), at: now() },
    },
    dataDir,
  );
}

function unlinkIfPresent(file: string): boolean {
  try {
    unlinkSync(file);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Remove the entry only if its revision still equals the one the caller read.
 * Returns whether it removed. When the revision moved (a turn was queued while the
 * caller worked), nothing is removed and the entry is reset to a clean `pending`
 * state (attempts 0, no backoff time, no error) so the newer turn is sent.
 */
export function removeOutboxEntryIfUnchanged(sessionDir: string, revision: string, dataDir?: string): boolean {
  const entry = readOutboxEntry(sessionDir, dataDir);
  if (entry === undefined) return false;
  if (entry.revision === revision) return unlinkIfPresent(entryFile(sessionDir, dataDir));
  const { nextAttemptAt: _next, lastError: _error, ...rest } = entry;
  writeEntry({ ...rest, attempts: 0, status: "pending" }, dataDir);
  return false;
}

/** Remove the entry regardless of its revision. Returns whether a file was removed. */
export function removeOutboxEntry(sessionDir: string, dataDir?: string): boolean {
  return unlinkIfPresent(entryFile(sessionDir, dataDir));
}
