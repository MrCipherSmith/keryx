import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BINDING_LOCK_STALE_MS, BINDING_LOCK_WAIT_MS, FileLockBusyError, FileLockLostError, removeIf, withFileLock, type FileLockClock } from "./binding-lock";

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

/**
 * A clock that moves only when the test says so. A lock that waits parks in `sleep`; `drive` moves time on each time
 * one does, so a wait of seconds takes no time and nothing depends on how fast the machine is. `every` callbacks run
 * (and are waited for) at the moment their time comes, so a refresh of the lock is on disk before time goes on.
 */
function manualClock() {
    let now = Date.now();
    const sleepers: { due: number; wake: () => void }[] = [];
    const intervals: { next: number; every: number; tick: () => void | Promise<void>; stopped: boolean }[] = [];
    let onSleeper: (() => void) | undefined;
    const clock: FileLockClock = {
        now: () => now,
        sleep: ms => new Promise<void>(resolve => {
            sleepers.push({ due: now + ms, wake: resolve });
            onSleeper?.();
        }),
        every(tick, ms) {
            const interval = { next: now + ms, every: ms, tick, stopped: false };
            intervals.push(interval);
            return () => { interval.stopped = true; };
        },
    };
    async function advance(ms: number): Promise<void> {
        const target = now + ms;
        for (;;) {
            const due = [...sleepers.map(sleeper => sleeper.due), ...intervals.filter(i => !i.stopped).map(i => i.next)].filter(at => at <= target);
            if (due.length === 0) break;
            now = Math.max(now, Math.min(...due));
            for (const interval of intervals) {
                while (!interval.stopped && interval.next <= now) { interval.next += interval.every; await interval.tick(); }
            }
            for (const sleeper of sleepers.filter(item => item.due <= now)) { sleepers.splice(sleepers.indexOf(sleeper), 1); sleeper.wake(); }
        }
        now = target;
    }
    /** Resolves once some caller is parked in `sleep`. */
    const parked = (): Promise<void> => sleepers.length > 0 ? Promise.resolve() : new Promise<void>(resolve => { onSleeper = resolve; });
    /** Moves time on, `step` at a time, for as long as `work` has not settled. */
    async function drive<T>(work: Promise<T>, step = 15): Promise<T> {
        let settled = false;
        const finished = work.then(() => undefined, () => undefined).then(() => { settled = true; });
        while (!settled) {
            await Promise.race([finished, parked()]);
            if (!settled) await advance(step);
        }
        return work;
    }
    return { clock, advance, parked, drive };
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
    const time = manualClock();
    let firstIn!: () => void;
    const entered = new Promise<void>(resolve => { firstIn = resolve; });
    const first = withFileLock(lock, async () => { order.push("first in"); firstIn(); await held; order.push("first out"); });
    await entered;
    const second = withFileLock(lock, async () => { order.push("second in"); }, { clock: time.clock });
    // The second has found the lock taken and is waiting; a long stretch of its time passes and it still is not in.
    await time.parked();
    await time.advance(1_000);
    await time.parked();
    expect(order).toEqual(["first in"]);
    release();
    await Promise.all([first, time.drive(second)]);
    expect(order).toEqual(["first in", "first out", "second in"]);
});

test("a lock held for the whole wait refuses with a message that says to try again, and the holder's lock stays", async () => {
    const lock = await lockPath();
    const time = manualClock();
    await withFileLock(lock, async () => {
        await expect(time.drive(withFileLock(lock, async () => "entered", { waitMs: 60, clock: time.clock }))).rejects.toBeInstanceOf(FileLockBusyError);
        await expect(time.drive(withFileLock(lock, async () => "entered", { waitMs: 0, clock: time.clock }))).rejects.toThrow("try again");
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
    let oldIn!: () => void;
    const entered = new Promise<void>(resolve => { oldIn = resolve; });
    const old = withFileLock(lock, () => { oldIn(); return oldWork; });
    await entered;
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
        await new Promise(resolve => setImmediate(resolve));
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
    const time = manualClock();
    let finishLong!: () => void;
    const longWork = new Promise<void>(resolve => { finishLong = resolve; });
    let longIn!: () => void;
    const entered = new Promise<void>(resolve => { longIn = resolve; });
    const long = withFileLock(lock, async () => { order.push("long in"); longIn(); await longWork; order.push("long out"); }, { staleMs: 90, clock: time.clock });
    await entered;
    const waiter = withFileLock(lock, async () => { order.push("waiter in"); }, { staleMs: 90, waitMs: 5_000, clock: time.clock });
    // Several stale ages pass, the holder's refreshes with them; the waiter must not take a lock that is being kept.
    for (let i = 0; i < 10; i++) { await time.parked(); await time.advance(90); }
    expect(order).toEqual(["long in"]);
    finishLong();
    await long;
    await time.drive(waiter);
    expect(order).toEqual(["long in", "long out", "waiter in"]);
});

test("a lock left behind under a process id that runs again is taken over inside the default wait, not refused", async () => {
    expect(BINDING_LOCK_WAIT_MS).toBeGreaterThan(BINDING_LOCK_STALE_MS);
    const lock = await lockPath();
    // Nobody keeps this lock fresh: its holder is gone and this process stands in for the one that got its id.
    await writeFile(lock, JSON.stringify({ owner: "gone", pid: process.pid }));
    const time = manualClock();
    const started = time.clock.now();
    expect(await time.drive(withFileLock(lock, async () => "entered", { staleMs: 150, waitMs: 5_000, clock: time.clock }))).toBe("entered");
    // It waited out the stale age (on the test's clock) instead of refusing.
    expect(time.clock.now() - started).toBeGreaterThanOrEqual(100);
});

test("a holder that slept through its stale age learns before it writes that its lock was taken over", async () => {
    const lock = await lockPath();
    const guarded = join(root!, "guarded.txt");
    await writeFile(guarded, "start");
    let wake!: () => void;
    const asleep = new Promise<void>(resolve => { wake = resolve; });
    // The first holder reads, then its machine sleeps; it checks its lock when it wakes, before the write.
    let sleeperIn!: () => void;
    const entered = new Promise<void>(resolve => { sleeperIn = resolve; });
    const sleeper = withFileLock(lock, async held => {
        const read = await readFile(guarded, "utf8");
        sleeperIn();
        await asleep;
        await held.assertHeld();
        await writeFile(guarded, `${read}+sleeper`);
    });
    await entered;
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
