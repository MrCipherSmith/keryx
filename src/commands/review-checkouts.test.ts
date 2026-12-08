import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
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
  expect(lines.join("\n")).toContain("keryx review checkouts [--remove] [--include-open] [--include-remnants] [--idle-days <n>] [--json]");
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
  writeFileSync(path.join(reviewCheckoutsDataDir(fixture.main), `claim-${day}`), JSON.stringify({ pid: 999_999, host: hostname(), claimedAt: `${day}T01:02:03.000Z` }));

  lines = [];
  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines.at(-2)).toBe(`Today's pass started at ${day}T01:02:03.000Z and has no result: it is still running, or the keryx serve that ran it died. A serve started after that runs it again, once.`);
  lines = [];
  await runReviewCheckouts(["--json"], deps);
  expect((JSON.parse(lines.join("\n")) as { schedule: { unfinished?: unknown } }).schedule.unfinished).toEqual({ day, retried: false, pid: 999_999, host: hostname(), claimedAt: `${day}T01:02:03.000Z` });

  writeFileSync(path.join(reviewCheckoutsDataDir(fixture.main), `claim-${day}`), JSON.stringify({ pid: 999_999, host: "another-machine", claimedAt: `${day}T01:02:03.000Z` }));
  lines = [];
  await runReviewCheckouts([], deps);
  expect(lines.at(-2)).toContain("It was started on another machine (another-machine), so a serve here cannot tell and does not run it again");
  writeFileSync(path.join(reviewCheckoutsDataDir(fixture.main), `claim-${day}`), JSON.stringify({ pid: 999_999, host: hostname(), claimedAt: `${day}T01:02:03.000Z` }));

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

/** Give the fixture project a tree with a recognisable top level, as a real project has. */
function projectTree(): string[] {
  const names = ["package.json", "tsconfig.json", "docs", "src", "scripts"];
  for (const name of names) {
    if (name.includes(".")) writeFileSync(path.join(fixture.main, name), "{}\n");
    else { mkdirSync(path.join(fixture.main, name)); for (const file of ["a.txt", "b.txt", "c.txt"]) writeFileSync(path.join(fixture.main, name, file), "a\n"); }
  }
  fixtureGit(fixture.base, fixture.main, ["add", "--", ...names]);
  fixtureGit(fixture.base, fixture.main, ["commit", "-q", "-m", "a project tree"]);
  return names;
}

test("what an earlier version's cut-off removal left is listed as a remnant and removed only with --include-remnants", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  projectTree();
  writeFileSync(path.join(fixture.main, ".gitignore"), "node_modules/\n");
  fixtureGit(fixture.base, fixture.main, ["add", "--", ".gitignore"]);
  fixtureGit(fixture.base, fixture.main, ["commit", "-q", "-m", "ignore dependencies"]);
  // A removal cut off before removals were written down, then a `git worktree prune`: only two of the tree's
  // top-level entries are left, with installed dependencies beside them; no .git entry, unknown to git, no record.
  const leftover = round("round-1", "closed");
  for (const name of [".git", ".gitignore", "package.json", "tsconfig.json", "README.md"]) rmSync(path.join(leftover, name), { force: true });
  rmSync(path.join(leftover, "docs"), { recursive: true });
  mkdirSync(path.join(leftover, "node_modules", "dep"), { recursive: true });
  writeFileSync(path.join(leftover, "node_modules", "dep", "index.js"), "x");
  fixtureGit(fixture.base, fixture.main, ["worktree", "prune"]);
  // The same for an attempt copy.
  const copy = path.join(attempts, "a1", "package", "head-worktree");
  for (const name of ["src", "scripts"]) { mkdirSync(path.join(copy, name), { recursive: true }); for (const file of ["a.txt", "b.txt", "c.txt"]) writeFileSync(path.join(copy, name, file), "a\n"); }
  // What a package legitimately holds, and directories that share names with the project without being its tree.
  const pkg = path.join(fixture.main, ".metaproject", "reviews", "round-1");
  mkdirSync(path.join(pkg, "raw"));
  writeFileSync(path.join(pkg, "raw", "reviewer-1.json"), "{}");
  // Named like the project's directories, but holding other files.
  for (const name of ["src", "docs", "scripts"]) { mkdirSync(path.join(pkg, "evidence", name), { recursive: true }); for (const file of ["finding-1.md", "finding-2.md"]) writeFileSync(path.join(pkg, "evidence", name, file), "x"); }
  // A real part of the tree beside files of the package's own: not a checkout.
  mkdirSync(path.join(pkg, "mixed", "src"), { recursive: true });
  for (const file of ["a.txt", "b.txt", "c.txt"]) writeFileSync(path.join(pkg, "mixed", "src", file), "a\n");
  mkdirSync(path.join(pkg, "mixed", "scripts"));
  for (const file of ["a.txt", "b.txt", "c.txt"]) writeFileSync(path.join(pkg, "mixed", "scripts", file), "a\n");
  writeFileSync(path.join(pkg, "mixed", "notes.md"), "x");
  // A few files, one of them the directory's own: something else.
  mkdirSync(path.join(pkg, "thin", "src"), { recursive: true });
  for (const file of ["a.txt", "b.txt", "note.md"]) writeFileSync(path.join(pkg, "thin", "src", file), "a\n");
  // Only a top-level file many directories hold.
  mkdirSync(path.join(pkg, "lone"));
  writeFileSync(path.join(pkg, "lone", "package.json"), "{}\n");

  expect(await runReviewCheckouts([], deps)).toBe(0);
  expect(lines).toEqual([
    "review checkouts: 2 left",
    `  ${path.join(".metaproject", "reviews", "round-1", "head-worktree")} (looks like what is left of a checkout; git does not list it)`,
    "  attempt a1: head-worktree (looks like what is left of a checkout; git does not list it)",
    "Remove them with `keryx review checkouts --remove` (add --include-open for rounds that are not closed, --include-remnants for what only looks like a checkout).",
  ]);

  // Neither the plain removal nor every other flag deletes a guess.
  lines = [];
  expect(await runReviewCheckouts(["--remove", "--include-open", "--idle-days", "1"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 0, kept 2, failed 0");
  expect(lines[1]).toContain("pass --include-remnants to remove it");
  expect(existsSync(leftover) && existsSync(copy)).toBe(true);
  await expect(runReviewCheckouts(["--include-remnants"], deps)).rejects.toThrow("--include-remnants only applies with --remove.");

  lines = [];
  expect(await runReviewCheckouts(["--remove", "--include-remnants"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 2, kept 0, failed 0");
  expect(existsSync(leftover) || existsSync(copy)).toBe(false);
  expect(existsSync(path.join(pkg, "raw", "reviewer-1.json")) && existsSync(path.join(pkg, "evidence", "src", "finding-1.md")) && existsSync(path.join(pkg, "mixed", "src", "a.txt")) && existsSync(path.join(pkg, "thin", "src", "a.txt")) && existsSync(path.join(pkg, "lone", "package.json"))).toBe(true);
  expect(existsSync(path.join(pkg, "manifest.json"))).toBe(true);
});

test("a removal cut off late leaves little, and that is still listed as a remnant", async () => {
  const deps = { cwd: fixture.main, attemptsRoot: attempts, log };
  projectTree();
  const pkg = path.join(fixture.main, ".metaproject", "reviews", "round-1");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({ status: "closed" }));
  // Two files, both where the committed tree has them.
  mkdirSync(path.join(pkg, "few", "src"), { recursive: true });
  for (const file of ["a.txt", "b.txt"]) writeFileSync(path.join(pkg, "few", "src", file), "a\n");
  // No file at all: only directories of the committed tree.
  mkdirSync(path.join(pkg, "bare", "src"), { recursive: true });
  mkdirSync(path.join(pkg, "bare", "docs"), { recursive: true });
  // Empty directories that are not all the project's.
  mkdirSync(path.join(pkg, "other", "src", "findings"), { recursive: true });
  // An empty directory.
  mkdirSync(path.join(pkg, "empty"));

  expect(await runReviewCheckouts([], deps)).toBe(0);
  const rel = (name: string): string => `  ${path.join(".metaproject", "reviews", "round-1", name)} (looks like what is left of a checkout; git does not list it)`;
  expect(lines.slice(0, 3)).toEqual(["review checkouts: 2 left", rel("bare"), rel("few")]);

  lines = [];
  expect(await runReviewCheckouts(["--remove", "--include-remnants"], deps)).toBe(0);
  expect(lines[0]).toBe("review checkouts: removed 2, kept 0, failed 0");
  expect(existsSync(path.join(pkg, "few")) || existsSync(path.join(pkg, "bare"))).toBe(false);
  expect(existsSync(path.join(pkg, "other", "src", "findings")) && existsSync(path.join(pkg, "empty")) && existsSync(path.join(pkg, "manifest.json"))).toBe(true);
});
