// Client-side bookkeeping for session sync (hub-session-sync specification §3.2).
//
// Two small records, both private to this installation:
//
//   per-session sync state   `<sessionDir>/sync-state.json` — which server
//                            session this local session maps to and how much of
//                            its archive the server has acknowledged, and, once
//                            syncing stopped for good, the `stopped` record
//                            (session deleted on the server, or a size limit).
//                            In a state file that is otherwise valid, a `stopped`
//                            that cannot be read reads as stopped, never as
//                            absent, so a stopped session cannot upload again
//                            until a person clears it. A file whose counters or
//                            identifiers are damaged reads as no state at all,
//                            stop record included: nothing in it can be trusted,
//                            and an upload that starts from no state asks the
//                            Hub, which refuses a session it has deleted.
//   installation identifier  `<dataDir>/sync/installation.json` — created once,
//                            names the origin installation.
//
// No network code lives here. Every read goes through `readConfigFile` and every
// write through the sanctioned helpers in `lib/config-dir.ts`, so the two
// config-dir source guards need no exemption for this module.

import { linkSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  createOwnerOnlyFileExclusive,
  ensureKeryxSubdir,
  keryxDataDir,
  readConfigFile,
  writeOwnerOnlyFile,
  writeOwnerOnlyFileAtomic,
} from "../../lib/config-dir";
import { EMPTY_PREFIX_DIGEST } from "./canonical";

export const SESSION_SYNC_STATE_FILE = "sync-state.json";
export const SESSION_SYNC_STATE_VERSION = 1;

export type SessionSyncStopCode = "session-deleted" | "sync-limit-exceeded";

/** Why syncing this session stopped for good, until a person retries it explicitly. */
export interface SessionSyncStop {
  code: SessionSyncStopCode;
  message: string;
  at: string;
}

export interface SessionSyncState {
  schemaVersion: 1;
  hubUrl: string;
  hubProjectId: string;
  hubSessionId: string;
  /** Archive generation the server last acknowledged. */
  generation: number;
  /** Number of archive lines acknowledged = the next zero-based index to send. */
  seq: number;
  contextVersion: number;
  prefixDigest: string;
  contextDigest?: string;
  /** Present once syncing was stopped; no upload may start while it is. */
  stopped?: SessionSyncStop;
  updatedAt: string;
}

export type SessionSyncStateInput = Omit<SessionSyncState, "schemaVersion" | "updatedAt">;

function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** The first reason `raw` is not a valid state body, or undefined when it is one. */
function stateProblem(raw: Record<string, unknown>): string | undefined {
  for (const key of ["hubUrl", "hubProjectId", "hubSessionId", "prefixDigest"] as const) {
    if (!isNonEmptyString(raw[key])) return `${key} must be a non-empty string`;
  }
  for (const key of ["generation", "seq", "contextVersion"] as const) {
    if (!isCounter(raw[key])) return `${key} must be a non-negative integer`;
  }
  if (raw.contextDigest !== undefined && !isNonEmptyString(raw.contextDigest)) {
    return "contextDigest must be a non-empty string when present";
  }
  return undefined;
}

function isStopRecord(value: unknown): value is SessionSyncStop {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.code === "session-deleted" || record.code === "sync-limit-exceeded") &&
    typeof record.message === "string" &&
    isNonEmptyString(record.at)
  );
}

function parseObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Read a session's sync state. Anything unusable reads as `undefined`; never throws. */
export function readSessionSyncState(sessionDir: string): SessionSyncState | undefined {
  try {
    const result = readConfigFile(path.join(sessionDir, SESSION_SYNC_STATE_FILE));
    if (!result.ok) return undefined;
    const raw = parseObject(result.text);
    if (raw === undefined || raw.schemaVersion !== SESSION_SYNC_STATE_VERSION) return undefined;
    if (!isNonEmptyString(raw.updatedAt) || stateProblem(raw) !== undefined) return undefined;
    // A stop record that is present but not valid must never read as "not stopped": that
    // could let a stopped session upload again. It reads as stopped until a person retries.
    const stopped: SessionSyncStop | undefined =
      "stopped" in raw
        ? isStopRecord(raw.stopped)
          ? { code: raw.stopped.code, message: raw.stopped.message, at: raw.stopped.at }
          : { code: "sync-limit-exceeded", message: "unreadable stop record", at: raw.updatedAt }
        : undefined;
    return {
      schemaVersion: SESSION_SYNC_STATE_VERSION,
      hubUrl: raw.hubUrl as string,
      hubProjectId: raw.hubProjectId as string,
      hubSessionId: raw.hubSessionId as string,
      generation: raw.generation as number,
      seq: raw.seq as number,
      contextVersion: raw.contextVersion as number,
      prefixDigest: raw.prefixDigest as string,
      ...(raw.contextDigest !== undefined ? { contextDigest: raw.contextDigest as string } : {}),
      ...(stopped !== undefined ? { stopped } : {}),
      updatedAt: raw.updatedAt,
    };
  } catch {
    return undefined;
  }
}

/**
 * Write a session's sync state atomically (temp file + rename, owner-only).
 *
 * Throws `TypeError` on invalid input without touching disk. Does not create the
 * session directory: a missing directory is an error from the underlying write.
 */
export function writeSessionSyncState(
  sessionDir: string,
  state: SessionSyncStateInput,
  now: () => string = () => new Date().toISOString(),
): SessionSyncState {
  const problem = stateProblem(state as unknown as Record<string, unknown>);
  if (problem !== undefined) throw new TypeError(`Invalid session sync state: ${problem}`);
  if (state.stopped !== undefined && !isStopRecord(state.stopped)) {
    throw new TypeError("Invalid session sync state: stopped must be a valid stop record when present");
  }
  const updatedAt = now();
  if (!isNonEmptyString(updatedAt)) throw new TypeError("Invalid session sync state: updatedAt must be a non-empty string");
  const written: SessionSyncState = {
    schemaVersion: SESSION_SYNC_STATE_VERSION,
    hubUrl: state.hubUrl,
    hubProjectId: state.hubProjectId,
    hubSessionId: state.hubSessionId,
    generation: state.generation,
    seq: state.seq,
    contextVersion: state.contextVersion,
    prefixDigest: state.prefixDigest,
    ...(state.contextDigest !== undefined ? { contextDigest: state.contextDigest } : {}),
    ...(state.stopped !== undefined
      ? { stopped: { code: state.stopped.code, message: state.stopped.message, at: state.stopped.at } }
      : {}),
    updatedAt,
  };
  writeOwnerOnlyFileAtomic(path.join(sessionDir, SESSION_SYNC_STATE_FILE), `${JSON.stringify(written, null, 2)}\n`);
  return written;
}

/** The identifiers a state file needs when none exists yet. */
export interface SessionSyncIdentifiers {
  hubUrl: string;
  hubProjectId: string;
  hubSessionId: string;
}

/**
 * Record that syncing this session stopped. Keeps the counters of an existing state
 * file; when none exists (or it is unusable) the identifiers create one at zero.
 * Throws `TypeError` when there is no state and no identifiers, without touching disk.
 */
export function writeSessionSyncStop(
  sessionDir: string,
  stop: { code: SessionSyncStopCode; message: string },
  identifiers?: SessionSyncIdentifiers,
  now: () => string = () => new Date().toISOString(),
): SessionSyncState {
  const existing = readSessionSyncState(sessionDir);
  const stopped: SessionSyncStop = { code: stop.code, message: stop.message, at: now() };
  if (existing !== undefined) {
    const { schemaVersion: _version, updatedAt: _updatedAt, ...input } = existing;
    return writeSessionSyncState(sessionDir, { ...input, stopped }, now);
  }
  if (identifiers === undefined) {
    throw new TypeError("Invalid session sync stop: no sync state exists and no identifiers were given");
  }
  return writeSessionSyncState(
    sessionDir,
    {
      hubUrl: identifiers.hubUrl,
      hubProjectId: identifiers.hubProjectId,
      hubSessionId: identifiers.hubSessionId,
      generation: 0,
      seq: 0,
      contextVersion: 0,
      prefixDigest: EMPTY_PREFIX_DIGEST,
      stopped,
    },
    now,
  );
}

/** Clear only the stop record, keeping every counter. Returns whether one was cleared. */
export function clearSessionSyncStop(
  sessionDir: string,
  now: () => string = () => new Date().toISOString(),
): boolean {
  const existing = readSessionSyncState(sessionDir);
  if (existing?.stopped === undefined) return false;
  const { schemaVersion: _version, updatedAt: _updatedAt, stopped: _stopped, ...input } = existing;
  writeSessionSyncState(sessionDir, input, now);
  return true;
}

/** Remove a session's sync state. Returns whether a file was removed. */
export function clearSessionSyncState(sessionDir: string): boolean {
  try {
    unlinkSync(path.join(sessionDir, SESSION_SYNC_STATE_FILE));
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

// ── Installation identifier ─────────────────────────────────────────────────

const INSTALLATION_FILE = "installation.json";
const INSTALLATION_SCHEMA_VERSION = 1;

/** The installation file exists but cannot be trusted; it is never replaced silently. */
export class InstallationIdUnreadableError extends Error {
  readonly file: string;
  constructor(file: string, detail: string) {
    super(
      `The installation identifier file ${file} exists but is unusable (${detail}). ` +
        "It was not replaced: a new identity would lock this machine out of its own synced sessions. " +
        "Repair or remove the file deliberately.",
    );
    this.name = "InstallationIdUnreadableError";
    this.file = file;
  }
}

function installationFile(dataDir?: string): string {
  return path.join(keryxDataDir(dataDir), "sync", INSTALLATION_FILE);
}

type InstallationRead = { kind: "absent" } | { kind: "ok"; id: string } | { kind: "bad"; detail: string };

function readInstallation(file: string): InstallationRead {
  const result = readConfigFile(file);
  if (!result.ok) {
    return result.reason === "absent" ? { kind: "absent" } : { kind: "bad", detail: result.reason };
  }
  const raw = parseObject(result.text);
  if (raw === undefined) return { kind: "bad", detail: "not a JSON object" };
  if (raw.schemaVersion !== INSTALLATION_SCHEMA_VERSION) return { kind: "bad", detail: "unsupported schemaVersion" };
  if (!isNonEmptyString(raw.installationId)) return { kind: "bad", detail: "installationId missing" };
  return { kind: "ok", id: raw.installationId };
}

/** The installation identifier, or `undefined` when absent or malformed. Never throws. */
export function readInstallationId(dataDir?: string): string | undefined {
  try {
    const read = readInstallation(installationFile(dataDir));
    return read.kind === "ok" ? read.id : undefined;
  } catch {
    return undefined;
  }
}

/** How often, and how far apart, a file that reads as damaged is read again before it is taken as damaged. */
const INSTALLATION_REREADS = 3;
const INSTALLATION_REREAD_PAUSE_MS = 20;

/**
 * The installation file, read again a few times while it reads as damaged. On a
 * filesystem without hard links another process publishes the file by creating
 * it and then writing it, so for a moment it exists and is empty: that is a
 * file being written, not a damaged identity.
 */
function readInstallationSettled(file: string, pause: () => void): InstallationRead {
  let read = readInstallation(file);
  for (let again = 0; read.kind === "bad" && again < INSTALLATION_REREADS; again += 1) {
    pause();
    read = readInstallation(file);
  }
  return read;
}

/** Publish `body` at `file` only if nothing is there yet. True when this call won. */
function publishExclusive(file: string, body: string): boolean {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    // Fully written before it becomes visible under the final name, so a
    // concurrent reader never sees a half-written identifier. The fallback
    // below cannot promise that; `readInstallationSettled` is the reader's side of it.
    writeOwnerOnlyFile(temporary, body);
    try {
      linkSync(temporary, file);
      return true;
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code === "EEXIST") return false;
      // A filesystem without hard links: fall back to exclusive create.
      return createOwnerOnlyFileExclusive(file, body);
    }
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // Already gone.
    }
  }
}

/**
 * The installation identifier, created on first use and stable afterwards.
 *
 * Two concurrent creators agree: the first to publish wins and the other
 * re-reads. A file that exists but is malformed is never replaced; this throws
 * `InstallationIdUnreadableError` instead. `pause` is what waits between two
 * looks at a file that reads as damaged; a test passes its own.
 */
export function ensureInstallationId(dataDir?: string, pause: () => void = () => { Bun.sleepSync(INSTALLATION_REREAD_PAUSE_MS); }): string {
  const file = installationFile(dataDir);
  const existing = readInstallationSettled(file, pause);
  if (existing.kind === "ok") return existing.id;
  if (existing.kind === "bad") throw new InstallationIdUnreadableError(file, existing.detail);

  ensureKeryxSubdir(["sync"], keryxDataDir(dataDir));
  const body = `${JSON.stringify(
    { schemaVersion: INSTALLATION_SCHEMA_VERSION, installationId: randomUUID(), createdAt: new Date().toISOString() },
    null,
    2,
  )}\n`;
  publishExclusive(file, body);
  const settled = readInstallationSettled(file, pause);
  if (settled.kind === "ok") return settled.id;
  throw new InstallationIdUnreadableError(file, settled.kind === "bad" ? settled.detail : "missing after creation");
}
