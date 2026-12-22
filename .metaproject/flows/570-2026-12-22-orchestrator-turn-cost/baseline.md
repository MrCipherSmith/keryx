# Baseline: review-orchestrator and flow-orchestrator

Status: third measurement, 2026-12-22, with the command as fixed after review round 2 of pull request 1740. It was taken at the time point of the second one, so the runs are the same and only the step names could change.

Period: sessions changed in the 21 days up to 2026-12-22, sessions active in the last hour left out. All runs are from before pull request 1733 (whole-wave dispatch), so this is the "before" side for it too. The trial round itself is not in it: its session was still counted as running.

Sources: `keryx skills cost <skill> --subagents --json` (full output in `baseline/`, numbers and fixed names only). An independent script gave the same runs, median turns and spend. Rows marked † come from a one-off script over the same runs, because the command does not split them.

| | review-orchestrator | flow-orchestrator |
|---|---|---|
| Runs | 18 | 15 |
| Spend, input-token equivalents | 501M | 525M |
| Share of the three largest runs † | 40% | 42% |
| Median turns per run | 358 | 457 |
| Median context per turn | 487k | 484k |
| Re-reading context | 76% | 76% |
| Verdict `ai` / `code` / `batch`, share of spend | 70% / 15% / 15% | 69% / 16% / 14% |

14 of the 19 sessions loaded both skills and are in both columns. Do not add the columns.

## What changed against the first measurement

| | First | Now |
|---|---|---|
| Runs, review / flow | 24 / 20 | 18 / 15 |
| Re-reading context | 82% / 81% | 76% / 76% |
| Candidate A at 150k | 57% / 56% | 53% / 53% |

Sessions that were still running and reads of the skill's own sources no longer count, and 1-hour cache writes cost 2 instead of 1.25. The order of the candidates did not change.

### After round 2

Runs, median turns, context, spend and candidate A are exactly the same. Only the step rows moved: a script behind a pipe is no longer hidden under the command that feeds it, so about 3% of the spend went from `code` and `batch` to `ai`.

| | Second | Third |
|---|---|---|
| `keryx review + script`, review / flow | 4.3% / 4.1% | 5.4% / 5.1% |
| `gh + script` | 1.1% / 1.0% | 1.9% / 2.0% |
| Removable turns per run | 50 / 64 | 44 / 57 |

The order of the candidates did not change.

## Expected savings

Shares of today's spend. They overlap and must not be added: with a smaller context every removed turn is worth less.

| | Candidate | review | flow | How firm |
|---|---|---|---|---|
| A | Smaller context: no turn re-reads more than a cap † | 40% at 250k | 40% at 250k | Arithmetic before the cost of restarts. 47% / 46% at 200k and 53% / 53% at 150k cannot be reached today: a round starts at about 208k. The trial saved about a third per turn |
| A1 | Only the context already there when the skill loads | 11% | 6% | Part of A. Counted up to the first compaction |
| B | Subagent replies gathered per wave instead of waking the session one by one † | up to 8% | up to 8% | Text-only turns that answer an agent's message: 31 and 36 per run. One per wave must stay |
| C | `keryx review` steps: one command per phase, with output that needs no script | about 6.5% | about 6.5% | Script glue 5.4% / 5.1% plus removable turns 1.3% / 1.2%. The glue also holds real judgment |
| D | Payload and package scripts † | up to 6% | up to 6% | Part of it goes away with 1733 in keryx shell; measure again after it |
| E | `git`, `gh` and CI reading | about 8% | about 8.5% | Removable turns 2.7% / 3.0% plus scripts around them 5.0% / 5.6% † |
| F | Reads and searches sent together | about 5% | about 5% | An instruction, not code; models follow it unevenly |
| G | The skill text loaded per phase | not measured | not measured | Found by the trial: the two skill files take about 75-90k tokens, read again on every later turn |

Not a keryx step: the host's task-list and wrap-up calls take 6% in both.

## What the numbers say

1. The context size decides the cost. Every other candidate together is smaller than A.
2. About 70% of the spend is work done after an agent's reply was the last thing to wake the session †. Replies arrive one at a time and each is answered at full context.
3. A cap below about 208k needs G first: the start of a session and the skill text already take most of it.
4. Turning commands into code (C and D) is worth less by itself, but it also makes A possible: a round can only move to a fresh context when its state is in files and one command reads it back.

## Proposed order

1. A: run each review round, and each flow phase, from the files on disk in a fresh context. Tried on one round, see `trial.md`.
2. B: collect a wave's replies before the orchestrator acts.
3. G: load the skill's details per phase.
4. C: one command per review phase, after pull request 1733 has merged.

E and F are small and can follow. D waits for 1733.

## Limits

- Weights, not money. A run includes other work done in the session after the skill loaded.
- Few large runs carry 40% of the spend, so a comparison must be per round, not in total.
- Removable turns are an estimate, not a bound: mixed turns are not counted, and a later call may need an earlier result.
- Reading an installed `SKILL.md` only to inspect it still counts as a run.
- A repeated run differs, because sessions are added and end.

## Every `code` and `batch` step

Saving is an estimate: the step's share times the part of its turns that follow another turn of the same verdict.

| Step | Verdict | review: turns/run | share | saving | flow: turns/run | share | saving |
|---|---|---|---|---|---|---|---|
| Read | batch | 20.9 | 4.07% | 1.63% | 28.1 | 4.34% | 1.92% |
| keryx ctx rg | batch | 17.1 | 3.44% | 1.68% | 21.0 | 3.35% | 1.76% |
| sh: sed | batch | 6.8 | 1.26% | 0.71% | 6.4 | 0.92% | 0.46% |
| git fetch | code | 3.6 | 1.69% | 0.42% | 4.6 | 1.68% | 0.51% |
| gh pr view | code | 4.2 | 1.44% | 0.32% | 5.1 | 1.42% | 0.31% |
| git add | code | 4.4 | 1.11% | 0.24% | 6.7 | 1.34% | 0.37% |
| keryx flow status | code | 0.6 | 0.76% | 0.20% | 1.3 | 0.79% | 0.29% |
| gh run view | code | 2.6 | 0.45% | 0.23% | 2.2 | 0.39% | 0.20% |
| gh api | code | 1.7 | 0.28% | 0.17% | 2.4 | 0.39% | 0.24% |
| keryx review plan | code | 2.2 | 0.44% | 0.21% | 2.6 | 0.40% | 0.20% |
| sh: ls | batch | 3.4 | 0.60% | 0.17% | 5.1 | 0.65% | 0.20% |
| sh: grep | batch | 3.2 | 0.48% | 0.22% | 2.9 | 0.38% | 0.14% |
| git diff | code | 2.6 | 0.61% | 0.16% | 3.7 | 0.65% | 0.19% |
| keryx review override-reviewers | code | 0.7 | 0.46% | 0.18% | 0.9 | 0.44% | 0.17% |
| gh pr checks | code | 2.1 | 0.68% | 0.14% | 2.6 | 0.68% | 0.14% |
| keryx review ledger | code | 1.9 | 0.33% | 0.16% | 2.1 | 0.26% | 0.13% |
| keryx flow task | code | 2.6 | 0.54% | 0.11% | 4.8 | 0.73% | 0.13% |
| git log | code | 1.4 | 0.29% | 0.14% | 1.5 | 0.26% | 0.10% |
| keryx review ingest | code | 1.6 | 0.36% | 0.10% | 1.8 | 0.32% | 0.09% |
| sh: wc | batch | 0.8 | 0.15% | 0.05% | 1.8 | 0.30% | 0.14% |
| git push | code | 1.4 | 0.31% | 0.08% | 1.8 | 0.31% | 0.10% |
| keryx review tier | code | 1.1 | 0.18% | 0.09% | 1.1 | 0.15% | 0.09% |
| sh: cat | batch | 1.1 | 0.21% | 0.10% | 1.5 | 0.20% | 0.08% |
| ToolSearch | batch | 3.4 | 0.66% | 0.10% | 3.8 | 0.61% | 0.06% |
| git show | code | 1.3 | 0.25% | 0.08% | 1.4 | 0.23% | 0.08% |
| keryx ctx read | batch | 1.6 | 0.30% | 0.09% | 1.9 | 0.27% | 0.07% |
| keryx flow complete | code | 0.6 | 0.16% | 0.08% | 0.7 | 0.16% | 0.07% |
| keryx review start | code | 0.4 | 0.08% | 0.08% | 0.5 | 0.07% | 0.07% |
| task list update | batch | 11.4 | 3.28% | 0.08% | 12.7 | 3.04% | 0.06% |
| keryx review comments | code | 0.9 | 0.16% | 0.07% | 1.0 | 0.15% | 0.07% |
| gh run list | code | 0.9 | 0.19% | 0.07% | 1.0 | 0.17% | 0.07% |
| git status | code | 3.1 | 0.77% | 0.08% | 3.7 | 0.74% | 0.05% |
| keryx ctx show | batch | 0.1 | 0.08% | 0.06% | 0.2 | 0.08% | 0.06% |
| keryx review next | code | 1.8 | 0.40% | 0.06% | 2.1 | 0.37% | 0.06% |
| git rev-parse | code | 1.1 | 0.25% | 0.07% | 1.3 | 0.24% | 0.05% |
| git tag | code | 0.4 | 0.09% | 0.05% | 0.3 | 0.08% | 0.06% |
| gh run rerun | code | 0.4 | 0.07% | 0.02% | 0.4 | 0.19% | 0.09% |
| gh run watch | code | 0.3 | 0.07% | 0.06% | 0.3 | 0.07% | 0.05% |
| keryx review readiness | code | 0.5 | 0.10% | 0.06% | 0.6 | 0.10% | 0.05% |
| keryx flow ac | code | 0.9 | 0.21% | 0.05% | 1.5 | 0.25% | 0.05% |
| keryx review blast-radius | code | 0.6 | 0.14% | 0.05% | 0.6 | 0.11% | 0.05% |
| gh pr ready | code | 0.3 | 0.07% | 0.04% | 0.4 | 0.06% | 0.04% |
| keryx review verify-run | code | 1.7 | 0.33% | 0.04% | 1.8 | 0.29% | 0.04% |
| keryx review dispatch-check | code | 0.8 | 0.15% | 0.04% | 0.9 | 0.13% | 0.04% |
| gh pr merge | code | 0.6 | 0.12% | 0.04% | 0.6 | 0.10% | 0.03% |
| git checkout | code | 0.2 | 0.03% | 0.02% | 0.5 | 0.07% | 0.05% |
| git (other) | code | 0.4 | 0.08% | 0.03% | 0.6 | 0.09% | 0.03% |
| keryx review budget | code | 0.4 | 0.09% | 0.03% | 0.7 | 0.11% | 0.03% |
| keryx review report-parity | code | 0.2 | 0.03% | 0.03% | 0.3 | 0.03% | 0.03% |
| git branch | code | 0.3 | 0.07% | 0.04% | 0.5 | 0.08% | 0.02% |
| keryx flow check-complete | code | 0.3 | 0.04% | 0.03% | 0.5 | 0.06% | 0.03% |
| keryx flow list | code | 0.2 | 0.04% | 0.03% | 0.5 | 0.08% | 0.02% |
| gh auth switch | code | 0.7 | 0.18% | 0.03% | 1.3 | 0.44% | 0.02% |
| git ls-files | code | 0.2 | 0.04% | 0.02% | 0.3 | 0.04% | 0.02% |
| gh pr create | code | 0.5 | 0.08% | 0.02% | 0.9 | 0.11% | 0.03% |
| git merge | code | 0.1 | 0.02% | 0.02% | 0.1 | 0.02% | 0.02% |
| keryx flow origin | code | 0.2 | 0.03% | 0.02% | 0.4 | 0.05% | 0.02% |
| keryx review context-collect | code | 0.6 | 0.09% | 0.02% | 0.7 | 0.08% | 0.02% |
| git config | code | 0.1 | 0.02% | 0.02% | 0.1 | 0.02% | 0.02% |
| keryx review consolidate | code | 0.2 | 0.04% | 0.02% | 0.3 | 0.03% | 0.02% |
| keryx review chunks | code | 0.2 | 0.05% | 0.02% | 0.2 | 0.05% | 0.02% |
| keryx review retry-plan | code | 0.1 | 0.03% | 0.02% | 0.1 | 0.03% | 0.02% |
| git merge-base | code | 0.2 | 0.02% | 0.01% | 0.3 | 0.03% | 0.02% |
| keryx review verdict | code | 0.4 | 0.07% | 0.02% | 0.4 | 0.05% | 0.01% |
| sh: find | batch | 0.1 | 0.02% | 0.01% | 0.2 | 0.02% | 0.02% |
| keryx flow implemented | code | 0.1 | 0.02% | 0.01% | 0.1 | 0.02% | 0.01% |
| keryx review decide-premise | code | 0.8 | 0.18% | 0.01% | 0.9 | 0.15% | 0.01% |
| git ls-remote | code | 0.1 | 0.02% | 0.00% | 0.3 | 0.05% | 0.02% |
| git grep | code | 0.1 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| keryx flow init | code | 0.1 | 0.01% | 0.01% | 0.8 | 0.07% | 0.01% |
| git switch | code | 0.3 | 0.05% | 0.01% | 0.3 | 0.05% | 0.01% |
| git restore | code | 0.1 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| sh: head | batch | 0.4 | 0.06% | 0.01% | 0.5 | 0.05% | 0.01% |
| gh auth token | code | — | — | — | 0.1 | 0.02% | 0.02% |
| gh pr close | code | — | — | — | 0.1 | 0.02% | 0.02% |
| gh pr list | code | 0.2 | 0.05% | 0.00% | 0.3 | 0.06% | 0.01% |
| keryx review slice | code | 0.1 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| git commit | code | 0.2 | 0.05% | 0.00% | 0.3 | 0.06% | 0.01% |
| keryx review mutate | code | 0.3 | 0.03% | 0.01% | 0.4 | 0.03% | 0.01% |
| sh: tail | batch | 0.4 | 0.08% | 0.00% | 0.6 | 0.10% | 0.01% |
| keryx flow recover | code | — | — | — | 0.1 | 0.01% | 0.01% |
| git rebase | code | 0.2 | 0.02% | 0.01% | 0.1 | 0.02% | 0.00% |
| keryx flow freeze | code | — | — | — | 0.4 | 0.04% | 0.01% |
| gh auth status | code | 0.3 | 0.07% | 0.00% | 0.4 | 0.07% | 0.00% |
| keryx memory search | batch | 0.3 | 0.05% | 0.00% | 0.3 | 0.04% | 0.00% |
| gh pr edit | code | 0.1 | 0.03% | 0.00% | 0.2 | 0.03% | 0.00% |
| keryx review required | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| keryx review complete | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| gh (other) | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| keryx ctx diff | batch | 0.1 | 0.02% | 0.00% | 0.1 | 0.01% | 0.00% |
| git cherry-pick | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review confirm-plan | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review scope | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review waive-mutation | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| git rev-list | code | 0.1 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| keryx review accounts | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| git ls-tree | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx flow owner | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx wiki ask | batch | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| gh release view | code | 0.1 | 0.01% | 0.00% | — | — | — |
| gh repo view | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| git worktree | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| git remote | code | — | — | — | 0.2 | 0.01% | 0.00% |
| gh run | code | — | — | — | 0.0 | 0.01% | 0.00% |
| keryx flow check | code | — | — | — | 0.1 | 0.01% | 0.00% |
