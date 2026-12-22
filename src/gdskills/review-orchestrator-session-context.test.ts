// Flow 570 T9: a review round starts in a small context. Pins the preflight step where an agent reads it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ENGINE = path.join(import.meta.dir, "bundled", "skills", "review", "review-orchestrator");
const SKILL = readFileSync(path.join(ENGINE, "SKILL.md"), "utf8");
const DETAIL = readFileSync(path.join(ENGINE, "SKILL.detail.md"), "utf8");

const step = SKILL.split("\n").find((line) => line.startsWith("   - **1a. ")) ?? "";

describe("preflight 1a: the session's context is measured before a round", () => {
  test("it sits right after the spawn check, and the other items keep their numbers", () => {
    const at = SKILL.indexOf(step);
    expect(step).not.toBe("");
    expect(at).toBeGreaterThan(SKILL.indexOf("1. **Can it spawn?**"));
    expect(at).toBeLessThan(SKILL.indexOf("2. **Is a round needed?**"));
  });

  test("it names the command and runs it before every round, fix re-reviews included", () => {
    expect(step).toContain("`keryx review session-context --target <target> --json`");
    expect(step).toContain("In Claude Code (other hosts skip this), before every round, `--fix` re-reviews included");
    expect(step).toContain("not a catch-up pass or a continued or recovered round");
  });

  test("it asks only on `large`", () => {
    expect(step).toContain("`small`, `unknown` or a failed command: go on silently.");
    expect(step).toContain("`large`: one question");
    expect(step).toContain("do not ask; go on and report");
    expect(step).toContain("do not ask again this round");
  });

  test("it never starts a session without the operator's yes", () => {
    expect(step).toContain("Never start a session without that yes.");
    expect(step).toContain("Unattended: do not ask;");
    expect(step).toContain("chat answers (not on disk)");
  });

  test("the detail file keeps the reason under Clean context", () => {
    const section = DETAIL.slice(DETAIL.indexOf("## Clean context"), DETAIL.indexOf("## Start questions"));
    expect(section).toContain("**A small session (Preflight 1a).**");
    expect(section).toContain("`review.json`");
  });
});
