// The form of the report schema each CLI's own schema flag takes
// (specification §5.7, D-23; AC28).
//
// The canonical `child-report` schema is the only source. No CLI accepts it as
// written, so the forms are derived here, in code, never kept by hand:
//
//   claude  --json-schema, inline     without the top-level `allOf` (an API 400 otherwise)
//   agy     --json-schema             as for claude; the report is `result.structured_output`
//   grok    --json-schema, inline     as for claude
//   codex   outputSchema (turn/start) strict: every property required, nullable when
//                                     optional, no `allOf`, `pattern`, `minLength`, …
//
// A CLI enforces the shape only. Whatever a form drops, keryx enforces itself:
// every report is validated against the canonical schema
// ({@link validateCliReport}), so a report that passes a CLI's form and breaks a
// canonical rule is invalid.

import type { JsonSchema } from "../../../gdskills/contracts";
import { dropOptionalNulls, toStrictOutputSchema } from "../strict-schema";
import { loadChildSchema } from "./contract";
import { validateReportValue, type ReportExpectations, type ReportResult } from "./report";

/** The CLIs a managed child runs on, by the schema form they take. */
export type ReportSchemaCli = "claude" | "agy" | "grok" | "codex";

export const REPORT_SCHEMA_CLIS: readonly ReportSchemaCli[] = ["claude", "agy", "grok", "codex"];

/**
 * Derive one CLI's form from the canonical report schema. Pure; never mutates
 * `canonical`.
 */
export function deriveReportSchema(canonical: JsonSchema, cli: ReportSchemaCli): Record<string, unknown> {
  if (cli === "codex") return toStrictOutputSchema(canonical);
  const { allOf: _dropped, ...rest } = canonical as Record<string, unknown>;
  return structuredClone(rest);
}

/** The shipped canonical report schema in one CLI's form. */
export async function reportSchemaFor(cli: ReportSchemaCli): Promise<Record<string, unknown>> {
  return deriveReportSchema(await loadChildSchema("child-report"), cli);
}

/**
 * Validate a report a CLI returned under its derived form, against the
 * canonical schema and the brief. For codex the nulls its strict form forces
 * onto optional properties are removed first, so the canonical schema is
 * judging the report and not the transport. `rawText` is what an invalid result
 * carries (the turn's whole answer); it defaults to the value as JSON.
 */
export async function validateCliReport(value: unknown, cli: ReportSchemaCli, expect: ReportExpectations, rawText?: string): Promise<ReportResult> {
  if (cli !== "codex") return validateReportValue(value, expect, rawText);
  const canonical = await loadChildSchema("child-report");
  return validateReportValue(dropOptionalNulls(value, canonical), expect, rawText);
}
