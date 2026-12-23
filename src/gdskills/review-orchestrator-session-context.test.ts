// Flow 570 T9: a review round starts in a small context. Pins the preflight step where an agent reads it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ENGINE = path.join(import.meta.dir, "bundled", "skills", "review", "review-orchestrator");
const SKILL = readFileSync(path.join(ENGINE, "SKILL.md"), "utf8");
const DETAIL = readFileSync(path.join(ENGINE, "SKILL.detail.md"), "utf8");

const step = SKILL.split("\n").find((line) => line.startsWith("   - **2a. ")) ?? "";

describe("preflight 2a: the session's context is measured before a round", () => {
  test("it comes after the check that can end the round, and the other items keep their numbers", () => {
    const at = SKILL.indexOf(step);
    expect(step).not.toBe("");
    expect(at).toBeGreaterThan(SKILL.indexOf("2. **Is a round needed?**"));
    expect(at).toBeLessThan(SKILL.indexOf("3. **Round ceiling.**"));
    expect(step).toContain("Only when item 2 says a round is needed.");
  });

  test("a round that a flow, a job or another skill runs inline is never asked to move", () => {
    const large = step.slice(step.indexOf("`large`:"), step.indexOf("Otherwise one question"));
    expect(large).toContain("do not ask when unattended, or when a flow, a job or another skill runs this round inline");
    expect(large).toContain("go on and report that the round ran in a large context");
  });

  test("a new session gets the command's prompt, and this one stops with or without a session tool", () => {
    expect(step).toContain("its prompt is `handoff` plus this round's operator options");
    expect(step).toContain("Start it with the host's session tool and stop with one line; without one, print it for after `/clear` or a new session, and stop.");
  });

  test("it names the command and runs it before every round, fix re-reviews included", () => {
    expect(step).toContain("`keryx review session-context --target '<target>' --json`");
    expect(step).toContain("In Claude Code (other hosts skip this), before every round, `--fix` re-reviews included");
    expect(step).toContain("not a catch-up pass or a continued or recovered round");
  });

  test("it asks only on `large`", () => {
    expect(step).toContain("`small`, `unknown` or a failed command: go on silently.");
    expect(step).toContain("Otherwise one question with the host's question tool");
    expect(step).toContain("do not ask again in this session, later fix rounds included");
  });

  test("it never starts a session without the operator's yes", () => {
    expect(step).toContain("Never start a session without that yes.");
    expect(step).toContain("chat answers (not on disk)");
  });

  test("the detail file keeps the reason under Clean context", () => {
    const section = DETAIL.slice(DETAIL.indexOf("## Clean context"), DETAIL.indexOf("## Start questions"));
    expect(section).toContain("**A small session (Preflight 2a).**");
    expect(section).toContain("`review.json`");
  });
});
