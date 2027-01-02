import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Docker, exec, type Exec } from "./docker";
import { Git, landWork, readProject, summarizeDiff, summarizeWork, takeWork } from "./project";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const ENV = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];
async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await exec("git", ["-C", dir, ...ENV, ...args]);
  if (out.code !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
}
async function repo(): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-lab-test-"));
  dirs.push(dir);
  await git(dir, "init", "-q");
  writeFileSync(path.join(dir, "a.txt"), "one\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-qm", "base");
  return dir;
}
/** Docker that hands over the bundle of a local repository in place of a lab. */
function dockerWith(copy: string, ref = "HEAD"): Docker {
  const fake: Exec = (_command, _args, options) => exec("git", ["-C", copy, "bundle", "create", "--quiet", "-", ref], options);
  return new Docker(fake);
}

describe("reading the project", () => {
  test("counts what stays behind and refuses what git cannot copy whole", async () => {
    const dir = await repo();
    writeFileSync(path.join(dir, "new.txt"), "x");
    expect(await readProject(new Git(), dir)).toMatchObject({ uncommitted: 1, submodules: false, metaproject: false });
    const shallow = mkdtempSync(path.join(tmpdir(), "keryx-lab-test-"));
    dirs.push(shallow);
    await git(dir, "commit", "-q", "--allow-empty", "-m", "two");
    await git(shallow, "clone", "-q", "--depth", "1", `file://${dir}`, "s");
    await expect(readProject(new Git(), path.join(shallow, "s"))).rejects.toThrow("shallow");
    await expect(readProject(new Git(), shallow)).rejects.toThrow("not a git repository");
  });
});

describe("taking the work back", () => {
  test("one branch arrives; the folder, the current branch, tags and hooks are not touched", async () => {
    const project = await repo();
    const base = await git(project, "rev-parse", "HEAD");
    const copy = await repo();
    await git(copy, "fetch", "-q", project, "HEAD");
    await git(copy, "reset", "-q", "--hard", "FETCH_HEAD");
    mkdirSync(path.join(copy, ".husky"));
    writeFileSync(path.join(copy, ".husky", "pre-commit"), "echo");
    writeFileSync(path.join(copy, "a.txt"), "two\n");
    await git(copy, "add", ".");
    await git(copy, "commit", "-qm", "work");
    await git(copy, "tag", "sneaky");
    const marker = path.join(project, ".git", "hook-ran");
    const hook = path.join(project, ".git", "hooks", "reference-transaction");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(hook, 0o755);

    const checked = await takeWork(dockerWith(copy), new Git(), "image", "demo");
    try {
      await landWork(new Git(), project, checked, "lab/demo", false);
      expect(await summarizeWork(new Git(), checked, base)).toEqual({ files: 2, runnable: [".husky/pre-commit"] });
    } finally { checked.dispose(); }
    expect(existsSync(checked.repo)).toBe(false);
    expect(await git(project, "rev-parse", "lab/demo")).toBe(await git(copy, "rev-parse", "HEAD"));
    expect(await git(project, "rev-parse", "HEAD")).toBe(base);
    expect(await git(project, "tag")).toBe("");
    expect(await git(project, "status", "--porcelain")).toBe("");
    expect(existsSync(marker)).toBe(false);
  });

  test("an object git calls broken stops everything", async () => {
    const copy = await repo();
    const blob = await git(copy, "hash-object", "-w", "a.txt");
    // A tree with a `.git` entry: a checkout of it would write into the repository itself.
    const raw = Buffer.concat([Buffer.from("100644 .git\0"), Buffer.from(blob, "hex")]);
    const treeFile = path.join(copy, "tree.bin");
    writeFileSync(treeFile, raw);
    const tree = await git(copy, "hash-object", "-t", "tree", "--literally", "-w", "tree.bin");
    const commit = await git(copy, "commit-tree", tree, "-m", "bad");
    await git(copy, "update-ref", "HEAD", commit);
    await expect(takeWork(dockerWith(copy), new Git(), "image", "demo")).rejects.toThrow("git fsck");
  });

  test("an existing branch is not replaced without the overwrite", async () => {
    const project = await repo();
    await git(project, "branch", "lab/demo");
    await git(project, "commit", "-q", "--allow-empty", "-m", "mine");
    await git(project, "branch", "-f", "lab/demo");
    const copy = await repo();
    await git(copy, "commit", "-q", "--allow-empty", "-m", "other");
    const checked = await takeWork(dockerWith(copy), new Git(), "image", "demo");
    try {
      await expect(landWork(new Git(), project, checked, "lab/demo", false)).rejects.toThrow("did not take");
      await landWork(new Git(), project, checked, "lab/demo", true);
    } finally { checked.dispose(); }
    expect(await git(project, "rev-parse", "lab/demo")).toBe(await git(copy, "rev-parse", "HEAD"));
  });

  test("something other than a bundle is refused", async () => {
    const file = path.join(await repo(), "junk");
    writeFileSync(file, "not a bundle");
    const fake: Exec = async (_c, _a, options) => { copyFileSync(file, options!.stdoutFile!); return { code: 0, stdout: "", stderr: "" }; };
    await expect(takeWork(new Docker(fake), new Git(), "image", "demo")).rejects.toThrow("cannot read the work");
  });
});

test("files that may run by themselves are named; deleted ones are not", () => {
  const line = (mode: string, status: string, file: string): string => `:100644 ${mode} aaa bbb ${status}\0${file}\0`;
  const raw = [
    line("100644", "M", "src/a.ts"), line("100755", "A", "tool"), line("120000", "A", "link"), line("100644", "M", "apps/web/package.json"),
    line("000000", "D", ".envrc"), line("100644", "A", ".github/workflows/x.yml"), line("100644", "A", "vite.config.ts"), line("100644", "A", "AGENTS.md"),
  ].join("");
  expect(summarizeDiff(raw)).toEqual({ files: 8, runnable: ["tool", "link", "apps/web/package.json", ".github/workflows/x.yml", "vite.config.ts", "AGENTS.md"] });
});
