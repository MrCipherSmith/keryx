// The Telegram runtime record is cleared only by the process that wrote it: a stopping process must not
// remove the record a newer process has since written for the same directory.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { assistantTelegramStatePath, ensureAssistantDir } from "./paths";
import { makeDir } from "./telegram.test-helpers";
import { readTelegramRuntime, removeTelegramRuntimeIfOwnedBy, writeTelegramRuntime } from "./telegram-runtime";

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
