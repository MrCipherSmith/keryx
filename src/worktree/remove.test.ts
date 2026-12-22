import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createMemoryService } from "../memory/service";
import { resolveGitCommonDir } from "../lib/git-worktrees";
import { createWorktree, type CreateResult } from "./create";
import { createProjectFixture, everyPortFree, type ProjectFixture } from "./project-fixture";
import { portsJournalPath } from "./ports";
import { promoteWorktree } from "./promote";
import { removeWorktree, WorktreeRemoveRefusal } from "./remove";
import { fixtureGit } from "./test-support";

let project: ProjectFixture;

beforeEach(async () => {
  project = await createProjectFixture();
});
afterEach(() => project.cleanup());

function create(name: string): Promise<CreateResult> {
  return createWorktree({
    cwd: project.main,
    name,
    base: "main",
    path: path.join(project.base, name),
    runInstall: project.runInstall,
    isPortFree: everyPortFree,
  });
}

function journal(): string {
  const common = path.join(project.main, ".git");
  try {
    return readFileSync(portsJournalPath(common), "utf8");
  } catch {
    return "";
  }
}

const branches = (): string[] => fixtureGit(project.base, project.main, ["branch", "--format=%(refname:short)"]).trim().split("\n");

describe("remove", () => {
  test("a worktree whose .git entry is gone (a removal cut off half way) is refused without --force and deleted with it", async () => {
    const created = await create("wt-broken");
    const dir = path.join(project.base, "wt-broken");
    rmSync(path.join(dir, ".git"));
    expect(existsSync(path.join(dir, "README.md")) || existsSync(dir)).toBe(true);

    await expect(removeWorktree({ cwd: project.main, name: dir, env: { KERYX_HOME: project.userHome } })).rejects.toThrow("is not a working tree any more");
    expect(existsSync(dir)).toBe(true);

    const result = await removeWorktree({ cwd: project.main, name: dir, force: true, env: { KERYX_HOME: project.userHome } });
    expect(existsSync(dir)).toBe(false);
    expect(fixtureGit(project.base, project.main, ["worktree", "list"])).not.toContain("wt-broken");
    expect(result.portsReleased).toBe(true);
    expect(journal()).not.toContain(created.prepare.checkoutId);
  });

  test("removes a clean worktree, frees its ports and deletes the merged branch", async () => {
    const created = await create("wt-clean");
    expect(journal()).toContain(created.prepare.checkoutId);

    const result = await removeWorktree({ cwd: project.main, name: "wt-clean", env: { KERYX_HOME: project.userHome } });
    expect(result.portsReleased).toBe(true);
    expect(result.branchDeleted).toBe(true);
    expect(existsSync(created.path)).toBe(false);
    expect(journal()).not.toContain(created.prepare.checkoutId);
    expect(branches()).not.toContain("wt-clean");
  });

  test("refuses while unpromoted entries exist, and lists them; --force removes anyway", async () => {
    const created = await create("wt-unpromoted");
    await createMemoryService().create({ cwd: created.path, type: "lesson", slug: "only-here", title: "Only here" });

    const refusal = await removeWorktree({ cwd: project.main, name: "wt-unpromoted" }).catch((cause: unknown) => cause);
    expect(refusal).toBeInstanceOf(WorktreeRemoveRefusal);
    expect((refusal as WorktreeRemoveRefusal).reason).toBe("unpromoted");
    expect((refusal as Error).message).toContain(".metaproject/memory/lessons/only-here.md");
    expect(existsSync(created.path)).toBe(true);
    expect(journal()).toContain(created.prepare.checkoutId);

    const forced = await removeWorktree({ cwd: project.main, name: "wt-unpromoted", force: true });
    expect(forced.portsReleased).toBe(true);
    expect(existsSync(created.path)).toBe(false);
    expect(journal()).not.toContain(created.prepare.checkoutId);
    // The branch had nothing unmerged, so `-d` deletes it even after --force.
    expect(branches()).not.toContain("wt-unpromoted");
  });

  test("refuses a dirty worktree without --force", async () => {
    const created = await create("wt-dirty");
    writeFileSync(path.join(created.path, "scratch.txt"), "work in progress\n");
    const refusal = await removeWorktree({ cwd: project.main, name: "wt-dirty" }).catch((cause: unknown) => cause);
    expect((refusal as WorktreeRemoveRefusal).reason).toBe("dirty");
    expect(existsSync(created.path)).toBe(true);
  });

  test("--keep-branch leaves the branch; an unmerged branch survives without --force", async () => {
    const kept = await create("wt-keep");
    await removeWorktree({ cwd: project.main, name: "wt-keep", keepBranch: true });
    expect(existsSync(kept.path)).toBe(false);
    expect(branches()).toContain("wt-keep");

    const unmerged = await create("wt-unmerged");
    writeFileSync(path.join(unmerged.path, "feature.txt"), "x\n");
    fixtureGit(project.base, unmerged.path, ["add", "feature.txt"]);
    fixtureGit(project.base, unmerged.path, ["commit", "-q", "-m", "feature"]);
    const result = await removeWorktree({ cwd: project.main, name: "wt-unmerged" });
    expect(result.branchDeleted).toBe(false);
    expect(result.branchKept).toContain("not fully merged");
    expect(branches()).toContain("wt-unmerged");
  });

  test("--force never deletes an unmerged branch: it stays and the tip SHA is reported", async () => {
    const created = await create("wt-force-unmerged");
    writeFileSync(path.join(created.path, "feature.txt"), "x\n");
    fixtureGit(project.base, created.path, ["add", "feature.txt"]);
    fixtureGit(project.base, created.path, ["commit", "-q", "-m", "feature"]);
    const tip = fixtureGit(project.base, created.path, ["rev-parse", "HEAD"]).trim();

    const result = await removeWorktree({ cwd: project.main, name: "wt-force-unmerged", force: true });
    expect(existsSync(created.path)).toBe(false);
    expect(result.branchDeleted).toBe(false);
    expect(result.branchTip).toBe(tip);
    expect(result.branchKept).toContain(tip);
    expect(branches()).toContain("wt-force-unmerged");
  });

  test("a registered worktree whose directory is gone is removed, and its ports are released", async () => {
    const created = await create("wt-gone");
    expect(journal()).toContain(created.prepare.checkoutId);
    rmSync(created.path, { recursive: true, force: true });

    const result = await removeWorktree({ cwd: project.main, name: "wt-gone" });
    expect(result.portsReleased).toBe(true);
    expect(journal()).not.toContain(created.prepare.checkoutId);
    expect(fixtureGit(project.base, project.main, ["worktree", "list", "--porcelain"])).not.toContain("wt-gone");
  });

  test("entries already promoted to the user area no longer block remove", async () => {
    const created = await create("wt-promoted");
    await createMemoryService().create({ cwd: created.path, type: "lesson", slug: "carried-out", title: "Carried out" });
    const env = { KERYX_HOME: project.userHome };

    const blocked = await removeWorktree({ cwd: project.main, name: "wt-promoted", env }).catch((cause: unknown) => cause);
    expect(blocked).toBeInstanceOf(WorktreeRemoveRefusal);

    const report = await promoteWorktree({ cwd: created.path, stores: ["memory"], interactive: true, env });
    expect(report.promoted.memory).toHaveLength(1);
    // The entry is still untracked in the worktree, but the user area now holds it: no --force needed.
    const result = await removeWorktree({ cwd: project.main, name: "wt-promoted", env });
    expect(existsSync(created.path)).toBe(false);
    expect(result.portsReleased).toBe(true);
  });

  test("never removes the main checkout, an unknown name, or the worktree it runs in", async () => {
    const created = await create("wt-self");
    await expect(removeWorktree({ cwd: project.main, name: "main" })).rejects.toThrow("main checkout");
    await expect(removeWorktree({ cwd: project.main, name: "nope" })).rejects.toThrow("no linked worktree");
    await expect(removeWorktree({ cwd: created.path, name: "wt-self" })).rejects.toThrow("runs in");
  });

  test("a re-created worktree with the same name gets a new checkout id and a fresh port record (AC3)", async () => {
    const first = await create("wt-again");
    await removeWorktree({ cwd: project.main, name: "wt-again" });
    const second = await create("wt-again");
    expect(second.prepare.checkoutId).not.toBe(first.prepare.checkoutId);
    expect(journal()).not.toContain(first.prepare.checkoutId);
    expect(journal()).toContain(second.prepare.checkoutId);
    expect(await resolveGitCommonDir(second.path)).toBe(path.join(project.main, ".git"));
  });
});
