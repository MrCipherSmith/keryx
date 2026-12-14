import { Badge, Banner } from "../components/Status";
import { Button } from "../components/Button";
import { useEffect, useMemo, useState, type ReactNode, type Ref } from "react";
import { DESK_RUN_SCOPE, hasDeskWorker, type DeskRevision, type DeskRun, type DeskRunKey } from "../../../../src/review/desk-run-types";
import { SOURCE_LABEL } from "../reviews/model";
import { Spinner } from "../components/ui";
import { Icon } from "../components/Icon";
import { absoluteTime, errMessage } from "../lib/format";
import { DECISION_LABEL } from "./model";
import type { ReviewCard } from "./types";
import { runActive, sameRange } from "./useReviewRuns";
import { runFinished } from "../../../../src/review/board-badges";
import { isImportedCopy } from "../../../../src/review/review-entity";
import { ReviewProgress, pendingManualQuestions, runStatusLabel, singleReviewerFinished, TranscriptUpdate } from "./ReviewProgress";
import { ReviewSessions, type LoadReviewAttempt, type ActivitySubscription } from "./ReviewSessions";
import type { AnswerReviewQuestion } from "./ReviewQuestion";
import { ReviewUsage } from "./ReviewUsage";
import { runLimits } from "./ReviewRuleInfo";
import { ReviewPublishDialog, reviewPublish } from "./ReviewPublishDialog";
import { ReviewLifecycle, reviewIsArchived, type ReviewLifecycleCommand } from "./ReviewLifecycle";
import { ReviewOutcome } from "./ReviewOutcome";
import { ReviewReportMarkdown } from "./ReviewReportMarkdown";
import { createReviewPublication, useReviewPublication, type ReviewPublication } from "./reviewPublication";

function Range({ value }: { value: DeskRevision }) {
  if (!value.baseSha && !value.headSha) return <>Unrecorded</>;
  return <span className="mono" title={value.baseSha + " → " + value.headSha}>
    {value.baseSha.slice(0, 9) || "Unknown base"} → {value.headSha.slice(0, 9) || "Unknown head"}
  </span>;
}

export function launchAction(runs: DeskRun[], card: ReviewCard) {
  const managed = runs.filter(run => run.source !== "existing" && !reviewIsArchived(run));
  const matching = managed.filter(run => sameRange(run, card));
  const active = matching.find(runActive) ?? managed.find(runActive);
  if (active) {
    const questions = pendingManualQuestions(active);
    if (questions.length) {
      const label = questions.length > 1 ? "Answer questions" : questions[0]!.reviewerSessionId ? "Reply to reviewer" : "Reply to coordinator";
      return { open: true, label, sessionId: active.id };
    }
    return { open: true, label: "View active review", sessionId: active !== runs[0] ? active.id : undefined };
  }
  const result = matching.find(run => run.scope === DESK_RUN_SCOPE && runFinished(run) && sameRange(run.result?.reviewed ?? null, card));
  if (result) {
    return { open: true, label: "View review result", sessionId: result !== runs[0] ? result.id : undefined,
      retry: result.result?.coverage !== "complete" || result !== matching[0] };
  }
  return { open: false, label: matching.length ? "Retry review" : runs.some(run => run.headSha && run.baseSha && !sameRange(run, card)) ? "New review round" : "Start review" };
}

interface ReportProps {
  loadAttempt: LoadReviewAttempt;
  onAccessLost?: (reason: string) => void;
}

function ReviewReport({ run, loadAttempt, onAccessLost }: { run: DeskRun } & ReportProps) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const inline = run.result?.report;
  const deferred = run.result?.reportDeferred;
  useEffect(() => {
    if (!open || !deferred || inline || report !== null) return;
    let current = true;
    setError("");
    void loadAttempt(run.id).then(attempt => {
      if (current) setReport(attempt?.result?.report ?? "");
    }).catch(cause => {
      if (!current) return;
      const message = errMessage(cause);
      setError(message);
      if (/^access:/i.test(message)) onAccessLost?.(message);
    });
    return () => { current = false; };
  }, [open, deferred, inline, run.id, report, loadAttempt, attempt, onAccessLost]);
  if (!inline && !deferred) return null;
  return <details className="desk-run-report" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Open review report</summary>
    {error && <Banner role="alert" tone="warn">{error} <Button size="sm" onClick={() => setAttempt(n => n + 1)}>Retry report</Button></Banner>}
    {open && (inline || report) && <ReviewReportMarkdown text={inline || report || ""} label="Review report" />}
    {!inline && report === "" && <p>Report unavailable.</p>}
    {open && !error && !inline && report === null && <Spinner label="Loading report" />}
  </details>;
}

interface PublicationTarget {
  cwd: string;
  target: DeskRunKey;
  url: string;
  publishCommand?: typeof reviewPublish | undefined;
  /** The session card hosts this dialog as a sibling of the run details dialog. */
  dialog?: ReviewPublication | undefined;
  /** Starts the next round of the same Review on `revision`, the PR's current range, after `reviewed`. */
  onUpdateReview?: ((reviewed: DeskRun, revision: DeskRevision) => void) | undefined;
}

export function RunAttempt({ run, card, onCancel, working, loadAttempt, onAccessLost, activity, publication, onPublicationDecision, onOpenSession, children, onAnswer, onLifecycle, answerError = "", showOutcome = true }: ReportProps & {
  publication?: PublicationTarget;
  onPublicationDecision?: () => void;
  children?: ReactNode; onAnswer: AnswerReviewQuestion; answerError?: string;
  onLifecycle?: ReviewLifecycleCommand;
  onOpenSession?: (id: string) => void;
  showOutcome?: boolean;
  activity: ActivitySubscription; run: DeskRun; card: Pick<ReviewCard, "number" | "baseSha" | "headSha">; working: boolean; onCancel: (id: string) => void;
}) {
  const scope = JSON.stringify([publication?.cwd, publication?.target.repositoryId, publication?.target.repo,
    publication?.target.number, publication?.target.viewer, run.id, run.baseSha, run.headSha]);
  // The Reviews surface keeps its existing retry interaction; backend authorization still requires a current digest.
  const localPublication = useMemo(() => createReviewPublication({ requireFreshPreviewAfterRefusal: false }), [scope]);
  const dialog = publication?.dialog ?? localPublication;
  const publishOpen = useReviewPublication(dialog).open;
  const active = runActive(run);
  const questions = pendingManualQuestions(run);
  const question = questions[0];
  const result = run.result;
  const sessionLabel = question ? (questions.length > 1 ? "Answer review questions" : "Answer review question") : "Open review session";
  const stopLabel = run.state === "cancelling" ? "Stopping…" : "Stop review";
  const recorded = result?.reviewed ?? run;
  const historic = !!((recorded.headSha && recorded.headSha !== card.headSha) || (recorded.baseSha && recorded.baseSha !== card.baseSha));
  const draft = publication && run.source !== "existing" && (run.state === "completed" || run.state === "partial") &&
    result?.reviewed && /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/[1-9]\d*\/?$/i.test(publication.url) ? publication : undefined;
  const publicationPending = draft && !historic && run.publication === "pending";
  const updateReview = draft?.onUpdateReview;
  function openPublication() {
    if (draft) dialog.open(request => (draft.publishCommand ?? reviewPublish)(draft.cwd, draft.target, request), run.id);
  }
  return <article className="desk-run" aria-label={'Review attempt ' + run.id}>
    <header className="desk-run-head">
      <div className="desk-run-state">
        <strong className={active && !question ? "review-live-state" : undefined}>{runStatusLabel(run)}</strong>
        {historic && <Badge>Earlier revision</Badge>}
        {publicationPending && <Badge className="review-publication-pending">Action required</Badge>}
      </div>
      <div className="review-action-row">
        {onOpenSession && (run.sessionId || hasDeskWorker(run)) && <Button className="review-icon-action" type="button"
          aria-label={sessionLabel} title={sessionLabel} aria-haspopup="dialog" onClick={() => onOpenSession(run.id)}>
          <Icon name={question ? "comment" : "chat"} />
        </Button>}
        {active && hasDeskWorker(run) && <Button className="review-icon-action" type="button" aria-label={stopLabel} title={stopLabel}
          disabled={working || run.state === "cancelling"} onClick={() => onCancel(run.id)}><Icon name="stop" /></Button>}
        {onLifecycle && <ReviewLifecycle run={run} working={working} command={onLifecycle} load={loadAttempt} />}
      </div>
    </header>
    {publicationPending && <div className="review-publish-actions">
      <span>Choose whether to publish on GitHub.</span>
      <Button size="sm" type="button" aria-haspopup="dialog" onClick={openPublication}>Review publication</Button>
    </div>}
    <div className="review-detail-meta">
      <span>{SOURCE_LABEL[run.source]}</span>
      <time dateTime={run.createdAt}>{absoluteTime(run.createdAt)}</time>
      <span className="mono" title={run.id}>Run {run.id.slice(0, 8)}</span>
    </div>
    {onOpenSession && question && <p className="desk-run-reason">{questions.length > 1 ? questions.length + " questions need your answer" : (question.reviewerSessionId ? question.reviewer || "Reviewer" : "Coordinator") + " asks · " + question.question}</p>}
    {run.state === "running" && !question && <TranscriptUpdate at={run.lastActivityAt} />}
    {children}
    {run.options?.orchestrator !== false && (!question || run.reviewerProgress) &&
      <ReviewProgress progress={run.reviewerProgress} state={run.state} />}
    {!active && showOutcome && <ReviewOutcome run={run} />}
    <dl className="desk-run-facts">
      {run.source === "scheduled" && run.schedule && <>
        <dt>Triggered by</dt><dd>{run.schedule.ruleName} · {run.schedule.event === "push" ? "New head commit" : "Review request"}</dd>
        <dt>Run budget</dt><dd>{runLimits(run.schedule.budgetMinutes, run.schedule.budgetTokens)}</dd>
      </>}
      {run.options && <>
        <dt>Review mode</dt><dd>{run.options.mode === "auto" ? "Auto" : "Manual"} · {run.options.orchestrator === false ? "Single reviewer" : run.options.adaptive ? "Adaptive" : "Fixed tiers"}</dd>
        {run.options.flowId && <><dt>Associated Flow</dt><dd>#{run.options.flowId}</dd></>}
        <dt>Limits</dt><dd>{[
          run.options.maxMinutes && `Up to ${run.options.maxMinutes} minutes`,
          run.options.maxWaves && `Up to ${run.options.maxWaves} waves`,
          run.options.maxParallel && `Up to ${run.options.maxParallel} reviewers at a time`,
          run.options.maxTokens ? `${run.options.maxTokens.toLocaleString()} tokens` : "Unlimited tokens",
        ].filter(Boolean).join(" · ")}</dd>
      </>}
      <dt>Requested range</dt><dd><Range value={run} /></dd>
      <dt>Phase</dt><dd role={active ? "status" : undefined}>{singleReviewerFinished(run) ? "Single reviewer finished" : run.phase}</dd>
      {run.startedAt && <><dt>Started</dt><dd><time dateTime={run.startedAt}>{absoluteTime(run.startedAt)}</time></dd></>}
      {run.finishedAt && <><dt>Finished</dt><dd><time dateTime={run.finishedAt}>{absoluteTime(run.finishedAt)}</time></dd></>}
      {result && <>
        <dt>Reviewed range</dt><dd>{result.reviewed ? <Range value={result.reviewed} /> : "Unconfirmed"}</dd>
        <dt>Coverage</dt><dd>{result.coverage || "Unconfirmed"}</dd>
      </>}
    </dl>
    {run.decision && <p className="desk-run-reason"><strong>Operator reason</strong> · {run.decision.reason}</p>}
    {active && run.reason && <p className="desk-run-reason">{run.reason}</p>}
    {result?.reviewed && !sameRange(result.reviewed, run) && <Banner tone="warn" as="p">The recorded review covers a different range from the request.</Banner>}
    {run.usage ? <ReviewUsage usage={run.usage} /> : !active && <p className="review-detail-muted">Token usage was not recorded.</p>}
    {hasDeskWorker(run) || run.reviewerProgress ? <ReviewSessions onAnswer={onAnswer} working={working} answerError={answerError} run={run} activity={activity} loadAttempt={loadAttempt} onAccessLost={onAccessLost} /> : null}
    <ReviewReport run={run} loadAttempt={loadAttempt} onAccessLost={onAccessLost} />
    {draft && !publicationPending && <div className="review-publish-actions">
      <Button size="sm" type="button" aria-haspopup="dialog" onClick={openPublication}>
        {run.publication === "published" ? "View publication" : "Publish to GitHub"}
      </Button>
      {run.publication === "skipped" && <span className="review-detail-muted">Publication skipped</span>}
    </div>}
    {draft && !draft.dialog && publishOpen && <ReviewPublishDialog cwd={draft.cwd} target={draft.target} id={run.id} desktopRound={run.round} command={draft.publishCommand}
      publication={dialog} publishedVerdict={run.publishedVerdict} onDecision={onPublicationDecision} onAccessLost={onAccessLost}
      // Another action of this review is in flight: an update round could not start until it answers.
      updateDisabled={working}
      {...(updateReview && { onUpdateReview: (currentHead: string) => {
        dialog.close();
        // The as-is variant exists only while the base is unchanged, so the current range keeps this attempt's base.
        updateReview(run, { baseSha: run.baseSha, headSha: currentHead });
      } })} />}
  </article>;
}

interface Props extends ReportProps {
  publication?: PublicationTarget;
  onAnswer: AnswerReviewQuestion;
  onLifecycle?: ReviewLifecycleCommand;
  activity: ActivitySubscription;
  card: ReviewCard; runs: DeskRun[]; error: string; working: boolean; loaded: boolean;
  onCancel: (id: string) => void; onRefresh: () => void; onOpenSession: (id: string) => void;
  /** The Latest review heading, a focus target once the attempt that held focus is replaced. */
  headingRef?: Ref<HTMLHeadingElement> | undefined;
  savedResult?: ReactNode;
  /** The attempt to show instead of the one `latestAttempt` picks. */
  attempt?: DeskRun | undefined;
}

/** The attempt the Latest review section shows for the card's range. */
export function latestAttempt(runs: readonly DeskRun[], card: DeskRevision) {
  // The section shows the attempt an imported package copies, as "View review result" does, not the copy's "Partial".
  const copied = (run: DeskRun) => isImportedCopy(run, runs, other =>
    runFinished(other) && !!other.result?.reviewed && !reviewIsArchived(other));
  return runs.find(run => runActive(run) && sameRange(run, card)) ??
    runs.find(runActive) ?? runs.find(run => !reviewIsArchived(run) && !copied(run)) ?? runs.find(run => !reviewIsArchived(run));
}

export function ReviewRuns({ activity, card, runs, error, loaded, working, onCancel, onRefresh, loadAttempt, onAccessLost, onOpenSession, onAnswer, onLifecycle, publication, headingRef, savedResult, attempt }: Props) {
  const latest = attempt ?? latestAttempt(runs, card);
  return <section className="desk-runs" aria-label="Latest Keryx review">
    <header className="desk-run-head"><h3 ref={headingRef} tabIndex={-1}>Latest review</h3><Button className="review-icon-action" type="button"
      disabled={working} aria-label="Refresh runs" title="Refresh runs" onClick={onRefresh}><Icon name="refresh" /></Button></header>
    <p className="review-detail-muted">GitHub review decision · {card.decision ? DECISION_LABEL[card.decision] : "No decision"}</p>
    {error && <Banner tone="warn" as="p" role="alert">{error}</Banner>}
    {!loaded && !error && <Spinner label="Loading review history" />}
    {loaded && !latest && (savedResult || <p className="review-detail-muted">{runs.length ? "Archived reviews are available in History." : "No Keryx reviews for this pull request yet."}</p>)}
    {latest && <RunAttempt key={latest.id} publication={publication} onPublicationDecision={onRefresh} onAnswer={onAnswer} answerError={error} onOpenSession={onOpenSession} activity={activity} run={latest} card={card} working={working} onCancel={onCancel} loadAttempt={loadAttempt} onAccessLost={onAccessLost} onLifecycle={onLifecycle} />}
  </section>;
}
