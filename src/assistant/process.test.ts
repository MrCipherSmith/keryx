// AC1: one assistant process per directory, started and stopped from the CLI, with `status`
// listing the machine's live sessions and their pending counts. In T5 the loop only recovers and
// lists pending requests; it must not answer anything.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ADDRESS_BOOK_ENV, readAddressBook } from "./address-book";
import { submitRequest } from "./broker";
import { loadAssistantConfig } from "./config";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantInboxDir, assistantLockPath, assistantPidPath, ensureAssistantDir } from "./paths";
import { assistantStatus, createWakeableSleep, runAssistant, startAssistant, stopAssistant, type AssistantTick } from "./process";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import type { AssistantRequest } from "./types";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-process-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

function request(id: string, sessionId = "s1"): AssistantRequest {
  return {
    id,
    sessionId,
    project: "/work/demo",
    class: "read-only-tool",
    kind: "permission",
    tool: "Read",
    args: {},
    reason: "read",
    raisedAt: "2026-12-14T10:00:00.000Z",
    sessionStateRef: "t1",
  };
}

const emptyFeed = { projects: () => [], remote: () => [], presence: () => [], leases: () => [] };

async function until(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for a condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function resolutionFiles(): string[] {
  const inbox = assistantInboxDir(dir);
  return existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".resolution.json")) : [];
}

describe("runAssistant", () => {
  test("a request settled by another process ends the pause between polls (AV-2.3), so the cards follow at once", async () => {
    const ticks: AssistantTick[] = [];
    const controller = new AbortController();
    // A minute between polls: only the wake can bring the next tick within the test's bound.
    const running = runAssistant({ dir, pid: 4242, isAlive: () => true, pollMs: 60_000, signal: controller.signal, onTick: (tick) => ticks.push(tick) });
    try {
      await until(() => ticks.length >= 1);
      // A session's process (here: another registry on the same journal) opens and settles a record.
      const session = RequestRegistry.load(fileRequestStore(dir), { owner: "77/session" }).registry;
      const { id } = session.open({ source: { kind: "project-session", sessionId: "s1", clientRequestId: "acp-agent-1" }, kind: "permission", permission: { title: "Run bun test" } });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const before = ticks.length;
      const settledAt = Date.now();
      session.settle(id, "answered", { by: "owner", where: "desktop", decision: "allow" });
      await until(() => ticks.length > before, 2_000);
      expect(Date.now() - settledAt).toBeLessThan(2_000);
    } finally {
      controller.abort();
      await running;
    }
  });

  test("writes the pid and lock, ticks over pending rows, and removes both on a clean exit", async () => {
    submitRequest(request("r1"), dir);
    const ticks: AssistantTick[] = [];
    const controller = new AbortController();
    const running = runAssistant({
      dir,
      pid: 4242,
      isAlive: () => true,
      pollMs: 10,
      signal: controller.signal,
      onTick: (tick) => ticks.push(tick),
    });

    await until(() => ticks.length >= 2);
    expect(existsSync(assistantPidPath(dir))).toBe(true);
    expect(existsSync(assistantLockPath(dir))).toBe(true);

    controller.abort();
    const outcome = await running;
    expect(outcome).toMatchObject({ ok: true });
    expect(existsSync(assistantPidPath(dir))).toBe(false);
    expect(existsSync(assistantLockPath(dir))).toBe(false);
    expect(ticks[0]?.pending.map((row) => row.id)).toEqual(["r1"]);
    expect(ticks[0]?.recovered).toBe(true);
    expect(ticks[1]?.recovered).toBe(false);
  });

  test("answers nothing: no resolution file appears for a pending request", async () => {
    submitRequest(request("r1"), dir);
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = runAssistant({ dir, pid: 4242, isAlive: () => true, pollMs: 5, signal: controller.signal, onTick: (tick) => ticks.push(tick) });
    await until(() => ticks.length >= 3);
    controller.abort();
    await running;
    expect(resolutionFiles()).toEqual([]);
  });

  test("a second process on the same directory is refused while the first is alive", async () => {
    const controller = new AbortController();
    const first = runAssistant({ dir, pid: 111, isAlive: () => true, pollMs: 10, signal: controller.signal });
    await until(() => existsSync(assistantLockPath(dir)));

    const second = await runAssistant({ dir, pid: 222, isAlive: () => true, pollMs: 10 });
    expect(second).toEqual({ ok: false, reason: "already-running", pid: 111 });

    controller.abort();
    await first;
    // The loser did not remove the winner's files; the winner's clean exit did.
    expect(existsSync(assistantLockPath(dir))).toBe(false);
  });

  test("a stale lock and pid file from a dead process are replaced", async () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantLockPath(dir), "999999\n");
    writeOwnerOnlyFileAtomic(assistantPidPath(dir), "999999\n");
    const controller = new AbortController();
    const ticks: AssistantTick[] = [];
    const running = runAssistant({
      dir,
      pid: 333,
      isAlive: (pid) => pid === 333,
      pollMs: 10,
      signal: controller.signal,
      onTick: (tick) => ticks.push(tick),
    });
    await until(() => ticks.length >= 1);
    await expect(assistantStatus({ dir, isAlive: (pid) => pid === 333, feed: emptyFeed })).resolves.toMatchObject({ running: true, pid: 333 });
    controller.abort();
    expect(await running).toMatchObject({ ok: true });
  });

  test("an abort before the first poll still exits cleanly and leaves no files", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await runAssistant({ dir, pid: 5, isAlive: () => true, pollMs: 10, signal: controller.signal })).toMatchObject({ ok: true });
    expect(existsSync(assistantLockPath(dir))).toBe(false);
    expect(existsSync(assistantPidPath(dir))).toBe(false);
  });
});

describe("assistantStatus", () => {
  test("not running when there is no pid file", async () => {
    const status = await assistantStatus({ dir, feed: emptyFeed });
    expect(status).toMatchObject({ running: false, pid: null, sessions: [], pending: [] });
    expect(status.sourcesCovered).toEqual(["remote-registry", "session-lease", "bus-presence"]);
  });

  test("a pid file whose process is dead is reported as not running", async () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantPidPath(dir), "999999\n");
    const status = await assistantStatus({ dir, isAlive: () => false, feed: emptyFeed });
    expect(status.running).toBe(false);
    expect(status.pid).toBe(null);
  });

  test("lists the live sessions with pending counts and says which sources it covered", async () => {
    submitRequest(request("r1", "s1"), dir);
    submitRequest(request("r2", "s1"), dir);
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantPidPath(dir), "777\n");

    const status = await assistantStatus({
      dir,
      isAlive: (pid) => pid === 777,
      feed: {
        projects: () => [{ path: "/work/demo" }],
        remote: () => [{ sessionId: "s1", name: "api", project: "/work/demo" }],
        presence: () => {
          throw new Error("bus unavailable");
        },
        leases: () => [{ sessionId: "s2", name: "web", project: "/work/demo" }],
      },
    });

    expect(status.running).toBe(true);
    expect(status.pid).toBe(777);
    expect(status.sessions.map((row) => [row.sessionId, row.name, row.project, row.pendingCount])).toEqual([
      ["s1", "api", "/work/demo", 2],
      ["s2", "web", "/work/demo", 0],
    ]);
    expect(status.sourcesCovered).toEqual(["remote-registry", "session-lease"]);
    expect(status.pending.map((row) => row.id).sort()).toEqual(["r1", "r2"]);
  });
});

describe("startAssistant and stopAssistant", () => {
  test("start spawns a detached child through the injected spawn with `assistant run` and returns its pid", async () => {
    const calls: Array<{ command: string; args: readonly string[]; detached: boolean | undefined }> = [];
    const started = await startAssistant({
      dir,
      entry: "/opt/keryx/cli.js",
      isAlive: () => false,
      spawn: (command, args, options) => {
        calls.push({ command, args, detached: options.detached });
        return { pid: 31337, unref: () => undefined };
      },
    });
    expect(started).toEqual({ ok: true, pid: 31337 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual([...SAFE_BUN_SPAWN_ARGS, "/opt/keryx/cli.js", "assistant", "run", "--dir", dir]);
    expect(calls[0]?.detached).toBe(true);
  });

  test("start from source reports ready with the pid of the process that runs the assistant", async () => {
    const entry = path.join(import.meta.dir, "..", "cli.ts");
    const started = await startAssistant({ dir, entry, readyTimeoutMs: 20_000 });
    try {
      expect(started).toMatchObject({ ok: true });
    } finally {
      expect(await stopAssistant({ dir })).toMatchObject({ ok: true, stopped: true, ...(started.ok ? { pid: started.pid } : {}) });
    }
  }, 40_000);

  test("start from a compiled binary does not pass the embedded entry module as a command", async () => {
    const calls: Array<readonly string[]> = [];
    await startAssistant({
      dir,
      entry: "/$bunfs/root/keryx",
      isAlive: () => false,
      spawn: (_command, args) => {
        calls.push(args);
        return { pid: 31337, unref: () => undefined };
      },
    });
    expect(calls).toEqual([["assistant", "run", "--dir", dir]]);
  });

  test("start does not spawn a second process when one is running", async () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantPidPath(dir), "555\n");
    let spawned = 0;
    const started = await startAssistant({
      dir,
      isAlive: (pid) => pid === 555,
      spawn: () => {
        spawned += 1;
        return { pid: 1, unref: () => undefined };
      },
    });
    expect(started).toEqual({ ok: false, reason: "already-running", pid: 555 });
    expect(spawned).toBe(0);
  });

  test("start reports a spawn failure instead of throwing", async () => {
    const started = await startAssistant({
      dir,
      isAlive: () => false,
      spawn: () => {
        throw new Error("no such binary");
      },
    });
    expect(started).toMatchObject({ ok: false, reason: "spawn-failed" });
  });

  test("stop signals the pid and waits until the process has exited and removed its files", async () => {
    const controller = new AbortController();
    const running = runAssistant({ dir, pid: 888, isAlive: () => true, pollMs: 5, signal: controller.signal });
    await until(() => existsSync(assistantPidPath(dir)));

    const signals: Array<[number, string]> = [];
    const stopped = await stopAssistant({
      dir,
      isAlive: (pid) => pid === 888 && existsSync(assistantPidPath(dir)),
      kill: (pid, signal) => {
        signals.push([pid, signal]);
        controller.abort();
      },
      timeoutMs: 2000,
      pollMs: 5,
    });
    await running;
    expect(stopped).toEqual({ ok: true, stopped: true, pid: 888 });
    expect(signals).toEqual([[888, "SIGTERM"]]);
    expect(existsSync(assistantPidPath(dir))).toBe(false);
  });

  test("stop with nothing running is a no-op", async () => {
    expect(await stopAssistant({ dir, isAlive: () => false })).toEqual({ ok: true, stopped: false, pid: null });
  });

  test("stop gives up with a timeout when the process ignores the signal, and never sends SIGKILL", async () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(assistantPidPath(dir), "999\n");
    const signals: string[] = [];
    const stopped = await stopAssistant({
      dir,
      isAlive: () => true,
      kill: (_pid, signal) => {
        signals.push(signal);
      },
      timeoutMs: 40,
      pollMs: 5,
    });
    expect(stopped).toMatchObject({ ok: false, reason: "timeout", pid: 999 });
    expect(signals).toEqual(["SIGTERM"]);
  });
});

describe("loadAssistantConfig", () => {
  test("defaults when config.json is missing", () => {
    const loaded = loadAssistantConfig(dir);
    expect(loaded).toMatchObject({ ok: true, source: "defaults" });
    if (loaded.ok) {
      expect(loaded.config.deadlineSeconds).toBe(0);
      expect(loaded.config.tiers).toEqual({ triage: "light", judgement: "standard" });
      expect(loaded.config.telegram.topicName).toBe(null);
      expect(loaded.config.breaker).toEqual({ consecutive: 3, flood: 20 });
    }
  });

  test("a valid file overrides the defaults, unspecified fields keep them", () => {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(path.join(dir, "assistant", "config.json"), `${JSON.stringify({ deadlineSeconds: 30, tiers: { triage: "standard" }, telegram: { topicName: "box assistant" } })}\n`);
    const loaded = loadAssistantConfig(dir);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.source).toBe("file");
      expect(loaded.config.deadlineSeconds).toBe(30);
      expect(loaded.config.tiers).toEqual({ triage: "standard", judgement: "standard" });
      expect(loaded.config.telegram.topicName).toBe("box assistant");
      expect(loaded.config.breaker).toEqual({ consecutive: 3, flood: 20 });
    }
  });

  test("an invalid file is a reason, not defaults: unknown keys, bad tiers, bad numbers, a model id", () => {
    ensureAssistantDir(dir);
    const file = path.join(dir, "assistant", "config.json");
    for (const body of [
      "{ not json",
      JSON.stringify({ model: "gpt-x" }),
      JSON.stringify({ tiers: { triage: "gpt-x" } }),
      JSON.stringify({ deadlineSeconds: -1 }),
      JSON.stringify({ deadlineSeconds: "120" }),
      JSON.stringify({ breaker: { consecutive: -1 } }),
      JSON.stringify([]),
    ]) {
      writeOwnerOnlyFileAtomic(file, `${body}\n`);
      const loaded = loadAssistantConfig(dir);
      expect(loaded.ok).toBe(false);
    }
  });
});

describe("the address book (ADR-0005)", () => {
  const flagBefore = process.env[ADDRESS_BOOK_ENV];
  afterEach(() => {
    if (flagBefore === undefined) delete process.env[ADDRESS_BOOK_ENV];
    else process.env[ADDRESS_BOOK_ENV] = flagBefore;
  });

  test("an injected book is started with the loop and stopped on the way out", async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const running = runAssistant({
      dir,
      pid: 5151,
      isAlive: () => true,
      pollMs: 5,
      signal: controller.signal,
      onTick: () => controller.abort(),
      addressBook: () => {
        events.push("started");
        return { stop: async () => void events.push("stopped") };
      },
    });
    expect((await running).ok).toBe(true);
    expect(events).toEqual(["started", "stopped"]);
  });

  test("with the flag on the daemon writes the book; with it off it writes none", async () => {
    process.env[ADDRESS_BOOK_ENV] = "0";
    let controller = new AbortController();
    await runAssistant({ dir, pid: 5252, isAlive: () => true, pollMs: 5, signal: controller.signal, onTick: () => controller.abort() });
    expect(readAddressBook(dir)).toMatchObject({ ok: false, reason: "absent" });

    process.env[ADDRESS_BOOK_ENV] = "1";
    controller = new AbortController();
    const deadline = Date.now() + 5_000;
    await runAssistant({
      dir,
      pid: 5252,
      isAlive: () => true,
      pollMs: 5,
      signal: controller.signal,
      onTick: () => {
        if (readAddressBook(dir).ok || Date.now() > deadline) controller.abort();
      },
    });
    const book = readAddressBook(dir);
    expect(book.ok && book.book.schemaVersion).toBe(1);
  });
});

describe("createWakeableSleep", () => {
  test("a wake ends the pause in progress; a wake while busy makes the next pause zero, once", async () => {
    const pause = createWakeableSleep();
    let started = Date.now();
    const sleeping = pause.sleep(60_000, undefined);
    pause.wake();
    await sleeping;
    expect(Date.now() - started).toBeLessThan(1_000);
    pause.wake();
    started = Date.now();
    await pause.sleep(60_000, undefined);
    expect(Date.now() - started).toBeLessThan(1_000);
    // The wake was used up: the next pause runs its course.
    started = Date.now();
    await pause.sleep(30, undefined);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
  });

  test("an abort ends the pause", async () => {
    const pause = createWakeableSleep();
    const controller = new AbortController();
    const sleeping = pause.sleep(60_000, controller.signal);
    controller.abort();
    await sleeping;
    expect(controller.signal.aborted).toBe(true);
  });
});
