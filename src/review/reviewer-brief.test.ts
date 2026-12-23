// Flow 570, S1: reviewer prompts ask for independent lookups in one message. The Desktop plan and the native
// agents of `--hierarchical` are checked on their built prompts: `review-plan-desktop.test.ts`, `native-adapter.test.ts`.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { reviewerTask, type ReviewerModelBlock } from "./dispatch-wave";
import type { NextDispatch } from "./review-next";
import { BATCH_LOOKUPS } from "./reviewer-brief";

const SKILLS = path.join(import.meta.dir, "..", "gdskills", "bundled", "skills");
const read = (file: string): string => readFileSync(path.join(SKILLS, file), "utf8");

describe("independent lookups go in one message", () => {
  test("the wave task carries the sentence once", () => {
    const dispatch: NextDispatch = {
      reviewer: "review-logic", wave: 1, wavesLeft: 1, slices: ["slice-01"], paths: ["/p/slices/slice-01.diff"], bytes: 100,
      reason: "missing", detail: "no reply yet", tier: "middle", tierReason: "base:standard", modelClass: "standard",
      result: "raw/review-logic-w1.txt",
    };
    const model: ReviewerModelBlock = { tier: "standard", tier_reasons: ["base:standard"], tier_resolution: "session-fallback", model_discovery: {}, inherit: true };
    const task = reviewerTask({
      dispatch,
      inputFile: "inputs/review-logic-w1.json",
      resultFile: "raw/review-logic-w1.txt",
      sliceFiles: ["slices/slice-01.diff"],
      model,
    });
    expect(task.split(BATCH_LOOKUPS)).toHaveLength(2);
  });

  test("the skill's brief quotes the same sentence for prompts written by hand", () => {
    const line = read("review/review-orchestrator/SKILL.md").split("\n").find((text) => text.startsWith("**Prompt text**")) ?? "";
    expect(line).toContain(BATCH_LOOKUPS);
  });

  test("task-implementer asks for it where its reading starts, and keeps dependent calls apart", () => {
    const skill = read("orchestration/task-implementer/SKILL.md");
    const research = skill.slice(skill.indexOf("### Phase 2: RESEARCH"), skill.indexOf("**2.0 Read job context"));
    expect(research).toContain("in one message");
    expect(research).toContain("Wait for a result only when the next call needs it.");
  });
});
