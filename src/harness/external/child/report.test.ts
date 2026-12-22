// AC29, validation half: a turn's final text that validates yields the report;
// one that does not yields the validation errors and the capped raw text.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AcceptanceCriterion, ChildReport } from "./contract";
import {
  EXTRACT_WINDOW,
  RAW_TEXT_MAX,
  REPORT_ERRORS_MAX,
  REPORT_ERROR_LENGTH_MAX,
  extractJsonObject,
  isFinalStatus,
  parseReportText,
  validateReportValue,
} from "./report";

const FIXTURES = path.join(import.meta.dir, "..", "..", "..", "gdskills", "contracts", "fixtures", "child-report");
const load = (file: string): ChildReport => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8")) as ChildReport;
const CRITERIA: AcceptanceCriterion[] = [{ id: "AC1", text: "--dry-run writes nothing" }];
const expectOne = { criteria: CRITERIA };

describe("parseReportText — a report that validates", () => {
  test("the whole answer is the JSON object", async () => {
    const report = load("valid-in-progress.json");
    expect(await parseReportText(JSON.stringify(report), expectOne)).toEqual({ valid: true, report });
  });

  test("prose, then the report in a ```json fence", async () => {
    const report = load("valid-done.json");
    const text = `I finished the flag. Here is my report:\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`;
    expect(await parseReportText(text, expectOne)).toEqual({ valid: true, report });
  });

  test("an earlier fenced example does not win over the last report", async () => {
    const early = { example: true };
    const report = load("valid-needs-context.json");
    const text = `Format:\n\`\`\`json\n${JSON.stringify(early)}\n\`\`\`\nReport:\n\`\`\`\n${JSON.stringify(report)}\n\`\`\``;
    expect(await parseReportText(text, expectOne)).toEqual({ valid: true, report });
  });

  test("an unfenced object after prose with stray braces and quotes", async () => {
    const report = load("valid-blocked.json");
    const text = `The config looks like { "a": 1 and I said "stop {" here.\n${JSON.stringify(report)}`;
    expect(await parseReportText(text, expectOne)).toEqual({ valid: true, report });
  });
});

describe("parseReportText — an answer that does not validate", () => {
  test("no JSON at all: one error, the raw text kept", async () => {
    const result = await parseReportText("All done, the flag works!", expectOne);
    expect(result).toEqual({
      valid: false,
      errors: ["the answer holds no JSON object; a turn must end with one report object"],
      rawText: "All done, the flag works!",
    });
  });

  test("a schema violation is reported by path", async () => {
    const result = await parseReportText(JSON.stringify(load("invalid-done-with-partial-criterion.json")), expectOne);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some((e) => e.startsWith("$.acceptance[0].status"))).toBe(true);
  });

  test("a criterion of the brief that is not answered, and one that is not the brief's", async () => {
    const report = load("valid-in-progress.json");
    const result = await validateReportValue(
      { ...report, acceptance: [{ id: "AC9", status: "met" }] },
      { criteria: [...CRITERIA, { id: "AC2", text: "two" }] },
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors).toEqual([
        "$.acceptance: criterion AC1 is not answered",
        "$.acceptance: criterion AC2 is not answered",
        "$.acceptance: AC9 is not a criterion of this task",
      ]);
    }
  });

  test("a criterion answered twice", async () => {
    const report = load("valid-in-progress.json");
    const result = await validateReportValue({ ...report, acceptance: [report.acceptance[0], report.acceptance[0]] }, expectOne);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors).toContain("$.acceptance: criterion AC1 is answered more than once");
  });

  test("DONE without a required verification command of the brief; an optional one may be left out", async () => {
    const report = load("valid-done.json");
    const verification = [{ command: "bun test src/cli.test.ts" }, { command: "bun run typecheck" }, { command: "bun run lint", required: false }];
    const result = await validateReportValue(report, { criteria: CRITERIA, verification });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors).toEqual([
        "$.verification: required command `bun run typecheck` is not reported (report it as not_run if it could not run)",
      ]);
    }
    const inProgress = await validateReportValue(load("valid-in-progress.json"), { criteria: CRITERIA, verification });
    expect(inProgress.valid).toBe(true);
  });

  test("an unknown contract version is refused", async () => {
    const result = await validateReportValue({ ...load("valid-done.json"), contract_version: "9.0.0" }, expectOne);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors[0]).toContain("unknown contract version 9.0.0");
  });

  test("the raw text is capped at 8 KiB and the errors at 20 lines of 300 characters", async () => {
    const huge = `no report here ${"z".repeat(RAW_TEXT_MAX * 2)}`;
    const noJson = await parseReportText(huge, expectOne);
    expect(noJson.valid).toBe(false);
    if (!noJson.valid) {
      expect(noJson.rawText.length).toBe(RAW_TEXT_MAX);
      expect(noJson.rawText.endsWith("…[cut]")).toBe(true);
    }

    const many = await validateReportValue(
      { ...load("valid-in-progress.json"), acceptance: Array.from({ length: 30 }, (_, i) => ({ id: `AC${i + 10}`, status: "met" })) },
      { criteria: [{ id: `AC1${"0".repeat(400)}`, text: "x" }, ...CRITERIA] },
    );
    expect(many.valid).toBe(false);
    if (!many.valid) {
      expect(many.errors).toHaveLength(REPORT_ERRORS_MAX);
      expect(many.errors.every((e) => e.length <= REPORT_ERROR_LENGTH_MAX)).toBe(true);
      expect(many.errors[many.errors.length - 1]).toMatch(/^… and \d+ more$/);
    }
  });

  test("an invalid value given directly carries its JSON as raw text", async () => {
    const result = await validateReportValue({ status: "DONE" }, expectOne);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.rawText).toBe('{"status":"DONE"}');
  });
});

describe("extractJsonObject", () => {
  test("arrays and scalars are not reports", () => {
    expect(extractJsonObject("[1,2]")).toBeUndefined();
    expect(extractJsonObject("42")).toBeUndefined();
  });

  test("a brace inside a JSON string does not end the object", () => {
    expect(extractJsonObject('see: {"a": "x}y", "b": {"c": 1}} done')).toEqual({ a: "x}y", b: { c: 1 } });
  });

  test("only the tail of a very long answer is searched", () => {
    const head = `${JSON.stringify({ early: 1 })} `;
    const text = `prefix ${head}${"x".repeat(EXTRACT_WINDOW)}`;
    expect(extractJsonObject(text)).toBeUndefined();
  });
});

test("final statuses are DONE, DONE_WITH_CONCERNS and FAILED", () => {
  expect(["IN_PROGRESS", "NEEDS_CONTEXT", "BLOCKED", "DONE", "DONE_WITH_CONCERNS", "FAILED"].filter((s) => isFinalStatus(s as ChildReport["status"]))).toEqual([
    "DONE",
    "DONE_WITH_CONCERNS",
    "FAILED",
  ]);
});
