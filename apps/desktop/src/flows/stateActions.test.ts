import { describe, expect, test } from "bun:test";
import { blockReason, nextStepHint, stateActions, type StateActionId } from "./model";

const on = (status: string, blocked = false, criteria = 2): Record<StateActionId | string, boolean> =>
  Object.fromEntries(stateActions({ status, blocked }, criteria).map((a) => [a.id, a.enabled]));

describe("flow state buttons follow keryx's transitions", () => {
  test("initializing: freeze is the step, start is off and says to freeze first", () => {
    expect(on("initializing")).toEqual({ freeze: true, start: false, block: true, next: true });
    const start = stateActions({ status: "initializing", blocked: false }, 2).find((a) => a.id === "start")!;
    expect(start.hint).toMatch(/Freeze the criteria first/);
    expect(nextStepHint({ status: "initializing", blocked: false }, 2)).toMatch(/freeze the criteria/);
  });

  test("initializing with no criteria: freeze is off and says to write them", () => {
    const freeze = stateActions({ status: "initializing", blocked: false }, 0).find((a) => a.id === "freeze")!;
    expect(freeze.enabled).toBe(false);
    expect(freeze.hint).toMatch(/criterion/);
    expect(nextStepHint({ status: "initializing", blocked: false }, 0)).toMatch(/write the acceptance criteria/);
  });

  test("ready: start is on, freeze reads as done", () => {
    expect(on("ready")).toEqual({ freeze: false, start: true, block: true, next: true });
    expect(stateActions({ status: "ready", blocked: false }, 2)[0]!.label).toBe("Criteria frozen");
  });

  test("in progress and later: start is off", () => {
    for (const status of ["in-progress", "implemented", "completing"]) {
      expect(on(status).start).toBe(false);
      expect(nextStepHint({ status, blocked: false }, 2)).toBeNull();
    }
  });

  test("blocked: only unblock and next; done: nothing", () => {
    expect(on("ready", true)).toEqual({ freeze: false, start: false, unblock: true, next: true });
    expect(on("done")).toEqual({ freeze: false, start: false, block: false, next: false });
  });

  test("the four slots always show, so the next step stays visible", () => {
    for (const status of ["initializing", "ready", "in-progress", "done"]) {
      expect(stateActions({ status, blocked: false }, 1)).toHaveLength(4);
    }
  });
});

describe("one primary next step", () => {
  const primaryOf = (status: string, blocked = false, criteria = 2) =>
    stateActions({ status, blocked }, criteria).filter((a) => a.primary).map((a) => a.id);

  test("the primary follows nextStepHint: unblock, freeze, start, else none", () => {
    expect(primaryOf("ready", true)).toEqual(["unblock"]);
    expect(primaryOf("initializing")).toEqual(["freeze"]);
    expect(primaryOf("initializing", false, 0)).toEqual([]);
    expect(primaryOf("ready")).toEqual(["start"]);
    for (const status of ["in-progress", "implemented", "completing", "done"]) expect(primaryOf(status)).toEqual([]);
  });

  test("never more than one primary, and it is always enabled", () => {
    for (const status of ["initializing", "ready", "in-progress", "implemented", "completing", "done", "blocked", "other"]) {
      for (const blocked of [false, true]) {
        for (const criteria of [0, 3]) {
          const primaries = stateActions({ status, blocked }, criteria).filter((a) => a.primary);
          expect(primaries.length).toBeLessThanOrEqual(1);
          expect(primaries.every((a) => a.enabled)).toBe(true);
        }
      }
    }
  });

  test("blockReason reads the newest block entry", () => {
    expect(blockReason([{ at: "2", event: "unblocked", detail: null }, { at: "1", event: "blocked", detail: "waiting on review" }])).toBe("waiting on review");
    expect(blockReason([{ at: "1", event: "journal", detail: "blocked: needs a key" }])).toBe("needs a key");
    expect(blockReason([])).toBeNull();
  });
});
