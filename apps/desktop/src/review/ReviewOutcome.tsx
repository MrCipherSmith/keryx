import { useState } from "react";
import type { DeskRevision, DeskRun } from "../../../../src/review/desk-run-types";
import type { ReviewAttemptSummary, ReviewSummary } from "../../../../src/review/review-entity";
import { sameRange } from "../../../../src/review/board-badges";
import { findingsLabel, SOURCE_LABEL } from "../reviews/model";
import { describeLaunchSettings } from "./reviewTurn";
import { RUN_STATE_LABEL, singleReviewerFinished } from "./ReviewProgress";

const severity = ["blocker", "major", "minor", "info"] as const;
const VERDICTS: Record<string, string> = { approve: "Approve", comment: "Comment", "request-changes": "Request changes" };

export function savedReviewAttempt(review: ReviewSummary): ReviewAttemptSummary | undefined {
  const attempts = review.rounds.flatMap(round => round.attempts);
  const selected = review.runId && attempts.find(attempt => attempt.id === review.runId);
  if (selected) return selected;
  if (review.state === "ready" || review.state === "published") {
    const saved = attempts.find(attempt => !attempt.archived &&
      attempt.reviewed && sameRange(review.reviewed, attempt.reviewed));
    if (saved) return saved;
  }
  return attempts.find(attempt => !attempt.archived && attempt.round === review.latestRound && attempt.source === review.source);
}

export function localVerdict(attempt: ReviewAttemptSummary): string | null {
  return attempt.verdict ? VERDICTS[attempt.verdict.toLowerCase().replaceAll("_", "-")] ?? attempt.verdict : null;
}

export function coverageText(attempt: ReviewAttemptSummary): string {
  if (attempt.coverage === "partial") return "Partial · Some review scope remains unchecked";
  if (attempt.coverage === "complete") return "Complete";
  return "Unconfirmed";
}

export function savedOutcomeText(attempt: ReviewAttemptSummary): string {
  return [SOURCE_LABEL[attempt.source] ?? attempt.source, localVerdict(attempt), `Coverage ${coverageText(attempt).toLowerCase()}`].filter(Boolean).join(" · ");
}

function coveredFindings(attempt: ReviewAttemptSummary) {
  if (!attempt.findings) return "Findings unrecorded";
  const label = findingsLabel(attempt.findings);
  return attempt.coverage !== "complete" && label === "No findings" ? "0 findings recorded" : label;
}

export function SavedReviewFacts({ attempt, currentRange, onOpenOriginSession, hideOrigin = false, originLabel = "Open review session" }: {
  attempt: ReviewAttemptSummary; currentRange?: DeskRevision | null | undefined;
  onOpenOriginSession?: ((id: string) => Promise<void>) | undefined; hideOrigin?: boolean; originLabel?: string;
}) {
  const verdict = localVerdict(attempt);
  const savedRange = attempt.reviewed ?? attempt;
  const archived = !!currentRange && !sameRange(currentRange, savedRange);
  const previewScope = archived ? "Earlier pull request revision" : currentRange ? "Current pull request revision" : "Recorded review revision";
  return <>
    <dl className="desk-run-facts">
      <dt>Source</dt><dd>{SOURCE_LABEL[attempt.source] ?? attempt.source}</dd>
      <dt>Revision</dt><dd><code title={savedRange.baseSha}>{savedRange.baseSha.slice(0, 9)}</code> → <code title={savedRange.headSha}>{savedRange.headSha.slice(0, 9)}</code></dd>
      {verdict && <><dt>Local verdict</dt><dd>{verdict}</dd></>}
      <dt>Findings</dt><dd>{coveredFindings(attempt)}</dd>
      <dt>Coverage</dt><dd>{coverageText(attempt)}</dd>
      {attempt.assignments && <><dt>Assignments</dt><dd>{attempt.assignments.done} of {attempt.assignments.total} completed</dd></>}
      <dt>Usage</dt><dd>{attempt.tokens === null ? "Tokens unreported" : `${attempt.tokens.toLocaleString()} tokens`}
        {attempt.costUsd !== undefined && ` · ${attempt.costUsd} USD`}</dd>
      <dt>Settings</dt><dd>{attempt.settings ? describeLaunchSettings(attempt.settings) : "Unrecorded"}</dd>
      {attempt.settings && <><dt>Automatic publication</dt><dd>{attempt.settings.autoPublish ? "On" : "Off"}</dd></>}
    </dl>
    {!hideOrigin && <SavedReviewOrigin sessionId={attempt.sessionId} onOpen={onOpenOriginSession} label={originLabel} />}
    {verdict ? <details>
      <summary>Preview local verdict</summary>
      <p>{previewScope} · <code>{savedRange.headSha}</code></p>
      <p>{verdict} · {coveredFindings(attempt)} · {coverageText(attempt)}</p>
      <p>This preview shows the saved verdict. Inline comments require an available review report.</p>
    </details> : attempt.state !== "running" && <p className="review-detail-muted">Preview unavailable. This attempt has no recorded verdict.</p>}
  </>;
}

export function SavedReviewOrigin({ sessionId, onOpen, label }: {
  sessionId?: string | undefined; onOpen?: ((id: string) => Promise<void>) | undefined; label: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!sessionId || !onOpen || failed) return <span className="review-detail-muted" role={failed ? "status" : undefined}>
    {sessionId ? "The originating review session is unavailable in this project." : "No originating session was recorded for this attempt."}
  </span>;
  return <button type="button" className="link-btn" onClick={() => {
    void onOpen(sessionId).catch(() => setFailed(true));
  }}>{label}</button>;
}

export function ReviewOutcome({ run }: { run: DeskRun }) {
  const { result } = run;
  const solo = singleReviewerFinished(run);
  const findings = result && result.findingsKnown !== false ? result.findings : undefined;
  const counts = findings ? severity.filter(level => findings[level] > 0).map(level => `${findings[level]} ${level}`) : [];
  const missingContext = run.state === "partial"
    ? [...new Set(run.reviewerProgress?.sessions.filter(session => session.needsContext).map(session => session.reviewer))]
    : [];
  return <section className="review-session-outcome review-run-outcome" data-state={run.state} aria-label="Review result">
    <h3>Review result</h3>
    {result?.verdict ? <p className="review-verdict">{result.verdict}</p>
      : run.state === "partial" && !solo ? <p>Review ended before completion.</p>
      : !run.reason && <p>{run.state === "completed" ? "No verdict recorded." : RUN_STATE_LABEL[run.state]}</p>}
    {missingContext.length > 0 ? <p>Needs context · {missingContext.join(", ")}</p>
      : run.reason && !(run.state === "completed" && result?.verdict) && <p>{run.reason}</p>}
    {result && <p className="review-outcome-counts">
      {findings ? counts.join(" · ") || "0 findings recorded" : "Findings unrecorded"}
      {result.coverage === "partial" && (solo ? " · Single-reviewer coverage" : " · Partial coverage")}
      {result.coverage === "partial" && !solo && " · Some review scope remains unchecked"}
    </p>}
  </section>;
}
