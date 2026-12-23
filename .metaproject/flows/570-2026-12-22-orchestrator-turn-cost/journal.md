# Flow Journal

- 2026-12-22T12:34:48.845Z - flow created
- 2026-12-22T12:34:49.215Z - task-added: T5: Transcript reader and fixtures (AC1, AC5)
- 2026-12-22T12:34:49.498Z - task-added: T6: Step table and verdict rules (AC2, AC3)
- 2026-12-22T12:34:49.760Z - task-added: T7: keryx skills cost command and docs (AC4, AC6)
- 2026-12-22T12:34:50.021Z - task-added: T8: Baseline for both orchestrators; owner picks the steps (AC7)
- 2026-12-22T12:34:50.297Z - task-added: T9: review-orchestrator: approved steps, after flows 566 and 567 (AC8)
- 2026-12-22T12:34:50.566Z - task-added: T10: flow-orchestrator: approved steps (AC9)
- 2026-12-22T12:34:50.831Z - task-added: T11: Second measurement and subagent report (AC10, AC11)
- 2026-12-22T12:34:51.096Z - task-added: T12: CHANGELOG, CLI reference, CI (AC12)
- 2026-12-22T12:40:35.430Z - task-done: T1: Collect remaining context
- 2026-12-22T12:40:35.745Z - task-done: T2: Implement per plan
- 2026-12-22T12:40:36.060Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-22T12:40:36.364Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-22T12:40:36.672Z - frozen: 12 criteria; checksum recorded
- 2026-12-22T12:40:36.984Z - started

## 2026-12-22 Boundaries confirmed by the review session
- No overlap with `src/metrics/skill-runs/` and `src/commands/skills-cost.ts`. PRs 1729-1732 are merged; 1733 (flow 567) is a draft with a conflict; flow 566 is paused and far from merge.
- Merging the plan / dispatch-check / next / ingest / ledger / verify-run chain, and shrinking the skill or the reviewer context, stay in this flow. After 1733 `review_dispatch` also covers input building, validation, model choice, saving replies and the following `review next`, so T8 measures before and after it separately.
- Reported, not checked here: a keryx shell round with 92 spawns in 52 messages, 36 of them single. keryx shell sessions keep tool calls and times in `transcript.jsonl` but no tokens were counted from them; that adapter stays out of scope.

## 2026-12-22 Execution
- The owner accepted the criteria and asked to start ("Да, начинай").
- T5, T6 and T7 go to one worker, because they share one data model; each still gets its own boundary commit.
- Execution metrics not collected. Tests are not run locally (owner's rule): CI is the signal, so red/green is not shown locally.
- 2026-12-22T12:40:50.693Z - task-attempt: T5: started (attempt 1) — 570-T5-T7
- 2026-12-22T12:40:51.028Z - task-attempt: T6: started (attempt 1) — 570-T5-T7
- 2026-12-22T12:40:51.311Z - task-attempt: T7: started (attempt 1) — 570-T5-T7

## 2026-12-22 T5-T7 accepted (DONE_WITH_CONCERNS)
- Checked by the orchestrator with a separate script: runs, median turns, spend split and totals are equal for both orchestrators (24 and 20 runs). Typecheck and eslint pass. No test has been run yet: CI is the first run.
- Changed after the report: a script next to a keryx review, keryx flow or gh command gets its own row, and the host task-list calls left the generic MCP row. Before that the script glue was hidden inside `sh: python3`.
- Kept as the worker decided: only bundled skills; a skill loaded only inside a subagent shows no runs; any damaged line leaves its run out; the period goes by file modification time.
- Known limits: 52 of about 62,000 message ids appear in more than one session file and count twice; a project path long enough for a shortened folder name is not found.
- 2026-12-22T12:54:45.443Z - task-done: T5: Transcript reader and fixtures (AC1, AC5)
- 2026-12-22T12:54:45.735Z - task-done: T6: Step table and verdict rules (AC2, AC3)
- 2026-12-22T12:54:45.997Z - task-done: T7: keryx skills cost command and docs (AC4, AC6)

## 2026-12-22 T8 baseline measured, waiting for the owner
- See `baseline.md`. The largest lever is the context size, not the mechanical steps. T8 stays open until the owner picks the steps; no skill is changed before that.
- CI on pull request 1740 at 5345026af: 16 checks passed, the first run of the new tests.
- 2026-12-22T14:39:33.875Z - task-attempt: T8: started (attempt 1) — baseline measured, owner choice pending

## 2026-12-22 Owner's choice (T8)
- The owner picked candidate A first, as a trial: one real review round in a fresh context ("Да, пробный раунд"). B, C and D are not chosen yet. No skill changes before the trial's result.
- Trial: pull request 1740 at 5345026af, one round of `review-orchestrator` in a new session that starts from the files on disk. No fixes and nothing published.
- Measures, fixed before the run: orchestrator turns, median context, spend per round and per dispatched reviewer, against past rounds; required reviewers, coverage and gates kept; findings by severity after verification.
- Limit known in advance: one round shows whether it works and roughly what it costs. It cannot prove equal quality without a control round on the same head.

## 2026-12-22 Trial round finished
- See `trial.md`: about a third less orchestrator spend per turn, about 15% of the whole round with subagents. Quality looks normal, but there was no control round.
- Pull request 1740, round 1: changes requested, 10 major (all confirmed), 29 minor. Nothing fixed or published. Package: `.metaproject/reviews/2026-12-22-review-flow-mrciphersmith-keryx-pr-1740/` (not committed).
- 2026-12-22T15:59:24.750Z - task-added: T13: Fix round 1 findings of pull request 1740 (major and minor)
- 2026-12-22T15:59:48.636Z - task-attempt: T13: started (attempt 1) — 570-T13

## 2026-12-22 Fix round 1 (T13)
- The owner asked to fix everything ("Все исправляй"): major and minor; info where it is a small change in the same code. The baseline is measured again afterwards.
- Decided by the orchestrator: a file quiet for less than 60 minutes is a running session; 1-hour cache writes cost 2; removable turns are an estimate; slash-command starts, colliding folder names and very long paths are documented limits.
- T13 result: all 10 majors and 29 minors fixed or repeats of a fixed one; probes show the corrected behaviour. The orchestrator also closed a second path by which a subagent could be named after an orchestrator (a skill it read), with a test. No test was run locally: CI is the first run.
- Side effect to know: `worktree` is now in the CLI's subcommand table, so a mistyped `keryx worktree <x>` gets the common one-line refusal.
- Baseline measured again; an independent script gave the same runs, median turns and spend (18 / 358 / 500.9M and 15 / 457 / 524.7M).
- Left open: an unterminated last line of a transcript is not handled separately (info); the pull request body needs "estimate" and the known limits when the branch is pushed.
- 2026-12-22T16:14:27.856Z - task-done: T13: Fix round 1 findings of pull request 1740 (major and minor)

## 2026-12-22 Review round 2 of pull request 1740
- Head `3815f5822`: changes requested, 15 distinct major (7 brought by the T13 fixes, 3 left over from round 1, 5 older), 10 minor. Of the 10 round 1 majors 7 are closed and 3 partly. All majors confirmed by execution. Package `-r02` next to round 1's, not committed. CI was green on this head, so the tests did not cover these forms.
- Effect on the baseline: the forms that change which sessions count as runs do not occur in 21,809 shell calls of 66 main sessions, so runs, spend and context hold. Step names can be wrong in up to 9% of the calls (approximate patterns, an upper figure), so the per-step shares are approximate until the parser is fixed.
- Most majors share three causes: text of `$(...)` parsed without its quotes, only the first stage of a pipeline looked at, lines dropped after a `<<` that opens no heredoc.
- 2026-12-22T19:25:01.812Z - task-added: T14: Fix round 2 findings of pull request 1740 (major and minor)
- 2026-12-22T19:25:02.405Z - task-attempt: T14: started (attempt 1) — 570-T14
- 2026-12-22T19:38:18.812Z - task-done: T14: Fix round 2 findings of pull request 1740 (major and minor)

## 2026-12-22 Fix round 2 (T14)
- The owner asked to fix the findings of round 2. All 15 majors and 10 minors are fixed. The one form left as a documented limit: a redirect on a group or a loop is not applied to the commands inside it.
- Decided by the orchestrator: a command is `ai` when calling a model or starting an agent is what it is for; an opt-in question to a model does not change its verdict. So `review advance` and `review next --run` are `ai`; `review tier`, `flow implemented` and `flow complete` stay `code`.
- Regression check instead of a third review round: old and new step names compared over 55,728 real shell calls. 1,590 names changed, no crash, `sh: other` fell from 1,625 to 1,276. The kinds of change were listed and samples read; not every single change was looked at. The 5 calls with more skill reads are real reads, two of them of the bundled sources, which do not count.
- Beyond the findings: `${...}`, `$'...'`, a line break after `|`, more text filters, `perl` as a script program.
- Baseline measured at the same time point: runs, turns and spend are identical (18 / 358 / 500.9M and 15 / 457 / 524.7M), step shares moved by about 3%.
- No test was run locally: CI is the first run of the new rows.

## 2026-12-23 Owner's choice after the trial (T8, T9)
- Pull request 1740 is merged (`132b2d8bd`). The owner chose candidate A as a permanent change, starting with `review-orchestrator` ("Да, начинай A"). B, C, D and G are not chosen. `flow-orchestrator` waits for pull request 1721, which owns its skill file.
- Measured before the design (one-off script, main sessions of the last 21 days): 60 rounds in 20 sessions, context at the start of a round 465k at the median (quartiles 368k / 465k / 628k); 50 of 60 started above 300k. A fresh session needs about 208k. Starting fresh would have saved about 39% of the rounds' orchestrator spend before the cost of the start itself, about a third after it, which matches the trial.
- Cause: the skill already says that a round starts with a clean context, but only as a rule about what may be used. The earlier conversation stays in the session and is read again on every turn, and nothing measures it.
- Decision: a read-only command measures the session's context before a round, and the skill asks the operator once when it is over the limit: a new session (recommended) or here. No refusal, no session started without the operator's yes, and an unattended run continues with one line in the report.
- 2026-12-22T20:28:07.104Z - task-done: T8: Baseline for both orchestrators; owner picks the steps (AC7)
- 2026-12-22T20:28:07.613Z - task-attempt: T9: started (attempt 1) — 570-T9

## 2026-12-23 T9, candidate A for review-orchestrator
- `keryx review session-context` measures the running Claude Code session (about 0.5 s on a 62 MB transcript); Preflight 1a of the skill runs it before a round and asks once when the context is over 250k tokens.
- Changed by the orchestrator after the worker's report: only Claude Code runs the check. In keryx shell it always answered `unknown`, so it would have cost a turn and possibly a permission prompt for nothing.
- Known: a target with spaces, `?` or `#` is refused, and the skill then goes on without the check.
- Not verified: no test was run locally (CI is the first run), and the question has not been tried in a live round. The gain is an estimate until real rounds are measured (AC10).
- 2026-12-22T20:34:28.019Z - task-done: T9: review-orchestrator: approved steps, after flows 566 and 567 (AC8)

## 2026-12-23 Subagent report (part of T11, AC11)
- The owner asked to start on the subagent skills ("Да, начинай скилы сабагентов"). The report is `subagents.md`; candidates S1 to S4 are there, none is chosen yet.
- T11 stays open: its second measurement (AC10) needs real rounds made with the merged skill.

## 2026-12-23 S1 chosen and written
- The owner chose S1 ("Да, делай S1"); S2, S3 and S4 are not chosen.
- One sentence, `BATCH_LOOKUPS`, goes into every reviewer prompt: the keryx shell wave, the Desktop plan and the hand-written brief in `review-orchestrator`. `task-implementer` has its own wording at the start of its research phase.
- The reviewers' own skill files are unchanged: the prompt reaches all of them, and each extra line there would be read by every run.
- Not verified: no test was run locally, and no round has been run with the new text. A round has to be compared on findings as well as spend.

## 2026-12-23 S2 trial round, and fixes of its findings
- The owner asked for one round with a lightweight reviewer type ("запусти пробу S2 на одном раунде"). Range `132b2d8bd..b1ef41ba7` (pull requests 1751 and 1754, already merged), 16 trial dispatches and 6 controls of type `general-purpose`, same model. Figures are in `subagents.md`, "S2 trial".
- Result: 29% less spend over the six pairs, but the lightweight `review-logic` missed the round's only major in both waves, and the control found it in both. S2 is not adopted.
- The round's verdict: one major (reported three times), 22 minor, some of them the same defect; the mutation pass was not run and the round is not closed. One minor (S1 shipped before its effect was measured) is held for the owner.
- The major was in the T9 step: `review-orchestrator` also runs inside a flow or a job, and "a new session" would have stopped that caller. The owner asked to fix the major and all minors ("Да, исправляй").
- Fixed: the step is now Preflight 2a, after the check that can end the round; it never asks when a flow, a job or another skill runs the round; "here" holds for the whole session. Refusals repeat no argument. The native agents of `--hierarchical` get the batching sentence too, and the sentence no longer tells a reviewer to read what is already attached. The transcript format has one reader. Tests were tightened as the round asked.
- Also changed, reported only as info: the target is quoted in the step's command.
- Checked: typecheck, lint, the command by hand on hostile input, and the same `skills cost` figures before and after the reader change. Not verified: no test was run locally, and the new step has not been tried in a live flow.
- 2026-12-23T07:49:49.330Z - task-attempt: T10: started (attempt 1) — inline, main session

## 2026-12-23 T10, candidate A for flow-orchestrator
- The owner asked to go on with `flow-orchestrator` ("Да, начинай"), the same candidate A as in T9. Pull request 1721 is merged, so its skill file is free.
- Measured before the design (one-off script, 19 main sessions of the last 21 days that ran a flow with this skill, 9,723 turns): 77% of turns ran over 250k tokens. Median context at `flow start` 257k, at a task's `started` attempt 411k, at a review round's start 499k.
- Simulated: a new session at a boundary over the limit, its start charged at 130k tokens (208k before a review round), and in a second run at 175k / 230k.

| Boundary | Limit | Spend saved | Restarts in 19 sessions |
|---|---|---|---|
| after `flow start` | 250k | 5-6% | 11 |
| before a review round | 250k | 11-13% | 58-61 |
| before a task | 250k | 18-23% | 66-79 |
| before a task and a review round, `flow start` included | 250k | 20-25% | 93-107 |
| the same | 400k | 19-22% | 51-53 |

- Decision: check before a task's first attempt and before every review round, limit 400k. It keeps about nine tenths of the saving and asks about half as often. The new session uses the resume path the skill already has; before it, the old one writes the next step and the unrecorded answers to `journal.md`.
- The figures are the upper side: they assume a yes at every question, and "here" ends the questions for the session. The subagents' own spend is not in them.
- Not asked in a dispatched or unattended run, or when another skill runs this one inline: the lesson of the S2 round.
- `keryx review session-context` got `--flow <id>`: its own default limit and a prompt that resumes the flow. No gate changed.
- The mechanical steps (`flow task`, `git`, `gh`) were not merged: `keryx flow task` and `keryx flow ac` together are about 0.2% of removable spend.
- Checked: typecheck, lint, the command by hand. Not verified: no test was run locally, and the question has not been tried in a live flow. The gain is an estimate until real flows are measured (AC10).
- 2026-12-23T07:49:50.016Z - task-done: T10: flow-orchestrator: approved steps (AC9)
