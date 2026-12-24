# Implementation Plan

Status: accepted by the owner on 2026-12-23

## Approach

State and gates go into `keryx flow`; the procedure goes into a separate file of the skill that is read only when the mode is on. The orchestrator follows prose and cannot be trusted to remember which task's pull request is merged, so everything a later session needs is in `flow.json`, and the one rule that must hold (a task is closed only after its pull request is in the flow branch) is a refusal in code.

Rejected alternatives:

- The mode as prose in `SKILL.md` only: nothing survives a new session, and the file is at its length ceiling (393 lines).
- Each worker opens and reviews its own pull request: a subagent cannot start the reviewers a round needs, and nobody would hold the attempt bound.
- A table of model names per provider: stale the day a provider ships a model. The existing rule forbids it.
- The mode as the default: a review round per task costs a round per task. The owner chose a separate mode.

## What exists and is reused

| Need | Already there |
|---|---|
| A worker per task | `flow-orchestrator` Phase 2, `task-implementer` |
| Review/fix loop to `minor`, five attempts, repetition check | `flow-orchestrator` "PR review/fix loop", `keryx review loop` |
| Tier from signals, model from the provider's own list, newest generation of a class | `assignTier`, `decideDispatchModel`, `keryx review tier` (`src/gdskills/model-tier.ts`) |
| A worker on a chosen model | keryx shell: `spawn_subagent` `model_tier`; Claude Code: the `Agent` tool's `model` |
| Task order by dependency | `keryx flow next`, `dependsOn` |
| A worktree with the project's Metaproject | `keryx worktree create` |

## Design

### State (`flow.json`, all additive; an older package loads unchanged)

- `delivery`: `single-pr` (also when absent) or `task-prs`. Set with `keryx flow init --delivery task-prs` or `keryx flow delivery set <id> task-prs --reason "<why>"`; refused once a task has an attempt.
- `branch`: the flow's own branch. Recorded by `keryx flow start` in `task-prs` mode from the checkout's branch; refused when that is the base branch.
- Per task: `files` (the paths the plan gives it), `tier` with its reasons, `model` (the resolution record), `lane` (`branch`, `pr`).

### Commands

- `keryx flow task plan <id> <Tn> --files <a,b,…> [--security] [--tier <t> --reason "<why>"]` records the files, computes the tier and resolves the model. Signals, all recorded and none a model's opinion: the task kind, the number of files, how many files depend on them in the code graph, a `sensitive:` or failure-scenario criterion among its `acRefs`, `--security`, and the attempt count (a retry raises one tier). `--tier` is the operator's override and needs the reason.
- `keryx flow next <id> --ready [--json]` lists every task that can start now: dependencies done, no open attempt, no file shared with a task whose lane is open. A task without recorded files is ready only alone.
- `keryx flow task lane <id> <Tn> --branch <b> [--pr <url>]` records the lane. It refuses a pull request whose base is not the flow branch.
- `keryx flow task done` in `task-prs` mode: a task with a lane is refused until its pull request is merged into the flow branch. If the state of the pull request cannot be read, it refuses and says so. `--disposition skipped --reason` stays possible. Tasks without a lane (context, verify) are unchanged.
- `keryx flow status` shows, per task, the tier, the model and the lane's pull request.

### Model per task

- The tier is computed by keryx; the session's model is asked nothing.
- Resolution reuses `decideDispatchModel` against the models the session's provider reports.
- In a Claude Code session keryx holds no provider key, so discovery returns nothing and every tier keeps the session's model. For that host the tier maps onto the host's own aliases (`opus`, `sonnet`, `haiku`), which always name the newest model of the class; the export of agents for Claude Code already does this. The `Agent` call carries the alias.
- When nothing can be resolved the worker runs on the session's model and the record says why. A failed resolution never stops a dispatch.
- Open decision 1 below: whether the tier is absolute or relative to the session's model.

### Procedure (`flow-orchestrator/task-lanes.md`, read only in `task-prs` mode)

1. Planning: `flow task plan` for every code task; show the table (task, files, tier, model, depends on) with the plan; the operator may change a tier.
2. Loop: `flow next --ready`; start up to three workers at once, each in its own lane: `keryx worktree create` from the flow branch, attempt `started`, dispatch pinned to that worktree and that model.
3. Per returned worker: validate the reply, commit its files in the lane, push the lane branch, open a draft pull request into the flow branch, record it with `flow task lane`.
4. Per pull request, one at a time: wait for CI; a review round with `review-orchestrator` on that pull request's head; fix rounds through `task-implementer` in the same lane. The exit is the existing one: green checks and no finding of `minor` or above that is not held; five attempts, `keryx review loop` before each.
5. Clean: mark ready, merge into the flow branch, `flow task done`, remove the lane's worktree. Lanes still open take the flow branch in before their next push.
6. All tasks done: Phase 3 and Phase 4 as today, on the flow branch.

`SKILL.md` gets one pointer to this file and must not grow. Both copies of the skill stay identical.

### Authority

Choosing the mode is the operator's ask for what the mode does to the flow's own branches: pushing the flow's own branch (the one the flow created and recorded) and the lane branches, opening draft pull requests into the flow branch and merging them there. It is never an ask to merge into the base branch, to release, or to push to a branch the flow did not create. `agent-conduct` rule 2 gets this sentence. Open decision 2 below.

A dispatched run takes the mode from a typed `delivery` field of the input contract; a constraint string is refused, as for the completion outcome.

State × event matrix: not applicable — CLI state and a skill procedure; no UI or store holds state across events. The lane's states are covered by the criteria (AC4 to AC6).

## Steps

1. `delivery` and `branch` in the flow state, their commands and `flow status` (AC1).
2. `flow task plan`: files, tier signals, the record, the override (AC2, AC9).
3. Model resolution for a task: reuse of the tier code, the Claude Code aliases, the named fallback; find out why discovery is empty with the saved shell configuration (AC3).
4. `flow next --ready` with the file-overlap rule (AC4).
5. `flow task lane` and the `task done` gate (AC5, AC6).
6. The skill's mode file, the pointer, the input contract, the conduct rule, evals (AC7, AC8).
7. Docs and changelog (AC11).
8. One real flow run in this mode, measured (AC10).

Steps 2, 4 and 5 need step 1. Step 3 is independent. Step 6 needs 2 to 5.

## Decisions (owner, 2026-12-23)

1. Tiers for flow tasks are absolute: a hard task takes the provider's largest class, an ordinary one the middle class, a simple one the smallest, whatever the session runs on ("выбирай opus/sonnet/haiku"). The reviewer rule is unchanged.
2. Choosing the mode is the ask for pushing lane branches, opening draft pull requests into the flow branch and merging them there ("они сливают через ПР в зонтичную ветку"). Nothing is merged into the base branch without the operator's own ask. Widened on 2026-12-23: choosing the mode also covers pushing the flow's own branch, the one the flow created and recorded ("Дописать"); see the journal.
3. Three workers at once by default, with a setting in `tasks.config.json`. The owner did not object to the proposal.

## Execution of this flow

The flow is built the way the mode will work, by hand: `feat/flow-task-lanes` is the flow branch; every code task runs in its own session, lane branch and worktree, and lands through a draft pull request into the flow branch after CI and a review round. The orchestrator session keeps the flow package: lane sessions never edit `flow.json`, `journal.md` or the criteria.

| Wave | Tasks | Model class |
|---|---|---|
| 1 | T5 state; T7 model per task | middle; largest |
| 2 | T6 task plan; T8 ready list; T9 lane and gate | middle; middle; largest |
| 3 | T10 skill, contract, rule; T11 docs | largest; middle |
| 4 | T12 trial run | orchestrator |

## Risks

- Cost: a review round per task. `keryx review budget` runs before every round; the depth follows the size of the task's diff. The trial reports the spend per task.
- Conflicts between lanes: the file-overlap rule keeps two open lanes off one file; a lane takes the flow branch in before its next push. A conflict that remains is a fix task in that lane, never a forced push.
- A wrong tier makes a weak model fail a hard task: a retry raises the tier, and the operator can set it.
- The gate reads GitHub: an outage blocks `task done`. It refuses with the reason; it never passes unread.
- Parallel work in the same files as this flow: `flow-orchestrator/SKILL.md` and `src/commands/flow.ts`. Checked before the start.
