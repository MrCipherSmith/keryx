# Baseline: review-orchestrator and flow-orchestrator

Status: PRELIMINARY, measured 2026-12-22. The owner chose candidate A first, as a trial (see `trial.md`). The review of pull request 1740 found errors in how the command selects runs and names steps, and a wrong cache-write price for main sessions; measure again after the fix. The 57% of candidate A cannot be reached today: a round starts at about 208k tokens.

Period: sessions changed in the 21 days up to 2026-12-22. All runs are from before pull request 1733 (whole-wave dispatch), so this is the "before" side for it too.

Sources: `keryx skills cost <skill> --subagents --json` (full output in `baseline/`, numbers and fixed names only). Rows marked † come from a one-off script over the same runs, because the command does not split them.

| | review-orchestrator | flow-orchestrator |
|---|---|---|
| Runs | 24 | 20 |
| Spend, input-token equivalents | about 640M | about 567M |
| Share of the three largest runs † | 33% | 36% |
| Median turns per run | about 353 | about 370 |
| Median context per turn | about 476k | about 470k |
| Re-reading context | 82% | 81% |
| Verdict `ai` / `code` / `batch`, share of spend | 68% / 15% / 16% | 69% / 16% / 14% |

17 of the 27 sessions loaded both skills and are in both columns. Do not add the columns.

## Expected savings

Shares of today's spend. They overlap and must not be added: with a smaller context every removed turn is worth less.

| | Candidate | review | flow | How firm |
|---|---|---|---|---|
| A | Smaller context: no turn re-reads more than 150k tokens † | up to 57% | up to 56% | Upper bound before the cost of restarts and re-read files. At 100k: 65% / 64%; at 200k: 50% / 49% |
| A1 | Only the context already there when the skill loads | up to 14% | up to 8% | Counted up to the first compaction |
| B | Subagent replies gathered per wave instead of waking the session one by one † | up to 7% | up to 8% | Turns that answer one reply with text only: 29 and 34 per run. One per wave must stay |
| C | `keryx review` steps: one command per phase, with output that needs no script | up to 4.5% | up to 5% | Script glue 3.5% / 3.8% plus removable turns 1.0% / 1.1%. The glue also holds real judgment |
| D | Payload and package scripts † | up to 5% | up to 5% | Part of it goes away with 1733 in keryx shell; measure again after it |
| E | `git`, `gh` and CI reading | up to 7% | up to 7% | Removable turns 3.0% / 3.2% plus scripts around them 4.3% / 3.8% † |
| F | Reads and searches sent together | up to 5% | up to 5% | An instruction, not code; models follow it unevenly |

Not a keryx step: the host's task-list and wrap-up calls take 8% and 6%, and the closing message after a wrap-up another 4% and 3% †.

## What the numbers say

1. The context size decides the cost. Every other candidate together is smaller than A.
2. Half of the spend is work done after a subagent's reply woke the session (45% and 55%) †. Replies arrive one at a time and each is answered at full context.
3. Turning commands into code (C and D) is worth less than expected, but it also makes A possible: a round can only move to a fresh context when its state is in files and one command reads it back.

## Proposed order

1. A: run each review round, and each flow phase, from the files on disk in a fresh context. Try it on one real round first and compare findings.
2. B: collect a wave's replies before the orchestrator acts.
3. C: one command per review phase, after pull request 1733 has merged.

E and F are small and can follow. D waits for 1733.

## Limits

- Weights, not money. A run includes other work done in the session after the skill loaded.
- Few large runs carry a third of the spend, so a comparison must be per round, not in total.
- A is arithmetic over past runs, not a trial. Its risk is lost context, so quality must be compared as well as cost.
- The sessions being measured include this one, so a repeated run differs slightly.

## Every `code` and `batch` step

Saving is the upper bound: the step's share times the part of its turns that follow another turn of the same verdict.

| Step | Verdict | review: turns/run | share | saving | flow: turns/run | share | saving |
|---|---|---|---|---|---|---|---|
| Read | batch | 24.4 | 4.57% | 1.68% | 23.2 | 3.86% | 1.85% |
| keryx ctx rg | batch | 19.0 | 3.68% | 1.73% | 19.4 | 3.40% | 1.67% |
| sh: sed | batch | 6.6 | 1.18% | 0.64% | 6.0 | 0.94% | 0.48% |
| git fetch | code | 4.0 | 1.36% | 0.33% | 4.5 | 1.41% | 0.37% |
| gh run view | code | 3.7 | 0.64% | 0.33% | 2.7 | 0.47% | 0.28% |
| git add | code | 4.8 | 1.14% | 0.22% | 5.9 | 1.30% | 0.37% |
| gh pr view | code | 5.0 | 1.46% | 0.29% | 4.6 | 1.44% | 0.30% |
| gh api | code | 2.4 | 0.40% | 0.23% | 2.7 | 0.49% | 0.26% |
| sh: ls | batch | 3.3 | 0.56% | 0.17% | 4.7 | 0.68% | 0.21% |
| keryx review plan | code | 2.1 | 0.42% | 0.17% | 2.4 | 0.45% | 0.19% |
| sh: grep | batch | 3.3 | 0.50% | 0.21% | 2.7 | 0.42% | 0.13% |
| git diff | code | 2.4 | 0.54% | 0.12% | 3.8 | 0.73% | 0.20% |
| keryx review ledger | code | 2.0 | 0.41% | 0.15% | 2.2 | 0.41% | 0.16% |
| gh pr checks | code | 3.8 | 0.79% | 0.16% | 3.5 | 0.73% | 0.13% |
| git log | code | 1.7 | 0.32% | 0.14% | 1.6 | 0.30% | 0.14% |
| git show | code | 1.7 | 0.33% | 0.12% | 1.6 | 0.30% | 0.14% |
| keryx flow status | code | 0.5 | 0.42% | 0.08% | 1.0 | 0.53% | 0.17% |
| keryx review override-reviewers | code | 0.5 | 0.26% | 0.10% | 0.7 | 0.30% | 0.11% |
| keryx flow task | code | 2.1 | 0.43% | 0.08% | 4.5 | 0.77% | 0.13% |
| keryx review ingest | code | 1.4 | 0.33% | 0.10% | 1.7 | 0.36% | 0.11% |
| git push | code | 1.4 | 0.29% | 0.08% | 1.9 | 0.34% | 0.12% |
| gh auth switch | code | 2.0 | 0.43% | 0.11% | 1.6 | 0.49% | 0.08% |
| gh run rerun | code | 0.7 | 0.11% | 0.06% | 0.5 | 0.17% | 0.11% |
| sh: wc | batch | 1.1 | 0.17% | 0.06% | 1.5 | 0.26% | 0.11% |
| git status | code | 3.6 | 0.77% | 0.09% | 3.8 | 0.78% | 0.07% |
| keryx flow complete | code | 0.5 | 0.15% | 0.07% | 0.7 | 0.17% | 0.08% |
| sh: cat | batch | 1.2 | 0.19% | 0.08% | 1.4 | 0.15% | 0.06% |
| ToolSearch | batch | 3.7 | 0.68% | 0.08% | 3.6 | 0.66% | 0.06% |
| keryx review readiness | code | 0.5 | 0.09% | 0.06% | 0.6 | 0.11% | 0.07% |
| gh pr merge | code | 1.2 | 0.24% | 0.08% | 0.7 | 0.13% | 0.05% |
| keryx review start | code | 0.3 | 0.06% | 0.06% | 0.4 | 0.07% | 0.07% |
| task list update | batch | 17.9 | 4.28% | 0.06% | 13.3 | 3.27% | 0.06% |
| keryx review next | code | 2.2 | 0.49% | 0.06% | 2.6 | 0.54% | 0.06% |
| keryx ctx read | batch | 1.3 | 0.24% | 0.06% | 1.5 | 0.25% | 0.06% |
| gh run list | code | 1.0 | 0.20% | 0.05% | 0.7 | 0.14% | 0.06% |
| git (other) | code | 0.7 | 0.15% | 0.08% | 0.4 | 0.09% | 0.03% |
| keryx review tier | code | 0.8 | 0.14% | 0.05% | 0.9 | 0.14% | 0.06% |
| git rev-parse | code | 1.1 | 0.23% | 0.05% | 1.1 | 0.23% | 0.04% |
| git tag | code | 0.4 | 0.09% | 0.04% | 0.2 | 0.07% | 0.06% |
| keryx flow ac | code | 0.7 | 0.16% | 0.04% | 1.2 | 0.23% | 0.05% |
| git checkout | code | 0.4 | 0.06% | 0.04% | 0.4 | 0.07% | 0.04% |
| keryx review blast-radius | code | 0.5 | 0.11% | 0.04% | 0.5 | 0.10% | 0.04% |
| keryx review chunks | code | 0.2 | 0.06% | 0.04% | 0.2 | 0.07% | 0.04% |
| gh pr create | code | 0.8 | 0.13% | 0.04% | 0.9 | 0.14% | 0.04% |
| git branch | code | 0.8 | 0.15% | 0.04% | 0.6 | 0.13% | 0.03% |
| keryx review verify-run | code | 1.4 | 0.29% | 0.03% | 1.6 | 0.31% | 0.04% |
| gh pr ready | code | 0.2 | 0.05% | 0.03% | 0.3 | 0.06% | 0.04% |
| keryx ctx show | batch | 0.1 | 0.05% | 0.03% | 0.1 | 0.05% | 0.04% |
| gh run watch | code | 0.3 | 0.06% | 0.03% | 0.2 | 0.05% | 0.03% |
| keryx review decide-premise | code | 0.9 | 0.22% | 0.03% | 1.1 | 0.23% | 0.03% |
| keryx review report-parity | code | 0.2 | 0.03% | 0.03% | 0.2 | 0.04% | 0.03% |
| keryx review budget | code | 0.3 | 0.06% | 0.02% | 0.6 | 0.11% | 0.03% |
| keryx flow check-complete | code | 0.3 | 0.05% | 0.02% | 0.4 | 0.07% | 0.02% |
| keryx flow list | code | 0.1 | 0.03% | 0.02% | 0.4 | 0.07% | 0.02% |
| git merge | code | 0.1 | 0.02% | 0.02% | 0.2 | 0.03% | 0.03% |
| git grep | code | 0.2 | 0.06% | 0.03% | 0.1 | 0.01% | 0.01% |
| sh: find | batch | 0.2 | 0.03% | 0.02% | 0.1 | 0.02% | 0.01% |
| keryx flow origin | code | 0.1 | 0.02% | 0.01% | 0.3 | 0.04% | 0.02% |
| git ls-files | code | 0.2 | 0.04% | 0.02% | 0.2 | 0.04% | 0.02% |
| git ls-remote | code | 0.3 | 0.05% | 0.02% | 0.4 | 0.06% | 0.02% |
| keryx review estimate | code | 0.0 | 0.01% | 0.01% | 0.1 | 0.02% | 0.02% |
| keryx review consolidate | code | 0.2 | 0.03% | 0.01% | 0.2 | 0.03% | 0.02% |
| git merge-base | code | 0.1 | 0.02% | 0.01% | 0.2 | 0.02% | 0.02% |
| sh: head | batch | 0.5 | 0.07% | 0.02% | 0.5 | 0.06% | 0.01% |
| gh auth status | code | 0.4 | 0.08% | 0.02% | 0.4 | 0.08% | 0.01% |
| git switch | code | 0.4 | 0.08% | 0.02% | 0.2 | 0.04% | 0.01% |
| keryx review verdict | code | 0.3 | 0.07% | 0.02% | 0.3 | 0.06% | 0.01% |
| git config | code | 0.1 | 0.02% | 0.01% | 0.1 | 0.03% | 0.01% |
| git cherry-pick | code | 0.0 | 0.01% | 0.01% | 0.1 | 0.01% | 0.01% |
| git restore | code | 0.1 | 0.02% | 0.02% | 0.1 | 0.01% | 0.01% |
| keryx flow implemented | code | 0.1 | 0.02% | 0.01% | 0.1 | 0.02% | 0.01% |
| keryx flow init | code | 0.1 | 0.01% | 0.01% | 0.7 | 0.07% | 0.02% |
| git commit | code | 0.2 | 0.04% | 0.01% | 0.2 | 0.06% | 0.01% |
| git rebase | code | 0.1 | 0.02% | 0.01% | 0.1 | 0.02% | 0.01% |
| keryx review dispatch-check | code | 0.7 | 0.15% | 0.01% | 0.8 | 0.15% | 0.01% |
| keryx flow freeze | code | — | — | — | 0.4 | 0.04% | 0.02% |
| git remote | code | 0.1 | 0.02% | 0.01% | 0.2 | 0.02% | 0.01% |
| sh: rg | batch | 0.2 | 0.04% | 0.01% | — | — | — |
| keryx review context-collect | code | 0.3 | 0.04% | 0.01% | 0.3 | 0.04% | 0.01% |
| keryx review ci-triage | code | — | — | — | 0.1 | 0.01% | 0.01% |
| gh pr list | code | 0.2 | 0.04% | 0.00% | 0.3 | 0.06% | 0.01% |
| sh: tail | batch | 0.5 | 0.10% | 0.00% | 0.5 | 0.11% | 0.01% |
| keryx flow recover | code | — | — | — | 0.1 | 0.01% | 0.01% |
| git rev-list | code | 0.2 | 0.03% | 0.01% | 0.0 | 0.00% | 0.00% |
| git worktree | code | 0.1 | 0.03% | 0.00% | 0.3 | 0.03% | 0.00% |
| gh release view | code | 0.2 | 0.01% | 0.00% | — | — | — |
| keryx memory search | batch | 0.3 | 0.05% | 0.00% | 0.3 | 0.05% | 0.00% |
| gh pr edit | code | 0.2 | 0.04% | 0.00% | 0.2 | 0.04% | 0.00% |
| keryx review doctor | code | 0.1 | 0.03% | 0.00% | — | — | — |
| keryx review complete | code | 0.1 | 0.02% | 0.00% | 0.1 | 0.03% | 0.00% |
| keryx review required | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.02% | 0.00% |
| keryx flow owner | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.02% | 0.00% |
| keryx review retry-plan | code | 0.0 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| gh pr diff | code | 0.1 | 0.01% | 0.00% | 0.0 | 0.00% | 0.00% |
| keryx ctx diff | batch | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| gh (other) | code | 0.0 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review scope | code | 0.0 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review waive-mutation | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx review accounts | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| git ls-tree | code | 0.1 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| keryx wiki ask | batch | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| gh repo view | code | 0.0 | 0.01% | 0.00% | 0.0 | 0.01% | 0.00% |
| keryx review slice | code | 0.0 | 0.01% | 0.00% | 0.1 | 0.01% | 0.00% |
| git clone | code | 0.1 | 0.00% | 0.00% | 0.1 | 0.01% | 0.00% |
| git stash | code | 0.0 | 0.00% | 0.00% | 0.1 | 0.00% | 0.00% |
| gh auth token | code | — | — | — | 0.1 | 0.02% | 0.00% |
| gh pr close | code | — | — | — | 0.1 | 0.01% | 0.00% |
| keryx flow check | code | — | — | — | 0.1 | 0.01% | 0.00% |
| gh run download | code | — | — | — | 0.0 | 0.00% | 0.00% |
| keryx flow next | code | — | — | — | 0.0 | 0.00% | 0.00% |
