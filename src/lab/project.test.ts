import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Docker, exec, type Exec } from "./docker";
import { Git, landWork, readProject, readWork, summarizeDiff, summarizeWork, takeWork } from "./project";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const ENV = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "init.defaultBranch=main"];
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
/** Docker whose containers are the folder `copy`: the command after the image runs there. */
function dockerWith(copy: string): Docker {
  const fake: Exec = async (_command, args, options) => {
    if (args[0] !== "run") return { code: 0, stdout: "", stderr: "" };
    const [program, ...rest] = args.slice(args.indexOf("image") + 1);
    return exec("env", ["-C", copy, program!, ...rest], options);
  };
  return new Docker(fake);
}
/** A lab of `project`: a clone with one commit per change. */
async function labOf(project: string): Promise<{ copy: string; base: string; commit(message?: string): Promise<string>; take(): ReturnType<typeof takeWork> }> {
  const base = await git(project, "rev-parse", "HEAD");
  const copy = mkdtempSync(path.join(tmpdir(), "keryx-lab-test-"));
  dirs.push(copy);
  await git(copy, "clone", "-q", "--no-local", project, ".");
  return {
    copy, base,
    async commit(message = "work") { await git(copy, "add", "-A"); await git(copy, "commit", "-q", "--allow-empty", "-m", message); return git(copy, "rev-parse", "HEAD"); },
    async take() { return takeWork(dockerWith(copy), new Git(), "image", "demo", { root: project, base, head: await git(copy, "rev-parse", "HEAD") }); },
  };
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
    const lab = await labOf(project);
    mkdirSync(path.join(lab.copy, ".husky"));
    writeFileSync(path.join(lab.copy, ".husky", "pre-commit"), "echo");
    writeFileSync(path.join(lab.copy, "a.txt"), "two\n");
    const head = await lab.commit();
    await git(lab.copy, "tag", "sneaky");
    const marker = path.join(project, ".git", "hook-ran");
    const hook = path.join(project, ".git", "hooks", "reference-transaction");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(hook, 0o755);

    const checked = await lab.take();
    try {
      expect(await summarizeWork(new Git(), checked, lab.base)).toEqual({ files: 2, runnable: [".husky/pre-commit"] });
      await landWork(new Git(), project, checked, "lab/demo", false);
    } finally { checked.dispose(); }
    expect(existsSync(checked.repo)).toBe(false);
    expect(await git(project, "rev-parse", "lab/demo")).toBe(head);
    expect(await git(project, "show", "lab/demo:a.txt")).toBe("two");
    expect(await git(project, "rev-parse", "HEAD")).toBe(lab.base);
    expect(await git(project, "tag")).toBe("");
    expect(await git(project, "status", "--porcelain")).toBe("");
    expect(existsSync(marker)).toBe(false);
  });

  /** Put one commit with a hand-made tree on top of a repository. */
  async function rawCommit(dir: string, entry: string): Promise<void> {
    const blob = await git(dir, "rev-parse", "HEAD:a.txt");
    writeFileSync(path.join(dir, ".git", "tree.bin"), Buffer.concat([Buffer.from(`${entry}\0`), Buffer.from(blob, "hex")]));
    const tree = await git(dir, "hash-object", "-t", "tree", "--literally", "-w", path.join(dir, ".git", "tree.bin"));
    await git(dir, "update-ref", "HEAD", await git(dir, "commit-tree", tree, "-p", "HEAD", "-m", "raw"));
  }

  test("an object git calls broken stops everything", async () => {
    const lab = await labOf(await repo());
    // A `.git` entry: a checkout of it would write into the repository itself.
    await rawCommit(lab.copy, "100644 .git");
    await expect(lab.take()).rejects.toThrow("did not pass the check of git");
  });

  test("an old defect in the project's own history does not hold the work back", async () => {
    const project = await repo();
    await rawCommit(project, "0100644 a.txt"); // zeroPaddedFilemode
    const lab = await labOf(project);
    writeFileSync(path.join(lab.copy, "b.txt"), "b");
    const head = await lab.commit();
    const checked = await lab.take();
    checked.dispose();
    expect(checked.head).toBe(head);
  });

  test("work that lacks an object is refused", async () => {
    const lab = await labOf(await repo());
    writeFileSync(path.join(lab.copy, "b.txt"), "b");
    await lab.commit();
    const empty: Exec = async (_c, args, options) => args[0] === "run"
      ? exec("git", ["-C", lab.copy, "pack-objects", "--quiet", "--stdout"], { ...options, stdin: `${await git(lab.copy, "rev-parse", "HEAD")}\n` })
      : { code: 0, stdout: "", stderr: "" };
    const project = { root: lab.copy, base: lab.base, head: "1".repeat(40) };
    await expect(takeWork(new Docker(empty), new Git(), "image", "demo", project)).rejects.toThrow("not complete");
  });

  test("an existing branch is not replaced without the overwrite", async () => {
    const project = await repo();
    const lab = await labOf(project);
    const head = await lab.commit("theirs");
    await git(project, "commit", "-q", "--allow-empty", "-m", "mine");
    await git(project, "branch", "lab/demo");
    const checked = await lab.take();
    try {
      await expect(landWork(new Git(), project, checked, "lab/demo", false)).rejects.toThrow("did not take");
      await landWork(new Git(), project, checked, "lab/demo", true);
    } finally { checked.dispose(); }
    expect(await git(project, "rev-parse", "lab/demo")).toBe(head);
  });

  test("something other than a pack is refused", async () => {
    const project = await repo();
    const fake: Exec = async (_c, _a, options) => { writeFileSync(options!.stdoutFile!, "not a pack"); return { code: 0, stdout: "", stderr: "" }; };
    const head = await git(project, "rev-parse", "HEAD");
    await expect(takeWork(new Docker(fake), new Git(), "image", "demo", { root: project, base: head, head })).rejects.toThrow("did not pass");
  });

  test("a repository with SHA-256 works the same way", async () => {
    const project = mkdtempSync(path.join(tmpdir(), "keryx-lab-test-"));
    dirs.push(project);
    await git(project, "init", "-q", "--object-format=sha256");
    await git(project, "commit", "-q", "--allow-empty", "-m", "base");
    const lab = await labOf(project);
    writeFileSync(path.join(lab.copy, "a"), "a");
    const head = await lab.commit();
    const checked = await lab.take();
    try { await landWork(new Git(), project, checked, "lab/demo", false); } finally { checked.dispose(); }
    expect(await git(project, "rev-parse", "lab/demo")).toBe(head);
  });
});

test("the state of the copy names what stays behind, and its settings start no program", async () => {
  const lab = await labOf(await repo());
  const marker = path.join(lab.copy, ".git", "ran");
  await git(lab.copy, "config", "core.fsmonitor", `touch ${marker}; false`);
  await git(lab.copy, "switch", "-qc", "feature");
  await lab.commit("on a branch");
  await git(lab.copy, "switch", "-q", "-");
  writeFileSync(path.join(lab.copy, "new"), "x");
  rmSync(marker, { force: true });
  expect(await readWork(dockerWith(lab.copy), "image", "demo", lab.base)).toEqual({ head: lab.base, uncommitted: 1, elsewhere: 1 });
  expect(existsSync(marker)).toBe(false);
});

test("files that may run by themselves are named; deleted ones are not", () => {
  const line = (mode: string, status: string, file: string): string => `:100644 ${mode} aaa bbb ${status}\0${file}\0`;
  const raw = [
    line("100644", "M", "src/a.ts"), line("100755", "A", "tool"), line("120000", "A", "link"), line("100644", "M", "apps/web/package.json"),
    line("000000", "D", ".envrc"), line("100644", "A", ".github/workflows/x.yml"), line("100644", "A", "vite.config.ts"), line("100644", "A", "AGENTS.md"), line("100644", "A", "Package.json"), line("100644", "A", ".Husky/x"),
  ].join("");
  expect(summarizeDiff(raw)).toEqual({ files: 10, runnable: ["tool", "link", "apps/web/package.json", ".github/workflows/x.yml", "vite.config.ts", "AGENTS.md", "Package.json", ".Husky/x"] });
});
