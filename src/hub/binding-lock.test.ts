import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BINDING_LOCK_STALE_MS, BINDING_LOCK_WAIT_MS, FileLockBusyError, FileLockLostError, removeIf, withFileLock } from "./binding-lock";

let root: string | undefined;
afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
});
async function lockPath(): Promise<string> {
    root = await mkdtemp(join(tmpdir(), "hub-binding-lock-"));
    return join(root, "binding.json.lock");
}
const exists = (path: string) => stat(path).then(() => true, () => false);
/** A process id that names no running process: a child that has already exited. */
async function deadPid(): Promise<number> {
    const child = Bun.spawn([process.execPath, "-e", ""]);
    await child.exited;
    return child.pid;
}

test("processes that each read, add one and write a shared file lose no update", async () => {
    const lock = await lockPath();
    const counter = join(root!, "counter.json");
    await writeFile(counter, "0");
    const rounds = 25, workers = 4;
    // Each round is a read-modify-write with an await between the read and the write, the window a lock has to close.
    const script = `
        const { withFileLock } = await import(${JSON.stringify(join(import.meta.dir, "binding-lock.ts"))});
        const { readFile, writeFile } = await import("node:fs/promises");
        for (let i = 0; i < ${rounds}; i++) await withFileLock(${JSON.stringify(lock)}, async () => {
            const value = Number(await readFile(${JSON.stringify(counter)}, "utf8"));
            await new Promise(resolve => setTimeout(resolve, 1));
            await writeFile(${JSON.stringify(counter)}, String(value + 1));
        });`;
    const children = Array.from({ length: workers }, () => Bun.spawn([process.execPath, "-e", script], { stderr: "inherit" }));
    const codes = await Promise.all(children.map(child => child.exited));
    expect(codes).toEqual(Array.from({ length: workers }, () => 0));
    expect(Number(await readFile(counter, "utf8"))).toBe(rounds * workers);
    expect(await exists(lock)).toBe(false);
}, 60_000);

test("a second caller enters only after the first has left", async () => {
    const lock = await lockPath();
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const first = withFileLock(lock, async () => { order.push("first in"); await held; order.push("first out"); });
    await Bun.sleep(20);
    const second = withFileLock(lock, async () => { order.push("second in"); });
    await Bun.sleep(80);
    expect(order).toEqual(["first in"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first in", "first out", "second in"]);
});

test("a lock held for the whole wait refuses with a message that says to try again, and the holder's lock stays", async () => {
    const lock = await lockPath();
    await withFileLock(lock, async () => {
        await expect(withFileLock(lock, async () => "entered", { waitMs: 60 })).rejects.toBeInstanceOf(FileLockBusyError);
        await expect(withFileLock(lock, async () => "entered", { waitMs: 0 })).rejects.toThrow("try again");
        expect(await exists(lock)).toBe(true);
    });
    expect(await exists(lock)).toBe(false);
});

test("a lock left by a process that no longer runs is taken over", async () => {
    const lock = await lockPath();
    await writeFile(lock, JSON.stringify({ owner: "gone", pid: await deadPid() }));
    expect(await withFileLock(lock, async () => "entered", { waitMs: 0 })).toBe("entered");
    expect(await exists(lock)).toBe(false);
});

test("a lock older than the stale age is taken over even when its process runs, and its late release leaves the new holder's lock", async () => {
    const lock = await lockPath();
    let finishOld!: () => void;
    const oldWork = new Promise<void>(resolve => { finishOld = resolve; });
    const old = withFileLock(lock, () => oldWork);
    await Bun.sleep(20);
    const past = new Date(Date.now() - 120_000);
    await utimes(lock, past, past);
    await withFileLock(lock, async () => {
        finishOld();
        await old;
        // The first holder was judged gone; it must not remove the lock that replaced its own.
        expect(await exists(lock)).toBe(true);
    }, { waitMs: 0, staleMs: 60_000 });
    expect(await exists(lock)).toBe(false);
});

test("waiters that all find an abandoned lock still enter one at a time", async () => {
    const lock = await lockPath();
    await writeFile(lock, JSON.stringify({ owner: "gone", pid: await deadPid() }));
    let inside = 0, most = 0, entered = 0;
    await Promise.all(Array.from({ length: 12 }, () => withFileLock(lock, async () => {
        inside += 1; most = Math.max(most, inside); entered += 1;
        await Bun.sleep(2);
        inside -= 1;
    })));
    expect({ most, entered }).toEqual({ most: 1, entered: 12 });
});

test("a takeover guard left by a crash does not block the lock for good", async () => {
    const lock = await lockPath();
    await writeFile(lock, JSON.stringify({ owner: "gone", pid: await deadPid() }));
    await writeFile(`${lock}.takeover`, "1");
    const past = new Date(Date.now() - 60_000);
    await utimes(`${lock}.takeover`, past, past);
    expect(await withFileLock(lock, async () => "entered", { waitMs: 2_000 })).toBe("entered");
});

test("a removal takes only the file that was judged: another file found at the path stays as it was", async () => {
    const lock = await lockPath();
    const successor = JSON.stringify({ owner: "successor", pid: process.pid });
    await writeFile(lock, successor);
    const written = (await stat(lock)).mtimeMs;
    // What a holder that slept through its stale age does on waking: it judged its own lock, a successor's is there now.
    await removeIf(lock, file => file.content === "the lock judged before");
    expect(await readFile(lock, "utf8")).toBe(successor);
    expect((await stat(lock)).mtimeMs).toBe(written);
    await removeIf(lock, file => file.content === successor);
    expect(await exists(lock)).toBe(false);
    await removeIf(lock, () => true);
    expect((await readdir(root!)).filter(name => name.endsWith(".aside"))).toEqual([]);
});

test("a holder that works for longer than the stale age keeps its lock", async () => {
    const lock = await lockPath();
    const order: string[] = [];
    const long = withFileLock(lock, async () => { order.push("long in"); await Bun.sleep(400); order.push("long out"); }, { staleMs: 90 });
    await Bun.sleep(20);
    await withFileLock(lock, async () => { order.push("waiter in"); }, { staleMs: 90, waitMs: 5_000 });
    await long;
    expect(order).toEqual(["long in", "long out", "waiter in"]);
});

test("a lock left behind under a process id that runs again is taken over inside the default wait, not refused", async () => {
    expect(BINDING_LOCK_WAIT_MS).toBeGreaterThan(BINDING_LOCK_STALE_MS);
    const lock = await lockPath();
    // Nobody keeps this lock fresh: its holder is gone and this process stands in for the one that got its id.
    await writeFile(lock, JSON.stringify({ owner: "gone", pid: process.pid }));
    const started = Date.now();
    expect(await withFileLock(lock, async () => "entered", { staleMs: 150, waitMs: 5_000 })).toBe("entered");
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
});

test("a holder that slept through its stale age learns before it writes that its lock was taken over", async () => {
    const lock = await lockPath();
    const guarded = join(root!, "guarded.txt");
    await writeFile(guarded, "start");
    let wake!: () => void;
    const asleep = new Promise<void>(resolve => { wake = resolve; });
    // The first holder reads, then its machine sleeps; it checks its lock when it wakes, before the write.
    const sleeper = withFileLock(lock, async held => {
        const read = await readFile(guarded, "utf8");
        await asleep;
        await held.assertHeld();
        await writeFile(guarded, `${read}+sleeper`);
    });
    await Bun.sleep(20);
    const past = new Date(Date.now() - 120_000);
    await utimes(lock, past, past);
    await withFileLock(lock, async held => {
        await held.assertHeld();
        await writeFile(guarded, `${await readFile(guarded, "utf8")}+successor`);
        wake();
        await expect(sleeper).rejects.toBeInstanceOf(FileLockLostError);
        // The successor still holds its lock: the sleeper's release did not take it.
        await held.assertHeld();
    }, { waitMs: 0, staleMs: 60_000 });
    await expect(sleeper).rejects.toThrow("nothing was written, try again");
    expect(await readFile(guarded, "utf8")).toBe("start+successor");
});

test("a file that was not the judged one is put back even where hard links are not supported", async () => {
    const lock = await lockPath();
    const successor = JSON.stringify({ owner: "successor", pid: process.pid });
    await writeFile(lock, successor);
    const fs = await import("node:fs/promises");
    const noLinks = spyOn(fs.default, "link").mockImplementation(async () => { throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" }); });
    const named = spyOn(fs, "link").mockImplementation(async () => { throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" }); });
    try { await removeIf(lock, file => file.content === "the lock judged before"); }
    finally { noLinks.mockRestore(); named.mockRestore(); }
    expect(await readFile(lock, "utf8")).toBe(successor);
    expect((await readdir(root!)).filter(name => name.endsWith(".aside"))).toEqual([]);
});
