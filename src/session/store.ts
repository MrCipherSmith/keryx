import { commitHistoryCheckpoint, readPendingHistory, readPendingSummary } from "./preservation";
// Per-project interactive session store (production).
//
// Isolation: sessions never cross project roots (git toplevel or abs cwd).
// Dual files:
//   context.jsonl  — model window (what resume loads for the agent)
//   archive.jsonl  — full audit log (export; survives /compact)
// Legacy: transcript.jsonl is still written as a copy of context for older tools.
//
// All writes are atomic (temp + rename). continue/list/resume only see the
// current project.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { ensureKeryxConfigDir, keryxConfigDir, readConfigFile, readTranscriptFile } from "../lib/config-dir";
import { randomUUID } from "node:crypto";
import { readStoredImages } from "../harness/images/message-images";
import type { MessageImage, MessageReasoning, NormalizedMessage, NormalizedToolCall, ProviderReplayItem } from "../harness/provider/types";
import {
  keryxDataDir,
  projectKeyFromPath,
  projectSessionsDir,
  resolveProjectRoot,
  sessionDir as sessionDirPath,
} from "./paths";
import { readSlate, type Slate } from "./slate";
import { redactSensitiveText, redactSensitiveTextsOf } from "../security/redact";
import { printableTitleLine } from "../lib/printable-text";

export const SESSION_SCHEMA_VERSION = 1 as const;

export interface SessionSummary {
  schemaVersion: typeof SESSION_SCHEMA_VERSION;
  id: string;
  projectKey: string;
  projectPath: string;
  title: string;
  /**
   * The operator request the title was shortened from, in full (capped at `MAX_SESSION_REQUEST`),
   * so a list can show the whole of it beside the short title. Absent on sessions stored before it.
   */
  request?: string;
  createdAt: string;
  updatedAt: string;
  /** Messages in the active model context. */
  messageCount: number;
  /** Messages in the full archive (includes pre-compact history). */
  archiveMessageCount: number;
  compactCount: number;
  provider?: string;
  model?: string;
  parentSessionId?: string;
  /** Flow 165 (Slate Phase 5) catch-up field: how this session was driven. */
  runMode?: "interactive" | "unattended";
  /** Flow 165 (Slate Phase 5) catch-up field: this session's Course lifecycle state. */
  courseStatus?: "unbound" | "active" | "blocked" | "done";
  /**
   * Flow 376 (AC4): this session was driven from Telegram. The topic name and
   * every interval remote control was on (ISO timestamps; `off` is absent while
   * it is still on, or when the shell died without turning it off). Written when
   * `/remote-control` turns it on or off; deleting the topic never touches it.
   */
  remote?: SessionRemote;
  /**
   * Flow 534: this session was created by restoring a session stored on the Team Hub. Written
   * once, when the session is created; only `notePending` changes afterwards.
   */
  restoredFrom?: SessionRestoredFrom;
}

/** The repository state the Hub recorded with the session; an empty string is a value nobody recorded. */
export interface SessionRestoredGit {
  remote: string;
  branch: string;
  head: string;
  dirty: boolean;
}

/** The person confirmed a restore into a checkout of another repository. `current` is empty when the checkout had none. */
export interface SessionRepositoryMismatch {
  recorded: string;
  current: string;
  confirmedAt: string;
}

/** The provider and model a restored session was recorded with. Either may be empty when the Hub record named none. */
export interface SessionRecordedModel {
  provider: string;
  model: string;
}

/** Where a restored session came from (hub-session-sync specification 5.4). */
export interface SessionRestoredFrom {
  hubUrl: string;
  hubSessionId: string;
  generation: number;
  /** Archive lines the Hub held when the session was restored. */
  seq: number;
  originMachineLabel: string;
  originProjectPath: string;
  git: SessionRestoredGit;
  restoredAt: string;
  /** Restored lines whose spilled output stayed on the origin machine. */
  withheldOutputs: number;
  repositoryMismatch?: SessionRepositoryMismatch;
  /**
   * The recorded provider or model is not configured on this machine, so the session was created
   * without them and starts on this machine's default model. Kept so that whatever opens the
   * session can say which model it was recorded with.
   */
  modelUnavailable?: SessionRecordedModel;
  /** The origin note has not been given to the model yet; removed by {@link clearRestoreNotePending}. */
  notePending?: true;
}

export interface RemoteInterval {
  on: string;
  off?: string;
}

export interface SessionRemote {
  name: string;
  intervals: RemoteInterval[];
}

/** Intervals kept per session; the oldest are dropped past this. */
export const MAX_REMOTE_INTERVALS = 50;

export interface SessionHandle {
  summary: SessionSummary;
  dir: string;
}

export interface OpenSessionOptions {
  cwd: string;
  resumeId?: string;
  continueLast?: boolean;
  dataDir?: string;
  provider?: string;
  model?: string;
  parentSessionId?: string;
}

interface TranscriptLine {
  role: NormalizedMessage["role"];
  content: string;
  source?: NormalizedMessage["source"];
  provenance?: NormalizedMessage["provenance"];
  /** Flow 387 T8: harness-injected `role: "user"` message (not operator input). */
  injected?: true;
  ts: string;
  kind?: "message" | "compaction";
  /** Assistant tool calls, so a resumed session keeps the tool-call loop. */
  toolCalls?: NormalizedToolCall[];
  /** The assistant call a tool result answers. */
  toolCallId?: string;
  /** Flow 387 T18: the tool reported failure (see `NormalizedMessage.isError`). */
  isError?: true;
  /** Flow 387 review r1 F-002: the file holding a tool result's full text (see `NormalizedMessage.spillPath`). */
  spillPath?: string;
  /** Tool only: the pictures the result showed the model, by their copies in the session's folder. */
  images?: MessageImage[];
  /** Flow 387 review r2 F-025: a prune-made collapsed record (see `NormalizedMessage.collapsed`). */
  collapsed?: true;
  /** Flow 393: Trail step, observation-pack and working-memory-frame markers (see `NormalizedMessage`). */
  trailStep?: number;
  packed?: true;
  slateFrame?: true;
  planNote?: "plan" | "reminder";
  /** Flow 523 review AR2-001: keryx's continuation line of a terminal-results turn (see `NormalizedMessage`). */
  terminalContinuation?: true;
  /** Flow 534: the line came from a restore, and its spilled output stayed on the origin machine (see `NormalizedMessage`). */
  restored?: true;
  outputWithheld?: true;
  /**
   * Assistant reasoning for the round (flow 268 T11, AC6): visible text,
   * redacted flag, and opaque provider replay items. Round-tripped so a
   * saved/resumed session keeps chain-of-thought support the later
   * per-provider adapters (T12-T15) need. See `MessageReasoning`.
   */
  reasoning?: MessageReasoning;
}

/**
 * Keep only well-formed calls from a transcript line. A transcript is a file on
 * disk that another process (or a hand edit) may have touched, so a malformed
 * entry is dropped rather than handed to an adapter that would serialize it into
 * a provider request.
 */
function readToolCalls(value: unknown): NormalizedToolCall[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const calls: NormalizedToolCall[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") {
      continue;
    }
    const { id, name, arguments: args } = entry as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || typeof name !== "string" || name.length === 0) {
      continue;
    }
    calls.push({ id, name, arguments: typeof args === "string" ? args : "" });
  }
  return calls.length > 0 ? calls : undefined;
}

/** Which model produced a replay item; absent on items stored before the field existed, and dropped when malformed. */
function readReplayProducer(value: unknown): ProviderReplayItem["producer"] {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const { provider, model } = value as Record<string, unknown>;
  return typeof provider === "string" && typeof model === "string" ? { provider, model } : undefined;
}

/** What the item was written after; dropped when malformed, and an item without it is not sent to a model that checks it. */
function readReplayBinding(value: unknown): ProviderReplayItem["boundTo"] {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const { prefix, previous } = value as Record<string, unknown>;
  if (typeof prefix !== "string" || (previous !== undefined && typeof previous !== "string")) return undefined;
  return { prefix, ...(previous === undefined ? {} : { previous }) };
}

/**
 * Same defensive-drop policy as `readToolCalls`: a malformed replay entry is
 * dropped, not handed to an adapter. `data` is kept byte-exact — it is never
 * inspected or transformed, only checked for presence, since it may be a
 * provider signature that would break if touched.
 */
function readReplayItems(value: unknown): ProviderReplayItem[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: ProviderReplayItem[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const { providerId, kind } = record;
    if (typeof providerId !== "string" || providerId.length === 0) {
      continue;
    }
    if (typeof kind !== "string" || kind.length === 0) {
      continue;
    }
    if (!("data" in record)) {
      continue;
    }
    const producer = readReplayProducer(record.producer);
    const boundTo = readReplayBinding(record.boundTo);
    items.push({
      providerId,
      kind,
      data: record.data,
      ...(producer === undefined ? {} : { producer }),
      ...(boundTo === undefined ? {} : { boundTo }),
    });
  }
  return items.length > 0 ? items : undefined;
}

/**
 * Reconstruct `MessageReasoning` from a transcript row, dropping unrecognized
 * or malformed sub-fields the way `readToolCalls` drops malformed calls,
 * rather than failing the whole message load. Returns `undefined` (never an
 * empty object) when nothing recognizable survives — a hand-edited or
 * corrupted `reasoning` value degrades to "no reasoning" for this message,
 * same as a message that never had one.
 */
function readReasoning(value: unknown): MessageReasoning | undefined {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const out: MessageReasoning = {};
  if (typeof record.text === "string" && record.text.length > 0) {
    out.text = record.text;
  }
  if (record.redacted === true) {
    out.redacted = true;
  }
  const replay = readReplayItems(record.replay);
  if (replay !== undefined) {
    out.replay = replay;
  }
  if (typeof record.durationMs === "number" && Number.isFinite(record.durationMs) && record.durationMs >= 0) {
    out.durationMs = record.durationMs;
  }
  if (typeof record.tokens === "number" && Number.isFinite(record.tokens) && record.tokens >= 0) {
    out.tokens = record.tokens;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * The `sessions/` directory keryx creates under a given data root.
 *
 * Derived from the data root, NOT searched for in the path. The first version
 * did `dir.indexOf("/sessions/")`, which finds whichever `sessions` segment
 * comes first — so with `KERYX_DATA_DIR=/srv/sessions/keryx` the walk started
 * at `/srv/sessions`, a directory shared with other services, and chmodded it
 * and the data root itself to 0700. The comment below it claimed the data root
 * was left alone; a review measured 0775 → 0700 on both.
 *
 * The guard that was supposed to cover this asserted `mode(dataDir) === "775"`
 * and passed, because its fixture path happened to contain no `sessions`
 * segment. Deriving the answer removes the question.
 */
function sessionsRootFor(dataDir: string | undefined): string {
  return path.join(keryxDataDir(dataDir), "sessions");
}

/**
 * Create a session directory owner-only, without widening what is above it.
 *
 * A recursive `mkdirSync` with no mode created every level under the current
 * umask, and with `KERYX_DATA_DIR` unset the top level IS the shared
 * user-global config directory — the one that holds `auth.json`. A review ran
 * `keryx shell` on a fresh install under `umask 002` and measured the result:
 * `~/.local/share/keryx` and the whole `sessions/` subtree at 0775, so any
 * member of the operator's primary group could pre-create or replace
 * `auth.json` before the first `/connect`, and unlink transcripts indefinitely.
 *
 * So the shared root goes through `ensureKeryxConfigDir`, which owns its mode,
 * and every level below it is forced to 0700.
 *
 * The walk runs under `KERYX_DATA_DIR` too. A first version skipped it there —
 * scoped, again, to the call site the finding named — which left every install
 * that sets that variable with a permanently group-writable `sessions/`, and
 * transcripts anyone in the group could read or unlink. The data root itself is
 * not touched in that case: it is the operator's chosen directory and may
 * legitimately hold other things, so the tighten starts one level in, at
 * `sessions/`.
 *
 * `chmod` is best-effort and skipped on Windows, matching `ensureKeryxConfigDir`.
 */
function ensureDir(dir: string, dataDir?: string): void {
  const configRoot = keryxConfigDir();
  const shared = dir === configRoot || dir.startsWith(configRoot + path.sep);
  if (shared) {
    // Only when the session tree really is inside the shared directory. With
    // `KERYX_DATA_DIR` or an explicit `dataDir` it is not, and creating the
    // shared directory as a side effect of writing somewhere else would be a
    // surprise.
    ensureKeryxConfigDir();
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") {
    return;
  }
  // `mode` applies at CREATION only, so a level that already exists — from a
  // release before this one, or created under a umask that stripped the bits —
  // keeps whatever it had. Walk down and force each level.
  //
  // Where the walk STARTS is the whole question. Inside the shared config
  // directory it starts at the root, which `ensureKeryxConfigDir` has already
  // tightened. Outside it, the root is the operator's own directory and is left
  // alone; the walk begins at the first level keryx itself creates.
  const root = shared ? configRoot : sessionsRootFor(dataDir);
  if (!dir.startsWith(root + path.sep)) {
    // Not under the tree this function is responsible for. Nothing outside it
    // is keryx's to re-permission, and a walk that starts somewhere else is
    // exactly the defect this guard replaced.
    return;
  }
  if (!shared) {
    // `sessions/` itself is the first level keryx creates outside the shared
    // directory, so it is part of the walk rather than its already-tightened
    // starting point. Omitting it left it at 0775 while every level below it
    // was 0700 — which is the level that matters, since group write there is
    // enough to unlink a whole project's transcripts.
    tighten(root);
  }
  let current = root;
  for (const segment of dir.slice(root.length + 1).split(path.sep)) {
    current = path.join(current, segment);
    tighten(current);
  }
}

/** Force one directory owner-only. Best-effort, like every other mode here. */
function tighten(target: string): void {
  try {
    chmodSync(target, 0o700);
  } catch {
    // Not ours to chmod, or a filesystem that refuses it. The directory is
    // still created; the mode is best-effort, exactly as it is one level up.
  }
}

function atomicWriteText(file: string, body: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, file);
}

function atomicWriteJson(file: string, value: unknown): void {
  atomicWriteText(file, `${JSON.stringify(value, null, 2)}\n`);
}

function parseRemote(value: unknown): SessionRemote | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as { name?: unknown; intervals?: unknown };
  if (typeof raw.name !== "string" || !Array.isArray(raw.intervals)) return undefined;
  const intervals: RemoteInterval[] = [];
  for (const item of raw.intervals) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as { on?: unknown; off?: unknown };
    if (typeof entry.on !== "string") continue;
    intervals.push({ on: entry.on, ...(typeof entry.off === "string" ? { off: entry.off } : {}) });
  }
  return { name: raw.name, intervals: intervals.slice(-MAX_REMOTE_INTERVALS) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseRestoredGit(value: unknown): SessionRestoredGit | undefined {
  if (!isRecord(value)) return undefined;
  const { remote, branch, head, dirty } = value;
  if (typeof remote !== "string" || typeof branch !== "string" || typeof head !== "string" || typeof dirty !== "boolean") return undefined;
  return { remote, branch, head, dirty };
}

function parseRepositoryMismatch(value: unknown): SessionRepositoryMismatch | undefined {
  if (!isRecord(value)) return undefined;
  const { recorded, current, confirmedAt } = value;
  if (typeof recorded !== "string" || typeof current !== "string" || typeof confirmedAt !== "string") return undefined;
  return { recorded, current, confirmedAt };
}

function parseRecordedModel(value: unknown): SessionRecordedModel | undefined {
  if (!isRecord(value)) return undefined;
  const { provider, model } = value;
  if (typeof provider !== "string" || typeof model !== "string") return undefined;
  return { provider, model };
}

/**
 * The origin record of a restored session, field by field. A record with a
 * missing or mistyped required field reads as absent: half an origin would
 * state a Hub session nobody can name. The optional parts are dropped on
 * their own when malformed. Never throws, so a damaged record cannot make the
 * summary unreadable.
 */
function parseRestoredFrom(value: unknown): SessionRestoredFrom | undefined {
  if (!isRecord(value)) return undefined;
  const { hubUrl, hubSessionId, generation, seq, originMachineLabel, originProjectPath, restoredAt, withheldOutputs } = value;
  if (typeof hubUrl !== "string" || hubUrl.length === 0 || typeof hubSessionId !== "string" || hubSessionId.length === 0) return undefined;
  if (!isCount(generation) || !isCount(seq) || !isCount(withheldOutputs)) return undefined;
  if (typeof originMachineLabel !== "string" || typeof originProjectPath !== "string" || typeof restoredAt !== "string") return undefined;
  const git = parseRestoredGit(value.git);
  if (git === undefined) return undefined;
  const repositoryMismatch = parseRepositoryMismatch(value.repositoryMismatch);
  const modelUnavailable = parseRecordedModel(value.modelUnavailable);
  return {
    hubUrl, hubSessionId, generation, seq, originMachineLabel, originProjectPath, git, restoredAt, withheldOutputs,
    ...(repositoryMismatch !== undefined ? { repositoryMismatch } : {}),
    ...(modelUnavailable !== undefined ? { modelUnavailable } : {}),
    ...(value.notePending === true ? { notePending: true as const } : {}),
  };
}

function writeSessionSummary(dir: string, summary: SessionSummary): void {
  const pending = readPendingHistory(dir);
  if (pending === undefined) {
    atomicWriteJson(path.join(dir, "summary.json"), summary);
    return;
  }
  commitHistoryCheckpoint(dir, { ...pending.files, "summary.json": `${JSON.stringify(summary, null, 2)}\n` });
}

function readSummaryFile(file: string): SessionSummary | undefined {
  // `readConfigFile`, not `readFileSync`: a summary is config-sized, and an
  // oversized one aborts the process outright (SIGABRT, no output, uncatchable
  // — the `try/catch` below does not run). A non-regular file in its place
  // hangs the read forever. See MAX_CONFIG_FILE_BYTES.
  let pending: string | undefined;
  try { pending = readPendingSummary(path.dirname(file)); } catch { pending = undefined; } // one damaged session must not hide the others
  const read = pending !== undefined ? { ok: true as const, text: pending } : readConfigFile(file);
  if (!read.ok) {
    return undefined;
  }
  try {
    const o = JSON.parse(read.text) as Partial<SessionSummary> & { messageCount?: number };
    if (typeof o.id !== "string" || typeof o.projectPath !== "string") {
      return undefined;
    }
    const messageCount = typeof o.messageCount === "number" ? o.messageCount : 0;
    const remote = parseRemote(o.remote);
    const restoredFrom = parseRestoredFrom(o.restoredFrom);
    return {
      schemaVersion: SESSION_SCHEMA_VERSION,
      id: o.id,
      projectKey: typeof o.projectKey === "string" ? o.projectKey : "",
      projectPath: o.projectPath,
      title: typeof o.title === "string" && o.title.length > 0 ? o.title : "Untitled",
      createdAt: typeof o.createdAt === "string" ? o.createdAt : nowIso(),
      updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : nowIso(),
      messageCount,
      archiveMessageCount:
        typeof o.archiveMessageCount === "number" ? o.archiveMessageCount : messageCount,
      compactCount: typeof o.compactCount === "number" ? o.compactCount : 0,
      ...(typeof o.request === "string" && o.request.length > 0 ? { request: o.request } : {}),
      ...(typeof o.provider === "string" ? { provider: o.provider } : {}),
      ...(typeof o.model === "string" ? { model: o.model } : {}),
      ...(typeof o.parentSessionId === "string" ? { parentSessionId: o.parentSessionId } : {}),
      ...(o.runMode === "interactive" || o.runMode === "unattended" ? { runMode: o.runMode } : {}),
      ...(remote !== undefined ? { remote } : {}),
      ...(restoredFrom !== undefined ? { restoredFrom } : {}),
      ...(o.courseStatus === "unbound" || o.courseStatus === "active" || o.courseStatus === "blocked" || o.courseStatus === "done" ? { courseStatus: o.courseStatus } : {}),
    };
  } catch {
    return undefined;
  }
}

/** A title shows at most this many characters of its line. */
const TITLE_MAX_CHARS = 60;
/** How much of a line is cleaned first; a title needs only its start. */
const TITLE_SCAN_CHARS = 1_024;

/**
 * The line as title text, or enough of it to decide the title. A long first line (a pasted file) is
 * cleaned from its start only: once more than `TITLE_MAX_CHARS` cleaned characters are known, what
 * follows cannot change the title.
 */
function titleLine(content: string): string {
  for (let size = TITLE_SCAN_CHARS; ; size *= 4) {
    if (content.length <= size) return printableTitleLine(content);
    const start = printableTitleLine(content.slice(0, size));
    if (start.length > TITLE_MAX_CHARS) return start;
  }
}

/**
 * Cleaned title text as a title: up to 60 characters as it stands, a longer one cut to at most 57
 * characters and an ellipsis, never between the two halves of a character outside the basic plane.
 */
function fitTitle(one: string): string {
  if (one.length <= TITLE_MAX_CHARS) return one;
  // A cut between the two halves of a character outside the basic plane would leave half of it.
  const last = one.charCodeAt(56);
  const cut = last >= 0xd800 && last <= 0xdbff ? 56 : 57;
  // A joiner the cut leaves last has nothing after it to join.
  return `${one.slice(0, cut).replace(/[\u200c\u200d]+$/, "")}…`;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The turn texts Desktop starts or continues a pull-request review with (`reviewStartTurn`, `reviewContinueTurn`). */
const REVIEW_TURN = /^(?:Review pull request|Continue the Desktop review of) (https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/([1-9]\d*))(?=[\s]|$)/;
/** A stored title cut from such a turn before reviews were named by their pull request. */
const LEGACY_REVIEW_TITLE = /^(?:Review pull request|Continue the Desktop review of) https:\/\/github\.com\//;

/** The pull request a review turn names, and the operator's own words in it, when it has any. */
function reviewTurn(content: string): { url: string; repo: string; number: string; request: string } | undefined {
  const match = REVIEW_TURN.exec(content);
  if (match === null) return undefined;
  const at = content.indexOf("\nRequest: ");
  return { url: match[1]!, repo: match[2]!, number: match[3]!, request: at < 0 ? "" : content.slice(at + "\nRequest: ".length).trim() };
}

/**
 * Human title from the first user line: one line of printable text. A line of up to 60 characters is
 * the title as it stands; a longer one is cut to at most 57 characters and an ellipsis. A Desktop
 * review is named by its pull request, "Review #1434 · keryx", with the operator's own request in
 * place of the repository when there is one.
 *
 * Control and format characters are taken out here, not where a title is printed: the line may be
 * another machine's text (a restored session), and every derived title goes through this function.
 * Each such character becomes a space, a format character included: a soft hyphen or a direction mark
 * inside a word splits it in the title. The one format character that stays is a joiner between two
 * visible characters (`printableTitleLine`): a joined emoji or a word written with one names a
 * session as the person typed it.
 */
export function titleFromPrompt(content: string): string {
  const review = reviewTurn(content);
  if (review !== undefined) {
    const about = titleLine(review.request) || review.repo;
    return fitTitle(`Review #${review.number} · ${about}`);
  }
  const one = titleLine(content);
  if (one.length === 0) {
    return "Untitled session";
  }
  return fitTitle(one);
}

/** Longest request kept in a summary: enough for a tooltip, small enough for a config-sized file. */
export const MAX_SESSION_REQUEST = 2000;

/**
 * What the operator asked, in full, for the summary's `request`. A Desktop review turn is mostly
 * generated instructions: only the pull request and the operator's own words are kept from it.
 */
export function requestFromPrompt(content: string): string | undefined {
  const review = reviewTurn(content);
  const text = (review !== undefined ? [`Review pull request ${review.url}`, review.request].filter(Boolean).join("\n") : content).trim();
  return text.length === 0 ? undefined : clip(redactSensitiveText(text), MAX_SESSION_REQUEST);
}

/**
 * A user-role message the harness put into the history (a delegate result, a shell-task notice,
 * an anchors block): it is not something the operator typed, so it never names the session.
 */
export function isInjectedUserMessage(m: NormalizedMessage): boolean {
  if (m.role !== "user") return false;
  if (m.injected === true || m.provenance === "harness" || m.provenance === "tool" || m.provenance === "model") return true;
  return m.content.startsWith(DELEGATE_NOTE_PREFIX);
}

/** The banner line of a `/delegate` result note (`delegateResultNote`). */
const DELEGATE_NOTE_PREFIX = "[delegate ";

/**
 * The first message an operator wrote: the one a session's title is derived from. A text the assistant chat sent
 * (`source: "assistant"`) is not one: the assistant never names a project's session (flow 542, review r1 F-024).
 */
function firstOperatorMessage(messages: readonly NormalizedMessage[]): NormalizedMessage | undefined {
  return messages.find((m) => m.role === "user" && m.source !== "assistant" && !isInjectedUserMessage(m) && !m.content.startsWith("[Compacted"));
}

/** True when a stored title was derived from an injected note (the pre-fix behaviour). */
function titleFromInjectedNote(title: string, messages: readonly NormalizedMessage[]): boolean {
  if (title.startsWith(DELEGATE_NOTE_PREFIX)) return true;
  return messages.some((m) => isInjectedUserMessage(m) && titleFromPrompt(m.content) === title);
}

/**
 * True for a title `persistHistory` does not keep: a default one, a review title cut from the turn's
 * opening words, or one taken from an injected note. It replaces such a title with one derived from
 * the first line a person wrote, so a caller that wants its title kept (a restore) asks here first.
 */
export function isReplaceableTitle(title: string, messages: readonly NormalizedMessage[]): boolean {
  return title === "New session" || title === "Untitled session" || LEGACY_REVIEW_TITLE.test(title) || titleFromInjectedNote(title, messages);
}

/**
 * Recomputes the title of a session whose title was taken from an injected harness note, from its
 * first real user message, and stores it. The same handle back when nothing needed repair.
 */
export function repairInjectedTitle(handle: SessionHandle, messages: readonly NormalizedMessage[]): SessionHandle {
  const title = handle.summary.title;
  // A review named by its turn's opening words is renamed from that turn; a context that no longer holds it is left alone.
  const legacyReview = LEGACY_REVIEW_TITLE.test(title);
  if (title === "New session" || title === "Untitled session" || (!legacyReview && !titleFromInjectedNote(title, messages))) return handle;
  const first = legacyReview ? messages.find((m) => m.role === "user" && reviewTurn(m.content) !== undefined) : firstOperatorMessage(messages);
  if (legacyReview && first === undefined) return handle;
  const next = first !== undefined ? titleFromPrompt(first.content) : "Untitled session";
  if (next === title) return handle;
  const request = first !== undefined ? requestFromPrompt(first.content) : undefined;
  const summary: SessionSummary = { ...handle.summary, title: next, ...(request !== undefined ? { request } : {}) };
  try {
    writeSessionSummary(handle.dir, summary);
  } catch {
    // a read-only store keeps the old title on disk; the repaired one still shows this run
  }
  return { summary, dir: handle.dir };
}

/** A stored session's title as the list should show it: repaired when it came from an injected note. */
export function listedTitle(cwd: string, summary: SessionSummary, dataDir?: string): string {
  if (!summary.title.startsWith(DELEGATE_NOTE_PREFIX) && !LEGACY_REVIEW_TITLE.test(summary.title)) return summary.title;
  try {
    const dir = sessionDirPath(resolveProjectRoot(cwd), summary.id, dataDir);
    return repairInjectedTitle({ summary, dir }, loadContext(cwd, summary.id, dataDir)).summary.title;
  } catch {
    return summary.title;
  }
}

/** Short id for UI: last 8 hex chars of uuid. */
export function shortSessionId(id: string): string {
  const clean = id.replace(/-/g, "");
  return clean.length >= 8 ? clean.slice(-8) : id.slice(0, 8);
}

/**
 * `checkpointTs` is the FALLBACK, not the value: each row gets `m.ts` when the
 * message carries one (stamped at its `history.push(...)` call site — see
 * `commands/agent.ts`) so messages appended across a whole turn keep their own
 * distinct times instead of all landing on this flush's timestamp. A message
 * with no `ts` (pushed by a call site this change did not touch, or loaded
 * from a pre-this-change transcript that never carried the field) still gets
 * `checkpointTs`, exactly as every row did before — so old and untouched
 * producers are unaffected.
 */
function serializeJsonl(history: readonly NormalizedMessage[], checkpointTs: string): string {
  const lines: string[] = [];
  for (const m of history) {
    const row: TranscriptLine = {
      role: m.role,
      content: m.content,
      ts: m.ts ?? checkpointTs,
      kind: "message",
      ...(m.role === "user" && (m.source === "telegram" || m.source === "assistant" || m.source === "project") ? { source: m.source } : {}),
      ...(m.provenance !== undefined ? { provenance: m.provenance } : {}),
      ...(m.injected === true ? { injected: true as const } : {}),
      ...(m.toolCalls !== undefined && m.toolCalls.length > 0 ? { toolCalls: m.toolCalls } : {}),
      ...(m.toolCallId !== undefined ? { toolCallId: m.toolCallId } : {}),
      ...(m.isError === true ? { isError: true as const } : {}),
      ...(m.spillPath !== undefined ? { spillPath: m.spillPath } : {}),
      ...(storedImages(m) ?? {}),
      ...(m.collapsed === true ? { collapsed: true as const } : {}),
      ...(m.trailStep !== undefined ? { trailStep: m.trailStep } : {}),
      ...(m.packed === true ? { packed: true as const } : {}),
      ...(m.slateFrame === true ? { slateFrame: true as const } : {}),
      ...(m.planNote !== undefined ? { planNote: m.planNote } : {}),
      ...(m.role === "user" && m.terminalContinuation === true ? { terminalContinuation: true as const } : {}),
      ...(m.restored === true ? { restored: true as const } : {}),
      ...(m.outputWithheld === true ? { outputWithheld: true as const } : {}),
      ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
    };
    lines.push(JSON.stringify(row));
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/** The pictures of `m` that have a copy on disk. One held in memory only is not written: its text line stays. */
function storedImages(m: NormalizedMessage): Pick<TranscriptLine, "images"> | undefined {
  const images = (m.images ?? []).flatMap(({ mime, width, height, path }) => (path === undefined ? [] : [{ mime, width, height, path }]));
  return images.length === 0 ? undefined : { images };
}

/**
 * Redaction covers every field that reaches disk, not only `content`.
 *
 * The first version rewrote `content` and let the spread carry `toolCalls`
 * through untouched — and `writeJsonl` serialises `toolCalls` verbatim into
 * `context.jsonl`, `archive.jsonl` and the legacy `transcript.jsonl` mirror. So
 * a credential the model read from one tool result and passed into the NEXT
 * tool call's arguments landed on disk in the clear, in three files, through
 * the very function written to stop exactly that: "a contained shell command
 * that reads a credential must not leak the raw value".
 *
 * `arguments` is raw provider-emitted JSON text, never parsed here (parsing it
 * to redact field-by-field would mean re-serialising a payload we deliberately
 * keep byte-exact). Masking the text directly preserves that: the masks are
 * fixed-width literals, so the string stays valid JSON-ish text of the same
 * shape, and a reader that does parse it sees a masked value rather than a
 * secret.
 *
 * `reasoning.text` (flow 268 T11) is visible chain-of-thought — the same kind
 * of model-authored prose as `content` — so it goes through the same
 * `redactSensitiveText` pass. `reasoning.replay` is DELIBERATELY excluded: its
 * `data` is an opaque provider payload (a `thinking` block's `signature`, an
 * encrypted reasoning blob, …) that a later request must echo back
 * BYTE-EXACT to keep the round valid; masking it would silently corrupt a
 * value the model never showed the user and the redaction pass has no way to
 * safely rewrite. It is also never user-visible text in the first place, so
 * the credential-leak risk this function exists for does not apply to it the
 * way it applies to `content`/`toolCalls[].arguments`.
 *
 * A save runs on every history change and covers the whole history, so the pass
 * goes through `redactSensitiveTextsOf`: a message whose texts did not change
 * since the previous save is not scanned again.
 */
function redactHistory(history: readonly NormalizedMessage[]): NormalizedMessage[] {
  return history.map((message) => {
    const { toolCalls, reasoning } = message;
    const [content, reasoningText, ...callArguments] = redactSensitiveTextsOf(message, [
      message.content,
      reasoning?.text ?? "",
      ...(toolCalls ?? []).map((call) => call.arguments),
    ]);
    return {
      ...message,
      content: content!,
      ...(toolCalls === undefined ? {} : { toolCalls: toolCalls.map((call, at) => ({ ...call, arguments: callArguments[at]! })) }),
      ...(reasoning === undefined
        ? {}
        : { reasoning: { ...reasoning, ...(reasoning.text !== undefined ? { text: reasoningText! } : {}) } }),
    };
  });
}

/**
 * A transcript that exists but could not be read, so history is UNKNOWN rather
 * than empty.
 *
 * `readJsonl` returns `[]` for a session that has no transcript yet, which is a
 * true statement about a new session. Returning the same `[]` for a transcript
 * that is too large, or is a FIFO, or cannot be read, would say "this
 * conversation had no messages" about an audit log the process could not open —
 * and the caller would resume a session that silently appears to have no
 * history. So it throws instead, and the operator is told which file and why.
 */
export class TranscriptUnreadableError extends Error {
  constructor(
    readonly file: string,
    readonly reason: string,
  ) {
    super(`session transcript ${file} could not be read (${reason})`);
    this.name = "TranscriptUnreadableError";
  }
}

function readJsonl(file: string): NormalizedMessage[] {
  const pending = readPendingHistory(path.dirname(file));
  if (pending === undefined && !existsSync(file)) {
    return [];
  }
  // `readTranscriptFile`, not `readFileSync`: an oversized file aborts the
  // process (SIGABRT, uncatchable) and a non-regular one blocks forever. The
  // bound is the transcript bound, not the config bound — a real conversation
  // legitimately exceeds the latter.
  const read = pending !== undefined
    ? { ok: true as const, text: pending.files[path.basename(file)]! }
    : readTranscriptFile(file);
  if (!read.ok) {
    throw new TranscriptUnreadableError(file, read.reason);
  }
  const out: NormalizedMessage[] = [];
  for (const line of read.text.split("\n")) {
    if (line.trim().length === 0) {
      continue;
    }
    try {
      const o = JSON.parse(line) as TranscriptLine;
      if (
        o.role !== "system" &&
        o.role !== "user" &&
        o.role !== "assistant" &&
        o.role !== "tool"
      ) {
        continue;
      }
      if (typeof o.content !== "string") {
        continue;
      }
      const toolCalls = readToolCalls(o.toolCalls);
      const reasoning = readReasoning(o.reasoning);
      const images = o.role === "tool" ? readStoredImages(o.images) : undefined;
      out.push({
        role: o.role,
        content: o.content,
        ...(o.role === "user" && (o.source === "telegram" || o.source === "assistant" || o.source === "project") ? { source: o.source } : {}),
        ...(o.provenance === "trusted" ||
        o.provenance === "project" ||
        o.provenance === "model" ||
        o.provenance === "tool" ||
        // Flow 347 T6 (AC9): a shell-synthesized control nudge (toolless
        // reprompt, plan follow-through) persists as "harness" — omitting it
        // here would silently downgrade a reloaded/resumed transcript's
        // nudges to provenance-less `role: "user"` lines, indistinguishable
        // from the operator, on every session resume.
        o.provenance === "harness"
          ? { provenance: o.provenance }
          : {}),
        ...(o.injected === true ? { injected: true as const } : {}),
        ...(toolCalls !== undefined ? { toolCalls } : {}),
        ...(typeof o.toolCallId === "string" && o.toolCallId.length > 0
          ? { toolCallId: o.toolCallId }
          : {}),
        ...(o.isError === true ? { isError: true as const } : {}),
        ...(typeof o.spillPath === "string" && o.spillPath.length > 0 ? { spillPath: o.spillPath } : {}),
        ...(images !== undefined ? { images } : {}),
        ...(o.collapsed === true ? { collapsed: true as const } : {}),
        ...(typeof o.trailStep === "number" && Number.isInteger(o.trailStep) && o.trailStep > 0
          ? { trailStep: o.trailStep }
          : {}),
        ...(o.packed === true ? { packed: true as const } : {}),
        ...(o.slateFrame === true ? { slateFrame: true as const } : {}),
        ...(o.role === "user" && (o.planNote === "plan" || o.planNote === "reminder") ? { planNote: o.planNote } : {}),
        ...(o.role === "user" && o.terminalContinuation === true ? { terminalContinuation: true as const } : {}),
        ...(o.restored === true ? { restored: true as const } : {}),
        ...(o.outputWithheld === true ? { outputWithheld: true as const } : {}),
        // Carried forward so a resumed session's next flush reuses the
        // message's ORIGINAL append time instead of re-stamping it with the
        // resume's checkpoint time (`writeJsonl`'s `m.ts ?? checkpointTs`
        // fallback only fires when this is absent). Every row on disk —
        // old-format (one shared ts) or new (per-message) — already carries a
        // `ts` string, so this is always present for a well-formed line.
        ...(typeof o.ts === "string" && o.ts.length > 0 ? { ts: o.ts } : {}),
        // Flow 268 T11 (AC6): malformed/legacy rows have no `reasoning` field
        // at all, `readReasoning` returns `undefined`, and the key is simply
        // omitted — identical to every pre-T11 transcript line.
        ...(reasoning !== undefined ? { reasoning } : {}),
      });
    } catch {
      // skip corrupt line
    }
  }
  return out;
}

export function createSession(opts: {
  cwd: string;
  dataDir?: string;
  provider?: string;
  model?: string;
  title?: string;
  parentSessionId?: string;
  id?: string;
  /** Flow 534: the session is a restore of a Hub session; recorded in the summary as given. */
  restoredFrom?: SessionRestoredFrom;
}): SessionHandle {
  const projectPath = resolveProjectRoot(opts.cwd);
  const projectKey = projectKeyFromPath(projectPath);
  const id = opts.id ?? randomUUID();
  const dir = sessionDirPath(projectPath, id, opts.dataDir);
  ensureDir(dir, opts.dataDir);
  const ts = nowIso();
  const summary: SessionSummary = {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id,
    projectKey,
    projectPath,
    title: opts.title ?? "New session",
    createdAt: ts,
    updatedAt: ts,
    messageCount: 0,
    archiveMessageCount: 0,
    compactCount: 0,
    ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.parentSessionId !== undefined ? { parentSessionId: opts.parentSessionId } : {}),
    ...(opts.restoredFrom !== undefined ? { restoredFrom: opts.restoredFrom } : {}),
  };
  atomicWriteJson(path.join(dir, "summary.json"), summary);
  atomicWriteText(path.join(dir, "context.jsonl"), "");
  atomicWriteText(path.join(dir, "archive.jsonl"), "");
  atomicWriteText(path.join(dir, "transcript.jsonl"), "");
  const marker = path.join(projectSessionsDir(projectPath, opts.dataDir), ".project.json");
  if (!existsSync(marker)) {
    atomicWriteJson(marker, {
      projectPath,
      projectKey,
      createdAt: ts,
      schemaVersion: SESSION_SCHEMA_VERSION,
    });
  }
  return { summary, dir };
}

/** List sessions for a project only (isolation). Newest updated first. */
/** `onUnreadable` is told the folder name (the session id) of each session left out because its summary cannot be read. */
export function listSessions(cwd: string, dataDir?: string, onUnreadable?: (id: string) => void): SessionSummary[] {
  const projectPath = resolveProjectRoot(cwd);
  const root = projectSessionsDir(projectPath, dataDir);
  if (!existsSync(root)) {
    return [];
  }
  const out: SessionSummary[] = [];
  for (const name of readdirSync(root)) {
    if (name.startsWith(".")) {
      continue;
    }
    const summary = readSummaryFile(path.join(root, name, "summary.json"));
    if (summary === undefined) {
      onUnreadable?.(name);
      continue;
    }
    if (path.resolve(summary.projectPath) !== path.resolve(projectPath)) {
      continue;
    }
    out.push(summary);
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return out;
}

/**
 * Sessions written by `keryx agents external run` carry `provider: "acp:<agent>"`
 * (`src/harness/external/acp-run.ts`). They are records of another agent's run,
 * not shell conversations: listed and searchable in the session switcher, but
 * never what `-c` continues (flow 300, AC9).
 */
export const EXTERNAL_RUN_PROVIDER_PREFIX = "acp:";

export function isExternalRunSession(summary: Pick<SessionSummary, "provider">): boolean {
  return summary.provider?.startsWith(EXTERNAL_RUN_PROVIDER_PREFIX) === true;
}

/** The newest session of the shell's own kind — never an external agent run's record. */
export function latestSession(cwd: string, dataDir?: string): SessionSummary | undefined {
  return listSessions(cwd, dataDir).find((summary) => !isExternalRunSession(summary));
}

export function findSession(cwd: string, idOrPrefix: string, dataDir?: string): SessionSummary | undefined {
  const needle = idOrPrefix.trim();
  if (needle.length === 0) {
    return undefined;
  }
  const all = listSessions(cwd, dataDir);
  const exact = all.find((s) => s.id === needle);
  if (exact !== undefined) {
    return exact;
  }
  const matches = all.filter(
    (s) => s.id.startsWith(needle) || shortSessionId(s.id) === needle || s.title === needle,
  );
  if (matches.length === 1) {
    return matches[0];
  }
  return undefined;
}

/**
 * SLATE-21: this session's `slate.json`, lenient (`undefined`, never thrown)
 * on any read failure — no `slate.json` yet (an ordinary chat that never
 * opened a Slate), a mid-write race, or a corrupted file. Lives here rather
 * than a raw `sessionDirPath(...)` + `readSlate(...)` call at each caller so
 * every direct use of `sessionDir`-family resolvers alongside a raw file
 * write stays confined to this already-exempted file (see
 * `config-dir.writers.test.ts`'s EXEMPTIONS) — `session-wrap-up.ts` needs
 * this session's Slate AND writes evidence files of its own, and a resolver
 * name plus a raw write in the SAME file is exactly what that guard exists
 * to catch, regardless of which resolved path each write actually targets.
 */
export async function readSessionSlate(cwd: string, sessionId: string, dataDir?: string): Promise<Slate | undefined> {
  try {
    return await readSlate(sessionDirPath(resolveProjectRoot(cwd), sessionId, dataDir));
  } catch {
    return undefined;
  }
}

/** Load the active model context (what the agent should resume with). */
export function loadContext(cwd: string, sessionId: string, dataDir?: string): NormalizedMessage[] {
  const dir = sessionDirPath(resolveProjectRoot(cwd), sessionId, dataDir);
  const contextPath = path.join(dir, "context.jsonl");
  if (readPendingHistory(dir) !== undefined || existsSync(contextPath)) {
    return readJsonl(contextPath);
  }
  // Legacy single-file sessions.
  return readJsonl(path.join(dir, "transcript.jsonl"));
}

/**
 * Full archive for export (falls back to context/transcript).
 *
 * The fallback covers an UNREADABLE archive, not only an absent one. Before it
 * did, a `TranscriptUnreadableError` on `archive.jsonl` aborted the resume of a
 * session whose `context.jsonl` was perfectly readable — and `archive.jsonl` is
 * the file most likely to reach the 64 MiB bound, because it is the one that
 * keeps everything compaction removed. Every caller answers that throw by
 * starting a brand new session, so the effect was that the longest
 * conversations became the ones that could not be resumed.
 *
 * The degradation is REPORTED, never swallowed. `onDegraded` is how a caller
 * tells "this session has no archive" from "this session's archive could not be
 * read", and the module's rule — an unreadable file must not read back as an
 * empty one — survives one level up instead of being traded away here.
 *
 * A failure of the CONTEXT still throws. Falling back from a fallback would be
 * the silent-empty this whole area exists to prevent.
 */
export function loadArchive(
  cwd: string,
  sessionId: string,
  dataDir?: string,
  onDegraded?: (error: TranscriptUnreadableError) => void,
): NormalizedMessage[] {
  const dir = sessionDirPath(resolveProjectRoot(cwd), sessionId, dataDir);
  const archivePath = path.join(dir, "archive.jsonl");
  if (readPendingHistory(dir) !== undefined || existsSync(archivePath)) {
    try {
      const archive = readJsonl(archivePath);
      if (archive.length > 0) {
        return archive;
      }
    } catch (cause) {
      if (!(cause instanceof TranscriptUnreadableError)) {
        throw cause;
      }
      onDegraded?.(cause);
    }
  }
  return loadContext(cwd, sessionId, dataDir);
}

export interface PersistMeta {
  provider?: string;
  model?: string;
  title?: string;
  /**
   * Full archive to write. When omitted, `context` is also used as the archive
   * (first-turn sessions / non-compact path).
   */
  archive?: readonly NormalizedMessage[];
}

/**
 * Persist model context (+ archive). Atomic multi-file write.
 * Title auto-fills from the first user message while still default.
 */
export function persistHistory(
  handle: SessionHandle,
  context: readonly NormalizedMessage[],
  meta?: PersistMeta,
): SessionHandle {
  const ts = nowIso();
  const safeContext = redactHistory(context);
  const safeArchive = redactHistory(meta?.archive ?? context);


  const currentSummary = readSummaryFile(path.join(handle.dir, "summary.json")) ?? handle.summary;
  let title = meta?.title ?? currentSummary.title;
  let request = currentSummary.request;
  const derive = isReplaceableTitle(title, safeArchive);
  // A session stored before `request` existed gains it on its next turn.
  if (derive || request === undefined) {
    const firstUser = firstOperatorMessage(safeArchive) ?? firstOperatorMessage(safeContext);
    if (firstUser !== undefined) {
      if (derive) title = titleFromPrompt(firstUser.content);
      request = requestFromPrompt(firstUser.content) ?? request;
    }
  }

  const summary: SessionSummary = {
    ...currentSummary,
    schemaVersion: SESSION_SCHEMA_VERSION,
    title,
    ...(request !== undefined ? { request } : {}),
    updatedAt: ts,
    messageCount: safeContext.length,
    archiveMessageCount: safeArchive.length,
    ...(meta?.provider !== undefined ? { provider: meta.provider } : {}),
    ...(meta?.model !== undefined ? { model: meta.model } : {}),
  };
  const contextBody = serializeJsonl(safeContext, ts);
  commitHistoryCheckpoint(handle.dir, {
    "context.jsonl": contextBody,
    "archive.jsonl": serializeJsonl(safeArchive, ts),
    "transcript.jsonl": contextBody,
    "summary.json": `${JSON.stringify(summary, null, 2)}\n`,
  });
  return { summary, dir: handle.dir };
}

/**
 * Persist an ALREADY-compacted context + its archive baseline, and bump
 * `compactCount`. Extracted from `compactSession` (flow 267) so a host that
 * compacts OUTSIDE the manual `/compact` command — `commands/agent.ts`'s
 * automatic context guard, which runs `compactMessages` itself and splices
 * the result into its own `history` array in place — can record the exact
 * same bookkeeping (`compactCount`, `archive.jsonl`, `context.jsonl`) via
 * this ONE function, without running compaction a second time. `compactSession`
 * itself now calls this for the manual path; `context` is the NEW (already
 * compacted) context to write, and `archive` is whatever the caller has
 * already resolved as the fuller baseline to persist alongside it (see
 * `compactSession`'s own `nextArchive` resolution below for that logic).
 */
export function persistCompacted(
  handle: SessionHandle,
  context: readonly NormalizedMessage[],
  archive: readonly NormalizedMessage[],
  meta?: Pick<PersistMeta, "provider" | "model">,
): { handle: SessionHandle; context: readonly NormalizedMessage[] } {
  const next = persistHistory(handle, context, {
    archive,
    ...(meta?.provider !== undefined ? { provider: meta.provider } : {}),
    ...(meta?.model !== undefined ? { model: meta.model } : {}),
  });
  const withCount: SessionHandle = {
    dir: next.dir,
    summary: {
      ...next.summary,
      compactCount: next.summary.compactCount + 1,
    },
  };
  writeSessionSummary(withCount.dir, withCount.summary);
  return { handle: withCount, context };
}

/**
 * Flow 376 (AC4): remote control was turned ON for this session. Opens a new
 * interval (one left open by a crashed shell stays without an `off`, so the
 * record never claims a time nobody observed) and keeps the latest topic name.
 * Returns the handle to keep; `persistHistory` spreads the summary, so the
 * field survives later turns. `updatedAt` is not touched: this is not a
 * conversation turn.
 */
export function recordRemoteOn(handle: SessionHandle, name: string, now: string = nowIso()): SessionHandle {
  handle = { ...handle, summary: readSummaryFile(path.join(handle.dir, "summary.json")) ?? handle.summary };
  const intervals = [...(handle.summary.remote?.intervals ?? [])];
  intervals.push({ on: now });
  return writeRemote(handle, { name, intervals: intervals.slice(-MAX_REMOTE_INTERVALS) });
}

/** Remote control was turned OFF (or the shell closed): closes the open interval. No-op without one. */
export function recordRemoteOff(handle: SessionHandle, now: string = nowIso()): SessionHandle {
  handle = { ...handle, summary: readSummaryFile(path.join(handle.dir, "summary.json")) ?? handle.summary };
  const remote = handle.summary.remote;
  if (remote === undefined) return handle;
  const last = remote.intervals[remote.intervals.length - 1];
  if (last === undefined || last.off !== undefined) return handle;
  const intervals = [...remote.intervals.slice(0, -1), { on: last.on, off: now }];
  return writeRemote(handle, { name: remote.name, intervals });
}

function writeRemote(handle: SessionHandle, remote: SessionRemote): SessionHandle {
  const summary: SessionSummary = { ...handle.summary, remote };
  writeSessionSummary(handle.dir, summary);
  return { summary, dir: handle.dir };
}

/**
 * What a session's summary says about the kind of run it records, for a reader that must fail closed:
 * the two fields as they are stored, not as `readSummaryFile` tidies them (it drops a run mode it does
 * not know, and that must not read as "none stated"). `missing`: the session's directory is not on this
 * machine, as after it was deleted or moved to the trash. `unreadable`: the directory is there, or
 * could not be looked at, and no summary could be used; that is not "gone", and may pass. Read the way every summary is read: from a history checkpoint that is not committed yet
 * before the file.
 */
export type SessionRunFacts = { status: "missing" } | { status: "unreadable" } | { status: "ok"; provider?: unknown; runMode?: unknown };

/**
 * Whether the session's directory does not exist. Only that says the session is gone: the file
 * reader answers "absent" for every failed stat (no permission, an I/O error, a link loop, a path
 * component that is not a directory), and a session that could not be read this time is still on
 * this machine. Anything but "no such entry", for the directory itself, is not "gone".
 */
function sessionDirectoryIsGone(sessionDir: string): boolean {
  try {
    lstatSync(sessionDir);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export function readSessionRunFacts(sessionDir: string): SessionRunFacts {
  let text: string;
  try {
    const pending = readPendingHistory(sessionDir);
    const pendingSummary = pending?.files["summary.json"];
    if (pendingSummary !== undefined) {
      text = pendingSummary;
    } else {
      const read = readConfigFile(path.join(sessionDir, "summary.json"));
      if (!read.ok) return { status: sessionDirectoryIsGone(sessionDir) ? "missing" : "unreadable" };
      text = read.text;
    }
  } catch {
    return { status: "unreadable" };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { status: "unreadable" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { status: "unreadable" };
  const { provider, runMode } = value as { provider?: unknown; runMode?: unknown };
  return { status: "ok", ...(provider !== undefined ? { provider } : {}), ...(runMode !== undefined ? { runMode } : {}) };
}

/** The origin record of the session in `sessionDir`; nothing for a session that was not restored or whose summary cannot be read. */
export function readSessionRestoredFrom(sessionDir: string): SessionRestoredFrom | undefined {
  return readSummaryFile(path.join(sessionDir, "summary.json"))?.restoredFrom;
}

/**
 * Flow 534: the origin note of a restored session was handed over, so the
 * summary stops saying one is pending. Only the summary is written: the history
 * is what it was and `updatedAt` is not touched, as this is not a turn. `false`,
 * with nothing written, when the session has no pending note.
 */
export function clearRestoreNotePending(sessionDir: string): boolean {
  const summary = readSummaryFile(path.join(sessionDir, "summary.json"));
  if (summary?.restoredFrom?.notePending !== true) return false;
  const { notePending: _pending, ...restoredFrom } = summary.restoredFrom;
  writeSessionSummary(sessionDir, { ...summary, restoredFrom });
  return true;
}

/** `remote <name>: 2026-10-01 12:00 - 2026-10-01 12:30; ...`; empty for a session never driven remotely. An open interval ends at the dash. */
export function describeRemote(remote: SessionRemote | undefined): string {
  if (remote === undefined) return "";
  const stamp = (iso: string): string => iso.replace("T", " ").slice(0, 16);
  const spans = remote.intervals.map((i) => `${stamp(i.on)} - ${i.off === undefined ? "" : stamp(i.off)}`.trimEnd());
  return `remote ${remote.name}: ${spans.join("; ")}`;
}

/** The one-word list-row mark. */
export const REMOTE_MARK = "remote";

/** Typed rejection for a fork whose source session is not in this project. */
export class UnknownSessionError extends Error {
  constructor(readonly idOrPrefix: string) {
    super(`no session matching "${idOrPrefix}" in this project`);
    this.name = "UnknownSessionError";
  }
}

/**
 * The origin record a fork carries. `notePending` travels as it stands, with one exception: the
 * origin note is two lines written on this machine at the first turn after the restore, straight
 * after the restored lines, and the source drops the flag once it has them. A fork that ends
 * before them — every line it copies came with the restore — has restored lines and no note, so
 * it is told at its own first turn: the flag is set again.
 */
function forkedRestoredFrom(restoredFrom: SessionRestoredFrom, archive: readonly NormalizedMessage[]): SessionRestoredFrom {
  if (restoredFrom.notePending === true || archive.some((line) => line.restored !== true)) return restoredFrom;
  return { ...restoredFrom, notePending: true };
}

/** A new, still empty session branched off `source`, for the caller to write `archive` (and its context) into. */
export function createBranchSession(
  source: SessionSummary,
  archive: readonly NormalizedMessage[],
  opts: { cwd: string; title: string; dataDir?: string },
): SessionHandle {
  return createSession({
    cwd: opts.cwd,
    parentSessionId: source.id,
    title: opts.title,
    ...(opts.dataDir !== undefined ? { dataDir: opts.dataDir } : {}),
    ...(source.provider !== undefined ? { provider: source.provider } : {}),
    ...(source.model !== undefined ? { model: source.model } : {}),
    // The copied lines are still restored ones, so the branch is a restored session too: it keeps the
    // origin record, and with it a note that was not handed over yet.
    ...(source.restoredFrom !== undefined ? { restoredFrom: forkedRestoredFrom(source.restoredFrom, archive) } : {}),
  });
}

/**
 * Fork `sourceIdOrPrefix` into a NEW session that starts from the same history.
 *
 * Branching existed in the harness as `harness/branch/forkBranch` — deterministic,
 * append-only, tested — and had no way in: no CLI verb, no slash command, and
 * nothing that ever set `parentSessionId`. The only way to try an alternative
 * line from a point in a conversation was to copy transcript files by hand,
 * which is exactly the kind of edit the store's atomic writes exist to avoid.
 *
 * This is the interactive-session half of that, and it is deliberately not a
 * call into `forkBranch`: that operates on the harness's in-memory append-only
 * entry trail, which has no durable store behind it, while THIS store is what
 * `keryx shell -r` resumes from. Ancestry here is `parentSessionId` on the
 * summary, which the store, the resume path and `sessions list` already carry.
 *
 * The copy is a copy, not a reference: the fork owns its files from the first
 * turn, so writing to it can never mutate the session it came from. Both
 * `context` and `archive` come across, because a fork that resumed with the
 * model window but lost the pre-compact history would silently be a different
 * conversation from the one it claims to branch.
 *
 * `slate.json` is deliberately NEVER part of this copy (SLATE-1/SLATE-2, AC-1
 * / AC-2, `docs/requirements/slate/specification.md`'s "Future storage
 * structure": "`keryx sessions fork` ... creates no `slate.json` for the new
 * session — the fork opens with a fresh, empty slate, exactly as a
 * brand-new session would... No code path may special-case fork to carry
 * `slate.json` across."). This mirrors the same principle already applied to
 * `messageCount` etc. below: only raw transcript (`context`/`archive`) and
 * explicit identity fields (`title`/`provider`/`model`) are copied, never
 * derived/computed session state — and Anchors/Course/Seeds are exactly
 * that. `createSession` below never writes a `slate.json` on its own, so
 * simply not touching `slate.ts` here is sufficient; see
 * `src/session/store.test.ts` for the regression assertion.
 */
export function forkSession(opts: {
  cwd: string;
  sourceIdOrPrefix: string;
  title?: string;
  dataDir?: string;
  /** Local native owner may branch an exact executed archive prefix into a validated target checkout. */
  throughArchiveCount?: number;
  /** Trusted native owner context window for an exact executed prefix after a context reset. */
  contextArchiveIndices?: readonly number[];
  targetCwd?: string;
}): { handle: SessionHandle; source: SessionSummary; messageCount: number; archiveCount: number } {
  const source = findSession(opts.cwd, opts.sourceIdOrPrefix, opts.dataDir);
  if (source === undefined) {
    throw new UnknownSessionError(opts.sourceIdOrPrefix);
  }

  // Throws `TranscriptUnreadableError` rather than forking an empty session off
  // a transcript it could not open — a fork that silently starts blank is the
  // worst outcome here, because it looks like it worked.
  const sourceContext = loadContext(opts.cwd, source.id, opts.dataDir);
  const sourceArchive = loadArchive(opts.cwd, source.id, opts.dataDir);
  if (opts.throughArchiveCount !== undefined && (!Number.isSafeInteger(opts.throughArchiveCount) || opts.throughArchiveCount < 0 || opts.throughArchiveCount > sourceArchive.length)) throw new Error("invalid-native-fork-boundary");
  const archive = opts.throughArchiveCount === undefined ? sourceArchive : sourceArchive.slice(0, opts.throughArchiveCount);
  const indices = opts.contextArchiveIndices;
  if (indices !== undefined && (opts.throughArchiveCount === undefined || indices.some((value, index) => !Number.isSafeInteger(value) || value < 0 || value >= archive.length || index > 0 && value <= indices[index - 1]!))) throw new Error("invalid-native-fork-context");
  const context = indices === undefined ? opts.throughArchiveCount === undefined ? sourceContext : archive : indices.map(index => archive[index]!);

  const title = opts.title !== undefined && opts.title.trim().length > 0
    ? opts.title.trim()
    : `${source.title} (fork)`;

  const created = createBranchSession(source, archive, {
    cwd: opts.targetCwd ?? opts.cwd,
    title,
    ...(opts.dataDir !== undefined ? { dataDir: opts.dataDir } : {}),
  });

  const handle = persistHistory(created, context, {
    archive,
    title,
    ...(source.provider !== undefined ? { provider: source.provider } : {}),
    ...(source.model !== undefined ? { model: source.model } : {}),
  });

  return { handle, source, messageCount: context.length, archiveCount: archive.length };
}

/** `request`: the full operator request the new title was shortened from, when it was (see `SessionSummary.request`). */
export function renameSession(handle: SessionHandle, title: string, request?: string): SessionHandle {
  handle = { ...handle, summary: readSummaryFile(path.join(handle.dir, "summary.json")) ?? handle.summary };
  const summary: SessionSummary = {
    ...handle.summary,
    title: title.trim().length > 0 ? title.trim() : handle.summary.title,
    ...(request !== undefined && request.trim().length > 0 ? { request: request.trim() } : {}),
    updatedAt: nowIso(),
  };
  writeSessionSummary(handle.dir, summary);
  return { summary, dir: handle.dir };
}

/**
 * Open or create a session. resumeId is resolved only inside the current project.
 */
export function openSession(opts: OpenSessionOptions): {
  handle: SessionHandle;
  history: NormalizedMessage[];
  archive: NormalizedMessage[];
  resumed: boolean;
  /**
   * Set when the session resumed WITHOUT its archive because the archive could
   * not be read. The resume succeeded and is not a lie about what it loaded:
   * a caller that ignores this reports a shorter history than the session has,
   * which is the one thing the transcript readers throw to prevent.
   */
  archiveDegraded?: string;
} {
  const cwd = opts.cwd;
  const dataDir = opts.dataDir;

  const loadHandle = (found: SessionSummary): {
    handle: SessionHandle;
    history: NormalizedMessage[];
    archive: NormalizedMessage[];
    resumed: true;
    archiveDegraded?: string;
  } => {
    const dir = sessionDirPath(resolveProjectRoot(cwd), found.id, dataDir);
    const handle: SessionHandle = { summary: found, dir };
    const history = loadContext(cwd, found.id, dataDir);
    let degraded: string | undefined;
    const archive = loadArchive(cwd, found.id, dataDir, (error) => {
      degraded = error.message;
    });
    return {
      handle,
      history,
      archive,
      resumed: true,
      ...(degraded !== undefined ? { archiveDegraded: degraded } : {}),
    };
  };

  if (opts.resumeId !== undefined && opts.resumeId.length > 0) {
    const found = findSession(cwd, opts.resumeId, dataDir);
    if (found === undefined) {
      throw new Error(
        `No session matching "${opts.resumeId}" in this project. ` +
          `Use \`keryx sessions list\` (sessions are per-project).`,
      );
    }
    return loadHandle(found);
  }

  if (opts.continueLast === true) {
    const last = latestSession(cwd, dataDir);
    if (last !== undefined) {
      return loadHandle(last);
    }
  }

  const handle = createSession({
    cwd,
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.parentSessionId !== undefined ? { parentSessionId: opts.parentSessionId } : {}),
  });
  return { handle, history: [], archive: [], resumed: false };
}

/** Export archive (preferred) as markdown. */
export function exportSessionMarkdown(cwd: string, sessionId: string, dataDir?: string): string {
  const summary = findSession(cwd, sessionId, dataDir);
  const id = summary?.id ?? sessionId;
  let degraded: string | undefined;
  const history = loadArchive(cwd, id, dataDir, (error) => {
    degraded = error.message;
  });
  const lines: string[] = [
    `# ${summary?.title ?? sessionId}`,
    `- id: \`${summary?.id ?? sessionId}\``,
    `- project: \`${summary?.projectPath ?? resolveProjectRoot(cwd)}\``,
    `- updated: ${summary?.updatedAt ?? ""}`,
    summary?.model !== undefined ? `- model: ${summary.provider ?? ""}/${summary.model}` : "",
    summary !== undefined
      ? `- context: ${summary.messageCount} · archive: ${summary.archiveMessageCount} · compact×${summary.compactCount}`
      : "",
    // In the document, not on stderr: an export is read later, by someone who
    // was not at the terminal, and "this is the whole conversation" is exactly
    // what they will assume of a file that does not say otherwise.
    degraded !== undefined
      ? `- **incomplete**: exported from the active context because the archive could not be read (${degraded})`
      : "",
    "---",
  ].filter((l) => l.length > 0);
  for (const m of history) {
    if (m.planNote !== undefined) continue;
    lines.push(`## ${m.role}`, "", m.content, "");
  }
  return lines.join("\n");
}
