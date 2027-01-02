// Type-only, and therefore erased: `machine.ts` imports `FlowStatus`/`FlowTask`
// from here as types, so the decision type coming back the other way closes no
// runtime cycle. It is declared there because it is the return of a pure
// function over a task list, not a shape flow state carries.
import type { NextTaskDecision } from "./machine";
import type { Identity } from "./identity";
import type { AcKindError, AcKindReport, AcKindRecord } from "./ac-kinds";
import type { FlowOrigin, OriginReading } from "./origin";
import type { OutcomeAuthor, OutcomeAuthorReading } from "./outcome-author";
import type { FlowDelivery } from "./delivery";
import type { TaskLane } from "./lane";
import type { TaskModelRecord, TaskModelResolver, TaskPlanRequest, TaskTierRecord } from "./task-plan";

export type { Identity, IdentityBasis } from "./identity";

export type FlowStatus =
  | "initializing"
  | "ready"
  | "in-progress"
  | "implemented"
  | "completing"
  | "done"
  | "blocked"
  /**
   * Flow 565: ended by the operator without completing (`flow close`). Terminal
   * like `done`, entered and left only by `close()`/`reopen()`, never by the
   * state machine. Never counted as `done`.
   */
  | "closed";

/** `verify` is a first-class quality-gate task, distinct from test authoring. */
export type TaskKind = "context" | "implement" | "test" | "verify" | "review" | "docs";
export type TaskStatus = "todo" | "in-progress" | "done";

// --- Task Manager evolution (TM-01: schemaVersion 2 additive fields) ---
// Every field below is OPTIONAL; no existing v1 field is removed or made
// required. See docs/decisions/keryx-harness/TM-01-task-manager-evolution.md.

export type AttemptOutcome = "started" | "paused" | "completed" | "failed" | "blocked";

// Immutable, append-only attempt-log entry (harness appends; never rewrites).
export type AttemptEntry = {
  at: string; // ISO 8601
  outcome: AttemptOutcome;
  detail?: string | undefined;
};

export type TaskAttempts = {
  count: number;
  log: AttemptEntry[];
};

// Explicit terminal state distinct from `status` (applies once status is "done").
export type TaskDisposition = "completed" | "blocked" | "failed" | "skipped";

// Outcomes the `keryx flow task attempt` verb may record. A subset of
// AttemptOutcome: `completed` is owned by `flow task done` and `paused` is only
// ever written by the v1 -> v2 migration, so neither is user-recordable.
export const ATTEMPT_CLI_OUTCOMES = ["started", "failed", "blocked"] as const;
export type AttemptCliOutcome = (typeof ATTEMPT_CLI_OUTCOMES)[number];

// Per-task execution budget. All fields optional; absence = no per-task override.
export type TaskBudget = {
  maxSeconds?: number | undefined;
  maxToolCalls?: number | undefined;
  maxRetries?: number | undefined;
  maxTokens?: number | undefined;
};

// Reference to the harness run/session that executed this task. Set by Task
// Manager / flow-orchestrator ONLY (D-02 invariant). Harness reads, never writes.
export type TaskRunLink = {
  runId: string;
  sessionId: string;
  attempt: number;
  at?: string | undefined;
};

export type FlowTask = {
  id: string; // T1, T2, ...
  title: string;
  kind: TaskKind;
  status: TaskStatus;
  // --- v2 additive fields (all optional) ---
  dependsOn?: string[] | undefined;
  attempts?: TaskAttempts | undefined;
  disposition?: TaskDisposition | undefined;
  /**
   * Why the task ended the way it did. Required in practice only for
   * `disposition: "skipped"`: the task gate (see `service.complete`) refuses a
   * skip that carries no recorded reason, so "skipped" can never become a
   * silent way past the gate. Free text, written by
   * `keryx flow task done <id> <Tn> --disposition skipped --reason "<why>"`.
   */
  dispositionReason?: string | undefined;
  acRefs?: string[] | undefined;
  evidenceRefs?: string[] | undefined;
  budget?: TaskBudget | undefined;
  runLink?: TaskRunLink | undefined;
  /**
   * Who wrote this row. `"scaffold"` means `flow init` generated it from
   * {@link DEFAULT_TASKS}; absent means an operator or an agent added it
   * through `flow task add`, or the package predates this field.
   *
   * Recorded rather than inferred. Before this existed the only way to ask "is
   * this a generated row?" was to string-match the title against a hardcoded
   * list — which is exactly how flow 211 had to take its measurement, and which
   * breaks silently the first time a default is reworded. Absence is never
   * read as "scaffold", so the 207 packages written before this field are never
   * accused of carrying one.
   */
  origin?: "scaffold" | undefined;
  // Flow 571: the task's plan (`flow task plan`).
  files?: string[] | undefined;
  /** The command that proves this task is done (`flow task check`). `/goal --flow` closes the task only when it exits 0. */
  check?: string | undefined;
  tier?: TaskTierRecord | undefined;
  model?: TaskModelRecord | undefined;
  /** Flow 571: the task's own branch and pull request in a `task-prs` flow. See `./lane`. */
  lane?: TaskLane | undefined;
};

export type FlowSource = {
  type: "github-issue" | "description";
  ref: string | null; // issue URL when github-issue
};

export type FlowHistoryEvent = {
  at: string;
  event: string;
  detail?: string | undefined;
};

/**
 * Per-package opt-in for completion gates that did not exist when older flow
 * packages were written.
 *
 * Why this is not keyed on `schemaVersion`: `readFlow` migrates every v1
 * package to v2 in memory and the next mutation persists it, so 195 of the 197
 * packages in this repository — including all 24 that completed with an open
 * task — are already `schemaVersion: 2`. A version number cannot separate "was
 * written under the new rules" from "was written before them"; a field set at
 * `init` can. See flow 201 `journal.md` for the full argument.
 */
export type FlowGates = {
  /**
   * Run the task gate in `complete()`. Set to `true` by `flow init` for every
   * package created after the gate landed. ABSENT on pre-existing packages,
   * where the gate reports `skipped` and never fails a completion.
   */
  tasks?: boolean | undefined;
  /**
   * Run the review gate in `complete()` (flow 204, AC5-AC7). Set to `true` by
   * `flow init` for every package created after the gate landed. ABSENT on
   * pre-existing packages, where the gate reports `skipped` and never fails a
   * completion — the same opt-in shape as `tasks`, for the same reason.
   */
  review?: boolean | undefined;
  /**
   * Run the owner gate in `complete()` (flow 289, AC5). Set to `true` by
   * `flow init` for every package created after the gate landed. ABSENT on
   * pre-existing packages, where the gate reports `skipped` and never fails a
   * completion — the same opt-in shape as `tasks`/`review`, for the same
   * reason: 197+ packages in this repository were created with no owner
   * concept at all, and this gate must not retroactively fail them.
   */
  owner?: boolean | undefined;
  /**
   * Run the folder-committed gate in `complete()` (flow 384). Set to `true` by
   * `flow init` for every package created from 0.3.53 on. ABSENT on earlier
   * packages, where the gate reports `skipped` and never fails a completion —
   * the same opt-in shape as `tasks`/`review`/`owner`: flow folders that were
   * never committed are history this gate must not retroactively fail.
   *
   * Flow 565: `false` means the package was created in `local` package-storage
   * mode (`tasks.config.json` `flow.package_storage: "local"`): the folder is not
   * meant to be committed and the gate reports `skipped` with the local reason.
   * `true` in `local` mode (a package from before the switch) is skipped only
   * while git confirms the folder is ignored.
   */
  folderCommitted?: boolean | undefined;
  /**
   * Require a terminal-minted confirmation token for `complete()` (flow 299,
   * AC2). Written by `flow init --require-confirmation`, or by `flow init`
   * when `.metaproject/tasks.config.json` has
   * `completion.require_confirmation: true`. Stamped at creation only, so a
   * later config change never alters an existing flow. ABSENT everywhere
   * else, where the confirmation gate reports `skipped`.
   */
  confirmation?: boolean | undefined;
};

/**
 * What a confirmation token recorded when it was spent on a completion
 * (flow 299, AC3). This is a record of a mechanism, not an identity: it says
 * an interactive confirmation step ran within the token's TTL for exactly
 * this AC checksum. It does not say who ran that step (see TM-03).
 */
export type SignatureConfirmation = {
  mechanism: "terminal-token" | "tui-card-token" | "remote-card-token" | "desktop-card-token";
  /** A prefix of the stored hash, for correlation. Never the token. */
  tokenRef: string;
  mintedAt: string;
  consumedAt: string;
  /**
   * `target` (security review of PR #661): `pr:<url>` or `merged`, the
   * completion the operator was shown. Optional in the type so a signature
   * written before it existed still reads.
   */
  boundTo: { kind: "complete"; acChecksum: string; target?: string | undefined };
  /** Flow 464: for a remote-card token, the Telegram user id that pressed the card and the shell's clock when the press arrived. */
  pressedBy?: number | undefined;
  pressedAt?: string | undefined;
};

/**
 * One append-only signature (flow 289, AC4): who signed, when, and exactly
 * what they signed. Pushed onto `FlowState.signatures`, never mutated once
 * written — a repeated `ac confirm`/`complete` records a NEW entry rather
 * than replacing the last one, so the full signing history survives even
 * when (e.g.) an AC is reconfirmed.
 */
export type FlowSignature = {
  cleanCompletion?: boolean;
  exceptions?: CompletionException[];
  at: string;
  kind: "ac-confirm" | "complete";
  identity: Identity;
  /** The AC id this signs. Present only for `kind: "ac-confirm"`. */
  criterion?: string | undefined;
  /**
   * The acceptance-criteria checksum in force at signing time. Null when the
   * criteria were not frozen yet (mirrors `FlowState.acChecksum`).
   */
  acChecksum: string | null;
  /**
   * The direct-merge `mergedCommit`, or — for a PR-backed completion — the
   * head commit the pull-request gate observed via its own `prStatus()` call
   * (`src/flow/service.ts`, captured into `evaluatedHeadCommit` without a
   * second fetch). Present only for `kind: "complete"`, and only when
   * observed — never guessed.
   *
   * Not a guarantee every gate saw the same head: `complete()` also runs a
   * base-branch gate and a review gate, each of which reads the PR head
   * independently (its own `prStatus()`/round-head call). A push landing
   * mid-`complete()` can make them observe a different commit than the one
   * recorded here — this field names only what the pull-request gate saw.
   */
  headCommit?: string | undefined;
  /**
   * Present only on a `complete` signature whose flow required a confirmation
   * token (flow 299, AC3). Additive: `identity` is unchanged beside it.
   */
  confirmation?: SignatureConfirmation | undefined;
};

/** Flow 565: why a flow was closed without completing. */
export type FlowClosureKind = "landed" | "abandoned" | "superseded";

/** Flow 565: the channel an operator's yes to `flow close`/`flow reopen` arrived through. */
export type OperatorConfirmChannel = "terminal" | "host-question" | "shell-card" | "desktop-card";

/**
 * Flow 565: what an operator confirmation returns; `undefined` from the callback is a no.
 * `hostQuestion` is checked by the service (`isHostQuestion`) before it is stored,
 * so it arrives here unnarrowed.
 */
export type OperatorConfirmation = {
  operatorWords: string;
  confirmedVia: OperatorConfirmChannel;
  hostQuestion?: { source: string; ref: string; questionText: string; answerText: string; time: string } | undefined;
};

/**
 * Flow 565: asks the operator `question` (the exact text, the same on every
 * channel) and returns their answer, or `undefined` for anything but a yes.
 * Throws when no operator can be asked.
 */
export type OperatorConfirm = (question: string) => Promise<OperatorConfirmation | undefined>;

/**
 * Flow 565: the record `flow close` writes. Everything the operator was shown
 * when they said yes, so a closed flow can be read later without re-running a
 * gate.
 */
export type FlowClosure = {
  kind: FlowClosureKind;
  /** One line, non-empty, no control characters. */
  reason: string;
  closedAt: string;
  /** The same resolver as signatures (`resolveSignerIdentity`). */
  closedBy: Identity;
  confirmedVia: OperatorConfirmChannel;
  /** The operator's answer, verbatim. */
  operatorWords: string;
  /** Only with `confirmedVia: "host-question"`. */
  hostQuestion?: import("../review/types").HostQuestion | undefined;
  /**
   * The host question whose yes reopened the flow. Only in `closureHistory`, and only when the reopen came through a
   * host question; absent on closures reopened before this field existed. With `hostQuestion` it is what tells a used
   * answer from a fresh one.
   */
  reopenHostQuestion?: import("../review/types").HostQuestion | undefined;
  /** The status before closing, `blocked` included. */
  fromStatus: FlowStatus;
  /** `flow.previousStatus`, moved here when `fromStatus` is `blocked`. */
  fromPreviousStatus?: FlowStatus | undefined;
  /** The working tree's HEAD at closing, or null when it could not be read. */
  head: string | null;
  /** Only when `--pr` was given; `unverified` whenever the tracker did not say. */
  pr?: { url: string; state: "merged" | "open" | "closed" | "unverified" } | undefined;
  /** A flow id or URL; only for kind `superseded`. */
  supersededBy?: string | undefined;
  /** The full `checkComplete` gate snapshot at closing. */
  gates: GateOutcome[];
  /** Whether `complete` could have started at closing, as `checkComplete` said. */
  transition: { allowed: boolean; detail: string };
};

export type FlowState = {
  schemaVersion: 1 | 2;
  /** Per-package gate opt-ins. Absent = pre-existing package (see FlowGates). */
  gates?: FlowGates | undefined;
  id: string; // "001"
  slug: string;
  title: string;
  status: FlowStatus;
  // status to return to on unblock
  previousStatus?: FlowStatus | undefined;
  createdAt: string;
  updatedAt: string;
  source: FlowSource;
  acChecksum: string | null;
  acConfirmed: Record<string, { at: string; note?: string | undefined }>;
  pr: { url: string | null; previous?: Array<{ url: string; fixOf: string }> };
  /**
   * The branch this flow was told to land on, when something told it.
   *
   * Optional and additive on the TM-01 precedent: every package written before
   * this field must keep loading, and a flow that never named a base is a real
   * state rather than a corruption. See `baseBranchCondition` for why the three
   * states are three.
   *
   * Recorded rather than derived at completion time, deliberately. Reading the
   * pull request's base when the gate runs answers a different question — where
   * the PR points NOW — so a retargeted PR would pass. The stored intent is the
   * whole value: the gate's existing condition 3 already compares CONTENT and
   * catches a merge whose tree differs, and what survives that is a target
   * whose content has converged with the intended one. `review-pr-feedback
   * --fix` makes exactly that shape, cutting a branch from another pull
   * request's head and needing to land back inside it.
   */
  baseBranch?: string | undefined;
  /** Flow 571: how code tasks are delivered. Absent reads as `single-pr`. See `./delivery`. */
  delivery?: FlowDelivery | undefined;
  /** Flow 571: the flow's own branch, recorded only in `task-prs` mode. Never the base branch or the repository's default branch. */
  branch?: string | undefined;
  merged?: { commit: string; ref: "origin/main"; at: string } | undefined;
  /**
   * The human accountable for this flow, or absent if one was never set
   * (flow 289, AC1). NEVER inferred: the only way this field is populated is
   * an explicit `--owner "<name>"` on `flow init` or `flow owner set`, so its
   * `identity.basis` is always `"stated"` — there is no derived/unknown
   * owner, because an owner nobody named is simply absent, never guessed
   * from git or the environment. Every change is additionally recorded as a
   * `history` event (old value, new value, reason, time) so this field being
   * the CURRENT owner never loses the earlier ones (AC2).
   */
  owner?: Identity | undefined;
  /**
   * Who wrote the outcome criterion: `agent` or `human`. Optional and additive:
   * ABSENT on every flow created before it existed, and readers treat absence
   * as `unknown` — neither agent nor human — never as `agent`. Written once by
   * `flow init` (`--outcome-author`, default `agent`; `human` only when the flag
   * says so, never inferred) and changed only by `flow outcome author`, which
   * leaves a journal line. Nothing gates on it. See `./outcome-author`.
   */
  outcomeAuthor?: OutcomeAuthor | undefined;
  /**
   * Where the flow came from: `{kind, quote?, source?}` with kind
   * `human-request`, `agent-finding` or `agent-proposal`. Optional and additive:
   * ABSENT on every flow created before it existed and on every flow whose
   * evidence was not enough, and readers treat absence as `unknown`. Recorded by
   * `flow init --origin` and changed only by `flow origin set`, which leaves a
   * journal line. Nothing gates on it. See `./origin`.
   */
  origin?: FlowOrigin | undefined;
  /**
   * Append-only signing record (flow 289, AC4). Absent on a flow that has
   * never had an `ac confirm` or a passing `complete` recorded under this
   * field's existence, and on every pre-existing flow.json (additive, like
   * every other v2 field here).
   */
  signatures?: FlowSignature[] | undefined;
  /**
   * Append-only record of every `flow complete` attempt's gate outcomes
   * (flow 291, AC4): every gate this attempt evaluated — passing, failing and
   * skipped alike — plus whether the attempt as a whole passed and the AC
   * checksum in force. Written on EVERY completion attempt from now on, pass
   * or fail — not opt-in the way `gates.owner`/`gates.review`/`gates.tasks`
   * are, because this is pure additive data (a new array field, not a new
   * gate that could fail a flow that never asked for it). Absent entirely on
   * a flow.json written before this field existed, and on any flow that has
   * never had `complete` invoked since — the governance report reads that
   * absence as "not recorded", never as "every gate passed" or "no attempt
   * was made".
   *
   * Unbounded growth, deliberately — the same choice `signatures` already
   * makes. One entry costs one `complete` invocation, so it is bounded by how
   * many times a human or agent attempts completion on this flow, not by any
   * data volume; see the CLI reference's "Completion attempts (gate
   * outcomes)" section for the full reasoning.
   */
  completionAttempts?: FlowCompletionAttempt[] | undefined;
  /**
   * Acceptance layer W0: the verification kind of each criterion, keyed by
   * `ACn`, DERIVED from the sealed `acceptance-criteria.md` at `flow freeze`
   * and rewritten by `flow ac update`. The file is the source of truth and its
   * checksum protects it; this field may be regenerated from the file at any
   * time, and a disagreement between the two is a parser bug, never a
   * decision. ABSENT on every flow frozen before the field existed — readers
   * treat absence as "every criterion unclassified", never as "no criteria"
   * and never as `none`. Nothing gates on it.
   */
  acKinds?: Record<string, AcKindRecord> | undefined;
  /** Flow 565: the current closure, present only while `status` is `closed`. */
  closure?: FlowClosure | undefined;
  /** Flow 565: closures undone by `flow reopen`, oldest first. Append-only. */
  closureHistory?: FlowClosure[] | undefined;
  tasks: FlowTask[];
  history: FlowHistoryEvent[];
};

export type FlowSummary = {
  id: string;
  slug: string;
  title: string;
  status: FlowStatus;
  dir: string; // relative flow dir
  tasksDone: number;
  tasksTotal: number;
  cleanCompletion?: boolean;
  exceptions?: CompletionException[];
  /**
   * Whether ANOTHER flow in the same listing carries this id — the post-merge
   * collision `flow check` fails on and `flow renumber` repairs. Computed by
   * `list()` from `duplicateFlowIds`, so the CLI, the agent tool and MCP state
   * one answer; REQUIRED so a future producer cannot leave it absent, where
   * "no collision" and "did not look" would arrive as the same `undefined`.
   */
  duplicateId: boolean;
  /** Flow 565: present only on a `closed` flow. */
  closure?: FlowClosure | undefined;
};

// --- Tracker adapter (D5) ---

export type TrackerRef = { repo: string; number: number };

export interface TrackerAdapter {
  id: string;
  detect(): Promise<boolean>;
  parseRef(input: string): TrackerRef | null;
  fetchIssue(ref: TrackerRef): Promise<{ title: string; body: string } | null>;
  /** `checks: false` skips reading the checks (`checksGreen` is then `null`); `timeoutMs` bounds each read. */
  prStatus(url: string, options?: { checks?: boolean; timeoutMs?: number }): Promise<{
    exists: boolean;
    isDraft: boolean;
    checksGreen: boolean | null; // null = unknown/pending
    /**
     * The PR's head commit. Optional so an adapter written before the review
     * gate still satisfies the interface; `undefined`/`null` means the head is
     * UNKNOWN, which the review gate reports as unobserved rather than as a
     * match (flow 204, §2.2 condition 3).
     */
    headSha?: string | null | undefined;
    /**
     * The branch the pull request is opened against.
     *
     * Optional for the same reason as `headSha`: an adapter written before this
     * must still satisfy the interface, and `undefined`/`null` means the base is
     * UNKNOWN — which the completion gate reports as `unobserved`, and fails,
     * rather than treating an unread value as a match.
     */
    baseRefName?: string | null | undefined;
    /**
     * The PR's own state as the tracker names it (`OPEN`, `MERGED`, `CLOSED`
     * for GitHub). Optional for the same reason as `headSha`; `undefined`/`null`
     * means UNKNOWN, which a completion check reports as `unknown`, never as
     * merged (flow 364, AC4).
     */
    state?: string | null | undefined;
    /** The branch the pull request comes from; `undefined`/`null` means UNKNOWN (flow 571). */
    headRefName?: string | null | undefined;
    /** Why the pull request could not be read, when `exists` is false and the reader knows (flow 571). */
    error?: string | undefined;
    /** GitHub answered that there is no such pull request (or none this account may see), so `error` is an answer, not a failed read. The gates word the two differently. */
    missing?: boolean | undefined;
  }>;
  comment(ref: TrackerRef, body: string): Promise<boolean>;
}

// --- Gates (D6) ---

export type GateOutcome = {
  name:
    | "acceptance-criteria"
    | "pull-request"
    | "main-merge"
    | "tasks"
    | "health"
    | "security"
    | "review"
    | "base-branch"
    | "owner"
    | "folder-committed"
    | "confirmation";
  status: "pass" | "fail" | "skipped";
  detail: string;
  /** Current individual review refusals; absent when evaluation failed. */
  conditions?: import("./review-gate").ReviewGateCondition[] | undefined;
};

export type CompletionException = import("./completion-exceptions").CompletionExceptionSelection & {
  operatorWords: string;
  confirmedVia: "host-question" | "terminal" | "shell-card" | "desktop-card";
  hostQuestion?: import("../review/types").HostQuestion;
  at: string;
};

/**
 * One `flow complete` attempt, on the record (flow 291, AC4): the outcome of
 * every gate that attempt evaluated, whether the attempt passed overall, and
 * the AC checksum in force. Pushed onto `FlowState.completionAttempts` on
 * every invocation of `complete()`, pass or fail — never mutated once
 * written.
 */
export type FlowCompletionAttempt = {
  cleanCompletion?: boolean;
  exceptions?: CompletionException[];
  at: string;
  gates: GateOutcome[];
  passed: boolean;
  /** The acceptance-criteria checksum in force when this attempt ran. */
  acChecksum: string | null;
};

export type FlowServiceDeps = {
  tracker: TrackerAdapter | null;
  healthGate: (cwd: string) => Promise<{ status: string; reasons: string[] }>;
  // Optional security gate over the flow's touched artifacts. Return `null` to
  // omit the gate entirely (e.g. when the security module is disabled) so a
  // normal advisory `flow complete` is never blocked. When present, advisory
  // resolves to `pass` (informational) and enforced/ci may `fail`.
  securityGate?: (
    cwd: string,
  ) => Promise<{ status: "pass" | "fail" | "skipped"; detail: string } | null>;
  mainMergeGate?: (
    cwd: string,
    commit: string,
  ) => Promise<{ status: "pass" | "fail"; detail: string }>;
  /**
   * The external-comment collection (specification §3), when it is wired in.
   *
   * The review gate needs one fact from it — is any collected comment
   * unanswered — and this is the seam through which it asks. Left unwired, the
   * gate falls back to what the round record itself says (external findings, or
   * a coverage entry naming the collection) and, failing both, reports the
   * condition as UNOBSERVED and fails. It never reports "no comments" on the
   * strength of having nothing to ask.
   */
  externalCommentsGate?: import("./review-gate").ExternalCommentsGate | undefined;
  /**
   * TEST SEAM, never set in production. Called by `complete()` right after an
   * attempt is written to disk and before the flow moves on. Tests use it to
   * change the criteria file in exactly that window (flow 299, AC5).
   */
  afterAttemptRecorded?: ((cwd: string, dir: string) => Promise<void>) | undefined;
  /** Flow 571: the model per tier for `flow task plan`; without it no model is recorded. */
  taskModels?: TaskModelResolver | undefined;
  now: () => Date;
};

// --- Service inputs/results (spec section 14) ---

export type FlowInitInput = {
  cwd: string;
  title?: string | undefined;
  issue?: string | undefined;
  separateIssueFlow?: boolean;
  slug?: string | undefined;
  /** The branch this flow is told to land on. See `FlowState.baseBranch`. */
  baseBranch?: string | undefined;
  /** Flow 571: the raw `--delivery` value, validated by `flow init`. See `FlowState.delivery`. */
  delivery?: string | undefined;
  /** The human accountable for this flow. See `FlowState.owner`. Never inferred. */
  owner?: string | undefined;
  /**
   * Who wrote the outcome criterion, as the raw flag value: validated by
   * `flow init` (only `agent` or `human` pass; anything else is refused before
   * the flow is created). Omitted means `agent`. Never inferred. See `FlowState.outcomeAuthor`.
   */
  outcomeAuthor?: string | undefined;
  /**
   * Where the flow came from, as the raw flag values. `origin` is the kind
   * (`human-request`, `agent-finding`, `agent-proposal`); `originQuote` is the
   * human's request verbatim and `originSource` the channel, message id or
   * time. Evidence rule: see `resolveOrigin`. Never refuses: missing evidence or
   * an invalid kind leaves the origin `unknown` and sets `FlowInitResult.originNote`.
   */
  origin?: string | undefined;
  originQuote?: string | undefined;
  originSource?: string | undefined;
  /** Opt this flow into the confirmation gate (flow 299). See `FlowGates.confirmation`. */
  requireConfirmation?: boolean | undefined;
  /** Documents and tasks to write instead of the templates (`flow init --draft`). */
  content?: FlowPackageContent | undefined;
};

/** A new flow's documents, already filled. `context` goes under Agent Findings, after what `flow init` collects. */
export type FlowPackageContent = {
  description: string;
  context: string;
  plan: string;
  /** Full `- ACn: … [verify: …]` lines. */
  criteria: string[];
  /** Absent: the default checklist. */
  tasks?: readonly { id: string; title: string; kind: TaskKind; dependsOn?: string[]; origin?: "scaffold" }[] | undefined;
};
export type FlowInitResult = {
  flow: FlowState;
  dir: string;
  contextNotes: string[];
  existingCwd?: string;
  /** Why the requested origin was not recorded (missing evidence, invalid kind). Absent when it was recorded or none was asked for. */
  originNote?: string | undefined;
};

export type FlowTaskAddInput = {
  cwd: string;
  id: string;
  title: string;
  kind?: TaskKind | undefined;
  // v2: optional task dependencies (IDs of tasks this one depends on).
  dependsOn?: string[] | undefined;
  /** The command that proves the task is done. */
  check?: string | undefined;
};

/** Flow 565: what `flow close` read under the lock: what it will record, and the tasks it leaves as they are. */
export type FlowCloseSnapshot = {
  check: FlowCompletionCheck;
  head: string | null;
  /** Only when `--pr` was given. */
  pr?: FlowClosure["pr"];
  tasks: readonly FlowTask[];
};

/**
 * Flow 565: `flow close`. `kind`, `reason`, `pr` and `supersededBy` are the raw
 * flag values; the service validates them before it reads the flow.
 */
export type FlowCloseInput = {
  cwd: string;
  id: string;
  kind?: string | undefined;
  reason?: string | undefined;
  pr?: string | undefined;
  supersededBy?: string | undefined;
  /**
   * Called under the flow lock after every refusal. `snapshot` is the very check and HEAD the closure will record,
   * so a caller that showed the operator an earlier reading can compare without evaluating the gates again.
   */
  confirm: (question: string, snapshot: FlowCloseSnapshot) => ReturnType<OperatorConfirm>;
  /** Identity inputs for `closure.closedBy`. See `resolveSignerIdentity`. A stated `signedBy` is part of the question. */
  signedBy?: string | undefined;
  signedByEnv?: string | undefined;
  gitIdentity?: string | undefined;
};

/** Flow 565: `flow reopen`. */
export type FlowReopenInput = {
  cwd: string;
  id: string;
  reason?: string | undefined;
  /** Called under the flow lock with the closure that would be undone. */
  confirm: (question: string, closure: FlowClosure) => ReturnType<OperatorConfirm>;
  /** Identity inputs for who reopened, named in the history line. See `resolveSignerIdentity`. A stated `signedBy` is part of the question. */
  signedBy?: string | undefined;
  signedByEnv?: string | undefined;
  gitIdentity?: string | undefined;
};

export type FlowCompleteResult = {
  flow: FlowState;
  gates: GateOutcome[];
  passed: boolean;
  issueComment: string | null; // suggested/posted comment body
  commented: boolean;
};

/** Flow 364 (AC4): where the flow's PR stands; `unknown` whenever the tracker did not say. */
export type PrMergeState = "merged" | "open" | "closed" | "not-found" | "no-pr" | "unknown";

export type PrMergeReading = { state: PrMergeState; detail: string };

/**
 * Flow 364 (AC4): a read-only completion check. `gates` are exactly what
 * `complete` would record; `transition` says whether `complete` would even
 * start from this status. `passed` is both together. `merge` is reported
 * beside the gates, never folded into them: the pull-request gate asks for
 * green checks, not a merge.
 */
export type FlowCompletionCheck = {
  id: string;
  status: FlowStatus;
  /** The flow's `updatedAt` at the time of the check, so a caller can tell when a check went stale. */
  updatedAt: string;
  checkedAt: string;
  transition: { allowed: boolean; detail: string };
  merge: PrMergeReading;
  gates: GateOutcome[];
  passed: boolean;
  /** The flow opted into a confirmation token (`gates.confirmation`); one is minted only by `keryx flow confirm`. */
  confirmationRequired: boolean;
  exceptionContext: import("./completion-exceptions").CompletionExceptionContext;
};

export type FlowConfirmMintResult = {
  flow: FlowState;
  /** The plaintext token. Shown once; never written to disk. */
  token: string;
  tokenRef: string;
  mintedAt: string;
  expiresAt: string;
  acChecksum: string;
  confirmedCriteria: number;
  totalCriteria: number;
  /** The PR url, or the merged commit, being confirmed; null when neither is recorded. */
  target: string | null;
};

export type FlowCheckIssue = {
  flow: string;
  kind:
    | "structure"
    | "checksum"
    | "schema"
    | "state"
    | "duplicate-id"
    /** A `dependsOn` that can never be satisfied: unknown id, self-reference, or cycle. */
    | "dependency"
    /** A task recorded as `failed`/`blocked` with no attempt behind it. */
    | "attempts";
  message: string;
};
/**
 * Something `flow check` reports that does NOT fail it (flow 384). `untracked`:
 * the flow folder is not in `HEAD`. `branch-duplicate-id`: a remote branch other
 * than the default one holds a different flow under the same number.
 */
export type FlowCheckWarning = {
  flow: string;
  kind: "untracked" | "branch-duplicate-id";
  message: string;
};
export type FlowCheckResult = {
  ok: boolean;
  issues: FlowCheckIssue[];
  /** Additive: `ok` ignores these. */
  warnings: FlowCheckWarning[];
};

/** One recorded `flow renumber`, kept in .metaproject/flows/id-map.json. */
export type FlowIdMapEntry = {
  from: string;
  to: string;
  fromDir: string;
  toDir: string;
  at: string;
  reason: string;
};

/** The review records `flow renumber` re-pointed at the new id (src/review/flow-move.ts). */
export type FlowRenumberReviewRecords = {
  /** Files rewritten, at their post-move paths relative to cwd. */
  rewritten: string[];
  /** Records that could not be parsed and were left exactly as they were. */
  unreadable: string[];
};

export type FlowRenumberResult = {
  flow: FlowState;
  from: string;
  to: string;
  fromDir: string;
  toDir: string;
  reviewRecords: FlowRenumberReviewRecords;
};

/** What `outcomeAuthorSet` did: the reading it replaced and whether it wrote anything. */
export interface OutcomeAuthorSetResult {
  flow: FlowState;
  previous: OutcomeAuthorReading;
  changed: boolean;
}

/** What `originSet` did: the readings before and after, whether it wrote anything, and why not when it did not. */
export interface OriginSetResult {
  flow: FlowState;
  previous: OriginReading;
  next: OriginReading;
  changed: boolean;
  /** Why the origin was not changed because of missing evidence. Absent otherwise. */
  note?: string | undefined;
}

export interface FlowService {
  init(input: FlowInitInput): Promise<FlowInitResult>;
  list(input: { cwd: string }): Promise<FlowSummary[]>;
  get(input: { cwd: string; id: string }): Promise<FlowState>;
  freeze(input: { cwd: string; id: string }): Promise<FlowState>;
  start(input: { cwd: string; id: string }): Promise<FlowState>;
  taskAdd(input: FlowTaskAddInput): Promise<FlowState>;
  /**
   * Rewrite one task's `dependsOn`. The repair for the three unsatisfiable
   * shapes `flow check` reports; refuses a change that would introduce a new
   * dependency issue, and an empty list clears the field.
   */
  taskDepends(input: {
    cwd: string;
    id: string;
    taskId: string;
    dependsOn: string[];
    reason: string;
  }): Promise<FlowState>;
  taskDone(input: {
    cwd: string;
    id: string;
    taskId: string;
    disposition?: TaskDisposition | undefined;
    /** Why the task ended this way; the task gate requires it for "skipped". */
    reason?: string | undefined;
    // v2 additive (backward-compatible): when provided, the harness's mapped
    // evidence refs / run link are set on the task. Existing callers that omit
    // these are unaffected. Only Task Manager writes these to flow.json (D-02).
    evidenceRefs?: string[] | undefined;
    /** Acceptance-criterion ids this task addresses (v2 field, previously unwritable). */
    acRefs?: string[] | undefined;
    runLink?: TaskRunLink | undefined;
    /** The worker's result and the resolve-context output it was dispatched with; checked for implement/test tasks. */
    projectContext?: { resultFile?: string | undefined; resolvedFile?: string | undefined } | undefined;
  }): Promise<FlowState>;
  /**
   * Flow 571: record a task's branch and pull request in a `task-prs` flow, or
   * `clear` a lane recorded by mistake, with the reason. Refuses a pull request it cannot read.
   */
  taskLane(
    input: { cwd: string; id: string; taskId: string } & ({ branch: string; pr?: string | undefined } | { clear: string }),
  ): Promise<FlowState>;
  /**
   * Record one execution attempt against a task: increments `attempts.count`
   * and appends to the append-only `attempts.log`. The counter lives in
   * flow.json precisely so a loop bound survives a session restart — an
   * in-memory count is the bug this exists to fix.
   */
  taskAttempt(input: {
    cwd: string;
    id: string;
    taskId: string;
    outcome: AttemptCliOutcome;
    detail?: string | undefined;
  }): Promise<FlowState>;
  /**
   * Open an attempt for an unattended run, only if the run may take the task now
   * (`unattendedHold`); throws `TaskClaimRefused` otherwise and writes nothing.
   * The check and the write share one hold of the flow lock. `taskAttempt`, which
   * a person or an orchestrator runs, stays unconditional.
   */
  taskClaim(input: {
    cwd: string;
    id: string;
    taskId: string;
    /** The most attempts the task may have in all, this one included. */
    maxAttempts: number;
    detail?: string | undefined;
  }): Promise<FlowState>;
  /**
   * Which task to work on next: the first that is not done and whose declared
   * `dependsOn` are all done (flow 209, AC6).
   *
   * This is the reader `dependsOn` did not have. The field was written by
   * `flow task add --depends`, migrated, typed, and consumed by nothing, while
   * `flow-orchestrator` documented "resume at the first task not done,
   * respecting `dependsOn` order" as if something enforced it.
   *
   * The decision also carries the RESUME state of the task it hands back, and
   * of every other not-done task whose last attempt reported no end (flow 237).
   * "Which task" alone was not an answer for an agent picking work up after a
   * restart or from another agent: it read identically for a task nobody had
   * touched and one an earlier attempt had opened and never closed, so redoing
   * half-landed work and skipping work that never happened looked the same from
   * here. See `TaskResumeState` in `./machine`.
   */
  next(input: { cwd: string; id: string }): Promise<NextTaskDecision>;
  acConfirm(input: {
    cwd: string;
    id: string;
    criterion: string;
    note?: string | undefined;
    /** Signer identity inputs for the append-only signature (AC3, AC4). See `resolveSignerIdentity`. */
    signedBy?: string | undefined;
    signedByEnv?: string | undefined;
    gitIdentity?: string | undefined;
  }): Promise<FlowState>;
  acUpdate(input: {
    cwd: string;
    id: string;
    reason: string;
    /** Both present or both absent (flow 293, AC1/AC2/AC3): rewrites/appends that one criterion's text before re-freezing. */
    criterion?: string | undefined;
    text?: string | undefined;
  }): Promise<FlowState>;
  acReseal(input: { cwd: string; id: string; reason: string }): Promise<FlowState>;
  /**
   * Acceptance layer W0: parse the verification kinds out of a flow's CURRENT
   * `acceptance-criteria.md`. Read-only — no lock, no history, no write — and
   * it reports; it never refuses anything. A malformed marker comes back in
   * `errors` (that criterion reads `unclassified` in `report`).
   */
  acKinds(input: { cwd: string; id: string }): Promise<{ report: AcKindReport; errors: readonly AcKindError[] }>;
  implemented(input: { cwd: string; id: string; prUrl: string; fixOf?: string | undefined }): Promise<FlowState>;
  baseSet(input: { cwd: string; id: string; base: string; reason: string }): Promise<FlowState>;
  /** Flow 571: change the delivery mode. Refused once a task has an attempt or a lane, or a code task is done. */
  deliverySet(input: { cwd: string; id: string; delivery: string; reason: string }): Promise<FlowState>;
  /** Flow 571: record or repair the flow branch of a `task-prs` flow. */
  branchSet(input: { cwd: string; id: string; branch: string; reason: string }): Promise<FlowState>;
  /** Flow 571: record a task's files and give it a tier. */
  /** Set the command that proves a task is done; `null` clears it. */
  taskCheck(input: { cwd: string; id: string; taskId: string; command: string | null }): Promise<FlowState>;
  taskPlan(input: { cwd: string; id: string; taskId: string } & TaskPlanRequest): Promise<FlowState>;
  /**
   * Set or change a flow's owner (AC1, AC2). Always requires a non-empty
   * `reason`, even for the FIRST assignment: every change — including from
   * "not set" — is recorded as a `history` event carrying the previous value,
   * the new value, the reason and the time, so no earlier owner is ever lost
   * to a silent overwrite.
   */
  ownerSet(input: { cwd: string; id: string; owner: string; reason: string }): Promise<FlowState>;
  /**
   * Change who wrote a flow's outcome criterion. Requires a non-empty
   * single-line `reason` and a value of exactly `agent` or `human`. Writes the
   * field and ONE `journal.md` line (old value or `unknown`, new value, reason)
   * together; setting the value the flow already has writes nothing. Gates
   * nothing, so it also works on a flow that is already closed.
   */
  outcomeAuthorSet(input: { cwd: string; id: string; author: string; reason: string }): Promise<OutcomeAuthorSetResult>;
  originSet(input: {
    cwd: string;
    id: string;
    kind: string;
    reason: string;
    quote?: string | undefined;
    source?: string | undefined;
  }): Promise<OriginSetResult>;
  complete(input: {
    acceptGates?: string[] | undefined;
    reason?: string | undefined;
    confirmExceptions?: ((selected: readonly import("./completion-exceptions").CompletionExceptionSelection[], context: import("./completion-exceptions").CompletionExceptionContext) => Promise<Pick<CompletionException, "operatorWords" | "confirmedVia" | "hostQuestion"> | undefined>) | undefined;
    cwd: string;
    id: string;
    comment?: boolean | undefined;
    mergedCommit?: string | undefined;
    /** Signer identity inputs for the completion signature (AC3, AC4). See `resolveSignerIdentity`. */
    signedBy?: string | undefined;
    signedByEnv?: string | undefined;
    gitIdentity?: string | undefined;
    /** A token minted by `keryx flow confirm` (flow 299). Only checked when `gates.confirmation` is set. */
    confirmToken?: string | undefined;
  }): Promise<FlowCompleteResult>;
  /**
   * Evaluate every gate `complete` would, through the same function, and write
   * nothing (flow 364, AC4): no status transition, no `completionAttempts`
   * entry, no signature, no lock, no spent token.
   */
  checkComplete(input: {
    cwd: string;
    id: string;
    mergedCommit?: string | undefined;
    confirmToken?: string | undefined;
  }): Promise<FlowCompletionCheck>;
  /**
   * Mint a completion confirmation token (flow 299, AC1). The service checks the
   * flow's state; the CLI verb adds the terminal and typed-challenge
   * requirements, which the service cannot observe. Returns the plaintext
   * token once; only its hash is stored.
   */
  confirmMint(input: {
    cwd: string;
    id: string;
    merged?: boolean | undefined;
    /** Flow 456: set by the shell's yes/no card; recorded in the token store. Absent for the terminal verb. */
    confirmation?: { confirmedVia: string; quote: string; pressedBy?: number | undefined; pressedAt?: string | undefined } | undefined;
    /**
     * Flow 456: the criteria checksum and completion target the operator was SHOWN on the card. Checked
     * under the flow lock; if either changed since, nothing is minted.
     */
    expect?: { acChecksum: string; target: string } | undefined;
  }): Promise<FlowConfirmMintResult>;
  /**
   * Move a flow stuck in `completing` back to `in-progress` (flow 299, AC6),
   * recording why. Refuses from any other status, and while another process
   * holds the flow lock (a `complete` still running).
   */
  recover(input: { cwd: string; id: string; reason: string }): Promise<FlowState>;
  block(input: { cwd: string; id: string; reason: string }): Promise<FlowState>;
  /**
   * Close a flow without completing it (flow 565). Refuses, writing nothing, on
   * bad arguments, a `done` or `closed` flow, a flow that passes its gates, or
   * no operator yes. Sets `status` directly, never through the state machine.
   */
  close(input: FlowCloseInput): Promise<FlowState>;
  /** Undo a `close` (flow 565): the closure moves to `closureHistory` and the original status comes back. */
  reopen(input: FlowReopenInput): Promise<FlowState>;
  unblock(input: { cwd: string; id: string }): Promise<FlowState>;
  check(input: { cwd: string }): Promise<FlowCheckResult>;
  /**
   * Change a flow's number. The only sanctioned way to do it: `flow.json` is
   * CLI-owned and the move must be recorded so old references stay traceable.
   */
  renumber(input: {
    cwd: string;
    ref: string;
    to: string;
    reason: string;
  }): Promise<FlowRenumberResult>;
}
