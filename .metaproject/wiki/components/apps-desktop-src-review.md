# Module apps/desktop/src/review

Version: 0.1.1
Type: component
Status: draft

## Summary

`apps/desktop/src/review` groups 63 file(s). Depends on `apps/desktop/src/components`, `src/review`, `apps/desktop/src/platform`. Exposes 4 public symbol(s).

## Overview

The Reviews UI for Keryx pull request reviews: the pull request board with review badges, the per-PR detail panel with its runs, outcome and publish dialogs, and the review cards shown inside sessions. The review itself runs in the Keryx CLI. This module starts it through `reviewRun` (`platform/reviewRuns`), polls its status and shows the snapshot the CLI returns.

## How it works

The board, the detail panel and the session cards are three entry points that share one run model.

- `ReviewBoard.tsx` renders the list. `ProjectReviewBoard` is the same component, exported for project windows; the project window passes in its data from the GitHub layer (`github/pulls.ts`, `github/workspace.tsx`). The standalone `load` and `viewOnly` props serve the board's own tests.
- `model.ts` holds the pure rules: filter dimensions and quick filters (`filterReviews`, `stateQuery`), the lane lists and card placement (`LANES`, `drawnLanes`, `reviewLane`), and the reason line and outdated note of a card (`laneReason`, `reviewNote`).
- `useReviewRuns.ts` is the hook behind one pull request's runs. It sends actions through `reviewRun`, and reads status through `readRunStatus` in `runPolling.ts`, which skips an automatic read while a backoff window set by a rate-limit or `unavailable:` error is open.
- `ReviewWorkspace.tsx` holds one pull request's runs. It renders the attempts (`ReviewRuns.tsx`), the progress (`ReviewProgress.tsx`) and the launch flow: `RunLaunchDialog` wraps `ReviewLaunchDialog.tsx`. `ReviewDetail.tsx` is the per-PR panel.
- `SessionReviewActivity.tsx` shows the review cards that a session's turns produced, and `reviewCardPinned` decides which ones are pinned. `reviewPlacement.ts` holds `oneCardPerRange` (one card per round) and `splitReviewCards` (pinned and timeline cards). `App.tsx` calls both.
- `reviewTurn.ts` builds the text of a review turn sent into a session (`reviewStartTurn`, `reviewContinueTurn`) and holds `assertReviewLaunch`, the launch checks for a session start. `prWork.ts` links a pull request to its sessions and Flows: `prFlowIndex` lists open Flows first, then done, then closed, and `prWorkFlow` picks the first that is not closed for a session, Fix findings or a review.

## Key concepts

- `ReviewCard` (`types.ts`): one pull request row, with the GitHub fields and the local review badge (`localReview`).
- Run and revision: a `DeskRun` is one review attempt, and a `DeskRevision` is a base and head SHA pair (both types come from `src/review/desk-run-types`). `sameRange`, re-exported by `useReviewRuns.ts` from `src/review/board-badges`, compares a run or card with a revision, so a review of an older head is not shown as current.
- Round: a session review round is one `SessionReviewLink` (`sessionReview.ts`). One range can have several rounds; `oneCardPerRange` keeps one card per round.
- Lanes: status lanes (Draft, Waiting for review, Changes requested, Approved, Merged, Closed) or role lanes (Requested from me, Mine, Others), both defined in `model.ts`.
- Pinned round: a session round that `reviewCardPinned` (in `SessionReviewActivity.tsx`) marks as pinned, from its run, whether it is the current round, and whether it can be continued. Other rounds stay in the timeline.

## Main flows

1. Board list: `ReviewBoard.tsx` passes `props.load`, or `fetchReviewBoard` by default, to `usePullsStore` in `github/pulls.ts`. `fetchReviewBoard` in `platform/review.ts` invokes `review_board`. `ReviewBoard.tsx` applies `filterReviews` from `model.ts` to the cards.
2. Start a review from the detail panel: `ReviewLaunchDialog.tsx` calls `onApply`, which is the handler `RunLaunchDialog` (`ReviewWorkspace.tsx`) passes in. It refuses when the card is not open, is stale, or no longer matches the revision (`sameRange`). Then it calls `runCommand` with `kind: "start"`. The start is confirmed when the snapshot has a `startedSessionId`, or a `startedRunId` that appears in its `runs`; otherwise it throws. For session starts, `App.tsx` runs `assertReviewLaunch` from `reviewTurn.ts` before it sends the turn.
3. Live status: `useReviewRuns.ts` sets a 3 s timer while a run is active and a 15 s timer otherwise. `readRunStatus` in `runPolling.ts` skips an automatic read while the backoff window is open. The window is 60 s after a rate-limit error and 12 s after an `unavailable:` error, doubling on each repeat up to 5 minutes.
4. Session cards: `App.tsx` calls `splitReviewCards(oneCardPerRange(sessionReviews), activeReviews)`. That gives the pinned cards and the timeline cards. `SessionReviewActivity.tsx` renders the cards, and `reviewCardPinned` in the same file decides which rounds count as pinned.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ReviewBoardProps` (interface)
- `ReviewBoard` (function)
- `ProjectReviewBoard`
- `badgesEqual`

### Key files

- `apps/desktop/src/review/ReviewBoard.tsx` - imported by 5, imports 33
- `apps/desktop/src/review/types.ts` - imported by 37, imports 1
- `apps/desktop/src/review/ReviewDetail.tsx` - imported by 4, imports 27
- `apps/desktop/src/review/ReviewRuns.tsx` - imported by 4, imports 21
- `apps/desktop/src/review/ReviewWorkspace.tsx` - imported by 4, imports 21
- `apps/desktop/src/review/SessionReviewActivity.tsx` - imported by 3, imports 22

### Depends on

- `apps/desktop/src/components` - 66 import(s)
- `src/review` - 55 import(s)
- `apps/desktop/src/platform` - 26 import(s)
- `apps/desktop/src/lib` - 22 import(s)
- `apps/desktop/src/acp` - 4 import(s)
- `apps/desktop/src/reviews` - 4 import(s)

### Depended on by

- `apps/desktop/src/github` - 15 import(s)
- `apps/desktop/src/reviews` - 15 import(s)
- `apps/desktop/src` - 12 import(s)
- `apps/desktop/src/session` - 4 import(s)
- `apps/desktop/src/test` - 4 import(s)
- `apps/desktop/src/platform` - 1 import(s)

### Dependency basis

- Production imports only: 68 import(s) from test file(s) (e.g. `apps/desktop/src/github/GitHubBoardModal.dom.test.tsx`) excluded from the two sections above in both directions.

### Graph signals

- Files: 63
- Cross-module imports: 189

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module apps/desktop/src/components](apps-desktop-src-components.md)
- [Module src/review](src-review.md)
- [Module apps/desktop/src/platform](apps-desktop-src-platform.md)
- [Module apps/desktop/src/lib](apps-desktop-src-lib.md)
- [Module apps/desktop/src/acp](apps-desktop-src-acp.md)
- [Module apps/desktop/src/reviews](apps-desktop-src-reviews.md)
- [Module apps/desktop/src/github](apps-desktop-src-github.md)
- [Module apps/desktop/src](apps-desktop-src.md)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
