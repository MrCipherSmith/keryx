// CLI for the test quarantine (see src/lib/test-quarantine.ts).
//   bun scripts/quarantine.ts check   fail on a malformed or expired entry
//   bun scripts/quarantine.ts run     run only the quarantined tests (non-blocking CI job)
import { appendFileSync } from "node:fs";
import { loadQuarantine, validateQuarantine, QUARANTINE_FILE, type QuarantineEntry } from "../src/lib/test-quarantine";

const today = new Date().toISOString().slice(0, 10);
const entries = loadQuarantine();

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function summarize(lines: string[]): void {
  const text = `${lines.join("\n")}\n`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

function check(): number {
  const problems = validateQuarantine(entries, today);
  if (problems.length === 0) {
    console.log(`${QUARANTINE_FILE}: ${entries.length} quarantined test(s), none expired.`);
    return 0;
  }
  for (const problem of problems) console.error(`${QUARANTINE_FILE}: ${problem}`);
  return 1;
}

async function run(): Promise<number> {
  if (entries.length === 0) {
    summarize(["## Quarantined tests", "", "None quarantined."]);
    return 0;
  }
  const results: Array<[QuarantineEntry, number]> = [];
  for (const entry of entries) {
    const proc = Bun.spawn(["bun", "test", entry.file, "-t", `^${escapeRegExp(entry.name)}$`], {
      env: { ...process.env, KERYX_QUARANTINE_RUN: "1" },
      stdout: "inherit",
      stderr: "inherit",
    });
    results.push([entry, await proc.exited]);
  }
  summarize([
    "## Quarantined tests (non-blocking)",
    "",
    "| test | file | owner | expires | result | reason |",
    "|---|---|---|---|---|---|",
    ...results.map(([e, code]) =>
      `| ${e.name} | ${e.file} | ${e.owner} | ${e.expires} | ${code === 0 ? "pass" : "FAIL"} | ${e.reason} |`),
  ]);
  return results.some(([, code]) => code !== 0) ? 1 : 0;
}

const command = process.argv[2];
if (command === "check") process.exit(check());
else if (command === "run") process.exit(await run());
else {
  console.error("usage: bun scripts/quarantine.ts check|run");
  process.exit(2);
}
