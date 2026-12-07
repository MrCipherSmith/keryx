// Where the shell starts the session sync sender and where it flushes it
// (hub-session-sync 5.2). The sender itself is tested in
// src/session/sync/sender.test.ts; here a recording stand-in is passed through
// the `startSessionSync` seam, so each test fails when the shell stops calling
// `flush` at that exit.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createSession } from "../session/store";
import { enqueueOutboxEntry, recordOutboxFailure } from "../session/sync/outbox";
import type { SessionSyncSender, SessionSyncSenderOptions } from "../session/sync/sender";
import { subscribeSessionSync } from "../session/sync/signal";
import { resetSessionSyncStatusFeed, subscribeSessionSyncStatus } from "../session/sync/status";
import type { UploadOutcome } from "../session/sync/uploader";
import {
  SESSION_SYNC_EXIT_FLUSH_MS,
  makeSignalShutdown,
  preserveThenFlushSessionSync,
  shellCommand,
  type ShellCommandRuntime,
  type SignalShutdownParts,
} from "./shell";

const UP_TO_DATE = async () => ({ status: "up-to-date" as const, currentVersion: "test", latestVersion: "test", source: "cache" as const });

/** A sender that only records, in `order`, what the shell asked of it, and keeps the options it was started with. */
function recordingSender(order: string[]): {
  start: NonNullable<ShellCommandRuntime["startSessionSync"]>;
  sender: SessionSyncSender;
  options: () => SessionSyncSenderOptions | undefined;
} {
  const sender: SessionSyncSender = {
    flush: async (deadlineMs) => { order.push(`flush:${deadlineMs}`); },
    stop: () => { order.push("stop"); },
  };
  let started: SessionSyncSenderOptions | undefined;
  return { sender, options: () => started, start: (options) => { order.push("start"); started = options; return sender; } };
}

const REFUSED: UploadOutcome = { kind: "failed", code: "not-found", message: "The Hub does not know this session.", retryable: false };
const LATER = "2030-01-01T00:20:00.000Z";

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
  resetSessionSyncStatusFeed();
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

test("full-screen shell: one sender is started, and after the full-screen shell returned it is flushed and then stopped, in agent and in chat mode", async () => {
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
    // Flush, then stop: an upload still in flight past the deadline is abandoned instead of holding the process.
    expect(order).toEqual(["start", "ui-returned", "flush:3000", "stop"]);
  }
});

test("full-screen shell that throws is an exit too: flush, then stop", async () => {
  const order: string[] = [];
  const { start } = recordingSender(order);
  const run = shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo"], {
    cacheDir: root,
    isTty: true,
    checkVersion: UP_TO_DATE,
    startSessionSync: start,
    launchAgent: async () => { order.push("ui-threw"); throw new Error("the renderer failed"); },
  });
  expect(run).rejects.toThrow("the renderer failed");
  await run.catch(() => {});
  expect(order).toEqual(["start", "ui-threw", "flush:3000", "stop"]);
});

test("the sender is started with an observer that feeds the status feed: an outcome it is told about reaches a subscriber", async () => {
  const order: string[] = [];
  const { start, options } = recordingSender(order);
  await shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo"], {
    cacheDir: root, isTty: true, checkVersion: UP_TO_DATE, startSessionSync: start, launchAgent: async () => true,
  });
  const dataDir = path.join(root, "data");
  const handle = createSession({ cwd: root, dataDir, provider: "fake", model: "fake-echo" });
  const ref = { sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath };
  enqueueOutboxEntry(ref, dataDir);
  recordOutboxFailure(handle.dir, "failing", { code: REFUSED.code, message: REFUSED.message, nextAttemptAt: LATER }, dataDir);
  const heard: string[] = [];
  subscribeSessionSyncStatus((change) => { heard.push(`${change.sessionDir === handle.dir ? "this" : "other"}:${change.status.state}:${change.status.reason}`); });
  options()?.onOutcome?.(ref, REFUSED);
  expect(heard).toEqual(["this:failing:not-found"]);
});

test("fall-through to the readline shell: the sender is not stopped before the readline session ended, and that session prints the sync notice of its own session", async () => {
  const order: string[] = [];
  const { start, options } = recordingSender(order);
  const stdin = Object.assign(new PassThrough(), { isTTY: true });
  const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
  const written = process.stdout.write.bind(process.stdout);
  let output = "";
  process.stdout.write = ((chunk: string | Uint8Array) => { output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"); return true; }) as typeof process.stdout.write;
  const unsubscribe = subscribeSessionSync((signal) => {
    order.push(signal.type);
    if (signal.type !== "turn-completed") return;
    // What the sender leaves and reports after the Hub refused this session's upload.
    const ref = { sessionId: signal.sessionId, sessionDir: signal.sessionDir, projectPath: signal.projectPath };
    enqueueOutboxEntry(ref);
    recordOutboxFailure(signal.sessionDir, "failing", { code: REFUSED.code, message: REFUSED.message, nextAttemptAt: LATER });
    options()?.onOutcome?.(ref, REFUSED);
    stdin.end();
  });
  try {
    stdin.write("say something\n");
    await shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo"], {
      cacheDir: root,
      isTty: true,
      checkVersion: UP_TO_DATE,
      startSessionSync: start,
      launchAgent: async () => { order.push("ui-returned"); return false; },
    });
  } finally {
    process.stdout.write = written;
    unsubscribe();
    if (realStdin !== undefined) Object.defineProperty(process, "stdin", realStdin);
  }
  expect(order.slice(0, 3)).toEqual(["start", "ui-returned", "flush:3000"]);
  expect(order).toContain("turn-completed");
  // One stop, and it is the last thing: after the readline session's own flush.
  expect(order.filter((step) => step === "stop")).toHaveLength(1);
  expect(order.slice(-2)).toEqual(["flush:3000", "stop"]);
  expect(order.indexOf("stop")).toBeGreaterThan(order.lastIndexOf("session-finalized"));
  expect(output).toContain("Session sync: failing (not-found): The Hub does not know this session.");
  expect(output.split("Session sync: failing").length - 1).toBe(1);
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
