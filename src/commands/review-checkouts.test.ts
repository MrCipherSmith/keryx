import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createFixture, fixtureGit, type Fixture } from "../worktree/test-support";
import { runReviewCheckouts } from "./review-checkouts";

let fixture: Fixture;
let attempts: string;
let lines: string[];
const log = (line: string): void => { lines.push(line); };

function round(name: string, status: string): string {
  const pkg = path.join(fixture.main, ".metaproject", "reviews", name);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({ status }));
  const checkout = path.join(pkg, "head-worktree");
  fixtureGit(fixture.base, fixture.main, ["worktree", "add", "-q", "--detach", checkout, "HEAD"]);
  return checkout;
}

beforeEach(() => {
  fixture = createFixture();
  attempts = path.join(fixture.base, "attempts");
  mkdirSync(attempts, { recursive: true });
  lines = [];
});
afterEach(() => fixture.cleanup());

test("the command lists by default, removes closed rounds' checkouts with --remove and the rest with --include-open", async () => {
  const closed = round("round-1", "closed");
  const open = round("round-2", "draft");
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };

  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: 2 left");
  expect(lines.join("\n")).toContain(path.join(".metaproject", "reviews", "round-1", "head-worktree") + " (closed round)");
  expect(lines.join("\n")).toContain(path.join(".metaproject", "reviews", "round-2", "head-worktree") + " (round not closed)");
  // Listing removes nothing.
  expect(existsSync(closed) && existsSync(open)).toBe(true);

  lines = [];
  expect(await runReviewCheckouts(["--remove"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 1, kept 1, failed 0");
  expect(existsSync(closed)).toBe(false);
  expect(existsSync(open)).toBe(true);

  lines = [];
  expect(await runReviewCheckouts(["--remove", "--include-open", "--json"], deps)).toBe(0);
  const result = JSON.parse(lines.join("\n")) as { removed: Array<{ path: string }>; kept: unknown[]; failed: unknown[] };
  expect(result.removed.map(checkout => checkout.path)).toEqual([open]);
  expect(result.kept).toEqual([]);
  expect(existsSync(open)).toBe(false);

  lines = [];
  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines).toEqual(["review checkouts: none left"]);
});

test("--include-open without --remove is refused, and --help removes nothing", async () => {
  const closed = round("round-1", "closed");
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  await expect(runReviewCheckouts(["--include-open"], deps)).rejects.toThrow("--include-open only applies with --remove.");
  expect(await runReviewCheckouts(["--remove", "--help"], deps)).toBe(0);
  expect(lines.join("\n")).toContain("keryx review checkouts [--remove] [--include-open] [--json]");
  expect(existsSync(closed)).toBe(true);
});
