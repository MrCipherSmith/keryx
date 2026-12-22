// The Metaproject of a linked worktree. A worktree works by the project's Metaproject exactly as the main checkout does:
// its index, routing, rules, skills, wiki and memory are read from the worktree's own `.metaproject`.
//
// A project that tracks `.metaproject` in git gives every worktree its own copy at checkout. A project that ignores it
// (a `.gitignore` line) gives a worktree nothing: `git worktree add` creates a checkout with no Metaproject, and an
// agent started there cannot read its instructions, rules or reviewer definitions. `bindMetaproject` closes that gap:
// it gives such a worktree a copy of the main checkout's Metaproject and records where it came from.
//
// A copy, not a link: every file tool confines reads to the real path of its project (src/lib/contained-path.ts), so a
// symlink to the main checkout would be refused by the same check that keeps a tool inside its project.

import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { keryxDirIn } from "./checkout";
import { resolveWorktreeContext } from "./context";
import { runGit } from "./git";

export const METAPROJECT_DIR = ".metaproject";
const INDEX = path.join(METAPROJECT_DIR, "index.md");

/**
 * Top-level entries of a Metaproject that are a checkout's own working state, never instructions: review packages (with
 * the checkouts and dependencies a round keeps inside them), derived data and indexes, runtime and job state, reports.
 * A worktree builds its own; copying them would move gigabytes and hand it another checkout's state.
 */
export const NOT_BOUND: ReadonlySet<string> = new Set(["reviews", "data", "runtime", "reports", "jobs", "workspaces", "health"]);

/**
 * How a worktree has its Metaproject:
 * - `own`: the project tracks `.metaproject`, so the checkout carries its own;
 * - `copied`: the project does not track it, and the main checkout's was copied in (`source` is that checkout);
 * - `none`: the project has no Metaproject installed, so there is nothing to work by.
 */
export type MetaprojectBinding =
  | { state: "own" }
  | { state: "copied"; source: string; entries: string[] }
  | { state: "none" };

/** What `<worktree-git-dir>/keryx/metaproject.json` holds: the binding and when it was made. */
export interface MetaprojectRecord {
  version: 1;
  at: string;
  state: MetaprojectBinding["state"];
  /** The main checkout the copy was taken from; absent unless `copied`. */
  source?: string;
}

export function metaprojectRecordPath(gitDir: string): string {
  return path.join(keryxDirIn(gitDir), "metaproject.json");
}

/** The recorded binding of the worktree whose git directory is `gitDir`; `undefined` when never bound or unreadable. */
export async function readMetaprojectRecord(gitDir: string): Promise<MetaprojectRecord | undefined> {
  try {
    const raw = JSON.parse(await readFile(metaprojectRecordPath(gitDir), "utf8")) as Partial<MetaprojectRecord>;
    if (raw.version !== 1 || typeof raw.at !== "string" || (raw.state !== "own" && raw.state !== "copied" && raw.state !== "none")) return undefined;
    return { version: 1, at: raw.at, state: raw.state, ...(typeof raw.source === "string" && { source: raw.source }) };
  } catch {
    return undefined;
  }
}

async function writeRecord(gitDir: string, record: MetaprojectRecord): Promise<void> {
  await mkdir(keryxDirIn(gitDir), { recursive: true });
  const temp = `${metaprojectRecordPath(gitDir)}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  await rename(temp, metaprojectRecordPath(gitDir));
}

/** True when `root` has a Metaproject installed: its routing index exists. */
export function hasMetaproject(root: string): boolean {
  return existsSync(path.join(root, INDEX));
}

/** True when the checkout at `root` tracks its Metaproject index in git. */
async function tracksMetaproject(root: string): Promise<boolean> {
  // No fsmonitor: the checkout may be one a caller made with the operator's hooks and monitors switched off.
  const listed = await runGit(root, ["-c", "core.fsmonitor=false", "ls-files", "--error-unmatch", "--", ".metaproject/index.md"]);
  return listed.code === 0;
}

export interface BindOptions {
  mainRoot: string;
  worktreeRoot: string;
  /** The worktree's own git directory, where the binding is recorded. */
  gitDir: string;
  now?: () => Date;
  /**
   * Further top-level entries a copy leaves out, for a caller whose worktree must not see part of today's
   * Metaproject (a learning probe leaves out `memory`). A worktree that tracks its own is not touched by it.
   */
  exclude?: readonly string[];
}

/**
 * Give the linked worktree its Metaproject and record how. Idempotent: a worktree that tracks its own is left alone; a
 * copied one is refreshed from the main checkout (files the worktree added are kept, files of the same path are
 * replaced), so a rule or skill updated in the main checkout reaches the worktree on the next `prepare`.
 */
export async function bindMetaproject(opts: BindOptions): Promise<MetaprojectBinding> {
  const at = (opts.now?.() ?? new Date()).toISOString();
  const record = (binding: MetaprojectBinding): Promise<void> => writeRecord(opts.gitDir, {
    version: 1, at, state: binding.state, ...(binding.state === "copied" && { source: binding.source }),
  });
  if (await tracksMetaproject(opts.worktreeRoot)) {
    const own: MetaprojectBinding = { state: "own" };
    await record(own);
    return own;
  }
  if (!hasMetaproject(opts.mainRoot)) {
    const none: MetaprojectBinding = { state: "none" };
    await record(none);
    return none;
  }
  const from = path.join(opts.mainRoot, METAPROJECT_DIR);
  const to = path.join(opts.worktreeRoot, METAPROJECT_DIR);
  await mkdir(to, { recursive: true });
  const entries = (await readdir(from)).filter((name) => !NOT_BOUND.has(name) && opts.exclude?.includes(name) !== true).sort();
  for (const name of entries) {
    // Links are copied as links and never followed: a link out of the main checkout is not widened into a copy of its target.
    await cp(path.join(from, name), path.join(to, name), { recursive: true, force: true, dereference: false, verbatimSymlinks: true });
  }
  const copied: MetaprojectBinding = { state: "copied", source: opts.mainRoot, entries };
  await record(copied);
  return copied;
}

/**
 * The checkout `cwd` is in when it is another checkout than `projectRoot` (a linked worktree, wherever it sits, a
 * directory inside the project included) and has no Metaproject although the project has one; `undefined` otherwise.
 * An agent sent to work there would have no index, rules or skills to work by: the caller refuses and names the fix.
 * Read from the file system alone (the nearest ancestor holding a `.git` entry is the checkout's root), so it costs no
 * git call on the path every dispatch takes.
 */
export function checkoutWithoutMetaproject(projectRoot: string, cwd: string): string | undefined {
  if (!hasMetaproject(projectRoot)) return undefined;
  const project = path.resolve(projectRoot);
  let current = path.resolve(cwd);
  for (;;) {
    if (current === project) return undefined;
    if (existsSync(path.join(current, ".git"))) return hasMetaproject(current) ? undefined : current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** What a caller says when it refuses to send an agent into a checkout that has no Metaproject. */
export function unboundCheckoutRefusal(checkout: string): string {
  return `the checkout ${checkout} has no Metaproject (.metaproject/index.md), and this project works by one. ` +
    "Run `keryx worktree prepare --only metaproject` inside it, or make the worktree with " +
    "`keryx worktree create <name> --detach --base <commit>` (a plain `git worktree add` leaves a checkout without it)";
}

/**
 * Bind the linked worktree at `worktreeRoot`, resolving its main checkout and git directory from git. For a caller that
 * adds a worktree of its own shape (throwaway isolation for a child agent, a detached checkout under the OS temp
 * directory) and still owes the agent it sends there the project's Metaproject: the `git worktree add` may differ, the
 * binding does not. The main checkout is reported, never copied onto itself.
 */
export async function bindWorktreeMetaproject(worktreeRoot: string, opts: { now?: () => Date; exclude?: readonly string[] } = {}): Promise<MetaprojectBinding> {
  const context = await resolveWorktreeContext(worktreeRoot);
  if (context.isMain) return hasMetaproject(context.root) ? { state: "own" } : { state: "none" };
  return bindMetaproject({
    mainRoot: context.mainRoot, worktreeRoot: context.root, gitDir: context.gitDir,
    ...(opts.now !== undefined && { now: opts.now }), ...(opts.exclude !== undefined && { exclude: opts.exclude }),
  });
}
