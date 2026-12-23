// File-level primitives of the assistant's request channel (flow 540, task T5, plan decision 1).
//
// Modelled on src/lib/serve-approvals-store.ts. Two files per request, in `inbox/`:
//
//   <id>.json              the request. Written once, atomically, by the session.
//   <id>.resolution.json   the resolution. Written whole to a temp file and hard-linked into place,
//                          so exactly one writer wins across processes and across restarts, and no
//                          reader ever sees it half-written.
//
// The state of a row is DERIVED: the resolution file's status, or `pending` when there is none. No
// mutable status field exists that could disagree with the files. A resolution file that exists but
// cannot be read closes the row: an unreadable answer must never leave the question answerable a
// second time.
//
// Every read goes through `readConfigFile` and every write through the guarded helpers of
// src/lib/config-dir.ts. This module never names a config-dir resolver; paths come from ./paths.
// `readdirSync` appears once, to list file NAMES in the inbox (no content is read that way, and the
// file reads stay bounded). `linkSync` appears once, in `writeResolution`, to publish a body that the
// guarded exclusive-create helper already wrote owner-only; `unlinkSync` removes that temp file, and a
// stale one (`statSync` reads its age only) when `listRequestIds` scans the inbox.

import { randomBytes } from "node:crypto";
import { existsSync, linkSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { createOwnerOnlyFileExclusive, isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { isEditSummary } from "./diff-summary";
import { assistantInboxDir, ensureAssistantDir, INBOX_DIRNAME } from "./paths";
import { isCardChoice } from "../lib/operator-card";
import { isAssistantAsker, isRequestClass, REGISTRY_ID_PATTERN, type AssistantAnswer, type AssistantRequest, type AssistantResolution, type ResolvedStatus } from "./types";

/** A request id is at most 40 bytes of `[A-Za-z0-9_-]`, so `ast:<verb>:<id>` fits a 64 byte callback. */
export const REQUEST_ID_MAX_BYTES = 40;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
/** Upper bound for one serialized request, well under the 1 MB reader bound. */
export const REQUEST_MAX_BYTES = 64 * 1024;

const RESOLVED: readonly ResolvedStatus[] = ["answered", "escalated", "dropped", "undelivered"];

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function requestFile(id: string, dir?: string): string {
  return path.join(assistantInboxDir(dir), `${id}.json`);
}

function resolutionFile(id: string, dir?: string): string {
  return path.join(assistantInboxDir(dir), `${id}.resolution.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Problems with a request's shape. Empty means it may be stored. Shared by the writer and the reader. */
export function requestProblems(value: unknown): string[] {
  if (!isRecord(value)) return ["not an object"];
  const problems: string[] = [];
  for (const key of ["id", "sessionId", "project", "kind", "tool", "reason", "raisedAt", "sessionStateRef"] as const) {
    if (typeof value[key] !== "string") problems.push(`${key} is not a string`);
  }
  if (typeof value.id === "string" && !isRequestId(value.id)) problems.push("id is not a request id");
  if (typeof value.sessionId === "string" && value.sessionId.length === 0) problems.push("sessionId is empty");
  if (!isRequestClass(value.class)) problems.push("class is not a request class");
  if (value.sessionName !== undefined && typeof value.sessionName !== "string") problems.push("sessionName is not a string");
  if (value.sessionTask !== undefined && typeof value.sessionTask !== "string") problems.push("sessionTask is not a string");
  if (value.asker !== undefined && !isAssistantAsker(value.asker)) problems.push("asker is not a known asker");
  if (value.operatorOnly !== undefined && value.operatorOnly !== true) problems.push("operatorOnly is not true");
  if (value.ownerAsked !== undefined && value.ownerAsked !== true) problems.push("ownerAsked is not true");
  if (value.ownerRisk !== undefined && typeof value.ownerRisk !== "string") problems.push("ownerRisk is not text");
  if (typeof value.raisedAt === "string" && Number.isNaN(Date.parse(value.raisedAt))) problems.push("raisedAt is not a date");
  if (value.deadlineMs !== undefined && (typeof value.deadlineMs !== "number" || !Number.isSafeInteger(value.deadlineMs) || value.deadlineMs <= 0)) {
    problems.push("deadlineMs is not a positive whole number");
  }
  if (value.registryId !== undefined && (typeof value.registryId !== "string" || !REGISTRY_ID_PATTERN.test(value.registryId))) {
    problems.push("registryId is not a registry id");
  }
  if (value.edit !== undefined && !isEditSummary(value.edit)) problems.push("edit is not an edit summary");
  if (value.askerPid !== undefined && (typeof value.askerPid !== "number" || !Number.isSafeInteger(value.askerPid) || value.askerPid <= 0)) {
    problems.push("askerPid is not a process id");
  }
  if (value.cardChoice !== undefined && !isCardChoice(value.cardChoice)) problems.push("cardChoice is not a card choice");
  if (value.untrustedOrigin !== undefined && value.untrustedOrigin !== true) problems.push("untrustedOrigin is not true");
  return problems;
}

function answerValid(value: unknown): value is AssistantAnswer {
  if (!isRecord(value)) return false;
  if (value.decision === "allow" && value.choice !== undefined) return typeof value.choice === "string" && Object.keys(value).length === 2;
  if (value.decision === "allow" || value.decision === "deny") return Object.keys(value).length === 1;
  return value.decision === "other" && typeof value.text === "string" && Object.keys(value).length === 2;
}

/** Problems with a resolution. An `answered` row carries an answer; every other status carries none. */
export function resolutionProblems(value: unknown): string[] {
  if (!isRecord(value)) return ["not an object"];
  const problems: string[] = [];
  if (typeof value.status !== "string" || !(RESOLVED as readonly string[]).includes(value.status)) {
    problems.push("status is not a resolved status");
  }
  if (value.status === "answered" && !answerValid(value.answer)) problems.push("an answered row needs an answer");
  if (value.status !== "answered" && value.answer !== undefined) problems.push("only an answered row carries an answer");
  if (value.decidedBy !== undefined && value.decidedBy !== "assistant" && value.decidedBy !== "operator") problems.push("decidedBy is not assistant or operator");
  if (value.reason !== undefined && typeof value.reason !== "string") problems.push("reason is not a string");
  if (value.at !== undefined && typeof value.at !== "string") problems.push("at is not a string");
  return problems;
}

export type ReadRequestResult =
  | { ok: true; request: AssistantRequest }
  | { ok: false; reason: "invalid-id" | "not-found" | "malformed" };

export function readRequest(id: string, dir?: string): ReadRequestResult {
  if (!isRequestId(id)) return { ok: false, reason: "invalid-id" };
  const read = readConfigFile(requestFile(id, dir));
  if (!read.ok) {
    return { ok: false, reason: isDefiniteAbsence(read.reason) ? "not-found" : "malformed" };
  }
  try {
    const value: unknown = JSON.parse(read.text);
    if (requestProblems(value).length > 0 || !isRecord(value) || value.id !== id) return { ok: false, reason: "malformed" };
    return { ok: true, request: value as unknown as AssistantRequest };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

export type ResolutionState = { state: "absent" } | { state: "resolved"; resolution: AssistantResolution };

/** The resolution of `id`. A file that exists and cannot be used reads as a closed row, never as pending. */
export function readResolution(id: string, dir?: string): ResolutionState {
  const read = readConfigFile(resolutionFile(id, dir));
  if (!read.ok) {
    if (isDefiniteAbsence(read.reason)) return { state: "absent" };
    return { state: "resolved", resolution: { status: "dropped", reason: "resolution-unreadable" } };
  }
  try {
    const value: unknown = JSON.parse(read.text);
    if (resolutionProblems(value).length > 0) throw new Error("invalid");
    return { state: "resolved", resolution: value as AssistantResolution };
  } catch {
    return { state: "resolved", resolution: { status: "dropped", reason: "resolution-unreadable" } };
  }
}

export function resolutionExists(id: string, dir?: string): boolean {
  return existsSync(resolutionFile(id, dir));
}

export function requestExists(id: string, dir?: string): boolean {
  return existsSync(requestFile(id, dir));
}

/** Store a request. False when a row with that id already exists. Throws what the write throws. */
export function writeRequest(request: AssistantRequest, dir?: string): boolean {
  if (requestExists(request.id, dir)) return false;
  ensureAssistantDir(dir, INBOX_DIRNAME);
  writeOwnerOnlyFileAtomic(requestFile(request.id, dir), `${JSON.stringify(request, null, 2)}\n`);
  return true;
}

/**
 * Publish the resolution file once, atomically and exclusively. True only for the call whose publish won.
 *
 * An `O_EXCL` create alone is not an atomic publish: it makes an empty file and writes the body in a
 * second step, and a reader in between would read the row as closed (`resolution-unreadable`). So the
 * body is written whole to a private temp file beside the target and then hard-linked into place.
 * `link` fails with `EEXIST` when a resolution already exists, so the first writer still wins, and a
 * reader sees either no file or the complete one. The temp file is removed either way.
 */
export function writeResolution(id: string, resolution: AssistantResolution, dir?: string): boolean {
  ensureAssistantDir(dir, INBOX_DIRNAME);
  const target = resolutionFile(id, dir);
  const body = `${JSON.stringify(resolution, null, 2)}\n`;
  // Not a `.json` name, so `listRequestIds` never mistakes it for a request.
  const temp = `${target}${TEMP_MARK}${process.pid}-${randomBytes(6).toString("hex")}`;
  let created: boolean;
  try {
    created = createOwnerOnlyFileExclusive(temp, body);
  } catch (error) {
    // A write that failed after the create (ENOSPC, EIO) leaves a partial temp file: remove it.
    removeQuietly(temp);
    throw error;
  }
  if (!created) throw new Error("resolution temp file already exists");
  try {
    linkSync(temp, target);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "EEXIST") return false;
    // A filesystem without hard links (FAT/exFAT, some network or FUSE mounts): fall back to the exclusive create.
    // The first writer still wins (`O_EXCL`); a reader may briefly see the file before its body is written there.
    if (code !== undefined && NO_HARD_LINKS.has(code)) return createOwnerOnlyFileExclusive(target, body);
    throw error;
  } finally {
    removeQuietly(temp);
  }
}

const TEMP_MARK = ".tmp-";
/** `link` errors that mean the filesystem cannot hard-link, not that the publish lost or failed. */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"]);
/** A temp file older than this is a leftover of a crashed or failed writer (a live publish takes milliseconds). */
export const STALE_TEMP_MS = 60 * 60 * 1000;

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function removeQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Already gone; the published name is the one that counts.
  }
}

/** Remove resolution temp files left by a writer that crashed or failed, once they are older than `STALE_TEMP_MS`. */
function sweepStaleTemps(inbox: string, names: readonly string[], now = Date.now()): void {
  for (const name of names) {
    if (!name.includes(`.resolution.json${TEMP_MARK}`)) continue;
    const file = path.join(inbox, name);
    try {
      if (now - statSync(file).mtimeMs > STALE_TEMP_MS) unlinkSync(file);
    } catch {
      // Gone already, or not ours to remove: the listing goes on.
    }
  }
}

/**
 * Request ids present in the inbox, by file name only. Names that are not request ids are ignored. The scan
 * also removes resolution temp files older than `STALE_TEMP_MS` (see `writeResolution`).
 */
export function listRequestIds(dir?: string): string[] {
  const inbox = assistantInboxDir(dir);
  if (!existsSync(inbox)) return [];
  const names = readdirSync(inbox);
  sweepStaleTemps(inbox, names);
  return names
    .filter((name) => name.endsWith(".json") && !name.endsWith(".resolution.json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isRequestId)
    .sort();
}
