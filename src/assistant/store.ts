// File-level primitives of the assistant's request channel (flow 540, task T5, plan decision 1).
//
// Modelled on src/lib/serve-approvals-store.ts. Two files per request, in `inbox/`:
//
//   <id>.json              the request. Written once, atomically, by the session.
//   <id>.resolution.json   the resolution. Created O_EXCL, so exactly one writer wins across
//                          processes and across restarts.
//
// The state of a row is DERIVED: the resolution file's status, or `pending` when there is none. No
// mutable status field exists that could disagree with the files. A resolution file that exists but
// cannot be read closes the row: an unreadable answer must never leave the question answerable a
// second time.
//
// Every read goes through `readConfigFile` and every write through the guarded helpers of
// src/lib/config-dir.ts. This module never names a config-dir resolver; paths come from ./paths.
// `readdirSync` appears once, to list file NAMES in the inbox (no content is read that way, and the
// file reads stay bounded).

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { createOwnerOnlyFileExclusive, isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantInboxDir, ensureAssistantDir, INBOX_DIRNAME } from "./paths";
import { isRequestClass, type AssistantAnswer, type AssistantRequest, type AssistantResolution, type ResolvedStatus } from "./types";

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
  if (typeof value.raisedAt === "string" && Number.isNaN(Date.parse(value.raisedAt))) problems.push("raisedAt is not a date");
  return problems;
}

function answerValid(value: unknown): value is AssistantAnswer {
  if (!isRecord(value)) return false;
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

/** Create the resolution file once. True only for the call whose exclusive create won. */
export function writeResolution(id: string, resolution: AssistantResolution, dir?: string): boolean {
  return createOwnerOnlyFileExclusive(resolutionFile(id, dir), `${JSON.stringify(resolution, null, 2)}\n`);
}

/** Request ids present in the inbox, by file name only. Names that are not request ids are ignored. */
export function listRequestIds(dir?: string): string[] {
  const inbox = assistantInboxDir(dir);
  if (!existsSync(inbox)) return [];
  return readdirSync(inbox)
    .filter((name) => name.endsWith(".json") && !name.endsWith(".resolution.json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isRequestId)
    .sort();
}
