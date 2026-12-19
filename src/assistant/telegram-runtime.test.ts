// The Telegram runtime record is cleared only by the process that wrote it: a stopping process must not
// remove the record a newer process has since written for the same directory.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantPidPath, assistantTelegramLockPath, assistantTelegramStatePath, ensureAssistantDir } from "./paths";
import { stopAssistant } from "./process";
import { acquireTelegramLock } from "./telegram-lock";
import { makeDir } from "./telegram.test-helpers";
import {
  assistantProcessIsAlive,
  isAssistantCommand,
  readTelegramRuntime,
  removeTelegramRuntimeIfOwnedBy,
  writeTelegramRuntime,
} from "./telegram-runtime";

let dir: string;
beforeEach(() => {
  dir = makeDir("runtime");
  ensureAssistantDir(dir);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("removeTelegramRuntimeIfOwnedBy", () => {
  test("removes the record of the pid that wrote it", () => {
    writeTelegramRuntime(dir, { pid: 111, state: "active" });
    removeTelegramRuntimeIfOwnedBy(dir, 111);
    expect(existsSync(assistantTelegramStatePath(dir))).toBe(false);
  });

  test("leaves another process's record alone", () => {
    writeTelegramRuntime(dir, { pid: 222, state: "active" });
    removeTelegramRuntimeIfOwnedBy(dir, 111);
    expect(readTelegramRuntime(dir)).toEqual({ pid: 222, state: "active" });
  });

  test("with no record there is nothing to remove and nothing thrown", () => {
    expect(() => removeTelegramRuntimeIfOwnedBy(dir, 111)).not.toThrow();
    expect(existsSync(assistantTelegramStatePath(dir))).toBe(false);
  });
});

describe("a pid file whose pid the OS gave to another program (S-05)", () => {
  test("only an assistant command line counts as the assistant", () => {
    expect(isAssistantCommand("/usr/local/bin/keryx assistant run")).toBe(true);
    expect(isAssistantCommand("/Users/me/.bun/bin/bun --smol /opt/keryx/src/cli.ts assistant run --dir /tmp/x")).toBe(true);
    expect(isAssistantCommand("/usr/bin/vim notes.txt")).toBe(false);
    expect(isAssistantCommand("bun test src/assistant/process.test.ts")).toBe(false);
    expect(isAssistantCommand("bun test src/assistant src/lib")).toBe(false);
    expect(isAssistantCommand("/usr/local/bin/keryx assistant status")).toBe(false);
    expect(isAssistantCommand("/usr/local/bin/keryx serve")).toBe(false);
  });

  test("a live pid with another command line is not the assistant; with no ps to ask, liveness decides", () => {
    expect(assistantProcessIsAlive(process.pid, () => "/usr/bin/vim notes.txt")).toBe(false);
    expect(assistantProcessIsAlive(process.pid, () => "/usr/local/bin/keryx assistant run")).toBe(true);
    expect(assistantProcessIsAlive(process.pid, () => undefined)).toBe(true);
    // This test process runs, but it is `bun test`, not the assistant.
    expect(assistantProcessIsAlive(process.pid)).toBe(process.platform === "win32");
  });

  test.skipIf(process.platform === "win32")("stop never signals a reused pid: the stale files are removed instead", async () => {
    writeOwnerOnlyFileAtomic(assistantPidPath(dir), `${process.pid}\n`);
    const signals: number[] = [];
    const stopped = await stopAssistant({ dir, kill: (pid) => signals.push(pid), timeoutMs: 50, pollMs: 5 });
    expect(stopped).toEqual({ ok: true, stopped: false, pid: null });
    expect(signals).toEqual([]);
    expect(existsSync(assistantPidPath(dir))).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a poller lock held by a reused pid is taken over", () => {
    writeOwnerOnlyFileAtomic(assistantTelegramLockPath(dir), `${process.pid}\n`);
    const lock = acquireTelegramLock({ dir, pid: 424_242 });
    expect(lock.ok).toBe(true);
    if (lock.ok) lock.release();
  });
});
