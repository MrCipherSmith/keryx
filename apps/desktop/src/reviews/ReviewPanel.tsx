import { Banner } from "../components/Status";
import { Button, IconButton } from "../components/Button";
import type { DeskRevision, DeskRun, DeskRunKey, DeskRunState } from "../../../../src/review/desk-run-types";
import { attemptRoundLabel, type ReviewAttemptSummary, type ReviewRound, type ReviewSummary } from "../../../../src/review/review-entity";
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toasts";
import { absoluteTime, errMessage, relativeTime } from "../lib/format";
import type { FlowCard, openExternal } from "../platform/commands";
import { reviewRun as defaultReviewRun, type reviewRun } from "../platform/reviewRuns";
import { openReviewLink, ReviewBrowserLink } from "../review/ReviewBrowserLink";
import { PanelResizer } from "../review/PanelResizer";
import type { ReviewLaunchModel } from "../review/ReviewLaunchDialog";
import { ReviewPublishDialog, type reviewPublish } from "../review/ReviewPublishDialog";
import { prFlows } from "../review/prWork";
import type { ReviewCard } from "../review/types";
import { SavedReviewFacts } from "../review/ReviewOutcome";
import { attemptPrRound, unavailableReviewModelMessage, unavailableReviewModels } from "../review/reviewTurn";
import type { DeskReviewOptions } from "../../../../src/review/desk-run-options";
import { ReviewWorkspace, type ReviewIntent } from "../review/ReviewWorkspace";
import { RestartReviewDialog } from "../review/RestartReviewDialog";
import { canContinueSessionReview, canRestartSessionReview } from "../review/sessionReviewControl";
import type { RunObserver } from "../review/useReviewRuns";
import { fixFindingsPrompt, type FixFindingsFlow, fixFindingsTarget, freshnessLabel, isBehind, publicationLabel, reviewDisplayFacts, reviewedCommit, passModeLabel, reviewNextAction, roundLabel, roundPasses, reviewTitle, SOURCE_LABEL } from "./model";

const ATTEMPT_STATE: Record<DeskRunState, string> = {
  queued: "Queued", running: "Running", cancelling: "Stopping", completed: "Completed", partial: "Partial",
  blocked: "Blocked", failed: "Failed", cancelled: "Cancelled", skipped: "Skipped", budget: "Budget reached",
};

const short = (sha: string) => sha.slice(0, 7) || "unknown";
const attemptAnchor = (scope: string, id: string) => `${scope}-attempt-${id}`;

interface AttemptContext {
  currentRange?: DeskRevision | null | undefined;
  onOpenOriginSession?: ((id: string) => Promise<void>) | undefined;
}

function Attempt({ attempt, scope, known, interrupted, currentRange, onOpenOriginSession }: AttemptContext & { interrupted: boolean; attempt: ReviewAttemptSummary; scope: string; known: ReadonlySet<string> }) {
  const state = interrupted ? "Interrupted" : attempt.awaitingAnswer && attempt.state === "running" ? "Awaiting your answer" : ATTEMPT_STATE[attempt.state] ?? attempt.state;
  const previous = attempt.previousRunId;
  return <li id={attemptAnchor(scope, attempt.id)} tabIndex={-1} className="review-round-attempt">
    <strong>{state}</strong>
    <span>{attempt.coverage ? `Coverage ${attempt.coverage}` : "Coverage unconfirmed"}</span>
    <time dateTime={attempt.createdAt} title={absoluteTime(attempt.createdAt)}>{relativeTime(attempt.createdAt)}</time>
    <span className="mono" title={attempt.id}>Run {attempt.id.slice(0, 8)}</span>
    {previous && (known.has(previous)
      ? <button type="button" className="link-btn" aria-label={`after ${previous.slice(0, 8)} — go to the attempt this one follows`}
        onClick={() => document.getElementById(attemptAnchor(scope, previous))?.focus()}>after {previous.slice(0, 8)}</button>
      : <span className="mono" title={previous}>after {previous.slice(0, 8)}</span>)}
    <details>
      <summary>View saved attempt</summary>
      <SavedReviewFacts attempt={attempt} currentRange={currentRange} onOpenOriginSession={onOpenOriginSession} originLabel="Open originating session" />
    </details>
  </li>;
}

function Rounds({ rounds, interruptedId, currentRange, onOpenOriginSession }: AttemptContext & { rounds: ReviewRound[]; interruptedId?: string | undefined }) {
  const scope = useId();
  const known = useMemo(() => new Set(rounds.flatMap(round => round.attempts.map(attempt => attempt.id))), [rounds]);
  return <section className="review-rounds" aria-label="Rounds">
    <h3>Rounds</h3>
    <ol>{rounds.map(round => {
      // A round holds one pass per head it reviewed before publication (flow 566): the round reads as its last pass.
      const passes = roundPasses(round.attempts);
      const last = passes.at(-1);
      const head = last?.headSha ?? round.headSha;
      return <li key={round.number} className="review-round">
      <div className="review-round-head">
        <strong>Round {round.prRound ?? round.number}{passes.length > 1 && last ? ` · pass ${last.pass}` : ""}</strong>
        <span className="mono" title={`${round.baseSha} → ${head}`}>{short(round.baseSha)} → {short(head)}</span>
        <span>{round.attempts.length === 1 ? "1 attempt" : `${round.attempts.length} attempts`}</span>
      </div>
      {passes.length > 1 && <ol className="review-round-passes" aria-label={`Passes of round ${round.prRound ?? round.number}`}>{passes.map(pass =>
        <li key={pass.pass}>
          <strong>Pass {pass.pass}</strong>
          <span className="mono" title={`${pass.baseSha} → ${pass.headSha}`}>{short(pass.baseSha)} → {short(pass.headSha)}</span>
          {pass.passMode && <span className="review-pass-mode">{passModeLabel(pass.passMode)}</span>}
          {pass.launchMode && <span title="Launch mode">{pass.launchMode === "auto" ? "Auto" : "Manual"}</span>}
          <span>{pass.coverage ? `Coverage ${pass.coverage}` : "Coverage unconfirmed"}</span>
        </li>)}</ol>}
      <ul>{round.attempts.map(attempt => <Attempt interrupted={attempt.id === interruptedId} key={attempt.id} attempt={attempt} scope={scope} known={known}
        currentRange={currentRange} onOpenOriginSession={onOpenOriginSession} />)}</ul>
    </li>;
    })}</ol>
  </section>;
}

interface Props {
  cwd: string;
  target: Omit<DeskRunKey, "number">;
  review: ReviewSummary;
  reviewIntent?: ReviewIntent | undefined;
  flows?: readonly FlowCard[] | undefined;
  reviewModels?: readonly ReviewLaunchModel[] | undefined;
  runCommand?: typeof reviewRun | undefined;
  publishCommand?: typeof reviewPublish | undefined;
  onRunSnapshot?: RunObserver | undefined;
  onAccessLost?: ((reason: string) => void) | undefined;
  onOpenOriginSession?: ((sessionId: string) => Promise<void>) | undefined;
  /** Resumes an interrupted round, or continues a paused (stopped) session round, in its session. */
  onResumeReview?: ((key: DeskRunKey, review: ReviewSummary) => Promise<void>) | undefined;
  /** Stops a running session review's turn (the composer's Stop for that session). */
  onStopSessionReview?: ((sessionId: string) => Promise<void>) | undefined;
  /** Abandons the current session round (`state open --fresh`) and starts a fresh one on the same revision. */
  /** `options`: the restart's launch settings as the Restart dialog left them (its round limit); else the attempt's. */
  onRestartReview?: ((key: DeskRunKey, review: ReviewSummary, attempt: ReviewAttemptSummary, options?: DeskReviewOptions) => Promise<void>) | undefined;
  onCheckReviewRouting?: ((sessionId: string) => Promise<void>) | undefined;
  onOpenReviewSession?: ((key: DeskRunKey, run: DeskRun) => Promise<void>) | undefined;
  onOpenFlow?: ((dir: string) => void) | undefined;
  /**
   * "Fix findings" on the viewer's own PR: the PR card, the prompt to prefill in its bound session (never sent) and the
   * prompt for a fix round of the PR's Flow, for the caller that knows the PR has one.
   */
  onFixFindings?: ((card: ReviewCard, prompt: string, fixRoundPrompt: (flow: FixFindingsFlow) => string) => void) | undefined;
  /** Runs `keryx review doctor --pr <this pull request>` in a terminal tab. */
  onDiagnose?: ((repo: string, number: number) => void) | undefined;
  onRefresh: () => void;
  /** The board action's intent was taken by the review interface. */
  onIntentConsumed?: (() => void) | undefined;
  onClose: () => void;
  /** The panel width, which the left-edge handle changes through `onResize`. */
  width?: number | undefined;
  onResize?: ((width: number) => void) | undefined;
  /** Opens the PR outside the app; defaults to the system browser. */
  openBrowser?: typeof openExternal | undefined;
}

/** One Review: its state, rounds timeline and the review interface of the PR's current range. */
export function ReviewPanel({ cwd, target, review, reviewIntent, flows, reviewModels, runCommand, publishCommand, onRunSnapshot, onAccessLost, onOpenOriginSession, onResumeReview, onStopSessionReview, onRestartReview, onCheckReviewRouting, onOpenReviewSession, onOpenFlow, onFixFindings, onDiagnose, onRefresh, onIntentConsumed, onClose, width = 560, onResize, openBrowser = openReviewLink }: Props) {
  const panelId = useId();
  const toast = useToast();
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const pane = panel.current;
    closeButton.current?.focus();
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pane?.contains(document.activeElement) && before?.isConnected) before.focus();
    };
  }, []);
  // The app blocks navigation away from itself, so the link is handed to the system browser.
  const openPullRequestLink = useCallback((url: string) => {
    void openBrowser(url).catch(cause => {
      if (mounted.current) toast({ level: "error", title: "Could not open link", detail: errMessage(cause) });
    });
  }, [openBrowser, toast]);
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const resumePending = useRef(false);
  const { card } = review;
  const subject = useMemo(() => ({ ...target, number: review.number }), [target, review.number]);
  async function resume() {
    if (!onResumeReview || resumePending.current) return;
    resumePending.current = true;
    setResuming(true);
    setResumeError("");
    try {
      await onResumeReview(subject, review);
      onRefresh();
    } catch (cause) {
      if (mounted.current) {
        setResumeError(errMessage(cause));
        onRefresh();
      }
    } finally {
      resumePending.current = false;
      if (mounted.current) setResuming(false);
    }
  }
  const flow = useMemo(() => card && flows ? prFlows(card, flows, [])[0] : undefined, [card, flows]);
  const { attempt: current, findings, state } = reviewDisplayFacts(review);
  const missingModels = unavailableReviewModels(current?.pendingModels ?? [], reviewModels);
  const publication = publicationLabel(review);
  const freshness = freshnessLabel(review.freshness);
  const facts = current && <SavedReviewFacts key={current.id} attempt={current} currentRange={card} onOpenOriginSession={onOpenOriginSession} />;
  // A session review's controls: Stop while its turn runs, Continue for a paused round, Restart (a fresh round) on the same revision.
  const [stopping, setStopping] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const stopSessionId = review.state === "running" && current?.source === "session" ? current.sessionId ?? review.sessionId : undefined;
  const canContinue = !!onResumeReview && canContinueSessionReview(review, current);
  const restartAttempt = onRestartReview && canRestartSessionReview(review, current) ? current : undefined;
  async function stop() {
    if (!onStopSessionReview || !stopSessionId || stopping) return;
    setStopping(true);
    setResumeError("");
    try {
      await onStopSessionReview(stopSessionId);
    } catch (cause) {
      if (mounted.current) setResumeError(errMessage(cause));
    } finally {
      if (mounted.current) setStopping(false);
      onRefresh();
    }
  }
  const restartButton = restartAttempt && <Button type="button" disabled={resuming || restarting} onClick={() => setRestarting(true)}>Restart review</Button>;
  const sessionResult = current?.source === "session" ? <section className="desk-runs" aria-label="Latest Keryx review">
    <header className="desk-run-head"><h3>Latest review</h3>
      <div className="review-action-row">
        {onStopSessionReview && stopSessionId && <Button type="button" className="review-icon-action" aria-label="Stop review" title="Stop review"
          disabled={stopping} onClick={() => void stop()}><Icon name="stop" /></Button>}
        <Button type="button" className="review-icon-action" aria-label="Refresh runs" title="Refresh runs" onClick={onRefresh}><Icon name="refresh" /></Button>
      </div>
    </header>
    {review.state === "time_expired" && <p className="review-detail-muted">The round reached its time limit. Start a new round to continue reviewing this pull request.</p>}
    <dl className="desk-run-facts">
      <dt>Session round</dt><dd>{attemptRoundLabel(current)} · {state}</dd>
    </dl>
    {facts}
  </section> : null;
  const fix = onFixFindings ? fixFindingsTarget(review, target.viewer) : null;
  // The primary action for the pull request's current head (flow 566): catch the round up, publish it, wait for the
  // author, or open a new round. It names a run-store attempt of the latest round; a review.json round id is not one.
  const next = reviewNextAction(review);
  const nextAttempt = review.rounds[0]?.attempts.find(attempt => /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(attempt.id));
  const [nextWorking, setNextWorking] = useState(false);
  const [publishing, setPublishing] = useState<string | null>(null);
  async function roundStep(kind: "catch-up" | "new-round") {
    if (!card || nextWorking) return;
    setNextWorking(true);
    setResumeError("");
    try {
      const run = runCommand ?? defaultReviewRun;
      await (kind === "catch-up"
        ? run(cwd, subject, { kind: "catch-up", ...(nextAttempt && { id: nextAttempt.id }), baseSha: card.baseSha, headSha: card.headSha })
        : run(cwd, subject, { kind: "advance", id: nextAttempt!.id, baseSha: card.baseSha, headSha: card.headSha }));
    } catch (cause) {
      if (mounted.current) setResumeError(errMessage(cause));
    } finally {
      if (mounted.current) setNextWorking(false);
      onRefresh();
    }
  }
  const nextStep = card && next && <div className="review-next-step review-action-row" role="group" aria-label="Next step">
    {next === "catch-up" && <>
      <span>The pull request moved to <code title={card.headSha}>{short(card.headSha)}</code>; the round is not published yet.</span>
      <Button type="button" variant="primary" disabled={nextWorking} onClick={() => void roundStep("catch-up")}>Catch up round</Button>
    </>}
    {next === "publish" && nextAttempt && <>
      <span>The round reviews the current head.</span>
      <Button type="button" variant="primary" aria-haspopup="dialog" onClick={() => setPublishing(nextAttempt.id)}>Publish</Button>
    </>}
    {next === "awaiting-author" && <span role="status"><strong>Awaiting author</strong> · The round was {review.publication}; a new round opens after the author pushes or requests a review again.</span>}
    {next === "new-round" && <>
      <span>The author pushed <code title={card.headSha}>{short(card.headSha)}</code> after the round was {review.publication}.</span>
      <Button type="button" variant="primary" disabled={nextWorking || !nextAttempt} title={nextAttempt ? undefined : "Refresh the Review to start a new round."}
        onClick={() => void roundStep("new-round")}>New round</Button>
    </>}
  </div>;
  return <aside ref={panel} id={panelId} className="side-panel review-detail-panel review-panel" style={{ width }} aria-label={`Review of pull request #${review.number}`}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !(event.target as Element).closest('[role="dialog"]')) {
        event.preventDefault();
        onClose();
      }
    }}>
    {onResize && <PanelResizer panel={panel} panelId={panelId} width={width} label="Resize review details" onResize={onResize} />}
    <header className="sheet-head">
      <div className="sheet-head-row">
        <span className="flow-id">{target.repo} #{review.number}</span>
        <span className="grow" />
        {fix && onFixFindings && <Button type="button" size="sm" aria-label={`Fix findings of pull request #${review.number}`}
          onClick={() => onFixFindings(fix.card, fixFindingsPrompt(review, target, fix), flow => fixFindingsPrompt(review, target, fix, flow))}>Fix findings</Button>}
        {onDiagnose && <Button type="button" size="sm" aria-label={`Diagnose review of pull request #${review.number}`}
          title="Run keryx review doctor for this pull request in a terminal tab" onClick={() => onDiagnose(target.repo, review.number)}>Diagnose</Button>}
        {card && <ReviewBrowserLink className="btn review-icon-action review-pr-link" url={card.url} label="Open pull request" onOpen={openPullRequestLink}><Icon name="external" /></ReviewBrowserLink>}
        <IconButton ref={closeButton} onClick={onClose} label="Close review"><Icon name="x" size={16} /></IconButton>
      </div>
      <h2 className="sheet-title">{reviewTitle(review)}</h2>
      <div className="review-detail-meta review-panel-facts">
        <strong>{state}</strong>
        <span>Round {roundLabel(review)}</span>
        <span className="mono">{reviewedCommit(review)}</span>
        {freshness && <span>{freshness}</span>}
        {findings && <span>{findings}</span>}
        {publication && <span>{publication}</span>}
        <span>{SOURCE_LABEL[review.source] ?? review.source}</span>
        {review.flowId && <span>Flow #{review.flowId}</span>}
        {review.tokens !== null && <span title="Total across all visible attempts">{review.tokens.toLocaleString()} tokens total</span>}
      </div>
    </header>
    <div className="sheet-body review-detail-body">
      {nextStep}
      {publishing && <ReviewPublishDialog cwd={cwd} target={subject} id={publishing} command={publishCommand} onAccessLost={onAccessLost}
        onDecision={onRefresh} onClose={() => setPublishing(null)} />}
      {resumeError && <Banner role="alert" tone="warn" as="p">{resumeError}</Banner>}
      {review.state !== "interrupted" && (canContinue || restartAttempt) && <Banner tone="warn" role="status">
        <span><strong>Action required</strong> · {canContinue
          ? "This round is paused. Continue it in its original session, or restart it as a fresh round."
          : "This round is not running. Restart it as a fresh round on the same revision."}</span>
        {canContinue && <Button type="button" variant="primary" disabled={resuming || restarting} onClick={() => void resume()}>
          {resuming ? "Continuing…" : "Continue review"}
        </Button>}
        {restartButton}
      </Banner>}
      {restarting && restartAttempt && <RestartReviewDialog number={review.number} onClose={() => setRestarting(false)}
        options={restartAttempt.settings} prRound={attemptPrRound(restartAttempt)}
        onConfirm={async options => {
          await onRestartReview!(subject, review, restartAttempt, options);
          onRefresh();
        }} />}
      {review.state === "interrupted" ? <>
        <Banner tone="warn" role="status">
          <span>{card ? "Resume continues the saved round in its original session with its current permissions."
            : "This round was interrupted and its pull request could not be read. Refresh access before resuming."}</span>
          {!card && <Button type="button" size="sm" onClick={onRefresh}>Refresh pull request access</Button>}
          {onResumeReview && card && <Button type="button" variant="primary" disabled={resuming || restarting} onClick={() => void resume()}>
            {resuming ? "Resuming…" : "Resume review"}
          </Button>}
          {restartButton}
        </Banner>
        {card && missingModels.length > 0 && <Banner tone="warn">
          <span>{unavailableReviewModelMessage(missingModels)}</span>
          {onCheckReviewRouting && review.sessionId && <Button type="button" size="sm" onClick={() => {
            void onCheckReviewRouting(review.sessionId!).catch(error => { if (mounted.current) setResumeError(errMessage(error)); });
          }}>Check model routing</Button>}
        </Banner>}
        <Rounds rounds={review.rounds} interruptedId={review.runId} currentRange={card} onOpenOriginSession={onOpenOriginSession} />
      </> : card ? <ReviewWorkspace key={JSON.stringify([target.repositoryId, target.viewer, review.number, card.baseSha, card.headSha])} cwd={cwd} subject={subject} card={card}
        sessionReview={sessionResult && current ? { state: review.state, behind: isBehind(review.freshness), runId: current.id, result: sessionResult } : undefined}
        savedResult={(review.state === "ready" || review.state === "published") && facts}
        reviewIntent={reviewIntent} flow={flow} projectFlows={flows} reviewModels={reviewModels} runCommand={runCommand}
        publishCommand={publishCommand} onRunSnapshot={onRunSnapshot} onAccessLost={onAccessLost}
        onOpenReviewSession={onOpenReviewSession} onOpenFlow={onOpenFlow} onStopSession={onStopSessionReview} onRefreshBoard={onRefresh} onLeave={onClose} onIntentConsumed={onIntentConsumed}>
        <Rounds rounds={review.rounds} currentRange={card} onOpenOriginSession={onOpenOriginSession} />
      </ReviewWorkspace> : <>
        <Banner tone="warn" role="status">
          <span>GitHub did not return this pull request, so its current range is unknown. Refresh the Reviews list to try again.</span>
          <Button size="sm" onClick={onRefresh}>Refresh</Button>
        </Banner>
        <Rounds rounds={review.rounds} currentRange={card} onOpenOriginSession={onOpenOriginSession} />
        {sessionResult}
      </>}
    </div>
  </aside>;
}
