import { runBounded } from "../harness/parallel/bounded-run";
import { printErrorLine, printErrorText, printLine, printText } from "../lib/terminal-print";
import { optionValue } from "../lib/args";
import { ENV_SESSION_MODEL, ENV_SESSION_PROVIDER, resolveCallerSession } from "../lib/caller-session";
import { guardReviewPaths } from "../lib/review-path-flags";
import { DispatchWaveRefused, dispatchWave, renderDispatchWave, reviewTierResolver, type DispatchWaveDeps } from "../review/dispatch-wave";
import type { PrLookup } from "../review/complete-head-gate";
import { mergedNotice } from "../review/merged-notice";
import { reviewNext, renderNext, type NextResult } from "../review/review-next";
import { idleLine, recordWaveEvents } from "../review/wave-events";
import { cliReviewerSpawner } from "./review-next-run";
import { resolvePackageDir, wantsHelp } from "./review-layers";

export const NEXT_FLAGS = ["--package", "--reviewers", "--apply", "--run", "--after-merge", "--json", "--help", "-h"] as const;

export function printNextHelp(): void {
  printText(`keryx review next — usage:

  keryx review next --package <review-dir> [--reviewers a,b] [--apply] [--run] [--after-merge] [--json]

Answers, for the WHOLE package at once, what is left to dispatch: every reviewer's next wave, so
the orchestrator runs this once after each batch instead of polling \`review retry-plan\` per
reviewer. It reads the slice manifest and its routing, raw/ (every reviewer's latest reply), the
late results the drivers name and the retry state, and decides each reviewer with the same logic
\`retry-plan\` uses. Output, per dispatch: reviewer, wave (and waves left), slice ids and their
absolute paths, the model recorded for the reviewer (drivers/<reviewer>-w<n>.json "model", or
its last reply's), where its reply goes (the driver's "result"), its scoped tier and modelClass recommendation, and the reason:
  missing    the reviewer has no result for these slices yet
  retry      its last result was unfinished (INCOMPLETE, BLOCKED, NEEDS_CONTEXT) and moved the scope, or
             asked questions to answer in the re-dispatch
  stalled    its last result covered nothing new: its open slices are re-cut at half the size
  escalated  a major-or-worse finding re-opened a light slice deep and the reviewer now owns it
It prints "done" when nothing is left (a reviewer that is Not run is listed, never a clean pass).
When the operator's plan covers what is dispatched (no confirmation is asked for, or one is
recorded for this plan) and there is something to dispatch, it adds a line after the first one:
the orchestrator goes on without asking. --json carries the same as "planAuthorized" (true, false,
or null when the plan could not be evaluated) and "continue".

When the pull request is merged or closed and reviewers are still to be dispatched, a "notice" line (and field
in --json) says so: ask the operator whether to finish the waves or close the round with what was reviewed.
--run then spawns nothing and exits 1 with that notice; add --after-merge to run the wave all the same.

Read-only by default: a reply already counted is remembered by hash, so asking again changes
nothing, and it appends an event to tool-calls/wave-events.jsonl (the only file it writes without
--apply; a gap longer than 10 min after the last reply or 15 min for the next one, with slices open
under an authorized plan, adds a warning and an idle event; routing.config.json "reviewWaves"
{idleAfterWaveMinutes, idleWaveReplyMinutes} changes the limits). --apply writes what was decided:
the re-cut slice files, an escalated manifest and the retry state. --reviewers limits the answer to
those reviewers (default: the package's required set, its fix-slice roles and every reviewer a
driver names).

--run dispatches the wave as well (implies --apply): keryx builds every reviewer's input from its
driver and the slice manifest, validates it against reviewer-input.schema.json, writes it to
<package>/inputs/, fills each driver's "model" from \`keryx review tier\`, runs every reviewer at
once (at most the review's maxParallel, default 10) as a read-only headless \`keryx shell\`, saves
each reply to the driver's "result", retries an empty reviewer once after a backoff and rate-limited
ones with half as many at once, at most two halvings (still no reply: Not run), then runs \`review next\` again. It prints each reviewer's
status (ok, empty, rate_limited, failed) and that answer; --json prints
{schemaVersion, package, maxParallel, results:[{reviewer, status, …}], notRun, next}. Exit 1 when a
reviewer failed or is Not run after its retries, or when the operator's plan does not cover the wave
(nothing is spawned then). Each saved reply ends with a KERYX_USAGE line, so \`review ledger build\` can
state the spend. A reviewer's session is temporary: not in the project's sessions, not on the agent bus.

--run needs the session model, the baseline \`review tier\` routes from. keryx shell and Desktop name it for
the commands they run; from a plain terminal set both, or nothing is spawned and the exit code is 1:
  ${ENV_SESSION_PROVIDER}=<provider id> ${ENV_SESSION_MODEL}=<model id> keryx review next --package <dir> --run
`);
}

export type RunNextDeps = {
  rejectUnknownFlags: (args: readonly string[], allowed: readonly string[], usage: string) => void;
  /** `--run`: runs one `keryx review <args>` and captures it (`review tier --json` for each reviewer's model). */
  runReviewStep?: (args: string[]) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /** Reads the pull request's state, for the notice that it is merged or closed. */
  prLookup?: PrLookup;
  /** Test seam: replaces the spawner, the model resolver, the wait or `next` of `--run`. */
  dispatch?: Partial<DispatchWaveDeps>;
};

export async function runNext(args: string[], deps: RunNextDeps): Promise<void> {
  if (wantsHelp(args)) {
    printNextHelp();
    return;
  }
  deps.rejectUnknownFlags(args, NEXT_FLAGS, "next");
  guardReviewPaths("next", args);
  const packageDir = resolvePackageDir(args, process.cwd(), "next");
  const { assertPackageWriteAuthorized } = await import("../review/package-write-auth");
  await assertPackageWriteAuthorized(packageDir, process.env, { cwd: process.cwd() });
  const listed = optionValue(args, "--reviewers");
  const reviewers = listed === undefined ? undefined : listed.split(",").map((item) => item.trim()).filter(Boolean);
  const json = args.includes("--json");
  if (args.includes("--run")) {
    await runWave({ packageDir, reviewers, json, afterMerge: args.includes("--after-merge"), deps });
    return;
  }
  const result = await withMergedNotice(await reviewNext({ packageDir, reviewers, apply: args.includes("--apply") }), deps);
  if (json) console.log(JSON.stringify(result, null, 2));
  else printText(renderNext(result));
  const recorded = await recordWaveEvents(result);
  for (const gap of recorded.idle) (json ? printErrorLine : printLine)(idleLine(gap));
}

async function withMergedNotice(result: NextResult, deps: RunNextDeps): Promise<NextResult> {
  if (deps.prLookup === undefined || result.dispatches.length === 0) return result;
  const notice = await mergedNotice(result.package, deps.prLookup);
  return notice === undefined ? result : { ...result, continue: false, notice };
}

/** Why no reviewer's model could be resolved: `review tier` routes from the caller's session model, and none is named. */
function sessionModelMissing(): string | undefined {
  const session = resolveCallerSession();
  return session.providerId !== "" && session.modelId !== "" ? undefined
    : `the session model is not known, and every reviewer's model is routed from it: set ${ENV_SESSION_PROVIDER} and ${ENV_SESSION_MODEL}, or run this inside keryx shell`;
}

async function runWave(input: { packageDir: string; reviewers: string[] | undefined; json: boolean; afterMerge: boolean; deps: RunNextDeps }): Promise<void> {
  const { packageDir, reviewers, json, afterMerge, deps } = input;
  const seams = deps.dispatch ?? {};
  const resolveModel = seams.resolveModel ?? (deps.runReviewStep === undefined ? undefined : reviewTierResolver(deps.runReviewStep));
  if (resolveModel === undefined) throw new Error("review next --run has no `review tier` runner in this build");
  // An injected resolver does not read the session.
  const unroutable = seams.resolveModel === undefined ? seams.blocked ?? sessionModelMissing : undefined;
  const blocked = async (): Promise<string | undefined> => {
    const problem = await unroutable?.();
    if (problem !== undefined || afterMerge || deps.prLookup === undefined) return problem;
    const notice = await mergedNotice(packageDir, deps.prLookup);
    return notice === undefined ? undefined : `${notice} (add --after-merge)`;
  };
  try {
    const ran = await dispatchWave(
      { packageDir, ...(reviewers === undefined ? {} : { reviewers }) },
      {
        spawn: seams.spawn ?? cliReviewerSpawner(),
        resolveModel,
        runWave: seams.runWave ?? runBounded,
        blocked,
        ...(seams.wait === undefined ? {} : { wait: seams.wait }),
        ...(seams.next === undefined ? {} : { next: seams.next }),
      },
    );
    const result = { ...ran, next: afterMerge ? ran.next : await withMergedNotice(ran.next, deps) };
    if (json) console.log(JSON.stringify(result, null, 2));
    else printText(`${renderDispatchWave(result)}\n${renderNext(result.next)}`);
    const recorded = await recordWaveEvents(result.next);
    for (const gap of recorded.idle) (json ? printErrorLine : printLine)(idleLine(gap));
    if (result.results.some((entry) => entry.status === "failed" || entry.status === "empty" || entry.status === "rate_limited")) process.exitCode = 1;
  } catch (error) {
    if (!(error instanceof DispatchWaveRefused)) throw error;
    if (json) console.log(JSON.stringify({ schemaVersion: 1, outcome: error.outcome, message: error.message, next: error.next }, null, 2));
    else printErrorText(`review next --run: ${error.message}`);
    process.exitCode = 1;
  }
}
