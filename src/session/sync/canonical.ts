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
// The digest is computed over the UPLOADED form of a line, the output of
// `upload-serializer.ts` (allowlisted fields, withheld paths, redacted text),
// never over the on-disk bytes. Both sides of a comparison must hold that form.

import { createHash } from "node:crypto";

/** The key whose value the store restamps; removed at the top level only. */
const WRITE_TIMESTAMP_KEY = "ts";

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** `value` with object keys in code-unit order at every depth; arrays keep their order. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = sortKeysDeep(record[key]);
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

/** The prefix digest of an archive with no lines. */
export const EMPTY_PREFIX_DIGEST: string = sha256Hex("");

/**
 * The prefix digest after one more line:
 * `sha256(prefix + "\n" + lineDigest(canonical))`, hex. Chaining makes the
 * digest depend on the order of the lines, not only on their set.
 */
export function extendPrefixDigest(prefix: string, canonical: string): string {
  return sha256Hex(`${prefix}\n${lineDigest(canonical)}`);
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
  let digest = EMPTY_PREFIX_DIGEST;
  for (let index = 0; index < count; index += 1) {
    // Proven by the bound check above: every index below `count` is in range.
    digest = extendPrefixDigest(digest, canonicalLines[index]!);
  }
  return digest;
}

/** The prefix digest of all the lines. */
export function prefixDigest(canonicalLines: readonly string[]): string {
  return prefixDigestAt(canonicalLines, canonicalLines.length);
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
 */
export function decideArchiveUpload(
  canonicalLines: readonly string[],
  acknowledged: AcknowledgedArchive | undefined,
): ArchiveUploadDecision {
  if (acknowledged === undefined) {
    return { mode: "append", fromSeq: 0 };
  }
  const { seq } = acknowledged;
  if (!Number.isInteger(seq) || seq < 0 || seq > canonicalLines.length) {
    return { mode: "replace" };
  }
  if (prefixDigestAt(canonicalLines, seq) !== acknowledged.prefixDigest) {
    return { mode: "replace" };
  }
  return seq === canonicalLines.length ? { mode: "none" } : { mode: "append", fromSeq: seq };
}
