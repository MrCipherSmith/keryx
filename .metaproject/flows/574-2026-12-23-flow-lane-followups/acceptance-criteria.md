# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with its verification marker.
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: In a `task-prs` flow whose recorded base is not the repository's default branch, `flow start`, `flow branch set` and `flow task lane` refuse the default branch, and the message calls it the default branch and not the recorded base. The recorded base is still refused, and any other branch is still accepted. [verify: exec `bun test src/flow/delivery.test.ts src/flow/lane.test.ts`]
- AC2: `keryx review start --flow <id>` exits non-zero before it writes a package, and its message names `keryx review ingest --flow`. `review attach --flow` and `review ingest --flow` work as before. [verify: exec `bun test src/commands/review-start-flow.test.ts`]
- AC3: `keryx review loop --flow <id> --task <Tn>` on a task with a lane compares only that lane's rounds: two identical rounds with another lane's round between them escalate, and one finding raised once in each of two lanes does not. On a task without a lane it compares only the rounds that belong to no task's lane, so findings raised and closed in lanes never escalate the flow's final review. The output states how many rounds were left out. An unknown task id is refused. [verify: exec `bun test src/review/loop-task.test.ts src/review/loop.test.ts src/review/loop-real-path.test.ts`]
- AC4: A task whose log is `started`, `failed`, `started`, `failed` is shown with two attempts by `review loop --task`, `flow status`, `flow next` and `flow task attempt`, and the trigger dispatcher counts by the same function. The stored `attempts.count` still equals the length of the log. [verify: exec `bun test src/flow/attempts.test.ts src/review/loop.test.ts src/commands/trigger-dispatch.test.ts`]
- AC5: `keryx flow next <id> --ready --json` carries `maxWorkers`: the value of `flow.max_task_workers` when it is a whole number above zero, and 3 when the file or the key is absent, unreadable or holds anything else. The plain output states the same number. [verify: exec `bun test src/flow/task-workers.test.ts src/flow/ready.test.ts`]
- AC6: `CHANGELOG.md` and the CLI reference describe the new behaviour of the five commands. [verify: judged]
