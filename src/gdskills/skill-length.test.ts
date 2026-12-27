import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "bun:test";

const ROOT = process.cwd();
const BUNDLED = path.join(ROOT, "src", "gdskills", "bundled", "skills", "review", "review-orchestrator", "SKILL.md");
test("the gates are named in the skill in at most four lines, each pointing at its command", () => {
  const gateLines = readFileSync(BUNDLED, "utf8")
    .split("\n")
    .filter((line) => /Evidence level:|citation not found|reviewed SHA|`narrowed`/.test(line));
  expect(gateLines.length).toBeGreaterThan(0);
  expect(gateLines.length).toBeLessThanOrEqual(4);
  const text = gateLines.join("\n");
  for (const gate of ["reviewed SHA", "Evidence level:", "citation not found", "at the reviewed SHA", "narrowed"]) {
    expect(text).toContain(gate);
  }
});
