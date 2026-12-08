import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** How long a writer waits for the lock before it gives up. A holder works for milliseconds: two small local files. */
export const BINDING_LOCK_WAIT_MS = 10_000;
/** A lock this old is taken over even when a process with the holder's id runs: process ids are reused. */
export const BINDING_LOCK_STALE_MS = 30_000;
/** A takeover lasts one read and one unlink; a guard older than this was left by a crash. */
const TAKEOVER_STALE_MS = 5_000;
const RETRY_MS = 15;

export type FileLockOptions = { waitMs?: number; staleMs?: number };

/** Thrown when the lock stayed held for the whole wait. */
export class FileLockBusyError extends Error {
    constructor(readonly path: string) {
        super("The Hub connection binding is being changed by another keryx process; try again.");
        this.name = "FileLockBusyError";
    }
}

const code = (error: unknown): string | undefined =>
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;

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

/** Whether the lock file as it is now was left behind: its holder is gone, or it is older than any holder keeps it. Absent is not stale. */
async function abandoned(path: string, staleMs: number): Promise<boolean> {
    let content: string, modified: number;
    try { content = await readFile(path, "utf8"); modified = (await stat(path)).mtimeMs; }
    catch (error) {
        if (code(error) === "ENOENT") return false;
        throw error;
    }
    if (Date.now() - modified >= staleMs) return true;
    let pid: unknown;
    try { pid = (JSON.parse(content) as { pid?: unknown }).pid; }
    catch {
        // Written by exclusive create in one call, so a text that does not parse is a holder mid-write or a damaged file: age decides.
        return false;
    }
    return !processRuns(pid);
}

/**
 * Removes an abandoned lock. Two waiters must not both judge the lock and both
 * unlink it: the second unlink would remove the lock the first waiter then
 * took. So the judgement and the unlink happen under a second exclusive file,
 * and the lock is judged again there.
 */
async function takeOver(path: string, staleMs: number): Promise<void> {
    const guard = `${path}.takeover`;
    if (!(await create(guard, String(process.pid)))) {
        const age = await stat(guard).then(found => Date.now() - found.mtimeMs, () => 0);
        if (age >= TAKEOVER_STALE_MS) await rm(guard, { force: true });
        return;
    }
    try {
        if (await abandoned(path, staleMs)) await rm(path, { force: true });
    } finally { await rm(guard, { force: true }); }
}

/**
 * Runs `work` while this process holds the lock file at `path`, so a
 * read-modify-write of the file it guards is never interleaved with another
 * process's (or another call's in this process). The lock is an exclusive
 * create; it is released in `finally`, and one left by a process that died is
 * taken over.
 */
export async function withFileLock<T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
    const waitMs = options.waitMs ?? BINDING_LOCK_WAIT_MS;
    const staleMs = options.staleMs ?? BINDING_LOCK_STALE_MS;
    const owner = JSON.stringify({ owner: randomUUID(), pid: process.pid });
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + waitMs;
    while (!(await create(path, owner))) {
        if (await abandoned(path, staleMs)) {
            await takeOver(path, staleMs);
            if (await create(path, owner)) break;
        }
        if (Date.now() >= deadline) throw new FileLockBusyError(path);
        await new Promise(resolve => setTimeout(resolve, RETRY_MS));
    }
    try { return await work(); }
    finally {
        // Only its own: a lock taken over after this holder was judged gone belongs to somebody else.
        const current = await readFile(path, "utf8").catch(() => undefined);
        if (current === owner) await rm(path, { force: true });
    }
}
