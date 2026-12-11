import { Banner } from "../components/Status";
import { Button } from "../components/Button";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { hasDeskWorker, type DeskRun } from "../../../../src/review/desk-run-types";
import { SOURCE_LABEL } from "../reviews/model";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { Dialog } from "../components/ui";
import { absoluteTime } from "../lib/format";
import { RunAttempt } from "./ReviewRuns";
import { pendingManualQuestions, runStatusLabel } from "./ReviewProgress";
import { ReviewTranscript } from "./ReviewTranscript";
import { ReviewOutcome } from "./ReviewOutcome";
import { runActive } from "./useReviewRuns";
import { ReviewerDialog, sessionForQuestion } from "./ReviewSessions";
import { ReviewQuestion } from "./ReviewQuestion";
import { runLimits } from "./ReviewRuleInfo";

export function ReviewRunHistory({ runs, onSelect }: { runs: DeskRun[]; onSelect: (id: string) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  function close() {
    setOpen(false);
    anchor.current?.focus();
  }
  return <div className="review-run-history">
    <Button ref={anchor} size="sm" aria-haspopup="menu" aria-expanded={open && !!runs.length}
      disabled={!runs.length} onClick={() => setOpen(value => !value)}>
      <Icon name="history" size={14} /> History{runs.length > 0 && <span>{runs.length}</span>}
    </Button>
    {open && runs.length > 0 && createPortal(<div className="review-run-menu"><Menu anchor={anchor.current} label="Review run history" onClose={close}
      items={runs.map(run => ({
        id: run.id,
        label: runStatusLabel(run) + " · " + absoluteTime(run.createdAt),
        description: [SOURCE_LABEL[run.source],
          "Run " + run.id.slice(0, 8), run.headSha.slice(0, 9)].filter(Boolean).join(" · "),
        onSelect: () => onSelect(run.id),
      }))} /></div>, document.body)}
  </div>;
}

type Props = ComponentProps<typeof RunAttempt> & {
  onClose: () => void; error: string; onAnswer: (id: string, questionId: string, answer: string) => void;
  onRefresh: () => void;
  onOpenWorkspace?: () => Promise<void>;
};
export function ReviewRunDialog({ onClose, error, onAnswer, onRefresh, onOpenWorkspace, ...attempt }: Props) {
  const { run, card, activity, working } = attempt;
  const [openingWorkspace, setOpeningWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  async function openWorkspace() {
    setOpeningWorkspace(true);
    setWorkspaceError("");
    try { await onOpenWorkspace?.(); }
    catch { setWorkspaceError("Could not open the review in Sessions."); }
    finally { setOpeningWorkspace(false); }
  }
  const hasCoordinator = hasDeskWorker(run);
  useEffect(() => {
    if (hasCoordinator) return activity.follow(run.id);
  }, [activity.follow, run.id, hasCoordinator]);
  const questions = pendingManualQuestions(run);
  const [chosen, setChosen] = useState(() => questions.length === 1 ? questions[0] : undefined);
  const reviewerQuestion = chosen?.reviewerSessionId ? chosen : undefined;
  const coordinator = questions.find(item => !item.reviewerSessionId);
  const visibleCoordinator = coordinator && (questions.length === 1 || chosen?.id === coordinator.id);
  if (reviewerQuestion) {
    const session = sessionForQuestion(reviewerQuestion, run.reviewerProgress?.sessions ?? []);
    return <ReviewerDialog key={session.id} run={run} session={session} working={working} onAnswer={onAnswer}
      loading={activity.loaded !== run.id} error={error || activity.error} onRetry={onRefresh}
      onClose={onClose} onCoordinator={() => setChosen(undefined)} />;
  }
  const terminal = !runActive(run);
  const reportedCosts = run.usage?.total.cost ? [run.usage.total.cost] : run.usage?.total.reportedCosts ?? [];
  const ruleBudget = run.continuation?.ruleBudget;
  return createPortal(<div className="review-session-overlay"><Dialog icon="chat" width={1120} onClose={onClose}
    title={<span className="review-session-heading"><span>Review session · PR #{card.number}</span>
      <span className="review-session-status" data-state={run.state}>{runStatusLabel(run)}</span>
      <small>{hasCoordinator ? "Coordinator" : SOURCE_LABEL[run.source]} · Run {run.id.slice(0, 8)}</small></span>}
    footer={<><div className="review-session-footer">
      {run.reviewerProgress?.wave != null && <span className="review-wave">Wave {run.reviewerProgress.wave}</span>}
      {run.usage?.total.totalTokens != null && <span>{run.usage.total.totalTokens.toLocaleString()} reported tokens{run.usage.partial && " · Partial"}</span>}
      {reportedCosts.length > 0 && <span>Reported cost {reportedCosts.map(cost =>
        `${cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 8 })} ${cost.currency}`).join(" + ")}</span>}
      <time dateTime={run.createdAt}>{absoluteTime(run.createdAt)}</time>
    </div>{onOpenWorkspace && <Button size="sm" variant="primary" onClick={() => void openWorkspace()}
      disabled={openingWorkspace}>Open in Sessions</Button>}<Button size="sm" onClick={onClose} data-autofocus>Close</Button></>}>
    <div className="review-run-dialog">
      {ruleBudget && <p className="review-detail-muted">Inherited rule budget · {runLimits(ruleBudget.budgetMinutes, ruleBudget.budgetTokens)}</p>}
      {workspaceError && <Banner role="alert" tone="warn" as="p">{workspaceError}</Banner>}
      {error && <Banner role="alert" tone="warn" as="p">{error} <Button size="sm" onClick={onRefresh} disabled={working}>Refresh session</Button></Banner>}
      {questions.length > 0 && !visibleCoordinator && <section className="review-question-chooser">
        <h3>Questions needing your answer</h3>
        {questions.map(item => <Button key={item.id} className="review-answer-option" onClick={() => setChosen(item)}>
          <strong>{item.reviewerSessionId ? (item.reviewer || "Reviewer") + (item.wave != null ? " · Wave " + item.wave : "") : "Coordinator"}</strong>
          <span>{item.question}</span>
        </Button>)}
      </section>}
      {visibleCoordinator && <div>
        {questions.length > 1 && <Button size="sm" onClick={() => setChosen(undefined)}>All questions</Button>}
        <ReviewQuestion legend="Coordinator question" key={coordinator.id} question={coordinator} working={working}
          onAnswer={answer => onAnswer(run.id, coordinator.id, answer)} />
      </div>}
      {terminal && <ReviewOutcome run={run} />}
      {hasCoordinator && <ReviewTranscript actor="Coordinator" events={run.coordinatorActivity ?? []}
        loading={activity.loaded !== run.id} error={activity.error} />}
      <details className="review-session-details" open={!hasCoordinator || run.publication === "pending" || undefined}>
        <summary>Run details, reviewers and report</summary>
        <RunAttempt {...attempt} onPublicationDecision={onRefresh} onAnswer={onAnswer} answerError={error} showOutcome={false} />
      </details>
    </div>
  </Dialog></div>, document.body);
}
