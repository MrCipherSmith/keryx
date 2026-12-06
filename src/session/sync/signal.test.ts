import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import type { NormalizedMessage } from "../../harness/provider/types";
import { createSession, persistHistory, type SessionHandle } from "../store";
import {
  emitSessionSyncSignal,
  isInteractiveReplRun,
  resolveSessionRunKind,
  subscribeSessionSync,
  type SessionSyncSignal,
} from "./signal";

// The subscriber list is module state: every test registers through `subscribe`
// so `afterEach` removes what it added.
const cleanups: (() => void)[] = [];

function subscribe(listener: (signal: SessionSyncSignal) => unknown): () => void {
  const off = subscribeSessionSync(listener);
  cleanups.push(off);
  return off;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function handle(overrides: Partial<SessionHandle["summary"]> = {}): SessionHandle {
  return {
    dir: "/data/sessions/key/s-1",
    summary: {
      schemaVersion: 1,
      id: "s-1",
      projectKey: "key",
      projectPath: "/work/project",
      title: "t",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      messageCount: 0,
      archiveMessageCount: 0,
      compactCount: 0,
      ...overrides,
    },
  };
}

const AT = "2026-02-03T04:05:06.000Z";
const now = (): string => AT;

describe("delivery", () => {
  test("a subscriber receives the event with the session id, directory, project path, surface and time", () => {
    const seen: SessionSyncSignal[] = [];
    subscribe((signal) => seen.push(signal));

    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-readline", interactive: true, now });
    emitSessionSyncSignal({ type: "session-finalized", handle: handle(), surface: "desktop", interactive: true, now });

    expect(seen).toEqual([
      { type: "turn-completed", sessionId: "s-1", sessionDir: "/data/sessions/key/s-1", projectPath: "/work/project", surface: "shell-readline", runKind: "interactive", at: AT },
      { type: "session-finalized", sessionId: "s-1", sessionDir: "/data/sessions/key/s-1", projectPath: "/work/project", surface: "desktop", runKind: "interactive", at: AT },
    ]);
  });

  test("without an injected clock the time is an ISO timestamp", () => {
    const seen: SessionSyncSignal[] = [];
    subscribe((signal) => seen.push(signal));
    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-tui", interactive: true });
    expect(new Date(seen[0]?.at ?? "").toISOString()).toBe(seen[0]?.at ?? "missing");
  });

  test("unsubscribe stops delivery, and calling it twice removes nothing else", () => {
    const first: string[] = [];
    const second: string[] = [];
    const offFirst = subscribe((signal) => first.push(signal.type));
    subscribe((signal) => second.push(signal.type));

    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-tui", interactive: true, now });
    offFirst();
    offFirst();
    emitSessionSyncSignal({ type: "session-finalized", handle: handle(), surface: "shell-tui", interactive: true, now });

    expect(first).toEqual(["turn-completed"]);
    expect(second).toEqual(["turn-completed", "session-finalized"]);
  });

  test("with no subscribers an emit does nothing, and does not read the clock", () => {
    let clockReads = 0;
    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "desktop", interactive: true, now: () => { clockReads += 1; return AT; } });
    expect(clockReads).toBe(0);
  });

  test("a subscriber that unsubscribes during dispatch does not make a later one miss the event", () => {
    const seen: string[] = [];
    const offSelf = subscribe(() => { seen.push("first"); offSelf(); });
    subscribe(() => seen.push("second"));

    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "desktop", interactive: true, now });
    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "desktop", interactive: true, now });

    expect(seen).toEqual(["first", "second", "second"]);
  });

  test("a subscriber that alters its event does not alter what the next one receives", () => {
    const seen: string[] = [];
    subscribe((signal) => { signal.sessionId = "altered"; });
    subscribe((signal) => seen.push(signal.sessionId));
    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "desktop", interactive: true, now });
    expect(seen).toEqual(["s-1"]);
  });
});

describe("a subscriber cannot fail or delay the emitting call (AC2)", () => {
  test("a throwing subscriber does not make the emit throw, and later subscribers still receive the event", () => {
    const seen: string[] = [];
    subscribe(() => { throw new Error("subscriber failed"); });
    subscribe((signal) => seen.push(signal.type));

    expect(() => emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-readline", interactive: true, now })).not.toThrow();
    expect(seen).toEqual(["turn-completed"]);
  });

  test("a subscriber returning a promise that never settles does not delay the call", () => {
    const order: string[] = [];
    subscribe(() => { order.push("hanging"); return new Promise<void>(() => {}); });
    subscribe(() => order.push("after-hanging"));

    const returned: unknown = emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-readline", interactive: true, now });
    // No await between the emit and here: the call returned synchronously.
    order.push("code-after-emit");

    expect(returned).toBeUndefined();
    expect(order).toEqual(["hanging", "after-hanging", "code-after-emit"]);
  });

  test("a subscriber returning a rejecting promise produces no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      const seen: string[] = [];
      subscribe(() => Promise.reject(new Error("rejected in a subscriber")));
      subscribe(async () => { throw new Error("thrown in an async subscriber"); });
      subscribe((signal) => seen.push(signal.type));

      emitSessionSyncSignal({ type: "session-finalized", handle: handle(), surface: "desktop", interactive: true, now });
      expect(seen).toEqual(["session-finalized"]);

      // Unhandled rejections are reported after the microtask queue drains; one
      // macrotask later any that existed have been reported.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a thenable whose `then` throws is contained as well", () => {
    const seen: string[] = [];
    subscribe(() => ({ then: () => { throw new Error("then failed"); } }));
    subscribe((signal) => seen.push(signal.type));
    expect(() => emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "desktop", interactive: true, now })).not.toThrow();
    expect(seen).toEqual(["turn-completed"]);
  });

  test("a malformed handle does not throw and delivers nothing", () => {
    const seen: SessionSyncSignal[] = [];
    subscribe((signal) => seen.push(signal));
    const malformed = [undefined, null, {}, { dir: "/x" }, { summary: null, dir: "/x" }];
    for (const value of malformed) {
      expect(() => emitSessionSyncSignal({ type: "turn-completed", handle: value as unknown as SessionHandle, surface: "desktop", interactive: true, now })).not.toThrow();
    }
    expect(() => emitSessionSyncSignal(undefined as unknown as Parameters<typeof emitSessionSyncSignal>[0])).not.toThrow();
    expect(seen).toEqual([]);
  });

  test("a clock that throws does not make the emit throw", () => {
    subscribe(() => {});
    expect(() => emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "desktop", interactive: true, now: () => { throw new Error("clock failed"); } })).not.toThrow();
  });
});

describe("an emit does not change what the session store wrote (AC2)", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function snapshot(dir: string): Record<string, string> {
    const files: Record<string, string> = {};
    const walk = (relative: string): void => {
      for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) walk(name);
        else files[name] = readFileSync(path.join(dir, name)).toString("base64");
      }
    };
    walk("");
    return files;
  }

  test("every file under the data directory is byte-identical before and after emits with subscribers attached", () => {
    root = mkdtempSync(path.join(tmpdir(), "keryx-sync-signal-"));
    const dataDir = path.join(root, "data");
    const cwd = path.join(root, "repo");
    const history: NormalizedMessage[] = [
      { role: "user", content: "first question" },
      { role: "assistant", content: "first answer" },
    ];
    const created = createSession({ cwd, dataDir, provider: "scripted", model: "m" });
    const live = persistHistory(created, history, { archive: history, provider: "scripted", model: "m" });
    const before = snapshot(dataDir);
    expect(Object.keys(before).some((name) => name.endsWith("context.jsonl"))).toBe(true);

    const seen: SessionSyncSignal[] = [];
    subscribe((signal) => seen.push(signal));
    subscribe(() => { throw new Error("subscriber failed"); });
    subscribe(() => new Promise<void>(() => {}));
    emitSessionSyncSignal({ type: "turn-completed", handle: live, surface: "shell-readline", interactive: true });
    emitSessionSyncSignal({ type: "session-finalized", handle: live, surface: "shell-readline", interactive: true });

    expect(seen.map((signal) => [signal.type, signal.sessionId, signal.sessionDir])).toEqual([
      ["turn-completed", live.summary.id, live.dir],
      ["session-finalized", live.summary.id, live.dir],
    ]);
    expect(snapshot(dataDir)).toEqual(before);
  });
});

describe("resolveSessionRunKind (AC3)", () => {
  const cases: [string, Parameters<typeof resolveSessionRunKind>[0], boolean, ReturnType<typeof resolveSessionRunKind>][] = [
    ["interactive surface, plain summary", {}, true, "interactive"],
    ["interactive surface, runMode interactive", { runMode: "interactive" }, true, "interactive"],
    ["interactive surface, a model provider", { provider: "anthropic" }, true, "interactive"],
    ["surface did not declare interactive", {}, false, "unattended"],
    ["surface did not declare interactive, runMode interactive", { runMode: "interactive" }, false, "unattended"],
    ["interactive surface, runMode unattended", { runMode: "unattended" }, true, "unattended"],
    ["external-agent run record on an interactive surface", { provider: "acp:some-agent" }, true, "external-agent"],
    ["external-agent run record, not interactive", { provider: "acp:some-agent" }, false, "external-agent"],
    ["external-agent run record marked unattended", { provider: "acp:some-agent", runMode: "unattended" }, true, "external-agent"],
  ];
  for (const [name, summary, interactive, expected] of cases) {
    test(`${name} -> ${expected}`, () => {
      expect(resolveSessionRunKind(summary, interactive)).toBe(expected);
    });
  }

  test("a non-boolean truthy value is not a declaration of interactivity", () => {
    expect(resolveSessionRunKind({}, "yes" as unknown as boolean)).toBe("unattended");
    expect(resolveSessionRunKind({}, undefined as unknown as boolean)).toBe("unattended");
  });

  test("the emitted event carries the resolved run kind", () => {
    const kinds: string[] = [];
    subscribe((signal) => kinds.push(signal.runKind));
    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-readline", interactive: true, now });
    emitSessionSyncSignal({ type: "turn-completed", handle: handle(), surface: "shell-readline", interactive: false, now });
    emitSessionSyncSignal({ type: "turn-completed", handle: handle({ runMode: "unattended" }), surface: "shell-readline", interactive: true, now });
    emitSessionSyncSignal({ type: "turn-completed", handle: handle({ provider: "acp:some-agent" }), surface: "shell-readline", interactive: true, now });
    expect(kinds).toEqual(["interactive", "unattended", "unattended", "external-agent"]);
  });
});

describe("isInteractiveReplRun", () => {
  test("only a terminal with no one-shot prompt is a person at the keyboard", () => {
    expect(isInteractiveReplRun({ stdinIsTty: true, oneShotPrompt: undefined })).toBe(true);
    expect(isInteractiveReplRun({ stdinIsTty: true, oneShotPrompt: "summarize the diff" })).toBe(false);
    expect(isInteractiveReplRun({ stdinIsTty: false, oneShotPrompt: undefined })).toBe(false);
    expect(isInteractiveReplRun({ stdinIsTty: false, oneShotPrompt: "summarize the diff" })).toBe(false);
  });

  test("a stream that does not say it is a terminal is not one, and an empty one-shot prompt is still a one-shot run", () => {
    expect(isInteractiveReplRun({ stdinIsTty: undefined, oneShotPrompt: undefined })).toBe(false);
    expect(isInteractiveReplRun({ stdinIsTty: true, oneShotPrompt: "" })).toBe(false);
  });
});
