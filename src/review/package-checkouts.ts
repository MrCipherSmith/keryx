// The checkouts a review round leaves inside its package.
//
// A round reads and tests the reviewed head in a scratch checkout, and orchestrators put it inside the review package
// (`<package>/head-worktree`). With its installed dependencies one such checkout is gigabytes, and nothing removed it:
// three closed rounds of one project held ten gigabytes between them. A closed round has no further use for the
// checkout (its report, findings and evidence are files of the package), so closing the round removes it, through the
// shared worktree mechanism, which also frees what keryx recorded for the checkout.

import { realpath } from "node:fs/promises";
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
