// Flow 570, S1: every place that writes a reviewer prompt asks for independent lookups in one message.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { reviewerTask } from "./dispatch-wave";
import { BATCH_LOOKUPS } from "./reviewer-brief";

const SKILLS = path.join(import.meta.dir, "..", "gdskills", "bundled", "skills");
const read = (file: string): string => readFileSync(path.join(SKILLS, file), "utf8");

describe("independent lookups go in one message", () => {
  test("the wave task carries the sentence once", () => {
    const task = reviewerTask({
      dispatch: { reviewer: "review-logic", wave: 1, reason: "first pass", slices: ["slice-01"] } as unknown as Parameters<typeof reviewerTask>[0]["dispatch"],
      inputFile: "inputs/review-logic-w1.json",
      resultFile: "raw/review-logic-w1.txt",
      sliceFiles: ["slices/slice-01.diff"],
      model: {} as Parameters<typeof reviewerTask>[0]["model"],
    });
    expect(task.split(BATCH_LOOKUPS)).toHaveLength(2);
  });

  test("the skill's brief quotes the same sentence for prompts written by hand", () => {
    const line = read("review/review-orchestrator/SKILL.md").split("\n").find((text) => text.startsWith("**Prompt text**")) ?? "";
    expect(line).toContain(BATCH_LOOKUPS);
  });

  test("the Desktop plan uses the shared sentence", () => {
    const source = readFileSync(path.join(import.meta.dir, "..", "commands", "review-plan-desktop.ts"), "utf8");
    expect(source).toContain("${BATCH_LOOKUPS}");
  });

  test("task-implementer asks for it where its reading starts, and keeps dependent calls apart", () => {
    const skill = read("orchestration/task-implementer/SKILL.md");
    const research = skill.slice(skill.indexOf("### Phase 2: RESEARCH"), skill.indexOf("**2.0 Read job context"));
    expect(research).toContain("in one message");
    expect(research).toContain("Wait for a result only when the next call needs it.");
  });
});
