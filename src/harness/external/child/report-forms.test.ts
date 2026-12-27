// AC28: each CLI gets the form derived from the canonical report schema, and a
// report valid in that form but not under the canonical schema is invalid.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { validateJson, type JsonSchema } from "../../../gdskills/contracts";
import { loadChildSchema, type AcceptanceCriterion, type ChildReport } from "./contract";
import { REPORT_SCHEMA_CLIS, deriveReportSchema, validateCliReport } from "./report-forms";

const FIXTURES = path.join(import.meta.dir, "..", "..", "..", "gdskills", "contracts", "fixtures", "child-report");
const load = (file: string): ChildReport => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8")) as ChildReport;
const expectOne = { criteria: [{ id: "AC1", text: "--dry-run writes nothing" }] as AcceptanceCriterion[] };

/** Every keyword used anywhere in a schema document. */
function keywords(node: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const n of node) keywords(n, into);
  else if (typeof node === "object" && node !== null) {
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties") for (const child of Object.values(v as object)) keywords(child, into);
      else {
        into.add(k);
        keywords(v, into);
      }
    }
  }
  return into;
}

describe("deriveReportSchema (D-23)", () => {
  test("claude, agy and grok: the canonical schema without its top-level allOf, $schema and $id, nothing else changed", async () => {
    const canonical = await loadChildSchema("child-report");
    const { allOf, $schema, $id, ...rest } = canonical as Record<string, unknown>;
    expect(allOf).toBeDefined();
    expect($schema).toBeDefined();
    expect($id).toBeDefined();
    for (const cli of ["claude", "agy", "grok"] as const) expect(deriveReportSchema(canonical, cli)).toEqual(rest);
  });

  test("an inline form names no dialect or document id at any level (claude 2.1.332 exits 1 on a root $schema)", async () => {
    for (const cli of ["claude", "agy", "grok"] as const) {
      const used = keywords(deriveReportSchema(await loadChildSchema("child-report"), cli));
      expect(used.has("$schema")).toBe(false);
      expect(used.has("$id")).toBe(false);
    }
  });

  test("codex: strict — every object closed with every property required, and no allOf, pattern or minLength anywhere", async () => {
    const strict = deriveReportSchema(await loadChildSchema("child-report"), "codex");
    const used = keywords(strict);
    for (const dropped of ["allOf", "if", "then", "pattern", "minLength", "maxLength", "maxItems"]) expect(used.has(dropped)).toBe(false);
    expect(strict.additionalProperties).toBe(false);
    expect([...(strict.required as string[])].sort()).toEqual(Object.keys(strict.properties as object).sort());
    // `commits` is gone from the canonical schema (D-17), so it is gone here too.
    expect(Object.keys(strict.properties as object)).not.toContain("commits");
  });

  test("never changes the canonical schema it derives from", async () => {
    const canonical = await loadChildSchema("child-report");
    const before = JSON.stringify(canonical);
    for (const cli of REPORT_SCHEMA_CLIS) deriveReportSchema(canonical, cli);
    expect(JSON.stringify(canonical)).toBe(before);
  });
});

describe("validateCliReport (AC28)", () => {
  test("a report valid in claude's form but breaking the canonical allOf (DONE with a partial criterion) is invalid", async () => {
    const report = { ...load("valid-done.json"), acceptance: [{ id: "AC1", status: "partial" }] };
    const form = (deriveReportSchema(await loadChildSchema("child-report"), "claude")) as JsonSchema;
    expect(await validateJson(report, form)).toEqual([]);
    const result = await validateCliReport(report, "claude", expectOne);
    expect(result.valid).toBe(false);
  });

  test("a report valid in codex's strict form but breaking a canonical pattern or minLength is invalid", async () => {
    for (const broken of [{ summary: "" }, { acceptance: [{ id: "criterion-1", status: "met" as const }] }]) {
      const result = await validateCliReport({ ...load("valid-in-progress.json"), ...broken }, "codex", expectOne);
      expect(result.valid).toBe(false);
    }
  });

  test("codex's forced nulls on optional properties are removed before the canonical check", async () => {
    const base = load("valid-in-progress.json");
    const withNulls = {
      ...base,
      acceptance: [{ id: "AC1", status: "partial", evidence: null }],
      changed_files: [{ path: "src/cli.ts", change: "modified", why: null }],
    };
    const expected: ChildReport = { ...base, acceptance: [{ id: "AC1", status: "partial" }], changed_files: [{ path: "src/cli.ts", change: "modified" }] };
    expect(await validateCliReport(withNulls, "codex", expectOne)).toEqual({ valid: true, report: expected });
  });

  test("a null on a required property is not removed and fails", async () => {
    const result = await validateCliReport({ ...load("valid-in-progress.json"), summary: null }, "codex", expectOne);
    expect(result.valid).toBe(false);
  });

  test("the same valid report passes for every CLI", async () => {
    const report = load("valid-done.json");
    for (const cli of REPORT_SCHEMA_CLIS) expect(await validateCliReport(report, cli, expectOne)).toEqual({ valid: true, report });
  });
});
