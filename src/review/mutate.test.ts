import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewCommand } from "../commands/review";
import { BaselineError, DEAD_PID_GRACE_HEARTBEATS, doneMutantIds, EVIDENCE_DIR, HEARTBEAT_MS, MUTANTS_SPEC, type MutantResult, type MutationRecord, parseMutantSpec, pendingMutants, renderMutationTable, runMutation, SCRATCH_DIR, sharedRemoval, STALE_HEARTBEAT_MS, STALE_SCRATCH_MS, sweepStaleScratch, unjudgedMutants, withBail, writeMutationEvidence } from "./mutate";
import { DEFAULT_PROVENANCE_LIMITS, REVIEW_PACKAGES_DIR, worktreeProvenance } from "./worktree-provenance";

let base: string;
let tree: string;
let scratch: string;

const CALC = 'exports.add = (a, b) => a + b;\nexports.label = (n) => (n > 0 ? "pos" : "neg");\n';
const CHECK = 'const c = require("./calc");\nif (c.add(2, 3) !== 5 || c.label(1) !== "pos") process.exit(1);\n';

async function hashTree(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (current: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else hash.update(`${path.relative(dir, full)}\0`).update(await readFile(full));
    }
  };
  await walk(dir);
  return hash.digest("hex");
}

const command = () => `"${process.execPath}" check.js`;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-mutate-test-"));
  tree = path.join(base, "worktree");
  scratch = path.join(base, "scratch");
  await mkdir(tree, { recursive: true });
  await mkdir(scratch, { recursive: true });
  await writeFile(path.join(tree, "calc.js"), CALC);
  await writeFile(path.join(tree, "check.js"), CHECK);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("runMutation", () => {
  test("kills the pinned change, lets the unpinned one survive, and leaves the original tree byte-identical", async () => {
    const before = await hashTree(tree);
    const record = await runMutation({
      worktree: tree,
      command: command(),
      scratchRoot: scratch,
      mutants: parseMutantSpec([
        { id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" },
        { id: "B", file: "calc.js", anchor: "n > 0", replacement: "n >= 0" },
      ]),
    });
    expect(record.mutants.map((m) => [m.id, m.status, m.line])).toEqual([
      ["A", "killed", 1],
      ["B", "survived", 2],
    ]);
    expect(record.totals).toEqual({ killed: 1, survived: 1, invalid: 0, timeout: 0 });
    expect(await hashTree(tree)).toBe(before);
    expect(await readdir(scratch)).toEqual([]);
  });

  test("every row names the test command and the exit code it was judged by, in the record and in the table", async () => {
    const record = await runMutation({
      worktree: tree,
      command: command(),
      scratchRoot: scratch,
      mutants: parseMutantSpec([
        { id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" },
        { id: "B", file: "calc.js", anchor: "n > 0", replacement: "n >= 0" },
        { id: "C", file: "calc.js", anchor: "no such text", replacement: "x" },
      ]),
    });
    expect(record.mutants.map((m) => [m.id, m.command, m.exitCode])).toEqual([
      ["A", command(), 1],
      ["B", command(), 0],
      ["C", command(), undefined],
    ]);
    const rows = renderMutationTable(record).split("\n").filter((line) => /^\| [ABC] \|/.test(line));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("killed");
    expect(rows[0]).toContain("| 1 |");
    expect(rows[1]).toContain("survived");
    expect(rows[1]).toContain("| 0 |");
    expect(rows[2]).toContain("anchor not found");
    for (const row of rows) expect(row).toContain("check.js");
  });

  test("an anchor that is missing, ambiguous, outside the tree or behind a link is invalid and never run", async () => {
    await writeFile(path.join(base, "outside.js"), "x\n");
    await symlink(path.join(base, "outside.js"), path.join(tree, "link.js"));
    const record = await runMutation({
      worktree: tree,
      command: command(),
      scratchRoot: scratch,
      mutants: parseMutantSpec([
        { id: "gone", file: "calc.js", anchor: "no such text", replacement: "x" },
        { id: "twice", file: "calc.js", anchor: "exports.", replacement: "module." },
        { id: "escape", file: "../outside.js", anchor: "x", replacement: "y" },
        { id: "link", file: "link.js", anchor: "x", replacement: "y" },
      ]),
    });
    expect(record.mutants.map((m) => [m.id, m.status])).toEqual([
      ["gone", "invalid"],
      ["twice", "invalid"],
      ["escape", "invalid"],
      ["link", "invalid"],
    ]);
    expect(await readFile(path.join(base, "outside.js"), "utf8")).toBe("x\n");
  });

  test("a red baseline stops the run before any mutant, and the scratch copy is still removed", async () => {
    await writeFile(path.join(tree, "check.js"), "process.exit(1);\n");
    await expect(
      runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]) }),
    ).rejects.toThrow("baseline");
    expect(await readdir(scratch)).toEqual([]);
  });

  test("the scratch copy lives inside the repository by default, is not copied into itself, and is removed afterwards", async () => {
    const out = path.join(base, "cwd.txt");
    await writeFile(path.join(tree, "where.js"), `require("fs").writeFileSync(${JSON.stringify(out)}, process.cwd()); require("./check.js");\n`);
    const spec = parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]);
    const record = await runMutation({ worktree: tree, command: `"${process.execPath}" where.js`, mutants: spec });
    const cwd = await readFile(out, "utf8");
    const root = await realpath(tree);
    expect(cwd.startsWith(`${root}${path.sep}.metaproject${path.sep}data${path.sep}review${path.sep}mutate-scratch${path.sep}`)).toBe(true);
    expect(record.mutants[0]?.status).toBe("killed");
    expect(await readdir(path.join(tree, SCRATCH_DIR))).toEqual([]);

    // A second run starts from a tree that now holds the (empty) scratch directory; it must not copy it in.
    await runMutation({ worktree: tree, command: `"${process.execPath}" where.js`, mutants: spec });
    expect(await readdir(path.join(tree, SCRATCH_DIR))).toEqual([]);
  });

  test("--scratch tmp keeps the old location in the OS temp dir", async () => {
    const out = path.join(base, "cwd.txt");
    await writeFile(path.join(tree, "where.js"), `require("fs").writeFileSync(${JSON.stringify(out)}, process.cwd()); require("./check.js");\n`);
    await runMutation({ worktree: tree, command: `"${process.execPath}" where.js`, scratch: "tmp", mutants: parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]) });
    expect((await readFile(out, "utf8")).startsWith(await realpath(tmpdir()))).toBe(true);
    expect(existsSync(path.join(tree, SCRATCH_DIR))).toBe(false);
  });

  test("a failing baseline reports its command, cwd and the last 60 output lines, and the same tail goes into the evidence", async () => {
    await writeFile(path.join(tree, "check.js"), 'for (let i = 1; i <= 100; i++) console.log("out line " + i);\nconsole.error("boom on stderr");\nprocess.exit(3);\n');
    const error = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BaselineError);
    const message = (error as BaselineError).message;
    expect(message).toContain("exited 3");
    expect(message).toContain(`baseline command: ${command()}`);
    expect(message).toContain("baseline cwd: ");
    expect(message).toContain("boom on stderr");
    expect(message).toContain("out line 100");
    expect(message).toContain("out line 42");
    expect(message).not.toContain("out line 41\n");
    expect(await readdir(scratch)).toEqual([]);

    const record = (error as BaselineError).record;
    expect(record.baseline.tail).toContain("boom on stderr");
    const written = await writeMutationEvidence(path.join(base, "pkg"), record);
    expect(path.basename(written.json)).toBe("mutation-baseline-1.json");
    expect(path.basename((await writeMutationEvidence(path.join(base, "pkg"), record)).json)).toBe("mutation-baseline-2.json");
    expect((await readdir(path.join(base, "pkg", EVIDENCE_DIR))).some((n) => /^mutation-\d+\./.test(n))).toBe(false);
    expect(await readFile(written.md, "utf8")).toContain("out line 100");
    expect(JSON.parse(await readFile(written.json, "utf8")).baseline.tail).toContain("boom on stderr");
  });

  test("git run by the tests does not resolve to the real repository above the scratch copy", async () => {
    const init = Bun.spawn(["git", "init", "-q", tree], { stdout: "ignore", stderr: "ignore" });
    expect(await init.exited).toBe(0);
    const out = path.join(base, "toplevel.txt");
    await writeFile(path.join(tree, "where.js"), `const r = require("child_process").spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });\nrequire("fs").writeFileSync(${JSON.stringify(out)}, r.status + ":" + r.stdout);\nrequire("./check.js");\n`);
    const spec = parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]);
    // A GIT_DIR from a git hook must not reach the test run and point git back at the real repository.
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(tree, ".git");
    try {
      await runMutation({ worktree: tree, command: `"${process.execPath}" where.js`, mutants: spec });
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
    const seen = await readFile(out, "utf8");
    expect(seen.startsWith("0:")).toBe(false);
    expect(seen).not.toContain(await realpath(tree));
  });

  test("a SIGTERM during a run removes the scratch copy", async () => {
    const hold = path.join(base, "started");
    const pidFile = path.join(base, "pid");
    await writeFile(path.join(tree, "hang.js"), `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); require("fs").writeFileSync(${JSON.stringify(hold)}, "x"); setTimeout(() => {}, 60000);\n`);
    const driver = path.join(base, "driver.ts");
    await writeFile(driver, `import { runMutation, parseMutantSpec } from ${JSON.stringify(path.resolve(import.meta.dir, "mutate.ts"))};\nawait runMutation({ worktree: ${JSON.stringify(tree)}, command: ${JSON.stringify(`"${process.execPath}" hang.js`)}, scratchRoot: ${JSON.stringify(scratch)}, mutants: parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]) });\n`);
    const child = Bun.spawn([process.execPath, driver], { stdout: "ignore", stderr: "ignore" });
    for (let i = 0; i < 200 && !existsSync(hold); i++) await Bun.sleep(50);
    expect(existsSync(hold)).toBe(true);
    expect((await readdir(scratch)).length).toBe(1);
    child.kill("SIGTERM");
    await child.exited;
    expect(await readdir(scratch)).toEqual([]);
    // The test suite the run spawned dies with it; it is not left running as an orphan.
    const testPid = Number(await readFile(pidFile, "utf8"));
    let alive = true;
    for (let i = 0; i < 40 && alive; i++) {
      try {
        process.kill(testPid, 0);
        await Bun.sleep(50);
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  }, 30_000);

  test("the signal cleanup and the pass's finally share one removal of the copy", async () => {
    const dir = path.join(scratch, "keryx-mutate-shared");
    await mkdir(path.join(dir, "tree", "nested"), { recursive: true });
    for (let i = 0; i < 50; i++) await writeFile(path.join(dir, "tree", "nested", `f${i}.txt`), "x");
    const removeScratch = sharedRemoval(dir);
    const first = removeScratch();
    // A second caller (the `finally` that unwinds after the signal killed the run) gets the same removal, not a rival one.
    expect(removeScratch()).toBe(first);
    await first;
    expect(existsSync(dir)).toBe(false);
  });

  test("a mutant that hangs is a timeout, not a survivor", async () => {
    await writeFile(path.join(tree, "check.js"), 'const c = require("./calc");\nif (c.add(2, 3) !== 5) while (true) {}\n');
    const record = await runMutation({
      worktree: tree,
      command: command(),
      scratchRoot: scratch,
      timeoutMs: 3000,
      mutants: parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]),
    });
    expect(record.mutants[0]!.status).toBe("timeout");
  });
});

describe("nested git checkouts and stale scratch", () => {
  // The test command lists what the copy holds and what its owner marker says, into files outside the copy.
  const probe = (out: string) => `"${process.execPath}" probe.js "${out}"`;
  const PROBE =
    'const fs = require("fs");\nconst out = process.argv[2];\n' +
    'fs.writeFileSync(out + ".ls", fs.readdirSync(".").sort().join("\\n"));\n' +
    'fs.writeFileSync(out + ".owner", fs.readFileSync("../owner.json", "utf8"));\n' +
    'const deep = [];\nfor (const a of fs.readdirSync(".", { withFileTypes: true })) {\n' +
    '  if (!a.isDirectory()) continue;\n  deep.push(a.name);\n' +
    '  for (const b of fs.readdirSync(a.name, { withFileTypes: true })) if (b.isDirectory()) deep.push(a.name + "/" + b.name);\n}\n' +
    'fs.writeFileSync(out + ".deep", deep.sort().join("\\n"));\n' +
    'fs.writeFileSync(out + ".scratch", fs.existsSync(".metaproject/data/review/mutate-scratch") ? "yes" : "no");\n';
  const spec = () => parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]);
  const uid = process.getuid?.();
  const isRoot = uid === 0;
  /** A marker age that a dead pid's directory is swept at: past the grace of {@link DEAD_PID_GRACE_HEARTBEATS} heartbeats. */
  const PAST_DEAD_PID_GRACE = (DEAD_PID_GRACE_HEARTBEATS + 1) * HEARTBEAT_MS;

  /** A scratch directory with an owner marker (`owner` undefined: none); `ageMs` is the directory's age, `markerAgeMs` the marker's. */
  async function make(name: string, owner: unknown, { ageMs, markerAgeMs = ageMs, into = scratch }: { ageMs: number; markerAgeMs?: number; into?: string }): Promise<string> {
    const dir = path.join(into, name);
    await mkdir(path.join(dir, "tree"), { recursive: true });
    if (owner !== undefined) {
      await writeFile(path.join(dir, "owner.json"), JSON.stringify(owner));
      const marker = new Date(Date.now() - markerAgeMs);
      await utimes(path.join(dir, "owner.json"), marker, marker);
    }
    const when = new Date(Date.now() - ageMs);
    await utimes(dir, when, when);
    return dir;
  }

  test("a pass leaves out linked worktrees and copies submodules, embedded clones and everything else", async () => {
    await writeFile(path.join(tree, "probe.js"), PROBE);
    // Left out: a gitfile into a worktree admin dir, the same under a `modules` path, and one whose admin dir has commondir.
    await mkdir(path.join(tree, "nested-wt"), { recursive: true });
    await writeFile(path.join(tree, "nested-wt", ".git"), "gitdir: /x/.git/worktrees/nested-wt\n");
    await mkdir(path.join(tree, "modules", "app"), { recursive: true });
    await writeFile(path.join(tree, "modules", "app", ".git"), "gitdir: /x/modules/app/.git/worktrees/wt\n");
    const admin = path.join(base, "admin", "wt-common");
    await mkdir(admin, { recursive: true });
    await writeFile(path.join(admin, "commondir"), "../..\n");
    await mkdir(path.join(tree, "with-commondir"), { recursive: true });
    await writeFile(path.join(tree, "with-commondir", ".git"), `gitdir: ${admin}\n`);
    // A gitfile written on Windows: backslash separators, still a worktree admin dir.
    await mkdir(path.join(tree, "backslash-wt"), { recursive: true });
    await writeFile(path.join(tree, "backslash-wt", ".git"), "gitdir: C:\\x\\.git\\worktrees\\w\n");
    // Copied: submodules (their history is under .git/modules), a worktree-shaped gitfile that .gitmodules names, ...
    await mkdir(path.join(tree, "sub"), { recursive: true });
    await writeFile(path.join(tree, "sub", ".git"), "gitdir: ../.git/modules/sub\n");
    await mkdir(path.join(tree, "winsub"), { recursive: true });
    await writeFile(path.join(tree, "winsub", ".git"), "gitdir: ..\\.git\\modules\\winsub\n");
    // A submodule checked out inside a linked worktree: its gitdir is under the worktree's admin dir, not one itself.
    await mkdir(path.join(tree, "wtsub"), { recursive: true });
    await writeFile(path.join(tree, "wtsub", ".git"), "gitdir: /x/.git/worktrees/wt/modules/wtsub\n");
    await mkdir(path.join(tree, "listed"), { recursive: true });
    await writeFile(path.join(tree, "listed", ".git"), "gitdir: /x/.git/worktrees/listed\n");
    await mkdir(path.join(tree, "listed quoted"), { recursive: true });
    await writeFile(path.join(tree, "listed quoted", ".git"), "gitdir: /x/.git/worktrees/listed-quoted\n");
    // Worktree-shaped as well, so only its `.gitmodules` entry (`path=listed-dir`, no spaces) saves it.
    await mkdir(path.join(tree, "listed-dir"), { recursive: true });
    await writeFile(path.join(tree, "listed-dir", ".git"), "gitdir: /x/.git/worktrees/listed-dir\n");
    // A `.gitmodules` below the walk root names paths relative to its own directory.
    await mkdir(path.join(tree, "vendor", "lib"), { recursive: true });
    await writeFile(path.join(tree, "vendor", "lib", ".git"), "gitdir: /x/.git/worktrees/lib\n");
    await writeFile(path.join(tree, "vendor", ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n\turl = ../lib\n');
    // Left out although listed: a `.gitmodules` over 64 KiB names nothing, so its worktree-shaped entry stays a worktree.
    await mkdir(path.join(tree, "big", "wt"), { recursive: true });
    await writeFile(path.join(tree, "big", "wt", ".git"), "gitdir: /x/.git/worktrees/big-wt\n");
    await writeFile(path.join(tree, "big", ".gitmodules"), `# ${"x".repeat(64 * 1024)}\n[submodule "wt"]\n\tpath = wt\n`);
    // Left out as well: the file is read line by line, so an empty `path =` does not take the next line as its value.
    await mkdir(path.join(tree, "odd", "wt"), { recursive: true });
    await writeFile(path.join(tree, "odd", "wt", ".git"), "gitdir: /x/.git/worktrees/odd-wt\n");
    await writeFile(path.join(tree, "odd", ".gitmodules"), '[submodule "e"]\n\tpath =\nwt\n');
    // Copied: a `.git` file over 8 KiB is not read, so its worktree-shaped first line proves nothing.
    await mkdir(path.join(tree, "huge-gitfile"), { recursive: true });
    await writeFile(path.join(tree, "huge-gitfile", ".git"), `gitdir: /x/.git/worktrees/huge\n${"x".repeat(8 * 1024)}\n`);
    await writeFile(
      path.join(tree, ".gitmodules"),
      '[submodule "a"]\n\tpath = listed\n\turl = ../a\n[submodule "b"]\n\t path = "listed quoted"\n\turl = ../b\n[submodule "c"]\n\tpath=listed-dir\n\turl = ../c\n',
    );
    // ... an embedded clone, a `.git` link, a gitfile with no gitdir line, an unreadable gitfile, and ordinary directories.
    await mkdir(path.join(tree, "clone", ".git"), { recursive: true });
    await mkdir(path.join(tree, "linked"), { recursive: true });
    await symlink(path.join(base, "elsewhere"), path.join(tree, "linked", ".git"));
    await mkdir(path.join(tree, "no-gitdir"), { recursive: true });
    await writeFile(path.join(tree, "no-gitdir", ".git"), "not a gitfile\n");
    const unreadable = path.join(tree, "unreadable", ".git");
    await mkdir(path.dirname(unreadable), { recursive: true });
    await writeFile(unreadable, "gitdir: /x/.git/worktrees/unreadable\n");
    if (!isRoot) await chmod(unreadable, 0o000);
    await mkdir(path.join(tree, "plain"), { recursive: true });
    await writeFile(path.join(tree, "plain", "a.txt"), "a");
    const out = path.join(base, "seen");
    try {
      await runMutation({ worktree: tree, command: probe(out), scratchRoot: scratch, mutants: spec() });
    } finally {
      if (!isRoot) await chmod(unreadable, 0o600);
    }
    const seen = (await readFile(`${out}.ls`, "utf8")).split("\n");
    const deep = (await readFile(`${out}.deep`, "utf8")).split("\n");
    for (const copied of ["sub", "winsub", "wtsub", "listed", "listed quoted", "listed-dir", "clone", "linked", "no-gitdir", "plain", "modules", "huge-gitfile"]) expect(seen).toContain(copied);
    // An unreadable gitfile is not proof of a worktree: the directory is copied (root reads it, and then it is one).
    if (!isRoot) expect(seen).toContain("unreadable");
    for (const skipped of ["nested-wt", "with-commondir", "backslash-wt"]) expect(seen).not.toContain(skipped);
    expect(deep).not.toContain("modules/app");
    expect(deep).toContain("vendor/lib");
    // The size cap and the line-by-line parse of `.gitmodules` (TP-R3-001).
    expect(deep).toContain("big");
    expect(deep).not.toContain("big/wt");
    expect(deep).toContain("odd");
    expect(deep).not.toContain("odd/wt");
  });

  test("a red baseline names how many linked worktrees the copy left out", async () => {
    await writeFile(path.join(tree, "check.js"), "process.exit(1);\n");
    for (const dir of ["wt-a", path.join("deep", "wt-b")]) {
      await mkdir(path.join(tree, dir), { recursive: true });
      await writeFile(path.join(tree, dir, ".git"), "gitdir: /x/.git/worktrees/w\n");
    }
    const error = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BaselineError);
    expect((error as Error).message).toMatch(/the copy left out 2 linked worktree\(s\) \(first: (wt-a|deep[\\/]wt-b)\)/);
  });

  test("a red baseline prints a left-out worktree's name escaped, so the name cannot act on the terminal (SEC-R2-002)", async () => {
    if (process.platform === "win32") return;
    await writeFile(path.join(tree, "check.js"), "process.exit(1);\n");
    const name = "wt\u001b[2J\u009b31m";
    await mkdir(path.join(tree, name), { recursive: true });
    await writeFile(path.join(tree, name, ".git"), "gitdir: /x/.git/worktrees/w\n");
    const error = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() }).catch((e: unknown) => e);
    const message = (error as Error).message;
    expect(message).toContain("(first: wt\\x1b[2J\\x9b31m)");
    expect(message).not.toContain("\u001b");
    expect(message).not.toContain("\u009b");
  });

  test("a red baseline with no linked worktree says nothing about them", async () => {
    await writeFile(path.join(tree, "check.js"), "process.exit(1);\n");
    const error = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() }).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain("linked worktree");
  });

  test("a pass writes owner.json with its own pid beside the copy, not inside it", async () => {
    await writeFile(path.join(tree, "probe.js"), PROBE);
    const out = path.join(base, "seen");
    await runMutation({ worktree: tree, command: probe(out), scratchRoot: scratch, mutants: spec() });
    const owner = JSON.parse(await readFile(`${out}.owner`, "utf8")) as { pid: number; startedAt: string };
    expect(owner.pid).toBe(process.pid);
    expect(Number.isNaN(Date.parse(owner.startedAt))).toBe(false);
    expect((await readFile(`${out}.ls`, "utf8")).split("\n")).not.toContain("owner.json");
  });

  test("the repository's own scratch is never copied, with the copy elsewhere, and dead passes in it are swept (LOGIC-001)", async () => {
    await writeFile(path.join(tree, "probe.js"), PROBE);
    const repoScratch = path.join(tree, SCRATCH_DIR);
    // A dead pass (its marker is old, its pid is not alive) and a live one (this process, a fresh marker).
    const dead = await make("keryx-mutate-DEADDD", { pid: 2147483646, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE, into: repoScratch });
    await writeFile(path.join(dead, "tree", "stale.txt"), "stale");
    const live = await make("keryx-mutate-LIVEEE", { pid: process.pid, startedAt: "x" }, { ageMs: 1000, into: repoScratch });
    const out = path.join(base, "seen");
    const record = await runMutation({ worktree: tree, command: probe(out), scratchRoot: scratch, mutants: spec() });
    expect(await readFile(`${out}.scratch`, "utf8")).toBe("no");
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(record.sweptScratch).toBe(1);
  });

  test("sweepStaleScratch removes dead-owner and old unmarked passes and keeps live, fresh and foreign-named ones", async () => {
    const old = STALE_SCRATCH_MS + 60_000;
    // A marker counts as dead only once it is also older than the grace heartbeats, so a dead owner's marker is aged past that.
    await make("keryx-mutate-AAAAAA", { pid: 111, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
    await make("keryx-mutate-BBBBBB", undefined, { ageMs: old });
    await make("keryx-mutate-CCCCCC", { pid: 222, startedAt: "x" }, { ageMs: old, markerAgeMs: PAST_DEAD_PID_GRACE });
    await make("keryx-mutate-DDDDDD", undefined, { ageMs: 1000 });
    await make("keryx-mutate-test-xyz", undefined, { ageMs: old });
    const removed = await sweepStaleScratch(scratch, { isAlive: (pid) => pid === 222 });
    expect(removed).toBe(2);
    expect((await readdir(scratch)).sort()).toEqual(["keryx-mutate-CCCCCC", "keryx-mutate-DDDDDD", "keryx-mutate-test-xyz"]);
  });

  test("sweepStaleScratch: a missing base is nothing to do", async () => {
    expect(await sweepStaleScratch(path.join(base, "absent"))).toBe(0);
  });

  test("sweepStaleScratch: a probe that throws keeps the directory, and the sweep goes on to the next one", async () => {
    for (let i = 1; i <= 4; i += 1) {
      await make(`keryx-mutate-AAAAA${i}`, { pid: 111, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      await make(`keryx-mutate-ZZZZZ${i}`, { pid: 222, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
    }
    const removed = await sweepStaleScratch(scratch, {
      isAlive: (pid) => {
        if (pid === 111) throw Object.assign(new Error("no"), { code: "EPERM" });
        return false;
      },
    });
    expect(removed).toBe(4);
    expect((await readdir(scratch)).sort()).toEqual(["keryx-mutate-AAAAA1", "keryx-mutate-AAAAA2", "keryx-mutate-AAAAA3", "keryx-mutate-AAAAA4"]);
  });

  describe("the real liveness probe", () => {
    // The default `isAlive` is `process.kill(pid, 0)`: alive and EPERM mean the process exists, only ESRCH means it is gone.
    test("this process and pid 1 are kept; the pid of a process that has exited is removed (TP-001)", async () => {
      const exited = spawnSync(process.execPath, ["-e", ""]);
      expect(exited.pid).toBeGreaterThan(0);
      await make("keryx-mutate-SELFSE", { pid: process.pid, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      // pid 1 is EPERM for a process that is not root, and alive for root.
      await make("keryx-mutate-INITIN", { pid: 1, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      await make("keryx-mutate-GONEGO", { pid: exited.pid, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      expect(await sweepStaleScratch(scratch)).toBe(1);
      expect((await readdir(scratch)).sort()).toEqual(["keryx-mutate-INITIN", "keryx-mutate-SELFSE"]);
    });
  });

  describe("a marker that stops being refreshed ages out", () => {
    test("a live pid whose marker is older than STALE_HEARTBEAT_MS is removed, whatever the pid says (HL-001)", async () => {
      await make("keryx-mutate-REUSED", { pid: process.pid, startedAt: "x" }, { ageMs: 1000, markerAgeMs: STALE_HEARTBEAT_MS + 60_000 });
      await make("keryx-mutate-FRESHH", { pid: process.pid, startedAt: "x" }, { ageMs: 1000, markerAgeMs: STALE_HEARTBEAT_MS - 60_000 });
      expect(await sweepStaleScratch(scratch)).toBe(1);
      expect(await readdir(scratch)).toEqual(["keryx-mutate-FRESHH"]);
    });

    test("a dead pid with a fresh marker is kept (another PID namespace sees a live pass as gone); it goes after the grace heartbeats (HL-001)", async () => {
      await make("keryx-mutate-FRESHH", { pid: 999, startedAt: "x" }, { ageMs: 1000 });
      await make("keryx-mutate-JUSTIN", { pid: 999, startedAt: "x" }, { ageMs: 1000, markerAgeMs: DEAD_PID_GRACE_HEARTBEATS * HEARTBEAT_MS - 30_000 });
      await make("keryx-mutate-JUSTAF", { pid: 999, startedAt: "x" }, { ageMs: 1000, markerAgeMs: DEAD_PID_GRACE_HEARTBEATS * HEARTBEAT_MS + 30_000 });
      expect(await sweepStaleScratch(scratch, { isAlive: () => false })).toBe(1);
      expect((await readdir(scratch)).sort()).toEqual(["keryx-mutate-FRESHH", "keryx-mutate-JUSTIN"]);
    });

    test("the thresholds are the options' when given", async () => {
      await make("keryx-mutate-ONEONE", { pid: 999, startedAt: "x" }, { ageMs: 1000, markerAgeMs: 5_000 });
      expect(await sweepStaleScratch(scratch, { isAlive: () => false, heartbeatMs: 1_000 })).toBe(1);
      await make("keryx-mutate-TWOTWO", { pid: process.pid, startedAt: "x" }, { ageMs: 1000, markerAgeMs: 5_000 });
      expect(await sweepStaleScratch(scratch, { staleHeartbeatMs: 1_000 })).toBe(1);
    });

    test("a running pass refreshes its owner marker (HL-001)", async () => {
      await writeFile(
        path.join(tree, "beat.mjs"),
        'import fs from "node:fs";\nconst old = new Date(Date.now() - 3_600_000);\nfs.utimesSync("../owner.json", old, old);\n' +
          'await new Promise((resolve) => setTimeout(resolve, 600));\nif (fs.statSync("../owner.json").mtimeMs < Date.now() - 300_000) process.exit(1);\n',
      );
      const record = await runMutation({ worktree: tree, command: `"${process.execPath}" beat.mjs`, scratchRoot: scratch, heartbeatMs: 50, mutants: spec() });
      expect(record.baseline.exitCode).toBe(0);
    });
  });

  describe("the sweep touches only the operator's own directories and never blocks", () => {
    const dead = { pid: 111, startedAt: "x" };

    test("a directory owned by another uid is kept (SEC-001)", async () => {
      if (uid === undefined) return;
      await make("keryx-mutate-FOREIG", dead, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      expect(await sweepStaleScratch(scratch, { isAlive: () => false, uid: uid + 1 })).toBe(0);
      expect(await readdir(scratch)).toEqual(["keryx-mutate-FOREIG"]);
      expect(await sweepStaleScratch(scratch, { isAlive: () => false, uid })).toBe(1);
    });

    test("a FIFO named owner.json does not stall the sweep; the directory is unmarked (SEC-001)", async () => {
      if (process.platform === "win32") return;
      const old = STALE_SCRATCH_MS + 60_000;
      const stale = await make("keryx-mutate-FIFOOL", undefined, { ageMs: old });
      const fresh = await make("keryx-mutate-FIFOFR", undefined, { ageMs: 1000 });
      for (const dir of [stale, fresh]) expect(spawnSync("mkfifo", [path.join(dir, "owner.json")]).status).toBe(0);
      // Creating the FIFO touched the directory; put its age back.
      const aged = new Date(Date.now() - old);
      await utimes(stale, aged, aged);
      const outcome = await Promise.race([sweepStaleScratch(scratch), new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 5_000))]);
      expect(outcome).toBe(1);
      expect(await readdir(scratch)).toEqual(["keryx-mutate-FIFOFR"]);
    });

    test("an owner.json that is a link to a valid marker counts as unmarked: a fresh directory is kept, whatever the target's pid says (TP-R2-006)", async () => {
      const target = path.join(base, "elsewhere-owner.json");
      await writeFile(target, JSON.stringify(dead));
      const old = new Date(Date.now() - PAST_DEAD_PID_GRACE);
      await utimes(target, old, old);
      const dir = await make("keryx-mutate-LINKOW", undefined, { ageMs: 1000 });
      await symlink(target, path.join(dir, "owner.json"));
      // Creating the link touched the directory; put its age back.
      const aged = new Date(Date.now() - 1000);
      await utimes(dir, aged, aged);
      expect(await sweepStaleScratch(scratch, { isAlive: () => false })).toBe(0);
      expect(existsSync(dir)).toBe(true);
    });

    test("an oversize marker counts as unmarked, so a fresh directory is kept (SEC-001)", async () => {
      const dir = await make("keryx-mutate-BIGBIG", dead, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      await writeFile(path.join(dir, "owner.json"), JSON.stringify({ ...dead, pad: "x".repeat(8192) }));
      const marker = new Date(Date.now() - PAST_DEAD_PID_GRACE);
      await utimes(path.join(dir, "owner.json"), marker, marker);
      expect(await sweepStaleScratch(scratch, { isAlive: () => false })).toBe(0);
    });

    test("a pid of 0, a negative pid or a fractional one is no marker, so a fresh directory is kept (TP-M32)", async () => {
      for (const [name, pid] of [["keryx-mutate-ZEROZE", 0], ["keryx-mutate-NEGNEG", -5], ["keryx-mutate-FRACFR", 1.5], ["keryx-mutate-STRSTR", "7"]] as const)
        await make(name, { pid, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
      expect(await sweepStaleScratch(scratch, { isAlive: () => false })).toBe(0);
      expect(await readdir(scratch)).toHaveLength(4);
    });

    test("a file or a link named like a scratch directory is left alone (TP-M34)", async () => {
      await writeFile(path.join(scratch, "keryx-mutate-FILEFI"), "not a directory");
      const target = path.join(base, "target");
      await mkdir(target);
      await writeFile(path.join(target, "owner.json"), JSON.stringify(dead));
      await symlink(target, path.join(scratch, "keryx-mutate-LINKLI"), "dir");
      expect(await sweepStaleScratch(scratch, { isAlive: () => false, now: () => Date.now() + 10 * STALE_SCRATCH_MS })).toBe(0);
      expect((await readdir(scratch)).sort()).toEqual(["keryx-mutate-FILEFI", "keryx-mutate-LINKLI"]);
      expect(existsSync(path.join(target, "owner.json"))).toBe(true);
    });
  });

  test("a pass sweeps a dead pass's scratch first and reports how many it removed and how long it took", async () => {
    // pid 2^31-2 is never a live process on a normal host, so process.kill(pid, 0) reports ESRCH; the marker is old enough to count.
    const stale = await make("keryx-mutate-ZZZZZZ", { pid: 2147483646, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
    const record = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() });
    expect(record.sweptScratch).toBe(1);
    expect(typeof record.sweepMs).toBe("number");
    expect(existsSync(stale)).toBe(false);
    const clean = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() });
    expect("sweptScratch" in clean).toBe(false);
    expect("sweepMs" in clean).toBe(false);
  });

  test("a pass whose baseline is red still carries what it swept, in the record and in the message the terminal shows (TP-M41)", async () => {
    await writeFile(path.join(tree, "check.js"), "process.exit(1);\n");
    await make("keryx-mutate-ZZZZZZ", { pid: 2147483646, startedAt: "x" }, { ageMs: 1000, markerAgeMs: PAST_DEAD_PID_GRACE });
    const error = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BaselineError);
    const record = (error as BaselineError).record;
    expect(record.sweptScratch).toBe(1);
    expect(typeof record.sweepMs).toBe("number");
    // UX-R2-002: on a red baseline the operator sees only the message.
    expect((error as Error).message.split("\n")).toContain(`Swept: 1 scratch copy left by dead passes (${record.sweepMs} ms).`);
  });

  test("a red baseline with nothing swept prints no Swept line", async () => {
    await writeFile(path.join(tree, "check.js"), "process.exit(1);\n");
    const error = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() }).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain("Swept:");
  });
});

describe("parseMutantSpec", () => {
  test("refuses an empty spec, a duplicate id and a no-op replacement", () => {
    expect(() => parseMutantSpec([])).toThrow("non-empty");
    expect(() => parseMutantSpec([{ id: "A", file: "f", anchor: "x", replacement: "y" }, { id: "A", file: "f", anchor: "x", replacement: "z" }])).toThrow("twice");
    expect(() => parseMutantSpec([{ id: "A", file: "f", anchor: "x", replacement: "x" }])).toThrow("nothing changes");
  });
});

describe("renderMutationTable", () => {
  const mutant = (over: Partial<MutantResult>): MutantResult => ({ id: "A", file: "f.ts", anchor: "x", replacement: "y", status: "killed", command: "bun test f.test.ts", exitCode: 1, ms: 1, ...over });
  const record = (mutants: MutantResult[]): MutationRecord => ({
    schemaVersion: 1,
    worktree: "/w",
    command: "bun test f.test.ts",
    baseline: { exitCode: 0, ms: 1 },
    mutants,
    totals: { killed: 0, survived: 0, invalid: 0, timeout: 0 },
  });

  test("the header names the Test command and Exit columns", () => {
    const lines = renderMutationTable(record([mutant({})])).split("\n");
    expect(lines).toContain("| Mutant | Where | Change | Result | Test command | Exit |");
    expect(lines).toContain("|---|---|---|---|---|---|");
  });

  test("a row that never ran shows - as its exit code, and a row that ran shows the code", () => {
    const rows = renderMutationTable(record([mutant({ id: "A", exitCode: 3 }), mutant({ id: "B", status: "invalid", reason: "anchor not found", exitCode: undefined })]))
      .split("\n")
      .filter((line) => /^\| [AB] \|/.test(line));
    expect(rows[0]!.endsWith("| 3 |")).toBe(true);
    expect(rows[1]!.endsWith("| - |")).toBe(true);
  });

  test("a pipe in the command cell is escaped so the row keeps six cells", () => {
    const row = renderMutationTable(record([mutant({ command: "bun test a || bun test b" })])).split("\n").find((line) => line.startsWith("| A |"))!;
    expect(row).toContain("`bun test a \\|\\| bun test b`");
    expect(row.replace(/\\\|/g, "").split("|").length).toBe(8);
  });

  test("a backtick or a carriage return in a cell cannot end the code span or the row", () => {
    const row = renderMutationTable(record([mutant({ command: "echo `id`\rbun test", anchor: "a`b" })])).split("\n").find((line) => line.startsWith("| A |"))!;
    expect(row).toContain("`echo 'id' bun test`");
    expect(row).toContain("`a'b`");
    expect(row).not.toContain("\r");
    expect(row.split("`").length - 1).toBe(6);
  });

  test("a record written before rows carried a command falls back to the record's command", () => {
    const old = mutant({});
    delete old.command;
    const row = renderMutationTable(record([old])).split("\n").find((line) => line.startsWith("| A |"))!;
    expect(row).toContain("`bun test f.test.ts`");
  });

  test("the header of a new record states the bail, the copy and mutant time, the load, and what was judged", () => {
    const text = renderMutationTable({
      ...record([mutant({})]),
      bail: true,
      provenanceMs: 12,
      copyMs: 1234,
      mutantsMs: 56789,
      loadavg: [3.14, 2.8, 2.5],
      startedAt: "2026-10-24T05:00:00.000Z",
      head: "0123456789abcdef0123",
      treeHash: "fedcba9876543210fedcba",
    });
    const lines = text.split("\n");
    expect(lines).toContain("Bail: applied (mutants ran with --bail; baseline in full).");
    expect(lines).toContain("Cost: provenance 12 ms, copy 1234 ms, mutants 56789 ms, load 3.1/2.8/2.5.");
    expect(lines).toContain("started 2026-10-24T05:00:00.000Z, head 0123456789ab, treeHash fedcba987654.");
    expect(text).not.toContain("undefined");
  });

  test("a record that swept scratch copies prints one Swept line beside the Bail line, and one that swept none prints none", () => {
    const rec = record([mutant({})]);
    expect(renderMutationTable({ ...rec, sweptScratch: 2, sweepMs: 15 }).split("\n")).toContain("Swept: 2 scratch copies left by dead passes (15 ms).");
    expect(renderMutationTable({ ...rec, sweptScratch: 1, sweepMs: 3 }).split("\n")).toContain("Swept: 1 scratch copy left by dead passes (3 ms).");
    expect(renderMutationTable({ ...rec, sweptScratch: 2 })).toContain("Swept: 2 scratch copies left by dead passes.");
    expect(renderMutationTable(rec)).not.toContain("Swept:");
    expect(renderMutationTable({ ...rec, sweptScratch: 0, sweepMs: 1 })).not.toContain("Swept:");
  });

  test("a new record without a bail has no Bail line", () => {
    const text = renderMutationTable({ ...record([mutant({})]), copyMs: 1, mutantsMs: 2, loadavg: [0, 0, 0] });
    expect(text).not.toContain("Bail:");
    expect(text).toContain("Cost: copy 1 ms, mutants 2 ms, load 0.0/0.0/0.0.");
  });
});

describe("withBail", () => {
  test("puts --bail right after bun test, behind env and NAME=value prefixes too", () => {
    expect(withBail("bun test src/a.test.ts src/b.test.ts")).toBe("bun test --bail src/a.test.ts src/b.test.ts");
    expect(withBail("bun test")).toBe("bun test --bail");
    expect(withBail("bun test --timeout 20000 src/a.test.ts")).toBe("bun test --bail --timeout 20000 src/a.test.ts");
    expect(withBail("bun   test  -t name@v1.2,x src/a.test.ts")).toBe("bun test --bail -t name@v1.2,x src/a.test.ts");
    expect(withBail("FOO=1 BAR=a/b:c,d bun test src/a.test.ts")).toBe("FOO=1 BAR=a/b:c,d bun test --bail src/a.test.ts");
    expect(withBail("env CI=true bun test src/a.test.ts")).toBe("env CI=true bun test --bail src/a.test.ts");
    expect(withBail("env bun test x")).toBe("env bun test --bail x");
    expect(withBail("bun test --rerun-each 2 src/a.test.ts")).toBe("bun test --bail --rerun-each 2 src/a.test.ts");
  });

  test("returns undefined for any other tool, for a command with a shell metacharacter, and when --bail is already there", () => {
    const rejected = [
      "",
      "   ",
      "sh run.sh",
      "bunx vitest",
      "bun x test",
      "npm test",
      "bun run test",
      "bun",
      "node bun test",
      "bun testx a.test.ts",
      "env -i bun test a",
      "bun test --bail a.test.ts",
      "bun test a.test.ts --bail",
      "bun test --bail=2 a.test.ts",
      "bun test --watch a.test.ts",
      "bun test a.test.ts --hot",
      'bun test "a b.test.ts"',
      "bun test 'a.test.ts'",
      "bun test $FILE",
      "bun test `ls`",
      "bun test $(ls)",
      "bun test a; echo hi",
      "bun test a && bun test b",
      "bun test a & ",
      "bun test a | tee out",
      "bun test a > out",
      "bun test < in",
      "bun test src/*.test.ts",
      "bun test src/?.test.ts",
      "bun test src/[ab].test.ts",
      "bun test a\\ b",
      "bun test a\nbun test b",
      "bun test a\tb",
      "bun test (a)",
      "bun test {a,b}",
      "bun test ~/a",
      "bun test !a",
      "bun test a #c",
      "FOO=$X bun test a",
      'FOO="a b" bun test a',
      "cd x && bun test a",
    ];
    for (const command of rejected) expect([command, withBail(command)]).toEqual([command, undefined]);
  });
});

describe("bun fixture", () => {
  const TEST_CMD = "bun test";
  let proj: string;

  beforeEach(async () => {
    proj = path.join(base, "proj");
    await mkdir(proj, { recursive: true });
    await writeFile(path.join(proj, "calc.ts"), 'export const add = (a: number, b: number) => a + b;\nexport const label = (n: number) => (n > 0 ? "pos" : "neg");\nexport const spin = (n: number) => n;\n');
    await writeFile(path.join(proj, "a.test.ts"), 'import { expect, test } from "bun:test";\nimport { add } from "./calc";\ntest("add", () => expect(add(2, 3)).toBe(5));\n');
    await writeFile(path.join(proj, "b.test.ts"), 'import { expect, test } from "bun:test";\nimport { add, label } from "./calc";\ntest("label", () => expect(label(1)).toBe("pos"));\ntest("add again", () => expect(add(1, 1)).toBe(2));\n');
    await writeFile(path.join(proj, "c.test.ts"), 'import { test } from "bun:test";\nimport { spin } from "./calc";\ntest("spin", () => {\n  if (spin(1) !== 1) while (true) {}\n});\n');
  });

  const specs = () =>
    parseMutantSpec([
      { id: "kill", file: "calc.ts", anchor: "a + b", replacement: "a - b" },
      { id: "both", file: "calc.ts", anchor: "a + b", replacement: "0" },
      { id: "live", file: "calc.ts", anchor: "n > 0", replacement: "n >= 0" },
      { id: "hang", file: "calc.ts", anchor: "spin = (n: number) => n;", replacement: "spin = (n: number) => n + 1;" },
      { id: "bad", file: "calc.ts", anchor: "no such text", replacement: "x" },
    ]);
  const statuses = (record: MutationRecord) => record.mutants.map((m) => [m.id, m.status]);
  const run = (extra: { bail?: boolean; command?: string; worktree?: string } = {}) => runMutation({ worktree: proj, command: TEST_CMD, scratchRoot: scratch, timeoutMs: 8000, mutants: specs(), ...extra });

  describe("bail applied", () => {
    test("the mutants run with --bail, the baseline and the record keep the command as given, and the record says so", async () => {
      const record = await run();
      expect(record.bail).toBe(true);
      expect(record.command).toBe(TEST_CMD);
      expect(record.mutants.length).toBe(5);
      for (const m of record.mutants) expect(m.command).toBe("bun test --bail");
    }, 90_000);

    test("a command withBail rejects runs unchanged and leaves bail unset", async () => {
      await writeFile(path.join(proj, "run.sh"), `${process.execPath} test\n`);
      const record = await run({ command: "sh run.sh" });
      expect(record.bail).toBeUndefined();
      expect("bail" in record).toBe(false);
      expect(record.command).toBe("sh run.sh");
      for (const m of record.mutants) expect(m.command).toBe("sh run.sh");
      expect(statuses(record)).toEqual([["kill", "killed"], ["both", "killed"], ["live", "survived"], ["hang", "timeout"], ["bad", "invalid"]]);
    }, 90_000);
  });

  describe("bail status parity", () => {
    test("killed, survived, timeout and invalid keep their status with and without --bail on a project with several test files", async () => {
      const bailedRecord = await run();
      const full = await run({ bail: false });
      expect(statuses(bailedRecord)).toEqual([["kill", "killed"], ["both", "killed"], ["live", "survived"], ["hang", "timeout"], ["bad", "invalid"]]);
      expect(statuses(full)).toEqual(statuses(bailedRecord));
      expect(bailedRecord.totals).toEqual({ killed: 2, survived: 1, invalid: 1, timeout: 1 });
    }, 90_000);
  });

  describe("bail status parity with file arguments", () => {
    test("bail status parity: bun accepts --bail before explicit test files and statuses match", async () => {
      const command = "bun test a.test.ts b.test.ts";
      const only = parseMutantSpec([
        { id: "kill", file: "calc.ts", anchor: "a + b", replacement: "a - b" },
        { id: "live", file: "calc.ts", anchor: "n > 0", replacement: "n >= 0" },
        { id: "bad", file: "calc.ts", anchor: "no such text", replacement: "x" },
      ]);
      const bailedRecord = await runMutation({ worktree: proj, command, scratchRoot: scratch, timeoutMs: 8000, mutants: only });
      const full = await runMutation({ worktree: proj, command, scratchRoot: scratch, timeoutMs: 8000, mutants: only, bail: false });
      expect(bailedRecord.bail).toBe(true);
      for (const m of bailedRecord.mutants) expect(m.command).toBe("bun test --bail a.test.ts b.test.ts");
      expect(statuses(bailedRecord)).toEqual([["kill", "killed"], ["live", "survived"], ["bad", "invalid"]]);
      expect(statuses(full)).toEqual(statuses(bailedRecord));
    }, 90_000);

    test("bail status parity: early failure plus later hang is killed", async () => {
      await rm(path.join(proj, "b.test.ts"));
      await rm(path.join(proj, "c.test.ts"));
      // Bun does not guarantee file execution order, even with explicit arguments.
      // Keep the failure and subsequent hang in declaration order within one file.
      const first = path.join(proj, "a.test.ts");
      await writeFile(first, `${await readFile(first, "utf8")}\ntest("hang", () => {\n  if (add(2, 3) !== 5) while (true) {}\n});\n`);
      // Retain multiple explicit file arguments without depending on their order.
      await writeFile(path.join(proj, "z.test.ts"), 'import { test, expect } from "bun:test";\ntest("independent", () => expect(true).toBe(true));\n');
      const command = "bun test a.test.ts z.test.ts";
      const one = parseMutantSpec([{ id: "kill", file: "calc.ts", anchor: "a + b", replacement: "a - b" }]);
      const bailedRecord = await runMutation({ worktree: proj, command, scratchRoot: scratch, timeoutMs: 5000, mutants: one });
      const full = await runMutation({ worktree: proj, command, scratchRoot: scratch, timeoutMs: 5000, mutants: one, bail: false });
      expect(statuses(full)).toEqual([["kill", "timeout"]]);
      expect(statuses(bailedRecord)).toEqual([["kill", "killed"]]);
    }, 90_000);
  });

  describe("red baseline", () => {
    test("the baseline runs the command as given, so its record lists every failing file, and it carries the provenance and cost fields", async () => {
      await writeFile(path.join(proj, "calc.ts"), 'export const add = (a: number, b: number) => a - b;\nexport const label = (n: number) => (n > 0 ? "pos" : "neg");\nexport const spin = (n: number) => n;\n');
      await gitCommit(proj);
      const error = await run().then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(BaselineError);
      const record = (error as BaselineError).record;
      expect(record.baseline.exitCode).not.toBe(0);
      expect(record.baseline.tail).toContain("a.test.ts");
      expect(record.baseline.tail).toContain("b.test.ts");
      expect(record.head).toBe(await git(proj, "rev-parse", "HEAD"));
      expect(record.treeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(new Date(record.startedAt!).toISOString()).toBe(record.startedAt!);
      expect(record.loadavg).toHaveLength(3);
      expect(record.provenanceMs).toBeGreaterThanOrEqual(0);
      expect(record.copyMs).toBeGreaterThanOrEqual(0);
      expect("bail" in record).toBe(false);
    }, 90_000);
  });

  describe("no-bail", () => {
    test("runMutation({ bail: false }) runs the original command and writes no bail field", async () => {
      const record = await run({ bail: false });
      expect("bail" in record).toBe(false);
      for (const m of record.mutants) expect(m.command).toBe(TEST_CMD);
    }, 90_000);

    test("--no-bail is accepted by the mutate flag allowlist, switches the bail off, and an unknown flag is still refused", async () => {
      const pkg = path.join(base, "pkg");
      await mkdir(path.join(pkg, EVIDENCE_DIR), { recursive: true });
      await writeFile(path.join(pkg, EVIDENCE_DIR, MUTANTS_SPEC), JSON.stringify({ mutants: [{ id: "kill", file: "calc.ts", anchor: "a + b", replacement: "a - b" }] }));
      const flags = ["--test", TEST_CMD, "--package", pkg, "--worktree", proj, "--json"];
      const output = async (extra: string[]): Promise<{ bail?: boolean; mutants: { command: string }[] }> => {
        const saved = console.log;
        let printed = "";
        console.log = (...parts: unknown[]) => void (printed += parts.join(" "));
        try {
          await reviewCommand(["mutate", ...flags, ...extra]);
        } finally {
          console.log = saved;
        }
        return JSON.parse(printed);
      };
      const off = await output(["--no-bail"]);
      expect("bail" in off).toBe(false);
      expect(off.mutants[0]!.command).toBe(TEST_CMD);
      const on = await output([]);
      expect(on.bail).toBe(true);
      expect(on.mutants[0]!.command).toBe("bun test --bail");
      const logError = console.error;
      const errors: string[] = [];
      console.error = (...parts: unknown[]) => void errors.push(parts.join(" "));
      try {
        process.exitCode = 0;
        await reviewCommand(["mutate", ...flags, "--no-bial"]);
        expect(process.exitCode).toBe(1);
      } finally {
        console.error = logError;
        process.exitCode = 0;
      }
      expect(errors.join("\n")).toContain("Unknown option for `keryx review mutate`: --no-bial");
    }, 90_000);

    test("--no-bail with a value is refused instead of leaving the bail on", async () => {
      const pkg = path.join(base, "pkg-value");
      await mkdir(path.join(pkg, EVIDENCE_DIR), { recursive: true });
      await writeFile(path.join(pkg, EVIDENCE_DIR, MUTANTS_SPEC), JSON.stringify({ mutants: [{ id: "kill", file: "calc.ts", anchor: "a + b", replacement: "a - b" }] }));
      const flags = ["--test", TEST_CMD, "--package", pkg, "--worktree", proj, "--json"];
      for (const bad of [["--no-bail=true"], ["--no-bail=1"], ["--no-bail", "false"]]) {
        const logError = console.error;
        const errors: string[] = [];
        console.error = (...parts: unknown[]) => void errors.push(parts.join(" "));
        try {
          process.exitCode = 0;
          await reviewCommand(["mutate", ...flags, ...bad]);
          expect([bad, process.exitCode]).toEqual([bad, 1]);
        } finally {
          console.error = logError;
          process.exitCode = 0;
        }
        expect(errors.join("\n")).toContain("--no-bail takes no value");
      }
      expect(existsSync(path.join(pkg, EVIDENCE_DIR, "mutation-1.json"))).toBe(false);
    }, 90_000);
  });
});

async function git(dir: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} exited ${code}`);
  return out.trim();
}

async function gitCommit(dir: string): Promise<void> {
  await git(dir, "init", "-q");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "init");
}

describe("provenance", () => {
  const specs = () => parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }, { id: "B", file: "calc.js", anchor: "n > 0", replacement: "n >= 0" }]);

  test("a record from a git checkout carries the time, load, copy and mutant time, the commit and the tree hash", async () => {
    await gitCommit(tree);
    const before = Date.now();
    const record = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: specs() });
    const after = Date.now();
    expect(new Date(record.startedAt!).toISOString()).toBe(record.startedAt!);
    expect(Date.parse(record.startedAt!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(record.startedAt!)).toBeLessThanOrEqual(after);
    expect(record.loadavg).toHaveLength(3);
    for (const n of record.loadavg!) expect(typeof n).toBe("number");
    for (const ms of [record.copyMs!, record.provenanceMs!]) {
      expect(ms).toBeGreaterThanOrEqual(0);
      expect(ms).toBeLessThanOrEqual(after - before);
    }
    expect(record.mutantsMs).toBe(record.mutants.reduce((sum, m) => sum + m.ms, 0));
    expect(record.head).toBe(await git(tree, "rev-parse", "HEAD"));
    expect(record.treeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.schemaVersion).toBe(1);
  });

  test("outside git head and treeHash are absent and the pass still succeeds", async () => {
    const record = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: specs() });
    expect(record.mutants.map((m) => m.status)).toEqual(["killed", "survived"]);
    expect("head" in record).toBe(false);
    expect("treeHash" in record).toBe(false);
    expect(record.startedAt).toBeDefined();
    expect(record.copyMs).toBeDefined();
    expect(await worktreeProvenance(tree)).toEqual({});
  });

  test("a worktree that is a subdirectory of another repository gets no head and no treeHash", async () => {
    await gitCommit(tree);
    await mkdir(path.join(tree, "sub"), { recursive: true });
    await writeFile(path.join(tree, "sub", "x.txt"), "x");
    expect(await worktreeProvenance(path.join(tree, "sub"))).toEqual({});
    expect((await worktreeProvenance(tree)).head).toBeDefined();
  });

  test("an untracked link to a FIFO or to a file outside the worktree does not hang and its target never enters the treeHash", async () => {
    await gitCommit(tree);
    const outside = path.join(base, "outside.txt");
    const fifo = path.join(base, "pipe");
    await writeFile(outside, "one");
    const made = Bun.spawn(["mkfifo", fifo], { stdout: "ignore", stderr: "ignore" });
    expect(await made.exited).toBe(0);
    await symlink(outside, path.join(tree, "out-link"));
    await symlink(fifo, path.join(tree, "fifo-link"));
    const direct = Bun.spawn(["mkfifo", path.join(tree, "direct-fifo")], { stdout: "ignore", stderr: "ignore" });
    expect(await direct.exited).toBe(0);
    const first = (await worktreeProvenance(tree)).treeHash;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    await writeFile(outside, "two, and longer");
    expect((await worktreeProvenance(tree)).treeHash).toBe(first!);
  }, 30_000);

  test("a repository with no commit has no head and no treeHash", async () => {
    await git(tree, "init", "-q");
    expect(await worktreeProvenance(tree)).toEqual({});
  });
});

describe("treeHash", () => {
  beforeEach(async () => {
    await writeFile(path.join(tree, ".gitignore"), "ignored.txt\n");
    await gitCommit(tree);
  });

  const hashOf = async () => (await worktreeProvenance(tree)).treeHash;

  test("is identical for an unchanged worktree, also across two real passes with the default scratch directory", async () => {
    const first = await hashOf();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashOf()).toBe(first);
    const spec = parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]);
    const one = await runMutation({ worktree: tree, command: command(), mutants: spec });
    const two = await runMutation({ worktree: tree, command: command(), mutants: spec });
    expect(one.treeHash).toBe(first!);
    expect(two.treeHash).toBe(first!);
  });

  test("differs after a tracked file changes and after an untracked non-ignored file appears", async () => {
    const clean = await hashOf();
    await writeFile(path.join(tree, "calc.js"), `${CALC}// edit\n`);
    const edited = await hashOf();
    expect(edited).not.toBe(clean);
    await writeFile(path.join(tree, "new.txt"), "one");
    const untracked = await hashOf();
    expect(untracked).not.toBe(edited);
    await writeFile(path.join(tree, "new.txt"), "two");
    expect(await hashOf()).not.toBe(untracked);
  });

  test("ignores a gitignored file", async () => {
    const clean = await hashOf();
    await writeFile(path.join(tree, "ignored.txt"), "noise");
    expect(await hashOf()).toBe(clean);
  });
});

describe("treeHash inputs", () => {
  beforeEach(async () => {
    await gitCommit(tree);
  });

  const hashOf = async () => (await worktreeProvenance(tree)).treeHash;
  const spec = () => parseMutantSpec([{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" }]);

  test("a staged edit counts, with or without a later unstaged one", async () => {
    const clean = await hashOf();
    await writeFile(path.join(tree, "calc.js"), `${CALC}// edit\n`);
    await git(tree, "add", "calc.js");
    const staged = await hashOf();
    expect(staged).not.toBe(clean);
    await writeFile(path.join(tree, "calc.js"), `${CALC}// edit\n// more\n`);
    expect(await hashOf()).not.toBe(staged);
  });

  test("a change to a tracked binary file counts", async () => {
    await writeFile(path.join(tree, "bin.dat"), Buffer.from([0, 1, 2, 3]));
    await git(tree, "add", "bin.dat");
    await git(tree, "commit", "-q", "-m", "bin");
    await writeFile(path.join(tree, "bin.dat"), Buffer.from([0, 1, 2, 4]));
    const first = await hashOf();
    await writeFile(path.join(tree, "bin.dat"), Buffer.from([0, 1, 2, 5]));
    expect(await hashOf()).not.toBe(first);
  });

  test("the name of an untracked file counts, and so does where a link points", async () => {
    await writeFile(path.join(tree, "one.txt"), "same");
    const one = await hashOf();
    await rm(path.join(tree, "one.txt"));
    await writeFile(path.join(tree, "two.txt"), "same");
    const two = await hashOf();
    expect(two).not.toBe(one);
    await rm(path.join(tree, "two.txt"));
    await symlink("target-a", path.join(tree, "link"));
    const linkA = await hashOf();
    await rm(path.join(tree, "link"));
    await symlink("target-b", path.join(tree, "link"));
    expect(await hashOf()).not.toBe(linkA);
  });

  test("a review package under the reviews directory does not move the hash, also after a real pass wrote its evidence there", async () => {
    const clean = await hashOf();
    const pkg = path.join(tree, REVIEW_PACKAGES_DIR, "r1");
    const first = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() });
    await writeMutationEvidence(pkg, first);
    expect(await hashOf()).toBe(clean);
    const second = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: spec() });
    await writeMutationEvidence(pkg, second);
    expect([first.treeHash, second.treeHash]).toEqual([clean, clean]);
    await git(tree, "add", "-f", REVIEW_PACKAGES_DIR);
    await git(tree, "commit", "-q", "-m", "package");
    const committed = await hashOf();
    await writeFile(path.join(pkg, "report.md"), "new file");
    expect(await hashOf()).toBe(committed);
    await writeFile(path.join(pkg, "research-evidence", "mutation-1.md"), "a tracked file of the package, edited");
    expect(await hashOf()).toBe(committed);
  }, 60_000);
});

describe("provenance limits", () => {
  beforeEach(async () => {
    await gitCommit(tree);
  });

  const files = async (count: number, content = "x") => {
    for (let i = 0; i < count; i += 1) await writeFile(path.join(tree, `u${i}.txt`), content);
  };

  test("the default cap lets a tree with a few untracked files through", async () => {
    await files(5);
    expect((await worktreeProvenance(tree)).treeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(DEFAULT_PROVENANCE_LIMITS.maxUntrackedFiles).toBeGreaterThanOrEqual(1000);
  });

  test("more untracked files than the cap leave the treeHash out and keep the head", async () => {
    await files(3);
    const over = await worktreeProvenance(tree, { maxUntrackedFiles: 2 });
    expect(over.head).toMatch(/^[0-9a-f]{40}$/);
    expect("treeHash" in over).toBe(false);
    expect((await worktreeProvenance(tree, { maxUntrackedFiles: 3 })).treeHash).toBeDefined();
  });

  test("a file over the size cap counts by size only, one at the cap by content", async () => {
    await writeFile(path.join(tree, "big.txt"), "123456");
    const first = (await worktreeProvenance(tree, { maxHashedFileBytes: 5 })).treeHash;
    await writeFile(path.join(tree, "big.txt"), "abcdef");
    expect((await worktreeProvenance(tree, { maxHashedFileBytes: 5 })).treeHash).toBe(first!);
    expect((await worktreeProvenance(tree)).treeHash).not.toBe((await worktreeProvenance(tree, { maxHashedFileBytes: 5 })).treeHash);
    await writeFile(path.join(tree, "big.txt"), "abcde");
    expect((await worktreeProvenance(tree, { maxHashedFileBytes: 5 })).treeHash).not.toBe(first!);
  });

  test("a tracked diff over the git output cap, a total over the byte budget and an exhausted deadline each leave the treeHash out", async () => {
    await writeFile(path.join(tree, "calc.js"), `${CALC}${"// line\n".repeat(50)}`);
    // Under the 400-byte diff, over git's other answers: one of them is the tree's absolute path, which can pass 100 bytes.
    const diffOver = await worktreeProvenance(tree, { maxGitOutputBytes: 300 });
    expect(diffOver.head).toBeDefined();
    expect("treeHash" in diffOver).toBe(false);
    await git(tree, "checkout", "--", "calc.js");
    await files(2, "0123456789");
    const bytesOver = await worktreeProvenance(tree, { maxTotalBytes: 20 });
    expect(bytesOver.head).toBeDefined();
    expect("treeHash" in bytesOver).toBe(false);
    expect((await worktreeProvenance(tree, { maxTotalBytes: 1000 })).treeHash).toBeDefined();
    const late = await worktreeProvenance(tree, { maxMs: -1 });
    expect(late.head).toBeDefined();
    expect("treeHash" in late).toBe(false);
  });
});

describe("legacy record", () => {
  test("is still read by doneMutantIds, unjudgedMutants and pendingMutants, and rendered with no bail, cost or provenance line", async () => {
    const pkg = path.join(base, "pkg");
    await mkdir(path.join(pkg, EVIDENCE_DIR), { recursive: true });
    const specs = [
      { id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" },
      { id: "B", file: "calc.js", anchor: "n > 0", replacement: "n >= 0" },
    ];
    await writeFile(path.join(pkg, EVIDENCE_DIR, MUTANTS_SPEC), JSON.stringify({ mutants: specs }));
    const legacy: MutationRecord = {
      schemaVersion: 1,
      worktree: "/w",
      command: "bun test f.test.ts",
      baseline: { exitCode: 0, ms: 7 },
      mutants: [{ id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b", status: "killed", exitCode: 1, ms: 5 }],
      totals: { killed: 1, survived: 0, invalid: 0, timeout: 0 },
    };
    await writeFile(path.join(pkg, EVIDENCE_DIR, "mutation-1.json"), JSON.stringify(legacy));
    expect([...(await doneMutantIds(pkg))]).toEqual(["A"]);
    expect((await unjudgedMutants(pkg, parseMutantSpec(specs))).map((m) => m.id)).toEqual(["B"]);
    expect((await pendingMutants(pkg)).map((m) => m.id)).toEqual(["B"]);

    const text = renderMutationTable(legacy);
    expect(text).not.toMatch(/Bail|Cost|started|treeHash|head |undefined/);
    expect(text).not.toContain("\n\n\n");
    expect(text.split("\n").slice(0, 5)).toEqual([
      "# Mutation pass",
      "",
      "Command: `bun test f.test.ts` (baseline exit 0, 7 ms). Run in a scratch copy; the worktree was not written.",
      "",
      "Killed 1, survived 0, timeout 0, invalid 0.",
    ]);
  });
});

describe("evidence", () => {
  test("the table and the record land in research-evidence, and run mutants stop being pending", async () => {
    const pkg = path.join(base, "pkg");
    await mkdir(path.join(pkg, EVIDENCE_DIR), { recursive: true });
    const specs = [
      { id: "A", file: "calc.js", anchor: "a + b", replacement: "a - b" },
      { id: "B", file: "calc.js", anchor: "n > 0", replacement: "n >= 0" },
      { id: "C", file: "calc.js", anchor: 'n > 0 ? "pos"', replacement: 'n > 0 ? "neg"' },
    ];
    await writeFile(path.join(pkg, EVIDENCE_DIR, MUTANTS_SPEC), JSON.stringify({ mutants: specs }));
    expect((await pendingMutants(pkg)).map((m) => m.id)).toEqual(["A", "B", "C"]);

    const record = await runMutation({ worktree: tree, command: command(), scratchRoot: scratch, mutants: parseMutantSpec(specs.slice(0, 2)) });
    const written = await writeMutationEvidence(pkg, record);
    expect(path.basename(written.json)).toBe("mutation-1.json");
    expect(await readFile(written.md, "utf8")).toContain("| B | calc.js:2 |");
    expect(renderMutationTable(record)).toContain("survived 1");
    expect((await pendingMutants(pkg)).map((m) => m.id)).toEqual(["C"]);
    expect(path.basename((await writeMutationEvidence(pkg, record)).json)).toBe("mutation-2.json");
  });
});
