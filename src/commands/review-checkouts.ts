// `keryx review checkouts`: the scratch checkouts review rounds left on this machine, and their removal.
//
// Closing a round removes its own checkout and a Desktop attempt no longer copies one. This command is for what was
// left before either held, and for a round that was never closed: it lists them, and with `--remove` deletes them.
// It lists by default because a checkout with its installed dependencies is gigabytes and its removal is not undone.

import path from "node:path";
import { resolveProjectRoot } from "../lib/contained-path";
import { deskRunRoot } from "../review/desk-run-store";
import { findLeftoverCheckouts, removeLeftoverCheckouts, type LeftoverCheckout } from "../review/package-checkouts";

export const CHECKOUTS_FLAGS = ["--remove", "--include-open", "--json", "--help", "-h"] as const;

export const CHECKOUTS_HELP = `keryx review checkouts [--remove] [--include-open] [--json]

Lists the scratch checkouts review rounds left behind:
  - linked worktrees of this project inside its review packages (.metaproject/reviews/<package>/…);
  - copies of such checkouts inside Keryx Desktop's attempt store, for every project.

  --remove         Delete them. A package checkout goes through \`keryx worktree remove\`, so git forgets it too.
                   The round's report, findings and evidence are files of the package and are not touched.
  --include-open   With --remove: also the checkouts of rounds that are not closed. Such a round may still be
                   reading its checkout; without this flag it is listed and kept.
  --json           Print the result as JSON.

Uncommitted and untracked files in a removed checkout are discarded with it. Removal is not undone.`;

/** Seams for tests: where the project and the attempt store are. */
export interface ReviewCheckoutsDeps {
  cwd?: string;
  attemptsRoot?: string;
  log?: (line: string) => void;
}

function describe(checkout: LeftoverCheckout, projectRoot: string): string {
  return checkout.kind === "package"
    ? `${path.relative(projectRoot, checkout.path)} (${checkout.closed ? "closed round" : "round not closed"})`
    : `attempt ${checkout.attempt}: ${path.basename(checkout.path)}`;
}

/** Runs the command; returns the process exit code. */
export async function runReviewCheckouts(args: readonly string[], deps: ReviewCheckoutsDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  if (args.includes("--help") || args.includes("-h")) {
    log(CHECKOUTS_HELP);
    return 0;
  }
  const projectRoot = resolveProjectRoot(deps.cwd ?? process.cwd());
  const attemptsRoot = deps.attemptsRoot ?? path.join(deskRunRoot(), "attempts");
  const remove = args.includes("--remove");
  const includeOpen = args.includes("--include-open");
  if (includeOpen && !remove) throw new Error("--include-open only applies with --remove.");
  const found = await findLeftoverCheckouts(projectRoot, attemptsRoot);
  if (!remove) {
    if (args.includes("--json")) log(JSON.stringify({ found }, null, 2));
    else if (found.length === 0) log("review checkouts: none left");
    else {
      log(`review checkouts: ${found.length} left`);
      for (const checkout of found) log(`  ${describe(checkout, projectRoot)}`);
      log("Remove them with `keryx review checkouts --remove` (add --include-open for rounds that are not closed).");
    }
    return 0;
  }
  const result = await removeLeftoverCheckouts(projectRoot, found, { attemptsRoot, includeOpen });
  if (args.includes("--json")) log(JSON.stringify(result, null, 2));
  else {
    log(`review checkouts: removed ${result.removed.length}, kept ${result.kept.length}, failed ${result.failed.length}`);
    for (const checkout of result.removed) log(`  removed ${describe(checkout, projectRoot)}`);
    for (const checkout of result.kept) log(`  kept    ${describe(checkout, projectRoot)}: pass --include-open to remove it`);
    for (const failed of result.failed) log(`  failed  ${describe(failed.checkout, projectRoot)}: ${failed.reason}`);
  }
  return result.failed.length > 0 ? 1 : 0;
}
