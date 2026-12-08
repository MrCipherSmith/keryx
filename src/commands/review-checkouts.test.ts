import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createFixture, fixtureGit, type Fixture } from "../worktree/test-support";
import { findLeftoverCheckouts, removeLeftoverCheckouts } from "../review/package-checkouts";
import { readReviewCheckoutsEntry, reviewCheckoutsDataDir } from "../scheduler/review-checkouts-job";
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
  expect(lines.join("\n")).toContain("keryx review checkouts [--remove] [--include-open] [--idle-days <n>] [--json]");
  expect(existsSync(closed)).toBe(true);
});

test("--schedule daily writes the entry and removes nothing; the listing reports it; --unschedule stops it", async () => {
  const closed = round("round-1", "closed");
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };

  expect(await runReviewCheckouts(["--schedule", "daily", "--idle-days=14"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: daily removal scheduled");
  expect((await readReviewCheckoutsEntry(fixture.main))?.idleDays).toBe(14);
  expect(existsSync(closed)).toBe(true);
  // The entry is in a directory that ignores itself, so git never tracks it.
  expect(fixtureGit(fixture.base, fixture.main, ["status", "--porcelain", "--", ".metaproject/data"]).trim()).toBe("?? .metaproject/data/");
  expect(fixtureGit(fixture.base, fixture.main, ["status", "--porcelain", "--", ".metaproject/data/review-checkouts/schedule.json"]).trim()).toBe("");

  lines = [];
  expect(await runReviewCheckouts(["--schedule", "daily"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: daily removal updated");
  expect((await readReviewCheckoutsEntry(fixture.main))?.idleDays).toBeUndefined();

  lines = [];
  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines.at(-1)).toBe("Daily removal is scheduled; no pass yet. It runs while keryx serve is running.");

  lines = [];
  expect(await runReviewCheckouts(["--unschedule"], deps)).toBe(0);
  expect(lines).toEqual(["review checkouts: daily removal stopped"]);
  expect(await readReviewCheckoutsEntry(fixture.main)).toBeUndefined();
});

test("schedule flags that contradict each other or carry a bad value are refused", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  await expect(runReviewCheckouts(["--schedule", "hourly"], deps)).rejects.toThrow('--schedule takes "daily" only');
  await expect(runReviewCheckouts(["--schedule", "daily", "--remove"], deps)).rejects.toThrow("cannot be used together");
  await expect(runReviewCheckouts(["--idle-days", "7"], deps)).rejects.toThrow("--idle-days only applies with --remove or --schedule.");
  await expect(runReviewCheckouts(["--remove", "--idle-days", "0"], deps)).rejects.toThrow("--idle-days needs a whole number of days from 1");
  expect(await readReviewCheckoutsEntry(fixture.main)).toBeUndefined();
});

test("the listing says so when today's scheduled pass started and has no result", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  await runReviewCheckouts(["--schedule", "daily"], deps);
  const day = new Date().toISOString().slice(0, 10);
  writeFileSync(path.join(reviewCheckoutsDataDir(fixture.main), `claim-${day}`), JSON.stringify({ pid: 999_999, claimedAt: `${day}T01:02:03.000Z` }));

  lines = [];
  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines.at(-2)).toBe(`Today's pass started at ${day}T01:02:03.000Z and has no result: it is still running, or the keryx serve that ran it died. A serve started after that runs it again, once.`);
  lines = [];
  await runReviewCheckouts(["--json"], deps);
  expect((JSON.parse(lines.join("\n")) as { schedule: { unfinished?: unknown } }).schedule.unfinished).toEqual({ day, retried: false, pid: 999_999, claimedAt: `${day}T01:02:03.000Z` });

  writeFileSync(path.join(reviewCheckoutsDataDir(fixture.main), `claim-${day}.retry`), "{}");
  lines = [];
  await runReviewCheckouts([], deps);
  expect(lines.at(-2)).toContain("It was already run again once today; what is left waits for tomorrow's pass or `keryx review checkouts --remove`.");
});

test("a removal whose signal is aborted starts no further checkout", async () => {
  const first = round("round-1", "closed");
  const second = round("round-2", "closed");
  const stopping = new AbortController();
  const found = await findLeftoverCheckouts(fixture.main, attempts);
  const none = await removeLeftoverCheckouts(fixture.main, found, { attemptsRoot: attempts, signal: AbortSignal.abort() });
  expect([none.removed, none.kept, none.failed]).toEqual([[], [], []]);
  expect(existsSync(first) && existsSync(second)).toBe(true);
  const all = await removeLeftoverCheckouts(fixture.main, found, { attemptsRoot: attempts, signal: stopping.signal });
  expect(all.removed).toHaveLength(2);
});

// What a removal that was cut off leaves, and the record it wrote before it started.
const pendingFile = (): string => path.join(fixture.main, ".git", "keryx-review-checkouts-removing.json");

test("a checkout whose removal was cut off after its .git entry went is still removed", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  const checkout = round("round-1", "closed");
  // The state a killed `git worktree remove` leaves: the .git entry goes first, the files stay, git still lists it.
  rmSync(path.join(checkout, ".git"));
  expect(existsSync(path.join(checkout, "README.md")) || existsSync(checkout)).toBe(true);

  expect(await runReviewCheckouts(["--remove"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 1, kept 0, failed 0");
  expect(existsSync(checkout)).toBe(false);
  expect(fixtureGit(fixture.base, fixture.main, ["worktree", "list"])).not.toContain("head-worktree");
  expect(existsSync(pendingFile())).toBe(false);
});

test("what git already forgot is found through the removal's record and removed, even for a round that is not closed", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  const checkout = round("round-1", "draft");
  writeFileSync(pendingFile(), JSON.stringify([realpathSync(checkout)]));
  rmSync(path.join(checkout, ".git"));
  fixtureGit(fixture.base, fixture.main, ["worktree", "prune"]);
  expect(fixtureGit(fixture.base, fixture.main, ["worktree", "list"])).not.toContain("head-worktree");

  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines[1]).toBe(`  ${path.join(".metaproject", "reviews", "round-1", "head-worktree")} (round not closed; its removal was cut off)`);

  lines = [];
  expect(await runReviewCheckouts(["--remove"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 1, kept 0, failed 0");
  expect(existsSync(checkout)).toBe(false);
  expect(existsSync(pendingFile())).toBe(false);
});

test("an attempt copy that lost its .git entry mid-removal is found through the record; a record never reaches outside", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  const copy = path.join(attempts, "a1", "package", "head-worktree");
  mkdirSync(path.join(copy, "src"), { recursive: true });
  const copiesPending = path.join(fixture.base, "review-attempt-checkouts-removing.json");
  // Directories no removal may touch, named by forged records: a package's evidence is inside a package, so only a
  // record made by a removal can name it; everything outside the two stores is ignored whatever the record says.
  const outside = path.join(fixture.main, "kept-outside");
  const attemptItself = path.join(attempts, "a1");
  mkdirSync(outside);
  writeFileSync(copiesPending, JSON.stringify([realpathSync(copy), realpathSync(outside), realpathSync(attemptItself), realpathSync(fixture.main)]));
  writeFileSync(pendingFile(), JSON.stringify([realpathSync(outside), realpathSync(fixture.main), path.join(realpathSync(fixture.main), ".metaproject", "reviews")]));

  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines).toEqual(["review checkouts: 1 left", "  attempt a1: head-worktree (removal was cut off)", expect.stringContaining("Remove them with")]);

  lines = [];
  expect(await runReviewCheckouts(["--remove"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 1, kept 0, failed 0");
  expect(existsSync(copy)).toBe(false);
  expect(existsSync(outside) && existsSync(attemptItself) && existsSync(path.join(fixture.main, ".git"))).toBe(true);
  // The forged entries are gone with the finished one.
  expect(existsSync(copiesPending) || existsSync(pendingFile())).toBe(false);
});
