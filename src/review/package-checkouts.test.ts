import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addWorktree, createFixture, fixtureGit, type Fixture } from "../worktree/test-support";
import { removePackageCheckouts } from "./package-checkouts";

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
