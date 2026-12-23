import { Banner } from "../components/Status";
import { Button } from "../components/Button";
import type { DeskRun, DeskRunKey } from "../../../../src/review/desk-run-types";
import type { ReviewState } from "../../../../src/review/review-entity";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useToast } from "../components/Toasts";
import { errMessage } from "../lib/format";
import type { FlowCard } from "../platform/commands";
import { reviewRun } from "../platform/reviewRuns";
import { pendingManualQuestions } from "./ReviewProgress";
import { latestAttempt, launchAction, ReviewRuns } from "./ReviewRuns";
import { reviewIsArchived } from "./ReviewLifecycle";
import type { reviewPublish } from "./ReviewPublishDialog";
import { ReviewRunDialog, ReviewRunHistory } from "./ReviewRunDialog";
import type { ReviewLifecycleCommand } from "./ReviewLifecycle";
import { ReviewFindingsLedger } from "./ReviewFindingsLedger";
import { runActive, sameRange, useReviewRuns, type RunObserver } from "./useReviewRuns";
import { runFinished } from "../../../../src/review/board-badges";
import { ReviewPlanSummary, reviewPlanEvidence } from "./ReviewPlanSummary";
import { ReviewLaunchDialog, type ReviewLaunchDialogProps, type ReviewLaunchModel } from "./ReviewLaunchDialog";
import type { ReviewCard } from "./types";
import { sessionBadge } from "./prWork";
import { takesWork } from "../flows/model";
import "./ReviewDetail.css";

/** What a board action asked of the review interface, tied to the revision it was clicked on. */
export interface ReviewIntent { kind: "start" | "update" | "view" | "answer"; baseSha: string; headSha: string }

function pinnedPlanSummary(run: DeskRun) {
  const plan = run.reviewerProgress?.planSummary;
  return plan?.baseSha === run.baseSha && plan.headSha === run.headSha ? plan : undefined;
}

function latestTerminalPlanRun(runs: readonly DeskRun[]) {
  return runs.filter(run => (run.state === "completed" || run.state === "partial") && !reviewIsArchived(run) &&
      (pinnedPlanSummary(run) || (run.options?.orchestrator === false && run.pullRequestScope)))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];
}

/** The launch form for one PR's current range: it refuses a range that moved since the form opened. */
export function RunLaunchDialog({ cwd, subject, card, stale, models, flows, defaultFlow, runCommand, onRunSnapshot, onStarted, onClose }: {
  cwd: string;
  subject: DeskRunKey;
  card: ReviewCard;
  /** The PR revision is known to have moved since the card was read. */
  stale: boolean;
  models: readonly ReviewLaunchModel[];
  flows: readonly FlowCard[];
  defaultFlow?: string | undefined;
  runCommand: typeof reviewRun;
  onRunSnapshot?: RunObserver | undefined;
  /** Re-reads the attempts once the start is confirmed; its outcome is not used. */
  onStarted: () => Promise<unknown>;
  onClose: ReviewLaunchDialogProps["onClose"];
}) {
  return <ReviewLaunchDialog models={models} flows={flows} defaultFlow={defaultFlow}
    fixedTarget={{ repo: subject.repo, repositoryId: subject.repositoryId, viewer: subject.viewer, card }}
    onApply={async (key, revision, options) => {
      if (card.state !== "open" || stale || !sameRange(card, revision)) {
        throw new Error("The PR revision changed. Refresh the board and open the launch form again.");
      }
      const snapshot = await runCommand(cwd, key, { kind: "start", ...revision, options });
      // A v3 start is a turn in a session (startedSessionId); a v2 start is a confirmed attempt (startedRunId).
      if (!snapshot.startedSessionId && (!snapshot.startedRunId || !snapshot.runs.some(run => run.id === snapshot.startedRunId))) {
        throw new Error("The selected Keryx CLI did not confirm the new review attempt.");
      }
      onRunSnapshot?.(key, revision, snapshot);
      await onStarted();
    }}
    onClose={onClose} />;
}

interface Props {
  cwd: string;
  subject: DeskRunKey;
  card: ReviewCard;
  reviewIntent?: ReviewIntent | undefined;
  /**
   * The Review's current attempt ran in a session and its facts came from review.json. `result` shows those facts
   * until the attempt `runId` is finished in the desk-run history: from then on that attempt is shown instead, since
   * it carries the report and the publication.
   */
  sessionReview?: { state: ReviewState; behind: boolean; runId: string; result: ReactNode } | undefined;
  savedResult?: ReactNode;
  flow?: FlowCard | undefined;
  projectFlows?: readonly FlowCard[] | undefined;
  reviewModels?: readonly ReviewLaunchModel[] | undefined;
  runCommand?: typeof reviewRun | undefined;
  publishCommand?: typeof reviewPublish | undefined;
  onRunSnapshot?: RunObserver | undefined;
  onAccessLost?: ((reason: string) => void) | undefined;
  onOpenReviewSession?: ((key: DeskRunKey, run: DeskRun) => Promise<void>) | undefined;
  onOpenFlow?: ((dir: string) => void) | undefined;
  /** Stops a session attempt's turn (the composer's Stop for that session), never `desk-run cancel`. */
  onStopSession?: ((sessionId: string) => Promise<void>) | undefined;
  /** Re-reads the list the card came from; offered when the PR revision moved. */
  onRefreshBoard?: (() => void) | undefined;
  /** The review moved to Sessions: the surrounding panel closes. */
  onLeave?: (() => void) | undefined;
  /** The board action's intent was taken (acted on or dropped); the caller must not hand it over again. */
  onIntentConsumed?: (() => void) | undefined;
  /** Shown between the primary action and the latest attempt (the Review panel puts its rounds here). */
  children?: ReactNode;
}

/**
 * The Keryx review interface of one PR's current range: the primary action, run history, the latest
 * attempt with its report, answers, cancel, continue, publication and lifecycle actions, and the launch form.
 */
export function ReviewWorkspace({ cwd, subject: target, card, reviewIntent, sessionReview, savedResult, flow, projectFlows, reviewModels, runCommand = reviewRun, publishCommand, onRunSnapshot, onAccessLost, onOpenReviewSession, onOpenFlow, onStopSession, onRefreshBoard, onLeave, onIntentConsumed, children }: Props) {
  const toast = useToast();
  // The run hook re-reads whenever its key changes identity, so the key follows the target's fields.
  const { repo, repositoryId, viewer, number } = target;
  const subject = useMemo(() => ({ repo, repositoryId, viewer, number }), [repo, repositoryId, viewer, number]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [launchCard, setLaunchCard] = useState<ReviewCard | null>(null);
  const initialLaunch = useRef(reviewIntent);
  const intentConsumed = useRef(onIntentConsumed);
  intentConsumed.current = onIntentConsumed;
  const loadAttempt = useCallback(async (id: string) => {
    const history = await runCommand(cwd, subject, { kind: "status", id });
    return history.runs.find(run => run.id === id);
  }, [cwd, subject, runCommand]);
  const local = useReviewRuns(cwd, subject, card.baseSha, card.headSha, true, runCommand, onRunSnapshot, onAccessLost);
  const syncRuns = local.request;
  function openManagedRun(id: string) {
    const run = local.runs.find(item => item.id === id);
    if (!onOpenReviewSession || !run?.sessionId) {
      setSessionId(id);
      return;
    }
    void onOpenReviewSession(subject, run).then(() => onLeave?.(), reason => {
      if (mounted.current) toast({ level: "error", title: "Could not open the review in Sessions", detail: errMessage(reason) });
    });
  }
  const lifecycle = useCallback<ReviewLifecycleCommand>(async action => {
    const snapshot = await runCommand(cwd, subject, action);
    if (action.kind === "decide") {
      onRunSnapshot?.(subject, { baseSha: card.baseSha, headSha: card.headSha }, snapshot);
      if (action.decision === "delete") setSessionId(current => current === action.id ? null : current);
      await syncRuns({ kind: "status" });
    }
    return snapshot;
  }, [cwd, subject, runCommand, onRunSnapshot, card.baseSha, card.headSha, syncRuns]);
  const session = sessionId && local.runs.find(run => run.id === sessionId);
  const active = local.runs.find(run => runActive(run) && sameRange(run, card));
  const badge = local.review?.localReview;
  const sessionState = sessionReview?.state;
  const sessionBehind = !!sessionReview && (sessionReview.behind || !!badge?.outdated);
  const sessionActive = sessionState === "running" || (sessionBadge(badge) && !!badge?.active);
  const sessionReady = !sessionBehind && (sessionState === "ready" || sessionState === "published" || (sessionBadge(badge) && !!badge?.ready));
  const sessionInterrupted = sessionState === "interrupted" || badge?.runState === "interrupted";
  const sessionOwnsAction = sessionActive || sessionReady || sessionInterrupted;
  const sessionRun = sessionReview && local.runs.find(run => run.id === sessionReview.runId && runFinished(run) && !!run.result && !reviewIsArchived(run));
  useEffect(() => { if (sessionOwnsAction) setLaunchCard(null); }, [sessionOwnsAction]);
  const action = launchAction(local.runs, card);
  const startNewRound = !action.open && (sessionState === "time_expired" || sessionBehind);
  const planRun = active ?? (!local.runs.some(runActive) ? latestTerminalPlanRun(local.runs) : undefined);
  const planRunIsCurrent = planRun !== undefined && planRun === active;
  const questions = active ? pendingManualQuestions(active) : [];
  const associatedFlowId = local.runs.find(run => sameRange(run, card))?.options?.flowId;
  const associatedFlow = associatedFlowId ? projectFlows?.find(candidate => candidate.id === associatedFlowId) : flow;
  const revisionChanged = local.staleRange;
  // The control that opened the publish dialog belongs to an attempt the update may replace; focus then goes here.
  const latestHeading = useRef<HTMLHeadingElement>(null);
  const [focusLatest, setFocusLatest] = useState(0);
  useEffect(() => {
    const focused = document.activeElement;
    // Only focus that was lost moves: a user who moved on while the start ran keeps their place.
    if (focusLatest && (!focused || focused === document.body)) latestHeading.current?.focus();
  }, [focusLatest]);
  /**
   * «Catch up round» in a head-moved publish dialog (flow 566, R1/R3): a new pass of the same, unpublished round on the
   * PR's current head, with the round's settings except automatic publication. In the app the pass is a turn in the
   * round's session when it has one, else a background `keryx review catch-up`. The range is the board's when the
   * board has seen the head; otherwise none is sent and the CLI takes the PR's current one, never the reviewed
   * attempt's base (C2). A board that has not seen the push is re-read once the pass started, or when the head already
   * has an attempt, so the panel follows the new range.
   */
  const catchUpRound = useCallback((reviewed: DeskRun, currentHead: string) => {
    if (sessionActive) {
      toast({ level: "info", title: "A review is already running in its session." });
      return;
    }
    const boardBehind = card.headSha !== currentHead;
    // Any attempt on the target head, in whatever state and whatever the board shows, is shown instead of a second one.
    const covering = local.runs.filter(run => run.source !== "existing" && !reviewIsArchived(run) && run.headSha === currentHead &&
      (boardBehind || run.baseSha === card.baseSha));
    const existing = covering.find(runActive) ?? covering[0];
    if (existing) {
      const latest = existing.id === latestAttempt(local.runs, card)?.id;
      setSessionId(latest ? null : existing.id);
      if (latest) setFocusLatest(n => n + 1);
      toast({ level: "info", title: `Commit ${currentHead.slice(0, 7)} already has a review attempt`, body: "Showing it instead of starting another." });
      if (boardBehind) onRefreshBoard?.();
      return;
    }
    setSessionId(null);
    // The runner (App: review/updateRound.ts) keeps the round's settings without automatic publication and refuses as
    // `keryx review catch-up` does (src/review/review-catch-up.ts): a published round, a later pass, a base-only move.
    void local.request({ kind: "catch-up", id: reviewed.id, ...(!boardBehind && { baseSha: card.baseSha, headSha: currentHead }) })
      .then(outcome => {
        if (outcome === "done" && mounted.current) setFocusLatest(n => n + 1);
        if (outcome === "done" && boardBehind) onRefreshBoard?.();
        // The button is disabled while another action runs; this covers a click that raced it.
        if (outcome === "skipped") toast({ level: "info", title: "Catch-up did not start", body: "Another action of this review is still running. Try again when it finishes." });
      });
  }, [card, sessionActive, local.runs, local.request, onRefreshBoard, toast]);
  const publication = { cwd, target: subject, url: card.url, publishCommand, onCatchUp: catchUpRound };
  const stopSession = onStopSession ? (id: string) => {
    void onStopSession(id).then(() => local.request({ kind: "status" }), reason => {
      if (mounted.current) toast({ level: "error", title: "Could not stop the review", detail: errMessage(reason) });
    });
  } : undefined;
  const start = useCallback(() => {
    if (sessionOwnsAction || local.review?.unavailable) return;
    if (reviewModels) setLaunchCard(card);
    else void local.request({ kind: "start", baseSha: card.baseSha, headSha: card.headSha });
  }, [sessionOwnsAction, reviewModels, card, local.review?.unavailable, local.request]);
  // A board action is tied to the clicked revision, and consumed once after status resolves.
  // The backend validates this same range again before admitting the run.
  useEffect(() => {
    const next = initialLaunch.current;
    if (!next) return;
    if (local.error || ((next.kind === "start" || next.kind === "update") && (card.state !== "open" || revisionChanged)) ||
      next.baseSha !== card.baseSha || next.headSha !== card.headSha) {
      initialLaunch.current = undefined;
      intentConsumed.current?.();
      return;
    }
    if (!local.loaded) return;
    initialLaunch.current = undefined;
    intentConsumed.current?.();
    if (next.kind === "answer" && action.sessionId && local.runs.some(run => run.id === action.sessionId && sameRange(run, card) && pendingManualQuestions(run).length > 0)) {
      setSessionId(action.sessionId);
    } else if ((next.kind === "start" || next.kind === "update") && !action.open) {
      start();
    }
  }, [action.open, action.sessionId, card, local.runs, local.error, local.loaded, start, revisionChanged]);

  function answerQuestion(id: string, questionId: string, answer: string) {
    void local.request({ kind: "answer", id, questionId, answer });
  }
  function launch() {
    if (startNewRound) start();
    else if (action.sessionId) setSessionId(action.sessionId);
    else if (action.open) latestHeading.current?.focus();
    else start();
  }

  return <div className="review-workspace-block" aria-busy={local.working}>
    <div className="sheet-actions review-detail-actions">
      {!sessionOwnsAction && card.state === "open" && <Button size="sm" variant="primary" onClick={launch}
        disabled={local.working || !local.loaded || ((startNewRound || !action.open) && (revisionChanged || local.review?.open === false || local.review?.unavailable))}>
        {local.working ? "Updating review…" : !local.loaded && !local.error ? "Checking review…" : startNewRound ? (sessionBehind ? "New review round" : "Start new round") : action.label}
      </Button>}
      {!sessionOwnsAction && card.state === "open" && action.retry && <Button size="sm" onClick={start}
        disabled={local.working || !local.loaded || revisionChanged || local.review?.open === false || local.review?.unavailable}>Retry review</Button>}
      <ReviewRunHistory runs={local.runs} onSelect={setSessionId} />
    </div>
    {associatedFlow ? (onOpenFlow ? <button className="link-btn review-associated-flow" onClick={() => onOpenFlow(associatedFlow.dir)}>Flow #{associatedFlow.id} · {associatedFlow.title}</button>
      : <span className="review-associated-flow">Flow #{associatedFlow.id} · {associatedFlow.title}</span>)
      : associatedFlowId && <span className="review-associated-flow">Flow #{associatedFlowId}</span>}
    {revisionChanged && <Banner tone="warn" role="status">
      <span>The PR revision changed. Refresh to load the latest range.</span>
      {onRefreshBoard && <Button size="sm" onClick={onRefreshBoard}>Refresh</Button>}
    </Banner>}
    {local.review?.unavailable && <Banner tone="warn" as="p" role="alert">The local review status could not be read. Refresh runs before starting a round.</Banner>}
    {planRun && <ReviewPlanSummary data={{
      title: planRunIsCurrent ? (card.title || planRun.pullRequestTitle || `${target.repo} #${target.number}`)
        : (planRun.pullRequestTitle || `${target.repo} #${target.number}`),
      headSha: planRun.headSha,
      ...(planRunIsCurrent && card.changeStats && { changeStats: card.changeStats }),
      ...reviewPlanEvidence(pinnedPlanSummary(planRun), planRun.pullRequestScope),
      ...(planRun.options?.orchestrator === false && { singleReviewer: true }),
      stage: planRun.phase,
      runState: planRun.state,
      ...(planRun.reviewerProgress && { assignmentProgress: planRun.reviewerProgress }),
      ...(planRunIsCurrent && questions.length > 0 && { operatorStep: planRun.reason || "Reply to the requested review context." }),
    }} />}
    {local.ledger && <ReviewFindingsLedger ledger={local.ledger} />}
    {children}
    {sessionReview && !sessionRun ? sessionReview.result : <ReviewRuns headingRef={latestHeading} attempt={sessionRun} savedResult={savedResult} publication={publication} onAnswer={answerQuestion} onOpenSession={openManagedRun} card={card} {...local} loadAttempt={loadAttempt} onAccessLost={onAccessLost}
      onCancel={id => void local.request({ kind: "cancel", id })} onStopSession={stopSession}
      onLifecycle={lifecycle}
      onRefresh={() => void local.request({ kind: "status" })} />}
    {session && <ReviewRunDialog
      {...(onOpenReviewSession && session.sessionId && {
        onOpenWorkspace: async () => {
          await onOpenReviewSession(subject, session);
          setSessionId(null);
          onLeave?.();
        },
      })} key={session.id} publication={publication} run={session} card={card} working={local.working} activity={local.activity}
      error={local.error} loadAttempt={loadAttempt} onAccessLost={onAccessLost} onClose={() => setSessionId(null)}
      onCancel={id => void local.request({ kind: "cancel", id })} onStopSession={stopSession}
      onLifecycle={lifecycle}
      onRefresh={() => void local.request({ kind: "status" })}
      onAnswer={answerQuestion} />}
    {!sessionOwnsAction && launchCard && reviewModels && <RunLaunchDialog cwd={cwd} subject={subject} card={launchCard} stale={revisionChanged}
      models={reviewModels} flows={projectFlows ?? []} defaultFlow={[associatedFlow, flow].find(item => item && takesWork(item))?.id} runCommand={runCommand}
      onRunSnapshot={onRunSnapshot} onStarted={() => local.request({ kind: "status" })} onClose={() => setLaunchCard(null)} />}
  </div>;
}
