// The pure part of a session upload: what one request may carry, which limits
// a session breaks, and which single request comes next
// (docs/requirements/hub-session-sync/protocol.md, "Append, replace, context",
// "Chunked uploads", "Limits"). No I/O and no clock: `uploader.ts` performs the
// requests this module names and maps the answers to outcomes.
//
// A step is planned from the acknowledged counters only, so a first upload, a
// chunk after a receipt, a resumed upload and a recovery from a stale
// expectation are planned by the same function. `StepPlanner` plans the steps
// of one upload and remembers the archive prefix digest it computed last, so
// each archive line is hashed once however many requests the upload takes.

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
  SyncedSessionRestoredFrom,
  SyncLimitDetail,
  SyncLimitKind,
} from "../../hub/session-sync/contract";
import { EMPTY_PREFIX_DIGEST, decideArchiveUpload, foldPrefixDigest, type AcknowledgedArchive } from "./canonical";
import type { CheckoutGitState } from "./git-state";
import type { SessionUpload } from "./upload-serializer";

/** Bytes kept free in every request, so that a difference of a few bytes in how the two sides count never decides. */
const REQUEST_MARGIN_BYTES = 256;
/**
 * The widest value a counter of a request can have. The check before an upload measures the room
 * of a chunk with counters this wide: the counters of a later chunk have more digits than those the
 * call started from, and a line the check let through must fit every chunk that is planned after it.
 */
const WIDEST_COUNTER = Number.MAX_SAFE_INTEGER;
const DIGEST_PLACEHOLDER = "0".repeat(64);

/** The protocol's bounds for metadata strings (protocol.md, "Request bodies"). History lines are never clipped. */
const BOUNDS = {
  title: 2000, provider: 200, model: 200, time: 64, parentSessionId: 200,
  machineLabel: 500, projectPath: 4096, remote: 2000, branch: 500, head: 200, restoredFromId: 200,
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

/**
 * The reference to the session a restored one came from, when it is one the Hub accepts:
 * an id of 1 to 200 characters and counts that are non-negative safe integers. A value
 * outside the bounds is left out, never clipped (a cut id would name another session)
 * and never refused: it must not stop the upload.
 */
function restoredFromOf(value: unknown): SyncedSessionRestoredFrom | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { hubSessionId, generation, seq } = value as Record<string, unknown>;
  const isCount = (count: unknown): count is number => typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
  if (typeof hubSessionId !== "string" || hubSessionId.length < 1 || hubSessionId.length > BOUNDS.restoredFromId) return undefined;
  return isCount(generation) && isCount(seq) ? { hubSessionId, generation, seq } : undefined;
}

/** Session metadata in the contract's shape; strings clipped to the protocol's bounds. */
export function metaOf(upload: SessionUpload, git: CheckoutGitState | undefined, nowIso: string): SyncedSessionMeta {
  const { summary } = upload;
  const restoredFrom = restoredFromOf(summary.restoredFrom);
  return {
    title: clip(summary.title, BOUNDS.title),
    provider: clip(summary.provider ?? "", BOUNDS.provider),
    model: clip(summary.model ?? "", BOUNDS.model),
    createdAt: clip(summary.createdAt ?? nowIso, BOUNDS.time),
    updatedAt: clip(summary.updatedAt ?? nowIso, BOUNDS.time),
    messageCounts: { context: toCount(summary.messageCount), archive: toCount(summary.archiveMessageCount) },
    compactionCount: toCount(summary.compactCount),
    ...(summary.parentSessionId !== undefined ? { parentSessionId: clip(summary.parentSessionId, BOUNDS.parentSessionId) } : {}),
    ...(restoredFrom !== undefined ? { restoredFrom } : {}),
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
  for (let index = Math.max(0, from); index < sizes.length; index += 1) {
    // Proven by the loop bound: the index is in range.
    const cost = sizes[index]! + (count === 0 ? 0 : 1);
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

/** A request with its lines, and the prefix digest of the local archive up to the last of them. */
interface Planned {
  step: SendStep | UnsendableStep;
  prefix: AcknowledgedArchive;
}

/**
 * The lines `[known.seq, known.seq + count)` and the prefix digest after them,
 * put into a request. `known` is the prefix digest of the lines before them, so
 * only the lines of this request are hashed.
 */
function withLines<T extends { lines: SessionLine[]; resultPrefixDigest?: string }>(
  body: T,
  material: UploadMaterial,
  known: AcknowledgedArchive,
  count: number,
): { body: T; prefix: AcknowledgedArchive } {
  const { archive } = material.upload;
  const end = known.seq + count;
  const prefixDigest = foldPrefixDigest(known.prefixDigest, archive.canonical, known.seq, end);
  return {
    body: { ...body, lines: archive.lines.slice(known.seq, end) as SessionLine[], resultPrefixDigest: prefixDigest },
    prefix: { seq: end, prefixDigest },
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

/**
 * A line that fits no request, or a context that fits none together with the metadata.
 *
 * The room of a chunk is measured with the widest counters (`WIDEST_COUNTER`), not with those of
 * `ack`: this check runs once, a chunk is planned again after every receipt, and a line that fits
 * beside `expectedNextSeq: 0` only by the digits a later `expectedNextSeq` adds would pass here and
 * then fit no chunk at all.
 */
function requestSizeViolation(material: UploadMaterial, ack: Acknowledged, installationId: string): string | undefined {
  const { limits, archiveBytes } = material;
  const widest: Acknowledged = { ...ack, generation: WIDEST_COUNTER, seq: WIDEST_COUNTER };
  const chunkOverhead = limits.maxRequestBytes - lineBudget(partialAppendEnvelope(widest, installationId), limits);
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

/**
 * The next line fits no chunk at the acknowledged counters, so no request would move them. `localLimitViolation`
 * refuses such a session before the first request; this is what the planner answers if one gets past it, in place
 * of an append with no line and `more: true` that the Hub would accept without end.
 */
export type UnsendableStep = { kind: "unsendable"; message: string };

export type Step = SendStep | UnsendableStep | { kind: "refresh" } | { kind: "done" };

/**
 * The append that follows the acknowledged prefix. When every remaining line
 * fits beside the changed context and the metadata, it is the closing request
 * and carries them; otherwise a chunk of lines with `more: true`. With no line
 * left it is the empty closing append that completes an interrupted upload. A
 * chunk always carries a line: when the next one fits none, the step is `unsendable`.
 */
function appendStep(material: UploadMaterial, ack: Acknowledged, installationId: string): Planned {
  // The caller compared the acknowledged prefix with the local lines: its digest is theirs.
  const known: AcknowledgedArchive = { seq: ack.seq, prefixDigest: ack.prefixDigest };
  const { more: _more, ...base } = partialAppendEnvelope(ack, installationId);
  const closing: AppendRequest = {
    ...base,
    ...(contextChanged(material, ack) ? { context: contextUploadOf(material, ack) } : {}),
    meta: material.meta,
  };
  const remaining = material.archiveBytes.length - ack.seq;
  if (fitCount(material.archiveBytes, ack.seq, lineBudget(closing, material.limits)) === remaining) {
    const { body, prefix } = withLines(closing, material, known, remaining);
    return { step: { kind: "append", body }, prefix };
  }
  const partial: AppendRequest = { ...base, more: true };
  const budget = lineBudget(partial, material.limits);
  const count = fitCount(material.archiveBytes, ack.seq, budget);
  if (count === 0) {
    const { maxRequestBytes } = material.limits;
    // Proven by the comparison with `remaining` above: a line is left, so `ack.seq` is in range.
    const actual = material.archiveBytes[ack.seq]! + (maxRequestBytes - budget);
    const message = limitMessage(`a request carrying archive line ${ack.seq} alone`, { kind: "request-bytes", max: maxRequestBytes, actual });
    return { step: { kind: "unsendable", message }, prefix: known };
  }
  const { body, prefix } = withLines(partial, material, known, count);
  return { step: { kind: "append", body }, prefix };
}

/** A replace opening the next generation with as many lines as fit beside the context and the metadata. */
function replaceStep(material: UploadMaterial, ack: Acknowledged, installationId: string): Planned {
  const envelope = replaceEnvelope(material, ack, installationId);
  const total = material.archiveBytes.length;
  const count = fitCount(material.archiveBytes, 0, lineBudget(envelope, material.limits));
  const { more: _more, ...closing } = envelope;
  const { body, prefix } = withLines<ReplaceRequest>(count === total ? closing : envelope, material, { seq: 0, prefixDigest: EMPTY_PREFIX_DIGEST }, count);
  return { step: { kind: "replace", body }, prefix };
}

/** With the archive equal on both sides: what is still missing, if anything. */
function settledArchiveStep(material: UploadMaterial, ack: Acknowledged, installationId: string): Step {
  // The Hub holds every line but was told more would follow: the closing append says none does.
  // With no line left it is always the closing request, never a chunk.
  if (ack.uploadComplete === false) return appendStep(material, ack, installationId).step;
  if (contextChanged(material, ack)) {
    return {
      kind: "context",
      body: { operationId: randomUUID(), installationId, expectedGeneration: ack.generation, context: contextUploadOf(material, ack) },
    };
  }
  // The state file does not say whether the last upload was completed; the Hub does.
  return ack.uploadComplete === undefined ? { kind: "refresh" } : { kind: "done" };
}

/**
 * Plans the requests of one upload of one serialized session, one at a time.
 *
 * It keeps the prefix digest of the local archive it computed last: the one it
 * compared with an acknowledgement, or the one a planned request results in. The
 * next plan folds forward from there, so a receipt that confirms the digest the
 * request carried costs no hashing, and an upload sent in many requests hashes
 * each archive line once instead of once per request. What it keeps is always a
 * digest of the LOCAL lines, never a value taken from the Hub on trust.
 */
export class StepPlanner {
  private known: AcknowledgedArchive | undefined;

  constructor(
    private readonly material: UploadMaterial,
    private readonly installationId: string,
  ) {}

  /** The one request that brings the Hub closer to the local history, from the acknowledged counters alone. */
  next(ack: Acknowledged): Step {
    const { material, installationId } = this;
    const acknowledged: AcknowledgedArchive = { seq: ack.seq, prefixDigest: ack.prefixDigest };
    const decision = decideArchiveUpload(material.upload.archive.canonical, acknowledged, this.known);
    if (decision.mode === "none") {
      this.known = acknowledged;
      return settledArchiveStep(material, ack, installationId);
    }
    const planned = decision.mode === "replace" ? replaceStep(material, ack, installationId) : appendStep(material, ack, installationId);
    this.known = planned.prefix;
    return planned.step;
  }
}

/** One step planned on its own; an upload of several requests keeps one {@link StepPlanner} instead. */
export function nextStep(material: UploadMaterial, ack: Acknowledged, installationId: string): Step {
  return new StepPlanner(material, installationId).next(ack);
}
