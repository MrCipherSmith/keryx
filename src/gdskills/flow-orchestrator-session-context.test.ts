// Flow 570 T10: a flow goes on in a small context. Pins the step where an agent reads it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const SKILL = readFileSync(
  path.join(import.meta.dir, "bundled", "skills", "orchestration", "flow-orchestrator", "SKILL.md"),
  "utf8",
);

const step = SKILL.split("\n").find((line) => line.startsWith("**A small session, first.**")) ?? "";

describe("flow-orchestrator measures the session before a task and before a review round", () => {
  test("it stands before the dispatch steps, ahead of the recorded attempt", () => {
    const at = SKILL.indexOf(step);
    expect(step).not.toBe("");
    expect(at).toBeGreaterThan(SKILL.indexOf("### Per dispatch"));
    expect(at).toBeLessThan(SKILL.indexOf("1. **Resolve project context.**"));
    expect(step).toContain("before recording a task's first attempt and before every review round, fix rounds included");
  });

  test("the review step and the progress list point at it", () => {
    expect(SKILL).toContain('5. Check the session size (Phase 2, "A small session, first") and the bounds');
    expect(SKILL).toContain("per task: session size → resolve-context");
  });

  test("it moves only at a clean boundary, with the package holding what the next session needs", () => {
    expect(step).toContain("once no subagent is running and accepted work is committed");
    expect(step).toContain("first end `journal.md` with the next step and every operator answer it does not hold yet");
  });

  test("it asks only on `large`, and never where a new session would stop the caller", () => {
    expect(step).toContain("`keryx review session-context --flow <id> --json`");
    expect(step).toContain("`small`, `unknown` or a failed command: go on silently.");
    const large = step.slice(step.indexOf("`large`:"), step.indexOf("Otherwise one question"));
    expect(large).toContain("do not ask in a dispatched or unattended run, or when another skill runs this one inline");
    expect(large).toContain("go on and name it in the completion report");
  });

  test("it never starts a session without the operator's yes, and asks once per session", () => {
    expect(step).toContain("Never start a session without that yes.");
    expect(step).toContain("do not ask again in this session");
  });

  test("a session started from the prompt resumes the named flow without asking which one", () => {
    expect(SKILL).toContain("2. The prompt names the flow to resume: that is the answer, go to 3. Otherwise, if one exists, ask once");
  });
});
