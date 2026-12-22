# Implementation Plan

Status: draft, waiting for the owner to accept the criteria

## Approach

Measure first, then move only what the numbers and the owner agree on.

Rejected alternatives:

- Shorten the SKILL files first: under 1% of the spend.
- Price a step by the size of its result: it leaves about 70% of the spend unexplained, because the cost is the turn.
- Let a model give the verdicts: not repeatable, and it costs tokens to say what a table can say.

## Steps

1. Transcript reader (`src/metrics/skill-runs/`): turns, usage, tool calls; one entry per message id; compaction and images handled; damaged lines counted. Emits step signatures and numbers only, never content.
2. Step table: turns and spend per signature, split over the calls of a turn; verdict rules; "removable turns" per step.
3. `keryx skills cost <skill> [--days N] [--subagents] [--json]`, with docs.
4. Baseline for both orchestrators, checked in as numbers only. STOP: the owner picks the steps to move.
5. `review-orchestrator`: the approved steps, after flows 566 and 567 have merged (same files).
6. `flow-orchestrator`: the approved steps, after pull request 1721 has merged (same skill file and `src/commands/flow.ts`).
7. Second measurement and the subagent report.

Candidates the probe already shows, to be confirmed by step 4 (turns per session, sessions that read `review-orchestrator`): `review next` 4.4, `ledger` 2.7, `ingest` 2.5, `dispatch-check` 2.4, `verify-run` 2.4, `plan` 1.9, `tier` 1.9. All `keryx review` calls together are about 7–9% of the spend and `gh`/`git` about 12%, so moving commands into code has a ceiling near 20%. The larger lever is the context size per turn: running a round in a fresh, small context. Step 4 must price both.

## Design decisions for steps 1-3

- A run starts at the turn that loads the skill (a read of its `SKILL.md` or a `Skill` call) and ends with the session. Earlier turns are not charged to the skill. Editing or searching a skill file does not start a run.
- Transcripts: the current project and its keryx worktrees only, from the Claude Code config folder; the folder is a parameter, so tests use fixtures.
- Step names come from checked-in lists. A tool, command or role outside them is shown as a fixed generic name, so no text from a transcript can reach the output.
- Removable turns: in an unbroken chain of turns whose calls are all `code` (or all `batch`), every turn after the first. This is an estimate: a later call may need the earlier result, and mixed turns are not counted; the output says so.
- Context carried into the run: the context at the run's first turn minus the session's start context, and what re-reading it cost. It is the estimate for "run a round in a fresh context".
- Prices are weights (input 1, cache write 1.25 for 5 minutes and 2 for 1 hour, 1.25 when the lifetime is not recorded, cache read 0.1, output 5), not money, and the output says so.

State × event matrix: not applicable — a read-only CLI report over files, no state held between events.

## Boundaries with parallel work (checked 2026-12-22)

| Work | Owns until merged | This flow |
|---|---|---|
| Flow 567, PR 1733 | `review-orchestrator/SKILL*.md`, `review_dispatch`, `review-next*.ts`, `dispatch-wave.ts` | does not edit them; whole-wave dispatch is not repeated |
| Flow 566, no PR yet | review rounds and passes: `review-state*`, `review-advance*`, `review-plan.ts`, `update-round*`, `desk-run-*` | does not edit them; catch-up is not repeated |
| PRs 1730, 1731, 1732 | finding ids, `review-verifier`, `ledger.ts`, `verification.ts` | does not edit them |
| PR 1721 | `flow-orchestrator/SKILL.md`, `src/commands/flow.ts` | does not edit them |

Steps 1-3 touch only new files under `src/metrics/skill-runs/` and `src/commands/skills-cost.ts`, the `skills` command switch and the docs, so they can run now. The baseline of step 4 separates runs before and after flow 567, because that flow changes the number of dispatch turns.

## Risks

- Quality: a merged step can hide a gate. Every moved step keeps its gate, with a test.
- Conflicts with flows 566 and 567 in the review skill and `src/review`. Steps 1–4 do not touch those files.
- Comparison: rounds differ in size. Compare turns per round and per reviewer, not totals.
- Privacy: transcripts hold private text. Only signatures and numbers leave the reader.
