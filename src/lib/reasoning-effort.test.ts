import { describe, expect, test } from "bun:test";
import { isReasoningEffortLevel, REASONING_EFFORT_LEVELS } from "./reasoning-effort";
import * as agent from "../commands/agent";

describe("reasoning effort vocabulary", () => {
  test("lists the levels in ascending order, off first", () => {
    expect([...REASONING_EFFORT_LEVELS]).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  });

  test("accepts exactly the listed levels, case-sensitive and untrimmed", () => {
    for (const level of REASONING_EFFORT_LEVELS) expect(isReasoningEffortLevel(level)).toBe(true);
    for (const bad of ["", "High", " high", "high ", "none", "ultra"]) expect(isReasoningEffortLevel(bad)).toBe(false);
  });

  test("commands/agent re-exports the same values", () => {
    expect(agent.REASONING_EFFORT_LEVELS).toBe(REASONING_EFFORT_LEVELS);
    expect(agent.isReasoningEffortLevel).toBe(isReasoningEffortLevel);
  });
});
