// The envelope of an ended turn (specification §5.7, §6.1, AC30): the child's
// report as validated, kept apart from what keryx measured itself.
//
// Pure. Everything keryx observed — the worktree after the turn, the counts from
// the turn's event record, keryx's turn commit, which named files exist — comes in
// through {@link TurnFactsPort}; this module runs no git and reads no file. The
// escalation decision is a separate step (`escalation.ts`), so the builder
// returns a draft without it and {@link finalizeEnvelope} joins the two.

import {
  CHILD_CONTRACT_VERSION,
  checkChildContract,
  type ChildEnvelope,
  type ChildIdentity,
  type ChildMessageKind,
  type ChildReport,
  type ChildTask,
  type ContractCheck,
  type CriterionStatus,
  type EnvelopeEscalation,
  type EnvelopeKind,
  type EnvelopeMeasured,
  type EnvelopeSignals,
} from "./contract";
import { RAW_TEXT_MAX, capReportErrors, cut, type ReportResult } from "./report";

/** Caps of the envelope schema on the two signal lists. */
export const CLAIMS_MISMATCH_MAX = 20;
export const CLAIM_LENGTH_MAX = 300;
export const OUT_OF_SCOPE_MAX = 50;

/**
 * What became of the turn commit keryx makes after every turn (spec §2.7, D-17).
 *
 * - `made`: the turn changed files and keryx committed them.
 * - `none`: the turn changed nothing, so there is nothing to commit.
 * - `refused`: the secret check hit or git refused; the change stays in the
 *   worktree and the turn escalates with `commit_refused`. `reason` never holds
 *   a secret's value.
 * - `skipped`: no turn commit is made at all (`isolation: "shared"`).
 */
export type TurnCommit =
  | { readonly status: "made"; readonly sha: string }
  | { readonly status: "none" }
  | { readonly status: "refused"; readonly reason: string }
  | { readonly status: "skipped" };

/** What the child's worktree shows at the end of the turn, after keryx's turn commit. */
export interface WorktreeTurnFacts {
  /** The turn commit. */
  readonly commit: TurnCommit;
  /** Commits on the child's branch ahead of its base, the turn commit included. */
  readonly commitsAhead: number;
  /** Worktree-relative paths whose content differs from the end of the previous turn. */
  readonly changedPaths: readonly string[];
  /** Whether the worktree has uncommitted changes after the turn commit. */
  readonly dirty: boolean;
}

/** What the turn's event record counts. */
export interface TurnEventCounts {
  readonly durationMs: number;
  readonly toolCalls: number;
  readonly permissionRequests: number;
  readonly permissionDenials: number;
  /** `null` when the agent reports no cost. Never 0 for unknown. */
  readonly costUsd: number | null;
}

/**
 * The port facts come in through. The channel implements it over the worktree
 * and `events.jsonl`; a test implements it with literals.
 */
export interface TurnFactsPort {
  readonly worktree: WorktreeTurnFacts;
  readonly events: TurnEventCounts;
  /** Whether a worktree-relative path exists now. */
  pathExists(path: string): boolean;
}

/** Whether the turn commit was refused, which escalates the turn with `commit_refused`. */
export function commitRefused(facts: Pick<TurnFactsPort, "worktree">): boolean {
  return facts.worktree.commit.status === "refused";
}

/** How the turn ended (§6.1 message kinds). */
export type TurnOutcome =
  | { readonly kind: "turn"; readonly report: ReportResult }
  /**
   * Ended without an answer: the adapter's failure class and the partial text. `stderrTail` is the end of the
   * process's stderr, already redacted and bounded by the caller; its last lines are named in `report_errors`.
   */
  | { readonly kind: "failed"; readonly failureClass: string; readonly partialText?: string; readonly stderrTail?: string }
  /** The turn ended because an action was denied (D-22). A report, when the turn still produced one. */
  | { readonly kind: "blocked"; readonly detail: string; readonly report?: ReportResult }
  /** Killed at its time limit. */
  | { readonly kind: "timeout"; readonly partialText?: string }
  /** The child ended with messages still queued; only their count. */
  | { readonly kind: "undelivered"; readonly count: number };

export interface BuildEnvelopeInput {
  readonly child: ChildIdentity;
  /** The turn's number, from 1. */
  readonly turn: number;
  readonly outcome: TurnOutcome;
  readonly facts: TurnFactsPort;
  /** This child's earlier envelopes, oldest first. */
  readonly previous: readonly ChildEnvelope[];
  /** The brief; its `scope.paths_out` decides `out_of_scope_paths`. */
  readonly brief: Pick<ChildTask, "scope">;
  /**
   * What started this turn: the brief, or the kind of the message that did. A
   * turn answering `repair` neither raises nor resets `consecutive_no_change`:
   * re-emitting a report is asked to change nothing, so counting it would make
   * the repair itself trip `no_change`.
   */
  readonly startedBy: "brief" | ChildMessageKind;
  /** ISO-8601 UTC time of the end of the turn. */
  readonly timestampUtc: string;
  /**
   * Applied to every string of the report and to the raw text and errors, after
   * the signals are computed from the originals: redaction and quarantine
   * (§6.1). Must not lengthen a string past its schema limit; the identity when
   * absent.
   */
  readonly sanitize?: (text: string) => string;
}

/** An envelope before its escalation decision. */
export type EnvelopeDraft = Omit<ChildEnvelope, "escalation">;

/** Build the draft envelope of an ended turn. */
export function buildEnvelope(input: BuildEnvelopeInput): EnvelopeDraft {
  const { outcome, facts } = input;
  const sanitize = input.sanitize ?? ((text: string) => text);
  const { reportResult, kindErrors, partial } = describeOutcome(outcome);

  const report = reportResult?.valid === true ? reportResult.report : null;
  const measured = measure(facts, outcome);
  const signals = computeSignals({
    report,
    facts,
    previous: input.previous,
    pathsOut: input.brief.scope?.paths_out ?? [],
    startedBy: input.startedBy,
  });

  const base = {
    contract_version: CHILD_CONTRACT_VERSION,
    child: input.child,
    turn: input.turn,
    kind: outcome.kind as EnvelopeKind,
    measured,
    signals,
    timestamp_utc: input.timestampUtc,
  };
  if (report !== null) {
    return { ...base, report_valid: true, report: sanitizeReport(report, sanitize) };
  }
  const errors = [...kindErrors, ...(reportResult?.valid === false ? reportResult.errors : [])];
  const raw = reportResult?.valid === false ? reportResult.rawText : partial;
  return {
    ...base,
    report_valid: false,
    report: null,
    report_errors: capReportErrors(errors.map(sanitize)),
    ...(raw === undefined || raw.length === 0 ? {} : { raw_text: cut(sanitize(raw), RAW_TEXT_MAX) }),
  };
}

/** Join a draft and its escalation decision into the envelope that is recorded. */
export function finalizeEnvelope(draft: EnvelopeDraft, escalation: EnvelopeEscalation): ChildEnvelope {
  return { ...draft, escalation };
}

/** Validate an envelope against the shipped schema and a known version. */
export function validateEnvelope(value: unknown): Promise<ContractCheck<ChildEnvelope>> {
  return checkChildContract<ChildEnvelope>("child-envelope", value);
}

function describeOutcome(outcome: TurnOutcome): {
  reportResult: ReportResult | undefined;
  kindErrors: string[];
  partial: string | undefined;
} {
  switch (outcome.kind) {
    case "turn":
      return { reportResult: outcome.report, kindErrors: [], partial: undefined };
    case "failed":
      return {
        reportResult: undefined,
        kindErrors: [`the turn ended without an answer (${outcome.failureClass})`, ...stderrErrors(outcome.stderrTail)],
        partial: outcome.partialText,
      };
    case "blocked":
      return {
        reportResult: outcome.report,
        kindErrors: outcome.report === undefined ? [`the turn ended because an action was denied: ${outcome.detail}`] : [],
        partial: undefined,
      };
    case "timeout":
      return { reportResult: undefined, kindErrors: ["the turn was killed at its time limit"], partial: outcome.partialText };
    case "undelivered":
      return {
        reportResult: undefined,
        kindErrors: [`the child ended with ${outcome.count} queued message(s) not delivered`],
        partial: undefined,
      };
  }
}

/** How many of the last stderr lines of a failed turn the envelope names. */
export const STDERR_ERROR_LINES_MAX = 6;

/** The last non-empty stderr lines of a failed turn, one error each; `capReportErrors` cuts each to its limit. */
function stderrErrors(tail: string | undefined): string[] {
  if (tail === undefined) return [];
  const lines = tail.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  return lines.slice(-STDERR_ERROR_LINES_MAX).map((line) => `stderr: ${line}`);
}

function measure(facts: TurnFactsPort, outcome: TurnOutcome): EnvelopeMeasured {
  const { worktree, events } = facts;
  return {
    duration_ms: nonNegativeInt(events.durationMs),
    tool_calls: nonNegativeInt(events.toolCalls),
    new_commits: worktree.commit.status === "made" ? 1 : 0,
    commit: worktree.commit.status === "made" ? worktree.commit.sha.toLowerCase() : null,
    commits_ahead: nonNegativeInt(worktree.commitsAhead),
    files_changed: new Set(worktree.changedPaths.map(normalizePath)).size,
    dirty: worktree.dirty,
    permission_requests: nonNegativeInt(events.permissionRequests),
    permission_denials: nonNegativeInt(events.permissionDenials),
    cost_usd: events.costUsd === null || !Number.isFinite(events.costUsd) || events.costUsd < 0 ? null : events.costUsd,
    ...(outcome.kind === "undelivered" ? { undelivered: nonNegativeInt(outcome.count) } : {}),
  };
}

interface SignalInput {
  readonly report: ChildReport | null;
  readonly facts: TurnFactsPort;
  readonly previous: readonly ChildEnvelope[];
  readonly pathsOut: readonly string[];
  readonly startedBy: BuildEnvelopeInput["startedBy"];
}

function computeSignals(input: SignalInput): EnvelopeSignals {
  const { report, facts, previous } = input;
  const changed = [...new Set(facts.worktree.changedPaths.map(normalizePath))];
  // A child makes no commit (D-17), so "no change" is exactly "no changed file".
  const noChange = changed.length === 0;
  const before = previous[previous.length - 1]?.signals.consecutive_no_change ?? 0;
  const consecutive = !noChange ? 0 : input.startedBy === "repair" ? before : before + 1;
  const prior = lastValidReport(previous);
  return {
    no_change: noChange,
    consecutive_no_change: consecutive,
    repeated_report: report !== null && prior !== null && sameReport(report, prior),
    acceptance_regressed: report !== null && prior !== null ? regressedCriteria(prior, report) : [],
    claims_mismatch: report !== null ? claimsMismatch(report, facts.pathExists, changed) : [],
    out_of_scope_paths: outOfScope(changed, input.pathsOut),
  };
}

/** The most recent valid report among earlier envelopes, or null. */
export function lastValidReport(previous: readonly ChildEnvelope[]): ChildReport | null {
  for (let i = previous.length - 1; i >= 0; i -= 1) {
    const e = previous[i]!;
    if (e.report_valid && e.report !== null) return e.report;
  }
  return null;
}

/** The envelope schema's test for a repeated report: the same summary, done and next. */
function sameReport(a: ChildReport, b: ChildReport): boolean {
  return a.summary.trim() === b.summary.trim() && sameList(a.done, b.done) && sameList(a.next, b.next);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item.trim() === b[i]!.trim());
}

/**
 * How far along a criterion is. `not_met` and `not_started` rank the same: a
 * criterion that was not started and is now checked and failing has not gone
 * backwards. `not_applicable` has no rank; a change to or from it is not a
 * regression (the child re-read the task, it did not lose work).
 */
const CRITERION_RANK: Record<Exclude<CriterionStatus, "not_applicable">, number> = {
  met: 3,
  partial: 2,
  not_met: 1,
  not_started: 1,
};

/** Ids of criteria whose status is worse than in `prior`, in the current report's order. */
export function regressedCriteria(prior: ChildReport, current: ChildReport): string[] {
  const before = new Map(prior.acceptance.map((a) => [a.id, a.status]));
  const out: string[] = [];
  for (const a of current.acceptance) {
    const was = before.get(a.id);
    if (was === undefined || was === "not_applicable" || a.status === "not_applicable") continue;
    if (CRITERION_RANK[a.status] < CRITERION_RANK[was] && !out.includes(a.id)) out.push(a.id);
  }
  return out;
}

/**
 * Where the report disagrees with the worktree (§5.7): a file it names as
 * there that is not, a file it names as deleted that is there, and a changed
 * path it does not name. Commits are keryx's (D-17), so they are not a claim.
 */
export function claimsMismatch(
  report: ChildReport,
  pathExists: (path: string) => boolean,
  changedPaths: readonly string[],
): string[] {
  const out: string[] = [];
  const named = new Set<string>();
  for (const f of report.changed_files) {
    const p = normalizePath(f.path);
    named.add(p);
    if (f.change === "deleted") {
      if (pathExists(p)) out.push(`reported deleted but still exists: ${p}`);
    } else if (!pathExists(p)) {
      out.push(`reported ${f.change} but does not exist: ${p}`);
    }
  }
  for (const p of changedPaths) {
    if (!named.has(p)) out.push(`changed but not reported: ${p}`);
  }
  return capList(out, CLAIMS_MISMATCH_MAX, CLAIM_LENGTH_MAX);
}

/**
 * Changed paths the brief put out of scope. An entry of `paths_out` names a
 * file, or a directory and everything under it (child-task.schema.json).
 */
export function outOfScope(changedPaths: readonly string[], pathsOut: readonly string[]): string[] {
  const outs = pathsOut.map(normalizePath);
  const hit = changedPaths.map(normalizePath).filter((p) => outs.some((o) => o === "" || p === o || p.startsWith(`${o}/`)));
  return [...new Set(hit)].slice(0, OUT_OF_SCOPE_MAX);
}

/** A worktree-relative path in one spelling: forward slashes, no leading `./`, no trailing `/`. */
export function normalizePath(p: string): string {
  let out = p.trim().replace(/\\/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  out = out.replace(/\/{2,}/g, "/");
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out === "." ? "" : out;
}

function capList(items: readonly string[], maxItems: number, maxLength: number): string[] {
  const capped = items.slice(0, maxItems).map((s) => cut(s, maxLength));
  if (items.length > maxItems) capped[maxItems - 1] = `… and ${items.length - maxItems + 1} more`;
  return capped;
}

function nonNegativeInt(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Report fields that are enums, ids, versions or shas. They are checked by the
 * schema and the signals, carry no free text, and must survive sanitizing
 * unchanged: a quarantine wrapper around `DONE` would turn a valid report into
 * an invalid one.
 */
const VERBATIM_REPORT_KEYS: ReadonlySet<string> = new Set([
  "contract_version",
  "status",
  "id",
  "change",
  "outcome",
  "severity",
  "type",
]);

/** A copy of `report` with `fn` applied to every free-text string in it. */
export function sanitizeReport(report: ChildReport, fn: (text: string) => string): ChildReport {
  return mapStrings(report, fn, undefined);
}

function mapStrings<T>(value: T, fn: (text: string) => string, key: string | undefined): T {
  if (typeof value === "string") return (key !== undefined && VERBATIM_REPORT_KEYS.has(key) ? value : fn(value)) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn, key)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn, k)])) as T;
  }
  return value;
}
