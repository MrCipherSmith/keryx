// File inventory for a clean CI checkout. The daily serial AC8 run
// on main checks this inventory against Bun's actual discovery.
//
// Pull requests and pushes to main split the WHOLE suite into `CI_SHARDS`
// partitions balanced by measured duration. The weights come from `scripts/ci-test-timings.json`, a
// snapshot of per-file durations Bun wrote in CI (`--timings`). The previous
// round-robin split by file index left one partition 60% longer than the rest,
// and that partition decided when the required check finished. A file missing
// from the snapshot weighs the snapshot's median, so a new test still lands
// somewhere sensible; a stale snapshot only costs balance, never coverage,
// because every partition is checked against Bun's own report afterwards.
//
// Refresh the snapshot from any run's `ac8-*` artifacts:
//   bun scripts/ci-test-plan.ts refresh-timings <timings.json>...
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const TEST_FILE = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/u;
export const CI_SHARDS = 5;
export const TIMINGS_FILE = "scripts/ci-test-timings.json";

export function selectTestFiles(files: string[], ignoredPaths: string[]): string[] {
  const ignored = ignoredPaths.map((pattern) => new Bun.Glob(pattern));
  return files.filter((file) => {
    const directories = file.split("/").slice(0, -1);
    return TEST_FILE.test(file) &&
      !directories.some((dir) => dir.startsWith(".") || dir === "node_modules") &&
      !ignored.some((pattern) => pattern.match(file));
  }).sort();
}

/**
 * Longest-processing-time-first: heaviest file to the currently lightest
 * partition. Deterministic for a given input, so every CI job computes the
 * same plan independently.
 */
export function balancePartitions(tests: string[], weights: Record<string, number>, shards: number): string[][] {
  const known = tests.map((file) => weights[file]).filter((ms): ms is number => typeof ms === "number" && ms >= 0);
  const sorted = [...known].sort((a, b) => a - b);
  const fallback = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)]! : 1;
  const weightOf = (file: string) => {
    const ms = weights[file];
    return typeof ms === "number" && ms >= 0 ? ms : fallback;
  };
  const order = [...tests].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b));
  const bins = Array.from({ length: shards }, () => ({ total: 0, files: [] as string[] }));
  for (const file of order) {
    let lightest = bins[0]!;
    for (const bin of bins) if (bin.total < lightest.total) lightest = bin;
    lightest.files.push(file);
    lightest.total += weightOf(file);
  }
  return bins.map((bin) => bin.files.sort());
}

export function testFilesForPart(
  files: string[],
  ignoredPaths: string[],
  part: string,
  weights: Record<string, number> = {},
): string[] {
  const tests = selectTestFiles(files, ignoredPaths);
  if (part === "all") return tests;
  const index = /^[1-9]\d*$/u.test(part) ? Number(part) : NaN;
  if (!(index >= 1 && index <= CI_SHARDS)) throw new Error(`Unknown CI test partition: ${part}`);
  return balancePartitions(tests, weights, CI_SHARDS)[index - 1]!;
}

export function parseTimings(report: unknown): Record<string, number> {
  if (report === null || typeof report !== "object" || !("version" in report) || report.version !== 1 ||
    !("files" in report) || report.files === null || typeof report.files !== "object" || Array.isArray(report.files)) {
    throw new Error("Unexpected Bun timings format.");
  }
  const out: Record<string, number> = {};
  for (const [file, ms] of Object.entries(report.files as Record<string, unknown>)) {
    if (typeof ms === "number" && Number.isFinite(ms)) out[file.replace(/^\.\//u, "")] = ms;
  }
  return out;
}

function readWeights(): Record<string, number> {
  try {
    return parseTimings(JSON.parse(readFileSync(path.join(ROOT, TIMINGS_FILE), "utf8")));
  } catch {
    // Balance is an optimisation; without a snapshot every file weighs the same.
    return {};
  }
}

function readInventory(part: string): string[] {
  const config = Bun.TOML.parse(readFileSync(path.join(ROOT, "bunfig.toml"), "utf8")) as {
    test: { pathIgnorePatterns: string[]; root?: string };
  };
  if (config.test.root !== undefined && config.test.root !== ".") {
    throw new Error("The CI test inventory expects Bun to discover from the repository root.");
  }
  const listed = Bun.spawnSync([
    "git", "ls-files", "-z", "--", ":(glob)**/*[._]test.*", ":(glob)**/*[._]spec.*",
  ], { cwd: ROOT });
  if (listed.exitCode !== 0) throw new Error(`Could not list test files: ${listed.stderr.toString()}`);
  const files = listed.stdout.toString().split("\0").filter(Boolean);
  const selected = testFilesForPart(files, config.test.pathIgnorePatterns, part, readWeights());
  if (selected.length === 0 || selected.some((file) => file !== file.trim() || /[\r\n]/u.test(file))) {
    throw new Error(`CI test partition ${part} is empty or has an unsupported filename.`);
  }
  return selected;
}

export function verifyTestInventory(expected: string[], report: unknown, part: string): number {
  const actual = new Set(Object.keys(parseTimings(report)));
  const missing = expected.filter((file) => !actual.has(file));
  const planned = new Set(expected);
  const extra = [...actual].filter((file) => !planned.has(file));
  if (missing.length || extra.length) {
    throw new Error(`Bun test inventory differs for ${part}. Missing: ${missing.join(", ")}. Extra: ${extra.join(", ")}.`);
  }
  return actual.size;
}

if (import.meta.main) {
  const [part = "", ...rest] = process.argv.slice(2);
  if (part === "refresh-timings") {
    if (rest.length === 0) throw new Error("refresh-timings needs at least one Bun timings file.");
    const merged: Record<string, number> = {};
    for (const file of rest) Object.assign(merged, parseTimings(JSON.parse(readFileSync(file, "utf8"))));
    const files = Object.fromEntries(Object.keys(merged).sort().map((file) => [file, Math.round(merged[file]!)]));
    writeFileSync(path.join(ROOT, TIMINGS_FILE), `${JSON.stringify({ version: 1, files }, null, 1)}\n`);
    console.log(`Wrote ${Object.keys(files).length} file timings to ${TIMINGS_FILE}.`);
  } else {
    const expected = readInventory(part);
    const [timings] = rest;
    if (!timings) {
      console.log(expected.map((file) => `./${file}`).join("\n"));
    } else {
      const verified = verifyTestInventory(expected, JSON.parse(readFileSync(timings, "utf8")), part);
      console.log(`Verified ${verified} test files for ${part}.`);
    }
  }
}
