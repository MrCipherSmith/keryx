# Baseline: review-orchestrator and flow-orchestrator

Status: measured again on 2026-12-22 with the command as fixed after review round 1 of pull request 1740. It replaces the first measurement of the same day.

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
| Verdict `ai` / `code` / `batch`, share of spend | 67% / 18% / 16% | 67% / 18% / 15% |

14 of the 19 sessions loaded both skills and are in both columns. Do not add the columns.

## What changed against the first measurement

| | First | Now |
|---|---|---|
| Runs, review / flow | 24 / 20 | 18 / 15 |
| Re-reading context | 82% / 81% | 76% / 76% |
| Candidate A at 150k | 57% / 56% | 53% / 53% |

Sessions that were still running and reads of the skill's own sources no longer count, and 1-hour cache writes cost 2 instead of 1.25. The order of the candidates did not change.

## Expected savings

Shares of today's spend. They overlap and must not be added: with a smaller context every removed turn is worth less.

| | Candidate | review | flow | How firm |
|---|---|---|---|---|
| A | Smaller context: no turn re-reads more than a cap † | 40% at 250k | 40% at 250k | Arithmetic before the cost of restarts. 47% / 46% at 200k and 53% / 53% at 150k cannot be reached today: a round starts at about 208k. The trial saved about a third per turn |
| A1 | Only the context already there when the skill loads | 11% | 6% | Part of A. Counted up to the first compaction |
| B | Subagent replies gathered per wave instead of waking the session one by one † | up to 8% | up to 8% | Text-only turns that answer an agent's message: 31 and 36 per run. One per wave must stay |
| C | `keryx review` steps: one command per phase, with output that needs no script | about 6% | about 5.5% | Script glue 4.3% / 4.1% plus removable turns 1.5% / 1.4%. The glue also holds real judgment |
| D | Payload and package scripts † | up to 6% | up to 6% | Part of it goes away with 1733 in keryx shell; measure again after it |
| E | `git`, `gh` and CI reading | about 8% | about 9% | Removable turns 3.4% / 3.6% plus scripts around them 5.0% / 5.6% † |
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
| Read | batch | 20.9 | 4.07% | 1.81% | 28.1 | 4.34% | 2.10% |
| keryx ctx rg | batch | 20.1 | 4.06% | 1.89% | 24.0 | 3.89% | 1.96% |
| sh: sed | batch | 6.9 | 1.29% | 0.74% | 6.5 | 0.95% | 0.50% |
| git fetch | code | 3.7 | 1.80% | 0.50% | 5.1 | 1.74% | 0.51% |
| gh pr view | code | 4.4 | 1.81% | 0.43% | 5.4 | 1.78% | 0.42% |
| git add | code | 5.0 | 1.27% | 0.30% | 7.3 | 1.47% | 0.42% |
| gh run view | code | 3.1 | 0.55% | 0.31% | 2.8 | 0.47% | 0.28% |
| keryx flow status | code | 0.7 | 0.77% | 0.23% | 1.3 | 0.80% | 0.31% |
| gh api | code | 2.0 | 0.33% | 0.20% | 3.6 | 0.56% | 0.33% |
| keryx review plan | code | 2.4 | 0.49% | 0.22% | 2.8 | 0.45% | 0.21% |
| sh: ls | batch | 3.9 | 0.71% | 0.19% | 5.6 | 0.74% | 0.22% |
| git diff | code | 2.8 | 0.71% | 0.18% | 4.1 | 0.76% | 0.22% |
| sh: grep | batch | 3.2 | 0.48% | 0.25% | 2.9 | 0.38% | 0.14% |
| gh pr checks | code | 2.7 | 0.81% | 0.18% | 3.4 | 0.79% | 0.20% |
| keryx review override-reviewers | code | 0.7 | 0.46% | 0.18% | 0.9 | 0.44% | 0.17% |
| keryx review ledger | code | 2.4 | 0.45% | 0.19% | 2.7 | 0.37% | 0.16% |
| keryx flow task | code | 3.0 | 0.61% | 0.15% | 5.2 | 0.80% | 0.16% |
| git show | code | 1.6 | 0.32% | 0.13% | 1.9 | 0.31% | 0.14% |
| git log | code | 1.5 | 0.30% | 0.15% | 1.7 | 0.29% | 0.13% |
| git push | code | 1.7 | 0.37% | 0.11% | 2.3 | 0.36% | 0.14% |
| sh: wc | batch | 0.9 | 0.16% | 0.05% | 1.8 | 0.30% | 0.14% |
| keryx review ingest | code | 1.8 | 0.40% | 0.10% | 2.1 | 0.36% | 0.09% |
| sh: cat | batch | 1.1 | 0.21% | 0.11% | 1.6 | 0.20% | 0.08% |
| git status | code | 3.3 | 0.80% | 0.11% | 4.0 | 0.78% | 0.08% |
| keryx flow complete | code | 0.7 | 0.19% | 0.10% | 0.9 | 0.19% | 0.09% |
| keryx review tier | code | 1.1 | 0.18% | 0.09% | 1.1 | 0.15% | 0.09% |
| ToolSearch | batch | 3.4 | 0.66% | 0.10% | 3.8 | 0.61% | 0.06% |
| keryx review readiness | code | 0.7 | 0.12% | 0.08% | 0.8 | 0.12% | 0.08% |
| keryx ctx read | batch | 1.6 | 0.31% | 0.08% | 1.9 | 0.28% | 0.07% |
| keryx review start | code | 0.4 | 0.08% | 0.08% | 0.5 | 0.07% | 0.07% |
| keryx review next | code | 2.8 | 0.64% | 0.08% | 3.3 | 0.59% | 0.07% |
| task list update | batch | 11.4 | 3.28% | 0.08% | 12.7 | 3.04% | 0.06% |
| keryx review comments | code | 0.9 | 0.16% | 0.07% | 1.0 | 0.15% | 0.07% |
| gh run list | code | 0.9 | 0.18% | 0.07% | 0.9 | 0.16% | 0.07% |
| git rev-parse | code | 1.2 | 0.28% | 0.07% | 1.5 | 0.26% | 0.05% |
| gh run rerun | code | 0.4 | 0.07% | 0.03% | 0.4 | 0.19% | 0.09% |
| git tag | code | 0.4 | 0.09% | 0.05% | 0.3 | 0.08% | 0.06% |
| keryx ctx show | batch | 0.2 | 0.09% | 0.05% | 0.2 | 0.08% | 0.06% |
| gh run watch | code | 0.3 | 0.07% | 0.06% | 0.3 | 0.07% | 0.05% |
| keryx flow ac | code | 0.9 | 0.21% | 0.05% | 1.5 | 0.25% | 0.05% |
| keryx review blast-radius | code | 0.6 | 0.14% | 0.05% | 0.6 | 0.11% | 0.05% |
| keryx review chunks | code | 0.3 | 0.08% | 0.05% | 0.3 | 0.08% | 0.05% |
| keryx review verify-run | code | 1.8 | 0.35% | 0.04% | 1.9 | 0.31% | 0.04% |
| gh pr ready | code | 0.3 | 0.07% | 0.04% | 0.4 | 0.06% | 0.04% |
| gh pr merge | code | 0.6 | 0.12% | 0.04% | 0.6 | 0.10% | 0.03% |
| keryx review decide-premise | code | 1.2 | 0.28% | 0.04% | 1.4 | 0.25% | 0.04% |
| git checkout | code | 0.2 | 0.03% | 0.02% | 0.5 | 0.07% | 0.05% |
| keryx review report-parity | code | 0.3 | 0.04% | 0.03% | 0.3 | 0.04% | 0.03% |
| git (other) | code | 0.4 | 0.08% | 0.03% | 0.6 | 0.09% | 0.03% |
| keryx review budget | code | 0.4 | 0.09% | 0.03% | 0.7 | 0.11% | 0.03% |
| gh auth switch | code | 1.0 | 0.23% | 0.04% | 1.5 | 0.48% | 0.02% |
| gh pr create | code | 0.5 | 0.08% | 0.03% | 0.9 | 0.11% | 0.03% |
| git branch | code | 0.4 | 0.08% | 0.04% | 0.5 | 0.08% | 0.02% |
| keryx flow check-complete | code | 0.4 | 0.06% | 0.03% | 0.6 | 0.08% | 0.03% |
| git merge | code | 0.1 | 0.02% | 0.02% | 0.3 | 0.03% | 0.03% |
| keryx flow list | code | 0.2 | 0.04% | 0.03% | 0.5 | 0.08% | 0.02% |
| git ls-files | code | 0.2 | 0.04% | 0.02% | 0.3 | 0.04% | 0.02% |
| keryx flow origin | code | 0.2 | 0.03% | 0.02% | 0.4 | 0.05% | 0.02% |
| keryx review context-collect | code | 0.6 | 0.09% | 0.02% | 0.7 | 0.08% | 0.02% |
| gh auth status | code | 0.4 | 0.09% | 0.02% | 0.4 | 0.08% | 0.01% |
| keryx review estimate | code | 0.1 | 0.02% | 0.02% | 0.1 | 0.02% | 0.02% |
| keryx review consolidate | code | 0.2 | 0.04% | 0.02% | 0.3 | 0.03% | 0.02% |
| keryx review retry-plan | code | 0.1 | 0.03% | 0.02% | 0.1 | 0.03% | 0.02% |
| git merge-base | code | 0.2 | 0.02% | 0.01% | 0.3 | 0.03% | 0.02% |
| keryx review verdict | code | 0.4 | 0.08% | 0.02% | 0.5 | 0.06% | 0.01% |
| git restore | code | 0.1 | 0.02% | 0.02% | 0.1 | 0.01% | 0.01% |
| git config | code | 0.1 | 0.03% | 0.01% | 0.1 | 0.03% | 0.01% |
| sh: find | batch | 0.1 | 0.02% | 0.01% | 0.2 | 0.02% | 0.02% |
| git cherry-pick | code | 0.1 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| keryx flow implemented | code | 0.1 | 0.02% | 0.01% | 0.1 | 0.02% | 0.01% |
| git rebase | code | 0.2 | 0.02% | 0.02% | 0.1 | 0.02% | 0.01% |
| git commit | code | 0.3 | 0.06% | 0.01% | 0.3 | 0.06% | 0.01% |
| git ls-remote | code | 0.1 | 0.03% | 0.00% | 0.3 | 0.06% | 0.02% |
| keryx review dispatch-check | code | 0.8 | 0.17% | 0.01% | 0.9 | 0.15% | 0.01% |
| git grep | code | 0.1 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| keryx review severity-audit | code | 0.2 | 0.03% | 0.01% | 0.2 | 0.03% | 0.01% |
| keryx flow init | code | 0.1 | 0.01% | 0.01% | 0.8 | 0.07% | 0.01% |
| git switch | code | 0.4 | 0.06% | 0.01% | 0.3 | 0.05% | 0.01% |
| sh: head | batch | 0.4 | 0.06% | 0.01% | 0.5 | 0.05% | 0.01% |
| git remote | code | 0.1 | 0.02% | 0.01% | 0.2 | 0.02% | 0.01% |
| keryx review mutate | code | 0.4 | 0.06% | 0.01% | 0.5 | 0.06% | 0.01% |
| gh pr close | code | — | — | — | 0.1 | 0.02% | 0.02% |
| gh pr list | code | 0.2 | 0.05% | 0.00% | 0.3 | 0.06% | 0.01% |
| keryx review slice | code | 0.1 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| sh: tail | batch | 0.4 | 0.08% | 0.00% | 0.6 | 0.10% | 0.01% |
| keryx flow recover | code | — | — | — | 0.1 | 0.01% | 0.01% |
| keryx flow freeze | code | — | — | — | 0.4 | 0.04% | 0.01% |
| keryx memory search | batch | 0.3 | 0.05% | 0.00% | 0.3 | 0.04% | 0.00% |
| gh pr edit | code | 0.2 | 0.05% | 0.00% | 0.3 | 0.04% | 0.00% |
| keryx review loop | code | 0.2 | 0.04% | 0.00% | 0.2 | 0.04% | 0.00% |
| keryx review complete | code | 0.1 | 0.03% | 0.00% | 0.1 | 0.03% | 0.00% |
| git worktree | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| keryx review required | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| git rev-list | code | 0.1 | 0.02% | 0.00% | 0.0 | 0.01% | 0.00% |
| keryx flow owner | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| gh (other) | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.02% | 0.00% |
| keryx ctx diff | batch | 0.1 | 0.02% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review confirm-plan | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review scope | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review waive-mutation | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review accounts | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| git ls-tree | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx wiki ask | batch | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| gh release view | code | 0.1 | 0.01% | 0.00% | — | — | — |
| gh repo view | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| gh auth token | code | — | — | — | 0.1 | 0.02% | 0.00% |
| keryx flow check | code | — | — | — | 0.1 | 0.01% | 0.00% |
