# Implementation Plan

Status: accepted 2026-12-22

## Approach

Introduce a **pass** inside a round instead of opening a new round for every new head before publication. One rule module decides what a new head means for a Review (`src/review/round-continuation.ts`, new):

- `roundStatus(review, attempts)` → `{ round, lastPass, published: {at, headSha} | null, skipped: {at} | null }`;
- `nextStep(status, pr, events)` → `catch-up` (unpublished, head differs) | `current` (head same; base-only move, R2) | `awaiting-author` | `new-round` | `pr-closed`.

`keryx review catch-up` and the R4 gate in `keryx review advance` call it; the watcher and Desktop read the same answer. Settings resolve through one function `roundOptions(attempt, round)`: the attempt's `options`, else `readDeskOptionsJson(round.settingsKey)`, minus `autoPublish` (R6).

Storage: `review.json` rounds gain `passes[]` (additive, `version: 1` stays; round fields mirror the last pass). `runs.sqlite` gains a `pass` column (ALTER, as for `round`); `roundFor` places a new range in the same round as a new pass while the round has no publication/skip, and opens `top + 1` only per R4. Session attempts record their run `options`.

Publication: the head-moved variant no longer requires the old base; a base-only move is current (R2). Primary action becomes "catch up" (a pass), not a new round.

Watcher: the "Follow review" automation routes a head change by publication state (unpublished → pass after the current one; published + author response → new round); base-only change is not a move. `on_head_move` (`head-move.ts`) decides follow/ask/ignore.

Desktop: session card follows the round (latest pass), shows "Раунд N · проход M · <head>", offers "Догнать до <sha>" which sends a continuation turn to the same session (same path as Continue review); background executor only when the session is busy/archived. Review panel primary action per spec «Экраны». Rust allow-lists `review catch-up`.

Skill: § Head moved step 4 = catch-up (`--session`), step 5 = "Догнать раунд"; advance only after an author response. Bundled and installed copies identical; preflight tests updated.

## Steps (tasks)

- T5 core: round-continuation rule module, review.json passes + `state round --pass`, store `pass` column + placement, session attempt `options`, R6 settings, R4 gate in advance with refusal codes, `catch-up` command. (ACs 1, 3, 5, 6, 7, 12)
- T6 publication (R2/R3) and operator answers by finding id. (ACs 4, 9) — depends on T5
- T7 watcher routing + on_head_move. (ACs 10, 11) — depends on T5
- T8 Desktop card, panel, publish dialog, PR card, Rust allow-list. (AC 8 + screens) — depends on T5
- T9 skill § Head moved + preflight tests, autonomous prompt, publish.ts hint. (AC 14) — depends on T5
- T10 CHANGELOG + guides. (AC 15) — depends on T6–T9
- T11 verify: AC→test map, push, draft PR, CI green. (AC 13, 16)

Delta correctness (AC 2) reuses C8 (`prior-round.ts`, `round-cut.ts`): a pass hands the previous pass's package as the prior round; T5 adds the test.

## State × event matrix

Session card (SessionReviewActivity) and Review panel hold state across events.

| state \ event | new head pushed | base-only move | pass finishes | round published / skipped | author pushes / re-requests after publish |
|---|---|---|---|---|---|
| pass running | card: "Догнать после завершения" queued per on_head_move; running pass untouched | no change | next pass starts if follow | — | — |
| round ready, unpublished | card + panel: "Догнать до <sha>" primary; publish offers "Догнать раунд" first, "Опубликовать как есть" (Comment) second | publish allowed, freshness current, no catch-up offered (AC4) | — | round closed; no catch-up | — |
| published, no author response | panel: "Ждёт ответа автора", no action; advance refuses `awaiting-author` | no change | — | — | becomes "Новый раунд" |
| published, author responded | "Новый раунд" | no change | — | — | — |
| PR closed/merged | no new round (`pr-closed`) | — | — | — | — |

## Risks

- Three round-number sources (sqlite `roundFor`, review.json `openReviewRound`, package `prRound`) must agree; a pass must not bump any of them.
- Existing tests encode "new head ⇒ new round" (D-R1, flow 521 AC6 preflight sentence); they change deliberately and the CHANGELOG says so.
- No local Rust toolchain: Rust changes are verified only in CI.
- Local test suites are not run (operator rule); CI is the signal.
