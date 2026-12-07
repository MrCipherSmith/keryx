// Where the shell starts the session sync sender and where it flushes it
// (hub-session-sync 5.2). The sender itself is tested in
// src/session/sync/sender.test.ts; here a recording stand-in is passed through
// the `startSessionSync` seam, so each test fails when the shell stops calling
// `flush` at that exit.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createSession } from "../session/store";
import { enqueueOutboxEntry, recordOutboxBlocked, recordOutboxFailure } from "../session/sync/outbox";
import { SESSION_SYNC_EXIT_FLUSH_MS, type SessionSyncSender, type SessionSyncSenderOptions } from "../session/sync/sender";
import { subscribeSessionSync } from "../session/sync/signal";
import { noteSessionSyncOutcome, resetSessionSyncStatusFeed, subscribeSessionSyncStatus } from "../session/sync/status";
import type { UploadOutcome } from "../session/sync/uploader";
import { makeSignalShutdown, shellCommand, type ShellCommandRuntime, type SignalShutdownParts } from "./shell";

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

/**
 * Runs `body` with `stdin` in place of the process's and everything written to stdout collected instead of printed.
 * `isTty` is what the shell reads to tell a person at the keyboard from piped input.
 */
async function withTerminal(isTty: boolean, body: (stdin: PassThrough) => Promise<void>): Promise<string> {
  const stdin = Object.assign(new PassThrough(), { isTTY: isTty });
  const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
  const written = process.stdout.write.bind(process.stdout);
  let output = "";
  process.stdout.write = ((chunk: string | Uint8Array) => { output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"); return true; }) as typeof process.stdout.write;
  try {
    await body(stdin);
  } finally {
    process.stdout.write = written;
    if (realStdin !== undefined) Object.defineProperty(process, "stdin", realStdin);
  }
  return output;
}

const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 10); });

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

test("signal shutdown: the session is released right after the finalizer; the flush runs beside the job sweep and the MCP close, and the exit waits for it", async () => {
  const order: string[] = [];
  let flushed: () => void = () => {};
  const hubAnswered = new Promise<void>((resolve) => { flushed = resolve; });
  let done: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => { done = resolve; });
  const shutdown = makeSignalShutdown({
    busBox: { current: { leave: () => { order.push("bus-left"); } } as NonNullable<SignalShutdownParts["busBox"]["current"]> },
    leaseBox: { current: {} as NonNullable<SignalShutdownParts["leaseBox"]["current"]> },
    jobRegistryBox: { current: { sweepAll: async () => { order.push("jobs-swept"); } } as NonNullable<SignalShutdownParts["jobRegistryBox"]["current"]> },
    preserve: async () => { order.push("finalizer"); },
    flushSessionSync: async () => { order.push("flush-started"); await hubAnswered; order.push("flush-done"); },
    releaseLease: () => { order.push("lease-released"); },
    closeMcp: async () => { order.push("mcp-closed"); },
    closeReadline: () => {},
    exit: (code) => { order.push("exit"); done(code); },
  }, 130);
  shutdown();
  await tick();
  // The Hub has not answered: presence and lease are gone, the jobs are swept and the MCP servers closed all the same.
  expect(order).toEqual(["finalizer", "bus-left", "lease-released", "jobs-swept", "mcp-closed", "flush-started"]);
  flushed();
  expect(await exited).toBe(130);
  expect(order.slice(-2)).toEqual(["flush-done", "exit"]);
});

test("signal shutdown: a flush that never settles is cut off by the cleanup timeout, and a failing finalizer is still the exit's to report", async () => {
  const order: string[] = [];
  let done: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => { done = resolve; });
  const shutdown = makeSignalShutdown({
    busBox: { current: undefined },
    leaseBox: { current: undefined },
    jobRegistryBox: { current: undefined },
    preserve: async () => { order.push("finalizer"); throw new Error("the finalizer failed"); },
    flushSessionSync: () => { order.push("flush-started"); return new Promise<void>(() => {}); },
    releaseLease: () => { order.push("lease-released"); },
    closeMcp: async () => {},
    closeReadline: () => {},
    cleanupTimeoutMs: 20,
    exit: (code) => { order.push("exit"); done(code); },
  }, 0);
  shutdown();
  expect(await exited).toBe(1);
  expect(order).toEqual(["finalizer", "lease-released", "flush-started", "exit"]);
});

test("the readline shell's signal handlers flush the sender of this run with the exit deadline", () => {
  // The handlers are registered on the process inside `shellCommand`; a test cannot signal its own process, so the wiring is read.
  const source = readFileSync(path.join(import.meta.dir, "shell.ts"), "utf8");
  const parts = source.slice(source.indexOf("const closeAndExit = (code: number)"), source.indexOf('process.on("SIGINT", closeAndExit(130));'));
  expect(parts).toContain("preserve: async () => { await finalizerBox.current?.(); },");
  expect(parts).toContain("flushSessionSync: () => sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS),");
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

test("full-screen shell: the flush is the last thing the exit does, after the bus presence and the lease the shell still held are released", async () => {
  const order: string[] = [];
  const { start } = recordingSender(order);
  await shellCommand(["--chat", "--provider", "fake", "--model", "fake-echo"], {
    cacheDir: root,
    isTty: true,
    checkVersion: UP_TO_DATE,
    startSessionSync: start,
    launchChat: async (options) => {
      // What the chat shell leaves behind when it returns without leaving the bus: the exit's own cleanup takes it.
      const deps = options.makeShellDeps({ provider: "fake", model: "fake-echo" } as Parameters<typeof options.makeShellDeps>[0]);
      const busBox = (deps.session as { busBox: { current: unknown } }).busBox;
      busBox.current = { leave: () => { order.push("bus-left"); } };
      order.push("ui-returned");
      return true;
    },
  });
  expect(order).toEqual(["start", "ui-returned", "bus-left", "flush:3000", "stop"]);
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
  await expect(run).rejects.toThrow("the renderer failed");
  expect(order).toEqual(["start", "ui-threw", "flush:3000", "stop"]);
});

test("a shell started in a subdirectory that has its own .metaproject names the git root to the sender: the root sessions record", async () => {
  mkdirSync(path.join(root, ".git"));
  const nested = path.join(root, "packages", "app");
  mkdirSync(path.join(nested, ".metaproject"), { recursive: true });
  process.chdir(nested);
  const { start, options } = recordingSender([]);
  await shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo"], {
    cacheDir: root, isTty: true, checkVersion: UP_TO_DATE, startSessionSync: start, launchAgent: async () => true,
  });
  expect(options()?.projectPaths).toEqual([root]);
});

test("the sender is started for the checkout the shell works in, with one observer for upload outcomes and for record changes: both reach a subscriber of the status feed", async () => {
  const order: string[] = [];
  const { start, options } = recordingSender(order);
  await shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo"], {
    cacheDir: root, isTty: true, checkVersion: UP_TO_DATE, startSessionSync: start, launchAgent: async () => true,
  });
  expect(options()?.projectPaths).toEqual([root]);
  const dataDir = path.join(root, "data");
  const handle = createSession({ cwd: root, dataDir, provider: "fake", model: "fake-echo" });
  const ref = { sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath };
  const heard: string[] = [];
  subscribeSessionSyncStatus((change) => { heard.push(`${change.sessionDir === handle.dir ? "this" : "other"}:${change.status.state}:${change.status.reason}`); });
  // A turn was queued and nothing was uploaded: the record changed, and the feed is told.
  enqueueOutboxEntry(ref, dataDir);
  options()?.onRecorded?.(ref);
  expect(heard).toEqual(["this:pending:undefined"]);
  recordOutboxFailure(handle.dir, "failing", { code: REFUSED.code, message: REFUSED.message, nextAttemptAt: LATER }, dataDir);
  options()?.onOutcome?.(ref, REFUSED);
  expect(heard).toEqual(["this:pending:undefined", "this:failing:not-found"]);
});

test("fall-through to the readline shell: nothing is flushed before the prompt, the sender lives until the readline session ended, and that session prints the sync notice of its own session", async () => {
  const order: string[] = [];
  const { start, options } = recordingSender(order);
  let unsubscribe: () => void = () => {};
  const output = await withTerminal(true, async (stdin) => {
    unsubscribe = subscribeSessionSync((signal) => {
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
      unsubscribe();
    }
  });
  // No session ended when the full-screen shell could not start: the prompt does not wait on the network.
  expect(order.slice(0, 2)).toEqual(["start", "ui-returned"]);
  expect(order).toContain("turn-completed");
  // One flush and one stop, and they are the last things: after the readline session let its session go.
  expect(order.filter((step) => step.startsWith("flush"))).toHaveLength(1);
  expect(order.filter((step) => step === "stop")).toHaveLength(1);
  expect(order.slice(-2)).toEqual(["flush:3000", "stop"]);
  expect(order.indexOf("flush:3000")).toBeGreaterThan(order.lastIndexOf("session-finalized"));
  expect(output).toContain("Session sync: failing (not-found): The Hub does not know this session.");
  expect(output.split("Session sync: failing").length - 1).toBe(1);
});

test("fall-through to a readline shell that reads piped input: the sender is stopped without a flush, and the exit asks nothing more of it", async () => {
  const order: string[] = [];
  const { start } = recordingSender(order);
  await withTerminal(false, async (stdin) => {
    stdin.end();
    await shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo"], {
      cacheDir: root,
      isTty: true,
      checkVersion: UP_TO_DATE,
      startSessionSync: start,
      launchAgent: async () => { order.push("ui-returned"); return false; },
    });
  });
  expect(order).toEqual(["start", "ui-returned", "stop"]);
});

test("readline shell: a sync problem its session already had when it was opened is printed once the shell listens", async () => {
  const handle = createSession({ cwd: root, provider: "fake", model: "fake-echo" });
  const ref = { sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath };
  // Left by an earlier process, and reported to the feed before any shell listened: the start drain found no token.
  enqueueOutboxEntry(ref);
  recordOutboxBlocked(handle.dir, { code: "token-missing", message: "No personal Hub token is set.", nextAttemptAt: LATER });
  noteSessionSyncOutcome(handle.dir);
  const order: string[] = [];
  const { start } = recordingSender(order);
  const output = await withTerminal(true, async (stdin) => {
    stdin.end();
    await shellCommand(["--agent", "--provider", "fake", "--model", "fake-echo", "-r", handle.summary.id], {
      cacheDir: root,
      isTty: true,
      checkVersion: UP_TO_DATE,
      startSessionSync: start,
      launchAgent: async () => false,
    });
  });
  expect(output).toContain("Session sync: blocked (token-missing): No personal Hub token is set.");
  expect(output.split("Session sync: blocked").length - 1).toBe(1);
});

test("readline shell, one prompt: no sender is started, so the run uploads nothing and its exit waits on nothing; a sync problem of its session is not printed into the answer", async () => {
  const order: string[] = [];
  const { start } = recordingSender(order);
  const unsubscribe = subscribeSessionSync((signal) => {
    order.push(signal.type);
    if (signal.type !== "turn-completed") return;
    // A problem reported for this very session while the run is going: only a shell a person reads prints it.
    enqueueOutboxEntry({ sessionId: signal.sessionId, sessionDir: signal.sessionDir, projectPath: signal.projectPath });
    recordOutboxFailure(signal.sessionDir, "failing", { code: REFUSED.code, message: REFUSED.message, nextAttemptAt: LATER });
    noteSessionSyncOutcome(signal.sessionDir);
  });
  // A terminal on stdin: the one-shot prompt alone makes the run not driven by a person.
  const output = await withTerminal(true, async () => {
    try {
      await shellCommand(["--print", "say something", "--provider", "fake", "--model", "fake-echo"], { checkVersion: UP_TO_DATE, startSessionSync: start });
    } finally {
      unsubscribe();
    }
  });
  expect(order).toContain("turn-completed");
  expect(order).toContain("session-finalized");
  expect(order.filter((step) => step === "start" || step === "stop" || step.startsWith("flush"))).toEqual([]);
  expect(output).not.toContain("Session sync:");
});

test("full-screen shell: the notices are refreshed wherever another session becomes the open one", () => {
  // The full-screen shell has no harness that drives a resume; what `refresh` prints is tested with the status feed.
  const source = readFileSync(path.join(import.meta.dir, "..", "tui", "tui-shell.ts"), "utf8");
  const bodyOf = (header: string): string => {
    const at = source.indexOf(header);
    expect(at).toBeGreaterThanOrEqual(0);
    return source.slice(at, source.indexOf("\n    };\n", at));
  };
  // Resume, fork, the startup picker and a session opened in place of one that could not be resumed all land in `applyOpened`.
  const opened = bodyOf("const applyOpened = (");
  expect(opened.indexOf("sessionSyncNotices.current?.refresh();")).toBeGreaterThan(opened.indexOf("liveSession = opened.handle;"));
  // `/new` and `/clear`.
  const fresh = bodyOf("const startNewSession = async (");
  expect(fresh.indexOf("sessionSyncNotices.current?.refresh();")).toBeGreaterThan(fresh.indexOf("liveSession = opened.handle;"));
  expect(source.match(/liveSession = opened\.handle;/g)).toHaveLength(2);
  expect(source).toContain("const notices = subscribeSessionSyncNotices(() => liveSession.dir,");
  expect(source).toContain("sessionSyncNotices.current = notices;");
  expect(source).toContain("finally { notices.stop(); }");
});
