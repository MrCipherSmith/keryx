import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { withFileLock, withFileLockAsync } from "./file-lock";

function scratch(): string {
  return mkdtempSync(path.join(tmpdir(), "keryx-file-lock-"));
}

/** A lock another holder took just now, which a long stale window never breaks. */
function plantFresh(lock: string): void {
  writeFileSync(lock, "another-holder");
}

/** A lock its holder abandoned a minute ago. */
function plantAbandoned(lock: string): void {
  writeFileSync(lock, "crashed-holder");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
}

const FILE_LOCK = path.join(import.meta.dir, "file-lock.ts");

/** A lock taken by a real keryx holder that was then killed inside its section: the lock names a pid that is gone. */
function plantKilledHolder(lock: string): void {
  const child = Bun.spawnSync([
    process.execPath,
    "-e",
    `const { withFileLock } = await import(${JSON.stringify(FILE_LOCK)}); withFileLock(${JSON.stringify(lock)}, () => process.kill(process.pid, "SIGKILL"));`,
  ]);
  expect(child.signalCode).toBe("SIGKILL");
  expect(existsSync(lock)).toBe(true);
}

/** A keryx holder that takes the lock and keeps it, alive, until `stop` kills it. */
async function liveHolder(lock: string, ready: string): Promise<{ stop: () => Promise<void> }> {
  const child = Bun.spawn([
    process.execPath,
    "-e",
    `const { writeFileSync } = await import("node:fs"); const { withFileLock } = await import(${JSON.stringify(FILE_LOCK)});
     withFileLock(${JSON.stringify(lock)}, () => { writeFileSync(${JSON.stringify(ready)}, "held"); Bun.sleepSync(60_000); });`,
  ]);
  const until = Date.now() + 10_000;
  while (!existsSync(ready)) {
    if (Date.now() > until) throw new Error("the live holder never took the lock");
    await Bun.sleep(5);
  }
  return {
    stop: async () => {
      child.kill("SIGKILL");
      await child.exited;
    },
  };
}

type Lock = <T>(lockPath: string, fn: () => T, options?: Parameters<typeof withFileLock>[2]) => Promise<T | null>;

const variants: [string, Lock][] = [
  ["withFileLock", async (lockPath, fn, options) => withFileLock(lockPath, fn, options)],
  ["withFileLockAsync", (lockPath, fn, options) => withFileLockAsync(lockPath, fn, options)],
];

for (const [name, lock] of variants) {
  describe(name, () => {
    test("runs the section holding the lock file, then removes it", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "nested", "x.lock");
        expect(await lock(file, () => existsSync(file))).toBe(true);
        expect(existsSync(file)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("a section that throws still releases the lock", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        await expect(lock(file, () => { throw new Error("section failed"); })).rejects.toThrow("section failed");
        expect(existsSync(file)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("a held lock is waited for until the timeout, then null; the holder's lock is left alone", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        plantFresh(file);
        let ran = false;
        expect(await lock(file, () => { ran = true; }, { timeoutMs: 20, staleMs: 60_000 })).toBeNull();
        expect(ran).toBe(false);
        expect(readFileSync(file, "utf8")).toBe("another-holder");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("an abandoned lock is broken and the section runs", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        plantAbandoned(file);
        expect(await lock(file, () => readFileSync(file, "utf8"), { staleMs: 1_000 })).not.toBe("crashed-holder");
        expect(existsSync(file)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("the lock names its holder: nonce, pid and host, one per line", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        const body = await lock(file, () => readFileSync(file, "utf8"));
        expect(body?.split("\n").slice(1)).toEqual([String(process.pid), hostname()]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    // Flow 542 review (highload F-001): an age threshold short enough to break a crashed holder's lock quickly also broke
    // a live, slow holder's lock. breakDeadHolder breaks early only when the holder's process is gone.
    test("breakDeadHolder: a live holder's lock is waited on, never broken; once its process dies it is broken at once", async () => {
      const root = scratch();
      const file = path.join(root, "x.lock");
      const holder = await liveHolder(file, path.join(root, "ready"));
      try {
        const body = readFileSync(file, "utf8");
        let ran = false;
        expect(await lock(file, () => { ran = true; }, { breakDeadHolder: true, timeoutMs: 300 })).toBeNull();
        expect(ran).toBe(false);
        expect(readFileSync(file, "utf8")).toBe(body);
        await holder.stop();
        const started = Date.now();
        expect(await lock(file, () => "ran", { breakDeadHolder: true, timeoutMs: 2_000 })).toBe("ran");
        expect(Date.now() - started).toBeLessThan(1_000);
        expect(existsSync(file)).toBe(false);
      } finally {
        await holder.stop();
        rmSync(root, { recursive: true, force: true });
      }
    }, 20_000);

    test("breakDeadHolder: a killed holder's lock is broken at once, long before the stale age", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        plantKilledHolder(file);
        expect(await lock(file, () => "ran", { breakDeadHolder: true, staleMs: 60_000, timeoutMs: 2_000 })).toBe("ran");
        expect(existsSync(file)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 20_000);

    test("without breakDeadHolder a killed holder's lock keeps the age rule, as for every existing caller", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        plantKilledHolder(file);
        expect(await lock(file, () => "ran", { staleMs: 60_000, timeoutMs: 200 })).toBeNull();
        expect(existsSync(file)).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 20_000);

    test("breakDeadHolder: a lock that names no pid, or another host, keeps the age rule", async () => {
      const root = scratch();
      try {
        const file = path.join(root, "x.lock");
        plantFresh(file);
        expect(await lock(file, () => "ran", { breakDeadHolder: true, staleMs: 60_000, timeoutMs: 100 })).toBeNull();
        expect(readFileSync(file, "utf8")).toBe("another-holder");

        rmSync(file);
        plantKilledHolder(file);
        const [nonce, pid] = readFileSync(file, "utf8").split("\n");
        writeFileSync(file, `${nonce}\n${pid}\nanother-host.invalid`);
        expect(await lock(file, () => "ran", { breakDeadHolder: true, staleMs: 60_000, timeoutMs: 100 })).toBeNull();
        expect(existsSync(file)).toBe(true);

        // The age rule still breaks such a lock once it is old enough.
        plantAbandoned(file);
        expect(await lock(file, () => "ran", { breakDeadHolder: true, staleMs: 1_000 })).toBe("ran");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 20_000);

    test("createDir: false never creates the directory; a missing one throws ENOENT at once instead of timing out", async () => {
      const root = scratch();
      try {
        const gone = path.join(root, "gone");
        const file = path.join(gone, "x.lock");
        let ran = false;
        await expect(lock(file, () => { ran = true; }, { createDir: false, timeoutMs: 200 })).rejects.toMatchObject({ code: "ENOENT" });
        expect(ran).toBe(false);
        expect(existsSync(gone)).toBe(false);
        // An existing directory is used as it is.
        expect(await lock(path.join(root, "x.lock"), () => "ran", { createDir: false })).toBe("ran");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("a nonce that does not land drops the lock file it opened, and the next attempt takes the lock", async () => {
      const root = scratch();
      const write = fs.writeFileSync;
      let failed = 0;
      // The boundary: the first write to the open lock file (the nonce, written by descriptor) fails, as on a full disk.
      const spy = spyOn(fs, "writeFileSync").mockImplementation(((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (typeof target === "number" && failed === 0) {
          failed++;
          throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        }
        return (write as (...args: unknown[]) => void)(target, ...rest);
      }) as typeof fs.writeFileSync);
      try {
        const file = path.join(root, "x.lock");
        // Never stale: a lock file left behind by the failed attempt would hold the next attempt off until the timeout.
        expect(await lock(file, () => readFileSync(file, "utf8").length > 0, { timeoutMs: 2_000, staleMs: 60_000 })).toBe(true);
        expect(failed).toBe(1);
        expect(existsSync(file)).toBe(false);
      } finally {
        spy.mockRestore();
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
}

describe("withFileLockAsync", () => {
  test("waits for a held lock without blocking the event loop", async () => {
    const root = scratch();
    try {
      const file = path.join(root, "x.lock");
      plantFresh(file);
      // Never stale, a long timeout: only the holder letting go can let this section in.
      const pending = withFileLockAsync(file, () => "ran", { timeoutMs: 10_000, staleMs: 60_000 });
      // This line runs only because the wait yielded; a blocking wait would return null after the timeout first.
      rmSync(file);
      expect(await pending).toBe("ran");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("awaits an async section before releasing", async () => {
    const root = scratch();
    try {
      const file = path.join(root, "x.lock");
      const seen = await withFileLockAsync(file, async () => {
        await Promise.resolve();
        return existsSync(file);
      });
      expect(seen).toBe(true);
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
