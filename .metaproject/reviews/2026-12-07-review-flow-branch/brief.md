# Reviewer brief — round on branch `feat-/hss-p6a-desktop-share-38935a`

Root (the only checkout you work in): `/Users/Goodea/goodea/keryx/.claude/worktrees/hss-p6a-desktop-share-38935a`
Package: `.metaproject/reviews/2026-12-07-review-flow-branch` (below: `<package>`)
Base (merge-base with `origin/docs/hub-session-sync`): `b3842000058d480b5498c8f73312d3456941d05e`
Head: `284766ac7fd1774a981595418f7df3efc566cb85`
Scope mode: diff. The diff is cut into slices under `<package>/slices/`; your dispatch names the slices you own.

## What the change is

Phase P6a of the Hub session sync program: the shell-profile agent server (`keryx acp --profile shell`,
used by the desktop app) gains the opt-in live share to the Team Hub that the terminal shell already
has, reusing the terminal's transport, plus a switch and a state indicator in the desktop client.

- Request: implement the phase, review it, fix every blocker and major before a pull request.
- Requirements, read these rather than a paraphrase:
  - `.metaproject/flows/530-2026-12-06-hub-session-sync-p6a-desktop-live-share-/description.md`
  - `.metaproject/flows/530-2026-12-06-hub-session-sync-p6a-desktop-live-share-/acceptance-criteria.md` (AC1–AC9, frozen)
  - `.metaproject/flows/530-2026-12-06-hub-session-sync-p6a-desktop-live-share-/plan.md` (approach and the state × event matrix)
  - `.metaproject/flows/530-2026-12-06-hub-session-sync-p6a-desktop-live-share-/journal.md` (choices already recorded, including one carried to the owner as an open decision: a Hub-origin turn runs under the session's current permission mode, as in the terminal)
  - `docs/requirements/hub-session-sync/specification.md` sections 9.1, 9.3, 11 (AC-24)
- Owner constraints: the Hub never runs agents; reasoning text never leaves the machine; nothing is
  shared without an explicit per-session opt-in; a remote approval goes through the same permission
  path as a local one, must not widen permissions, and a decision made locally wins without a double
  answer; loss of the Hub connection never blocks or fails a turn; terminal share behaviour unchanged;
  no change under `src/hub`, `src/session/sync`, `src/remote`.
- Rules: `.metaproject/rules/core/` (security-baseline, async-patterns, concurrency-patterns,
  error-handling, solid-principles, tdd-workflow), `.metaproject/rules/stacks/ts-js-node/`,
  `.metaproject/rules/stacks/react/`.
- Memory stage (one search, accepted entries): nothing specific to this change beyond the lesson that
  a fix round needs its own review.
- Cross-repo contracts consumed: none.
- No pull request exists yet; there are no external comments.

## Test evidence (run by the orchestrator at the head; do not run tests yourself unless your dispatch says `run-tests`)

- `bun run check:static` (eslint, tsc, scripts tsc): exit 0.
- `bun test src/acp/ src/lib/hub-machine/ src/tui/remote-control-surface.test.ts src/tui/remote-queue-wiring.test.ts src/hub/remote-v2/live-shells.network.test.ts src/shell-source-audits.test.ts src/docs src/standard src/session/sync`: 1213 pass, 5 todo, 0 fail.
- `apps/desktop`: `bun test src`: 1491 pass, 0 fail.
- `bun scripts/verify-native-coverage.ts --check`: current.
- Not run: tests-to-run from a blast radius (the planner could not compute one for this base); the native desktop app was not launched.

## How to work

- Follow your reviewer's own `SKILL.md` (path in your dispatch); it overrides any same-named agent type.
- Read each slice you own in full, then the surrounding code at the head as needed. `src/acp/server.ts`
  (3900 lines) and `src/tui/tui-shell.ts` (12000 lines) must be read by range, never whole.
- Read-only: no edits anywhere except your result file(s). Allowed commands: `git log`, `git blame`,
  `git show`, `keryx ctx rg "<pattern>" [path]`, `keryx ctx read <file>`, `keryx gdgraph affected|find`,
  `keryx test related`. A hook refuses raw `grep`/`rg`/`cat`/`head`/`tail`/`git diff` in Bash; use the
  Read tool for files. No tests, servers or builds (`allowed_tools: read-only`, `exec_budget_s: 0`).
- Severity and finding fields: `## Severity (canonical)` in
  `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.md` and
  `.metaproject/skills/gdskills/review/review-orchestrator/reviewer-finding.schema.json`. Do not invent a rubric.
- Counterpart verification and round obligations: `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.detail.md`
  § "Counterpart verification" and § "Round obligations".
- Report only what the diff introduces or makes worse. Give each finding a `path`, a `line`, and an exact
  `quote` that exists at that path at the head. At most 12 findings per result; prefer few and certain.
- The flow package files in slice-01 (`.metaproject/flows/530-*`) are records: read them as requirements,
  do not review their JSON.

## Result

For each wave in your dispatch, before you reply, write the whole result to the wave's result file
(`<package>/raw/<reviewer>-w<n>.txt`). A result starts with a `STATUS:` line (`DONE`, `DONE_WITH_CONCERNS`,
`NEEDS_CONTEXT` or `BLOCKED`) and carries one `REVIEW_RESULT` block matching `reviewer-finding.schema.json`
with the same `status` inside it and `"slices": [...]` listing the slice ids you read in full for that wave.
Your reply to the orchestrator is one line per wave: the status and the count of findings by severity.

Agent conduct (mandatory): (1) No AI attribution: no `Co-Authored-By:` trailer or "Generated by/with …" line naming an AI model, agent or tool in commit messages, PR or ticket descriptions, or comments. A human co-author, a code-generator note and a model name as technical provenance are allowed. (2) No commit, push, merge or release without an explicit ask. Invoking an orchestrator is the ask for its own task-boundary commits; merge and release always need their own ask. (3) Never destroy others' work: no `git stash` in a dirty tree, no blanket `git add -A` while parallel lanes share a checkout, no force-push to a shared branch. (4) No secrets or personal data in output, logs or commits. (5) Report honestly: name what failed, what was skipped and what was not verified.
