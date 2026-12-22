# Plan

## Approach

Follow `docs/requirements/keryx-desktop-change-review/implementation-plan.md` 0.1.1, waves 0–3. Wave 4 is dropped by D1 and the scope decision.

The work starts with one shared seam (T0.3): types, command stubs and their registration, SSH match-arm stubs, settings keys, TS wrappers and the `LineComment.rev` type. Once that seam is merged, lanes A, B, C and N can run in parallel in separate worktrees without editing the same files.

Rejected alternatives:

- **One big PR.** Too much for one review and serializes everything.
- **Per-requirement PRs without a seam.** Every PR would touch `lib.rs`, `commands.ts` and `panels.rs` and conflict with the others.

### Branch and PR model

1. **Integration branch:** `fix-/rex-keryx-comparison-65c3b9`. It is pushed to `origin` and carries the flow folder and the requirements package.
2. **One branch per task.** Each task gets a branch `cr/<task-id>-<slug>`, cut from the current integration head in its own worktree, made with `keryx worktree create` (the shared Metaproject-bound mechanism).
3. **Worker.** A `task-implementer` worker writes the code there and does not commit.
4. **Commit and PR.** The orchestrator commits the worker's `changed_files`, pushes the branch (per-command `GH_TOKEN` for MrCipherSmith) and opens a PR into the integration branch.
5. **Merge.** CI runs remotely: `ci.yml` and `desktop-check.yml` run on any `pull_request`. Merge happens with `gh pr merge --merge`, only after every check on the final head has finished green and the review round is clean. Never `--auto`.
6. **Final PR.** One PR from the integration branch into `main`, merged only on the owner's explicit command.

### Model tiers

Per the implementation plan:

| Tier | Tasks |
|---|---|
| Strong (Opus) | T0.3, A2, N1, E1 and the wave reviews |
| Middle (Sonnet) | T0.4, A1, A3, A4, A6, B1, B3, B4, C1, C2, N2, I1, I4 |
| Light (Haiku) | T0.2, A5, B2, B5, B6, Z1, Z2 |

### Verification

Tests are never run locally. Every check is a CI job on the PR. A task is done when its PR is merged into the integration branch with green CI.

## State × event matrix

Surfaces: the full-width review view (`src/changes/ReviewMode.tsx`), the "Affected" panel and the session list "Not viewed" mark.

| state \ event | base switch | file switch | turn ends / worktree changes | session switch / view closed (Esc) | retry / refresh |
|---|---|---|---|---|---|
| **loading bases** | queued; applied when bases arrive | — | reload after load | drop the response, no state write after unmount | — |
| **loaded (diff shown)** | list and diff reload for the new base; the cursor resets to change 1; the selected file is kept if present in the new base | diff of the new file, cursor at its first hunk, the base is kept | the list re-reads; the diff stays on screen until the new one arrives (as `ChangesPanel` does today); an open comment or Ask form is kept unless its lines vanished | transcript returns with the same scroll and composer draft (AC1) | re-read the list and the current diff |
| **empty ("No changes")** | other bases stay selectable | — | re-read; shows changes once they appear | as loaded | re-read |
| **PR head missing locally** | other bases work | — | — | as loaded | Fetch → re-read the bases; on success shows the diff, on failure an inline error and the fetch button again |
| **PR differs from local HEAD** | — | as loaded | re-check head; the mark updates | as loaded | — |
| **list or diff failed** | the error is cleared and the new base loads | the error stays only on the failed file | re-read | — | re-read; the error stays inline until success |
| **blame timed out or failed** | blame re-reads for the new base | blame loads lazily for the new file | — | — | the toggle off/on retries |
| **Affected: graph stale or missing** | — | the panel re-queries for the new file; the freshness warning stays | — | — | "Rebuild graph" is offered, never auto-run |
| **Ask pending (Side running)** | the answer still attaches to its original path and lines | as left | the answer still arrives; if the turn ended first, the Side refusal is shown inline | the answer is kept in the Side panel | — |
| **Not viewed mark set** | — | — | another turn end keeps the mark | showing the session clears it | — |

Every non-trivial cell maps to an AC below.
