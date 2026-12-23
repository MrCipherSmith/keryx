import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { localBadge, type BadgeCard, type BadgeRun } from "./board-badges";
import type { ReviewBoardSnapshot } from "./board-types";
import { ensureKeryxConfigDir, keryxDataDir, readConfigFile } from "../lib/config-dir";
import { processPresence, type ProcessIdentity } from "../lib/hub-machine/process-identity";
import { deskOptionsKey, parseDeskReviewOptions, type DeskReviewOptions } from "./desk-run-options";
import type { OnHeadMove } from "./head-move";
import { isPublicationVerdict, PUBLICATION_DRAFT, PUBLICATION_RECEIPT, PUBLICATION_SKIPPED, receiptVerdict, type PublicationOutcome, type PublicationVerdict } from "./desk-publication-types";
import { canContinueDeskRun, DESK_RUN_SCOPE, type DeskReviewAction } from "./desk-run-types";
import { summarizeReviewerAssignments } from "./reviewer-activity";
import type { ReviewAttemptSummary, ReviewOnHeadMove, ReviewRow, ReviewSource } from "./review-entity";
import type { DeskFinish, DeskQuestion, DeskRevision, DeskRun, DeskRunKey, DeskRunSnapshot, DeskSchedule } from "./desk-run-types";
import type { RoundPlacement } from "./update-round";
import { parsePublicationReceipt, receiptPublished } from "./publication-guard";
import { savedReviewSettings } from "./review-state-rows";

export const deskRunRoot = () => path.join(keryxDataDir(), "desktop-review");
export const MAX_SCHEDULED_PREFLIGHT_ATTEMPTS = 3;
/** `desk-run continue` of an attempt an agent session runs: no Desktop worker exists to continue. */
export const SESSION_ATTEMPT_CONTINUE =
  "unavailable: This review runs in an agent session, not in a Desktop review worker, so `desk-run continue` cannot resume it. " +
  "Send the next message in that session, or start the review again from Desktop.";
/** `desk-run cancel` of an attempt an agent session runs: the store cannot stop the session's turn. */
export const SESSION_ATTEMPT_CANCEL =
  "unavailable: This review runs in an agent session, so `desk-run cancel` cannot stop it. " +
  "Stop the session's turn (Stop in its composer); the attempt is then marked paused, and can be closed or archived.";
const maxScheduledWorkers = 4;
const liveStates = "('running', 'cancelling')";
const unsettledStates = "('running', 'cancelling', 'recoverable')";
// Keep the coordinator slot intact for workers running an older binary.
const questionRows = `SELECT run_id, question_id, question, answer, 0 AS reviewer, rowid AS seq FROM review_questions
  UNION ALL SELECT run_id, question_id, question, answer, 1 AS reviewer, rowid AS seq FROM reviewer_questions`;
const scheduledReservation = "state IN ('queued','running','cancelling') AND json_extract(details,'$.source')='scheduled'";
/** A queued request superseded before it ever started: it spent nothing and is not an attempt of its Review. */
const neverStarted = (r = "") => `(${r}state='skipped' AND coalesce(json_extract(${r}details,'$.phase'),'')='Superseded'
  AND json_extract(${r}details,'$.startedAt') IS NULL AND json_extract(${r}details,'$.result') IS NULL
  AND json_extract(${r}details,'$.usage') IS NULL)`;
const FINISHED_STATES: ReadonlySet<DeskRun["state"]> = new Set(["completed", "partial", "budget"]);
type ScheduledLink = { project: string; runId: string };
const linkedUnsettledRow = `FROM runs WHERE id=? AND repo=? AND pr=? AND viewer=?
  AND state IN ${unsettledStates} AND json_extract(details,'$.source')='scheduled'
  AND json_extract(details,'$.schedule.project')=?`;
const linkParams = (key: DeskRunKey, link: ScheduledLink): [string, string, number, string, string] =>
  [link.runId, key.repositoryId, key.number, key.viewer, link.project];
export interface Attempt {
  key: DeskRunKey;
  cwd: string;
  run: DeskRun;
  pid: number | null;
  workerIdentity?: ProcessIdentity | undefined;
  taskToken?: string | undefined;
}
/**
 * A requested range. `authorRequested` (flow 566, R4): the author asked this account for a review again after the round
 * was closed, which is an answer even on the same head. It is kept in the attempt's details, where placement reads it.
 */
export type RequestedRevision = DeskRevision & { authorRequested?: boolean };
// An attempt's Review placement lives in these columns only; `details` never carries it. `pass` (flow 566) came later
// than the others: a row placed before it has none and reads as its round's only pass.
const reviewColumns = [["review_id", "TEXT"], ["round", "INTEGER"], ["previous_run_id", "TEXT"], ["pass", "INTEGER"]] as const;
const storedDetails = (run: DeskRun, extra?: object) =>
  JSON.stringify({ ...run, ...extra, reviewId: undefined, round: undefined, pass: undefined, previousRunId: undefined, publicationAt: undefined });
type Placement = { reviewId?: string | null | undefined; round?: number | null | undefined; pass?: number | null | undefined; previousRunId?: string | null | undefined };
/** A row read from a store that predates Reviews has no placement and the run stays as it was. */
function place(run: DeskRun, { reviewId, round, pass, previousRunId }: Placement) {
  if (typeof reviewId !== "string") return;
  run.reviewId = reviewId;
  if (typeof round === "number") run.round = round;
  if (typeof pass === "number") run.pass = pass;
  run.previousRunId = previousRunId ?? null;
}
interface Row {
  request: string;
  details: string;
  pid: number | null;
  cwd: string;
  review_id?: string | null;
  round?: number | null;
  pass?: number | null;
  previous_run_id?: string | null;
}
const decode = (row: Row): Attempt => {
  const { workerIdentity, taskToken, ...run } = JSON.parse(row.details) as DeskRun & { workerIdentity?: ProcessIdentity; taskToken?: string };
  place(run, { reviewId: row.review_id, round: row.round, pass: row.pass, previousRunId: row.previous_run_id });
  return { key: JSON.parse(row.request) as DeskRunKey, run, pid: row.pid, cwd: row.cwd, workerIdentity, taskToken };
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
function processMayRemain(pid: number, identity?: ProcessIdentity): boolean {
  if (identity?.pid === pid && Number.isSafeInteger(identity.pgid) && identity.pgid > 0 &&
      typeof identity.startedAt === "string" && identity.startedAt) return processPresence(identity) !== "absent";
  // Checkpoints from prior versions and platforms without identity support
  // retain the conservative numeric check.
  return alive(pid) || (process.platform !== "win32" && alive(-pid));
}

// A dead worker can leave its last session checkpoints in both current and older history rows.
function finalizeReviewerProgress(run: DeskRun) {
  const progress = run.reviewerProgress;
  if (!progress) return;
  if (["running", "cancelling", "queued"].includes(run.state)) {
    if (progress.completed === undefined && progress.sessions.length) progress.completed = summarizeReviewerAssignments(progress.sessions).completed;
    return;
  }
  for (const session of progress.sessions) {
    if (session.state === "running" || session.state === "planned") session.state = "unknown";
  }
  const summary = summarizeReviewerAssignments(progress.sessions);
  // Only the verified queue knows which observed sessions belong to the plan.
  Object.assign(progress, summary, { completed: progress.completed ?? summary.completed });
}

type PlacedAttempt = { seq: number; id: string; round: number; pass: number | null; created: string | null; base: string | null; head: string | null; settings: string | null; superseded: number };
/** What only a row still to be placed is asked: whether it answers a new review request. */
type RequestedRow = { requested: number };
/**
 * Rounds follow time; a round is one answer to the author (flow 566, R1/R4), so the next round opens only once the
 * current round is published or skipped (`closed`) and the author answered it: another head, or a new review request
 * (`requested`). A base-only move is no revision change (R2). A continuation joins its predecessor's round and pass; the
 * same head as the current round's last pass is a retry of that pass, whatever its base or settings. On an unpublished round
 * any other head (a new one, or a return to an earlier one) is the round's next pass. A request superseded before it started counts for
 * none of this, so the next request takes its place. Rows placed before passes (D-R1) are never renumbered; they read as
 * pass 1.
 */
function roundFor(placed: PlacedAttempt[], run: Pick<PlacedAttempt, "base" | "head" | "settings"> & { previousId: string | null } & RequestedRow,
  closed: (round: number) => boolean | "legacy") {
  const linked = run.previousId === null ? undefined : placed.find(attempt => attempt.id === run.previousId);
  if (linked) return { round: linked.round, pass: linked.pass ?? 1, previous: linked.id };
  const counted = placed.filter(attempt => !attempt.superseded);
  const top = counted.reduce<number | null>((max, attempt) => max === null || attempt.round > max ? attempt.round : max, null);
  if (top === null) return { round: 1, pass: 1, previous: null };
  const inTop = counted.filter(attempt => attempt.round === top);
  const previous = inTop.reduce((a, b) => ((b.created ?? "") > (a.created ?? "") || (b.created === a.created && b.seq > a.seq) ? b : a)).id;
  const isClosed = closed(top);
  if (isClosed === "legacy") {
    // Migrating a store that predates Reviews: its history is numbered as it was then (D-R1), every range its own round.
    const same = inTop.filter(attempt => attempt.base === run.base && attempt.head === run.head);
    const again = same.length > 0 && (run.settings === null ||
      !same.some(attempt => attempt.settings !== null) || same.some(attempt => attempt.settings === run.settings));
    return { round: again ? top : top + 1, pass: null, previous };
  }
  const lastPass = Math.max(...inTop.map(attempt => attempt.pass ?? 1));
  const inLastPass = inTop.filter(attempt => (attempt.pass ?? 1) === lastPass);
  if (isClosed) {
    const answered = !!run.requested || !inLastPass.some(attempt => attempt.head === run.head);
    return answered ? { round: top + 1, pass: 1, previous } : { round: top, pass: lastPass, previous };
  }
  const retry = inLastPass.some(attempt => attempt.head === run.head);
  return { round: top, pass: retry ? lastPass : lastPass + 1, previous };
}

export class DeskRunStore {
  private readonly db: Database;
  private placedColumns?: Set<string> | undefined;
  constructor(readonly root = deskRunRoot(), readOnly = false) {
    if (readOnly) {
      this.db = new Database(path.join(root, "runs.sqlite"), { readonly: true });
      this.db.exec("PRAGMA busy_timeout=8000");
      return;
    }
    ensureKeryxConfigDir(root);
    this.db = new Database(path.join(root, "runs.sqlite"));
    this.db.exec("PRAGMA busy_timeout=8000");
    this.db.exec(`CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, repo TEXT NOT NULL, pr INTEGER NOT NULL, viewer TEXT COLLATE NOCASE NOT NULL,
      state TEXT NOT NULL, pid INTEGER, cwd TEXT NOT NULL, request TEXT NOT NULL, details TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS review_questions (
      run_id TEXT PRIMARY KEY, question_id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT
    );
    CREATE TABLE IF NOT EXISTS reviewer_questions (
      run_id TEXT NOT NULL, question_id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT,
      PRIMARY KEY(run_id, question_id)
    );
    CREATE TRIGGER IF NOT EXISTS clear_stopped_reviewer_questions AFTER UPDATE OF state ON runs
      WHEN OLD.state='running' AND NEW.state!='running' BEGIN
        DELETE FROM reviewer_questions WHERE run_id=NEW.id;
      END;
    CREATE TABLE IF NOT EXISTS history_scans (
      cwd TEXT NOT NULL, repo TEXT NOT NULL, pr INTEGER NOT NULL, viewer TEXT COLLATE NOCASE NOT NULL,
      scanned INTEGER NOT NULL, PRIMARY KEY(cwd,repo,pr,viewer)
    );
    CREATE INDEX IF NOT EXISTS review_history ON runs(repo, viewer, pr);
    CREATE INDEX IF NOT EXISTS session_attempts ON runs(cwd,json_extract(details,'$.sessionId'),viewer)
      WHERE json_extract(details,'$.sessionId') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS active_scheduled ON runs(id) WHERE ${scheduledReservation};
    CREATE UNIQUE INDEX IF NOT EXISTS active_pr_worker ON runs(repo, pr) WHERE state IN ${liveStates} AND json_extract(details,'$.source') != 'session';
    CREATE UNIQUE INDEX IF NOT EXISTS next_pr_for_viewer ON runs(repo, pr, viewer) WHERE state='queued';
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, repo TEXT NOT NULL, pr INTEGER NOT NULL, viewer TEXT COLLATE NOCASE NOT NULL,
      closed_at TEXT, on_head_move TEXT NOT NULL DEFAULT 'ask' CHECK (on_head_move IN ('ask','follow','ignore')),
      UNIQUE (repo, pr, viewer)
    );`);
    // Session-owned reviews do not reserve the single Desktop worker slot.
    this.db.exec("DROP INDEX IF EXISTS active_pr");
    // One immediate transaction, so two windows opening an older database cannot both add the columns.
    this.atomic(() => {
      const present = this.runColumns();
      for (const [name, type] of reviewColumns) if (!present.has(name)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type}`);
      this.placedColumns = undefined;
      this.db.exec("CREATE INDEX IF NOT EXISTS review_rounds ON runs(review_id, round)");
      // A store that predates Reviews is placed as its history was numbered then (D-R1); flow 566 rules are for new rows.
      this.assignReviews(!present.has("review_id"));
    });
  }

  close() {
    this.db.close();
  }
  private runColumns() {
    return new Set(this.db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('runs')").all().map(c => c.name));
  }
  /** A read-only store may open a database that predates Reviews (or passes); it reads absent columns as NULL and never migrates. */
  private placement(alias = "") {
    this.placedColumns ??= this.runColumns();
    const columns = this.placedColumns;
    const placed = reviewColumns.slice(0, 3).every(([name]) => columns.has(name));
    const column = (name: string) => (placed && columns.has(name) ? alias + name : "NULL");
    return { reviewId: column("review_id"), round: column("round"), previousRunId: column("previous_run_id"), pass: column("pass") };
  }

  /**
   * Whether round `round` of Review `reviewId` is closed for R1/R4 (flow 566): one of its attempts was published or its
   * publication skipped (D-C1). Read from the same receipt and skip marker {@link publication} reads.
   */
  private roundClosed(reviewId: string, round: number): boolean {
    type Item = { id: string; state: DeskRun["state"]; coverage: string | null; reviewed: number; source: DeskRun["source"]; action: string | null };
    const rows = this.db.query<Item, [string, number]>(`SELECT id, state, json_extract(details,'$.result.coverage') AS coverage,
        coalesce(json_type(details,'$.result.reviewed') = 'object', 0) AS reviewed, json_extract(details,'$.source') AS source,
        json_extract(details,'$.decision.action') AS action
      FROM runs WHERE review_id=? AND round=?`).all(reviewId, round);
    return rows.some(row => !!row.reviewed && row.source !== "existing" && row.action !== "archive" && row.action !== "delete" &&
      (() => { const outcome = this.publication(row.id, row.state, row.coverage); return outcome === "published" || outcome === "skipped"; })());
  }

  /** Place every attempt without a Review, in creation order. Runs inside the caller's transaction and
   * touches only unassigned rows, so a round number once shown is never renumbered. Each Review's placed
   * attempts are read once per call and kept in memory while its pending rows are placed. */
  private assignReviews(legacy = false) {
    type Pending = PlacedAttempt & RequestedRow & { repo: string; pr: number; viewer: string; previousId: string | null };
    const pending = this.db.query<Pending, []>(`SELECT rowid AS seq, id, repo, pr, viewer, json_extract(details,'$.createdAt') AS created,
        json_extract(details,'$.baseSha') AS base, json_extract(details,'$.headSha') AS head,
        coalesce(json_extract(details,'$.effectiveOptionsKey'),json_extract(details,'$.options')) AS settings,
        json_extract(details,'$.continuation.previousId') AS previousId, ${neverStarted()} AS superseded,
        coalesce(json_extract(details,'$.authorRequested')=1 OR json_extract(details,'$.schedule.event')='review_requested', 0) AS requested
      FROM runs WHERE review_id IS NULL ORDER BY json_extract(details,'$.createdAt'), rowid`).all();
    const placed = new Map<string, PlacedAttempt[]>();
    for (const row of pending) {
      const reviewId = this.reviewFor(row.repo, row.pr, row.viewer);
      let attempts = placed.get(reviewId);
      if (!attempts) {
        attempts = this.db.query<PlacedAttempt, [string]>(`SELECT rowid AS seq, id, round, pass, json_extract(details,'$.createdAt') AS created,
            json_extract(details,'$.baseSha') AS base, json_extract(details,'$.headSha') AS head,
            coalesce(json_extract(details,'$.effectiveOptionsKey'),json_extract(details,'$.options')) AS settings, ${neverStarted()} AS superseded
          FROM runs WHERE review_id=? AND round IS NOT NULL`).all(reviewId);
        placed.set(reviewId, attempts);
      }
      const { round, pass, previous } = roundFor(attempts, row, (top) => legacy ? "legacy" : this.roundClosed(reviewId, top));
      this.db.run("UPDATE runs SET review_id=?, round=?, pass=?, previous_run_id=? WHERE rowid=? AND review_id IS NULL",
        [reviewId, round, pass, previous, row.seq]);
      attempts.push({ ...row, round, pass });
    }
  }

  /** The account is part of the key: the viewer column compares case-insensitively. */
  private reviewFor(repo: string, pr: number, viewer: string): string {
    const existing = this.db.query<{ id: string }, [string, number, string]>(
      "SELECT id FROM reviews WHERE repo=? AND pr=? AND viewer=?").get(repo, pr, viewer);
    if (existing) return existing.id;
    const id = randomUUID();
    this.db.run("INSERT INTO reviews (id,repo,pr,viewer) VALUES (?,?,?,?)", [id, repo, pr, viewer]);
    return id;
  }

  atomic<T>(fn: () => T) {
    return this.db.transaction(fn).immediate();
  }
  directory(id: string) {
    return path.join(this.root, "attempts", id);
  }

  private transcriptUpdatedAt(id: string): string | undefined {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return;
    const directory = this.directory(id);
    const run = path.join(directory, "run");
    try {
      if (!lstatSync(directory).isDirectory() || !lstatSync(run).isDirectory()) return;
      const log = lstatSync(path.join(run, "events.ndjson"));
      if (log.isFile() && log.size > 0) return log.mtime.toISOString();
    } catch { /* The transcript may not exist yet. */ }
  }

  byId(id: string): Attempt | undefined {
    const row = this.db.query<Row, [string]>("SELECT * FROM runs WHERE id=?").get(id);
    return row ? decode(row) : undefined;
  }

  openQuestion(runId: string, question: DeskQuestion): void {
    const reviewer = question.reviewerSessionId !== undefined || question.reviewContext === true;
    const table = reviewer ? "reviewer_questions" : "review_questions";
    const insert = `INSERT INTO ${table} (run_id, question_id, question, answer)
      SELECT id, ?, ?, NULL FROM runs WHERE id=? AND state='running' AND json_extract(details,'$.source')='manual'
      AND NOT EXISTS (SELECT 1 FROM (${questionRows}) q WHERE q.run_id=runs.id AND q.question_id=?)`;
    const replaceCoordinator = `ON CONFLICT(run_id) DO UPDATE SET question_id=excluded.question_id, question=excluded.question, answer=NULL
      WHERE review_questions.answer IS NOT NULL`;
    const inserted = this.db.run(reviewer ? insert : insert + " " + replaceCoordinator,
      [question.id, JSON.stringify(question), runId, question.id]);
    if (!inserted.changes) throw new Error("stale: Review is no longer available for a question.");
  }

  pendingQuestions(runId: string): DeskQuestion[] {
    const rows = this.db.query<{ question: string }, [string]>(`SELECT question FROM (${questionRows}) q
      JOIN runs ON runs.id=q.run_id WHERE run_id=? AND runs.state='running' AND answer IS NULL
      AND json_extract(runs.details,'$.source')='manual' ORDER BY reviewer, seq`).all(runId);
    return rows.map(row => JSON.parse(row.question) as DeskQuestion);
  }

  pendingQuestion(runId: string): DeskQuestion | undefined {
    return this.pendingQuestions(runId)[0];
  }

  hasPendingQuestion(runId: string): boolean {
    return !!this.db.query(`SELECT 1 FROM (${questionRows}) q JOIN runs ON runs.id=q.run_id
      WHERE q.run_id=? AND runs.state='running' AND q.answer IS NULL LIMIT 1`).get(runId);
  }

  /** The child gets null while waiting and undefined after cancellation or teardown. */
  questionAnswer(runId: string, questionId: string): string | null | undefined {
    return this.db.query<{ answer: string | null }, [string,string]>(`SELECT answer FROM (${questionRows}) q
      JOIN runs ON runs.id=q.run_id WHERE run_id=? AND question_id=? AND runs.state='running'`).get(runId, questionId)?.answer;
  }

  clearQuestion(runId: string, questionId: string): void {
    this.db.run("DELETE FROM review_questions WHERE run_id=? AND question_id=?", [runId, questionId]);
    this.db.run("DELETE FROM reviewer_questions WHERE run_id=? AND question_id=?", [runId, questionId]);
  }

  answerQuestion(key: DeskRunKey, runId: string, questionId: string, answer: string): void {
    this.atomic(() => {
      const row = this.db.query<{ question: string; reviewer: number }, [string,string,string,number,string]>(
        `SELECT question,reviewer FROM (${questionRows}) q JOIN runs ON runs.id=q.run_id
         WHERE run_id=? AND question_id=? AND repo=? AND pr=? AND viewer=?
         AND state='running' AND answer IS NULL AND json_extract(details,'$.source')='manual'`)
        .get(runId, questionId, key.repositoryId, key.number, key.viewer);
      if (!row) throw new Error("stale: This review question is no longer waiting for an answer.");
      const question = JSON.parse(row.question) as DeskQuestion;
      if (!answer.trim() || answer.length > 2000 || answer.includes("\0") ||
          (!question.allowFreeform && !question.options.some(o => o.id === answer))) {
        throw new Error("invalid: Choose a listed option or enter an allowed reply.");
      }
      const table = row.reviewer ? "reviewer_questions" : "review_questions";
      this.db.run(`UPDATE ${table} SET answer=? WHERE run_id=? AND question_id=?`, [answer, runId, questionId]);
    });
  }

  private forPr(key: DeskRunKey, condition: string) {
    const row = this.db
      .query<Row, [string, number]>(
        `SELECT * FROM runs WHERE repo=? AND pr=? AND ${condition} ORDER BY rowid DESC LIMIT 1`,
      )
      .get(key.repositoryId, key.number);
    return row ? decode(row) : undefined;
  }
  active(key: DeskRunKey) {
    return this.forPr(key, `state IN ${liveStates} AND json_extract(details,'$.source') != 'session'`);
  }
  queued(key: DeskRunKey) {
    const row = this.db
      .query<Row, [string, number, string]>(
        "SELECT * FROM runs WHERE repo=? AND pr=? AND viewer=? AND state='queued'",
      )
      .get(key.repositoryId, key.number, key.viewer);
    return row ? decode(row) : undefined;
  }

  hasPullRequestScope(key: DeskRunKey, id: string): boolean {
    return !!this.db.query(
      "SELECT 1 FROM runs WHERE id=? AND repo=? AND pr=? AND viewer=? AND json_type(details,'$.pullRequestScope')='object'",
    ).get(id, key.repositoryId, key.number, key.viewer);
  }

  hasSessionAttempts(cwd: string, sessionId: string): boolean {
    return !!this.db.query("SELECT 1 FROM runs WHERE cwd=? AND json_extract(details,'$.sessionId')=? LIMIT 1").get(cwd, sessionId);
  }

  sessionAttempts(cwd: string, sessionId: string, viewer: string, limit = 10): { key: DeskRunKey; run: DeskRun }[] {
    const rows = this.db.query<{ request: string; id: string }, [string, string, string, number]>(
      `SELECT request,id FROM runs WHERE cwd=? AND viewer=? AND json_extract(details,'$.sessionId')=?
       AND coalesce(json_extract(details,'$.decision.action'),'')!='delete' ORDER BY rowid DESC LIMIT ?`,
    ).all(cwd, viewer, sessionId, limit);
    return rows.flatMap(row => {
      const key = JSON.parse(row.request) as DeskRunKey;
      const run = this.history(key, row.id).runs[0];
      return run ? [{ key, run }] : [];
    });
  }

  latestAdmission(key: DeskRunKey): string | null {
    // The last admitted attempt remains in the journal when its queue slot
    // empties. Comparing only the queued ID would miss that transition.
    return this.db.query<{ id: string }, [string, number, string]>(
      `SELECT id FROM runs WHERE repo=? AND pr=? AND viewer=?
       AND json_extract(details,'$.source') IN ('manual','scheduled') ORDER BY rowid DESC LIMIT 1`,
    ).get(key.repositoryId, key.number, key.viewer)?.id ?? null;
  }

  /** Hold the dispatch transaction while comparing the admission journal. */
  requestManual(cwd: string, key: DeskRunKey, revision: RequestedRevision & Pick<DeskRun, "pullRequestScope">, observedAdmission: string | null, options?: DeskReviewOptions, effectiveOptionsKey?: string, sessionId?: string) {
    const latest = this.latestAdmission(key);
    if (latest !== observedAdmission) {
      const existing = [this.active(key), this.queued(key)].find(attempt => attempt &&
        attempt.key.viewer.toLowerCase() === key.viewer.toLowerCase() &&
        attempt.run.baseSha === revision.baseSha && attempt.run.headSha === revision.headSha &&
        this.matchesManualOptions(attempt.run, options, effectiveOptionsKey));
      if (existing) return existing.run.id;
      const previous = this.previousAttempt(key, revision, options, false, effectiveOptionsKey);
      if (previous?.id === latest && previous.state === "completed" && previous.complete && !this.answersClosedRound(previous, revision)) return previous.id;
      throw new Error("stale: Another review was requested during validation. Refresh the board and try again.");
    }
    return this.requestAttempt(cwd, key, revision, undefined, options, undefined, effectiveOptionsKey, sessionId)?.id ?? null;
  }

  continuationSource(key: DeskRunKey, id: string) {
    const attempt = this.byId(id);
    if (!attempt || attempt.key.repositoryId !== key.repositoryId || attempt.key.number !== key.number ||
        attempt.key.viewer.toLowerCase() !== key.viewer.toLowerCase()) {
      throw new Error("access: This attempt is unavailable for the selected account and pull request.");
    }
    // Said before the stale check: a session's attempt never passes it (no Desktop worker ran it, and the admission
    // journal holds only manual and scheduled runs), and "stale" sent the operator to refresh a review that was current.
    if (attempt.run.source === "session") throw new Error(SESSION_ATTEMPT_CONTINUE);
    if (!canContinueDeskRun(attempt.run) || this.latestAdmission(key) !== id || this.active(key) || this.queued(key)) {
      throw new Error("stale: Another review is active or this attempt is out of date. Refresh the review.");
    }
    return attempt;
  }

  requestContinuation(cwd: string, key: DeskRunKey, id: string, guidance?: string) {
    const original = this.continuationSource(key, id);
    const { run } = original;
    const savedBudget = run.schedule ?? run.continuation?.ruleBudget;
    const ruleBudget = savedBudget && { budgetMinutes: savedBudget.budgetMinutes, budgetTokens: savedBudget.budgetTokens };
    const result = this.requestAttempt(run.sessionId ? original.cwd : cwd, key, { baseSha: run.baseSha, headSha: run.headSha }, undefined, run.options,
      { previousId: id, ...(guidance && { guidance }), ...(ruleBudget && { ruleBudget }) }, undefined, run.sessionId);
    return result?.id ?? null;
  }

  save(a: Attempt) {
    this.db.run("UPDATE runs SET state=?, pid=?, details=? WHERE id=?", [
      a.run.state,
      a.pid,
      storedDetails(a.run, { workerIdentity: a.workerIdentity }),
      a.run.id,
    ]);
  }

  end(a: Attempt, finish: DeskFinish) {
    const retryable =
      finish.retryableBeforeSpend &&
      a.run.source === "scheduled" &&
      a.run.state !== "cancelling" &&
      (a.run.preflightAttempt ?? 1) < MAX_SCHEDULED_PREFLIGHT_ATTEMPTS;
    Object.assign(a.run, finish, { finishedAt: new Date().toISOString() });
    finalizeReviewerProgress(a.run);
    if (!retryable) delete a.run.retryableBeforeSpend;
    this.db.run("DELETE FROM review_questions WHERE run_id=?", [a.run.id]);
    a.pid = null;
    delete a.workerIdentity;
    this.save(a);
  }

  claimHistoryScan(cwd: string, key: DeskRunKey): boolean {
    const now = Date.now();
    return (
      this.db.run(
        `INSERT INTO history_scans (cwd,repo,pr,viewer,scanned) VALUES (?,?,?,?,?)
      ON CONFLICT(cwd,repo,pr,viewer) DO UPDATE SET scanned=excluded.scanned WHERE scanned < ?`,
        [cwd, key.repositoryId, key.number, key.viewer, now, now - 300_000],
      ).changes > 0
    );
  }

  recordExisting(cwd: string, key: DeskRunKey, runs: DeskRun[]) {
    this.atomic(() => {
      for (const run of runs) this.db.run(
        `INSERT INTO runs (id,repo,pr,viewer,state,cwd,request,details) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET details=excluded.details
        WHERE json_extract(runs.details,'$.source')='existing' AND json_extract(runs.details,'$.decision') IS NULL`,
        [
          run.id,
          key.repositoryId,
          key.number,
          key.viewer,
          run.state,
          cwd,
          JSON.stringify(key),
          storedDetails(run),
        ],
      );
      this.assignReviews();
    });
  }

  /**
   * A session turn ended before ingest: the draft remains resumable, but no longer runs. A `cancelling` session row (an
   * earlier `desk-run cancel` set it, and nothing finishes one) settles the same way. Returns the attempts it settled,
   * so the caller can finalize their PR progress comments (KER-18).
   */
  settleSessionDrafts(cwd: string, sessionId: string, onlyId?: string, activeTokens: readonly string[] = []): Attempt[] {
    return this.db.query<Row, [string, string, string, string | null, string | null, string]>(
      `UPDATE runs SET state='partial', details=json_set(details, '$.state', 'partial', '$.phase', 'Session review paused',
      '$.reason', 'The session turn ended before review ingest.', '$.finishedAt', ?) WHERE cwd=? AND state IN ('running','cancelling')
      AND json_extract(details,'$.source')='session' AND json_extract(details,'$.sessionId')=? AND (? IS NULL OR id=?)
      AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value=json_extract(details,'$.taskToken'))
      RETURNING request,details,pid,cwd,review_id,round,pass,previous_run_id`,
    ).all(new Date().toISOString(), cwd, sessionId, onlyId ?? null, onlyId ?? null, JSON.stringify(activeTokens)).map(decode);
  }

  /**
   * The mirror of `settleSessionDrafts`: the operator continued the review, so the session's newest settled draft for
   * this range (a `session` row of this session, `partial`, phase "Session review paused", no result, no decision) runs
   * again. A draft that finished, was decided on, or belongs to another session or range is not touched. Returns the
   * ids it put back to running.
   */
  resumeSessionDrafts(cwd: string, sessionId: string, range: DeskRevision): string[] {
    return this.db.query<{ id: string }, [string, string, string, string]>(
      `UPDATE runs SET state='running', details=json_remove(json_set(details, '$.state', 'running', '$.phase', 'Session review in progress'),
      '$.finishedAt', '$.reason') WHERE id=(SELECT id FROM runs WHERE cwd=? AND state='partial' AND json_extract(details,'$.source')='session'
      AND json_extract(details,'$.sessionId')=? AND json_extract(details,'$.phase')='Session review paused'
      AND json_extract(details,'$.result') IS NULL AND json_extract(details,'$.decision') IS NULL
      AND json_extract(details,'$.baseSha')=? AND json_extract(details,'$.headSha')=? ORDER BY rowid DESC LIMIT 1)
      RETURNING id`,
    ).all(cwd, sessionId, range.baseSha, range.headSha).map((row) => row.id);
  }

  /**
   * A session that opens a second package for the same range (a plan run again) leaves the first package's draft with
   * nothing behind it. It is closed as replaced, so one round shows one running attempt; a draft that has a result,
   * or belongs to another session or range, is not touched.
   */
  supersedeSessionDrafts(cwd: string, key: DeskRunKey, sessionId: string, keep: string, range: DeskRevision): void {
    this.db.run(`UPDATE runs SET state='cancelled', details=json_set(details, '$.state', 'cancelled', '$.phase', 'Session review replaced',
      '$.reason', 'A later package of this session replaced this draft.', '$.finishedAt', ?)
      WHERE cwd=? AND repo=? AND pr=? AND viewer=? AND state='running' AND id!=? AND json_extract(details,'$.source')='session'
      AND json_extract(details,'$.sessionId')=? AND json_extract(details,'$.result') IS NULL
      AND json_extract(details,'$.baseSha')=? AND json_extract(details,'$.headSha')=?`,
    [new Date().toISOString(), cwd, key.repositoryId, key.number, key.viewer, keep, sessionId, range.baseSha, range.headSha]);
  }

  /** Flow 521: a session review package registered as an Attempt (./session-attempt.ts). Re-registering refreshes only
   * a `session` row the operator has not decided on; any other row with that id is left alone.
   *
   * `prRound` is the package's round (its round.json, detected from the pull request's history). The details keep it as
   * the number the operator is shown, so the attempt, the package and `review state show` give one number. The `round`
   * column stays the store's own count (`assignReviews`): `newerRoundOf` and `earlierRoundAttempts` order rounds by it,
   * and a package round, counted from other sources, can be lower than an attempt already placed on an older head —
   * placing the row by it would let a stale round be published as the latest, and hide earlier findings. */
  recordSession(cwd: string, key: DeskRunKey, run: DeskRun, owner?: ProcessIdentity, taskToken?: string, prRound?: number) {
    if (run.source !== "session") throw new Error("configuration: Only a session review can be recorded as a session attempt.");
    const packageRound = prRound !== undefined && Number.isSafeInteger(prRound) && prRound >= 1 ? prRound : undefined;
    this.db.run(
      `INSERT INTO runs (id,repo,pr,viewer,state,cwd,request,details) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET state=excluded.state, details=excluded.details
      WHERE json_extract(runs.details,'$.source')='session' AND json_extract(runs.details,'$.decision') IS NULL`,
      [run.id, key.repositoryId, key.number, key.viewer, run.state, cwd, JSON.stringify(key),
        storedDetails(run, { workerIdentity: owner, taskToken, ...(packageRound !== undefined && { prRound: packageRound }) })],
    );
    this.assignReviews();
  }

  reportForSearch(key: DeskRunKey, id: string): string | undefined {
    return this.db.query<{ report: string | null }, [string, number, string, string]>(
      "SELECT json_extract(details,'$.result.report') AS report FROM runs WHERE repo=? AND pr=? AND viewer=? AND id=?",
    ).get(key.repositoryId, key.number, key.viewer, id)?.report ?? undefined;
  }

  /** A finished attempt with a reviewed range reports a recorded outcome (receipt or skip marker), whatever its
   * coverage; only a complete review without one is `pending`, because only it is offered for publication. */
  private publication(id: string, state: DeskRun["state"], coverage: string | null | undefined): PublicationOutcome | undefined {
    if (!FINISHED_STATES.has(state) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return;
    const directory = this.directory(id);
    const receipt = readConfigFile(path.join(directory, PUBLICATION_RECEIPT));
    // The publishers' own predicate: a url or a url-less `posted` is published; `{}` or unreadable text is an unknown
    // result that needs operator attention, not a publication.
    if (receipt.ok && receiptPublished(parsePublicationReceipt(receipt.text))) return "published";
    if (existsSync(path.join(directory, PUBLICATION_SKIPPED))) return "skipped";
    return state === "completed" && coverage === "complete" ? "pending" : undefined;
  }

  /** When a recorded outcome was written: the receipt's or the skip marker's modification time (flow 566, R4 and D-C1). */
  private publicationTime(id: string, outcome: PublicationOutcome): string | undefined {
    if (outcome === "pending") return undefined;
    try {
      return statSync(path.join(this.directory(id), outcome === "published" ? PUBLICATION_RECEIPT : PUBLICATION_SKIPPED)).mtime.toISOString();
    } catch { return undefined; }
  }

  /**
   * The verdict of a published attempt, from its receipt: every publisher records what it posted there. A receipt
   * written before that falls back to Desktop's draft, which Desktop saves with the exact settings right before a post.
   */
  private publishedVerdict(id: string): PublicationVerdict | undefined {
    const parse = (file: string): unknown => {
      const read = readConfigFile(path.join(this.directory(id), file));
      if (!read.ok) return undefined;
      try { return JSON.parse(read.text) as unknown; } catch { return undefined; }
    };
    const receipt = parse(PUBLICATION_RECEIPT);
    const recorded = receiptVerdict(receipt);
    if (recorded) return recorded;
    const legacy = receipt && typeof receipt === "object" && !("event" in receipt);
    const draft = legacy ? (parse(PUBLICATION_DRAFT) as { settings?: { verdict?: unknown } } | undefined)?.settings?.verdict : undefined;
    return isPublicationVerdict(draft) ? draft : undefined;
  }

  history(key: DeskRunKey, id?: string): DeskRunSnapshot {
    // Keep periodic IPC responses bounded. The database retains full reports.
    // Return small recent reports inline and load the rest by attempt id.
    const reportSelect =
      id === undefined ? "CASE WHEN cumulative <= 131072 THEN report ELSE '' END" : "substr(report,1,524288)";
    type Item = Placement & { details: string; state: string; bytes: number; chars: number; report: string };
    const selected = id === undefined ? "" : " AND id=?";
    const placement = this.placement();
    const sql = `WITH scoped AS (
        SELECT rowid AS seq,state,json_extract(details,'$.createdAt') AS created, json_remove(details,'$.result.report','$.workerIdentity','$.taskToken','$.continuation.guidance') AS metadata,
          ${placement.reviewId} AS reviewId, ${placement.round} AS round, ${placement.pass} AS pass, ${placement.previousRunId} AS previousRunId,
          coalesce(json_extract(details,'$.result.report'),'') AS report
        FROM runs WHERE repo=? AND pr=? AND viewer=?
          AND coalesce(json_extract(details,'$.decision.action'),'')!='delete'${selected}
      ), measured AS (
        SELECT *,length(CAST(report AS BLOB)) AS bytes,
          sum(length(CAST(report AS BLOB))) OVER (ORDER BY created DESC,seq DESC) AS cumulative
        FROM scoped
      ) SELECT metadata AS details,state,bytes,length(report) AS chars,${reportSelect} AS report,reviewId,round,pass,previousRunId
        FROM measured ORDER BY created DESC,seq DESC`;
    const params = [key.repositoryId, key.number, key.viewer];
    if (id !== undefined) params.push(id);
    const rows = this.db.query<Item, (string | number)[]>(sql).all(...params);
    if (id !== undefined && !rows.length)
      throw new Error("access: This attempt is unavailable for the selected account and pull request.");
    const runs = rows.map((row) => {
      const run = JSON.parse(row.details) as DeskRun;
      place(run, row);
      if (row.state === "recoverable") {
        run.state = "failed";
        run.phase = "Interrupted";
        run.reason = "The worker stopped. Saved review evidence is awaiting recovery.";
      }
      finalizeReviewerProgress(run);
      if (run.state === "running") {
        const updatedAt = this.transcriptUpdatedAt(run.id);
        if (updatedAt) run.lastActivityAt = updatedAt;
      }
      if (run.result) {
        const publication = run.result.reviewed && run.source !== "existing" && run.decision?.action !== "archive" &&
          this.publication(run.id, run.state, run.result.coverage);
        if (publication) {
          run.publication = publication;
          const at = this.publicationTime(run.id, publication);
          if (at) run.publicationAt = at;
        }
        if (publication === "published") {
          const verdict = this.publishedVerdict(run.id);
          if (verdict) run.publishedVerdict = verdict;
        }
        run.result.report = row.report;
        if (id === undefined && row.bytes > 0 && !row.report) run.result.reportDeferred = true;
        if (id !== undefined && row.chars > 524288) {
          run.result.report +=
            "\n\nPreview truncated. Full result: " +
            path.join(this.directory(run.id), "execution-result.json");
        }
      }
      return run;
    });
    return { version: 1, runs };
  }

  /**
   * Read-only, for the round placement rules (update-round.ts, flow 520 T16 B6): each attempt of one pull request's
   * history with only its placement and outcome, newest first, in {@link history}'s order and over the same rows (a deleted
   * attempt is left out, a recoverable one reads as failed). No report, receipt, transcript or reviewer progress is read.
   */
  roundPlacements(key: DeskRunKey): RoundPlacement[] {
    type Item = { id: string; state: string; source: DeskRun["source"]; action: string | null; baseSha: string; headSha: string;
      reviewed: number; reviewId: string | null; round: number | null; pass: number | null };
    const placement = this.placement();
    const rows = this.db.query<Item, [string, number, string]>(`SELECT id, state,
        json_extract(details,'$.source') AS source, json_extract(details,'$.decision.action') AS action,
        json_extract(details,'$.baseSha') AS baseSha, json_extract(details,'$.headSha') AS headSha,
        coalesce(json_type(details,'$.result.reviewed') = 'object', 0) AS reviewed,
        ${placement.reviewId} AS reviewId, ${placement.round} AS round, ${placement.pass} AS pass
      FROM runs WHERE repo=? AND pr=? AND viewer=? AND coalesce(json_extract(details,'$.decision.action'),'')!='delete'
      ORDER BY json_extract(details,'$.createdAt') DESC, rowid DESC`).all(key.repositoryId, key.number, key.viewer);
    return rows.map((row) => ({
      id: row.id, source: row.source, state: (row.state === "recoverable" ? "failed" : row.state) as DeskRun["state"],
      baseSha: row.baseSha, headSha: row.headSha,
      ...(typeof row.reviewId === "string" && { reviewId: row.reviewId, ...(typeof row.round === "number" && { round: row.round }),
        ...(typeof row.pass === "number" && { pass: row.pass }) }),
      ...(row.action !== null && { decision: { action: row.action as DeskReviewAction } }),
      result: row.reviewed ? { reviewed: true } : null,
    }));
  }

  attachBadges(snapshot: { repositoryId: string; viewer: string; cards: BadgeCard[] }, sessionRuns?: ReadonlyMap<number, BadgeRun[]>) {
    type Row = { id: string; createdAt: string; sessionId: string | null; pr: number; awaitingAnswer: number; state: DeskRun["state"]; source: DeskRun["source"]; base: string | null; coverage: string | null;
      head: string | null; baseSha: string; headSha: string; planned: number | null; finished: number | null; completed: number | null; wave: number | null;
      round: number | null };
    // Join the requested cards using the (repo,viewer,pr) index. Historical rows for other PRs never
    // cross the SQLite boundary; of other revisions only active runs and, per card, the single newest
    // finished run with a recorded result (the outdated badge) do. No reports or session histories are returned.
    // Older read-only stores predate interactive review questions.
    const tables = this.db.query<{ name: string }, []>(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('review_questions','reviewer_questions')",
    ).all();
    const pending = tables.map(({ name }) => `EXISTS(SELECT 1 FROM ${name} q WHERE q.run_id=r.id AND q.answer IS NULL)`).join(" OR ") || "0";
    const visible = (r: string) => `json_extract(${r}.details,'$.source') IN ('manual','scheduled','session')
        AND coalesce(json_extract(${r}.details,'$.decision.action'),'') NOT IN ('archive','delete')`;
    // Each run of a requested PR is parsed once in `scoped`: `details` embeds the report, so a second
    // pass for the outdated lookup doubled the cost. Only the kept rows are read again for progress.
    // The outdated row is kept only when no row makes localBadge ignore it: an active run, a run
    // requested for the card's range, or a finished run that reviewed it.
    const query = this.db.query<Row, [string, string, string]>(`
      WITH scoped AS MATERIALIZED (
        SELECT w.key AS card, r.rowid AS seq, json_extract(r.details,'$.createdAt') AS created,
          r.state IN ('running','cancelling','queued') AS active, r.state IN ('completed','partial','budget') AS done,
          json_extract(r.details,'$.baseSha')=w.wb AND json_extract(r.details,'$.headSha')=w.wh AS requested,
          json_extract(r.details,'$.result.reviewed.baseSha') AS base,json_extract(r.details,'$.result.reviewed.headSha') AS head,
          w.wb, w.wh
        FROM (SELECT key,json_extract(value,'$.number') AS n,json_extract(value,'$.baseSha') AS wb,json_extract(value,'$.headSha') AS wh
          FROM json_each(?1)) w CROSS JOIN runs r
        WHERE r.repo=?2 AND r.viewer=?3 AND r.pr=w.n AND ${visible("r")}
      ), flagged AS (
        SELECT seq, created, card, coalesce(active OR requested,0) AS live, done, coalesce(base=wb AND head=wh,0) AS reviewed,
          done AND base IS NOT NULL AND head IS NOT NULL AS finished
        FROM scoped
      ), picked AS (
        SELECT seq, created, live OR reviewed AS kept, finished, live OR (done AND reviewed) AS supersedes, card
        FROM flagged
      ), ranked AS (
        SELECT seq, created, kept OR (finished AND NOT max(supersedes) OVER (PARTITION BY card) AND
          row_number() OVER (PARTITION BY card,finished ORDER BY created DESC,seq DESC)=1) AS wanted
        FROM picked
      )
      SELECT r.id,r.pr,p.created AS createdAt,json_extract(r.details,'$.sessionId') AS sessionId, CASE WHEN r.state='running' THEN ${pending} ELSE 0 END AS awaitingAnswer,
        CASE WHEN r.state='recoverable' THEN 'failed' ELSE r.state END AS state,
        json_extract(r.details,'$.source') AS source,
        json_extract(r.details,'$.result.coverage') AS coverage,
        json_extract(r.details,'$.result.reviewed.baseSha') AS base,json_extract(r.details,'$.result.reviewed.headSha') AS head,
        json_extract(r.details,'$.baseSha') AS baseSha,json_extract(r.details,'$.headSha') AS headSha,
        ${this.placement("r.").round} AS round,
        json_extract(r.details,'$.reviewerProgress.planned') AS planned,
        json_extract(r.details,'$.reviewerProgress.finished') AS finished,
        json_extract(r.details,'$.reviewerProgress.wave') AS wave,
        coalesce(json_extract(r.details,'$.reviewerProgress.completed'),
          CASE WHEN json_array_length(r.details,'$.reviewerProgress.sessions')>0 THEN (
            SELECT count(*) FROM (
              SELECT json_extract(s.value,'$.state') AS outcome,
                row_number() OVER (PARTITION BY json_extract(s.value,'$.reviewer'),json_extract(s.value,'$.wave') ORDER BY s.key DESC) AS retry
              FROM json_each(r.details,'$.reviewerProgress.sessions') s
            ) WHERE retry=1 AND outcome='completed'
          ) END) AS completed
      FROM ranked p JOIN runs r ON r.rowid=p.seq
      WHERE p.wanted
      ORDER BY p.created DESC,p.seq DESC`);
    for (let i = 0; i < snapshot.cards.length; i += 200) {
      const cards = snapshot.cards.slice(i, i + 200);
      const rows = query.all(JSON.stringify(cards.map(({number, baseSha, headSha}) => ({number,baseSha,headSha}))), snapshot.repositoryId, snapshot.viewer);
      const byPr = new Map<number, Parameters<typeof localBadge>[0][number][]>();
      const cardByPr = new Map(cards.map(card => [card.number, card]));
      for (const row of rows) {
        const runs = byPr.get(row.pr) ?? [];
        if (!runs.length) byPr.set(row.pr, runs);
        // localBadge reads a publication only for a run that reviewed the card's own head; a base-only move keeps it (R2).
        const card = cardByPr.get(row.pr);
        const publication = row.base && row.head && card?.headSha === row.head &&
          this.publication(row.id, row.state, row.coverage);
        runs.push({ ...row, awaitingAnswer: !!row.awaitingAnswer,
          ...(publication && { publication }),
          ...(publication === "published" && (() => { const verdict = this.publishedVerdict(row.id); return verdict ? { publishedVerdict: verdict } : {}; })()),
          lastActivityAt: row.state === "running" ? this.transcriptUpdatedAt(row.id) : undefined,
          result: row.base && row.head ? { reviewed: { baseSha: row.base, headSha: row.head } } : null,
          reviewerProgress: row.finished === null ? undefined : { planned: row.planned, finished: row.finished, wave: row.wave,
            ...(row.completed !== null && { completed: row.completed }),
          } });
      }
      for (const card of cards) {
        const runs = byPr.get(card.number) ?? [];
        const session = sessionRuns?.get(card.number);
        if (session) {
          runs.push(...session);
          runs.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
        }
        if (runs.length) card.localReview = localBadge(runs, card);
      }
    }
  }

  /** Every Review of one account in one repository with its attempts, oldest first. Archived attempts are kept and
   * flagged; deleted attempts and requests superseded before they started are left out, and so is a Review with no
   * other attempt. No reports or reviewer sessions are read. */
  reviewRows(repositoryId: string, viewer: string): ReviewRow[] {
    type Item = {
      reviewId: string; number: number; viewer: string; closedAt: string | null; onHeadMove: ReviewOnHeadMove;
      id: string; sessionId: string | null; round: number; previousRunId: string | null; state: DeskRun["state"]; source: ReviewSource;
      baseSha: string; headSha: string; reviewedBase: string | null; reviewedHead: string | null;
      coverage: ReviewAttemptSummary["coverage"]; findings: string | null; verdict: string | null; decision: ReviewAttemptSummary["decision"];
      flowId: string | null; tokens: number | null; awaitingAnswer: number; createdAt: string; finishedAt: string | null;
      settings: string | null; costUsd: number | null; prRound: number | null; pass: number | null;
    };
    const placement = this.placement("r.");
    const rows = this.db.query<Item, [string, string]>(`
      SELECT v.id AS reviewId, v.pr AS number, v.viewer AS viewer, v.closed_at AS closedAt, v.on_head_move AS onHeadMove,
        r.id,json_extract(r.details,'$.sessionId') AS sessionId, ${placement.round} AS round, ${placement.pass} AS pass, ${placement.previousRunId} AS previousRunId,
        CASE WHEN r.state='recoverable' THEN 'failed' ELSE r.state END AS state,
        json_extract(r.details,'$.source') AS source,
        json_extract(r.details,'$.baseSha') AS baseSha, json_extract(r.details,'$.headSha') AS headSha,
        json_extract(r.details,'$.result.reviewed.baseSha') AS reviewedBase, json_extract(r.details,'$.result.reviewed.headSha') AS reviewedHead,
        json_extract(r.details,'$.result.coverage') AS coverage,
        CASE WHEN json_type(r.details,'$.result.findingsKnown')='false' THEN NULL ELSE json_extract(r.details,'$.result.findings') END AS findings,
        json_extract(r.details,'$.result.verdict') AS verdict, json_extract(r.details,'$.decision.action') AS decision,
        json_extract(r.details,'$.options.flowId') AS flowId, json_extract(r.details,'$.usage.total.totalTokens') AS tokens,
        coalesce(json_extract(r.details,'$.effectiveOptionsKey'),json_extract(r.details,'$.options')) AS settings,
        CASE WHEN json_extract(r.details,'$.usage.total.cost.currency')='USD' THEN json_extract(r.details,'$.usage.total.cost.amount') ELSE NULL END AS costUsd,
        CASE WHEN r.state='running' AND json_extract(r.details,'$.source')='manual'
          THEN EXISTS(SELECT 1 FROM (${questionRows}) q WHERE q.run_id=r.id AND q.answer IS NULL) ELSE 0 END AS awaitingAnswer,
        json_extract(r.details,'$.createdAt') AS createdAt, json_extract(r.details,'$.finishedAt') AS finishedAt,
        CASE WHEN json_extract(r.details,'$.source')='session' THEN json_extract(r.details,'$.prRound') END AS prRound
      FROM reviews v JOIN runs r ON ${placement.reviewId}=v.id
      WHERE v.repo=? AND v.viewer=? AND coalesce(json_extract(r.details,'$.decision.action'),'')!='delete' AND NOT ${neverStarted("r.")}
      ORDER BY v.pr DESC, v.id, json_extract(r.details,'$.createdAt'), r.rowid`).all(repositoryId, viewer);
    const reviews = new Map<string, ReviewRow>();
    for (const item of rows) {
      let review = reviews.get(item.reviewId);
      if (!review) {
        review = { id: item.reviewId, repositoryId, number: item.number, viewer: item.viewer, closedAt: item.closedAt,
          onHeadMove: item.onHeadMove, attempts: [] };
        reviews.set(item.reviewId, review);
      }
      const reviewed = item.reviewedBase && item.reviewedHead ? { baseSha: item.reviewedBase, headSha: item.reviewedHead } : null;
      const archived = item.decision === "archive";
      // An imported package and an archived attempt are never offered for publication.
      const publication = reviewed && item.source !== "existing" && !archived ? this.publication(item.id, item.state, item.coverage) : undefined;
      const settings = savedReviewSettings(item.settings);
      review.attempts.push({
        id: item.id, ...(item.sessionId && { sessionId: item.sessionId }), round: item.round, previousRunId: item.previousRunId, state: item.state, source: item.source,
        baseSha: item.baseSha, headSha: item.headSha, reviewed, coverage: item.coverage,
        findings: item.findings === null ? null : JSON.parse(item.findings) as ReviewAttemptSummary["findings"],
        verdict: item.verdict, publication: publication ?? null, decision: item.decision, flowId: item.flowId,
        tokens: Number.isSafeInteger(item.tokens) ? item.tokens : null, awaitingAnswer: !!item.awaitingAnswer, archived,
        createdAt: item.createdAt, finishedAt: item.finishedAt,
        ...(settings && { settings }), ...(item.costUsd !== null && Number.isFinite(item.costUsd) && { costUsd: item.costUsd }),
        ...(Number.isSafeInteger(item.prRound) && (item.prRound as number) >= 1 && { prRound: item.prRound as number }),
        // The round's pass (flow 566, R1) from the store's column; a row placed before passes has none and reads as pass 1.
        ...(Number.isSafeInteger(item.pass) && (item.pass as number) >= 1 && { pass: item.pass as number }),
      });
    }
    return [...reviews.values()];
  }

  /** The stored `on_head_move` of one account's Reviews in one repository, by PR number. Reads no attempts and no
   * publication files; a read-only store that predates Reviews has none. */
  headMovePolicies(repositoryId: string, viewer: string): Map<number, OnHeadMove> {
    if (!this.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reviews'").get()) return new Map();
    const rows = this.db.query<{ pr: number; onHeadMove: OnHeadMove }, [string, string]>(
      "SELECT pr, on_head_move AS onHeadMove FROM reviews WHERE repo=? AND viewer=?").all(repositoryId, viewer);
    return new Map(rows.map(({ pr, onHeadMove }) => [pr, onHeadMove]));
  }

  activeReviewNumbers({ repositoryId, viewer }: Pick<DeskRunKey, "repositoryId" | "viewer">): number[] {
    return this.db.query<{ pr: number }, [string, string]>(`
      SELECT DISTINCT pr FROM runs WHERE repo=? AND viewer=?
        AND state IN ('queued','running','cancelling')
        AND json_extract(details,'$.source') IN ('manual','scheduled','session')
        AND coalesce(json_extract(details,'$.decision.action'),'') NOT IN ('archive','delete')
      ORDER BY pr DESC
    `).all(repositoryId, viewer).map(({ pr }) => pr);
  }

  private matchesManualOptions(run: DeskRun, options?: DeskReviewOptions, effectiveOptionsKey?: string): boolean {
    return effectiveOptionsKey === undefined
      ? deskOptionsKey(run.options) === deskOptionsKey(options)
      : (run.effectiveOptionsKey ?? deskOptionsKey(run.options)) === effectiveOptionsKey;
  }

  private previousAttempt(key: DeskRunKey, revision: DeskRevision, options?: DeskReviewOptions, anyOptions = false, effectiveOptionsKey?: string) {
    const storedKey = effectiveOptionsKey === undefined
      ? "coalesce(json_extract(details,'$.options'),'')"
      : "coalesce(json_extract(details,'$.effectiveOptionsKey'),json_extract(details,'$.options'),'')";
    return this.db
      .query<
        { id: string; state: string; complete: number; retryable: number | null; attempt: number | null;
          reviewId: string | null; round: number | null; attemptKey: string | null },
        [string, string, number, string, string, string, string, number, number]
      >(
        `SELECT id,state,json_extract(details,'$.retryableBeforeSpend') AS retryable,
         json_extract(details,'$.preflightAttempt') AS attempt,
         review_id AS reviewId, round, json_extract(details,'$.schedule.attemptKey') AS attemptKey,
         (json_extract(details,'$.scope')=? AND json_extract(details,'$.result.coverage')='complete'
          AND json_extract(details,'$.result.reviewed.baseSha')=json_extract(details,'$.baseSha')
          AND json_extract(details,'$.result.reviewed.headSha')=json_extract(details,'$.headSha')) AS complete
       FROM runs WHERE repo=? AND pr=? AND viewer=? AND json_extract(details,'$.baseSha')=?
         AND json_extract(details,'$.headSha')=? AND (${storedKey}=? OR ?=1) AND json_extract(details,'$.source') IN ('manual','scheduled')
         AND (?=1 OR coalesce(json_extract(details,'$.decision.action'),'') NOT IN ('archive','delete'))
         AND NOT ${neverStarted()}
       ORDER BY rowid DESC LIMIT 1`,
      )
      .get(DESK_RUN_SCOPE, key.repositoryId, key.number, key.viewer, revision.baseSha, revision.headSha, effectiveOptionsKey ?? deskOptionsKey(options), anyOptions ? 1 : 0, anyOptions ? 1 : 0);
  }

  /**
   * R4 (flow 566): a request that answers a new review request must not be served by an attempt of an already closed
   * round, even on the same range: the next round needs an attempt of its own. A scheduled trigger seen again (the same
   * attempt key) is the same request.
   */
  private answersClosedRound(previous: { reviewId: string | null; round: number | null; attemptKey: string | null },
    revision: RequestedRevision, schedule?: DeskSchedule): boolean {
    const requested = revision.authorRequested === true || schedule?.event === "review_requested";
    if (!requested || previous.reviewId === null || previous.round === null) return false;
    if (schedule && previous.attemptKey === schedule.attemptKey) return false;
    return this.roundClosed(previous.reviewId, previous.round);
  }

  /** Check only local scheduler occupancy, without reading private review output. */
  private scheduledCapacityReached(): boolean {
    const runs = this.db.query<{ id: string; pid: number | null; workerIdentity: string | null }, []>(
      `SELECT id, pid, json_extract(details,'$.workerIdentity') AS workerIdentity FROM runs
       WHERE ${scheduledReservation}`,
    );
    let reserved = 0;
    for (const row of runs.iterate()) {
      try {
        if (row.pid != null && !processMayRemain(row.pid, row.workerIdentity
          ? JSON.parse(row.workerIdentity) as ProcessIdentity : undefined) && !this.childMayRemain(row.id)) continue;
      } catch { /* Unknown process ownership still reserves a slot. */ }
      if (++reserved === maxScheduledWorkers) return true;
    }
    return false;
  }

  /** Called inside the dispatch transaction. An automatic request never queues behind,
   * or supersedes, a different revision: the watcher rechecks eligibility at its next poll. */
  request(cwd: string, key: DeskRunKey, revision: DeskRevision, schedule?: DeskSchedule): string | null {
    return this.requestAttempt(cwd, key, revision, schedule)?.id ?? null;
  }

  requestAttempt(
    cwd: string,
    key: DeskRunKey,
    revision: RequestedRevision,
    schedule?: DeskSchedule,
    options?: DeskReviewOptions,
    continuation?: DeskRun["continuation"],
    effectiveOptionsKey?: string,
    sessionId?: string,
  ): { id: string; reused: boolean } | null {
    const match = (a: Attempt) =>
      a.key.viewer.toLowerCase() === key.viewer.toLowerCase() &&
      a.run.baseSha === revision.baseSha &&
      a.run.headSha === revision.headSha && (schedule !== undefined || this.matchesManualOptions(a.run, options, effectiveOptionsKey));
    this.releaseDeadForeignSlot(key);
    const active = this.active(key);
    const queued = this.queued(key);
    if (active && match(active)) return { id: active.run.id, reused: true };
    if (queued && match(queued)) return { id: queued.run.id, reused: true };
    if (schedule && (active || queued)) return null;
    const previous = this.previousAttempt(key, revision, options, schedule !== undefined, effectiveOptionsKey);
    const newRound = !!previous && this.answersClosedRound(previous, revision, schedule);
    // Failures, cancellations and partial results may already have consumed budget.
    // Only an explicit manual request may buy another attempt for this same range.
    if (
      previous && !continuation && !newRound &&
      ((schedule && !previous.retryable) || (previous.state === "completed" && previous.complete))
    ) {
      return { id: previous.id, reused: true };
    }
    if (queued) {
      this.end(queued, {
        state: "skipped",
        phase: "Superseded",
        reason: "A newer review request superseded this one.",
        result: null,
      });
    }
    if (schedule && this.scheduledCapacityReached()) {
      throw new Error(`unavailable: ${maxScheduledWorkers} scheduled Review workers are already reserved. The watcher will try again on its next poll.`);
    }
    const run: DeskRun = {
      id: randomUUID(),
      source: schedule ? "scheduled" : "manual",
      ...(sessionId && { sessionId }),
      ...(schedule ? { schedule, preflightAttempt: (newRound ? 0 : previous?.attempt ?? 0) + 1 } : {}),
      ...(options ? { options: parseDeskReviewOptions(options) } : {}),
      ...(effectiveOptionsKey === undefined ? {} : { effectiveOptionsKey }),
      ...(continuation && { continuation }),
      scope: DESK_RUN_SCOPE,
      ...revision,
      state: "queued",
      phase: "Queued",
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      reason: "Waiting to start.",
      result: null,
    };
    this.db.run("INSERT INTO runs (id,repo,pr,viewer,state,cwd,request,details) VALUES (?,?,?,?,?,?,?,?)", [
      run.id,
      key.repositoryId,
      key.number,
      key.viewer,
      run.state,
      cwd,
      JSON.stringify(key),
      JSON.stringify(run),
    ]);
    // Inside the caller's dispatch transaction: no transaction of its own.
    this.assignReviews();
    return { id: run.id, reused: false };
  }

  cancel(key: DeskRunKey, id: string) {
    const a = this.byId(id);
    if (
      !a ||
      a.key.repositoryId !== key.repositoryId ||
      a.key.number !== key.number ||
      a.key.viewer.toLowerCase() !== key.viewer.toLowerCase()
    ) {
      throw new Error("access: This attempt is unavailable for the selected account and pull request.");
    }
    // No worker runs a session's attempt, so nothing would ever finish a `cancelling` row (orphan() skips sessions) and
    // the session itself would go on: the row stayed `cancelling` for good and blocked every decision on the attempt.
    if (a.run.source === "session" && (a.run.state === "running" || a.run.state === "cancelling")) throw new Error(SESSION_ATTEMPT_CANCEL);
    if (a.run.state === "queued")
      this.end(a, {
        state: "cancelled",
        phase: "Cancelled",
        reason: "Cancelled before dispatch.",
        result: null,
      });
    if (a.run.state === "running") {
      Object.assign(a.run, {
        state: "cancelling",
        phase: "Stopping",
        reason: "Cancellation requested.",
      });
      this.save(a);
    }
  }

  liveScheduledLinks(key: Omit<DeskRunKey, "number">, project: string, links: { number: number; runId: string }[]) {
    return this.db.query<{ number: number; runId: string }, [string, string, string, string]>(
      `SELECT r.pr AS number,r.id AS runId FROM json_each(?) wanted
        CROSS JOIN runs r WHERE r.id=json_extract(wanted.value,'$.runId')
          AND r.pr=json_extract(wanted.value,'$.number') AND r.repo=? AND r.viewer=?
          AND r.state IN ${unsettledStates} AND json_extract(r.details,'$.source')='scheduled'
          AND json_extract(r.details,'$.schedule.project')=?`,
    ).all(JSON.stringify(links), key.repositoryId, key.viewer, project);
  }

  scheduledOwnerExited(key: DeskRunKey, link: ScheduledLink): boolean {
    // Liveness alone is sufficient to decide whether a missing-from-board PR needs a fresh access check.
    const row = this.db.query<{ pid: number | null; workerIdentity: string | null }, ReturnType<typeof linkParams>>(
      `SELECT pid,json_extract(details,'$.workerIdentity') AS workerIdentity ${linkedUnsettledRow}`,
    ).get(...linkParams(key, link));
    return row?.pid != null && !processMayRemain(row.pid, row.workerIdentity ? JSON.parse(row.workerIdentity) as ProcessIdentity : undefined);
  }

  private processExited(attempt: Attempt): boolean {
    return attempt.pid !== null && !processMayRemain(attempt.pid, attempt.workerIdentity) &&
      !this.childMayRemain(attempt.run.id);
  }

  /** Release only the shared reservation. The original account owns evidence settlement. */
  releaseDeadForeignSlot(key: DeskRunKey) {
    const active = this.active(key);
    if (!active || active.key.viewer.toLowerCase() === key.viewer.toLowerCase()) return;
    try {
      if (this.processExited(active)) {
        this.db.run(`UPDATE runs SET state='recoverable' WHERE id=? AND state IN ${liveStates}`, [active.run.id]);
      }
    } catch { /* Uncertain ownership keeps the reservation. */ }
  }

  private orphan(key: DeskRunKey, link?: ScheduledLink, expected?: string): Attempt | undefined {
    const candidates = link ? this.db.query<Row, ReturnType<typeof linkParams>>(
      `SELECT request,details,pid,cwd ${linkedUnsettledRow}`,
    ).all(...linkParams(key, link)) : this.db.query<Row, [string, number, string, string | null, string | null]>(
      `SELECT request,details,pid,cwd FROM runs WHERE repo=? AND pr=? AND viewer=?
       AND state IN ${unsettledStates} AND json_extract(details,'$.source') != 'session' AND (? IS NULL OR id=?) ORDER BY rowid`,
    ).all(key.repositoryId, key.number, key.viewer, expected ?? null, expected ?? null);
    // Every candidate is owner-matched before reading its process marker.
    return candidates.map(decode).find(attempt => this.processExited(attempt));
  }

  private childMayRemain(id: string): boolean {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return true;
    const marker = readConfigFile(path.join(this.directory(id), "child.json"));
    if (!marker.ok) {
      if (marker.reason === "absent") return false;
      throw new Error("Cannot inspect the Review worker process marker.");
    }
    const child = JSON.parse(marker.text) as { pid: number; identity?: ProcessIdentity };
    if (!Number.isSafeInteger(child.pid) || child.pid <= 0) throw new Error("Invalid Review worker process marker.");
    return processMayRemain(child.pid, child.identity);
  }

  async reconcile(key: DeskRunKey, readFinish: (directory: string, attempt: Attempt) => DeskFinish | null | Promise<DeskFinish | null>, link?: ScheduledLink,
    onSessionSettled?: (attempts: Attempt[]) => void) {
    if (!link) {
      const rows = this.db.query<Row, [string, number, string]>(
        `SELECT * FROM runs WHERE repo=? AND pr=? AND viewer=? AND state IN ('running','cancelling') AND json_extract(details,'$.source')='session'`,
      ).all(key.repositoryId, key.number, key.viewer);
      const settled: Attempt[] = [];
      for (const row of rows) {
        const attempt = decode(row);
        if (attempt.run.sessionId && attempt.workerIdentity && processPresence(attempt.workerIdentity) === "absent") {
          settled.push(...this.settleSessionDrafts(attempt.cwd, attempt.run.sessionId, attempt.run.id));
        }
      }
      if (settled.length) onSessionSettled?.(settled);
    }
    const orphan = this.orphan(key, link);
    if (!orphan) return;
    const directory = this.directory(orphan.run.id);
    const finish = await readFinish(directory, orphan);
    const committed = this.atomic(() => {
      // Another reconciler may have finished the dead attempt and started its successor while we read its verdict.
      const a = this.orphan(key, link, orphan.run.id);
      if (!a || a.run.id !== orphan.run.id || a.pid !== orphan.pid) return;
      const cancelled = a.run.state === "cancelling";
      if (finish) {
        this.end(a, cancelled && finish.state !== "completed" ? { ...finish, state: "cancelled", phase: "cancelled" } : finish);
      } else {
        this.end(a, {
          state: cancelled ? "cancelled" : "failed",
          phase: "Interrupted",
          reason: cancelled ? "The review stopped after cancellation." : "The review worker exited without a final result. Retry the review.",
          result: null,
        });
      }
      return true;
    });
    if (!committed || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(orphan.run.id)) return;
    let ownedDirectory: string;
    try {
      ownedDirectory = realpathSync(directory);
      if (ownedDirectory !== path.join(realpathSync(this.root), "attempts", orphan.run.id)) return;
    } catch { return; }
    // A finished row alone does not prove the worker archived all the evidence it wrote.
    const { checkoutIsDisposable } = await import("./desk-run-executor-recovery");
    if (!await checkoutIsDisposable(ownedDirectory)) return;
    await Promise.allSettled([
      rm(path.join(ownedDirectory, "checkout"), { recursive: true, force: true }),
      rm(path.join(ownedDirectory, "child.json"), { force: true }),
    ]);
  }
}

/** A scheduler may re-arm only a known pre-spend refusal. A missing or interrupted
 * worker never proves that an already launched model consumed zero budget. */
export function scheduledRunOutcomes(ids: string[], root = deskRunRoot()): {retryable: Set<string>; terminal: Set<string>} {
  const pathToStore = path.join(root, "runs.sqlite");
  const result = {retryable: new Set<string>(), terminal: new Set<string>()};
  if (!ids.length || !existsSync(pathToStore)) return result;
  const db = new Database(pathToStore, {readonly: true});
  try {
    db.exec("PRAGMA busy_timeout=8000");
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      const rows = db.query<{id:string; retryable:number | null},string[]>(
        `SELECT id, json_extract(details,'$.retryableBeforeSpend') AS retryable FROM runs
         WHERE id IN (${batch.map(() => "?").join(",")}) AND state NOT IN ('queued','running','cancelling','recoverable')`
      ).all(...batch);
      for (const row of rows) (row.retryable ? result.retryable : result.terminal).add(row.id);
    }
    return result;
  } finally { db.close(); }
}

// Reading badges must neither create a new store nor change a run or dispatch a worker.
export function readLocalBadges(snapshot: { repositoryId: string; viewer: string; cards: BadgeCard[] }, sessionRuns?: ReadonlyMap<number, BadgeRun[]>) {
  if (!existsSync(path.join(deskRunRoot(), "runs.sqlite"))) {
    for (const card of snapshot.cards) {
      const runs = sessionRuns?.get(card.number);
      if (runs) card.localReview = localBadge([...runs].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")), card);
    }
    return;
  }
  const store = new DeskRunStore(deskRunRoot(), true);
  try { store.attachBadges(snapshot, sessionRuns); } finally { store.close(); }
}

export function readLocalActiveReviewNumbers(key: Pick<DeskRunKey, "repositoryId" | "viewer">): number[] {
  if (!existsSync(path.join(deskRunRoot(), "runs.sqlite"))) return [];
  const store = new DeskRunStore(deskRunRoot(), true);
  try { return store.activeReviewNumbers(key); } finally { store.close(); }
}

/** {@link DeskRunStore.headMovePolicies} on a read-only store; a missing store is not created. */
export function readHeadMovePolicies(repositoryId: string, viewer: string, root = deskRunRoot()): Map<number, OnHeadMove> {
  if (!existsSync(path.join(root, "runs.sqlite"))) return new Map();
  const store = new DeskRunStore(root, true);
  try { return store.headMovePolicies(repositoryId, viewer); } finally { store.close(); }
}

/** A missing store has no Reviews and is not created. An existing store is opened writable, so a database
 * that predates Reviews is migrated before it is read. */
export function readReviewRows(repositoryId: string, viewer: string, root = deskRunRoot()): ReviewRow[] {
  if (!existsSync(path.join(root, "runs.sqlite"))) return [];
  const store = new DeskRunStore(root);
  try { return store.reviewRows(repositoryId, viewer); } finally { store.close(); }
}

export function attachDeskRunBadges(snapshot: ReviewBoardSnapshot, sessionRuns?: ReadonlyMap<number, BadgeRun[]>) {
  try { readLocalBadges(snapshot, sessionRuns); } catch { snapshot.warnings.push("Local review progress could not be read."); }
  return snapshot;
}
