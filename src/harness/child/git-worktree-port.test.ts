import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createFixture, fixtureGit, type Fixture } from "../../worktree/test-support";
import { createGitWorktreePort } from "./git-worktree-port";

let fixture: Fixture;

beforeEach(() => {
  fixture = createFixture();
});
afterEach(() => fixture.cleanup());

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A Metaproject installed in the main checkout and not committed: the index, a rule, and a review package. */
function installMetaproject(): void {
  write(path.join(fixture.main, ".metaproject", "index.md"), "# Metaproject Index\n");
  write(path.join(fixture.main, ".metaproject", "rules", "activity", "review.mdc"), "review rule\n");
  write(path.join(fixture.main, ".metaproject", "reviews", "r1", "report.md"), "a review package\n");
}

function port() {
  const worktreesDir = path.join(fixture.base, "isolation");
  mkdirSync(worktreesDir);
  return createGitWorktreePort({ repoRoot: fixture.main, worktreesDir });
}

test("an isolation worktree is bound to the project's Metaproject through the shared mechanism", async () => {
  writeFileSync(path.join(fixture.main, ".gitignore"), ".env\n.env.ignored\nnode_modules\n.metaproject/\n");
  fixtureGit(fixture.base, fixture.main, ["add", ".gitignore"]);
  fixtureGit(fixture.base, fixture.main, ["commit", "-q", "-m", "ignore the metaproject"]);
  installMetaproject();
  const worktrees = port();
  const created = await worktrees.create("child-1");
  expect(existsSync(path.join(created.path, ".metaproject", "index.md"))).toBe(true);
  expect(existsSync(path.join(created.path, ".metaproject", "rules", "activity", "review.mdc"))).toBe(true);
  // Another checkout's review packages are its working state, not the child's instructions.
  expect(existsSync(path.join(created.path, ".metaproject", "reviews"))).toBe(false);
  expect(await worktrees.merge("child-1", "main")).toEqual({ worktreeId: "child-1", ok: true });
  await worktrees.remove("child-1");
  expect(existsSync(created.path)).toBe(false);
});

test("a copied Metaproject is not the child's change: only its own edits block the merge", async () => {
  // Neither tracked nor ignored: the copy shows as untracked files in the worktree.
  installMetaproject();
  const worktrees = port();
  const created = await worktrees.create("child-2");
  expect(fixtureGit(fixture.base, created.path, ["status", "--porcelain"])).toContain(".metaproject/");
  expect(await worktrees.merge("child-2", "main")).toEqual({ worktreeId: "child-2", ok: true });
  writeFileSync(path.join(created.path, "README.md"), "edited by the child\n");
  expect((await worktrees.merge("child-2", "main")).ok).toBe(false);
  await worktrees.remove("child-2");
});

test("a project with no Metaproject gets a plain checkout", async () => {
  const worktrees = port();
  const created = await worktrees.create("child-3");
  expect(existsSync(path.join(created.path, ".metaproject"))).toBe(false);
  expect(await worktrees.merge("child-3", "main")).toEqual({ worktreeId: "child-3", ok: true });
  await worktrees.remove("child-3");
});
