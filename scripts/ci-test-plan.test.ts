import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { balancePartitions, CI_SHARDS, parseTimings, TIMINGS_FILE, testFilesForPart, verifyTestInventory } from "./ci-test-plan";

const files = [
  "src/commands/run.test.ts",
  "src/cli.test.ts",
  "scripts/version.test.ts",
  "scripts/verify.spec.mts",
  "src/commands/handler_test.cts",
  "src/tui/terminal.test.tsx",
  "fixtures/example/basic_spec.jsx",
  "src/config.test.json",
  "node_modules/dependency/cache.test.ts",
  "src/.cache/hidden.test.ts",
  "apps/desktop/src/render.test.tsx",
];
const ignores = ["apps/desktop/**"];
const selected = [
  "fixtures/example/basic_spec.jsx",
  "scripts/verify.spec.mts",
  "scripts/version.test.ts",
  "src/cli.test.ts",
  "src/commands/handler_test.cts",
  "src/commands/run.test.ts",
  "src/tui/terminal.test.tsx",
];

test("CI partitions cover every selected test file exactly once", () => {
  expect(testFilesForPart(files, ignores, "all")).toEqual(selected);
  const weights = { "src/cli.test.ts": 100_000, "src/tui/terminal.test.tsx": 40_000 };
  const parts = Array.from({ length: CI_SHARDS }, (_, index) => testFilesForPart(files, ignores, String(index + 1), weights));
  expect(parts.flat().sort()).toEqual(selected);
  // The heaviest file is alone: nothing else is packed next to 100 s of work.
  expect(parts.find((part) => part.includes("src/cli.test.ts"))).toEqual(["src/cli.test.ts"]);
});

test("partitions balance by measured duration, and unknown files weigh the median", () => {
  const tests = ["a", "b", "c", "d", "e", "f"].map((name) => `${name}.test.ts`);
  const parts = balancePartitions(tests, { "a.test.ts": 60, "b.test.ts": 50, "c.test.ts": 40, "d.test.ts": 30 }, 2);
  const total = (part: string[]) => part.reduce((sum, file) => sum + ({ "a.test.ts": 60, "b.test.ts": 50, "c.test.ts": 40, "d.test.ts": 30 }[file] ?? 45), 0);
  expect(parts.flat().sort()).toEqual(tests);
  expect(Math.abs(total(parts[0]!) - total(parts[1]!))).toBeLessThanOrEqual(10);
  // Same input, same plan: every CI job computes it independently.
  expect(balancePartitions(tests, { "a.test.ts": 60 }, 3)).toEqual(balancePartitions([...tests].reverse(), { "a.test.ts": 60 }, 3));
});

test("CI refuses unknown partitions", () => {
  expect(() => testFilesForPart([], [], "remaining")).toThrow("Unknown CI test partition");
  expect(() => testFilesForPart([], [], String(CI_SHARDS + 1))).toThrow("Unknown CI test partition");
  expect(() => testFilesForPart([], [], "0")).toThrow("Unknown CI test partition");
});

test("the committed timings snapshot is a Bun timings report", () => {
  const weights = parseTimings(JSON.parse(readFileSync(path.join(import.meta.dir, "..", TIMINGS_FILE), "utf8")));
  expect(Object.keys(weights).length).toBeGreaterThan(1000);
});

test("CI requires the reported test files to match the complete plan", () => {
  const planned = ["src/cli.test.ts", "src/auth.test.ts"];
  expect(verifyTestInventory(planned, {
    version: 1,
    files: { "./src/cli.test.ts": 5, "src/auth.test.ts": 12 },
  }, "1")).toBe(2);

  expect(() => verifyTestInventory(planned, {
    version: 1,
    files: { "./src/cli.test.ts": 5 },
  }, "1")).toThrow("Missing: src/auth.test.ts.");
  expect(() => verifyTestInventory(planned, {
    version: 1,
    files: { "./src/cli.test.ts": 5, "src/auth.test.ts": 12, "src/extra.test.ts": 12 },
  }, "1")).toThrow("Extra: src/extra.test.ts.");
  expect(() => verifyTestInventory(planned, { version: 1, files: [] }, "1")).toThrow("Unexpected Bun timings format");
});
