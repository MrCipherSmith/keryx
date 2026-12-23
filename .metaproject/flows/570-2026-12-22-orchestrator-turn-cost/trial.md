# Trial: one review round in a fresh context

Run on 2026-12-22: pull request 1740 at `5345026af`, round 1, full default set, in a new session. Compared with 28 past rounds of this repository from the same 21 days (one-off script; a round runs from `review start` or `review plan` to the first closing check after the reviewers).

Cache writes are priced by their real lifetime here (1 hour: 2, 5 minutes: 1.25), so these figures are higher than the ones in `baseline.md`.

## Cost of the orchestrator

| | Trial | 28 past rounds, median | 7 past rounds with 10-26 reviewer dispatches, median |
|---|---|---|---|
| Turns | 65 | 90 | 72 |
| Spend | 2.7M (3.2M with loading the skill) | 6.1M | 5.4M (2.5M to 24.7M) |
| Spend per turn | 42k | 66k | 74k |
| Spend per reviewer dispatch | 125k | 163k | 249k |
| Median context | 254k | 496k | 300k |

- Per turn the fresh round cost about a third less. Against the seven rounds of similar size it cost 40-50% less, but those differ a lot in size, and one of them was as cheap as the trial (2.5M).
- The subagents of the trial cost 9.2M at the old weights, about three times the orchestrator. So the saving is roughly 15% of the whole round, not 40%.
- 16 of the 65 turns were text-only: replies still arrived one at a time (candidate B).

## Why the context was not small

| At | Context |
|---|---|
| First turn: host instructions, tool list, memory | 87k |
| After both skill files | about 175k |
| Before the first reviewer | about 208k |
| Median of the session | 239k |

The 150k cap of candidate A cannot be reached while the start and the skill alone take 175k.

## Quality

- All 9 default roles ran in both waves where they applied; none was dropped. Readiness 12 of 12. The mutation pass did not run, because it needs local test runs.
- 10 major, 29 minor (21 without repeats), 10 info. All 10 majors were confirmed by execution, none refuted.
- This shows that a round can start from the files on disk. It does not prove equal quality: there was no control round on the same head.

## Conclusions

1. A fresh context per round is worth doing, with an expected orchestrator saving of about a third.
2. The skill text matters. `baseline.md` counted only the reading; its 75k tokens are read again on every later turn. Loading details per phase becomes a candidate (G).
3. The subagents are the larger part of a round, so the report of AC11 matters more than expected.
4. The round found ten majors in the command that produced the baseline, and a wrong cache-write price for main sessions. All are fixed and the baseline was measured again the same day.

## Second round in a fresh context

Round 2 of the same pull request, `5345026af..3815f5822`, focused on the fixes. Both rounds priced by the same script, whole sessions, 1-hour cache writes at 2.

| | Round 1, full | Round 2, focused on the fixes |
|---|---|---|
| Orchestrator turns | 73 | 80 |
| Orchestrator spend | 3.2M | 3.2M |
| Spend per turn | 44k | 40k |
| Median context | 239k | 232k |
| Text-only turns | 17 | 34 |
| Subagents | 23 | 37 |
| Subagent spend | 9.2M | 17.0M |
| Whole round | 12.4M | 20.2M |

- The orchestrator's cost per turn in a fresh context is repeatable: 40-44k against a median of 66k in past rounds.
- A focused round was not cheaper: ten reviewers over the slices gave 31 dispatches. The number of dispatches and what each one reads decide the price of a round, not the orchestrator.
- 34 of 80 turns only answered one reply (candidate B).
