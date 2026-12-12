# Context

Collected deterministically by `keryx flow init` at 2026-12-11T21:03:57.026Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.744] Flow ids are allocated per clone, not per checkout (constraint/accepted) - constraints/flow-ids-allocated-per-clone.md
   `flow init` reserves its number in the git common directory, so every linked worktree of one clone shares the id space. A number, once handed out, is never reused — not even after the flow directory is deleted or renumbered.
   claimType: constraint | confidence: high | version: 1.0.0
   scope: module:tasks, entity:flow
   provenance: source=flow 116 (fix duplicate flow ids) link=.metaproject/flows/116-2026-07-22-fix-duplicate-flow-ids-nextflowid-races- author=unknown confirmedBy=unknown
2. [1.587] gdctx-stem-classifier-misreads-stdout (known-mistake/accepted) - known-mistakes/gdctx-stem-classifier-misreads-stdout.md
   A keyword-stem classifier applied to raw stdout regardless of exit code turns ordinary English ("refuse," "cannot," "crash") into a false tool-failure signal. Gate stem-matching on stderr or a non-zero exit code, not on the words alone.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, classification, output-analysis, entity:classifyLine, importantLines, compactLines, FAILURE_STEMS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-1) author=unknown confirmedBy=Reproduced this session via `keryx ctx run -- printf 'refuse this\n'`
3. [1.587] keryx-gdctx-gdgraph-routing-index-cost-not-measured-before-shipping (known-mistake/accepted) - known-mistakes/keryx-gdctx-routing-index-cost-not-measured-before-shipping.md
   A mandatory context-injection rule's per-read cost multiplies by every subsequent turn and every subagent dispatch. Measure the re-billed cost across a realistic turn count and subagent fan-out before setting a rule's default scope, not just its one-time size.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:context, orchestration, keryx-cli, subagent-dispatch, entity:hard-gate rule, transcript re-sending, subagent-context-assembly, orient-runtime
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-5) and docs/requirements/keryx-context-measurement/context-loading.md author=unknown confirmedBy=Measured in context-loading.md: 41,556→42,133 tokens across 4 turns with full index re-billing
4. [1.536] A shell allowlist matched against the raw command string is not a security boundary (lesson/accepted) - lessons/allowlist-not-a-boundary.md
   A remembered glob pattern that is matched against a command string which is then handed to `/bin/sh -c` grants far more than it appears to. The pattern matches text; the shell re-interprets that text. Verified, not theorised: a live allowlist contained `bash *`, `python3 *`, `curl *`, `cd *`, `# *`, `docker *`, `sudo *`, and the exact string `rm -rf /` — each an arbitrary-execution grant that auto-approved with no prompt.
   claimType: lesson | confidence: high | version: 1.0.0
   scope: module:src/lib, src/commands, src/tui, entity:shell-permissions, command-risk, approval gate
   provenance: source=flow 115 (shell approval hardening), stress reports in `.metaproject/data/stress/` link=docs/decisions/keryx-harness/ADR-0009-destructive-command-escalation.md author=unknown confirmedBy=unknown
5. [1.521] Findings reach a review round through the report's keryx:findings block, and a round without one silently records none (known-mistake/accepted) - known-mistakes/review-ingest-discards-verdicts.md
   `keryx review ingest --report <md>` reads structured findings from a fenced ` ```json keryx:findings ` block inside the report. A report without that block ingests as `findings: in=0`, and every `--verifications` claim naming one of its findings is then discarded as unresolvable — because the finding it names is not in the round.
   claimType: known-mistake | confidence: high | version: 0.3.0
   scope: module:review, flow, entity:parseEmbeddedFindings, ManagedReviewInput.findings, flow-complete gate
   provenance: source=manual link=https://github.com/MrCipherSmith/keryx/pull/499 author=MrCipherSmith confirmedBy=flow 243 closed through the gate on round r06 with 3 findings, 3 refuted verdicts, 0 discarded
   caveat: Version 0.2.0 of this entry asserted the opposite — that `review ingest`

## Code Graph

- `.metaproject/data/gdgraph/artifacts/summary.md`
- `.metaproject/data/gdgraph/artifacts/module-map.json`

Use `keryx gdgraph affected <file>` for blast radius.

## Enabled Metaproject Modules

- gdgraph
- gdctx
- gdskills
- memory
- tasks
- health
- testing
- gdwiki
- security
- mcp

## Agent Findings

Collected inline by the orchestrator, 2026-12-11.

### Prior work

- PR #1239 (merged 2026-11-18, commit `3a5a00e95`): the Desktop Run menu. No flow was opened for it.
- Flow 468 part B (PR 1068, release 0.3.128): `/setup` in the shell TUI and `keryx setup`, both built on `src/commands/setup-guide.ts`. Its Run button sends the generated prompt to an agent. It never runs the commands itself.
- Flow 523: the Run button on agent-proposed shell blocks (`ptyOpenCommand`, `<shell> -l -i -c <command>`). Not used here.

### Code

- `apps/desktop/src/project/projectCommands.ts`: `PROJECT_COMMANDS` (id, group `Project|Wiki`, label, description, args) and `commandLine(args)` (display quoting). Its test is `projectCommands.test.ts`.
- `apps/desktop/src/project/ProjectMenu.tsx`: the menu. Headers and separators, one `MenuItem` per command, `run(c.args, "keryx …")`.
- `apps/desktop/src/project/useProjectRunner.ts`: `ptyOpenRun(cwd, [keryxPath, ...args], title, 100, 30)`, then `showTerminalTab`. The exit arrives on `onPtyExit`: a toast says `<title> finished` on exit 0, `<title> failed` with the exit code otherwise. With no Tauri it toasts "Needs the Keryx app"; with no keryx path, "keryx has not started".
- `apps/desktop/src/components/Menu.tsx`: items, separators and headers only, no submenus. `.menu` has `max-height: min(420px, calc(100vh - 80px)); overflow-y: auto`, so a longer menu scrolls.
- `apps/desktop/src-tauri/src/panels.rs`: `open_run_tab` runs `argv` directly in the project folder with the login-shell environment, and announces the exit with its code.
- `src/commands/setup-guide.ts`: `SETUP_SCENARIOS` (init, refresh, repair), `SetupStep {title, cli, required, why, note}` and `buildSetupAgentPrompt`. It imports `node:fs` and `node:path` for `detectSetupScenario`, so the Desktop web view cannot import it as it stands. Desktop already imports pure modules from the root `src/` (for example `src/review/board-badges`).
- Importers of `setup-guide`: `src/commands/setup-guide.test.ts`, `src/tui/setup-modal.test.ts`, `src/session/commands/project-inspection.test.ts`, `src/wiki/enrich.test.ts`, plus the CLI and the TUI.

### Measured behaviour

- `keryx standard doctor` sets exit code 1 whenever it finds an error (`src/commands/standard.ts` `handleDoctor`). That is exactly the state Repair is for, so a strict stop-on-failure chain would end Repair at step 1.
- Exit codes in this repository (2026-12-11): `standard doctor`, `status`, `modules status`, `standard validate`, `security policy validate`, `wiki check-links`, `wiki validate` exit 0; `flow check` and `memory check` exit 1.

### CI

- `.github/workflows/desktop-check.yml` runs on macOS: `bun test src` in `apps/desktop`, plus cargo test and clippy. Its `paths` filter lists `apps/desktop/**` and two shared keryx files. A shared module moved out of `src/commands` has to be added to it.
- Desktop CI runs no `tsc`. The web view type-check is `bunx tsc --noEmit` in `apps/desktop`, the first half of its `build` script.
- Desktop bundles only for macOS (`tauri.conf.json` targets `app` and `dmg`), so `/bin/sh` exists.
- Operator rule (memory `ci-over-local-tests`): no local test suites in this repository; CI is the test signal. Quick type and lint checks are allowed.

### Docs

- `docs/docs/desktop-app.md` does not describe the Run menu yet.
