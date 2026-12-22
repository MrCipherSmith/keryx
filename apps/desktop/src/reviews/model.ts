import { sessionRoundDeadline } from "../../../../src/review/session-round-budget";
import type { ReviewCard } from "../../../../src/review/board-types";
import { sameRange } from "../../../../src/review/board-badges";
import type { DeskRevision, DeskRunKey, DeskRunState } from "../../../../src/review/desk-run-types";
import { isImportedCopy, type ReviewAttemptSummary, type ReviewFreshness, type ReviewSource, type ReviewState, type ReviewSummary } from "../../../../src/review/review-entity";

export type ReviewColumn = "running" | "waiting" | "behind" | "published" | "closed";

export const COLUMNS: Record<ReviewColumn, string> = {
  running: "Running",
  waiting: "Waiting on you",
  behind: "Behind",
  published: "Published",
  closed: "Closed",
};

export const STATE_LABEL: Record<ReviewState, string> = {
  queued: "Queued",
  running: "Running",
  needs_answer: "Needs your answer",
  interrupted: "Interrupted",
  time_expired: "Time limit reached",
  stopped: "Stopped",
  ready: "Ready",
  published: "Published",
  closed: "Closed",
};

export const SOURCE_LABEL: Record<ReviewSource, string> = {
  manual: "Manual",
  scheduled: "Scheduled",
  existing: "Existing review",
  session: "Session",
};

/** Only `behind` is behind: `unknown` (PR head unread) and a kind this build does not know are not. */
export function isBehind(freshness: ReviewFreshness | { kind: string }): freshness is Extract<ReviewFreshness, { kind: "behind" }> {
  return freshness.kind === "behind";
}

/** Column choice order: closed or archived → running → needs_answer → behind → by state. An unknown PR head goes by state. */
export function reviewColumn(review: Pick<ReviewSummary, "state" | "freshness"> & { archived?: boolean }): ReviewColumn {
  const { state } = review;
  if (state === "closed" || review.archived) return "closed";
  if (state === "queued" || state === "running") return "running";
  if (state === "needs_answer" || state === "interrupted") return "waiting";
  if (isBehind(review.freshness)) return "behind";
  return state === "published" ? "published" : "waiting";
}

export function activeSessionDeadline(review: ReviewSummary): number | undefined {
  if (review.source !== "session" || (review.state !== "running" && review.state !== "interrupted")) return;
  const current = review.rounds.flatMap(round => round.attempts).find(attempt => attempt.id === review.runId && attempt.source === "session");
  return current && sessionRoundDeadline(current.createdAt, current.sessionBudget, current.sessionDeadline);
}

/** The window knows whether its held sessions actually have a turn. For other windows
 * and released sessions, keep the cross-process lease observation from the CLI. */
export function withSessionActivity(review: ReviewSummary, mark?: { held: boolean; busy: boolean; waiting: boolean; running: number }): ReviewSummary {
  const deadline = activeSessionDeadline(review);
  if (deadline !== undefined && deadline <= Date.now()) {
    return { ...review, state: "time_expired", rounds: review.rounds.map(round => ({ ...round, attempts: round.attempts.map(a =>
      a.id === review.runId ? { ...a, state: "budget", finishedAt: new Date(deadline).toISOString() } : a) })) };
  }
  if (review.source !== "session" || !mark?.held || (review.state !== "running" && review.state !== "interrupted")) return review;
  const state = mark.busy || mark.waiting || mark.running > 0 ? "running" : "interrupted";
  return state === review.state ? review : { ...review, state };
}

export function freshnessLabel(freshness: ReviewFreshness | { kind: string }): string {
  if (freshness.kind === "current") return "current";
  if (freshness.kind === "unknown") return "head unknown";
  if (!isBehind(freshness)) return "";
  const amount = freshness.commits === null ? "behind" : `behind ${freshness.commits}`;
  return freshness.rewritten ? `${amount} · history rewritten` : amount;
}

/** When a stopped or pending round targets a new head, distinguish its target from the last reviewed result. The
 * number is the PR round of the review package when the round knows one, as `review state show` and `desk-run status` say. */
export function roundLabel(review: Pick<ReviewSummary, "latestRound" | "rounds" | "reviewed">): string {
  const round = review.rounds.find(item => item.number === review.latestRound);
  const number = round?.prRound ?? review.latestRound;
  return round && review.reviewed && round.headSha !== review.reviewed.headSha
    ? `${number} · ${round.headSha.slice(0, 7)}` : String(number);
}

/** The reviewed head commit, short: the domain's reference range (the one freshness is measured from);
 * the latest requested head when no attempt finished with a result. */
export function reviewedCommit(review: Pick<ReviewSummary, "reviewed" | "rounds" | "latestRound">): string {
  const head = review.reviewed?.headSha ?? review.rounds.find(round => round.number === review.latestRound)?.headSha ?? "";
  return head.slice(0, 7);
}

/** The state shown for a Review: an archived one reads "Archived" (it is listed under Show closed). */
export function reviewStateLabel(review: Pick<ReviewSummary, "state"> & { archived?: boolean }): string {
  return review.archived ? "Archived" : STATE_LABEL[review.state] ?? review.state;
}

/** Listed only under Show closed: closed locally, or every attempt archived. */
export function isClosedOrArchived(review: Pick<ReviewSummary, "state"> & { archived?: boolean }): boolean {
  return review.state === "closed" || !!review.archived;
}

const SEVERITIES = ["blocker", "major", "minor", "info"] as const;

export function findingsLabel(findings: ReviewSummary["findings"], limitedCoverage = false): string {
  if (!findings) return "";
  const parts = SEVERITIES.filter(severity => (findings[severity] ?? 0) > 0).map(severity => `${findings[severity]} ${severity}`);
  return parts.length ? parts.join(" · ") : limitedCoverage ? "0 findings recorded" : "No findings";
}

/** Present the current result's coverage without changing the lifecycle used for grouping and actions. */
export function reviewDisplayFacts(review: ReviewSummary) {
  const attempt = savedReviewAttempt(review);
  const partial = !review.archived && review.state === "ready" && attempt?.round === review.latestRound &&
    finishedReviewResult(attempt) && sameRange(review.reviewed, attempt.reviewed) && attempt.coverage === "partial";
  return {
    attempt,
    state: partial ? "Partial coverage" : reviewStateLabel(review),
    findings: partial ? findingsLabel(attempt.findings, true) || "Findings unrecorded" : findingsLabel(review.findings),
  };
}

/** The findings a fix addresses: blocker, major and minor. Info findings are not a fix target. */
export function openFindingCount(findings: ReviewSummary["findings"]): number {
  if (!findings) return 0;
  return (findings.blocker ?? 0) + (findings.major ?? 0) + (findings.minor ?? 0);
}

/** What "Fix findings" acts on: the PR card and the attempt whose findings the fix reads. */
export interface FixFindingsTarget {
  card: ReviewCard;
  runId: string;
  round: number;
  reviewed: DeskRevision;
}

/** Finished with a result, as the Review read model counts it (src/review/review-entity.ts FINISHED). */
const FINISHED_ATTEMPT: ReadonlySet<DeskRunState> = new Set(["completed", "partial", "budget"]);
/** The Review's state while nothing can be fixed yet: a round is queued, running or waits on an answer. */
const LIVE_STATE: ReadonlySet<ReviewState> = new Set(["queued", "running", "needs_answer", "interrupted"]);

function finishedReviewResult(attempt: ReviewAttemptSummary): attempt is ReviewAttemptSummary & { reviewed: DeskRevision } {
  return !attempt.archived && FINISHED_ATTEMPT.has(attempt.state) && !!attempt.reviewed;
}

export function savedReviewAttempt(review: ReviewSummary): ReviewAttemptSummary | undefined {
  const attempts = review.rounds.flatMap(round => round.attempts);
  const selected = review.runId && attempts.find(attempt => attempt.id === review.runId);
  if (selected) return selected;
  if (review.state === "ready" || review.state === "published") {
    const saved = attempts.find(attempt => finishedReviewResult(attempt) &&
      sameRange(review.reviewed, attempt.reviewed) && !isImportedCopy(attempt, attempts, finishedReviewResult));
    if (saved) return saved;
  }
  return attempts.find(attempt => !attempt.archived && attempt.round === review.latestRound && attempt.source === review.source);
}

/** The newest unarchived attempt that finished with a reviewed range; rounds and their attempts are newest first. */
function referenceAttempt(rounds: ReviewSummary["rounds"]): (ReviewAttemptSummary & { reviewed: DeskRevision }) | undefined {
  for (const round of rounds) {
    for (const attempt of round.attempts) {
      if (!attempt.archived && FINISHED_ATTEMPT.has(attempt.state) && attempt.reviewed) return { ...attempt, reviewed: attempt.reviewed };
    }
  }
  return undefined;
}

/**
 * "Fix findings" is offered only on the viewer's own open PR (author compared case-insensitively) whose Review is
 * not closed, archived or live, has a finished reviewed attempt and has blocker, major or minor findings; null otherwise.
 */
export function fixFindingsTarget(review: Pick<ReviewSummary, "card" | "state" | "archived" | "findings" | "rounds">, viewer: string): FixFindingsTarget | null {
  const { card } = review;
  if (!card || card.state !== "open" || card.author.toLowerCase() !== viewer.toLowerCase()) return null;
  if (review.state === "closed" || review.archived || LIVE_STATE.has(review.state)) return null;
  if (openFindingCount(review.findings) === 0) return null;
  const attempt = referenceAttempt(review.rounds);
  return attempt ? { card, runId: attempt.id, round: attempt.round, reviewed: attempt.reviewed } : null;
}

/** The PR's existing Flow a fix round goes to (a `FlowCard`'s id and package directory). */
export interface FixFindingsFlow {
  id: string;
  dir: string;
}

/**
 * The composer text "Fix findings" prefills (never sent): the PR, the reviewed round and range, the open counts and how to
 * read the findings. Without `flow` it asks for a new fix flow; with the PR's Flow, for a fix round of that Flow.
 */
export function fixFindingsPrompt(review: Pick<ReviewSummary, "number" | "findings">, key: Omit<DeskRunKey, "number">, target: FixFindingsTarget, flow?: FixFindingsFlow): string {
  const counts = (["blocker", "major", "minor"] as const).map(severity => `${review.findings?.[severity] ?? 0} ${severity}`).join(", ");
  const range = `${target.reviewed.baseSha.slice(0, 7)}..${target.reviewed.headSha.slice(0, 7)}`;
  const command = `keryx review desk-run status --json --repo ${key.repo} --repository-id ${key.repositoryId} --viewer ${key.viewer} --number ${review.number} --id ${target.runId}`;
  return [
    flow
      ? `Fix the findings of the Keryx review of ${target.card.url} as a fix round of Keryx Flow #${flow.id} (${flow.dir}) with flow-orchestrator, and land the fixes on the pull request's branch.`
      : `Create a Keryx fix flow for ${target.card.url} with flow-orchestrator to fix the findings of its Keryx review, and land the fixes on the pull request's branch.`,
    `The review round ${target.round} reviewed ${range} and left ${counts} findings open. Info findings are left out.`,
    `Read the findings with: ${command}`,
  ].join("\n");
}

export function publicationLabel(review: Pick<ReviewSummary, "publication" | "state">): string {
  if (review.publication === "published") return "Published on GitHub";
  if (review.publication === "skipped") return "Publication skipped";
  if (review.state === "ready") return "Not published";
  return "";
}

export function reviewTitle(review: Pick<ReviewSummary, "number" | "card">): string {
  return review.card?.title || `Pull request #${review.number}`;
}

export interface ReviewFilters {
  state: ReviewState | "";
  freshness: ReviewFreshness["kind"] | "";
  source: ReviewSource | "";
}

export const EMPTY_REVIEW_FILTERS: ReviewFilters = { state: "", freshness: "", source: "" };

export function filtersActive(filters: ReviewFilters): boolean {
  return !!(filters.state || filters.freshness || filters.source);
}

/** Search matches the PR title, or its number anywhere with or without `#`, as on the Pull requests board. */
export function matchesSearch(review: Pick<ReviewSummary, "number" | "card">, query: string): boolean {
  const text = query.trim().toLowerCase();
  if (!text) return true;
  return reviewTitle(review).toLowerCase().includes(text) || String(review.number).includes(text.replace(/^#(?=\d)/, ""));
}

export function filterReviewList(reviews: readonly ReviewSummary[], filters: ReviewFilters, query: string, showClosed: boolean): ReviewSummary[] {
  return reviews.filter(review =>
    (showClosed || !isClosedOrArchived(review)) &&
    (!filters.state || review.state === filters.state) &&
    (!filters.freshness || review.freshness.kind === filters.freshness) &&
    (!filters.source || review.source === filters.source) &&
    matchesSearch(review, query));
}

export function groupByColumn(reviews: readonly ReviewSummary[], showClosed: boolean): Array<[ReviewColumn, ReviewSummary[]]> {
  const groups: Record<ReviewColumn, ReviewSummary[]> = { running: [], waiting: [], behind: [], published: [], closed: [] };
  for (const review of reviews) groups[reviewColumn(review)].push(review);
  return (Object.keys(COLUMNS) as ReviewColumn[]).filter(column => column !== "closed" || showClosed).map(column => [column, groups[column]]);
}

/**
 * The Review's primary action for the pull request's current head (flow 566, «Экраны»): «Catch up round» while the
 * latest round is unpublished and the head moved past it (R1), «Publish» while it is current and waits on a publication
 * decision, «Awaiting author» with no action once it was published (or skipped) and the head has not moved (R4), and
 * «New round» once the author pushed after publication. A base-only move keeps the round current (R2: `freshness` reads
 * heads only). Null when there is nothing to do here: a closed, archived or running Review, or an unreadable pull request.
 * A review re-request after publication is an author answer too, but the Reviews list does not carry it: only a new
 * head shows «New round» here.
 */
export type ReviewNextAction = "catch-up" | "publish" | "awaiting-author" | "new-round";
export function reviewNextAction(review: Pick<ReviewSummary, "state" | "freshness" | "publication" | "card" | "archived">): ReviewNextAction | null {
  if (review.archived || review.card?.state !== "open" || (review.state !== "ready" && review.state !== "published")) return null;
  const closed = review.publication === "published" || review.publication === "skipped";
  const moved = isBehind(review.freshness);
  if (closed) return moved ? "new-round" : "awaiting-author";
  if (moved) return "catch-up";
  return review.publication === "pending" ? "publish" : null;
}

/** One pass of a round in the Rounds list: the attempts that reviewed one pass of the round. */
export interface RoundPassView {
  pass: number; baseSha: string; headSha: string; coverage: ReviewAttemptSummary["coverage"];
  /** How the pass was reviewed (its package's round.json mode), when recorded: first, delta or fallback-first. */
  passMode: NonNullable<ReviewAttemptSummary["passMode"]> | null;
  /** The launch settings' review mode (auto or manual), when recorded; unrelated to {@link passMode}. */
  launchMode: string | null;
  attempts: number;
}

/**
 * The passes of a round (flow 566), oldest first: its attempts grouped by the `pass` the Reviews list gives them (a
 * retry on the same pass joins it; a return to an earlier head is a later pass). An attempt without a pass reads as
 * pass 1, as the store reads a row placed before passes; when no attempt of the round carries one (a store that
 * predates passes), the round's heads stand for its passes in order. Range, coverage and modes are the pass's newest
 * attempt's.
 */
export function roundPasses(attempts: readonly ReviewAttemptSummary[]): RoundPassView[] {
  const oldestFirst = [...attempts].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const numbered = oldestFirst.some(attempt => attempt.pass !== undefined);
  const groups = new Map<string, { pass: number; list: ReviewAttemptSummary[] }>();
  for (const attempt of oldestFirst) {
    const key = numbered ? `pass:${attempt.pass ?? 1}` : `head:${attempt.headSha}`;
    const group = groups.get(key) ?? { pass: numbered ? attempt.pass ?? 1 : groups.size + 1, list: [] };
    group.list.push(attempt);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.pass - b.pass).map(({ pass, list }) => {
    const newest = list.at(-1)!;
    const passMode = [...list].reverse().find(item => item.passMode)?.passMode ?? null;
    return { pass, baseSha: newest.baseSha, headSha: newest.headSha, coverage: newest.coverage,
      passMode, launchMode: newest.settings?.mode ?? null, attempts: list.length };
  });
}

/** The pass mode as the Rounds list names it. */
export function passModeLabel(mode: RoundPassView["passMode"]): string | null {
  if (mode === "first") return "First review";
  if (mode === "delta") return "Delta since the last pass";
  if (mode === "fallback-first") return "Full review · history rewritten";
  return null;
}
