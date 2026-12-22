# Context

Collected deterministically by `keryx flow init` at 2026-12-22T12:34:46.962Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [2.046] keryx-gdctx-gdgraph-routing-index-cost-not-measured-before-shipping (known-mistake/accepted) - known-mistakes/keryx-gdctx-routing-index-cost-not-measured-before-shipping.md
   A mandatory context-injection rule's per-read cost multiplies by every subsequent turn and every subagent dispatch. Measure the re-billed cost across a realistic turn count and subagent fan-out before setting a rule's default scope, not just its one-time size.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:context, orchestration, keryx-cli, subagent-dispatch, entity:hard-gate rule, transcript re-sending, subagent-context-assembly, orient-runtime
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-5) and docs/requirements/keryx-context-measurement/context-loading.md author=unknown confirmedBy=Measured in context-loading.md: 41,556→42,133 tokens across 4 turns with full index re-billing
2. [1.774] gdctx-stem-classifier-misreads-stdout (known-mistake/accepted) - known-mistakes/gdctx-stem-classifier-misreads-stdout.md
   A keyword-stem classifier applied to raw stdout regardless of exit code turns ordinary English ("refuse," "cannot," "crash") into a false tool-failure signal. Gate stem-matching on stderr or a non-zero exit code, not on the words alone.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, classification, output-analysis, entity:classifyLine, importantLines, compactLines, FAILURE_STEMS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-1) author=unknown confirmedBy=Reproduced this session via `keryx ctx run -- printf 'refuse this\n'`
3. [1.728] Theme switch repaints already-rendered chrome via old-slot value matching (lesson/accepted) - lessons/theme-switch-repaint.md
   `/theme` in the OpenTUI shell applied and persisted correctly on 0.2.66, but `applyTheme` (src/tui/shell-chrome.ts) only recolored the chrome's OWN surfaces (renderer background, sidebar border, docks, composer, `/`-menu). Every renderable painted EARLIER with `getTheme()` — transcript frames (user echoes, code-segment boxes, block bodies, side-worker boxes), tone-colored block headers (`theme.error`/`theme.tool`), dock/queue-dock buttons, sidebar panels — kept the old palette's hex in its `borderColor`/`backgroundColor`/`fg` props, so a dark→dark switch (groknight↔tokyonight) looked like "the theme did not apply". Fix: on every `applyTheme`, walk the renderable trees (transcript, docks, sidebarTop, menu, composer, header, footer) and rewrite any prop whose color equals an OLD theme slot hex to the NEW slot hex.
   claimType: lesson | confidence: high | version: 0.2.0
   scope: module:src/tui, entity:shell-chrome.ts
   provenance: source=manual link=unknown author=unknown confirmedBy=unknown
4. [1.683] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`
5. [1.614] Findings reach a review round through the report's keryx:findings block, and a round without one silently records none (known-mistake/accepted) - known-mistakes/review-ingest-discards-verdicts.md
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

### Probe of 2026-12-22

Input: 1,509 transcript files of this repository's Claude Code sessions changed in the last 21 days. Unit: input-token equivalents (cache write 1.25, cache read 0.1, output 5). A session counts for a skill when it read that skill's file, so sessions that also did other work are included, and the two groups overlap. An estimate for choosing a direction, not the baseline of AC7.

| | sessions that read `review-orchestrator` | sessions that read `flow-orchestrator` | subagents |
|---|---|---|---|
| Runs | 33 | 24 | 1,428 |
| Spend | 820M | 641M | 923M |
| Re-reading context | 81% | 80% | 54% |
| New context | 7% | 7% | 29% |
| Cache written again after a pause | 5% | 6% | 1% |
| Output | 7% | 7% | 17% |
| Median context per turn | 400k | 432k | 144k |
| Average turn | 54k | 57k | 28k |
| Turns with at most one tool call | 80% | 83% | 79% |

Share of spend by the turns a step takes:

- `review-orchestrator`: text only 18%, `gh`/`git` 12%, `keryx ctx rg` 9%, `python3` 8%, `keryx review` 7%, reads 6%, `Agent` 5%, task-list calls 9%, `keryx flow` 4%.
- `flow-orchestrator`: text only 21%, `gh`/`git` 12%, `keryx review` 9%, `python3` 8%, `keryx ctx rg` 7%, `Agent` 6%, `keryx flow` 5%.
- Subagents: reads 30%, `keryx ctx rg` 28%, other shell 9%, `Write` 7%.

Review subagents (1,243 runs, 722M): the start context is about 59k tokens and 33% of the spend; 67% of the source tokens they read are a file already read by another reviewer in the same session.

### Existing pieces

- `src/review/dispatch-usage.ts`, `package-usage.ts`, `run-usage.ts`: token use per reviewer dispatch; the orchestrator's own tokens are not recorded anywhere.
- `src/review/orchestrator-log.ts`: the orchestrator's memory calls, for a readiness check; no cost.
- `docs/requirements/keryx-context-measurement/context-loading.md`: the same effect, measured earlier for the routing index.

### Neighbouring flows

- 567: whole-wave reviewer dispatch in code (in progress, its own worktree). It already moves one of the mechanical blocks.
- 566: round continuation; edits the review skill.
- 443: reviewer context pack; relevant to the repeated reads.
