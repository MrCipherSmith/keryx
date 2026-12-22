// The operator-side writer of `rights.json` (flow 541, task T9, R25, AC8).
//
// This is NOT part of the assistant process. The assistant decides from `rights.json` and never writes it
// (specification section 2). Two modules import this one, and rights-write.test.ts holds that: `keryx assistant
// rights set` (src/commands/assistant.ts), the operator's own command, and rights-tighten.ts, which can only set a
// class to `never` and runs only on the operator's press of a preference card's second button (ADR-0006).
//
// What a write guarantees:
//   - the document is validated by the loader's own rules (`parseRights`): a floor class or the
//     default set to `answer` is refused with the class named, and nothing is written;
//   - the new file never has a write bit, not even for an instant (config-dir.ts
//     `writeReadOnlyFileAtomic` sets 0444 on the temporary file before the rename), and it replaces an
//     old file that has no write bit either;
//   - `revision` is one above the file it replaces; any `revision` in the input, whatever its value, is dropped
//     before validation and replaced (review r1 F-030);
//   - read-modify-write of the revision holds a lock beside the file, so two writers cannot both
//     claim the same next revision;
//   - with `expectedRevision` (the revision the caller read), the write is conditional: inside that same
//     lock a file at any other revision is refused as `stale` and nothing is written, so a caller that
//     read revision N never replaces what another editor saved after it (review r1 F-011). 0 expects no
//     file, or one with no usable `revision`. Without it the write replaces whatever is there, as before;
//   - after the write the file is loaded back through `loadRights`, exactly as the running decider
//     loads it on its next request, and a file the loader would refuse is reported as a failure. That failure
//     carries `written: true`: the file is on disk, so the caller must not say that nothing was written (review r1 F-031).

import { isDefiniteAbsence, readConfigFile, writeReadOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { assistantRightsPath, ensureAssistantDir } from "./paths";
import { loadRights, parseRights, type LoadRightsResult } from "./rights";

/** An interactive command must not wait the default 15 s for a contended lock. */
const RIGHTS_LOCK_TIMEOUT_MS = 5_000;
/**
 * A crashed holder's lock is broken at once, by its pid, so a write does not fail for the whole stale window (review r1
 * F-065). A live holder's lock is never broken early: a short age threshold let a waiter overtake a slow holder, and
 * both then saved the same revision while one document was lost (flow 542 review, highload F-001). A lock that names
 * no pid keeps the default age rule.
 */
const RIGHTS_LOCK_OPTIONS = { timeoutMs: RIGHTS_LOCK_TIMEOUT_MS, breakDeadHolder: true } as const;

export type ReplaceRightsFailure = "invalid-json" | "refused" | "unreadable" | "busy" | "write-failed";

export type ReplaceRightsResult =
  | { ok: true; path: string; revision: number; rightsVersion: number }
  | { ok: false; reason: ReplaceRightsFailure; detail: string }
  /** The file was renamed into place and then failed the read-back: it is on disk, so "nothing was written" is untrue. */
  | { ok: false; reason: "write-failed"; detail: string; written: true }
  /** The file is no longer at the revision the caller read: another editor saved since. Nothing was written. */
  | { ok: false; reason: "stale"; detail: string; currentRevision: number; expectedRevision: number };

export interface ReplaceRightsOptions {
  /** The revision the caller read (0: no file, or one with no usable `revision`); any other revision on disk is `stale`. */
  readonly expectedRevision?: number;
  /** TEST SEAM, never set in production: the loader used for the read-back after the write. Default `loadRights`. */
  readonly loadBack?: (dir?: string) => LoadRightsResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The revision of the file on disk, read leniently: a file the loader refuses (writable, invalid) still
 * has a counter to climb above. 0 when the file is absent or carries no usable `revision`. A file that
 * exists and cannot be read is a failure, because the next revision could then go backwards.
 */
function revisionOnDisk(file: string): { ok: true; revision: number } | { ok: false; detail: string } {
  const read = readConfigFile(file);
  if (!read.ok) {
    return isDefiniteAbsence(read.reason) ? { ok: true, revision: 0 } : { ok: false, detail: `${file} cannot be read (${read.reason})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    // Not JSON: there is no counter in it to keep. The new file starts the count again at 1.
    return { ok: true, revision: 0 };
  }
  const revision = isRecord(raw) ? raw.revision : undefined;
  return { ok: true, revision: typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0 ? revision : 0 };
}

/** The document as written: the operator's keys in their order, with `revision` right after `version`. */
function withRevision(raw: Record<string, unknown>, revision: number): Record<string, unknown> {
  const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "revision"));
  return { version: rest.version, revision, ...rest };
}

function writeLocked(raw: Record<string, unknown>, file: string, dir: string | undefined, options: ReplaceRightsOptions): ReplaceRightsResult {
  const { expectedRevision } = options;
  const previous = revisionOnDisk(file);
  if (!previous.ok) return { ok: false, reason: "unreadable", detail: previous.detail };
  if (expectedRevision !== undefined && previous.revision !== expectedRevision) {
    return {
      ok: false,
      reason: "stale",
      currentRevision: previous.revision,
      expectedRevision,
      detail: `${file} is at revision ${previous.revision}, not revision ${expectedRevision} as expected: it changed since it was read`,
    };
  }
  const revision = previous.revision + 1;
  const doc = withRevision(raw, revision);
  const checked = parseRights(doc);
  if (!checked.ok) return { ok: false, reason: "refused", detail: checked.reason };
  try {
    writeReadOnlyFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`);
  } catch (error) {
    const code = isRecord(error) && typeof error.code === "string" ? ` (${error.code})` : "";
    return { ok: false, reason: "write-failed", detail: `${file} could not be written${code}` };
  }
  const loaded = (options.loadBack ?? loadRights)(dir);
  if (!loaded.ok) return { ok: false, reason: "write-failed", written: true, detail: `${file} was written but the assistant's loader refuses it: ${loaded.detail}` };
  if (loaded.rights.revision !== revision) {
    return { ok: false, reason: "write-failed", written: true, detail: `${file} was written but reads back at revision ${loaded.rights.revision ?? "none"}, not ${revision}` };
  }
  return { ok: true, path: file, revision, rightsVersion: loaded.rightsVersion };
}

/**
 * Replace `<assistant dir>/rights.json` with the JSON document `text`. Refused input, and a file that is not at
 * `options.expectedRevision` when one is given, writes nothing and leaves the old file exactly as it was.
 */
export function replaceRightsFile(text: string, dir?: string, options: ReplaceRightsOptions = {}): ReplaceRightsResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "invalid-json", detail: "the rights document is not valid JSON" };
  }
  if (!isRecord(raw)) return { ok: false, reason: "refused", detail: "rights.json must be a JSON object" };
  // The writer owns `revision`: the operator's own value, valid or not, is replaced, so it is not validated either.
  const document = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "revision"));
  const parsed = parseRights(document);
  if (!parsed.ok) return { ok: false, reason: "refused", detail: parsed.reason };
  const file = assistantRightsPath(dir);
  try {
    ensureAssistantDir(dir);
  } catch {
    return { ok: false, reason: "write-failed", detail: `the directory of ${file} could not be created` };
  }
  const result = withFileLock(`${file}.lock`, () => writeLocked(document, file, dir, options), RIGHTS_LOCK_OPTIONS);
  return result ?? { ok: false, reason: "busy", detail: `another write of ${file} holds its lock; try again` };
}
