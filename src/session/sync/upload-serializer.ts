// What may leave the machine for one session
// (docs/requirements/hub-session-sync/specification.md, section 5.1).
//
// Reads a session directory and returns its history and summary in upload
// form. No network, no git process (the git state of the checkout is not this
// module's: `upload-plan.ts` puts it into the request metadata), no writes.
//
// Six rules shape the output:
//
// - ALLOWLIST. An uploaded line is built from the known transcript fields, one
//   by one. A field a later version adds to the transcript stays on the
//   machine until it is added here on purpose. `reasoning` (visible text and
//   provider replay data) and `spillPath` are never copied.
// - NO WORKING-MEMORY FRAMES. A line marked `slateFrame` is a harness-built
//   message made from the slate: its anchors, the model's notes, a digest of
//   the trail, and the session's control nonce around them. The slate is never
//   carried, a restored session has no slate to frame, and the nonce is a
//   control value, so such a line is not uploaded at all. It is counted in
//   `withheldLines`, apart from the lines that could not be read.
// - NO CONTROL NONCE. A control nudge is an ordinary history line that starts
//   with the marker `[keryx shell — control nudge · <nonce>]`. The line is
//   uploaded; the nonce in the marker is replaced with the placeholder the
//   host itself uses for a scrubbed nonce, so the value that tells a genuine
//   nudge of a running shell from imitated text does not reach the Hub copy.
// - IDENTIFIERS AND TIMES BY SHAPE. A tool call's id and name and a line's
//   tool call id are copied as they are only when they are opaque identifiers
//   (letters, digits and `_ . : -`) that no credential detector recognises; any
//   other value goes through the scrubber like text. The identifiers stay as
//   written because a result is matched to its call by them. A time is copied
//   only when it is an ISO time and is left out otherwise.
//
//   The summary's provider and model are identifiers too (the same letters and
//   `/ @`, starting with a letter or digit, so not an absolute path) and are
//   never read as text: the detectors for personal data take the date in a
//   model id for a phone number, and a restore would then adopt a model that
//   does not exist. A provider or model outside the shape, or one a credential
//   detector recognises, is replaced whole with a fixed placeholder. A parent
//   session that is not an identifier is left out.
// - PATHS BEFORE REDACTION. Tool-result text names the spill file, a collapsed
//   record names tool-output files, a forked session carries its source's
//   lines, and every such path runs through the sessions tree, where the
//   directory under `sessions/` is a project key: an encoded absolute path.
//   Any path token that points into a sessions tree is replaced, whichever
//   session or project it names; the redaction pass runs on what is left. The
//   other order would let the scrubber read a file name made of a timestamp
//   and a hash as a card number and leave half a path behind.
//
//   A token is found in two ways. By where it starts: a spelling of this
//   session's directory or of the sessions root above it (as given, resolved
//   through links, home-relative, inside JSON text, and each of those as the
//   redaction pass rewrites it, because the store redacts a line before
//   writing it and a key that holds a digit run is stored with a mask in it).
//   And by its shape, for a root spelled any other way (a `file:` link, another
//   data directory, a relative path): `sessions/<one segment>/<session id>`,
//   with either kind of slash, escaped or not, and with masks allowed in both
//   segments. Either way the whole token goes, from the whitespace, quote or
//   opening bracket before it to the one after it.
//
//   Known limit: a token ends at whitespace, so of a file name that holds a
//   space only the part before the space is withheld.
// - REDACTED TO A FIXED POINT. The store redacts before it writes, but a file
//   written by an older version or edited by hand may not be. The redaction
//   pass is not idempotent on every input (a mask can expose a word boundary
//   the first pass did not see), so it is repeated until the text stops
//   changing. Redacting an uploaded text again therefore changes nothing.
//
// The digests are computed over this uploaded form (see `canonical.ts`).

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { readConfigFile, readTranscriptFile } from "../../lib/config-dir";
import { detectSecrets, redactSensitiveText } from "../../security/service";
import { readPendingHistory } from "../preservation";
import { canonicalLine, contextDigest, prefixDigest } from "./canonical";

export const SESSION_UPLOAD_SCHEMA_VERSION = 1 as const;

/** Replaces a path into a sessions tree: this session's directory, another session's, or the tree itself. */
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
  terminalContinuation?: true;
  /** The line had a spilled-output file, on this machine or on the one a restored line came from; the file and its path stay on that machine. */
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
  /** Flow 534: the Hub session this one was restored from; the three fields the Hub records, nothing else of the origin record. */
  restoredFrom?: { hubSessionId: string; generation: number; seq: number };
};

export interface SessionUpload {
  schemaVersion: typeof SESSION_UPLOAD_SCHEMA_VERSION;
  /** The local session identifier (the summary's `id`). */
  localSessionId: string;
  /** The original absolute project path, a display string only. */
  projectPath: string;
  summary: UploadSummary;
  /** The archive; the context's lines when the session has no archive of its own, as the store reads it. */
  archive: {
    lines: UploadLine[];
    /** `canonicalLine` of each uploaded line, in order. */
    canonical: string[];
    /**
     * The prefix digest of all the lines. Computed when it is first read, not when the session is
     * serialized: an upload never reads it (the step planner hashes each line for the request that
     * carries it), so serializing does not hash the whole archive a second time.
     */
    readonly prefixDigest: string;
  };
  context: {
    lines: UploadLine[];
    /** Context digest of the whole context window (seeded apart from the archive). */
    digest: string;
  };
  /**
   * Lines of either file the store's loader would also skip: not JSON, or without a known role and text.
   * A diagnostic count: no upload outcome reports it yet, so such a line is left out of the Hub copy silently.
   */
  skippedLines: number;
  /** Working-memory frame and plan note lines of either file, left on the machine on purpose. A diagnostic count, as `skippedLines` is. */
  withheldLines: number;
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

/** A time as the store writes it (`Date.prototype.toISOString`), or with a numeric offset. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
/** An opaque identifier: no whitespace, no path separator, no `%` of an encoded project key. */
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,200}$/;

/** `value` when it is an ISO time; a field that holds anything else is not a time and is left out. */
const isoTimeOrUndefined = (value: unknown): string | undefined => (typeof value === "string" && ISO_TIME.test(value) ? value : undefined);

/** A provider or model name: an identifier that may also hold `/` and `@` and starts with a letter or digit. */
const MODEL_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/;
/** A drive-letter path (`C:/models/x`) has the letters of a model name and is not one. */
const DRIVE_PATH = /^[A-Za-z]:\//;
/** What stands for a provider or model the upload does not carry as written. */
export const WITHHELD_MODEL_FIELD = "[withheld]";

/** Whether a detector for credentials recognises one in `value`. The detectors for personal data are not asked. */
const holdsCredential = (value: string): boolean => detectSecrets(value).length > 0;

/**
 * An identifier as it is. A value that is not shaped like one, or that a credential detector
 * recognises (a token has the letters of an identifier), is text and goes through the scrubber.
 */
function identifierOrScrubbed(value: string, scrub: (text: string) => string): string {
  return IDENTIFIER.test(value) && !holdsCredential(value) ? value : scrub(value);
}

/** A provider or model as written when it is a name; the placeholder for any other value; `undefined` when absent. */
function modelFieldOrWithheld(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  return MODEL_IDENTIFIER.test(value) && !DRIVE_PATH.test(value) && !holdsCredential(value) ? value : WITHHELD_MODEL_FIELD;
}

/** A session id as written when it is an identifier; left out otherwise, because no other text names a session. */
function sessionIdOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && IDENTIFIER.test(value) && !holdsCredential(value) ? value : undefined;
}
const countOr = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * The part of a restored session's origin record the Hub takes: its session, generation and seq.
 * The Hub address, the origin machine and path, the git state, the mismatch record and the pending
 * note stay on this machine. A record that is not a Hub session reference reads as absent.
 */
function toUploadRestoredFrom(value: unknown): UploadSummary["restoredFrom"] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { hubSessionId, generation, seq } = value as Record<string, unknown>;
  if (typeof hubSessionId !== "string" || hubSessionId.length === 0 || !isCount(generation) || !isCount(seq)) return undefined;
  return { hubSessionId, generation, seq };
}

/** The allowed summary fields, with the same defaults the store applies when it reads a summary. */
function toUploadSummary(fields: Record<string, unknown>, scrub: (text: string) => string): UploadSummary {
  const createdAt = isoTimeOrUndefined(fields.createdAt);
  const updatedAt = isoTimeOrUndefined(fields.updatedAt);
  const provider = modelFieldOrWithheld(fields.provider);
  const model = modelFieldOrWithheld(fields.model);
  const parentSessionId = sessionIdOrUndefined(fields.parentSessionId);
  const messageCount = countOr(fields.messageCount, 0);
  const restoredFrom = toUploadRestoredFrom(fields.restoredFrom);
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
    ...(restoredFrom !== undefined ? { restoredFrom } : {}),
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The pieces of the path matchers. Each repeated group alternates between a
// mask, which starts with `[`, and a character class without `[`, and the
// classes of adjacent pieces do not overlap, so no input makes them backtrack
// more than once over the same text.

/** A redaction mask. Inside a path it is part of the path: the store masks digit runs in keys and file names. */
const MASK = String.raw`\[REDACTED:[a-z-]+\]`;
/** A path separator: either slash, single or escaped (`\/` and `\\` inside JSON text). */
const SEPARATOR = String.raw`[\\/]+`;
/**
 * A project key: what `encodeURIComponent` leaves of an absolute path, or the slug form of a long
 * one, possibly encoded again, possibly masked. The quote and the round brackets are in it
 * because the encoding keeps them.
 */
const KEY_SEGMENT = `(?:${MASK}|[A-Za-z0-9._~!*'()%-])+`;
const HEX = "[0-9a-fA-F]";
/** A session identifier: a UUID, or what is left of one after a mask replaced a digit run in it. */
const SESSION_ID_SEGMENT = `(?:${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}|(?=[0-9a-fA-F-]*\\[REDACTED:)(?:${MASK}|[0-9a-fA-F-])+)`;
/**
 * The rest of a path token: up to the next whitespace, quote, backtick or closing bracket. A
 * backslash ends it only before a quote, so a Windows path is taken whole while the `\"` that
 * closes a string inside JSON text is left in place.
 */
const TOKEN_TAIL = `(?:${MASK}|\\\\(?!["'\`])|[^\\s"'\`\\])}>\\\\])*`;
/** Where a path token starts, read backwards: whitespace, a quote, a backtick or an opening bracket. */
const TOKEN_START_BOUNDARY = /[\s"'`([{<]/;
const MASK_AT_END = new RegExp(`${MASK}$`);
const MASK_ANYWHERE = new RegExp(MASK, "g");
/** Longer than any mask; how far back a `]` is looked at to see whether it closes one. */
const MASK_LOOKBEHIND = 40;
/** Fewest characters besides masks a rewritten spelling must keep to be used as a literal to look for. */
const MIN_REDACTED_SPELLING_LENGTH = 4;

/**
 * `text` as the redaction pass rewrites it, or `undefined` when the pass leaves it alone or
 * leaves little more than masks: a literal that is only a mask would match every such mask.
 */
function redactedSpelling(text: string): string | undefined {
  const redacted = redactToFixedPoint(text);
  if (redacted === text || redacted.replace(MASK_ANYWHERE, "").length < MIN_REDACTED_SPELLING_LENGTH) {
    return undefined;
  }
  return redacted;
}

/** Adds to `spellings` the forms text may hold each of them in: inside JSON text, and as the redaction pass rewrites it. */
function withDerivedSpellings(spellings: Iterable<string>): string[] {
  const all = new Set<string>(spellings);
  for (const spelling of [...all]) {
    // Tool-call arguments are JSON text: a backslash in a path is doubled there.
    all.add(JSON.stringify(spelling).slice(1, -1));
  }
  for (const spelling of [...all]) {
    const redacted = redactedSpelling(spelling);
    if (redacted !== undefined) {
      all.add(redacted);
    }
  }
  return [...all];
}

/**
 * The literal starts of a path into this session's tree: the session directory and, when the
 * directory sits where the store puts it (`<data>/sessions/<key>/<id>`), the sessions root, so
 * that a path into any other session or project under the same root starts with one of them.
 * Longest first, so the session directory wins over the root it begins with.
 */
function sessionTreeSpellings(sessionDir: string): string[] {
  const resolved = path.resolve(sessionDir);
  const directories = new Set<string>([resolved]);
  try {
    directories.add(realpathSync(resolved));
  } catch {
    // The directory was readable a moment ago; without a real path the given spelling is the one to scrub.
  }
  const home = homedir();
  for (const directory of [...directories]) {
    const root = path.dirname(path.dirname(directory));
    if (path.basename(root) !== "sessions") {
      continue; // not the store's layout: the directory two levels up is not a sessions root
    }
    directories.add(root);
    if (home.length > 1 && root.startsWith(`${home}${path.sep}`)) {
      directories.add(`~${root.slice(home.length)}`);
    }
  }
  return withDerivedSpellings(directories).sort((a, b) => b.length - a.length);
}

/** The project key as text may hold it: as it is, encoded again (inside a `file:` link), and each as the redaction pass rewrites it. */
function projectKeySpellings(projectKey: string): string[] {
  if (projectKey.length < MIN_PROJECT_KEY_LENGTH) {
    return [];
  }
  const spellings = new Set<string>([projectKey, encodeURIComponent(projectKey)]);
  for (const spelling of [...spellings]) {
    const redacted = redactedSpelling(spelling);
    if (redacted !== undefined) {
      spellings.add(redacted);
    }
  }
  return [...spellings].sort((a, b) => b.length - a.length);
}

/**
 * The index a path token holding `index` starts at, not before `floor`. Walks back to the
 * nearest boundary; a mask is stepped over whole, so its opening bracket does not end the walk.
 */
function tokenStart(text: string, index: number, floor: number): number {
  let at = index;
  while (at > floor) {
    const previous = text[at - 1] ?? "";
    if (previous === "]") {
      const mask = MASK_AT_END.exec(text.slice(Math.max(floor, at - MASK_LOOKBEHIND), at));
      at -= mask === null ? 1 : mask[0].length;
      continue;
    }
    if (TOKEN_START_BOUNDARY.test(previous)) {
      break;
    }
    at -= 1;
  }
  return at;
}

/**
 * Builds the replacer of path tokens that point into a sessions tree (see the module comment).
 *
 * One pass over the text: a match is found by its literal start or by its shape, then widened to
 * the whole token. The widening never goes back past the end of the previous replacement, so the
 * work stays proportional to the length of the text.
 */
function createSessionPathWithholder(sessionDir: string): (text: string) => string {
  const literalStart = sessionTreeSpellings(sessionDir).map(escapeRegExp).join("|");
  // After a literal start the next segment may be a key; taking it here keeps a quote inside a key from ending the token.
  const anchor = new RegExp(`(?:${literalStart})(?:${SEPARATOR}${KEY_SEGMENT}${SEPARATOR})?|sessions${SEPARATOR}${KEY_SEGMENT}${SEPARATOR}${SESSION_ID_SEGMENT}`, "g");
  const tail = new RegExp(TOKEN_TAIL, "y");
  return (text) => {
    let result = "";
    let consumed = 0;
    anchor.lastIndex = 0;
    for (let match = anchor.exec(text); match !== null; match = anchor.exec(text)) {
      const start = tokenStart(text, match.index, consumed);
      tail.lastIndex = match.index + match[0].length;
      const rest = tail.exec(text);
      const end = match.index + match[0].length + (rest?.[0].length ?? 0);
      result += text.slice(consumed, start) + SESSION_FILE_WITHHELD_MARKER;
      consumed = end;
      anchor.lastIndex = end;
    }
    return consumed === 0 ? text : result + text.slice(consumed);
  };
}

/**
 * The marker of a control nudge with a real nonce in it. The label, the nonce's form (nine random
 * bytes as base64url: twelve characters) and the placeholder are those of `harnessEnvelopePrefix`,
 * `generateControlNonce` and `CONTROL_NONCE_PLACEHOLDER` in `src/commands/agent.ts`; they are
 * written out here because this layer does not import the command layer, as `restore-note.ts`
 * does for the same marker.
 */
const CONTROL_NUDGE_MARKER = /\[keryx shell — control nudge · [A-Za-z0-9_-]{12}\]/g;
const CONTROL_NUDGE_MARKER_WITHOUT_NONCE = "[keryx shell — control nudge · [nonce]]";

/**
 * Builds the text scrubber for one session: paths into a sessions tree, then
 * the project key in each of its spellings, then the nonce of a control-nudge
 * marker, then redaction to a fixed point. The nonce goes before the redaction
 * pass, which could mask a part of it and leave the rest.
 */
function createUploadTextScrubber(sessionDir: string, projectKey: string): (text: string) => string {
  const withholdSessionPaths = createSessionPathWithholder(sessionDir);
  const keys = projectKeySpellings(projectKey);
  return (text) => {
    let scrubbed = withholdSessionPaths(text);
    for (const key of keys) {
      scrubbed = scrubbed.split(key).join(PROJECT_KEY_WITHHELD_MARKER);
    }
    return redactToFixedPoint(scrubbed.replace(CONTROL_NUDGE_MARKER, CONTROL_NUDGE_MARKER_WITHOUT_NONCE));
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
    calls.push({ id: identifierOrScrubbed(id, scrub), name: identifierOrScrubbed(name, scrub), arguments: typeof args === "string" ? scrub(args) : "" });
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
  const ts = isoTimeOrUndefined(stored.ts);
  return {
    role: role as UploadLine["role"],
    content: scrub(content),
    ...(ts !== undefined ? { ts } : {}),
    ...(stored.kind === "message" || stored.kind === "compaction" ? { kind: stored.kind } : {}),
    ...(stored.source === "telegram" ? { source: stored.source } : {}),
    ...(PROVENANCES.has(stored.provenance) ? { provenance: stored.provenance as NonNullable<UploadLine["provenance"]> } : {}),
    ...(stored.injected === true ? { injected: true as const } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(typeof stored.toolCallId === "string" && stored.toolCallId.length > 0 ? { toolCallId: identifierOrScrubbed(stored.toolCallId, scrub) } : {}),
    ...(stored.isError === true ? { isError: true as const } : {}),
    ...(stored.collapsed === true ? { collapsed: true as const } : {}),
    ...(typeof trailStep === "number" && Number.isInteger(trailStep) && trailStep > 0 ? { trailStep } : {}),
    ...(stored.packed === true ? { packed: true as const } : {}),
    ...(stored.terminalContinuation === true ? { terminalContinuation: true as const } : {}),
    // A restored line already carries the flag and has no spill path of this machine: it stays as the Hub holds it.
    ...((typeof stored.spillPath === "string" && stored.spillPath.length > 0) || stored.outputWithheld === true ? { outputWithheld: true as const } : {}),
  };
}

function toUploadLines(text: string, scrub: (text: string) => string): { lines: UploadLine[]; skipped: number; withheld: number } {
  const lines: UploadLine[] = [];
  let skipped = 0;
  let withheld = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim().length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      skipped += 1; // a corrupt line: skipped as the store's loader skips it, and counted (see `skippedLines`)
      continue;
    }
    const stored = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
    if (stored?.slateFrame === true || typeof stored?.planNote === "string") {
      withheld += 1; // a working-memory frame or a plan note: built from the slate or the plan, which are never carried
      continue;
    }
    const line = stored === undefined ? undefined : toUploadLine(stored, scrub);
    if (line === undefined) {
      skipped += 1;
      continue;
    }
    lines.push(line);
  }
  return { lines, skipped, withheld };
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
export function serializeSessionForUpload(sessionDir: string): SessionUpload {
  const texts = readSessionFileTexts(sessionDir);
  const summary = parseSummary(texts.summary, texts.summaryFile);
  const scrub = createUploadTextScrubber(sessionDir, summary.projectKey);
  const ownArchive = toUploadLines(texts.archive, scrub);
  const context = toUploadLines(texts.context, scrub);
  // The store's `loadArchive` reads the context as the archive when the archive file is absent or
  // yields no line (a session that was never compacted, or one from before the split). Uploading
  // an empty archive for such a session would state a history the store does not see.
  const archive = { lines: ownArchive.lines.length > 0 ? ownArchive.lines : context.lines };
  const canonical = archive.lines.map(canonicalLine);
  let archiveDigest: string | undefined;
  return {
    schemaVersion: SESSION_UPLOAD_SCHEMA_VERSION,
    localSessionId: summary.id,
    projectPath: summary.projectPath,
    summary: toUploadSummary(summary.fields, scrub),
    archive: {
      lines: archive.lines,
      canonical,
      get prefixDigest(): string {
        archiveDigest ??= prefixDigest(canonical);
        return archiveDigest;
      },
    },
    context: { lines: context.lines, digest: contextDigest(context.lines.map(canonicalLine)) },
    skippedLines: ownArchive.skipped + context.skipped,
    withheldLines: ownArchive.withheld + context.withheld,
  };
}
