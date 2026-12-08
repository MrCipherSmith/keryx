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
// Writers are every process that runs a sender (each interactive shell and the
// agent server has one, and each drains the outbox) and `keryx sessions sync`.
// So every read-modify-write and every removal of an entry runs under a file
// lock of its own, `<hash>.lock` beside the entry (the listing takes only
// `*.json`), and two processes cannot interleave on one entry. Inside the lock
// the `revision` check of `removeOutboxEntryIfUnchanged` keeps a turn that was
// queued while an upload ran from being removed with it.
//
// A lock is held for a few file operations. When it cannot be taken in
// `OUTBOX_LOCK_WAIT_MS`, an enqueue writes without it (a turn is never dropped),
// and a failure record or a removal does nothing, so the entry stays as it was
// and is tried again.

import { createHash, randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { Glob } from "bun";
import path from "node:path";
import { ensureKeryxSubdir, keryxDataDir, readConfigFile, writeOwnerOnlyFileAtomic } from "../../lib/config-dir";
import { withFileLock } from "../../lib/file-lock";

export const OUTBOX_SCHEMA_VERSION = 1;

/** After this many failed attempts a caller marks the entry `failing`; it is then retried only at the capped interval. */
export const OUTBOX_MAX_ATTEMPTS = 5;

/** The longest `lastError.message` that is stored. */
export const OUTBOX_MAX_ERROR_MESSAGE_CHARS = 500;

export const OUTBOX_BACKOFF_BASE_MS = 5_000;
export const OUTBOX_BACKOFF_CAP_MS = 15 * 60_000;

/** How long a writer waits for the lock of one entry. It blocks the thread, so it is short. */
export const OUTBOX_LOCK_WAIT_MS = 1_500;
let lockWaitMs = OUTBOX_LOCK_WAIT_MS;

/** For tests: wait this long for an entry's lock, so a test that holds one does not sleep through the real wait. No argument restores it. */
export function setOutboxLockWaitForTests(milliseconds: number = OUTBOX_LOCK_WAIT_MS): void {
  lockWaitMs = milliseconds;
}
/**
 * A lock this old was left by a process that died while holding it. Shorter than
 * the wait, so a waiter takes such a lock over instead of giving up.
 */
export const OUTBOX_LOCK_STALE_MS = 1_000;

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

/** The lock of one entry: beside it, named from the same hash, and not a `*.json` file. */
export function outboxLockPath(sessionDir: string, dataDir?: string): string {
  return path.join(outboxDir(dataDir), `${createHash("sha256").update(sessionDir).digest("hex")}.lock`);
}

const isMissing = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

type Locked<T> = { held: true; value: T } | { held: false };

/**
 * Runs `work` while this process holds the lock of the session's entry. Not
 * held when the outbox directory does not exist (then there is no entry either;
 * the directory is never created for a lock) or the lock was not free in time.
 * What `work` throws is thrown on.
 */
function withEntryLock<T>(sessionDir: string, dataDir: string | undefined, work: () => T): Locked<T> {
  let entered = false;
  let result: { value: T } | null;
  try {
    result = withFileLock(
      outboxLockPath(sessionDir, dataDir),
      () => {
        entered = true;
        return { value: work() };
      },
      { createDir: false, timeoutMs: lockWaitMs, staleMs: OUTBOX_LOCK_STALE_MS },
    );
  } catch (error) {
    if (!entered && isMissing(error)) return { held: false };
    throw error;
  }
  return result === null ? { held: false } : { held: true, value: result.value };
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
 *
 * Runs under the entry's lock. When the lock is not free in time the entry is
 * written all the same: a turn that is not recorded is lost, while a write
 * beside a stuck lock can at worst be overwritten by that lock's holder.
 */
export function enqueueOutboxEntry(input: OutboxEnqueueInput, dataDir?: string, now: Now = isoNow): OutboxEntry {
  for (const key of ["sessionId", "sessionDir", "projectPath"] as const) {
    if (!isNonEmptyString(input[key])) throw new TypeError(`Invalid outbox entry: ${key} must be a non-empty string`);
  }
  const write = (): OutboxEntry => {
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
  };
  // The lock lives in the outbox directory, so that is made first.
  ensureKeryxSubdir(["sync", "outbox"], keryxDataDir(dataDir));
  const locked = withEntryLock(input.sessionDir, dataDir, write);
  return locked.held ? locked.value : write();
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
 * the session has no entry. Also `undefined`, with nothing written, when the
 * entry's lock was not free in time: the entry stays as it was and is tried again.
 */
export function recordOutboxFailure(
  sessionDir: string,
  status: "retrying" | "failing",
  failure: OutboxFailureInput,
  dataDir?: string,
  now: Now = isoNow,
): OutboxEntry | undefined {
  const locked = withEntryLock(sessionDir, dataDir, () => {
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
  });
  return locked.held ? locked.value : undefined;
}

/**
 * Record a blocked result (for example a refusal that needs a person): status
 * `blocked`, the error and the next attempt time; attempts are unchanged.
 * `undefined` as for {@link recordOutboxFailure}.
 */
export function recordOutboxBlocked(
  sessionDir: string,
  failure: OutboxFailureInput,
  dataDir?: string,
  now: Now = isoNow,
): OutboxEntry | undefined {
  const locked = withEntryLock(sessionDir, dataDir, () => {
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
  });
  return locked.held ? locked.value : undefined;
}

function unlinkIfPresent(file: string): boolean {
  try {
    unlinkSync(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/**
 * Remove the entry only if its revision still equals the one the caller read.
 * Returns whether it removed. When the revision moved (a turn was queued while the
 * caller worked), nothing is removed and the entry is reset to a clean `pending`
 * state (attempts 0, no backoff time, no error) so the newer turn is sent.
 *
 * The comparison and the removal are one step under the entry's lock, so a turn
 * another process queues is either seen here or written after the removal. When
 * the lock was not free in time nothing is removed and nothing is reset.
 */
export function removeOutboxEntryIfUnchanged(sessionDir: string, revision: string, dataDir?: string): boolean {
  const locked = withEntryLock(sessionDir, dataDir, () => {
    const entry = readOutboxEntry(sessionDir, dataDir);
    if (entry === undefined) return false;
    if (entry.revision === revision) return unlinkIfPresent(entryFile(sessionDir, dataDir));
    const { nextAttemptAt: _next, lastError: _error, ...rest } = entry;
    writeEntry({ ...rest, attempts: 0, status: "pending" }, dataDir);
    return false;
  });
  return locked.held && locked.value;
}

/**
 * Remove the entry regardless of its revision. Returns whether a file was removed;
 * `false`, with the entry left in place, when its lock was not free in time.
 */
export function removeOutboxEntry(sessionDir: string, dataDir?: string): boolean {
  const locked = withEntryLock(sessionDir, dataDir, () => unlinkIfPresent(entryFile(sessionDir, dataDir)));
  return locked.held && locked.value;
}
