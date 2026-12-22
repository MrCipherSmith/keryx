import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addWorktree, createFixture, fixtureGit, type Fixture } from "../worktree/test-support";
import { findLeftoverCheckouts, removeLeftoverCheckouts, removePackageCheckouts } from "./package-checkouts";

let fixture: Fixture;
let pkg: string;

beforeEach(() => {
  fixture = createFixture();
  pkg = path.join(fixture.main, ".metaproject", "reviews", "round-1");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, "report.md"), "# report\n");
});
afterEach(() => fixture.cleanup());

function headCheckout(name: string): string {
  const checkout = path.join(pkg, name);
  fixtureGit(fixture.base, fixture.main, ["worktree", "add", "-q", "--detach", checkout, "HEAD"]);
  return checkout;
}

test("closing a round removes the checkouts inside its package and nothing else", async () => {
  const head = headCheckout("head-worktree");
  // What a round leaves in its scratch checkout: installed dependencies and an edited file.
  mkdirSync(path.join(head, "node_modules", "dep"), { recursive: true });
  writeFileSync(path.join(head, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
  writeFileSync(path.join(head, "README.md"), "edited by a test run\n");
  const outside = addWorktree(fixture, "feature");
  const other = path.join(fixture.main, ".metaproject", "reviews", "round-2");
  mkdirSync(other, { recursive: true });
  fixtureGit(fixture.base, fixture.main, ["worktree", "add", "-q", "--detach", path.join(other, "head-worktree"), "HEAD"]);

  expect(await removePackageCheckouts(fixture.main, pkg)).toEqual({ removed: ["head-worktree"], failed: [] });
  expect(existsSync(head)).toBe(false);
  expect(fixtureGit(fixture.base, fixture.main, ["worktree", "list", "--porcelain"])).not.toContain(head);
  // The package's own files, a worktree elsewhere, another round's checkout and the main checkout are untouched.
  expect(existsSync(path.join(pkg, "report.md"))).toBe(true);
  expect(existsSync(path.join(outside, "README.md"))).toBe(true);
  expect(existsSync(path.join(other, "head-worktree", "README.md"))).toBe(true);
  expect(existsSync(path.join(fixture.main, "README.md"))).toBe(true);
  // Nothing left to remove: the second close of the same package is a no-op.
  expect(await removePackageCheckouts(fixture.main, pkg)).toEqual({ removed: [], failed: [] });
});

test("a package with no checkout, and a directory that is not a repository, remove nothing and do not throw", async () => {
  expect(await removePackageCheckouts(fixture.main, pkg)).toEqual({ removed: [], failed: [] });
  expect(await removePackageCheckouts(fixture.base, pkg)).toEqual({ removed: [], failed: [] });
});

test("leftover checkouts are found in the project's packages and in the attempt store, and removed by kind", async () => {
  const closed = headCheckout("head-worktree");
  writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({ status: "closed" }));
  const open = path.join(fixture.main, ".metaproject", "reviews", "round-2");
  mkdirSync(open, { recursive: true });
  writeFileSync(path.join(open, "manifest.json"), JSON.stringify({ status: "draft" }));
  const openCheckout = path.join(open, "head-worktree");
  fixtureGit(fixture.base, fixture.main, ["worktree", "add", "-q", "--detach", openCheckout, "HEAD"]);
  addWorktree(fixture, "feature");
  // An attempt's package: a copy of a checkout (a directory holding a `.git` file) beside the round's own files.
  const attempts = path.join(fixture.base, "attempts");
  const copy = path.join(attempts, "attempt-1", "package", "head-worktree");
  mkdirSync(path.join(copy, "src"), { recursive: true });
  writeFileSync(path.join(copy, ".git"), "gitdir: /elsewhere/.git/worktrees/head-worktree\n");
  mkdirSync(path.join(attempts, "attempt-1", "package", "raw"), { recursive: true });
  writeFileSync(path.join(attempts, "attempt-1", "package", "report.md"), "# report\n");

  const found = await findLeftoverCheckouts(fixture.main, attempts);
  expect(found).toEqual([
    { kind: "package", path: closed, package: "round-1", closed: true },
    { kind: "package", path: openCheckout, package: "round-2", closed: false },
    { kind: "attempt", path: copy, attempt: "attempt-1" },
  ]);

  // A round that is not closed may still be reading its checkout: it is kept unless asked for.
  const first = await removeLeftoverCheckouts(fixture.main, found, { attemptsRoot: attempts });
  expect(first.removed.map(checkout => checkout.path)).toEqual([closed, copy]);
  expect(first.kept.map(checkout => checkout.path)).toEqual([openCheckout]);
  expect(first.failed).toEqual([]);
  expect(existsSync(closed)).toBe(false);
  expect(existsSync(copy)).toBe(false);
  expect(existsSync(path.join(openCheckout, "README.md"))).toBe(true);
  expect(existsSync(path.join(attempts, "attempt-1", "package", "report.md"))).toBe(true);
  expect(existsSync(path.join(attempts, "attempt-1", "package", "raw"))).toBe(true);

  const second = await removeLeftoverCheckouts(fixture.main, await findLeftoverCheckouts(fixture.main, attempts), { attemptsRoot: attempts, includeOpen: true });
  expect(second.removed.map(checkout => checkout.path)).toEqual([openCheckout]);
  expect(existsSync(openCheckout)).toBe(false);
  expect(await findLeftoverCheckouts(fixture.main, attempts)).toEqual([]);
});

test("an attempt copy is deleted only when it lies in an attempt's package inside the attempt store", async () => {
  const attempts = path.join(fixture.base, "attempts");
  mkdirSync(attempts, { recursive: true });
  const outside = path.join(fixture.base, "elsewhere", "head-worktree");
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, ".git"), "gitdir: /elsewhere\n");
  const result = await removeLeftoverCheckouts(fixture.main, [{ kind: "attempt", path: outside, attempt: "attempt-1" }], { attemptsRoot: attempts });
  expect(result.removed).toEqual([]);
  expect(result.failed.map(failed => failed.reason)).toEqual(["not a directory of an attempt's package"]);
  expect(existsSync(path.join(outside, ".git"))).toBe(true);
  // With no attempt store named, nothing in it is deleted either.
  expect((await removeLeftoverCheckouts(fixture.main, [{ kind: "attempt", path: outside, attempt: "attempt-1" }])).failed).toHaveLength(1);
});

test("a round that is not closed loses its checkout only once nothing in its package changed for the idle limit", async () => {
  const open = headCheckout("head-worktree");
  writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({ status: "draft" }));
  const found = await findLeftoverCheckouts(fixture.main);
  const day = 24 * 60 * 60_000;

  const fresh = await removeLeftoverCheckouts(fixture.main, found, { openIdleDays: 7, now: () => new Date(Date.now() + 6 * day) });
  expect(fresh.kept.map(checkout => checkout.path)).toEqual([found[0]!.path]);
  expect(existsSync(open)).toBe(true);

  const idle = await removeLeftoverCheckouts(fixture.main, found, { openIdleDays: 7, now: () => new Date(Date.now() + 8 * day) });
  expect(idle.removed.map(checkout => checkout.path)).toEqual([found[0]!.path]);
  expect(existsSync(open)).toBe(false);
  expect(existsSync(path.join(pkg, "report.md"))).toBe(true);
});
