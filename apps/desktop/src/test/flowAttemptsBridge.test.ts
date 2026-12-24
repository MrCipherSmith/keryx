import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Imported by a variable on purpose: a literal path makes `tsc` follow it through src/flow into keryx's sources,
// which do not pass this package's stricter unused-variable checks.
const bridgeModule: string = "../../dev/flowAttempts";
const { flowTaskAttempts } = (await import(bridgeModule)) as {
  flowTaskAttempts: (schemaVersion: unknown, task: Record<string, unknown>) => number;
};

type Case = { name: string; schemaVersion: number; task: Record<string, unknown>; attempts: number };

// The Rust reader (flows/parse.rs) and keryx itself (src/flow/attempts.test.ts) are tested on the same file.
const cases = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../src-tauri/tests/fixtures/flows/attempt-counts.json", import.meta.url)), "utf8"),
) as Case[];

for (const c of cases) {
  test(`the dev bridge counts tries: ${c.name}`, () => {
    expect(flowTaskAttempts(c.schemaVersion, c.task)).toBe(c.attempts);
  });
}
