**Changes requested — 0 Blocker, 17 Major, 14 Minor, 0 questions.** The effort precedence and the compat wire are sound; what `/reasoning`, the settings views and the native/Hub session runtime report or send diverges from the engine in six distinct ways, all confirmed by execution.
Reviewed `d56460dea10a8226b72a05b931209111cd77d562` against `792e97a967cf68cc8d84e32a3d8601d2416b5bcc` · round 1 · 59 files · CI not run (branch not pushed).
Evidence level: ran — `keryx review verify-run` tests-to-run (389 files: 6296 pass, 12 skip, 0 fail) and the 12 changed test files (684 pass, 0 fail); verifier execution on 6 majors (all confirmed); premise judge on 31 findings (23 upheld, 8 owner-decision, all upheld by the operator).

### Major
- **review-architecture-w1:F-001** `src/harness/routing/reasoning-effort-support.ts` (review-architecture): For native APIs (anthropic-messages, responses, gemini) the reporter states the level the profile's `reasoning.levels`/`reasoning.clamp` produce, but none of the native adapters reads the profile: they clamp with their own code (anthropic-provider.ts buildThinkingParams, openai-provider.ts clampOpenAiReasoningEffort, gemini-provider.ts buildThinkingConfig).
- **review-architecture-w1:F-002** `src/harness/routing/reasoning-effort-support.ts` (review-architecture): The reporter loads the profile without the base URL the provider is actually called at, while the engine's resolver (make-provider.ts) loads it with `baseUrl: resolvedBaseUrl` (opts.baseUrl ?? account endpoint ?? registry/env).
- **review-architecture-w1:F-003** `src/harness/provider/make-provider.ts` (review-architecture): The engine's profile is memoised for the provider's lifetime with no invalidation, while the two other readers of the same fact refresh: the agent loop's `resolveSessionCapability` keys its cache on `storeStamp(dir)`, and the `/reasoning` reporter reloads on every call.
- **review-degradation-w1:F-001** `src/session/native-runtime.ts` (review-degradation): The native session runtime (Hub and remote sessions) passes the session's own effort, SessionConfig.reasoningEffort, into AgentDeps without reasoningEffortSource.
- **review-degradation-w1:F-002** `src/harness/routing/reasoning-effort-support.ts` (review-degradation): The /reasoning report and the compat engine resolve different profiles and apply different gates.
- **review-degradation-w1:F-003** `src/tui/settings-state.ts` (review-degradation): The precedence changed, but two places that show the effective effort were not updated.
- **review-degradation-w1:F-004** `src/harness/provider/make-provider.ts` (review-degradation): The engine's resolver caches each model's profile for the provider's lifetime and never re-reads model-profiles.json.
- **review-highload-w1:F-001** `src/harness/provider/make-provider.ts` (review-highload): Pattern: Caching C1, a cache entry that is not invalidated after its source is written.
- **review-highload-w1:F-002** `src/harness/routing/reasoning-effort-support.ts` (review-highload): Counterpart mismatch: `/reasoning` versus the compat payload.
- **review-logic-w2:F-002** `src/harness/routing/reasoning-effort-support.ts` (review-logic): The /reasoning support line loads the profile with no base URL, so the only host-keyed effort row (MiniMax, host api.minimax.io, providers ['*']) never matches; MiniMax exists only as a custom provider whose type is its own id, so no api row applies and reasoningEffortSupport returns unknown-api.
- **review-logic-w2:F-003** `src/harness/routing/reasoning-effort-support.ts` (review-logic): For anthropic-messages/responses/gemini the line reports effectiveReasoningEffort over the resolved profile, but the native adapters still clamp on their own hard-coded tables (P3 scope).
- **review-logic-w2:F-004** `src/session/native-runtime.ts` (review-logic): The native/Hub session runtime puts the session's own reasoning level (set by the session `reasoning` command, handlers.ts:83-93) into AgentDeps.reasoningEffort with no reasoningEffortSource; resolveTurnReasoningEffort treats an absent source as not-session, so the model's reasoning.defaultEffort replaces it..
- **review-logic-w2:F-005** `src/harness/provider/make-provider.ts` (review-logic): The compat resolver caches each model's profile for the provider's lifetime and never re-reads model-profiles.json; /reasoning (ownProfile) reads it fresh, and resolveSessionCapability keys its own cache on the store stamp because routing profile set may write mid-session..
- **review-regression-w1:RR-001** `src/session/native-runtime.ts` (review-regression): The native session runtime builds AgentDeps with the session's own reasoning level (snapshot.config.reasoningEffort, set by the native `/reasoning` command through src/session/commands/handlers.ts:88-90 and src/session/host.ts:664) but sets no reasoningEffortSource.
- **review-regression-w1:RR-002** `src/acp/server.ts` (review-regression): The change moved the model's own default into the loop's precedence (turnReasoningEffort / resolveTurnReasoningEffort in src/commands/agent.ts and src/harness/routing/reasoning-effort-turn.ts) and taught only the three `/reasoning` branches about it (modelOwnDefaultEffort + describeReasoningEffortSource's new `model` tier).
- **review-security-code-w1:F-001** `src/harness/routing/reasoning-effort-support.ts` (review-security-code): The /reasoning reporting helper loads the model profile without the provider's base URL, while the compat engine's resolver (make-provider.ts) passes baseUrl: resolvedBaseUrl.
- **review-testing-practices-w1:F-001** `src/harness/routing/model-capability-curated.test.ts` (review-testing-practices): To make room for the new effort rows, the 'providers the code holds no facts about stay unknown' guard drops every built-in registry model of zai, zai-coding, moonshot, groq and cerebras.

### Minor
- **review-architecture-w1:F-004** `src/harness/routing/reasoning-effort-support.ts` (review-architecture): Round obligation 7 (one rule, one implementation): the 'is an effort sent on Chat Completions, and at which level' rule is implemented twice — `writeReasoningEffort` in openai-compat-provider.ts (wire unknown / not `field` / no levels -> nothing) and the chat-completions branch of `reasoningEffortSupport` — and the module header asserts the second 'mirrors what the request builders send' by comment only.
- **review-architecture-w1:F-005** `src/harness/routing/reasoning-effort-support.ts` (review-architecture): A harness/routing module now carries host presentation and host persistence semantics: the English reply strings (NOT_SENT_TEXT, formatReasoningEffortSupport) and `reasoningSetLines({ saved })`, which encodes that the readline shell and TUI persist `/reasoning` to ShellConfig while ACP does not.
- **review-degradation-w1:F-005** `src/harness/provider/compat/openai-compat-provider.ts` (review-degradation): writeReasoningEffort writes at any path a stored wire names.
- **review-logic-w1:F-001** `docs/decisions/model-profiles/ADR-0001-model-capability-profile.md` (review-logic): The new Rollout status section says P5 is in progress and P6 waits for P5.
- **review-logic-w2:F-006** `docs/docs/cli-reference.md` (review-logic): cli-reference.md and README.md still give session > env > saved > off and say a custom OpenAI-compatible provider ignores the control; P3 adds the model's own default above env and sends effort to compat providers with a wire..
- **review-performance-w1:F-001** `src/harness/routing/reasoning-effort-support.ts` (review-performance): reasoningSetLines calls reasoningSupportLine and modelOwnDefaultEffort, each of which calls ownProfile -> loadModelCapabilityProfile (sync read + parse of model-profiles.json, seed overlay, account aliases, curated resolve).
- **review-performance-w1:F-002** `src/harness/provider/make-provider.ts` (review-performance): The compat grant's reasoningProfile cache holds one profile per model id for the provider's lifetime with no store stamp, while the loop's resolveSessionCapability keys on storeStamp(dir) because the store may be written mid-session.
- **review-security-code-w1:F-002** `src/harness/provider/compat/openai-compat-provider.ts` (review-security-code): writeReasoningEffort writes at any stored wire path.
- **review-testing-practices-w1:F-002** `src/acp/server.ts` (review-testing-practices): AC2's top tier, 'a session /reasoning level' outranking the model's own default, is produced only by three host setters, and no test asserts any of them: src/commands/shell.ts:3446 `deps.reasoningEffortSource = "session";`, src/tui/tui-shell.ts:9566 (the same statement) and this ACP spread.
- **review-testing-practices-w1:F-003** `src/commands/agent.ts` (review-testing-practices): The diff routes three request builders through `turnReasoningEffort`: the main round at agent.ts:4309, the no-progress wrap-up at 5928 (finishWithBudgetSummary) and the subagent submit_result final round at 6028.
- **review-testing-practices-w1:F-004** `src/harness/provider/make-provider.ts` (review-testing-practices): The only test of the make-provider resolver is the makeProvider DeepSeek case in model-capability-curated.test.ts.
- **review-testing-practices-w1:F-005** `src/harness/provider/compat/openai-compat-provider.ts` (review-testing-practices): No test covers the prototype-key guard in writeReasoningEffort.
- **review-testing-practices-w1:F-006** `src/harness/routing/reasoning-effort-turn.test.ts` (review-testing-practices): The test name and its comment ('a profile built WITH it must not be mistaken for the model's own') claim a globalEffort scenario, but the fixture never passes `globalEffort`.
- **review-testing-practices-w1:F-007** `src/acp/server.ts` (review-testing-practices): The diff adds a three-way source to ACP's `/reasoning` with no argument ('set for this session' / "this model's own default" / saved-or-env), and no test runs ACP `/reasoning` without an argument.

<details><summary><b>How this review was run</b></summary>

8 reviewers on Opus 5.5 (architecture, degradation, highload, logic ×2 waves, performance, regression, security-code, testing-practices), early verifier on the majors, review-premise (Wave D). Not covered: 98 of 488 blast-radius candidates dropped by the cap; snapshot, generated coverage and native-command-coverage files omitted from the slices; no mutation pass this round (deferred to the fix-round head).
</details>

```json keryx:findings
{
 "findings": [
  {
   "id": "review-architecture-w1:F-001",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    return withClamp(effectiveReasoningEffort(profile, requested) ?? requested);",
   "problem": "For native APIs (anthropic-messages, responses, gemini) the reporter states the level the profile's `reasoning.levels`/`reasoning.clamp` produce, but none of the native adapters reads the profile: they clamp with their own code (anthropic-provider.ts buildThinkingParams, openai-provider.ts clampOpenAiReasoningEffort, gemini-provider.ts buildThinkingConfig). The plan's justification ('only an operator override of their levels would differ, and that writer is P5') no longer holds at this head: P5 (#1662) is merged into the branch and `keryx routing profile set ... --effort-levels` (src/commands/routing.ts CAPABILITY_FLAGS) and `--capability reasoning.levels=...` write an operator `reasoning.levels` for any model; `keryx model probe` also lists `reasoning.levels` as measurable (model-probe-hint.ts PROBE_MEASURABLE_FIELDS).",
   "impact": "Trigger: `keryx routing profile set anthropic/claude-opus-4-5 --effort-levels low,high`, then `/reasoning medium` in the shell, TUI or ACP. Outcome: the reply says `anthropic/claude-opus-4-5 gets high (asked medium; accepts low, high)` while AnthropicProvider sends its own clamp of `medium` (medium is in its native vocabulary). AC7's promise ('reports what the current model gets') is false for every native model with an operator or measured levels layer.",
   "suggested_fix": "Until P4 moves the native clamps onto the profile, make the native branch report what the adapter does, not what the profile says: either (a) resolve the native branch from the curated layer only (the rows that mirror the adapters' code) and ignore operator/measured levels there, or (b) have each native adapter export its pure clamp (`clampOpenAiReasoningEffort` etc.) behind a provider-layer function `nativeEffortSent(api, modelId, requested)` that the host-facing reporter calls through an injected seam (keeps routing free of a provider import). Add a test that sets an operator `reasoning.levels` on an anthropic model and asserts the reported level equals the AnthropicProvider request body.",
   "evidence": "reasoning-effort-support.ts:43-44 native branch; `keryx ctx rg \"model-capability|reasoningProfile|effectiveReasoningEffort\" src/harness/provider` (non-test) matches only compat/openai-compat-provider.ts and make-provider.ts; the native adapters read `request.options?.reasoning` at anthropic-provider.ts:710, openai-provider.ts:556, gemini-provider.ts:733 with their own clamps. Writer: src/commands/routing.ts `\"--effort-levels\": { path: \"reasoning.levels\", ... }` at head d56460dea (P5 merge 5911c3499). Plan.md 'Trade-offs and deferrals' bullet 1 states the dependency on P5 not having landed.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:44",
     "src/harness/provider/anthropic/anthropic-provider.ts:710",
     "src/harness/provider/openai/openai-provider.ts:556",
     "src/harness/provider/gemini/gemini-provider.ts:733",
     "src/commands/routing.ts:265",
     "src/commands/model-probe-hint.ts:13"
    ],
    "enumeration_method": "`keryx ctx rg --all \"options\\?\\.reasoning\" src/harness/provider --glob '!*.test.ts'` gives the request-side readers (3 native adapters + compat engine); `keryx ctx rg \"model-capability|effectiveReasoningEffort\" src/harness/provider` shows only the compat engine consults the profile; `keryx ctx rg \"reasoning\\.levels|setModelCapabilityField\" src/commands src/harness/routing --glob '!*.test.ts'` gives the writers (routing.ts CAPABILITY_FLAGS/--capability, model.ts probe write path). One reporter site, three adapters it misdescribes."
   },
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-002",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });",
   "problem": "The reporter loads the profile without the base URL the provider is actually called at, while the engine's resolver (make-provider.ts) loads it with `baseUrl: resolvedBaseUrl` (opts.baseUrl ?? account endpoint ?? registry/env). `loadModelCapabilityProfile`'s own doc says the registry default 'misses an env override, an account's saved endpoint and a custom provider; a consumer that constructs the adapter passes its own'. The MiniMax effort rows are host-gated (`host: \"api.minimax.io\"`, providers `*`), and MiniMax is not in OPENAI_COMPAT_PROVIDERS, so for the reporter the host is undefined and the rows never match. `ReasoningModelRef` has no baseUrl field at all, so no host can pass one; the shell also hands a picker/`/connect` baseUrl to makeProvider that the reporter never sees.",
   "impact": "Trigger: a custom provider in llm-providers.json at https://api.minimax.io/v1 (the case AC4 and the curated test's `my-gateway`/MiniMax-M3.1-Flash row cover), model MiniMax-M4, `/reasoning high`. Outcome: the engine sends `reasoning_effort: \"high\"`, but every host prints `<provider>/MiniMax-M4: no effort is sent \u2014 ...` (no-wire or unknown-api). The user is told the opposite of what goes on the wire.",
   "suggested_fix": "Give `/reasoning` the same resolver the engine uses instead of a second load: expose the grant's `reasoningProfile` (or a `describeEffort(modelId, requested)`) on the constructed provider/session so the hosts ask the provider they hold; or, minimally, add `baseUrl` to `ReasoningModelRef`, extract make-provider's base-URL resolution (`opts.baseUrl ?? accountBaseUrl ?? resolveProviderBaseUrl(compat, env)`) into one exported function, and pass its result from shell, TUI and ACP. Add a host-level test with a custom MiniMax provider asserting the reported line and the request body agree.",
   "evidence": "make-provider.ts:208-224 (`resolvedBaseUrl` passed to loadModelCapabilityProfile); model-capability-resolve.ts:288-298 (registry fallback only when baseUrl absent); model-capability-curated.ts:349 `host: \"api.minimax.io\"`; reasoning-effort-support.ts ReasoningModelRef {providerId, modelId, dir}; `keryx ctx rg \"minimax\" src/lib/provider-registry.ts` finds no registry entry. Hosts: shell.ts `reasoningModelOf(deps)`, tui-shell.ts `reasoningModelOf({ providerId: currentSel.provider, modelId: currentSel.model, ... })`, acp/server.ts `reasoningModelOf({ providerId, modelId })` \u2014 none carries a base URL.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:103",
     "src/harness/provider/make-provider.ts:221",
     "src/harness/routing/model-capability-curated.ts:349"
    ],
    "enumeration_method": "`keryx ctx rg --all -n \"loadModelCapabilityProfile\\(\" src --glob '!*.test.ts'` gives 5 load sites; of the two that answer 'what effort is sent' (reasoning-effort-support.ts:103, make-provider.ts:221) only make-provider passes baseUrl. `keryx ctx rg -n \"host:\" src/harness/routing/model-capability-curated.ts` gives the host-gated rows: the MiniMax effort spec (349) is affected; the gateway family hosts (470, 472) carry their own host and are not. The other three loads (turn-cost, model-probe-hint, model.ts) do not read the wire."
   },
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-003",
   "severity": "major",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "      if (profiles.has(modelId)) return profiles.get(modelId);",
   "problem": "The engine's profile is memoised for the provider's lifetime with no invalidation, while the two other readers of the same fact refresh: the agent loop's `resolveSessionCapability` keys its cache on `storeStamp(dir)`, and the `/reasoning` reporter reloads on every call. The provider is built once per session and rebuilt only on `/model`/`/connect` (shell.ts `makeActive`, 'Create once at start'). Three caches with three invalidation policies for one contract (profile -> payload -> /reasoning text). The T6 journal entry records this as a review item.",
   "impact": "Trigger: during a running session the operator runs `keryx routing profile set deepseek/deepseek-v4-pro --effort-levels low,max` (or `--capability reasoning.wire=...`), then `/reasoning medium`. Outcome: the reporter reads the new levels and says `gets low (asked medium; accepts low, max)`, while the engine still writes `reasoning_effort: \"high\"` from its cached curated profile until the session switches model or restarts. A `--effort-levels none` edit likewise reports 'no effort is sent' while effort is still sent.",
   "suggested_fix": "One resolver for both readers (see F-002): if `/reasoning` asks the provider's own resolver, text and wire always agree. Independently, key the make-provider cache the way session-capability does (include `storeStamp(dir)`), or drop the cache and rely on resolveSessionCapability's per-owner cache, which already pays one stat per round.",
   "evidence": "make-provider.ts:214-229 (Map cache, no stamp); session-capability.ts resolveSessionCapability `const key = JSON.stringify([providerId, modelId, dir ?? null, liveWindow ?? null, storeStamp(dir)])`; reasoning-effort-support.ts ownProfile loads on each call; shell.ts:1070-1075 provider created once and on switches; flow 550 journal 'T5/T6 results' bullet 2.",
   "confidence": "medium",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "src/harness/provider/make-provider.ts:215",
     "src/harness/routing/session-capability.ts:35",
     "src/harness/routing/reasoning-effort-support.ts:103"
    ],
    "enumeration_method": "Every reader of the reasoning profile on the request/report path: `keryx ctx rg --all -n \"loadModelCapabilityProfile\\(|resolveSessionCapability\\(\" src --glob '!*.test.ts'` restricted to readers of reasoning.* (make-provider grant resolver, agent loop via agentCapability -> resolveSessionCapability, the /reasoning reporter). Each has a different cache policy."
   },
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-004",
   "severity": "minor",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    if (wire === \"unknown\" || wire.kind !== \"field\") return { kind: \"not-sent\", reason: \"no-wire\" };",
   "problem": "Round obligation 7 (one rule, one implementation): the 'is an effort sent on Chat Completions, and at which level' rule is implemented twice \u2014 `writeReasoningEffort` in openai-compat-provider.ts (wire unknown / not `field` / no levels -> nothing) and the chat-completions branch of `reasoningEffortSupport` \u2014 and the module header asserts the second 'mirrors what the request builders send' by comment only. The copy also cannot see what the engine applies after it: a provider's explicit `reasoning.requestParams` (merged after the written effort, AC3) is invisible to the reporter, so an operator `requestParams: { reasoning_effort: \"max\" }` is reported as `gets low` for `/reasoning low`. F-001..F-003 are this same split surfacing in three ways.",
   "impact": "Each future change to the wire rule (P4 replay, P6 grok on Responses, a new wire kind) must be made in two files that no test ties together; the existing tests assert each side separately against fixtures. The next reader of /reasoning output has no single place to check.",
   "suggested_fix": "Extract one pure function, e.g. `compatEffortOnWire(profile, requested): { path: string; level: ReasoningEffortLevel } | { notSent: ReasoningEffortNotSentReason }`, next to `effectiveReasoningEffort` in model-capability-resolve.ts; `writeReasoningEffort` writes its result and `reasoningEffortSupport` reports it. Optionally let the reporter take the provider's `requestParams` keys to say 'overridden by llm-providers.json'.",
   "evidence": "openai-compat-provider.ts:226-247 writeReasoningEffort; reasoning-effort-support.ts:46-50 chat-completions branch and header lines 1-8; AC3 (requestParams wins) vs reasoning-effort-support.ts having no access to grant.reasoning.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-005",
   "severity": "minor",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    lines.push(`saved as the global default; after a restart this model's own default (${own}) applies`);",
   "problem": "A harness/routing module now carries host presentation and host persistence semantics: the English reply strings (NOT_SENT_TEXT, formatReasoningEffortSupport) and `reasoningSetLines({ saved })`, which encodes that the readline shell and TUI persist `/reasoning` to ShellConfig while ACP does not. It also does disk I/O (`ownProfile` -> loadModelCapabilityProfile) although its header says 'Pure and read-only'. Routing's other modules (model-capability-resolve, reasoning-effort-turn) keep the pure decision and leave wording to the hosts.",
   "impact": "Changing how a host persists `/reasoning`, or rewording the reply, means editing harness/routing; the module contract in the header misleads the next editor about I/O (it is called on every `/reasoning` and does a store read each time).",
   "suggested_fix": "Keep `reasoningEffortSupport` (pure, returns the union) in routing; move `formatReasoningEffortSupport`, `reasoningSetLines`, `reasoningSupportLine` and `modelOwnDefaultEffort` (the I/O wrappers) to a host-side module shared by shell, TUI and ACP (e.g. src/commands/reasoning-command.ts or src/tui alongside settings-model.ts), and correct the header.",
   "evidence": "reasoning-effort-support.ts header lines 1-8 ('Pure and read-only'), ownProfile at 101-107, reasoningSetLines at 131-140; importers: src/commands/shell.ts, src/tui/tui-shell.ts, src/acp/server.ts (diff hunks importing modelOwnDefaultEffort, reasoningModelOf, reasoningSetLines, reasoningSupportLine).",
   "confidence": "medium",
   "reviewer": "review-architecture",
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-006",
   "severity": "info",
   "file": "src/harness/routing/reasoning-effort-turn.ts",
   "line": null,
   "quote": "  readonly source: \"session\" | \"env\" | \"global\" | \"default\" | undefined;",
   "problem": "AC1 moved the level vocabulary to the src/lib leaf but left the tier vocabulary (`ReasoningEffortSource`, commands/agent.ts:1468) behind; routing restates it as a literal union, and the display-only `\"model\"` tier exists only in a `describeReasoningEffortSource` overload. tsc catches a member added to `ReasoningEffortSource` at the `turnReasoningEffort` call, so drift is not silent today.",
   "impact": "Two declarations of one vocabulary; low cost while tsc guards the direction that matters.",
   "suggested_fix": "Move `ReasoningEffortSource` (and the `\"model\"` display tier as a separate type) into src/lib/reasoning-effort.ts next to the levels and import it in both places.",
   "evidence": "commands/agent.ts:1468 `export type ReasoningEffortSource = \"session\" | \"env\" | \"global\" | \"default\";`; reasoning-effort-turn.ts TurnReasoningEffortInput.source.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "publication": "finding",
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-001",
   "severity": "major",
   "file": "src/session/native-runtime.ts",
   "line": null,
   "quote": "reasoningEffort: snapshot.config.reasoningEffort === \"none\" ? \"off\" : snapshot.config.reasoningEffort",
   "problem": "The native session runtime (Hub and remote sessions) passes the session's own effort, SessionConfig.reasoningEffort, into AgentDeps without reasoningEffortSource. A user sets that level with the session's `reasoning` command (session/commands/handlers.ts commits it to record.config). With no source, resolveTurnReasoningEffort treats the level as not-session, so a model's own reasoning.defaultEffort now replaces it on every request. On base the loop sent deps.reasoningEffort unchanged (`const reasoningEffort = deps.reasoningEffort;`, removed by this diff). `reasoning.show` (session/commands/reasoning.ts) still reports the session's level, so the shown level and the sent level also differ.",
   "impact": "Trigger: an operator stores a model default (`keryx routing profile set --effort-default high`, routing.ts maps it to reasoning.defaultEffort). A Hub or remote session on that model sets reasoning to low, or keeps 'none'. Outcome: every request asks for high, and `reasoning.show` says low. This breaks owner decision 1 (session > model default) for the fourth host that sets a session level. AC7 names only the readline shell, the TUI and ACP, so the tests do not cover it.",
   "suggested_fix": "Mark the level as a session choice when the session's reasoning command set it. For example, keep a flag in the session record, or treat configVersion > 1 as set. Then pass `reasoningEffortSource: \"session\"` at native-runtime.ts, and let `reasoning.show` name the model tier when it is the one in effect. If a Hub session config should always win, pass 'session' always. Either way, ask the owner which applies to the initial 'none'.",
   "evidence": "consumer-trace and base-diff. Read native-runtime.ts:399-401 (deps spread options.deps, then reasoningEffort from snapshot.config, with no source). Read handlers.ts:83-93 (the reasoning command writes record.config.reasoningEffort) and reasoning.ts:30 (show reads the same config). Read agent.ts turnReasoningEffort and reasoning-effort-turn.ts:26-29 (`if (source === \"session\") return effort;`, otherwise the model default wins). Base side quoted from the slice: `const reasoningEffort = deps.reasoningEffort;`. Refute: keryx ctx rg 'reasoning' over src/session/native-runtime-production.ts gives no match, so options.deps sets no source. ctx rg over every AgentDeps.reasoningEffort writer finds no other path that sets 'session' for this host.",
   "confidence": "high",
   "reviewer": "review-degradation",
   "location_class": "in-diff",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "class_scope": {
    "sites": [
     "src/session/native-runtime.ts:401 (no source: the defect)",
     "src/commands/shell.ts:4654 resolveReasoningEffortFields (source set)",
     "src/commands/shell.ts:5257 resolveReasoningEffortFields (source set)",
     "src/commands/acp.ts:504 resolveReasoningEffortFields (source set)",
     "src/acp/server.ts:3875 session source when overridden (set)",
     "src/harness/tool/builtin/spawn-subagent-tool.ts:2584 childDeps (no effort at all, intended)"
    ],
    "enumeration_method": "search-derived: every non-test writer of AgentDeps.reasoningEffort/reasoningEffortSource from `keryx ctx rg \"reasoningEffort\\b|reasoningEffortSource\" src --all`. native-runtime.ts is also on the graph's consumer list (imports commands/agent.ts). 1 of 6 writers sets a session-chosen level with no source."
   },
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-002",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });",
   "problem": "The /reasoning report and the compat engine resolve different profiles and apply different gates. The engine's resolver passes the provider's real base URL (make-provider.ts: `baseUrl: resolvedBaseUrl`) and writes the effort when the wire is a field and the levels are known, whatever profile.api says (openai-compat-provider.ts writeReasoningEffort). The report's ownProfile passes no baseUrl, so a custom provider has no host and host-matched rows do not apply. reasoningEffortSupport then returns 'unknown-api' for any api other than the five it knows (line 53). A custom provider in llm-providers.json is not in OPENAI_COMPAT_PROVIDERS, so COMPAT_API_ROWS gives it no api. MiniMax is only reachable as such a custom provider (the registry has no minimax entry). Its AC4 row (`providers: [\"*\"]`, `host: \"api.minimax.io\"`) therefore makes the engine send reasoning_effort, while /reasoning in all three hosts prints `<id>/MiniMax-M4: no effort is sent \u2014 keryx does not know which API this model uses`. The same happens for any custom provider whose wire and levels were stored by `keryx model probe` (model-probe.ts:347-348 stores levels and wire, never api) or by an operator capability write. An Ollama model with a stored wire shows the opposite: the report says it gets the level, but OllamaProvider builds its engine with no reasoningProfile, so nothing is sent.",
   "impact": "Trigger: `/reasoning high` on a MiniMax custom provider at api.minimax.io, one of the six providers AC4 adds. Outcome: the request carries `reasoning_effort: \"high\"` and the reply says no effort is sent. AC7's report is the opposite of what is sent for the provider the change targets. Tests do not see it: the curated MiniMax case passes baseUrl by hand, and reasoning-effort-support.test.ts covers only registry providers.",
   "suggested_fix": "Resolve the report's profile the way makeProvider does: the same provider id, the resolved base URL (providerByName and resolveProviderBaseUrl, or a shared helper next to make-provider's resolver) and the same dir. Make reasoningEffortSupport follow the engine's real gate: for a model built on the compat engine, decide by wire and levels, not api. Alternatively, give custom compat providers `api: chat-completions` and add the api check to the engine too. Add a support test for a custom provider on api.minimax.io and one for a probed custom provider.",
   "evidence": "consumer-trace. Engine side: make-provider.ts:200-229 (compat branch for any providerByName, including custom; loadModelCapabilityProfile(name, modelId, { baseUrl: resolvedBaseUrl, dir })). openai-compat-provider.ts:232-249 (gate is resolver, wire field and levels; no api check). Report side: reasoning-effort-support.ts:43-53 (api gate) and :101-103 (no baseUrl). model-capability-resolve.ts:288-292: without a baseUrl, a registry URL is used only for registry types. model-capability-curated.ts:172-177: COMPAT_API_ROWS come from OPENAI_COMPAT_PROVIDERS only. provider-account-records.ts:30 (custom type = its id). A keryx ctx rg for minimax over src/lib/provider-registry.ts finds no registry entry. Refute: looked for a host row that sets api (the REPLAY_PRESET_ROWS at curated.ts:180-193 set only reasoning.replay) and for an api write in model-probe.ts (none). The ACP test's own expectation, 'test/test-model: ... does not know which API', shows that an unregistered provider reads as unknown-api.",
   "confidence": "high",
   "reviewer": "review-degradation",
   "location_class": "in-diff",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:103 (no baseUrl)",
     "src/harness/routing/reasoning-effort-support.ts:53 (api gate the engine lacks)",
     "src/commands/shell.ts:3426-3428 and reasoningSetLines call (readline host)",
     "src/tui/tui-shell.ts:9544-9552 and reasoningSetLines call (TUI host)",
     "src/acp/server.ts /reasoning case (ACP host, modelRef has no dir or baseUrl)",
     "src/harness/provider/ollama/ollama-provider.ts:68 (engine with no reasoningProfile; inverse mismatch with a stored wire)"
    ],
    "enumeration_method": "every caller of reasoningSupportLine and reasoningSetLines in the diff (3 hosts) plus every engine construction found by `keryx ctx rg \"new OpenAiCompatEngine|reasoningProfile\"` (make-provider with a resolver, ollama-provider without one)"
   },
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-003",
   "severity": "major",
   "file": "src/tui/settings-state.ts",
   "line": null,
   "quote": "const resolved = describeReasoningEffortSource({ sessionOverride, globalEffort });",
   "problem": "The precedence changed, but two places that show the effective effort were not updated. The settings snapshot (readReasoning) calls describeReasoningEffortSource without modelDefault. It feeds the TUI settings modal row 'Reasoning effort' (settings-model.ts:276), readline /settings (shell.ts:3595), the ACP settings runner (shell-command-runners.ts:291) and the Hub settings inspection (native-services-production.ts:133, settings-inspection.ts:56). The ACP config option sends `_meta.keryx.reasoningEffort: reasoningFor(...)`, which is the global level (server.ts:2516). The row's detail 'set this session and saved' (settings-model.ts:108) also implies the level lasts after a restart, but now the model default wins after a restart. On base, each of these matched what the request sent.",
   "impact": "Trigger: an operator stores `--effort-default high` for model M while the saved global is medium. Outcome: the settings modal and the desktop's reasoning meta show 'medium', and every request asks for high. Only /reasoning (AC7) shows the model tier.",
   "suggested_fix": "Pass the current model's modelOwnDefaultEffort into readReasoning: LiveSettings gains the model ref, and the 'model' tier gets a scope and detail in reasoningScope. For the ACP option meta, use the same `override ?? own ?? reasoningFor(...)` the ACP /reasoning case now uses.",
   "evidence": "consumer-trace. settings-state.ts:41-45 and :112 (no modelDefault), then settings-model.ts:103-115 and :272-281 (rendered value and scope). keryx ctx rg loadSettingsSnapshot lists the four hosts. server.ts:2511-2518 (option meta) and :2663-2665 (reasoningFor = override ?? turnSettings level, no model tier). Refute: ctx rg finds no other modelDefault caller besides the three /reasoning sites, so nothing upstream adds the tier.",
   "confidence": "high",
   "reviewer": "review-degradation",
   "location_class": "in-diff",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "class_scope": {
    "sites": [
     "src/tui/settings-state.ts:42",
     "src/acp/server.ts:2516",
     "src/session/commands/reasoning.ts:30 (Hub show, tied to F-001)"
    ],
    "enumeration_method": "every non-test caller of describeReasoningEffortSource (keryx ctx rg) and every place that publishes a reasoning level to a client (_meta reasoningEffort, settings snapshot, reasoning.show). The 3 /reasoning sites pass modelDefault; the 3 listed here do not."
   },
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-004",
   "severity": "major",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "if (profiles.has(modelId)) return profiles.get(modelId);",
   "problem": "The engine's resolver caches each model's profile for the provider's lifetime and never re-reads model-profiles.json. The loop's profile (resolveSessionCapability, keyed on the store's mtime and size; its own comment says `routing profile set` may write it mid-session) and the /reasoning report (ownProfile, read fresh each call) do see a write made mid-session. When `keryx model probe` (P5, now merged here) or `routing profile set --capability reasoning.wire/levels` writes a wire or levels while a session runs, /reasoning reports the new level, and the request keeps the old one (usually none) until the provider is rebuilt by /model or a restart. The T6 journal names this as a review item.",
   "impact": "Trigger: run `keryx model probe <compat model>` from another terminal during a shell session, then `/reasoning high`. Outcome: the report says '<model> gets high', and requests send no effort for the rest of the session.",
   "suggested_fix": "Key the cache like session-capability does (model id plus the store's stamp), or build the resolver on resolveSessionCapability's cache. A stat per request is already paid in the loop.",
   "evidence": "consumer-trace. make-provider.ts:214-229 (Map per model id, no invalidation). session-capability.ts:28-51 (store stamp in the key). reasoning-effort-support.ts:101-107 (fresh load per call). model-probe.ts:346-348 (writes the measured wire and levels). Refute: looked for a per-turn provider rebuild in the shell and ACP and found none. The provider is built at start-up and on a model switch (bindChoice or /model), so the cache outlives the write.",
   "confidence": "medium",
   "reviewer": "review-degradation",
   "location_class": "in-diff",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "class_scope": {
    "sites": [
     "src/harness/provider/make-provider.ts:216-229"
    ],
    "enumeration_method": "every reasoningProfile resolver construction (`keryx ctx rg reasoningProfile` outside tests): make-provider is the only one"
   },
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-005",
   "severity": "minor",
   "file": "src/harness/provider/compat/openai-compat-provider.ts",
   "line": null,
   "quote": "if (last === undefined || [...keys, last].some((key) => key === \"__proto__\" || key === \"constructor\" || key === \"prototype\")) return;",
   "problem": "writeReasoningEffort writes at any path a stored wire names. isWire (model-capability.ts:178-186) accepts any non-empty path, and the operator or probe layers outrank curated rows. Only prototype keys are refused. The requestParams merge just below refuses `model`, `messages`, `stream` and `tools` because the request depends on them. The new writer has no such guard, so a wire path such as `model` or `messages` would overwrite a core payload field on every request.",
   "impact": "A badly written operator capability (e.g. `reasoning.wire={\"kind\":\"field\",\"path\":\"model\"}`) breaks every request to that model with no message pointing at the wire. The two payload writers now guard differently, and the next person to edit either one has to know both rules.",
   "suggested_fix": "Refuse a wire whose head key is model, messages, stream, tools or max_tokens, either in writeReasoningEffort or in isWire, reusing the requestParams reserved set.",
   "evidence": "consumer-trace: read openai-compat-provider.ts:239-249 (the writer) against :836-841 (the reserved keys in requestParams), and model-capability.ts:181 (`if (value.kind === \"field\") return isNonEmptyString(value.path);`).",
   "confidence": "high",
   "reviewer": "review-degradation",
   "location_class": "in-diff",
   "degradation_class": "debt",
   "evidence_kind": "consumer-trace",
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-006",
   "severity": "info",
   "file": "src/harness/provider/compat/openai-compat-provider.ts",
   "line": null,
   "quote": "writeReasoningEffort(payload, request.options?.reasoning, request.modelId, grant.reasoningProfile);",
   "problem": "Upgrade effect on a saved level. /reasoning has always saved its level as ShellConfig.reasoningEffort, and the host resolves that saved global into every round. After this change, a level saved long ago for an Anthropic or OpenAI model now reaches DeepSeek, Z.AI, Moonshot, Groq, Cerebras, MiniMax and OpenRouter-family models. On base they received no effort and used their own default (max for Z.AI, Moonshot and MiniMax; high for DeepSeek, per the committed research file). An operator who once ran `/reasoning low` now gets low-effort thinking on those models without doing anything. Owner decision 1 intends this precedence. The CHANGELOG line says /reasoning now reaches these providers, but not that a value saved earlier starts applying at upgrade.",
   "impact": "After upgrade, reasoning quality on compat models can drop below the provider default with no action by the user.",
   "suggested_fix": "Add one CHANGELOG sentence: a saved /reasoning level now applies to these providers; run /reasoning off, or set a model default, to keep the provider's own default.",
   "evidence": "Read shell.ts:3447 (`saveShellConfig({ reasoningEffort: effort }, configDir);`), shell.ts:4654-4660 (the global goes into every round) and the engine write at openai-compat-provider.ts:829. The default levels come from docs/decisions/model-profiles/provider-capability-sources-2026-12-19.md as committed.",
   "confidence": "high",
   "reviewer": "review-degradation",
   "location_class": "in-diff",
   "publication": "finding",
   "degradation_class": "default-change",
   "evidence_kind": "consumer-trace",
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-highload-w1:F-001",
   "severity": "major",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "    const profiles = new Map<string, ModelCapabilityProfile | undefined>();\n    const reasoningProfile = (modelId: string): ModelCapabilityProfile | undefined => {\n      if (profiles.has(modelId)) return profiles.get(modelId);",
   "problem": "Pattern: Caching C1, a cache entry that is not invalidated after its source is written. The compat engine's `reasoningProfile` resolver caches each model's profile for the lifetime of the provider instance and has no invalidation. It reads the same `model-profiles.json` as two other readers. The agent loop's profile (session-capability.ts:49, `const key = JSON.stringify([providerId, modelId, dir ?? null, liveWindow ?? null, storeStamp(dir)]);`) is re-resolved whenever the store's mtime or size changes; its own comment says `keryx routing profile set` may write the file mid-session. `/reasoning` (reasoning-effort-support.ts:103) re-reads the store on every call. So the store has three readers with three freshness rules, and the one that decides the request bytes is the only one that never refreshes. A failed or partial first resolve is also cached for good: `keryx model probe` writes one locked write per field (model.ts:161-166, `for (const [path, value] of Object.entries(values)` -> `setModelCapabilityField`), so a first resolve between the `reasoning.levels` write and the `reasoning.wire` write pins a half-applied profile.",
   "impact": "Trigger: a shell, TUI or ACP session is running a compat model, and a second process writes that model's capability fields. Examples: `keryx routing profile set deepseek/deepseek-v4-pro --effort-levels none` (routing.ts:266-269), run because the provider rejects the field; `--capability reasoning.wire=...`; or the `keryx model probe <p>/<m>` that `/status` suggests (model-probe-hint.ts:79). Outcome: `/reasoning` immediately reports the new state, for example \"no effort is sent \u2014 keryx knows no effort levels for this model\". The engine keeps writing `reasoning_effort` from the cached old profile, so if the provider was rejecting it, every round keeps failing. In the other direction, a probe that measured a wire for a model with no curated row is never sent. Both last until the provider is rebuilt, which in ACP is the whole session because the binding's provider is reused (server.ts:3028, `if (providerId === binding.providerId && modelId === binding.modelId) return binding.provider;`). The stated outcome of AC7 (/reasoning says what the model actually gets) is wrong exactly when the operator has just changed what it gets.",
   "suggested_fix": "Give the resolver the same freshness rule as `resolveSessionCapability`: key each entry on the store stamp (mtime and size of `modelProfilesFilePath(configDir)`). Exporting `storeStamp` from session-capability.ts, or moving it next to `modelProfilesFilePath`, keeps one definition. Re-resolve when the stamp changes, and do not cache a failed resolve. That costs one `statSync` per round, which the loop already pays in `agentCapability`. Alternatively, drop the Map and resolve through `resolveSessionCapability(providerInstanceKey, { providerId: name, modelId, dir })` with the base URL threaded through. Add a test that writes `reasoning.levels: []` through `setModelCapabilityField` between two `engine.stream` calls on the same provider and expects the second body to have no `reasoning_effort`.",
   "evidence": "make-provider.ts:216-230 at head (Map with no eviction or stamp; `profiles.set(modelId, profile)` also stores `undefined` from the catch). session-capability.ts:28-31 and 49 (stamp-keyed cache; comment: \"`keryx routing profile set` may write it mid-session\"). reasoning-effort-support.ts:101-107 (uncached `loadModelCapabilityProfile` on every `/reasoning`). routing.ts:265-269 (`--effort-default`, `--effort-levels` write `reasoning.defaultEffort` and `reasoning.levels`). model.ts:158-169 (probe stores field by field). server.ts:3025-3028 (ACP reuses `binding.provider`).",
   "confidence": "high",
   "reviewer": "review-highload",
   "dedupe_key": "compat-reasoning-profile-cache-never-invalidated",
   "class_scope": {
    "sites": [
     "src/harness/provider/make-provider.ts:216 (unstamped per-provider cache; the defect)",
     "src/harness/routing/session-capability.ts:31 (stamp-keyed cache; correct)",
     "src/harness/routing/reasoning-effort-support.ts:103 (uncached read; correct)",
     "src/harness/routing/turn-cost.ts:72 (direct load; not cached by this diff)",
     "src/commands/model-probe-hint.ts:99 (direct load; not cached by this diff)",
     "src/commands/model.ts:90 (direct load; CLI one-shot)"
    ],
    "enumeration_method": "`keryx ctx rg -n --all \"loadModelCapabilityProfile\\(\" src --glob '!*.test.ts'` gives 6 sites: the definition plus 5 callers, all listed. session-capability.ts calls it through its injected `load` parameter (line 46/55) and was read directly. Only make-provider.ts holds a result past one call without an invalidation key."
   },
   "reported_by": [
    "review-highload"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-highload-w1:F-002",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });",
   "problem": "Counterpart mismatch: `/reasoning` versus the compat payload. The engine resolves the profile with the URL it actually calls (make-provider.ts:221-222, `loadModelCapabilityProfile(name, modelId, { baseUrl: resolvedBaseUrl, ...`). `ownProfile`, which feeds `reasoningSupportLine` and `reasoningSetLines` in the shell, TUI and ACP, passes no `baseUrl`. `loadModelCapabilityProfile` then falls back to the built-in registry's URL (model-capability-resolve.ts:291-292). The MiniMax effort rows are host-scoped (`providers: [\"*\"]`, `host: \"api.minimax.io\"` in model-capability-curated.ts), and a host-scoped row matches only when the target host equals it (model-capability-resolve.ts:70, `if (row.host !== undefined && row.host !== target.host) return false;`). No registry entry has that URL: provider-registry.ts has no MiniMax provider, so MiniMax is always a custom provider. `/reasoning` therefore never sees the MiniMax wire or levels, but the engine does. The same divergence applies to any provider whose base URL comes from an env override or a saved account endpoint, once a host-scoped row covers it.",
   "impact": "Trigger: any session on a MiniMax model through a custom provider at api.minimax.io, the case the curated row's comment names (\"a custom provider on its endpoint is covered\"), followed by `/reasoning high` in the shell, TUI or ACP. Outcome: the request body carries `reasoning_effort: \"high\"`, while `/reasoning` prints \"<provider>/MiniMax-M4: no effort is sent \u2014 \u2026\" (no-wire or unknown-api). This is the reverse of the silent no-op P3 set out to remove, and AC7's report is wrong for every MiniMax model.",
   "suggested_fix": "Thread the base URL the provider is called at into `ReasoningModelRef` (an optional `baseUrl`), and pass it in `ownProfile` the same way make-provider.ts does. Hosts can take it from the bound provider or deps. A simpler option is for the provider to expose its own resolver (the grant's `reasoningProfile`) so `/reasoning` asks the same object that builds the request; that also closes F-001's report side. Add a shell test: a custom provider at https://api.minimax.io/v1 with model MiniMax-M4, `/reasoning high`, expect \"gets high\".",
   "evidence": "reasoning-effort-support.ts:101-107 (no baseUrl). make-provider.ts:208-224 (`resolvedBaseUrl` passed). model-capability-resolve.ts:288-301 (baseUrl defaults to `OPENAI_COMPAT_PROVIDERS.find(p => p.name === providerType)?.baseUrl`). model-capability-resolve.ts:70 (host match). model-capability-curated.ts EFFORT_ROW_SPECS MiniMax entry (`host: \"api.minimax.io\"`). `keryx ctx rg -n minimax src/lib/provider-registry.ts` finds only the `replay` type union at line 104, no provider entry. The curated test passes the base URL explicitly (`[\"my-gateway\", \"MiniMax-M3.1-Flash\", \u2026, \"https://api.minimax.io/v1\"]`), and no shell, TUI or ACP test covers a host-scoped model.",
   "confidence": "high",
   "reviewer": "review-highload",
   "dedupe_key": "reasoning-report-profile-missing-baseurl",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:103 (ownProfile, no baseUrl: feeds shell.ts /reasoning, tui-shell.ts runReasoningCommand, acp/server.ts case \"reasoning\")",
     "src/harness/provider/make-provider.ts:221 (engine, passes resolvedBaseUrl: correct)",
     "src/harness/routing/session-capability.ts:55 (loop profile, no baseUrl: used only for defaultEffort and context window, which no host-scoped row sets today)"
    ],
    "enumeration_method": "Same `loadModelCapabilityProfile(` caller enumeration as F-001, restricted to the readers on the counterpart path: engine payload, /reasoning report, loop precedence. Host-scoped rows are found by reading EFFORT_ROW_SPECS for `host:`; only the MiniMax spec has one in this diff."
   },
   "reported_by": [
    "review-highload"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-highload-w1:F-003",
   "severity": "info",
   "file": "src/commands/agent.ts",
   "line": null,
   "quote": "function turnReasoningEffort(deps: Pick<AgentDeps, \"reasoningEffort\" | \"reasoningEffortSource\"> & AgentCapabilityDeps): string | undefined {",
   "problem": "Before this change the turn read `deps.reasoningEffort` once (`const reasoningEffort = deps.reasoningEffort;`, removed at agent.ts ~3562), so one effort applied to every round of a turn. Now each request calls `turnReasoningEffort(deps)` (agent.ts:4309, 5928, 6028), which reads `agentCapability(deps).profile`. That profile is re-resolved whenever another process changes `model-profiles.json` (session-capability.ts:49). A `keryx routing profile set <p>/<m> --effort-default high` from another terminal while a tool loop runs therefore changes the effort from the next round of the same turn, for example from off to high.",
   "impact": "Within the repo, effort is no longer constant across one turn's rounds when a concurrent profile write lands mid-turn. On the native Anthropic adapter this means enabling thinking partway through a tool-use sequence whose earlier assistant messages carry no thinking blocks. Whether the API rejects that is a claim about another service, made without a pinned file:line, hence info.",
   "suggested_fix": "Resolve the effort once per turn: call `turnReasoningEffort(deps)` at the old snapshot point in `runAgentTurnCore` and in the two wrap-up paths, and pass that value to `buildRequestOptions`. A model switch happens between turns, so per-turn resolution still gives \"after a model switch the new model's default applies\" (AC2).",
   "evidence": "agent.ts:1543 (helper), agent.ts:4309, 5928, 6028 (per-request calls), agent.ts:2692-2699 (`agentCapability` goes through `resolveSessionCapability` with deps as owner), session-capability.ts:49 (stamp-keyed re-resolve), routing.ts:265 (`--effort-default`).",
   "confidence": "medium",
   "reviewer": "review-highload",
   "dedupe_key": "turn-effort-read-per-request-not-per-turn",
   "publication": "question",
   "reported_by": [
    "review-highload"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-001",
   "severity": "minor",
   "file": "docs/decisions/model-profiles/ADR-0001-model-capability-profile.md",
   "line": null,
   "quote": "| P5 | In progress in a separate session |",
   "problem": "The new Rollout status section says P5 is in progress and P6 waits for P5. P5 is already merged: PR #1662 is commit 792e97a96, the merge base of this branch, and CHANGELOG.md:17-19 already lists P5's `keryx model probe`, `routing profile set` fields and `/status` profile. The text was copied from the T8 dispatch, written before P5 merged ('P5 in progress in a separate session').",
   "impact": "The ADR's status table, which AC8 introduced as the record of the rollout, is wrong on the day it lands. A reader planning P6 is told it is blocked on P5 when it is not. The P3 row ('PR pending') will also go stale once the PR is opened.",
   "suggested_fix": "Set the P5 row to 'Merged: [#1662](https://github.com/MrCipherSmith/keryx/pull/1662) (`792e97a96`)'. Change P6 to 'Not started' (P5's probe is now available). Fill in the P3 row's PR number when the PR is opened.",
   "evidence": "ADR lines 223-224 at head d56460dea: '| P5 | In progress in a separate session |', '| P6 | Not started; waits for P5 |'. `git log --oneline -1 792e97a96` returns 'Merge pull request #1662 from MrCipherSmith/feat-/model-profile-p5-probe'. Source text: slice-01 dispatch/T8.json description, '... P5 in progress in a separate session; P6 not started, waits for P5'.",
   "confidence": "high",
   "reviewer": "review-logic",
   "location_class": "in-diff",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-002",
   "severity": "info",
   "file": null,
   "line": null,
   "quote": null,
   "problem": "The brief says slice-01 holds the flow docs, ADR and CHANGELOG and slice-02 the code. slices/manifest.json shows otherwise: slice-01 is 19 JSON files only. acceptance-criteria.md, plan.md, context.md, journals, the ADR, the research file and CHANGELOG.md are all in slice-02, together with every source and test file.",
   "impact": "The wave-2 review-logic dispatch must know that slice-02 also carries the docs. Otherwise the Stage-1 gate for AC1-AC7/AC9 and a doc read-through could each be assumed done in the other wave.",
   "suggested_fix": "In the wave-2 brief, describe slice-02 as code plus flow docs/ADR/CHANGELOG, and carry over that AC1-AC7 and AC9 are still unjudged.",
   "evidence": "slices/manifest.json: slice-01 'files' lists only *.json paths; slice-02 'files' begins with the four journals, acceptance-criteria.md, context.md, description.md, journal.md, plan.md, tasks.md, CHANGELOG.md, docs/decisions/model-profiles/*.",
   "confidence": "high",
   "reviewer": "review-logic",
   "location_class": "pr-process",
   "publication": "omit",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-002",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });",
   "problem": "The /reasoning support line loads the profile with no base URL, so the only host-keyed effort row (MiniMax, host api.minimax.io, providers ['*']) never matches; MiniMax exists only as a custom provider whose type is its own id, so no api row applies and reasoningEffortSupport returns unknown-api. make-provider.ts passes baseUrl to the engine's resolver, so the engine does send reasoning_effort.",
   "impact": "Custom provider at https://api.minimax.io/v1, MiniMax-M4, `/reasoning high` in readline, TUI or ACP: the line says 'no effort is sent \u2014 keryx does not know which API this model uses' while the request carries reasoning_effort: high. AC7 and the CHANGELOG line claim the opposite for MiniMax.",
   "suggested_fix": "Resolve the profile the way the request does: carry the resolved base URL in ReasoningModelRef and give a configured custom compat provider the chat-completions api, or expose the provider's own reasoningProfile resolver to the hosts. Add a shell test on a custom MiniMax provider.",
   "evidence": "reasoning-effort-support.ts:101-107 (ownProfile, no baseUrl) and :53 (unknown-api); model-capability-resolve.ts:70 (host-keyed rows need target.host) and :291-292 (registry baseUrl fallback); provider-registry.ts has no minimax entry; provider-account-records.ts:30-31 (custom id is its own type); model-capability-curated.ts:172-177 (api rows only for registry providers); make-provider.ts:221-224 passes baseUrl: resolvedBaseUrl.",
   "confidence": "high",
   "reviewer": "review-logic",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:103",
     "src/harness/routing/reasoning-effort-support.ts:53",
     "src/harness/provider/make-provider.ts:221",
     "src/harness/routing/model-capability-curated.ts:349"
    ],
    "enumeration_method": "keryx ctx rg 'host:' src/harness/routing/model-capability-curated.ts: host-keyed rows are the MiniMax effort spec plus three replay-only rows with no effort fields; keryx ctx rg 'name: \"' src/lib/provider-registry.ts: no minimax entry, so no registry base URL and no api row."
   },
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-003",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    return withClamp(effectiveReasoningEffort(profile, requested) ?? requested);",
   "problem": "For anthropic-messages/responses/gemini the line reports effectiveReasoningEffort over the resolved profile, but the native adapters still clamp on their own hard-coded tables (P3 scope). The plan's premise that only P5 can write native levels is void here: P5 is merged into this branch and ships `routing profile set --effort-levels` and `--capability reasoning.clamp=`, and `keryx model probe` accepts openai and stores measured reasoning.levels.",
   "impact": "`keryx routing profile set openai gpt-6.2-sol --effort-levels low,medium,high,xhigh` then `/reasoning xhigh`: line 'gets xhigh', request reasoning.effort 'high'. With `--effort-levels low,high`, `/reasoning medium` reports 'gets low' while 'medium' is sent. Same shape for Anthropic and Gemini overrides.",
   "suggested_fix": "Until P4 moves the clamps, report the native adapter's own clamp for native apis (export the pure clamp functions or read only the curated layer for those apis), or state that operator/measured levels are not applied by that adapter yet.",
   "evidence": "openai-provider.ts:141-143 clampOpenAiReasoningEffort ignores the profile; anthropic-provider.ts:213-214 and :239-240; gemini-provider.ts:268-270 and :299; routing.ts CAPABILITY_FLAGS '--effort-levels' -> reasoning.levels; model-probe.ts:347 measured['reasoning.levels']; model-probe-hint.ts:17 NATIVE_TYPES excludes openai; plan.md 'only an operator override of their levels would differ, and that writer is P5'. With curated rows only, all native pairs match (enumeration in the report).",
   "confidence": "high",
   "reviewer": "review-logic",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:44",
     "src/harness/provider/openai/openai-provider.ts:141",
     "src/harness/provider/anthropic/anthropic-provider.ts:213",
     "src/harness/provider/anthropic/anthropic-provider.ts:240",
     "src/harness/provider/gemini/gemini-provider.ts:268",
     "src/harness/provider/gemini/gemini-provider.ts:299",
     "src/harness/provider/make-provider.ts:184"
    ],
    "enumeration_method": "Every native construction branch in make-provider.ts makeProvider/makeKeyedProvider (anthropic, openai, gemini, ollama; openai-codex delegates to OpenAiProvider) and the clamp each applies; writers of reasoning.levels from keryx ctx rg 'reasoning\\.levels' src --glob '!*.test.ts'."
   },
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-004",
   "severity": "major",
   "file": "src/session/native-runtime.ts",
   "line": null,
   "quote": "reasoningEffort: snapshot.config.reasoningEffort === \"none\" ? \"off\" : snapshot.config.reasoningEffort",
   "problem": "The native/Hub session runtime puts the session's own reasoning level (set by the session `reasoning` command, handlers.ts:83-93) into AgentDeps.reasoningEffort with no reasoningEffortSource; resolveTurnReasoningEffort treats an absent source as not-session, so the model's reasoning.defaultEffort replaces it.",
   "impact": "With an operator default (`routing profile set <p> <m> --effort-default low`), a Hub/remote session that sets reasoning high sends low on every round, while reasoning.show still reports high. Owner decision 1 / AC2 (session level outranks the model default) does not hold on this host.",
   "suggested_fix": "Set reasoningEffortSource: 'session' when the session config level is not 'none' (and decide whether 'none' is an explicit off), or carry in SessionConfig whether the level was set by the operator.",
   "evidence": "native-runtime.ts:399-401 builds deps with reasoningEffort from snapshot.config and no source; reasoning-effort-turn.ts resolveTurnReasoningEffort returns the model default unless source === 'session'; the only reasoningEffortSource writers are shell.ts, tui-shell.ts, acp/server.ts and the resolveReasoningEffortFields callers (shell.ts x2, acp.ts).",
   "confidence": "high",
   "reviewer": "review-logic",
   "class_scope": {
    "sites": [
     "src/session/native-runtime.ts:401",
     "src/acp/server.ts:3875",
     "src/commands/shell.ts:3446",
     "src/tui/tui-shell.ts:9566",
     "src/commands/shell.ts:4657",
     "src/commands/shell.ts:5260",
     "src/commands/acp.ts:504"
    ],
    "enumeration_method": "keryx ctx rg 'reasoningEffort = |reasoningEffort: |reasoningEffortSource' over src excluding tests: every host that sets AgentDeps.reasoningEffort; native-runtime.ts:401 is the only one that sets a session-chosen level without a source."
   },
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-005",
   "severity": "major",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "      if (profiles.has(modelId)) return profiles.get(modelId);",
   "problem": "The compat resolver caches each model's profile for the provider's lifetime and never re-reads model-profiles.json; /reasoning (ownProfile) reads it fresh, and resolveSessionCapability keys its own cache on the store stamp because routing profile set may write mid-session.",
   "impact": "Mid-session `keryx routing profile set deepseek deepseek-v4-pro --effort-levels low,medium,high` then `/reasoning medium`: the line says 'gets medium', the request still sends 'high'; clearing levels to stop a provider 400 keeps sending the field until restart. Recorded by the operator as a follow-up at the first-green gate; severity per rubric, disposition is the operator's.",
   "suggested_fix": "Key the cache on the store's mtime/size as session-capability.ts does, or drop it.",
   "evidence": "make-provider.ts:216-230; session-capability.ts:28-51 (store-stamp key); journal (uncommitted Phase 3 gates) lists 'compat profile cache refreshed mid-session' as a follow-up; T6 result flagged it as a review item.",
   "confidence": "high",
   "reviewer": "review-logic",
   "class_scope": {
    "sites": [
     "src/harness/provider/make-provider.ts:218",
     "src/harness/routing/session-capability.ts:49"
    ],
    "enumeration_method": "Caches holding a ModelCapabilityProfile under src/harness (keryx ctx rg 'new Map<string, ModelCapabilityProfile|WeakMap'); session-capability.ts is the correct sibling that already stamps the store."
   },
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-006",
   "severity": "minor",
   "file": "docs/docs/cli-reference.md",
   "line": null,
   "quote": "session's `/reasoning` override, then `KERYX_REASONING_EFFORT`, then the",
   "problem": "cli-reference.md and README.md still give session > env > saved > off and say a custom OpenAI-compatible provider ignores the control; P3 adds the model's own default above env and sends effort to compat providers with a wire.",
   "impact": "The next reader of the docs is told a saved /reasoning level survives a restart, which a model default now outranks, and that compat providers ignore the setting.",
   "suggested_fix": "Add the model tier and the compat wire to both passages (cli-reference.md 'Reasoning effort and output budget', README.md 'Reasoning effort, provider-neutral').",
   "evidence": "docs/docs/cli-reference.md ~1450-1456; README.md ~415-422; neither file is in the diff.",
   "confidence": "high",
   "reviewer": "review-logic",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-007",
   "severity": "info",
   "file": null,
   "line": null,
   "quote": null,
   "problem": "The round's verify-run (6296 pass, 0 fail) does not include the AC exec suites (reasoning-effort-support, reasoning-effort-turn, openai-compat-effort, model-capability-curated, lib/reasoning-effort, agent-model-effort, shell-agent-repl, tui-shell, acp/shell-providers tests).",
   "impact": "AC1-AC6 pass counts rest on the journal's T9 record, taken before the P5 merge that conflicted in shell.ts, tui-shell.ts and the native-coverage files; the post-merge record is an uncommitted journal block.",
   "suggested_fix": "Run the AC exec commands at head and record them before AC confirmation.",
   "evidence": "research-evidence/verify-tests-to-run-1.txt command line; journal.md T9 at 10:02Z vs merge 5911c3499 at 14:33 +0400.",
   "confidence": "high",
   "reviewer": "review-logic",
   "location_class": "pr-process",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-performance-w1:F-001",
   "severity": "minor",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "  const support = reasoningSupportLine(model, level);\n  if (support !== undefined) lines.push(support);\n  const own = modelOwnDefaultEffort(model);",
   "problem": "reasoningSetLines calls reasoningSupportLine and modelOwnDefaultEffort, each of which calls ownProfile -> loadModelCapabilityProfile (sync read + parse of model-profiles.json, seed overlay, account aliases, curated resolve). The no-argument /reasoning paths in shell.ts, tui-shell.ts and acp/server.ts make the same two calls. The same profile is loaded twice per /reasoning command on every host.",
   "impact": "A doubled synchronous full-store load on an interactive, operator-typed command (TUI/ACP event loop). Off any hot path; cost grows with the store.",
   "suggested_fix": "Load the profile once per command: have reasoningSetLines call ownProfile once and derive both the support line and the own default from it, and expose one helper returning { ownDefault, supportLine } for the no-argument paths.",
   "evidence": "reasoning-effort-support.ts:101-136 at d56460dea; loadModelProfiles at model-profile.ts:719-722; session-capability.ts:28-30 comment 'the store is large'. Call pairs: shell.ts /reasoning no-arg (modelOwnDefaultEffort + reasoningSupportLine) and set (reasoningSetLines); tui-shell.ts runReasoningCommand same two; acp/server.ts case 'reasoning' no-arg (modelOwnDefaultEffort + reasoningSupportLine) and set (reasoningSetLines).",
   "confidence": "high",
   "reviewer": "review-performance",
   "location_class": "in-diff",
   "degradation_class": "performance",
   "reported_by": [
    "review-performance"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-performance-w1:F-002",
   "severity": "minor",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "      if (profiles.has(modelId)) return profiles.get(modelId);",
   "problem": "The compat grant's reasoningProfile cache holds one profile per model id for the provider's lifetime with no store stamp, while the loop's resolveSessionCapability keys on storeStamp(dir) because the store may be written mid-session. After an operator edits reasoning.levels/wire mid-session, /reasoning and the loop see the new profile but the engine keeps the old level/wire until the provider is rebuilt.",
   "impact": "Report and payload diverge after a mid-session profile edit (counterpart /reasoning <-> compat payload). The cache's perf rationale does not need the missing invalidation: one statSync per round, which the loop already pays for the same file, would keep it fresh.",
   "suggested_fix": "Cache [stamp, profile] per model id and reload when the mtime/size of modelProfilesFilePath(dir) changes (reuse/export storeStamp from session-capability.ts).",
   "evidence": "make-provider.ts:214-230 at d56460dea (comment 'Cached per model id: the engine asks on every round'); session-capability.ts:28-51 (storeStamp in the cache key). Flow 550 journal T6 result names the same caching as a review item.",
   "confidence": "high",
   "reviewer": "review-performance",
   "location_class": "in-diff",
   "reported_by": [
    "review-performance"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-performance-w1:F-003",
   "severity": "info",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "    return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });",
   "problem": "ownProfile resolves the profile without the provider's base URL, while the engine resolves with baseUrl: resolvedBaseUrl (make-provider.ts:221-224). Host-scoped curated rows (the MiniMax rows this diff adds: providers ['*'], host 'api.minimax.io') only match with a base URL (model-capability-resolve.ts:70), and the fallback is the registry URL by provider type (model-capability-resolve.ts:290-292). For a custom provider on api.minimax.io, or an account whose saved endpoint/env override differs from the registry, the engine sends reasoning_effort while /reasoning prints that no effort is sent.",
   "impact": "AC7 (/reasoning reports what the current model gets) does not hold for host-scoped rows. Correctness, out of the performance lens; severity belongs to review-logic.",
   "suggested_fix": "Carry the provider's resolved base URL in ReasoningModelRef (shell/TUI from the current selection, ACP from choice.baseUrl) and pass it as baseUrl in ownProfile.",
   "evidence": "Code paths cited at d56460dea; the curated test 'my-gateway MiniMax-M3.1-Flash' with baseUrl https://api.minimax.io/v1 shows the row is meant for custom providers. Not run.",
   "confidence": "medium",
   "reviewer": "review-performance",
   "location_class": "in-diff",
   "publication": "finding",
   "reported_by": [
    "review-performance"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-regression-w1:RR-001",
   "severity": "major",
   "file": "src/session/native-runtime.ts",
   "line": null,
   "quote": "reasoningEffort: snapshot.config.reasoningEffort === \"none\" ? \"off\" : snapshot.config.reasoningEffort",
   "problem": "The native session runtime builds AgentDeps with the session's own reasoning level (snapshot.config.reasoningEffort, set by the native `/reasoning` command through src/session/commands/handlers.ts:88-90 and src/session/host.ts:664) but sets no reasoningEffortSource. The change in src/commands/agent.ts now reads every request's effort through turnReasoningEffort -> resolveTurnReasoningEffort (src/harness/routing/reasoning-effort-turn.ts), which treats an absent source as 'not session' and replaces the level with the model's reasoning.defaultEffort whenever the profile has one. Before this change agent.ts sent deps.reasoningEffort as is (`const reasoningEffort = deps.reasoningEffort`).",
   "impact": "Trigger: an operator sets a model default (`keryx routing profile set <provider> <model> --effort-default high`) and a native/hub session on that model runs `/reasoning low` (or `none`). Outcome: every round still requests `high`; `none`/`off` can no longer switch effort off; `reasoning.show` (src/session/commands/reasoning.ts:30) reports `low`/`none` while `high` is sent. This contradicts owner decision 1 (session /reasoning outranks the model default), which the readline shell, TUI and ACP hosts honour by setting reasoningEffortSource: \"session\".",
   "suggested_fix": "Pass reasoningEffortSource: \"session\" from native-runtime.ts when the session's level was set by a reasoning command (e.g. track that the config's reasoningEffort was committed through executeReasoningCommand, or treat a configVersion whose effort differs from the initial `none` as session). Decide explicitly whether the initial `none` should let the model default apply (it should, to match the other hosts' 'default' tier). Add a native-runtime test with a stored reasoning.defaultEffort asserting the session level is what the request carries.",
   "evidence": "native-runtime.ts:399-401 spreads `...options.deps` and sets only reasoningEffort; `keryx ctx rg reasoningEffortSource src` shows the source set only in commands/agent.ts, commands/shell.ts (3446, via resolveReasoningEffortFields at 4657/5260), tui/tui-shell.ts:9566, acp/server.ts:3875, commands/acp.ts:504 \u2014 never under src/session. reasoning-effort-turn.ts:26-29: `if (source === \"session\") return effort;` otherwise `modelDefault ?? effort`. The default writer exists: src/commands/routing.ts:265 `\"--effort-default\": { path: \"reasoning.defaultEffort\", ... }`.",
   "confidence": "high",
   "reviewer": "review-regression",
   "degradation_class": "behaviour-delta",
   "class_scope": {
    "sites": [
     "src/session/native-runtime.ts:401",
     "src/session/commands/reasoning.ts:30",
     "src/commands/shell.ts:3446",
     "src/commands/shell.ts:4657",
     "src/commands/shell.ts:5260",
     "src/tui/tui-shell.ts:9566",
     "src/acp/server.ts:3875",
     "src/commands/acp.ts:504"
    ],
    "enumeration_method": "`keryx ctx rg -n \"reasoningEffort(: | = |,)|resolveReasoningEffort(Fields)?\\(\" src` excluding tests/generated, then each AgentDeps writer checked for a matching reasoningEffortSource. Only native-runtime.ts:401 (and the native reasoning.show reader that reports its value) carries a session-chosen level without the session source; the other six sites are already correct and listed for completeness."
   },
   "reported_by": [
    "review-regression"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-regression-w1:RR-002",
   "severity": "major",
   "file": "src/acp/server.ts",
   "line": null,
   "quote": "Reasoning effort: ${reasoningFor(sessionId, model) ?? \"off\"}",
   "problem": "The change moved the model's own default into the loop's precedence (turnReasoningEffort / resolveTurnReasoningEffort in src/commands/agent.ts and src/harness/routing/reasoning-effort-turn.ts) and taught only the three `/reasoning` branches about it (modelOwnDefaultEffort + describeReasoningEffortSource's new `model` tier). Three other readers of the effective level still compute it without the model tier: ACP `/status` (`reasoningFor`), the ACP model config option's `_meta.keryx.reasoningEffort` (src/acp/server.ts:2516, also `reasoningFor`), and the TUI settings panel (src/tui/settings-state.ts:42 `describeReasoningEffortSource({ sessionOverride, globalEffort })`, which also marks the 'current' /reasoning action in settings-model.ts:281). Before the change each of them showed exactly the level the loop sent.",
   "impact": "Trigger: a model has an operator default (`--effort-default high`), the saved global effort is `low`, no session /reasoning. Outcome: ACP `/status` prints `Reasoning effort: low`, the desktop client's model picker metadata says `low`, and the TUI settings panel shows `low (global)` with `low` marked current \u2014 while every round sends `high`. `/reasoning` with no argument in the same session says `high (this model's own default)`, so two views of one session disagree.",
   "suggested_fix": "Route these readers through the same resolution as `/reasoning`: in ACP compute `override ?? modelOwnDefaultEffort(reasoningModelOf(binding)) ?? reasoningFor(...)` once (a helper shared by the /reasoning branch, /status and configOptionsFor); in settings-state.ts pass `modelDefault: modelOwnDefaultEffort(model)` to describeReasoningEffortSource (LiveSettings needs the current provider/model). Extend settings-model's reasoningScope for the `model` source.",
   "evidence": "acp/server.ts:2663-2664 `reasoningFor` = `reasoningOverrides.get(sessionId) ?? model.binding.turnSettings.reasoningEffort` (no model tier); the /reasoning branch at 3213-3215 adds `own` but /status at 3242 and configOptionsFor at 2516 do not. settings-state.ts:41-45 readReasoning omits modelDefault. The loop sends turnReasoningEffort(deps) at agent.ts:4309/5928/6028.",
   "confidence": "high",
   "reviewer": "review-regression",
   "degradation_class": "behaviour-delta",
   "class_scope": {
    "sites": [
     "src/acp/server.ts:3242",
     "src/acp/server.ts:2516",
     "src/tui/settings-state.ts:42",
     "src/acp/server.ts:3215",
     "src/commands/shell.ts:3423",
     "src/tui/tui-shell.ts:9548"
    ],
    "enumeration_method": "`keryx ctx rg -n \"describeReasoningEffortSource\\(|Reasoning effort:|reasoningFor\\(\" src` over non-test files: every place that renders or exports the effective effort. The first three omit the model tier and break; the last three (the /reasoning no-argument branches) already include it. The native reasoning.show reader is covered by RR-001."
   },
   "reported_by": [
    "review-regression"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-security-code-w1:F-001",
   "severity": "major",
   "file": "src/harness/routing/reasoning-effort-support.ts",
   "line": null,
   "quote": "return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });",
   "problem": "The /reasoning reporting helper loads the model profile without the provider's base URL, while the compat engine's resolver (make-provider.ts) passes baseUrl: resolvedBaseUrl. MiniMax effort rows are host-matched (host api.minimax.io, providers ['*']) and MiniMax has no registry entry, so the report resolves no wire while the engine sends one.",
   "impact": "Trigger: custom provider at https://api.minimax.io/v1, model MiniMax-M4, `/reasoning high` in readline shell, TUI or ACP. Outcome: the request carries reasoning_effort: \"high\" but the operator is told '<provider>/MiniMax-M4: no effort is sent'. AC7 reports wrong for a provider the CHANGELOG line names. Not a security defect; found under the counterpart-verification obligation.",
   "suggested_fix": "Carry the session provider's resolved base URL in ReasoningModelRef and pass it to loadModelCapabilityProfile in ownProfile (or hand the hosts the provider's own reasoningProfile resolver so report and request read one profile). Add a /reasoning test on a custom provider at api.minimax.io.",
   "evidence": "make-provider.ts reasoningProfile: loadModelCapabilityProfile(name, modelId, { baseUrl: resolvedBaseUrl, ... }); model-capability-resolve.ts:288-292 falls back to OPENAI_COMPAT_PROVIDERS baseUrl and its doc (277-279) says that misses a custom provider; resolve.ts:70 `if (row.host !== undefined && row.host !== target.host) return false;`; `keryx ctx rg minimax src/lib/provider-registry.ts` finds no minimax provider entry; model-capability-curated.ts EFFORT_ROW_SPECS MiniMax spec has host: \"api.minimax.io\"; curated test 'a MiniMax model off its own host has no wire' confirms host-gating.",
   "confidence": "medium",
   "reviewer": "review-security-code",
   "location_class": "in-diff",
   "class_scope": {
    "sites": [
     "src/harness/routing/reasoning-effort-support.ts:ownProfile (feeds reasoningSupportLine, reasoningSetLines, modelOwnDefaultEffort)",
     "src/commands/shell.ts:/reasoning (no-arg and set branches)",
     "src/tui/tui-shell.ts:runReasoningCommand (no-arg and set branches)",
     "src/acp/server.ts:case \"reasoning\" (no-arg and set branches)",
     "src/harness/provider/make-provider.ts:reasoningProfile (correct: passes baseUrl)"
    ],
    "enumeration_method": "keryx ctx rg for loadModelCapabilityProfile callers in the diff plus the imports of reasoning-effort-support (modelOwnDefaultEffort|reasoningModelOf|reasoningSetLines|reasoningSupportLine) in shell.ts, tui-shell.ts and acp/server.ts; host-matched effort rows enumerated from EFFORT_ROW_SPECS (only the MiniMax spec has host)."
   },
   "reported_by": [
    "review-security-code"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-security-code-w1:F-002",
   "severity": "minor",
   "file": "src/harness/provider/compat/openai-compat-provider.ts",
   "line": null,
   "quote": "if (last === undefined || [...keys, last].some((key) => key === \"__proto__\" || key === \"constructor\" || key === \"prototype\")) return;",
   "problem": "writeReasoningEffort writes at any stored wire path. requestParams refuses model/messages/stream/tools (line 839) but this writer does not, so an operator-stored path such as \"messages\" or \"messages.0\" replaces the conversation with an effort string or a plain object.",
   "impact": "No remote trigger: the path comes from curated rows or the operator's own model-profiles.json (isWire accepts any non-empty string, model-capability.ts:181); keryx model probe writes a fixed path (model-probe.ts:348). The cost is two payload writers with different reserved-key rules (round obligation 7): the next writer must know both.",
   "suggested_fix": "Share one reserved-key set (model, messages, stream, tools) between writeReasoningEffort and the requestParams merge, and refuse a wire whose head key is reserved, either in writeReasoningEffort or in isWire.",
   "evidence": "openai-compat-provider.ts:839 `if (key === \"model\" || key === \"messages\" || key === \"stream\" || key === \"tools\") continue;` vs writeReasoningEffort (226-254) which checks only prototype keys; writers of reasoning.wire enumerated with keryx ctx rg 'setModelCapabilityField\\(|reasoning\\.wire' src: curated rows, routing.ts:383 (operator CLI), model-probe.ts:348 (fixed path).",
   "confidence": "high",
   "reviewer": "review-security-code",
   "location_class": "in-diff",
   "reported_by": [
    "review-security-code"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-security-code-w1:F-003",
   "severity": "info",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "if (profiles.has(modelId)) return profiles.get(modelId);",
   "problem": "The compat resolver caches each model's profile for the provider's lifetime, so an operator edit of model-profiles.json mid-session applies only on the next provider construction, while /reasoning reads the file fresh each time.",
   "impact": "No security effect; the cached value is the operator's own earlier configuration. Already named as a review item in the flow 550 journal (T6).",
   "suggested_fix": "None required for security; if the report and the request must agree mid-session, have /reasoning read through the same cache (see F-001).",
   "evidence": "make-provider.ts reasoningProfile cache Map; journal T6 note 'the compat resolver caches the profile per model id for the provider's lifetime'.",
   "confidence": "high",
   "reviewer": "review-security-code",
   "location_class": "in-diff",
   "publication": "question",
   "reported_by": [
    "review-security-code"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-001",
   "severity": "major",
   "reviewer": "review-testing-practices",
   "file": "src/harness/routing/model-capability-curated.test.ts",
   "line": null,
   "quote": "    const models = EFFORT_PROVIDERS.has(providerId) ? [] : (OPENAI_COMPAT_PROVIDERS.find((p) => p.name === providerId)?.models ?? []);",
   "problem": "To make room for the new effort rows, the 'providers the code holds no facts about stay unknown' guard drops every built-in registry model of zai, zai-coding, moonshot, groq and cerebras. It now checks only three made-up ids for each of them. The new rows match only 4 of those registry ids: zai glm-5.2, zai-coding glm-5.2, cerebras gpt-oss-120b and groq gpt-oss-120b (via `*gpt-oss-120b`). The other ~20 lose a check that still holds for them. Examples: zai glm-5.1/glm-5/glm-5-turbo/glm-4.7/glm-4.6/glm-4.5/glm-4.5-air, cerebras llama-3.3-70b/llama-3.1-8b/qwen-3-32b, groq llama-3.3-70b-versatile/llama-3.1-8b-instant, and all three moonshot models (kimi-k2-turbo-preview, moonshot-v1-128k, moonshot-v1-32k), none of which matches a `kimi-k3*` row. For those, unknown reasoning, cache.* and quirks are no longer asserted. The replacement test 'an id no row names has no wire' checks one id per provider, and only `reasoning.wire.source`.",
   "impact": "tdd-workflow.mdc Review severities: an assertion weakened so the suite goes green while the pinned behaviour still exists and no other test covers it. If a later curated row (a family pattern, a `*` provider row, a host row) gave invented cache, replay or quirk facts to a real Z.AI, Groq, Cerebras or Moonshot model, this guard would stay green. The snapshot cases use only `some-model` for these providers.",
   "suggested_fix": "Keep the registry models. For each (provider, model), assert cache.*, quirks, reasoning.replay and reasoning.defaultEffort as unknown unconditionally. Assert reasoning.levels/clamp/wire unknown only when no EFFORT row matches the id. Get that from the same ROWS table the 'effort on Chat Completions' block uses, or from `CURATED_CAPABILITY_ROWS` filtered by provider and pattern. Drop 'moonshot' from the exemption, since no moonshot registry id matches a row.",
   "evidence": "Head file lines 630-632: `const EFFORT_PROVIDERS = new Set([\"zai\", \"zai-coding\", \"moonshot\", \"groq\", \"cerebras\"]);` and the quoted line. Registry lists at src/lib/provider-registry.ts:165-174 (zai), 186-193 (zai-coding), 201 (cerebras), 209 (groq), 229 (moonshot). Row patterns at src/harness/routing/model-capability-curated.ts EFFORT_ROW_SPECS: zai `glm-5.4`, `glm-5.3`, `glm-5.3-flash*`, `glm-5.2`; moonshot `kimi-k3*`, `kimi-k3.1-pro*`; groq `*gpt-oss-20b`, `*gpt-oss-120b`, `*muse-spark-open`; cerebras exact ids.",
   "confidence": "high",
   "location_class": "in-diff",
   "class_scope": {
    "sites": [
     "src/harness/routing/model-capability-curated.test.ts:632"
    ],
    "enumeration_method": "Read every hunk of slice-02 that changes an existing 'unknown'/'inherits nothing' assertion: curated.test.ts @@625 and resolve.test.ts @@264, @@326, @@338, @@387. The resolve.test.ts replacements (`expectNoFamilyReasoning`) still assert every FAMILY_REASONING field plus quirks as unknown, and pin the wire exactly to GATEWAY_WIRE. They are equal or stronger, not weaker. Only curated.test.ts:632 drops cases."
   },
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-002",
   "severity": "minor",
   "reviewer": "review-testing-practices",
   "file": "src/acp/server.ts",
   "line": null,
   "quote": "      ...(reasoningOverrides.has(sessionId) ? { reasoningEffortSource: \"session\" as const } : {}),",
   "problem": "AC2's top tier, 'a session /reasoning level' outranking the model's own default, is produced only by three host setters, and no test asserts any of them: src/commands/shell.ts:3446 `deps.reasoningEffortSource = \"session\";`, src/tui/tui-shell.ts:9566 (the same statement) and this ACP spread. The AC2 tests (reasoning-effort-turn.test.ts, agent-model-effort.test.ts) hand `source: \"session\"` straight to the pure function and the loop. The host tests (shell-agent-repl.test.ts, shell-providers.test.ts:1424) assert only the reply text, never the effort on the next request. The TUI tests assert source text (`branchBlock.toContain(...)`) and do not mention reasoningEffortSource.",
   "impact": "If one setter is deleted, `/reasoning low` on a model with an operator default of `high` sends `high` while the reply says `low`, and nothing in the suite fails (not run; see mutants M16-M18). This is the exact counterpart contract the operator asked to verify: what /reasoning reports versus the precedence the loop applies.",
   "suggested_fix": "Add one behaviour test per host. In shell-agent-repl.test.ts, store `reasoning.defaultEffort: high` for the fake model, run `/reasoning low` then one prompt, and assert the scripted provider's request has `options.reasoning === \"low\"`. Do the same in shell-providers.test.ts: ACP `reasoning low`, then a prompt, then check the captured request. For the TUI, since there is no headless harness, at least add `expect(branchBlock).toContain('deps.reasoningEffortSource = \"session\"')` next to the existing source-text checks.",
   "evidence": "`keryx ctx rg -n reasoningEffortSource src --all` gives 2 test files that set the field directly (agent-model-effort.test.ts) and no test that reaches it through a host. `keryx ctx rg 'options\\?\\.reasoning|reasoning: \"' src/acp src/commands/shell-agent-repl.test.ts src/tui --glob '*.test.ts'` finds no request-effort assertion in any host test.",
   "confidence": "high",
   "location_class": "in-diff",
   "class_scope": {
    "sites": [
     "src/commands/shell.ts:3446",
     "src/tui/tui-shell.ts:9566",
     "src/acp/server.ts:3875"
    ],
    "enumeration_method": "keryx ctx rg -n \"reasoningEffortSource\" src --all: these 3 are every production writer of the value \"session\". resolveReasoningEffortFields (agent.ts:1531) produces it only when sessionOverride is passed, which shell.ts:4659/5262 do from reasoningSessionOverride."
   },
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-003",
   "severity": "minor",
   "reviewer": "review-testing-practices",
   "file": "src/commands/agent.ts",
   "line": null,
   "quote": "    // No tools \u2014 force a text wrap-up.\n    budget: { maxOutputTokens, runReservation: maxOutputTokens },\n    ...buildRequestOptions(deps, turnReasoningEffort(deps)),",
   "problem": "The diff routes three request builders through `turnReasoningEffort`: the main round at agent.ts:4309, the no-progress wrap-up at 5928 (finishWithBudgetSummary) and the subagent submit_result final round at 6028. agent-model-effort.test.ts reads only `requests[0]` of a one-reply turn, so it covers only the main round. Nothing pins 5928 or 6028.",
   "impact": "A revert of either site to `deps.reasoningEffort` (the pre-diff text) would put the model default back on the wrap-up or final round, and the suite would stay green (not run; mutants M13-M14). The plan says every host gets the precedence, so these rounds count.",
   "suggested_fix": "In agent-model-effort.test.ts, drive one turn into the no-progress wrap-up (the existing repeat-guard helpers in agent.test-helpers can script repeated tool calls) and one subagent run into the forced submit_result round. Assert `options.reasoning` on the last request equals the model default.",
   "evidence": "keryx ctx rg -n \"buildRequestOptions\\(deps, turnReasoningEffort\" src/commands/agent.ts gives 4309, 5928, 6028. agent-model-effort.test.ts `reasoningOf` uses `scriptedProvider([okReply])` and returns `requests[0]?.options?.reasoning`.",
   "confidence": "high",
   "location_class": "in-diff",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-004",
   "severity": "minor",
   "reviewer": "review-testing-practices",
   "file": "src/harness/provider/make-provider.ts",
   "line": null,
   "quote": "        profile = loadModelCapabilityProfile(name, modelId, {\n          baseUrl: resolvedBaseUrl,\n          ...(opts.configDir === undefined ? {} : { dir: opts.configDir }),\n        });",
   "problem": "The only test of the make-provider resolver is the makeProvider DeepSeek case in model-capability-curated.test.ts. DeepSeek's rows are not host-keyed, and that test uses an empty store. So neither forwarded option is pinned. Dropping `baseUrl: resolvedBaseUrl` leaves every MiniMax row (keyed on `host: \"api.minimax.io\"`, provider `*`) unreachable through makeProvider. Dropping `dir` makes an operator-stored wire or levels invisible. The curated tests reach the MiniMax rows only by passing baseUrl to loadModelCapabilityProfile directly.",
   "impact": "These are the two inputs that make the AC4 MiniMax row and the AC3 'operator profile' path work end to end. Each could regress to 'nothing sent' with the suite green (not run; M8, M9).",
   "suggested_fix": "Add two makeProvider cases next to the DeepSeek one. First, a custom provider at `https://api.minimax.io/v1` with model `MiniMax-M4`, asking `xhigh`, asserting `body.reasoning_effort === \"xhigh\"`. Second, a configDir holding an operator `reasoning.levels`/`reasoning.wire` for an otherwise unknown compat model, asserting the effort is sent.",
   "evidence": "keryx ctx rg -n \"reasoning_effort|reasoningProfile\" src --glob '*.test.ts': through makeProvider, only model-capability-curated.test.ts:752-756 (deepseek, `configDir: EMPTY_DIR`). The MiniMax rows in model-capability-curated.ts EFFORT_ROW_SPECS have `host: \"api.minimax.io\"`.",
   "confidence": "high",
   "location_class": "in-diff",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-005",
   "severity": "minor",
   "reviewer": "review-testing-practices",
   "file": "src/harness/provider/compat/openai-compat-provider.ts",
   "line": null,
   "quote": "  if (last === undefined || [...keys, last].some((key) => key === \"__proto__\" || key === \"constructor\" || key === \"prototype\")) return;",
   "problem": "No test covers the prototype-key guard in writeReasoningEffort. The wire path is operator-writable: the profile sanitizer accepts any non-empty string for a field wire's path (src/harness/routing/model-capability.ts:181 `if (value.kind === \"field\") return isNonEmptyString(value.path);`). openai-compat-effort.test.ts tests only `reasoning_effort` and `reasoning.effort`.",
   "impact": "This guard is the only thing between a stored `{kind:\"field\", path:\"__proto__.x\"}` and a write through `target[\"__proto__\"]` (isPlainObject(Object.prototype) is true at line 245). A refactor that drops it leaves the suite green (not run; M4). This is a coverage gap on a security gate; the code itself is correct today.",
   "suggested_fix": "Add a 'nothing is sent' case in openai-compat-effort.test.ts: `profileOf({ ...TOP_LEVEL, \"reasoning.wire\": { kind: \"field\", path: \"__proto__.polluted\" } })`. Assert that the body equals the no-effort body and that `({} as Record<string, unknown>).polluted` is undefined. Add one `constructor.x` variant.",
   "evidence": "Head lines 239-249 of openai-compat-provider.ts. The fixture paths used in openai-compat-effort.test.ts are only \"reasoning_effort\" and \"reasoning.effort\" (lines 61, 73, 154).",
   "confidence": "high",
   "location_class": "in-diff",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-006",
   "severity": "minor",
   "reviewer": "review-testing-practices",
   "file": "src/harness/routing/reasoning-effort-turn.test.ts",
   "line": null,
   "quote": "  test(\"a global effort handed to the resolver is not a model default: loading without it leaves the default unknown\", () => {",
   "problem": "The test name and its comment ('a profile built WITH it must not be mistaken for the model's own') claim a globalEffort scenario, but the fixture never passes `globalEffort`. It builds the same no-default profile as `noDefault`. The producer shows why that matters: resolveModelCapability puts globalEffort into `reasoning.defaultEffort` with `source: \"operator\"` (src/harness/routing/model-capability-resolve.ts:196). That is the same tag a real per-model operator default carries, and resolveTurnReasoningEffort treats any non-unknown source as the model's own. What actually protects the precedence is that agentCapability (agent.ts:2699) never passes globalEffort. No test pins that.",
   "impact": "The test reads as coverage of the globalEffort trap but only re-checks the no-default path. If someone threads globalEffort into the loop's profile load, every env/global level would be treated as a model default (so it outranks env). The suite would stay green.",
   "suggested_fix": "Rename the test to what it does, or make it pin the real guard: load the loop's profile through `agentCapability`/`resolveSessionCapability` with a ShellConfig global effort present, and assert `reasoning.defaultEffort.source === \"unknown\"`. Optionally also assert that `resolveModelCapability({ ..., globalEffort: \"low\" }).reasoning.defaultEffort.source` is \"operator\", which documents why the caller must not pass it.",
   "evidence": "Test body at head lines 80-85: `const unknown = resolveModelCapability({ providerId: \"acme\", modelId: \"m-global\" });`. Producer: model-capability-resolve.ts:195-196 `if (path === \"reasoning.defaultEffort\" && input.globalEffort !== undefined) { found.push({ value: input.globalEffort as CapabilityValues[K], source: \"operator\" }); }`.",
   "confidence": "high",
   "location_class": "in-diff",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-007",
   "severity": "minor",
   "reviewer": "review-testing-practices",
   "file": "src/acp/server.ts",
   "line": null,
   "quote": "          const own = override === undefined ? modelOwnDefaultEffort(modelRef) : undefined;",
   "problem": "The diff adds a three-way source to ACP's `/reasoning` with no argument ('set for this session' / \"this model's own default\" / saved-or-env), and no test runs ACP `/reasoning` without an argument. The only ACP test (shell-providers.test.ts:1423-1424) sets a level on `test/test-model`, which rides only the `unknown-api` branch of reasoningEffortSupport. It also has no own default, so `reasoningSetLines(..., { saved: false })` is never shown to suppress the 'saved as the global default' line (reasoning-effort-support.ts:132 `if (options.saved && own !== undefined) {`).",
   "impact": "AC7 says the no-argument `/reasoning` names the model-default tier in every host. The readline shell covers this (shell-agent-repl.test.ts 'a model's own default is the model tier'); ACP does not. If the `own` branch or the `saved` gate regressed, ACP would report the wrong tier, or falsely say an ACP level was saved globally, and the suite would stay green (not run; M19, M20).",
   "suggested_fix": "In shell-providers.test.ts, write an operator `reasoning.defaultEffort` for the session's model into the harness config dir. Call `reasoning` with empty args and assert \"this model's own default\". Then call `reasoning high` and assert the reply does not contain 'saved as the global default'.",
   "evidence": "keryx ctx rg -n 'name: \"reasoning\"|this model.s own default|set for this session' src/acp: the only test call is shell-providers.test.ts:1423 with `args: \"high\"`.",
   "confidence": "high",
   "location_class": "in-diff",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-008",
   "severity": "info",
   "reviewer": "review-testing-practices",
   "file": "src/harness/provider/compat/openai-compat-provider.ts",
   "line": null,
   "quote": "  if (resolve === undefined || requested === undefined || requested === \"off\" || !isReasoningEffortLevel(requested)) return;",
   "problem": "Two notes on this guard line for whoever runs the mutants. First, `requested === \"off\"` here and `level === \"off\"` at line 238 are redundant, because effectiveReasoningEffort returns \"off\" for \"off\" (model-capability-resolve.ts:249). Deleting either one alone is an equivalent mutant, so a green result for M2/M3 is not a gap. Second, `!isReasoningEffortLevel(requested)` has no test that sends a value outside the vocabulary.",
   "impact": "No runtime effect. This is listed so M1-M3 results are read correctly.",
   "suggested_fix": "Optional: add a 'nothing is sent' case with `options: { reasoning: \"ultra\" as never }`.",
   "evidence": "model-capability-resolve.ts:249 `if (requested === \"off\") return \"off\";`.",
   "confidence": "medium",
   "location_class": "in-diff",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-009",
   "severity": "info",
   "reviewer": "review-testing-practices",
   "file": null,
   "line": null,
   "quote": null,
   "problem": "None of the 12 test files this diff adds or changes is in the round's verify-run command: openai-compat-effort, reasoning-effort-turn, reasoning-effort-support, model-capability-curated, model-capability-resolve, src/lib/reasoning-effort, agent-model-effort, agent-context-window, shell-agent-repl, tui-shell, shell-providers, session-capability. A control file the diff does not touch (openai-compat-reasoning.test.ts) is in it. The tests-to-run list looks like related tests minus the changed tests themselves.",
   "impact": "The round's 6296/0 does not show that the new or changed assertions pass at head d56460dea. That rests only on the author's T9 journal line (AC1 63/0 ... AC6 12/0), which predates the merge of #1662 into this branch (5911c3499).",
   "suggested_fix": "Run `bun test` on those 12 files at head through `keryx review verify-run`, and add them to the round's tests-to-run.",
   "evidence": "keryx ctx rg -F '<name>' research-evidence/verify-tests-to-run-1.txt gives Matches: 0 for each of the 12 and Matches: 1 for openai-compat-reasoning.test.",
   "confidence": "high",
   "location_class": "pr-process",
   "publication": "question",
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  }
 ]
}
```

## Token spend

token spend: unknown (9 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
