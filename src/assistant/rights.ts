// The rights file loader (flow 540, task T6, plan A1.3, R7, R8, R11, specification section 4).
//
// READ ONLY. This module has no function that writes `rights.json` and a test holds that: the file is
// written by the operator (and, from A3.2, by the operator-side writer), never by the assistant on its own.
//
// What the loader enforces:
//   - the file has no write bit (`mode & 0o222 === 0`); otherwise `{ok:false, reason:"writable"}`. The
//     limit is stated in specification section 2: the process runs as the operator's own user, so this
//     stops accidents and a model-driven write through the assistant's own tools, not a deliberate chmod.
//   - a floor class (or `"default"`) set to `answer` is rejected at load, as is an unknown class key, an
//     unknown top-level key and a value that is not one of the three rights.
//   - the default of every class is `suggest-only`; a missing file means exactly that.
//   - `rightsVersion` is derived from the file content hash, so a record names the file it was decided
//     under without anyone maintaining a counter.
//   - `revision` is the operator-facing counter (flow 541, R25): optional, a positive whole number. The
//     schema `version` stays 1. The operator-side writer (rights-write.ts) sets `revision` one above the
//     file it replaces; this loader only validates it.
//
// `effectiveRight` is what the policy uses. In phases A0 and A1 the right `answer` is loaded and
// validated but is treated as `suggest-only`: nothing is answered without a button press. A2 reads
// `grantedAnswer` to learn what the operator opened. `effectiveRight` also clamps floor classes, so a
// Rights object built by hand (not through `parseRights`) cannot open one either.

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { isDefiniteAbsence, readConfigFile } from "../lib/config-dir";
import { assistantRightsPath } from "./paths";
import { isFloorClass, isRequestClass, REQUEST_CLASSES, type RequestClass } from "./types";

export type Right = "never" | "suggest-only" | "answer";
const RIGHTS: readonly Right[] = ["never", "suggest-only", "answer"];

/** What the policy acts on in this phase. */
export type EffectiveRight = "never" | "suggest-only";

export type ClassRights = Partial<Record<RequestClass, Right>>;

export interface Rights {
  version: 1;
  /** The file's revision counter, bumped by every write through `keryx assistant rights set`. Absent: never written that way. */
  revision?: number;
  default: Exclude<Right, "answer">;
  classes: ClassRights;
  projects: Record<string, ClassRights>;
  breaker?: { consecutive: number; flood: number };
  deadlineSeconds?: number;
}

export function defaultRights(): Rights {
  return { version: 1, default: "suggest-only", classes: {}, projects: {} };
}

export type ParseRightsResult = { ok: true; rights: Rights } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseClassRights(raw: unknown, where: string): { ok: true; value: ClassRights } | { ok: false; reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: `${where} must be an object` };
  const value: ClassRights = {};
  for (const [key, right] of Object.entries(raw)) {
    if (!isRequestClass(key)) return { ok: false, reason: `${where}: unknown request class "${key}"` };
    if (typeof right !== "string" || !(RIGHTS as readonly string[]).includes(right)) {
      return { ok: false, reason: `${where}.${key} must be "never", "suggest-only" or "answer"` };
    }
    if (right === "answer" && isFloorClass(key)) {
      return { ok: false, reason: `${where}.${key} is a floor class and cannot be set to "answer"` };
    }
    value[key] = right as Right;
  }
  return { ok: true, value };
}

function positiveInt(value: unknown, where: string, max: number): { ok: true; value: number } | { ok: false; reason: string } {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) {
    return { ok: false, reason: `${where} must be a whole number from 1 to ${max}` };
  }
  return { ok: true, value };
}

/** Validate a parsed `rights.json`. Pure. */
export function parseRights(raw: unknown): ParseRightsResult {
  if (!isRecord(raw)) return { ok: false, reason: "rights.json must be a JSON object" };
  const extra = Object.keys(raw).find((key) => !["version", "revision", "default", "classes", "projects", "breaker", "deadlineSeconds"].includes(key));
  if (extra !== undefined) return { ok: false, reason: `rights.json: unknown key "${extra}"` };
  if (raw.version !== 1) return { ok: false, reason: "rights.json: version must be 1" };
  const rights = defaultRights();

  if (raw.revision !== undefined) {
    const parsed = positiveInt(raw.revision, "revision", Number.MAX_SAFE_INTEGER);
    if (!parsed.ok) return parsed;
    rights.revision = parsed.value;
  }

  if (raw.default !== undefined) {
    if (raw.default === "answer") return { ok: false, reason: 'rights.json: "default" cannot be "answer"' };
    if (raw.default !== "never" && raw.default !== "suggest-only") return { ok: false, reason: 'rights.json: "default" must be "never" or "suggest-only"' };
    rights.default = raw.default;
  }
  if (raw.classes !== undefined) {
    const parsed = parseClassRights(raw.classes, "classes");
    if (!parsed.ok) return parsed;
    rights.classes = parsed.value;
  }
  if (raw.projects !== undefined) {
    if (!isRecord(raw.projects)) return { ok: false, reason: "projects must be an object" };
    for (const [project, entry] of Object.entries(raw.projects)) {
      const parsed = parseClassRights(entry, `projects["${project}"]`);
      if (!parsed.ok) return parsed;
      rights.projects[project] = parsed.value;
    }
  }
  if (raw.breaker !== undefined) {
    if (!isRecord(raw.breaker)) return { ok: false, reason: "breaker must be an object" };
    const extraKey = Object.keys(raw.breaker).find((key) => key !== "consecutive" && key !== "flood");
    if (extraKey !== undefined) return { ok: false, reason: `breaker: unknown key "${extraKey}"` };
    const consecutive = positiveInt(raw.breaker.consecutive, "breaker.consecutive", 10_000);
    if (!consecutive.ok) return consecutive;
    const flood = positiveInt(raw.breaker.flood, "breaker.flood", 10_000);
    if (!flood.ok) return flood;
    rights.breaker = { consecutive: consecutive.value, flood: flood.value };
  }
  if (raw.deadlineSeconds !== undefined) {
    const parsed = positiveInt(raw.deadlineSeconds, "deadlineSeconds", 3_600);
    if (!parsed.ok) return parsed;
    rights.deadlineSeconds = parsed.value;
  }
  return { ok: true, rights };
}

export type LoadRightsResult =
  | { ok: true; rights: Rights; rightsVersion: number; source: "defaults" | "file" }
  | { ok: false; reason: "writable" | "invalid" | "unreadable"; detail: string };

/** A number derived from the file content, safe in a JSON record (the first 48 bits of its SHA-256). */
export function rightsVersionOf(text: string): number {
  return Number.parseInt(createHash("sha256").update(text).digest("hex").slice(0, 12), 16);
}

const NO_FILE_VERSION = 0;

/** Load `<assistant dir>/rights.json`. Absent means suggest-only everywhere; a writable file is refused. */
export function loadRights(dir?: string): LoadRightsResult {
  const file = assistantRightsPath(dir);
  let mode: number;
  try {
    mode = statSync(file).mode;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: true, rights: defaultRights(), rightsVersion: NO_FILE_VERSION, source: "defaults" };
    return { ok: false, reason: "unreadable", detail: "rights.json cannot be inspected" };
  }
  if ((mode & 0o222) !== 0) {
    return { ok: false, reason: "writable", detail: "rights.json has a write bit set; make it read-only (chmod 0444) and try again" };
  }
  const read = readConfigFile(file);
  if (!read.ok) {
    return isDefiniteAbsence(read.reason)
      ? { ok: true, rights: defaultRights(), rightsVersion: NO_FILE_VERSION, source: "defaults" }
      : { ok: false, reason: "unreadable", detail: `rights.json cannot be read (${read.reason})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return { ok: false, reason: "invalid", detail: "rights.json is not valid JSON" };
  }
  const parsed = parseRights(raw);
  if (!parsed.ok) return { ok: false, reason: "invalid", detail: parsed.reason };
  return { ok: true, rights: parsed.rights, rightsVersion: rightsVersionOf(read.text), source: "file" };
}

/** The right as written for `cls` in `project`: project override, then class, then default. */
function writtenRight(rights: Rights, cls: RequestClass, project?: string): Right {
  const override = project === undefined ? undefined : rights.projects[project]?.[cls];
  return override ?? rights.classes[cls] ?? rights.default;
}

/**
 * True when the file names `cls` as `suggest-only`, for `project` or for all. The file's `default` does not count: every
 * writer puts it there, so it says no more than having no file.
 */
export function namedSuggestOnly(rights: Rights, cls: RequestClass, project?: string): boolean {
  const override = project === undefined ? undefined : rights.projects[project]?.[cls];
  return (override ?? rights.classes[cls]) === "suggest-only";
}

/** True only when the operator opened `answer` for a class that is allowed to open. A floor class never is. */
export function grantedAnswer(rights: Rights, cls: RequestClass, project?: string): boolean {
  if (isFloorClass(cls) || !(REQUEST_CLASSES as readonly string[]).includes(cls)) return false;
  return writtenRight(rights, cls, project) === "answer";
}

/**
 * What the policy acts on. `answer` maps to `suggest-only` in this phase; anything that is not exactly
 * `never` is `suggest-only` too, so an unexpected value cannot widen anything.
 */
export function effectiveRight(rights: Rights, cls: RequestClass, project?: string): EffectiveRight {
  return writtenRight(rights, cls, project) === "never" ? "never" : "suggest-only";
}
