// The pure part of a session upload: what one request may carry, which limits
// a session breaks, and which single request comes next
// (docs/requirements/hub-session-sync/protocol.md, "Append, replace, context",
// "Chunked uploads", "Limits"). No I/O and no clock: `uploader.ts` performs the
// requests this module names and maps the answers to outcomes.
//
// `nextStep` looks at the acknowledged counters only, so a first upload, a
// chunk after a receipt, a resumed upload and a recovery from a stale
// expectation are planned by the same function.

import { randomUUID } from "node:crypto";
import type {
  AppendRequest,
  ContextRequest,
  CreateSyncedSessionRequest,
  ReplaceRequest,
  SessionLine,
  SessionSyncLimits,
  SyncContextUpload,
  SyncedSessionMeta,
  SyncLimitDetail,
  SyncLimitKind,
} from "../../hub/session-sync/contract";
import { decideArchiveUpload, prefixDigestAt } from "./canonical";
import type { CheckoutGitState } from "./git-state";
import type { SessionUpload } from "./upload-serializer";

/** Bytes kept free in a request for counters that grow by a digit between the plan and the send. */
const REQUEST_MARGIN_BYTES = 256;
const DIGEST_PLACEHOLDER = "0".repeat(64);

/** The protocol's bounds for metadata strings (protocol.md, "Request bodies"). History lines are never clipped. */
const BOUNDS = {
  title: 2000, provider: 200, model: 200, time: 64, parentSessionId: 200,
  machineLabel: 500, projectPath: 4096, remote: 2000, branch: 500, head: 200,
} as const;

// ── What a plan is made from ────────────────────────────────────────────────

/** What the Hub last confirmed, as this call knows it. */
export interface Acknowledged {
  hubSessionId: string;
  generation: number;
  seq: number;
  prefixDigest: string;
  contextVersion: number;
  /** Unknown for a state file written without it; then the context is sent. */
  contextDigest: string | undefined;
  /** Unknown until the Hub said so in this call: the state file does not record it. */
  uploadComplete: boolean | undefined;
}

/** The serialized session with everything a request is built from, computed once. */
export interface UploadMaterial {
  upload: SessionUpload;
  meta: SyncedSessionMeta;
  limits: SessionSyncLimits;
  /** UTF-8 size of each line as it is sent. */
  archiveBytes: number[];
  contextBytes: number[];
}

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** `text` cut to `max` UTF-16 units, never between the two halves of a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** A count the Hub accepts: a non-negative safe integer. The summary's counts may be fractions. */
function toCount(value: number): number {
  return Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value))) : 0;
}

/** Session metadata in the contract's shape; strings clipped to the protocol's bounds. */
export function metaOf(upload: SessionUpload, git: CheckoutGitState | undefined, nowIso: string): SyncedSessionMeta {
  const { summary } = upload;
  return {
    title: clip(summary.title, BOUNDS.title),
    provider: clip(summary.provider ?? "", BOUNDS.provider),
    model: clip(summary.model ?? "", BOUNDS.model),
    createdAt: clip(summary.createdAt ?? nowIso, BOUNDS.time),
    updatedAt: clip(summary.updatedAt ?? nowIso, BOUNDS.time),
    messageCounts: { context: toCount(summary.messageCount), archive: toCount(summary.archiveMessageCount) },
    compactionCount: toCount(summary.compactCount),
    ...(summary.parentSessionId !== undefined ? { parentSessionId: clip(summary.parentSessionId, BOUNDS.parentSessionId) } : {}),
    git: {
      remote: clip(git?.remote ?? "", BOUNDS.remote),
      branch: clip(git?.branch ?? "", BOUNDS.branch),
      head: clip(git?.head ?? "", BOUNDS.head),
      dirty: git?.dirty ?? false,
    },
  };
}

export function materialOf(upload: SessionUpload, limits: SessionSyncLimits, git: CheckoutGitState | undefined, nowIso: string): UploadMaterial {
  return {
    upload,
    meta: metaOf(upload, git, nowIso),
    limits,
    archiveBytes: upload.archive.lines.map(bytesOf),
    contextBytes: upload.context.lines.map(bytesOf),
  };
}

/** The create request: metadata and the origin, no history line. */
export function createRequestOf(material: UploadMaterial, installationId: string, machineLabel: string): CreateSyncedSessionRequest {
  // No `visibility`: the Hub's default, `private`, applies.
  return {
    installationId,
    localSessionId: material.upload.localSessionId,
    machineLabel: clip(machineLabel, BOUNDS.machineLabel),
    projectPath: clip(material.upload.projectPath, BOUNDS.projectPath),
    meta: material.meta,
  };
}


// ── Limit messages ──────────────────────────────────────────────────────────

const LIMIT_NAMES: Record<SyncLimitKind, string> = {
  "request-bytes": "request size limit (request-bytes), in bytes",
  "line-bytes": "line size limit (line-bytes), in bytes",
  "archive-lines": "archive length limit (archive-lines), in lines",
  "owner-bytes": "storage budget of one person (owner-bytes), in bytes",
};

export function limitMessage(subject: string, limit: SyncLimitDetail): string {
  return (
    `Session sync stopped for this session: ${subject} is over the Hub's ${LIMIT_NAMES[limit.kind]}: ` +
    `the maximum is ${limit.max}, the actual value is ${limit.actual}. Nothing was shortened and nothing of the refused upload was sent.`
  );
}

// ── Request sizes ───────────────────────────────────────────────────────────

/** Bytes of lines a request built on `envelope` (its `lines` empty) can still carry. */
function lineBudget(envelope: unknown, limits: SessionSyncLimits): number {
  return limits.maxRequestBytes - bytesOf(envelope) - REQUEST_MARGIN_BYTES;
}

/** How many lines from `from` fit into `budget` bytes, a comma between each two. */
export function fitCount(sizes: readonly number[], from: number, budget: number): number {
  let used = 0;
  let count = 0;
  for (const size of sizes.slice(from)) {
    const cost = size + (count === 0 ? 0 : 1);
    if (used + cost > budget) break;
    used += cost;
    count += 1;
  }
  return count;
}

function contextUploadOf(material: UploadMaterial, ack: Acknowledged): SyncContextUpload {
  const { context } = material.upload;
  return { contextVersion: ack.contextVersion + 1, lines: context.lines as SessionLine[], digest: context.digest };
}

const contextChanged = (material: UploadMaterial, ack: Acknowledged): boolean => material.upload.context.digest !== ack.contextDigest;

/** An append with no lines yet, as a chunk that more chunks follow. */
function partialAppendEnvelope(ack: Acknowledged, installationId: string): AppendRequest {
  return {
    operationId: randomUUID(),
    installationId,
    expectedGeneration: ack.generation,
    expectedNextSeq: ack.seq,
    expectedPrefixDigest: ack.prefixDigest,
    lines: [],
    resultPrefixDigest: DIGEST_PLACEHOLDER,
    more: true,
  };
}

/** A replace with no lines yet; it always carries the context and the metadata. */
function replaceEnvelope(material: UploadMaterial, ack: Acknowledged, installationId: string): ReplaceRequest {
  return {
    operationId: randomUUID(),
    installationId,
    expectedGeneration: ack.generation,
    lines: [],
    resultPrefixDigest: DIGEST_PLACEHOLDER,
    context: contextUploadOf(material, ack),
    meta: material.meta,
    more: true,
  };
}

/** The lines `[from, from + count)` and the prefix digest after them, put into a request. */
function withLines<T extends { lines: SessionLine[]; resultPrefixDigest?: string }>(body: T, material: UploadMaterial, from: number, count: number): T {
  const { archive } = material.upload;
  return {
    ...body,
    lines: archive.lines.slice(from, from + count) as SessionLine[],
    resultPrefixDigest: prefixDigestAt(archive.canonical, from + count),
  };
}

// ── Limits, checked before any line is sent ─────────────────────────────────

function firstOver(sizes: readonly number[], max: number): { index: number; size: number } | undefined {
  const index = sizes.findIndex((size) => size > max);
  // Proven by `findIndex`: a non-negative index is in range.
  return index < 0 ? undefined : { index, size: sizes[index]! };
}

/**
 * The first limit this session's upload would break, as a message, or `undefined`.
 * Every archive and context line is measured, whatever this call would send:
 * a recovery from a stale expectation may turn an append into a replace.
 */
export function localLimitViolation(material: UploadMaterial, ack: Acknowledged, installationId: string): string | undefined {
  const { limits, archiveBytes, contextBytes } = material;
  if (archiveBytes.length > limits.maxArchiveLines) {
    return limitMessage("the archive", { kind: "archive-lines", max: limits.maxArchiveLines, actual: archiveBytes.length });
  }
  const archiveLine = firstOver(archiveBytes, limits.maxLineBytes);
  if (archiveLine !== undefined) {
    return limitMessage(`archive line ${archiveLine.index}`, { kind: "line-bytes", max: limits.maxLineBytes, actual: archiveLine.size });
  }
  const contextLine = firstOver(contextBytes, limits.maxLineBytes);
  if (contextLine !== undefined) {
    return limitMessage(`context line ${contextLine.index}`, { kind: "line-bytes", max: limits.maxLineBytes, actual: contextLine.size });
  }
  return requestSizeViolation(material, ack, installationId);
}

/** A line that fits no request, or a context that fits none together with the metadata. */
function requestSizeViolation(material: UploadMaterial, ack: Acknowledged, installationId: string): string | undefined {
  const { limits, archiveBytes } = material;
  const chunkOverhead = limits.maxRequestBytes - lineBudget(partialAppendEnvelope(ack, installationId), limits);
  const line = firstOver(archiveBytes, limits.maxRequestBytes - chunkOverhead);
  if (line !== undefined) {
    return limitMessage(`a request carrying archive line ${line.index} alone`, { kind: "request-bytes", max: limits.maxRequestBytes, actual: line.size + chunkOverhead });
  }
  const replace = replaceEnvelope(material, ack, installationId);
  if (lineBudget(replace, limits) < 0) {
    return limitMessage("a request carrying the context window and the metadata", {
      kind: "request-bytes", max: limits.maxRequestBytes, actual: bytesOf(replace) + REQUEST_MARGIN_BYTES,
    });
  }
  return undefined;
}

// ── The next request ────────────────────────────────────────────────────────

export type SendStep =
  | { kind: "append"; body: AppendRequest }
  | { kind: "replace"; body: ReplaceRequest }
  | { kind: "context"; body: ContextRequest };

export type Step = SendStep | { kind: "refresh" } | { kind: "done" };

/**
 * The append that follows the acknowledged prefix. When every remaining line
 * fits beside the changed context and the metadata, it is the closing request
 * and carries them; otherwise a chunk of lines with `more: true`. With no line
 * left it is the empty closing append that completes an interrupted upload.
 */
function appendStep(material: UploadMaterial, ack: Acknowledged, installationId: string): SendStep {
  const { more: _more, ...base } = partialAppendEnvelope(ack, installationId);
  const closing: AppendRequest = {
    ...base,
    ...(contextChanged(material, ack) ? { context: contextUploadOf(material, ack) } : {}),
    meta: material.meta,
  };
  const remaining = material.archiveBytes.length - ack.seq;
  if (fitCount(material.archiveBytes, ack.seq, lineBudget(closing, material.limits)) === remaining) {
    return { kind: "append", body: withLines(closing, material, ack.seq, remaining) };
  }
  const partial: AppendRequest = { ...base, more: true };
  const count = fitCount(material.archiveBytes, ack.seq, lineBudget(partial, material.limits));
  return { kind: "append", body: withLines(partial, material, ack.seq, count) };
}

/** A replace opening the next generation with as many lines as fit beside the context and the metadata. */
function replaceStep(material: UploadMaterial, ack: Acknowledged, installationId: string): SendStep {
  const envelope = replaceEnvelope(material, ack, installationId);
  const total = material.archiveBytes.length;
  const count = fitCount(material.archiveBytes, 0, lineBudget(envelope, material.limits));
  const { more: _more, ...closing } = envelope;
  return { kind: "replace", body: withLines(count === total ? closing : envelope, material, 0, count) };
}

/** With the archive equal on both sides: what is still missing, if anything. */
function settledArchiveStep(material: UploadMaterial, ack: Acknowledged, installationId: string): Step {
  // The Hub holds every line but was told more would follow: the closing append says none does.
  if (ack.uploadComplete === false) return appendStep(material, ack, installationId);
  if (contextChanged(material, ack)) {
    return {
      kind: "context",
      body: { operationId: randomUUID(), installationId, expectedGeneration: ack.generation, context: contextUploadOf(material, ack) },
    };
  }
  // The state file does not say whether the last upload was completed; the Hub does.
  return ack.uploadComplete === undefined ? { kind: "refresh" } : { kind: "done" };
}

/** The one request that brings the Hub closer to the local history, from the acknowledged counters alone. */
export function nextStep(material: UploadMaterial, ack: Acknowledged, installationId: string): Step {
  const decision = decideArchiveUpload(material.upload.archive.canonical, { seq: ack.seq, prefixDigest: ack.prefixDigest });
  if (decision.mode === "replace") return replaceStep(material, ack, installationId);
  if (decision.mode === "append") return appendStep(material, ack, installationId);
  return settledArchiveStep(material, ack, installationId);
}
