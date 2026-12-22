import { Badge } from "../components/Status";
import { Button } from "../components/Button";
import { useCallback, useEffect, useRef, useState } from "react";
import { canContinueDeskRun, type CoordinatorEvent, type DeskRevision, type DeskReviewOptions, type DeskRun } from "../../../../src/review/desk-run-types";
import { canContinueSessionAttempt, canContinueSessionRun, canRestartSavedRound, canRestartSessionRun, canStopSessionRun, isAbandonedAttempt, savedRoundDeadline } from "./sessionReviewControl";
import { RestartReviewDialog } from "./RestartReviewDialog";
import { absoluteTime, errMessage } from "../lib/format";
import { Icon } from "../components/Icon";
import { publishSessionReview, reviewRun, type ReviewRunAction } from "../platform/reviewRuns";
import { assertSessionReviewBudget, attemptPrRound, REVIEW_SESSION_BUSY } from "./reviewTurn";
import { pendingManualQuestions, ReviewProgress, RUN_STATE_LABEL, runStatusLabel } from "./ReviewProgress";
import { ReviewRunDialog } from "./ReviewRunDialog";
import type { reviewPublish } from "./ReviewPublishDialog";
import { ReviewQuestion } from "./ReviewQuestion";
import { ReviewTranscript } from "./ReviewTranscript";
import { ReviewPlanSummary, reviewPlanEvidence } from "./ReviewPlanSummary";
import { localVerdict, ReviewOutcome, SavedReviewFacts } from "./ReviewOutcome";
import { attemptRoundLabel, type ReviewAttemptSummary } from "../../../../src/review/review-entity";
import { passOf } from "../../../../src/review/update-round";
import { readRunStatus } from "./runPolling";
import { recentSessionReviewLinks, reviewCardGroup } from "./reviewPlacement";
import { runActive } from "./useReviewRuns";
import type { SessionReviewLink } from "./sessionReview";
import type { ReviewLifecycleCommand } from "./ReviewLifecycle";
import "./ReviewDetail.css";
import "./SessionReviewActivity.css";

const PASSIVE_FOLLOW = () => () => {};

/**
 * Where a session card's attempt is published. It carries no «Catch up round» of its own: the card adds one for the
 * session's current round when the app can catch it up (`onCatchUp`), whose runner reads the pull request's other
 * attempts and refuses as `keryx review catch-up` does.
 */
export function sessionReviewPublication(cwd: string, key: SessionReviewLink["key"]) {
  return { cwd, target: key, url: `https://github.com/${key.repo}/pull/${key.number}` };
}

/**
 * Sends a continue turn into the link's session (Desktop Review v3); false when the session refused it (busy). Continue
 * is a turn in the live session, never a new detached attempt (`review_run continue`).
 */
export type ContinueReviewTurn = (link: SessionReviewLink, note: string, deadline?: number) => boolean | Promise<boolean>;

const shortSha = (sha: string) => sha.slice(0, 7);

/**
 * The compact line of a round's card: round, verdict and finding counts, the parts a collapsed card keeps. A later pass
 * of the round (flow 566) adds its pass number and head: «Round N · pass M · <head>».
 */
export function compactSummary(run: DeskRun, round = run.round ?? 1): string {
  const parts = [`Round ${round}`];
  if (passOf(run) > 1) parts.push(`pass ${passOf(run)}`, shortSha(run.headSha));
  if (run.result?.verdict) parts.push(`verdict ${run.result.verdict}`);
  const findings = run.result?.findingsKnown === false ? undefined : run.result?.findings;
  if (findings) {
    const counts = (["blocker", "major", "minor", "info"] as const).filter(level => findings[level] > 0)
      .map(level => `${findings[level]} ${level}`);
    parts.push(counts.length ? counts.join(", ") : "no findings");
  }
  const tokens = run.usage?.total.totalTokens;
  if (tokens !== undefined) parts.push(`${tokens.toLocaleString("en-US")} tokens`);
  return parts.join(" · ");
}

/**
 * Whether a round's card belongs pinned above the composer: its round runs or waits on an answer, or it is the session's
 * current round and still needs the user (a paused round to continue, a finished one to publish or skip). A session
 * review whose turn ended before ingest is such a paused round: the store settles it as `partial` with no result, and
 * the next message in the session resumes it. An earlier round that was never published stays in the timeline with its
 * badge, so old rounds do not pile up above the composer; a round the user decided on (closed, archived) is history.
 */
export function reviewCardPinned(run: DeskRun, current: boolean, continuable: boolean): boolean {
  if (runActive(run) || pendingManualQuestions(run).length > 0) return true;
  if (!current) return false;
  const decided = !!run.decision && run.decision.action !== "restore";
  const sessionDraft = run.source === "session" && run.state === "partial" && !run.result && !decided && !isAbandonedAttempt(run);
  return run.publication === "pending" || sessionDraft || (continuable && (canContinueDeskRun(run) || canContinueSessionRun(run)));
}

/** Stops a session review's turn: the composer's Stop for `sessionId`, never `desk-run cancel`. */
export type StopSessionReview = (sessionId: string) => Promise<void>;

/** Restarts the card's review as a fresh round on its revision (`state open --fresh`), with the round's settings. */
export type RestartSessionReview = (link: SessionReviewLink, options?: DeskReviewOptions) => Promise<unknown>;

/** The colour of a round's state pill: live, needs the user, finished well, finished short, failed, or quiet. */
export function statusTone(run: DeskRun | null, awaitingAnswer: boolean): "active" | "warn" | "ok" | "danger" | "neutral" {
  if (!run || run.decision?.action === "archive" || run.closure === "closed") return "neutral";
  if (awaitingAnswer) return "warn";
  switch (run.state) {
    case "queued": case "running": case "cancelling": return "active";
    case "completed": return "ok";
    case "partial": case "blocked": case "budget": return "warn";
    case "failed": return "danger";
    default: return "neutral";
  }
}

/**
 * What a round's card keeps when it moves between the pinned slot and the timeline (a move mounts it anew): whether it
 * is expanded, its open dialog, the unsent Continue note and the last run it read. Keyed `sessionId:id`; the caller
 * holds one map for the window.
 */
export type ReviewCardMemory = Map<string, { expanded?: boolean; open?: boolean; guidance?: string; run?: DeskRun | null }>;

type RememberedField<K extends "expanded" | "open" | "guidance" | "run"> = Exclude<NonNullable<ReturnType<ReviewCardMemory["get"]>>[K], undefined>;

/** `useState` whose value outlives the component in `memory[key][field]`. */
function useRemembered<K extends "expanded" | "open" | "guidance" | "run">(memory: ReviewCardMemory | undefined, key: string, field: K,
  initial: RememberedField<K>) {
  const [value, setValue] = useState<RememberedField<K>>(() => (memory?.get(key)?.[field] as RememberedField<K> | undefined) ?? initial);
  const set = useCallback((next: RememberedField<K> | ((previous: RememberedField<K>) => RememberedField<K>)) => {
    setValue(previous => {
      const resolved = typeof next === "function" ? (next as (previous: RememberedField<K>) => RememberedField<K>)(previous) : next;
      if (memory) memory.set(key, { ...memory.get(key), [field]: resolved });
      return resolved;
    });
  }, [memory, key, field]);
  return [value, set] as const;
}

/**
 * A round action of `link`'s Review after the attempt `id`, on `revision`, the pull request's current range (undefined:
 * the runner reads it). «Catch up to <sha>»: a new pass of the same, unpublished round, a continuation turn in the
 * round's session (flow 566, R7). «New round»: the next round once the author answered the published one (R4).
 */
export type ReviewRoundAction = (link: SessionReviewLink, revision: DeskRevision | undefined, id: string) => Promise<unknown>;

/**
 * The last pass of `run`'s round among `runs` (flow 566): the attempt a card that follows the round shows. `run` itself
 * when no later pass exists; imported and withdrawn attempts never stand for a pass.
 */
export function roundLastPass(runs: readonly DeskRun[], run: DeskRun): DeskRun {
  if (run.round === undefined) return run;
  const later = runs.filter(item => item.source !== "existing" && item.decision?.action !== "delete" && item.decision?.action !== "archive" &&
    item.round === run.round && (run.reviewId === undefined || item.reviewId === run.reviewId) && passOf(item) > passOf(run));
  return later.sort((a, b) => passOf(b) - passOf(a) || b.createdAt.localeCompare(a.createdAt))[0] ?? run;
}

/** The pull request's current range and state, as a plain status read verifies it. */
interface PullRequestNow { baseSha: string; headSha: string; open: boolean }

/** Reports whether a round's card belongs pinned above the composer (running or waiting) or in the timeline. */
export type ReviewActiveChange = (id: string, active: boolean) => void;

/** Whether `link` may offer Continue: no newer link follows the same PR, account and range. */
export function continuableLink(all: readonly SessionReviewLink[], link: SessionReviewLink): boolean {
  const recent = recentSessionReviewLinks(all);
  const index = recent.findIndex(item => item.id === link.id && item.sessionId === link.sessionId);
  const newer = index < 0 ? [] : recent.slice(0, index);
  return !newer.some(next => next.key.repositoryId === link.key.repositoryId && next.key.number === link.key.number &&
    next.key.viewer.toLowerCase() === link.key.viewer.toLowerCase() && next.revision.headSha === link.revision.headSha &&
    next.revision.baseSha === link.revision.baseSha);
}

function currentReviewLink(all: readonly SessionReviewLink[], link: SessionReviewLink): boolean {
  const first = recentSessionReviewLinks(all).find(candidate => candidate.sessionId === link.sessionId && reviewCardGroup(candidate) === reviewCardGroup(link));
  return !first || first.id === link.id;
}

/**
 * The review cards of a session: one card per round (link), compact until expanded. `onActiveChange` tells the caller
 * where each card belongs: pinned above the composer while its round runs or waits, in the timeline once it finished.
 */
export function SessionReviewActivity({ cwd, links, allLinks = links, visible, pinned = false, onContinueTurn, onActiveChange, memory, onOpenInReviews, onDiagnose, onCatchUp, onNewRound, onStopSession, onRestartReview, runCommand = reviewRun, publishCommand }: {
  cwd: string; links: readonly SessionReviewLink[]; visible: boolean;
  /** Stop on a running session round's card and in its dialog. */
  onStopSession?: StopSessionReview | undefined;
  /** Restart on a round's card that is not running: abandons the round and starts a fresh one on the same revision. */
  onRestartReview?: RestartSessionReview | undefined;
  /** Every link of the session, newest first: decides which card may Continue. Defaults to `links`. */
  allLinks?: readonly SessionReviewLink[] | undefined;
  /** Rendered in the pinned slot above the composer rather than in the transcript. */
  pinned?: boolean | undefined;
  onContinueTurn: ContinueReviewTurn;
  onActiveChange?: ReviewActiveChange | undefined;
  /** Keeps each card's state across a move between the pinned slot and the timeline. */
  memory?: ReviewCardMemory | undefined;
  /** Opens the pull request's Review on the Reviews tab. */
  onOpenInReviews?: ((key: SessionReviewLink["key"]) => void) | undefined;
  /** Runs `keryx review doctor --pr <this pull request>` in a terminal tab. */
  onDiagnose?: ((key: SessionReviewLink["key"]) => void) | undefined;
  /**
   * «Catch up to <sha>» on the current round's card and in its publish dialog, once the pull request moved past the
   * round's last pass before publication.
   */
  onCatchUp?: ReviewRoundAction | undefined;
  /** «New round» on the current round's card once the round was published and the author pushed a new head. */
  onNewRound?: ReviewRoundAction | undefined;
  /** The review_run command; injected by tests. */
  runCommand?: typeof reviewRun | undefined;
  /** The publication command; injected by tests. */
  publishCommand?: typeof reviewPublish | undefined;
}) {
  return <section className={`session-review-activity${pinned ? " session-review-pinned" : ""}`}
    aria-label={pinned ? "Review in progress" : "Review activity"}>
    {links.map(link => link.savedRound ? <SavedSessionRound key={`${link.sessionId}:${link.id}`} link={link} attempt={link.savedRound}
      current={currentReviewLink(allLinks, link)} canContinue={continuableLink(allLinks, link)} onActiveChange={onActiveChange} onOpenInReviews={onOpenInReviews} onDiagnose={onDiagnose}
      onContinueTurn={onContinueTurn} onStopSession={onStopSession} onRestartReview={onRestartReview} />
      : <FollowedReview cwd={cwd} link={link} visible={visible} key={`${link.sessionId}:${link.id}`}
      current={currentReviewLink(allLinks, link)} canContinue={continuableLink(allLinks, link)} onContinueTurn={onContinueTurn} onActiveChange={onActiveChange}
      memory={memory} reviewRun={runCommand} onOpenInReviews={onOpenInReviews} onDiagnose={onDiagnose} onCatchUp={onCatchUp} onNewRound={onNewRound} publishCommand={publishCommand}
      onStopSession={onStopSession} onRestartReview={onRestartReview} />).reverse()}
  </section>;
}

/**
 * A review.json round with no run-store attempt yet. Its own controls: Stop while it runs, Continue while it is paused
 * (the current round only), and Restart once it is not running.
 */
function SavedSessionRound({ link, attempt, current, canContinue, onActiveChange, onOpenInReviews, onDiagnose, onContinueTurn, onStopSession, onRestartReview }: {
  link: SessionReviewLink; attempt: ReviewAttemptSummary; current: boolean; canContinue: boolean;
  onActiveChange?: ReviewActiveChange | undefined;
  onOpenInReviews?: ((key: SessionReviewLink["key"]) => void) | undefined;
  onDiagnose?: ((key: SessionReviewLink["key"]) => void) | undefined;
  onContinueTurn?: ContinueReviewTurn | undefined;
  onStopSession?: StopSessionReview | undefined;
  onRestartReview?: RestartSessionReview | undefined;
}) {
  const active = current && !link.interrupted && attempt.state === "running";
  const resumable = current && canContinue && !link.interrupted && !!onContinueTurn && canContinueSessionAttempt(attempt);
  // A paused current round waits on the user, so it stays pinned above the composer like a running one.
  const pinnedHere = active || resumable;
  useEffect(() => { onActiveChange?.(link.id, pinnedHere); }, [link.id, pinnedHere, onActiveChange]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [restarting, setRestarting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const restartable = current && !active && !!onRestartReview && canRestartSavedRound(attempt, !!link.interrupted);
  const state = link.interrupted ? "Interrupted" : isAbandonedAttempt(attempt) ? "Abandoned" : attempt.sessionTimeExpired ? "Time limit reached"
    : attempt.coverage === "partial" ? "Partial" : attempt.state === "completed" ? "Ready"
    : attempt.state === "running" ? "Running" : resumable ? "Paused" : "Stopped";
  const verdict = localVerdict(attempt);
  const tone = state === "Running" ? "active" : state === "Ready" ? "ok" : state === "Stopped" || state === "Abandoned" ? "neutral" : "warn";
  async function act(action: () => Promise<unknown>) {
    if (working) return;
    setWorking(true);
    setError("");
    try { await action(); }
    catch (failure) { if (mounted.current) setError(errMessage(failure)); }
    finally { if (mounted.current) setWorking(false); }
  }
  const stop = () => act(async () => { await onStopSession!(link.sessionId); });
  const continueRound = () => act(async () => {
    const deadline = savedRoundDeadline(attempt);
    const accepted = deadline === undefined ? await onContinueTurn!(link, "") : await onContinueTurn!(link, "", deadline);
    if (!accepted) throw new Error(REVIEW_SESSION_BUSY);
  });
  return <article className="session-review-item">
    <details>
      <summary>
        <strong role="status"><span className="session-review-number">Review #{link.key.number}</span> · Round {attemptRoundLabel(attempt)} · <span
          className="session-review-state" data-tone={tone}>{state}</span></strong>
        {active && attempt.assignments && <span> · {attempt.assignments.done}/{attempt.assignments.total} assignments</span>}
        {!current && <span> · Earlier round</span>}
        {verdict && <span> · {verdict}</span>}
      </summary>
      <SavedReviewFacts attempt={attempt} hideOrigin />
      {onOpenInReviews && <Button type="button" size="sm" onClick={() => onOpenInReviews(link.key)}>Open in Reviews</Button>}
      {onDiagnose && <DiagnoseButton link={link} onDiagnose={onDiagnose} />}
    </details>
    {active && onStopSession && <div className="review-action-row">
      <Button size="sm" className="review-icon-action" type="button" aria-label={`Stop review #${link.key.number}`} title="Stop review"
        disabled={working} onClick={() => void stop()}><Icon name="stop" size={14} /></Button>
    </div>}
    {(resumable || restartable) && <div className="review-publish-actions">
      {resumable && <Badge className="review-publication-pending">Action required</Badge>}
      <span>{resumable ? "This round is paused." : "This round is not running."}</span>
      {resumable && <Button size="sm" type="button" disabled={working} onClick={() => void continueRound()}>Continue review</Button>}
      {restartable && <Button size="sm" type="button" disabled={working} onClick={() => setRestarting(true)}>Restart review</Button>}
    </div>}
    {error && <div className="session-review-message" role="alert">{error}</div>}
    {restarting && onRestartReview && <RestartReviewDialog number={link.key.number} onClose={() => setRestarting(false)}
      options={attempt.settings} prRound={attemptPrRound(attempt)} onConfirm={options => onRestartReview(link, options)} />}
  </article>;
}

function FollowedReview({ cwd, link, visible, current, canContinue, onContinueTurn, onActiveChange, memory, reviewRun, onOpenInReviews, onDiagnose, onCatchUp, onNewRound, publishCommand, onStopSession, onRestartReview }: {
  cwd: string; link: SessionReviewLink; visible: boolean; current: boolean; canContinue: boolean;
  onContinueTurn: ContinueReviewTurn; onActiveChange?: ReviewActiveChange | undefined;
  onStopSession?: StopSessionReview | undefined;
  onRestartReview?: RestartSessionReview | undefined;
  memory?: ReviewCardMemory | undefined;
  onOpenInReviews?: ((key: SessionReviewLink["key"]) => void) | undefined;
  onDiagnose?: ((key: SessionReviewLink["key"]) => void) | undefined;
  onCatchUp?: ReviewRoundAction | undefined;
  onNewRound?: ReviewRoundAction | undefined;
  publishCommand?: typeof reviewPublish | undefined;
  reviewRun: typeof import("../platform/reviewRuns").reviewRun;
}) {
  const remembered = `${link.sessionId}:${link.id}`;
  const [run, setRun] = useRemembered(memory, remembered, "run", null);
  const [expanded, setExpanded] = useRemembered(memory, remembered, "expanded", false);
  const [open, setOpen] = useRemembered(memory, remembered, "open", false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [guidance, setGuidance] = useRemembered(memory, remembered, "guidance", "");
  const [history, setHistory] = useState<{ events: CoordinatorEvent[]; before?: number }>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const readingEarlier = useRef(false);
  const inFlight = useRef(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const publishedState = useRef<string>();
  // The attempt the card reads: the link's own, until the round it belongs to gets a later pass (flow 566, R7). Only
  // the session's current card follows its round; an earlier card stays on the attempt it stands for.
  const followed = useRef(link.id);
  const [pullRequest, setPullRequest] = useState<PullRequestNow | null>(null);
  const roundActions = current && (!!onCatchUp || !!onNewRound);
  useEffect(() => {
    followed.current = link.id;
    return () => { generation.current++; };
  }, [cwd, link]);
  useEffect(() => { if (!visible) setOpen(false); }, [visible]);
  const refresh = useCallback(async (automatic = false) => {
    if (inFlight.current || writing.current) return;
    const current = generation.current;
    inFlight.current = true;
    try {
      const snapshot = await readRunStatus(reviewRun, cwd, link.key, { kind: "status", activityId: followed.current }, automatic);
      if (!snapshot || current !== generation.current) return;
      const own = snapshot.runs.find(item => item.id === followed.current) ?? snapshot.runs.find(item => item.id === link.id);
      const found = own && roundActions ? roundLastPass(snapshot.runs, own) : own;
      if (found) followed.current = found.id;
      setRun(found ?? null);
      if (!found) setHistory(undefined);
      if (found?.source === "session" && publishedState.current !== found.state) {
        publishedState.current = found.state;
        publishSessionReview(cwd, link.key, snapshot);
      }
      setError(found ? "" : "This review attempt is no longer available.");
      if (!found) setOpen(false);
      // A finished pass may be behind the pull request: one plain read says where its head is now.
      if (found && roundActions && !runActive(found) && found.result?.reviewed) {
        const now = await readRunStatus(reviewRun, cwd, link.key, { kind: "status" }, automatic);
        if (current !== generation.current) return;
        if (now?.review) setPullRequest({ baseSha: now.review.baseSha, headSha: now.review.headSha, open: now.review.open });
      }
    } catch (failure) {
      if (current !== generation.current) return;
      const message = errMessage(failure);
      if (/^(access|configuration):/i.test(message)) {
        setRun(null);
        setHistory(undefined);
        setOpen(false);
      }
      setError(message);
    } finally { inFlight.current = false; }
  }, [cwd, link, reviewRun, roundActions]);
  // The round in review.json outlives what the run store says of its attempt: a report registered half way settles the
  // attempt while the session goes on reviewing. Until the round itself is finished the card stays live and pinned.
  const joined = link.joinedRound;
  const roundRunning = current && !link.joinedInterrupted && joined?.state === "running";
  const pending = !run || runActive(run) || roundRunning;
  // Placement follows the round's state once it is known: running, waiting on the user's answer, or (the current round)
  // waiting on the user to continue or to decide on publication pins the card; anything else is history. A run that
  // vanished or can no longer be read unpins it.
  const active = run ? roundRunning || reviewCardPinned(run, current, canContinue) : error ? false : undefined;
  useEffect(() => {
    if (active !== undefined) onActiveChange?.(link.id, active);
  }, [active, link.id, onActiveChange]);
  const automaticPublication = run?.options?.autoPublish && run.publication === "pending" ? run.finishedAt : null;
  // After an accepted Continue the session may resume this round at any moment: keep reading for two minutes so the
  // card pins as soon as the round runs again.
  const [followUntil, setFollowUntil] = useState(0);
  // Every mount reads the run once, whatever it remembers: a remembered run is a placeholder until the read lands.
  useEffect(() => {
    if (visible) void refresh();
  }, [visible, refresh]);
  useEffect(() => {
    if (!visible) return;
    const poll = () => {
      if (document.visibilityState !== "hidden") void refresh(true);
    };
    const following = followUntil > Date.now();
    const timer = pending || automaticPublication || following ? window.setInterval(() => {
      if (pending || Date.now() < followUntil || (automaticPublication && Date.now() - Date.parse(automaticPublication) < 120_000)) poll();
    }, 6000) : undefined;
    window.addEventListener("focus", poll);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", poll); };
  }, [visible, pending, automaticPublication, followUntil, refresh]);

  const mutate = useCallback(async (action: Extract<ReviewRunAction, { kind: "cancel" | "answer" }>) => {
    if (writing.current) return false;
    writing.current = true;
    const current = ++generation.current;
    setWorking(true);
    setError("");
    try {
      const result = await reviewRun(cwd, link.key, action);
      const latest = result.runs.find(item => item.id === followed.current);
      if (action.kind === "answer" && (!latest || pendingManualQuestions(latest).some(item => item.id === action.questionId))) {
        throw new Error("Could not confirm the reply. Refresh review status before retrying.");
      }
      if (current === generation.current && latest) {
        setRun(previous => ({ ...latest, coordinatorActivity: latest.coordinatorActivity ?? previous?.coordinatorActivity }));
      }
    }
    catch (failure) {
      if (current !== generation.current) return false;
      const message = errMessage(failure);
      if (/^access:/i.test(message)) {
        setRun(null);
        setHistory(undefined);
        setOpen(false);
      }
      setError(message);
      if (/^stale:/i.test(message)) window.setTimeout(() => void refresh(), 0);
      return false;
    } finally { writing.current = false; setWorking(false); }
    void refresh();
    return true;
  }, [cwd, link, reviewRun, refresh]);
  const continueReview = useCallback(async (guidance: string) => {
    if (writing.current) return false;
    writing.current = true;
    const current = generation.current;
    setWorking(true);
    setError("");
    try {
      // The note stays in the form until the turn is accepted: a busy session keeps what the user typed.
      assertSessionReviewBudget(run?.options);
      const deadline = run?.options?.maxMinutes ? Date.parse(run.startedAt ?? run.createdAt) + run.options.maxMinutes * 60_000 : undefined;
      if (deadline !== undefined && (!Number.isFinite(deadline) || Date.now() >= deadline)) throw new Error("The review time limit has expired.");
      const accepted = deadline === undefined ? await onContinueTurn(link, guidance.trim()) : await onContinueTurn(link, guidance.trim(), deadline);
      if (!accepted) throw new Error(REVIEW_SESSION_BUSY);
      if (current === generation.current) setGuidance("");
      setFollowUntil(Date.now() + 120_000);
      void refresh();
      return true;
    } catch (failure) {
      if (current === generation.current) setError(errMessage(failure));
      return false;
    } finally {
      writing.current = false;
      setWorking(false);
    }
  }, [link, onContinueTurn, refresh, run, setGuidance]);

  // Stop on a session round is the composer's Stop for its session; the round is then paused, which the next reads show.
  const stopSession = useCallback(async () => {
    if (!onStopSession || writing.current) return;
    writing.current = true;
    const current = generation.current;
    setWorking(true);
    setError("");
    try {
      await onStopSession(link.sessionId);
      setFollowUntil(Date.now() + 120_000);
    } catch (failure) {
      if (current === generation.current) setError(errMessage(failure));
    } finally {
      writing.current = false;
      setWorking(false);
    }
    void refresh();
  }, [link.sessionId, onStopSession, refresh]);
  const [restarting, setRestarting] = useState(false);

  const lifecycle = useCallback<ReviewLifecycleCommand>(async action => {
    const snapshot = await reviewRun(cwd, link.key, action);
    if (action.kind === "decide") {
      generation.current++;
      const attempt = snapshot.runs.find(item => item.id === followed.current);
      setRun(attempt ?? null);
      if (!attempt) setOpen(false);
      publishSessionReview(cwd, link.key, snapshot);
    }
    return snapshot;
  }, [cwd, link, reviewRun]);

  /**
   * «Catch up to <sha>» and «New round» (flow 566): only the session's latest round of the pull request has them, an
   * earlier one was already followed. A catch-up of a session round is a continuation turn in that session (R7); the
   * card then keeps reading until the new pass of the same round shows.
   */
  const roundAction = useCallback(async (handler: ReviewRoundAction, reviewed: DeskRun, revision: DeskRevision | undefined) => {
    if (writing.current) return;
    writing.current = true;
    const token = generation.current;
    setWorking(true);
    setError("");
    try {
      await handler(link, revision, reviewed.id);
      setFollowUntil(Date.now() + 120_000);
    } catch (failure) {
      if (token === generation.current) setError(errMessage(failure));
    } finally {
      writing.current = false;
      setWorking(false);
    }
    void refresh();
  }, [link, refresh]);
  const catchUpFromDialog = onCatchUp && current ? (reviewed: DeskRun, currentHead: string) => {
    setOpen(false);
    // The dialog read the head; the card's read gives its base when it saw the same head, otherwise the runner reads both.
    void roundAction(onCatchUp, reviewed, pullRequest?.headSha === currentHead ? { baseSha: pullRequest.baseSha, headSha: currentHead } : undefined);
  } : undefined;
  const prefix = `Review #${link.key.number}`;
  const stillReviewing = !!run && roundRunning && !runActive(run);
  const status = !run ? "Checking review status…" : stillReviewing ? RUN_STATE_LABEL.running : runStatusLabel(run);
  const questions = run ? pendingManualQuestions(run) : [];
  const awaitAnswer = questions.length > 0;
  const terminal = !!run && !runActive(run);
  const needsPublication = !stillReviewing && run?.publication === "pending";
  // A worker attempt continues with `canContinueDeskRun`; a session round that is paused or stopped, with its own rule.
  // The run store keeps a replaced round's draft as it was: its review.json round says it was abandoned.
  const abandoned = !!joined && isAbandonedAttempt(joined);
  const canResume = !!run && !stillReviewing && canContinue && (canContinueDeskRun(run) || (!abandoned && canContinueSessionRun(run)));
  const sessionPaused = canResume && run.source === "session";
  const canStop = !!onStopSession && !!run && run.source === "session" && !!link.sessionId && (stillReviewing || canStopSessionRun(run));
  const canRestart = !!onRestartReview && current && !abandoned && !!run && !stillReviewing && canRestartSessionRun(run, !!link.joinedInterrupted);
  const sessionLabel = needsPublication ? "Review publication" : terminal ? "View review result" : "Review details";
  // The round is closed by publication or its skip (R3, D-C1); a head past its last pass asks for a pass before that
  // (R1) and for a new round after it (R4: a new head is the author's answer). A base-only move is neither (R2).
  const roundClosed = run?.publication === "published" || run?.publication === "skipped";
  const headMoved = !!run && !!pullRequest && pullRequest.open && pullRequest.headSha !== run.headSha;
  const reviewedPass = !!run && terminal && !stillReviewing && !!run.result?.reviewed && run.source !== "existing";
  const canCatchUp = !!onCatchUp && current && reviewedPass && headMoved && !roundClosed;
  const canNewRound = !!onNewRound && current && reviewedPass && headMoved && roundClosed;
  const events = history?.events ?? run?.coordinatorActivity ?? [];
  const before = history ? history.before : run?.coordinatorActivityBefore;
  async function loadEarlier() {
    if (before === undefined || readingEarlier.current) return;
    readingEarlier.current = true;
    const current = generation.current;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const snapshot = await reviewRun(cwd, link.key, { kind: "status", activityId: followed.current, activityBefore: before });
      if (current !== generation.current) return;
      const page = snapshot.runs.find(item => item.id === followed.current);
      if (!page?.coordinatorActivity || (page.coordinatorActivityBefore !== undefined && page.coordinatorActivityBefore >= before)) {
        throw new Error("The review activity could not be loaded.");
      }
      const previous = page.coordinatorActivity;
      const boundary = previous.at(-1);
      const newer = events[0];
      const duplicate = boundary?.kind === "message" && newer?.kind === "message" && boundary.text === newer.text;
      setHistory({ events: [...(duplicate ? previous.slice(0, -1) : previous), ...events],
        ...(page.coordinatorActivityBefore !== undefined && { before: page.coordinatorActivityBefore }) });
    } catch (error) {
      if (current !== generation.current) return;
      const message = errMessage(error);
      if (/^(access|configuration):/i.test(message)) {
        setRun(null);
        setHistory(undefined);
        setOpen(false);
        setError(message);
      } else {
        setHistoryError(message);
      }
    } finally {
      readingEarlier.current = false;
      setHistoryLoading(false);
    }
  }

  return <>
    <article className={`session-review-item${expanded ? " is-expanded" : ""}`}>
      {/* Like the Plan card: the header folds the card, with a chevron at its right end. The chevron is the keyboard
          control; a click anywhere else on the header (outside its buttons) is the same toggle for the pointer. */}
      <header className={run ? "is-toggle" : undefined} onClick={run ? event => {
        if (!(event.target as Element).closest("button")) setExpanded(value => !value);
      } : undefined}>
        <div className="session-review-heading">
          <strong role="status"><span className="session-review-number">{prefix}</span> <span className="session-review-state"
            data-tone={stillReviewing ? "active" : statusTone(run, awaitAnswer)}>{status}</span></strong>
      {run && <span className="session-review-summary">{compactSummary(run, joined && attemptRoundLabel(joined))}{!current && " · Earlier round"}</span>}
        </div>
        {(needsPublication || canResume || awaitAnswer) && <Badge className="review-publication-pending">Action required</Badge>}
        {run && <div className="review-action-row">
          {canStop && <Button size="sm" className="review-icon-action" type="button" aria-label={`Stop review #${link.key.number}`} title="Stop review"
            disabled={working} onClick={() => void stopSession()}><Icon name="stop" size={14} /></Button>}
          <Button size="sm" className="review-icon-action" type="button" aria-label={sessionLabel} title={sessionLabel}
            aria-haspopup="dialog" onClick={() => setOpen(true)}><Icon name={terminal ? "file" : "chat"} size={14} /></Button>
          <Button size="sm" className="review-icon-action session-review-toggle" type="button" aria-expanded={expanded}
            aria-label={`${expanded ? "Hide" : "Show"} details of review #${link.key.number}${run.round ? ` round ${run.round}` : ""}`}
            title={expanded ? "Hide details" : "Show details"}
            onClick={() => setExpanded(value => !value)}><Icon name={expanded ? "chevronDown" : "chevronUp"} size={13} /></Button>
        </div>}
      </header>
      {error && <div className="session-review-message" role="alert">{error} <Button size="sm" onClick={() => void refresh()}>Retry status</Button></div>}
      {awaitAnswer && <p className="session-review-message">{questions.length} {questions.length === 1 ? "question is" : "questions are"} waiting for a reply.</p>}
      {run && needsPublication && <div className="review-publish-actions">
        <span>Choose whether to publish on GitHub.</span>
        <Button size="sm" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Review publication</Button>
      </div>}
      {run && pullRequest && (canCatchUp || canNewRound) && <div className="review-publish-actions">
        {canCatchUp ? <>
          <span>The pull request moved to <code title={pullRequest.headSha}>{shortSha(pullRequest.headSha)}</code> after this pass.</span>
          <Button size="sm" type="button" variant="primary" disabled={working}
            onClick={() => void roundAction(onCatchUp!, run, { baseSha: pullRequest.baseSha, headSha: pullRequest.headSha })}>Catch up to <code>{shortSha(pullRequest.headSha)}</code></Button>
        </> : <>
          <span>The author pushed <code title={pullRequest.headSha}>{shortSha(pullRequest.headSha)}</code> after the round was {run.publication}.</span>
          <Button size="sm" type="button" disabled={working}
            onClick={() => void roundAction(onNewRound!, run, { baseSha: pullRequest.baseSha, headSha: pullRequest.headSha })}>New round</Button>
        </>}
      </div>}
      {run && !needsPublication && (sessionPaused || canRestart) && <div className="review-publish-actions">
        <span>{sessionPaused ? "This round is paused." : "This round is not running."}</span>
        {sessionPaused && <Button size="sm" type="button" disabled={working} onClick={() => void continueReview(guidance)}>Continue review</Button>}
        {canRestart && <Button size="sm" type="button" disabled={working} onClick={() => setRestarting(true)}>Restart review</Button>}
      </div>}
      {expanded && (link.prompt || run) && <div className="session-review-body">
        {link.prompt && <blockquote className="session-review-request">{link.prompt}</blockquote>}
        {run && <ReviewFacts run={run} link={link} onOpenInReviews={onOpenInReviews} onDiagnose={onDiagnose} />}
        {run && <>
          <ReviewPlanSummary data={{
            title: run.pullRequestTitle ?? `${link.key.repo} #${link.key.number}`,
            headSha: run.headSha,
            ...reviewPlanEvidence(run.reviewerProgress?.planSummary, run.pullRequestScope),
            ...(run.options?.orchestrator === false && { singleReviewer: true }),
            stage: run.phase,
            runState: run.state,
            ...(run.reviewerProgress && { assignmentProgress: run.reviewerProgress }),
            ...(needsPublication ? { operatorStep: "Choose whether to publish on GitHub." }
              : awaitAnswer ? { operatorStep: run.reason || "Reply to the requested review context." } : {}),
          }} />
          {run.options?.orchestrator !== false && <ReviewProgress state={run.state} progress={run.reviewerProgress} />}
          {terminal && <ReviewOutcome run={run} />}
          {canResume && <form className="review-question" onSubmit={event => {
            event.preventDefault();
            void continueReview(guidance);
          }}>
            <label>Context for the coordinator<textarea maxLength={2000} value={guidance}
              onChange={event => setGuidance(event.target.value)} rows={2} /></label>
            <Button type="submit" size="sm" disabled={working}>Continue review</Button>
          </form>}
          {(events.length > 0 || before !== undefined) && <details>
            <summary>Review activity</summary>
            {before !== undefined && <Button size="sm" type="button" disabled={historyLoading} onClick={() => void loadEarlier()}>
              {historyLoading ? "Loading activity…" : "Load earlier activity"}
            </Button>}
            {history && <Button size="sm" type="button" disabled={historyLoading} onClick={() => {
              setHistory(undefined);
              setHistoryError("");
            }}>Back to latest activity</Button>}
            {historyError && <p role="alert">{historyError}</p>}
            <ReviewTranscript actor="Coordinator" events={events} loading={false} error={error} followLatest={!history} />
          </details>}
        </>}
      </div>}
    </article>
    {questions.map(question => <ReviewQuestion key={question.id} question={question} working={working}
      legend={question.reviewer ?? "Review coordinator"}
      onAnswer={answer => void mutate({ kind: "answer", id: run?.id ?? link.id, questionId: question.id, answer })} />)}
    {visible && open && run && <ReviewRunDialog run={run} card={{ number: link.key.number, ...link.revision }}
      publication={{ ...sessionReviewPublication(cwd, link.key), ...(publishCommand && { publishCommand }), ...(catchUpFromDialog && { onCatchUp: catchUpFromDialog }) }}
      working={working} activity={{ follow: PASSIVE_FOLLOW, loaded: run.id, error }}
      error={error} onClose={() => setOpen(false)} onRefresh={() => void refresh()}
      loadAttempt={async id => {
        const result = await reviewRun(cwd, link.key, { kind: "status", id });
        return result.runs.find(item => item.id === id);
      }}
      onAccessLost={message => { setRun(null); setHistory(undefined); setOpen(false); setError(message); }}
      onLifecycle={lifecycle}
      onAnswer={(id, questionId, answer) => void mutate({ kind: "answer", id, questionId, answer })}
      onCancel={id => void mutate({ kind: "cancel", id })}
      {...(canStop && { onStopSession: () => void stopSession() })} />}
    {restarting && onRestartReview && <RestartReviewDialog number={link.key.number} onClose={() => setRestarting(false)}
      options={run?.options} prRound={attemptPrRound(joined)} onConfirm={options => onRestartReview(link, options)} />}
  </>;
}

/** Which review this card follows: the pull request, the attempt, its round and stage, and a way to the Reviews tab. */
function ReviewFacts({ run, link, onOpenInReviews, onDiagnose }: {
  run: DeskRun; link: SessionReviewLink; onOpenInReviews?: ((key: SessionReviewLink["key"]) => void) | undefined;
  onDiagnose?: ((key: SessionReviewLink["key"]) => void) | undefined;
}) {
  const started = run.startedAt ?? run.createdAt;
  return <div className="session-review-facts">
    <dl>
      <dt>Pull request</dt><dd>{link.key.repo} #{link.key.number}</dd>
      <dt>Attempt</dt><dd><code title={run.id}>{run.id.slice(0, 8)}</code>{run.round ? ` · round ${run.round}` : ""}{passOf(run) > 1 ? ` · pass ${passOf(run)}` : ""}</dd>
      <dt>Range</dt><dd><code>{run.baseSha.slice(0, 7)}</code> → <code>{run.headSha.slice(0, 7)}</code></dd>
      {run.phase && <><dt>Stage</dt><dd>{run.phase}</dd></>}
      {started && <><dt>Started</dt><dd>{absoluteTime(started)}</dd></>}
    </dl>
    {onOpenInReviews && <Button type="button" size="sm" onClick={() => onOpenInReviews(link.key)}
      aria-label={`Open review of pull request #${link.key.number} in Reviews`}>Open in Reviews</Button>}
    {onDiagnose && <DiagnoseButton link={link} onDiagnose={onDiagnose} />}
  </div>;
}

/** Runs `keryx review doctor --pr <this pull request>` in a terminal tab: every store's view of the review and what disagrees. */
function DiagnoseButton({ link, onDiagnose }: { link: SessionReviewLink; onDiagnose: (key: SessionReviewLink["key"]) => void }) {
  return <Button type="button" size="sm" title="Run keryx review doctor for this pull request in a terminal tab"
    aria-label={`Diagnose review of pull request #${link.key.number}`} onClick={() => onDiagnose(link.key)}>Diagnose</Button>;
}
