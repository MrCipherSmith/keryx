// One exclusive-lock helper for the user-global config directory.
//
// Extracted verbatim from `withRegistryLock` in `src/lib/project-registry.ts`
// (flow 127), which is where its behaviour was worked out over several review
// rounds — the nonce, the deadline checked before the stale branch, and the
// "only remove the lock if it is still ours" rule each closed a real defect.
//
// It moved here because `keryx serve` needs the same serialization for its
// credential store: `issue` is a check-then-write, and two concurrent
// `keryx serve token issue` runs each printed a token to their operator while
// only the last one to write actually worked. A second copy of a lock this
// subtle would be a second place to get it wrong.
//
// Atomic writes prevent a TORN file. They do nothing about a LOST update, and
// read-modify-write is exactly the shape that loses one. That distinction is
// the reason this exists.

import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import path from "node:path";

/** How long a lock may be held before it is treated as abandoned. */
export const LOCK_STALE_MS = 10_000;

/**
 * Total time to wait for a contended lock before giving up.
 *
 * Deliberately LONGER than {@link LOCK_STALE_MS}: with the shorter value a
 * caller gave up before a genuinely crashed holder's lock became breakable, so
 * every write failed for a window instead of waiting it out.
 */
export const LOCK_TIMEOUT_MS = 15_000;

function sleepSync(ms: number): void {
  const bunSleep = (globalThis as { Bun?: { sleepSync?: (ms: number) => void } }).Bun?.sleepSync;
  if (typeof bunSleep === "function") {
    bunSleep(ms);
    return;
  }
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // Busy-wait fallback; the critical section is a few file operations long.
  }
}

export interface FileLockOptions {
  onWaiting?: ((message: string) => void) | undefined;
  waitingMessage?: string;
  /** Override {@link LOCK_TIMEOUT_MS} — a caller on an interactive path must not wait 15s. */
  timeoutMs?: number;
  /**
   * Override {@link LOCK_STALE_MS}. Age is the only evidence for this rule: the holder never refreshes its lock, so a
   * holder still at work past `staleMs` loses the lock. Do not lower it to break a crashed holder sooner; use
   * {@link breakDeadHolder}, which never overtakes a live one.
   */
  staleMs?: number;
  /**
   * Break a lock at once, before `staleMs`, when its holder is provably gone: the lock names the holder's pid and host,
   * the host is this one, and no process with that pid exists (flow 542 review, highload F-001; r1 F-065). A holder that is
   * alive, on another host, or a lock that names no pid (one an older keryx took) keeps the age rule above. Default
   * `false`: the lock is broken by age alone, as before.
   */
  breakDeadHolder?: boolean;
  /**
   * `false`: the lock's directory must already exist and is never created. A
   * missing directory throws its ENOENT at once instead of being waited out —
   * for a lock inside a directory another process may delete (a session moved
   * to the trash), which taking the lock must not bring back. Default `true`.
   */
  createDir?: boolean;
  /**
   * TEST SEAM, never set in production: called after a lock was judged stale and before it is broken, where another
   * waiter may interleave. Tests inject a rival's take-over there instead of relying on timing.
   */
  raceHook?: (point: "stale-judged") => void;
}

/**
 * What a waiter judged about a contended lock: abandoned by age, or held by a process that no longer exists (the lock
 * body that named it).
 */
type StaleJudgement =
  | { readonly kind: "age"; readonly dev: number; readonly ino: number; readonly mtimeMs: number; readonly staleMs: number }
  | { readonly kind: "dead-holder"; readonly dev: number; readonly ino: number; readonly mtimeMs: number; readonly body: string };

/** Whether the lock moved aside is still the one judged, and still breakable. */
function stillJudged(aside: string, judged: StaleJudgement): boolean {
  const moved = statSync(aside);
  // dev+ino alone is not an identity: Linux hands a just-freed inode number straight to the next file created, so a
  // rival's fresh lock routinely carries the stale lock's inode. The judged lock is also the one with the judged
  // mtime, and it is still stale; a fresh lock fails both. (ctime is no witness: the rename itself updates it.)
  if (moved.dev !== judged.dev || moved.ino !== judged.ino || moved.mtimeMs !== judged.mtimeMs) return false;
  if (judged.kind === "age") return Date.now() - moved.mtimeMs > judged.staleMs;
  // The body carries the dead holder's nonce, which no other lock ever has.
  return readFileSync(aside, "utf8") === judged.body;
}

/**
 * Break the lock judged stale, and only that one (flow 520 T16 B4, the file form of `moveLeaseAside` in `src/lib/fs.ts`).
 * Between the judgement and the removal another waiter may already have broken the same stale lock and taken a fresh
 * one; a blind delete would remove that live lock and let a second holder in. So the lock is renamed aside, and only
 * the file judged stale is deleted. Anything else is put back with an exclusive link, which never replaces a lock
 * created meanwhile.
 *
 * Remaining window, as in the lease: a third waiter whose exclusive create lands on the empty path between the rename
 * and the link-back. The link-back then fails and the moved lock is dropped; its holder's release sees another nonce
 * and leaves the path alone. It needs three waiters on one stale lock inside a few file operations.
 */
function breakStaleLock(lockPath: string, judged: StaleJudgement): void {
  const aside = `${lockPath}.aside.${process.pid}.${randomUUID()}`;
  try {
    renameSync(lockPath, aside);
  } catch {
    return; // Someone else already broke or released it.
  }
  try {
    if (!stillJudged(aside, judged)) linkSync(aside, lockPath);
  } catch {
    // The link-back lost to a lock created meanwhile (see the remaining window above).
  }
  rmSync(aside, { force: true });
}

/** This process's host, as a lock body names it. */
const HOST = hostname();

/**
 * The body a holder writes into its lock: its nonce, its pid and its host, one per line. The nonce alone decides
 * ownership on release; the pid and host let a waiter see that the holder is gone ({@link deadHolderBody}).
 */
function lockBody(nonce: string): string {
  return `${nonce}\n${process.pid}\n${HOST}`;
}

/** Whether no process with `pid` exists here. Anything but ESRCH (EPERM: it exists under another user) counts as alive. */
function processGone(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * The lock's body when it names a holder on this host whose process no longer exists; `undefined` otherwise: a body
 * with no pid (an older keryx, or a holder between its create and its write), another host, or a live pid. A reused
 * pid reads as alive, so the mistake this can make is to wait, never to break a live holder's lock.
 */
function deadHolderBody(lockPath: string): string | undefined {
  let body: string;
  try {
    body = readFileSync(lockPath, "utf8");
  } catch {
    return undefined;
  }
  const [nonce, pidText, host] = body.split("\n");
  if (nonce === undefined || nonce.length === 0 || pidText === undefined || host !== HOST || !/^[1-9]\d*$/.test(pidText)) return undefined;
  const pid = Number(pidText);
  return Number.isSafeInteger(pid) && processGone(pid) ? body : undefined;
}

/**
 * One attempt to take the lock at a time, shared by the synchronous and the
 * asynchronous waits so both keep the same rules: exclusive create, a nonce,
 * the deadline checked before the stale branch, and stale takeover.
 */
class LockAttempt {
  // A nonce identifies THIS holder. Without it, a holder whose critical section
  // ran past the stale threshold has its lock broken by someone else and then
  // deletes the new holder's lock in its own `finally` — letting a third caller
  // in while the second is still inside, which is the lost update the lock
  // exists to prevent.
  private readonly nonce = randomUUID();
  /** What this holder writes into the lock, and what its release looks for. */
  private body = lockBody(this.nonce);
  private readonly started = Date.now();
  private readonly deadline: number;
  private readonly staleMs: number;
  private announced = false;

  constructor(private readonly lockPath: string, private readonly options: FileLockOptions) {
    this.deadline = this.started + (options.timeoutMs ?? LOCK_TIMEOUT_MS);
    this.staleMs = options.staleMs ?? LOCK_STALE_MS;
  }

  /**
   * Creates the lock's directory unless `createDir` is false; false when it
   * cannot be made. With `createDir: false` it does not look: a missing
   * directory surfaces as ENOENT from the first {@link step}.
   */
  prepare(): boolean {
    if (this.options.createDir === false) return true;
    try {
      mkdirSync(path.dirname(this.lockPath), { recursive: true, mode: 0o700 });
      return true;
    } catch {
      return false;
    }
  }

  /** The held lock's handle, `null` to pause and retry, or `"timeout"`. */
  step(): number | null | "timeout" {
    // The deadline is checked FIRST, before the stale branch. Checking it only
    // in the contended branch meant an unremovable stale lock (read-only or
    // root-owned config dir) spun forever at full CPU instead of degrading to a
    // reported write failure.
    if (Date.now() > this.deadline) return "timeout";
    let handle: number | null = null;
    try {
      handle = openSync(this.lockPath, "wx", 0o600);
      writeFileSync(handle, this.body, { encoding: "utf8" });
      return handle;
    } catch (error) {
      if (handle !== null) {
        // The open succeeded but the nonce did not land. Holding it would run the
        // critical section holding a lock whose contents can never match, so the
        // release would decline to remove it and every other caller would wait
        // out the stale window. Drop it and retry cleanly.
        closeSync(handle);
        rmSync(this.lockPath, { force: true });
      }
      if (this.options.createDir === false && (error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    }
    const seen = statSync(this.lockPath, { throwIfNoEntry: false });
    const judged = seen === undefined ? undefined : this.judge(seen);
    if (judged !== undefined) {
      this.options.raceHook?.("stale-judged");
      try {
        breakStaleLock(this.lockPath, judged);
      } catch {
        // Someone else broke it first, or we cannot remove it at all; either
        // way pause and retry until the deadline rather than spinning.
      }
    }
    // A crashed holder costs the next caller the full stale window, and an
    // unwritable config dir costs the whole timeout. Silence for that long
    // reads as a hang, so say what is happening once.
    if (!this.announced && Date.now() - this.started > 1_000) {
      this.announced = true;
      this.options.onWaiting?.(this.options.waitingMessage ?? "waiting for a keryx config lock…");
    }
    return null;
  }

  /** The contended lock as breakable, or `undefined` while it must be waited on. */
  private judge(seen: { dev: number; ino: number; mtimeMs: number }): StaleJudgement | undefined {
    const identity = { dev: seen.dev, ino: seen.ino, mtimeMs: seen.mtimeMs };
    if (Date.now() - seen.mtimeMs > this.staleMs) return { kind: "age", ...identity, staleMs: this.staleMs };
    if (this.options.breakDeadHolder !== true) return undefined;
    const body = deadHolderBody(this.lockPath);
    return body === undefined ? undefined : { kind: "dead-holder", ...identity, body };
  }

  /** Name another process as the holder, so `breakDeadHolder` frees the lock when that process ends. */
  handOver(pid: number): void {
    const body = `${this.nonce}\n${pid}\n${HOST}`;
    const next = `${this.lockPath}.next.${this.nonce}`;
    writeFileSync(next, body, { encoding: "utf8", mode: 0o600 });
    renameSync(next, this.lockPath);
    this.body = body;
  }

  release(handle: number): void {
    try {
      closeSync(handle);
    } catch {
      // already closed
    }
    // Only remove the lock if it is still OURS. If it was broken as stale and
    // retaken, the file now holds someone else's nonce and must be left alone.
    try {
      if (readFileSync(this.lockPath, "utf8") === this.body) {
        rmSync(this.lockPath, { force: true });
      }
    } catch {
      // Gone already, or unreadable; a leftover goes stale and is broken above.
    }
  }
}

/** Pause between attempts on a contended lock. */
export const LOCK_RETRY_MS = 15;

/**
 * Run `fn` while holding an exclusive lock at `lockPath`.
 *
 * A lock older than {@link LOCK_STALE_MS} is treated as abandoned — a process
 * killed mid-write must not wedge every future write. With `breakDeadHolder`, a
 * lock whose holder's process is gone is broken at once instead.
 *
 * Returns `null` when the lock could not be taken in time (or, by default, its
 * directory could not be created), which callers surface as a write failure
 * rather than a throw. With `createDir: false` a missing directory is not
 * waited out: its ENOENT is thrown at once. `waitingMessage` is emitted once
 * through `onWaiting` when the wait becomes long enough to look like a hang.
 *
 * The wait blocks the thread; a long-lived server with other work on its event
 * loop uses {@link withFileLockAsync}, which takes the same lock.
 */
export function withFileLock<T>(lockPath: string, fn: () => T, options: FileLockOptions = {}): T | null {
  const attempt = new LockAttempt(lockPath, options);
  if (!attempt.prepare()) return null;
  let handle = attempt.step();
  while (handle === null) {
    sleepSync(LOCK_RETRY_MS);
    handle = attempt.step();
  }
  if (handle === "timeout") return null;
  try {
    return fn();
  } finally {
    attempt.release(handle);
  }
}

/**
 * {@link withFileLock} with a wait that yields to the event loop between
 * attempts. The lock file, nonce, stale rule and timeout are the same, so a
 * synchronous holder in another process excludes this one and the reverse.
 * Resolves `null` when the lock could not be taken, and rejects with ENOENT
 * for a missing directory under `createDir: false`, as withFileLock throws it.
 */
export async function withFileLockAsync<T>(lockPath: string, fn: () => T | Promise<T>, options: FileLockOptions = {}): Promise<T | null> {
  const attempt = new LockAttempt(lockPath, options);
  if (!attempt.prepare()) return null;
  let handle = attempt.step();
  while (handle === null) {
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    handle = attempt.step();
  }
  if (handle === "timeout") return null;
  try {
    return await fn();
  } finally {
    attempt.release(handle);
  }
}

export interface HeldFileLock {
  /** Pass the lock to a child process; it is free again once that process is gone (or on {@link release}). */
  handOver(pid: number): void;
  release(): void;
}

/**
 * One try for the lock, no wait: `null` when someone holds it. A stale or dead holder is broken first. For a holder
 * whose critical section is another process.
 */
export function tryAcquireFileLock(lockPath: string, options: FileLockOptions = {}): HeldFileLock | null {
  const attempt = new LockAttempt(lockPath, options);
  if (!attempt.prepare()) return null;
  let handle = attempt.step();
  if (handle === null) handle = attempt.step();
  if (handle === null || handle === "timeout") return null;
  const held = handle;
  return { handOver: (pid) => attempt.handOver(pid), release: () => attempt.release(held) };
}
