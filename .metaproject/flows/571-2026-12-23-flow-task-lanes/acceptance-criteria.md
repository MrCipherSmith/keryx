# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: A flow records its delivery mode (`single-pr` or `task-prs`) and, in `task-prs` mode, its own branch; `keryx flow status` and its JSON show both. A package without the fields loads as `single-pr`, lands its code as before and gains no field; changes that also reach such a flow are listed in the changelog. The mode cannot change once a task has an attempt, and the flow branch cannot be the base branch. [verify: exec `bun test src/flow`]
- AC2: `keryx flow task plan` records a task's files and gives it a tier (`light`, `standard` or `deep`) with the reasons, from recorded signals only: kind, file count, dependants in the code graph, a sensitive criterion, `--security`, attempt count. The same input always gives the same tier, no model is called, and an operator override is refused without a reason. [verify: exec `bun test src/flow`]
- AC3: A task's tier resolves to a model of the session's provider through the existing tier code: the newest generation of the class the tier names. In a Claude Code session it resolves to the host's alias for that class. In a keryx shell the record names the model the shell's `subagents` routing will run the worker on: by default the session's model, with the tier's own model named beside it. The record names the provider, the model and how it was resolved. [verify: exec `bun test src/gdskills src/flow`]
- AC4: Failure scenario: when no model can be resolved (no provider detected, no models reported, an unknown host), the task keeps the session's model, the record says why, and the dispatch is not refused. · sensitive: failure-scenario [verify: exec `bun test src/gdskills src/flow`]
- AC5: `keryx flow next <id> --ready` lists every task that can start now and no other: dependencies done, no open attempt, no file shared with a task whose lane is open; a task without recorded files is ready only alone. A dependency cycle is reported as blocked, never as nothing to do. [verify: exec `bun test src/flow`]
- AC6: `keryx flow task lane` records a task's branch and pull request and refuses a pull request whose base is not the flow branch. [verify: exec `bun test src/flow`]
- AC7: In `task-prs` mode `keryx flow task done` refuses a task with a lane until its pull request is merged into the flow branch. Failure scenario: when the pull request's state cannot be read, it refuses and names the cause; it never passes unread. A flow in `single-pr` mode and a task without a lane close as before. · sensitive: mutation [verify: exec `bun test src/flow`]
- AC8: `flow-orchestrator` describes the mode in a file of its own that `SKILL.md` points to; `SKILL.md` has not grown and both copies of the skill are identical. The file names: workers in parallel, one lane per task from the flow branch, a draft pull request into the flow branch, the review/fix loop with the existing exit (green checks, no finding of `minor` or above, five attempts, the repetition check), the merge into the flow branch, and that nothing is merged into the base branch without the operator's own ask. [verify: exec `bun test src/gdskills`]
- AC9: A dispatched run takes the mode from a typed `delivery` field of the input contract; the same value as a constraint string is refused. The conduct rule states what choosing the mode authorizes and what it does not. [verify: exec `bun test src/gdskills`]
- AC10: `keryx flow status` shows per task its tier, its model and its lane's pull request, and the plan table the orchestrator shows the operator comes from that output. [verify: exec `bun test src/flow`]
- AC11: One real flow with at least three code tasks, two of them run at the same time, is run in this mode. Every task's pull request was merged into the flow branch after a round with no finding of `minor` or above, except findings the owner explicitly deferred, which the report names, on the model its tier gave. The report gives wall time, spend per task and what went wrong, and says so plainly if the mode cost more than it saved. [verify: judged]
- AC12: `CHANGELOG.md`, the CLI reference and a guide describe the mode and the commands, and CI is green on the pull request. [verify: judged]
