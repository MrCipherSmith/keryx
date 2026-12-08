import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createWorktree } from "./create";
import { gitDirOf } from "./git";
import { checkoutWithoutMetaproject, hasMetaproject, readMetaprojectRecord, unboundCheckoutRefusal } from "./metaproject";
import { prepareWorktree } from "./prepare";
import { createFixture, fixtureGit, type Fixture } from "./test-support";

let fixture: Fixture;

beforeEach(() => {
  fixture = createFixture();
});
afterEach(() => fixture.cleanup());

const meta = (root: string, ...parts: string[]) => path.join(root, ".metaproject", ...parts);

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A Metaproject installed in the main checkout: routing, a rule, a skill, and the working state a worktree must not get. */
function installMetaproject(): void {
  write(meta(fixture.main, "index.md"), "# Metaproject Index\n");
  write(meta(fixture.main, "rules", "activity", "review.mdc"), "review rule v1\n");
  write(meta(fixture.main, "skills", "gdskills", "review", "review-logic", "SKILL.md"), "# review-logic\n");
  write(meta(fixture.main, "reviews", "r1", "head-worktree", "big.bin"), "gigabytes\n");
  write(meta(fixture.main, "data", "gdgraph", "graph.json"), "{}\n");
}

/** The project ignores `.metaproject`, as a project that installs it without committing it does. */
function ignoreMetaproject(): void {
  writeFileSync(path.join(fixture.main, ".gitignore"), ".env\n.env.ignored\nnode_modules\n.metaproject/\n");
  fixtureGit(fixture.base, fixture.main, ["add", ".gitignore"]);
  fixtureGit(fixture.base, fixture.main, ["commit", "-q", "-m", "ignore the metaproject"]);
}

function create(name: string, extra: { detach?: boolean; base?: string } = {}) {
  return createWorktree({
    cwd: fixture.main, name, base: extra.base ?? "main", path: path.join(fixture.base, name), only: ["metaproject"],
    ...(extra.detach === true && { detach: true }),
  });
}

describe("a worktree is bound to the project's Metaproject", () => {
  test("a project that ignores .metaproject: the worktree gets a copy of the main checkout's, without its working state", async () => {
    ignoreMetaproject();
    installMetaproject();
    const created = await create("wt-copy");
    expect(created.prepare.ok).toBe(true);
    expect(created.prepare.metaproject).toMatchObject({ state: "copied", source: fixture.main });
    expect(readFileSync(meta(created.path, "index.md"), "utf8")).toBe("# Metaproject Index\n");
    expect(existsSync(meta(created.path, "rules", "activity", "review.mdc"))).toBe(true);
    expect(existsSync(meta(created.path, "skills", "gdskills", "review", "review-logic", "SKILL.md"))).toBe(true);
    // Review packages and derived data are a checkout's own working state.
    expect(existsSync(meta(created.path, "reviews"))).toBe(false);
    expect(existsSync(meta(created.path, "data"))).toBe(false);
    // The copy is ignored like the original: the worktree's status stays clean.
    expect(fixtureGit(fixture.base, created.path, ["status", "--porcelain"])).toBe("");
    expect(await readMetaprojectRecord(await gitDirOf(created.path))).toMatchObject({ version: 1, state: "copied", source: fixture.main });
  });

  test("prepare refreshes a copied Metaproject and keeps what the worktree added", async () => {
    ignoreMetaproject();
    installMetaproject();
    const created = await create("wt-refresh");
    write(meta(created.path, "memory", "lessons", "local.md"), "found here\n");
    write(meta(fixture.main, "rules", "activity", "review.mdc"), "review rule v2\n");
    const again = await prepareWorktree({ cwd: created.path, only: ["metaproject"] });
    expect(again.metaproject?.state).toBe("copied");
    expect(readFileSync(meta(created.path, "rules", "activity", "review.mdc"), "utf8")).toBe("review rule v2\n");
    expect(readFileSync(meta(created.path, "memory", "lessons", "local.md"), "utf8")).toBe("found here\n");
  });

  test("a project that tracks .metaproject: the worktree keeps its own, and nothing is copied over it", async () => {
    write(meta(fixture.main, "index.md"), "# Committed index\n");
    fixtureGit(fixture.base, fixture.main, ["add", "."]);
    fixtureGit(fixture.base, fixture.main, ["commit", "-q", "-m", "metaproject"]);
    // Changed in the main checkout after the commit: a worktree of the commit must not pick it up.
    write(meta(fixture.main, "index.md"), "# Edited in the main checkout\n");
    const created = await create("wt-own");
    expect(created.prepare.metaproject).toEqual({ state: "own" });
    expect(readFileSync(meta(created.path, "index.md"), "utf8")).toBe("# Committed index\n");
  });

  test("a project with no Metaproject installed binds nothing and says so", async () => {
    const created = await create("wt-none");
    expect(created.prepare.ok).toBe(true);
    expect(created.prepare.metaproject).toEqual({ state: "none" });
    expect(existsSync(meta(created.path))).toBe(false);
  });
});

describe("a detached worktree at one commit", () => {
  test("checks the commit out with no branch and binds the Metaproject like any other worktree", async () => {
    ignoreMetaproject();
    installMetaproject();
    const head = fixtureGit(fixture.base, fixture.main, ["rev-parse", "HEAD"]).trim();
    const created = await create("wt-head", { detach: true, base: head });
    expect(created).toMatchObject({ branch: "", base: head, detached: true });
    expect(fixtureGit(fixture.base, created.path, ["branch", "--show-current"]).trim()).toBe("");
    expect(fixtureGit(fixture.base, created.path, ["rev-parse", "HEAD"]).trim()).toBe(head);
    expect(hasMetaproject(created.path)).toBe(true);
    // No branch named after the worktree was left behind.
    expect(fixtureGit(fixture.base, fixture.main, ["branch", "--list", "wt-head"]).trim()).toBe("");
  });

  test("takes a commit and no branch", async () => {
    await expect(createWorktree({ cwd: fixture.main, name: "wt-bad", detach: true, path: path.join(fixture.base, "wt-bad") }))
      .rejects.toThrow("a detached worktree takes --base <commit> and no branch");
    await expect(createWorktree({ cwd: fixture.main, name: "wt-bad", detach: true, base: "main", branch: "b", path: path.join(fixture.base, "wt-bad") }))
      .rejects.toThrow("a detached worktree takes --base <commit> and no branch");
    expect(existsSync(path.join(fixture.base, "wt-bad"))).toBe(false);
  });
});

describe("a checkout an agent must not be sent into", () => {
  test("another checkout without a Metaproject is named when the project has one; the project itself and a bound checkout are not", () => {
    installMetaproject();
    const inside = path.join(fixture.main, ".metaproject", "reviews", "r1", "head-worktree");
    write(path.join(inside, ".git"), "gitdir: /elsewhere\n");
    mkdirSync(path.join(inside, "src"), { recursive: true });
    expect(checkoutWithoutMetaproject(fixture.main, path.join(inside, "src"))).toBe(inside);
    expect(checkoutWithoutMetaproject(fixture.main, fixture.main)).toBeUndefined();
    expect(checkoutWithoutMetaproject(fixture.main, path.join(fixture.main, "src"))).toBeUndefined();
    // A sibling worktree outside the project root is found the same way.
    const sibling = path.join(fixture.base, "sibling");
    write(path.join(sibling, ".git"), "gitdir: /elsewhere\n");
    expect(checkoutWithoutMetaproject(fixture.main, sibling)).toBe(sibling);
    write(meta(sibling, "index.md"), "# bound\n");
    expect(checkoutWithoutMetaproject(fixture.main, sibling)).toBeUndefined();
    expect(unboundCheckoutRefusal(sibling)).toContain("keryx worktree prepare --only metaproject");
  });

  test("a project without a Metaproject refuses nothing", () => {
    const sibling = path.join(fixture.base, "sibling");
    write(path.join(sibling, ".git"), "gitdir: /elsewhere\n");
    expect(checkoutWithoutMetaproject(fixture.main, sibling)).toBeUndefined();
  });
});
