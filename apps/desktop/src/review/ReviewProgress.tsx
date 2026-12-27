import { useEffect, useState } from "react";
import type { DeskReviewerProgress, DeskRun, DeskRunState } from "../../../../src/review/desk-run-types";
import { absoluteTime } from "../lib/format";
import type { ReviewCard } from "./types";

export const RUN_STATE_LABEL: Record<DeskRunState, string> = {
  queued: "Queued", running: "In progress", cancelling: "Stopping", completed: "Completed",
  partial: "Partial", blocked: "Blocked", failed: "Failed", cancelled: "Cancelled", skipped: "Skipped", budget: "Budget exhausted",
};

export function pendingManualQuestions(run: DeskRun) {
  if (run.state !== "running" || run.source !== "manual") return [];
  return run.pendingQuestions ?? (run.pendingQuestion ? [run.pendingQuestion] : []);
}

export function pendingManualQuestion(run: DeskRun) {
  return pendingManualQuestions(run)[0];
}

export function singleReviewerFinished(run: DeskRun) {
  return run.options?.orchestrator === false && run.state === "partial" &&
    run.result?.coverage === "partial" && run.result.findingsKnown === true;
}

export function runStatusLabel(run: DeskRun) {
  if (run.decision?.action === "archive") return "Archived";
  if (run.closure === "closed") return "Closed as incomplete";
  if (run.closure === "completed") return run.result?.coverage === "complete" ? "Completed" : "Completed by operator";
  if (singleReviewerFinished(run)) return "Single reviewer finished";
  return pendingManualQuestion(run) ? "Awaiting your answer" : RUN_STATE_LABEL[run.state];
}

export function TranscriptUpdate({ at }: { at?: string | undefined }) {
  const recorded = at ? Date.parse(at) : NaN;
  const [, refresh] = useState(0);
  useEffect(() => {
    const untilQuiet = recorded + 120_000 - Date.now();
    if (!Number.isFinite(untilQuiet) || untilQuiet <= 0 || untilQuiet > 2_147_483_647) return;
    const timer = window.setTimeout(() => refresh(n => n + 1), untilQuiet);
    return () => window.clearTimeout(timer);
  }, [recorded]);
  if (!Number.isFinite(recorded)) return <span className="review-activity-stamp">No transcript activity recorded yet</span>;
  const quiet = Date.now() - recorded >= 120_000;
  return <span className="review-activity-stamp">
    {quiet ? "No recent transcript events · last update " : "Transcript updated "}<time dateTime={at}>{absoluteTime(at)}</time>
  </span>;
}

type Roster = Omit<DeskReviewerProgress, "sessions">;

function runProgress(state: DeskRunState, progress?: Roster) {
  if (state === "completed") return { percent: 100, label: "Review completed" };
  const { planned, completed = progress?.finished === 0 ? 0 : undefined } = progress ?? {};
  if (planned != null && Number.isSafeInteger(planned) && planned > 0 &&
      completed != null && Number.isSafeInteger(completed) && completed >= 0 && completed <= planned) {
    return { percent: Math.floor(100 * completed / planned), label: `${completed} of ${planned} assignments completed` };
  }
  if (state === "queued") return { percent: null, label: "Queued" };
  if (state === "running" || state === "cancelling") {
    return { percent: null, label: "Assignment totals pending" };
  }
  return { percent: null, label: "Progress unavailable" };
}

export function ReviewProgress({ progress, state }: {
  progress?: Roster; state: DeskRunState;
}) {
  const { percent, label } = runProgress(state, progress);
  return <span className="review-progress">
    <span className="review-progress-caption">
      {progress?.wave != null && <span className="review-wave">{`Wave ${progress.wave}`}</span>}
      {percent != null && <strong>{`${percent}%`}</strong>}
      <span>{label}</span>
    </span>
    {percent != null && <span role="progressbar" aria-label="Review assignment progress" aria-valuetext={`${percent}% · ${label}`}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="review-progress-track">
      <span style={{ width: percent + "%" }} />
    </span>}
  </span>;
}

/**
 * A card's local review progress as one line ("Wave 2 · 25% · 1 of 4 assignments completed"), for the title
 * of the work row's review slot: AC4 keeps Keryx review state out of the card body, and the row's fixed
 * height leaves no room for a progress block. The parts of the `ReviewProgress` caption, plus the run state
 * when it is not implied. Null when the card has no run to report on.
 */
export function reviewProgressText(badge: ReviewCard["localReview"]): string | null {
  if (badge?.runState === "time_expired") return "Review time limit reached. Start a new round in Reviews.";
  if (badge?.runState === "interrupted") return "Review interrupted — open Reviews to continue";
  if (badge?.runState === "other-revision") return "Reviewing an earlier revision";
  const state = badge?.runState ?? (badge?.active ? "running" : undefined);
  if (!state || (badge?.awaitingAnswer && !badge.progress)) return null;
  const { percent, label } = runProgress(state, badge?.progress);
  const wave = badge?.progress?.wave;
  const shown = ["running", "queued", "completed"].includes(state) ? "" : RUN_STATE_LABEL[state];
  return [wave != null ? `Wave ${wave}` : "", percent != null ? `${percent}%` : "", shown, label].filter(Boolean).join(" · ");
}
