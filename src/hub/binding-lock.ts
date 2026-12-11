import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * A lock file for the read-modify-write of one small local file by several keryx processes of one user.
 *
 * What it does not cover:
 * - Processes that do not share a process-id space (containers or sandboxes that mount the same checkout and config
 *   directory): a holder's id names nothing, or somebody else, on the other side, so a live holder there is judged
 *   gone and taken over at once instead of after the stale age. The holder's own check before it writes
 *   (`FileLock.assertHeld`) still stops the second write; the wait is what is lost.
 * - Work done before the lock is taken. `keryx hub pull --apply` computes its list of changes and its refusals
 *   first and takes the lock only to apply them, so two pulls at once on one checkout each decide on the state the
 *   other is about to change. The lock keeps their binding writes apart, not their decisions.
 * - A holder stopped exactly between its ownership check and its write for longer than the stale age. The window is
 *   one file call wide; nothing on a plain file system closes it.
 */

/**
 * A lock this old was left behind even when a process with the holder's id runs: process ids are reused. A holder
 * that works for longer keeps its lock fresh (see `withFileLock`), so age alone never takes a lock from live work.
 */
export const BINDING_LOCK_STALE_MS = 30_000;
/**
 * How long a writer waits for the lock before it gives up. Longer than the stale age on purpose: a lock left by a
 * process whose id another process now has is taken over inside the wait instead of refusing every write until then.
 */
export const BINDING_LOCK_WAIT_MS = 45_000;
/** A guard is held for a few file calls; one older than this was left by a crash. */
const GUARD_STALE_MS = 5_000;
const RETRY_MS = 15;
/** How long a release keeps trying to get the guard before it leaves its lock to be judged abandoned. */
const RELEASE_WAIT_MS = 2 * GUARD_STALE_MS;

/**
 * The time a lock reads and waits on. The real clock is the default; a test passes its own to move time without
 * waiting for it. `every` runs `tick` repeatedly until the returned function is called; a clock that drives it may
 * wait for the promise `tick` returns.
 */
export type FileLockClock = {
    now(): number;
    sleep(ms: number): Promise<void>;
    every(tick: () => void | Promise<void>, ms: number): () => void;
};

const realClock: FileLockClock = {
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    every(tick, ms) {
        const timer = setInterval(() => { void tick(); }, ms);
        timer.unref();
        return () => clearInterval(timer);
    },
};

export type FileLockOptions = { waitMs?: number; staleMs?: number; clock?: FileLockClock };

/** Thrown when the lock stayed held for the whole wait. */
export class FileLockBusyError extends Error {
    constructor(readonly path: string) {
        super("The Hub connection binding is being changed by another keryx process; try again.");
        this.name = "FileLockBusyError";
    }
}

/** Thrown by `FileLock.assertHeld` when the lock was taken over while its holder was not running. Nothing was written. */
export class FileLockLostError extends Error {
    constructor(readonly path: string) {
        super("The Hub connection binding lock was taken over while this keryx process was paused; nothing was written, try again.");
        this.name = "FileLockLostError";
    }
}

/** What the work inside a lock is given. */
export type FileLock = {
    /**
     * Throws `FileLockLostError` unless the lock file still is this holder's. A holder calls it right before it
     * writes what the lock guards: a machine that slept past the stale age wakes up with its lock taken over, and
     * its write would land on top of the new holder's.
     */
    assertHeld(): Promise<void>;
};

/** A lock or guard file as one read found it. */
type Found = { content: string; modified: number };

const code = (error: unknown): string | undefined =>
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
const pause = (clock: FileLockClock) => clock.sleep(RETRY_MS);

function processRuns(pid: unknown): boolean {
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (error) { return code(error) === "EPERM"; }
}

/** Exclusive create: true when this call made the file. */
async function create(path: string, content: string): Promise<boolean> {
    try { await writeFile(path, content, { flag: "wx", mode: 0o600 }); return true; }
    catch (error) {
        if (code(error) === "EEXIST") return false;
        throw error;
    }
}

async function find(path: string): Promise<Found | undefined> {
    try { return { content: await readFile(path, "utf8"), modified: (await stat(path)).mtimeMs }; }
    catch (error) {
        if (code(error) === "ENOENT") return undefined;
        throw error;
    }
}

/** Whether a lock was left behind: its holder is gone, or it is older than a holder lets it get. */
function abandoned(lock: Found, staleMs: number, clock: FileLockClock): boolean {
    if (clock.now() - lock.modified >= staleMs) return true;
    let pid: unknown;
    try { pid = (JSON.parse(lock.content) as { pid?: unknown }).pid; }
    catch {
        // Written by exclusive create in one call, so a text that does not parse is a holder mid-write or a damaged file: age decides.
        return false;
    }
    return !processRuns(pid);
}

/**
 * Removes the file at `path` only when it is the one the caller judged. A read followed by an unlink by path can
 * remove a file that replaced the judged one in between (a holder that slept through its stale age wakes up and
 * unlinks its successor's lock). So the file is first moved aside, which takes whatever is there in one step, then
 * judged as moved: the judged file is deleted, any other is put back unless a newer one already took the place.
 * Exported for its test.
 */
export async function removeIf(path: string, isJudged: (file: Found) => boolean): Promise<void> {
    const aside = `${path}.${randomUUID()}.aside`;
    try { await rename(path, aside); }
    catch (error) {
        if (code(error) === "ENOENT") return;
        throw error;
    }
    const moved = await find(aside);
    if (!moved || isJudged(moved)) { await rm(aside, { force: true }); return; }
    // Somebody else's file was moved: it goes back. A hard link fails when the place is taken again, where a rename
    // would write over the newcomer.
    try { await link(aside, path); }
    catch (error) {
        if (code(error) !== "EEXIST") {
            // No hard links here (some network and container file systems): back by rename, unless the place is taken.
            if (!(await find(path))) { await rename(aside, path); return; }
        }
        // The place was taken in the instant the file was aside. Two files cannot both be there; the one that was
        // moved loses, and its holder learns it from `assertHeld` before it writes.
    }
    await rm(aside, { force: true });
}

/**
 * Runs `work` as the only remover of the lock at `path`; false when another remover is at it. Removals are
 * serialised by a second exclusive file, so between a remover's judgement and its removal no other remover acts.
 * A guard left by a crash is removed the same conditional way as a lock.
 */
async function asOnlyRemover(path: string, work: () => Promise<void>, clock: FileLockClock): Promise<boolean> {
    const guard = `${path}.takeover`;
    const token = randomUUID();
    if (!(await create(guard, token))) {
        const left = await find(guard);
        const crashed = (file: Found) => file.content === left?.content && clock.now() - file.modified >= GUARD_STALE_MS;
        if (left && crashed(left)) await removeIf(guard, crashed);
        return false;
    }
    try { await work(); }
    finally { await removeIf(guard, file => file.content === token); }
    return true;
}

/** Removes the lock when it still is the judged one; false when another remover held the guard and nothing was judged. */
function removeLock(path: string, isJudged: (lock: Found) => boolean, clock: FileLockClock): Promise<boolean> {
    return asOnlyRemover(path, async () => {
        const lock = await find(path);
        if (lock && isJudged(lock)) await removeIf(path, isJudged);
    }, clock);
}

/** Releases the caller's own lock, and only that: a lock that replaced it after a takeover belongs to somebody else. */
async function release(path: string, owner: string, clock: FileLockClock): Promise<void> {
    const deadline = clock.now() + RELEASE_WAIT_MS;
    while ((await find(path))?.content === owner) {
        if (await removeLock(path, lock => lock.content === owner, clock)) return;
        // Left in place it is taken over once it is stale; that beats removing it by path without the guard.
        if (clock.now() >= deadline) return;
        await pause(clock);
    }
}

/**
 * Runs `work` while this process holds the lock file at `path`, so a read-modify-write of the file it guards is
 * never interleaved with another process's (or another call's in this process). The lock is an exclusive create.
 * While `work` runs the lock is kept fresh, so work that lasts longer than the stale age is not taken for a
 * leftover; a holder that cannot do that (a suspended machine) is taken over, and its late release leaves the
 * successor's lock alone. A lock left by a process that died is taken over at once.
 */
export async function withFileLock<T>(path: string, work: (lock: FileLock) => Promise<T>, options: FileLockOptions = {}): Promise<T> {
    const waitMs = options.waitMs ?? BINDING_LOCK_WAIT_MS;
    const staleMs = options.staleMs ?? BINDING_LOCK_STALE_MS;
    const clock = options.clock ?? realClock;
    const owner = JSON.stringify({ owner: randomUUID(), pid: process.pid });
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const deadline = clock.now() + waitMs;
    while (!(await create(path, owner))) {
        const lock = await find(path);
        if (lock && abandoned(lock, staleMs, clock)) {
            await removeLock(path, current => current.content === lock.content && abandoned(current, staleMs, clock), clock);
            if (await create(path, owner)) break;
        }
        if (clock.now() >= deadline) throw new FileLockBusyError(path);
        await pause(clock);
    }
    const stopFresh = clock.every(() => {
        const now = new Date(clock.now());
        return find(path).then(lock => (lock?.content === owner ? utimes(path, now, now) : undefined)).catch(() => undefined);
    }, Math.max(1, Math.floor(staleMs / 3)));
    const lock: FileLock = {
        async assertHeld(): Promise<void> {
            if ((await find(path))?.content !== owner) throw new FileLockLostError(path);
        },
    };
    try { return await work(lock); }
    finally {
        stopFresh();
        await release(path, owner, clock);
    }
}
