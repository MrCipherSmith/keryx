// The four documents that cross the managed-child channel
// (keryx-external-child-channel specification §5.7), as TypeScript types, and
// the one place they are validated.
//
// Validation is the project's own contract validator (`src/gdskills/contracts.ts`)
// over the shipped schemas in `src/gdskills/contracts/`. This module adds only
// what a JSON Schema cannot say: that `contract_version` is one keryx knows
// (a version it does not know is refused, not guessed at), and the checks that
// need two documents at once (a report against its brief's criteria).

import { loadSchema, validateJson, type ContractName, type JsonSchema } from "../../../gdskills/contracts";

/** The contract version keryx writes. */
export const CHILD_CONTRACT_VERSION = "1.0.0";

/** Every version keryx can read. A document of any other version is refused. */
export const KNOWN_CHILD_CONTRACT_VERSIONS: readonly string[] = [CHILD_CONTRACT_VERSION];

export type ChildContractName = Extract<ContractName, "child-task" | "child-message" | "child-report" | "child-envelope">;

// ---------------------------------------------------------------------------
// child-task.schema.json
// ---------------------------------------------------------------------------

export type ChildRole = "implementer" | "reviewer" | "investigator" | "tester";
export type ChildCheckpoint = "on_completion" | "per_criterion" | "per_step";

export interface AcceptanceCriterion {
  readonly id: string;
  readonly text: string;
  readonly check?: string;
}

export interface ChildTask {
  readonly contract_version: string;
  readonly role: ChildRole;
  readonly title: string;
  readonly objective: string;
  readonly acceptance_criteria: readonly AcceptanceCriterion[];
  readonly scope?: { readonly paths_in?: readonly string[]; readonly paths_out?: readonly string[] };
  readonly context?: { readonly files_to_read?: readonly string[]; readonly notes?: string; readonly base_commit?: string };
  readonly constraints?: readonly string[];
  readonly deliverable: { readonly kind: "branch" | "findings" | "answer" | "report"; readonly description?: string };
  readonly verification?: readonly { readonly command: string; readonly required?: boolean }[];
  readonly reporting: {
    readonly checkpoint: ChildCheckpoint;
    readonly escalation?: { readonly every_turn?: boolean; readonly max_auto_turns?: number };
  };
}

// ---------------------------------------------------------------------------
// child-message.schema.json
// ---------------------------------------------------------------------------

export type ChildMessageKind = "continue" | "correct" | "answer" | "extend" | "wrap_up" | "repair";
export type ChildMessageOrigin = "parent" | "operator" | "keryx";

export interface ChildMessage {
  readonly contract_version: string;
  readonly kind: ChildMessageKind;
  readonly body: string;
  readonly in_reply_to_turn?: number;
  readonly answers?: readonly { readonly question_id: string; readonly answer: string }[];
  readonly acceptance_criteria?: { readonly add?: readonly AcceptanceCriterion[]; readonly drop?: readonly string[] };
  readonly origin?: ChildMessageOrigin;
}

// ---------------------------------------------------------------------------
// child-report.schema.json
// ---------------------------------------------------------------------------

export type ChildReportStatus = "IN_PROGRESS" | "NEEDS_CONTEXT" | "BLOCKED" | "DONE" | "DONE_WITH_CONCERNS" | "FAILED";
export type CriterionStatus = "met" | "partial" | "not_met" | "not_applicable" | "not_started";

/** The statuses that end the child's work (§5.7): the rest are checkpoints. */
export const FINAL_REPORT_STATUSES: ReadonlySet<ChildReportStatus> = new Set(["DONE", "DONE_WITH_CONCERNS", "FAILED"]);

export interface ChildReport {
  readonly contract_version: string;
  readonly status: ChildReportStatus;
  readonly summary: string;
  readonly acceptance: readonly { readonly id: string; readonly status: CriterionStatus; readonly evidence?: string }[];
  readonly done: readonly string[];
  readonly next: readonly string[];
  readonly changed_files: readonly {
    readonly path: string;
    readonly change: "added" | "modified" | "deleted" | "renamed";
    readonly why?: string;
  }[];
  readonly verification: readonly {
    readonly command: string;
    readonly outcome: "passed" | "failed" | "not_run";
    readonly exit_code?: number | null;
    readonly detail?: string;
  }[];
  readonly findings: readonly {
    readonly id: string;
    readonly severity: "blocker" | "major" | "minor" | "info";
    readonly title: string;
    readonly detail: string;
    readonly file?: string;
    readonly line?: number;
    readonly failure_scenario?: string;
    readonly suggested_fix?: string;
  }[];
  readonly questions: readonly {
    readonly id: string;
    readonly question: string;
    readonly why: string;
    readonly options?: readonly { readonly id: string; readonly label: string; readonly recommended?: boolean }[];
    readonly default_if_unanswered?: string;
  }[];
  readonly blockers: readonly {
    readonly type: "permission-denied" | "missing-input" | "execution-error" | "dependency-error" | "out-of-scope" | "unknown";
    readonly message: string;
  }[];
}

// ---------------------------------------------------------------------------
// child-envelope.schema.json
// ---------------------------------------------------------------------------

export type ChildTier = "gated" | "restricted";
export type EnvelopeKind = "turn" | "failed" | "blocked" | "timeout" | "undelivered";

export type EscalationReason =
  | "final"
  | "needs_context"
  | "blocked"
  | "turn_failed"
  | "turn_timeout"
  | "invalid_report"
  | "no_change"
  | "repeated_report"
  | "acceptance_regressed"
  | "claims_mismatch"
  | "commit_refused"
  | "out_of_scope"
  | "permission_denials"
  | "auto_turn_cap"
  | "every_turn"
  | "undelivered";

/** Every reason, in the order of the §6.2 table. Reasons in an envelope keep this order. */
export const ESCALATION_REASONS: readonly EscalationReason[] = [
  "final",
  "needs_context",
  "blocked",
  "turn_failed",
  "turn_timeout",
  "invalid_report",
  "no_change",
  "repeated_report",
  "acceptance_regressed",
  "claims_mismatch",
  "commit_refused",
  "out_of_scope",
  "permission_denials",
  "auto_turn_cap",
  "every_turn",
  "undelivered",
];

export interface ChildIdentity {
  readonly name: string;
  readonly run_id: string;
  readonly agent: string;
  readonly tier: ChildTier;
  readonly branch: string | null;
}

export interface EnvelopeMeasured {
  readonly duration_ms: number;
  readonly tool_calls: number;
  /** 1 when keryx made the turn commit, else 0 (D-17: a child makes no commit). */
  readonly new_commits: number;
  /** The turn commit keryx made, or null when the turn changed nothing or the commit was refused. */
  readonly commit: string | null;
  readonly commits_ahead: number;
  readonly files_changed: number;
  readonly dirty: boolean;
  readonly permission_requests: number;
  readonly permission_denials: number;
  readonly cost_usd: number | null;
  readonly undelivered?: number;
}

export interface EnvelopeSignals {
  readonly no_change: boolean;
  readonly consecutive_no_change: number;
  readonly repeated_report: boolean;
  readonly acceptance_regressed: readonly string[];
  readonly claims_mismatch: readonly string[];
  readonly out_of_scope_paths: readonly string[];
}

export interface SinceLastEscalation {
  readonly new_commits: number;
  readonly files_changed: number;
  readonly duration_ms: number;
  readonly cost_usd: number | null;
}

export interface EnvelopeEscalation {
  readonly escalated: boolean;
  readonly reasons: readonly EscalationReason[];
  readonly auto_continued_turns: number;
  readonly since_last_escalation?: SinceLastEscalation;
}

export interface ChildEnvelope {
  readonly contract_version: string;
  readonly child: ChildIdentity;
  readonly turn: number;
  readonly kind: EnvelopeKind;
  readonly report_valid: boolean;
  readonly report: ChildReport | null;
  readonly report_errors?: readonly string[];
  readonly raw_text?: string;
  readonly measured: EnvelopeMeasured;
  readonly signals: EnvelopeSignals;
  readonly escalation: EnvelopeEscalation;
  readonly timestamp_utc: string;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Outcome of validating one document: the typed value, or the errors as `path: message` lines. */
export type ContractCheck<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly string[] };

const schemaCache = new Map<ChildContractName, Promise<JsonSchema>>();

/** The shipped schema of one child contract, loaded once per process. */
export function loadChildSchema(name: ChildContractName): Promise<JsonSchema> {
  let cached = schemaCache.get(name);
  if (cached === undefined) {
    cached = loadSchema(name);
    schemaCache.set(name, cached);
  }
  return cached;
}

/**
 * Validate `value` against one child contract: the schema, then the version.
 * The version check runs only on a value that passed the schema, so its
 * `contract_version` is a well-formed string.
 */
export async function checkChildContract<T>(name: ChildContractName, value: unknown): Promise<ContractCheck<T>> {
  const schema = await loadChildSchema(name);
  const errors = (await validateJson(value, schema, undefined, { assertFormats: true })).map((e) => `${e.path}: ${e.message}`);
  if (errors.length > 0) return { ok: false, errors };
  const version = (value as { contract_version: string }).contract_version;
  if (!KNOWN_CHILD_CONTRACT_VERSIONS.includes(version)) {
    return {
      ok: false,
      errors: [`$.contract_version: unknown contract version ${version}; this keryx reads ${KNOWN_CHILD_CONTRACT_VERSIONS.join(", ")}`],
    };
  }
  return { ok: true, value: value as T };
}

/** Ids that occur more than once in `ids`, each named once, in first-seen order. */
export function duplicateIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}
