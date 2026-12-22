// Desktop Review v3, stage 1 (docs/requirements/keryx-desktop-review-v3/specification.md, «Хранение», «Схема review.json»,
// «Состояние Review», «Состояние раунда», «Правило номера раунда (R5)»): the durable review.json of one pull request's
// review and the only code that writes it. Every write holds the review directory's file lock, replaces review.json
// atomically, sets updatedAt and appends exactly one line to journal.md beside it.
import { appendFile, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isPathInside, toPosix, withFileLock, writeFileAtomic } from "../lib/fs";
import { readDeskOptionsJson } from "./desk-run-options";
import { readRoundNumber, readRoundRecord, type RoundMode } from "./round-record";
import { sessionBudget, sessionRoundDeadline } from "./session-round-budget";
import { REVIEW_STATE_DIR, REVIEW_STATE_FILE, REVIEW_STATE_JOURNAL, reviewStateId, reviewStateRelativeDir, type ManagedReviewTarget } from "./review-state-id";

export const REVIEW_SCHEMA = "keryx.review";
export const REVIEW_SCHEMA_VERSION = 1;

export type Verdict = "approve" | "comment" | "request-changes";
export type ReviewLifecycle = "draft" | "reviewing" | "ready" | "published" | "stale" | "closed";
/**
 * `abandoned`: a round the operator replaced by a fresh one on the same head (`state open --fresh`), or ended by closing,
 * archiving or deleting its Desktop attempt (`abandonReviewRound`). It is finished and never reused, resumed or live;
 * nothing leaves it.
 */
export type RoundState = "planning" | "dispatching" | "reconciling" | "ready" | "paused" | "abandoned";
export type WorkingRoundState = "planning" | "dispatching" | "reconciling";
export type OnHeadMove = "ask" | "follow" | "ignore";
export type ReviewSource = "desktop" | "session" | "scheduled";
export type ReviewerState = "running" | "done" | "failed";

export const VERDICTS: readonly Verdict[] = ["approve", "comment", "request-changes"];
export const ROUND_STATES: readonly RoundState[] = ["planning", "dispatching", "reconciling", "ready", "paused", "abandoned"];
export const ON_HEAD_MOVE: readonly OnHeadMove[] = ["ask", "follow", "ignore"];
export const REVIEW_SOURCES: readonly ReviewSource[] = ["desktop", "session", "scheduled"];
export const REVIEWER_STATES: readonly ReviewerState[] = ["running", "done", "failed"];

export interface RoundPlan { slices: number; waves: number; assignments: { done: number; total: number } }
export interface RoundReviewer { role: string; state: ReviewerState; findings?: number }
export interface RoundUsage { tokens: number; costUsd: number | null }
export interface RoundFindings { blocker: number; major: number; minor: number; info: number; carried: number; rechecked: number }
export interface RoundSession { id: string; openedAt: string; reason: "start" | "restart" }
/**
 * One pass of a round (flow 566, R1): the review of one head inside the round. The first pass is the round's start; each
 * later one is the round caught up to a new head before publication. `mode` is the package's round.json mode once a
 * package is recorded; `attempts` counts the times the pass was started (a session restart on the same range is one
 * more). The round's own baseSha, headSha, package, findings and verdict are always the last pass's.
 */
export interface RoundPass {
  number: number;
  baseSha: string;
  headSha: string;
  mode: RoundMode | null;
  package: string | null;
  attempts: number;
  openedAt: string;
  state: RoundState;
}

export interface ReviewRound {
  number: number;
  baseSha: string;
  headSha: string;
  settingsKey: string | null;
  /** Absolute end of the review time budget, kept across a restart. */
  deadline?: string;
  state: RoundState;
  /** The working state a round was paused from (an operator Stop), so a continuation can restore it. */
  pausedFrom?: WorkingRoundState;
  /** Why an `abandoned` round ended, when an operator decision ended it ("closed by the operator"); absent for `--fresh`. */
  abandonedReason?: string;
  previousRound: number | null;
  package: string | null;
  /**
   * The pull request's round number from the round's package (its round.json `round`, detected from the PR's history),
   * recorded with `state round --package`. `number` counts rounds of this record only; this is the number the package,
   * its Desktop attempt and `desk-run status` show. Absent until a package with a round.json is recorded.
   */
  prRound?: number;
  sessionId: string | null;
  sessions: RoundSession[];
  plan: RoundPlan | null;
  reviewers: RoundReviewer[];
  usage: RoundUsage;
  findings: RoundFindings | null;
  verdict: Verdict | null;
  openedAt: string;
  updatedAt: string;
  /**
   * The round's passes, oldest first (flow 566). Additive: a record written before passes has none and reads as one pass
   * on the round's own range ({@link passesOf}); `version` stays 1.
   */
  passes?: RoundPass[];
}

export interface ReviewPublication { round: number; headSha: string; verdict: Verdict; url?: string; at: string }
/**
 * A round whose publication the operator skipped (flow 566, D-C1), at the head it was skipped on. A skip closes the round
 * as a publication does: no further pass opens in it, and the next round waits for an author response after `at`. Kept
 * apart from `publications`, which list only what was posted on GitHub.
 */
export interface ReviewSkip { round: number; headSha: string; at: string }

export interface ReviewRecord {
  schema: typeof REVIEW_SCHEMA;
  version: typeof REVIEW_SCHEMA_VERSION;
  id: string;
  pr: { repo: string; number: number; url: string; repositoryId?: string };
  viewer: string | null;
  state: ReviewLifecycle;
  onHeadMove: OnHeadMove;
  source: ReviewSource;
  createdAt: string;
  updatedAt: string;
  rounds: ReviewRound[];
  publications: ReviewPublication[];
  /** Skipped publications (flow 566, D-C1). Additive: a record written before skips has none; `version` stays 1. */
  skips?: ReviewSkip[];
  migratedFrom?: { store: "runs.sqlite"; reviewId: string; runIds: string[] };
}

/**
 * Why a review.json call failed. `refused`, `not-found` and `invalid` are answers (the CLI exits 1); `foreign` (another
 * schema or version, never rewritten) and `unreadable` (not JSON, or not a review) mean the store cannot tell (exit 2).
 */
export type ReviewStateErrorCode = "refused" | "not-found" | "invalid" | "foreign" | "unreadable";

export class ReviewStateError extends Error {
  constructor(readonly code: ReviewStateErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ReviewStateError";
  }
}

export interface ReviewStateOptions { now?: () => Date }

const SHA = /^[0-9a-f]{40}$/;

function iso(options: ReviewStateOptions | undefined): string {
  return (options?.now?.() ?? new Date()).toISOString();
}

function fullSha(value: string, what: string): string {
  const sha = value.trim().toLowerCase();
  if (!SHA.test(sha)) throw new ReviewStateError("invalid", `${what} must be a full 40-character SHA, got "${value}"`);
  return sha;
}

function reviewDir(projectRoot: string, id: string): string {
  return path.join(projectRoot, reviewStateRelativeDir(id));
}

export function reviewStatePath(projectRoot: string, id: string): string {
  return path.join(reviewDir(projectRoot, id), REVIEW_STATE_FILE);
}

export function reviewJournalPath(projectRoot: string, id: string): string {
  return path.join(reviewDir(projectRoot, id), REVIEW_STATE_JOURNAL);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse review.json text. A foreign schema/version and a non-review are errors, so nothing downstream rewrites them. */
function parseRecord(text: string, file: string): ReviewRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ReviewStateError("unreadable", `${file} is not valid JSON`, { cause: error });
  }
  if (!isObject(value)) throw new ReviewStateError("unreadable", `${file} is not a review record`);
  if (value.schema !== REVIEW_SCHEMA || value.version !== REVIEW_SCHEMA_VERSION) {
    throw new ReviewStateError(
      "foreign",
      `${file} has schema ${JSON.stringify(value.schema)} version ${JSON.stringify(value.version)}; this keryx reads ${REVIEW_SCHEMA} version ${REVIEW_SCHEMA_VERSION} and leaves it unchanged`,
    );
  }
  if (typeof value.id !== "string" || !isObject(value.pr) || !Array.isArray(value.rounds) || !Array.isArray(value.publications)) {
    throw new ReviewStateError("unreadable", `${file} is missing id, pr, rounds or publications`);
  }
  return value as unknown as ReviewRecord;
}

async function readRecordFile(file: string): Promise<ReviewRecord | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new ReviewStateError("unreadable", `cannot read ${file}`, { cause: error });
  }
  return parseRecord(text, file);
}

/** The review, or `null` when it has no review.json. A foreign schema/version or a broken file throws ReviewStateError. */
export async function readReviewState(projectRoot: string, id: string): Promise<ReviewRecord | null> {
  return readRecordFile(reviewStatePath(projectRoot, id));
}

async function requireReview(projectRoot: string, id: string): Promise<ReviewRecord> {
  const review = await readReviewState(projectRoot, id);
  if (!review) throw new ReviewStateError("not-found", `no review ${id} (${reviewStateRelativeDir(id)}/${REVIEW_STATE_FILE})`);
  return review;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Read-modify-write of one review under its lock: `change` returns the next record (or null for "write nothing to
 * review.json") and the journal summary. Exactly one journal line is appended per call.
 */
async function writeReview<T>(
  projectRoot: string,
  id: string,
  verb: string,
  options: ReviewStateOptions | undefined,
  change: (current: ReviewRecord | null, at: string) => { next: ReviewRecord | null; summary: string; result: T },
): Promise<T> {
  const dir = reviewDir(projectRoot, id);
  return withFileLock(path.join(dir, ".lock"), async () => {
    const current = await readReviewState(projectRoot, id);
    const at = iso(options);
    const { next, summary, result } = change(current, at);
    if (next) {
      next.updatedAt = at;
      for (const round of next.rounds) syncLastPass(round);
      await writeFileAtomic(path.join(dir, REVIEW_STATE_FILE), `${JSON.stringify(next, null, 2)}\n`);
    }
    // One append is one line: the journal stays readable when two processes write in turn.
    await appendFile(path.join(dir, REVIEW_STATE_JOURNAL), `- ${at} ${verb} ${oneLine(summary)}\n`, "utf8");
    return result;
  });
}

function currentRound(review: ReviewRecord): ReviewRound | undefined {
  return review.rounds[review.rounds.length - 1];
}

/** A round's passes; a round recorded before passes is one pass on its own range. Never mutates `round`. */
export function passesOf(round: ReviewRound): RoundPass[] {
  if (round.passes && round.passes.length > 0) return round.passes;
  return [{ number: 1, baseSha: round.baseSha, headSha: round.headSha, mode: null, package: round.package, attempts: Math.max(1, round.sessions.length), openedAt: round.openedAt, state: round.state }];
}

/** The pass the round's own fields describe: its last one. */
export function lastPassOf(round: ReviewRound): RoundPass {
  return passesOf(round).at(-1)!;
}

/** How a round was closed (R3, D-C1): published or its publication skipped, at a head and a time. */
export interface RoundClosureEntry { kind: "published" | "skipped"; round: number; headSha: string; at: string; verdict?: Verdict }

/** Every publication and skip of the record, oldest first. A record written before skips lists publications only. */
export function closuresOf(review: Pick<ReviewRecord, "publications" | "skips">): RoundClosureEntry[] {
  return [
    ...review.publications.map((entry): RoundClosureEntry => ({ kind: "published", round: entry.round, headSha: entry.headSha, at: entry.at, verdict: entry.verdict })),
    ...(Array.isArray(review.skips) ? review.skips : []).map((entry): RoundClosureEntry => ({ kind: "skipped", round: entry.round, headSha: entry.headSha, at: entry.at })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

/** The latest publication or skip of round number `round`, if it was closed. */
export function roundClosure(review: Pick<ReviewRecord, "publications" | "skips">, round: number): RoundClosureEntry | undefined {
  return closuresOf(review).filter((entry) => entry.round === round).at(-1);
}

/** Whether round `round` of the review was published or its publication skipped (any head): it is closed (R3, D-C1). */
function roundPublished(review: ReviewRecord, round: ReviewRound): boolean {
  return roundClosure(review, round.number) !== undefined;
}

function isSkipped(review: ReviewRecord, round: ReviewRound): boolean {
  return (review.skips ?? []).some((skip) => skip.round === round.number && skip.headSha === round.headSha);
}

/** Whether the round is closed at its own head: published or skipped there. */
function closedAtHead(review: ReviewRecord, round: ReviewRound): boolean {
  return isPublished(review, round) || isSkipped(review, round);
}

/** The mode a package's round.json records, read leniently: a package without a usable round.json records none. */
function packageMode(dir: string): RoundMode | undefined {
  try { return readRoundRecord(dir)?.mode; } catch { return undefined; }
}

/** The round's last pass follows the round's own state and package, so the two never disagree on disk. */
function syncLastPass(round: ReviewRound): void {
  if (!round.passes || round.passes.length === 0) return;
  const last = round.passes[round.passes.length - 1]!;
  last.state = round.state;
  last.package = round.package;
  last.baseSha = round.baseSha;
  last.headSha = round.headSha;
}

/**
 * Open the next pass of `round` on base..head (flow 566, R1): the round's number, sessions and settings stay, and the
 * fields that describe one head (range, package, plan, reviewers, findings, verdict) start again for it.
 */
function addPass(round: ReviewRound, baseSha: string, headSha: string, at: string): RoundPass {
  const passes = [...passesOf(round)];
  const pass: RoundPass = { number: passes.at(-1)!.number + 1, baseSha, headSha, mode: null, package: null, attempts: 1, openedAt: at, state: "planning" };
  round.passes = [...passes, pass];
  round.baseSha = baseSha;
  round.headSha = headSha;
  restartWork(round, at);
  return pass;
}

/** Start the round's current head over: what an earlier run planned, packaged or found no longer describes it. */
function restartWork(round: ReviewRound, at: string): void {
  round.package = null;
  delete round.prRound;
  delete round.pausedFrom;
  round.state = "planning";
  round.plan = null;
  round.reviewers = [];
  round.findings = null;
  round.verdict = null;
  round.updatedAt = at;
}

function isPublished(review: ReviewRecord, round: ReviewRound): boolean {
  return review.publications.some((publication) => publication.round === round.number && publication.headSha === round.headSha);
}

/** The state the rounds and publications imply, ignoring the out-of-round marks (stale, closed). */
function derivedState(review: ReviewRecord): ReviewLifecycle {
  const round = currentRound(review);
  if (!round) return "draft";
  if (isPublished(review, round)) return "published";
  return round.state === "ready" ? "ready" : "reviewing";
}

function settingsMatch(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b;
}

function addSession(round: ReviewRound, sessionId: string, at: string): void {
  round.sessions.push({ id: sessionId, openedAt: at, reason: round.sessions.length === 0 ? "start" : "restart" });
  round.sessionId = sessionId;
}

/** Whether a record is the review of this pull request and account (repo and viewer case-insensitive; null ≠ a login). */
function samePullRequest(review: ReviewRecord, repo: string, number: number, viewer: string | null): boolean {
  const recordViewer = typeof review.viewer === "string" ? review.viewer.toLowerCase() : null;
  return String(review.pr.repo).toLowerCase() === repo.toLowerCase()
    && review.pr.number === number
    && recordViewer === (viewer === null ? null : viewer.toLowerCase());
}

export interface OpenRoundInput {
  pr: { repo: string; number: number; url: string; repositoryId?: string };
  viewer?: string | null;
  baseSha: string;
  headSha: string;
  settingsKey?: string | null;
  deadline?: string;
  sessionId?: string | null;
  source?: ReviewSource;
  onHeadMove?: OnHeadMove;
  reopen?: boolean;
  /** Replace the last round on the same base and head (not published) by a new one; it is marked `abandoned`. */
  fresh?: boolean;
  /**
   * When this account was asked to review again (flow 566, R4). Needed to open the next round on the head a round was
   * published on, and only a request made after that publication counts.
   */
  requestedAt?: string;
}

/** `passed` (flow 566): a new head on an unpublished round opened the round's next pass instead of a new round. */
export type OpenAction = "created" | "reused" | "advanced" | "passed";
export interface OpenRoundResult { review: ReviewRecord; round: ReviewRound; action: OpenAction }

/**
 * `keryx review state open`: create the review on the first call and apply the round rule R5 against the LAST round
 * only (an older round with the same revision is not resurrected: going back to it is a new round).
 * - no rounds: round 1, `created`;
 * - last round has the same base and head and a matching settings key (null matches anything): `reused`, the round's
 *   state is untouched, and a session other than the current one is appended (`restart`) and becomes current;
 * - same base and head, another settings key, on a last round that is not published or abandoned: a new attempt of the
 *   same round and pass (flow 566, R4), `reused`; the new settings are kept and the pass starts over;
 * - another range on a last round that is not published, skipped or abandoned, whatever the settings: the round's next
 *   pass (flow 566, R1), `passed`; the round number stays and the review goes back to `reviewing`; a pass opened after
 *   the round's time budget is over (and no replay of its deadline) starts the budget again;
 * - the same range on an unpublished working round whose time budget is over (and no replay of its deadline): a new
 *   attempt of the same round and pass, `reused`, on a renewed budget;
 * - the published (or skipped, D-C1) head on a closed round: refused unless `requestedAt` is after the publication or
 *   skip (flow 566, R4); a new head after either is an author response;
 * - otherwise round N+1 with previousRound N, `advanced`, and the review goes back to `reviewing` (also out of stale).
 * `fresh` on a last round with the same base and head (not published) marks that round `abandoned` and opens N+1
 * (`advanced`), whatever the settings; on another range it changes nothing. A closed review is refused unless `reopen`. A reused round keeps the review's state, except that a reopened closed
 * review takes the state its rounds imply.
 */
export async function openReviewRound(projectRoot: string, input: OpenRoundInput, options?: ReviewStateOptions): Promise<OpenRoundResult> {
  const baseSha = fullSha(input.baseSha, "base");
  const headSha = fullSha(input.headSha, "head");
  const viewer = input.viewer?.trim() || null;
  const settingsKey = input.settingsKey?.trim() || null;
  if (input.deadline !== undefined && (!Number.isFinite(Date.parse(input.deadline)) || new Date(input.deadline).toISOString() !== input.deadline)) {
    throw new ReviewStateError("invalid", "deadline must be an ISO UTC timestamp");
  }
  if (input.requestedAt !== undefined && (!Number.isFinite(Date.parse(input.requestedAt)) || new Date(input.requestedAt).toISOString() !== input.requestedAt)) {
    throw new ReviewStateError("invalid", "requestedAt must be an ISO UTC timestamp");
  }
  const sessionId = input.sessionId?.trim() || null;
  const id = reviewStateId(input.pr.repo, input.pr.number, viewer);

  return writeReview<OpenRoundResult>(projectRoot, id, "open", options, (current, at) => {
    // Two pull requests can slug to one id (x.y/z#3 and x-y/z#3; o/r#1 viewer 2 and o/r-1#2): the record is never
    // taken over by the other one.
    if (current && !samePullRequest(current, input.pr.repo, input.pr.number, viewer)) {
      throw new ReviewStateError(
        "refused",
        `review ${id} belongs to ${current.pr.repo}#${current.pr.number}${current.viewer ? ` (viewer ${current.viewer})` : ""}, not ${input.pr.repo}#${input.pr.number}${viewer ? ` (viewer ${viewer})` : ""}; the ids collide and the record is left unchanged`,
      );
    }
    if (current?.state === "closed" && !input.reopen) {
      throw new ReviewStateError("refused", `review ${id} is closed; pass --reopen to open a round on it`);
    }
    const review: ReviewRecord = current ?? {
      schema: REVIEW_SCHEMA,
      version: REVIEW_SCHEMA_VERSION,
      id,
      pr: { ...input.pr },
      viewer,
      state: "draft",
      onHeadMove: input.onHeadMove ?? "ask",
      source: input.source ?? "session",
      createdAt: at,
      updatedAt: at,
      rounds: [],
      publications: [],
    };
    review.pr.url = input.pr.url;
    if (input.pr.repositoryId) review.pr.repositoryId = input.pr.repositoryId;
    // The source is who created the review and stays; the head-move policy is a setting a later open may change.
    if (current && input.onHeadMove) review.onHeadMove = input.onHeadMove;
    const reopened = current?.state === "closed";

    const last = currentRound(review);
    // A round already published is finished: a new review of the same revision starts the next round instead of
    // writing its plan, findings and sessions into the record of what was posted.
    const previousDeadline = last && sessionRoundDeadline(last.openedAt, sessionBudget(last.settingsKey), last.deadline);
    // A fresh launch after expiry is a new attempt of the same unpublished round (R4), never a new round number.
    // Replaying the original deadline remains idempotent.
    const budgetOver = last !== undefined && previousDeadline !== undefined && previousDeadline <= Date.parse(at)
      && (!input.deadline || input.deadline !== last.deadline);
    const restartExpired = last && last.state !== "ready" && last.state !== "paused" && budgetOver;
    // R4, D-C1: a published or skipped round is answered by a new head or a later review request, not by opening its
    // head again.
    const closure = last && roundClosure(review, last.number);
    if (last && closure && last.state !== "abandoned" && closure.headSha === headSha
      && !(input.requestedAt !== undefined && Date.parse(input.requestedAt) > Date.parse(closure.at))) {
      throw new ReviewStateError(
        "refused",
        `round ${last.number} is ${closure.kind}; a new round opens after the author responds — keryx review advance, or state open --requested-at <ISO> for a review request made after ${closure.at}`,
      );
    }
    const sameRange = last !== undefined && last.baseSha === baseSha && last.headSha === headSha && !closedAtHead(review, last);
    const abandoned = input.fresh === true && sameRange ? last : undefined;
    if (abandoned) {
      abandoned.state = "abandoned";
      delete abandoned.pausedFrom;
      abandoned.updatedAt = at;
    }
    if (last && !abandoned && last.state !== "abandoned" && !restartExpired && sameRange && settingsMatch(last.settingsKey, settingsKey)) {
      if (input.deadline && (!last.deadline || input.deadline < last.deadline)) last.deadline = input.deadline;
      if (last.settingsKey === null && settingsKey !== null) last.settingsKey = settingsKey;
      const restarted = sessionId !== null && sessionId !== last.sessionId;
      if (restarted) {
        addSession(last, sessionId, at);
        if (last.passes && last.passes.length > 0) last.passes[last.passes.length - 1]!.attempts += 1;
      }
      last.updatedAt = at;
      if (reopened) review.state = derivedState(review);
      return {
        next: review,
        summary: `round ${last.number} reused (${last.state})${restarted ? `, session ${sessionId}` : ""}${reopened ? ", reopened" : ""}`,
        result: { review, round: last, action: "reused" },
      };
    }

    // R4: other settings or an expired budget on the same range relaunch the unpublished round; its number changes only
    // after publication and an author response.
    if (last && !abandoned && sameRange && last.state !== "abandoned" && !roundPublished(review, last)) {
      const passes = [...passesOf(last)];
      passes[passes.length - 1]!.attempts += 1;
      passes[passes.length - 1]!.mode = null;
      last.passes = passes;
      restartWork(last, at);
      if (settingsKey !== null) last.settingsKey = settingsKey;
      if (input.deadline) last.deadline = input.deadline;
      if (restartExpired) {
        // The time budget counts from `openedAt` and stops at `deadline`: the new attempt starts both again.
        last.openedAt = at;
        if (!input.deadline) delete last.deadline;
      }
      syncLastPass(last);
      if (sessionId !== null && sessionId !== last.sessionId) addSession(last, sessionId, at);
      review.state = "reviewing";
      return {
        next: review,
        summary: `round ${last.number} relaunched ${restartExpired ? "after its time budget" : "with other settings"}${sessionId ? `, session ${sessionId}` : ""}${reopened ? ", reopened" : ""}`,
        result: { review, round: last, action: "reused" },
      };
    }

    // R1: what is not published (or skipped) is still the same round. A new head (or a return to an earlier one) is its
    // next pass.
    if (last && !abandoned && !sameRange && last.state !== "abandoned" && !roundPublished(review, last)) {
      const pass = addPass(last, baseSha, headSha, at);
      if (settingsKey !== null) last.settingsKey = settingsKey;
      // A pass opened after the round's time budget ran out starts the budget again, as the same-range relaunch does;
      // a budget still running carries over to the new pass. Replaying the recorded deadline renews nothing.
      if (budgetOver) {
        last.openedAt = at;
        if (!input.deadline) delete last.deadline;
      }
      if (input.deadline) last.deadline = input.deadline;
      if (sessionId !== null && sessionId !== last.sessionId) addSession(last, sessionId, at);
      review.state = "reviewing";
      return {
        next: review,
        summary: `round ${last.number} pass ${pass.number} ${baseSha.slice(0, 12)}..${headSha.slice(0, 12)}${sessionId ? `, session ${sessionId}` : ""}${reopened ? ", reopened" : ""}`,
        result: { review, round: last, action: "passed" },
      };
    }

    const round: ReviewRound = {
      number: last ? last.number + 1 : 1,
      baseSha,
      headSha,
      settingsKey,
      ...(input.deadline && { deadline: input.deadline }),
      state: "planning",
      previousRound: last ? last.number : null,
      package: null,
      sessionId: null,
      sessions: [],
      plan: null,
      reviewers: [],
      usage: { tokens: 0, costUsd: null },
      findings: null,
      verdict: null,
      openedAt: at,
      updatedAt: at,
      passes: [{ number: 1, baseSha, headSha, mode: null, package: null, attempts: 1, openedAt: at, state: "planning" }],
    };
    if (sessionId) addSession(round, sessionId, at);
    review.rounds.push(round);
    review.state = "reviewing";
    const action: OpenAction = last ? "advanced" : "created";
    return {
      next: review,
      summary: `${abandoned ? `round ${abandoned.number} abandoned (fresh), ` : ""}round ${round.number} ${action} ${baseSha.slice(0, 12)}..${headSha.slice(0, 12)}${sessionId ? `, session ${sessionId}` : ""}${reopened ? ", reopened" : ""}`,
      result: { review, round, action },
    };
  });
}

/** A Desk session can finish a solo round by writing a local verdict, without a managed package. */
export async function hasReadySoloReview(root: string, sessionId: string, target: ManagedReviewTarget): Promise<boolean> {
  try {
    const review = await readReviewState(root, target.reviewId);
    if (!review || review.source !== "desktop" || review.state !== "ready") return false;
    const round = currentRound(review);
    return !!round && round.state === "ready" && round.verdict !== null && VERDICTS.includes(round.verdict)
      && round.sessionId === sessionId && round.baseSha === target.baseSha && round.headSha === target.headSha
      && (target.round === undefined || round.number === target.round)
      && !!round.settingsKey && readDeskOptionsJson(round.settingsKey).orchestrator === false;
  } catch {
    // Missing, unfamiliar or unreadable evidence leaves the usual completion gate in place.
    return false;
  }
}

/** Persist an explicit operator Stop only while this session still owns the named unfinished round. */
export async function stopManagedReviewRound(root: string, sessionId: string, target: ManagedReviewTarget, ownsSession: () => boolean): Promise<void> {
  // The agent may not have run state open yet. Avoid creating an empty review directory on an early Stop.
  if (!await readReviewState(root, target.reviewId)) return;
  await writeReview(root, target.reviewId, "stop", undefined, (review, at) => {
    const round = review && currentRound(review);
    if (!review || review.state === "closed" || !round || round.state === "ready" || round.state === "paused" || round.state === "abandoned"
      || round.sessionId !== sessionId || round.baseSha !== target.baseSha || round.headSha !== target.headSha
      || (target.round !== undefined && round.number !== target.round) || !ownsSession()) {
      throw new ReviewStateError("refused", "This session no longer owns the active review round.");
    }
    round.pausedFrom = round.state as WorkingRoundState;
    round.state = "paused";
    round.updatedAt = at;
    return { next: review, result: undefined, summary: `round ${round.number} stopped by operator` };
  });
}

/**
 * The mirror of `stopManagedReviewRound`: a prompt that continues a managed review puts its paused round back to work.
 * Only the current round of an open review that is paused, has this base, head (and round number when given), lists
 * this session and is still owned by it. It takes the state it was paused from, or `dispatching` when a plan was
 * recorded (`planning` otherwise) for a round paused before that was kept. Returns whether a round was resumed;
 * nothing else is written, and a round that is not resumable is not an error.
 */
export async function resumeManagedReviewRound(root: string, sessionId: string, target: ManagedReviewTarget, ownsSession: () => boolean): Promise<boolean> {
  const resumable = (review: ReviewRecord | null): review is ReviewRecord => {
    const round = review && currentRound(review);
    return !!review && !!round && review.state !== "closed" && round.state === "paused"
      && (round.sessionId === sessionId || round.sessions.some((session) => session.id === sessionId))
      && round.baseSha === target.baseSha && round.headSha === target.headSha
      && (target.round === undefined || round.number === target.round) && ownsSession();
  };
  try {
    if (!resumable(await readReviewState(root, target.reviewId))) return false;
    await writeReview(root, target.reviewId, "resume", undefined, (review, at) => {
      if (!resumable(review)) throw new ReviewStateError("refused", "The review round is no longer paused for this session.");
      const round = currentRound(review)!;
      const to: WorkingRoundState = round.pausedFrom ?? (round.plan ? "dispatching" : "planning");
      round.state = to;
      delete round.pausedFrom;
      round.sessionId = sessionId;
      round.updatedAt = at;
      if (review.state === "draft" || review.state === "ready") review.state = "reviewing";
      return { next: review, result: undefined, summary: `round ${round.number} resumed by operator (${to})` };
    });
    return true;
  } catch (error) {
    if (error instanceof ReviewStateError && error.code === "refused") return false;
    throw error;
  }
}

export interface AbandonRoundInput {
  repo: string;
  number: number;
  /** The GitHub login the Desktop review runs as; a review recorded without a viewer is tried after the viewer's own. */
  viewer: string | null;
  baseSha: string;
  headSha: string;
  /** Recorded on the round and in the journal ("closed by the operator"). */
  reason: string;
}

export type AbandonRoundResult =
  | { action: "abandoned"; reviewId: string; round: number }
  | { action: "unchanged"; why: string };

/**
 * An operator decision (Close, Archive, Delete of a session attempt in Desktop) ends the review.json round it belongs
 * to: the current round of the pull request's review on the attempt's base and head that is not ready, published or
 * already abandoned becomes `abandoned` with `reason`. The next `openReviewRound` on that head then opens a new round
 * instead of reusing the one the operator dismissed. Nothing matching is not an error: the result says why nothing
 * changed, and nothing is written (no journal line). A review.json this keryx cannot read throws ReviewStateError.
 */
export async function abandonReviewRound(projectRoot: string, input: AbandonRoundInput, options?: ReviewStateOptions): Promise<AbandonRoundResult> {
  const baseSha = fullSha(input.baseSha, "base");
  const headSha = fullSha(input.headSha, "head");
  const reason = oneLine(input.reason) || "ended by the operator";
  const viewer = input.viewer?.trim() || null;
  const ids = [...new Set([reviewStateId(input.repo, input.number, viewer), reviewStateId(input.repo, input.number, null)])];
  const why = (review: ReviewRecord): string | undefined => {
    const round = currentRound(review);
    if (!round) return `review ${review.id} has no round`;
    if (round.baseSha !== baseSha || round.headSha !== headSha) {
      return `the current round ${round.number} of ${review.id} is on ${round.baseSha.slice(0, 12)}..${round.headSha.slice(0, 12)}, not this attempt's range`;
    }
    if (round.state === "ready" || round.state === "abandoned") return `round ${round.number} of ${review.id} is already ${round.state}`;
    if (isPublished(review, round)) return `round ${round.number} of ${review.id} is published`;
    if (isSkipped(review, round)) return `round ${round.number} of ${review.id} is skipped`;
    return undefined;
  };
  let first: string | undefined;
  for (const id of ids) {
    const found = await readReviewState(projectRoot, id);
    if (!found) continue;
    // Another pull request whose id collides, or another account's review, is never touched.
    const recordViewer = typeof found.viewer === "string" ? found.viewer.toLowerCase() : null;
    if (String(found.pr.repo).toLowerCase() !== input.repo.toLowerCase() || found.pr.number !== input.number ||
        (recordViewer !== null && recordViewer !== viewer?.toLowerCase())) continue;
    const skipped = why(found);
    if (skipped !== undefined) {
      first ??= skipped;
      continue;
    }
    try {
      return await writeReview<AbandonRoundResult>(projectRoot, id, "abandon", options, (current, at) => {
        const changed = current ? why(current) : `no review ${id}`;
        if (changed !== undefined || !current) throw new ReviewStateError("refused", changed ?? `no review ${id}`);
        const round = currentRound(current)!;
        round.state = "abandoned";
        delete round.pausedFrom;
        round.abandonedReason = reason;
        round.updatedAt = at;
        return { next: current, summary: `round ${round.number} abandoned: ${reason}`, result: { action: "abandoned", reviewId: id, round: round.number } };
      });
    } catch (error) {
      // Changed between the read and the lock (a session finished the round): nothing to abandon there any more.
      if (!(error instanceof ReviewStateError) || error.code !== "refused") throw error;
      first ??= error.message;
    }
  }
  return { action: "unchanged", why: first ??`no review.json for ${input.repo}#${input.number}` };
}

export interface RoundPatch {
  round?: number;
  /**
   * `state round --pass` (flow 566): open the round's next pass on this range before the other fields apply to it. The
   * round number does not change. The same range as the last pass opens nothing (a repeated call is safe).
   */
  pass?: { baseSha: string; headSha: string };
  state?: RoundState;
  package?: string;
  sessionId?: string;
  plan?: RoundPlan;
  reviewers?: RoundReviewer[];
  usage?: RoundUsage;
  findings?: RoundFindings;
  verdict?: Verdict;
}

const FORWARD: readonly RoundState[] = ["planning", "dispatching", "reconciling", "ready"];

/**
 * The round transitions. Forward along planning → dispatching → reconciling → ready, skipping a step allowed (the spec:
 * a missed call is recovered by the next one); `paused` from any state but ready; out of `paused` to any forward state,
 * ready included (a continuation may finish the report); nothing out of `ready`. Staying in the same state is a no-op,
 * so a repeated call is safe.
 */
export function roundTransitionAllowed(from: RoundState, to: RoundState): boolean {
  if (from === to) return true;
  if (from === "ready" || from === "abandoned" || to === "abandoned") return false;
  if (to === "paused") return true;
  if (from === "paused") return FORWARD.includes(to);
  return FORWARD.indexOf(to) > FORWARD.indexOf(from);
}

/** The fields a ready round still takes: what the final report and the bill say about it. */
const READY_ROUND_FIELDS: ReadonlySet<keyof RoundPatch> = new Set(["round", "verdict", "findings", "usage"]);

function projectRelativePackage(projectRoot: string, dir: string): string {
  const absolute = path.resolve(projectRoot, dir);
  if (!isPathInside(projectRoot, absolute) || path.resolve(projectRoot) === absolute) {
    throw new ReviewStateError("invalid", `package ${dir} is not a directory inside the project`);
  }
  return toPosix(path.relative(path.resolve(projectRoot), absolute));
}

function describePatch(patch: RoundPatch, prRound?: number): string {
  const parts: string[] = [];
  if (patch.pass) parts.push(`pass ${patch.pass.baseSha.slice(0, 12)}..${patch.pass.headSha.slice(0, 12)}`);
  if (patch.state) parts.push(`state ${patch.state}`);
  if (patch.package) parts.push(`package ${patch.package}${prRound === undefined ? "" : ` (PR round ${prRound})`}`);
  if (patch.sessionId) parts.push(`session ${patch.sessionId}`);
  if (patch.plan) parts.push(`plan ${patch.plan.slices},${patch.plan.waves},${patch.plan.assignments.done}/${patch.plan.assignments.total}`);
  for (const reviewer of patch.reviewers ?? []) parts.push(`${reviewer.role}=${reviewer.state}${reviewer.findings === undefined ? "" : `:${reviewer.findings}`}`);
  if (patch.usage) parts.push(`usage ${patch.usage.tokens}${patch.usage.costUsd === null ? "" : `,${patch.usage.costUsd}`}`);
  if (patch.findings) {
    const f = patch.findings;
    parts.push(`findings ${f.blocker},${f.major},${f.minor},${f.info},${f.carried},${f.rechecked}`);
  }
  if (patch.verdict) parts.push(`verdict ${patch.verdict}`);
  return parts.join(", ") || "touched";
}

/**
 * `keryx review state round`: update one round (the current one by default). A ready round takes only verdict,
 * findings and usage (a repeated `--state ready` is a no-op). The review state follows its current round
 * (ready → ready, otherwise reviewing); stale, closed and published are marks this call leaves alone, and updating an
 * older round never moves the review. `--package` also records the package's round.json number as the round's `prRound`.
 */
export async function updateReviewRound(projectRoot: string, id: string, patch: RoundPatch, options?: ReviewStateOptions): Promise<{ review: ReviewRecord; round: ReviewRound }> {
  const pkg = patch.package === undefined ? undefined : projectRelativePackage(projectRoot, patch.package);
  const passRange = patch.pass === undefined ? undefined : { baseSha: fullSha(patch.pass.baseSha, "base"), headSha: fullSha(patch.pass.headSha, "head") };
  const normalized: RoundPatch = { ...patch, ...(pkg !== undefined && { package: pkg }), ...(passRange !== undefined && { pass: passRange }) };
  // The package's own round number (round.json), read before the lock: the package is not review.json's to guard.
  const prRound = pkg === undefined ? undefined : readRoundNumber(path.resolve(projectRoot, pkg));
  const mode = pkg === undefined ? undefined : packageMode(path.resolve(projectRoot, pkg));
  return writeReview(projectRoot, id, "round", options, (current, at) => {
    if (!current) throw new ReviewStateError("not-found", `no review ${id}`);
    const round = patch.round === undefined ? currentRound(current) : current.rounds.find((r) => r.number === patch.round);
    if (!round) throw new ReviewStateError("not-found", patch.round === undefined ? `review ${id} has no round` : `review ${id} has no round ${patch.round}`);
    if (passRange !== undefined) {
      if (round !== currentRound(current)) throw new ReviewStateError("refused", `round ${round.number} of ${id} is not its current round; a pass goes on the current round`);
      if (round.state === "abandoned") throw new ReviewStateError("refused", `round ${round.number} of ${id} was abandoned; it takes no further passes`);
      if (roundPublished(current, round)) {
        throw new ReviewStateError("refused", `round ${round.number} of ${id} is ${roundClosure(current, round.number)!.kind}, so it takes no further pass; a new head after publication or a skip is a new round (keryx review advance)`);
      }
      if (round.baseSha !== passRange.baseSha || round.headSha !== passRange.headSha) addPass(round, passRange.baseSha, passRange.headSha, at);
    }

    if (round.state === "ready") {
      const refused = (Object.keys(normalized) as (keyof RoundPatch)[])
        .filter((key) => key !== "pass" && normalized[key] !== undefined && !READY_ROUND_FIELDS.has(key) && !(key === "state" && normalized.state === "ready"));
      if (refused.length > 0) {
        throw new ReviewStateError("refused", `round ${round.number} of ${id} is ready; it takes only --verdict, --findings and --usage (refused: ${refused.join(", ")})`);
      }
    }
    if (round.state === "abandoned") {
      throw new ReviewStateError("refused", `round ${round.number} of ${id} was abandoned (${round.abandonedReason ?? "replaced by a fresh round"}); it takes no further updates`);
    }
    if (normalized.state && !roundTransitionAllowed(round.state, normalized.state)) {
      throw new ReviewStateError("refused", `round ${round.number} of ${id} cannot go from ${round.state} to ${normalized.state}`);
    }

    if (normalized.state) round.state = normalized.state;
    if (round.state !== "paused") delete round.pausedFrom;
    if (normalized.package !== undefined) {
      round.package = normalized.package;
      // Another package without a round.json leaves no PR round: the earlier one described the earlier package.
      if (prRound === undefined) delete round.prRound;
      else round.prRound = prRound;
      const last = round.passes?.at(-1);
      if (last) last.mode = mode ?? null;
    }
    if (normalized.sessionId && normalized.sessionId !== round.sessionId) addSession(round, normalized.sessionId, at);
    if (normalized.plan) round.plan = normalized.plan;
    for (const reviewer of normalized.reviewers ?? []) {
      const index = round.reviewers.findIndex((r) => r.role === reviewer.role);
      if (index === -1) round.reviewers.push(reviewer);
      else round.reviewers[index] = reviewer;
    }
    if (normalized.usage) round.usage = normalized.usage;
    if (normalized.findings) round.findings = normalized.findings;
    if (normalized.verdict) round.verdict = normalized.verdict;
    round.updatedAt = at;

    if (round === currentRound(current) && (current.state === "draft" || current.state === "reviewing" || current.state === "ready" ||
        (passRange !== undefined && current.state === "stale"))) {
      current.state = round.state === "ready" ? "ready" : "reviewing";
    }
    return { next: current, summary: `round ${round.number} ${describePatch(normalized, prRound)}`, result: { review: current, round } };
  });
}

/**
 * `keryx review state publish`: record a publication of a round (the current one by default) at its head. The review
 * becomes `published` when the round is the current one. A closed review is refused. The round need not be ready: a
 * missed `--state ready` call must not block recording a publication that happened.
 */
export async function recordPublication(
  projectRoot: string,
  id: string,
  input: { verdict: Verdict; url?: string; round?: number },
  options?: ReviewStateOptions,
): Promise<{ review: ReviewRecord; round: ReviewRound }> {
  return writeReview(projectRoot, id, "publish", options, (current, at) => {
    if (!current) throw new ReviewStateError("not-found", `no review ${id}`);
    if (current.state === "closed") throw new ReviewStateError("refused", `review ${id} is closed`);
    const round = input.round === undefined ? currentRound(current) : current.rounds.find((r) => r.number === input.round);
    if (!round) throw new ReviewStateError("not-found", input.round === undefined ? `review ${id} has no round` : `review ${id} has no round ${input.round}`);
    current.publications.push({ round: round.number, headSha: round.headSha, verdict: input.verdict, ...(input.url && { url: input.url }), at });
    if (round === currentRound(current)) current.state = "published";
    return { next: current, summary: `round ${round.number} ${input.verdict}${input.url ? ` ${input.url}` : ""}`, result: { review: current, round } };
  });
}

/**
 * `keryx review state skip`: record that the operator skipped the publication of a round (the current one by default) at
 * `headSha` (the round's head by default; it must be the head of one of its passes). A skip closes the round as a
 * publication does (flow 566, D-C1): no further pass opens in it, and `open` starts the next round only on an author
 * response after the skip. Recorded once per round and head: a repeated skip writes nothing (`recorded: false`). A closed
 * review, an abandoned round and a round published at that head are refused. The review's state is left as it is.
 */
export async function recordSkip(
  projectRoot: string,
  id: string,
  input: { round?: number; headSha?: string } = {},
  options?: ReviewStateOptions,
): Promise<{ review: ReviewRecord; round: ReviewRound; recorded: boolean }> {
  const head = input.headSha === undefined ? undefined : fullSha(input.headSha, "head");
  return writeReview<{ review: ReviewRecord; round: ReviewRound; recorded: boolean }>(projectRoot, id, "skip", options, (current, at) => {
    if (!current) throw new ReviewStateError("not-found", `no review ${id}`);
    if (current.state === "closed") throw new ReviewStateError("refused", `review ${id} is closed`);
    const round = input.round === undefined ? currentRound(current) : current.rounds.find((r) => r.number === input.round);
    if (!round) throw new ReviewStateError("not-found", input.round === undefined ? `review ${id} has no round` : `review ${id} has no round ${input.round}`);
    if (round.state === "abandoned") throw new ReviewStateError("refused", `round ${round.number} of ${id} was abandoned; there is nothing to skip`);
    const headSha = head ?? round.headSha;
    if (!passesOf(round).some((pass) => pass.headSha === headSha)) {
      throw new ReviewStateError("refused", `round ${round.number} of ${id} has no pass on ${headSha.slice(0, 12)}`);
    }
    if (current.publications.some((entry) => entry.round === round.number && entry.headSha === headSha)) {
      throw new ReviewStateError("refused", `round ${round.number} of ${id} is published at ${headSha.slice(0, 12)}; there is nothing to skip`);
    }
    if ((current.skips ?? []).some((entry) => entry.round === round.number && entry.headSha === headSha)) {
      return { next: null, summary: `round ${round.number} already skipped at ${headSha.slice(0, 12)}`, result: { review: current, round, recorded: false } };
    }
    current.skips = [...(current.skips ?? []), { round: round.number, headSha, at }];
    return { next: current, summary: `round ${round.number} skipped at ${headSha.slice(0, 12)}`, result: { review: current, round, recorded: true } };
  });
}

/** What recording a Desktop skip did: `unchanged` when nothing matches or it is already recorded, `failed` when it could not tell. */
export type SkipRecordResult =
  | { kind: "recorded"; note: string }
  | { kind: "unchanged"; note: string }
  | { kind: "failed"; note: string };

/** The Desktop attempt whose publication was skipped: its reviewed range, and what ties it to one round of it. */
export interface SkippedAttempt { baseSha: string; headSha: string; sessionId?: string | undefined; prRound?: number | undefined }

/**
 * The round of `review` a skipped attempt belongs to: not abandoned and holding the attempt's head as one of its passes
 * (a base-only move does not change the revision, R2), narrowed to the rounds its session ran, then to its PR round, when
 * the attempt names them. The newest of what remains.
 */
export function skippedRound(review: ReviewRecord, attempt: SkippedAttempt): ReviewRound | undefined {
  const head = attempt.headSha.toLowerCase();
  const holding = review.rounds.filter((round) => round.state !== "abandoned" && passesOf(round).some((pass) => pass.headSha === head));
  const narrow = (rounds: ReviewRound[], keep: (round: ReviewRound) => boolean) => {
    const kept = rounds.filter(keep);
    return kept.length > 0 ? kept : rounds;
  };
  const { sessionId, prRound } = attempt;
  const bySession = sessionId === undefined ? holding
    : narrow(holding, (round) => round.sessionId === sessionId || round.sessions.some((session) => session.id === sessionId));
  const byRound = prRound === undefined ? bySession : narrow(bySession, (round) => round.prRound === prRound);
  return byRound.at(-1);
}

/**
 * Record a Desktop "Skip" in the review.json of the attempt's pull request (flow 566, D-C1), once per round and head.
 * Tried in each project root in turn (the attempt's own first), with the account's review before one recorded without an
 * account. Never throws: the skip itself stands (publication-skipped.json in the attempt), so a failure to record it is
 * returned for the caller to report, never to undo it.
 */
export async function recordSkipForAttempt(roots: readonly string[], key: { repo: string; number: number; viewer: string },
  attempt: SkippedAttempt, options?: ReviewStateOptions): Promise<SkipRecordResult> {
  let unchanged = "no review.json round matches this attempt";
  try {
    const ids = [...new Set([reviewStateId(key.repo, key.number, key.viewer || null), reviewStateId(key.repo, key.number, null)])];
    for (const root of [...new Set(roots.filter(Boolean))]) {
      for (const id of ids) {
        const review = await readReviewState(root, id);
        if (!review) continue;
        const viewer = typeof review.viewer === "string" ? review.viewer.toLowerCase() : null;
        if (String(review.pr.repo).toLowerCase() !== key.repo.toLowerCase() || review.pr.number !== key.number ||
            (viewer !== null && viewer !== key.viewer.toLowerCase())) continue;
        const round = skippedRound(review, attempt);
        if (!round) {
          unchanged = `no round of ${id} holds this attempt's head`;
          continue;
        }
        const result = await recordSkip(root, id, { round: round.number, headSha: attempt.headSha }, options);
        return result.recorded
          ? { kind: "recorded", note: `recorded the skip of round ${round.number} of ${id}` }
          : { kind: "unchanged", note: `round ${round.number} of ${id} is already skipped at this head` };
      }
    }
    return { kind: "unchanged", note: unchanged };
  } catch (error) {
    return { kind: "failed", note: `The publication was skipped, but review.json could not record it: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

export type ReviewMark = "stale" | "closed" | "ready";
export const REVIEW_MARKS: readonly ReviewMark[] = ["stale", "closed", "ready"];

/**
 * `keryx review state mark`: the review's state outside a round. `closed` from anything; `stale` needs a round and an
 * open review; `ready` clears stale without a new round and takes the state the current round implies (published,
 * ready or reviewing). A closed review is reopened only by `open --reopen`.
 */
export async function markReview(projectRoot: string, id: string, mark: ReviewMark, options?: ReviewStateOptions): Promise<{ review: ReviewRecord }> {
  return writeReview(projectRoot, id, "mark", options, (current) => {
    if (!current) throw new ReviewStateError("not-found", `no review ${id}`);
    const from = current.state;
    if (mark === "closed") {
      current.state = "closed";
    } else {
      if (from === "closed") throw new ReviewStateError("refused", `review ${id} is closed; open a round with --reopen instead`);
      if (current.rounds.length === 0) throw new ReviewStateError("refused", `review ${id} has no round to mark ${mark}`);
      current.state = mark === "stale" ? "stale" : derivedState(current);
    }
    return { next: current, summary: `${from} -> ${current.state}`, result: { review: current } };
  });
}

/** `keryx review state note`: one journal line, review.json untouched. The review must exist and be readable. */
export async function appendNote(projectRoot: string, id: string, text: string, options?: ReviewStateOptions): Promise<{ review: ReviewRecord }> {
  const line = oneLine(text);
  if (!line) throw new ReviewStateError("invalid", "a note needs text");
  return writeReview(projectRoot, id, "note", options, (current) => {
    if (!current) throw new ReviewStateError("not-found", `no review ${id}`);
    return { next: null, summary: line, result: { review: current } };
  });
}

/** Read one review, refusing a missing one. */
export async function showReviewState(projectRoot: string, id: string): Promise<ReviewRecord> {
  return requireReview(projectRoot, id);
}

export interface ReviewStateListing {
  reviews: ReviewRecord[];
  /** Directories whose review.json is foreign or broken: reported, never rewritten. */
  unreadable: { id: string; code: ReviewStateErrorCode; reason: string }[];
}

/** Every review of the project, by id. A directory with no review.json is skipped. */
export async function listReviewStates(projectRoot: string): Promise<ReviewStateListing> {
  const root = path.join(projectRoot, REVIEW_STATE_DIR);
  let entries: string[];
  try {
    entries = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { reviews: [], unreadable: [] };
    throw new ReviewStateError("unreadable", `cannot list ${REVIEW_STATE_DIR}`, { cause: error });
  }
  const listing: ReviewStateListing = { reviews: [], unreadable: [] };
  for (const id of entries.sort()) {
    try {
      const review = await readRecordFile(path.join(root, id, REVIEW_STATE_FILE));
      if (review) listing.reviews.push(review);
    } catch (error) {
      if (!(error instanceof ReviewStateError)) throw error;
      listing.unreadable.push({ id, code: error.code, reason: error.message });
    }
  }
  return listing;
}
