import { completionExceptionQuestion, formatCompletionException, selectCompletionExceptions } from "./completion-exceptions";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_LOCK_STALE_MS, isLockHeld, pathExists, writeFileAtomic, withFileLock } from "../lib/fs";
import { validateAgainstSchemaObject } from "../contracts/validator";
import {
  assertTransition,
  canTransition,
  dependencyIssues,
  evaluateTaskGate,
  isUntouchedScaffold,
  nextTask,
  taskAttemptCount,
  taskResumeState,
  storedAttempts,
} from "./machine";
import { reviewGate } from "./review-gate";
import {
  branchConflict,
  caseNote,
  branchNames,
  checkFlowBranch,
  landsCode,
  parseDelivery,
  readDelivery,
  resolveStartBranch,
  startedTask,
} from "./delivery";
import { readyTasks } from "./ready";
import { assertLaneLanded, hasLaneToLand, laneToClear, readLanePr, readLaneToClose, resolveLane } from "./lane";
import { applyTaskPlan, checkTierFlags, prepareTaskPlan } from "./task-plan";
import { DEFAULT_OUTCOME_AUTHOR, parseOutcomeAuthor, readOutcomeAuthor, type OutcomeAuthorReading } from "./outcome-author";
import { isOriginKind, originSummary, readOrigin, resolveOrigin, type FlowOrigin, type OriginReading } from "./origin";
// The outcome-author vocabulary, re-exported so the CLI, the product module and the
// TUI read it through this facade (import policy, rule 2).
export {
  DEFAULT_OUTCOME_AUTHOR,
  OUTCOME_AUTHORS,
  OUTCOME_AUTHOR_READINGS,
  parseOutcomeAuthor,
  readOutcomeAuthor,
  type OutcomeAuthor,
  type OutcomeAuthorReading,
} from "./outcome-author";
// The origin vocabulary, re-exported for the same reason.
export {
  ORIGIN_KINDS,
  ORIGIN_READINGS,
  effectiveOutcomeAuthor,
  isOriginKind,
  originDetailLines,
  originSummary,
  readOrigin,
  readOriginKind,
  resolveOrigin,
  type FlowOrigin,
  type OriginKind,
  type OriginReading,
} from "./origin";
import { describeIdentity, ownerIdentity, resolveSignerIdentity } from "./identity";
import { moveFlowDirWithReviewRecords } from "../review/flow-move";
import { acFileUnchangedSinceHead, acRelativePathFor } from "./ac-reseal";
import { flowStateSchema } from "./schema";
import { AGENT_FINDINGS_PLACEHOLDER, collectContext } from "./context";
import { findIssueFlows, issueSourceUrl } from "./issue-source";
export { findIssueFlows, issueSourceUrl } from "./issue-source";
export { FLOW_DELIVERY_MODES, readDelivery } from "./delivery";
export { hasLaneToLand } from "./lane";
export { readyDecision, type HeldTask } from "./ready";
import { DEFAULT_TASKS } from "./default-tasks";
import {
  checkConfirmationToken,
  completionTarget,
  consumeConfirmationToken,
  describeConfirmationFailure,
  mintConfirmationToken,
  readRequireConfirmationDefault,
  type StoredConfirmationToken,
} from "./confirm-token";
// Re-exported so a client (the CLI) reads the caveat through this facade,
// not from the zone's internals (import policy, rule 2).
export {
  completionExceptionQuestion,
  type CompletionExceptionContext,
  formatCompletionException,
  selectCompletionExceptions,
  type CompletionExceptionSelection,
} from "./completion-exceptions";
export type { FlowService, FlowTask } from "./types";
export { CONFIRMATION_CAVEAT, completionTarget } from "./confirm-token";
// Flow 456: the shell's operator card tools reach the GitHub adapter through this facade, not the zone's internals.
export { githubAdapter, githubPostReview, githubPrFiles } from "./tracker/github";
// Flow 328: re-exported so `keryx flow check-ac`'s adapter
// (`src/commands/flow-check-ac.ts`), the AC5/AC6 callers
// (`src/commands/flow.ts`/`src/commands/review.ts`) and the AC7 TUI reader
// (`src/tui/inspector-sources.ts`) reach `acPath`/`assertAcIntact`/`readFlow`/
// `resolveFlowDir` and every `check-ac.ts` export through THIS facade, not
// the zone's internals (import policy, rule 2 — `client-imports-core-internal`
// only excuses a `service.ts` target).
export { acPath, assertAcIntact, readFlow, resolveFlowDir } from "./store";
// Flow 403: the intake ports append the take card's journal line and locate the flows root.
export { appendJournal, flowsRoot, listFlowDirs } from "./store";
// `/goal --flow` reads where a task was left.
export { attemptLog, taskResumeState } from "./machine";
// Flow 565: the local-package-storage probe and the close/reopen vocabulary, reached by the CLI
// and the operator card through this facade (import policy, rule 2).
export { readPackageStorage } from "./package-storage";
export { readMaxTaskWorkers } from "./task-workers";
export {
  closeContext,
  closeDetails,
  closeQuestion,
  closeRefusal,
  parseCloseArguments,
  parseReopenReason,
  readClosurePr,
  reopenRefusal,
  workingTreeHead,
  type CloseArguments,
} from "./closure";
export { closedFlowNextText, isTerminalFlowStatus, taskAttemptCount } from "./machine";
// The closed-flow "uncommitted state" note, reached through this facade by the CLI.
export { uncommittedFlowStateNote, uncommittedFlowStateNotes } from "./uncommitted-state";
// Acceptance layer W0: the verification-kind vocabulary, re-exported so the CLI,
// governance and the TUI reach it through this facade (import policy, rule 2).
export {
  AC_KINDS,
  buildAcKindReport,
  describeAcKind,
  parseAcKinds,
  readAcKindRecords,
  renderAcKindDistribution,
  renderAcSensitivityLine,
  reportFromRecords,
  stripVerifyMarker,
  type AcKind,
  type AcKindError,
  type AcKindRecord,
  type AcKindReport,
  type AcSensitivity,
} from "./ac-kinds";
import { buildAcKindReport, type AcKindRecord } from "./ac-kinds";
// Flow 344: re-exported so a client reads the review-gate config path
// through THIS facade rather than `./review-gate`'s internals (import
// policy, rule 2) — `src/commands/review-jev-profile.ts` is the first
// client-zone reader that needed it; every core-zone `review/jev-*-config.ts`
// reader still imports `./review-gate` directly (core-to-core is allowed).
export { REVIEW_GATE_CONFIG_PATH } from "./review-gate";
// Product module: the description reading helpers, reached through this facade.
export {
  OUTCOME_HINT,
  fencedLines,
  flowDeliveryStatementFrom,
  flowStatementFrom,
  intentNoteForNewFlow,
  outcomeBulletsFrom,
  proseOutsideFences,
  sectionOf,
  statementFrom,
} from "./description-intent";
export {
  AC_CHECK_TOKEN_BUDGET,
  acCheckCacheKey,
  acCheckCachePath,
  batchAcCheckItems,
  classifyAcCriterionNotCheckable,
  classifyNotCheckable,
  computeAcFacts,
  evaluatedVerdict,
  // flow 335: re-exported so `src/review/jev-contract.ts` (a DIFFERENT core
  // owner, `review`) reuses the exact same artefact-token extractor a
  // criterion's text already uses, for a PR-description claim's own text —
  // same shape, no logic duplicated. Core-to-core through this facade, not
  // `./check-ac` directly, same discipline every other re-export here follows.
  extractCriterionTokens,
  factsOnlyVerdict,
  hashDiff,
  isFrozen,
  notCheckableVerdict,
  parseAcceptanceCriteria,
  readAcCheckCache,
  readAcCheckEnabled,
  renderAcCheckAdvisoryNotice,
  renderAcCheckReport,
  selectMatchedHunks,
  statusLabel,
  summarizeVerdicts,
  writeAcCheckCache,
  type AcCheckCacheRecord,
  type AcCheckItem,
  type AcCheckStatus,
  type AcCheckVerdict,
} from "./check-ac";
import {
  acChecksum,
  acPath,
  appendJournal,
  assertAcIntact,
  duplicateFlowIds,
  flowIdOf,
  flowLockPathFor,
  flowsRoot,
  groupFlowDirsById,
  listFlowDirs,
  nextFlowId,
  readAcCriteria,
  readFlow,
  resolveFlowDir,
  slugify,
  writeAcCriterion,
  writeFlow,
} from "./store";
import {
  recordAllocation,
  reservedIds,
  resolveAllocationScope,
} from "./allocation";
import { flowFoldersInHead } from "./folder-committed";
import { isFlowFolderIgnored, readPackageStorage } from "./package-storage";
import { flowNumberOfDir, knownRemoteFlowDirs, remoteFlowNumbers, safeDirName, type RemoteFlowDir } from "./remote-flows";
import {
  renderAcceptanceCriteria,
  renderDescription,
  renderJournal,
  renderPlan,
  renderTasksDoc,
} from "./templates";
import type { NextTaskDecision } from "./machine";
import {
  closeQuestion,
  closeRefusal,
  closedFlowRefusal,
  confirmedHostQuestion,
  failingGatesText,
  parseCloseArguments,
  parseReopenReason,
  parseSignedBy,
  readClosurePr,
  reopenDetail,
  reopenQuestion,
  reopenRefusal,
  reopenStatus,
  workingTreeHead,
} from "./closure";
import { checkTaskProjectContext } from "./task-project-context";
import type {
  FlowCheckResult,
  FlowCloseInput,
  FlowClosure,
  FlowReopenInput,
  FlowCompleteResult,
  FlowCompletionCheck,
  PrMergeReading,
  FlowConfirmMintResult,
  FlowIdMapEntry,
  FlowInitInput,
  FlowInitResult,
  FlowRenumberResult,
  FlowService,
  FlowServiceDeps,
  FlowState,
  FlowStatus,
  FlowTask,
  FlowSummary,
  GateOutcome,
  AttemptOutcome,
  OutcomeAuthorSetResult,
  OriginSetResult,
} from "./types";

/**
 * The `acKinds` record map derived from a flow's current criteria file.
 * Pure derivation: a criterion whose marker is malformed reads `unclassified`
 * (the error itself is what `flow ac kinds` reports). Never throws on content.
 */
async function deriveAcKinds(cwd: string, dir: string, flowId: string): Promise<Record<string, AcKindRecord>> {
  const { report } = buildAcKindReport(flowId, await readFile(acPath(cwd, dir), "utf8"));
  return { ...report.criteria };
}

/** What the pull-request gate saw of the flow's PR (flow 364, AC4). */
type PrObservation =
  | { kind: "no-pr" }
  | { kind: "merged-commit" }
  | { kind: "tracker-unavailable" }
  | { kind: "unevaluable" }
  | { kind: "observed"; exists: boolean; state: string | null; unread?: string | undefined };

type CompletionGateEvaluation = {
  gates: GateOutcome[];
  confirmationToken: StoredConfirmationToken | undefined;
  evaluatedHeadCommit: string | undefined;
  pr: PrObservation;
};

/**
 * The merge state a completion check reports (flow 364, AC4). `merged`
 * requires the tracker to have said so, or a direct-merge commit the
 * `main-merge` gate passed; anything the tracker did not say is `unknown`.
 */
function prMergeState(pr: PrObservation, gates: readonly GateOutcome[]): PrMergeReading {
  switch (pr.kind) {
    case "no-pr":
      return { state: "no-pr", detail: "no PR recorded on the flow" };
    case "merged-commit": {
      const merge = gates.find((gate) => gate.name === "main-merge");
      return merge?.status === "pass"
        ? { state: "merged", detail: `direct merge: ${merge.detail}` }
        : { state: "unknown", detail: `direct merge not verified: ${merge?.detail ?? "main-merge gate missing"}` };
    }
    case "tracker-unavailable":
      return { state: "unknown", detail: "tracker unavailable (is `gh` installed and authenticated?)" };
    case "unevaluable":
      return { state: "unknown", detail: "the tracker call failed" };
    case "observed": {
      if (pr.unread) return { state: "unknown", detail: `the PR could not be read: ${pr.unread}` };
      if (!pr.exists) return { state: "not-found", detail: "the tracker found no such PR" };
      const state = pr.state?.toUpperCase();
      if (state === "MERGED") return { state: "merged", detail: "PR merged" };
      if (state === "OPEN") return { state: "open", detail: "PR open, not merged" };
      if (state === "CLOSED") return { state: "closed", detail: "PR closed without merging" };
      return { state: "unknown", detail: pr.state === null ? "the tracker did not report a PR state" : `unrecognised PR state: ${pr.state}` };
    }
  }
}

/** The acceptance-criteria gate's failing detail starts with this, then the ids joined by ", ". */
const UNCONFIRMED_PREFIX = "unconfirmed: ";
/** The pull-request gate's detail when the flow recorded no PR. */
const NO_PR_DETAIL = "no PR recorded";
/** Start of the folder-committed gate's failure detail; `completionFixHint` reads the folder name back through it. */
const FOLDER_UNCOMMITTED_PREFIX = "flow folder ";
/** Flow 565: the folder-committed gate's detail for a package that is local by project setting. */
const FOLDER_LOCAL_DETAIL = "flow packages are local in this project (tasks.config.json flow.package_storage: local)";
/** Flow 565: what follows the folder name in the detail of an ignored flow folder in `committed` mode. */
const FOLDER_IGNORED_MARKER = " is ignored by git";

/**
 * Whether `complete` can start from this status (flow 364, review A-001): the
 * state machine's own `→ completing` edge, or the direct-merge path from
 * `in-progress`. `complete()` acts on it and `checkComplete()` reports it, so
 * the two cannot disagree.
 */
function completionAdmitted(status: FlowStatus, merged: boolean): boolean {
  return canTransition(status, "completing") || (merged && status === "in-progress");
}

/**
 * The command that would fix a failing completion gate, where one is known
 * (flow 364, AC5); `undefined` for a passing or skipped gate and for a gate
 * whose remedy is not one command. Shared by `flow check-complete` and the
 * governance modal so both name the same fix.
 */
export function completionFixHint(gate: GateOutcome, flowId: string): string | undefined {
  if (gate.status !== "fail") return undefined;
  switch (gate.name) {
    case "acceptance-criteria": {
      // Read back through the same prefix the gate writes (review A-002), so a
      // reworded detail cannot silently drop the hint.
      const unconfirmed = gate.detail.startsWith(UNCONFIRMED_PREFIX) ? gate.detail.slice(UNCONFIRMED_PREFIX.length).split(", ") : [];
      const first = unconfirmed[0];
      if (first === undefined) return undefined;
      const more = unconfirmed.length > 1 ? ` (then ${unconfirmed.slice(1).join(", ")})` : "";
      return `keryx flow ac confirm ${flowId} ${first} --note "<evidence>"${more}`;
    }
    case "pull-request":
      return gate.detail === NO_PR_DETAIL ? `keryx flow implemented ${flowId} --pr <url>` : undefined;
    case "tasks":
      return `keryx flow next ${flowId}`;
    case "owner":
      return `keryx flow owner set ${flowId} --owner "<name>" --reason "<why>"`;
    case "health":
      return "keryx health run";
    case "confirmation":
      return `keryx flow confirm ${flowId} (in a terminal)`;
    case "folder-committed": {
      // Flow 565: an ignored folder cannot be committed, so `git add` is no fix.
      if (gate.detail.includes(FOLDER_IGNORED_MARKER)) {
        return (
          'set { "flow": { "package_storage": "local" } } in .metaproject/tasks.config.json, ' +
          `or close the flow: keryx flow close ${flowId} --kind <landed|abandoned|superseded> --reason "<why>"`
        );
      }
      // The gate's own detail names the folder; a gate that could not be
      // evaluated says something else and has no one-command fix.
      const dir = gate.detail.startsWith(FOLDER_UNCOMMITTED_PREFIX)
        ? gate.detail.slice(FOLDER_UNCOMMITTED_PREFIX.length).split(" ")[0]
        : undefined;
      return dir ? `git add .metaproject/flows/${dir} && git commit` : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Append one entry to a task's attempt log and keep the stored counter in step.
 *
 * One writer, two callers: `taskAttempt` (the explicit verb) and `taskDone`
 * (which records the attempt a `failed`/`blocked` close implies). Sharing it is
 * what makes "the count is the number of entries in the log" true by
 * construction rather than by two implementations agreeing.
 *
 * `attempts` is optional on v1-shaped tasks that were never migrated in this
 * process; default rather than throw, so recording an attempt is always
 * possible. Append-only: a prior entry is never rewritten (TM-01 §5.1).
 */
function recordAttempt(
  task: FlowTask,
  outcome: AttemptOutcome,
  at: string,
  detail?: string | undefined,
): void {
  // Anything but an object holds no record, and a write onto a list would not be stored.
  const stored: unknown = task.attempts;
  const attempts = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? task.attempts! : { count: 0, log: [] };
  // A damaged counter or log is put right by the write: appending to it must not concatenate or throw.
  attempts.count = storedAttempts(task).count + 1;
  if (!Array.isArray(attempts.log)) attempts.log = [];
  attempts.log.push({ at, outcome, ...(detail?.trim() ? { detail: detail.trim() } : {}) });
  task.attempts = attempts;
}

/** Why an unattended run may not take a task now. The codes are the dispatcher's refusal codes. */
export type UnattendedHold = {
  code:
    | "flow-not-in-progress"
    | "nothing-ready"
    | "blocked"
    | "open-attempt"
    | "task-has-lane"
    | "task-needs-lane"
    | "files-held"
    | "attempt-cap";
  why: string;
};

/** An unattended run only works a started flow: not one that is blocked, implemented or not started yet. */
export function flowNotInProgress(flow: Pick<FlowState, "id" | "status">): UnattendedHold | undefined {
  return flow.status === "in-progress"
    ? undefined
    : {
        code: "flow-not-in-progress",
        why: `flow ${flow.id} is "${flow.status}", not "in-progress" — an unattended run only works a started flow.`,
      };
}

/**
 * Whether an unattended run may take `task` as the flow is now, at most
 * `maxAttempts` attempts in all. The dispatcher asks when it picks the task, and
 * `taskClaim` asks again under the flow lock: the whole question, because anything
 * may have changed while the run was being prepared.
 *
 * In a `task-prs` flow a run can neither open nor merge a lane, so it takes no
 * task that lands code, and other tasks only when `flow next --ready` lists them.
 */
export function unattendedHold(flow: FlowState, task: FlowTask, maxAttempts: number): UnattendedHold | undefined {
  const notStarted = flowNotInProgress(flow);
  if (notStarted !== undefined) return notStarted;
  return taskHold(flow, task) ?? deliveryHold(flow, task) ?? attemptCapHold(task, maxAttempts);
}

/** The task itself: done, waiting for another task, or being worked. */
function taskHold(flow: FlowState, task: FlowTask): UnattendedHold | undefined {
  const resume = taskResumeState(task);
  if (resume.kind === "done") return { code: "nothing-ready", why: `task ${task.id} is already done.` };
  if (resume.kind === "unresolved") {
    return {
      code: "open-attempt",
      why:
        `task ${task.id} carries an open attempt (${resume.reason}) — someone may be working it, or its work half-landed. ` +
        "Resolve it (`keryx flow task attempt … --outcome failed|blocked` or `task done`) before an unattended run touches it.",
    };
  }
  const waitingOn = (task.dependsOn ?? []).filter((id) => flow.tasks.find((other) => other.id === id)?.status !== "done");
  if (waitingOn.length === 0) return undefined;
  return { code: "blocked", why: `task ${task.id} waits on ${waitingOn.join(", ")}.` };
}

/** One attempt is one run, however many lines its log holds. */
function attemptCapHold(task: FlowTask, maxAttempts: number): UnattendedHold | undefined {
  const attempts = taskAttemptCount(task);
  if (attempts < maxAttempts) return undefined;
  return {
    code: "attempt-cap",
    why:
      `task ${task.id} already has ${attempts} attempt(s), at the cap of ${maxAttempts} (dispatch.maxAttempts) — ` +
      "not dispatching it again unattended.",
  };
}

/** How the flow delivers: a lane, or files that work in flight holds. */
function deliveryHold(flow: FlowState, task: FlowTask): UnattendedHold | undefined {
  if (hasLaneToLand(flow, task)) {
    return {
      code: "task-has-lane",
      why:
        `task ${task.id} has a lane (${task.lane?.pr ?? task.lane?.branch}) and closes once that pull request is merged into the flow branch — ` +
        `an unattended run cannot merge it. Finish the lane, then \`keryx flow task done ${flow.id} ${task.id}\`.`,
    };
  }
  if (readDelivery(flow) !== "task-prs") return undefined;
  if (landsCode(task)) {
    return {
      code: "task-needs-lane",
      why:
        `task ${task.id} (${task.kind}) lands code, and flow ${flow.id} delivers as task-prs: such a task lands through a lane of its own, ` +
        "which an unattended run can neither open nor merge. Run it with flow-orchestrator in a session.",
    };
  }
  const held = readyTasks(flow.tasks).held.find((entry) => entry.task.id === task.id);
  if (held === undefined) return undefined;
  return {
    code: "files-held",
    why:
      `task ${task.id} cannot start beside the work in flight (${held.reason}${held.with.length > 0 ? `: ${held.with.join(", ")}` : ""}). ` +
      `\`keryx flow next ${flow.id} --ready\` shows what holds it.`,
  };
}

/** A claim that lost: somebody took or changed the task first. Nothing was written. */
export class TaskClaimRefused extends Error {
  constructor(readonly hold: UnattendedHold) {
    super(hold.why);
    this.name = "TaskClaimRefused";
  }
}

/**
 * Shared by `init`'s `--owner` and `ownerSet`'s `--owner`, so a blank value is
 * refused identically in both places — the same wording, not two guards that
 * could quietly drift apart. Before this, `flow init --owner "   "` silently
 * fell through to "no owner set" (an absent-key state indistinguishable from
 * never naming one) while `flow owner set --owner "   "` rejected the same
 * input outright; the same blank name deserved the same answer from both.
 */
const BLANK_OWNER_MESSAGE = '--owner requires a non-blank name, e.g. --owner "Alex Smith"';

const AC_CRITERION_NAME_PATTERN = /^AC\d+$/i;
const AC_TEXT_SELF_PREFIX_PATTERN = /^-?\s*AC\d+\s*:/i;

/**
 * Validate `--criterion` (flow 293, AC4): it must name `AC` followed by a
 * number, so a typo becomes a refusal naming the rule rather than a criterion
 * silently created (or matched) under the wrong id.
 *
 * Exported (flow 294, review of PR #658 finding 2) so the CLI layer can
 * normalize a criterion for DISPLAY the exact same way — trim, then
 * uppercase — instead of a second, narrower `.toUpperCase()`-only rule that
 * left a padded `--criterion " AC1 "` printed with the stray whitespace
 * still in it.
 */
export function validateCriterionName(raw: string): string {
  const trimmed = raw.trim();
  if (!AC_CRITERION_NAME_PATTERN.test(trimmed)) {
    throw new Error(`--criterion must name "AC" followed by a number, e.g. AC7 (got "${raw}").`);
  }
  return trimmed.toUpperCase();
}

/**
 * Validate `--text` (flow 293, AC4). Each rule is checked, and named,
 * separately: an empty criterion, a criterion that silently swallows every
 * line after the first, and a criterion that repeats the `- ACn:` prefix
 * `writeAcCriterion` already adds (producing `- AC1: - AC1: ...`) are three
 * different mistakes, not one.
 */
function validateCriterionText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("--text must not be empty.");
  }
  if (raw.includes("\n") || raw.includes("\r")) {
    throw new Error("--text must fit on one line (no line breaks) — acceptance-criteria.md uses one line per ACn.");
  }
  if (AC_TEXT_SELF_PREFIX_PATTERN.test(trimmed)) {
    throw new Error(
      '--text must not carry its own "- ACn:" prefix — `flow ac update --criterion` adds that prefix itself.',
    );
  }
  return trimmed;
}

/** A check is one command line: a second line would hide from whoever reads the plan. */
function taskCheckCommand(raw: string): string {
  const command = raw.trim();
  if (command.length === 0) throw new Error("a task's check must be a command, e.g. \"bun test src/export.test.ts\"");
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
  if (/[\u0000-\u001f\u007f]/.test(command)) throw new Error("a task's check must be one line without control characters");
  return command;
}

/**
 * Validate `--reason` on `ac update`/`ac reseal` (flow 293 T9, review finding
 * #3): `save()` writes `detail` — which embeds `reason` verbatim — as ONE
 * `journal.md` bullet (`appendJournal`, `- <at> - <event>: <detail>\n`). A
 * `reason` carrying its own `\n` therefore breaks that line into a second,
 * unprefixed line, corrupting the journal for every reader after it. Refused
 * rather than silently flattened, matching the rule `--text` already applies
 * (`validateCriterionText` above) rather than inventing a second one.
 */
function validateSingleLineReason(reason: string): void {
  if (reason.includes("\n") || reason.includes("\r")) {
    throw new Error(
      "--reason must fit on one line (no line breaks) — it is written as a single `journal.md` bullet.",
    );
  }
}

export function createFlowService(deps: FlowServiceDeps): FlowService {
  const now = () => deps.now().toISOString();

  async function load(cwd: string, id: string): Promise<{ dir: string; flow: FlowState }> {
    const dir = await resolveFlowDir(cwd, id);
    const flow = await readFlow(cwd, dir);
    return { dir, flow };
  }

  async function save(
    cwd: string,
    dir: string,
    flow: FlowState,
    event: string,
    detail?: string,
  ): Promise<FlowState> {
    flow.updatedAt = now();
    flow.history.push({ at: flow.updatedAt, event, ...(detail ? { detail } : {}) });
    await writeFlow(cwd, dir, flow);
    await appendJournal(cwd, dir, flow.updatedAt, detail ? `${event}: ${detail}` : event);
    return flow;
  }

  function flowLockPath(cwd: string, dir: string): string {
    return flowLockPathFor(cwd, dir);
  }

  /**
   * Leave `completing` for `in-progress` WITHOUT re-checking the criteria
   * (flow 299, AC5/AC6). Used only where the caller has just recorded why
   * the completion did not finish, a changed criteria file included.
   * `transition()` re-checks and throws on exactly that case, which is how
   * flows used to be left in `completing`. Every forward transition out of
   * `in-progress` still checks the criteria.
   */
  async function returnToInProgress(
    cwd: string,
    dir: string,
    flow: FlowState,
    event: string,
    detail: string,
  ): Promise<FlowState> {
    assertTransition(flow.status, "in-progress");
    flow.status = "in-progress";
    return save(cwd, dir, flow, event, detail);
  }

  /**
   * Every completion gate, in the order `complete()` records them (flow 364,
   * AC4). `complete()` and `checkComplete()` both call this, so a check can
   * never drift from what a completion would decide. Writes nothing: every
   * gate only reads (`flow.json`, the criteria file, review records, the
   * latest health and security reports, the tracker), and the confirmation
   * token is only checked here — `complete()` spends it on its passing path.
   */
  async function evaluateCompletionGates(
    cwd: string,
    dir: string,
    flow: FlowState,
    mergedCommit: string | undefined,
    confirmToken: string | undefined,
  ): Promise<CompletionGateEvaluation> {
    const gates: GateOutcome[] = [];

    // Gate 1: acceptance criteria (checksum + confirmations).
    try {
      await assertAcIntact(cwd, dir, flow);
      const criteria = await readAcCriteria(cwd, dir);
      const missing = criteria.filter((criterion) => !flow.acConfirmed[criterion]);
      gates.push(
        missing.length === 0 && criteria.length > 0
          ? { name: "acceptance-criteria", status: "pass", detail: `${criteria.length} confirmed` }
          : {
              name: "acceptance-criteria",
              status: "fail",
              detail: criteria.length === 0 ? "no criteria found" : `${UNCONFIRMED_PREFIX}${missing.join(", ")}`,
            },
      );
    } catch {
      // T45 already made this arm block (`status: "fail"`); T47 closes the
      // remaining leak-safety gap by routing it through the same
      // caught-value-free helper the health/security arms use below,
      // instead of interpolating the caught error's message verbatim
      // (which can carry a filesystem path or file content).
      gates.push(unevaluableGate("acceptance-criteria"));
    }

    // Confirmation token (flow 299, AC2). Opt-in per flow, like `owner`.
    // EVALUATED here, when the attempt starts, so a slow health gate cannot
    // expire a token that was valid when completion began; REPORTED last,
    // after every gate the specification already orders. The token is spent
    // only on `complete()`'s passing path.
    let confirmationToken: StoredConfirmationToken | undefined;
    let confirmationOutcome: GateOutcome;
    try {
      const confirmation = await confirmationGate(
        cwd,
        dir,
        flow,
        confirmToken,
        completionTarget({ merged: Boolean(mergedCommit), prUrl: flow.pr.url }),
        deps.now(),
      );
      confirmationOutcome = confirmation.outcome;
      confirmationToken = confirmation.stored;
    } catch {
      confirmationOutcome = unevaluableGate("confirmation");
    }

    // The commit the PULL-REQUEST GATE observed, when one is known —
    // captured here from that gate's own `prStatus()` call (not re-fetched)
    // so a completion signature can name it (AC4) without an extra tracker
    // call. `mergedCommit` is the direct-merge case; otherwise it is filled
    // in below from the PR's own head SHA, if the pull-request gate
    // observes one.
    //
    // This is NOT a claim that every gate below saw the same head: the
    // base-branch gate and the review gate each read the PR head (or the
    // round's recorded head) independently, via their own calls. A push
    // landing mid-`complete()` can make them observe a different commit
    // than the one recorded here. `headCommit` on the signature names only
    // what the pull-request gate saw.
    let evaluatedHeadCommit: string | undefined = mergedCommit ?? undefined;
    // Flow 364 (AC4): what the pull-request gate saw of the PR, for the merge
    // state a check reports. Read from the same call, never a second one.
    let pr: PrObservation;

    // Gate 2: pull request, or an explicit proof that the implementation
    // commit is already contained in origin/main (direct-merge handoff).
    // Flow 299 (AC5): caught. A throw here used to escape with the flow
    // saved as `completing` and no attempt on the record.
    if (mergedCommit) {
      pr = { kind: "merged-commit" };
      try {
        const merge = deps.mainMergeGate
          ? await deps.mainMergeGate(cwd, mergedCommit)
          : await verifyCommitOnMain(cwd, mergedCommit);
        gates.push({ name: "main-merge", status: merge.status, detail: merge.detail });
      } catch {
        gates.push(unevaluableGate("main-merge"));
      }
    } else if (!flow.pr.url) {
      pr = { kind: "no-pr" };
      gates.push({ name: "pull-request", status: "fail", detail: NO_PR_DETAIL });
    } else {
      pr = { kind: "unevaluable" };
      try {
        if (deps.tracker && (await deps.tracker.detect())) {
          const status = await deps.tracker.prStatus(flow.pr.url);
          const unread = status.exists || status.missing ? undefined : status.error;
          pr = { kind: "observed", exists: status.exists, state: status.state ?? null, unread };
          if (typeof status.headSha === "string" && status.headSha !== "") {
            evaluatedHeadCommit ??= status.headSha;
          }
          gates.push(
            status.exists && status.checksGreen === true
              ? { name: "pull-request", status: "pass", detail: "PR exists, checks green" }
              : {
                  name: "pull-request",
                  status: "fail",
                  // Fixed texts: a gate detail is stored in flow.json, and an operator's yes is bound to it word
                  // for word. The reader's own cause goes to the merge reading, which is only printed.
                  detail: !status.exists
                    ? unread
                      ? "PR could not be read"
                      : "PR not found"
                    : status.checksGreen === null
                      ? "PR checks could not be read"
                      : "PR checks not green",
                },
          );
        } else {
          pr = { kind: "tracker-unavailable" };
          gates.push({
            name: "pull-request",
            status: "skipped",
            detail: "tracker unavailable; verify PR checks manually",
          });
        }
      } catch {
        gates.push(unevaluableGate("pull-request"));
      }
    }

    // Gate 2b: base branch. Asks the one question the others do not — where
    // was this SUPPOSED to land — against the base the flow recorded rather
    // than wherever the pull request points now.
    //
    // Placed after the merge evidence because it consumes it, and reported
    // even when the flow named no base, as `not recorded`. Silence there
    // would be indistinguishable from a pass. Caught for the same reason as
    // gate 2 (flow 299, AC5).
    try {
      gates.push(
        await baseBranchCondition(
          cwd,
          flow,
          mergedCommit ?? undefined,
          flow.pr.url && deps.tracker && (await deps.tracker.detect())
            ? (await deps.tracker.prStatus(flow.pr.url)).baseRefName
            : undefined,
          commitContainedIn,
        ),
      );
    } catch {
      gates.push(unevaluableGate("base-branch"));
    }

    // Gate 3: tasks. Opt-in per package (`gates.tasks`, set by `flow init`):
    // 24 packages completed before this gate existed while carrying an open
    // task, and turning it on retroactively would invalidate them. They lack
    // the flag, so the gate reports `skipped` and never fails them.
    gates.push(taskGate(flow));

    // Gate 3b: owner (flow 289, AC5). Same opt-in shape as `tasks`/`review`:
    // `gates.owner`, set by `flow init`. A package without the flag reports
    // `skipped`, never `fail` — no pre-existing package is retroactively
    // blocked by a concept it predates.
    gates.push(ownerGate(flow));

    // Gate 3c: folder-committed (flow 384). Same opt-in shape: `gates.folderCommitted`,
    // set by `flow init`. The folder travels in the pull request that carries the
    // code; one that never reached a commit leaves its number free for every other
    // clone to take. Caught like every gate that reads the outside world.
    try {
      gates.push(await folderCommittedGate(cwd, dir, flow));
    } catch {
      gates.push(unevaluableGate("folder-committed"));
    }

    // Gate 4: review (flow 204, AC5-AC7). Opt-in per package on the same
    // basis, and never allowed to pass on absence: a condition that could not
    // be observed fails, because a gate that passes because nothing was
    // recorded is the exact failure this gate was added to remove.
    try {
      gates.push(
        await reviewGate({
          cwd,
          flowDir: dir,
          flow,
          tracker: deps.tracker,
          ...(deps.externalCommentsGate ? { externalCommentsGate: deps.externalCommentsGate } : {}),
          ...(mergedCommit ? { mergedCommit } : {}),
        }),
      );
    } catch {
      // A gate that cannot run has not passed. `skipped` is reserved for "this
      // package did not opt in" and for an explicit configuration opt-out; an
      // unexpected error is a failure — recorded via the same caught-value-free
      // helper the health/security arms use, not by interpolating the caught
      // error's message (which can carry a filesystem path or file content).
      gates.push(unevaluableGate("review"));
    }

    // Gate 5: code health.
    try {
      const health = await deps.healthGate(cwd);
      gates.push(healthGateOutcome(health));
    } catch {
      gates.push(unevaluableGate("health"));
    }

    // Gate 6: security (§11). Omitted entirely when the module is disabled
    // (dep returns null), so advisory `flow complete` is never regressed.
    // Advisory -> pass (informational); enforced/ci -> may fail.
    if (deps.securityGate) {
      try {
        const security = await deps.securityGate(cwd);
        if (security) {
          gates.push({ name: "security", status: security.status, detail: security.detail });
        }
      } catch {
        gates.push(unevaluableGate("security"));
      }
    }

    gates.push(confirmationOutcome);
    return { gates, confirmationToken, evaluatedHeadCommit, pr };
  }

  // Serialize load-mutate-save on one flow so concurrent agents cannot lose
  // updates (F-100). Keyed per-flow (by dir) — different flows never block each
  // other. `transition` runs WITHOUT its own lock so callers already holding the
  // lock (e.g. complete) do not deadlock the non-reentrant mkdir lock.
  async function mutate(
    cwd: string,
    id: string,
    run: (ctx: { dir: string; flow: FlowState }) => Promise<FlowState>,
  ): Promise<FlowState> {
    const dir = await resolveFlowDir(cwd, id);
    return withFileLock(flowLockPath(cwd, dir), async () => {
      const flow = await readFlow(cwd, dir);
      return run({ dir, flow });
    });
  }

  /** Record an attempt. `claim` may refuse it by throwing: it sees the flow as it is under the lock, whatever its status. */
  async function recordTaskAttempt(
    { cwd, id, taskId, outcome, detail }: Parameters<FlowService["taskAttempt"]>[0],
    claim?: (flow: FlowState, task: FlowTask) => void,
  ): Promise<FlowState> {
    return mutate(cwd, id, async ({ dir, flow }) => {
      if (claim === undefined) refuse(closedFlowRefusal("flow task attempt", flow));
      await assertAcIntact(cwd, dir, flow);
      const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
      if (!task) {
        throw new Error(`Task not found: ${taskId}. Known: ${flow.tasks.map((t) => t.id).join(", ")}`);
      }
      claim?.(flow, task);
      recordAttempt(task, outcome, now(), detail);
      return save(
        cwd,
        dir,
        flow,
        "task-attempt",
        `${task.id}: ${outcome} (attempt ${taskAttemptCount(task)})${detail?.trim() ? ` — ${detail.trim()}` : ""}`,
      );
    });
  }

  async function transition(
    cwd: string,
    dir: string,
    flow: FlowState,
    to: FlowStatus,
    event: string,
    detail?: string,
  ): Promise<FlowState> {
    await assertAcIntact(cwd, dir, flow);
    assertTransition(flow.status, to);
    flow.status = to;
    return save(cwd, dir, flow, event, detail);
  }

  /**
   * The read-only completion check (flow 364, AC4) over an already-loaded flow:
   * `checkComplete()` calls it without a lock, `close()` under the flow lock
   * (flow 565), so both report one answer.
   */
  async function completionCheck(
    cwd: string,
    dir: string,
    flow: FlowState,
    mergedCommit: string | undefined,
    confirmToken: string | undefined,
  ): Promise<FlowCompletionCheck> {
    const merged = Boolean(mergedCommit);
    const allowed = completionAdmitted(flow.status, merged);
    const transition = allowed
      ? { allowed, detail: `${flow.status} → completing` }
      : {
          allowed,
          detail:
            flow.status === "done"
              ? "already done"
              : flow.status === "in-progress"
                ? `in-progress: record the PR first (\`keryx flow implemented ${flow.id} --pr <url>\`), or pass a merged commit`
                : `"${flow.status}" cannot move to completing; complete runs from "implemented" (or "in-progress" with a merged commit)`,
        };
    const evaluation = await evaluateCompletionGates(cwd, dir, flow, mergedCommit ?? undefined, confirmToken);
    return {
      id: flow.id,
      status: flow.status,
      updatedAt: flow.updatedAt,
      checkedAt: now(),
      transition,
      merge: prMergeState(evaluation.pr, evaluation.gates),
      gates: evaluation.gates,
      passed: allowed && evaluation.gates.every((gate) => gate.status !== "fail"),
      confirmationRequired: flow.gates?.confirmation === true,
      exceptionContext: { head: evaluation.evaluatedHeadCommit ?? null, acChecksum: flow.acChecksum,
        prUrl: flow.pr.url, baseBranch: flow.baseBranch ?? null, mergedCommit: mergedCommit ?? null },
    };
  }

  return {
    async init(input: FlowInitInput): Promise<FlowInitResult> {
      if (!input.title && !input.issue) {
        throw new Error('flow init requires --title "<problem>" or --issue <url>');
      }
      // A blank `--owner` is a mistake, not "no owner" (AC1/AC3): the flag was
      // given, so silently falling through to the absent-key "not set" state
      // would hide the typo. Only an OMITTED flag (input.owner === undefined)
      // means "nobody named an owner" — that is not an error.
      if (input.owner !== undefined && !input.owner.trim()) {
        throw new Error(BLANK_OWNER_MESSAGE);
      }

      // `--outcome-author` is validated before anything is created: a value other
      // than `agent` or `human` is refused here, so no half-made flow is left
      // behind. Only an OMITTED flag takes the default; `human` is never chosen
      // for the caller.
      const outcomeAuthor =
        input.outcomeAuthor === undefined ? undefined : parseOutcomeAuthor(input.outcomeAuthor);
      // Flow 571: refused before anything is created, like `--outcome-author`.
      const delivery = input.delivery === undefined ? undefined : parseDelivery(input.delivery, "--delivery");

      // The origin never refuses: the evidence rule (`resolveOrigin`) either
      // yields an origin to record or a note saying why not, and an invalid kind
      // is only a note. The template keeps the requested words either way.
      let originNote: string | undefined;
      let origin: FlowOrigin | undefined;
      let originDraft: FlowOrigin | undefined;
      if (input.origin !== undefined) {
        const resolution = resolveOrigin({ kind: input.origin, quote: input.originQuote, source: input.originSource });
        origin = resolution.origin;
        originNote = resolution.note;
        if (isOriginKind(input.origin)) {
          originDraft = {
            kind: input.origin,
            ...(input.originQuote?.trim() ? { quote: input.originQuote } : {}),
            ...(input.originSource?.trim() ? { source: input.originSource } : {}),
          };
        }
      } else if (input.originQuote !== undefined || input.originSource !== undefined) {
        originNote = "--quote/--source were given without --origin; origin stays unknown.";
      }

      // Context only uses the tracker for an explicit issue; title-only init stays offline.
      const trackerReady = input.issue && deps.tracker ? await deps.tracker.detect() : false;
      const tracker = trackerReady ? deps.tracker : null;
      const issueRef =
        input.issue && deps.tracker ? deps.tracker.parseRef(input.issue) : null;
      if (input.issue && deps.tracker && !issueRef) {
        throw new Error(`Unrecognized issue URL: ${input.issue}`);
      }

      const provisionalTitle = input.title ?? `Issue ${issueRef?.repo ?? ""}#${issueRef?.number ?? ""}`;
      const context = await collectContext({
        cwd: input.cwd,
        title: provisionalTitle,
        issueRef,
        issueUrl: input.issue ?? null,
        tracker,
        now: deps.now(),
      });
      const title = input.title ?? context.issueTitle ?? provisionalTitle;

      // The lock and the high-water mark live in the clone-wide allocation
      // scope, so a sibling worktree cannot mint the same id (flow 116).
      const scope = await resolveAllocationScope(input.cwd);
      return withFileLock(scope.lockPath, async () => {
        const source = input.issue && issueSourceUrl(input.issue);
        if (source && !input.separateIssueFlow) {
          // Flow 565: a closed flow takes no more work, so it never stands in for a new one.
          const existing = (await findIssueFlows(input.cwd, new Set([source]))).filter(({ flow }) => flow.status !== "closed");
          if (existing.length > 1) throw new Error("Several Flows match this issue. Select a package in Issues, or use --new for separate work.");
          if (existing[0]) {
            const { flow, dir, cwd } = existing[0];
            const contextNotes = ["Existing Flow for this issue. Use --new only to create separate work."];
            // Flow 571: said, not silently dropped — the existing flow keeps its own mode.
            if (delivery !== undefined && delivery !== readDelivery(flow)) {
              // The command is offered only where it would not be refused.
              const elsewhere = path.resolve(cwd) === path.resolve(input.cwd) ? "" : ` from ${cwd}`;
              contextNotes.push(
                `--delivery ${delivery} was not applied: the flow delivers as ${readDelivery(flow)}.` +
                  (startedTask(flow.tasks)
                    ? " Its work has started, so the mode is fixed."
                    : ` Change it${elsewhere} with keryx flow delivery set ${flow.id} ${delivery} --reason "<why>".`),
              );
            }
            return { flow, dir: path.relative(input.cwd, path.join(flowsRoot(cwd), dir)), existingCwd: cwd, contextNotes };
          }
        }
        // Flow 384: the ledger only knows what THIS clone handed out. A number
        // already spent by a flow folder on a known remote branch is reserved
        // too, so a second clone or an unfetched-branch gap cannot reuse it.
        const id = await nextFlowId(input.cwd, [
          ...(await reservedIds(scope)),
          ...(await remoteFlowNumbers(input.cwd)),
        ]);
        const packageLocal = (await readPackageStorage(input.cwd)) === "local";
        const date = now().slice(0, 10);
        const slug = slugify(input.slug ?? title);
        const dir = `${id}-${date}-${slug}`;
        const absolute = path.join(flowsRoot(input.cwd), dir);
        if (await pathExists(absolute)) {
          throw new Error(`Flow directory already exists: ${dir}`);
        }
        const createdAt = now();
        const allocation = { id, dir, at: createdAt, project: scope.project,
          ...(source ? { issue: source, cwd: path.resolve(input.cwd) } : {}) };
        // Reserve before materialization: sibling worktrees can recover a committed package even if init exits before replying.
        if (source) await recordAllocation(scope, allocation);
        await mkdir(absolute, { recursive: true });

        const flow: FlowState = {
          schemaVersion: 1,
          // Opt in this package to the task/review/owner gates. Written at
          // creation because that is the only moment that distinguishes
          // "created under the new rules" from "created before them" —
          // `schemaVersion` cannot, since read-time migration makes every
          // package v2 (see FlowGates). `owner` (flow 289, AC5) follows the
          // same shape as `tasks`/`review`.
          // `confirmation` (flow 299, AC2) is the one gate that is NOT on by
          // default: it is written only when asked for, by the flag or by the
          // project default read here, once, at creation.
          gates: {
            tasks: true,
            review: true,
            owner: true,
            // Flow 565: `false` means "created local" (the project keeps packages out of git).
            folderCommitted: !packageLocal,
            ...(input.requireConfirmation === true || (await readRequireConfirmationDefault(input.cwd))
              ? { confirmation: true }
              : {}),
          },
          id,
          slug,
          title,
          status: "initializing",
          createdAt,
          updatedAt: createdAt,
          source: {
            type: input.issue ? "github-issue" : "description",
            ref: input.issue ?? null,
          },
          acChecksum: null,
          acConfirmed: {},
          pr: { url: null },
          // Spread rather than assigned: under exactOptionalPropertyTypes an
          // explicit `undefined` is a different value from an absent key, and
          // an absent key is what "no base was named" has to look like on disk
          // for the not-recorded state to stay distinguishable from a pass.
          ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
          ...(delivery === undefined ? {} : { delivery }),
          // Owner is NEVER inferred (AC1): only an explicit non-empty --owner
          // on `flow init` populates it, so `basis` is always "stated". No
          // key at all is what "nobody named an owner yet" looks like on disk.
          ...(input.owner?.trim()
            ? { owner: ownerIdentity(input.owner.trim(), "`--owner` flag on `flow init`") }
            : {}),
          // Derived from the origin when not named (`effectiveOutcomeAuthor`): a
          // recorded origin leaves the key absent, no origin keeps the default.
          ...(outcomeAuthor !== undefined
            ? { outcomeAuthor }
            : origin === undefined
              ? { outcomeAuthor: DEFAULT_OUTCOME_AUTHOR }
              : {}),
          ...(origin === undefined ? {} : { origin }),
          tasks: (input.content?.tasks ?? DEFAULT_TASKS).map((task) => ({ ...task, status: "todo" })),
          history: [{ at: createdAt, event: "created" }],
        };

        const sourceLabel = input.issue ?? "user description";
        await writeFileAtomic(path.join(absolute, "description.md"), input.content?.description ?? renderDescription(
            title,
            originDraft === undefined ? sourceLabel : `${sourceLabel} (origin: ${originDraft.kind})`,
            originDraft,
          ),
        );
        await writeFileAtomic(path.join(absolute, "context.md"),
          context.markdown.replace(AGENT_FINDINGS_PLACEHOLDER, (hint) => input.content?.context ?? hint));
        await writeFileAtomic(path.join(absolute, "plan.md"), input.content?.plan ?? renderPlan());
        await writeFileAtomic(path.join(absolute, "tasks.md"), renderTasksDoc(input.content?.tasks));
        await writeFileAtomic(path.join(absolute, "acceptance-criteria.md"), renderAcceptanceCriteria(input.content?.criteria));
        await writeFileAtomic(path.join(absolute, "journal.md"), renderJournal(createdAt));
        await writeFlow(input.cwd, dir, flow);
        // Right after the package becomes valid: a local package is git-ignored, so the ledger is all a sibling worktree sees.
        if (!source) await recordAllocation(scope, allocation);
        if (packageLocal) await appendJournal(input.cwd, dir, createdAt, "package storage: local");

        return {
          flow,
          dir: path.relative(input.cwd, absolute),
          contextNotes: context.notes,
          ...(originNote === undefined ? {} : { originNote }),
        };
      });
    },

    async list({ cwd }): Promise<FlowSummary[]> {
      const dirs = await listFlowDirs(cwd);
      // Deliberately NOT `FlowSummary[]`: the collision flag is computed from
      // the WHOLE listing on the way out, which a row cannot state as it is built.
      const summaries: Omit<FlowSummary, "duplicateId">[] = [];
      for (const dir of dirs) {
        try {
          const flow = await readFlow(cwd, dir);
          const completion = flow.signatures?.slice().reverse().find((signature) => signature.kind === "complete");
          summaries.push({
            id: flow.id,
            slug: flow.slug,
            title: flow.title,
            status: flow.status,
            dir: `.metaproject/flows/${dir}`,
            tasksDone: flow.tasks.filter((task) => task.status === "done").length,
            tasksTotal: flow.tasks.length,
            ...(flow.status === "done" && completion?.cleanCompletion !== undefined ? { cleanCompletion: completion.cleanCompletion } : {}),
            ...(flow.status === "done" && completion?.exceptions ? { exceptions: completion.exceptions } : {}),
            ...(flow.status === "closed" && flow.closure ? { closure: flow.closure } : {}),
          });
        } catch {
          // surfaced by `flow check`
        }
      }
      // A number shared by two packages makes every bare-id reference to it
      // ambiguous — `resolveFlowDir` refuses it, `flow check` fails on it and
      // `keryx flow list` marks it. That answer is computed HERE, in the owner
      // of the registry, so the CLI, the agent tool and MCP read one answer
      // instead of each re-deriving it from the bare ids: the predicate is
      // `duplicateFlowIds`, and a second spelling of it is a second answer
      // waiting to disagree.
      //
      // Both rows of a collision are flagged, including the one that kept the
      // number: the ambiguity belongs to the ID, and a row that looks ordinary
      // while its id is refused everywhere else is the defect this closes.
      const shared = duplicateFlowIds(summaries.map((summary) => summary.id));
      return summaries.map((summary) => ({ ...summary, duplicateId: shared.has(summary.id) }));
    },

    async get({ cwd, id }): Promise<FlowState> {
      return (await load(cwd, id)).flow;
    },

    /**
     * Flow 209 AC6 — the reader `dependsOn` did not have.
     *
     * Read-only, so it takes no lock and writes no history: asking what to do
     * next is not an event in the flow's life. What makes it a real consumer is
     * that `keryx flow next` is the resume path `flow-orchestrator` documents,
     * so the ordering an operator declares is now computed from the record
     * rather than re-derived by a model from prose.
     */
    async next({ cwd, id }): Promise<NextTaskDecision> {
      const { flow } = await load(cwd, id);
      // Flow 565: a closed flow hands out no work, whatever its tasks say.
      if (flow.status === "closed") return { kind: "closed", unresolved: [] };
      return nextTask(flow.tasks);
    },

    /**
     * Set or change the owner (flow 289, AC1, AC2). Always requires a
     * non-empty `reason` — including the first assignment — so every change
     * is a deliberate, explained act rather than a silent default. The
     * previous value, the new value, the reason and the time are appended to
     * `flow.history` via the shared `save()` helper (same mechanism as
     * `taskDepends`/`acUpdate`), which is append-only by construction: no
     * code path here or elsewhere rewrites or deletes an earlier entry, so
     * `keryx flow status` and a read of `flow.json` can both recover who
     * owned the flow before, and when it changed.
     */
    async ownerSet({ cwd, id, owner, reason }): Promise<FlowState> {
      if (!owner?.trim()) {
        throw new Error(BLANK_OWNER_MESSAGE);
      }
      if (!reason?.trim()) {
        throw new Error('flow owner set requires --reason "<why>"');
      }
      return mutate(cwd, id, async ({ dir, flow }) => {
        await assertAcIntact(cwd, dir, flow);
        const previous = flow.owner?.value ?? null;
        const next = ownerIdentity(owner.trim(), "`--owner` flag on `flow owner set`");
        flow.owner = next;
        const detail = `${previous ?? "not set"} -> ${next.value} (${reason.trim()})`;
        return save(cwd, dir, flow, previous === null ? "owner-set" : "owner-changed", detail);
      });
    },

    /**
     * Change who wrote the outcome criterion. Both arguments are validated before
     * the flow is read. The field and its journal line are written together by
     * `save()`, and setting the value the flow already has writes neither. It
     * gates nothing, so it does not check the acceptance-criteria seal and works
     * on a closed flow: relabelling a sample is not a change to the contract.
     */
    async outcomeAuthorSet({ cwd, id, author, reason }): Promise<OutcomeAuthorSetResult> {
      const next = parseOutcomeAuthor(author, "outcome author");
      if (!reason?.trim()) {
        throw new Error('flow outcome author requires --reason "<why>"');
      }
      validateSingleLineReason(reason);
      // `previous` and `changed` are decided under the flow lock, so what the caller
      // prints is what this call did, even when another writer changed the flow first.
      let previous: OutcomeAuthorReading = "unknown";
      let changed = false;
      const flow = await mutate(cwd, id, async ({ dir, flow: current }) => {
        previous = readOutcomeAuthor(current.outcomeAuthor);
        if (previous === next) {
          return current;
        }
        changed = true;
        current.outcomeAuthor = next;
        return save(cwd, dir, current, "outcome-author-set", `${previous} -> ${next} (${reason.trim()})`);
      });
      return { flow, previous, changed };
    },

    /**
     * Change where the flow came from. `reason` is required and single-line; the
     * field and its journal line are written together by `save()`. The evidence
     * rule applies to the quote and source already on the flow or given here: if
     * it is not met, nothing is written and the result carries the reason (the
     * origin never refuses; the stored quote and source are inherited only when the kind
     * does not change). `unknown` clears the origin. Works on any flow and
     * gates nothing, like `outcomeAuthorSet`; it never touches `outcomeAuthor`. An invalid kind is a note, not an error.
     */
    async originSet({ cwd, id, kind, reason, quote, source }): Promise<OriginSetResult> {
      if (!reason?.trim()) {
        throw new Error('flow origin set requires --reason "<why>"');
      }
      validateSingleLineReason(reason);
      let previous: OriginReading = "unknown";
      let next: OriginReading = "unknown";
      let changed = false;
      let note: string | undefined;
      const flow = await mutate(cwd, id, async ({ dir, flow: current }) => {
        const before = readOrigin(current.origin);
        previous = before?.kind ?? "unknown";
        let after: FlowOrigin | undefined;
        if (kind !== "unknown" && !isOriginKind(kind)) {
          note = `origin kind must be one of: human-request, agent-finding, agent-proposal, unknown (got "${kind}"); the origin is unchanged.`;
          next = previous;
          return current;
        }
        if (kind !== "unknown") {
          // The stored quote and source are evidence for the kind they were recorded
          // under. Keep them only while the kind stays the same; a switch to another
          // kind needs its own evidence, so nothing is carried over.
          const carried = before?.kind === kind ? before : undefined;
          const resolution = resolveOrigin({
            kind,
            quote: quote !== undefined && quote.length > 0 ? quote : carried?.quote,
            source: source !== undefined && source.length > 0 ? source : carried?.source,
          });
          if (resolution.origin === undefined) {
            note = resolution.note;
            next = previous;
            return current;
          }
          after = resolution.origin;
        }
        next = after?.kind ?? "unknown";
        if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) {
          return current;
        }
        changed = true;
        if (after === undefined) delete current.origin;
        else current.origin = after;
        return save(cwd, dir, current, "origin-set", `${originSummary(before)} -> ${originSummary(after)} (${reason.trim()})`);
      });
      return { flow, previous, next, changed, ...(note === undefined ? {} : { note }) };
    },

    async freeze({ cwd, id }): Promise<FlowState> {
      return mutate(cwd, id, async ({ dir, flow }) => {
      const blocker = await freezeBlocker(cwd, dir, flow.status);
      if (blocker !== undefined) {
        throw new Error(blocker);
      }
      const criteria = await readAcCriteria(cwd, dir);
      flow.acChecksum = await acChecksum(cwd, dir);
      // Acceptance layer W0: record the derived kinds beside the seal. Reports,
      // never refuses — a malformed marker reads `unclassified` here and is named
      // by `flow ac kinds`; it does not stop the freeze.
      flow.acKinds = await deriveAcKinds(cwd, dir, flow.id);
      flow.status = "ready";
      return save(cwd, dir, flow, "frozen", `${criteria.length} criteria; checksum recorded`);
      });
    },

    async start({ cwd, id }): Promise<FlowState> {
      return mutate(cwd, id, async ({ dir, flow }) => {
        if (readDelivery(flow) !== "task-prs") return transition(cwd, dir, flow, "in-progress", "started");
        // Checked before the branch, so a flow that cannot start says that and not something about git.
        assertTransition(flow.status, "in-progress");
        flow.branch = await resolveStartBranch(cwd, flow);
        return transition(cwd, dir, flow, "in-progress", "started", `flow branch: ${flow.branch}`);
      });
    },

    async taskAdd(input): Promise<FlowState> {
      return mutate(input.cwd, input.id, async ({ dir, flow }) => {
      refuse(closedFlowRefusal("flow task add", flow));
      await assertAcIntact(input.cwd, dir, flow);
      const nextNumber =
        flow.tasks.reduce((acc, task) => Math.max(acc, Number(task.id.slice(1)) || 0), 0) + 1;
      const task: FlowTask = {
        id: `T${nextNumber}`,
        title: input.title,
        kind: input.kind ?? "implement",
        status: "todo" as const,
        // v2 additive defaults (TM-01 §2 / §5.1) for a freshly created task.
        dependsOn: input.dependsOn ?? [],
        attempts: { count: 0, log: [] },
        acRefs: [],
        evidenceRefs: [],
        budget: {},
        ...(input.check === undefined ? {} : { check: taskCheckCommand(input.check) }),
      };
      flow.tasks.push(task);
      return save(input.cwd, dir, flow, "task-added", `${task.id}: ${task.title}`);
      });
    },

    /**
     * Set a task's `dependsOn` — the repair `flow check` had no counterpart for.
     *
     * `check` reports three unsatisfiable shapes (unknown dependency, self
     * dependency, cycle) and nothing could fix any of them: `task add --depends`
     * writes the field once at creation and no path rewrites it, so the only
     * remedy was editing flow.json by hand, which this project forbids. Flow 178
     * sat with `T10` depending on itself for two weeks for exactly that reason.
     *
     * The change is validated against `dependencyIssues` — the same function
     * `check` uses — and refused when it would introduce an issue that was not
     * already there. That is deliberately narrower than "the graph must be
     * clean": a flow with two broken tasks must be repairable one task at a
     * time, and requiring global cleanliness would make the first repair
     * impossible. What it cannot do is add a new break.
     */
    async taskDepends({ cwd, id, taskId, dependsOn, reason }): Promise<FlowState> {
      if (!reason?.trim()) {
        throw new Error('flow task depends requires --reason "<why the dependencies changed>"');
      }
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow task depends", flow));
        await assertAcIntact(cwd, dir, flow);
        const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
        if (!task) {
          throw new Error(`Task not found: ${taskId}. Known: ${flow.tasks.map((t) => t.id).join(", ")}`);
        }

        // Normalise to the canonical ids so `t7` and `T7` cannot both appear,
        // and so a duplicate does not survive as two edges.
        const known = new Map(flow.tasks.map((item) => [item.id.toUpperCase(), item.id]));
        const resolved: string[] = [];
        for (const raw of dependsOn) {
          const canonical = known.get(raw.trim().toUpperCase());
          if (canonical === undefined) {
            throw new Error(
              `flow task depends: ${raw} is not a task in this flow. Known: ${flow.tasks.map((t) => t.id).join(", ")}`,
            );
          }
          if (!resolved.includes(canonical)) resolved.push(canonical);
        }

        const before = dependencyIssues(flow.tasks);
        const previous = task.dependsOn ?? [];
        task.dependsOn = resolved;
        const after = dependencyIssues(flow.tasks);
        const introduced = after.filter(
          (issue) => !before.some((old) => old.task === issue.task && old.kind === issue.kind),
        );
        if (introduced.length > 0) {
          task.dependsOn = previous; // leave the record exactly as it was found
          throw new Error(
            `flow task depends: refusing — the change would introduce ${introduced.length} dependency issue(s): ` +
              introduced.map((issue) => issue.message).join("; "),
          );
        }

        const detail =
          resolved.length === 0
            ? `${task.id}: dependsOn cleared (was ${previous.length > 0 ? previous.join(", ") : "empty"})`
            : `${task.id}: dependsOn ${resolved.join(", ")} (was ${previous.length > 0 ? previous.join(", ") : "empty"})`;
        return save(cwd, dir, flow, "task-depends-set", `${detail} — ${reason.trim()}`);
      });
    },

    async taskDone({ cwd, id, taskId, disposition, reason, acRefs, evidenceRefs, runLink, projectContext }): Promise<FlowState> {
      // Flow 571: GitHub is asked before the lock; the gate below judges the answer under it.
      const laneReading = await readLaneToClose(cwd, deps.tracker, (await load(cwd, id)).flow, taskId, { disposition, reason });
      return mutate(cwd, id, async ({ dir, flow }) => {
      refuse(closedFlowRefusal("flow task done", flow));
      await assertAcIntact(cwd, dir, flow);
      const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
      if (!task) {
        throw new Error(`Task not found: ${taskId}. Known: ${flow.tasks.map((t) => t.id).join(", ")}`);
      }
      // Before any change to the task, so a refusal leaves the record as found.
      const contextCheck = await checkTaskProjectContext({
        taskId: task.id,
        kind: task.kind,
        disposition: disposition ?? task.disposition ?? "completed",
        projectRoot: cwd,
        resultFile: projectContext?.resultFile,
        resolvedFile: projectContext?.resolvedFile,
      });
      assertLaneLanded(flow, task, { disposition, reason }, laneReading);
      task.status = "done";
      // Disposition is distinct from status (TM-01 §6). Honor an explicit
      // disposition; otherwise default a completed task to "completed".
      const previousDisposition = task.disposition;
      task.disposition = disposition ?? task.disposition ?? "completed";
      // A reason justifies ONE disposition. `taskDone` is callable repeatedly on
      // the same task, and without this a reason recorded for an earlier
      // disposition survived into a later one — leaving "review done, PR
      // approved" attached to a task then recorded as skipped. That reads as
      // justified, which is worse than an empty reason.
      if (disposition !== undefined && disposition !== previousDisposition) {
        delete task.dispositionReason;
      }
      // The reason is what makes a "skipped" disposition auditable rather than
      // a quiet way past the gate. Recorded for any disposition; only enforced
      // for "skipped" (by the task gate, so state written by other paths is
      // caught too).
      if (reason?.trim()) {
        task.dispositionReason = reason.trim();
      }
      // v2 additive (backward-compatible): when the caller supplies mapped
      // evidence refs / run link, record them
      // on the task. Omitted args leave existing behavior untouched.
      if (evidenceRefs !== undefined) {
        task.evidenceRefs = evidenceRefs;
      }
      // `acRefs` has been in the task schema since v2 and, until now, NOTHING
      // read it and nothing wrote it: 97 tasks across eight flows of this
      // programme, every one of them `acRefs: []`. A field that records which
      // criterion a task satisfies, which no code path can populate, is the
      // same defect this programme keeps finding elsewhere — a capability whose
      // only caller is its own test — sitting in the machinery that governs the
      // programme. Every flow's AC8 asks for explicit evidence, and the
      // machine-readable record could not carry any.
      if (acRefs !== undefined) {
        task.acRefs = acRefs;
      }
      if (runLink !== undefined) {
        task.runLink = runLink;
      }
      // Flow 209 AC6 — the attempt counter, written by the code that should
      // write it.
      //
      // `keryx flow task attempt` worked and NOTHING CALLED IT: zero of the
      // seven flows completed after it shipped recorded a single attempt. The
      // failure had moved from "the code never increments it" to "nothing calls
      // the code that increments it", which is the same blindness one layer
      // down. A counter that depends on an agent remembering a second command is
      // a counter that stays at zero.
      //
      // So a task closed `failed` or `blocked` records its attempt here, on the
      // path an operator already runs. Those two dispositions ARE attempts by
      // definition — something was tried and did not finish — and the reason
      // given for the disposition is the detail. `completed` and `skipped` are
      // deliberately not recorded: a skip was never attempted, and inventing an
      // attempt for it would make the log say work happened that did not.
      if (task.disposition === "failed" || task.disposition === "blocked") {
        recordAttempt(task, task.disposition, now(), task.dispositionReason);
      }
      return save(cwd, dir, flow, "task-done", `${task.id}: ${task.title}${contextCheck.journal ? ` — ${contextCheck.journal}` : ""}`);
      });
    },

    async taskLane({ cwd, id, taskId, ...change }): Promise<FlowState> {
      if ("clear" in change) {
        if (!change.clear.trim()) throw new Error('flow task lane --clear requires --reason "<why>"');
        validateSingleLineReason(change.clear);
      }
      // Asked before the lock, as in `taskDone`.
      const reading = "clear" in change || change.pr === undefined ? undefined : await readLanePr(cwd, deps.tracker, change.pr);
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow task lane", flow));
        await assertAcIntact(cwd, dir, flow);
        const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
        if (!task) {
          throw new Error(`Task not found: ${taskId}. Known: ${flow.tasks.map((t) => t.id).join(", ")}`);
        }
        if ("clear" in change) {
          const { branch, pr } = laneToClear(task);
          delete task.lane;
          return save(cwd, dir, flow, "task-lane-cleared", `${task.id}: ${branch}${pr ? ` -> ${pr}` : ""} (${change.clear.trim()})`);
        }
        const lane = await resolveLane(cwd, flow, task, change, reading);
        task.lane = lane;
        return save(cwd, dir, flow, "task-lane-set", `${task.id}: ${lane.branch}${lane.pr ? ` -> ${lane.pr}` : ""}`);
      });
    },

    async taskAttempt(input): Promise<FlowState> {
      return recordTaskAttempt(input);
    },

    async taskClaim({ maxAttempts, ...input }): Promise<FlowState> {
      return recordTaskAttempt({ ...input, outcome: "started" }, (flow, task) => {
        const hold = unattendedHold(flow, task, maxAttempts);
        if (hold !== undefined) throw new TaskClaimRefused(hold);
      });
    },

    async taskCheck({ cwd, id, taskId, command }): Promise<FlowState> {
      const check = command === null ? undefined : taskCheckCommand(command);
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow task check", flow));
        await assertAcIntact(cwd, dir, flow);
        const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
        if (!task) {
          throw new Error(`Task not found: ${taskId}. Known: ${flow.tasks.map((t) => t.id).join(", ")}`);
        }
        if (check === undefined) delete task.check;
        else task.check = check;
        return save(cwd, dir, flow, "task-check", `${task.id}: ${check ?? "cleared"}`);
      });
    },

    async taskPlan({ cwd, id, taskId, ...request }): Promise<FlowState> {
      checkTierFlags(request);
      if (request.reason !== undefined) validateSingleLineReason(request.reason);
      const prepared = await prepareTaskPlan(cwd, request, deps.taskModels);
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow task plan", flow));
        await assertAcIntact(cwd, dir, flow);
        const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
        if (!task) {
          throw new Error(`Task not found: ${taskId}. Known: ${flow.tasks.map((t) => t.id).join(", ")}`);
        }
        if (task.status === "done") {
          throw new Error(`flow task plan: ${task.id} is done; a plan is for work still to be dispatched.`);
        }
        const file = acPath(cwd, dir);
        const criteria = (await pathExists(file)) ? await readFile(file, "utf8") : "";
        return save(cwd, dir, flow, "task-planned", applyTaskPlan(task, criteria, request, prepared));
      });
    },

    async acConfirm({ cwd, id, criterion, note, signedBy, signedByEnv, gitIdentity }): Promise<FlowState> {
      return mutate(cwd, id, async ({ dir, flow }) => {
      refuse(closedFlowRefusal("flow ac confirm", flow));
      await assertAcIntact(cwd, dir, flow);
      const known = await readAcCriteria(cwd, dir);
      const target = criterion.toUpperCase();
      if (!known.includes(target)) {
        throw new Error(`Unknown criterion ${target}. Known: ${known.join(", ")}`);
      }
      const at = now();
      flow.acConfirmed[target] = { at, ...(note ? { note } : {}) };
      // Append-only signature (flow 289, AC4): a repeated confirm of the same
      // criterion adds a NEW entry here rather than replacing the one above,
      // so the full signing history survives a reconfirmation.
      const identity = resolveSignerIdentity({ stated: signedBy, env: signedByEnv, gitIdentity });
      flow.signatures = [
        ...(flow.signatures ?? []),
        { at, kind: "ac-confirm", identity, criterion: target, acChecksum: flow.acChecksum },
      ];
      return save(
        cwd,
        dir,
        flow,
        "ac-confirmed",
        `${target}${note ? `: ${note}` : ""} (signed: ${describeIdentity(identity)})`,
      );
      });
    },

    /**
     * Re-freeze the criteria (flow 209 AC-update path), optionally rewriting
     * ONE criterion's text itself instead of trusting that an operator
     * already edited the file (flow 293, AC1).
     *
     * Without `--criterion`/`--text` this keeps the pre-293 contract exactly
     * (AC2): re-checksum whatever is on disk, void every confirmation,
     * record `reason`. With both, it also performs the edit — replacing an
     * existing `ACn` line or appending the next unused one — before taking
     * the checksum, so "the file changed" is never left to a second command
     * the caller has to remember to run first. `criterion` and `text` are a
     * pair: the CLI refuses one without the other (flow.ts, AC3) before this
     * is ever called, but the check is repeated here because `acUpdate` is
     * the `FlowService` contract, not just what the CLI happens to send it.
     */
    async acUpdate({ cwd, id, reason, criterion, text }): Promise<FlowState> {
      if (!reason?.trim()) {
        throw new Error('flow ac update requires --reason "<why the criteria changed>"');
      }
      validateSingleLineReason(reason);
      if ((criterion === undefined) !== (text === undefined)) {
        throw new Error(
          "flow ac update requires --criterion and --text together, or neither " +
            '(pass --reason "<why>" alone to re-freeze the file as already edited).',
        );
      }
      const normalizedCriterion = criterion !== undefined ? validateCriterionName(criterion) : undefined;
      const normalizedText = text !== undefined ? validateCriterionText(text) : undefined;
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow ac update", flow));
        let detail = reason.trim();
        if (normalizedCriterion !== undefined && normalizedText !== undefined) {
          const known = await readAcCriteria(cwd, dir);
          const highest = known.reduce((max, ac) => Math.max(max, Number(ac.slice(2)) || 0), 0);
          const nextUnused = `AC${highest + 1}`;
          if (!known.includes(normalizedCriterion) && normalizedCriterion !== nextUnused) {
            const requestedNumber = Number(normalizedCriterion.slice(2));
            // "Next unused" is always highest-known + 1, never the lowest gap:
            // appending AC3 after AC4 exists would put it out of order in the
            // file. A gap (AC1, AC2, AC4 — AC3 missing) is therefore never
            // fillable through `--criterion`/`--text`; the refusal says so
            // explicitly rather than repeating the generic "neither known nor
            // next" message for a caller who has no way to satisfy it via a
            // different --criterion value (flow 293 T9, review finding #5).
            const gapNote =
              requestedNumber < highest
                ? ` ${normalizedCriterion} is a gap in the numbering — this command cannot fill a gap; edit ` +
                  'acceptance-criteria.md directly and re-freeze with `flow ac update <id> --reason "..."` (no --criterion/--text).'
                : "";
            throw new Error(
              `--criterion ${normalizedCriterion} is neither an existing criterion ` +
                `(${known.join(", ") || "none yet"}) nor the next unused one; the next number is ${nextUnused}.` +
                `${gapNote} Use an existing ACn to replace its text, or ${nextUnused} to add a new criterion.`,
            );
          }
          const { previousText } = await writeAcCriterion(cwd, dir, normalizedCriterion, normalizedText);
          detail = `${normalizedCriterion}: "${previousText ?? "(new)"}" -> "${normalizedText}" (${reason.trim()})`;
        }
        flow.acChecksum = await acChecksum(cwd, dir);
        // Acceptance layer W0: the derived kinds are re-parsed from the file that was
        // just re-sealed, in the same write, so the field and the seal never disagree.
        flow.acKinds = await deriveAcKinds(cwd, dir, flow.id);
        flow.acConfirmed = {}; // criteria changed - prior confirmations are void
        return save(cwd, dir, flow, "ac-updated", detail);
      });
    },

    async acKinds({ cwd, id }) {
      const { dir, flow } = await load(cwd, id);
      return buildAcKindReport(flow.id, await readFile(acPath(cwd, dir), "utf8"));
    },

    /**
     * Re-seal a checksum whose FILE did not change — the case `acUpdate` cannot
     * serve without destroying the record.
     *
     * `acUpdate` voids every confirmation, and that is right when the criteria
     * changed: a criterion nobody confirmed in its current wording has not been
     * confirmed. It is wrong when only the seal is stale. Flow 002 is the live
     * example: ten confirmations, each with a dated evidence note, against a
     * criteria file byte-identical to its first commit. Clearing them to
     * silence a mismatch would trade the evidence for a green check.
     *
     * The guard is git, not the caller's assertion: it refuses unless the file
     * is tracked and unchanged against HEAD, and refuses when git cannot answer
     * at all rather than treating silence as assent.
     */
    async acReseal({ cwd, id, reason }): Promise<FlowState> {
      if (!reason?.trim()) {
        throw new Error('flow ac reseal requires --reason "<why the checksum is stale>"');
      }
      validateSingleLineReason(reason);
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow ac reseal", flow));
        if (!flow.acChecksum) {
          throw new Error("flow ac reseal: the criteria are not frozen yet, so there is no checksum to re-seal.");
        }
        const current = await acChecksum(cwd, dir);
        if (current === flow.acChecksum) {
          throw new Error(
            "flow ac reseal: the checksum already matches the file. Nothing is stale, so nothing is re-sealed.",
          );
        }
        const evidence = await acFileUnchangedSinceHead(cwd, acRelativePathFor(".metaproject/flows", dir));
        if (!evidence.clean) {
          throw new Error(
            `flow ac reseal: refusing — ${evidence.reason}. ` +
              "Reseal only re-seals a stale checksum over an unchanged file; it is not a way to " +
              'accept an edit. If the criteria really changed, use `keryx flow ac update <id> --reason "..."`, ' +
              "which re-seals AND voids the prior confirmations.",
          );
        }
        flow.acChecksum = current;
        flow.acKinds = await deriveAcKinds(cwd, dir, flow.id);
        // acConfirmed is deliberately preserved: the criteria this flow was
        // confirmed against are the criteria on disk right now.
        return save(cwd, dir, flow, "ac-resealed", reason);
      });
    },

    async baseSet({ cwd, id, base, reason }): Promise<FlowState> {
      if (!base.trim() || !reason.trim() || /[\r\n]/.test(base + reason)) {
        throw new Error("flow base set requires --base <branch> and a non-empty single-line --reason");
      }
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow base set", flow));
        await assertAcIntact(cwd, dir, flow);
        // Flow 571: the base stays apart from the flow branch and from every lane.
        const conflict = await branchConflict(cwd, flow, "base", await branchNames(cwd, base));
        if (conflict !== undefined) {
          throw new Error(
            conflict.with === "lane"
              ? `flow base set: "${conflict.task.lane?.branch}" is the lane of ${conflict.task.id} in flow ${flow.id}, and a lane cannot be the base branch${caseNote(conflict.asked, conflict.held)}.`
              : `flow base set: "${flow.branch}" is flow ${flow.id}'s own branch, and the base branch cannot be the flow branch${caseNote(conflict.asked, conflict.held)}.`,
          );
        }
        const previous = flow.baseBranch ?? "not set";
        flow.baseBranch = base.trim();
        return save(cwd, dir, flow, "base-set", `${previous} → ${flow.baseBranch}: ${reason.trim()}`);
      });
    },

    async deliverySet({ cwd, id, delivery, reason }): Promise<FlowState> {
      const next = parseDelivery(delivery, "flow delivery set");
      if (!reason?.trim()) {
        throw new Error('flow delivery set requires --reason "<why>"');
      }
      validateSingleLineReason(reason);
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow delivery set", flow));
        await assertAcIntact(cwd, dir, flow);
        const started = startedTask(flow.tasks);
        if (started) {
          const why =
            (started.attempts?.count ?? 0) > 0 ? "already has an attempt" : started.lane ? "already has a lane" : "is already done";
          throw new Error(
            `flow delivery set: ${started.id} of flow ${flow.id} ${why}, so the delivery mode is fixed at ${readDelivery(flow)}.`,
          );
        }
        const previous = readDelivery(flow);
        flow.delivery = next;
        if (next === "single-pr") delete flow.branch;
        return save(cwd, dir, flow, "delivery-set", `${previous} -> ${next} (${reason.trim()})`);
      });
    },

    async branchSet({ cwd, id, branch, reason }): Promise<FlowState> {
      if (!branch?.trim() || !reason?.trim()) {
        throw new Error('flow branch set requires --branch <branch> and --reason "<why>"');
      }
      validateSingleLineReason(reason);
      return mutate(cwd, id, async ({ dir, flow }) => {
        refuse(closedFlowRefusal("flow branch set", flow));
        await assertAcIntact(cwd, dir, flow);
        if (readDelivery(flow) !== "task-prs") {
          throw new Error(
            `flow branch set: flow ${flow.id} delivers as single-pr and records no flow branch. ` +
              `Change the mode first: keryx flow delivery set ${flow.id} task-prs --reason "<why>".`,
          );
        }
        const previous = flow.branch ?? "not set";
        flow.branch = await checkFlowBranch(cwd, flow, branch.trim(), "flow branch set");
        return save(cwd, dir, flow, "branch-set", `${previous} -> ${flow.branch} (${reason.trim()})`);
      });
    },

    async implemented({ cwd, id, prUrl, fixOf }): Promise<FlowState> {
      if (!prUrl?.trim()) {
        throw new Error("flow implemented requires --pr <draft PR url>");
      }
      return mutate(cwd, id, async ({ dir, flow }) => {
      await assertAcIntact(cwd, dir, flow);
      const followUp = flow.status === "implemented" && Boolean(fixOf?.trim());
      if (!followUp) assertTransition(flow.status, "implemented");
      if (fixOf !== undefined && (!fixOf.trim() || /[\r\n]/.test(fixOf) || !flow.pr.url || flow.pr.url === prUrl)) {
        throw new Error("--fix-of requires a round reference and a different, previously recorded PR");
      }

      let detail = `draft PR: ${prUrl}`;
      if (deps.tracker && (await deps.tracker.detect())) {
        const pr = await deps.tracker.prStatus(prUrl);
        if (!pr.exists) {
          throw new Error(`PR not found or inaccessible: ${prUrl}${pr.error ? ` (${pr.error})` : ""}`);
        }
        // Flow 571: a pull request into the flow branch or a lane is a task's, never the flow's own.
        const target = pr.baseRefName ? await branchConflict(cwd, flow, "base", [pr.baseRefName]) : undefined;
        if (target !== undefined) {
          throw new Error(
            `flow implemented: ${prUrl} goes into "${pr.baseRefName}", ` +
              `${target.with === "lane" ? `the lane of ${target.task.id}` : "the flow's own branch"}, so it is not flow ${flow.id}'s pull request. ` +
              `Record the one that goes from the flow branch${flow.branch ? ` "${flow.branch}"` : ""} into the base branch${flow.baseBranch ? ` "${flow.baseBranch}"` : ""}.`,
          );
        }
        if (!pr.isDraft) {
          detail += " (warning: PR is not a draft)";
        }
        // Recorded only when the flow does not already name a base. An init
        // that was told where to land stated an INTENT; the pull request states
        // where it currently points, and letting the second overwrite the first
        // would turn a retargeted PR into a passing one — which is the whole
        // thing the recorded base exists to catch.
        if (flow.baseBranch === undefined && typeof pr.baseRefName === "string" && pr.baseRefName !== "") {
          flow.baseBranch = pr.baseRefName;
          detail += ` (base: ${pr.baseRefName})`;
        }
      } else {
        detail += " (tracker unavailable: existence not verified)";
      }

      if (fixOf && flow.pr.url) {
        flow.pr.previous = [...(flow.pr.previous ?? []), { url: flow.pr.url, fixOf: fixOf.trim() }];
        detail += ` (fix-of: ${fixOf.trim()}; previous PR: ${flow.pr.url})`;
      }
      flow.pr.url = prUrl;
      flow.status = "implemented";
      return save(cwd, dir, flow, "implemented", detail);
      });
    },

    async checkComplete({ cwd, id, mergedCommit, confirmToken }): Promise<FlowCompletionCheck> {
      // No lock: the lock is a file, and a check writes nothing. A completion
      // running at the same moment can make this read stale, which is what
      // `updatedAt` on the result is for.
      const { dir, flow } = await load(cwd, id);
      return completionCheck(cwd, dir, flow, mergedCommit ?? undefined, confirmToken);
    },

    async close(input: FlowCloseInput): Promise<FlowState> {
      // Refusal 1: the arguments, before the flow is read or the operator asked.
      const args = parseCloseArguments(input);
      return mutate(input.cwd, input.id, async ({ dir, flow }) => {
        // Refusal 2: terminal statuses, before any gate runs.
        refuse(closeRefusal(flow));
        refuse(await supersededByRefusal(input.cwd, flow.id, args.supersededBy));
        // Refusal 3: a flow that can complete normally is completed, not closed.
        const check = await completionCheck(input.cwd, dir, flow, undefined, undefined);
        refuse(closeRefusal(flow, check));
        const [head, pr] = await Promise.all([
          workingTreeHead(input.cwd),
          args.pr === undefined ? Promise.resolve(undefined) : readClosurePr(deps.tracker, args.pr),
        ]);
        // Refusal 4: no operator yes. A throwing callback (no operator to ask) propagates as is.
        const question = closeQuestion({
          id: flow.id, kind: args.kind, reason: args.reason, gates: check.gates, transition: check.transition,
          head, pr: args.pr ?? null, supersededBy: args.supersededBy, signedBy: args.signedBy,
          earlier: flow.closureHistory?.length,
        });
        const answer = await input.confirm(question, { check, head, pr, tasks: flow.tasks });
        if (!answer) {
          throw new Error(`flow close: the operator did not confirm closing flow ${flow.id}; nothing was written.`);
        }
        const hostQuestion = confirmedHostQuestion("flow close", flow, answer);
        const fromStatus = flow.status;
        const closure: FlowClosure = {
          kind: args.kind,
          reason: args.reason,
          closedAt: now(),
          closedBy: resolveSignerIdentity({ stated: args.signedBy, env: input.signedByEnv, gitIdentity: input.gitIdentity }),
          confirmedVia: answer.confirmedVia,
          operatorWords: answer.operatorWords,
          ...(hostQuestion ? { hostQuestion } : {}),
          fromStatus,
          ...(fromStatus === "blocked" && flow.previousStatus ? { fromPreviousStatus: flow.previousStatus } : {}),
          head,
          ...(pr ? { pr } : {}),
          ...(args.supersededBy !== undefined ? { supersededBy: args.supersededBy } : {}),
          gates: check.gates,
          transition: { allowed: check.transition.allowed, detail: check.transition.detail },
        };
        // Set directly, like `unblock`: no machine edge leads to `closed`.
        flow.status = "closed";
        flow.closure = closure;
        // Desktop reads the top-level field, so a closed flow must not carry it.
        delete flow.previousStatus;
        const detail =
          `${closure.kind} via ${closure.confirmedVia}: ${closure.reason} ` +
          `(from ${fromStatus}; failing gates: ${failingGatesText(closure.gates)}; transition: ${closure.transition.detail})`;
        return save(input.cwd, dir, flow, "closed", detail);
      });
    },

    async reopen(input: FlowReopenInput): Promise<FlowState> {
      const reason = parseReopenReason(input.reason);
      const signedBy = parseSignedBy("flow reopen", input.signedBy);
      return mutate(input.cwd, input.id, async ({ dir, flow }) => {
        refuse(reopenRefusal(flow));
        const closure = flow.closure as FlowClosure; // present: `reopenRefusal` refuses a closed flow without one
        const head = await workingTreeHead(input.cwd);
        const answer = await input.confirm(reopenQuestion({ id: flow.id, closure, reason, head, signedBy, earlier: flow.closureHistory?.length }), closure);
        if (!answer) {
          throw new Error(`flow reopen: the operator did not confirm reopening flow ${flow.id}; nothing was written.`);
        }
        const hostQuestion = confirmedHostQuestion("flow reopen", flow, answer);
        const restored = reopenStatus(closure);
        flow.closureHistory = [...(flow.closureHistory ?? []), { ...closure, ...(hostQuestion ? { reopenHostQuestion: hostQuestion } : {}) }];
        delete flow.closure;
        flow.status = restored;
        if (restored === "blocked" && closure.fromPreviousStatus) {
          flow.previousStatus = closure.fromPreviousStatus;
        }
        const by = resolveSignerIdentity({ stated: signedBy, env: input.signedByEnv, gitIdentity: input.gitIdentity });
        return save(input.cwd, dir, flow, "reopened", reopenDetail({ restored, reason, by, answer, hostQuestion }));
      });
    },

    async complete({
      acceptGates = [],
      reason,
      confirmExceptions,
      cwd,
      id,
      comment,
      mergedCommit,
      signedBy,
      signedByEnv,
      gitIdentity,
      confirmToken,
    }): Promise<FlowCompleteResult> {
      const dir = await resolveFlowDir(cwd, id);
      return withFileLock(flowLockPath(cwd, dir), async () => {
      let flow = await readFlow(cwd, dir);
      // The direct-merge arm of `completionAdmitted`; every other status goes
      // through the state machine's own `→ completing` edge in `transition`.
      if (mergedCommit && flow.status === "in-progress") {
        await assertAcIntact(cwd, dir, flow);
        flow.status = "completing";
        flow = await save(cwd, dir, flow, "completing", `merged commit: ${mergedCommit}`);
      } else {
        flow = await transition(cwd, dir, flow, "completing", "completing");
      }

      // Flow 299 (AC5): from here to the end of this function, every outcome
      // except a dead process leaves the flow in `in-progress` or `done`, never
      // in `completing`. Each gate that can throw is caught and recorded as
      // unevaluable, naming the gate. The failure path returns to `in-progress`
      // without re-checking the criteria (`returnToInProgress`), because a
      // tamper is exactly what it is recording. A dead process is what
      // `flow recover` is for.
      //
      // Flow 364 (AC4): the gates are evaluated by the same function `checkComplete()` calls.
      const { gates, confirmationToken, evaluatedHeadCommit } = await evaluateCompletionGates(
        cwd,
        dir,
        flow,
        mergedCommit ?? undefined,
        confirmToken,
      );

      const exceptionContext = { head: evaluatedHeadCommit ?? null, acChecksum: flow.acChecksum,
        prUrl: flow.pr.url, baseBranch: flow.baseBranch ?? null, mergedCommit: mergedCommit ?? null };
      const selection = selectCompletionExceptions(gates, acceptGates, reason);
      let exceptions: import("./types").CompletionException[] = [];
      let confirmationError: string | undefined;
      if (!selection.ok) {
        confirmationError = selection.error;
      } else if (selection.exceptions.length && !selection.remaining.length) {
        try {
          const decision = await confirmExceptions?.(structuredClone(selection.exceptions), structuredClone(exceptionContext));
          if (!decision || !/^(yes|да|y)$/iu.test(decision.operatorWords.trim()) ||
              !["host-question", "terminal", "shell-card", "desktop-card"].includes(decision.confirmedVia)) {
            confirmationError = "Accepted exceptions require an affirmative operator decision.";
          } else if (decision.confirmedVia === "host-question" && (!decision.hostQuestion ||
              flow.completionAttempts?.some((attempt) => attempt.exceptions?.some((item) =>
                item.hostQuestion?.source === decision.hostQuestion?.source &&
                item.hostQuestion?.ref === decision.hostQuestion?.ref)))) {
            confirmationError = "Host question is missing or already used; ask a fresh question.";
          } else {
            if (decision.confirmedVia === "host-question" && decision.hostQuestion?.questionText !== completionExceptionQuestion(flow.id, selection.exceptions, exceptionContext)) {
              throw new Error("Stale completion question; ask the current question with its HEAD, AC and PR context.");
            }
            const current = await evaluateCompletionGates(cwd, dir, flow, mergedCommit ?? undefined, confirmToken);
            if (current.evaluatedHeadCommit !== evaluatedHeadCommit || JSON.stringify(current.gates) !== JSON.stringify(gates)) {
              confirmationError = "Completion gates changed while the operator answered; ask again with current refusal text.";
            } else {
              exceptions = selection.exceptions.map((item) => ({ ...item, ...decision, at: now() }));
            }
          }
        } catch (error) {
          confirmationError = `Exception confirmation failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (confirmationError) gates.push({ name: "confirmation", status: "fail", detail: confirmationError });
      const passed = selection.ok && !selection.remaining.length && !confirmationError &&
        (!selection.exceptions.length || exceptions.length === selection.exceptions.length);

      // Flow 291, AC4 (review fix): re-check AC intactness HERE, explicitly
      // and caught, before anything below is trusted or written. Every gate
      // above finished before this line; the criteria file can have been
      // edited out-of-band WHILE they ran (gate 1 checked it first, but the
      // health/review/security gates that ran afterward take real time), and
      // that race must not cost the record of what every gate decided. A
      // tamper caught here overrides this attempt to `failed`, naming the
      // tamper, rather than persisting a `passed: true` — or a signature —
      // built on a criteria file that no longer matches what was evaluated.
      const tamperDetail = await acTamperDetail(cwd, dir, flow);
      const recordedGates: GateOutcome[] =
        tamperDetail === undefined
          ? gates
          : [
              ...gates,
              {
                name: "acceptance-criteria",
                status: "fail",
                detail:
                  `acceptance criteria changed after this attempt's gates were evaluated, before it could be ` +
                  `recorded: ${tamperDetail}`,
              },
            ];
      const recordedPassed = tamperDetail === undefined && passed;

      // This attempt's full gate outcomes go on the record — pass or fail,
      // every gate evaluated, not folded into one prose `history` line.
      // Additive and unconditional (not opt-in like
      // `gates.owner`/`gates.review`/`gates.tasks`): a flow.json written
      // before this field existed simply has no `completionAttempts`, and the
      // governance report reads that absence as "not recorded" rather than
      // inferring or backfilling anything about it.
      flow.completionAttempts = [
        ...(flow.completionAttempts ?? []),
        { at: now(), gates: recordedGates, passed: recordedPassed, acChecksum: flow.acChecksum,
          ...(recordedPassed ? { cleanCompletion: exceptions.length === 0, ...(exceptions.length ? { exceptions } : {}) } : {}),
        },
      ];

      // Persisted NOW, independent of the transition below — a plain `save`,
      // not `transition`, so it carries no AC re-check of its own that could
      // throw this record away a second time. Whatever happens next, THIS
      // attempt already reached disk.
      flow = await save(
        cwd,
        dir,
        flow,
        "completion-attempt-recorded",
        tamperDetail !== undefined
          ? `attempt ${flow.completionAttempts.length}: acceptance criteria tampered — ${tamperDetail}`
          : `attempt ${flow.completionAttempts.length}: ${recordedPassed ? "passed" : "failed"}`,
      );
      await deps.afterAttemptRecorded?.(cwd, dir);

      let issueComment: string | null = null;
      let commented = false;

      if (!recordedPassed) {
        const failed = recordedGates.filter((gate) => gate.status === "fail");
        flow = await returnToInProgress(
          cwd,
          dir,
          flow,
          "completion-failed",
          failed.map((gate) => `${gate.name}: ${gate.detail}`).join(" | "),
        );
        return { flow, gates: recordedGates, passed: false, issueComment, commented };
      }

      // Flow 299 (AC5): a passing attempt reaches `done` only over criteria that
      // still match. This check used to be `transition()`'s own, and a throw
      // there left the flow in `completing`. A tamper that lands after the
      // attempt above was recorded is now recorded too, as a SEPARATE failed
      // attempt: the one above did pass its gates, and it is never rewritten.
      // No signature is written and no token is spent.
      const lateTamper = await acTamperDetail(cwd, dir, flow);
      if (lateTamper !== undefined) {
        const lateGates: GateOutcome[] = [
          {
            name: "acceptance-criteria",
            status: "fail",
            detail:
              `acceptance criteria changed after attempt ${flow.completionAttempts?.length ?? 0} was recorded as ` +
              `passing, before the flow could be marked done: ${lateTamper}`,
          },
        ];
        flow.completionAttempts = [
          ...(flow.completionAttempts ?? []),
          { at: now(), gates: lateGates, passed: false, acChecksum: flow.acChecksum },
        ];
        flow = await save(
          cwd,
          dir,
          flow,
          "completion-attempt-recorded",
          `attempt ${flow.completionAttempts.length}: acceptance criteria tampered — ${lateTamper}`,
        );
        flow = await returnToInProgress(cwd, dir, flow, "completion-failed", `acceptance-criteria: ${lateTamper}`);
        return { flow, gates: lateGates, passed: false, issueComment, commented };
      }

      if (mergedCommit && recordedGates.some((gate) => gate.name === "main-merge" && gate.status === "pass")) {
        flow.merged = { commit: mergedCommit, ref: "origin/main", at: now() };
      }
      // Spent only here, on the passing path, immediately before the one write
      // that records the signature and `done` (flow 299, AC3). A token file and
      // flow.json cannot be written atomically together. A process that dies
      // between the two writes leaves a spent token and a flow in `completing`:
      // `flow recover`, then a fresh mint.
      const confirmation =
        confirmationToken !== undefined
          ? await consumeConfirmationToken(cwd, dir, confirmationToken, deps.now())
          : undefined;
      // Append-only completion signature (flow 289, AC4): who signed this
      // completion, when, and what was evaluated (the AC checksum in force,
      // and the commit the gates observed, when one was known). A repeated
      // `complete` call — should this flow ever be reopened and completed
      // again — adds a NEW entry rather than replacing this one.
      const completionIdentity = resolveSignerIdentity({ stated: signedBy, env: signedByEnv, gitIdentity });
      flow.signatures = [
        ...(flow.signatures ?? []),
        {
          at: now(),
          kind: "complete",
          cleanCompletion: exceptions.length === 0,
          ...(exceptions.length ? { exceptions } : {}),
          identity: completionIdentity,
          acChecksum: flow.acChecksum,
          ...(evaluatedHeadCommit ? { headCommit: evaluatedHeadCommit } : {}),
          ...(confirmation ? { confirmation } : {}),
        },
      ];
      // T57 F-001: a `warn` health gate folds to `status: "pass"` (T56,
      // unchanged) but must stay distinguishable from a genuine pass in the
      // record a reader actually sees. `healthWarnNote` is the only place
      // that surfaces it, into the one durable event this branch writes.
      const warnNote = healthWarnNote(recordedGates);
      assertTransition(flow.status, "done");
      flow.status = "done";
      flow = await save(cwd, dir, flow, "done", exceptions.length
        ? `completed with exceptions: ${exceptions.map((item) => `${item.gate}${item.condition ? `:${item.condition}` : ""}: ${item.detail}; reason: ${item.reason}; operator: ${item.operatorWords}`).join(" | ")}`
        : warnNote ? `all gates passed (${warnNote})` : "all gates passed");
      issueComment = buildIssueComment(flow, recordedGates);
      if (comment && flow.source.type === "github-issue" && flow.source.ref && deps.tracker) {
        const ref = deps.tracker.parseRef(flow.source.ref);
        if (ref && (await deps.tracker.detect())) {
          commented = await deps.tracker.comment(ref, issueComment);
        }
      }

      return { flow, gates: recordedGates, passed: true, issueComment, commented };
      });
    },

    async confirmMint({ cwd, id, merged, confirmation, expect }): Promise<FlowConfirmMintResult> {
      const dir = await resolveFlowDir(cwd, id);
      return withFileLock(flowLockPath(cwd, dir), async () => {
        let flow = await readFlow(cwd, dir);
        const refusal = confirmPreconditionError(flow, merged === true);
        if (refusal !== undefined || !flow.acChecksum) {
          throw new Error(refusal ?? `flow confirm: flow ${flow.id}'s acceptance criteria are not frozen.`);
        }
        await assertAcIntact(cwd, dir, flow);
        if (expect !== undefined) {
          const nowTarget = completionTarget({ merged: merged === true, prUrl: flow.pr.url });
          if (flow.acChecksum !== expect.acChecksum || nowTarget !== expect.target) {
            throw new Error(
              `flow confirm: flow ${flow.id}'s ${flow.acChecksum !== expect.acChecksum ? "acceptance criteria" : "completion target"} ` +
                "changed after the confirmation card was shown; no token was minted. Ask for a new card.",
            );
          }
        }
        const criteria = await readAcCriteria(cwd, dir);
        const { token, stored } = await mintConfirmationToken(
          cwd,
          dir,
          {
            flowId: flow.id,
            acChecksum: flow.acChecksum,
            // The target the CLI just showed the operator (security review of
            // PR #661): a later `flow implemented --pr <other>` cannot reuse it.
            target: completionTarget({ merged: merged === true, prUrl: flow.pr.url }),
            ...(confirmation !== undefined
              ? {
                  confirmedVia: confirmation.confirmedVia,
                  confirmationQuote: confirmation.quote,
                  ...(confirmation.pressedBy !== undefined ? { pressedBy: confirmation.pressedBy } : {}),
                  ...(confirmation.pressedAt !== undefined ? { pressedAt: confirmation.pressedAt } : {}),
                }
              : {}),
          },
          { now: deps.now },
        );
        // History names the token by its hash prefix only: the plaintext token
        // exists once, in this function's return value.
        flow = await save(cwd, dir, flow, "confirmation-minted", `token ${stored.tokenRef}, expires ${stored.expiresAt}`);
        return {
          flow,
          token,
          tokenRef: stored.tokenRef,
          mintedAt: stored.mintedAt,
          expiresAt: stored.expiresAt,
          acChecksum: stored.acChecksum,
          confirmedCriteria: criteria.filter((criterion) => Boolean(flow.acConfirmed[criterion])).length,
          totalCriteria: criteria.length,
          target: flow.pr.url ?? null,
        };
      });
    },

    async recover({ cwd, id, reason }): Promise<FlowState> {
      if (!reason?.trim()) {
        throw new Error('flow recover requires --reason "<why the completion was interrupted>"');
      }
      validateSingleLineReason(reason);
      const dir = await resolveFlowDir(cwd, id);
      const lock = flowLockPath(cwd, dir);
      // A running `complete` holds this lock for as long as its gates take.
      // Refuse outright rather than wait: recovering a completion that is still
      // running would race it.
      if (await isLockHeld(lock)) {
        throw new Error(
          `flow recover: flow ${id}'s lock is held. Either a \`flow complete\` is still running, or one was ` +
            `killed less than ~${Math.round(DEFAULT_LOCK_STALE_MS / 1000)}s ago and its lock has not gone stale yet. ` +
            "A crashed completion becomes recoverable once its lock goes stale: retry then. Recovering a completion " +
            "that is still running would race it.",
        );
      }
      return withFileLock(lock, async () => {
        const flow = await readFlow(cwd, dir);
        if (flow.status !== "completing") {
          throw new Error(
            `flow recover: flow ${flow.id} is "${flow.status}", not "completing". Only a completion that was ` +
              "interrupted needs recovering.",
          );
        }
        const lastEvent = flow.history.at(-1);
        const acState = (await acTamperDetail(cwd, dir, flow)) === undefined ? "intact" : "changed since frozen";
        const detail =
          `${reason.trim()} (last event before the interruption: ` +
          `${lastEvent ? `${lastEvent.event} at ${lastEvent.at}` : "none recorded"}; acceptance criteria: ${acState})`;
        // Deliberately `returnToInProgress`, not `transition()`: a changed
        // criteria file is one of the ways a flow got stuck here, and it is
        // reported above, not required away. Every forward transition from
        // `in-progress` still checks the criteria.
        return returnToInProgress(cwd, dir, flow, "completion-recovered", detail);
      });
    },

    async block({ cwd, id, reason }): Promise<FlowState> {
      if (!reason?.trim()) {
        throw new Error('flow block requires --reason "<why>"');
      }
      return mutate(cwd, id, async ({ dir, flow }) => {
        assertTransition(flow.status, "blocked");
        flow.previousStatus = flow.status;
        flow.status = "blocked";
        return save(cwd, dir, flow, "blocked", reason);
      });
    },

    async unblock({ cwd, id }): Promise<FlowState> {
      return mutate(cwd, id, async ({ dir, flow }) => {
        if (flow.status !== "blocked" || !flow.previousStatus) {
          throw new Error("Flow is not blocked.");
        }
        flow.status = flow.previousStatus;
        delete flow.previousStatus;
        return save(cwd, dir, flow, "unblocked", `resumed as ${flow.status}`);
      });
    },

    async renumber({ cwd, ref, to, reason }): Promise<FlowRenumberResult> {
      if (!reason.trim()) {
        throw new Error('flow renumber requires --reason "<why>"');
      }
      if (!/^\d{3}$/.test(to)) {
        throw new Error(`Target flow id must be exactly three digits: got "${to}"`);
      }
      const fromDir = await resolveFlowDir(cwd, ref);
      const from = flowIdOf(fromDir);
      if (from === to) {
        throw new Error(`Flow ${fromDir} already has id ${to}`);
      }

      const scope = await resolveAllocationScope(cwd);
      return withFileLock(scope.lockPath, async () => {
        const dirs = await listFlowDirs(cwd);
        const taken = dirs.filter((dir) => flowIdOf(dir) === to);
        if (taken.length > 0) {
          throw new Error(`Flow id ${to} is already taken by ${taken.join(", ")}`);
        }
        // A number handed out once stays spent: reusing it would make the
        // references in merged PRs and journals ambiguous.
        if ((await reservedIds(scope)).includes(Number(to))) {
          throw new Error(
            `Flow id ${to} was already used in this repository and cannot be reused. ` +
              "Pick a fresh number (see .metaproject/flows/id-map.json).",
          );
        }
        // Flow 384: a number another branch already uses would only move the
        // collision to the next merge.
        const remoteUse = (await knownRemoteFlowDirs(cwd)).find(
          (entry) => flowNumberOfDir(entry.dir) === Number(to),
        );
        if (remoteUse) {
          throw new Error(
            `Flow id ${to} is already used on ${remoteUse.ref} (${safeDirName(remoteUse.dir)}) and cannot be reused. ` +
              "Pick a fresh number.",
          );
        }

        const toDir = `${to}${fromDir.slice(3)}`;
        // Also hold the per-flow lock: a concurrent taskDone/acConfirm resolves
        // the OLD directory and would write flow.json back into the path we
        // just moved away, recreating a half-empty package. The same lock keeps
        // a concurrent `review ingest --flow` out of the packages being rewritten.
        const { flow, reviewRecords } = await withFileLock(flowLockPath(cwd, fromDir), async () => {
          const reviewRecords = await moveFlowDirWithReviewRecords({ cwd, from, to, fromDir, toDir });
          return { flow: await readFlow(cwd, toDir), reviewRecords };
        });
        flow.id = to;
        const at = now();
        await save(cwd, toDir, flow, "renumbered", `${from} -> ${to}: ${reason}`);
        await appendIdMap(cwd, { from, to, fromDir, toDir, at, reason });
        await recordAllocation(scope, { id: to, dir: toDir, at, project: scope.project });
        await recordAllocation(scope, {
          id: from,
          dir: fromDir,
          at,
          project: scope.project,
          retired: true,
        });

        return { flow, from, to, fromDir, toDir, reviewRecords };
      });
    },

    async check({ cwd }): Promise<FlowCheckResult> {
      const issues: FlowCheckResult["issues"] = [];
      const allDirs = await listFlowDirs(cwd);
      // Repo-level rule: two packages sharing a number make every bare-id
      // reference ambiguous, so this is a hard failure like a checksum break.
      for (const [id, group] of groupFlowDirsById(allDirs)) {
        if (group.length < 2) {
          continue;
        }
        for (const dir of group) {
          issues.push({
            flow: dir,
            kind: "duplicate-id",
            message:
              `duplicate flow id ${id}, shared with ${group.filter((other) => other !== dir).join(", ")}` +
              ` — repair with: keryx flow renumber ${dir} --to <free id> --reason "<why>"`,
          });
        }
      }
      // Flow 384: the same rule across clones. A local folder whose number a
      // known remote branch holds under a DIFFERENT folder name is a different
      // flow with the same id; the same name on every ref is just the one flow.
      // Each ref is judged on its own: a branch holding this very folder does not
      // hide another branch that holds the same number under another name.
      // Only a clash with the default branch (main, master, what <remote>/HEAD
      // points at) fails the check: any other remote branch may be stale, cut
      // before a renumbering, and would make every real clone report dozens of
      // false duplicates. Those are warnings; `flow init` still skips their numbers.
      const warnings: FlowCheckResult["warnings"] = [];
      const remoteDirs = await knownRemoteFlowDirs(cwd);
      if (remoteDirs.length > 0) {
        // Indexed once: every ref repeats nearly every folder, so scanning the
        // whole list per local folder is quadratic. Each group keeps ref order.
        const remoteByNumber = new Map<number, RemoteFlowDir[]>();
        for (const entry of remoteDirs) {
          const number = flowNumberOfDir(entry.dir);
          const group = remoteByNumber.get(number);
          if (group) {
            group.push(entry);
          } else {
            remoteByNumber.set(number, [entry]);
          }
        }
        for (const dir of allDirs) {
          const clashes = (remoteByNumber.get(Number(flowIdOf(dir))) ?? []).filter((entry) => entry.dir !== dir);
          const primary = clashes.find((entry) => entry.primary);
          const other = clashes[0];
          if (primary) {
            issues.push({
              flow: dir,
              kind: "duplicate-id",
              message:
                `flow id ${flowIdOf(dir)} is also used on ${primary.ref} by a different flow (${safeDirName(primary.dir)})` +
                ` — repair with: keryx flow renumber ${dir} --to <free id> --reason "<why>"`,
            });
          } else if (other) {
            warnings.push({
              flow: dir,
              kind: "branch-duplicate-id",
              message:
                `flow id ${flowIdOf(dir)} is also used on ${other.ref} by a different flow (${safeDirName(other.dir)});` +
                ` ignore it if that branch is stale, otherwise renumber one of them before it merges`,
            });
          }
        }
      }
      // Flow 384: a folder that is not in HEAD is a warning, never a failure: it
      // is the state every flow is in between `flow init` and its first commit.
      // Flow 565: in `local` mode no folder is meant to be in HEAD, so none is untracked.
      const inHead =
        (await readPackageStorage(cwd)) === "local"
          ? null
          : await flowFoldersInHead(cwd, allDirs).catch(() => {
              // HEAD could not be read: say nothing rather than call every folder untracked.
              return null;
            });
      if (inHead !== null) {
        for (const dir of allDirs) {
          if (!inHead.has(dir)) {
            warnings.push({
              flow: dir,
              kind: "untracked",
              message: `flow folder ${dir} is not committed: commit it in the same PR as the code`,
            });
          }
        }
      }
      for (const dir of allDirs) {
        let flow: FlowState;
        try {
          flow = await readFlow(cwd, dir);
        } catch (error) {
          issues.push({
            flow: dir,
            kind: "structure",
            message: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        if (flow.schemaVersion !== 1 && flow.schemaVersion !== 2) {
          issues.push({ flow: dir, kind: "schema", message: `unknown schemaVersion ${flow.schemaVersion}` });
        }
        // Validate the RAW on-disk flow.json against the published schema
        // (read-only; never writes flow.json — D-02 preserved).
        try {
          const raw: unknown = JSON.parse(await Bun.file(path.join(flowsRoot(cwd), dir, "flow.json")).text());
          const validation = validateAgainstSchemaObject(flowStateSchema(), raw);
          if (!validation.valid) {
            issues.push({
              flow: dir,
              kind: "schema",
              message: `schema: ${validation.errors.map((e) => `${e.path} ${e.message}`).join("; ")}`,
            });
          }
        } catch {
          // A parse failure was already reported by readFlow above.
        }
        for (const file of ["description.md", "context.md", "plan.md", "tasks.md", "acceptance-criteria.md", "journal.md"]) {
          if (!(await pathExists(path.join(flowsRoot(cwd), dir, file)))) {
            issues.push({ flow: dir, kind: "structure", message: `missing ${file}` });
          }
        }
        if (flow.acChecksum && (await pathExists(acPath(cwd, dir)))) {
          const current = await acChecksum(cwd, dir);
          if (current !== flow.acChecksum) {
            // What is observed is a mismatch. "Modified outside task-manager"
            // is one CAUSE of that, and the message used to assert it as the
            // fact. Flow 002 is the counter-example: its criteria file is
            // byte-identical to its first commit and `acChecksum` has never
            // changed since that same commit, yet the recorded value differs —
            // it was sealed against content that predates the squashed 0.1.0
            // import. Nothing was edited, and the report said it was.
            issues.push({
              flow: dir,
              kind: "checksum",
              message:
                "acceptance criteria checksum does not match the file. " +
                "Either the criteria were edited outside `keryx flow ac`, or the recorded " +
                "checksum is stale. `keryx flow ac reseal <id>` distinguishes them: it " +
                "refuses unless git shows the file unchanged since HEAD.",
            });
          }
        }
        if (flow.status === "done" && !flow.pr.url && !flow.merged) {
          issues.push({ flow: dir, kind: "state", message: "done without a recorded PR" });
        }
        // Flow 209 AC6 — `dependsOn`, checked. A dependency naming a task that
        // does not exist, a task depending on itself, and a cycle all produce an
        // ordering that can never be satisfied, and before this every one of
        // them was indistinguishable from "no dependencies declared".
        for (const issue of dependencyIssues(flow.tasks)) {
          issues.push({ flow: dir, kind: "dependency", message: issue.message });
        }
        // Flow 209 AC6 — the attempt counter, checked. `taskDone` now records
        // the attempt a `failed`/`blocked` close implies, so a task carrying one
        // of those dispositions and no attempt at all can only have been written
        // by hand or by a build that predates the wiring. Either way the record
        // says work was tried and holds nothing that was.
        for (const task of flow.tasks) {
          if (task.disposition !== "failed" && task.disposition !== "blocked") {
            continue;
          }
          if ((task.attempts?.count ?? 0) > 0) {
            continue;
          }
          issues.push({
            flow: dir,
            kind: "attempts",
            message:
              `${task.id} is recorded ${task.disposition} with attempts.count 0 — a task that failed without a ` +
              "single recorded attempt describes work nobody can audit. Record what was tried with: " +
              `keryx flow task attempt ${flow.id} ${task.id} --outcome ${task.disposition} --detail "<what happened>"`,
          });
        }
      }
      return { ok: issues.length === 0, issues, warnings };
    },
  };
}

/**
 * `--superseded-by` names another flow of this project, or a URL. Shared by `flow close` and its card, so neither
 * asks the operator about a flow that replaces itself or does not exist.
 */
export async function supersededByRefusal(cwd: string, id: string, supersededBy: string | undefined): Promise<string | undefined> {
  if (supersededBy === undefined || /^https?:\/\/\S+$/i.test(supersededBy)) return undefined;
  const fix = "Give the id of another flow of this project (`keryx flow list`) or a URL; nothing was written.";
  let other: string;
  try {
    other = await resolveFlowDir(cwd, supersededBy);
  } catch (error) {
    return `flow close: --superseded-by "${supersededBy}" names no one flow here (${error instanceof Error ? error.message.split("\n")[0] : String(error)}). ${fix}`;
  }
  return other === (await resolveFlowDir(cwd, id)) ? `flow close: flow ${id} cannot be superseded by itself. ${fix}` : undefined;
}

// Renumbering rewrites a flow's identity, so the old number must stay
// traceable: merged PRs, journals and evidence refs still name it.
async function appendIdMap(cwd: string, entry: FlowIdMapEntry): Promise<void> {
  const file = path.join(flowsRoot(cwd), "id-map.json");
  let entries: FlowIdMapEntry[] = [];
  if (await pathExists(file)) {
    const raw = await readFile(file, "utf8");
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw new Error("expected an array");
      }
      entries = parsed as FlowIdMapEntry[];
    } catch (error) {
      // Never silently drop recorded history — the operator must fix the file.
      // eslint-disable-next-line preserve-caught-error -- Preserve the sanitized public diagnostic without exposing the raw caught value or stack.
      throw new Error(
        `Cannot read ${path.relative(cwd, file)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  entries.push(entry);
  await writeFileAtomic(file, `${JSON.stringify(entries, null, 2)}\n`);
}

/**
 * A gate whose evaluation threw has not passed, and it was never a
 * deliberate skip either (T35 F-005). `GateOutcome.status` has no separate
 * INCOMPLETE value — `"skipped"` is reserved for a gate that intentionally
 * did not run (module disabled, per-package opt-out); the only status that
 * `complete()`'s fold (`gates.every((gate) => gate.status !== "fail")`)
 * treats as blocking is `"fail"`, so an unevaluable gate must use that one.
 * `policies.md`'s "Health и security gate" section states this ordering
 * directly: an established violation is FAIL, a required check that is
 * missing/skipped/unparsed/unfinished is INCOMPLETE, and strict acceptance
 * is PASS-only — INCOMPLETE has no lower bar than FAIL here because this
 * schema does not carry INCOMPLETE as its own value.
 *
 * The detail is a constant naming only the gate. The caught value is never
 * interpolated: a thrown error can carry a filesystem path or file content
 * (a stack frame naming an unreadable file, a parser echoing the bytes it
 * choked on), and `policies.md`'s "Redaction и security scan" section
 * forbids a secret or raw content surviving into an exception/error/detail
 * — the same discipline `src/security/guard.ts`'s constant reason strings
 * already apply one layer down. This detail is written into `flow.json`
 * history and can reach `buildIssueComment`, which may be posted to an
 * external issue tracker, so it gets no exception either.
 *
 * Shared by every gate whose evaluator can throw, so a gate added later
 * reuses this instead of a new catch arm inventing its own (possibly
 * leaking, possibly non-blocking) shape. T45 introduced this for the
 * health/security catch arms; T47 folds the acceptance-criteria and review
 * catch arms into it too — those two already recorded `status: "fail"` on a
 * throw, so only their `detail` shape changes here, from an interpolated
 * (and therefore potentially leaking) error message to this same constant.
 */
function unevaluableGate(
  name:
    | "acceptance-criteria"
    | "review"
    | "health"
    | "security"
    | "confirmation"
    | "main-merge"
    | "pull-request"
    | "base-branch"
    | "folder-committed",
): GateOutcome {
  return {
    name,
    status: "fail",
    detail: `${name} gate could not be evaluated; treated as failed, not skipped`,
  };
}

/**
 * Fold the health module's `GateStatus` (`"pass" | "warn" | "incomplete" |
 * "fail"`, `src/health/types.ts`) into `GateOutcome`'s narrower 3-valued
 * status (`"pass" | "fail" | "skipped"` — no separate INCOMPLETE/WARN
 * member, see `unevaluableGate`'s doc comment above). Exhaustive over the
 * vocabulary, default arm on the blocking side, mirroring `gateExitCode`
 * (`src/health/service.ts`), `runExitCode` (`src/commands/health.ts`),
 * `isPassGate` (`src/commands/security.ts`) and `securityFlowGate`'s switch
 * (`src/security/guard.ts`) in shape only — this stays health's own
 * vocabulary, no cross-module import (T39 F-001).
 *
 * `incomplete` — a REQUIRED source unavailable, execution-failed or
 * parse-failed (`computeGate`, `src/health/gate.ts:58-63`) — blocks
 * unconditionally: it is ranked strictly above `warn` in `computeGate`'s own
 * `RANK` table and in `policies.md`'s FAIL > INCOMPLETE > PASS ordering, and
 * neither `gateExitCode` nor `runExitCode` ever exits 0 for it. This is the
 * exact fallthrough F-001 named: the previous two-way fold treated anything
 * that was not `"fail"` as passing, so `incomplete` (and `warn`, and any
 * unrecognized value) was recorded `pass` and let completion succeed on
 * evidence policies.md calls INCOMPLETE, not PASS.
 *
 * `warn` folds to `pass` — a deliberate decision, not a mechanical default.
 * Both health CLI surfaces exit 0 for `warn` unless an explicit
 * `--strict`/`--strict-warn` opt-in is passed, and `flow complete()` has no
 * strict-mode flag of its own to opt into (`deps.healthGate`'s real wiring,
 * `src/commands/flow.ts`, calls `.gate({ cwd, wholeProject: true })` with no `strictWarn`), so
 * blocking on `warn` here would silently adopt the strictest sibling
 * behavior for every flow with no way to opt out — stopping flows that
 * legitimately complete today, which the dispatch that produced this fix
 * named as worse than the defect being repaired. `policies.md`'s "Optional
 * skip shows a warning and is not signed as passed" is about an optional
 * source being skipped (a `reasons` entry `computeGate` already emits
 * without escalating `status`), not about every `warn` blocking completion.
 * `detail` keeps naming the underlying status (`"health gate: warn"`, not
 * `"health gate: pass"`) so the two are not the same string — but this
 * function only ever returns an in-memory `GateOutcome`. Neither `flow.json`
 * history nor `buildIssueComment` reads `detail` on the passing path by
 * itself (T57 F-001: before that fix, both wrote a fixed "pass" regardless
 * of `detail`, and a warned completion's stored record and published comment
 * were byte-identical to a genuine pass). `healthWarnNote`, defined below, is
 * the thing that actually carries this `detail` into the `"done"` transition
 * note and into `buildIssueComment`'s health line — read it, not this
 * comment, for what a reader of `flow.json` or the published comment sees.
 *
 * An unrecognized value (a future `GateStatus` member, or a non-conforming
 * dependency — this call site's own type, `{ status: string; reasons:
 * string[] }`, is untyped on purpose, matching `FlowServiceDeps.healthGate`)
 * reuses the shared `unevaluableGate("health")` constant rather than
 * interpolating the unrecognized string into a detail that reaches
 * `flow.json` history and `buildIssueComment`.
 */
function healthGateOutcome(health: { status: string; reasons: string[] }): GateOutcome {
  switch (health.status) {
    case "pass":
    case "warn":
      return { name: "health", status: "pass", detail: `health gate: ${health.status}` };
    case "fail":
      return { name: "health", status: "fail", detail: health.reasons.join("; ") || "health gate failed" };
    case "incomplete":
      return {
        name: "health",
        status: "fail",
        detail: health.reasons.join("; ") || "health gate incomplete",
      };
    default:
      return unevaluableGate("health");
  }
}

/**
 * T57 F-001's fix: the one place a `warn` completion's distinguishing detail
 * actually reaches a reader of `flow.json` or the published issue comment.
 * `healthGateOutcome`'s pass arm produces exactly two literal `detail`
 * strings — `"health gate: pass"` (a clean pass) or `"health gate: warn"` (a
 * folded warn) — so the `!==` comparison below is exact, not a text-pattern
 * guess. Returns `null` for a clean pass (both call sites then fall back to
 * their pre-fix, byte-identical behavior) and the health gate's own `detail`
 * otherwise.
 *
 * Scoped to the `health` gate on purpose, not every gate's `detail`: it is
 * the only gate whose vocabulary admits a passing-but-not-clean state today.
 * `tasks`/`pull-request`/`main-merge`/`acceptance-criteria` have no such
 * value, and `FlowServiceDeps.securityGate`'s declared return type is
 * `"pass" | "fail" | "skipped"` — no `"warn"` equivalent. Joining every
 * gate's `detail` into the passing path (mirroring the failing path's
 * `failed.map((gate) => \`${gate.name}: ${gate.detail}\`)` at the `else`
 * branch below) would also expose `review`'s `verdict.detail`, built in
 * `review-gate.ts` — a file outside this module's ownership that a sibling
 * task already flagged as carrying at least one accepted, unfixed path where
 * a caught error's message can reach a gate's `detail` without going through
 * a `throw` this file's own `try`/`catch` would guard
 * (`review-gate.ts`'s `readReviewGateConfig`; see T47's implementation
 * report, "Out of scope, flagged"). The failing path already accepts that
 * risk for a *failed* gate's detail (unchanged by this task); widening a
 * *passing* gate's detail into the published comment for every gate, not
 * just the one gate this task actually needed to fix, would be new exposure
 * this task was not scoped to audit.
 */
function healthWarnNote(gates: GateOutcome[]): string | null {
  const health = gates.find((gate) => gate.name === "health");
  return health && health.detail !== "health gate: pass" ? health.detail : null;
}

/**
 * The task gate (flow 201, AC1-AC3).
 *
 * Opt-in per package: `gates.tasks` is written by `flow init`, so every flow
 * created after the gate landed is covered and no historical package is
 * retroactively invalidated. A package without the flag yields `skipped` —
 * visible in the gate list rather than silently absent, because an invisible
 * non-gate is exactly what let 34 unfinished tasks through.
 */
function taskGate(flow: FlowState): GateOutcome {
  if (!flow.gates?.tasks) {
    return {
      name: "tasks",
      status: "skipped",
      detail:
        "task gate not enabled for this package (created before the gate); " +
        "flows created by this keryx version opt in automatically",
    };
  }
  const verdict = evaluateTaskGate(flow.tasks);
  if (verdict.passed) {
    return {
      name: "tasks",
      status: "pass",
      detail: `${verdict.total} task(s) terminal`,
    };
  }
  const reasons: string[] = [];
  if (verdict.open.length > 0) {
    // Flow 211, AC8 — name the generated rows nobody touched separately from
    // the flow's own open work. Same verdict either way (both are `open`, both
    // fail); the difference is that an operator reading this can tell four
    // untouched placeholders from four abandoned tasks, and is handed the
    // command that closes them. That is the whole "clean them up" mechanism:
    // it makes the debt visible and cheap, and leaves the judgement — the
    // `--reason` — to whoever is accountable for it.
    reasons.push(`not done: ${verdict.open.join(", ")}`);
    const byId = new Map(flow.tasks.map((task) => [task.id, task]));
    const untouched = verdict.open.filter((id) => {
      const task = byId.get(id);
      return task !== undefined && isUntouchedScaffold(task);
    });
    if (untouched.length > 0) {
      reasons.push(
        `never started since \`flow init\` generated them: ${untouched.join(", ")} ` +
          "(nothing closes these on a timer — close each with a stated reason: " +
          `keryx flow task done ${flow.id} ${untouched[0]} --disposition skipped --reason "<why this flow did not need it>")`,
      );
    }
  }
  if (verdict.failed.length > 0) {
    reasons.push(`failed: ${verdict.failed.join(", ")}`);
  }
  if (verdict.unreasonedSkips.length > 0) {
    reasons.push(
      `skipped without a recorded reason: ${verdict.unreasonedSkips.join(", ")} ` +
        '(use: keryx flow task done <id> <Tn> --disposition skipped --reason "<why>")',
    );
  }
  if (verdict.blocked.length > 0) {
    reasons.push(
      `blocked: ${verdict.blocked.join(", ")} ` +
        "(a blocked task did not get done; resolve it, or close it as skipped with a reason)",
    );
  }
  if (verdict.unknownDisposition.length > 0) {
    reasons.push(
      `unrecognised disposition: ${verdict.unknownDisposition.join(", ")} ` +
        "(expected completed | blocked | failed | skipped)",
    );
  }
  return { name: "tasks", status: "fail", detail: reasons.join("; ") };
}

/**
 * The owner gate (flow 289, AC5). Opt-in per package: `gates.owner` is
 * written by `flow init`, so every flow created after this change is covered
 * and no historical package is retroactively invalidated — the same shape as
 * `taskGate` above. A package that opted in fails with a named reason while
 * no owner is set, and passes once one is; the owner's presence alone is what
 * this gate checks — it makes no claim about who set it (see `Identity`).
 */
function ownerGate(flow: FlowState): GateOutcome {
  if (!flow.gates?.owner) {
    return {
      name: "owner",
      status: "skipped",
      detail:
        "owner gate not enabled for this package (created before the gate); " +
        "flows created by this keryx version opt in automatically",
    };
  }
  if (!flow.owner?.value) {
    return {
      name: "owner",
      status: "fail",
      detail: 'no owner set; run `keryx flow owner set <id> --owner "<name>" --reason "<why>"`',
    };
  }
  return { name: "owner", status: "pass", detail: `owner: ${flow.owner.value}` };
}

/**
 * The folder-committed gate (flow 384). Opt-in per package: `gates.folderCommitted`
 * is written by `flow init`, so flows created from 0.3.53 on are covered and no
 * earlier package is retroactively failed (it reports `skipped`). Passes when the
 * flow folder's `flow.json` is in `HEAD`; fails with the command that fixes it
 * when it is not; `skipped` outside a git repository, where there is no HEAD to
 * read.
 */
async function folderCommittedGate(cwd: string, dir: string, flow: FlowState): Promise<GateOutcome> {
  const folderCommitted = flow.gates?.folderCommitted;
  // 1. No flag: a package older than the gate.
  if (folderCommitted === undefined) {
    return {
      name: "folder-committed",
      status: "skipped",
      detail:
        "folder-committed gate not enabled for this package (created before the gate); " +
        "flows created by this keryx version opt in automatically",
    };
  }
  // 2. Flag `false` (flow 565): the package was created local; nothing to commit.
  if (folderCommitted === false) {
    return { name: "folder-committed", status: "skipped", detail: FOLDER_LOCAL_DETAIL };
  }
  // 3. Not a git repository: there is no HEAD to read.
  const committed = await flowFoldersInHead(cwd, [dir]);
  if (committed === null) {
    return { name: "folder-committed", status: "skipped", detail: "not a git repository; nothing to compare the flow folder with" };
  }
  // 4. Committed.
  if (committed.has(dir)) {
    return { name: "folder-committed", status: "pass", detail: `${dir} is committed in HEAD` };
  }
  const ignored = await isFlowFolderIgnored(cwd, dir);
  const local = (await readPackageStorage(cwd)) === "local";
  // 5. Local mode now, and git confirms the folder is ignored: a package from before the switch.
  if (local && ignored) {
    return {
      name: "folder-committed",
      status: "skipped",
      detail: `${FOLDER_LOCAL_DETAIL} (package created before local mode)`,
    };
  }
  // 6. Ignored in committed mode: `git add` would be refused, so name the real ways out.
  if (ignored && !local) {
    return {
      name: "folder-committed",
      status: "fail",
      detail:
        `${dir}${FOLDER_IGNORED_MARKER}, so it cannot be committed. Either set flow.package_storage to "local" ` +
        "in .metaproject/tasks.config.json, or close the flow with keryx flow close",
    };
  }
  // 7. Not ignored and not committed.
  return {
    name: "folder-committed",
    status: "fail",
    detail:
      `${FOLDER_UNCOMMITTED_PREFIX}${dir} is not committed. Commit it (git add .metaproject/flows/${dir} && git commit) ` +
      "in the PR that carries the code, then run flow complete again",
  };
}

/**
 * Why `flow confirm` must refuse this flow before anything is shown or typed,
 * or undefined (flow 299, AC1). Pure, so the CLI can refuse before it asks
 * for the challenge. `confirmMint` repeats it under the lock and adds the
 * criteria-file check, which needs the disk.
 */
export function confirmPreconditionError(
  flow: Pick<FlowState, "id" | "status" | "gates" | "acChecksum">,
  merged: boolean,
): string | undefined {
  const confirmable = flow.status === "implemented" || (flow.status === "in-progress" && merged);
  if (!confirmable) {
    return (
      `flow confirm: flow ${flow.id} is "${flow.status}". A completion can be confirmed only when the flow is ` +
      '"implemented", or "in-progress" with --merged for a direct-merge completion.'
    );
  }
  if (!flow.gates?.confirmation) {
    return (
      `flow confirm: flow ${flow.id} does not require a confirmation token, so \`flow complete\` would ignore one. ` +
      "A flow opts in when it is created: `keryx flow init --require-confirmation`, or " +
      "`completion.require_confirmation: true` in .metaproject/tasks.config.json."
    );
  }
  if (!flow.acChecksum) {
    return `flow confirm: flow ${flow.id}'s acceptance criteria are not frozen, so there is nothing fixed to confirm.`;
  }
  return undefined;
}

/** Throws a refusal that a pure check returned; does nothing when there is none. */
function refuse(refusal: string | undefined): void {
  if (refusal !== undefined) throw new Error(refusal);
}

/** The criteria-changed message, or undefined when the file still matches its checksum. */
async function acTamperDetail(cwd: string, dir: string, flow: FlowState): Promise<string | undefined> {
  try {
    await assertAcIntact(cwd, dir, flow);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The confirmation gate (flow 299, AC2). Opt-in per flow: `gates.confirmation`
 * is written only when a flow asks for it at creation, so every other flow,
 * including every pre-existing one, reports `skipped`. An opted-in flow
 * passes only with a valid, unexpired, unspent token bound to this flow and
 * its current criteria checksum. The pass detail says what the token proves
 * and what it does not.
 */
async function confirmationGate(
  cwd: string,
  dir: string,
  flow: FlowState,
  token: string | undefined,
  target: string,
  now: Date,
): Promise<{ outcome: GateOutcome; stored?: StoredConfirmationToken }> {
  if (!flow.gates?.confirmation) {
    return {
      outcome: {
        name: "confirmation",
        status: "skipped",
        detail:
          "confirmation gate not enabled for this flow; a flow opts in at creation with " +
          "`flow init --require-confirmation` or `completion.require_confirmation: true`",
      },
    };
  }
  const check = await checkConfirmationToken(
    cwd,
    dir,
    { flowId: flow.id, acChecksum: flow.acChecksum, target },
    token,
    now,
  );
  if (!check.ok) {
    return {
      outcome: { name: "confirmation", status: "fail", detail: `${check.reason}: ${describeConfirmationFailure(check.reason, flow.id)}` },
    };
  }
  return {
    outcome: {
      name: "confirmation",
      status: "pass",
      detail:
        `terminal token ${check.stored.tokenRef}, minted ${check.stored.mintedAt} for this criteria checksum ` +
        "(an interactive confirmation step, not proof of who ran it)",
    },
    stored: check.stored,
  };
}

/** Why a freeze cannot happen now (status transition, then real criteria), or undefined. One predicate for `freeze` and `freezePrecondition`. */
async function freezeBlocker(cwd: string, dir: string, status: FlowStatus): Promise<string | undefined> {
  try {
    assertTransition(status, "ready");
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const criteria = await readAcCriteria(cwd, dir);
  if (criteria.length === 0 || (criteria.length === 1 && (await isPlaceholderAc(cwd, dir)))) {
    return "Cannot freeze: acceptance-criteria.md must contain at least one real `- ACn:` criterion.";
  }
  return undefined;
}

/** Read-only: would `freeze` get past its own checks? Never writes. A read failure answers not ok. */
export async function freezePrecondition(input: {
  cwd: string;
  id: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const dir = await resolveFlowDir(input.cwd, input.id);
    const flow = await readFlow(input.cwd, dir);
    const reason = await freezeBlocker(input.cwd, dir, flow.status);
    return reason === undefined ? { ok: true } : { ok: false, reason };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

async function isPlaceholderAc(cwd: string, dir: string): Promise<boolean> {
  const content = await Bun.file(acPath(cwd, dir)).text();
  return content.includes("<replace with a hard, verifiable criterion");
}

function buildIssueComment(flow: FlowState, gates: GateOutcome[]): string {
  const done = flow.tasks.filter((task) => task.status === "done");
  // T57 F-001: every gate but `health` renders exactly as before
  // (`name: status`). `health` renders its own distinguishing detail instead
  // of `status` when it is not a clean pass, so a `warn` completion's
  // published comment says so instead of the indistinguishable "health:
  // pass" every completion used to publish. See `healthWarnNote`'s doc
  // comment for why this stays scoped to `health` alone.
  const warnNote = healthWarnNote(gates);
  const gateLine = gates
    .map((gate) => (gate.name === "health" && warnNote ? warnNote : `${gate.name}: ${gate.status}`))
    .join(", ");
  return [
    `Flow ${flow.id} (${flow.title}) is complete${flow.signatures?.at(-1)?.cleanCompletion === false ? " with exceptions" : ""}.`,
    ...(flow.signatures?.at(-1)?.exceptions ?? []).map((item) => `- Accepted exception: ${formatCompletionException(item)}; operator: ${item.operatorWords}`),
    "",
    `- Draft PR: ${flow.pr.url ?? "n/a"}`,
    ...(flow.merged ? [`- Main merge: ${flow.merged.commit} contained in ${flow.merged.ref}`] : []),
    `- Tasks: ${done.length}/${flow.tasks.length} done`,
    `- Acceptance criteria: ${Object.keys(flow.acConfirmed).length} confirmed`,
    `- Gates: ${gateLine}`,
  ].join("\n");
}

/**
 * Did the merge land on the branch this flow was told to target?
 *
 * The gate's condition 3 already compares CONTENT — it asks whether the tree
 * the reviewers read is the tree that merged, falling back to tree equality
 * where squash breaks ancestry — so the canonical wrong-target merge is
 * already caught: a branch cut from `feature/x` and merged to `main` produces
 * a different tree and is refused. This condition exists for what content
 * cannot separate: two targets that have CONVERGED, where a squash onto either
 * yields the same tree and nothing recorded which one was meant.
 *
 * `review-pr-feedback --fix` makes precisely that shape. It cuts a branch from
 * another pull request's head and must land back inside that pull request,
 * because the point is for the fix to be in the diff the reviewer is reading.
 * Landing it elsewhere leaves their diff unchanged while the run replies
 * "acted-on, fixed in <sha>" to every reviewer — a change nobody reviewed,
 * reported as success, with a durable record saying otherwise.
 *
 * THREE states, and they stay three:
 *   - `not recorded` — the flow never named a base. Neither a pass nor a
 *     failure, because plenty of flows legitimately never name one, and
 *     collapsing this into `pass` is how a condition stops meaning anything.
 *   - `unobserved` — a base is recorded but could not be resolved. FAILS, per
 *     the module's rule that a condition nobody could observe has not passed.
 *     The message names the tracker or the ref, not the flow, because that is
 *     what the operator has to go and fix.
 *   - `pass`/`violated` — the base resolved and the merge either is or is not
 *     contained in it.
 */
export async function baseBranchCondition(
  cwd: string,
  flow: { baseBranch?: string | undefined },
  mergedCommit: string | undefined,
  prBase: string | null | undefined,
  containedIn: (cwd: string, commit: string, ref: string) => Promise<boolean | null>,
): Promise<GateOutcome> {
  const recorded = flow.baseBranch;
  if (recorded === undefined || recorded.trim() === "") {
    return {
      name: "base-branch",
      status: "skipped",
      detail:
        "not recorded: this flow never named a base branch, so there is nothing to compare the merge against. Not a pass — `keryx flow init --base <branch>` or `flow implemented --pr <url>` records one.",
    };
  }

  if (mergedCommit !== undefined) {
    const contained = await containedIn(cwd, mergedCommit, `origin/${recorded}`);
    if (contained === null) {
      return {
        name: "base-branch",
        status: "fail",
        detail: `unobserved: origin/${recorded} could not be resolved, so whether ${mergedCommit} landed there is unknown. Fetch the remote (\`git fetch origin ${recorded}\`) and re-run; an unresolvable base is not a passing one.`,
      };
    }
    return contained
      ? {
          name: "base-branch",
          status: "pass",
          detail: `${mergedCommit} is contained in origin/${recorded}, the base this flow recorded`,
        }
      : {
          name: "base-branch",
          status: "fail",
          detail: `violated: this flow recorded base ${recorded}, but ${mergedCommit} is not contained in origin/${recorded}. The merge landed somewhere else.`,
        };
  }

  // No merge commit: the pull request is the only evidence of where this is
  // headed, and a retargeted PR is exactly what the recorded intent catches.
  if (prBase === undefined || prBase === null || prBase === "") {
    return {
      name: "base-branch",
      status: "fail",
      detail: `unobserved: this flow recorded base ${recorded}, but the tracker did not report the pull request's base. An unread base is not a matching one.`,
    };
  }
  return prBase === recorded
    ? {
        name: "base-branch",
        status: "pass",
        detail: `the pull request targets ${prBase}, the base this flow recorded`,
      }
    : {
        name: "base-branch",
        status: "fail",
        detail: `violated: this flow recorded base ${recorded}, but the pull request now targets ${prBase}. It was retargeted after the base was recorded.`,
      };
}

/** Whether `commit` is contained in `ref`, or null when the ref cannot be resolved. */
async function commitContainedIn(cwd: string, commit: string, ref: string): Promise<boolean | null> {
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) {
    return null;
  }
  const resolved = Bun.spawn(["git", "rev-parse", "--verify", `${ref}^{commit}`], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
  if ((await resolved.exited) !== 0) {
    return null;
  }
  const process = Bun.spawn(["git", "merge-base", "--is-ancestor", commit, ref], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
  return (await process.exited) === 0;
}

async function verifyCommitOnMain(
  cwd: string,
  commit: string,
): Promise<{ status: "pass" | "fail"; detail: string }> {
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) {
    return { status: "fail", detail: "merged commit must be a hexadecimal Git commit id" };
  }
  const process = Bun.spawn(["git", "merge-base", "--is-ancestor", commit, "origin/main"], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
  const exitCode = await process.exited;
  return exitCode === 0
    ? { status: "pass", detail: `${commit} is contained in origin/main` }
    : { status: "fail", detail: `${commit} is not contained in origin/main` };
}

/**
 * Is `criterion` already one of the acceptance criteria this flow has frozen?
 *
 * A read-only question the CLI layer (`commands/flow.ts`'s `flow ac update`)
 * asks BEFORE calling {@link FlowService.acUpdate | acUpdate}, purely to know
 * which word to print afterward — "rewritten" for an existing criterion,
 * "appended" for a new one. `acUpdate` re-derives this same fact internally
 * regardless of what the caller believed going in, so this exists only for
 * the caller's own printed text, not as a second source of truth `acUpdate`
 * depends on.
 *
 * Exported from `service.ts` — not a bare `../flow/store` re-import — because
 * `store.ts` is this owner's internal storage layer, and a client/adapter
 * module reaching past this facade for it is exactly the
 * `client-imports-core-internal` bypass `import-policy.live.test.ts` caps and
 * ratchets down: `flow` already has a facade, so there is no reason for
 * `commands/flow.ts` to import `readAcCriteria`/`resolveFlowDir` directly.
 *
 * Normalizes `criterion` through {@link validateCriterionName} — the SAME
 * function `acUpdate` itself validates `--criterion` with (trim, then
 * uppercase, then check the `AC\d+` shape) — rather than re-deriving a
 * second, slightly different normalization here. The bug this replaced:
 * `input.criterion.toUpperCase()` alone left a caller-supplied `" AC3 "`
 * padded with whitespace, which never matched any entry of `known` (always
 * clean, e.g. `"AC3"`), so an already-frozen AC3 was reported "appended"
 * instead of "rewritten" whenever the flag's value carried incidental
 * whitespace. Asking the service for the same normalization it uses
 * internally, instead of copying the trim-then-uppercase rule a second time,
 * is what keeps this from drifting from `acUpdate` again.
 */
export async function acCriterionKnown(input: { cwd: string; id: string; criterion: string }): Promise<boolean> {
  const normalized = validateCriterionName(input.criterion);
  const dir = await resolveFlowDir(input.cwd, input.id);
  const known = await readAcCriteria(input.cwd, dir);
  return known.includes(normalized);
}
