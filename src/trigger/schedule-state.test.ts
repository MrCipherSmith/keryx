// Flow 562: the per-schedule state behind the gate's fallback limit and the notification dedupe.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensureLocksDir, keryxLocksDir } from "../lib/maintenance-lock";
import { readScheduleState, scheduleStatePath, stateOrEmpty, writeScheduleState } from "./schedule-state";

let root = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-schedule-state-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("schedule state", () => {
  test("lives beside the schedule's lock in the self-ignoring locks directory, never inside the lock", () => {
    const file = scheduleStatePath(root, "nightly");
    expect(path.dirname(file)).toBe(keryxLocksDir(root));
    expect(path.basename(file)).toBe("dispatch-schedule-nightly.state.json");
    expect(path.basename(scheduleStatePath(root, "a/b c"))).toBe("dispatch-schedule-a_b_c.state.json");
  });

  test("absent until written, then read back exactly", async () => {
    expect(await readScheduleState(root, "nightly")).toEqual({ state: "absent" });
    expect(stateOrEmpty({ state: "absent" })).toEqual({ version: 1 });
    const value = { version: 1 as const, lastFallbackAt: "2026-12-21T10:00:00.000Z", lastNotification: { blockKey: "a".repeat(64), at: "2026-12-21T11:00:00.000Z" } };
    await writeScheduleState(root, "nightly", value);
    expect(await readScheduleState(root, "nightly")).toEqual({ state: "present", value });
    expect(JSON.parse(await readFile(scheduleStatePath(root, "nightly"), "utf8"))).toEqual(value);
  });

  test("a cleared key (time only) is a valid state", async () => {
    await writeScheduleState(root, "nightly", { version: 1, lastNotification: { at: "2026-12-21T11:00:00.000Z" } });
    const read = await readScheduleState(root, "nightly");
    expect(read.state === "present" ? read.value.lastNotification : undefined).toEqual({ at: "2026-12-21T11:00:00.000Z" });
  });

  test("malformed content is unreadable, never an empty state that would re-open the limits", async () => {
    await ensureLocksDir(root);
    for (const text of ["{not json", "[]", '{"version":2}', '{"version":1,"lastFallbackAt":"garbage"}', `{"version":1,"lastNotification":{"blockKey":"short","at":"2026-12-21T11:00:00Z"}}`, '{"version":1,"lastNotification":{"at":5}}']) {
      await writeFile(scheduleStatePath(root, "nightly"), text, "utf8");
      expect((await readScheduleState(root, "nightly")).state).toBe("unreadable");
    }
  });
});
