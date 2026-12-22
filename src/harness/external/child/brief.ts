// The brief a managed child is started with (specification §5.1, §5.7): its
// validation, and its rendering together with the report contract into the
// text of the child's first prompt (AC27, AC28).

import type { JsonSchema } from "../../../gdskills/contracts";
import { CHILD_CONTRACT_VERSION, checkChildContract, duplicateIds, type ChildTask, type ContractCheck } from "./contract";

/**
 * Validate a brief: the `child-task` schema, a known `contract_version`, and
 * acceptance-criterion ids that are unique (every report answers each by id, so
 * two criteria under one id could never both be answered).
 *
 * A failure is what a managed start refuses with `invalid-brief`, errors attached.
 */
export async function validateBrief(value: unknown): Promise<ContractCheck<ChildTask>> {
  const checked = await checkChildContract<ChildTask>("child-task", value);
  if (!checked.ok) return checked;
  const dup = duplicateIds(checked.value.acceptance_criteria.map((c) => c.id));
  if (dup.length > 0) {
    return { ok: false, errors: dup.map((id) => `$.acceptance_criteria: id ${id} is used by more than one criterion`) };
  }
  return checked;
}

/**
 * The brief as keryx sends it: `context.base_commit` is filled by keryx with
 * the commit the child's worktree starts from, whatever the parent wrote there
 * (the schema says the field is keryx's). `null` removes it, for a child that
 * runs in the session's own directory.
 */
export function stampBaseCommit(brief: ChildTask, baseCommit: string | null): ChildTask {
  const { base_commit: _ignored, ...context } = brief.context ?? {};
  const next = baseCommit === null ? context : { ...context, base_commit: baseCommit };
  if (Object.keys(next).length === 0) {
    const { context: _dropped, ...rest } = brief;
    return rest;
  }
  return { ...brief, context: next };
}

/** What the first prompt needs besides the brief. */
export interface FirstPromptInput {
  readonly brief: ChildTask;
  /** The shipped `child-report` schema, rendered verbatim into the prompt. */
  readonly reportSchema: JsonSchema;
  /** The child's name in the session (`claude-1`), when known. */
  readonly childName?: string;
}

/**
 * Render the first prompt of a child: the brief as labelled sections, then the
 * report contract (the rules a report must keep, the criterion ids it must
 * answer, and the full report schema). Deterministic: the same input renders
 * the same text, so a test and a recorded run can compare it.
 */
export function renderFirstPrompt(input: FirstPromptInput): string {
  const { brief } = input;
  const out: string[] = [];
  const who = input.childName === undefined ? "a managed child agent" : `managed child agent ${input.childName}`;
  out.push(`You are ${who} of a keryx session, working as ${article(brief.role)} ${brief.role}.`);
  out.push("You work headless, one turn at a time. Each turn ends with a report; keryx reads it and either tells you to continue or hands it to the agent that started you.");
  out.push("");
  out.push(`# Task: ${brief.title}`);
  out.push("");
  out.push("## Objective");
  out.push(brief.objective);
  out.push("");
  out.push("## Acceptance criteria");
  for (const c of brief.acceptance_criteria) {
    out.push(`- ${c.id}: ${c.text}${c.check === undefined ? "" : ` (check: \`${c.check}\`)`}`);
  }
  const scope = brief.scope;
  if (scope && ((scope.paths_in?.length ?? 0) > 0 || (scope.paths_out?.length ?? 0) > 0)) {
    out.push("");
    out.push("## Scope");
    if (scope.paths_in?.length) out.push(`Work in: ${scope.paths_in.join(", ")}`);
    if (scope.paths_out?.length) out.push(`Do not change (a directory covers everything under it): ${scope.paths_out.join(", ")}`);
  }
  const context = brief.context;
  if (context && (context.files_to_read?.length || context.notes || context.base_commit)) {
    out.push("");
    out.push("## Context");
    if (context.base_commit) out.push(`Your worktree starts at commit ${context.base_commit}.`);
    if (context.files_to_read?.length) out.push(`Read first: ${context.files_to_read.join(", ")}`);
    if (context.notes) out.push(context.notes);
  }
  if (brief.constraints?.length) {
    out.push("");
    out.push("## Constraints");
    for (const c of brief.constraints) out.push(`- ${c}`);
  }
  out.push("");
  out.push("## Deliverable");
  out.push(`${DELIVERABLE_TEXT[brief.deliverable.kind]}${brief.deliverable.description ? ` ${brief.deliverable.description}` : ""}`);
  if (brief.verification?.length) {
    out.push("");
    out.push("## Verification");
    out.push("Run these before you report DONE, and list each in `verification` with its outcome. A command you cannot run is reported as `not_run` with the reason.");
    for (const v of brief.verification) out.push(`- \`${v.command}\`${v.required === false ? " (optional)" : ""}`);
  }
  out.push("");
  out.push("## When to end a turn");
  out.push(CHECKPOINT_TEXT[brief.reporting.checkpoint]);
  out.push("");
  out.push(renderReportContract(brief.acceptance_criteria.map((c) => c.id), input.reportSchema));
  return out.join("\n");
}

/**
 * The report contract alone: the rules, the criterion ids, and the schema.
 * Part of every first prompt; also usable on its own where a later prompt has
 * to restate it.
 */
export function renderReportContract(criterionIds: readonly string[], reportSchema: JsonSchema): string {
  return [
    "## Report contract",
    "End every turn with exactly one JSON object that validates against the schema below, and nothing after it. Put it in a ```json fenced block.",
    `- \`contract_version\` is "${CHILD_CONTRACT_VERSION}".`,
    `- \`acceptance\` has exactly one entry for each criterion, by id: ${criterionIds.join(", ")}.`,
    "- `status`: IN_PROGRESS for a checkpoint with more work planned; NEEDS_CONTEXT when you cannot go on without answers (ask them in `questions`); BLOCKED when something the parent must remove stops you (say what in `blockers`); DONE, DONE_WITH_CONCERNS or FAILED when the work is finished, and then `next` is empty.",
    "- DONE only when every criterion is `met` or `not_applicable`.",
    "- Name every file you changed in this turn in `changed_files`; keryx checks it against the worktree. Do not commit: keryx commits your changes after the turn.",
    "- The report is your claim; keryx measures the worktree itself and keeps the two apart.",
    "",
    "```json",
    JSON.stringify(reportSchema, null, 2),
    "```",
  ].join("\n");
}

const DELIVERABLE_TEXT: Record<ChildTask["deliverable"]["kind"], string> = {
  branch: "Changes in your worktree. keryx commits them to your branch after each turn; do not commit, push, tag or publish anything yourself.",
  findings: "A list of findings in the report's `findings`.",
  answer: "A written answer, in the report's `summary` and `done`.",
  report: "A written report with evidence, in the report's `summary`, `done` and the evidence of each criterion.",
};

const CHECKPOINT_TEXT: Record<ChildTask["reporting"]["checkpoint"], string> = {
  on_completion: "End a turn only when the work is done or you are stuck.",
  per_criterion: "End a turn after each acceptance criterion you finish, and when the work is done or you are stuck.",
  per_step: "End a turn after each step of your own plan, and when the work is done or you are stuck.",
};

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}
