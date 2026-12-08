// The checkouts a review round leaves inside its package.
//
// A round reads and tests the reviewed head in a scratch checkout, and orchestrators put it inside the review package
// (`<package>/head-worktree`). With its installed dependencies one such checkout is gigabytes, and nothing removed it:
// three closed rounds of one project held ten gigabytes between them. A closed round has no further use for the
// checkout (its report, findings and evidence are files of the package), so closing the round removes it, through the
// shared worktree mechanism, which also frees what keryx recorded for the checkout.

import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { runGit } from "../worktree/git";
import { removeWorktree } from "../worktree/remove";

export interface RemovedCheckouts {
  /** Checkouts removed, as paths relative to the package. */
  removed: string[];
  /** Checkouts that could not be removed, each with the reason. */
  failed: Array<{ path: string; reason: string }>;
}

async function canonical(target: string): Promise<string> {
  return realpath(target).catch(() => path.resolve(target));
}

/**
 * Remove every linked worktree of the project that lies inside `packageDir`. Uncommitted and untracked files in such a
 * checkout are discarded with it: it is a scratch copy of a commit, and what a round keeps it writes to the package.
 * Never throws and never touches the main checkout or a worktree outside the package.
 */
export async function removePackageCheckouts(projectRoot: string, packageDir: string): Promise<RemovedCheckouts> {
  const result: RemovedCheckouts = { removed: [], failed: [] };
  const listed = await runGit(projectRoot, ["worktree", "list", "--porcelain"]).catch(() => undefined);
  if (listed === undefined || listed.code !== 0) return result;
  const root = await canonical(packageDir);
  const paths = listed.stdout.split("\n").filter(line => line.startsWith("worktree ")).map(line => line.slice("worktree ".length));
  // The first entry is the main checkout.
  for (const candidate of paths.slice(1)) {
    const relative = path.relative(root, await canonical(candidate));
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    try {
      await removeWorktree({ cwd: projectRoot, name: candidate, force: true });
      result.removed.push(relative);
    } catch (error) {
      result.failed.push({ path: relative, reason: error instanceof Error ? error.message.split("\n")[0]! : String(error) });
    }
  }
  return result;
}

/** A scratch checkout a review round left behind, found by {@link findLeftoverCheckouts}. */
export type LeftoverCheckout =
  /** A linked worktree of the project inside one of its review packages; `closed` says whether that round is closed. */
  | { kind: "package"; path: string; package: string; closed: boolean }
  /** A copy of such a checkout inside a Desktop attempt: a plain directory, never a registered worktree. */
  | { kind: "attempt"; path: string; attempt: string };

async function packageClosed(packageDir: string): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(path.join(packageDir, "manifest.json"), "utf8")) as { status?: unknown }).status === "closed";
  } catch {
    // No manifest, or one that does not parse: the round is not known to be closed.
    return false;
  }
}

/**
 * The checkouts earlier rounds left on this machine. Closing a round removes its own (above) and an attempt no longer
 * copies one; this finds what was left before either held, and what a round that was never closed still keeps:
 * - linked worktrees of the project inside `<project>/.metaproject/reviews/<package>/`;
 * - directories holding a `.git` entry at the top of `<attempts>/<id>/package/`, when `attemptsRoot` is given.
 * Reads only; never throws.
 */
export async function findLeftoverCheckouts(projectRoot: string, attemptsRoot?: string): Promise<LeftoverCheckout[]> {
  const found: LeftoverCheckout[] = [];
  const reviews = await canonical(path.join(projectRoot, ".metaproject", "reviews"));
  const listed = await runGit(projectRoot, ["worktree", "list", "--porcelain"]).catch(() => undefined);
  if (listed !== undefined && listed.code === 0) {
    const paths = listed.stdout.split("\n").filter(line => line.startsWith("worktree ")).map(line => line.slice("worktree ".length));
    for (const candidate of paths.slice(1)) {
      const real = await canonical(candidate);
      const relative = path.relative(reviews, real);
      if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) continue;
      const [name, ...inside] = relative.split(path.sep);
      // The package directory itself is never a checkout to remove; only what lies inside it.
      if (name === undefined || inside.length === 0) continue;
      found.push({ kind: "package", path: real, package: name, closed: await packageClosed(path.join(reviews, name)) });
    }
  }
  if (attemptsRoot !== undefined) {
    const attempts = await readdir(attemptsRoot).catch(() => [] as string[]);
    for (const attempt of attempts.sort()) {
      const pkg = path.join(attemptsRoot, attempt, "package");
      for (const entry of (await readdir(pkg).catch(() => [] as string[])).sort()) {
        const candidate = path.join(pkg, entry);
        const stats = await lstat(candidate).catch(() => undefined);
        if (stats === undefined || !stats.isDirectory()) continue;
        if (await lstat(path.join(candidate, ".git")).then(() => true, () => false)) found.push({ kind: "attempt", path: candidate, attempt });
      }
    }
  }
  return found;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * How long ago anything last changed at the top of a review package: the newest modification time of the package
 * directory and of its direct entries. A round that is working adds or rewrites files there (the manifest, findings,
 * raw output). Undefined when the package cannot be read, which never counts as idle.
 */
async function packageIdleMs(packageDir: string, now: number): Promise<number | undefined> {
  const names = await readdir(packageDir).catch(() => undefined);
  if (names === undefined) return undefined;
  let newest = 0;
  for (const target of [packageDir, ...names.map(name => path.join(packageDir, name))]) {
    const stats = await lstat(target).catch(() => undefined);
    if (stats !== undefined) newest = Math.max(newest, stats.mtimeMs);
  }
  return newest === 0 ? undefined : now - newest;
}

/**
 * Remove the checkouts {@link findLeftoverCheckouts} found. A package checkout goes through the shared worktree
 * mechanism, so git forgets it too; an attempt copy is a plain directory and is deleted, only when it really lies
 * inside `attemptsRoot`. A checkout of a round that is not closed is left unless `includeOpen`: that round may still
 * be reading it. `openIdleDays` removes such a checkout too once nothing in its package changed for that many days:
 * a round nobody closed and nobody touches is abandoned, and it is the one kind closing a round never cleans.
 * Once `signal` is aborted no further checkout is started; those not reached are in none of the three lists.
 * Never throws.
 */
export async function removeLeftoverCheckouts(
  projectRoot: string, checkouts: readonly LeftoverCheckout[],
  options: { attemptsRoot?: string | undefined; includeOpen?: boolean; openIdleDays?: number | undefined; now?: () => Date; signal?: AbortSignal | undefined } = {},
): Promise<{ removed: LeftoverCheckout[]; kept: LeftoverCheckout[]; failed: Array<{ checkout: LeftoverCheckout; reason: string }> }> {
  const result = { removed: [] as LeftoverCheckout[], kept: [] as LeftoverCheckout[], failed: [] as Array<{ checkout: LeftoverCheckout; reason: string }> };
  const attempts = options.attemptsRoot === undefined ? undefined : await canonical(options.attemptsRoot);
  const reviews = await canonical(path.join(projectRoot, ".metaproject", "reviews"));
  const abandoned = async (name: string): Promise<boolean> => {
    if (options.openIdleDays === undefined) return false;
    const idle = await packageIdleMs(path.join(reviews, name), (options.now?.() ?? new Date()).getTime());
    return idle !== undefined && idle >= options.openIdleDays * DAY_MS;
  };
  for (const checkout of checkouts) {
    if (options.signal?.aborted === true) break;
    try {
      if (checkout.kind === "package") {
        if (!checkout.closed && options.includeOpen !== true && !(await abandoned(checkout.package))) { result.kept.push(checkout); continue; }
        await removeWorktree({ cwd: projectRoot, name: checkout.path, force: true });
      } else {
        const relative = attempts === undefined ? ".." : path.relative(attempts, await canonical(checkout.path));
        const [, holder, ...rest] = relative.split(path.sep);
        if (relative.startsWith("..") || path.isAbsolute(relative) || holder !== "package" || rest.length !== 1) throw new Error("not a directory of an attempt's package");
        await rm(checkout.path, { recursive: true, force: true });
      }
      result.removed.push(checkout);
    } catch (error) {
      result.failed.push({ checkout, reason: error instanceof Error ? error.message.split("\n")[0]! : String(error) });
    }
  }
  return result;
}
