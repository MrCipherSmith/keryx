// `keryx review advance` (spec "Раунд обновления", flow 566 R4): open the next round of the same Review on the pull
// request's current range — only once the latest round is published (or its publication skipped, D-C1) and the author
// answered it with a new head or a new review request. A new head before publication is a pass of the same round
// (`keryx review catch-up`, review-catch-up.ts), never a new round. The round runs through the Desktop dispatch path
// (`requestDeskRun` start), which picks the previous round the new one builds on (update-round.ts) and places the
// attempt in the Review. Desktop uses `reviewedAttempt` and `advanceRequest` here (apps/desktop/src/review/updateRound.ts).

import type { DeskReviewOptions } from "./desk-run-options";
import type { DeskRevision, DeskRun, DeskRunKey, DeskRunSnapshot } from "./desk-run-types";
import type { ReviewRecord } from "./review-state";
import { nextStep, roundOptions, roundStatus, RoundRefusal, statusOptions, withoutAutoPublish, type AuthorEvent, type RoundStatus } from "./round-continuation";
import { newerRoundOf } from "./update-round";

/** A new round keeps the reviewed attempt's settings, except automatic publication: the operator decides again. */
export function updateRoundOptions(options: DeskReviewOptions | undefined): DeskReviewOptions | undefined {
  return withoutAutoPublish(options);
}

const withdrawn = (run: DeskRun): boolean => run.decision?.action === "delete" || run.decision?.action === "archive";

/**
 * The attempt the new round follows: the one named, or else the newest attempt of the Review's latest round and pass.
 * An imported (`existing`) or withdrawn attempt is never a round to update.
 */
export function reviewedAttempt(runs: readonly DeskRun[], id?: string): DeskRun {
  const candidates = runs.filter((run) => run.source !== "existing" && !withdrawn(run));
  if (id !== undefined) {
    const named = candidates.find((run) => run.id === id);
    // Not an access or configuration problem (Desktop drops the panel for those): the attempt was archived, deleted or
    // imported since the panel was read.
    if (!named) throw new Error("stale: This attempt was archived, deleted or imported, so it cannot be updated. Update the review from its latest round.");
    return named;
  }
  const latest = [...candidates].sort((a, b) => (b.round ?? 0) - (a.round ?? 0) || (b.pass ?? 1) - (a.pass ?? 1) || b.createdAt.localeCompare(a.createdAt))[0];
  if (!latest) throw new Error("configuration: This pull request has no review to update. Start a review first.");
  return latest;
}

export type AdvanceInput = {
  reviewed: DeskRun;
  runs: readonly DeskRun[];
  current: DeskRevision;
  prState: string;
  /** What the watcher saw the author do (review requests, pushes); a comment is never a response (D-C2). */
  events?: readonly AuthorEvent[] | undefined;
  /** The pull request's review.json records, for a session round's publication and settings key (R6). */
  records?: readonly ReviewRecord[] | undefined;
};

/**
 * The R4 gate (flow 566): throws a {@link RoundRefusal} with `pr-closed`, `round-unpublished` (use catch-up) or
 * `awaiting-author`, and `pass-exists` when a later round than the named attempt's already exists. Returns the status.
 */
export function advanceGate({ reviewed, runs, current, prState, events, records }: AdvanceInput): RoundStatus {
  if (newerRoundOf(runs, reviewed) !== undefined) {
    throw new RoundRefusal("pass-exists", "A later round of this Review already exists.", "Refresh the Review and continue from its latest round.");
  }
  const status = roundStatus(runs, records);
  if (!status) throw new RoundRefusal("no-review", "This pull request has no review to continue.", "Start a review first.");
  const step = nextStep(status, { state: prState, ...current }, events);
  if (step === "pr-closed") throw new RoundRefusal("pr-closed", "This pull request is closed or merged, so no new round opens.");
  if (step === "current" || step === "catch-up") {
    throw new RoundRefusal("round-unpublished", `Round ${status.round} is not published yet, so a new head is a pass of the same round, not a new round.`,
      step === "catch-up" ? "Catch the round up with `keryx review catch-up`." : "Publish it first; the round already reviews the current head.");
  }
  if (step === "awaiting-author") {
    throw new RoundRefusal("awaiting-author", `Round ${status.round} was ${status.closed!.kind} and the author has not answered it since (no new head, no new review request).`,
      "A new round opens after the author pushes or requests a review again.");
  }
  return status;
}

/** What the new round starts with (a delta from the published head, picked by update-round.ts), or why it cannot start. */
export function advanceRequest(input: AdvanceInput): { revision: DeskRevision; options?: DeskReviewOptions } {
  const status = advanceGate(input);
  // R6: the reviewed attempt's settings, else the round's (its newest attempt with options, else its review.json key).
  const options = input.reviewed.options ? roundOptions(input.reviewed, null) : statusOptions(status);
  return { revision: input.current, ...(options && { options }) };
}

export type AdvanceDeps = {
  resolve: (repo: string, number: number) => Promise<{ key: DeskRunKey; pr: { state: string; baseRefOid: string; headRefOid: string } }>;
  history: (key: DeskRunKey) => DeskRun[];
  /** `authorRequested`: the R4 gate passed, so the store opens the next round even on the same head (a re-request). */
  start: (key: DeskRunKey, revision: DeskRevision & { authorRequested?: boolean }, options?: DeskReviewOptions) => Promise<DeskRunSnapshot>;
  /** The pull request's review.json records (R6 settings, session publications); none when absent. */
  records?: ((key: DeskRunKey) => Promise<ReviewRecord[]>) | undefined;
};

export type AdvanceArgs = {
  repo: string;
  number: number;
  /** When given (Desktop), they must name the account and repository the project resolves to. */
  repositoryId?: string | undefined;
  viewer?: string | undefined;
  /** The attempt to update from; the Review's latest round by default. */
  id?: string | undefined;
  /** The range the caller saw; the new round refuses when the pull request has moved again since. */
  revision?: DeskRevision | undefined;
  /** Author events the caller saw (the watcher, or `--requested-at`). */
  events?: readonly AuthorEvent[] | undefined;
};

export async function advanceReview(args: AdvanceArgs, deps: AdvanceDeps): Promise<DeskRunSnapshot> {
  const { key, pr } = await deps.resolve(args.repo, args.number);
  if ((args.repositoryId !== undefined && args.repositoryId !== key.repositoryId) ||
      (args.viewer !== undefined && args.viewer.toLowerCase() !== key.viewer.toLowerCase())) {
    throw new Error("access: GitHub account or repository changed. Refresh the board.");
  }
  const current = { baseSha: pr.baseRefOid, headSha: pr.headRefOid };
  if (args.revision !== undefined && (args.revision.baseSha !== current.baseSha || args.revision.headSha !== current.headSha)) {
    throw new Error("stale: The pull request revision has changed. Refresh the board to review its current range.");
  }
  const runs = deps.history(key);
  const records = deps.records ? await deps.records(key) : [];
  if (pr.state !== "OPEN") throw new RoundRefusal("pr-closed", "This pull request is closed or merged, so no new round opens.");
  const reviewed = reviewedAttempt(runs, args.id);
  const { revision, options } = advanceRequest({ reviewed, runs, current, prState: pr.state, events: args.events, records });
  return deps.start(key, { ...revision, authorRequested: true }, options);
}
