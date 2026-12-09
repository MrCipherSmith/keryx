import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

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

export type FileLockOptions = { waitMs?: number; staleMs?: number };

/** Thrown when the lock stayed held for the whole wait. */
export class FileLockBusyError extends Error {
    constructor(readonly path: string) {
        super("The Hub connection binding is being changed by another keryx process; try again.");
        this.name = "FileLockBusyError";
    }
}

/** A lock or guard file as one read found it. */
type Found = { content: string; modified: number };

const code = (error: unknown): string | undefined =>
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
const pause = () => new Promise(resolve => setTimeout(resolve, RETRY_MS));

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
function abandoned(lock: Found, staleMs: number): boolean {
    if (Date.now() - lock.modified >= staleMs) return true;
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
    try {
        const moved = await find(aside);
        if (moved && !isJudged(moved)) await link(aside, path).catch((error: unknown) => { if (code(error) !== "EEXIST") throw error; });
    } finally { await rm(aside, { force: true }); }
}

/**
 * Runs `work` as the only remover of the lock at `path`; false when another remover is at it. Removals are
 * serialised by a second exclusive file, so between a remover's judgement and its removal no other remover acts.
 * A guard left by a crash is removed the same conditional way as a lock.
 */
async function asOnlyRemover(path: string, work: () => Promise<void>): Promise<boolean> {
    const guard = `${path}.takeover`;
    const token = randomUUID();
    if (!(await create(guard, token))) {
        const left = await find(guard);
        const crashed = (file: Found) => file.content === left?.content && Date.now() - file.modified >= GUARD_STALE_MS;
        if (left && crashed(left)) await removeIf(guard, crashed);
        return false;
    }
    try { await work(); }
    finally { await removeIf(guard, file => file.content === token); }
    return true;
}

/** Removes the lock when it still is the judged one; false when another remover held the guard and nothing was judged. */
function removeLock(path: string, isJudged: (lock: Found) => boolean): Promise<boolean> {
    return asOnlyRemover(path, async () => {
        const lock = await find(path);
        if (lock && isJudged(lock)) await removeIf(path, isJudged);
    });
}

/** Releases the caller's own lock, and only that: a lock that replaced it after a takeover belongs to somebody else. */
async function release(path: string, owner: string): Promise<void> {
    const deadline = Date.now() + RELEASE_WAIT_MS;
    while ((await find(path))?.content === owner) {
        if (await removeLock(path, lock => lock.content === owner)) return;
        // Left in place it is taken over once it is stale; that beats removing it by path without the guard.
        if (Date.now() >= deadline) return;
        await pause();
    }
}

/**
 * Runs `work` while this process holds the lock file at `path`, so a read-modify-write of the file it guards is
 * never interleaved with another process's (or another call's in this process). The lock is an exclusive create.
 * While `work` runs the lock is kept fresh, so work that lasts longer than the stale age is not taken for a
 * leftover; a holder that cannot do that (a suspended machine) is taken over, and its late release leaves the
 * successor's lock alone. A lock left by a process that died is taken over at once.
 */
export async function withFileLock<T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
    const waitMs = options.waitMs ?? BINDING_LOCK_WAIT_MS;
    const staleMs = options.staleMs ?? BINDING_LOCK_STALE_MS;
    const owner = JSON.stringify({ owner: randomUUID(), pid: process.pid });
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + waitMs;
    while (!(await create(path, owner))) {
        const lock = await find(path);
        if (lock && abandoned(lock, staleMs)) {
            await removeLock(path, current => current.content === lock.content && abandoned(current, staleMs));
            if (await create(path, owner)) break;
        }
        if (Date.now() >= deadline) throw new FileLockBusyError(path);
        await pause();
    }
    const fresh = setInterval(() => {
        const now = new Date();
        void find(path).then(lock => (lock?.content === owner ? utimes(path, now, now) : undefined)).catch(() => undefined);
    }, Math.max(1, Math.floor(staleMs / 3)));
    fresh.unref();
    try { return await work(); }
    finally {
        clearInterval(fresh);
        await release(path, owner);
    }
}
