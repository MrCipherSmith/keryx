// Flow 566 (docs/requirements/keryx-review-round-continuation/specification.md): what a new head of a pull request means
// for its Review. A round is one answer to the author; until it is published (or its publication skipped, D-C1) a new
// head is a new PASS of the same round (R1), a base-only move changes nothing (R2), and the next round opens only after
// publication AND an author response (R4: a new head or a new review request, never a discussion comment, D-C2).
//
// Pure: callers read the attempts (`DeskRunStore.history`) and, when they have them, the project's review.json records,
// and act on the answer. `keryx review catch-up` and the R4 gate of `keryx review advance` use it; the watcher and
// Desktop read the same answer.
import { readDeskOptionsJson, type DeskReviewOptions } from "./desk-run-options";
import type { DeskRun } from "./desk-run-types";
import type { ReviewRecord, ReviewRound, RoundClosureEntry } from "./review-state";
import { closuresOf, lastPassOf, passesOf, roundClosure } from "./review-state-rounds";
import { passOf } from "./update-round";

/**
 * Set (to "1") by the Desktop executor on a worker whose attempt is a later pass of its round: the worker's
 * `review start` then keeps the round number in round.json instead of counting the next round (R1, item 3).
 */
export const DESK_REVIEW_PASS_ENV = "KERYX_DESK_REVIEW_PASS";

/** What the pull request's current revision asks of its Review. */
export type NextStep = "catch-up" | "current" | "awaiting-author" | "new-round" | "pr-closed";

/**
 * Machine codes of a refusal (`code` in `--json` output and the first word of the message):
 * - `round-unpublished`: advance on a round that is not published; catch the round up instead (`keryx review catch-up`);
 * - `awaiting-author`: advance after publication with no author response since;
 * - `pr-closed`: the pull request is closed or merged;
 * - `round-published`: catch-up on a published or skipped round; a new round is `keryx review advance`;
 * - `head-current`: catch-up when the head is the last pass's head (a base-only move is not a new revision, R2);
 * - `pass-exists`: the pass or round the caller followed is no longer the last one;
 * - `no-review`: the pull request has no review to continue;
 * - `no-session`: `catch-up --session` on a round no session owns.
 */
export type RoundRefusalCode = "round-unpublished" | "awaiting-author" | "pr-closed" | "round-published" | "head-current" | "pass-exists" | "no-review" | "no-session";

export class RoundRefusal extends Error {
  constructor(readonly code: RoundRefusalCode, readonly detail: string, readonly hint?: string) {
    super(`${code}: ${detail}${hint ? ` ${hint}` : ""}`);
    this.name = "RoundRefusal";
  }
}

/** The JSON a `--json` command prints for a refusal. */
export function refusalJson(refusal: RoundRefusal): { version: 1; ok: false; code: RoundRefusalCode; message: string; hint?: string } {
  return { version: 1, ok: false, code: refusal.code, message: refusal.message, ...(refusal.hint && { hint: refusal.hint }) };
}

/** How a round was closed (R3, D-C1): published, or its publication skipped, at a head and a time. */
export interface RoundClosure {
  kind: "published" | "skipped";
  /** When it was published or skipped; null when no source recorded a time (an author response is then any new head). */
  at: string | null;
  headSha: string;
  verdict?: string;
}

export interface RoundPassStatus {
  pass: number;
  baseSha: string;
  headSha: string;
  /** A pass attempt is queued or running: a catch-up then runs after it (R1, item 5). */
  inProgress: boolean;
  /** The attempt that stands for the pass: the newest one with a result, else the newest one. Absent for a review.json-only round. */
  attempt?: DeskRun;
}

export interface RoundStatus {
  /** Where the round was read: the attempt store, or review.json when the store has no attempt of the pull request. */
  source: "store" | "review";
  reviewId?: string;
  /** The store's round number (or review.json's, for source `review`). */
  round: number;
  /** The package's PR round, when the last pass's attempt or review.json recorded one. */
  prRound?: number;
  passes: number;
  lastPass: RoundPassStatus;
  closed: RoundClosure | null;
  /** The session that owns the round, when one does (R7). */
  sessionId: string | null;
  /** The round's recorded launch settings in review.json (R6), when it has a record. */
  settingsKey: string | null;
  /**
   * The last pass review.json holds for this round when it is later than the attempt store's: a session opened it and did
   * not finish it, so it stands for nothing yet, but its number is taken.
   */
  recordedPass?: { pass: number; baseSha: string; headSha: string };
  /** The newest attempt of the round with launch options, for R6. */
  optionsAttempt?: DeskRun;
}

/** One thing the author did on the pull request, as the watcher sees it (C7). A `comment` is never a response (D-C2). */
export interface AuthorEvent { kind: "push" | "review_requested" | "comment"; at: string; headSha?: string }

export interface PullRequestNow { state: string; baseSha: string; headSha: string }

const withdrawn = (run: DeskRun): boolean => run.decision?.action === "delete" || run.decision?.action === "archive";
const inProgress = (run: DeskRun): boolean => run.state === "queued" || run.state === "running" || run.state === "cancelling";
const hasResult = (run: DeskRun): boolean => (run.state === "completed" || run.state === "partial" || run.state === "budget") && !!run.result?.reviewed;
const newest = <T extends { createdAt: string }>(items: readonly T[]): T | undefined =>
  [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

/** The review.json round that holds `head` as one of its passes (the latest such round), else the record's latest round. */
function recordRoundFor(records: readonly ReviewRecord[], head: string | undefined): ReviewRound | undefined {
  const rounds = records.flatMap((record) => record.rounds).sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  if (head !== undefined) {
    const holding = rounds.filter((round) => round.state !== "abandoned" && passesOf(round).some((pass) => pass.headSha === head));
    if (holding.length > 0) return holding.at(-1);
  }
  return rounds.filter((round) => round.state !== "abandoned").at(-1);
}

/** A review.json publication or skip (D-C1) as the closure of a round. */
function closureFrom(entry: RoundClosureEntry | undefined): RoundClosure | null {
  if (!entry) return null;
  return { kind: entry.kind, at: entry.at, headSha: entry.headSha, ...(entry.verdict && { verdict: entry.verdict }) };
}

function recordClosure(records: readonly ReviewRecord[], round: ReviewRound, head: string): RoundClosure | null {
  return closureFrom(records.flatMap((record) => closuresOf(record))
    .filter((entry) => entry.headSha === head && (entry.round === round.number || round.headSha === head))
    .sort((a, b) => a.at.localeCompare(b.at)).at(-1));
}

/**
 * The status of a pull request's latest round: its last pass and whether it is closed (published or skipped). Read from
 * the attempt store (`attempts`, any order) and, when given, the pull request's review.json records (`records`, already
 * filtered to the pull request and account): a session's publication, settings key and session live there. Imported
 * (`existing`) and withdrawn (deleted, archived) attempts never stand for a round. Undefined when there is no round.
 */
export function roundStatus(attempts: readonly DeskRun[], records: readonly ReviewRecord[] = []): RoundStatus | undefined {
  const usable = attempts.filter((run) => run.source !== "existing" && !withdrawn(run));
  if (usable.length === 0) return reviewOnlyStatus(records);
  const top = Math.max(...usable.map((run) => run.round ?? 1));
  const inRound = usable.filter((run) => (run.round ?? 1) === top);
  const lastNumber = Math.max(...inRound.map(passOf));
  const lastAttempts = inRound.filter((run) => passOf(run) === lastNumber);
  const attempt = newest(lastAttempts.filter(hasResult)) ?? newest(lastAttempts)!;
  const closures = inRound.filter((run) => run.publication === "published" || run.publication === "skipped")
    .sort((a, b) => (a.publicationAt ?? a.finishedAt ?? a.createdAt).localeCompare(b.publicationAt ?? b.finishedAt ?? b.createdAt));
  const closedBy = closures.at(-1);
  const recordRound = recordRoundFor(records, attempt.headSha);
  let closed: RoundClosure | null = closedBy ? {
    kind: closedBy.publication === "published" ? "published" : "skipped",
    at: closedBy.publicationAt ?? null,
    headSha: closedBy.headSha,
    ...(closedBy.publishedVerdict && { verdict: closedBy.publishedVerdict }),
  } : null;
  if (!closed && recordRound) closed = recordClosure(records, recordRound, attempt.headSha);
  const optionsAttempt = newest(inRound.filter((run) => run.options !== undefined));
  const prRound = attempt.prRound ?? recordRound?.prRound;
  const recorded = recordRound === undefined ? undefined : lastPassOf(recordRound);
  return {
    source: "store",
    ...(attempt.reviewId !== undefined && { reviewId: attempt.reviewId }),
    round: top,
    ...(prRound !== undefined && { prRound }),
    passes: lastNumber,
    lastPass: { pass: lastNumber, baseSha: attempt.baseSha, headSha: attempt.headSha, inProgress: lastAttempts.some(inProgress), attempt },
    ...(recorded !== undefined && recorded.number > lastNumber && { recordedPass: { pass: recorded.number, baseSha: recorded.baseSha, headSha: recorded.headSha } }),
    closed,
    sessionId: attempt.sessionId ?? inRound.find((run) => run.sessionId !== undefined)?.sessionId ?? recordRound?.sessionId ?? null,
    settingsKey: recordRound?.settingsKey ?? null,
    ...(optionsAttempt && { optionsAttempt }),
  };
}

function reviewOnlyStatus(records: readonly ReviewRecord[]): RoundStatus | undefined {
  const round = recordRoundFor(records, undefined);
  if (!round) return undefined;
  const record = records.find((item) => item.rounds.includes(round))!;
  const pass = lastPassOf(round);
  return {
    source: "review",
    reviewId: record.id,
    round: round.number,
    ...(round.prRound !== undefined && { prRound: round.prRound }),
    passes: passesOf(round).length,
    lastPass: { pass: pass.number, baseSha: round.baseSha, headSha: round.headSha, inProgress: round.state === "planning" || round.state === "dispatching" || round.state === "reconciling" },
    closed: closureFrom(roundClosure(record, round.number)),
    sessionId: round.sessionId,
    settingsKey: round.settingsKey,
  };
}

/**
 * Whether the author answered a closed round (R4): the pull request's head is not the head the round was closed on (a
 * new head), unless the watcher saw that head pushed before the closure; or a review request for this account came after
 * the closure. A discussion comment is never an answer (D-C2). Without a closure time any new head counts.
 */
export function authorResponded(closed: RoundClosure, pr: Pick<PullRequestNow, "headSha">, events: readonly AuthorEvent[] = []): boolean {
  const after = (at: string): boolean => closed.at === null || at > closed.at;
  const pushedBefore = events.some((event) => event.kind === "push" && event.headSha === pr.headSha && !after(event.at));
  if (pr.headSha !== closed.headSha && !pushedBefore) return true;
  return events.some((event) => event.kind === "review_requested" && after(event.at));
}

/**
 * The next step for the pull request's current revision. The published verdict never changes it: after `approve`,
 * `comment` and `request-changes` alike the next round waits for an author response (R4).
 */
export function nextStep(status: RoundStatus, pr: PullRequestNow, events: readonly AuthorEvent[] = []): NextStep {
  if (pr.state !== "OPEN") return "pr-closed";
  if (status.closed === null) return pr.headSha === status.lastPass.headSha ? "current" : "catch-up";
  return authorResponded(status.closed, pr, events) ? "new-round" : "awaiting-author";
}

/** A pass or a new round keeps the round's settings, except automatic publication: the operator decides again (R6). */
export function withoutAutoPublish(options: DeskReviewOptions | undefined): DeskReviewOptions | undefined {
  if (options === undefined) return undefined;
  const { autoPublish: _automatic, ...rest } = options;
  return rest;
}

/** A settings key that does not parse (a historical label) records no settings. */
function settingsFromKey(key: string | null | undefined): DeskReviewOptions | undefined {
  if (!key) return undefined;
  try { return readDeskOptionsJson(key); } catch { return undefined; }
}

/**
 * R6: the launch settings of a pass or a new round. The attempt's own `options` (`attempt`, else the newest attempt of
 * the round that has some), else the round's recorded `settingsKey` in review.json; never automatic publication. Only a
 * round that recorded neither returns undefined, and only then may the dispatch fall back to the defaults.
 */
export function roundOptions(attempt: Pick<DeskRun, "options"> | undefined, settingsKey: string | null | undefined): DeskReviewOptions | undefined {
  return withoutAutoPublish(attempt?.options ?? settingsFromKey(settingsKey));
}

/** {@link roundOptions} for a status: the stand-in attempt, else the round's newest attempt with options, else review.json. */
export function statusOptions(status: RoundStatus): DeskReviewOptions | undefined {
  return roundOptions(status.lastPass.attempt?.options ? status.lastPass.attempt : status.optionsAttempt, status.settingsKey);
}
