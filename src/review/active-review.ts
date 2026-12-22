// The pointer to the review package whose orchestrator call log is being written (flow 454).
// `review start|attach` writes it, `review complete` removes it. It lives in the project's data
// directory and is not committed. It is honoured only while the manifest it names exists and is not
// closed, so a review that crashed leaves a stale pointer that records nothing.
//
// PAI-FKQQ3KWL96 / session isolation: when a session id is known, the binding is per-session under
// `sessions/<sessionId>.json`. A concurrent session in the same checkout must not record into, or
// adopt, another session's package via the legacy project-wide `active-review.json` pointer.

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const ACTIVE_REVIEW_DIR = path.join(".metaproject", "data", "review-active");
const POINTER_FILE = "active-review.json";
const SESSIONS_DIR = "sessions";
/** Session ids are UUIDs from the session store / ACP; refuse anything else as a path segment. */
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface ActiveReview {
  id: string;
  /** Absolute path of the package directory. */
  dir: string;
  startedAt: string;
  /** Flow 457: the token `review start` recorded; a CLI call carrying it in KERYX_REVIEW_CALLER_TOKEN is the orchestrator's. */
  callerToken?: string;
  /** The ACP / shell session that opened this binding; absent on pre-isolation pointers and CLI hosts with no session. */
  sessionId?: string;
}

function pointerPath(projectRoot: string): string {
  return path.join(projectRoot, ACTIVE_REVIEW_DIR, POINTER_FILE);
}

function sessionPointerPath(projectRoot: string, sessionId: string): string {
  return path.join(projectRoot, ACTIVE_REVIEW_DIR, SESSIONS_DIR, `${sessionId}.json`);
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function parsePointer(raw: string): ActiveReview | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<ActiveReview>;
    if (typeof parsed.id !== "string" || typeof parsed.dir !== "string" || typeof parsed.startedAt !== "string") return undefined;
    return {
      id: parsed.id,
      dir: parsed.dir,
      startedAt: parsed.startedAt,
      ...(typeof parsed.callerToken === "string" && parsed.callerToken !== "" ? { callerToken: parsed.callerToken } : {}),
      ...(typeof parsed.sessionId === "string" && SESSION_ID.test(parsed.sessionId) ? { sessionId: parsed.sessionId } : {}),
    };
  } catch {
    return undefined;
  }
}

async function readPointerFile(file: string): Promise<ActiveReview | undefined> {
  try {
    return parsePointer(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** Points the project at `packageDir`. Never throws: a review that cannot write its pointer is simply not recorded. */
export async function writeActiveReview(
  projectRoot: string,
  review: { id: string; dir: string; callerToken?: string | undefined; sessionId?: string | undefined },
  now: Date = new Date(),
): Promise<boolean> {
  try {
    const body: ActiveReview = {
      id: review.id,
      dir: path.resolve(projectRoot, review.dir),
      startedAt: now.toISOString(),
      ...(review.callerToken === undefined ? {} : { callerToken: review.callerToken }),
      ...(review.sessionId !== undefined && SESSION_ID.test(review.sessionId) ? { sessionId: review.sessionId } : {}),
    };
    const text = `${JSON.stringify(body)}\n`;
    // Project-wide pointer: completion-gate tie-break and CLI hosts without a session id.
    const file = pointerPath(projectRoot);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, { mode: 0o600 });
    if (body.sessionId !== undefined) {
      const sessionFile = sessionPointerPath(projectRoot, body.sessionId);
      await mkdir(path.dirname(sessionFile), { recursive: true });
      await writeFile(sessionFile, text, { mode: 0o600 });
    }
    return true;
  } catch {
    return false;
  }
}

/** Removes the pointer; with `id`, only when it names that review (another review may have taken over since). */
export async function clearActiveReview(projectRoot: string, id?: string): Promise<void> {
  try {
    const current = await readPointerFile(pointerPath(projectRoot));
    if (id !== undefined && current !== undefined && current.id !== id) return;
    const sessionId = current?.sessionId;
    await rm(pointerPath(projectRoot), { force: true });
    if (sessionId !== undefined) await rm(sessionPointerPath(projectRoot, sessionId), { force: true });
  } catch {
    // Nothing to clear, or nothing that can be cleared.
  }
}

/**
 * The package being recorded for this caller.
 *
 * - With `sessionId`: only that session's own binding. Never falls back to the project-wide pointer —
 *   another session's active review in the same checkout must not receive this session's calls
 *   (PAI-FKQQ3KWL96 attribution).
 * - Without `sessionId`: the legacy project-wide pointer (CLI / single-operator hosts).
 *
 * Returns undefined when there is no pointer, or one that names a missing/closed package, or one that leaves the project.
 */
export async function resolveActiveReview(projectRoot: string, sessionId?: string): Promise<ActiveReview | undefined> {
  const pointer =
    sessionId !== undefined && SESSION_ID.test(sessionId)
      ? await readPointerFile(sessionPointerPath(projectRoot, sessionId))
      : sessionId !== undefined
        ? undefined
        : await readPointerFile(pointerPath(projectRoot));
  if (pointer === undefined) return undefined;
  const dir = path.resolve(projectRoot, pointer.dir);
  if (!inside(projectRoot, dir)) return undefined;
  try {
    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as { status?: unknown };
    if (manifest.status === "closed") return undefined;
  } catch {
    return undefined;
  }
  return { ...pointer, dir };
}

/**
 * The project-wide pointer only — used by completion-gate as a tie-break among packages this session
 * already named. Never used to attribute tool calls for a session that has its own id.
 */
export async function resolveProjectActiveReview(projectRoot: string): Promise<ActiveReview | undefined> {
  return resolveActiveReview(projectRoot);
}

function sessionReleasedPath(projectRoot: string, sessionId: string): string {
  return path.join(projectRoot, ACTIVE_REVIEW_DIR, SESSIONS_DIR, `${sessionId}.released.json`);
}

/**
 * Clears this session's active-review binding and records that `reviewId` is released for the gate.
 * The package stays on disk (draft); the shell stops holding the session on it.
 */
export async function releaseSessionReview(
  projectRoot: string,
  review: { id: string; dir?: string | undefined; aliases?: readonly string[] | undefined },
  sessionId?: string,
): Promise<boolean> {
  try {
    const envSession = sessionId !== undefined && SESSION_ID.test(sessionId) ? sessionId : undefined;
    if (envSession !== undefined) {
      const current = await readPointerFile(sessionPointerPath(projectRoot, envSession));
      if (current === undefined || current.id === review.id) {
        await rm(sessionPointerPath(projectRoot, envSession), { force: true });
      }
      const file = sessionReleasedPath(projectRoot, envSession);
      await mkdir(path.dirname(file), { recursive: true });
      let ids: string[] = [];
      try {
        const parsed = JSON.parse(await readFile(file, "utf8")) as { ids?: unknown };
        if (Array.isArray(parsed.ids)) ids = parsed.ids.filter((id): id is string => typeof id === "string");
      } catch {
        ids = [];
      }
      const dirName = review.dir !== undefined ? path.basename(path.resolve(review.dir)) : undefined;
      // A Desktop review's id (review.json) beside the package's: the gate holds a session on the Desktop round too.
      for (const id of [review.id, dirName, ...(review.aliases ?? [])]) {
        if (id !== undefined && id !== "" && !ids.includes(id)) ids.push(id);
      }
      await writeFile(file, `${JSON.stringify({ ids, releasedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
    }
    await clearActiveReview(projectRoot, review.id);
    return true;
  } catch {
    return false;
  }
}

/**
 * The sessions whose own binding (`sessions/<id>.json`) names the review `reviewId` or the package `dir`. A release run
 * at the operator's terminal carries no session id; these are the sessions it releases.
 */
export async function sessionsBoundTo(projectRoot: string, review: { id: string; dir?: string | undefined }): Promise<string[]> {
  const dir = path.join(projectRoot, ACTIVE_REVIEW_DIR, SESSIONS_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const target = review.dir === undefined ? undefined : path.resolve(review.dir);
  const bound: string[] = [];
  for (const name of names.sort()) {
    const sessionId = name.endsWith(".json") && !name.endsWith(".released.json") ? name.slice(0, -".json".length) : undefined;
    if (sessionId === undefined || !SESSION_ID.test(sessionId)) continue;
    const pointer = await readPointerFile(path.join(dir, name));
    if (pointer === undefined) continue;
    if (pointer.id === review.id || (target !== undefined && path.resolve(projectRoot, pointer.dir) === target)) bound.push(sessionId);
  }
  return bound;
}

/** Review ids this session released; empty when the session has no release stamp. */
export async function sessionReleasedReviewIds(projectRoot: string, sessionId: string): Promise<ReadonlySet<string>> {
  if (!SESSION_ID.test(sessionId)) return new Set();
  try {
    const parsed = JSON.parse(await readFile(sessionReleasedPath(projectRoot, sessionId), "utf8")) as { ids?: unknown };
    if (!Array.isArray(parsed.ids)) return new Set();
    return new Set(parsed.ids.filter((id): id is string => typeof id === "string" && id !== ""));
  } catch {
    return new Set();
  }
}
