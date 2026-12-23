# Flow task lanes: parallel tasks, a pull request per task into the flow branch, a model per task

Status: accepted by the owner on 2026-12-23
Source: owner request (origin: human-request)

## Problem

`flow-orchestrator` already gives every task to a subagent, and it already runs a review/fix loop until CI is green and no finding of `minor` or above is left. But it does this in one shape only:

- All tasks run one after another, in one checkout, and are committed to one branch. Two independent tasks never run at the same time.
- There is one pull request for the whole flow, so the review sees every task at once. A defect of task 2 is found after tasks 3 to 8 were built on it.
- Every worker runs on the session's model. The owner names the cheaper models by hand in each request. keryx can already compute a tier and pick a model for a reviewer (`keryx review tier`), but nothing does it for a flow task, and in a Claude Code session that command finds no models and keeps the session's (measured 2026-12-23).
- The branch a flow works on exists only by convention. `flow.json` records the base branch and nothing about the flow's own branch, so no command and no later session can tell where a task's work has to land.

## Expected Outcome

A flow can be run in a second delivery mode, chosen per flow and off by default:

- The flow's own branch is recorded. Each code task gets its own branch and worktree cut from it, and its own draft pull request into it.
- Tasks that do not depend on each other and touch different files run at the same time.
- Each task's pull request goes through CI and the review/fix loop until it is green and has no finding of `minor` or above; then it is merged into the flow branch and the task is closed. keryx refuses to close the task earlier.
- At planning, keryx gives each task a tier from recorded signals and resolves it to a model of the session's provider, the newest of its class. The plan shows the tier and the model per task; the operator can change one with a reason. The worker is started on that model.
- The flow's final pull request into the base branch, and its review round, stay as they are.

## Outcome criteria

- Запрос (дословно): «давай научим оркестратор, если он не умеет, запускать сабагентов на задачи, и что бы работа его заканчивалась ПР в зонтичную ветку задачи/flow драфт ПР-ревью-испраление, пока не будет зеленый и не будет находок и проблем уровня минор и выше» (source: owner, Claude session in keryx, 2026-12-23)
- Дополнение владельца в той же сессии: параллельная работа над задачами; оркестратор сам определяет провайдера, получает список моделей и назначает модель по сложности задачи, из свежих доступных; режим включается отдельно, а не по умолчанию.
- Эффект (формализация агента): a flow with several tasks finishes sooner and on cheaper models where the task allows it, and a defect is found in the task that made it, before other tasks build on it.
- Как наблюдать (предложение агента): one real flow run in this mode: its tasks' pull requests in the flow branch, each merged after a clean round; the model per task in `keryx flow status`; wall time and spend against a comparable flow run the old way.

## Out of Scope

- `job-orchestrator` and `review-pr-feedback --fix`: they keep the single pull request.
- Several review rounds at once. Workers run in parallel; the review rounds of their pull requests run one at a time in the main session.
- A new way to rank models. The existing tier resolution is reused; this flow only connects it to flow tasks and makes it find models in a Claude Code session.
- Desktop screens for lanes. `keryx flow status` and its JSON carry the data.
- Merging into the base branch without the operator's own ask: unchanged.
