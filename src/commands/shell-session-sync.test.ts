// Where the shell starts the session sync sender and where it flushes it
// (hub-session-sync 5.2). The sender itself is tested in
// src/session/sync/sender.test.ts; here a recording stand-in is passed through
// the `startSessionSync` seam, so each test fails when the shell stops calling
// `flush` at that exit.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SessionSyncSender } from "../session/sync/sender";
import { subscribeSessionSync } from "../session/sync/signal";
import {
  SESSION_SYNC_EXIT_FLUSH_MS,
  makeSignalShutdown,
  preserveThenFlushSessionSync,
  shellCommand,
  type ShellCommandRuntime,
  type SignalShutdownParts,
} from "./shell";

const UP_TO_DATE = async () => ({ status: "up-to-date" as const, currentVersion: "test", latestVersion: "test", source: "cache" as const });

/** A sender that only records, in `order`, what the shell asked of it. */
function recordingSender(order: string[]): { start: NonNullable<ShellCommandRuntime["startSessionSync"]>; sender: SessionSyncSender } {
  const sender: SessionSyncSender = {
    flush: async (deadlineMs) => { order.push(`flush:${deadlineMs}`); },
    stop: () => { order.push("stop"); },
  };
  return { sender, start: () => { order.push("start"); return sender; } };
}

let root: string;
let previous: { dataDir: string | undefined; cwd: string };

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-shell-sync-")));
  previous = { dataDir: process.env.KERYX_DATA_DIR, cwd: process.cwd() };
  process.env.KERYX_DATA_DIR = path.join(root, "data");
  process.chdir(root);
});

afterEach(() => {
  process.chdir(previous.cwd);
  if (previous.dataDir === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = previous.dataDir;
  rmSync(root, { recursive: true, force: true });
  process.exitCode = 0;
});

test("the exit flush waits three seconds at most", () => {
  expect(SESSION_SYNC_EXIT_FLUSH_MS).toBe(3_000);
});

test("signal shutdown: the flush runs after the finalizer and before the session is released and the process exits", async () => {
  const order: string[] = [];
  const { sender } = recordingSender(order);
  let done: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => { done = resolve; });
  const shutdown = makeSignalShutdown({
    busBox: { current: undefined },
    leaseBox: { current: {} as NonNullable<SignalShutdownParts["leaseBox"]["current"]> },
    jobRegistryBox: { current: undefined },
    preserve: preserveThenFlushSessionSync(async () => { order.push("finalizer"); }, sender),
    releaseLease: () => { order.push("release"); },
    closeMcp: async () => {},
    closeReadline: () => {},
    exit: (code) => { order.push("exit"); done(code); },
  }, 130);
  shutdown();
  expect(await exited).toBe(130);
  expect(order).toEqual(["finalizer", `flush:${SESSION_SYNC_EXIT_FLUSH_MS}`, "release", "exit"]);
});

test("signal shutdown: a failing finalizer still flushes, and its failure is still the shutdown's to report", async () => {
  const order: string[] = [];
  const { sender } = recordingSender(order);
  const preserve = preserveThenFlushSessionSync(async () => { order.push("finalizer"); throw new Error("the finalizer failed"); }, sender);
  expect(preserve()).rejects.toThrow("the finalizer failed");
  await preserve().catch(() => {});
  expect(order).toEqual(["finalizer", "flush:3000", "finalizer", "flush:3000"]);
  // No finalizer registered yet (a signal before the session exists): the flush alone.
  order.length = 0;
  await preserveThenFlushSessionSync(() => undefined, sender)();
  expect(order).toEqual(["flush:3000"]);
});

test("full-screen shell: one sender is started, and it is flushed after the full-screen shell returned, in agent and in chat mode", async () => {
  for (const mode of ["--agent", "--chat"] as const) {
    const order: string[] = [];
    const { start } = recordingSender(order);
    await shellCommand([mode, "--provider", "fake", "--model", "fake-echo"], {
      cacheDir: root,
      isTty: true,
      checkVersion: UP_TO_DATE,
      startSessionSync: start,
      launchAgent: async () => { order.push("ui-returned"); return true; },
      launchChat: async () => { order.push("ui-returned"); return true; },
    });
    expect(order).toEqual(["start", "ui-returned", "flush:3000"]);
  }
});

test("readline shell, one prompt: the flush comes after session-finalized was signalled, then the sender is stopped", async () => {
  const order: string[] = [];
  const { start } = recordingSender(order);
  const unsubscribe = subscribeSessionSync((signal) => { order.push(signal.type); });
  const written = process.stdout.write.bind(process.stdout);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    await shellCommand(["--print", "say something", "--provider", "fake", "--model", "fake-echo"], { checkVersion: UP_TO_DATE, startSessionSync: start });
  } finally {
    process.stdout.write = written;
    unsubscribe();
  }
  expect(order[0]).toBe("start");
  expect(order).toContain("session-finalized");
  expect(order.slice(order.lastIndexOf("session-finalized") + 1)).toEqual(["flush:3000", "stop"]);
  expect(order.filter((step) => step.startsWith("flush"))).toHaveLength(1);
});
