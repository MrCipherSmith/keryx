import { DEFAULT_TASKS } from "./default-tasks";
import { OUTCOME_HINT } from "./description-intent";
import { renderOriginBullets, type FlowOrigin } from "./origin";

/**
 * `origin` is the requested origin, accepted or not: the template keeps the
 * human's words even when the evidence rule leaves the recorded origin
 * `unknown`. Without it the Outcome criteria section holds the plain hint.
 */
export function renderDescription(title: string, source: string, origin?: FlowOrigin | undefined): string {
  const outcome = origin === undefined ? OUTCOME_HINT : renderOriginBullets(origin).join("\n");
  return `# ${title}

Status: draft (flow-init skill formalizes this)
Source: ${source}

## Problem

Describe the problem precisely: what is broken/missing, for whom, and why now.

## Expected Outcome

What must be true when this flow is done.

## Outcome criteria

${outcome}

## Out of Scope

Explicitly excluded work.
`;
}

export function renderPlan(): string {
  return `# Implementation Plan

Status: draft (flow-init skill fills this after context and brainstorm)

## Approach

Chosen approach and why (link brainstorm alternatives if any).

## Steps

1. ...

## Risks

- ...
`;
}

/**
 * The `tasks.md` that ships in a fresh flow package.
 *
 * The table is rendered FROM {@link DEFAULT_TASKS} rather than typed out
 * beside it. Hand-maintained, the two drifted: `flow.json` carried
 * `T4 Self-review and prepare draft PR` while this table claimed
 * `T4 Review, fix findings, and prepare PR`, so every package documented a
 * task it did not contain. One list means the document cannot disagree with
 * the state again — and `flow init`'s scaffold being "exactly the documented
 * set" is the claim `default-tasks.test.ts` pins (flow 211, AC9).
 */
export function renderTasksDoc(planned?: readonly { id: string; title: string; kind: string }[]): string {
  const rows = (planned ?? DEFAULT_TASKS).map((task) => `| ${task.id} | ${task.kind} | ${task.title.replaceAll("|", "\\|")} |`).join("\n");
  const origin = planned === undefined
    ? `These four are created by \`keryx flow init\` as a default checklist. Add your
own with`
    : `These come from the discussion draft the flow was created from. Add more with`;
  return `# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via \`keryx flow task done <id> <taskId>\`.

${origin} \`keryx flow task add\`; a scaffold row your plan supersedes is closed
with \`--disposition skipped --reason "<why>"\`, not left open.

| ID | Kind | Title |
|----|------|-------|
${rows}
`;
}

export function renderAcceptanceCriteria(criteria?: readonly string[]): string {
  return `# Acceptance Criteria

Rules:

- Criteria lines use the exact format \`- ACn: <criterion>\`.
- Every criterion ends with [verify: exec \`<command>\`],
  [verify: invariant \`<command>\`], [verify: judged] or
  [verify: none — <reason>].
- After \`flow freeze\` this file is checksum-protected: any edit outside
  \`keryx flow ac update\` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  \`keryx flow ac confirm <id> <ACn>\`.

## Criteria

${criteria?.join("\n") ?? "- AC1: <replace with a hard, verifiable criterion before freeze> [verify: <exec|invariant|judged|none>]"}
`;
}

export function renderJournal(createdAt: string): string {
  return `# Flow Journal

- ${createdAt} - flow created
`;
}

export function renderFlowsReadme(): string {
  return `# Flows

Each directory is one flow: \`<NNN>-<YYYY-MM-DD>-<slug>/\`.

A flow is a story's journey from initialization to completion, managed by the
Task Manager module (\`keryx flow ...\`). flow.json is CLI-owned state -
do not edit it by hand. Acceptance criteria are checksum-frozen after
\`flow freeze\`.

Statuses: initializing -> ready -> in-progress -> implemented -> completing ->
done (+ blocked). See \`.metaproject/skills/flow/SKILL.md\`.
`;
}

export function renderTasksManifest(): string {
  return `# tasks (Task Manager)

Version: 0.1.0

## Purpose

Agent-first flow lifecycle: initialization with frozen acceptance criteria,
strict status state machine, reviewed-and-merged PR completion gates, and
tracker reporting.

## Commands

- \`keryx flow init (--issue <url> | --title "<t>")\`
- \`keryx flow list | status <id>\`
- \`keryx flow freeze <id>\` / \`flow start <id>\`
- \`keryx flow task add|done ...\`
- Task lanes, delivery \`task-prs\` (each code task lands through its own pull request into the flow branch):
  \`keryx flow delivery set <id> single-pr|task-prs --reason "<why>"\` (or \`flow init --delivery\`),
  \`keryx flow branch set\`, \`keryx flow task plan <id> <Tn> --files <a,b>\` (tier and model),
  \`keryx flow next <id> --ready\` (what can start now), \`keryx flow task lane <id> <Tn>\`; \`task done\`
  refuses a task with a lane until its pull request is merged. The default is \`single-pr\`
- \`keryx flow owner set <id> --owner "<name>" --reason "<why>"\`
- \`keryx flow ac confirm|update ...\` (\`ac update\` also takes \`--criterion ACn
  --text "<criterion>"\` to rewrite/append one line)
- \`keryx flow implemented <id> --pr <url>\`
- \`keryx flow complete <id> [--comment] [--signed-by "<name>"] [--confirm-token <token>]\`
- \`keryx flow confirm <id> [--merged]\` (in keryx shell the \`flow_confirm\` tool
  does this as an operator card; mints a short-lived, single-use
  confirmation token; only for a flow created with
  \`flow init --require-confirmation\` or \`completion.require_confirmation:
  true\`)
- \`keryx flow close <id> --kind <landed|abandoned|superseded> --reason "<why>"
  [--pr <url>] [--superseded-by <flow-id|url>] [--signed-by "<name>"]\` (in keryx shell the \`flow_close\`
  card; the operator confirms; the flow becomes \`closed\` and takes no work: \`flow next\` says so, and the task
  verbs, \`ac confirm|update|reseal\` and \`base set\` refuse it) and \`keryx flow reopen
  <id> --reason "<why>" [--signed-by "<name>"]\` (restores the status it was closed from)
- \`keryx flow recover <id> --reason "<why>"\` (moves a flow stuck in
  \`completing\` back to \`in-progress\`)
- \`keryx flow block <id> --reason "<why>"\` / \`keryx flow unblock <id>\` / \`flow check\` (duplicate ids, including a
  number the default branch holds, warns about a number another remote branch holds and, unless
  \`flow.package_storage\` is \`local\`, about a flow folder that is not committed) / \`flow renumber <dir> --to <id> --reason "<why>"\` (refuses an id a
  known remote branch uses)

The flow folder is committed in the same PR as the code; the commit at closing is
a rule to follow, not one the gate checks. \`flow complete\` fails the
\`folder-committed\` gate only when the folder's \`flow.json\` is not in \`HEAD\`
(flows created from 0.3.53 on). A project that keeps \`.metaproject/\` out of git
sets \`flow.package_storage: "local"\` in \`.metaproject/tasks.config.json\`;
packages created then skip the gate, and an older package skips it only while
git ignores its folder. Never commit the package to a side branch, edit
\`flow.json\`, or \`git add -f\` it.

Spend, confirmations, signatures and gate outcomes across flows:
\`keryx governance report\`. Recurring or one-off unattended agent turns:
\`keryx schedule add|edit|list|show|pause|resume|run|remove\`.

## Entry

- \`flows/\` (flow packages)
- \`skills/flow/SKILL.md\`
`;
}

export function renderFlowSkillRouter(): string {
  return `---
name: flow
description: Use whenever the user asks to start, create, track, or finish a managed piece of work - "создай фло", "заведи флоу из этой ишью", "create a flow", "start a story", "какой статус по фло", "заверши фло/стори", or pastes an issue link asking to work on it. All flow state changes go through the keryx flow CLI; never edit flow.json or frozen acceptance criteria by hand.
---

# flow Skill (router)

A flow is a story from initialization to completion. The user does NOT need to
know CLI commands - recognize the intent and route it yourself.

## Trigger Examples -> Intent

| User says (RU/EN) | Intent | Do |
|---|---|---|
| "Создай фло: <описание проблемы>" / "create a flow for ..." | init from description | \`keryx flow init --title "<формализованный заголовок>"\`, then follow [init.md](init.md) |
| "Создай фло на основании <issue URL>" / "make a flow from this issue" / вставил issue-ссылку + "сделай" | init from issue | \`keryx flow init --issue <url>\`, then [init.md](init.md) |
| "Обсудим новый flow / помоги продумать идею" / "talk an idea through before a flow" | discuss first | the gdskills \`flow-draft\` skill: it builds a draft, then \`keryx flow init --draft <name>\` |
| "Заведи стори / инициализируй задачу / start a story" | init | ask for a problem description or issue link if missing, then init |
| "Какие фло активны? / статус по фло / where are we on 003" | status | \`keryx flow list\` / \`flow status <id>\` |
| "Отметь задачу T2 / добавь задачу в фло" | manage | [manage.md](manage.md): \`flow task done/add\` |
| "Создай PR и доведи до merge" | create and merge | [manage.md](manage.md): review/fix, merge into base, then \`flow implemented --pr <url>\` |
| "Заверши фло / закрой стори / finish the flow" | complete | [complete.md](complete.md): confirm ACs, \`flow complete\` |
| "Фло застрял / поставь на паузу" | block | \`flow block <id> --reason\` / \`flow unblock\` |
| "Работа уже смержена или брошена / закрой без завершения" / "close this flow, the work landed elsewhere" | close | [complete.md](complete.md), "When the flow will not complete": offer \`flow close\`; only the operator's yes closes it |

Ambiguous ("сделай эту фичу" without flow context): if the work is
non-trivial and multi-step, propose starting a flow; for one-liners just do
the work.

## Roles

- Starting new work: [init.md](init.md) - flow-init.
- Orchestrating/implementing an active flow: [manage.md](manage.md) -
  flow-manager (embeds into the orchestrator).
- Finishing a flow whose reviewed PR has merged: [complete.md](complete.md) -
  flow-complete.

## Hard policy (all roles)

- flow.json is CLI-owned. Never edit it by hand.
- Acceptance criteria are frozen after \`flow freeze\`; edits only via
  \`keryx flow ac update <id> --reason "<why>"\` (re-freezes as edited) or
  \`keryx flow ac update <id> --criterion ACn --text "<criterion>" --reason "<why>"\`
  (rewrites/appends one line). Implementors NEVER touch them. Every \`ac\`
  subcommand refuses an argument it does not use.
- Status changes only through the CLI; invalid transitions are rejected.
- Only flow-manager declares implementation complete (\`flow implemented\`),
  and only after a reviewed PR has merged into the recorded base branch.
- \`flow init --owner "<name>"\` / \`flow owner set <id> --owner "<name>" --reason
  "<why>"\` names who is accountable; never inferred. Opted-in flows fail
  \`flow complete\` while no owner is set.
- \`flow init --require-confirmation\` (or \`completion.require_confirmation:
  true\`) makes \`flow complete\` also need \`--confirm-token <token>\` from
  \`keryx flow confirm <id>\` — a short-lived, single-use token minted by a
  typed challenge in a terminal. In keryx shell call the \`flow_confirm\` tool
  instead: the operator answers it as a card; never send the operator to a
  terminal. It proves an interactive step ran, not that a human ran it. A flow stuck in \`completing\`
  (never a normal gate failure) moves back with \`flow recover <id> --reason
  "<why>"\`.

## Unattended dispatch (triggers, schedules, and \`agents external run\`)

A flow can advance without a human turn. \`keryx trigger list\` shows declared
entries; \`status [<name>]\` shows the last recorded outcome; \`run <name>\`
performs one pass by hand; \`schedule <name>\` prints the cron/systemd line for
an external scheduler (keryx runs no daemon of its own); \`install\`/
\`uninstall\` manage the git hook blocks for event-fired entries.
\`keryx schedule add|edit|list|show|pause|resume|run|remove\` (or \`/schedule\` in the
shell) is the operator's own route to a recurring or one-off unattended agent
turn — always confirmed at a terminal, never created from an agent's shell.
Its \`network: allowlist\` mode (Linux only) restricts the agent's own shell to
named domains; it never widens what a granted tool or the model call reaches.
A \`flow-next\`
action without a \`dispatch\` block only REPORTS the flow's next task; with one
it DISPATCHES a keryx agent, unattended, to work that task in a throwaway
worktree and record exactly one closing fact (\`task done\` only on a green
\`keryx health gate\`, otherwise \`attempt failed|blocked\`; none when the operator
closed the flow meanwhile: the outcome is \`flow-closed\` and the attempt stays
open, to be ended after a reopen). A killed dispatch's
spend reservation is closed with \`keryx trigger resolve <runId> --spent
<usd>\`. Full reference: \`keryx trigger --help\`.

Unattended means the same floor everywhere in keryx, not just for triggers:
every call that would ask a human is DENIED and recorded rather than
guessed; \`permissionMode: "trust"\` only runs shell commands inside the
hardened Linux sandbox (network off, home hidden, allow-listed env) and
refuses to start without it; \`"ask"\` in an unattended run is read-only, never
a silent yes. This is a floor, not a full boundary — read what still is not
contained before trusting a run.

\`keryx agents external run <id> --task "<text>" [--unattended] [--write]\`
drives ONE ACP-transport agent (today \`gemini-acp\`) as a subprocess, with
keryx as its ACP client — a different mechanism from a trigger's own dispatch
(which runs keryx's own agent loop). For that agent, keryx controls: the
permission bridge (clamped to \`ask\` for a foreign agent), filesystem
confinement to the disposable worktree, and a \`--write\` run's patch, which is
captured but **never applied**. keryx does NOT control what the foreign
agent's own tools do outside ACP messages, or its MCP calls, which bypass the
permission bridge.

A line-stream agent (\`claude-cli\`, \`codex-cli\`) is a DIFFERENT thing:
\`run\` refuses it outright ("speaks the one-way line stream. Delegate to it
from \`keryx shell\` with /delegate"). There is no ACP permission bridge and
no patch capture for it in those paths — \`worktree-write\` is implemented for
the ACP transport, and for \`claude-cli\` and \`codex-cli\` only through the
operator's own \`keryx agents external run <id> --write\`, which captures the
diff for human review. A dispatch that asks for \`worktree-write\` on a
line-stream agent anywhere else (the internal \`runtime\` block, and
\`keryx shell\`'s /delegate) is REFUSED fail-closed with a distinguishable
\`not-implemented\` reason — never silently accepted and its writes
discarded. There it stays \`read-only\`, contained by the same disposable
worktree as every external run.

See \`docs/docs/guides/acp-client.md\` for the full ACP contract, including the
output size bounds (a stderr-only flood and an output flood both end the run
with a named reason, not the timeout).
`;
}

export function renderFlowInitSkill(): string {
  return `# flow-init Skill (initialization orchestrator)

Initialize a flow from a problem description or a GitHub issue URL. Runs as
Phase 1 of the gdskills \`flow-orchestrator\`, or standalone. Non-trivial
initialization is decomposed by dispatching gdskills workers; trivial flows can
be filled inline.

## Worker communication (schema-governed)

Workers inherit no session state - construct each dispatch explicitly
(\`.metaproject/rules/process/subagent-context-construction.md\`). Every dispatch is
a \`subagent-dispatch\` object
(\`.metaproject/core/gdskills/contracts/subagent-dispatch.schema.json\`) and every
worker reply is a \`subagent-result\`
(\`.metaproject/core/gdskills/contracts/subagent-result.schema.json\`) whose first
line is \`STATUS:\` (\`.metaproject/rules/process/subagent-status-protocol.md\`). Set
\`run_id\` to the flow id and \`dispatch_id\` to \`<flow-id>-<step>\`.
Every dispatch's \`constraints\` carries the mandatory agent-conduct entry: the
"Dispatch form" line of \`.metaproject/rules/process/agent-conduct.mdc\`, verbatim
(the schema refuses a dispatch without it).

## Workflow

A flow made from a discussion draft (\`keryx flow init --draft <name>\`, its
\`discussion.html\` is in the package) is already filled and frozen: skip this
skill and start it when the person asks.

1. Create the package: \`keryx flow init --issue <url>\` or
   \`--title "<problem>"\`, adding \`--owner "<name>"\` when the accountable human
   is already known (never inferred; set later with \`flow owner set\` if not).
   Add \`--require-confirmation\` when completion should need a terminal
   confirmation token (\`flow confirm\`), not only the CLI gates. The CLI
   scaffolds the package and collects deterministic context (issue body,
   memory search, gdgraph artifacts, health). The new id skips numbers used on
   known remote branches; commit the flow folder in the same PR as the code.
2. Enrich context - dispatch \`context-collector\` with \`context_refs\` to the
   flow package; it writes compact findings, not raw dumps. For an issue also
   dispatch \`issue-analyzer\`; for a described feature, \`feature-analyzer\`.
   Fold each \`subagent-result\` into context.md.
3. Formalize description.md: problem, expected outcome, out of scope.
4. Brainstorm approaches - dispatch \`brainstorm\` (2-3 options, trade-offs);
   record the chosen approach and rejected alternatives in plan.md.
5. If hard requirements are ambiguous, dispatch \`interviewer\`: focused
   questions with options and a recommendation. Do not guess hard requirements.
6. Break work into tasks: \`keryx flow task add <id> --title ... --kind
   context|implement|test|review|docs\`. The four \`origin: "scaffold"\` rows
   T1-T4 already exist as a default checklist — work them, or close the ones
   your plan supersedes with
   \`keryx flow task done <id> <Tn> --disposition skipped --reason "<why>"\`.
   Nothing closes them on a timer; leaving them open blocks \`flow complete\`.
7. Write acceptance-criteria.md: hard, verifiable \`- ACn:\` criteria grounded in
   the collected evidence. Every criterion ends with one marker:
   [verify: exec \`<command>\`] or [verify: invariant \`<command>\`] (a
   backticked command), [verify: judged] (a human checks: live run, operator
   decision, text quality), or [verify: none — <reason>]. If a kind is
   unclear, ask the operator ONE question listing the criteria with proposed
   kinds, before \`flow freeze\`. Behaviour with an external dependency or a
   failure path gets its own failure-scenario criterion with an observable
   result (saved, error visible, retry creates no duplicate); a check claimed to
   catch a regression carries \`· sensitive: revert|mutation|failure-scenario\`
   and the confirm note carries \`evidence: <ref>\` (revert/mutation run or failure-scenario reference).
8. Re-verify the whole package, then freeze and hand off:
   \`keryx flow freeze <id> --yes\` -> \`keryx flow start <id>\` (the operator
   already answered the kinds question, so the freeze must not prompt).

Read each worker's \`STATUS:\` first: \`NEEDS_CONTEXT\`/\`BLOCKED\` -> enrich and
re-dispatch (do not mark done); \`DONE\`/\`DONE_WITH_CONCERNS\` -> fold the result
in and journal any concerns. After freeze, the implementor works the plan and
must not modify acceptance criteria or flow state directly.
`;
}

export function renderFlowManageSkill(): string {
  return `# flow-manager Skill

Embedded into the orchestrator for an active flow. Sole authority over flow
data and status.

## Workflow

1. Track progress: \`keryx flow task done <id> <taskId>\` as tasks finish;
   add discovered tasks with \`flow task add\`. Accept worker results by their
   \`subagent-result\` \`STATUS:\` line (\`subagent-status-protocol.md\`), never by
   prose - only \`DONE\`/\`DONE_WITH_CONCERNS\` may close a task.
2. Keep description.md/journal current (append notes; never edit flow.json).
3. If genuinely stuck: \`keryx flow block <id> --reason\`; resume with
   \`flow unblock <id>\`.
4. Acceptance criteria change ONLY when requirements truly changed:
   \`keryx flow ac update <id> --reason "<why>"\` re-freezes the file as edited;
   \`keryx flow ac update <id> --criterion ACn --text "<criterion>" --reason "<why>"\`
   rewrites or appends one line itself (logged; audit trail either way).
5. Completion decision is yours alone: after the user selects the PR path,
   create the PR, run the bounded review/fix loop, and merge it only after the
   review is clean and required checks are green. Each round is
   \`keryx review start\` on the PR's new head: it detects the previous round
   and reviews the delta (fix changes with a small roster and the prior
   findings, new changes as round 1) - never a whole-branch range or \`--all\`
   per round. The merge target must be the
   base branch captured when the flow branch was created. Only after verifying
   that merge may you run \`keryx flow implemented <id> --pr <url>\`.
   Never accept work without a PR and confirmed merge; never let the
   implementor self-accept.
6. Hand off to flow-complete (complete.md).

Completion is strictly PR-and-merge-gated - there is **no bypass**. Work that
shipped straight to the default branch (direct commits, no PR) **cannot** be
completed through the flow. A PR that exists but has not been merged also
cannot be completed. A flow whose implementation already merged without a PR
stays open by design; record it as a legacy exception in journal.md rather than
forcing a status change.
`;
}

export function renderFlowCompleteSkill(): string {
  return `# flow-complete Skill

Finish a flow whose PR has passed review, been merged into the base branch, and
whose status is \`implemented\`.

## Workflow

1. Re-verify the package: description matches the result; plan followed or
   deviations journaled; all tasks done.
2. Confirm every acceptance criterion after actually checking it:
   \`keryx flow ac confirm <id> ACn --note "<evidence>"\`. This appends a
   signature (who, when, what was confirmed); pass \`--signed-by "<name>"\` to
   name the signer explicitly - otherwise it falls back to \`KERYX_ACTOR\`, then
   local git identity, and is recorded with that weaker basis.
3. Verify that the PR was merged into the base branch recorded for the flow,
   then run \`keryx flow complete <id> [--signed-by "<name>"]\`. Gates: AC
   confirmed + checksum intact; merged PR exists with green checks; code-health
   gate passes; and, for a flow that opted in (\`flow init --owner\` set the
   flag), an owner recorded - fails naming
   \`keryx flow owner set <id> --owner "<name>" --reason "<why>"\` if not; and,
   for a flow created from 0.3.53 on, the flow folder committed (the
   \`folder-committed\` gate checks only that \`flow.json\` is in \`HEAD\`). With
   \`flow.package_storage: "local"\` there is nothing to commit: a package created
   local skips the gate, and an older one skips it only when git ignores its
   folder. Otherwise, if the gate says the folder is ignored by git, follow its
   hint (suggest \`local\` to the operator, or offer \`flow close\`), never
   \`git add -f\`; if the folder is not ignored, \`git add .metaproject/flows/<dir>
   && git commit\` in the PR that carries the code. That commit at closing
   is a rule to follow, not one the gate checks. A
   flow created with \`--require-confirmation\` needs one more gate: get
   a token first: in keryx shell call the \`flow_confirm\` tool (the operator
   answers it as a card; never send the operator to a terminal), outside it run
   \`keryx flow confirm <id>\` in a terminal (a typed challenge). The token is
   short-lived and single-use; it proves an interactive step ran, not that a
   human did. Then pass it as
   \`--confirm-token <token>\`. On pass this also appends a completion
   signature.
4. Gates fail -> flow auto-returns to in-progress with fix notes:
   - small fixes: run a fix agent, then re-run the review/fix loop from step 2;
     the next review round is just \`keryx review start\` on the new head - it
     detects the round and reviews the delta (fix changes with a small roster
     and the prior findings, new changes as round 1); never pass a whole-branch
     range or \`--all\` per round;
   - large fixes: describe what is wrong in the journal and relaunch the
     implementor/orchestrator against the updated plan.
   - a flow left stuck in \`completing\` (a crash or an interrupted attempt,
     never a normal gate failure) is moved back with
     \`keryx flow recover <id> --reason "<why>"\`.
5. Gates pass -> flow is done:
   - source was an issue: \`keryx flow complete <id> --comment\` posts a
     short, factual summary comment to the issue;
   - no issue: ask the user whether to create a ticket for the record.

## When the flow will not complete

Work that landed another way, was dropped, or was replaced is not completed:
offer \`flow close\`. In keryx shell call the \`flow_close\` card. Elsewhere run
it once yourself: \`keryx flow close <id> --kind <landed|abandoned|superseded>
--reason "<why>" [--pr <url>] [--superseded-by <flow-id|url>]\`. It writes
nothing and prints the failing gates and the exact question, with the PR's state
and the attempts still open. If it opens a prompt instead, never answer it: stop
the command and ask the operator. Show them what was printed, ask the operator
that text word for word, and run the command again with their answer in
\`--answered-by\`, \`--question-text\` and \`--answer-text\`, in place of any earlier
ones; or give them the command for their own terminal. An answer closes or
reopens a flow once: ask again for the next close or reopen. In an unattended
run both are refused without a question: report it and stop. \`flow reopen\` works
the same way.

Kind: \`landed\` when the change reached the base branch outside this flow;
\`abandoned\` when the work was dropped; \`superseded\` when another flow or PR
replaces it (\`--superseded-by\` is required). A flow that passes its gates, or
lacks only its confirmation token, is completed, not closed. Only the operator's
yes closes it; \`keryx flow reopen <id> --reason "<why>"\` undoes it.

Until it is reopened, a closed flow takes no work: \`flow next\` answers that it is closed,
and the task verbs, \`flow ac confirm\`, \`flow ac update\`, \`flow ac reseal\` and
\`flow base set\` refuse it. An attempt left open by the close is ended after a
reopen, before its task is dispatched again.

If the project keeps \`.metaproject/\` out of git, suggest to the operator that
they set \`flow.package_storage\` to \`local\` in \`.metaproject/tasks.config.json\`.

Never: commit the flow package to a side branch; edit \`flow.json\`; \`git add -f\`
an ignored flow folder; rewrite acceptance criteria to fit the result; change
\`flow.package_storage\` yourself; ask to commit the package once
\`flow.package_storage\` is \`local\`.
`;
}
