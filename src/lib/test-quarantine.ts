// Quarantine for intermittently failing tests (AV-0.2).
//
// A quarantined test is listed by name in `test/quarantine.json` with an owner, a
// reason and an expiry date, and is declared in its file with `quarantinedTest`
// instead of `test`. Normal runs skip it, so it cannot block `bun run check` or
// the blocking CI jobs; the non-blocking `quarantine` CI job runs it with
// KERYX_QUARANTINE_RUN=1 and lists it in the job summary. An expired or malformed
// entry fails `bun run check:quarantine` (part of `check:static`), so quarantine
// cannot become permanent.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "bun:test";

export interface QuarantineEntry {
  name: string;
  file: string;
  owner: string;
  reason: string;
  /** ISO date (YYYY-MM-DD): the last day the test may stay quarantined. */
  expires: string;
}

export const QUARANTINE_FILE = "test/quarantine.json";
/** An entry may not be set to expire further out than this many days. */
export const MAX_QUARANTINE_DAYS = 60;

const ROOT = path.resolve(import.meta.dir, "../..");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;

export function parseQuarantine(raw: unknown): QuarantineEntry[] {
  if (raw === null || typeof raw !== "object" || (raw as { version?: unknown }).version !== 1 ||
    !Array.isArray((raw as { entries?: unknown }).entries)) {
    throw new Error(`${QUARANTINE_FILE} must be { "version": 1, "entries": [...] }.`);
  }
  return (raw as { entries: unknown[] }).entries as QuarantineEntry[];
}

export function loadQuarantine(root: string = ROOT): QuarantineEntry[] {
  return parseQuarantine(JSON.parse(readFileSync(path.join(root, QUARANTINE_FILE), "utf8")));
}

/** Returns one message per problem; an empty list means the quarantine is valid. */
export function validateQuarantine(entries: unknown[], today: string, root: string = ROOT): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  entries.forEach((raw, index) => {
    const label = `entry ${index}`;
    if (raw === null || typeof raw !== "object") {
      problems.push(`${label}: not an object`);
      return;
    }
    const entry = raw as Record<string, unknown>;
    for (const field of ["name", "file", "owner", "reason", "expires"] as const) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") {
        problems.push(`${label}: "${field}" must be a non-empty string`);
      }
    }
    const { name, file, expires } = entry as Record<string, string>;
    if (typeof name === "string" && typeof file === "string") {
      const key = `${file}::${name}`;
      if (seen.has(key)) problems.push(`${label}: duplicate entry for "${name}" in ${file}`);
      seen.add(key);
      if (typeof file === "string" && file.trim() !== "") {
        const abs = path.join(root, file);
        if (!existsSync(abs)) problems.push(`${label}: file ${file} does not exist`);
        else if (!readFileSync(abs, "utf8").includes(name)) problems.push(`${label}: ${file} has no test named "${name}"`);
      }
    }
    if (typeof expires === "string" && expires.trim() !== "") {
      const ms = ISO_DATE.test(expires) ? Date.parse(`${expires}T00:00:00Z`) : NaN;
      if (Number.isNaN(ms)) problems.push(`${label}: "expires" must be a YYYY-MM-DD date`);
      else if (ms < todayMs) problems.push(`${label}: quarantine of "${name}" expired on ${expires}; fix the test or renew it with a new date`);
      else if (ms - todayMs > MAX_QUARANTINE_DAYS * DAY_MS) {
        problems.push(`${label}: "expires" is more than ${MAX_QUARANTINE_DAYS} days away`);
      }
    }
  });
  return problems;
}

type TestBody = Parameters<typeof test>[1];

/**
 * Declare a quarantined test. Throws when `name` is not listed in the quarantine
 * file, so removing an entry forces the test back to plain `test(...)`.
 */
export function quarantinedTest(name: string, body: TestBody, timeout?: number): void {
  if (!loadQuarantine().some((entry) => entry.name === name)) {
    throw new Error(`"${name}" is not listed in ${QUARANTINE_FILE}; use test() or add an entry.`);
  }
  const declare = process.env.KERYX_QUARANTINE_RUN === "1" ? test : test.skip;
  declare(name, body, timeout);
}
