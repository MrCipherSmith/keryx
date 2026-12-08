// A turn's final text, read as a report (specification §5.7 "keryx validates",
// AC29 validation half): find the JSON object in it, validate it against the
// `child-report` schema, then against the child's own criteria and brief.

import {
  FINAL_REPORT_STATUSES,
  checkChildContract,
  duplicateIds,
  type AcceptanceCriterion,
  type ChildReport,
  type ChildTask,
} from "./contract";

/** The envelope's caps on what an invalid answer carries (child-envelope.schema.json). */
export const RAW_TEXT_MAX = 8192;
export const REPORT_ERRORS_MAX = 20;
export const REPORT_ERROR_LENGTH_MAX = 300;
/** How much of the end of an answer {@link extractJsonObject} searches for a report. */
export const EXTRACT_WINDOW = 256 * 1024;

export type ReportResult =
  | { readonly valid: true; readonly report: ChildReport }
  | {
      readonly valid: false;
      /** Why it did not validate, at most {@link REPORT_ERRORS_MAX} lines of at most {@link REPORT_ERROR_LENGTH_MAX} characters. */
      readonly errors: readonly string[];
      /** The answer as text, cut to {@link RAW_TEXT_MAX} characters. Not yet redacted or quarantined. */
      readonly rawText: string;
    };

/** What a report is checked against besides its schema. */
export interface ReportExpectations {
  /** The child's current criteria: the brief's, after every `extend` (see `applyMessageToCriteria`). */
  readonly criteria: readonly AcceptanceCriterion[];
  /** The brief's verification commands. A DONE or DONE_WITH_CONCERNS report lists each required one. */
  readonly verification?: ChildTask["verification"];
}

/**
 * Parse and validate the final text of a turn. Where the CLI hands over a
 * structured value already (an output-schema flag), pass it to
 * {@link validateReportValue} instead.
 */
export async function parseReportText(text: string, expect: ReportExpectations): Promise<ReportResult> {
  const found = extractJsonObject(text);
  if (found === undefined) {
    return invalid(["the answer holds no JSON object; a turn must end with one report object"], text);
  }
  return validateReportValue(found, expect, text);
}

/**
 * Validate a report value: the schema, a known version, then the checks that
 * need the brief. `rawText` is what an invalid result carries; it defaults to
 * the value as JSON.
 */
export async function validateReportValue(value: unknown, expect: ReportExpectations, rawText?: string): Promise<ReportResult> {
  const raw = rawText ?? safeStringify(value);
  const checked = await checkChildContract<ChildReport>("child-report", value);
  if (!checked.ok) return invalid(checked.errors, raw);
  const errors = reportAgainstBrief(checked.value, expect);
  return errors.length > 0 ? invalid(errors, raw) : { valid: true, report: checked.value };
}

/**
 * What the schema cannot check because it needs the brief: one acceptance entry
 * for each current criterion and none for another id (§5.7 "every criterion,
 * every time"); unique question and finding ids, which messages and reviews
 * refer to; and, in a DONE or DONE_WITH_CONCERNS report, every required
 * verification command of the brief.
 */
export function reportAgainstBrief(report: ChildReport, expect: ReportExpectations): string[] {
  const errors: string[] = [];
  const want = expect.criteria.map((c) => c.id);
  const got = report.acceptance.map((a) => a.id);
  for (const id of duplicateIds(got)) errors.push(`$.acceptance: criterion ${id} is answered more than once`);
  for (const id of want) if (!got.includes(id)) errors.push(`$.acceptance: criterion ${id} is not answered`);
  for (const id of new Set(got)) if (!want.includes(id)) errors.push(`$.acceptance: ${id} is not a criterion of this task`);
  for (const id of duplicateIds(report.questions.map((q) => q.id))) errors.push(`$.questions: id ${id} is used more than once`);
  for (const id of duplicateIds(report.findings.map((f) => f.id))) errors.push(`$.findings: id ${id} is used more than once`);
  if (report.status === "DONE" || report.status === "DONE_WITH_CONCERNS") {
    const ran = new Set(report.verification.map((v) => v.command.trim()));
    for (const v of expect.verification ?? []) {
      if (v.required !== false && !ran.has(v.command.trim())) {
        errors.push(`$.verification: required command \`${v.command}\` is not reported (report it as not_run if it could not run)`);
      }
    }
  }
  return errors;
}

/** Whether `status` ends the child's work. */
export function isFinalStatus(status: ChildReport["status"]): boolean {
  return FINAL_REPORT_STATUSES.has(status);
}

/**
 * The report object in an answer. In order: the whole text as JSON; the last
 * fenced block (```json or bare ```) that parses to an object; the last
 * balanced `{…}` in the text that parses to an object. `undefined` when none.
 * Only the last {@link EXTRACT_WINDOW} characters are searched past the first
 * step, so a long answer costs a bounded scan.
 */
export function extractJsonObject(answer: string): unknown {
  const whole = tryParseObject(answer.trim());
  if (whole !== undefined) return whole;
  const text = answer.length > EXTRACT_WINDOW ? answer.slice(-EXTRACT_WINDOW) : answer;
  const fences = [...text.matchAll(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)```/g)];
  for (let i = fences.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseObject(fences[i]![1]!.trim());
    if (parsed !== undefined) return parsed;
  }
  // Forward, keeping the last object that parses: a balanced `{…}` that does
  // not parse (prose with a stray brace before the report) is stepped into, not
  // over, so the report inside or after it is still found.
  let last: unknown;
  let start = text.indexOf("{");
  while (start >= 0) {
    const end = closesAt(text, start);
    const parsed = end === undefined ? undefined : tryParseObject(text.slice(start, end + 1));
    if (parsed !== undefined && end !== undefined) {
      last = parsed;
      start = text.indexOf("{", end + 1);
    } else {
      start = text.indexOf("{", start + 1);
    }
  }
  return last;
}

/** Cap an error list to the envelope's limits. */
export function capReportErrors(errors: readonly string[]): string[] {
  const capped = errors.slice(0, REPORT_ERRORS_MAX).map((e) => cut(e, REPORT_ERROR_LENGTH_MAX));
  if (errors.length > REPORT_ERRORS_MAX) capped[REPORT_ERRORS_MAX - 1] = `… and ${errors.length - REPORT_ERRORS_MAX + 1} more`;
  return capped;
}

/** Cut `text` to `max` characters, marking the cut. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const marker = " …[cut]";
  return text.slice(0, Math.max(0, max - marker.length)) + marker;
}

function invalid(errors: readonly string[], rawText: string): ReportResult {
  return { valid: false, errors: capReportErrors(errors), rawText: cut(rawText, RAW_TEXT_MAX) };
}

function tryParseObject(text: string): unknown {
  if (!text.startsWith("{")) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Where the object opened at `start` closes, honouring JSON strings; undefined if it does not. */
function closesAt(text: string, start: number): number | undefined {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return undefined;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
