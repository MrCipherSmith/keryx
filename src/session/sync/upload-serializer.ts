// What may leave the machine for one session
// (docs/requirements/hub-session-sync/specification.md, section 5.1).
//
// Reads a session directory and returns its history and summary in upload
// form. No network, no git process (the git state is passed in), no writes.
//
// Three rules shape the output:
//
// - ALLOWLIST. An uploaded line is built from the known transcript fields, one
//   by one. A field a later version adds to the transcript stays on the
//   machine until it is added here on purpose. `reasoning` (visible text and
//   provider replay data) and `spillPath` are never copied.
// - PATHS BEFORE REDACTION. Tool-result text names the spill file, a collapsed
//   record names tool-output files, and every such path contains the session
//   directory, which contains the project key. Those path tokens are replaced
//   first; the redaction pass runs on what is left. The other order would let
//   the scrubber read a file name made of a timestamp and a hash as a card
//   number and leave half a path behind.
// - REDACTED TO A FIXED POINT. The store redacts before it writes, but a file
//   written by an older version or edited by hand may not be. The redaction
//   pass is not idempotent on every input (a mask can expose a word boundary
//   the first pass did not see), so it is repeated until the text stops
//   changing. Redacting an uploaded text again therefore changes nothing.
//
// The digests are computed over this uploaded form (see `canonical.ts`).

import { realpathSync } from "node:fs";
import path from "node:path";
import { readConfigFile, readTranscriptFile } from "../../lib/config-dir";
import { redactSensitiveText } from "../../security/redact";
import { readPendingHistory } from "../preservation";
import { canonicalLine, prefixDigest } from "./canonical";
import type { CheckoutGitState } from "./git-state";

export const SESSION_UPLOAD_SCHEMA_VERSION = 1 as const;

/** Replaces a path inside the session directory. */
export const SESSION_FILE_WITHHELD_MARKER = "[session file withheld]";
/** Replaces a literal project key left in text after the paths are gone. */
export const PROJECT_KEY_WITHHELD_MARKER = "[project key withheld]";

/** Passes after which redaction stops even if the text is still changing; observed inputs settle in two. */
const MAX_REDACTION_PASSES = 4;
/**
 * A project key shorter than this is not scrubbed as a literal. A real key is
 * an encoded absolute path; a damaged summary holding a one-letter key must
 * not blank that letter out of the whole conversation.
 */
const MIN_PROJECT_KEY_LENGTH = 4;

/** One tool call of an uploaded assistant line. */
export type UploadToolCall = {
  id: string;
  name: string;
  arguments: string;
};

/**
 * One uploaded history line. A `type`, not an `interface`, so it is assignable
 * to the record `canonicalLine` takes.
 */
export type UploadLine = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  ts?: string;
  kind?: "message" | "compaction";
  source?: "telegram";
  provenance?: "trusted" | "project" | "model" | "tool" | "harness";
  injected?: true;
  toolCalls?: UploadToolCall[];
  toolCallId?: string;
  isError?: true;
  collapsed?: true;
  trailStep?: number;
  packed?: true;
  slateFrame?: true;
  terminalContinuation?: true;
  /** The line had a spilled-output file; the file and its path stay on the machine. */
  outputWithheld?: true;
};

/** The summary fields section 5.1 allows. */
export type UploadSummary = {
  title: string;
  createdAt?: string;
  updatedAt?: string;
  provider?: string;
  model?: string;
  messageCount: number;
  archiveMessageCount: number;
  compactCount: number;
  parentSessionId?: string;
};

export interface SessionUpload {
  schemaVersion: typeof SESSION_UPLOAD_SCHEMA_VERSION;
  /** The local session identifier (the summary's `id`). */
  localSessionId: string;
  /** The original absolute project path, a display string only. */
  projectPath: string;
  summary: UploadSummary;
  /** Exactly what the caller passed; its `remote` is already normalized. */
  git?: CheckoutGitState;
  archive: {
    lines: UploadLine[];
    /** `canonicalLine` of each uploaded line, in order. */
    canonical: string[];
    prefixDigest: string;
  };
  context: {
    lines: UploadLine[];
    /** Prefix digest of the whole context window. */
    digest: string;
  };
  /** Lines of either file the store's loader would also skip: not JSON, or without a known role and text. */
  skippedLines: number;
}

/**
 * A session file that exists but could not be used, so the session's history
 * is unknown rather than empty. Thrown instead of returning an upload with no
 * lines: an empty history would be sent as a true statement about a session
 * this process could not read.
 */
export class SessionUploadUnreadableError extends Error {
  constructor(
    readonly file: string,
    readonly reason: string,
    options?: { cause?: unknown },
  ) {
    super(`session file ${file} cannot be serialized for upload (${reason})`, options);
    this.name = "SessionUploadUnreadableError";
  }
}

interface SessionFileTexts {
  summaryFile: string;
  summary: string;
  context: string;
  archive: string;
}

/**
 * The texts of the session's files as the store itself would read them: a
 * history checkpoint, when the directory has one, supersedes the files beside
 * it; otherwise the files, through the bounded readers.
 */
function readSessionFileTexts(sessionDir: string): SessionFileTexts {
  const summaryFile = path.join(sessionDir, "summary.json");
  let pending: ReturnType<typeof readPendingHistory>;
  try {
    pending = readPendingHistory(sessionDir);
  } catch (cause) {
    throw new SessionUploadUnreadableError(path.join(sessionDir, "preservation"), "history checkpoint unreadable", { cause });
  }
  if (pending !== undefined) {
    const { files } = pending;
    return {
      summaryFile,
      // `readPendingHistory` throws unless the checkpoint holds all three; `?? ""` only satisfies the type.
      summary: files["summary.json"] ?? "",
      context: files["context.jsonl"] ?? "",
      archive: files["archive.jsonl"] ?? "",
    };
  }
  const summary = readConfigFile(summaryFile);
  if (!summary.ok) {
    throw new SessionUploadUnreadableError(summaryFile, summary.reason);
  }
  return {
    summaryFile,
    summary: summary.text,
    // A session written before the context/archive split has only `transcript.jsonl`.
    context: readTranscriptText(path.join(sessionDir, "context.jsonl")) ?? readTranscriptText(path.join(sessionDir, "transcript.jsonl")) ?? "",
    archive: readTranscriptText(path.join(sessionDir, "archive.jsonl")) ?? "",
  };
}

/** The transcript's text, `undefined` when there is no such file; throws when it is there and unreadable. */
function readTranscriptText(file: string): string | undefined {
  const read = readTranscriptFile(file);
  if (read.ok) {
    return read.text;
  }
  if (read.reason === "absent") {
    return undefined;
  }
  throw new SessionUploadUnreadableError(file, read.reason);
}

interface ParsedSummary {
  id: string;
  projectPath: string;
  projectKey: string;
  fields: Record<string, unknown>;
}

function parseSummary(text: string, file: string): ParsedSummary {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new SessionUploadUnreadableError(file, "not valid JSON", { cause });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SessionUploadUnreadableError(file, "not a JSON object");
  }
  const fields = value as Record<string, unknown>;
  const { id, projectPath, projectKey } = fields;
  if (typeof id !== "string" || id.length === 0 || typeof projectPath !== "string") {
    throw new SessionUploadUnreadableError(file, "no session id or project path");
  }
  return { id, projectPath, projectKey: typeof projectKey === "string" ? projectKey : "", fields };
}

const optionalString = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);
const countOr = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

/** The allowed summary fields, with the same defaults the store applies when it reads a summary. */
function toUploadSummary(fields: Record<string, unknown>, scrub: (text: string) => string): UploadSummary {
  const createdAt = optionalString(fields.createdAt);
  const updatedAt = optionalString(fields.updatedAt);
  const provider = optionalString(fields.provider);
  const model = optionalString(fields.model);
  const parentSessionId = optionalString(fields.parentSessionId);
  const messageCount = countOr(fields.messageCount, 0);
  return {
    title: scrub(optionalString(fields.title) ?? "Untitled"),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    messageCount,
    archiveMessageCount: countOr(fields.archiveMessageCount, messageCount),
    compactCount: countOr(fields.compactCount, 0),
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The spellings of the session directory that text may hold: as given, resolved through links, and inside JSON text. */
function sessionDirSpellings(sessionDir: string): string[] {
  const resolved = path.resolve(sessionDir);
  const spellings = new Set<string>([resolved]);
  try {
    spellings.add(realpathSync(resolved));
  } catch {
    // The directory was readable a moment ago; without a real path the given spelling is the one to scrub.
  }
  for (const spelling of [...spellings]) {
    // Tool-call arguments are JSON text: a backslash in a path is doubled there.
    spellings.add(JSON.stringify(spelling).slice(1, -1));
  }
  return [...spellings].sort((a, b) => b.length - a.length);
}

/**
 * Builds the text scrubber for one session: session-directory paths, then the
 * literal project key, then redaction to a fixed point.
 *
 * A path token starts at a spelling of the session directory and runs to the
 * next whitespace, quote, backtick or closing bracket. A backslash ends it
 * only before a quote, so a Windows path is taken whole while the `\"` that
 * closes a string inside JSON text is left in place.
 *
 * A redaction mask inside the token is part of it. The store redacts a line
 * before writing it, and that pass reads the timestamp and hash of a spill
 * file name as a number to mask, so a stored path looks like
 * `<sessionDir>/tool-output/[REDACTED:phone]0a1b2c3d-call.txt`. Ending the
 * token at the mask's bracket would leave the rest of the file name behind.
 */
function createUploadTextScrubber(sessionDir: string, projectKey: string): (text: string) => string {
  const prefix = sessionDirSpellings(sessionDir).map(escapeRegExp).join("|");
  const pathToken = new RegExp(`(?:${prefix})(?:\\[REDACTED:[a-z-]+\\]|\\\\(?!["'\`])|[^\\s"'\`\\])}>\\\\])*`, "g");
  const scrubKey = projectKey.length >= MIN_PROJECT_KEY_LENGTH;
  return (text) => {
    let scrubbed = text.replace(pathToken, SESSION_FILE_WITHHELD_MARKER);
    if (scrubKey) {
      scrubbed = scrubbed.split(projectKey).join(PROJECT_KEY_WITHHELD_MARKER);
    }
    return redactToFixedPoint(scrubbed);
  };
}

function redactToFixedPoint(text: string): string {
  let current = text;
  for (let pass = 0; pass < MAX_REDACTION_PASSES; pass += 1) {
    const next = redactSensitiveText(current);
    if (next === current) {
      return current;
    }
    current = next;
  }
  return current;
}

function toUploadToolCalls(value: unknown, scrub: (text: string) => string): UploadToolCall[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const calls: UploadToolCall[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") {
      continue;
    }
    const { id, name, arguments: args } = entry as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || typeof name !== "string" || name.length === 0) {
      continue;
    }
    calls.push({ id, name, arguments: typeof args === "string" ? scrub(args) : "" });
  }
  return calls.length > 0 ? calls : undefined;
}

const ROLES: ReadonlySet<unknown> = new Set(["system", "user", "assistant", "tool"]);
const PROVENANCES: ReadonlySet<unknown> = new Set(["trusted", "project", "model", "tool", "harness"]);

/**
 * The upload form of one parsed transcript line, or `undefined` for a line the
 * store's loader skips (no known role, or no text). Every field is copied by
 * name and checked; nothing is spread from the stored line.
 */
function toUploadLine(stored: Record<string, unknown>, scrub: (text: string) => string): UploadLine | undefined {
  const { role, content } = stored;
  if (!ROLES.has(role) || typeof content !== "string") {
    return undefined;
  }
  const toolCalls = toUploadToolCalls(stored.toolCalls, scrub);
  const { trailStep } = stored;
  return {
    role: role as UploadLine["role"],
    content: scrub(content),
    ...(typeof stored.ts === "string" && stored.ts.length > 0 ? { ts: stored.ts } : {}),
    ...(stored.kind === "message" || stored.kind === "compaction" ? { kind: stored.kind } : {}),
    ...(stored.source === "telegram" ? { source: stored.source } : {}),
    ...(PROVENANCES.has(stored.provenance) ? { provenance: stored.provenance as NonNullable<UploadLine["provenance"]> } : {}),
    ...(stored.injected === true ? { injected: true as const } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(typeof stored.toolCallId === "string" && stored.toolCallId.length > 0 ? { toolCallId: stored.toolCallId } : {}),
    ...(stored.isError === true ? { isError: true as const } : {}),
    ...(stored.collapsed === true ? { collapsed: true as const } : {}),
    ...(typeof trailStep === "number" && Number.isInteger(trailStep) && trailStep > 0 ? { trailStep } : {}),
    ...(stored.packed === true ? { packed: true as const } : {}),
    ...(stored.slateFrame === true ? { slateFrame: true as const } : {}),
    ...(stored.terminalContinuation === true ? { terminalContinuation: true as const } : {}),
    ...(typeof stored.spillPath === "string" && stored.spillPath.length > 0 ? { outputWithheld: true as const } : {}),
  };
}

function toUploadLines(text: string, scrub: (text: string) => string): { lines: UploadLine[]; skipped: number } {
  const lines: UploadLine[] = [];
  let skipped = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim().length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      skipped += 1; // a corrupt line: skipped as the store's loader skips it, and counted so the caller can say so
      continue;
    }
    const line =
      parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? toUploadLine(parsed as Record<string, unknown>, scrub)
        : undefined;
    if (line === undefined) {
      skipped += 1;
      continue;
    }
    lines.push(line);
  }
  return { lines, skipped };
}

/**
 * The upload form of the session in `sessionDir`.
 *
 * Deterministic: the same directory gives a deep-equal result, and a rewrite
 * of the files that only restamps `ts` gives the same `archive.canonical`,
 * `archive.prefixDigest` and `context.digest`.
 *
 * Throws `SessionUploadUnreadableError` when the summary is missing, unreadable
 * or not a session summary, when a transcript is present but unreadable, or
 * when a history checkpoint is damaged.
 */
export function serializeSessionForUpload(sessionDir: string, options?: { git?: CheckoutGitState }): SessionUpload {
  const texts = readSessionFileTexts(sessionDir);
  const summary = parseSummary(texts.summary, texts.summaryFile);
  const scrub = createUploadTextScrubber(sessionDir, summary.projectKey);
  const archive = toUploadLines(texts.archive, scrub);
  const context = toUploadLines(texts.context, scrub);
  const canonical = archive.lines.map(canonicalLine);
  return {
    schemaVersion: SESSION_UPLOAD_SCHEMA_VERSION,
    localSessionId: summary.id,
    projectPath: summary.projectPath,
    summary: toUploadSummary(summary.fields, scrub),
    ...(options?.git !== undefined ? { git: options.git } : {}),
    archive: { lines: archive.lines, canonical, prefixDigest: prefixDigest(canonical) },
    context: { lines: context.lines, digest: prefixDigest(context.lines.map(canonicalLine)) },
    skippedLines: archive.skipped + context.skipped,
  };
}
