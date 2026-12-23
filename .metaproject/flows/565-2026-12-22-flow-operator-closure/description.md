# Flow operator closure and local flow packages

Status: formalized
Source: requirements package [docs/requirements/keryx-flow-operator-closure](../../../docs/requirements/keryx-flow-operator-closure/README.md) (PRD 1.1.0, specification 1.1.1)

## Problem

Keryx ends a flow only by `implemented → completing → done` through its gates. The gates `tasks`, `acceptance-criteria`, `owner`, `folder-committed`, `confirmation` and whole `review` cannot be accepted, a `blocked` flow cannot complete, and `done` is the only terminal status. Two operator sessions in a project whose `.metaproject/` is git-ignored (2026-12-18…22) hit this. In one, a flow whose PR merged and issue closed stayed `blocked`. In the other, a merged flow stayed `implemented` because `folder-committed` could not pass, and the agent proposed committing the package to a never-pushed local branch. There is no forced close, and no mode for projects that must not commit `.metaproject/`.

## Expected Outcome

- A project can declare `flow.package_storage: "local"`; then `folder-committed` does not apply and a flow reaches `done` without committing its package. Without the setting, an ignored flow folder fails the gate with a hint naming the setting and `flow close`, never `git add -f`.
- `keryx flow close <id> --kind landed|abandoned|superseded --reason "<why>"`, confirmed by the operator only, moves any non-terminal flow (including `blocked`) to a new terminal status `closed`, distinct from `done`, with a snapshot of the failing gates. `flow reopen` undoes it.
- CLI, governance, TUI and Desktop (read-only) show `closed` separately from `done`. The flow-orchestrator offers `flow close` instead of workarounds.

## Outcome criteria

- Within 30 days of release, in the operator's projects with `.metaproject/` git-ignored, no flow package is committed to a side branch — observed by `git log --all -- .metaproject/flows` in those clones on day 30.
- On day 30 those projects list no flow older than 14 days in `blocked` or `implemented` whose recorded PR is merged and issue closed — observed by comparing `keryx flow list` with `gh pr view`. Without a sample the outcome is unknown.

## Out of Scope

- Widening `--accept-gate` (`ACCEPTABLE` stays as is); `done` keeps meaning "mandatory gates passed".
- Auto-closing or auto-unblocking flows from PR/issue state.
- Tracker writes, git commits or pushes on close; migrating existing packages on disk.
- Close/reopen buttons in the Desktop board (Desktop is read-only for `closed`).
