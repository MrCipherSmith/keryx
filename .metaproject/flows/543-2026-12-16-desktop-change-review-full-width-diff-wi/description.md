# Description

## Problem

Keryx Desktop shows an agent's changes only in a narrow side-panel "Changes" tab: a flat file list and a unified diff of the working copy against `HEAD`. Committed-but-unpushed work and the linked PR cannot be compared. There is no full-width view, no keyboard hunk navigation, no side-by-side layout and no blame. A question about a fragment has to be retold in the composer, the impact on other files is not visible, and a session that finished in the background is easy to miss.

## Expected outcome

Requirements R1–R9 of `docs/requirements/keryx-desktop-change-review/prd.md` work in Desktop, per `specification.md` 0.2.0 (decisions D1–D5 accepted on 2026-12-16):

- R1 — full-width changes view (⌘⇧D / Esc);
- R2 — base selection (local / branch / PR, with a fresh PR-head check), including SSH projects;
- R3 — file tree and F7 hunk navigation;
- R4 — unified and side-by-side layouts, with the revision on old-side comments;
- R5 — inline blame;
- R6 — "Ask" about a fragment (a Side question while a turn runs, a plain message when idle);
- R7 — "Affected" panel from graph `imports` and `calls` edges;
- R8 — "Not viewed" mark and "Next to check" (⌘J);
- R9 — detachable review window.

## Delivery

- The feature branch `fix-/rex-keryx-comparison-65c3b9` is the integration branch. Every lane's work arrives there through its own PR, merged by the orchestrator after CI is green on the final head and review is clean.
- Tests run only in remote CI, never locally.
- The feature branch reaches `main` only on the owner's separate command.

## Out of scope

- Changes to the keryx core: F1 (Side question while idle, rejected by D1) and F2 (`endLine` on graph symbols, D5 — a separate flow).
- Notifications, the Dock badge and the Needs attention group (workspace-panels R1–R4).
- Writing to git from the view (stage, commit, revert), editing files, semantic diff.
