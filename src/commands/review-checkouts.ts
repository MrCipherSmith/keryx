// `keryx review checkouts`: the scratch checkouts review rounds left on this machine, and their removal.
//
// Closing a round removes its own checkout and a Desktop attempt no longer copies one. This command is for what was
// left before either held, and for a round that was never closed: it lists them, and with `--remove` deletes them.
// It lists by default because a checkout with its installed dependencies is gigabytes and its removal is not undone.
// `--schedule daily` hands the same removal to a running `keryx serve`, once per UTC day.

import { hostname } from "node:os";
import path from "node:path";
import { resolveProjectRoot } from "../lib/contained-path";
import { printLine, printText } from "../lib/terminal-print";
import { deskRunRoot } from "../review/desk-run-store";
import { findLeftoverCheckouts, removeLeftoverCheckouts, type LeftoverCheckout } from "../review/package-checkouts";
import { readReviewCheckoutsEntry, readReviewCheckoutsLast, readReviewCheckoutsUnfinished, scheduleReviewCheckouts, unscheduleReviewCheckouts } from "../scheduler/review-checkouts-job";

export const CHECKOUTS_FLAGS = ["--remove", "--include-open", "--include-remnants", "--idle-days", "--schedule", "--unschedule", "--json", "--help", "-h"] as const;

export const CHECKOUTS_HELP = `keryx review checkouts [--remove] [--include-open] [--include-remnants] [--idle-days <n>] [--json]
keryx review checkouts --schedule daily [--idle-days <n>] | --unschedule

Lists the scratch checkouts review rounds left behind:
  - linked worktrees of this project inside its review packages (.metaproject/reviews/<package>/…);
  - copies of such checkouts inside Keryx Desktop's attempt store, for every project.

  --remove         Delete them. A package checkout goes through \`keryx worktree remove\`, so git forgets it too.
                   The round's report, findings and evidence are files of the package and are not touched.
  --include-open   With --remove: also the checkouts of rounds that are not closed. Such a round may still be
                   reading its checkout; without this flag it is listed and kept.
  --include-remnants
                   With --remove: also directories that only look like what is left of a checkout. Git does not
                   list them and no removal recorded them; they are recognised by holding part of this project's
                   tree, which is what a removal cut off under an earlier version leaves. Check the listing first.
                   The daily removal never deletes them.
  --idle-days <n>  With --remove or --schedule: also the checkout of a round that is not closed, once nothing in
                   its package changed for <n> days. Such a round is abandoned; closing a round never reaches it.
  --json           Print the result as JSON.
  --schedule daily Remove them once per UTC day for this project, with no further question: what --remove deletes,
                   plus what --idle-days allows. A running \`keryx serve\` does it; nothing runs while serve is
                   stopped. The entry is a file on this machine (.metaproject/data/review-checkouts/) that git
                   does not track.
  --unschedule     Stop the daily removal.

Uncommitted and untracked files in a removed checkout are discarded with it. Removal is not undone.`;

/** Seams for tests: where the project and the attempt store are. */
export interface ReviewCheckoutsDeps {
  cwd?: string;
  attemptsRoot?: string;
  log?: (line: string) => void;
}

/** The value of `--name <value>` or `--name=<value>`; the last one wins. */
function flagValue(args: readonly string[], name: string): string | undefined {
  let value: string | undefined;
  args.forEach((arg, index) => {
    if (arg === name) value = args[index + 1] ?? "";
    else if (arg.startsWith(`${name}=`)) value = arg.slice(name.length + 1);
  });
  return value;
}

function idleDaysOf(args: readonly string[]): number | undefined {
  const raw = flagValue(args, "--idle-days");
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d{0,3}$/.test(raw)) throw new Error(`--idle-days needs a whole number of days from 1 (got ${JSON.stringify(raw.slice(0, 40))}).`);
  return Number(raw);
}

function describe(checkout: LeftoverCheckout, projectRoot: string): string {
  if (checkout.remnant === true) {
    const where = checkout.kind === "package" ? path.relative(projectRoot, checkout.path) : `attempt ${checkout.attempt}: ${path.basename(checkout.path)}`;
    return `${where} (looks like what is left of a checkout; git does not list it)`;
  }
  const cut = checkout.interrupted === true ? "; its removal was cut off" : "";
  return checkout.kind === "package"
    ? `${path.relative(projectRoot, checkout.path)} (${checkout.closed ? "closed round" : "round not closed"}${cut})`
    : `attempt ${checkout.attempt}: ${path.basename(checkout.path)}${cut === "" ? "" : " (removal was cut off)"}`;
}

/** Runs the command; returns the process exit code. */
export async function runReviewCheckouts(args: readonly string[], deps: ReviewCheckoutsDeps = {}): Promise<number> {
  const log = deps.log ?? printLine;
  const logJson = (value: unknown): void => {
    if (deps.log === undefined) console.log(JSON.stringify(value, null, 2));
    else deps.log(JSON.stringify(value, null, 2));
  };
  if (args.includes("--help") || args.includes("-h")) {
    (deps.log ?? printText)(CHECKOUTS_HELP);
    return 0;
  }
  const projectRoot = resolveProjectRoot(deps.cwd ?? process.cwd());
  const attemptsRoot = deps.attemptsRoot ?? path.join(deskRunRoot(), "attempts");
  const remove = args.includes("--remove");
  const includeOpen = args.includes("--include-open");
  const schedule = flagValue(args, "--schedule");
  const unschedule = args.includes("--unschedule");
  const idleDays = idleDaysOf(args);
  const includeRemnants = args.includes("--include-remnants");
  if (includeOpen && !remove) throw new Error("--include-open only applies with --remove.");
  if (includeRemnants && !remove) throw new Error("--include-remnants only applies with --remove.");
  if (schedule !== undefined || unschedule) {
    if (remove || (schedule !== undefined && unschedule)) throw new Error("--schedule, --unschedule and --remove cannot be used together.");
    if (unschedule) {
      if (idleDays !== undefined) throw new Error("--idle-days only applies with --remove or --schedule.");
      const { removed } = await unscheduleReviewCheckouts(projectRoot);
      log(removed ? "review checkouts: daily removal stopped" : "review checkouts: no daily removal was scheduled");
      return 0;
    }
    if (schedule !== "daily") throw new Error(`--schedule takes "daily" only (got ${JSON.stringify((schedule ?? "").slice(0, 40))}).`);
    const { created } = await scheduleReviewCheckouts(projectRoot, { idleDays });
    log(`review checkouts: daily removal ${created ? "scheduled" : "updated"}`);
    log(idleDays === undefined
      ? "  Removes closed rounds' checkouts and attempt copies; a round that is not closed is kept."
      : `  Removes closed rounds' checkouts, attempt copies, and the checkout of a round untouched for ${idleDays} day${idleDays === 1 ? "" : "s"}.`);
    log("  keryx serve runs it once per UTC day, with no further question; stop it with: keryx review checkouts --unschedule");
    return 0;
  }
  if (idleDays !== undefined && !remove) throw new Error("--idle-days only applies with --remove or --schedule.");
  const found = await findLeftoverCheckouts(projectRoot, attemptsRoot);
  if (!remove) {
    const entry = await readReviewCheckoutsEntry(projectRoot);
    const last = entry === undefined ? undefined : await readReviewCheckoutsLast(projectRoot);
    if (args.includes("--json")) {
      const unfinished = entry === undefined ? undefined : await readReviewCheckoutsUnfinished(projectRoot);
      logJson({ found, ...(entry !== undefined ? { schedule: { ...entry, ...(last !== undefined ? { last } : {}), ...(unfinished !== undefined ? { unfinished } : {}) } } : {}) });
    }
    else if (found.length === 0) log("review checkouts: none left");
    else {
      log(`review checkouts: ${found.length} left`);
      for (const checkout of found) log(`  ${describe(checkout, projectRoot)}`);
      log(`Remove them with \`keryx review checkouts --remove\` (add --include-open for rounds that are not closed${found.some(checkout => checkout.remnant === true) ? ", --include-remnants for what only looks like a checkout" : ""}).`);
    }
    if (entry !== undefined && !args.includes("--json")) {
      const limit = entry.idleDays === undefined ? "" : `, rounds untouched for ${entry.idleDays} day${entry.idleDays === 1 ? "" : "s"} included`;
      const unfinished = await readReviewCheckoutsUnfinished(projectRoot);
      if (unfinished !== undefined) {
        const started = `Today's pass started${unfinished.claimedAt === undefined ? "" : ` at ${unfinished.claimedAt}`}`;
        const next = unfinished.retried
          ? "It was already run again once today; what is left waits for tomorrow's pass or `keryx review checkouts --remove`."
          : unfinished.host === hostname()
            ? "A serve started after that runs it again, once."
            : `It was started ${unfinished.host === undefined ? "by a version that did not record its machine" : `on another machine (${unfinished.host})`}, so a serve here cannot tell and does not run it again; what is left waits for tomorrow's pass or \`keryx review checkouts --remove\`.`;
        log(`${started} and has no result: it is still running, or the keryx serve that ran it died. ${next}`);
      }
      const ran = last === undefined ? "no pass yet" : `last pass ${last.day}: ${last.ok ? `removed ${last.removed ?? 0}` : `failed (${last.reason ?? "unknown error"})`}`;
      log(`Daily removal is scheduled${limit}; ${ran}. It runs while keryx serve is running.`);
    }
    return 0;
  }
  const result = await removeLeftoverCheckouts(projectRoot, found, { attemptsRoot, includeOpen, includeRemnants, openIdleDays: idleDays });
  if (args.includes("--json")) logJson(result);
  else {
    log(`review checkouts: removed ${result.removed.length}, kept ${result.kept.length}, failed ${result.failed.length}`);
    for (const checkout of result.removed) log(`  removed ${describe(checkout, projectRoot)}`);
    for (const checkout of result.kept) log(`  kept    ${describe(checkout, projectRoot)}: pass ${checkout.remnant === true ? "--include-remnants" : "--include-open"} to remove it`);
    for (const failed of result.failed) log(`  failed  ${describe(failed.checkout, projectRoot)}: ${failed.reason}`);
  }
  return result.failed.length > 0 ? 1 : 0;
}
