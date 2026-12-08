// Canonical line form and rolling prefix digest for session sync.
//
// The session store rewrites its files whole on every checkpoint and stamps
// each line that has no timestamp of its own with the flush time, so the bytes
// of an unchanged message differ between two writes (`serializeJsonl` in
// `../store.ts`). Comparing local history with what a server acknowledged
// therefore needs a form of the line that ignores the write timestamp and the
// key order, and a digest of the archive prefix that an append can be checked
// against. Pure: no I/O.
//
// The definition is the Hub's (`docs/requirements/hub-session-sync/protocol.md`,
// section "Digests", implemented in `src/hub/session-sync/contract.ts`): the same
// canonical text, line digest, archive prefix digest and context digest for any
// line, so a digest computed here equals the one the Hub computes. This module
// does not import the Hub; `digest-vectors.fixture.json` is read by a test on
// each side to keep the two equal.
//
// The digest is computed over the UPLOADED form of a line, the output of
// `upload-serializer.ts` (allowlisted fields, withheld paths, redacted text),
// never over the on-disk bytes. Both sides of a comparison must hold that form.

import { createHash } from "node:crypto";

/** The key whose value the store restamps; removed at the top level only. */
const WRITE_TIMESTAMP_KEY = "ts";

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * `value` with object keys in code-unit order at every depth, properties whose
 * value is `undefined` left out; arrays keep their order. The result objects
 * have no prototype, so an own `__proto__` key stays an ordinary key.
 */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) {
      sorted[key] = sortKeysDeep(record[key]);
    }
  }
  return sorted;
}

/**
 * JSON of `line` without its top-level `ts` and with object keys sorted at
 * every depth. Two writes of one message that differ only in `ts` or in key
 * order give the same string. A nested `ts` is content and is kept.
 */
export function canonicalLine(line: Record<string, unknown>): string {
  const { [WRITE_TIMESTAMP_KEY]: _writeTimestamp, ...rest } = line;
  return JSON.stringify(sortKeysDeep(rest));
}

/** sha256 (hex) of one canonical line. */
export function lineDigest(canonical: string): string {
  return sha256Hex(canonical);
}

/** The prefix digest of an archive with no lines: sha256 of a fixed text, as the Hub seeds it. */
export const EMPTY_PREFIX_DIGEST: string = sha256Hex("keryx-synced-session-archive-v1");

/** The digest of a context with no lines: sha256 of a fixed text, apart from the archive's seed. */
export const EMPTY_CONTEXT_DIGEST: string = sha256Hex("keryx-synced-session-context-v1");

/**
 * The prefix digest after one more line:
 * `sha256(prefix + "\n" + lineDigest(canonical))`, hex. Chaining makes the
 * digest depend on the order of the lines, not only on their set.
 */
export function extendPrefixDigest(prefix: string, canonical: string): string {
  return sha256Hex(`${prefix}\n${lineDigest(canonical)}`);
}

/**
 * The prefix digest of the first `to` lines, folded forward from `digest`, the
 * prefix digest of the first `from` lines: only the lines `[from, to)` are
 * hashed. Throws a `RangeError` unless `0 <= from <= to <= lines`.
 */
export function foldPrefixDigest(digest: string, canonicalLines: readonly string[], from: number, to: number): string {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > to || to > canonicalLines.length) {
    throw new RangeError(`prefix digest of lines ${from} to ${to} requested from ${canonicalLines.length} lines`);
  }
  let folded = digest;
  for (let index = from; index < to; index += 1) {
    // Proven by the bound check above: every index below `to` is in range.
    folded = extendPrefixDigest(folded, canonicalLines[index]!);
  }
  return folded;
}

/**
 * The prefix digest of the first `count` lines. Throws a `RangeError` when
 * `count` is not an integer between 0 and the number of lines: a digest of
 * lines that are not there would compare equal to nothing real.
 */
export function prefixDigestAt(canonicalLines: readonly string[], count: number): string {
  if (!Number.isInteger(count) || count < 0 || count > canonicalLines.length) {
    throw new RangeError(`prefix digest of ${count} lines requested from ${canonicalLines.length} lines`);
  }
  return foldPrefixDigest(EMPTY_PREFIX_DIGEST, canonicalLines, 0, count);
}

/** The prefix digest of all the lines. */
export function prefixDigest(canonicalLines: readonly string[]): string {
  return prefixDigestAt(canonicalLines, canonicalLines.length);
}

/**
 * The digest of a context window: the same fold as the archive prefix digest,
 * starting from `EMPTY_CONTEXT_DIGEST`. `canonicalLines` are canonical forms.
 */
export function contextDigest(canonicalLines: readonly string[]): string {
  return canonicalLines.reduce(extendPrefixDigest, EMPTY_CONTEXT_DIGEST);
}

/** What a server confirmed: how many archive lines it holds and their prefix digest. */
export interface AcknowledgedArchive {
  /** Lines already acknowledged, which is also the zero-based index of the next line to send. */
  seq: number;
  prefixDigest: string;
}

export type ArchiveUploadDecision =
  | { mode: "none" }
  | { mode: "append"; fromSeq: number }
  | { mode: "replace" };

/**
 * What to send for an archive, given what was acknowledged.
 *
 * - nothing acknowledged: a first upload, `append` from 0 (there is no earlier
 *   generation to replace);
 * - fewer local lines than acknowledged (a rewind removed the tail): `replace`;
 * - the first `seq` local lines no longer hash to the acknowledged digest (an
 *   earlier line changed, or lines were reordered): `replace`;
 * - the prefix matches and nothing follows it: `none`;
 * - the prefix matches and lines follow it: `append` from `seq`.
 *
 * An acknowledgement whose `seq` is not a non-negative integer cannot describe
 * a prefix, so it is answered with `replace` rather than trusted.
 *
 * `canonicalLines` are canonical forms of the UPLOADED lines (see the header).
 *
 * `known` is a prefix digest of these same lines the caller computed before.
 * When it covers no more lines than were acknowledged, the comparison folds
 * forward from it and hashes only the lines after it, with the same answer.
 */
export function decideArchiveUpload(
  canonicalLines: readonly string[],
  acknowledged: AcknowledgedArchive | undefined,
  known?: AcknowledgedArchive,
): ArchiveUploadDecision {
  if (acknowledged === undefined) {
    return { mode: "append", fromSeq: 0 };
  }
  const { seq } = acknowledged;
  if (!Number.isInteger(seq) || seq < 0 || seq > canonicalLines.length) {
    return { mode: "replace" };
  }
  const usable = known !== undefined && Number.isInteger(known.seq) && known.seq >= 0 && known.seq <= seq;
  const local = usable ? foldPrefixDigest(known.prefixDigest, canonicalLines, known.seq, seq) : prefixDigestAt(canonicalLines, seq);
  if (local !== acknowledged.prefixDigest) {
    return { mode: "replace" };
  }
  return seq === canonicalLines.length ? { mode: "none" } : { mode: "append", fromSeq: seq };
}
