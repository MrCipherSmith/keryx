// The project goes into the lab as a git bundle of its current commit, so nothing uncommitted and no ignored file gets in.
// The work comes back the same way. What comes back was written by an agent: it is checked in an empty repository first,
// and only one branch of it is moved to the project.

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Docker, NO_PROXY_ENV, type Exec, type ExecResult, exec, hardening, labNames, labels, lastLines, LAB_UID } from "./docker";
import { LabError } from "./errors";

const MAX_BUNDLE = 4 * 1024 * 1024 * 1024;
const LIMIT_MS = 15 * 60_000;
const USER = `${LAB_UID}:${LAB_UID}`;

export interface ProjectHead {
  readonly root: string;
  readonly head: string;
  readonly uncommitted: number;
  readonly submodules: boolean;
  /** `.metaproject` is part of the commit, so it gets into the copy. */
  readonly metaproject: boolean;
}

export class Git {
  constructor(private readonly run: Exec = exec) {}
  raw(args: readonly string[], timeoutMs = LIMIT_MS): Promise<ExecResult> { return this.run("git", args, { timeoutMs }); }
  async ok(args: readonly string[], what: string): Promise<string> {
    const result = await this.raw(args);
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
  return { root, head: head.stdout.trim(), uncommitted: status.split("\0").filter((entry) => entry !== "").length, submodules: modules.code === 0, metaproject: metaproject.code === 0 };
}

const IMPORT = `set -eu
cat > /work/.import
git init -q -b "$1" /work/project
cd /work/project
git config user.name "keryx lab"
git config user.email "lab@localhost"
git fetch -q --no-tags /work/.import HEAD
git reset -q --hard FETCH_HEAD
rm -f /work/.import .git/FETCH_HEAD
# keryx makes this folder by itself; unless the project keeps it in git, it is not work to bring back.
git cat-file -e HEAD:.metaproject 2>/dev/null || echo /.metaproject/ >> .git/info/exclude
`;

/** Put the current commit into a new work volume, on the branch `lab/<name>`, without an `origin`. */
export async function importProject(docker: Docker, git: Git, image: string, name: string, project: ProjectHead): Promise<void> {
  const scratch = mkdtempSync(path.join(tmpdir(), "keryx-lab-"));
  try {
    const bundle = path.join(scratch, "project.bundle");
    await git.ok(["-C", project.root, "bundle", "create", "--quiet", bundle, "HEAD"], "git could not pack the project");
    await docker.ok([
      "run", "--rm", "-i", "--network", "none", ...hardening({ user: USER, memoryBytes: 2 * 1024 ** 3 }), ...NO_PROXY_ENV, ...labels(name, "import"),
      "-v", `${labNames(name).work}:/work`, image, "sh", "-c", IMPORT, "sh", `lab/${name}`,
    ], { stdinFile: bundle, timeoutMs: LIMIT_MS }, "Copying the project into the lab");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface WorkState {
  readonly head: string;
  readonly uncommitted: number;
}

function inWork(name: string, image: string, command: readonly string[]): string[] {
  return [
    "run", "--rm", "--network", "none", ...hardening({ user: USER, memoryBytes: 2 * 1024 ** 3 }), ...NO_PROXY_ENV, ...labels(name, "export"),
    "-v", `${labNames(name).work}:/work`, "-w", "/work/project", image, ...command,
  ];
}

/** What the copy holds now. The answer comes from files an agent could change, so its form is checked. */
export async function readWork(docker: Docker, image: string, name: string): Promise<WorkState> {
  const out = await docker.ok(inWork(name, image, ["sh", "-c", "git rev-parse --verify 'HEAD^{commit}' && git status --porcelain | wc -l"]), { timeoutMs: LIMIT_MS }, "Reading the copy in the lab");
  const [head = "", count = ""] = out.trim().split("\n").map((line) => line.trim());
  if (!/^[0-9a-f]{40,64}$/.test(head) || !/^\d+$/.test(count)) throw new LabError("The copy in the lab does not answer as a git repository.", 1);
  return { head, uncommitted: Number(count) };
}

/** Nothing of the operator's git settings, and nothing that could run or phone out, while untrusted objects are read. */
const QUARANTINE = ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.fsmonitor=false"];

export interface Checked {
  readonly head: string;
  /** An empty repository that holds only the checked branch. */
  readonly repo: string;
  dispose(): void;
}

/** Take the work out of the lab into a temporary empty repository and check every object there. */
export async function takeWork(docker: Docker, git: Git, image: string, name: string): Promise<Checked> {
  const scratch = mkdtempSync(path.join(tmpdir(), "keryx-lab-"));
  const dispose = (): void => rmSync(scratch, { recursive: true, force: true });
  try {
    const bundle = path.join(scratch, "work.bundle");
    const repo = path.join(scratch, "check.git");
    const made = await docker.raw(inWork(name, image, ["git", "bundle", "create", "--quiet", "-", "HEAD"]), { stdoutFile: bundle, maxFileBytes: MAX_BUNDLE, timeoutMs: LIMIT_MS });
    if (made.code !== 0 || statSync(bundle).size === 0) throw new LabError(`The lab did not hand over its work: ${lastLines(made.stderr)}`, 1);
    await git.ok(["init", "--quiet", "--bare", "--template=", repo], "git init");
    const at = ["--git-dir", repo, ...QUARANTINE];
    await git.ok([...at, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", bundle, "HEAD:refs/heads/work"], "git cannot read the work of the lab");
    await git.ok([...at, "fsck", "--strict", "--no-dangling", "--no-progress"], "The work of the lab did not pass git fsck, so nothing was taken");
    const head = (await git.ok([...at, "rev-parse", "--verify", "refs/heads/work^{commit}"], "git")).trim();
    return { head, repo, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Move the checked branch to the project. The working folder and the current branch stay as they are. */
export async function landWork(git: Git, root: string, checked: Checked, branch: string, overwrite: boolean): Promise<void> {
  await git.ok([
    "-C", root, ...QUARANTINE, "-c", "fetch.fsckObjects=true", "-c", "fetch.recurseSubmodules=false", "-c", "fetch.writeCommitGraph=false",
    "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", checked.repo,
    `${overwrite ? "+" : ""}refs/heads/work:refs/heads/${branch}`,
  ], `git did not take the branch ${branch}`);
}

/** Files that a tool on the computer may run or obey by itself after a checkout. */
const RUNS_BY_ITSELF: readonly RegExp[] = [
  /(^|\/)(package\.json|\.envrc|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|bunfig\.toml|\.gitattributes|\.gitmodules|\.pre-commit-config\.ya?ml|lefthook\.ya?ml|mise\.toml|\.mise\.toml|\.tool-versions|[Mm]akefile|GNUmakefile|[Jj]ustfile|build\.rs|setup\.py|conftest\.py|CMakeLists\.txt|build\.gradle(\.kts)?|\.mcp\.json|CLAUDE(\.local)?\.md|AGENTS\.md)$/,
  /(^|\/)(\.husky|\.githooks|\.git-hooks|hooks|\.vscode|\.idea|\.cargo|\.devcontainer|\.claude|\.cursor|\.codex|\.metaproject|\.keryx|\.github\/workflows)\//,
  /\.(sh|bash|zsh|ps1|bat|cmd)$/,
  /(^|\/)[^/]+\.config\.[cm]?[jt]s$/,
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
  // An agent may have rewritten the history; without the base commit everything counts as changed.
  const known = await git.raw([...at, "cat-file", "-e", `${base}^{commit}`]);
  const from = known.code === 0 ? base : (await git.ok([...at, "hash-object", "-t", "tree", "-w", "--stdin"], "git")).trim();
  return summarizeDiff(await git.ok([...at, "diff-tree", "-r", "-z", "--no-renames", "--raw", from, checked.head], "git diff-tree"));
}
