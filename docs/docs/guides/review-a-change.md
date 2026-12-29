# Review a change

keryx reviews a branch or a pull request with several specialised reviewers, checks their findings, and keeps the result in your repository. This page helps you choose the way that fits, and explains what you get.

## Choose a way

| You want | Do this |
|---|---|
| A review now, while you are at the keyboard | Ask the agent: "review this PR" or "review my branch" |
| Pull requests as cards, with the review and its rounds in one window | [Keryx Desktop](../desktop/reviews.md#run-a-review-from-a-card) |
| A comment on every pull request | [The GitHub Action](review-as-a-pr-bot.md) |
| One review that runs without you, now or on a schedule | [`keryx review run --autonomous`](autonomous-review.md) |

## What happens in a review

1. The agent loads the `review-orchestrator` skill. It works in your main session and starts the reviewers as subagents. An agent that cannot start subagents stops and says so.
2. The reviewers read the change in groups: logic, security and architecture first, then the areas the change touches, then tests.
3. keryx compares each finding with the code it quotes. A quote that is not in the file is marked.
4. A verifier tries to disprove the findings and removes the ones that do not hold.
5. The result is saved as a review package. You decide about each finding.

By default a review changes no code. Say "review --fix" to let the agent fix the findings and review again.

## What you get

The package is in `.metaproject/reviews/`, or in the flow's folder when the review belongs to a [flow](run-a-flow.md). It holds the reviewed commit, which reviewer read which files, the findings with their severity, your decisions, and the cost.

```bash
keryx review status <review>       # findings, coverage, what is still open
keryx review complete <review>     # close it, once every finding has a decision
```

`/reviews` in the shell shows how many findings were acted on and how many were wrong.

## Decisions that are yours

A few steps wait for you, for example confirming a large plan or deciding whether a finding rests on a true assumption. In `keryx shell` and Desktop you answer on a card. In another agent, the agent asks you in its own way and records your words. keryx cannot check that record, so it marks it differently from a card.

## Teach it your project

- Put your conventions in [project rules](apply-project-rules.md). Reviewers read them.
- Switch a reviewer off or always on under `reviewRoles` in `routing.config.json`.
- Let an [arbiter](review-arbiter.md) answer routine questions by your rules.

## Where to go next

- [The full review reference](review-with-a-record.md): rounds, limits, cost, mutation checks and every gate
- [Keep your code away from external services](keep-work-in-house.md)
- [`keryx review` in the CLI reference](../cli-reference.md#review)
