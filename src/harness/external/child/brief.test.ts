// AC27: a brief that does not validate is refused with its errors.
// AC28 (rendering half): the first prompt holds the rendered brief and the
// report contract, schema included.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderFirstPrompt, renderReportContract, stampBaseCommit, validateBrief } from "./brief";
import { loadChildSchema, type ChildTask } from "./contract";

const FIXTURES = path.join(import.meta.dir, "..", "..", "..", "gdskills", "contracts", "fixtures", "child-task");
const load = (file: string): ChildTask => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8")) as ChildTask;

describe("validateBrief (AC27)", () => {
  test("accepts a valid brief and returns it", async () => {
    const brief = load("valid-full.json");
    expect(await validateBrief(brief)).toEqual({ ok: true, value: brief });
  });

  test("refuses a brief that fails the schema, with path-qualified errors", async () => {
    const result = await validateBrief(load("invalid-no-criteria.json"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.startsWith("$.acceptance_criteria"))).toBe(true);
  });

  test("refuses a brief whose criteria share an id, which no report could answer", async () => {
    const brief = load("valid-minimal.json");
    const result = await validateBrief({
      ...brief,
      acceptance_criteria: [brief.acceptance_criteria[0]!, { id: "AC1", text: "again" }],
    });
    expect(result).toEqual({ ok: false, errors: ["$.acceptance_criteria: id AC1 is used by more than one criterion"] });
  });

  test("refuses something that is not an object at all", async () => {
    const result = await validateBrief("do the thing");
    expect(result.ok).toBe(false);
  });
});

describe("stampBaseCommit", () => {
  test("keryx's base commit replaces whatever the parent wrote", () => {
    const stamped = stampBaseCommit(load("valid-full.json"), "deadbeef");
    expect(stamped.context?.base_commit).toBe("deadbeef");
    expect(stamped.context?.notes).toBe("The parser was rewritten last week.");
  });

  test("null removes it, and an emptied context is dropped", () => {
    const brief = { ...load("valid-minimal.json"), context: { base_commit: "forged" } };
    expect(stampBaseCommit(brief, null).context).toBeUndefined();
    expect("context" in stampBaseCommit(brief, null)).toBe(false);
  });

  test("the stamped brief still validates", async () => {
    expect((await validateBrief(stampBaseCommit(load("valid-minimal.json"), "abc1234"))).ok).toBe(true);
  });
});

describe("renderFirstPrompt (AC28, rendering half)", () => {
  test("holds every part of the brief", async () => {
    const brief = load("valid-full.json");
    const prompt = renderFirstPrompt({ brief, reportSchema: await loadChildSchema("child-report"), childName: "claude-1" });
    for (const fragment of [
      "managed child agent claude-1",
      "a reviewer",
      `# Task: ${brief.title}`,
      brief.objective,
      "- AC1: Every finding names a file (check: `bun test src/x.test.ts`)",
      "- AC2: No finding repeats another",
      "Work in: src/x/",
      "Do not change (a directory covers everything under it): src/y/, package.json",
      "Your worktree starts at commit 2ad4ad587.",
      "Read first: docs/x.md",
      "The parser was rewritten last week.",
      "- Do not add dependencies",
      "A list of findings in the report's `findings`. Findings only, no edits.",
      "- `bun test src/x.test.ts`",
      "- `bun run lint` (optional)",
      "End a turn only when the work is done or you are stuck.",
    ]) {
      expect(prompt).toContain(fragment);
    }
  });

  test("ends with the report contract: the rules, the criterion ids and the full report schema", async () => {
    const reportSchema = await loadChildSchema("child-report");
    const prompt = renderFirstPrompt({ brief: load("valid-full.json"), reportSchema });
    expect(prompt).toContain("## Report contract");
    expect(prompt).toContain("exactly one entry for each criterion, by id: AC1, AC2.");
    expect(prompt).toContain('`contract_version` is "1.0.0"');
    expect(prompt).toContain("Do not commit: keryx commits your changes after the turn.");
    const fenced = /```json\n([\s\S]*)\n```$/.exec(prompt);
    expect(fenced).not.toBeNull();
    expect(JSON.parse(fenced![1]!)).toEqual(reportSchema);
  });

  test("a minimal brief renders no empty optional sections", async () => {
    const prompt = renderFirstPrompt({ brief: load("valid-minimal.json"), reportSchema: await loadChildSchema("child-report") });
    expect(prompt).toContain("an implementer");
    for (const absent of ["## Scope", "## Context", "## Constraints", "## Verification"]) expect(prompt).not.toContain(absent);
    expect(prompt).toContain("keryx commits them to your branch after each turn; do not commit, push, tag or publish anything yourself.");
  });

  test("is deterministic", async () => {
    const input = { brief: load("valid-full.json"), reportSchema: await loadChildSchema("child-report") };
    expect(renderFirstPrompt(input)).toBe(renderFirstPrompt(input));
  });

  test("the contract alone names the criteria it is given", async () => {
    const text = renderReportContract(["AC4", "AC9"], await loadChildSchema("child-report"));
    expect(text).toContain("by id: AC4, AC9.");
  });
});
