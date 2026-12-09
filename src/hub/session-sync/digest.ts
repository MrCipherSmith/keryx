import { createHash } from "node:crypto";
import type { SessionLine } from "./wire";

/**
 * Canonical form and digests of archive and context lines (protocol.md,
 * section Digests). Kept apart from `./wire` because of `node:crypto`: a
 * browser bundle takes `./wire` and never this module.
 */

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    // No prototype: an own `__proto__` key of a parsed line must stay a key.
    const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) sorted[key] = sortKeysDeep(source[key]);
    }
    return sorted;
  }
  return value;
};

/** JSON text with object keys sorted recursively and arrays kept in order. */
export const canonicalJson = (value: unknown): string => JSON.stringify(sortKeysDeep(value));

/** Canonical text of a line: sorted keys, array order kept, top-level `ts` left out. */
export const canonicalLine = (line: SessionLine): string => {
  const { ts: _writeTimestamp, ...rest } = line;
  return canonicalJson(rest);
};

export const lineDigest = (line: SessionLine): string => sha256Hex(canonicalLine(line));

export const EMPTY_ARCHIVE_DIGEST: string = sha256Hex("keryx-synced-session-archive-v1");

/** The fold step when the line digest is already known. */
export const extendPrefixDigestWith = (previous: string, digestOfLine: string): string => sha256Hex(`${previous}\n${digestOfLine}`);

export const extendPrefixDigest = (previous: string, line: SessionLine): string => extendPrefixDigestWith(previous, lineDigest(line));

export const EMPTY_CONTEXT_DIGEST: string = sha256Hex("keryx-synced-session-context-v1");

export const contextDigest = (lines: readonly SessionLine[]): string =>
  lines.reduce((digest, line) => extendPrefixDigest(digest, line), EMPTY_CONTEXT_DIGEST);

/** `contextDigest` over line digests that are already known. */
export const contextDigestOfLineDigests = (digests: readonly string[]): string =>
  digests.reduce(extendPrefixDigestWith, EMPTY_CONTEXT_DIGEST);

/** The text `sha256Hex` hashes; exported so a caller that canonicalised a line once can digest it without doing it again. */
export const digestOfCanonicalText = (canonical: string): string => sha256Hex(canonical);
