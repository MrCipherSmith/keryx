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
// Every read-modify-write and every removal of an entry runs under a file lock
// of its own, `<hash>.lock` beside the entry (the listing takes only `*.json`).
//
// The lock orders the writers; it is not what keeps a queued turn. It is not
// exclusive in two cases: a holder that stalls for longer than
// `OUTBOX_LOCK_STALE_MS` loses it to a waiter while it still runs, and an
// enqueue that cannot take it in `OUTBOX_LOCK_WAIT_MS` writes without it (a turn
// is never dropped). So the one step that can lose a turn, the removal of an
// entry as sent, does not rest on the lock: `removeOutboxEntryIfUnchanged` first
// moves the entry aside under a private name (one atomic rename), then looks at
// the revision of what it moved. An enqueue lands either before the rename, and
// its revision is seen in the moved file, or after it, and it makes a new entry
// the removal never touches.
//
// A failure record goes the same way, for the same reason. Written as "read the
// entry, write it back changed", a holder that lost its lock would write the
// revision it read over the one a later enqueue wrote, and a removal that then
// compares with the old revision would take the entry with the newer turn
// unsent. So the record moves the entry aside, changes what it moved (keeping
// the revision found there) and gives it the entry's name back only if no
// enqueue made a new entry meanwhile; then the new entry stands and the record
// is dropped.
//
// What a writer without the lock can still do is therefore harmless to the
// queue: it can cost an attempt count or a retry time (an enqueue beside a
// failure record starts a clean entry), never a revision. The entry stays
// queued either way, and is only ever removed as sent by the revision check.
//
// While an entry is aside it has no file under its own name, for the length of
// one read and one write. A listing in that moment does not see it and sees it
// at the next pass. A process that dies there leaves the moved file, which a
// later listing puts back (`putBackAbandonedAsides`).
//
// A failure record or a removal that cannot take the lock in time does nothing,
// so the entry stays as it was and is tried again.
//
// Each write has two forms. The plain one waits for the lock on the thread; it
// is for a one-shot command and for the moment a process exits. The `Async` one
// waits without blocking; the background sender of a shell or of the agent
// server uses it, so a busy lock never holds up its event loop.

import { createHash, randomUUID } from "node:crypto";
import { linkSync, renameSync, unlinkSync } from "node:fs";
import { Glob } from "bun";
import path from "node:path";
import {
  createOwnerOnlyFileExclusive,
  ensureKeryxSubdir,
  keryxDataDir,
  readConfigFile,
  writeOwnerOnlyFileAtomic,
} from "../../lib/config-dir";
import { withFileLock, withFileLockAsync } from "../../lib/file-lock";

export const OUTBOX_SCHEMA_VERSION = 1;

/** After this many failed attempts a caller marks the entry `failing`; it is then retried only at the capped interval. */
export const OUTBOX_MAX_ATTEMPTS = 5;

/** The longest `lastError.message` that is stored. */
export const OUTBOX_MAX_ERROR_MESSAGE_CHARS = 500;

export const OUTBOX_BACKOFF_BASE_MS = 5_000;
export const OUTBOX_BACKOFF_CAP_MS = 15 * 60_000;

/** How long a writer waits for the lock of one entry. The plain form of a write blocks the thread for it, so it is short. */
export const OUTBOX_LOCK_WAIT_MS = 1_500;
let lockWaitMs = OUTBOX_LOCK_WAIT_MS;

/** For tests: wait this long for an entry's lock, so a test that holds one does not sleep through the real wait. No argument restores it. */
export function setOutboxLockWaitForTests(milliseconds: number = OUTBOX_LOCK_WAIT_MS): void {
  lockWaitMs = milliseconds;
}
let removalPause: (() => void) | undefined;

/**
 * For tests: called inside a conditional removal and inside a failure record, after the entry was moved aside
 * and before the moved file is judged. It stands for a process that stalls there while another one queues a
 * turn. No argument clears it.
 */
export function setOutboxRemovalPauseForTests(pause?: () => void): void {
  removalPause = pause;
}
let link: (source: string, file: string) => void = linkSync;

/** For tests: what stands for the hard link that gives a moved entry its name back. No argument restores the real one. */
export function setOutboxLinkForTests(replacement: (source: string, file: string) => void = linkSync): void {
  link = replacement;
}

/**
 * A lock this old is taken over. Shorter than the wait, so a waiter does not
 * give up on a lock a dead process left. A live holder that stalled this long
 * loses its lock too; the module comment says why that loses no queued turn.
 */
export const OUTBOX_LOCK_STALE_MS = 1_000;

/**
 * An entry moved aside this long ago belongs to a removal that never finished
 * (its process died between the rename and the next step). The listing puts
 * such an entry back, so the session is sent again rather than forgotten.
 */
export const OUTBOX_ASIDE_ABANDONED_MS = 60_000;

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

const ASIDE_NAME = /^([0-9a-f]{64})\.(\d{1,16})\.[0-9a-f-]{36}\.aside$/;

/** A private name for an entry being removed: beside it, not a `*.json` file, and stamped with the time it was moved. */
function asideFile(sessionDir: string, dataDir?: string): string {
  const hash = createHash("sha256").update(sessionDir).digest("hex");
  return path.join(outboxDir(dataDir), `${hash}.${Date.now()}.${randomUUID()}.aside`);
}

/** The lock of one entry: beside it, named from the same hash, and not a `*.json` file. */
export function outboxLockPath(sessionDir: string, dataDir?: string): string {
  return path.join(outboxDir(dataDir), `${createHash("sha256").update(sessionDir).digest("hex")}.lock`);
}

const isMissing = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

const alreadyThere = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";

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

/** {@link withEntryLock} for a process with other work on its event loop: the wait for the lock does not block the thread. */
async function withEntryLockAsync<T>(sessionDir: string, dataDir: string | undefined, work: () => T): Promise<Locked<T>> {
  let entered = false;
  let result: { value: T } | null;
  try {
    result = await withFileLockAsync(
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

/** The entry as it is stored. Spread by key so no field outside the documented set can reach the file. */
function storedForm(entry: OutboxEntry): OutboxEntry {
  return {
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
}

const fileText = (entry: OutboxEntry): string => `${JSON.stringify(entry, null, 2)}\n`;

function writeEntry(entry: OutboxEntry, dataDir?: string): OutboxEntry {
  ensureKeryxSubdir(["sync", "outbox"], keryxDataDir(dataDir));
  const body = storedForm(entry);
  writeOwnerOnlyFileAtomic(entryFile(entry.sessionDir, dataDir), fileText(body));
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
 * beside a held lock costs at most the backoff fields its holder writes over
 * it. The entry stays queued, and a removal sees the new revision or never
 * touches the new file (see the module comment).
 */
export function enqueueOutboxEntry(input: OutboxEnqueueInput, dataDir?: string, now: Now = isoNow): OutboxEntry {
  const write = enqueueStep(input, dataDir, now);
  const locked = withEntryLock(input.sessionDir, dataDir, write);
  return locked.held ? locked.value : write();
}

/** {@link enqueueOutboxEntry} without blocking the thread while the lock is busy. */
export async function enqueueOutboxEntryAsync(input: OutboxEnqueueInput, dataDir?: string, now: Now = isoNow): Promise<OutboxEntry> {
  const write = enqueueStep(input, dataDir, now);
  const locked = await withEntryLockAsync(input.sessionDir, dataDir, write);
  return locked.held ? locked.value : write();
}

function enqueueStep(input: OutboxEnqueueInput, dataDir: string | undefined, now: Now): () => OutboxEntry {
  for (const key of ["sessionId", "sessionDir", "projectPath"] as const) {
    if (!isNonEmptyString(input[key])) throw new TypeError(`Invalid outbox entry: ${key} must be a non-empty string`);
  }
  // The lock lives in the outbox directory, so that is made first.
  ensureKeryxSubdir(["sync", "outbox"], keryxDataDir(dataDir));
  return () => {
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
}

/** Every usable entry, oldest first. Unusable files are counted in `skipped`, never thrown. */
export function listOutboxEntries(dataDir?: string): OutboxListing {
  // Enumerated with a glob rather than `readdirSync`: the readers guard in
  // `lib/config-dir.readers.test.ts` reports a raw directory read beside a config-path
  // resolver, and this module needs no exemption. Only regular `*.json` files are
  // returned, so temporary files and stray directories are not counted as entries.
  let names: string[];
  try {
    putBackAbandonedAsides(dataDir);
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
 * An entry a removal moved aside and never finished with (its process died in
 * between) goes back under its own name, unless the session was queued again
 * meanwhile. Whether that removal would have found the revision unchanged is not
 * known, so the session is sent once more: a repeat upload sends nothing new,
 * a forgotten entry would leave a turn unsent.
 */
function putBackAbandonedAsides(dataDir?: string): void {
  const dir = outboxDir(dataDir);
  for (const name of new Glob("*.aside").scanSync({ cwd: dir, onlyFiles: true })) {
    const match = ASIDE_NAME.exec(name);
    if (match === null || Date.now() - Number(match[2]) <= OUTBOX_ASIDE_ABANDONED_MS) continue;
    const aside = path.join(dir, name);
    try {
      if (publishIfAbsent(path.join(dir, `${match[1]}.json`), aside)) unlinkIfPresent(aside);
    } catch {
      // Left where it is; the next listing tries again.
    }
  }
}

/**
 * Give the content of `source` the name `file`, only if nothing has that name.
 * A hard link: the content is whole the moment the name exists. On a filesystem
 * without hard links the content is copied under an exclusive create.
 *
 * Answers whether `file` exists afterwards: with this content, or with what was
 * there already. `false` when the content could not be given the name (no hard
 * link and the source could not be read): `source` is then the only copy, and
 * the caller must leave it in place.
 */
function publishIfAbsent(file: string, source: string): boolean {
  try {
    link(source, file);
    return true;
  } catch (error) {
    if (alreadyThere(error)) return true;
  }
  let read: ReturnType<typeof readConfigFile>;
  try {
    read = readConfigFile(source);
  } catch {
    return false;
  }
  if (!read.ok) return false;
  try {
    createOwnerOnlyFileExclusive(file, read.text);
  } catch (error) {
    if (!alreadyThere(error)) throw error;
  }
  return true;
}

/** Publishes the moved entry under its name and drops the moved file; the moved file stays when it is the only copy. */
function publishAndDrop(file: string, aside: string): boolean {
  if (!publishIfAbsent(file, aside)) return false;
  unlinkIfPresent(aside);
  return true;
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
  const locked = withEntryLock(sessionDir, dataDir, failureStep(sessionDir, status, failure, dataDir, now));
  return locked.held ? locked.value : undefined;
}

/** {@link recordOutboxFailure} without blocking the thread while the lock is busy. */
export async function recordOutboxFailureAsync(
  sessionDir: string,
  status: "retrying" | "failing",
  failure: OutboxFailureInput,
  dataDir?: string,
  now: Now = isoNow,
): Promise<OutboxEntry | undefined> {
  const locked = await withEntryLockAsync(sessionDir, dataDir, failureStep(sessionDir, status, failure, dataDir, now));
  return locked.held ? locked.value : undefined;
}

function failureStep(
  sessionDir: string,
  status: "retrying" | "failing" | "blocked",
  failure: OutboxFailureInput,
  dataDir: string | undefined,
  now: Now,
): () => OutboxEntry | undefined {
  return () => {
    const file = entryFile(sessionDir, dataDir);
    const aside = asideFile(sessionDir, dataDir);
    try {
      renameSync(file, aside);
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
    // From here the moved file is this call's alone; the entry's name is free for an enqueue.
    removalPause?.();
    const entry = readMoved(aside);
    if (entry === undefined || entry.sessionDir !== sessionDir) {
      // Not an entry this module can change: back as it was, unless the session was queued again meanwhile.
      publishAndDrop(file, aside);
      return undefined;
    }
    const { nextAttemptAt: _previous, ...rest } = entry;
    const updated = storedForm({
      ...rest,
      // A blocked result is not a failed attempt.
      attempts: status === "blocked" ? entry.attempts : entry.attempts + 1,
      status,
      ...(failure.nextAttemptAt !== undefined ? { nextAttemptAt: failure.nextAttemptAt } : {}),
      lastError: { code: failure.code, message: clipMessage(failure.message), at: now() },
    });
    writeOwnerOnlyFileAtomic(aside, fileText(updated));
    if (!publishAndDrop(file, aside)) return undefined;
    // The record stands unless an enqueue made a new entry while this one was aside: then that one is the entry.
    const stands = readOutboxEntry(sessionDir, dataDir);
    return stands !== undefined && stands.revision === updated.revision ? updated : stands;
  };
}

/** The entry in a moved file, or `undefined` when it cannot be read as one. Never throws. */
function readMoved(aside: string): OutboxEntry | undefined {
  try {
    const read = readConfigFile(aside);
    return read.ok ? parseEntry(read.text) : undefined;
  } catch {
    return undefined;
  }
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
  const locked = withEntryLock(sessionDir, dataDir, failureStep(sessionDir, "blocked", failure, dataDir, now));
  return locked.held ? locked.value : undefined;
}

/** {@link recordOutboxBlocked} without blocking the thread while the lock is busy. */
export async function recordOutboxBlockedAsync(
  sessionDir: string,
  failure: OutboxFailureInput,
  dataDir?: string,
  now: Now = isoNow,
): Promise<OutboxEntry | undefined> {
  const locked = await withEntryLockAsync(sessionDir, dataDir, failureStep(sessionDir, "blocked", failure, dataDir, now));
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
 * The entry is moved aside first and judged by what was moved, so the answer
 * does not depend on the lock being exclusive: a turn another process queues
 * is either in the moved file, and seen, or written afterwards under the
 * entry's name, and left alone. When the lock was not free in time nothing is
 * removed and nothing is reset.
 */
export function removeOutboxEntryIfUnchanged(sessionDir: string, revision: string, dataDir?: string): boolean {
  const locked = withEntryLock(sessionDir, dataDir, () => removeIfUnchangedStep(sessionDir, revision, dataDir));
  return locked.held && locked.value;
}

/** {@link removeOutboxEntryIfUnchanged} without blocking the thread while the lock is busy. */
export async function removeOutboxEntryIfUnchangedAsync(sessionDir: string, revision: string, dataDir?: string): Promise<boolean> {
  const locked = await withEntryLockAsync(sessionDir, dataDir, () => removeIfUnchangedStep(sessionDir, revision, dataDir));
  return locked.held && locked.value;
}

function removeIfUnchangedStep(sessionDir: string, revision: string, dataDir: string | undefined): boolean {
  const file = entryFile(sessionDir, dataDir);
  const aside = asideFile(sessionDir, dataDir);
  try {
    renameSync(file, aside);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
  // From here the moved file is this call's alone; the entry's name is free for an enqueue.
  removalPause?.();
  const entry = readMoved(aside);
  if (entry !== undefined && entry.sessionDir === sessionDir && entry.revision === revision) {
    unlinkIfPresent(aside);
    return true;
  }
  if (entry === undefined || entry.sessionDir !== sessionDir) {
    // Not an entry this module can judge: back as it was, unless the session was queued again meanwhile.
    publishAndDrop(file, aside);
    return false;
  }
  // A turn was queued while the caller worked: back as a clean `pending`, in place of the moved file,
  // unless an enqueue has made a new entry already (that one is as good, and newer).
  const { nextAttemptAt: _next, lastError: _error, ...rest } = entry;
  writeOwnerOnlyFileAtomic(aside, fileText(storedForm({ ...rest, attempts: 0, status: "pending" })));
  publishAndDrop(file, aside);
  return false;
}

/**
 * Remove the entry regardless of its revision. Returns whether a file was removed;
 * `false`, with the entry left in place, when its lock was not free in time.
 */
export function removeOutboxEntry(sessionDir: string, dataDir?: string): boolean {
  const locked = withEntryLock(sessionDir, dataDir, () => unlinkIfPresent(entryFile(sessionDir, dataDir)));
  return locked.held && locked.value;
}

/** {@link removeOutboxEntry} without blocking the thread while the lock is busy. */
export async function removeOutboxEntryAsync(sessionDir: string, dataDir?: string): Promise<boolean> {
  const locked = await withEntryLockAsync(sessionDir, dataDir, () => unlinkIfPresent(entryFile(sessionDir, dataDir)));
  return locked.held && locked.value;
}
