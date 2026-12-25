// keryx's own git work for managed children (keryx-external-child-channel
// specification §2.5, §2.7): the worktree per child, through the one shared
// mechanism of `src/worktree/` (D-12), and the turn commit keryx makes after
// every turn that changed files (D-17).
//
// The turn commit is keryx's own git call in the child's worktree. It is not a
// tool call of the parent or of the child and does not pass the gate. It runs
// its own `git` rather than `src/worktree/git.ts`'s `runGit`, which refuses
// `add` and `commit` by design: that module must never touch an owner's index,
// while this one exists to commit to a branch keryx made for the child.
//
// This file contains no `git worktree add` (AC16): a worktree is created by
// `createWorktree` and removed by `removeWorktree`, never with `force`.

import { existsSync } from "node:fs";
import path from "node:path";
import { withoutGitDiscoveryOverrides } from "../lib/git-env";
import { revisionOperand } from "../lib/git-revision";
import { HunkBodyTracker } from "../lib/hunk-body";
import type { TurnCommit } from "../harness/external/child/envelope";
import { rm } from "node:fs/promises";
import { createWorktree, removeWorktree, type PrepareStep } from "../commands/worktree-mechanism";

export interface GitRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** One git call. Injected in tests that need to see or refuse a call; real git otherwise. */
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<GitRun>;

export const runChildGit: GitRunner = async (cwd, args) => {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: withoutGitDiscoveryOverrides({ ...process.env }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
};

/**
 * Secret findings in a text, each described without the secret's value. The
 * channel uses the security service (`src/security/service.ts`); a test passes
 * its own.
 */
export type SecretScanner = (cwd: string, text: string) => Promise<readonly string[]>;

export const scanForSecrets: SecretScanner = async (cwd, text) => {
  if (text.trim().length === 0) return [];
  const { scanContent } = await import("../security/service");
  const { decision } = await scanContent(cwd, { content: text, source: "untrusted-external", target: "external" });
  return decision.findings
    .filter((finding) => finding.category === "secret")
    .map((finding) => `${finding.policyId} (${finding.severity})${finding.location?.line !== undefined ? ` at added line ${finding.location.line}` : ""}`);
};

/** What a worktree looked like when a turn started: every path git reports as changed, with its content hash. */
export type WorktreeSnapshot = ReadonlyMap<string, string>;

export interface TurnCommitMessage {
  readonly subject: string;
  readonly body: readonly string[];
}

/** Everything the channel asks of git. */
export interface ChildGitPort {
  /** The top of the git checkout `cwd` is in, or undefined outside one. */
  checkoutRoot(cwd: string): Promise<string | undefined>;
  /** The commit `cwd` has checked out. */
  headCommit(cwd: string): Promise<string | undefined>;
  /** Whether `cwd` has changes git does not ignore. */
  isDirty(cwd: string): Promise<boolean>;
  snapshot(cwd: string): Promise<WorktreeSnapshot>;
  /** Paths whose content differs from `before`, sorted. */
  changedSince(cwd: string, before: WorktreeSnapshot): Promise<string[]>;
  /**
   * The child's own uncommitted changes (D-26): every path git reports as changed whose content is not what
   * the worktree's `prepare` steps left there (`prepared`, the snapshot taken right after creation). Sorted.
   */
  ownChanges(cwd: string, prepared: WorktreeSnapshot): Promise<string[]>;
  /** The turn commit: stage exactly `paths`, check for secrets, commit (§2.7, D-26). */
  commitTurn(cwd: string, message: TurnCommitMessage, paths: readonly string[]): Promise<TurnCommit>;
  /**
   * Delete the untracked files the `prepare` steps left in the worktree that still hold what they held then
   * (D-26), so that a removal that never forces is not refused for keryx's own output. Anything else stays.
   */
  discardPrepared(cwd: string, prepared: WorktreeSnapshot): Promise<void>;
  /** Commits of HEAD that `base` does not have. */
  aheadOf(cwd: string, base: string): Promise<number>;
}

export function createChildGitPort(options: { readonly git?: GitRunner; readonly scan?: SecretScanner } = {}): ChildGitPort {
  const git = options.git ?? runChildGit;
  const scan = options.scan ?? scanForSecrets;

  const dirtyPaths = async (cwd: string): Promise<string[]> => {
    const status = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    if (status.code !== 0) return [];
    const parts = status.stdout.split("\0").filter((part) => part.length > 0);
    const out: string[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const entry = parts[i]!;
      const code = entry.slice(0, 2);
      out.push(entry.slice(3));
      // A rename or copy is followed by its source path.
      if (code.includes("R") || code.includes("C")) {
        i += 1;
        if (parts[i] !== undefined) out.push(parts[i]!);
      }
    }
    return [...new Set(out)].sort();
  };

  const hashOf = async (cwd: string, rel: string): Promise<string> => {
    if (!existsSync(path.join(cwd, rel))) return "(deleted)";
    const hashed = await git(cwd, ["hash-object", "--", rel]);
    return hashed.code === 0 ? hashed.stdout.trim() : "(unreadable)";
  };

  const snapshot = async (cwd: string): Promise<WorktreeSnapshot> => {
    const map = new Map<string, string>();
    for (const rel of await dirtyPaths(cwd)) map.set(rel, await hashOf(cwd, rel));
    return map;
  };

  return {
    async checkoutRoot(cwd) {
      const top = await git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => undefined);
      return top === undefined || top.code !== 0 ? undefined : top.stdout.trim() || undefined;
    },
    async headCommit(cwd) {
      const head = await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
      return head.code === 0 ? head.stdout.trim() || undefined : undefined;
    },
    async isDirty(cwd) {
      return (await dirtyPaths(cwd)).length > 0;
    },
    snapshot,
    async changedSince(cwd, before) {
      const now = await snapshot(cwd);
      const changed = new Set<string>();
      for (const [rel, hash] of now) if (before.get(rel) !== hash) changed.add(rel);
      for (const rel of before.keys()) if (!now.has(rel)) changed.add(rel);
      return [...changed].sort();
    },
    async ownChanges(cwd, prepared) {
      const now = await snapshot(cwd);
      return [...now].filter(([rel, hash]) => prepared.get(rel) !== hash).map(([rel]) => rel).sort();
    },
    async commitTurn(cwd, message, paths) {
      if (paths.length === 0) return { status: "none" };
      // Only the child's own changes (D-26): `prepare` output in the worktree is never staged. Literal pathspecs, so a
      // file name holding glob characters names itself; chunked to keep the argv bounded.
      for (let i = 0; i < paths.length; i += 200) {
        const chunk = paths.slice(i, i + 200).map((rel) => `:(literal)${rel}`);
        const added = await git(cwd, ["add", "-A", "--", ...chunk]);
        if (added.code !== 0) {
          await git(cwd, ["reset", "-q"]);
          return { status: "refused", reason: `git add failed: ${firstLine(added.stderr || added.stdout)}` };
        }
      }
      const staged = await git(cwd, ["diff", "--cached", "--name-only", "-z"]);
      if (staged.code === 0 && staged.stdout.split("\0").every((name) => name.length === 0)) return { status: "none" };
      const diff = await git(cwd, ["diff", "--cached", "--no-color", "--no-ext-diff", "-U0"]);
      // Counted by hunk: an added `++ token` line is `+++ token` here, and must reach the secret check.
      const body = new HunkBodyTracker();
      const addedLines = diff.stdout
        .split("\n")
        .filter((line) => {
          if (body.consume(line)) return line.startsWith("+");
          body.open(line);
          return line.startsWith("+") && !line.startsWith("+++");
        })
        .map((line) => line.slice(1))
        .join("\n");
      let findings: readonly string[];
      try {
        findings = await scan(cwd, addedLines);
      } catch (cause) {
        // A secret check that could not run has not cleared the change.
        await git(cwd, ["reset", "-q"]);
        return { status: "refused", reason: `the secret check could not run: ${cause instanceof Error ? cause.message : String(cause)}` };
      }
      if (findings.length > 0) {
        await git(cwd, ["reset", "-q"]);
        return { status: "refused", reason: `the secret check found ${findings.length} secret(s) in the change: ${findings.join("; ")}` };
      }
      // The project's commit hooks do not run on a turn commit (D-29). A hook is a script in the worktree or one the
      // repository's config points at; the child can edit either, and keryx would then run the child's code outside
      // the gate. The checks a hook would make are the review's, after the parent merges (§2.6).
      const args = ["-c", "core.hooksPath=/dev/null", "commit", "-q", "--no-verify", "-m", message.subject];
      if (message.body.length > 0) args.push("-m", message.body.join("\n"));
      const committed = await git(cwd, args);
      if (committed.code !== 0) {
        await git(cwd, ["reset", "-q"]);
        return { status: "refused", reason: `git refused the commit: ${firstLine(committed.stderr || committed.stdout)}` };
      }
      const sha = await git(cwd, ["rev-parse", "HEAD"]);
      return { status: "made", sha: sha.stdout.trim() };
    },
    async discardPrepared(cwd, prepared) {
      if (prepared.size === 0) return;
      const status = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
      if (status.code !== 0) return;
      const untracked = new Set(
        status.stdout
          .split("\0")
          .filter((part) => part.startsWith("?? "))
          .map((part) => part.slice(3)),
      );
      for (const [rel, hash] of prepared) {
        if (!untracked.has(rel) || (await hashOf(cwd, rel)) !== hash) continue;
        await rm(path.join(cwd, rel), { force: true });
      }
    },
    async aheadOf(cwd, base) {
      const count = await git(cwd, ["rev-list", "--count", ...revisionOperand(`${base}..HEAD`)]);
      const n = Number.parseInt(count.stdout.trim(), 10);
      return count.code === 0 && Number.isFinite(n) ? n : 0;
    },
  };
}

function firstLine(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 300 ? `${line.slice(0, 300)}…` : line || "no message";
}

/** The subject cap of a turn commit (§2.7). */
export const TURN_COMMIT_SUBJECT_MAX = 72;

/**
 * The message of a turn commit (§2.7): the brief's title, the turn number and
 * the first line of the report's summary, cut to 72 characters; the body is
 * the report's `done` items. Without a valid report: the title, the turn and
 * how the turn ended. It names no agent, model or tool.
 */
export function turnCommitMessage(input: {
  readonly title: string;
  readonly turn: number;
  readonly summary?: string;
  readonly done?: readonly string[];
  readonly ended?: string;
}): TurnCommitMessage {
  const lead = input.summary?.split("\n")[0]?.trim() ?? input.ended ?? "turn ended";
  const subject = `${input.title.trim()} (turn ${input.turn}): ${lead}`.replace(/\s+/g, " ");
  const cut = subject.length > TURN_COMMIT_SUBJECT_MAX ? `${subject.slice(0, TURN_COMMIT_SUBJECT_MAX - 1)}…` : subject;
  const body = (input.done ?? []).map((item) => `- ${item.replace(/\s+/g, " ").trim()}`);
  return { subject: cut, body };
}

// ---------------------------------------------------------------------------
// The worktree per child (§2.5)
// ---------------------------------------------------------------------------

export interface ChildWorktreeCreate {
  /** The session's checkout. */
  readonly root: string;
  readonly name: string;
  readonly branch: string;
  /** The session's checked-out commit (§2.5 "Base"). */
  readonly base: string;
  readonly steps: readonly PrepareStep[];
}

export interface ChildWorktreeCreated {
  readonly path: string;
  readonly branch: string;
  /** One line per failed prepare step; the child starts anyway (§2.5). */
  readonly prepareErrors: readonly string[];
}

export interface ChildWorktreePort {
  /** Throws when the worktree could not be created: the start is refused with `worktree-failed`. */
  create(input: ChildWorktreeCreate): Promise<ChildWorktreeCreated>;
  /** Removes a worktree and its branch without `force`; a refusal keeps it and says why. */
  remove(input: { readonly root: string; readonly name: string }): Promise<{ readonly removed: boolean; readonly reason?: string }>;
}

export const sharedWorktreePort: ChildWorktreePort = {
  async create(input) {
    const created = await createWorktree({ cwd: input.root, name: input.name, branch: input.branch, base: input.base, only: input.steps });
    return { path: created.path, branch: created.branch, prepareErrors: created.prepare.errors };
  },
  async remove(input) {
    try {
      // Never `force` (§2.5, AC15): `removeWorktree` then refuses a dirty
      // worktree or one holding unpromoted memory entries, and deletes the
      // branch with `git branch -d`, which keeps an unmerged one.
      const removed = await removeWorktree({ cwd: input.root, name: input.name });
      return removed.branchKept === undefined ? { removed: true } : { removed: true, reason: `branch kept: ${removed.branchKept}` };
    } catch (cause) {
      return { removed: false, reason: cause instanceof Error ? cause.message : String(cause) };
    }
  },
};

/**
 * The worktree mechanism's steps for a child (D-24): the configured ones plus
 * the start's own. `indexes:<name>` is the `indexes` step; which indexes it
 * builds is the mechanism's own config (`prepare.rebuildIndexes`, `memory` by
 * default). `deps` runs only when one of the two lists names it (AC42).
 *
 * `metaproject` is not a choice of either list: it always runs, and first. A child is an agent sent into the
 * worktree, and a worktree of a project that does not track its Metaproject has none until that step copies it
 * in. A configuration that names only `env` used to leave such a child without its index, rules and skills.
 */
export function childPrepareSteps(configured: readonly string[], requested: readonly string[] = []): PrepareStep[] {
  const out: PrepareStep[] = ["metaproject"];
  for (const raw of [...configured, ...requested]) {
    const step = (raw.startsWith("indexes:") ? "indexes" : raw) as PrepareStep;
    if (["env", "deps", "ports", "indexes"].includes(step) && !out.includes(step)) out.push(step);
  }
  return out;
}
