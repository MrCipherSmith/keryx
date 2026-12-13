# Desktop navigation stage 4: GitHub group and four main modules (R1, R2, R8, R9, R11)

Status: formalized by the orchestrator from the parent session's brief
Source: `docs/requirements/keryx-desktop-navigation/implementation-plan.md` "Этап 4"; spec `specification.md` (frozen D1–D13, AC1–AC20, 2026-12-12)

## Problem

Keryx Desktop's project window still has six main modules: Sessions, Flows, Reviews, Pull requests, Issues and Metaproject.
Stages 0–3 built the kit (`Tabs`, `Dialog` wide/full), the GitHub data layer (`src/github/`), the item modal, and the side-panel group rail.
Pull requests and Issues are still full screens in `App.tsx`. The GitHub rail group is hidden.
Reviews still sends "Choose a pull request" to the Pull requests screen.
Reviews has no empty screen for a project without a GitHub repository, nor for a local project with no binding and no active `gh` account.

## Expected Outcome

- The main menu is Sessions, Flows, Reviews and Metaproject.
  - ⌘1–⌘4 are positional. ⌘5 and ⌘6 do nothing.
  - The palette follows spec §6.2.
- Pull requests and Issues live in the GitHub rail group (`src/github/GitHubPanel.tsx`):
  - compact rows and GitHub-only sections;
  - the pinned "This session" duplicate (D12);
  - a header with the account and "Expand".
  - The full boards (`ReviewBoard`, `IssuesBoard`) open in a `Dialog size="full"` board modal (`src/github/GitHubBoardModal.tsx`).
- The GitHub icon is on the rail only while `connected`. It carries the Pull requests indicator.
  - A connection lost while the group is open closes the panel.
- Reviews draws its empty screens by `reviewReason` (§3.2).
  - Owner decision 2026-12-13: when the first D7 read fails for a local project with no binding (`account.state = "error"`, no reasons), Reviews renders as today.
- CHANGELOG says:
  - ⌘4 is now Metaproject;
  - ⌘5 and ⌘6 are free;
  - where Pull requests and Issues live now.

## Outcome criteria

- not measured — the owner's two-week acceptance note (implementation plan, "Приёмка") is written after the stage ships, by the owner.

## Out of Scope

- Stage 5 cleanup:
  - unused `App.tsx` state (`reviewFocus` paths kept for in-board opens);
  - manual acceptance in a built app.
- Any change to the Rust side, `settings.json` or the CLI.
- Changing D1–D13 or the spec's AC. A spec/code contradiction is reported, not reworded.
