# Plan — flow 562

## Shape

One integration branch, one PR per lane into it, one PR into `main` at the end.

```
main ── feat/decision-ux-schedule-gate  (.claude/worktrees/decision-ux, orchestrator)
          ├─ feat/dux-toast-undo        lane A ─┐
          ├─ feat/dux-flow-next-step    lane B ─┤
          ├─ feat/dux-token-guard       lane C ─┤ wave 1: all six at once
          ├─ feat/dux-ask-no-preselect  lane D ─┤
          ├─ feat/dux-turn-guard-action lane E ─┤
          ├─ feat/dux-schedule-gate     lane F ─┘
          ├─ feat/dux-what-waits        lane G   wave 2: after B merges
          ├─ feat/dux-run-report        lane H   wave 2: after F merges
          └─ feat/dux-ui-canon          lane I   wave 2: after C merges
```

Each lane gets its own worktree from the current tip of `feat/decision-ux-schedule-gate`, made with
`keryx worktree create dux-<lane> --base feat/decision-ux-schedule-gate --branch feat/dux-<lane>`
(the shared mechanism binds it to the Metaproject).

## Lanes

| Lane | Item | Owns (may write) | Model | Size |
|---|---|---|---|---|
| A toast-undo | 4 | `components/Toasts.tsx` (+test), toast rules in `styles/components.css`, the issue move in `issues/IssuesBoard.tsx` (AC1 narrowed by the owner to the issue move; the review finding dismiss is not wired) | Sonnet 5.5 | M |
| B flow-next-step | 1, 3 | `flows/model.ts`, `flows/stateActions.test.ts`, `flows/model.test.ts`, `flows/FlowDetail.tsx`, `flows/FlowsBoard.tsx` | Sonnet 5.5 | S–M |
| C token-guard | 11 (S1, S2) | new `styles/tokens.test.ts`, `styles/tokens.css`, `styles/themes.css`, raw-literal lines in `styles.css`, `styles/feed.css`, `styles/panels.css`, `styles/delegate.css` | Sonnet 5.5 | S–M |
| D ask-no-preselect | 7b | `session/Approvals.tsx` (+its dom test), following the recommendation-journal arm (`_meta.keryx.preselected`; AC5 rewritten by the owner) | Sonnet 5.5 (first planned on Haiku 5.5; its attempt broke the experiment's arms and was redone on Sonnet) | S |
| E turn-guard-action | 12 | `src/review/turn-guard.ts` (+tests) | Sonnet 5.5 | S |
| F schedule-gate | 13, 14 | `src/trigger/config.ts`, new `src/trigger/gate.ts` + `gate-guard.ts`, `src/commands/trigger-agent-task.ts`, `src/trigger/record.ts`, `src/trigger/schedule-key.ts` and `schedule-verify.ts` (the gate enters the signed hash), schedule docs | **Opus 5.5** — the gate runs outside the sandbox and must be inside the confirmed/signed hash; a mistake is a security hole | M |
| G what-waits | 2 | new selector + line in `apps/desktop/src/shell/`, a "Needs you" list in `flows/FlowsBoard.tsx`, reuse of review/session attention sets | Sonnet 5.5 | M |
| H run-report | 15 | `src/commands/trigger-agent-task.ts`, `src/trigger/record.ts`, `src/scheduler/digest-delivery.ts`, `src/harness/external/codec/claude-cli.ts` (schema pass-through) | Sonnet 5.5 | M |
| I ui-canon | 11 (S3, S4) | new `.metaproject/rules/stacks/desktop-ui.mdc`, new `apps/desktop/src/design/canon.md` + a DOM test per canon snippet, pointer in the `review-frontend-conventions` skill | Sonnet 5.5 | M |

File overlap in wave 1: A and C both touch Desktop CSS. A writes only `styles/components.css` and must
not add raw colours (C's test would fail it); C does not touch toast rules. C merges first, A rebases.

Every lane adds its own `CHANGELOG.md` `[Unreleased]` line and the matching guide under `docs/docs/`
(lane C, D, E: none needed if no user-visible change — say so in the PR body).

## Models

- **Opus 5.5 (this session):** planning, every lane review, every merge, conflict resolution that
  needs judgment, the final `review-orchestrator` round, lane F implementation.
- **Sonnet 5.5:** lanes A, B, C, D, E, G, H, I; every real CI failure fix (reads logs, fixes, I push);
  review fix lanes FX-A, FX-B, FX-E (T16, T17, T20).
- **Opus 5.5 fix lanes:** FX-C notifications/state (T18) and FX-D gate (T19) — security- and
  concurrency-relevant.
- **Haiku 5.5:** CI flake reruns; the closing consistency pass over CHANGELOG lines and
  docs links across lanes before the PR into `main`.

## Process per lane

1. `keryx worktree create` the lane worktree from the feature tip.
2. `keryx skills resolve-context` for the lane's files; dispatch `task-implementer` (subagent-dispatch
   validated) with: Root pin to the lane worktree, the lane's ACs verbatim, owned files, the
   rules below. Shell writes in the lane worktree are allowed (the harness isolation hook refuses
   Edit/Write there).
3. Worker leaves changes uncommitted and returns `changed_files`. I review the diff, boundary-commit
   exactly those paths in the lane worktree, push with the per-command `GH_TOKEN` for MrCipherSmith,
   open the PR **into `feat/decision-ux-schedule-gate`**.
4. CI is the test signal (no local suites; a few-second typecheck is the only local check). No Rust
   change is planned; if one appears it is CI-only.
5. Merge into the feature branch with `gh pr merge --merge` only after every check on the final head
   has finished green; never `--auto`. Then `keryx flow task done`.
6. Lanes that start later (G, H, I) are created from the feature tip after their dependency merged.

## End

1. Haiku consistency pass; `keryx gdgraph build` in the integration worktree.
2. `keryx review budget` check, then one `review-orchestrator` round on the PR
   `feat/decision-ux-schedule-gate → main`; fix rounds through Sonnet `task-implementer`.
3. Completion choice to the operator. **Merging into `main` needs its own ask.**

## Rules every brief carries

`.metaproject/index.md` routing (`keryx ctx rg`, never raw rg/grep); no `git stash`, no `git add -A`;
no commit/push by the worker; no local test suites; no AI attribution; never edit `flow.json` or
frozen AC; first line of the reply is `STATUS:`.

## Deferred to a flow of its own (after flow 541 merges)

- Effect journal: generalises `src/review/publication-guard.ts`.
- Reason required to override the recommended review verdict: `verdictOverride` lives in
  `src/review/desk-publication.ts`, which flow 541 is changing.

## State × event matrix

Lanes A, B, D and G change Desktop UI state.

| state \ event | undo pressed | undo window expires | another undo toast arrives | view unmounts |
|---|---|---|---|---|
| item dismissed, undo toast shown (A) | item returns to its queue; toast closes | toast closes; the decision stands | replaces the earlier one; the earlier decision stands | toast stays (provider is app-level); undo still works |

| state \ event | flow status changes | flow blocked | user opens Blocked badge |
|---|---|---|---|
| detail open (B) | primary moves to the new next step; never two primaries | only Unblock is primary | popover shows the reason and one Unblock action (B) |

| state \ event | question opens | Enter pressed | free text typed |
|---|---|---|---|
| reversible ask (D) | nothing checked; Recommended badge shown, focus on it | no answer sent while nothing is checked | single choice: options clear |

| state \ event | data refresh | one source fails | click a clause |
|---|---|---|---|
| what-waits line (G) | counts update from the same hooks as the boards | that clause is omitted, never shown as 0 | navigates to the filtered view |

Lanes C, E, F, H, I: not applicable — tests, CLI, core logic and docs, no UI state.
