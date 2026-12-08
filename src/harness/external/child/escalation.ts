// The escalation rules (specification §6.2, D-16; AC31, AC34, AC35, AC36 rule
// half): one pure function from an ended turn's envelope, the child's earlier
// envelopes and the thresholds, to keryx's decision — escalate with reasons, or
// continue the child itself — and the message that starts the next turn.
//
// No model call, no clock, no I/O. The channel calls it after every turn and
// acts on `next`.

import type { ManagedEscalationConfig } from "../../../capability/external-agents";
import {
  ESCALATION_REASONS,
  type ChildEnvelope,
  type ChildMessage,
  type ChildTask,
  type EnvelopeEscalation,
  type EscalationReason,
  type SinceLastEscalation,
} from "./contract";
import type { EnvelopeDraft } from "./envelope";
import { keryxContinueMessage, keryxDeniedActionContinueMessage, keryxRepairMessage } from "./message";

export interface EscalationInput {
  /** The envelope of the turn that just ended, before its decision. */
  readonly envelope: EnvelopeDraft;
  /** This child's earlier envelopes, oldest first, each with its decision. */
  readonly previous: readonly ChildEnvelope[];
  /** `externalAgents.managed.escalation`. */
  readonly thresholds: ManagedEscalationConfig;
  /** The brief's overrides (`reporting.escalation`), when it has any. */
  readonly overrides?: NonNullable<ChildTask["reporting"]["escalation"]>;
  /** Whether a message of the parent or the operator waits in the child's queue. */
  readonly queued: boolean;
  /**
   * Whether keryx could not make the turn commit (secret check hit, or git
   * refused; spec §2.7). The envelope cannot say it by itself: `commit: null`
   * with a dirty worktree is also what `isolation: "shared"` looks like. The
   * channel passes `commitRefused(facts)` from `envelope.ts`.
   */
  readonly commitRefused: boolean;
  /**
   * For a turn of kind `blocked` (ended by a denied action): the action that
   * was denied, as the adapter names it. keryx's `continue` names it (AC41).
   */
  readonly deniedAction?: string;
}

/** What starts the child's next turn. */
export type NextStep =
  /** Escalated: the envelope goes to the parent and the child waits for its answer. */
  | { readonly action: "wait" }
  /** The queued message of the parent or operator starts the next turn (escalated or not). */
  | { readonly action: "send_queued" }
  /**
   * Nothing fired: keryx continues the child itself, with no message to the
   * parent. After a turn ended by a denied action the message names the action.
   */
  | { readonly action: "continue"; readonly message: ChildMessage }
  /** The report did not validate and repairs remain: keryx asks the child to re-emit it. */
  | { readonly action: "repair"; readonly message: ChildMessage };

export interface EscalationDecision {
  /** The envelope's `escalation` block. */
  readonly escalation: EnvelopeEscalation;
  readonly next: NextStep;
}

/**
 * Decide one ended turn.
 *
 * Every rule of §6.2 is checked. Any that fires escalates, with every fired
 * reason, in the order of the §6.2 table. Two refinements the table leaves open,
 * decided here:
 *
 * - **Repair comes before `every_turn`.** A report that did not validate, with
 *   repairs left and no other rule fired, is answered with `repair` even when
 *   the brief asks for every turn; the repaired turn is the one escalated. Any
 *   other fired rule escalates at once, repairs left or not.
 * - **A queued message still runs after an escalation.** §5.3 starts a queued
 *   message when the current turn ends; it was written by the parent or the
 *   operator, so it is sent rather than held.
 *
 * The brief can only tighten: `max_auto_turns` above the configured
 * `maxAutoTurns` is ignored, and `every_turn: false` is the default rather than
 * a switch. There is no input that turns a rule off.
 */
export function decideEscalation(input: EscalationInput): EscalationDecision {
  const { envelope, previous, thresholds, overrides } = input;
  const fired = new Set<EscalationReason>();

  switch (envelope.kind) {
    case "failed":
      fired.add("turn_failed");
      break;
    case "timeout":
      fired.add("turn_timeout");
      break;
    case "blocked":
      // D-22: a turn ended by a denial is continued once by keryx, naming the
      // action; `blockedTurns` such turns in a row escalate as `blocked`.
      if (blockedStreak(previous) + 1 >= thresholds.blockedTurns) fired.add("blocked");
      break;
    case "undelivered":
      fired.add("undelivered");
      break;
    case "turn":
      break;
  }

  const report = envelope.report_valid ? envelope.report : null;
  if (report !== null) {
    if (report.status === "DONE" || report.status === "DONE_WITH_CONCERNS" || report.status === "FAILED") fired.add("final");
    if (report.status === "NEEDS_CONTEXT") fired.add("needs_context");
    if (report.status === "BLOCKED") fired.add("blocked");
  }

  const { signals, measured } = envelope;
  if (signals.consecutive_no_change >= thresholds.noChangeTurns) fired.add("no_change");
  if (signals.repeated_report) fired.add("repeated_report");
  if (signals.acceptance_regressed.length > 0) fired.add("acceptance_regressed");
  if (signals.claims_mismatch.length > 0) fired.add("claims_mismatch");
  if (input.commitRefused) fired.add("commit_refused");
  if (signals.out_of_scope_paths.length > 0) fired.add("out_of_scope");
  if (measured.permission_denials >= thresholds.permissionDenials) fired.add("permission_denials");

  const auto = trailingAutoContinued(previous);
  if (auto.length >= effectiveMaxAutoTurns(thresholds, overrides)) fired.add("auto_turn_cap");

  let repairing = false;
  if (envelope.kind === "turn" && !envelope.report_valid) {
    if (invalidStreak(previous) + 1 > thresholds.repairAttempts) fired.add("invalid_report");
    else repairing = fired.size === 0;
  }

  if (overrides?.every_turn === true && !repairing) fired.add("every_turn");

  const reasons = ESCALATION_REASONS.filter((r) => fired.has(r));
  const escalated = reasons.length > 0;
  const escalation: EnvelopeEscalation = {
    escalated,
    reasons,
    auto_continued_turns: auto.length,
    ...(escalated ? { since_last_escalation: totals(auto) } : {}),
  };

  let next: NextStep;
  if (repairing) next = { action: "repair", message: keryxRepairMessage(envelope.turn, envelope.report_errors ?? []) };
  else if (input.queued) next = { action: "send_queued" };
  else if (escalated) next = { action: "wait" };
  else if (envelope.kind === "blocked") {
    next = { action: "continue", message: keryxDeniedActionContinueMessage(envelope.turn, input.deniedAction ?? "") };
  } else next = { action: "continue", message: keryxContinueMessage(envelope.turn) };

  return { escalation, next };
}

/** The `maxAutoTurns` in force: the configured one, lowered (never raised) by the brief. */
export function effectiveMaxAutoTurns(
  thresholds: ManagedEscalationConfig,
  overrides?: NonNullable<ChildTask["reporting"]["escalation"]>,
): number {
  const fromBrief = overrides?.max_auto_turns;
  const configured = Math.max(1, thresholds.maxAutoTurns);
  return fromBrief === undefined ? configured : Math.max(1, Math.min(configured, fromBrief));
}

/** The envelopes keryx continued by itself since the parent last received one, oldest first. */
export function trailingAutoContinued(previous: readonly ChildEnvelope[]): ChildEnvelope[] {
  const out: ChildEnvelope[] = [];
  for (let i = previous.length - 1; i >= 0; i -= 1) {
    const e = previous[i]!;
    if (e.escalation.escalated) break;
    out.unshift(e);
  }
  return out;
}

/** Turns in a row, just before this one, ended by a denied action and continued by keryx. */
function blockedStreak(previous: readonly ChildEnvelope[]): number {
  let n = 0;
  for (let i = previous.length - 1; i >= 0; i -= 1) {
    const e = previous[i]!;
    if (e.escalation.escalated || e.kind !== "blocked") break;
    n += 1;
  }
  return n;
}

/** Turns in a row, just before this one, whose report did not validate and that keryx answered itself. */
function invalidStreak(previous: readonly ChildEnvelope[]): number {
  let n = 0;
  for (let i = previous.length - 1; i >= 0; i -= 1) {
    const e = previous[i]!;
    if (e.escalation.escalated || e.kind !== "turn" || e.report_valid) break;
    n += 1;
  }
  return n;
}

/** Totals over auto-continued envelopes. Cost is null when any of them has no cost: never 0 for unknown. */
function totals(envelopes: readonly ChildEnvelope[]): SinceLastEscalation {
  let cost: number | null = 0;
  let newCommits = 0;
  let filesChanged = 0;
  let duration = 0;
  for (const e of envelopes) {
    newCommits += e.measured.new_commits;
    filesChanged += e.measured.files_changed;
    duration += e.measured.duration_ms;
    cost = cost === null || e.measured.cost_usd === null ? null : cost + e.measured.cost_usd;
  }
  return { new_commits: newCommits, files_changed: filesChanged, duration_ms: duration, cost_usd: cost };
}
