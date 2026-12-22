# Context

Collected deterministically by `keryx flow init` at 2026-12-22T09:50:15.668Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

Spec: `docs/requirements/keryx-review-round-continuation/specification.md` (rules R1–R7, D-C1, D-C2, AC 1–12).

## Code map (2026-12-22, worktree at origin/main ea35d7ebf)

1. Attempt store (TS only, bun sqlite): `src/review/desk-run-store.ts` — table `runs` columns `review_id, round, previous_run_id` added via ALTER (:56, :178); `roundFor()` :113-129 is the D-R1 rule (continuation joins predecessor's round; same base+head+settings = retry; else top+1); `assignReviews()` :196-222; `recordSession()` :518; `roundPlacements()` :629-656. `DeskRun` in `src/review/desk-run-types.ts:136` (`round?` :189 — add `pass?`).
2. Session attempts: `src/review/session-attempt.ts:163-185` builds a `source: "session"` DeskRun with no `options` (C5). `laterRoundOf()` :287.
3. Advance: `src/review/review-advance.ts` (`updateRoundOptions` :12 returns undefined without options; `advanceRequest` :41 has no publication/author gate — C4). CLI `src/commands/review-advance.ts` (:33 CLI, :59 `advanceFollowedReview` for watcher). Subcommands registered in `src/commands/review.ts:876` (+ help :5714, usage :5971) and `src/lib/group-subcommands.ts:163`.
4. review.json: `src/review/review-state.ts` `ReviewRound` :41, `openReviewRound` :310-345; settingsKey = canonical options JSON (`deskOptionsKey`, `readDeskOptionsJson` in `src/review/desk-run-options.ts`). `keryx review state round` in `src/commands/review-state.ts:255-271`.
5. Defaults: `src/commands/review-desk-provider.ts:68-82` `resolveDeskReviewOptions` → `mode: "manual"` + routing pools (the 2026-12-22 incident). Desktop session default is `auto` (`apps/desktop/src/review/reviewTurn.ts:77`).
6. Publication: `src/review/desk-publication.ts` — `baseAdvanced` :422 (fast-forward base already allowed); `open`/`current` :425-426; `headMoved` :437 requires `open`; block reason :336-338. Freshness `src/review/review-entity.ts:143` (head-only).
7. Watcher: `on_head_move` is stored but unused (`src/review/head-move.ts` table has no caller). Auto-follow is the per-PR "Follow review" toggle: `src/review/watcher-follow.ts` (`followTarget` :29 treats base-only as a move — contradicts R2; advance at :78), called from `src/review/watcher.ts:311`. Events produced in `src/review/watcher-events.ts`; consumed by review rules `src/review/review-rule-queue.ts:155-170` (scheduled runs → `requestDeskRun` → `roundFor`).
8. Desktop: "Update review" in `ReviewPublishDialog.tsx:183-204`, `ReviewRuns.tsx:198` (C2), `ReviewWorkspace.tsx:177-209`, `App.tsx:985-994` (`advanceSessionReview` → `updateRoundTurn` → session turn), `updateRound.ts`, `reviewTurn.ts:200-253` (`reviewUpdateRule`, `reviewContinueTurn`), `SessionReviewActivity.tsx` (follows one attempt; "Round N" :230; continue :376), PR card `PrWorkRow.tsx:39-50`, `prWork.ts:135`. Rust `apps/desktop/src-tauri/src/review.rs` allow-lists `review advance` (:239, RunAction::Advance :525, args :629).
9. Skill: `src/gdskills/bundled/skills/review/review-orchestrator/SKILL.detail.md:652-670` § Head moved + installed copy `.metaproject/skills/gdskills/review/review-orchestrator/` (identical; `src/gdskills/skill-sync.test.ts`, `review-orchestrator-skill-parity.test.ts`). Preflight `src/gdskills/review-orchestrator-preflight.test.ts` (:401-553). Also `src/review/autonomous-profile.ts:221`, `src/review/publish.ts:276`.
10. Docs: `docs/docs/desktop-app.md` (:198-351), `docs/docs/cli-reference.md:5873-5945`, `docs/docs/guides/autonomous-review.md:73`; `CHANGELOG.md` `## [Unreleased]` :6.
11. Existing tests: review-advance, update-round, review-state, review-state-rows, commands/review-state, watcher-follow, watcher, head-move, desk-run-store, desk-publication, prior-round; Desktop SessionReviewActivity.dom, reviewTurn, updateRound, reviews/ReviewPanel.dom.

## Related Memory

1. [2.088] Findings reach a review round through the report's keryx:findings block, and a round without one silently records none (known-mistake/accepted) - known-mistakes/review-ingest-discards-verdicts.md
   `keryx review ingest --report <md>` reads structured findings from a fenced ` ```json keryx:findings ` block inside the report. A report without that block ingests as `findings: in=0`, and every `--verifications` claim naming one of its findings is then discarded as unresolvable — because the finding it names is not in the round.
   claimType: known-mistake | confidence: high | version: 0.3.0
   scope: module:review, flow, entity:parseEmbeddedFindings, ManagedReviewInput.findings, flow-complete gate
   provenance: source=manual link=https://github.com/MrCipherSmith/keryx/pull/499 author=MrCipherSmith confirmedBy=flow 243 closed through the gate on round r06 with 3 findings, 3 refuted verdicts, 0 discarded
   caveat: Version 0.2.0 of this entry asserted the opposite — that `review ingest`
2. [1.953] The keryx on PATH is a stale build; the review pipeline does not exercise the code under review (constraint/accepted) - constraints/stale-installed-keryx-binary.md
   `~/.local/bin/keryx` is an installed build, and its version lags the working tree. It is NOT the working tree. Every `keryx …` invocation — including `keryx review ingest`, which is how a managed review package is recorded — runs that build, so the review pipeline routinely does not exercise the code being reviewed.
   claimType: constraint | confidence: high | version: 0.1.0
   scope: module:review, memory, entity:managed-review-package
   provenance: source=fix-round review of PR #220 (flow 133) link=https://github.com/MrCipherSmith/keryx/pull/220 author=unknown confirmedBy=unknown
3. [1.94] Theme switch repaints already-rendered chrome via old-slot value matching (lesson/accepted) - lessons/theme-switch-repaint.md
   `/theme` in the OpenTUI shell applied and persisted correctly on 0.2.66, but `applyTheme` (src/tui/shell-chrome.ts) only recolored the chrome's OWN surfaces (renderer background, sidebar border, docks, composer, `/`-menu). Every renderable painted EARLIER with `getTheme()` — transcript frames (user echoes, code-segment boxes, block bodies, side-worker boxes), tone-colored block headers (`theme.error`/`theme.tool`), dock/queue-dock buttons, sidebar panels — kept the old palette's hex in its `borderColor`/`backgroundColor`/`fg` props, so a dark→dark switch (groknight↔tokyonight) looked like "the theme did not apply". Fix: on every `applyTheme`, walk the renderable trees (transcript, docks, sidebarTop, menu, composer, header, footer) and rewrite any prop whose color equals an OLD theme slot hex to the NEW slot hex.
   claimType: lesson | confidence: high | version: 0.2.0
   scope: module:src/tui, entity:shell-chrome.ts
   provenance: source=manual link=unknown author=unknown confirmedBy=unknown
4. [1.745] A fix round needs its own review: three consecutive rounds each introduced a blocker (lesson/accepted) - lessons/a-fix-round-needs-its-own-review-three-consecutive-rounds-each-introduced-a-blocker.md
   On PR #215 (flow 127, project registry) three consecutive review-fix rounds each introduced a new blocker while closing the previous one. The defect was not in any single fix; it was in treating a fix as finished once it addressed the reported symptom.
   claimType: lesson | confidence: high | version: 0.5.0
   scope: module:core, entity:project-registry
   provenance: source=review rounds on PR #215 (flow 127), PR #216 (flow 128), PR #220 (flow 133) link=https://github.com/MrCipherSmith/keryx/pull/215 author=unknown confirmedBy=unknown
5. [1.736] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`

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

_(flow-init skill appends here)_
