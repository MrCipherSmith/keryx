// The request broker: the durable channel between a session and the assistant (flow 540, task T5).
//
// There is no transport between the assistant process and the sessions that ask it, and every
// interception seam lives in another process. The channel is therefore a directory (plan decision 1,
// modelled on src/lib/serve-approvals-store.ts): an opted-in session calls `submitRequest`, the
// assistant (or the operator through a surface) calls `resolveRequest`, and the session waits with
// `awaitResolution` under a deadline, then falls back to its own human legs. Nothing here keeps
// state in memory, so a restart of either side loses nothing (AC11, R15).
//
// Properties the safety argument rests on:
//   - Resolution is exactly-once. The resolution file is created O_EXCL; the loser is told
//     `already-resolved` and the first answer stays.
//   - Fail closed toward the human. A deadline, an abort, a missing row, an invalid id and an
//     unreadable resolution file all end the wait without an allow. `awaitResolution` never writes.
//   - A request that carries a credential-shaped string is refused at the door (`secret-in-request`),
//     so the assistant and its model never see it and the session keeps the request with its human
//     legs. Redaction is checked, not applied: a silently rewritten command would show the operator
//     something other than what the session would run. One thing is not read as such a string: a
//     digit-only folder name in the session's own project path, which the phone detector would
//     otherwise match (`/private/tmp/claude-502/s/906515792823/…`).
//
// Limits: this module classifies and decides nothing. T5 creates and lists rows; answering arrives
// in later tasks. Duplicate detection is a check followed by an atomic write, so two submits of one
// id at the same instant can both pass it; ids are minted by the asking session and are unique.

import { detectPii, detectSecrets, redactSensitiveText } from "../security/service";
import {
  isRequestId,
  listRequestIds,
  readRequest,
  readResolution,
  REQUEST_MAX_BYTES,
  requestProblems,
  resolutionExists,
  resolutionProblems,
  writeRequest,
  writeResolution,
} from "./store";
import type { AssistantRequest, AssistantResolution, RequestStatus } from "./types";

export type SubmitResult =
  | { ok: true }
  | { ok: false; reason: "invalid-id" | "invalid-request" | "secret-in-request" | "duplicate" | "write-failed" };

/** Whether the only thing the detectors see in this folder name is a phone number. */
function readsOnlyAsPhone(segment: string): boolean {
  const probe = `/${segment}/`;
  return detectSecrets(probe).length === 0 && detectPii(probe).every((match) => match.policyId === "pii.phone");
}

/**
 * The text the secret gate reads: the request JSON with the digit-only folder names of the session's own
 * project path blanked, wherever that path (up to the folder) appears. A number anywhere else is still read.
 */
function gateText(text: string, project: string): string {
  const segments = project.split("/");
  let gated = text;
  // Deepest first: blanking a parent would stop the longer prefix from matching.
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index] ?? "";
    if (!/^\d+$/.test(segment) || !readsOnlyAsPhone(segment)) continue;
    const parent = JSON.stringify(segments.slice(0, index).join("/") + "/").slice(1, -1);
    const prefix = `${parent}${segment}`;
    gated = gated.replace(new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.+-])`, "g"), () => `${parent}_`);
  }
  return gated;
}

/** Whether `request` holds something that reads as a secret: it is then refused at the door. */
export function holdsSecret(request: AssistantRequest): boolean {
  // The registry id is keryx's own UUID, not the session's text: its digit runs must not read as a phone number.
  const { registryId: _registryId, ...judged } = request;
  const gated = gateText(JSON.stringify(judged), request.project);
  return redactSensitiveText(gated) !== gated;
}

/** Put a request in the inbox. The row is `pending` until something resolves it. */
export function submitRequest(request: AssistantRequest, dir?: string): SubmitResult {
  if (!isRequestId(request.id)) return { ok: false, reason: "invalid-id" };
  if (requestProblems(request).length > 0) return { ok: false, reason: "invalid-request" };
  let text: string;
  try {
    text = JSON.stringify(request);
  } catch {
    return { ok: false, reason: "invalid-request" };
  }
  if (Buffer.byteLength(text, "utf8") > REQUEST_MAX_BYTES) return { ok: false, reason: "invalid-request" };
  if (holdsSecret(request)) return { ok: false, reason: "secret-in-request" };
  try {
    return writeRequest(request, dir) ? { ok: true } : { ok: false, reason: "duplicate" };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}

export interface RecoveredRows {
  /** Rows with no resolution file, oldest first. */
  rows: AssistantRequest[];
  /** Ids whose request file could not be read. They are reported, never answered. */
  malformed: string[];
}

/**
 * Re-read every pending row from disk. This is the restart path (AC11): the process keeps no row in
 * memory, so what it shows after a restart is exactly what is on disk.
 */
export function recoverPending(dir?: string): RecoveredRows {
  const rows: AssistantRequest[] = [];
  const malformed: string[] = [];
  for (const id of listRequestIds(dir)) {
    if (resolutionExists(id, dir)) continue;
    const read = readRequest(id, dir);
    if (read.ok) {
      rows.push(read.request);
    } else if (read.reason === "malformed") {
      malformed.push(id);
    }
  }
  rows.sort((a, b) => a.raisedAt.localeCompare(b.raisedAt) || a.id.localeCompare(b.id));
  return { rows, malformed };
}

/** The pending rows. Same read as `recoverPending`, for callers that do not care about malformed files. */
export function listPending(dir?: string): AssistantRequest[] {
  return recoverPending(dir).rows;
}

/** Pending rows per session id, from the assistant's own rows. A session that never opted in has none. */
export function pendingCountsBySession(dir?: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of listPending(dir)) {
    counts.set(row.sessionId, (counts.get(row.sessionId) ?? 0) + 1);
  }
  return counts;
}

export type ResolveResult =
  | { ok: true; applied: true }
  | { ok: false; reason: "invalid-id" | "invalid-resolution" | "not-found" | "malformed" | "already-resolved" | "write-failed" };

/** Close a row exactly once. The first resolution wins; every later call reports `already-resolved`. */
export function resolveRequest(id: string, resolution: AssistantResolution, dir?: string, now: () => Date = () => new Date()): ResolveResult {
  if (!isRequestId(id)) return { ok: false, reason: "invalid-id" };
  if (resolutionProblems(resolution).length > 0) return { ok: false, reason: "invalid-resolution" };
  const request = readRequest(id, dir);
  if (!request.ok) {
    return { ok: false, reason: request.reason === "malformed" ? "malformed" : "not-found" };
  }
  if (resolutionExists(id, dir)) return { ok: false, reason: "already-resolved" };
  const stored: AssistantResolution = { ...resolution, at: resolution.at ?? now().toISOString() };
  try {
    return writeResolution(id, stored, dir) ? { ok: true, applied: true } : { ok: false, reason: "already-resolved" };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}

/** The state of one row, derived from the files. */
export function requestStatus(id: string, dir?: string): { ok: true; status: RequestStatus; resolution?: AssistantResolution } | { ok: false; reason: "invalid-id" | "not-found" | "malformed" } {
  const request = readRequest(id, dir);
  if (!request.ok) return { ok: false, reason: request.reason };
  const resolution = readResolution(id, dir);
  return resolution.state === "absent"
    ? { ok: true, status: "pending" }
    : { ok: true, status: resolution.resolution.status, resolution: resolution.resolution };
}

export interface AwaitOptions {
  /** How long the session waits before it falls back to its human legs. */
  deadlineMs: number;
  /** How often the directory is polled. */
  pollMs: number;
  dir?: string;
  /** An aborted wait returns `deadline`: the session goes to its human legs, as if the assistant were absent. */
  signal?: AbortSignal;
}

export type AwaitOutcome = { kind: "resolved"; resolution: AssistantResolution } | { kind: "deadline" };

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/**
 * The session side of the channel. Returns the resolution once a file exists, or `deadline` when
 * none appears in time. Never writes, so a session that gives up leaves the row `pending` for the
 * operator rather than recording an allow or a deny it did not receive.
 */
export async function awaitResolution(id: string, options: AwaitOptions): Promise<AwaitOutcome> {
  if (!isRequestId(id) || !readRequest(id, options.dir).ok) return { kind: "deadline" };
  const endsAt = Date.now() + Math.max(0, options.deadlineMs);
  for (;;) {
    const state = readResolution(id, options.dir);
    if (state.state === "resolved") return { kind: "resolved", resolution: state.resolution };
    const remaining = endsAt - Date.now();
    if (remaining <= 0 || options.signal?.aborted === true) return { kind: "deadline" };
    await sleep(Math.min(Math.max(1, options.pollMs), remaining), options.signal);
  }
}
