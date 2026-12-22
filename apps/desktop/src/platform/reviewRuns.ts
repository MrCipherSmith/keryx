import type { DeskReviewAction, DeskRunKey, DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import type { DeskReviewOptions } from "../../../../src/review/desk-run-options";
import { invoke } from "./backend";

import { ReviewReadLane } from "./reviewReadLane";

const histories = new ReviewReadLane<DeskRunSnapshot>();
let mutationVersion = 0;

export type ReviewRunAction =
  | { kind: "status"; id?: string; activityId?: string; activityBefore?: number }
  | { kind: "start"; sessionId?: string; baseSha: string; headSha: string; options?: DeskReviewOptions }
  /** «New round»: the next round of the attempt's Review on this range, once the last round was published and the
   * author answered it (flow 566, R4). In the app, App's board runner sends it to the PR's session as a turn
   * (review/updateRound.ts); calling `reviewRun` with it runs `keryx review advance`. */
  | { kind: "advance"; id: string; baseSha: string; headSha: string }
  /** «Catch up round»: a new pass of the attempt's unpublished round on the pull request's current head (flow 566, R1).
   * In the app, App's board runner sends it to the round's session as a turn when it can (R7, review/updateRound.ts);
   * calling `reviewRun` with it runs `keryx review catch-up` in the background. Without a range the CLI takes the
   * pull request's current one; with one, it refuses when the pull request moved again. */
  | { kind: "catch-up"; id?: string; baseSha?: string; headSha?: string }
  | { kind: "continue"; id: string; guidance?: string }
  | { kind: "cancel"; id: string }
  | { kind: "readiness"; id: string }
  | { kind: "decide"; id: string; decision: DeskReviewAction; reason: string; waive?: string[] }
  | { kind: "answer"; id: string; questionId: string; answer: string };

/**
 * What `keryx review catch-up --json` answers: the started attempt's snapshot, or a refusal whose message starts with its
 * machine code (`round-published`, `head-current`, `pass-exists`, `pr-closed`, `no-review`).
 */
export function catchUpSnapshot(value: unknown): DeskRunSnapshot {
  const result = value && typeof value === "object" ? value as { ok?: unknown; action?: unknown; code?: unknown; message?: unknown; snapshot?: DeskRunSnapshot } : undefined;
  if (result?.ok === false) {
    throw new Error(typeof result.message === "string" && result.message ? result.message : `${String(result.code ?? "refused")}: The round was not caught up.`);
  }
  if (result?.ok === true && result.action === "started" && result.snapshot) return result.snapshot;
  throw new Error("configuration: Check that your selected Keryx CLI supports catching up a review round.");
}

export async function reviewRun(cwd: string, key: DeskRunKey, action: ReviewRunAction): Promise<DeskRunSnapshot> {
  const call = action.kind === "catch-up"
    ? async () => catchUpSnapshot(await invoke<unknown>("review_run", { cwd, target: key, action }))
    : () => invoke<DeskRunSnapshot>("review_run", { cwd, target: key, action });
  let result: DeskRunSnapshot;
  if (action.kind === "readiness") {
    result = await call();
  } else if (action.kind !== "status") {
    mutationVersion++;
    try { result = await call(); } finally { mutationVersion++; }
  } else if (action.id) {
    // Explicit report lookups may target several simultaneously expanded reports.
    result = await call();
  } else {
    result = await histories.read(JSON.stringify([mutationVersion, cwd, key, action.activityId, action.activityBefore]), call);
  }
  if (result?.version !== 1 || !Array.isArray(result.runs)) {
    throw new Error("configuration: Check that your selected Keryx CLI supports Desktop review runs.");
  }
  return result;
}

type ReviewRunListener = (cwd: string, key: DeskRunKey, snapshot: DeskRunSnapshot) => void;
const launchListeners = new Set<ReviewRunListener>();

export function publishSessionReview(cwd: string, key: DeskRunKey, snapshot: DeskRunSnapshot) {
  for (const listener of launchListeners) listener(cwd, key, snapshot);
}

export function subscribeSessionReview(listener: ReviewRunListener) {
  launchListeners.add(listener);
  return () => { launchListeners.delete(listener); };
}
