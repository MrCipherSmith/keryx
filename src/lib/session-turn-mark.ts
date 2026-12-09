// A mark a surface leaves in a session directory while a turn of that session
// runs (hub-session-sync 5.2: a mid-turn checkpoint is never uploaded).
//
// A shell saves `context.jsonl` and `archive.jsonl` during a turn, so a reader
// that copies the session elsewhere at that moment copies a history that ends
// inside a turn. The surface writes the mark before the turn starts and removes
// it when the turn has settled; a reader asks `sessionTurnOpen` first.
//
// The mark names its writer's process and the directory it was written for. A
// mark whose writer is gone (a killed shell) or that was copied with the
// directory to another place counts as absent, so a stale mark never holds a
// session back for good.
//
// Every function here is best-effort: a mark that cannot be written, read or
// removed never fails the turn or the reader.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SESSION_TURN_MARK_FILE = "turn-open.json";

interface TurnMark {
  pid: number;
  dir: string;
  startedAt: string;
}

function markPath(sessionDir: string): string {
  return path.join(sessionDir, SESSION_TURN_MARK_FILE);
}

function readMark(sessionDir: string): TurnMark | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(markPath(sessionDir), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { pid, dir, startedAt } = parsed as Record<string, unknown>;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined;
    if (typeof dir !== "string" || typeof startedAt !== "string") return undefined;
    return { pid, dir, startedAt };
  } catch {
    return undefined;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    // The process exists and belongs to another user: alive.
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** States that a turn of the session in `sessionDir` runs in this process. */
export function markSessionTurnOpen(sessionDir: string, now: () => string = () => new Date().toISOString()): void {
  try {
    const mark: TurnMark = { pid: process.pid, dir: path.resolve(sessionDir), startedAt: now() };
    writeFileSync(markPath(sessionDir), `${JSON.stringify(mark)}\n`, { mode: 0o600 });
  } catch {
    // Best-effort: without the mark a reader behaves as it did before the mark existed.
  }
}

/** Removes this process's mark; a mark another process wrote is left alone. */
export function clearSessionTurnOpen(sessionDir: string): void {
  try {
    const mark = readMark(sessionDir);
    if (mark !== undefined && mark.pid !== process.pid && processAlive(mark.pid)) return;
    rmSync(markPath(sessionDir), { force: true });
  } catch {
    // Best-effort: a mark left behind stops counting when this process ends.
  }
}

/** Whether a live process has a turn of the session in `sessionDir` running. */
export function sessionTurnOpen(sessionDir: string): boolean {
  const mark = readMark(sessionDir);
  return mark !== undefined && mark.dir === path.resolve(sessionDir) && processAlive(mark.pid);
}

/**
 * One surface's view of the mark: `open` at a turn's start, `close` when it has
 * settled. It remembers the directory it marked, so a session switch between
 * the two still clears the right one.
 */
export function sessionTurnMarker(): { open: (sessionDir: string | undefined) => void; close: () => void } {
  let marked: string | undefined;
  const close = (): void => {
    if (marked === undefined) return;
    clearSessionTurnOpen(marked);
    marked = undefined;
  };
  return {
    open: (sessionDir) => {
      close();
      if (sessionDir === undefined) return;
      markSessionTurnOpen(sessionDir);
      marked = sessionDir;
    },
    close,
  };
}
