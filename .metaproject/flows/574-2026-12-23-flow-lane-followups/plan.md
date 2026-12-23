# Implementation Plan

Status: accepted by the owner on 2026-12-23

## Approach

One task per defect, plus one for the documents. T5, T6, T8 and T9 share no file and can run beside each other. T7 changes files that T6 and T8 also change, so it waits for them. The documents are one last task: `CHANGELOG.md` and `cli-reference.md` would otherwise be shared by every lane, and no two lanes could run together.

- **T5, default branch.** `baseBranches` returns the recorded base and the repository's default branch. The refusal says which of the two it met. `flow task lane` uses the same list, so a lane branch cannot be the default branch either.
- **T6, `review start --flow`.** The flag is refused with a message naming the command that links a round to a flow (`review ingest --flow <id> --review-id <id>`). Rejected: binding the package at start. An opened round has no result yet, and the readers of a flow's rounds (`review loop`, the completion gate) would count it, compare its empty report and hold completion on it.
- **T7, rounds of one task.** With `--task`, the loop reads only the rounds whose target is that task's lane: its pull request or its branch. A task without a lane keeps all rounds, as every `single-pr` flow has today. The output says how many rounds were left out. An unknown task id is refused.
- **T8, tries.** One exported function counts tries from the log (the rule `attemptsOf` has now). `trigger-dispatch`, `review loop --task`, `flow status`, `flow next` and `flow task attempt` use it. The stored `attempts.count` does not change.
- **T9, worker limit.** A reader of `flow.max_task_workers`: a whole number above zero, else three. `flow next --ready` prints it, and `--json` carries `maxWorkers`.

State × event matrix: not applicable — CLI output and pure functions; no UI or store.

## Order

T5, T6, T8, T9 are ready at once, three workers at a time. T7 after T6 and T8. T10 (documents) after T5 to T9. T11 (review) and T12 (verify) after all of them.

## Risks

- Pull request 1783 of flow 571 edits `CHANGELOG.md` and `cli-reference.md` too. A conflict is possible in the final pull request and is resolved there.
- `task-lanes.md` describes the old behaviour of defects 2 to 5 until flow 571 updates it.
