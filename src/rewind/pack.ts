// Packing for the rewind shadow repos. Snapshots are written with gc off, so every object stays a loose file.
//
// What runs here never deletes a reachable object: `git repack -d -l` removes a loose object only once a pack holds it,
// and the consolidation form keeps unreachable objects too (`--keep-unreachable`). git allows both beside new object
// writes, so the shadow lock is for order (no `git prune` beside a repack), and a snapshot never waits long for it.

import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type FileLockOptions, tryAcquireFileLock, withFileLockAsync } from "../lib/file-lock";
import { HARDENING, shadowEnv } from "./shadow";

/** Entries in `objects/17` that trigger a pack after a snapshot: ~2000 loose objects (git's own `gc.auto` estimate). */
export const PACK_SNAPSHOT_FANOUT = 8;
/** The same for a session that closed or sits idle: ~256 loose objects. */
export const PACK_IDLE_FANOUT = 1;
/** Above this many packs, one repack folds them together. */
export const PACK_CONSOLIDATE_PACKS = 20;
export const PACK_COOLDOWN_MS = 10 * 60_000;
export const PACK_BACKLOG_INTERVAL_MS = 10 * 60_000;
export const PACK_BACKLOG_REPACK_MS = 7 * 24 * 60 * 60_000;
export const PACK_BACKLOG_PER_RUN = 1;
export const PACK_ENV = "KERYX_REWIND_PACK";

/** A repack may run for minutes on a big store; a dead holder is broken at once, so age is only the last resort. */
const LOCK: FileLockOptions = { staleMs: 60 * 60_000, breakDeadHolder: true };
const SNAPSHOT_WAIT_MS = 250;
const TEMP_STALE_MS = 24 * 60 * 60_000;
const LIMITS = ["-c", "pack.threads=1", "-c", "pack.windowMemory=32m", "-c", "pack.deltaCacheSize=16m", "-c", "core.packedGitLimit=128m", "-c", "core.fsync=pack,pack-metadata", "-c", "repack.writeBitmaps=false"];

export interface PackRun {
  rewindDir: string;
  /** Exit code of the repack; `null` when it could not start or was killed. */
  done: Promise<number | null>;
}

export function shadowLockPath(rewindDir: string): string {
  return path.join(rewindDir, "shadow.lock");
}

/**
 * Runs a snapshot, listing or restore under the shadow lock. When a repack still holds it after a short wait, the work
 * runs anyway with `exclusive: false`, and must then skip `git prune`.
 */
export async function withShadowLock<T>(rewindDir: string, work: (exclusive: boolean) => Promise<T>): Promise<T> {
  const held = await withFileLockAsync(shadowLockPath(rewindDir), async () => ({ value: await work(true) }), { ...LOCK, timeoutMs: SNAPSHOT_WAIT_MS });
  return held === null ? work(false) : held.value;
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function ageMs(file: string): number {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat === undefined ? Number.POSITIVE_INFINITY : Date.now() - stat.mtimeMs;
}

function looseFanout(rewindDir: string): number {
  return names(path.join(rewindDir, "shadow.git", "objects", "17")).length;
}

const stampPath = (rewindDir: string): string => path.join(rewindDir, "pack.stamp");

function disabled(): boolean {
  return (process.env[PACK_ENV] ?? "").trim().toLowerCase() === "off";
}

/**
 * Starts a detached, low-priority repack of one shadow repo and returns at once; it outlives this process. Returns
 * `undefined` when there is nothing to do or the repo is in use. Synchronous and never throws, so an exit hook can call it.
 */
export function schedulePack(rewindDir: string, options: { minFanout: number; cooldownMs: number }): PackRun | undefined {
  try {
    if (disabled() || looseFanout(rewindDir) < options.minFanout || ageMs(stampPath(rewindDir)) < options.cooldownMs) return undefined;
    const lock = tryAcquireFileLock(shadowLockPath(rewindDir), { ...LOCK, createDir: false });
    if (lock === null) return undefined;
    try {
      const gitDir = path.join(rewindDir, "shadow.git");
      const packDir = path.join(gitDir, "objects", "pack");
      const files = names(packDir);
      // Left by a repack that was killed; nothing refers to them.
      for (const name of files) if (name.startsWith("tmp_") && ageMs(path.join(packDir, name)) > TEMP_STALE_MS) rmSync(path.join(packDir, name), { force: true });
      const all = files.filter((name) => name.endsWith(".pack")).length >= PACK_CONSOLIDATE_PACKS ? ["-a", "--keep-unreachable"] : [];
      const git = ["git", ...HARDENING, ...LIMITS, "repack", ...all, "-d", "-l", "-q"];
      const [command, ...args] = process.platform === "win32" ? git : ["nice", "-n", "19", ...git];
      writeFileSync(stampPath(rewindDir), "");
      // The work tree may be gone for an old session; the repo stands in for it.
      const child = spawn(command!, args, { cwd: gitDir, env: shadowEnv({ gitDir, workTree: gitDir }), detached: true, stdio: "ignore" });
      const done = new Promise<number | null>((resolve) => {
        const finish = (code: number | null): void => {
          lock.release();
          resolve(code);
        };
        child.once("error", () => finish(null));
        child.once("exit", finish);
      });
      if (child.pid !== undefined) lock.handOver(child.pid);
      child.unref();
      return { rewindDir, done };
    } catch {
      lock.release();
      return undefined;
    }
  } catch {
    return undefined;
  }
}

export function scheduleSnapshotPack(rewindDir: string): PackRun | undefined {
  return schedulePack(rewindDir, { minFanout: PACK_SNAPSHOT_FANOUT, cooldownMs: PACK_COOLDOWN_MS });
}

export function schedulePackOnSessionClose(session: string): PackRun | undefined {
  return schedulePack(path.join(session, "rewind"), { minFanout: PACK_IDLE_FANOUT, cooldownMs: PACK_COOLDOWN_MS });
}

/**
 * Packs at most {@link PACK_BACKLOG_PER_RUN} idle sessions under `sessionsRoot` (`<project>/<session>/rewind`), the
 * ones with the most loose objects first, at most once per interval across processes. Deletes no session data.
 */
export function packBacklog(sessionsRoot: string): PackRun[] {
  try {
    const stamp = path.join(sessionsRoot, ".rewind-pack-sweep");
    if (disabled() || ageMs(stamp) < PACK_BACKLOG_INTERVAL_MS) return [];
    writeFileSync(stamp, "");
    const candidates: { dir: string; fanout: number }[] = [];
    for (const project of names(sessionsRoot)) {
      for (const session of names(path.join(sessionsRoot, project))) {
        const base = path.join(sessionsRoot, project, session);
        const dir = path.join(base, "rewind");
        const fanout = looseFanout(dir);
        // A fresh lease heartbeat means the session is open.
        const lease = path.join(base, "active.lease", "owner.json");
        if (fanout >= PACK_IDLE_FANOUT && ageMs(stampPath(dir)) >= PACK_BACKLOG_REPACK_MS && !(existsSync(lease) && ageMs(lease) < 60_000)) candidates.push({ dir, fanout });
      }
    }
    const runs: PackRun[] = [];
    for (const candidate of candidates.sort((left, right) => right.fanout - left.fanout)) {
      if (runs.length >= PACK_BACKLOG_PER_RUN) break;
      const run = schedulePack(candidate.dir, { minFanout: PACK_IDLE_FANOUT, cooldownMs: PACK_BACKLOG_REPACK_MS });
      if (run !== undefined) runs.push(run);
    }
    return runs;
  } catch {
    return [];
  }
}

/** {@link packBacklog} after session start-up, on a timer that does not hold the process open. */
export function scheduleBacklogPack(sessionsRoot: string): void {
  setTimeout(() => packBacklog(sessionsRoot), 2_000).unref();
}
