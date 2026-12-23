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

- AC1: On a fixture transcript with known usage, the reader reports the exact turns, input, cache-read, cache-write and output tokens; a message written in several lines counts once, an image is not counted as text, and a context compaction ends the carrying cost of earlier results. · sensitive: mutation [verify: exec `bun test src/metrics/skill-runs`]
- AC2: The step table splits each turn's cost over the calls of that turn, the shares add up to 100% with turns without a tool call shown as their own row, and each step shows its turns per run. [verify: exec `bun test src/metrics/skill-runs`]
- AC3: Each step gets exactly one verdict (`code`, `batch` or `ai`) from checked-in rules without a model call; a step no rule covers is `ai`; the same input always gives the same output. [verify: exec `bun test src/metrics/skill-runs`]
- AC4: `keryx skills cost <skill>` prints the table for the main session and, with `--subagents`, one per subagent role; `--json` has a tested schema; it writes nothing. A skill with no runs says so and is never shown as zero cost. [verify: exec `bun test src/commands/skills-cost.test.ts`]
- AC5: Failure scenario: a damaged line, an unreadable file or a run without usage is counted and named in the output, the command still finishes, and those runs are excluded from the averages. · sensitive: failure-scenario [verify: exec `bun test src/metrics/skill-runs`]
- AC6: No prompt, file content, command argument or absolute path from a transcript appears in the text or JSON output: a fixture with marker strings in each of these places proves it. · sensitive: mutation [verify: exec `bun test src/commands/skills-cost.test.ts`]
- AC7: A baseline for `review-orchestrator` and `flow-orchestrator` over at least 10 runs each is checked in as numbers only; it states the period, the run count, the expected saving of each `code` and `batch` step, and the expected saving of running a round in a fresh context. The owner's choice of steps is recorded in the journal before any skill changes. [verify: judged]
- AC8: Each approved `review-orchestrator` step runs as one command or one batched turn, the skill names it, and every gate the old steps enforced still refuses the same bad input. · sensitive: mutation [verify: exec `bun test src/review src/gdskills`]
- AC9: The same as AC8 for the approved `flow-orchestrator` steps. · sensitive: mutation [verify: exec `bun test src/flow src/gdskills`]
- AC10: After the change, at least 3 real review rounds and 2 real flow runs are measured with the same command; the report gives turns and spend per round before and after, and says so plainly when there is no gain. No round lost a required reviewer or a gate. [verify: judged]
- AC11: The report for the subagent skills (reviewers and `task-implementer`) covers start-context share, repeated reads of the same file across reviewers and single-call turns, and names the candidates for the next flow. [verify: judged]
- AC12: `CHANGELOG.md` and the CLI reference describe `keryx skills cost`, and CI is green on the pull request. [verify: judged]
