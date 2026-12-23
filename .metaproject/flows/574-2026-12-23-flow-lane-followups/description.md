# Flow lane follow-ups: five defects the lanes of flow 571 found

Status: formalized
Source: user description (origin: human-request)

## Problem

The lanes of flow 571 (delivery mode `task-prs`) found five small defects in the commands the mode relies on and left them alone. Each was checked against the code at `d44f421bc`; all five exist.

1. `keryx flow start` and `keryx flow branch set` accept the repository's default branch as the flow branch when the flow records another base (`baseBranches`, `src/flow/delivery.ts:105`, returns only the recorded base). Task pull requests would then merge straight into `main`.
2. `keryx review start --flow <id>` is accepted and does nothing: `resolvePackageFlow` in `src/review/managed.ts` returns `null` for a started round, so the package says `flow: none`.
3. `keryx review loop --flow <id> --task <Tn>` reads the rounds of every lane; `--task` only picks the attempt count. Another lane's round between two identical ones hides them.
4. `attempts.count` counts log entries, and one try writes two of them (`started`, then `failed`). A budget of five read from it is used up after two or three tries. `trigger-dispatch.ts` had the same defect and corrects it privately in `attemptsOf`.
5. No command reads `flow.max_task_workers`. Only the agent following the skill does, by hand.

## Expected Outcome

The commands of the mode refuse or report what they used to get wrong, so the agent does not have to work around them.

## Outcome criteria

- Запрос (дословно): «На найденных мелочах» (source: owner, orchestrator session of flow 571, 2026-12-23)
- Эффект (формализация агента): the five commands behave as their help says, and the workarounds for them in `task-lanes.md` are no longer needed.
- Как наблюдать (предложение агента): the tests named in the acceptance criteria; each new test fails on `d44f421bc`.

## Out of Scope

- The text of the `flow-orchestrator` skill, `task-lanes.md` included: flow 571 owns it. The lines that describe the old behaviour are listed in the report.
- The meaning of `attempts.count` in `flow.json`: it stays the number of log entries, because the resume check compares the two.
- Merging `fix/flow-lane-followups` into `feat/flow-task-lanes`, and anything on `main`.
