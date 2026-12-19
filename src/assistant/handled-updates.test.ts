// S-01: the update ids the assistant handled survive a restart, stay bounded, and age out.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync, statSync } from "node:fs";
import path from "node:path";
import { HANDLED_UPDATE_TTL_MS, HANDLED_UPDATES_FILE, HANDLED_UPDATES_KEEP, openHandledUpdates } from "./handled-updates";
import { assistantDirPath } from "./paths";
import { makeDir, T0 } from "./telegram.test-helpers";

let dir: string;
beforeEach(() => {
  dir = makeDir("handled");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("handled update ids", () => {
  test("an id handled before a restart is known after it, in an owner-only file", () => {
    openHandledUpdates(dir, () => T0).add(41);
    const reopened = openHandledUpdates(dir, () => T0 + 1_000);
    expect(reopened.has(41)).toBe(true);
    expect(reopened.has(42)).toBe(false);
    if (process.platform !== "win32") expect(statSync(path.join(assistantDirPath(dir), HANDLED_UPDATES_FILE)).mode & 0o077).toBe(0);
  });

  test("only the newest ids are kept", () => {
    const handled = openHandledUpdates(dir, () => T0);
    for (let id = 1; id <= HANDLED_UPDATES_KEEP + 10; id += 1) handled.add(id);
    const reopened = openHandledUpdates(dir, () => T0);
    expect(reopened.has(1)).toBe(false);
    expect(reopened.has(10)).toBe(false);
    expect(reopened.has(11)).toBe(true);
    expect(reopened.has(HANDLED_UPDATES_KEEP + 10)).toBe(true);
  });

  test("an id older than Telegram keeps updates is forgotten, so a reset numbering is not mistaken for repeats", () => {
    let clock = T0;
    const handled = openHandledUpdates(dir, () => clock);
    handled.add(5);
    clock += HANDLED_UPDATE_TTL_MS + 1;
    expect(handled.has(5)).toBe(false);
    expect(openHandledUpdates(dir, () => clock).has(5)).toBe(false);
  });
});
