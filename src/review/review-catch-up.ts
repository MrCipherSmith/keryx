// `keryx review catch-up` (flow 566, R1/R7): a new pass of the pull request's latest, unpublished round on its current
// head. The round number, the Review and the finding ids stay; the pass is a delta from the previous pass's head (or
// `fallback-first` when history was rewritten), which the Desktop dispatch path and `review plan --pass` decide
// (update-round.ts, prior-round.ts). With `--session` the pass is a turn in the round's own session: the command returns
// what that turn runs instead of starting a background attempt.
import type { DeskReviewOptions } from "./desk-run-options";
import type { DeskRevision, DeskRun, DeskRunKey, DeskRunSnapshot } from "./desk-run-types";
import type { AdvanceDeps } from "./review-advance";
import { reviewStateId } from "./review-state-id";
import type { ReviewRecord } from "./review-state";
import { roundStatus, RoundRefusal, statusOptions, type RoundStatus } from "./round-continuation";
import { passOf } from "./update-round";

export type CatchUpInput = {
  runs: readonly DeskRun[];
  current: DeskRevision;
  prState: string;
  records?: readonly ReviewRecord[] | undefined;
  /** The attempt the caller followed; refused with `pass-exists` when it is no longer the round's last pass. */
  id?: string | undefined;
};

/**
 * Why a catch-up cannot start, as a {@link RoundRefusal}: `pr-closed`, `no-review`, `pass-exists` (the caller's pass or
 * round is not the last one any more), `round-published` (closed by publication or skip: use advance) or `head-current`
 * (the head is the last pass's head; a base-only move is not a new revision, R2). Returns the round's status.
 */
export function catchUpGate({ runs, current, prState, records, id }: CatchUpInput): RoundStatus {
  if (prState !== "OPEN") throw new RoundRefusal("pr-closed", "This pull request is closed or merged, so its round is not caught up.");
  const status = roundStatus(runs, records);
  if (!status) throw new RoundRefusal("no-review", "This pull request has no review to catch up.", "Start a review first.");
  if (id !== undefined) {
    const named = runs.find((run) => run.id === id);
    if (!named) throw new RoundRefusal("pass-exists", "The attempt named is not an attempt of this Review any more.", "Refresh the Review and catch up from its last pass.");
    if ((named.round ?? 1) < status.round || ((named.round ?? 1) === status.round && passOf(named) < status.passes)) {
      throw new RoundRefusal("pass-exists", `A later ${(named.round ?? 1) < status.round ? "round" : "pass"} of this Review already exists (round ${status.round}, pass ${status.passes}).`,
        "Refresh the Review and continue from its last pass.");
    }
  }
  if (status.closed !== null) {
    throw new RoundRefusal("round-published", `Round ${status.round} was ${status.closed.kind}, so it takes no further pass.`,
      "A new head after publication is a new round: use `keryx review advance` once the author has answered.");
  }
  if (current.headSha === status.lastPass.headSha) {
    throw new RoundRefusal("head-current", `Pass ${status.passes} of round ${status.round} already reviews the pull request's head ${current.headSha.slice(0, 12)}${current.baseSha === status.lastPass.baseSha ? "" : "; only the base moved, which is not a new revision"}.`);
  }
  return status;
}

const pullRequestUrl = (repo: string, number: number): string => `https://github.com/${repo}/pull/${number}`;

/**
 * The pass a session opens for `current`, and the revision it follows. A pass the session opened earlier and did not
 * finish keeps its number, unless it is the pass for this very head.
 */
function sessionPass(status: RoundStatus, current: DeskRevision): { pass: number; from: DeskRevision } {
  const recorded = status.recordedPass;
  if (recorded !== undefined && recorded.headSha !== current.headSha) return { pass: recorded.pass + 1, from: { baseSha: recorded.baseSha, headSha: recorded.headSha } };
  return { pass: recorded?.pass ?? status.passes + 1, from: { baseSha: status.lastPass.baseSha, headSha: status.lastPass.headSha } };
}

/** The commands a session runs for a pass of its own round (R7), and the turn that tells it to. */
export function sessionPassTurn(key: Pick<DeskRunKey, "repo" | "number" | "viewer">, status: RoundStatus, current: DeskRevision): { state: string; plan: string; prompt: string } {
  const url = pullRequestUrl(key.repo, key.number);
  const state = `keryx review state round --review ${reviewStateId(key.repo, key.number, key.viewer)} --pass --base ${current.baseSha} --head ${current.headSha}`;
  const plan = `keryx review plan --target ${url} --ref ${current.baseSha} --head ${current.headSha} --pass`;
  const next = sessionPass(status, current);
  const prompt = `The pull request ${url} moved to ${current.headSha} before round ${status.round} was published. Catch the round up: `
    + `this is pass ${next.pass} of the same round, a delta from ${next.from.headSha.slice(0, 12)}. Run \`${state}\`, then \`${plan}\`, `
    + "and continue the review on that package as before; the round number and finding ids stay.";
  return { state, plan, prompt };
}

export type CatchUpArgs = {
  repo: string;
  number: number;
  repositoryId?: string | undefined;
  viewer?: string | undefined;
  id?: string | undefined;
  /** The range the caller saw; refused when the pull request moved again since. */
  revision?: DeskRevision | undefined;
  /** R7: the pass is a turn in the round's session, not a background attempt. */
  session?: boolean | undefined;
};

type PassInfo = { round: number; pass: number; prRound?: number; from: DeskRevision; to: DeskRevision };
export type CatchUpResult =
  | ({ version: 1; ok: true; action: "started"; options?: DeskReviewOptions; snapshot: DeskRunSnapshot } & PassInfo)
  | ({ version: 1; ok: true; action: "session-turn"; sessionId: string; commands: { state: string; plan: string }; prompt: string } & PassInfo);

export async function catchUpReview(args: CatchUpArgs, deps: AdvanceDeps): Promise<CatchUpResult> {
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
  const status = catchUpGate({ runs, current, prState: pr.state, records, id: args.id });
  const info: PassInfo = {
    round: status.round, pass: status.passes + 1, ...(status.prRound !== undefined && { prRound: status.prRound }),
    from: { baseSha: status.lastPass.baseSha, headSha: status.lastPass.headSha }, to: current,
  };
  if (args.session) {
    if (status.sessionId === null) {
      throw new RoundRefusal("no-session", `Round ${status.round} was not started in an agent session, so it has no session to continue.`,
        "Run `keryx review catch-up` without --session to run the pass in the background.");
    }
    const turn = sessionPassTurn(key, status, current);
    return { version: 1, ok: true, action: "session-turn", ...info, ...sessionPass(status, current), sessionId: status.sessionId, commands: { state: turn.state, plan: turn.plan }, prompt: turn.prompt };
  }
  const options = statusOptions(status);
  const snapshot = await deps.start(key, current, options);
  return { version: 1, ok: true, action: "started", ...info, ...(options && { options }), snapshot };
}
