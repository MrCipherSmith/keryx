# Context

Collected deterministically by `keryx flow init` at 2026-12-12T08:12:25.971Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.622] gdctx-redaction-ignores-trust-tag (known-mistake/accepted) - known-mistakes/gdctx-redaction-ignores-trust-tag.md
   A `SecuritySource` tag (`trusted-project`) can be threaded all the way to a redaction call and still have zero effect on the policy outcome if the resolver only branches on `category`. Verify a trust axis actually changes a decision before shipping the tag, not just that the tag is present in the type.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:security, redaction, policy-resolution, entity:resolveDecision, buildFinding, SecuritySource, policyFor, image-url policy
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-2) author=unknown confirmedBy=Reproduced this session via `keryx ctx read README.md --mode full`
2. [1.622] keryx-gdctx-gdgraph-routing-index-cost-not-measured-before-shipping (known-mistake/accepted) - known-mistakes/keryx-gdctx-routing-index-cost-not-measured-before-shipping.md
   A mandatory context-injection rule's per-read cost multiplies by every subsequent turn and every subagent dispatch. Measure the re-billed cost across a realistic turn count and subagent fan-out before setting a rule's default scope, not just its one-time size.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:context, orchestration, keryx-cli, subagent-dispatch, entity:hard-gate rule, transcript re-sending, subagent-context-assembly, orient-runtime
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-5) and docs/requirements/keryx-context-measurement/context-loading.md author=unknown confirmedBy=Measured in context-loading.md: 41,556→42,133 tokens across 4 turns with full index re-billing
3. [1.4] A fix round needs its own review: three consecutive rounds each introduced a blocker (lesson/accepted) - lessons/a-fix-round-needs-its-own-review-three-consecutive-rounds-each-introduced-a-blocker.md
   On PR #215 (flow 127, project registry) three consecutive review-fix rounds each introduced a new blocker while closing the previous one. The defect was not in any single fix; it was in treating a fix as finished once it addressed the reported symptom.
   claimType: lesson | confidence: high | version: 0.5.0
   scope: module:core, entity:project-registry
   provenance: source=review rounds on PR #215 (flow 127), PR #216 (flow 128), PR #220 (flow 133) link=https://github.com/MrCipherSmith/keryx/pull/215 author=unknown confirmedBy=unknown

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

Collected by the orchestrator (read in full: `App.tsx`, `review/ReviewBoard.tsx`, `review/ReviewWatcher.tsx`, `issues/IssuesBoard.tsx`, `issues/useIssueCollection.ts`, `issues/IssuesView.tsx`, `platform/githubAccounts.ts`, `review/reviewReadState.ts`, `platform/reviewWatcher.ts`, `test/ssh-project.fixture.tsx`; excerpts of `test/app-navigation.fixture.tsx`, `project/GitHubSettings.tsx`).

- Base: feature branch `fix-/keryx-desktop-architecture-ux-91cce8` at `d9d372419` (requirements package only; code = `925cff9fa`). Parallel lane: stage 0 (kit: `components/`, `styles/components.css`, `kit.gallery.tsx`, DESIGN.md) — no overlap expected.
- `ReviewBoard` is always mounted (hidden) while the board is enabled (`App.tsx:1070–1082`), so today it reads at window open and its indicator reaches the nav on every view; `IssuesView` mounts only on Issues (`App.tsx:1035`).
- Account readers outside `App.tsx` get it by props: `SessionView` (`githubAccount`), `ActivityPanel`, `ProjectGitHubSettings`, `GitHubIntegrations`, `SshGitHubUnavailable`, `SshGitHubBrowsingUnavailable`, `IssuesView` (`preferred`/`projectLogin`).
- Fixtures count reads: `app-navigation.fixture.tsx` asserts board reads `[cwd, cwd]` (one before and one after binding) and `accountListReads` deltas around "Refresh accounts" (`:331–343`); `ssh-project.fixture.tsx` asserts which login each surface reads with and that no surface reads after the bound host account disappears (`:248–255`). The project account there is `eligible: false` while Reviews reads — SSH gates must not use `eligible`.
- `listGitHubAccounts` dedupes concurrent calls (`platform/githubAccounts.ts:94–97`).
- Desktop CI: `.github/workflows/desktop-check.yml` runs `bun test src` in `apps/desktop`; `ci.yml` runs `bun run build` (tsc + vite) in `apps/desktop` in two legs.
- Tests mount React with happy-dom (`test/dom.ts`); whole-app fixtures run as subprocesses with `@tauri-apps/api/mocks`.
