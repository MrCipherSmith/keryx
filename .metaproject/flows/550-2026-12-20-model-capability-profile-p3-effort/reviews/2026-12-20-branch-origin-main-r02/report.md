**Changes requested — 0 Blocker, 2 Major, 16 Minor, 13 Info, 0 questions.** The round-1 fixes close every upheld round-1 major; what remains is one confirmed residual of the same family (the Hub settings panel / host choice rule compares against the stored level, not the level in force), a stale acceptance-criteria gate, uncached profile loads on new read paths, two implementations of one precedence rule, and test gaps the mutation passes expose.
Reviewed `e30f44a23302c42d017411cbab3d3a94d7aa332f` against `d56460dea10a8226b72a05b931209111cd77d562` (delta round 2 over round 1 `2026-12-20-branch-origin-main`, base `792e97a96`) · 47 files · CI not run (branch not pushed).
Evidence level: ran — `keryx review verify-run` tests-to-run at head (512 files incl. every changed test: 8788 pass, 13 skip, 0 fail); verifier execution on review-regression-w1:RR-003 (confirmed); mutation passes on both slices (slice-01: 24 mutants, 16 killed, 8 survived; slice-02: 22 mutants, 15 killed, 7 survived); premise judge on 18 findings ≥ minor (18 upheld, 0 held).

Not verified: 1 (review-logic-w1:F-001, an acceptance-criteria text finding: the verifier ran only on review-regression-w1:RR-003; the premise judge read the AC6/AC7 lines and the AC6 exec target and upheld it).

Prior findings (40 from round 1): every major and minor closed at this head except review-logic-w2:F-006 (partial: cli-reference still says a saved level survives a restart → review-logic-w1:F-003 / review-degradation-w1:F-001 this round) and the RR-002 / review-degradation-w1:F-003 class (partial → review-regression-w1:RR-003). Info left open: review-architecture-w1:F-006, review-highload-w1:F-003.

### Major
- **review-logic-w1:F-001** `.metaproject/flows/550-2026-12-20-model-capability-profile-p3-effort/acceptance-criteria.md` (review-logic): The T11 fix deleted `reasoningEffortSupport` (the owner-upheld redesign: the provider answers through `ProviderPort.reasoningEffortSent`), but AC6 and AC7 still name it.
- **review-regression-w1:RR-003** `src/session/host.ts` (review-regression): This round's RR-001 fix makes a native turn send the model's own reasoning.defaultEffort unless the host's reasoningChosen flag is set (src/session/host.ts choosesReasoning/reasoningChosen; NativeSessionRuntime.reasoningEffort and the reasoningEffortSource gate in src/session/native-runtime.ts).

### Minor
- **review-architecture-w1:F-001** `src/harness/provider/compat/reasoning-effort-wire.ts` (review-architecture): This is the remainder of prior review-architecture-w1:F-004 (one 'is it sent' rule).
- **review-architecture-w1:F-002** `src/harness/provider/types.ts` (review-architecture): The fix adds an optional capability to ProviderPort, a port that is decorated in many places.
- **review-architecture-w2:F-001** `src/session/native-runtime.ts` (review-architecture): NativeSessionRuntime.reasoningEffort describes a native turn with the readline-shell tier vocabulary (session > model > env > global > default).
- **review-architecture-w2:F-002** `src/tui/settings-state.ts` (review-architecture): Round obligation 7 (one rule, one implementation).
- **review-degradation-w1:F-001** `src/tui/settings-model.ts` (review-degradation): Two places still promise that a level saved by /reasoning lasts after a restart, which is no longer true once the model has its own default.
- **review-highload-w1:F-001** `src/session/native-runtime.ts` (review-highload): Pattern: Part 0 / B5 (synchronous I/O fanned out per row).
- **review-logic-w1:F-002** `src/harness/provider/compat/reasoning-effort-wire.ts` (review-logic): The `overridden` answer only fires when the profile has a usable wire.
- **review-logic-w1:F-003** `docs/docs/cli-reference.md` (review-logic): The rewritten paragraph now puts the model's own default above the persisted level, but keeps the old claim that `/reasoning` 'persists to the shell config, so it survives a restart'.
- **review-logic-w2:F-001** `src/session/host.ts` (review-logic): choosesReasoning (host.ts:675-676) recognises the `reasoning` command by configCommandNames.get(operation.operationId), which is set only once, at host.ts:1182, keyed by the original operationId.
- **review-performance-w1:F-001** `src/acp/server.ts` (review-performance): configOptionsFor now computes the model option's _meta through shownReasoning -> reasoningReport -> ownDefault() -> loadModelCapabilityProfile, a synchronous uncached read+parse of model-profiles.json with seed overlay and account aliases.
- **review-performance-w2:F-001** `src/session/native-services-production.ts` (review-performance): Since e30f44a23, options.sessionState is the runtime wrapper `{ ...state, reasoning: this.reasoningEffort(state.config) }` (native-runtime.ts:279).
- **review-testing-practices-w1:F-001** `src/harness/provider/reasoning-effort-sent.test.ts` (review-testing-practices): Two of the new 'report == body' regression tests prove the 'nothing is sent' half of the claim with only a falsy body assertion: 'Ollama with a stored wire sends nothing, and says so' (`expect(bodies[0]?.reasoning_effort).toBeUndefined();`) and 'the caller's baseUrl reaches the profile load' (`expect(elsewhere.bodies[0]?.reasoning_effort).toBeUndefined();`). The shared `send` helper swallows every error: `} catch {
    // A native adapter may reject the compat-shaped reply; the body is already kept.
  }`. Neither test asserts that a body was captured. If the provider never reaches fetch (an egress refusal, a missing-key `provider_error`, a throw before the request is built), `bodies` stays empty, `bodies[0]?.reasoning_effort` is `undefined`, and both assertions pass. This is the 'asserts only falsy state with no positive artifact' shape. The sibling cases avoid it: the cache tests assert a two-element array (`toEqual(["high", undefined])`), and the native block compares array lengths with the report.
- **review-testing-practices-w1:F-002** `src/acp/server.ts` (review-testing-practices): `shownReasoning`, new in this round and feeding ACP `/reasoning`, `/status` and the model option's `_meta`, maps the shell's resolution back to its tier.
- **review-testing-practices-w2:F-001** `src/session/host.ts` (review-testing-practices): The restore side of the RR-001 fix is unpinned.
- **review-testing-practices-w2:F-002** `src/session/host.ts` (review-testing-practices): Only the first disjunct of `choosesReasoning` (host.ts:675-676) is driven by a test: the flow-550 host test's metered `reasoning low` goes through applyConfig with configCommandNames 'reasoning'.
- **review-testing-practices-w2:F-003** `src/session/host.test.ts` (review-testing-practices): The test 'a native session's explicit `none` turns effort off over the model's default' proves its claim only with a falsy assertion.

### Info
- **review-architecture-w1:F-003** `src/acp/server.ts` (review-architecture): Counterpart note.
- **review-architecture-w1:F-004** `src/harness/provider/types.ts` (review-architecture): Placement note.
- **review-architecture-w2:F-003** `src/session/commands/handlers.ts` (review-architecture): The host sends every valid `reasoning` command to applyConfig before it builds a command context.
- **review-architecture-w2:F-004** `src/session/commands/settings-inspection.ts` (review-architecture): This is a counterpart note, and the code is not in the diff.
- **review-degradation-w1:F-002** `src/review/request-budget.ts` (review-degradation): ProviderPort.reasoningEffortSent is optional and is implemented as a class method, so it disappears through every ProviderPort decorator: object spread does not copy prototype methods, and the hand-written wrappers forward only describe and stream.
- **review-degradation-w1:F-003** `src/session/host.ts` (review-degradation): Hub/native sessions saved before this change carry no reasoningChosen, and host.ts reads a missing value as false: `reasoningChosen = saved.reasoningChosen === true;`.
- **review-degradation-w2:F-001** `src/session/native-runtime.ts` (review-degradation): The Hub settings inspection names the wrong tier for a native session whose starting config level is not `none` and was not chosen by the reasoning command, on a model with no default of its own.
- **review-logic-w1:F-004** `src/session/native-runtime.ts` (review-logic): Native `reasoning.show` and the settings inspection read the model default of the baseline candidate.
- **review-logic-w1:F-005** `None` (review-logic): AC9 (`bun run check:static && bun scripts/verify-native-coverage.ts --check`) has no execution evidence at head e30f44a23.
- **review-logic-w2:F-002** `src/session/commands/handlers.ts` (review-logic): The `reasoning` branch of executeSessionCommand (handlers.ts:85-97), and the chooseReasoning callback this round adds to it and supplies at host.ts:735, are reached by no host path.
- **review-logic-w2:F-003** `src/session/native-runtime.ts` (review-logic): The native candidate publishes its permitted levels (local Hub machine: reasoningEfforts ['none','low','medium','high'], hub-machine/production.ts:76).
- **review-performance-w2:F-002** `src/tui/settings-state.ts` (review-performance): readReasoning builds a fresh report and runs a synchronous uncached store load on every settings snapshot.
- **review-security-code-w2:F-001** `src/session/host.ts` (review-security-code): applyConfig asks for the metered-change confirmation only when the requested reasoning level differs from record.config.reasoningEffort.

<details><summary>How this review was run</summary>

Delta round 2, 8 reviewers on Opus 5.5 over two slices (slice-01 harness/provider/ACP/commands, 33 files; slice-02 session/TUI, 13 files): wave 1 all 8 on slice-01, wave 2 seven on slice-02, plus a re-dispatch of review-regression on slice-02 because its wave-1 pass could not read blast-radius-brief.txt (generated late by the orchestrator). Early verifier on the first new major (RR-003, execution, confirmed). review-premise (Wave D) over 18 findings ≥ minor: 18 upheld. Stage counts: pre-filter dropped 2 generated coverage files; verifier refuted 0; premise downgraded 0, held 0; retained 31. Not covered: 135 in-scope files outside the slices (blast-radius cap kept 40 of 566 candidates; apps/hub-web is outside the code graph) — needs the operator's coverage waiver or chunks.
</details>

```json keryx:findings
{
 "findings": [
  {
   "id": "review-architecture-w1:F-001",
   "reviewer": "review-architecture",
   "severity": "minor",
   "file": "src/harness/provider/compat/reasoning-effort-wire.ts",
   "line": null,
   "quote": "  if (wire.ok && requestParams !== undefined && Object.hasOwn(requestParams, wire.path[0]!)) {",
   "problem": "This is the remainder of prior review-architecture-w1:F-004 (one 'is it sent' rule). The rule now treats a provider's reasoning.requestParams as the effort only when a profile wire is known and its head key is in requestParams. With no wire (no curated row and no probe), the function returns not-sent/no-wire before it looks at requestParams. The engine still merges requestParams into every payload (openai-compat-provider.ts, `if (!isWritableCompatPayloadKey(key)) continue; payload[key] = value;`). A custom provider that sets its effort the documented way, in llm-providers.json `reasoning.requestParams` (README and cli-reference: 'Other reasoning shapes are still configured per-provider in llm-providers.json'), and has no profile wire therefore sends that effort on every request. Meanwhile the rule tells /reasoning that nothing is sent. The same holds when the wire is refused (reserved-path).",
   "impact": "Trigger: a custom compat provider whose llm-providers.json entry has `reasoning: { requestParams: { reasoning_effort: \"high\" } }`, a model with no curated or probed wire, then `/reasoning low` in readline, the TUI or ACP. Outcome: the reply says '<p>/<m>: no effort is sent — keryx knows no effort field for this model on its API', while every request body carries `reasoning_effort: \"high\"`. That is the reverse of what is on the wire. AC7 removed the old 'configured per-provider in llm-providers.json … no effect' note, and nothing else tells the user.",
   "suggested_fix": "Check requestParams before the wire gate. When the wire is unknown or refused, still report 'overridden' if requestParams sets a key the engine knows to be an effort field: the curated wire paths' heads, `reasoning_effort` and `reasoning`. Alternatively, return `{ kind: \"overridden\", key }` for any requestParams key that matches a wire head across CURATED_CAPABILITY_ROWS. Add a reasoning-effort-wire.test.ts case with `fixture({})` and `{ reasoning_effort: \"max\" }`, and an openai-compat-effort.test.ts case asserting the report and the body agree.",
   "evidence": "Read at e30f44a23: reasoning-effort-wire.ts:55-60. Line 56 is the override check, gated on `wire.ok`. Line 60 is the not-sent return, `if (!wire.ok || profile === undefined) return { kind: \"skip\", support: { kind: \"not-sent\", reason: wire.ok ? \"no-wire\" : wire.reason } };`. openai-compat-provider.ts stream: writeReasoningEffort, then the requestParams merge for every writable key. OpenAiCompatEngine.reasoningEffortSent returns `compatReasoningEffortOnWire(...).support`, so the host line is that answer. The tests cover the override only with a wire present: reasoning-effort-wire.test.ts 'a requestParams key at the wire's head overrides the level' uses fixture(FIELD) and a nested wire, and openai-compat-effort.test.ts 'requestParams override' uses TOP_LEVEL. Built-in presets do not reach this case: `keryx ctx rg requestParams src/commands/providers.ts` gives only MiniMax `{ reasoning_split: true }`, which is not an effort key.",
   "confidence": "high",
   "dedupe_key": "compat-requestparams-effort-unreported-without-wire",
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-002",
   "reviewer": "review-architecture",
   "severity": "minor",
   "file": "src/harness/provider/types.ts",
   "line": null,
   "quote": "  reasoningEffortSent?(modelId: string, requested: ReasoningEffortLevel): ReasoningEffortSupport;",
   "problem": "The fix adds an optional capability to ProviderPort, a port that is decorated in many places. Every decorator builds a fresh `{ describe, stream }` object and none forwards `reasoningEffortSent`. Behind any decorator the capability therefore disappears without a signal, and the hosts read 'absent' as 'this provider cannot say' (reasoning-report.ts supportLine returns undefined). There is no shared forwarding helper, and no test pins that a decorator keeps the method. On one /reasoning host path a decorator sits between the host and the provider: in readline agent mode under the autonomous review profile, shell.ts wraps the session provider in observeReviewProvider and guardReviewRequests (`meter ? guardReviewRequests(observeReviewProvider(providerPort, …), budgetFile) : providerPort`).",
   "impact": "Trigger: readline `keryx shell --no-tui` with KERYX_REVIEW_SYSTEM set to the autonomous profile (meter on), then `/reasoning high`. Outcome: no 'gets …' line is printed for any model, compat or native, so AC7 does not hold on that host configuration. More generally, the next decorator put on a session provider (the TUI routed turn already uses createMeteredRoutingProvider per turn) drops the report without a compile or test failure.",
   "suggested_fix": "Have the wrappers forward the method: `...(port.reasoningEffortSent ? { reasoningEffortSent: (m, l) => port.reasoningEffortSent!(m, l) } : {})`, or add one `forwardProviderExtras(inner, wrapper)` helper next to ProviderPort and use it in each decorator. At minimum do this in observeReviewProvider and guardReviewRequests, which a /reasoning host reaches. Add a test that wraps a provider with each decorator and asserts the method survives.",
   "evidence": "Implementers that forward: OpenAiCompatEngine, OllamaProvider (to its engine), AnthropicProvider, OpenAiProvider, GeminiProvider, OpenAiCodexProvider. Decorators that drop it, from `keryx ctx rg -n --all \"implements ProviderPort|: ProviderPort = \\{|\\): ProviderPort \\{\" src --glob '!*.test.ts'`: shell-events.ts:161 observeReviewProvider (returns `{ describe, stream }`), review/request-budget.ts:69 guardReviewRequests (same), harness/routing/routing-provider.ts:130 createRoutingExecutionProvider and :163 createMeteredRoutingProvider, commands/trigger-dispatch.ts:324 guardUsage, harness/probe/native-turn.ts:33 boundedProbeProvider, session/native-runtime.ts:404 observedProvider, review-agents-runtime keryx-general-worker.ts:151 and native-adapter.ts:161. /reasoning consumers, from `keryx ctx rg reasoningCommandModelOf|reasoningCommandReport`: shell.ts:3422 and 3599 (deps.provider = agentProvider = measuredReviewProvider(port, …), shell.ts:5095-5097), acp/server.ts:2672 and 3612 (binding.provider = make(...) raw, commands/acp.ts:469, so ACP is not affected), tui-shell.ts:9547 (slice-02, not read).",
   "confidence": "medium",
   "class_scope": {
    "sites": [
     "src/commands/shell-events.ts:161",
     "src/review/request-budget.ts:69",
     "src/harness/routing/routing-provider.ts:130",
     "src/harness/routing/routing-provider.ts:163",
     "src/commands/trigger-dispatch.ts:324",
     "src/harness/probe/native-turn.ts:33",
     "src/session/native-runtime.ts:404",
     "src/commands/review-agents-runtime/keryx-general-worker.ts:151",
     "src/commands/review-agents-runtime/native-adapter.ts:161"
    ],
    "enumeration_method": "`keryx ctx rg -n --all \"implements ProviderPort|: ProviderPort = \\{|ProviderPort => \\(\\{|\\): ProviderPort \\{\" src --glob '!*.test.ts' --glob '!*test-helpers*'`. I kept every hit that wraps an inner ProviderPort (the classes are the implementers, and makeProvider and acp/fixture-provider are factories or test stand-ins), then read each one's return object: none spreads or forwards reasoningEffortSent. Only the first two are on a /reasoning host path read in this slice."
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
   "reviewer": "review-architecture",
   "severity": "info",
   "file": "src/acp/server.ts",
   "line": null,
   "quote": "      ...(options.shellConfigDir !== undefined ? { modelProfileDir: options.shellConfigDir } : {}),",
   "problem": "Counterpart note. The two halves of one /reasoning answer read model-profiles.json through two seams that are plumbed independently. The support line (and the wire) come from the provider's reasoningProfile, which reads makeProvider's `opts.configDir`. The hosts build the provider through realMakeProvider (shell.ts:1468-1472), which passes no configDir, and ACP's commands/acp.ts:469 does the same. The model-default tier and the loop's precedence read `deps.modelProfileDir`: runtime.cacheDir in the shell (shell.ts:4673, 5279), options.shellConfigDir in ACP (this line, 2672, 3612). In production both seams are unset, so both read the default store and agree. Any host given a config dir (a test seam today, an embedded or hermetic run tomorrow) makes /reasoning combine an operator wire or levels from one store with a model default from another.",
   "impact": "No production defect today: `keryx ctx rg shellConfigDir:` finds no non-test setter, and runtime.cacheDir is a runtime seam. The new ACP test uses a recordingProvider and the shell tests pass the dir to makeProvider by hand, so neither would catch a split.",
   "suggested_fix": "Derive both from one value: give the provider factory the same config dir the deps get (pass `configDir` through realMakeProvider and the ACP `make`), or record the dir on the provider and let reasoningCommandModelOf take it from there.",
   "evidence": "make-provider.ts:223-231 (`modelProfilesStoreStamp(opts.configDir)`, `dir: opts.configDir`); shell.ts:1468-1472 (makeProvider called with fetch, baseUrl and oauth credentials only); shell.ts:4673/5279 (`modelProfileDir: runtime.cacheDir`); server.ts:3905 (this line) and reasoning-report.ts reasoningCommandModelOf (`dir: deps.modelProfileDir`).",
   "confidence": "medium",
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w1:F-004",
   "reviewer": "review-architecture",
   "severity": "info",
   "file": "src/harness/provider/types.ts",
   "line": null,
   "quote": "import type { ReasoningEffortSupport } from \"../routing/reasoning-effort-support\";",
   "problem": "Placement note. After the fix, harness/routing/reasoning-effort-support.ts holds only the return type of a ProviderPort method plus `sentReasoningEffort`. Every caller of that function is under src/harness/provider: the anthropic, openai, gemini and compat wire files. The provider port's own contract file now imports its vocabulary from routing. That is the opposite of AC1, which moved the level vocabulary down to the src/lib leaf so both layers import it from below. Routing already imports provider/types, so this adds a type-only edge in the other direction between the two packages, not a runtime cycle.",
   "impact": "No defect. The next editor of the port has to look in routing for part of its contract.",
   "suggested_fix": "Move ReasoningEffortSupport, ReasoningEffortSent, ReasoningEffortNotSentReason and sentReasoningEffort next to ReasoningEffortLevel in src/lib/reasoning-effort.ts, or into src/harness/provider. Re-export them from routing only if something there needs them.",
   "evidence": "reasoning-effort-support.ts at head exports only the types and sentReasoningEffort. `keryx ctx rg reasoning-effort-support src --glob '!*.test.ts'` gives importers in provider/types.ts, anthropic-provider.ts, openai-provider.ts, gemini-provider.ts, openai-compat-provider.ts, compat/reasoning-effort-wire.ts, ollama-provider.ts, openai-codex-provider.ts and commands/reasoning-report.ts (type). `keryx ctx rg \"\\.\\./provider/\" src/harness/routing` shows routing already imports provider/types.",
   "confidence": "high",
   "reported_by": [
    "review-architecture"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-architecture-w2:F-001",
   "severity": "minor",
   "title": "The native host reports its config's starting level as the shell's `global` (saved) tier",
   "file": "src/session/native-runtime.ts",
   "line": 309,
   "quote": "      return describeReasoningEffortSource({ env: {}, globalEffort: level === \"off\" ? undefined : level, modelDefault });",
   "problem": "NativeSessionRuntime.reasoningEffort describes a native turn with the readline-shell tier vocabulary (session > model > env > global > default). It passes the SessionConfig's own level as `globalEffort`. In that vocabulary `global` means the level saved in ShellConfig, and settings-model.ts:115-116 renders it as scope `saved` (`case \"global\": return { scope: \"saved\" };`). A native turn never reads ShellConfig; the branch's own test says so (host.test.ts:487 \"A saved global `low`: the native turn does not read it\"). A level the session config holds without a choice is therefore labelled with a tier that does not exist on this host.",
   "impact": "Trigger: a native session whose config holds a non-`none` level that `reasoningChosen` does not cover, and whose model has no default of its own. Two such sessions are a session saved before this change (host.ts:158 reads the missing flag as false) and a session created with a non-`none` config. Outcome: the Hub settings inspection returns `observed.reasoning = { effort: \"low\", source: \"global\" }`, and the row reads `low` with scope `saved`. That attributes the level to the operator's saved shell config, which the native turn ignores. The effort itself matches what is sent; only the attribution is wrong.",
   "suggested_fix": "Give the native host its own tier for the config's starting level instead of borrowing `global`. One option is a `\"config\"` source (or a `start` detail) that settings-model maps to scope `session` with a detail such as 'the session's starting level'. Another is to return `default` when the level is the config's initial value. Keep `global` for ShellConfig only.",
   "evidence": "native-runtime.ts:304-309; settings-model.ts:103-117 (reasoningScope); native-services-production.ts:133 forwards `state.reasoning` to loadSettingsSnapshot, and settings-state.ts:50 returns it as given; settings-inspection.ts:56 publishes `source` to the Hub.",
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
   "id": "review-architecture-w2:F-002",
   "severity": "minor",
   "title": "The turn's effort precedence is decided by one function and re-derived for every view by another, with the model default read through a host-wording module",
   "file": "src/tui/settings-state.ts",
   "line": 52,
   "quote": "  // The same tiers a turn's request goes by (`resolveTurnReasoningEffort`): the model's own default sits right after the session.",
   "problem": "Round obligation 7 (one rule, one implementation). The request decides with `resolveTurnReasoningEffort` (harness/routing/reasoning-effort-turn.ts:24) over `agentCapability(deps).profile`, which is stamp-cached through resolveSessionCapability. Every view re-derives the same decision with `describeReasoningEffortSource` (commands/agent.ts:1494) over a profile loaded separately by `reasoningCommandReport(...).ownDefault()`. This branch adds two more re-derivations of that kind: settings-state.ts:53-56 and native-runtime.ts:303-309. In the native one the host remaps its inputs onto the shell's tiers by hand (`env: {}`, the config level as `globalEffort`, which is what produces F-001). Only a comment asserts that the views equal the request. The layering is also off: src/session/native-runtime.ts:308 and src/tui/settings-state.ts:53 import commands/reasoning-report.ts, whose header says \"The wording is the hosts'\", only to read a domain fact (the model's own default). The fix for review-architecture-w1:F-005 moved that wording out of routing, and the session runtime now depends on it again.",
   "impact": "A change to the precedence now has to be made in two functions and four or more call sites. Examples are a new tier, or P4 giving native adapters their own default. No test ties the two functions together; host.test.ts compares the shown and sent values for the native host only. The session runtime is coupled to a CLI wording module for a value it needs in order to describe its own turns.",
   "suggested_fix": "Put one pure function in harness/routing next to resolveTurnReasoningEffort: `describeTurnReasoningEffort({ sessionLevel, hostLevel, hostTier, profile }) -> { effort, tier }`. Have resolveTurnReasoningEffort return its `.effort`. Add `modelOwnDefaultEffort(profile)` (or a load helper) beside it. The loop, the native runtime and settings-state then call these routing functions. reasoning-report.ts keeps only the wording and imports the default from routing. Add one table test that runs both the request path and the view path over the same inputs.",
   "evidence": "reasoning-effort-turn.ts:24-30; agent.ts:1494-1520 and 1543-1548; settings-state.ts:49-58; native-runtime.ts:303-309 (import at native-runtime.ts:11 `import { reasoningCommandReport } from \"../commands/reasoning-report\";`); reasoning-report.ts:1-8 header; session-capability.ts:46-73 (the loop's stamped loader) against reasoning-report.ts:79-90 (the direct load).",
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
   "id": "review-architecture-w2:F-003",
   "severity": "info",
   "title": "The `chooseReasoning` writer in executeSessionCommand sits on a path the host never reaches",
   "file": "src/session/commands/handlers.ts",
   "line": 93,
   "quote": "        commit: () => { context.record.config = config.value; context.record.version++; context.chooseReasoning?.(); } });",
   "problem": "The host sends every valid `reasoning` command to applyConfig before it builds a command context. The guard at host.ts:1179-1180 checks the same availability, catalogue digest, config version and argument schema that executeSessionCommand checks, and it returns at host.ts:1189. The only callers of executeSessionCommand are host.ts:503 and host.ts:1220, both after that branch. So the 'chosen' flag has two writers, and in production only host.ts:678 is ever reached. The added hook is optional (`chooseReasoning?(): void`), so any future builder of a context that omits it would apply a level without marking it chosen, and nothing would say so.",
   "impact": "There is no runtime defect today. The next editor sees two places that decide 'this counts as choosing' and has to work out which one runs.",
   "suggested_fix": "Either drop the `reasoning` branch from executeSessionCommand, since the host owns config commands, or make `chooseReasoning` required and route both through one host function that sets the config and the flag together.",
   "evidence": "`keryx ctx rg --all \"executeSessionCommand\\(|chooseReasoning|bindReasoningChoice\" src --glob '!*.test.ts'`: callers at host.ts:503 and :1220 only; host.ts:1179-1189 handles `reasoning` first.",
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
   "id": "review-architecture-w2:F-004",
   "severity": "info",
   "title": "The settings inspection's `effective.reasoningEffort` no longer is the effective effort",
   "file": "src/session/commands/settings-inspection.ts",
   "line": 117,
   "quote": "        reasoningEffort: context.config.reasoningEffort, routing: { enabled: context.config.routing.enabled,",
   "problem": "This is a counterpart note, and the code is not in the diff. The `settings` inspection result carries `effective.reasoningEffort` (the config level) and `observed.reasoning` (the level a turn sends, new in this slice through native-runtime.ts:279) side by side. With an unchosen config `none` and a model default `high`, one payload says `effective.reasoningEffort: \"none\"` and `observed.reasoning.effort: \"high\"`. Before P3 the two were always equal.",
   "impact": "Today no consumer in src/ or apps/ reads `effective.reasoningEffort` (`keryx ctx rg \"effective\\??\\.reasoningEffort\" src apps` returns nothing). The Hub panel reads `record.config.reasoningEffort`, which is the known RR-003 area. A future client that trusts the field name would show the wrong level.",
   "suggested_fix": "Rename the field to `configReasoningEffort`, or document it as the config's level and point readers at `observed.reasoning` for what is sent.",
   "evidence": "settings-inspection.ts:114-122; native-runtime.ts:279; host.test.ts 'the Hub settings inspection shows the level a native turn sends' asserts only `observed.reasoning`.",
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
   "id": "review-degradation-w1:F-001",
   "reviewer": "review-degradation",
   "severity": "minor",
   "problem": "Two places still promise that a level saved by /reasoning lasts after a restart, which is no longer true once the model has its own default. (1) The settings row: for a session choice with no env variable, reasoningScope returns scope 'saved' with the detail 'set this session and saved'. readReasoning marks only the env case (envWinsOnRestart), not the model case: afterRestart = describeReasoningEffortSource({ globalEffort, modelDefault }) can resolve to source 'model', yet the row still says 'saved'. (2) cli-reference.md still ends the precedence paragraph with 'Setting it also persists to the shell config, so it survives a restart.' On base both statements were true. After this change, a model default outranks the saved global level, so after a restart the model's default is sent, not the saved one. The /reasoning reply itself is correct here: it prints 'saved as the global default; after a restart this model's own default (X) applies'. So the three surfaces now disagree. This is the remaining sub-claim of round-1 review-degradation-w1:F-003 (\"The row's detail 'set this session and saved' ... implies the level lasts after a restart\") and of review-logic-w2:F-006 (cli-reference 'survives a restart').",
   "impact": "Trigger: the model has an operator default (`keryx routing profile set <p>/<m> --effort-default high`) and the user runs `/reasoning low` in the TUI or readline shell, then opens /settings. Outcome: the row reads 'low [saved] set this session and saved'. After a restart every request asks for high, which the row and the CLI reference said would not happen. No wrong request is sent; the operator is told the wrong lifetime for their choice.",
   "suggested_fix": "In readReasoning, mark the model case the way the env case is marked. When resolved.source is 'session' and afterRestart.source is 'model', return a flag (for example modelWinsOnRestart). Then let reasoningScope answer { scope: 'session', detail: \"set this session; this model's own default wins again after a restart\" }. In cli-reference.md, change the last sentence to: 'Setting it also persists to the shell config, so it survives a restart unless the model has its own default effort, which outranks it.'",
   "evidence": "consumer-trace, read only. src/tui/settings-state.ts readReasoning: `return resolved.source === \"session\" && afterRestart.source === \"env\" ? { ...resolved, envWinsOnRestart: true } : resolved;`, with no model branch. src/tui/settings-model.ts:105-108: a session source without envWinsOnRestart gives `{ scope: \"saved\", detail: \"set this session and saved\" }`. src/commands/reasoning-report.ts setLines prints the restart line for the same state. docs/docs/cli-reference.md:1458-1459 'so it survives a restart'. Refute: I looked for another place that adds a model-after-restart flag (keryx ctx rg for envWinsOnRestart and WinsOnRestart over src/tui) and found only the env flag. settings-model.test.ts adds a test for source 'model' only, not for session over model. Base: before this change no model tier existed, so the saved level did win after a restart.",
   "confidence": "high",
   "file": "src/tui/settings-model.ts",
   "line": null,
   "quote": "        : { scope: \"saved\", detail: \"set this session and saved\" };",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "class_scope": {
    "sites": [
     "src/tui/settings-model.ts:108 (row detail and scope)",
     "src/tui/settings-state.ts readReasoning (only env marked)",
     "docs/docs/cli-reference.md:1458-1459 ('survives a restart')",
     "src/commands/reasoning-report.ts setLines (correct: names the model default after restart)"
    ],
    "enumeration_method": "keryx ctx rg 'survives a restart|persists to the shell config' over docs/docs/cli-reference.md, README.md, src/commands/shell.ts and src/tui/tui-shell.ts (2 doc lines, 2 code comments that describe the global save only), plus every reader of envWinsOnRestart in src/tui."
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
   "reviewer": "review-degradation",
   "severity": "info",
   "problem": "ProviderPort.reasoningEffortSent is optional and is implemented as a class method, so it disappears through every ProviderPort decorator: object spread does not copy prototype methods, and the hand-written wrappers forward only describe and stream. One decorator reaches a /reasoning host: the autonomous review-system coordinator in the readline shell, where agentProvider = guardReviewRequests(observeReviewProvider(port, ...)). There, /reasoning prints no support line at all. Round 1 printed a profile-based line on this path. The other decorators (createMeteredRoutingProvider, native-runtime observedProvider, the review-agents counted/monitored providers) never reach /reasoning today. The next one that does will drop the line silently and type-check.",
   "impact": "No wrong line is printed: the reporter shows nothing when the provider cannot say. Even so, AC7's 'reports what the current model gets' quietly turns into 'reports nothing' behind any decorator, and nothing in the types or tests catches it.",
   "suggested_fix": "Forward the method in the decorators that wrap a session provider (guardReviewRequests, observeReviewProvider, createMeteredRoutingProvider): `...(port.reasoningEffortSent ? { reasoningEffortSent: (m, l) => port.reasoningEffortSent!(m, l) } : {})`. Alternatively, add one test that builds the shell's review-meter agentProvider and asserts the method survives.",
   "evidence": "Read src/review/request-budget.ts:69-74 (guardReviewRequests returns { describe, stream }). Read src/commands/shell.ts:5095-5097 (measuredReviewProvider wraps when the review meter is on). Read src/harness/routing/routing-provider.ts:163-166 and src/session/native-runtime.ts:404-405 (`...executionProvider` spread of a class instance). Found the consumer through keryx ctx rg 'reasoningEffortSent' (only reasoning-report.ts reads it).",
   "confidence": "high",
   "file": "src/review/request-budget.ts",
   "line": null,
   "quote": "export function guardReviewRequests(port: ProviderPort, file?: string): ProviderPort {",
   "degradation_class": "debt",
   "evidence_kind": "consumer-trace",
   "publication": "finding",
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w1:F-003",
   "reviewer": "review-degradation",
   "severity": "info",
   "problem": "Hub/native sessions saved before this change carry no reasoningChosen, and host.ts reads a missing value as false: `reasoningChosen = saved.reasoningChosen === true;`. A level an operator set with the session's reasoning command before the upgrade is therefore treated as the session's starting level after the upgrade. A model's own default (reasoning.defaultEffort) then outranks it. On base, the session level was always sent.",
   "impact": "If true: minor. A resumed pre-upgrade Hub session whose model has an operator default sends that default instead of the level the operator chose. reasoning.show and the settings inspection report it consistently, so the change is visible, not silent.",
   "suggested_fix": "Check: on a session file written by the base build, after `reasoning low` and `keryx routing profile set <p>/<m> --effort-default high`, resume under head and read the next request's options.reasoning. If owner decision \"only explicit\" should not reach back to old sessions, treat an absent reasoningChosen with a config level other than 'none' as chosen.",
   "evidence": "Read src/session/host.ts:154-157 (the load path) and the native-runtime.ts turn (`...(reasoningChosen() ? { reasoningEffortSource: \"session\" as const } : {})`). Not run.",
   "confidence": "medium",
   "file": "src/session/host.ts",
   "line": null,
   "quote": "    reasoningChosen = saved.reasoningChosen === true;",
   "degradation_class": "default-change",
   "publication": "question",
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-degradation-w2:F-001",
   "severity": "info",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "base-diff",
   "file": "src/session/native-runtime.ts",
   "line": 309,
   "quote": "      return describeReasoningEffortSource({ env: {}, globalEffort: level === \"off\" ? undefined : level, modelDefault });",
   "problem": "The Hub settings inspection names the wrong tier for a native session whose starting config level is not `none` and was not chosen by the reasoning command, on a model with no default of its own. The unchosen config level is passed as `globalEffort`, so `observed.reasoning` reports `source: \"global\"` for a level that lives in the session config and was never saved to the machine's ShellConfig. On base, native-services-production passed the same level as the session override (`reasoningOverride:state.config.reasoningEffort` -> describeReasoningEffortSource sessionOverride) and reported `source: \"session\"`. The effort value itself is right, and it is what the turn sends.",
   "impact": "A label only. Reach is narrow: Hub creation starts a session at `none` whenever the baseline candidate lists it (src/hub/remote-v2/sessions.ts:44 `reasoningEffort: baseline.reasoningEfforts.includes(\"none\") ? \"none\" : baseline.reasoningEfforts[0] ?? \"none\"`). Both the native default availability (native-runtime.ts:344) and the hub-machine production availability list `none`. So only an availability without `none` reaches it. For the common `none` start, head is better than base: base showed the machine's ShellConfig saved level, which the native turn never reads.",
   "suggested_fix": "Give the unchosen config level a tier that does not claim the machine's saved config. For example, report it as `session` with a flag that the model default would outrank it, or as a distinct 'session start' source. Alternatively, accept the label and note it in the reasoningEffort doc comment.",
   "evidence": "base-diff. Base, native-services-production.ts snapshot (slice-02 hunk @@130): `reasoningOverride:state.config.reasoningEffort}` with no `reasoning`, so settings-state readReasoning gave sessionOverride -> 'session'. Head: native-runtime.ts:279 wraps sessionState with `reasoning: this.reasoningEffort(state.config)`, and :309 maps an unchosen level to globalEffort. settings-state.ts readReasoning returns `live.reasoning` as given. Refute: read sessions.ts:44 (start level is `none` whenever offered), native-runtime.ts:344 and hub-machine/production.ts:76 (both offer `none`). That reach is why this is info and not minor.",
   "confidence": "high",
   "publication": "note",
   "reviewer": "review-degradation",
   "reported_by": [
    "review-degradation"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-highload-w1:F-001",
   "severity": "minor",
   "title": "Hub providers list now runs a full profile-store load per row through the new sessionState wrapper",
   "problem": "Pattern: Part 0 / B5 (synchronous I/O fanned out per row). The fix wraps the native services' sessionState so that every call also resolves the reasoning effort: `this.reasoningEffort(state.config)` builds `this.routing(config)` (createSessionRouting over a structuredClone of availability). Unless the session chose its level, it also runs `reasoningCommandReport(...).ownDefault()`, a synchronous uncached `loadModelCapabilityProfile` (reads and parses model-profiles.json, overlays the seed, adds account aliases). An existing caller reads only `baselineCandidateId` from it, once per row: `const selected=(id:string)=>options.sessionState().config.baselineCandidateId===id;` (native-services-production.ts:175), called inside both `.map`s of `integrations.providers.list` (line 176).",
   "impact": "Failure mode: a Hub `providers` list for a native session with B configured bindings plus U unavailable rows now does B+U routing builds and B+U synchronous full-store loads on the session host's event loop. Before e30f44a23 it did none. ADR-0001 puts the store at about 394 KB. The cost grows with the number of bindings and the store size, and buys nothing, because the `reasoning` field it computes is thrown away. No crash or wrong output: degradation only, hence minor.",
   "suggested_fix": "Read the state once per list: in `providers.list`, take `const baseline = options.sessionState().config.baselineCandidateId` before the maps and compare against it. Or keep sessionState cheap: pass the raw `context.sessionState` to the services and compute `reasoning` only in `settings.snapshot` (the one consumer that reads it, native-services-production.ts:133).",
   "evidence": "git blame: native-runtime.ts:279 and 303-310 come from e30f44a23 (this round); native-services-production.ts:175-176 come from 5e6e33e7f (2026-10-28) and are unchanged. `keryx ctx rg -n --all \"sessionState\\(\\)\" src/session --glob '!*.test.ts'` lists 3 non-declaration callers of the wrapped sessionState in native-services-production.ts: :121 (bus setup), :133 (settings snapshot, the one consumer of `reasoning`) and :175 (selected, per row). native-runtime.ts:308 `reasoningCommandReport({ providerId: binding.actualProviderId, modelId: binding.actualModelId }).ownDefault()` keeps no cache across calls (reasoning-report.ts: the `loaded` flag is per report object).",
   "confidence": "high",
   "file": "src/session/native-runtime.ts",
   "line": 279,
   "quote": "const sessionState = () => { const state = context.sessionState(); return { ...state, reasoning: this.reasoningEffort(state.config) }; };",
   "locator": {
    "state": "derived",
    "method": "exact",
    "reported_line": null
   },
   "pattern": "Part 0 / Resource B5: per-row synchronous store load",
   "failure_mode": "B+U synchronous profile-store parses and routing builds per Hub `providers` list call, where there were none before",
   "note": "Outside slice-01 (native-runtime.ts is not in it); reached while checking the counterpart effort precedence in the native host.",
   "reviewer": "review-highload",
   "reported_by": [
    "review-highload"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-001",
   "reviewer": "review-logic",
   "severity": "major",
   "file": ".metaproject/flows/550-2026-12-20-model-capability-profile-p3-effort/acceptance-criteria.md",
   "line": 21,
   "quote": "- AC6: `reasoningEffortSupport(profile, requested)` reports the level sent and the clamp when it differs, or that nothing is sent and why (no levels, no wire this API can send). [verify: exec `bun test src/harness/routing/reasoning-effort-support.test.ts`]",
   "problem": "The T11 fix deleted `reasoningEffortSupport` (the owner-upheld redesign: the provider answers through `ProviderPort.reasoningEffortSent`), but AC6 and AC7 still name it. AC6's exec target, src/harness/routing/reasoning-effort-support.test.ts, now holds three tests of `sentReasoningEffort` only (lines 8-19): nothing in it checks a clamp decision, a 'no levels' or 'no wire' reason, or what any model gets. The behaviour AC6 describes is tested in reasoning-effort-wire.test.ts and reasoning-effort-sent.test.ts, which the AC does not reference.",
   "impact": "Flow completion confirms each AC by its verify command (`keryx flow ac confirm`). AC6's command passes no matter whether the reasons and clamps are right: deleting `no-levels` or breaking the compat clamp would leave `bun test src/harness/routing/reasoning-effort-support.test.ts` green. AC6 would be confirmed against a function that does not exist. AC7 ('using `reasoningEffortSupport`') cannot be judged as literally written either.",
   "suggested_fix": "Run `keryx flow ac update` for AC6 and AC7 (the file is checksum-protected after freeze). Name the seam that exists, e.g. 'every provider's `reasoningEffortSent(modelId, level)` reports the level sent and the clamp when it differs, or that nothing is sent and why (off, no levels, no wire, reserved path, or a requestParams override), equal to the request body it builds'. Point AC6's exec at `bun test src/harness/provider/compat/reasoning-effort-wire.test.ts src/harness/provider/reasoning-effort-sent.test.ts src/harness/provider/compat/openai-compat-effort.test.ts`. In AC7, replace 'using `reasoningEffortSupport`' with 'from the session provider's `reasoningEffortSent`'.",
   "evidence": "`keryx ctx rg -n \"reasoningEffortSupport\\b|reasoningSupportLine|reasoningSetLines|modelOwnDefaultEffort|reasoningModelOf|unknown-api\" src docs <flow>/acceptance-criteria.md --hidden`: the only hits are acceptance-criteria.md:21 (AC6) and :22 (AC7); no src or docs file defines or uses the name. reasoning-effort-support.test.ts at head imports only `sentReasoningEffort` (line 6). The deletion is in slice-01 (`-export function reasoningEffortSupport(...)`).",
   "confidence": "high",
   "location_class": "pr-process",
   "class_scope": {
    "sites": [
     ".metaproject/flows/550-2026-12-20-model-capability-profile-p3-effort/acceptance-criteria.md:21",
     ".metaproject/flows/550-2026-12-20-model-capability-profile-p3-effort/acceptance-criteria.md:22",
     "src/harness/routing/reasoning-effort-support.test.ts:6"
    ],
    "enumeration_method": "keryx ctx rg over src, docs and the flow's acceptance-criteria.md for every symbol T11 removed from reasoning-effort-support.ts (reasoningEffortSupport, describeReasoningEffortSupport, reasoningSupportLine, reasoningSetLines, modelOwnDefaultEffort, reasoningModelOf, the 'unknown-api' reason): 2 hits, both AC lines; the AC6 exec target was read in full."
   },
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-002",
   "reviewer": "review-logic",
   "severity": "minor",
   "file": "src/harness/provider/compat/reasoning-effort-wire.ts",
   "line": 56,
   "quote": "  if (wire.ok && requestParams !== undefined && Object.hasOwn(requestParams, wire.path[0]!)) {",
   "problem": "The `overridden` answer only fires when the profile has a usable wire. A custom provider whose llm-providers.json `reasoning.requestParams` sets an effort field (e.g. `{ \"reasoning_effort\": \"high\" }`) for a model with no curated, probed or operator wire gets `not-sent / no-wire` from `compatReasoningEffortOnWire`. Meanwhile the requestParams merge (openai-compat-provider.ts:848-852) writes `reasoning_effort: \"high\"` into every request.",
   "impact": "Trigger: a custom gateway with `requestParams: { reasoning_effort: \"high\" }` and no stored wire, then `/reasoning low`. The reply says '<p>/<m>: no effort is sent — keryx knows no effort field for this model on its API' while every request carries `reasoning_effort: \"high\"`. It is the requestParams blind spot architecture F-004 named, still open for the no-wire case. Rated minor: keryx cannot know that an arbitrary requestParams key is an effort field without a wire, and the docs do not recommend this config.",
   "suggested_fix": "When no wire is known, check requestParams for the effort keys keryx's own wires use (`reasoning_effort`, `reasoning`) and answer `overridden` for those too. Alternatively, have `formatReasoningEffortSupport` add 'the provider's requestParams may set its own reasoning field' whenever requestParams is non-empty. Add a reasoning-effort-wire.test.ts case: no wire, `{ reasoning_effort: \"max\" }`, `low`.",
   "evidence": "reasoning-effort-wire.ts:55-60: the override check is gated on `wire.ok`, then `if (!wire.ok || profile === undefined) return { kind: \"skip\", support: { kind: \"not-sent\", reason: ... \"no-wire\" ... } }`. openai-compat-provider.ts:848-852 merges requestParams unconditionally. The existing test 'an unrelated key changes nothing' (reasoning-effort-wire.test.ts) covers only the wire-present case.",
   "confidence": "high",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-003",
   "reviewer": "review-logic",
   "severity": "minor",
   "file": "docs/docs/cli-reference.md",
   "line": 1458,
   "quote": "  config, then `off` (no reasoning requested — the default). Setting it also persists to the shell config, so",
   "problem": "The rewritten paragraph now puts the model's own default above the persisted level, but keeps the old claim that `/reasoning` 'persists to the shell config, so it survives a restart'. On a model with its own default, the saved level does not apply after a restart. The command itself says so ('saved as the global default; after a restart this model's own default (x) applies', reasoning-report.ts).",
   "impact": "The docs promise that a `/reasoning` level carries over a restart, which is false for every model with an operator or probed default. This is the 'survives a restart' sentence round-1 F-006 named. The README half of that finding is fixed; this sentence is left.",
   "suggested_fix": "Change it to: 'Setting it also persists to the shell config, so after a restart it applies again unless the model has its own default effort (which then wins, as `/reasoning` says when you set it).'",
   "evidence": "cli-reference.md:1454-1459 at head; reasoning-report.ts setLines: `saved as the global default; after a restart this model's own default (${modelDefault}) applies`; reasoning-effort-turn.ts:26-29 (the model default outranks a non-session source).",
   "confidence": "high",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-004",
   "reviewer": "review-logic",
   "severity": "info",
   "file": "src/session/native-runtime.ts",
   "line": 303,
   "quote": "    reasoningEffort(config: Control[\"SessionConfig\"], candidateId: string = config.baselineCandidateId) {",
   "problem": "Native `reasoning.show` and the settings inspection read the model default of the baseline candidate. `run` sends the default of `snapshot.effectiveCandidateId` (native-runtime.ts:364-367). With session routing on and a classifier that picks another candidate, the shown level can differ from the sent one when the two models' defaults differ.",
   "impact": "Only with routing enabled and per-model operator defaults; the routed candidate is not known before the turn. It is recorded so the 'reasoning.show agrees with what the turn sends' claim carries this limit.",
   "suggested_fix": "None needed now; optionally show '(baseline model; a routed turn uses its model's default)' when routing is enabled.",
   "evidence": "native-runtime.ts:303-310 vs 364-367 and 421-423.",
   "confidence": "medium",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w1:F-005",
   "reviewer": "review-logic",
   "severity": "info",
   "file": null,
   "line": null,
   "quote": null,
   "problem": "AC9 (`bun run check:static && bun scripts/verify-native-coverage.ts --check`) has no execution evidence at head e30f44a23. The round's research-evidence holds only verify-tests-to-run-1.txt, and journal.md at head records the T11 and T12 completions without their check:static or native-coverage results. This round changed native command sources (src/session/commands/reasoning.ts, handlers.ts) and regenerated output/hub-remote-sessions/native-command-coverage.json, which was omitted from review.",
   "impact": "AC9 cannot be confirmed from the package. I did not run it (read-only, exec budget 0).",
   "suggested_fix": "Run `keryx review verify-run` with AC9's command at e30f44a23 and file the output under research-evidence before confirming AC9.",
   "evidence": "ls research-evidence: ingest-screened.json, verify-tests-to-run-1.txt; journal.md lines 73-75 (task-done records only).",
   "confidence": "high",
   "location_class": "pr-process",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-001",
   "reviewer": "review-logic",
   "severity": "minor",
   "file": "src/session/host.ts",
   "line": null,
   "quote": "        const replacement = checked(\"QueueItem\", { ...item, queueItemId: randomUUID(), version: 1, operationId: operation.operationId, state: \"queued\",",
   "problem": "choosesReasoning (host.ts:675-676) recognises the `reasoning` command by configCommandNames.get(operation.operationId), which is set only once, at host.ts:1182, keyed by the original operationId. A reauthorize-queue replacement of a suspended config item runs under a new operationId (host.ts:1090) with the queued ConfigChange copied (host.ts:1095), but configCommandNames is not carried over. When admitQueued applies it (host.ts:1252), the command name is gone, and a reasoning command whose level equals record.config.reasoningEffort is not counted as a choice.",
   "impact": "Trigger: an untouched native session (config none, reasoningChosen false) on a model with operator default high. While busy, the user queues a model switch and then `reasoning none`. The switch applies and suspends the reasoning item, and the user reauthorizes it. Outcome: it applies as a no-change, so reasoningChosen stays false and every later turn sends high (reasoning.show says high). The explicit off is silently dropped. The replacement also emits a config-receipt rather than a command-outcome (pre-existing). Same family as known RR-003, different mechanism. RR-003's fix (compare with the effective level) closes the none-vs-default case but not a reauthorized level that equals the model default.",
   "suggested_fix": "In the reauthorize-queue branch, carry the name over: `const name = configCommandNames.get(item.operationId); if (name !== undefined) configCommandNames.set(operation.operationId, name);`. Add a host.test case: queue `reasoning none` behind a model switch, reauthorize it, and expect the next request to carry no reasoning.",
   "evidence": "Read at head e30f44a23: host.ts:675-678 (choosesReasoning, commit sets reasoningChosen), host.ts:698 (queued items with a stale expectedConfigVersion are suspended), host.ts:1088-1096 (replacement under operation.operationId; queuedConfigurations copied; no configCommandNames write), host.ts:1182 (the only configCommandNames.set, found with `keryx ctx rg --all -n configCommandNames src/session/host.ts`: 1 writer at 1182, plus the restore at 161), host.ts:1252 (admitQueued -> applyConfig with the replacement id), host.ts:702-703 (no command name -> config-receipt). Not executed (read-only lane).",
   "confidence": "medium",
   "location_class": "in-diff",
   "reported_by": [
    "review-logic"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-logic-w2:F-002",
   "reviewer": "review-logic",
   "severity": "info",
   "file": "src/session/commands/handlers.ts",
   "line": null,
   "quote": "        commit: () => { context.record.config = config.value; context.record.version++; context.chooseReasoning?.(); } });",
   "problem": "The `reasoning` branch of executeSessionCommand (handlers.ts:85-97), and the chooseReasoning callback this round adds to it and supplies at host.ts:735, are reached by no host path. host.ts:1179 takes every `reasoning` command that passes availability, catalogue digest, config version and argument validation into applyConfig. A request that fails those checks falls to executeSessionCommand at host.ts:1220, which rejects it on the same checks (handlers.ts:72-77) before line 85. The other caller (host.ts:503) handles only admitted workspace-class commands.",
   "impact": "No behavioural effect. The callback suggests a second place where the choice is recorded, but nothing reaches it.",
   "suggested_fix": "Remove the callback, or comment that the branch serves only a caller without the host's config transaction (none exists).",
   "evidence": "Negative enumeration: `keryx ctx rg --all -n \"executeSessionCommand\\(|chooseReasoning\" src --glob '!*.test.ts'` gives two callers, host.ts:503 and host.ts:1220. 503 is the admitted-workspace path (reasoning is not workspace-class). 1220 is reached only after the 1179 guard fails, and that guard's conditions are the same rejections handlers.ts:72-77 apply first.",
   "confidence": "high",
   "location_class": "in-diff",
   "class_scope": {
    "sites": [],
    "enumeration_method": "Callers of executeSessionCommand in src (non-test): host.ts:503 (admitted workspace commands only) and host.ts:1220 (after the host.ts:1179 reasoning/config guard fails, and that guard's conditions are rejected first at handlers.ts:72-77). Neither reaches handlers.ts:85 for a reasoning command."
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
   "reviewer": "review-logic",
   "severity": "info",
   "file": "src/session/native-runtime.ts",
   "line": null,
   "quote": "      const modelDefault = binding === undefined ? undefined : reasoningCommandReport({ providerId: binding.actualProviderId, modelId: binding.actualModelId }).ownDefault();",
   "problem": "The native candidate publishes its permitted levels (local Hub machine: reasoningEfforts ['none','low','medium','high'], hub-machine/production.ts:76). routing.validate (session/routing.ts:13) and the classifier (native-classifier.ts:91, :275) refuse a config level outside them, and a changed level on a metered candidate needs a human confirmation (host.ts:664-666). The model's own reasoning.defaultEffort (an operator `--effort-default xhigh`, or a measured value) goes through none of these. The native turn sends it (resolveTurnReasoningEffort), and since this round reasoning.show reports it (the effortSchema enum accepts xhigh and max).",
   "impact": "If reasoningEfforts is a policy bound and not just a UI vocabulary, a Hub session runs at a level its published capability excludes, without the confirmation a manual change of that size requires. Owner decision 1 intends the model default to apply, so this is a scope question, not a proven defect.",
   "suggested_fix": "Owner question: either clamp or ignore a model default outside the effective candidate's reasoningEfforts, in NativeSessionRuntime.reasoningEffort and in the native deps alike, or record that reasoningEfforts constrains only explicit choices.",
   "evidence": "`keryx ctx rg --all -n reasoningEfforts src --glob '!*.test.ts'`: the producers (hub-machine/production.ts:76, native-runtime.ts:337/344, hub/remote-v2/sessions.ts:44) and the checks (session/routing.ts:13, native-routing.ts:84, native-classifier.ts:91/275, hub/remote-v2/config.ts:22) all apply to config levels. None applies to the model default read at native-runtime.ts:308 or in agent.ts turnReasoningEffort.",
   "confidence": "medium",
   "publication": "question",
   "location_class": "in-diff",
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
   "reviewer": "review-performance",
   "file": "src/acp/server.ts",
   "line": null,
   "quote": "? [{ ...option, _meta: { keryx: { reasoningEffort: shownReasoning(sessionId, model).effort } } }]",
   "problem": "configOptionsFor now computes the model option's _meta through shownReasoning -> reasoningReport -> ownDefault() -> loadModelCapabilityProfile, a synchronous uncached read+parse of model-profiles.json with seed overlay and account aliases. Before the fix it was the in-memory reasoningFor(). The provider-change listener calls configOptionsFor once per session in registry.ids(), so each provider change costs S full-store loads on the ACP event loop. The sessions usually share one store and a few (provider, model) keys, and the loop already holds the same profile in resolveSessionCapability's stamp-keyed cache.",
   "impact": "Off any per-round or per-keystroke path: a cost of S sessions x a ~394 KB store load per provider change (also once per session/new and session/load) on a path that previously did no I/O. Correct output, unnecessary blocking work.",
   "suggested_fix": "Take the model default from the loop's cache: resolveSessionCapability(model.binding, { providerId, modelId, dir: options.shellConfigDir }).profile?.reasoning.defaultEffort (one stat when the store is unchanged, and view and turn then share one cache). Or memoise ownDefault per (providerId, modelId, dir, modelProfilesStoreStamp(dir)) across the fan-out.",
   "evidence": "Read at head e30f44a23: server.ts:2513-2519 configOptionsFor; server.ts ~2496-2500 `for (const sessionId of registry.ids()) { const configOptions = await configOptionsFor(sessionId, method);`; server.ts:2670-2690 reasoningReport/shownReasoning (`modelDefault: sessionOverride === undefined ? report.ownDefault() : undefined,` at :2685); reasoning-report.ts reasoningCommandReport loads via loadModelCapabilityProfile with no cache across reports; model-capability-resolve.ts:288-301 and model-profile.ts:719-722 show the full-store load. Base side (slice-01): `_meta: { keryx: { reasoningEffort: reasoningFor(sessionId, model) ?? \"off\" } }`. Cost is a reasoned count, not measured.",
   "confidence": "high",
   "location_class": "in-diff",
   "reported_by": [
    "review-performance"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-performance-w2:F-001",
   "reviewer": "review-performance",
   "severity": "minor",
   "file": "src/session/native-services-production.ts",
   "line": null,
   "quote": "status:()=>{const state=options.sessionState().status;",
   "problem": "Since e30f44a23, options.sessionState is the runtime wrapper `{ ...state, reasoning: this.reasoningEffort(state.config) }` (native-runtime.ts:279). The bus status callback reads only `.status`, yet joinBus calls it on every heartbeat (src/bus/client.ts:514 in writeCurrentPresence, run by heartbeatTick on setInterval at :618, DEFAULT_HEARTBEAT_MS = 5000 at :57). While the session has not chosen a level (the default), each call builds this.routing(config) (two structuredClones) and runs an uncached synchronous loadModelCapabilityProfile → loadModelProfiles (read and parse model-profiles.json, seed overlay, account aliases), and the result is discarded. Same root as known review-highload-w1:F-001, which lists :121 only as 'bus setup' and missed the timer.",
   "impact": "For every bus-enabled native session that has not chosen a level: a full-store read and parse (about 394 KB per ADR-0001) blocks the host's event loop 12 times a minute for the session's lifetime, with no consumer for the value. It scales with store size and with the number of sessions per serve process. Degradation only, no wrong output. The per-tick cost is my estimate, not a measurement.",
   "suggested_fix": "Compute `reasoning` only where it is read. Pass context.sessionState unchanged to the services and add a separate port, `reasoning: () => this.reasoningEffort(context.sessionState().config)`, called only by settings.snapshot (native-services-production.ts:133). This also fixes review-highload-w1:F-001's per-row list, which a 'read once per list' fix alone would not.",
   "evidence": "consumer-trace: native-runtime.ts:279 (wrapper), :303-310 (reasoningEffort: routing() then reasoningCommandReport(...).ownDefault()), reasoning-report.ts (the `loaded` flag is per report object, so there is no cross-call cache), model-capability-resolve.ts:288-293 and model-profile.ts:719-722 (full store load per call), bus/client.ts:57, 514, 603-618 (status() per heartbeat). `keryx ctx rg -n --all \"sessionState\\(\\)\" src/session` lists the wrapper's callers: :121 bus status (per heartbeat), :133 settings snapshot (the one consumer of `reasoning`), :175 selected (per providers-list row, known F-001). The bus is opt-in via locallyApprovedBus (native-runtime-production.ts:76-80). Not executed.",
   "confidence": "high",
   "dedupe_key": "native-sessionstate-wrapper-eager-reasoning",
   "degradation_class": "performance",
   "class_scope": {
    "sites": [
     "src/session/native-runtime.ts:279 (wrapper: the cause)",
     "src/session/native-services-production.ts:121 (bus status, per 5 s heartbeat: this finding)",
     "src/session/native-services-production.ts:175 (selected, per providers-list row: known review-highload-w1:F-001)",
     "src/session/native-services-production.ts:133 (settings snapshot: the only reader of `reasoning`, correct)"
    ],
    "enumeration_method": "keryx ctx rg -n --all \"sessionState\\(\\)\" src/session src/lib/hub-machine: 3 call sites of the wrapped port in native-services-production.ts plus the declaration; each followed to its trigger (bus/client.ts heartbeat for :121)."
   },
   "reported_by": [
    "review-performance"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-performance-w2:F-002",
   "reviewer": "review-performance",
   "severity": "info",
   "file": "src/tui/settings-state.ts",
   "line": null,
   "quote": "  const modelDefault = reasoningCommandReport(live.reasoningModel).ownDefault();",
   "problem": "readReasoning builds a fresh report and runs a synchronous uncached store load on every settings snapshot. The TUI modal snapshots on open and after every button press (tui-shell.ts:9592-9634). A reasoning press loads twice: once in runReasoningCommand's report.setLines(wanted, { saved: true }) and again in the row rebuild's new report. Round 1's F-001 removed this double-load shape from the typed commands.",
   "impact": "One extra store load per open or press, two on a reasoning press. Per user action only, off any hot path; noted so the 'one load per command' contract in reasoning-report.ts is known not to hold across a modal command and its rebuild.",
   "suggested_fix": "Optional: hand the command's report (or its ownDefault value) to the following loadSettingsRows, or accept the cost.",
   "evidence": "settings-state.ts:49-58 (readReasoning), tui-shell.ts:9547 and 9571 (runReasoningCommand report and setLines), tui-shell.ts:9592-9634 (loadSettingsRows on open and as the modal's `load` after each run), reasoning-report.ts (per-report `loaded` flag).",
   "confidence": "high",
   "degradation_class": "performance",
   "reported_by": [
    "review-performance"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-regression-w1:RR-003",
   "reviewer": "review-regression",
   "severity": "major",
   "file": "src/session/host.ts",
   "line": null,
   "quote": "        || (!configCommandNames.has(operation.operationId) && config.reasoningEffort !== record.config.reasoningEffort);",
   "problem": "This round's RR-001 fix makes a native turn send the model's own reasoning.defaultEffort unless the host's reasoningChosen flag is set (src/session/host.ts choosesReasoning/reasoningChosen; NativeSessionRuntime.reasoningEffort and the reasoningEffortSource gate in src/session/native-runtime.ts). A direct config change counts as a choice only when its level differs from record.config.reasoningEffort. The Hub web settings panel (apps/hub-web/src/features/remote/settings.tsx) does two things with that config value: it starts its Reasoning selector from record.config.reasoningEffort, and it PUTs the whole config with that draft level. That value is the session's starting level (src/hub/remote-v2/sessions.ts:44, usually 'none'), and the turn no longer sends it once the model has a default. Separately, settings-inspection.ts:117 publishes the same config value under effective.reasoningEffort.",
   "impact": "Trigger: an operator stored `keryx routing profile set <provider>/<model> --effort-default high` on the machine, and a Hub session has not run its reasoning command. Outcome: the Hub panel's Reasoning selector shows 'none' while every turn sends 'high'. If the user saves with 'none' selected, choosesReasoning is false (the level equals record.config) and reasoningChosen stays false, so turns keep sending 'high'. The panel cannot turn effort off without first saving a different level. On base, the panel's value was the level sent. This is the RR-002 shape (a view naming a level the turn does not send) at a site the round-1 enumeration (src only) did not cover.",
   "suggested_fix": "Start the panel's reasoning draft from the effective level that T12 already exposes (reasoning.show, or settings observed.reasoning). In applyConfig, count a direct config change as a choice when its level differs from the effective level (options.runtime.reasoningEffort(record.config).effort, mapped off->none), not from record.config.reasoningEffort. Add a host.test case: model default 'high', a direct config change carrying level 'none' (unchanged in config), and the next request sends no reasoning.",
   "evidence": "Read at head e30f44a23: src/session/host.ts:673-678 (choosesReasoning: the 'reasoning' command name, or no command name and a level != record.config.reasoningEffort; commit sets reasoningChosen only then). src/session/native-runtime.ts:302-310 (reasoningEffort: not chosen -> modelDefault outranks the config level) and :421-423 (turn: source 'session' only when reasoningChosen()). apps/hub-web/src/features/remote/settings.tsx:19 (draft initialised with reasoningEffort: record.config.reasoningEffort), :20 (save PUTs /config with draft.reasoningEffort), :38 (Select value={draft.reasoningEffort}). src/hub/remote-v2/sessions.ts:44 (initial level 'none' or the candidate's first level, never a user choice). src/session/commands/settings-inspection.ts:117 (effective.reasoningEffort: context.config.reasoningEffort). The host.test.ts cases added this round cover the reasoning command and the settings inspection, never a direct config change with an unchanged level. Not executed (read-only lane).",
   "confidence": "medium",
   "degradation_class": "behaviour-delta",
   "class_scope": {
    "sites": [
     "src/session/host.ts:675 (choosesReasoning compares with record.config, not the effective level)",
     "apps/hub-web/src/features/remote/settings.tsx:19 (draft starts from record.config.reasoningEffort)",
     "apps/hub-web/src/features/remote/settings.tsx:38 (Reasoning selector shows the config level)",
     "src/session/commands/settings-inspection.ts:117 (effective.reasoningEffort publishes the config level)",
     "apps/hub-web/src/features/remote/session-workspace.tsx:184 (model switch carries the level and correctly never chooses; listed as checked)",
     "src/session/commands/reasoning.ts:30 (reasoning.show: fixed this round, reads the runtime)",
     "src/session/native-services-production.ts:133 (settings observed.reasoning: fixed this round)"
    ],
    "enumeration_method": "`keryx ctx rg -n \"config\\.reasoningEffort|reasoningEffort\\b\" apps/hub-web/src src/remote-control src/hub` plus `keryx ctx rg -n \"reasoningEffort(Source)?\\s*[:=]\" src` (non-test): every reader and writer of SessionConfig.reasoningEffort in the Hub path. Readers that show it: the hub-web Settings panel, settings-inspection effective block, reasoning.show and settings observed (both fixed). Writers that reach host.applyConfig without a command name: the hub-web Settings save and the session-workspace model switch. Only the Settings panel can carry a user's reasoning choice."
   },
   "reported_by": [
    "review-regression"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-security-code-w2:F-001",
   "reviewer": "review-security-code",
   "severity": "info",
   "file": "src/session/host.ts",
   "line": null,
   "quote": "|| (request.reasoningEffort !== record.config.reasoningEffort && routing.availability().candidates.some((candidate) => config.routing.candidateIds.includes(candidate.candidateId) && candidate.costClass === \"metered\")))) {",
   "problem": "applyConfig asks for the metered-change confirmation only when the requested reasoning level differs from record.config.reasoningEffort. Since this round, a native turn sends the model's own reasoning.defaultEffort while reasoningChosen is false, so the config level is not the level in effect. A `reasoning L` command on a session whose unchosen config level L is above the model default D applies with no confirmation, because L equals the config level. It sets reasoningChosen (host.ts:675-678) and raises the sent level from D to L on metered candidates.",
   "impact": "The cost-consent prompt is skipped for an effective effort increase. There is no attacker: the actor is the authorized controller asking for that level. The only precondition the code shows is a pre-upgrade session whose saved level reads as unchosen (known review-degradation-w1:F-003), and the same controller confirmed that level before the upgrade. Not shown: whether a session can start with a non-none level, unchosen. If it can, this is a minor consent gap.",
   "suggested_fix": "Gate the confirmation on the effective level. Compare request.reasoningEffort with options.runtime.reasoningEffort(record.config).effort (mapping none/off), and require the confirmation when the change raises the effective level on a metered candidate.",
   "evidence": "Read at e30f44a23: host.ts:664-666 (confirmation gate compares with record.config.reasoningEffort), host.ts:675-678 (choosesReasoning: the reasoning command always chooses), host.ts:1179-1185 (the remote reasoning command is routed into applyConfig), native-runtime.ts:303-309 (unchosen: the model default outranks the config level) and :423 (session source only when chosen), host.ts:157-158 (a missing saved flag reads as false). host.test.ts 'explicit `none`' documents that a same-level reasoning command applies without confirmation and still chooses.",
   "confidence": "medium",
   "location_class": "in-diff",
   "reported_by": [
    "review-security-code"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w1:F-001",
   "reviewer": "review-testing-practices",
   "severity": "minor",
   "file": "src/harness/provider/reasoning-effort-sent.test.ts",
   "line": null,
   "quote": "    expect(bodies[0]?.reasoning_effort).toBeUndefined();",
   "problem": "Two of the new 'report == body' regression tests prove the 'nothing is sent' half of the claim with only a falsy body assertion: 'Ollama with a stored wire sends nothing, and says so' (`expect(bodies[0]?.reasoning_effort).toBeUndefined();`) and 'the caller's baseUrl reaches the profile load' (`expect(elsewhere.bodies[0]?.reasoning_effort).toBeUndefined();`). The shared `send` helper swallows every error: `} catch {\n    // A native adapter may reject the compat-shaped reply; the body is already kept.\n  }`. Neither test asserts that a body was captured. If the provider never reaches fetch (an egress refusal, a missing-key `provider_error`, a throw before the request is built), `bodies` stays empty, `bodies[0]?.reasoning_effort` is `undefined`, and both assertions pass. This is the 'asserts only falsy state with no positive artifact' shape. The sibling cases avoid it: the cache tests assert a two-element array (`toEqual([\"high\", undefined])`), and the native block compares array lengths with the report.",
   "impact": "These two tests were written to pin review-degradation F-002's Ollama sub-claim and review F-001's host gate. Both pass when the request never happens, so a regression that stops the Ollama or the off-host custom provider from sending at all reads as 'sends no effort, as reported'.",
   "suggested_fix": "In both tests, assert the request was made before asserting what it lacks: `expect(bodies).toHaveLength(1)` (and `expect(elsewhere.bodies).toHaveLength(1)`). Better still, compare against the full no-effort body, as openai-compat-effort.test.ts does with `toEqual(await sentBody(baseGrant, undefined))`. Optionally narrow `send`'s catch so it swallows only errors raised after the body was kept, for example by asserting `bodies.length` grew inside the helper.",
   "evidence": "Read at head e30f44a23: src/harness/provider/reasoning-effort-sent.test.ts. The send helper's catch-all is at the `try { for await (...) } catch { ... }` block. The falsy-only assertions are in the Ollama test and in the `elsewhere` half of the baseUrl test. Neither test checks `bodies.length`. The other bodies assertions in the file are positive or length-carrying. Not executed (read-only lane).",
   "confidence": "high",
   "class_scope": {
    "sites": [
     "src/harness/provider/reasoning-effort-sent.test.ts: Ollama test `expect(bodies[0]?.reasoning_effort).toBeUndefined();`",
     "src/harness/provider/reasoning-effort-sent.test.ts: baseUrl test `expect(elsewhere.bodies[0]?.reasoning_effort).toBeUndefined();`"
    ],
    "enumeration_method": "Read every `bodies` assertion in reasoning-effort-sent.test.ts (the only file using the swallowing `send` helper). 8 body assertions in all; the 2 listed are the only falsy-only ones without a length or full-array check."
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
   "reviewer": "review-testing-practices",
   "severity": "minor",
   "file": "src/acp/server.ts",
   "line": null,
   "quote": "      env: tier === \"env\" && resolved !== undefined ? { [ENV_REASONING_EFFORT]: resolved } : {},",
   "problem": "`shownReasoning`, new in this round and feeding ACP `/reasoning`, `/status` and the model option's `_meta`, maps the shell's resolution back to its tier. It has 3 tier-specific branches: `tier === \"session\" ? resolved : undefined`, `env: tier === \"env\" && …`, and `globalEffort: tier === \"env\" || tier === \"default\" ? undefined : resolved`. The no-argument `/reasoning` reply adds a fourth: the 'keryx shell's saved setting or KERYX_REASONING_EFFORT' wording. Every ACP test fixture builds `turnSettings: { reasoningEffort: \"low\", reasoningEffortSource: \"global\" }`, which drives only the `global` path and the `model` tier above it. No fixture builds the env, default or session tier, so the branch that reconstructs the env tier and the 'saved setting' wording are never entered.",
   "impact": "A wrong mapping, for example dropping the env reconstruction, makes `/status` and `_meta` show `off` while the turn sends the KERYX_REASONING_EFFORT level. That is exactly the view/turn disagreement RR-002 fixed. It would not be caught. This is a coverage gap, not a known defect: reading the mapping against describeReasoningEffortSource, the current code looks right.",
   "suggested_fix": "In src/acp/shell-providers.test.ts, add a table over `reasoningEffortSource` ∈ {env, default, session}, with no model default and with a model default of `high`. For each case assert `/status`'s `Reasoning effort:` line, `_meta.keryx.reasoningEffort` and the next request's `options.reasoning`, so view and wire are compared for each tier. Include one no-argument `/reasoning` whose source is the env/saved tier, and assert the 'saved setting or KERYX_REASONING_EFFORT' wording.",
   "evidence": "`keryx ctx rg -n --all 'reasoningEffortSource: \"(env|default|session)\"|saved setting or KERYX_REASONING_EFFORT' src/acp src/commands/shell-agent-repl.test.ts src/tui/tui-shell.test.ts` found 2 matches, both in src/acp/server.ts (the wording at ~3244 and the session spread at ~3903), and none in any test. `keryx ctx rg -n --all reasoningEffortSource src/acp` shows the only ACP test fixtures at shell-providers.test.ts:1404 and :1430, both `\"global\"`. Mutants M-ACP-1..4 below would settle survival; not run (read-only lane).",
   "confidence": "medium",
   "class_scope": {
    "sites": [
     "src/acp/server.ts shownReasoning `tier === \"session\" ? resolved : undefined`",
     "src/acp/server.ts shownReasoning `env: tier === \"env\" && resolved !== undefined ? …`",
     "src/acp/server.ts shownReasoning `globalEffort: tier === \"env\" || tier === \"default\" ? undefined : resolved`",
     "src/acp/server.ts /reasoning no-arg `\"keryx shell's saved setting or KERYX_REASONING_EFFORT\"`"
    ],
    "enumeration_method": "Read shownReasoning and the ACP `reasoning` branch in slice-01 at head. Each tier-conditioned expression is listed. Fixture coverage is from the two rg runs quoted in evidence."
   },
   "reported_by": [
    "review-testing-practices"
   ],
   "merged_from": [],
   "source": "internal",
   "consolidated_by": "keryx review consolidate"
  },
  {
   "id": "review-testing-practices-w2:F-001",
   "reviewer": "review-testing-practices",
   "severity": "minor",
   "file": "src/session/host.ts",
   "line": null,
   "quote": "    reasoningChosen = saved.reasoningChosen === true;",
   "problem": "The restore side of the RR-001 fix is unpinned. host.ts:157-158 validates and reads the persisted `reasoningChosen` when a host opens on saved state, but no test reopens a host from a state file that holds it. The only test reference (host.test.ts:477) reads the JSON file the host wrote: `expect(JSON.parse(await readFile(join(root, \"state\", \"remote-sessions\", \"session-test.json\"), \"utf8\")).reasoningChosen).toBe(true);` and the comment above it says 'so a restarted host keeps it', which the assertion does not show. The type guard `invalid-local-reasoning-choice` has no test either. This is a gate added in answer to an earlier round, so the skill treats it as mandatory.",
   "impact": "If the read regresses (for example `reasoningChosen = false`, or the field renamed on one side), a Hub/remote session that chose `low` goes back to sending the model's default after a serve restart, and reasoning.show reports that default. The suite stays green: the write is pinned, the read is not. Not run (read-only lane): mutants MC-HOST-1 and MC-HOST-2.",
   "suggested_fix": "Extend the first flow-550 host test: after `reasoningChosen` is persisted, dispose the host and open a new one on the same root (the restore path the 'close and resume' and host-lifecycle tests already use), send one message, and assert the request carries `low` and reasoning.show says `low`. Add one case that writes `reasoningChosen: \"yes\"` into the state file and expects SessionHostError `invalid-local-reasoning-choice`.",
   "evidence": "`keryx ctx rg -n --all \"reasoningChosen|invalid-local-reasoning-choice|bindReasoningChoice|chooseReasoning\" src`: 15 matches; the only test hits are host.test.ts:477 (file read) and :490 (a hand-set runtime flag). No test constructs a host over a state file that carries reasoningChosen.",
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
   "id": "review-testing-practices-w2:F-002",
   "reviewer": "review-testing-practices",
   "severity": "minor",
   "file": "src/session/host.ts",
   "line": null,
   "quote": "      const choosesReasoning = configCommandNames.get(operation.operationId) === \"reasoning\"",
   "problem": "Only the first disjunct of `choosesReasoning` (host.ts:675-676) is driven by a test: the flow-550 host test's metered `reasoning low` goes through applyConfig with configCommandNames 'reasoning'. The second disjunct (a direct config change, i.e. the Hub settings panel, chooses when it changes the level) and the negative (the model and routing commands carry the level over and do not choose) are never driven with a stored model default and an observed request. The one direct-config reasoning test, host.test.ts 'busy config changes queue for the next boundary...' (line 120, `reasoningEffort: \"high\"`), stores no model default and asserts only record.config, so it cannot tell chosen from unchosen. This is the coverage side of known review-regression-w1:RR-003 (the defect at the same line); filed separately because fixing RR-003 without a test leaves both directions unprotected.",
   "impact": "Deleting the second disjunct, or replacing the whole expression with `true`, leaves the suite green (not run; MC-HOST-3, MC-HOST-4). In the first case a Hub settings change of reasoning is overridden by the model default on every turn; in the second a `/model` switch freezes the session's starting `none` as an explicit off.",
   "suggested_fix": "When RR-003 is settled, add two host tests with `reasoning.defaultEffort: high` stored: (1) a `kind: \"config\"` change of reasoningEffort to `low` (confirmed if metered), then one message, assert `options.reasoning === \"low\"`; (2) a model-command config change that keeps reasoningEffort `none`, then one message, assert `options.reasoning === \"high\"` and the state file's reasoningChosen is false.",
   "evidence": "host.ts:654-681 read at head (applyConfig). `keryx ctx rg -n --all 'reasoningEffort: \"(low|high|medium|xhigh|max)\"' src/session --glob '*.test.ts'`: host.test.ts:120 is the only direct ConfigChange of the level, with no profile store write and no request assertion.",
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
   "id": "review-testing-practices-w2:F-003",
   "reviewer": "review-testing-practices",
   "severity": "minor",
   "file": "src/session/host.test.ts",
   "line": null,
   "quote": "      await message(host, \"explicit-none\", \"Say ok\"); await idle(host);\n      expect(provider.requests[0]?.options?.reasoning).toBeUndefined();",
   "problem": "The test 'a native session's explicit `none` turns effort off over the model's default' proves its claim only with a falsy assertion. `provider.requests[0]?.options?.reasoning` is also undefined when no request was made (the turn failed before the provider, the message was refused) or when options was absent. The test has no positive artifact that the turn reached the provider. Same class as this round's known review-testing-practices-w1:F-001 (reasoning-effort-sent.test.ts); this is the slice-02 site.",
   "impact": "A regression that stops the turn from running (for example the command leaving the session in a state that refuses the message) reads as 'effort off' and passes. The test is the only pin on the explicit-none path through handlers.ts:93 `context.chooseReasoning?.()`.",
   "suggested_fix": "Add `expect(provider.requests).toHaveLength(1);` before the falsy check, and assert one positive fact about the chosen state: reasoning.show returns `{ effort: \"none\" }`, or the state file's reasoningChosen is true.",
   "evidence": "host.test.ts:505-519 read at head; the fixture's scripted provider is given `[okReply]`, and nothing in the test reads provider.requests.length or the shown level.",
   "confidence": "high",
   "location_class": "in-diff",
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

token spend: unknown (16 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
