// Portable Desktop review protocol. Times are ISO 8601 and revisions are full Git object IDs.
import type { DeskReviewOptions, DeskReviewPool } from "./desk-run-options";
export type { DeskReviewOptions } from "./desk-run-options";
import type { ReviewRunUsage, ReviewUsageCounts } from "./run-usage";

export const LEGACY_DESK_RUN_SCOPE = "review-autonomous/fixed-pr/v1";
// Host-owned attempt contract: completion requires the prepared queue, reviewer receipts and file coverage.
export const DESK_RUN_SCOPE = "review-autonomous/fixed-pr/v2";
export interface DeskRunKey {
  repo: string;
  repositoryId: string;
  viewer: string;
  number: number;
}
export interface DeskRevision {
  baseSha: string;
  headSha: string;
}
/** Persist the exact rule, limits and trigger that authorized an unattended run. */
export interface DeskSchedule {
  project: string;
  ruleId: string;
  ruleName: string;
  event: "push" | "review_requested";
  author: string;
  assignee: string;
  recipient: string | null;
  requireGreen: boolean;
  budgetMinutes: number;
  /** Null means the operator did not set a token limit. */
  budgetTokens: number | null;
  attemptKey: string;
}
export interface DeskResult {
  reviewed: DeskRevision | null;
  verdict: string | null;
  coverage: "complete" | "partial" | "unknown";
  findingsKnown?: boolean;
  findings: { blocker: number; major: number; minor: number; info: number };
  report: string;
  reportDeferred?: boolean;
}
export type DeskRunState =
  | "queued"
  | "running"
  | "cancelling"
  | "completed"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled"
  | "skipped"
  | "budget";
export interface DeskReviewerSession {
  id: string;
  reviewer: string;
  wave: number;
  state: "planned" | "running" | "completed" | "failed" | "cancelled" | "partial" | "unknown";
  provider?: string;
  model?: string;
  startedAt?: string;
  finishedAt?: string;
  usage?: ReviewUsageCounts;
  usagePartial?: true;
  activity?: { at?: string; label: string; kind?: "message" | "answer" | "tool" | "result" | "error" | "status" }[];
  finalOutput?: string;
  needsContext?: true;
  outcomeReason?: string;
  truncated?: boolean;
}
export interface DeskReviewerProgress {
  /** Null until a dispatch plan is recorded. */
  planned: number | null;
  finished: number;
  /** Successful wave assignments, counting the latest retry once. Absent in legacy checkpoints. */
  completed?: number;
  wave: number | null;
  /** Bounded summary of the verified plan for this attempt's pinned range. */
  planSummary?: {
    baseSha: string;
    headSha: string;
    files: string[];
    filesComplete: boolean;
    checks: {
      name: string; category: "baseline" | "project"; slices: string[];
      assignments?: { wave: number; slices: string[]; tier: DeskReviewPool; tierReason: string; provider?: string; model?: string }[];
    }[];
    sliceReasons: { id: string; depth?: string; reasons: string[] }[];
    checksComplete: boolean;
    depth?: "light" | "full";
    depthReason?: string;
  };
  sessions: DeskReviewerSession[];
}
export interface DeskQuestionReviewer {
  reviewerSessionId: string;
  reviewer?: string;
  wave?: number;
}
export interface DeskQuestion extends Partial<DeskQuestionReviewer> {
  id: string;
  question: string;
  reviewContext?: true;
  options: { id: string; label: string; description: string; recommended?: boolean }[];
  allowFreeform: boolean;
}
export interface CoordinatorEvent {
  kind: "message" | "question" | "tool" | "result" | "error" | "answer" | "status";
  text: string;
  questionId?: string;
  reviewer?: string;
  final?: true;
}
export const DESK_REVIEW_ACTIONS = ["complete", "close", "archive", "restore", "delete"] as const;
export type DeskReviewAction = typeof DESK_REVIEW_ACTIONS[number];
/**
 * `reviewState`: what a decision on a session attempt did to its review.json round ("abandoned round N of <id>",
 * "unchanged: …", "failed: …"; desk-run-lifecycle.ts). Absent for worker attempts and older decisions.
 */
export type DeskReviewDecision = { action: DeskReviewAction; reason: string; at: string; reviewState?: string };
export type DeskReviewCheck = { id: string; title: string; evidence: string; canWaive: boolean };
/**
 * Whether a Desktop review worker ran this attempt, so it has a coordinator transcript, reviewer sessions and can be
 * continued. An imported (`existing`) or session-made (`session`, flow 521) attempt has none of them.
 */
export function hasDeskWorker(run: Pick<DeskRun, "source">): boolean {
  return run.source === "manual" || run.source === "scheduled";
}

export function canContinueDeskRun(run: DeskRun): boolean {
  return hasDeskWorker(run) && !run.closure &&
    !(run.options?.orchestrator === false && run.state === "partial" && run.result?.findingsKnown) && (!run.decision || run.decision.action === "restore") &&
    (run.state === "partial" || run.state === "blocked" || run.state === "budget" || run.state === "failed" || run.state === "cancelled");
}

export interface DeskRun extends DeskRevision {
  pullRequestTitle?: string;
  pullRequestScope?: {
    changeStats: { files: number; additions: number; deletions: number };
    files: import("./board-detail-types").ReviewFile[];
    filesComplete: boolean;
  };
  /** Durable ACP conversation that owns this attempt. Older attempts may have no binding. */
  sessionId?: string;
  /**
   * A session attempt's PR round, from its package's round.json: the number shown to the operator. `round` stays the
   * store's own count, which orders rounds (update-round.ts).
   */
  prRound?: number;
  continuation?: { previousId: string; guidance?: string; ruleBudget?: Pick<DeskSchedule, "budgetMinutes" | "budgetTokens"> };
  publication?: import("./desk-publication-types").PublicationOutcome;
  /**
   * When the operator published or skipped this attempt (flow 566, D-C1): the time its receipt or skip marker was
   * written. Present only with `publication` "published" or "skipped"; R4 counts an author response from it.
   */
  publicationAt?: string;
  /** The verdict the attempt was published with; present only with `publication: "published"`. */
  publishedVerdict?: import("./desk-publication-types").PublicationVerdict;
  decision?: DeskReviewDecision;
  closure?: "completed" | "closed";
  /** Public events are projected on demand for the selected attempt. */
  coordinatorActivity?: CoordinatorEvent[];
  /** Earlier sanitized activity is available before this exclusive byte offset. */
  coordinatorActivityBefore?: number;
  /** Compatibility projection: coordinator first, otherwise the first pending reviewer question. */
  pendingQuestion?: DeskQuestion;
  pendingQuestions?: DeskQuestion[];
  /** Most recent write to this attempt’s coordinator transcript. */
  lastActivityAt?: string;
  id: string;
  /** `session`: a package an agent made in a session, registered by `keryx review publish` or `complete` (flow 521). */
  source: "manual" | "scheduled" | "existing" | "session";
  schedule?: DeskSchedule;
  options?: DeskReviewOptions;
  /** Effective options used to produce this run’s evidence. */
  effectiveOptionsKey?: string;
  /** Counts automatic dispatches of this range, including confirmed pre-spend failures. */
  preflightAttempt?: number;
  usage?: ReviewRunUsage;
  reviewerProgress?: DeskReviewerProgress;
  retryableBeforeSpend?: boolean;
  /** A completed run is reusable only with the same execution profile and coverage contract. */
  scope?: string;
  state: DeskRunState;
  phase: string;
  reason: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  result: DeskResult | null;
  /** The Review this attempt belongs to. Projected from the store's columns, never kept in its details;
   * absent when read from a store that predates Reviews. */
  reviewId?: string;
  round?: number;
  /**
   * The pass of `round` this attempt reviews (flow 566, R1): a new head before the round is published is a new pass of
   * the same round, not a new round. Projected from the store's `pass` column like `round`; absent for rows placed
   * before passes existed, which read as pass 1.
   */
  pass?: number;
  /** The attempt this one follows; null for the first attempt of a Review. */
  previousRunId?: string | null;
}
export interface DeskRunSnapshot {
  /** The verified pull request range and badge from both local review stores, on a plain status read. */
  review?: import("./board-badges").BadgeCard & { open: boolean; unavailable?: true };
  completion?: { checks: DeskReviewCheck[] };
  startedRunId?: string;
  /** Desktop Review v3: the session a review turn was sent into, when a start ran as a session turn and not as an attempt. */
  startedSessionId?: string;
  version: 1;
  runs: DeskRun[]; // newest request first, including any queued revision
  /**
   * The Review's findings across its rounds, on a plain status read (as `review` is). Absent when no round has a
   * readable findings list.
   */
  ledger?: import("./findings-ledger-types").FindingsLedger;
}
export type DeskFinish = Pick<DeskRun, "state" | "phase" | "reason" | "result" | "usage" | "retryableBeforeSpend" | "reviewerProgress">;
