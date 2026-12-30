// The git half of a working schedule (`./trigger-work.ts`) and of publishing its results
// (`./schedule-proposals.ts`): a checkout to work in, the commit, and one guarded push.
//
// The checkout is a linked worktree of the operator's own repository, so its git dir is read-only inside
// the sandbox and the finished commit is already in the repository on a local branch. Git run here is
// outside the sandbox over files an agent wrote, so no hook runs and the git dir is named explicitly.

import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { withoutGitDiscoveryOverrides } from "../lib/git-env";
import { revisionOperand } from "../lib/git-revision";
import { commitEdits, repairPathAllowed } from "../review/pr-repair-git";
import type { WorkItem } from "../trigger/work-items";
import { createWorktree } from "../worktree/create";
import { METAPROJECT_DIR } from "../worktree/metaproject";
import { removeWorktree } from "./trigger-dispatch";

const execFileAsync = promisify(execFile);
const FULL_SHA = /^[0-9a-f]{40}$/;

export interface WorkGitOptions {
  /** The `gh` used as git's credential helper for github.com. */
  readonly gh: string;
  readonly env: Record<string, string | undefined>;
  /** Test seam. Default: the repository on github.com over HTTPS. */
  readonly remoteUrl?: (repo: string) => string;
}

export function workRemoteUrl(repo: string, options: WorkGitOptions): string {
  return options.remoteUrl?.(repo) ?? `https://github.com/${repo}.git`;
}

export async function workGit(cwd: string, args: readonly string[], options: WorkGitOptions): Promise<string> {
  const helper = `!'${options.gh.replaceAll("'", "'\\''")}' auth git-credential`;
  const { stdout } = await execFileAsync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false",
    "-c", "credential.https://github.com.helper=", "-c", `credential.https://github.com.helper=${helper}`,
    ...args,
  ], {
    cwd, timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...withoutGitDiscoveryOverrides(options.env), GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GH_PROMPT_DISABLED: "1" } as unknown as NodeJS.ProcessEnv,
  });
  return stdout;
}

export interface WorkCheckout {
  readonly dir: string;
  readonly home: string;
  readonly branch: string;
  /** Files with a merge conflict; empty when there was none, or when the merge went through by itself. */
  readonly conflicts: readonly string[];
  readonly merging: boolean;
  commit(message: string): Promise<{ readonly sha: string; readonly files: readonly string[] } | undefined>;
  /** Remove the checkout; the branch stays only when it holds a result. */
  dispose(keepBranch: boolean): Promise<void>;
}

/** Fetch the item's commit and check it out on a new local branch. */
export async function openWorkCheckout(input: {
  readonly projectRoot: string;
  readonly repo: string;
  readonly item: Exclude<WorkItem, { kind: "review" }>;
  readonly branch: string;
  readonly dir: string;
  readonly author: { readonly login: string; readonly id: number | undefined };
  readonly options: WorkGitOptions;
}): Promise<WorkCheckout> {
  const { projectRoot, item, branch, options } = input;
  const inProject = (...args: string[]) => workGit(projectRoot, args, options);
  const start = item.kind === "pr-fix" ? item.head : item.base;
  const merging = item.kind === "pr-fix" && item.conflict;
  const refs = `refs/keryx/work/${path.basename(input.dir)}`;
  const baseRef = `+refs/heads/${item.baseBranch}:${refs}/base`;
  const dir = path.join(realpathSync(path.dirname(input.dir)), path.basename(input.dir));
  const home = `${dir}-home`;
  let created = false;
  const dispose = async (keepBranch: boolean): Promise<void> => {
    if (created) await removeWorktree(projectRoot, dir);
    await rm(home, { recursive: true, force: true }).catch(() => {});
    if (created && !keepBranch) await inProject("branch", "-D", "--", branch).catch(() => "");
  };
  try {
    await inProject("check-ref-format", `refs/heads/${item.baseBranch}`);
    await inProject("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", workRemoteUrl(input.repo, options),
      ...(item.kind === "pr-fix" ? [`+refs/pull/${item.number}/head:${refs}/head`, ...(merging ? [baseRef] : [])] : [baseRef]));
    if ((await inProject("rev-parse", "--verify", ...revisionOperand(`${refs}/${item.kind === "pr-fix" ? "head" : "base"}`))).trim() !== start) {
      throw new Error("the branch moved on GitHub while the checkout was being prepared");
    }
    // `metaproject` only: installing dependencies would run the checked-out package scripts outside the sandbox.
    await createWorktree({ cwd: projectRoot, name: path.basename(dir), branch, path: dir, base: start, only: ["metaproject"], noHooks: true });
    created = true;
    await mkdir(home, { recursive: true });
    const modules = path.join(projectRoot, "node_modules");
    if (existsSync(modules) && !existsSync(path.join(dir, "node_modules"))) await symlink(modules, path.join(dir, "node_modules"), "dir").catch(() => {});

    const gitDir = (await workGit(dir, ["rev-parse", "--absolute-git-dir"], options)).trim();
    const email = `${input.author.id !== undefined ? `${input.author.id}+` : ""}${input.author.login}@users.noreply.github.com`;
    const inCheckout = (args: string[]) => workGit(dir, [
      `--git-dir=${gitDir}`, `--work-tree=${dir}`, "-c", `user.name=${input.author.login}`, "-c", `user.email=${email}`, "-c", "commit.gpgsign=false", ...args,
    ], options);

    let conflicts: string[] = [];
    if (merging) {
      const base = (await inProject("rev-parse", "--verify", ...revisionOperand(`${refs}/base`))).trim();
      if (!FULL_SHA.test(base)) throw new Error("the base branch could not be read");
      try {
        await inCheckout(["merge", "--quiet", "--no-commit", "--no-ff", ...revisionOperand(base)]);
      } catch (error) {
        conflicts = (await inCheckout(["diff", "--name-only", "--diff-filter=U", "-z"])).split("\0").filter(Boolean);
        if (conflicts.length === 0) throw error;
        const held = conflicts.filter((file) => !repairPathAllowed(file));
        if (held.length > 0) throw new Error(`the conflict is in ${held.slice(0, 3).join(", ")}, which only you may change`, { cause: error });
      }
    }
    return {
      dir, home, branch, conflicts, merging, dispose,
      commit: async (message) => {
        const sha = await commitEdits(inCheckout, dir, message, conflicts, {
          // What this checkout was given, not what the agent did.
          ignore: (file) => file === "node_modules" || file.startsWith("node_modules/") || file === METAPROJECT_DIR || file.startsWith(`${METAPROJECT_DIR}/`),
          checkWhitespace: false,
        });
        if (sha === null) return undefined;
        const files = (await inCheckout(["diff", "--name-only", "-z", ...revisionOperand(start), sha])).split("\0").filter(Boolean);
        return { sha, files };
      },
    };
  } catch (error) {
    await dispose(false);
    throw error;
  } finally {
    for (const name of ["head", "base"]) await inProject("update-ref", "-d", `${refs}/${name}`).catch(() => "");
  }
}

/** Delete a result's local branch, unless somebody added to it: then it is theirs. */
export async function dropWorkBranch(projectRoot: string, change: { readonly branch: string; readonly commit: string }, options: WorkGitOptions): Promise<void> {
  await workGit(projectRoot, ["update-ref", "-d", `refs/heads/${change.branch}`, change.commit], options).catch(() => "");
}

/** The commit a remote branch points at, or undefined when there is no such branch. */
export async function remoteTip(projectRoot: string, repo: string, branch: string, options: WorkGitOptions): Promise<string | undefined> {
  const out = await workGit(projectRoot, ["ls-remote", "--", workRemoteUrl(repo, options), `refs/heads/${branch}`], options);
  const line = out.split("\n").find((row) => row.endsWith(`\trefs/heads/${branch}`));
  return line?.slice(0, 40);
}

/**
 * Push one commit to one branch. `expected` is what the branch must hold now (undefined: it must not exist),
 * which GitHub checks in the same step, and the commit must be a descendant of it: nothing is ever overwritten.
 */
export async function pushWork(input: {
  readonly projectRoot: string; readonly repo: string; readonly commit: string; readonly base: string;
  readonly target: string; readonly expected: string | undefined; readonly options: WorkGitOptions;
}): Promise<void> {
  const { projectRoot, commit, base, target, expected, options } = input;
  if (!FULL_SHA.test(commit) || !FULL_SHA.test(base) || (expected !== undefined && expected !== base)) throw new Error("the stored commit is not valid");
  await workGit(projectRoot, ["check-ref-format", `refs/heads/${target}`], options);
  await workGit(projectRoot, ["merge-base", "--is-ancestor", ...revisionOperand(base), commit], options);
  await workGit(projectRoot, ["push", "--quiet", "--no-follow-tags", `--force-with-lease=refs/heads/${target}:${expected ?? ""}`, "--",
    workRemoteUrl(input.repo, options), `${commit}:refs/heads/${target}`], options);
}
