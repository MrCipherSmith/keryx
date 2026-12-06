import { fail } from "../domain";
import {
  LINE_MAX_DEPTH,
  RETENTION_DAYS_MAX,
  RETENTION_DAYS_MIN,
  type AppendRequest,
  type ContextRequest,
  type CreateSyncedSessionRequest,
  type ReplaceRequest,
  type SessionLine,
  type SessionVisibility,
  type SetVisibilityRequest,
  type SyncContextUpload,
  type SyncedSessionMeta,
  type UpdateHubSessionSyncSettingsRequest,
  type UpdateProjectSessionSyncSettingsRequest,
} from "./contract";

/**
 * Request-body validation of the synced-session routes. Every parser checks the
 * type of every field, bounds every string, accepts only safe non-negative
 * integers where a count is expected, and refuses unknown fields with 400
 * `invalid-request`. Line content is checked separately (`checkLines`) because
 * it has its own error code and its own place in the order of checks.
 */

type Json = Record<string, unknown>;

const ID_MAX = 200;
const LABEL_MAX = 500;
const PATH_MAX = 4096;
const TITLE_MAX = 2000;
const TEXT_MAX = 2000;
const DIGEST_MAX = 200;
const COUNT_KEYS_MAX = 64;
/** Top-level keys of an archive line the client must have removed before upload. */
const FORBIDDEN_LINE_KEYS: readonly string[] = ["reasoning", "spillPath"];

const invalid = (message: string): never => fail(400, "invalid-request", message);

function record(value: unknown, what: string, allowed: readonly string[]): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid(`${what} must be a JSON object`);
  const body = value as Json;
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra !== undefined) return invalid(`${what} has an unsupported field: ${extra.slice(0, 60)}`);
  return body;
}

function text(value: unknown, what: string, max: number, min = 1): string {
  if (typeof value !== "string" || value.length < min || value.length > max) return invalid(`${what} must be a string of ${min} to ${max} characters`);
  return value;
}

function count(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalid(`${what} must be a non-negative integer`);
  return value;
}

function flag(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") return invalid(`${what} must be true or false`);
  return value;
}

export function parseVisibility(value: unknown, what = "visibility"): SessionVisibility {
  if (value !== "private" && value !== "project") return invalid(`${what} must be private or project`);
  return value;
}

export function parseMeta(value: unknown): SyncedSessionMeta {
  const body = record(value, "meta", ["title", "provider", "model", "createdAt", "updatedAt", "messageCounts", "compactionCount", "parentSessionId", "restoredFrom", "git"]);
  if (body.messageCounts === null || typeof body.messageCounts !== "object" || Array.isArray(body.messageCounts)) invalid("messageCounts must be a JSON object");
  const counts = body.messageCounts as Json;
  if (Object.keys(counts).length > COUNT_KEYS_MAX) invalid("messageCounts has too many keys");
  const messageCounts: Record<string, number> = {};
  for (const [key, entry] of Object.entries(counts)) messageCounts[text(key, "messageCounts key", 100)] = count(entry, "messageCounts value");
  const git = record(body.git, "git", ["remote", "branch", "head", "dirty"]);
  const meta: SyncedSessionMeta = {
    title: text(body.title, "title", TITLE_MAX, 0),
    provider: text(body.provider, "provider", ID_MAX, 0),
    model: text(body.model, "model", ID_MAX, 0),
    createdAt: text(body.createdAt, "createdAt", 64),
    updatedAt: text(body.updatedAt, "updatedAt", 64),
    messageCounts,
    compactionCount: count(body.compactionCount, "compactionCount"),
    git: { remote: text(git.remote, "git.remote", TEXT_MAX, 0), branch: text(git.branch, "git.branch", LABEL_MAX, 0), head: text(git.head, "git.head", ID_MAX, 0), dirty: flag(git.dirty, "git.dirty") },
  };
  if (body.parentSessionId !== undefined) meta.parentSessionId = text(body.parentSessionId, "parentSessionId", ID_MAX);
  if (body.restoredFrom !== undefined) {
    const restored = record(body.restoredFrom, "restoredFrom", ["hubSessionId", "generation", "seq"]);
    meta.restoredFrom = { hubSessionId: text(restored.hubSessionId, "restoredFrom.hubSessionId", ID_MAX), generation: count(restored.generation, "restoredFrom.generation"), seq: count(restored.seq, "restoredFrom.seq") };
  }
  return meta;
}

/** The lines array as sent; its elements are checked by `checkLines` at their place in the order of checks. */
function lineList(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) return invalid(`${what} must be an array`);
  return value;
}

export type RawContextUpload = { contextVersion: number; lines: unknown[]; digest?: string };

function parseContext(value: unknown): RawContextUpload {
  const body = record(value, "context", ["contextVersion", "lines", "digest"]);
  const context: RawContextUpload = { contextVersion: count(body.contextVersion, "context.contextVersion"), lines: lineList(body.lines, "context.lines") };
  if (body.digest !== undefined) context.digest = text(body.digest, "context.digest", DIGEST_MAX);
  return context;
}

/** Whether `value` nests containers deeper than `remaining`; the recursion stops at that depth, so a hostile line cannot exhaust the stack. */
function nestsDeeperThan(value: unknown, remaining: number): boolean {
  if (value === null || typeof value !== "object") return false;
  if (remaining <= 0) return true;
  for (const child of Array.isArray(value) ? value : Object.values(value)) if (nestsDeeperThan(child, remaining - 1)) return true;
  return false;
}

/** 400 `invalid-request` for a line nested deeper than `LINE_MAX_DEPTH`. Run before anything serialises or canonicalises a line. */
export function checkLineDepth(lines: readonly unknown[], what: string): void {
  for (const [index, entry] of lines.entries()) {
    if (nestsDeeperThan(entry, LINE_MAX_DEPTH)) invalid(`${what}[${index}] is nested deeper than ${LINE_MAX_DEPTH} levels`);
  }
}

/** An archive or context line is a JSON object without the fields the client must have removed, nested at most `LINE_MAX_DEPTH` levels. */
export function checkLines(lines: readonly unknown[], what: string): SessionLine[] {
  checkLineDepth(lines, what);
  for (const [index, entry] of lines.entries()) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return fail(400, "forbidden-field", `${what}[${index}] must be a JSON object`);
    const key = FORBIDDEN_LINE_KEYS.find((name) => Object.hasOwn(entry, name));
    if (key !== undefined) return fail(400, "forbidden-field", `${what}[${index}] carries the ${key} field, which must be removed before upload`);
  }
  return lines as SessionLine[];
}

export function checkContext(context: RawContextUpload): SyncContextUpload {
  return { contextVersion: context.contextVersion, lines: checkLines(context.lines, "context.lines"), ...(context.digest === undefined ? {} : { digest: context.digest }) };
}

export type RawAppend = Omit<AppendRequest, "lines" | "context"> & { lines: unknown[]; context?: RawContextUpload };
export type RawReplace = Omit<ReplaceRequest, "lines" | "context"> & { lines: unknown[]; context: RawContextUpload };
export type RawContextRequest = Omit<ContextRequest, "context"> & { context: RawContextUpload };

export function parseCreate(value: unknown): CreateSyncedSessionRequest {
  const body = record(value, "Request", ["installationId", "localSessionId", "machineLabel", "projectPath", "meta", "visibility"]);
  return {
    installationId: text(body.installationId, "installationId", ID_MAX),
    localSessionId: text(body.localSessionId, "localSessionId", ID_MAX),
    machineLabel: text(body.machineLabel, "machineLabel", LABEL_MAX, 0),
    projectPath: text(body.projectPath, "projectPath", PATH_MAX, 0),
    meta: parseMeta(body.meta),
    ...(body.visibility === undefined ? {} : { visibility: parseVisibility(body.visibility) }),
  };
}

export function parseAppend(value: unknown): RawAppend {
  const body = record(value, "Request", ["operationId", "installationId", "expectedGeneration", "expectedNextSeq", "expectedPrefixDigest", "lines", "resultPrefixDigest", "context", "meta", "more"]);
  return {
    operationId: text(body.operationId, "operationId", ID_MAX),
    installationId: text(body.installationId, "installationId", ID_MAX),
    expectedGeneration: count(body.expectedGeneration, "expectedGeneration"),
    expectedNextSeq: count(body.expectedNextSeq, "expectedNextSeq"),
    expectedPrefixDigest: text(body.expectedPrefixDigest, "expectedPrefixDigest", DIGEST_MAX),
    lines: lineList(body.lines, "lines"),
    ...(body.resultPrefixDigest === undefined ? {} : { resultPrefixDigest: text(body.resultPrefixDigest, "resultPrefixDigest", DIGEST_MAX) }),
    ...(body.context === undefined ? {} : { context: parseContext(body.context) }),
    ...(body.meta === undefined ? {} : { meta: parseMeta(body.meta) }),
    ...(body.more === undefined ? {} : { more: flag(body.more, "more") }),
  };
}

export function parseReplace(value: unknown): RawReplace {
  const body = record(value, "Request", ["operationId", "installationId", "expectedGeneration", "lines", "resultPrefixDigest", "context", "meta", "more"]);
  return {
    operationId: text(body.operationId, "operationId", ID_MAX),
    installationId: text(body.installationId, "installationId", ID_MAX),
    expectedGeneration: count(body.expectedGeneration, "expectedGeneration"),
    lines: lineList(body.lines, "lines"),
    ...(body.resultPrefixDigest === undefined ? {} : { resultPrefixDigest: text(body.resultPrefixDigest, "resultPrefixDigest", DIGEST_MAX) }),
    context: parseContext(body.context),
    meta: parseMeta(body.meta),
    ...(body.more === undefined ? {} : { more: flag(body.more, "more") }),
  };
}

export function parseContextRequest(value: unknown): RawContextRequest {
  const body = record(value, "Request", ["operationId", "installationId", "expectedGeneration", "context"]);
  return {
    operationId: text(body.operationId, "operationId", ID_MAX),
    installationId: text(body.installationId, "installationId", ID_MAX),
    expectedGeneration: count(body.expectedGeneration, "expectedGeneration"),
    context: parseContext(body.context),
  };
}

export function parseSetVisibility(value: unknown): SetVisibilityRequest {
  return { visibility: parseVisibility(record(value, "Request", ["visibility"]).visibility) };
}

export function parseHubSettings(value: unknown): UpdateHubSessionSyncSettingsRequest {
  const body = record(value, "Request", ["enabled", "retentionDays"]);
  if (body.enabled === undefined && body.retentionDays === undefined) return invalid("Provide enabled or retentionDays");
  const update: UpdateHubSessionSyncSettingsRequest = {};
  if (body.enabled !== undefined) update.enabled = flag(body.enabled, "enabled");
  if (body.retentionDays !== undefined) {
    const days = body.retentionDays;
    if (days !== null && (typeof days !== "number" || !Number.isSafeInteger(days) || days < RETENTION_DAYS_MIN || days > RETENTION_DAYS_MAX))
      return invalid(`retentionDays must be null or an integer from ${RETENTION_DAYS_MIN} to ${RETENTION_DAYS_MAX}`);
    update.retentionDays = days;
  }
  return update;
}

export function parseProjectSettings(value: unknown): UpdateProjectSessionSyncSettingsRequest {
  return { enabled: flag(record(value, "Request", ["enabled"]).enabled, "enabled") };
}

/** An opaque query value of at most `max` characters, or `undefined` when absent. */
export function queryText(params: URLSearchParams, name: string, max: number): string | undefined {
  const values = params.getAll(name);
  if (values.length === 0) return undefined;
  const value = values[0]!;
  if (values.length > 1 || value.length < 1 || value.length > max) return invalid(`${name} must be one value of 1 to ${max} characters`);
  return value;
}

/** A non-negative integer query parameter, or `undefined` when absent. */
export function queryCount(params: URLSearchParams, name: string, min = 0): number | undefined {
  const values = params.getAll(name);
  if (values.length === 0) return undefined;
  const raw = values[0]!;
  const parsed = Number(raw);
  if (values.length > 1 || raw.trim() === "" || !Number.isSafeInteger(parsed) || parsed < min) return invalid(`${name} must be an integer of at least ${min}`);
  return parsed;
}
