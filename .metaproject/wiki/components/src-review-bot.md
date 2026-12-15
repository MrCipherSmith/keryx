# Module src/review/bot

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/review/bot` is the headless pull request review bot: it reviews one same-repository pull request diff with a model, has a second model turn try to refute each finding, and records the survivors as a managed review. It then posts that review to GitHub as one pull request review, after screening every comment for secrets and injected instructions.

## Overview

`src/review/bot` is the headless reviewer for one pull request. For a same-repository pull request it asks a model for findings on the diff, has a second model turn try to refute each finding, and records the survivors as a managed review. A later step posts that review to GitHub as one review, after screening every comment. It also keeps per-pull state and computes metrics on whether the findings were acted on. Forks are refused before any model call. A finding that fails the output security check is withheld, not masked, because everything the bot writes is public.

## How it works

The module is split by direction. `run.ts` is the review pipeline. `runReviewBot` reads the pull request through a `GitHubPort`, runs the guards in `fork-guard.ts` (`checkSameRepo`, `checkPullOpen`), and compares the local checkout with the PR head using `shaMatchesHead`. It caps the diff with `capDiff` (`DEFAULT_MAX_DIFF_BYTES`, 200,000 bytes) and calls the model through an injected `runTurn`, so the module does not depend on a provider. The reviewer turn returns findings, parsed by `parseReviewerFindings`. Each finding then gets one verifier turn, and `parseVerifierVerdict` reads its verdict. Refuted findings are dropped. The rest are written with `createManagedReviewPackage` in ingest mode, and the run is appended to the bot state.

`post.ts` is the outbound half. `postBotReview` takes the newest run, or the one named by `review`. It refuses a run that was already posted or whose head is no longer the PR head. A finding becomes an inline comment only when its file appears in the diff (`parseDiffFiles`) and its line is in a hunk (`parseDiffHunks`). Anything else goes into the review body. `redaction.ts` screens each comment with `guardOutput`, `detectInjection` and `scanContent`, and a finding that fails is withheld as a whole. The default is a dry run. With `send`, `botMarker` (built from the head SHA) is checked against existing reviews before posting, so one commit gets one review.

`metrics.ts` is the read side. `computeBotMetrics` lists the review packages with `listReviewPackages` from `packages.ts`, counts each finding once by its `global_id`, and tallies dispositions through `findingDispositionState`. Precision is acted-on over acted-on plus dismissed-as-incorrect. A ratio with no data is `null` and prints as `n/a`. `refreshPullStates` updates the stored pull state from GitHub. State is JSON under `.metaproject/reviews/bot`, one file per pull request, at the path from `botStatePath`.

## Key concepts

- **Bot review run**: one `runReviewBot` pass, stored as a `BotRunRecord` with its head SHA, the diff facts (`BotDiffFacts`), and, once posted, `postedAt` and `reviewUrl`.
- **Reviewer and verifier**: two prompt roles. The reviewer returns findings in a fenced `keryx:findings` JSON block. The verifier returns a `VerifierVerdict` (`confirmed`, `refuted` or `unverifiable`) for one claim. A refuted finding never reaches the pull request.
- **Pull facts**: `PullFacts` is the GitHub view of a pull request (state, merged, head and base SHA, head and base repository). Every guard decides on it.
- **Review payload**: `ReviewPayload` is the single GitHub review: `commit_id`, event `COMMENT`, the body and the inline `comments`. `ReviewItem` is one finding before it is placed inline or in the body.
- **Withheld finding**: a finding that failed the output check. It is recorded with its categories and never masked into the payload.
- **Bot metrics**: `BotMetrics` and `ReviewRow` hold the counts behind precision and resolved-before-merge.

## Main flows

1. **Run a review.** `runReviewBot` reads the PR, applies the fork and open-state guards, and checks that the checkout is at the PR head. It gets the diff with `gitDiff`, runs the reviewer turn, and then runs one verifier turn per finding. The survivors are packaged, and the run is appended to the bot state for that PR.
2. **Post a review.** `postBotReview` picks the run and rejects it if it was already posted or is stale. It builds the candidates, screens them, and assembles the payload with `buildReviewPayload`. If a screen fails, `assemblePayload` drops the failing items and screens again, once. The result is a dry run unless `send` is set. With `send`, it checks for an existing review with the same marker, posts, and records `postedAt`.
3. **Measure the bot.** `computeBotMetrics` reads every review package and produces the precision and resolved-before-merge figures for `renderBotMetrics`. `refreshPullStates` runs first when the merge state needs to be current.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ReviewRow`
- `BotMetrics`
- `formatRatio`
- `computeBotMetrics`
- `renderBotMetrics`
- `refreshPullStates`
- `DEFAULT_MAX_DIFF_BYTES`
- `ModelTurnInput`
- `ModelTurnResult`
- `REVIEWER_NAME`
- `VERIFIER_NAME`
- `REVIEWER_SYSTEM_PROMPT`
- `VERIFIER_SYSTEM_PROMPT`
- `CappedDiff`
- `capDiff`
- `parseReviewerFindings`
- `VerifierVerdict`
- `parseVerifierVerdict`
- `BotDiffFacts`
- `BotRunRecord`

### Key files

- `src/review/bot/metrics.ts` - imported by 5, imports 6
- `src/review/bot/run.ts` - imported by 6, imports 5
- `src/review/bot/post.ts` - imported by 2, imports 6
- `src/review/bot/redaction.ts` - imported by 2, imports 3
- `src/review/bot/fork-guard.ts` - imported by 4, imports 0
- `src/review/bot/metrics.test.ts` - imported by 0, imports 4

### Depends on

- `src/review` - 9 import(s)
- `src/security` - 2 import(s)
- `src/security/detect` - 1 import(s)
- `src/lib` - 1 import(s)

### Depended on by

- `src/commands` - 4 import(s)
- `src/tui` - 2 import(s)

### Dependency basis

- Production imports only: 7 import(s) from test file(s) (e.g. `src/review/bot/metrics.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 12
- Cross-module imports: 13

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/review](src-review.md)
- [Module src/security](src-security.md)
- [Module src/security/detect](src-security-detect.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
