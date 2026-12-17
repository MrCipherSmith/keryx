# Context

Collected deterministically by `keryx flow init` at 2026-12-16T07:19:57.048Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.732] Theme switch repaints already-rendered chrome via old-slot value matching (lesson/accepted) - lessons/theme-switch-repaint.md
   `/theme` in the OpenTUI shell applied and persisted correctly on 0.2.66, but `applyTheme` (src/tui/shell-chrome.ts) only recolored the chrome's OWN surfaces (renderer background, sidebar border, docks, composer, `/`-menu). Every renderable painted EARLIER with `getTheme()` — transcript frames (user echoes, code-segment boxes, block bodies, side-worker boxes), tone-colored block headers (`theme.error`/`theme.tool`), dock/queue-dock buttons, sidebar panels — kept the old palette's hex in its `borderColor`/`backgroundColor`/`fg` props, so a dark→dark switch (groknight↔tokyonight) looked like "the theme did not apply". Fix: on every `applyTheme`, walk the renderable trees (transcript, docks, sidebarTop, menu, composer, header, footer) and rewrite any prop whose color equals an OLD theme slot hex to the NEW slot hex.
   claimType: lesson | confidence: high | version: 0.2.0
   scope: module:src/tui, entity:shell-chrome.ts
   provenance: source=manual link=unknown author=unknown confirmedBy=unknown
2. [1.729] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`
3. [1.729] gdctx-redaction-ignores-trust-tag (known-mistake/accepted) - known-mistakes/gdctx-redaction-ignores-trust-tag.md
   A `SecuritySource` tag (`trusted-project`) can be threaded all the way to a redaction call and still have zero effect on the policy outcome if the resolver only branches on `category`. Verify a trust axis actually changes a decision before shipping the tag, not just that the tag is present in the type.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:security, redaction, policy-resolution, entity:resolveDecision, buildFinding, SecuritySource, policyFor, image-url policy
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-2) author=unknown confirmedBy=Reproduced this session via `keryx ctx read README.md --mode full`
4. [1.689] Flow ids are allocated per clone, not per checkout (constraint/accepted) - constraints/flow-ids-allocated-per-clone.md
   `flow init` reserves its number in the git common directory, so every linked worktree of one clone shares the id space. A number, once handed out, is never reused — not even after the flow directory is deleted or renumbered.
   claimType: constraint | confidence: high | version: 1.0.0
   scope: module:tasks, entity:flow
   provenance: source=flow 116 (fix duplicate flow ids) link=.metaproject/flows/116-2026-07-22-fix-duplicate-flow-ids-nextflowid-races- author=unknown confirmedBy=unknown
5. [1.655] Findings reach a review round through the report's keryx:findings block, and a round without one silently records none (known-mistake/accepted) - known-mistakes/review-ingest-discards-verdicts.md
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

Context was collected before init in the session that reviewed the providers module (PR #1541), by two read-only exploration passes and the session's own reads. Findings, compact:

### Storage today (`src/lib/shell-config.ts` `ShellConfig`, `auth.json`, mode 0600)

- `apiKeys[ENV_VAR]` — one slot per env var name (`saveApiKey` :304). `envWithSavedApiKeys` (:372) and `applySavedApiKeys` (:451) copy them into the env; grok/copilot grants are copied onto `XAI_API_KEY`/`GITHUB_COPILOT_TOKEN` (:390-401, and `src/lib/oauth/grants.ts` `OAUTH_ENV_KEYS` :103).
- `oauthGrants[providerId]` — `src/lib/oauth/grants.ts` (`loadOAuthGrant`/`saveOAuthGrant`/`deleteOAuthGrant`); codex has an `openai` legacy alias and JWT enrichment keyed on the literal `"openai-codex"` (:27, :34, :53, :57, :64).
- `baseUrls[providerId]` — `saveProviderBaseUrl`/`savedProviderBaseUrl`; github-copilot login writes `baseUrls["github-copilot"]` literally (`src/lib/oauth/login.ts` :90, :177).
- Codex refresh (`src/lib/oauth/openai-subscription.ts`): grant key `"openai-codex"` hard-coded (:30, :67, :114-118); the in-flight `refreshes` Map and `.openai-codex-refresh.lock` are keyed by config dir only (:15, :66). `subscription-models.ts` `catalogInFlight` is keyed by config dir; `live-codex-models.ts` is a process singleton.
- `login.ts` `refreshProviderGrant` :173 picks the xAI token endpoint for anything not `github-copilot` — a `github-copilot-2` grant would send its GitHub refresh token to `auth.x.ai` (fail-open; today blocked only by the `SESSION_REFRESHED_GRANTS` filter :227).

### Where "provider id == provider type" is assumed (~70 sites; full list in the session report)

Choke points that fix most of them once they map id → type:
1. `providerByName` / `connectionProviderByName` (`src/commands/providers.ts` :467, :472) — ~40 callers (envKey, models, base URL, labels).
2. `makeProvider` + `providerDescriptorId` (`src/harness/provider/make-provider.ts`) — native branches read fixed env vars; an unknown id silently becomes `FakeProvider`.
3. `src/lib/oauth/catalog.ts` `authCatalogEntry`/`catalogMethods`/`catalogAllows`/`catalogRefusal`/`extraRequestHeaders` (Copilot headers).
4. `src/harness/provider/single-turn.ts` `hasCredential`/`defaultModelFor` — feeds ~15 routing `credentialsAvailable` predicates.
5. `src/harness/child/model.ts` `providerClass` — unknown id ⇒ every subagent spawn denied.
6. `src/lib/external-providers.ts` `isProviderIdExternal`/`externalBlockReason` — **fails open**: `deepseek-2` would bypass `/external off`.
7. Model profiles (`src/harness/routing/model-profile.ts` `loadModelProfiles`/`refreshModelProfiles`), `turn-cost.ts` :53, `shell-events.ts` :172, `model-limits.ts` :405.
8. Grant layer: `grants.ts`, `login.ts` (`loginDeviceCode`, `refreshProviderGrant`, `refreshSavedGrants`), `openai-subscription.ts`.
9. `src/commands/select.ts` `detectProviders` — the root of every picker; accounts never appear.

Do not derive the type from the id with a `-N$` regex: custom provider names like `foo-2` are legal. The mapping must be an explicit stored registry, and the reserved-name checks for custom providers (`src/acp/providers.ts` :153/:464, `src/commands/providers.ts` :489, `src/tui/tui-shell.ts` :997) must reject account ids.

### Surfaces

- **Desktop** `apps/desktop/src/session/ProvidersDialog.tsx`: tabs connected/add/search; ConnectForm sends `PROVIDERS_CONNECT {providerId, method, apiKey?, baseUrl?}`; DeviceLogin sends `PROVIDERS_LOGIN {providerId}` and filters challenges by `providerId`; CustomForm already has a Name field (pattern to copy). Server `src/acp/providers.ts` `handleList/rowFor/handleConnect/connectApiKey/handleLogin/handleDisconnect/handleTest`.
- **Desktop picker**: `src/acp/models.ts` `acpModelChoice` (description = provider id), `src/commands/acp.ts` `shellModelSource` (choices from `detectProviders`, bind via `make`), `apps/desktop/src/session/Composer.tsx` `providerOf` (provider chip shows the raw id).
- **TUI**: `/connect` → `runProvidersModal`/`pickProvidersTabbedStep` (connected | add); `runProviderConnectSequence` → `collectCredential` skips asking when a key/token already exists (blocks a second account); `promptApiKeyStep`, `runDeviceLoginInTui`.
- **CLI**: `keryx auth login|logout|status <provider>` (`src/commands/auth.ts`), `keryx providers list|status|test|remove` (`src/commands/providers.ts`).

### Tests to extend

`src/acp/shell-providers.test.ts` (e2e over the ACP pipe), `apps/desktop/src/session/ProvidersDialog.dom.test.tsx`, `Composer.dom.test.tsx`, `src/commands/providers.disconnect.test.ts`, `src/commands/auth.test.ts`, `src/tui/connect-modal.test.ts`, `src/tui/connect-provider-buttons.test.ts`, `src/harness/provider/make-provider.test.ts`, `src/lib/oauth/*.test.ts`.

### Constraints carried in

- CI is the test signal; run only related test files locally (operator memory `ci-over-local-tests`).
- Writes to `MrCipherSmith/keryx` use a per-command `GH_TOKEN` for MrCipherSmith.
- `src/shell-source-audits.test.ts` refuses new source-text audits of `src/commands/shell.ts` / `src/tui/tui-shell.ts`: test behaviour, not source text.
