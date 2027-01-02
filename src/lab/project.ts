// The project goes into the lab as a git bundle of its current commit, so nothing uncommitted and no ignored file gets in.
// The work comes back the same way. What comes back was written by an agent: it is checked in a temporary repository first,
// and only one branch of it is moved to the project.

import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Docker, NO_PROXY_ENV, type Exec, type ExecOptions, type ExecResult, exec, hardening, labNames, labels, lastLines, LAB_UID } from "./docker";
import { LabError } from "./errors";

const MAX_PACK = 4 * 1024 * 1024 * 1024;
const LIMIT_MS = 15 * 60_000;
const USER = `${LAB_UID}:${LAB_UID}`;

export interface ProjectHead {
  readonly root: string;
  readonly head: string;
  readonly uncommitted: number;
  /** `sha1` or `sha256`. */
  readonly format: string;
  readonly submodules: boolean;
  /** `.metaproject` is part of the commit, so it gets into the copy. */
  readonly metaproject: boolean;
}

export class Git {
  constructor(private readonly run: Exec = exec) {}
  raw(args: readonly string[], options: ExecOptions = {}): Promise<ExecResult> { return this.run("git", args, { timeoutMs: LIMIT_MS, ...options }); }
  async ok(args: readonly string[], what: string, options: ExecOptions = {}): Promise<string> {
    const result = await this.raw(args, options);
    if (result.code !== 0) throw new LabError(`${what}: ${lastLines(result.stderr)}`, 1);
    return result.stdout;
  }
}

export async function readProject(git: Git, dir: string): Promise<ProjectHead> {
  const top = await git.raw(["-C", dir, "rev-parse", "--show-toplevel"]);
  if (top.code !== 0) throw new LabError(`${dir} is not a git repository. The lab works on a copy made with git.`);
  const root = top.stdout.replace(/\n$/, "");
  const head = await git.raw(["-C", root, "rev-parse", "--verify", "HEAD^{commit}"]);
  if (head.code !== 0) throw new LabError("The project has no commit yet. Commit it first: the lab copies the last commit.");
  const shallow = await git.ok(["-C", root, "rev-parse", "--is-shallow-repository"], "git");
  if (shallow.trim() === "true") throw new LabError("The project is a shallow clone, and git cannot copy it whole. Run `git fetch --unshallow` first.");
  const status = await git.ok(["-C", root, "status", "--porcelain", "-z"], "git status");
  const modules = await git.raw(["-C", root, "cat-file", "-e", "HEAD:.gitmodules"]);
  const metaproject = await git.raw(["-C", root, "cat-file", "-e", "HEAD:.metaproject"]);
  const format = (await git.ok(["-C", root, "rev-parse", "--show-object-format"], "git")).trim();
  return { root, format, head: head.stdout.trim(), uncommitted: status.split("\0").filter((entry) => entry !== "").length, submodules: modules.code === 0, metaproject: metaproject.code === 0 };
}

// The copy gets its final name last, so an interrupted import is never taken for a whole one.
const IMPORT = `set -eu
rm -rf /work/.import /work/.new
cat > /work/.import
git init -q --object-format="$2" -b "$1" /work/.new
cd /work/.new
git config user.name "keryx lab"
git config user.email "lab@localhost"
git fetch -q --no-tags /work/.import HEAD
git reset -q --hard FETCH_HEAD
rm -f /work/.import .git/FETCH_HEAD
# keryx makes this folder by itself; unless the project keeps it in git, it is not work to bring back.
git cat-file -e HEAD:.metaproject 2>/dev/null || echo /.metaproject/ >> .git/info/exclude
mv /work/.new /work/project
`;

/** A temporary folder that is removed even when the command is interrupted. */
function scratchDir(): { readonly dir: string; dispose(): void } {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-lab-"));
  const dispose = (): void => { process.off("exit", dispose); rmSync(dir, { recursive: true, force: true }); };
  process.on("exit", dispose);
  return { dir, dispose };
}

/** Put the current commit into a new work volume, on the branch `lab/<name>`, without an `origin`. */
export async function importProject(docker: Docker, git: Git, image: string, name: string, project: ProjectHead): Promise<void> {
  const scratch = scratchDir();
  try {
    const bundle = path.join(scratch.dir, "project.bundle");
    await git.ok(["-C", project.root, "bundle", "create", "--quiet", bundle, "HEAD"], "git could not pack the project");
    await docker.onceOk([
      "-i", "--network", "none", ...hardening({ user: USER, memoryBytes: 2 * 1024 ** 3 }), ...NO_PROXY_ENV, ...labels(name, "import"),
      "-v", `${labNames(name).work}:/work`, image, "sh", "-c", IMPORT, "sh", `lab/${name}`, project.format,
    ], { stdinFile: bundle, timeoutMs: LIMIT_MS }, "Copying the project into the lab");
  } finally {
    scratch.dispose();
  }
}

export interface WorkState {
  readonly head: string;
  readonly uncommitted: number;
  /** Commits on other branches and in the stash, which `lab changes` does not take. */
  readonly elsewhere: number;
}

const READ_LIMIT_MS = 60_000;

/**
 * Run a command in the copy, without a network. Git obeys the settings an agent left there, and some of them name
 * programs to run: that stays inside this container, so its answers and its errors are untrusted.
 */
function inWork(name: string, image: string, command: readonly string[]): string[] {
  return [
    "--network", "none", ...hardening({ user: USER, memoryBytes: 2 * 1024 ** 3 }), ...NO_PROXY_ENV, ...labels(name, "export"),
    "-v", `${labNames(name).work}:/work`, "-w", "/work/project", image, ...command,
  ];
}

const READ = `set -e
g() { git -c core.fsmonitor=false -c core.hooksPath=/dev/null "$@"; }
g rev-parse --verify 'HEAD^{commit}'
g status --porcelain | wc -l
if [ -n "$2" ] && g cat-file -e "$2^{commit}" 2>/dev/null; then g rev-list --count --all --not HEAD "$1" "$2"; else g rev-list --count --all --not HEAD "$1"; fi
`;

/** What the copy holds now, as the copy itself says. Only the form of the answer is checked. */
export async function readWork(docker: Docker, image: string, name: string, base: string, taken?: string): Promise<WorkState> {
  const out = await docker.onceOk(inWork(name, image, ["sh", "-c", READ, "sh", base, taken ?? ""]), { timeoutMs: READ_LIMIT_MS }, "Reading the copy in the lab");
  const [head = "", dirty = "", elsewhere = ""] = out.trim().split("\n").map((line) => line.trim());
  if (!/^[0-9a-f]{40,64}$/.test(head) || !/^\d{1,9}$/.test(dirty) || !/^\d{1,9}$/.test(elsewhere)) throw new LabError("The copy in the lab does not answer as a git repository.", 1);
  return { head, uncommitted: Number(dirty), elsewhere: Number(elsewhere) };
}

/** Nothing of the operator's git settings, and nothing that could run or phone out, while untrusted objects are read. */
const QUARANTINE = ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.fsmonitor=false"];

export interface Checked {
  readonly head: string;
  /** A repository that holds only the checked branch and borrows the older objects from the project. */
  readonly repo: string;
  dispose(): void;
}

/**
 * Take the commits after `base` out of the lab, as a bare pack, and check every object of it in a temporary repository.
 * That repository borrows the objects of the project, so the history that was there before is neither sent nor judged.
 */
export async function takeWork(docker: Docker, git: Git, image: string, name: string, from: { readonly root: string; readonly base: string; readonly head: string }): Promise<Checked> {
  const scratch = scratchDir();
  try {
    const pack = path.join(scratch.dir, "work.pack");
    const repo = path.join(scratch.dir, "check.git");
    const made = await docker.once(["-i", ...inWork(name, image, ["git", "-c", "core.hooksPath=/dev/null", "pack-objects", "--quiet", "--revs", "--thin", "--stdout"])], {
      stdin: `${from.head}\n^${from.base}\n`, stdoutFile: pack, maxFileBytes: MAX_PACK, timeoutMs: LIMIT_MS,
    });
    if (made.code !== 0 || statSync(pack).size === 0) throw new LabError(`The lab did not hand over its work: ${lastLines(made.stderr)}`, 1);
    const format = (await git.ok(["-C", from.root, "rev-parse", "--show-object-format"], "git")).trim();
    const objects = (await git.ok(["-C", from.root, "rev-parse", "--path-format=absolute", "--git-path", "objects"], "git")).replace(/\n$/, "");
    await git.ok(["init", "--quiet", "--bare", "--template=", `--object-format=${format}`, repo], "git init");
    writeFileSync(path.join(repo, "objects", "info", "alternates"), `${quoteAlternate(objects)}\n`);
    const at = ["--git-dir", repo, ...QUARANTINE];
    await git.ok([...at, "index-pack", "--stdin", "--fix-thin", "--strict", "--fsck-objects"], "The work of the lab did not pass the check of git, so nothing was taken", { stdinFile: pack });
    // Every object the branch needs is here or in the project.
    await git.ok([...at, "rev-list", "--quiet", "--objects", `${from.head}^{commit}`, "--not", from.base], "The work of the lab is not complete, so nothing was taken");
    await git.ok([...at, "update-ref", "refs/heads/work", from.head], "git");
    return { head: from.head, repo, dispose: scratch.dispose };
  } catch (error) {
    scratch.dispose();
    throw error;
  }
}

/** A path in `objects/info/alternates`: git reads a line that starts with a quote as a quoted one. */
function quoteAlternate(value: string): string {
  return /^["#]|[\n\\]/.test(value) ? `"${value.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n")}"` : value;
}

/** Move the checked branch to the project. The working folder and the current branch stay as they are. */
export async function landWork(git: Git, root: string, checked: Checked, branch: string, overwrite: boolean): Promise<void> {
  await git.ok([
    "-C", root, ...QUARANTINE, "-c", "fetch.fsckObjects=true", "-c", "fetch.recurseSubmodules=false", "-c", "fetch.writeCommitGraph=false",
    "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", checked.repo,
    `${overwrite ? "+" : ""}refs/heads/work:refs/heads/${branch}`,
  ], `git did not take the branch ${branch}`);
}

/** Files that a tool on the computer may run or obey by itself after a checkout. Any case: macOS does not tell them apart. */
const RUNS_BY_ITSELF: readonly RegExp[] = [
  /(^|\/)(package\.json|pnpm-workspace\.yaml|\.envrc|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.c?js|bunfig\.toml|deno\.jsonc?|\.gitattributes|\.gitmodules|\.pre-commit-config\.ya?ml|\.?lefthook(-local)?\.(ya?ml|toml|json)|\.?mise(\.[a-z.]+)?\.toml|\.tool-versions|(gnu)?makefile|\.?justfile|build\.rs|setup\.py|setup\.cfg|pyproject\.toml|conftest\.py|tox\.ini|noxfile\.py|cmakelists\.txt|(build|settings)\.gradle(\.kts)?|gradle\.properties|build\.sbt|pom\.xml|rakefile|gemfile|\.mcp\.json|\.editorconfig|flake\.nix|shell\.nix|(docker-)?compose(\.[a-z.]+)?\.ya?ml|dockerfile|(claude|claude\.local|agents|gemini)\.md)$/i,
  /(^|\/)(\.husky|\.githooks|\.git-hooks|hooks|\.vscode|\.idea|\.cargo|\.devcontainer|\.claude|\.cursor|\.codex|\.gemini|\.opencode|\.metaproject|\.keryx|\.github|\.mvn|gradle\/wrapper)\//i,
  /\.(sh|bash|zsh|fish|ps1|bat|cmd|mk|code-workspace)$/i,
  /(^|\/)([^/]+\.config|\.[^/]+rc)(\.[a-z]+)?$/i,
];

export interface ChangeSummary {
  readonly files: number;
  readonly runnable: string[];
}

/** `git diff-tree` of the checked repository: changed files, and those of them that may run by themselves. */
export function summarizeDiff(rawDiff: string): ChangeSummary {
  const parts = rawDiff.split("\0");
  const runnable: string[] = [];
  let files = 0;
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!.split(" ");
    const file = parts[i + 1]!;
    files += 1;
    if (meta[4]?.startsWith("D")) continue;
    if (meta[1] === "100755" || meta[1] === "120000" || meta[1] === "160000" || RUNS_BY_ITSELF.some((pattern) => pattern.test(file))) runnable.push(file);
  }
  return { files, runnable };
}

export async function summarizeWork(git: Git, checked: Checked, base: string): Promise<ChangeSummary> {
  const at = ["--git-dir", checked.repo, ...QUARANTINE];
  return summarizeDiff(await git.ok([...at, "diff-tree", "-r", "-z", "--no-renames", "--raw", base, checked.head], "The changes could not be listed"));
}
