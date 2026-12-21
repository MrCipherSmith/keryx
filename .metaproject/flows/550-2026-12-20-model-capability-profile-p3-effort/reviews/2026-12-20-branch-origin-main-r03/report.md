**Changes requested — 0 Blocker, 8 Major, 20 Minor, 23 Info, 0 questions.** Round 3 (delta e30f44a23..921876592) verifies the round-2 fixes T14 (3836772aa), T15 (54b3e8953) and T16 (921876592). Nearly every round-2 finding is closed; what remains is one root on the native/Hub path: a Hub ConfigChange carries no signal that the operator touched the reasoning level, so the host infers a choice from values. Five majors were confirmed by execution.

## Scope and evidence
- Delta e30f44a23..921876592, 46 files in 2 slices (slice-01 136 KB, slice-02 87 KB); generated files omitted: src/hub/web-assets.generated.ts, src/session/native-coverage.generated.ts, output/hub-remote-sessions/native-command-coverage.json.
- Reviewers (keryx review required): architecture, degradation, frontend (dispatched after the first ingest: wave 1 slice-01 on claude-opus-5-5, wave 2 slice-02 on claude-sonnet-5-5), highload, layout, logic, performance, regression, security-code, testing-practices, ui-ux; all on claude-opus-5-5. 18 dispatches, 2 waves; coverage done (review next).
- Tests at head (research-evidence/verify-tests-to-run-1.txt): 574 files, 10010 pass, 0 fail, 15 skip. Hub-web settings cases (verify-tests-hub-web-1.txt): 4/4 pass.
- AC9 evidence: verify-ac9-check-static-1.txt (exit 0), verify-ac9-native-coverage-1.txt (exit 0), verify-ac9-hub-web-fresh-1.txt (exit 0).
- Mutation: slice-01 24 mutants, 20 killed / 4 survived (M3-DEC-1..3, M3-ACP-5); slice-02 22 run, 15 killed / 7 survived (M3-HOST-3/8/10/11/12, M3-NAT-4, M3-SET-1); hub-web 4, 1 killed / 3 survived (M3-HUB-1..3). Survivors map to review-testing-practices-w1:F-001/F-003, w2:F-001/F-002/F-003.
- Verified: 6 majors confirmed by execution (research-evidence/verifications.json: review-architecture-w1:F-001, review-security-code-w2:F-001, review-highload-w2:F-001, review-degradation-w2:F-001, review-regression-w1:RR-102, review-frontend-w1:FE-001). review-logic-w1:F-001 and review-regression-w1:RR-101 were not run separately; they duplicate the confirmed review-architecture-w1:F-001.
- Not verified: 2
- Premise (Wave D): 28 findings judged, 28 upheld, 0 held (research-evidence/premises.json; review-frontend findings in raw/review-premise-r3fe.txt and raw/review-premise-r3fe2.txt).
- Blast radius: the cap cut 91 in-scope files; not reviewed. The completion gate needs the operator's coverage waiver.
- Orchestrator note: raw/review-performance-w1.txt had its result fence relabelled from `REVIEW_RESULT` + ```json to ```REVIEW_RESULT so keryx's parser reads it (unbalanced braces in the reviewer's prose made it look truncated); the content is unchanged, the original is kept in the session scratchpad. Wave-2 payloads carried round-1's acceptance-criteria text (review-logic-w2:F-003); reviewers judged against acceptance-criteria.md at head.

## Review parity

- **Not verified:** Run apps/hub-web vitest (remote-settings-reasoning.case.tsx, remote-settings.case.tsx, remote-owned-controls.case.tsx) at 921876592: the round's verify run covered src/** only, so the hub-web side of (review-regression-w1:fu1, narrowed, remains: remote-owned-* hub-web cases not run in round 3; they run in CI on the PR)
- **Gaps without a launch after the plan was authorized: 1, longest 21 min (waits for operator cards are possible).**

## Duplicate groups (one fix each)
- Explicit panel pick read as a carry-over: review-architecture-w1:F-001 (root), review-logic-w1:F-001, review-regression-w1:RR-101; test side review-testing-practices-w2:F-001.
- Untouched save stores the level in force: review-degradation-w2:F-001 (root), review-logic-w1:F-002, review-layout-w1:LY-002, review-ui-ux-w1:UX-002.
- Stale level in force becomes a choice: review-highload-w2:F-001 (root), review-degradation-w2:F-002.
- Metered gate sees the baseline only: review-security-code-w2:F-001.
- One-shot reasoning.show gates Save: review-regression-w1:RR-102 (root), review-degradation-w1:F-001, review-highload-w1:F-001, review-logic-w1:F-003, review-ui-ux-w1:UX-001, review-architecture-w1:F-002.
- Automatic reasoning.show holds the session's command slot (409 session-busy on the operator's own actions): review-frontend-w1:FE-001 (root); effect dependencies change every render: review-frontend-w1:FE-002.
- Native session-tier and model-tier wording in the TUI: review-logic-w2:F-002, review-frontend-w2:F-001.
- minimal clamped to off: review-degradation-w1:F-002, review-logic-w2:F-001.

## Owner decisions for the fix round (2026-12-20)
- Root fix: «Явный флаг» — ConfigChange carries an explicit choice marker; an untouched panel keeps the stored level; only the marker or the `reasoning` command chooses; the metered gate compares before/after for every metered candidate including routed ones.
- Scope: «Major + minor».
- Clamp: «Вверх до low» — a non-off default clamps among reasoning levels only.

## Major (8)
- `review-architecture-w1:F-001` src/session/host.ts — 
- `review-degradation-w2:F-001` src/session/host.ts — 
- `review-frontend-w1:FE-001` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-highload-w2:F-001` src/session/host.ts:693 — 
- `review-logic-w1:F-001` src/session/host.ts:691 — 
- `review-regression-w1:RR-101` src/session/host.ts — 
- `review-regression-w1:RR-102` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-security-code-w2:F-001` src/session/host.ts — 

## Minor (20)
- `review-architecture-w1:F-002` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-degradation-w1:F-001` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-degradation-w1:F-002` src/harness/routing/reasoning-effort-turn.ts — 
- `review-degradation-w2:F-002` src/session/host.ts — 
- `review-frontend-w1:FE-002` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-frontend-w2:F-001` src/tui/settings-model.ts:111 — 
- `review-highload-w1:F-001` apps/hub-web/src/features/remote/reasoning-in-force.ts:42 — 
- `review-layout-w1:LY-002` apps/hub-web/src/features/remote/settings.tsx — 
- `review-logic-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:22 — 
- `review-logic-w1:F-003` apps/hub-web/src/features/remote/reasoning-in-force.ts:42 — 
- `review-logic-w2:F-001` src/harness/routing/reasoning-effort-turn.ts:64 — 
- `review-logic-w2:F-002` src/tui/settings-model.ts:113 — 
- `review-performance-w1:F-001` src/session/native-runtime.ts — 
- `review-testing-practices-w1:F-001` apps/hub-web/tests/remote-settings-reasoning.case.tsx — 
- `review-testing-practices-w1:F-002` src/acp/shell-providers.test.ts — 
- `review-testing-practices-w2:F-001` src/session/host.ts:691 — 
- `review-testing-practices-w2:F-002` src/session/host.ts:1114 — 
- `review-testing-practices-w2:F-003` src/session/native-runtime.ts:434 — 
- `review-ui-ux-w1:UX-001` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-ui-ux-w1:UX-002` apps/hub-web/src/features/remote/settings.tsx — 

## Info (23)
- `review-architecture-w1:F-003` src/harness/routing/reasoning-effort-turn.ts — 
- `review-architecture-w1:F-004` src/harness/provider/forward-reasoning-effort.ts — 
- `review-architecture-w2:F-001` src/session/native-runtime.ts — 
- `review-architecture-w2:F-002` src/session/host.ts — 
- `review-degradation-w1:F-003` apps/hub-web/src/features/remote/settings.tsx — 
- `review-degradation-w1:F-004` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-degradation-w2:F-003` src/session/host.ts — 
- `review-frontend-w1:FE-003` apps/hub-web/src/features/remote/settings.tsx — 
- `review-highload-w1:F-002` src/acp/server.ts:2680 — 
- `review-highload-w1:F-003` src/session/native-runtime.ts:321 — 
- `review-highload-w2:F-002` src/session/host.ts:104 — 
- `review-highload-w2:F-003` src/session/commands/settings-inspection.ts:56 — 
- `review-layout-w1:LY-001` apps/hub-web/src/features/remote/settings.tsx — 
- `review-layout-w1:LY-003` apps/hub-web/src/features/remote/reasoning-in-force.ts — 
- `review-logic-w1:F-004` src/harness/provider/compat/reasoning-effort-wire.ts:74 — 
- `review-logic-w2:F-003` (no file) — 
- `review-security-code-w1:F-001` src/session/host.ts — 
- `review-testing-practices-w1:F-003` src/commands/review-agents-runtime/keryx-general-worker.ts — 
- `review-testing-practices-w1:F-004` src/harness/routing/reasoning-effort-turn.test.ts — 
- `review-testing-practices-w2:F-004` src/session/commands/settings-inspection.ts:118 — 
- `review-testing-practices-w2:F-005` src/session/native-services-production.test.ts:16 — 
- `review-testing-practices-w2:F-006` src/session/host.test.ts:743 — 
- `review-ui-ux-w1:UX-003` apps/hub-web/tests/remote-settings-reasoning.case.tsx — 

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "reviewer": "review-architecture",
  "severity": "major",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "      const carriesStoredLevel = config.reasoningEffort === record.config.reasoningEffort\n        && (config.baselineCandidateId !== record.config.baselineCandidateId || canonicalDigest(config.routing) !== canonicalDigest(record.config.routing));",
  "problem": "Contract and boundary: whether a reasoning level counts as the session's choice is now decided from value coincidences, not from the message. Control['ConfigChange'] has one `reasoningEffort` field. Two hub-web producers fill it under different conventions. The settings panel (settings.tsx:23) sends the user's pick, or the level in force when the user left the field alone. The header model switch (session-workspace.tsx:184) sends the stored starting level, `reasoningEffort: record.config.reasoningEffort`. The consumer (host.ts:691-693) works out which producer it is talking to from the values. It assumes that 'equals the stored level' plus 'model or routing changed' means a carry-over from the header switch. The panel holds the intent bit (`draft.reasoningEffort` is null when untouched, set when the user picked) and drops it at the protocol boundary. So an explicit panel pick that happens to equal the stored level is treated as a carry-over whenever the same save also changes the model or routing. This is the RR-003 shape (a panel choice of the level is not recorded as the session's choice) in a sibling configuration that the round-3 fix's comparison against the level in force does not reach.",
  "impact": "Trigger: a native or Hub session with stored level `none`, never chosen. Its baseline model A has an operator default `high`, so the panel shows `high` in force. In the settings panel the user picks `none` and changes the baseline to model B, which has its own default (e.g. `medium`), then saves. On a metered candidate the user also confirms the card. Outcome: carriesStoredLevel is true (`none` === stored `none`, and the baseline changed), so choosesReasoning is false and reasoningChosen stays false. Every later turn sends B's default `medium` (native-runtime.ts:315-323, tier `model`), not the `none` the user explicitly picked and confirmed. reasoning.show and the panel then display `medium`. The same happens with a routing change in place of the model change. Not executed; derived from host.ts:663-697, settings.tsx:22-23 and session-workspace.tsx:181-185.",
  "suggested_fix": "Make the intent explicit in the contract instead of inferring it. Add an optional field to ConfigChange, for example `reasoningChoice: \"explicit\" | \"carry\"`. The panel sets `explicit` when `draft.reasoningEffort !== null`. The header switch and the model/routing commands send `carry`, or omit it, which defaults to carry. The host then chooses iff the command is `reasoning` or `reasoningChoice === \"explicit\"`, and carriesStoredLevel goes away. If the protocol cannot change in this flow, the narrower fix is for the panel to send a model or routing change and a reasoning change as two operations. Add a host.test case: model A default `high`, model B default `medium`, a direct config change {baseline B, reasoningEffort `none`} marked explicit; the next request carries no reasoning.",
  "evidence": "Read at head 921876592: host.ts:686-695 (the comment states the convention: 'One that also switches the model or routing and re-sends the stored level (the Hub header's model switch) carries the level over'). settings.tsx:20-23: the draft starts with `reasoningEffort:null`, `reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null)`, and save sends `reasoningEffort` without the draft's null/non-null state. session-workspace.tsx:184 (`reasoningEffort: record.config.reasoningEffort`). native-runtime.ts:315-323: when not chosen, the target candidate's model default outranks the config level. host.test.ts:611-620 covers the header carry-over only. `keryx ctx rg -n --all 'carries|header|model switch|carry' src/session/host.test.ts` finds no case that combines an explicit panel pick equal to the stored level with a model or routing change.",
  "confidence": "medium",
  "dedupe_key": "configchange-reasoning-intent-inferred-from-values",
  "class_scope": {
   "sites": [
    "src/session/host.ts:691-693 (consumer: infers choice from value coincidence)",
    "apps/hub-web/src/features/remote/settings.tsx:23 (producer: panel save; has the intent bit draft.reasoningEffort!==null and drops it)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (producer: header model switch sends the stored level)",
    "src/session/host.ts:1198-1205 (reasoning, model and routing commands routed into applyConfig with configCommandNames; the reasoning command is explicit by name and correct)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all reasoningEffort apps/hub-web/src --glob '!*.test.*'` gives 8 hits; the only two ConfigChange writers are settings.tsx:23 and session-workspace.tsx:184. Then I read every caller of applyConfig's choice rule in host.ts: configCommandNameOf at :690 and the command branch at :1198-1205."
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
  "reviewer": "review-architecture",
  "severity": "minor",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "    action.mutate({ path: path + '/commands/invoke', body: { expectedSessionVersion: control.advanceVersion(record.version), controller: binding,",
  "problem": "Read-model placement. The level in force is a fact the session host already derives, through runtime.reasoningEffort(record.config) at host.ts:671 and reasoning.ts:31. The panel does not read it from the session's read model. Instead, a view hook fires a controller-gated command invocation (`/commands/invoke` with `reasoning.show`) from a useEffect, once per config version and controller lease, and takes the value from the mutation result. That is a view effect orchestrating a write-path call to obtain read state (code-style-patterns Rule 2/5). The value is also unavailable to everything outside this hook. An observer without control sees the placeholder ('read once you control the session'). The header model switch cannot use it, which is why it still sends the stored level, the convention F-001's host heuristic has to guess around. Each invocation also becomes a durable Hub operation row: src/hub/remote-v2/events.ts:95-102 resolves and checks the operation for every command-outcome.",
  "impact": "The code behaves correctly for a controller. The cost falls on the next editor of the session protocol and the Hub clients. Any new client or panel that must show the level a turn sends has to repeat this invoke-and-cache dance or show the wrong level. Observers cannot see it at all. Named sites: reasoning-in-force.ts:38-46, settings.tsx:22, session-workspace.tsx:170 and :184.",
  "suggested_fix": "Publish the level in force with the session state the host already emits, for example `record.reasoning: { effort, tier }` computed by the runtime at each config or model change. Alternatively expose it on a read endpoint that needs no controller lease. Then let settings.tsx and session-workspace.tsx read it from the record. That also gives the header switch the value it needs, and together with F-001's explicit flag it removes the value-coincidence rule in host.ts.",
  "evidence": "reasoning-in-force.ts:26-49 (useEffect-driven `action.mutate` to `/commands/invoke`, `known:false` while no controller). settings.tsx:22-23 and the i18n `reasoningInForceUnknown` ('The level in force is read once you control the session'). host.ts:1226-1245 (inspection path emits command-outcome per invocation). events.ts:95-102 (the Hub resolves the operation for each command-outcome). Not executed.",
  "confidence": "high",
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
  "file": "src/harness/routing/reasoning-effort-turn.ts",
  "line": null,
  "quote": "    .map((value) => REASONING_EFFORT_LEVELS.indexOf((value === \"none\" ? \"off\" : value) as ReasoningEffortLevel))",
  "problem": "The routing-layer rule (decideTurnReasoningEffort / nearestPublishedLevel) takes `allowed` in the Hub session protocol's vocabulary, where `none` means off, and translates it inside routing. The protocol's spelling now leaks into the shared rule. Only the native runtime passes `allowed` (native-runtime.ts:322, `candidate?.reasoningEfforts`), and that host already maps `none`/`off` itself at :316.",
  "impact": "No defect. A future host with a different 'off' spelling, or a change to the RoutingCandidate vocabulary, has to edit the shared rule instead of its own boundary.",
  "suggested_fix": "Have the native runtime map `reasoningEfforts` to ReasoningEffortLevel[] (`none` to `off`) before calling decideTurnReasoningEffort, and type `allowed` as `readonly ReasoningEffortLevel[]`.",
  "evidence": "reasoning-effort-turn.ts nearestPublishedLevel at head; native-runtime.ts:316 and :322.",
  "confidence": "high",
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
  "file": "src/harness/provider/forward-reasoning-effort.ts",
  "line": null,
  "quote": "// then reports nothing for a provider that can say. Every wrapper around a ProviderPort",
  "problem": "The helper's header states that every ProviderPort wrapper forwards reasoningEffortSent through it. Two wrappers do not. agent.ts:2826-2834 (`turnDeps.provider = { ...deps.provider, describe, stream }`, the beforeAction boundary) and native-classifier.ts:115 (`return { ...provider, describe: ..., stream: ... }`) both spread a provider, which drops a class instance's prototype method. Neither is reachable by /reasoning today. reasoning-report.ts:88 is the only reader, and it reads the host's provider, not the per-turn or classifier wrapper. T16 named native-classifier.ts for a check and did not change it.",
  "impact": "No wrong output today. The written invariant is false, so a future reader of reasoningEffortSent behind either wrapper (for example a per-turn view) would silently get 'cannot say'.",
  "suggested_fix": "Wrap both with withReasoningEffortSentOf(deps.provider, {...}) and withReasoningEffortSentOf(provider, {...}), or narrow the header to 'every wrapper a /reasoning host reaches'.",
  "evidence": "`keryx ctx rg -n --all \"describe: \\(\\) =>|describe\\(\\) \\{\" src --glob '!*.test.ts' --glob '!*test-helpers*'` gives 15 hits. Every wrapper forwards except agent.ts:2827, native-classifier.ts:115 and routing-provider.ts:140, which is absent by design and has a comment. `keryx ctx rg -n --all reasoningEffortSent src --glob '!*.test.ts'` shows the only reader is reasoning-report.ts:88.",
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
  "reviewer": "review-architecture",
  "severity": "info",
  "file": "src/session/native-runtime.ts",
  "line": null,
  "quote": "reasoningEffort: this.reasoningEffort(snapshot.config, snapshot.effectiveCandidateId).effort, reasoningEffortSource: \"session\"",
  "problem": "Host-to-loop contract. AgentDeps.reasoningEffortSource is documented (agent.ts:705-711) as the tier that produced the level, where `session` means 'a /reasoning <level> the operator gave for this session'. The native runtime now sets `session` on every turn, including when the level is the model's own default (tier `model`) or the config's starting level (tier `config`). The comment says why: so the loop 'does not place the model's default again without the candidate's clamp'. The loop's rule (agent.ts:1553 turnReasoningEffort -> resolveTurnReasoningEffort) has no input for the candidate's published levels, which only decideTurnReasoningEffort's `allowed` takes. So the host pre-decides the level and marks it with the top tier to switch the loop's rule off. The tier field now carries two meanings across the boundary: the operator chose, or the host already decided.",
  "impact": "No wrong request today. A native run is single-attempt on one candidate (native-runtime.ts:382-387), and the only reader of deps.reasoningEffortSource is turnReasoningEffort (agent.ts:1553-1559, found by `keryx ctx rg -n --all reasoningEffortSource src --glob '!*.test.ts'`). The cost lands on the next editor. A future loop reader of the tier, such as a status line, telemetry or a per-request re-decision after a mid-turn model change (the loop's own doc says the rule is 'read per request, so a model switch applies at once'), would see `session` on a native turn whose level is the model default.",
  "suggested_fix": "Give the loop's rule the clamp input instead of bypassing it. Add an optional `reasoningEffortAllowed?: readonly string[]` to AgentDeps. Pass it through turnReasoningEffort and resolveTurnReasoningEffort into decideTurnReasoningEffort's `allowed`. The native runtime then hands the loop its honest pair: the config level with source `session` when chosen, `config` otherwise, plus `candidate.reasoningEfforts`. The loop and reasoning.show then run the same call on the same inputs. Alternatively, keep the pre-decision but document `session` in AgentDeps as also meaning 'already decided by the host'.",
  "evidence": "Read at head 921876592: native-runtime.ts:432-434 (comment and the `reasoningEffortSource: \"session\"` assignment); native-runtime.ts reasoningEffort (decideTurnReasoningEffort with `source: \"config\"` and `allowed: candidate?.reasoningEfforts`); agent.ts:705-711 (field doc), :1553-1559 (turnReasoningEffort takes no allowed set), :4319, :5938, :6038 (per-request readers); reasoning-effort-turn.ts:32-49 (`allowed` exists only on decideTurnReasoningEffort). The same `session` assignment at shell.ts:3447 and tui-shell.ts:9567 matches the documented meaning, because there an operator ran /reasoning.",
  "confidence": "high",
  "dedupe_key": "native-turn-reasoning-source-session-sentinel",
  "reported_by": [
   "review-architecture"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-architecture-w2:F-002",
  "reviewer": "review-architecture",
  "severity": "info",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "queuedConfigurations.set(replacement.queueItemId, checked(\"ConfigChange\", { ...original, expectedSessionVersion: record.version + 1,",
  "problem": "Contract placement. A config-class command (`reasoning`, `model`, `route.set` and the others) is lowered at host.ts:1198-1205 into a whole-config ConfigChange. It takes the baseline and routing current at that moment, and the command's identity is kept only as a name in a side map keyed by operation id. The logic-w2:F-001 fix adds a second map, reauthorizedCommandNames, whose only difference from configCommandNames is the receipt kind the Hub gets (host.ts:100-105, 719-720). The reauthorize branch carries the name over, so a reauthorized `reasoning` still chooses. It still replays the original snapshot, though, with its stale baselineCandidateId and routing, rebasing only the versions. A command whose intent is 'change the reasoning level' therefore also undoes any model or routing change applied after it was queued. The new host test asserts exactly this as the expected outcome: 'The queued change still names the baseline it was queued under (`m`), so it switches back: a confirmed change.' The replay itself predates this branch. This diff touches the branch it lives in and pins it in a test.",
  "impact": "Not silent: a baseline change always asks for confirmation (host.ts:677), so the user sees a model-change card for what they reauthorized as a reasoning change. The cost is structural. The command's intent is spread over two id-keyed maps plus a snapshot, and each new reader must know to use configCommandNameOf rather than configCommandNames. logic-w2:F-001 was a reader that missed that. The intent behind the snapshot (only the level) is not recoverable.",
  "suggested_fix": "Queue a config-class command as its command (name and arguments), and lower it to a ConfigChange against the current config when it is admitted: sessionConfigProposal(request, record.config), or the reasoning effort over record.config. Then a reauthorized `reasoning none` changes only the level, and one record per queued item carries both the name and the receipt kind. That removes the parallel map. If the replay is intended, record it as a protocol decision rather than only in a test comment.",
  "evidence": "Read at head 921876592: host.ts:1198-1205 (the command is lowered with `baselineCandidateId: proposedConfig?.baselineCandidateId ?? record.config.baselineCandidateId` and `routing: proposedConfig?.routing ?? record.config.routing`); host.ts:1109-1116 (reauthorize: name carried over, `{ ...original, ... expectedConfigVersion: record.config.configVersion }`); host.ts:99-105 and 719-720 (two maps, configCommandNames alone decides the receipt kind); host.ts:1067 (the deny path reads configCommandNames only); host.ts:677 (a baseline change always needs confirmation). host.test.ts 'a reauthorized queued `reasoning none` is still the reasoning command' (slice-02, lines 910-916: card expected because the item 'switches back'). `keryx ctx rg -n --all \"configCommandNames|reauthorizedCommandNames|configCommandNameOf\" src/session/host.ts`: 4 readers, of which 2 use configCommandNameOf (:690, :1113) and 2 use configCommandNames directly (:719, :1067).",
  "confidence": "high",
  "location_class": "pre-existing",
  "dedupe_key": "queued-config-command-replays-stale-snapshot",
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
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "    if (asked.current === key) return;\n    asked.current = key;",
  "problem": "The Hub settings panel now reads the level in force with one automatic `reasoning.show` invoke per config version and lease. It marks the key as asked before the request settles, and the action has `retry: false`. A read that is refused or fails is therefore never asked again for that config version and lease. The panel then stays at `known: false`: `reasoningEffort` is null, the selector shows the disabled placeholder 'The level in force is read once you control the session' (the user does control it), the invoke's error is shown nowhere, and `Save` is disabled by the new `||reasoningEffort===null`. The Hub refuses this invoke on paths it already guards, for example `idleFence` (an accepted operation still waiting for the machine: 409 session-busy), a stale `expectedSessionVersion` (lease renewals bump the version every ~20 s), and a stale catalogue digest. On e30f44a23, Save was enabled whenever control, version and candidate allowed it.",
  "impact": "Trigger: the controller opens the Settings panel while a just-sent message or config change is still pending on the machine, or while its session record lags a renewal. Outcome: no configuration change (baseline model, routing, candidates, fallback) can be saved from the panel until the user remounts it (navigates away and back, or re-claims), or picks a reasoning level by hand. Picking a level by hand counts as the session's explicit choice whenever it differs from the level in force. The user gets no message saying why. Rated minor: it is recoverable, and the trigger is a race, not the common path.",
  "suggested_fix": "Set `asked.current` only after the invoke settles with an applied outcome for this config version, or clear it in the mutation's onError and on a non-applied outcome, and retry with backoff. Alternatively, when the read failed, fall back to `{ known: true, effort: record.config.reasoningEffort }` and show the error, rather than disabling Save for every field. Add a case to remote-settings-reasoning.case.tsx where `/commands/invoke` answers 409 the first time and succeeds the second, and assert that Save becomes enabled.",
  "evidence": "Read at 921876592. reasoning-in-force.ts:38-48: the key is set before mutate, the effect re-runs only when configVersion or controllerLeaseId change, and :48 returns `{ known: false }` when `shown` is undefined. remote-hooks.ts:43 has `retry: false`. settings.tsx:22-23 and the Save button add `||reasoningEffort===null` to disabled. Hub admission for invoke, session-operations.ts:56-57: `version(row.record.version, b.expectedSessionVersion)`, `idleFence(row)` (guards.ts:31: `if (row.pending) fail(409, \"session-busy\", ...)`), then the catalogue digest check. shared.tsx advanceVersion returns the base when the record lags. Refute: I looked for a retry or error path in the hook and the panel and found none. The test file mocks only successful invokes (`if (path.endsWith('/commands/invoke') ...) return Response.json(shown)`), so it cannot see this. Base: e30f44a23's panel draft was `reasoningEffort:record.config.reasoningEffort`, and Save had no reasoning gate.",
  "confidence": "medium",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:41-42 (key set before the read settles)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:48 (failed read -> known:false forever)",
    "apps/hub-web/src/features/remote/settings.tsx:23 and the Save button (save gated on reasoningEffort!==null)"
   ],
   "enumeration_method": "Every reader of useReasoningInForce (the graph's callers list in the payload: Settings only) and every gate on its result in settings.tsx, read in full."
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
  "severity": "minor",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "file": "src/harness/routing/reasoning-effort-turn.ts",
  "line": null,
  "quote": "    return distance < 0 || (distance === 0 && rank < closest) ? rank : closest;",
  "problem": "The new candidate-level clamp (nearestPublishedLevel) ranks `none` as `off`, at index 0 next to `minimal` (index 1), and breaks a tie toward the lower rank. The production Hub candidate publishes ['none','low','medium','high'] (hub-machine/production.ts:76). A model default of `minimal` is one rank from both `off` and `low`, so it becomes `off`: the native turn requests no reasoning at all. On e30f44a23 the native turn sent `minimal` unclamped. The Anthropic and Gemini adapters then clamp minimal up to low ('the nearest level it DOES support is \"low\"', anthropic-provider.ts:207-216), and OpenAI sends minimal. Every other clamp in the codebase keeps a requested level at a real effort: effectiveReasoningEffort never returns `off` for a non-off request, and the adapters clamp up. This one alone turns a requested effort into none.",
  "impact": "Trigger: `keryx routing profile set <p>/<m> --effort-default minimal` (or a measured/reported minimal default) for the model a Hub machine serves, then a Hub session that has not chosen a level. Outcome: every turn runs with reasoning off, where the operator asked for the lightest reasoning. The views report it consistently (off/none, tier model), so the change is visible but contrary to the operator's setting. The owner decision says 'the nearest allowed level' and does not address whether `none` is an allowed target for a non-off default.",
  "suggested_fix": "Exclude `none`/`off` from the targets when the model default is not `off`, so the clamp picks only among published effort levels, and fall back to off only when the candidate publishes nothing else. Or break ties upward only between `off` and `minimal`. Add `expect(nearestPublishedLevel(\"minimal\", [\"none\", \"low\", \"medium\", \"high\"])).toBe(\"low\")` beside the existing tie tests.",
  "evidence": "Head: reasoning-effort-turn.ts nearestPublishedLevel maps `value === \"none\" ? \"off\"` into REASONING_EFFORT_LEVELS ranks (src/lib/reasoning-effort.ts: [\"off\",\"minimal\",\"low\",...]), and ties take the lower rank. native-runtime.ts:322 passes `allowed: candidate?.reasoningEfforts`. production.ts:76 `reasoningEfforts: ['none', 'low', 'medium', 'high']`. Base: at e30f44a23 the native path applied no candidate clamp to the model default (round-2 review-logic-w2:F-003 evidence: 'None applies to the model default read at native-runtime.ts:308'). Refute: reasoning-effort-turn.test.ts states the tie rule on purpose ('a tie goes to the lower, cheaper level'). It pins medium->low over [low,high] and high->off over [none] only. The one minimal case uses [\"low\",\"high\"] (-> low), so no test or comment addresses minimal over a list holding both none and low. The rule's reason (cheaper) is stated; its effect of turning an effort off is not.",
  "confidence": "medium",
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
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": null,
  "quote": "const inForce=useReasoningInForce(record,control);const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);",
  "problem": "A panel save that leaves reasoning alone (for example, a routing toggle) now writes the level in force (the model's clamped default) into SessionConfig.reasoningEffort, the session's starting level. On e30f44a23 it re-sent the stored starting level. The host correctly does not count this as a choice. But the stored starting level is now the model default as of the save, so if the operator later removes or lowers that default, the session keeps sending the old default as its `config` tier instead of its original starting level (usually none). The same root lets an untouched save carry a level that a routing candidate other than the baseline may not publish: session/routing.ts validate requires it in every candidate, while the clamp only uses the baseline's levels.",
  "impact": "No wrong level is sent at save time. The drift shows up only after a later change to the model default, and the validate refusal needs several candidates with different published levels. Production hub-machine availability has one candidate (production.ts:76), so that half is unreachable today.",
  "suggested_fix": "If the user did not touch the reasoning field (draft.reasoningEffort === null), send record.config.reasoningEffort, the stored starting level. The host's levelInForce comparison already treats that as no choice, because it differs from the level in force only when the model default outranks it. Alternatively, accept and document it.",
  "evidence": "settings.tsx:22-23 (save sends `reasoningEffort` = the level in force when the draft is untouched); host.ts:667-697 (proposed config stores request.reasoningEffort; carriesStoredLevel false, choosesReasoning false since equal to levelInForce); native-runtime.ts:315-323 (unchosen -> modelDefault else config level, tier config); session/routing.ts:12-21 (validate checks every routing candidate's reasoningEfforts).",
  "confidence": "medium",
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-degradation-w1:F-004",
  "reviewer": "review-degradation",
  "severity": "info",
  "degradation_class": "performance",
  "evidence_kind": "consumer-trace",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "commandName: 'reasoning.show', arguments: {},",
  "problem": "Each time the Settings panel becomes active, and again after each config version, it now issues a `reasoning.show` operation. That is a Hub operation record, a machine round trip and a command-outcome session event. On success, useRemoteAction invalidates every `[scopeKey, projectId, 'remote']` query, which refetches the project's remote queries (session, catalogue, routing, operations). On e30f44a23, opening the panel issued no write and no invalidation.",
  "impact": "One extra operation, plus a refetch burst of the project's remote queries, per panel activation and per config version. This is not on a per-keystroke path. It is listed so the cost is known.",
  "suggested_fix": "Optional: read the level from the settings inspection's `observed.reasoning` / `effective.reasoningEffort` (already published, settings-inspection.ts:118) through a query instead of a command invoke, or skip the global invalidation for this read.",
  "evidence": "reasoning-in-force.ts:43-45 (invoke), remote-hooks.ts:44-45 (`onSuccess: () => client.invalidateQueries({ queryKey: [scopeKey, projectId, \"remote\"] })`), host.ts:1243-1244 (remember + command-outcome + session-state emit for an inspection command).",
  "confidence": "high",
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-degradation-w2:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "commit: () => { record.config = config; if (choosesReasoning) reasoningChosen = true; } });",
  "problem": "A Hub panel save that leaves Reasoning untouched now writes the current model's level in force (its own default) into SessionConfig.reasoningEffort, the session's stored starting level. Every later model switch then carries that level to the next model, and a model with no default of its own sends it. In detail: the panel sends `draft.reasoningEffort ?? inForce.effort` (settings.tsx:22). The host does not count that as a choice: it equals levelInForce(), and carriesStoredLevel is false because it differs from the stored `none`. It stores it anyway at host.ts:695. Afterwards, the panel's own baseline change in the same save, the header switch (session-workspace.tsx:184), and the `model`/`connect.select`/`route.set`/`routing.configure` commands (session-settings.ts:37/40/41) all re-send `config.reasoningEffort`, which is now the old model's default. On a model without a default, the native turn sends that level as tier `config` (native-runtime.ts:322). On e30f44a23 the panel sent `record.config.reasoningEffort` (the stored `none`), so the next model got off. This extends review-degradation-w1:F-003 from the same root. W1:F-003 noted only drift after a later default change, with no wrong level at save time. Here a wrong level is sent on the very next turn.",
  "impact": "Trigger: the operator has set `--effort-default high` for model m only (P3 ships no curated defaults, so per-model operator defaults are the expected setup). The user, on m, opens Settings, picks baseline n (or toggles routing, then later switches with the header or `/model`), leaves Reasoning alone, and saves; the metered card says only 'Change the session model, reasoning effort or routing'. Outcome: every turn on n, and on every later model without a default, sends `high` where base sent no effort, a cost increase on metered candidates the user never chose. It lasts until the session explicitly chooses a level. The header's model menu also filters candidates by `reasoningEfforts.includes(record.config.reasoningEffort)` (session-workspace.tsx:170). After the save it hides every candidate that does not publish `high`. If the new candidate does not publish the carried level, routing.validate (host.ts:675) refuses the panel's model switch with candidate-unavailable.",
  "suggested_fix": "Keep intent explicit instead of inferring it by comparing levels. (a) In the panel, apply a touched Reasoning through the `reasoning` command, which always chooses, and always PUT the stored `record.config.reasoningEffort` in the config change. (b) In applyConfig, let a direct config change whose level equals the stored level never choose and never rewrite it. That makes carriesStoredLevel unnecessary and also closes F-003. If the panel must keep sending one body, the minimum is that a change that does not choose keeps `reasoningEffort: record.config.reasoningEffort` when it commits. Note that review-degradation-w1:F-003's suggested fix (send the stored level when untouched) is not enough alone: with baseline and routing unchanged, the stored `none` differs from the in-force `high`, so the host would count it as choosing `none`. Add a host.test case: model m has default high and n has none. A panel-shaped config change switches to n while re-sending `high`. Expect the next request on n to carry no reasoning and the stored config to keep `none`.",
  "evidence": "Head 921876592: settings.tsx:22 `const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);`; :23 save PUTs `baselineCandidateId:draft.baselineCandidateId,reasoningEffort,routing:draft.routing`; the baseline Select's onChange leaves `draft.reasoningEffort` null. host.ts:667 proposed = request merged over record.config; :691-693 carriesStoredLevel / choosesReasoning; :695 `record.config = config` whether or not it chose. session-settings.ts:37 `return { baselineCandidateId: picked, reasoningEffort: config.reasoningEffort,`. session-workspace.tsx:184 `reasoningEffort: record.config.reasoningEffort`. native-runtime.ts:316-323: unchosen and no model default gives `decided.effort` = the config level, tier `config`; the same value goes into the turn deps at :434. Base e30f44a23, settings.tsx:19 (git show): draft `reasoningEffort:record.config.reasoningEffort`, and :20 save sends `reasoningEffort:draft.reasoningEffort`, so an untouched save re-sent the stored level. Refute: I looked for a reset of the stored level on a model switch in commitManualModel (native-runtime.ts:331-337), applyConfig and sessionConfigProposal, and found none. I looked for a panel reset of the reasoning draft on a baseline change; onChange sets only baselineCandidateId. Docs: T15.md asks that 'a model switch carries the level and never chooses' and that the panel show the level in force; neither says the in-force level should become the stored starting level. host.test.ts 'a panel save that re-sends the level in force chooses nothing' asserts only reasoningChosen false and that turns follow m's default. It never switches the model after the save, so it cannot see this. Not executed (read-only lane).",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:22 (an untouched draft sends the level in force)",
    "src/session/host.ts:695 (a non-choosing change still stores the request's level)",
    "src/session/commands/session-settings.ts:37 (model / connect.select carry config.reasoningEffort)",
    "src/session/commands/session-settings.ts:40 (route.set carries it)",
    "src/session/commands/session-settings.ts:41 (routing.configure carries it)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (header switch carries it)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (header menu filters candidates by the stored level)",
    "src/session/native-runtime.ts:322 (unchosen, no model default: the stored level is sent, tier config)"
   ],
   "enumeration_method": "search-derived: `keryx ctx rg -n --all reasoningEffort apps/hub-web/src` (3 files, every writer and filter listed) plus sessionConfigProposal in src/session/commands/session-settings.ts (the only producer of a carried level for config commands, found via `keryx ctx rg 'export function sessionConfigProposal' src`) and the one store site in host.ts applyConfig (`record.config = config`, lines 695 and 697)."
  },
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-degradation-w2:F-002",
  "reviewer": "review-degradation",
  "severity": "minor",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "const choosesReasoning = commandName === \"reasoning\" || (commandName === undefined && config.reasoningEffort !== levelInForce() && !carriesStoredLevel);",
  "problem": "A stale level in force in the panel becomes an explicit choice. useReasoningInForce reads `reasoning.show` once per config version and lease (reasoning-in-force.ts:40-42). An operator's change to the model's default (`keryx routing profile set --effort-default`) moves the level in force without bumping configVersion, so a mounted panel keeps the old level. An untouched save then sends that old level. The host compares it with the new levelInForce(), finds a difference and no carry-over, and sets reasoningChosen. The session is pinned at a level nobody picked, and stops following the model's default. On e30f44a23 the same save re-sent the stored `none`, which equalled the stored level and never chose.",
  "impact": "Trigger: the Settings panel is mounted, the operator changes the model's default (the flow's own host test does exactly this step), and the user saves any panel change without touching Reasoning. Outcome: reasoningChosen=true at the old default. Every later turn sends it instead of the operator's new default, and that holds across restarts. After the save, the panel re-reads and shows the same level the user saw, so nothing signals the change. Rated minor because it needs a default change during the panel's lifetime.",
  "suggested_fix": "The same explicit-intent fix as F-001 removes this: the config PUT carries the stored level, and a reasoning change goes through the `reasoning` command. If the comparison stays, re-read `reasoning.show` immediately before save and send that value. Or have the host treat a direct change equal to the stored level, or to the level in force at the request's configVersion, as no choice.",
  "evidence": "reasoning-in-force.ts:40-42 (`const key = `${configVersion}:${binding.controllerLeaseId}`;` then `if (asked.current === key) return;`) and :48 (shown is used only for the matching configVersion). settings.tsx:22-23 (an untouched save sends inForce.effort). host.ts:671 (levelInForce reads runtime.reasoningEffort at apply time) and :691-695. Unchosen sessions follow store changes: host.test.ts 'a panel save that re-sends the level in force chooses nothing' sets the default to `low` after the save and expects `low`. Refute: no invalidation of the panel's read on a model-profile store change. The Hub has no event for it, and record.version and configVersion do not change on a profile-store write. Base e30f44a23 settings.tsx:19-20 sent record.config.reasoningEffort. Not executed.",
  "confidence": "medium",
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-degradation-w2:F-003",
  "reviewer": "review-degradation",
  "severity": "info",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "      const carriesStoredLevel = config.reasoningEffort === record.config.reasoningEffort",
  "problem": "This is the remaining sibling of review-regression-w1:RR-003, where the panel cannot turn effort off. The panel now shows the level in force (`high`). If the user explicitly picks `none` (the stored starting level) and also changes the baseline or routing in the same save, the host cannot tell the save from the header's model switch. carriesStoredLevel is true, so it does not choose, and turns keep sending `high`. Base gave the same outcome for this input, so this is not worse than base. Because the panel now shows `high`, the user's pick of `none` is visibly deliberate, and the host drops it.",
  "impact": "Trigger: model default high, and a panel save that picks `none` and toggles routing or switches baseline. Outcome: the effort is not turned off; after the save the panel re-reads and shows `high` (or the new model's default). The workaround is to save the reasoning change alone.",
  "suggested_fix": "Covered by F-001's fix: route a touched Reasoning through the `reasoning` command, so it always chooses whatever the config PUT carries.",
  "evidence": "host.ts:686-693 (comment and rule: a change that re-sends the stored level with a model or routing change 'carries the level over like the model command'); settings.tsx:41 (the Reasoning select and the routing and baseline fields share one save). Base e30f44a23 host choice rule `config.reasoningEffort !== record.config.reasoningEffort`, which equally did not choose. Not executed.",
  "confidence": "high",
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-frontend-w1:FE-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "action.mutate({ path: path + '/commands/invoke', body: { expectedSessionVersion: control.advanceVersion(record.version), controller: binding,",
  "problem": "useReasoningInForce sends `POST /commands/invoke reasoning.show` from a useEffect, with no user action, whenever the panel is mounted under an active controller and the config version or the lease changes. Settings is always mounted. session-workspace.tsx renders `{settings}` inside a tab panel that is only `hidden={tab !== \"settings\"}`, and sessions.tsx:421 always passes `settings={<Settings record={record} control={control} />}`. So the read fires right after every claim and right after every config-version change (the header model switch, a panel save, any applied config command), even if the operator never opens the Settings tab. On the Hub this read is not free. session-operations.ts invoke calls `sessionCommand(... \"invoke-command\", b)`, which sets `row.pending` (commands.ts:16). `idleFence` then answers 409 `session-busy` ('An accepted operation is waiting for machine application') to every session route except `open` (index.ts:218), and also to submitMessage (sessions.ts:83) and the command invoke route (session-operations.ts:57). The fence holds until the machine reports application (events.ts:41-44). The panel's background read thus competes with the operator's own next action for the session's one pending slot.",
  "impact": "Trigger 1: the operator claims control in the session workspace (Settings tab not open) and sends a message before the machine has applied the automatic reasoning.show. Outcome: the send is refused with 409 session-busy, and the composer shows the error. Only the controller-renew loop in apps/hub-web treats session-busy as retryable (shared.tsx:81; it is the one `session-busy` hit in apps/hub-web/src), so the composer does not retry. Trigger 2: the operator switches the model in the header, waits for it to show as applied, and sends at once. The config version changed, so the effect fires a new read, and the send hits the fence for one more machine round trip. If the operator's request reaches the Hub first, the read is the one refused, and with the one-shot key it is never asked again (RR-102), so the panel's Save stays disabled. Either order breaks something. On origin/main, mounting Settings sent no request. The window is one Hub-to-machine-to-Hub round trip per claim and per config change. While the machine is disconnected, the read stays pending until delivery fails or the command expires (expiresAt 60 s, commands.ts:8). This last part was not traced to the end.",
  "suggested_fix": "Do not fire a fenced session command from a background effect. Options, best first: (a) read the level in force without a session command. settings-inspection.ts:118 already publishes the runtime's level as effective.reasoningEffort, so surface it on the session record or through a GET the Hub answers from the projection, with no row.pending. (b) Failing that, ask only when the operator is actually in Settings. Pass `visible={tab === 'settings'}` the way work.tsx passes `visible` to Commands, ask when the tab first becomes visible (or when the Reasoning field gets focus), and never while another operation of this tab is pending. In both cases, add a hub-web case: claim control with the Settings tab hidden, and assert that no /commands/invoke is sent.",
  "evidence": "Read at 921876592, not executed. reasoning-in-force.ts:37 (`const ready = control.active && binding !== null && entry?.availability === 'available' && catalogue.data !== undefined;`) and :38-46 (the effect: key `${configVersion}:${binding.controllerLeaseId}`, then action.mutate to /commands/invoke). Mount: sessions.tsx:421 (`settings={<Settings record={record} control={control} />}`). session-workspace.tsx:382-389 (`hidden={tab !== \"settings\"}` ... `{settings}`): rendered, only hidden. Hub: session-operations.ts:56-57 (`version(...)`, `idleFence(row);`) and :76 (`sessionCommand(..., \"invoke-command\", b)`). commands.ts:16 (`row.pending = { commandId: raw.commandId, operationId, kind, expectedAppliedVersion: row.record.version }`). guards.ts:31 (`export function idleFence(row: SessionRow): void { if (row.pending) fail(409, \"session-busy\", ...`). index.ts:218 (`if (![\"open\"].includes(p[4] ?? \"\")) idleFence(row);`). sessions.ts:50 (controllerMutation) and :83 (submitMessage) call idleFence. events.ts:41-44 (pending cleared only once application is observed). Client: `keryx ctx rg -n session-busy apps/hub-web/src` gives one hit, shared.tsx:81 (the renew loop). The new tests mount Settings without the workspace and claim on purpose, so they cannot see this.",
  "confidence": "medium",
  "location_class": "in-diff",
  "degradation_class": "behaviour-delta",
  "dedupe_key": "hub-panel-background-read-takes-session-pending-slot",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:38-46 (the only automatic, effect-driven /commands/invoke in apps/hub-web)",
    "apps/hub-web/src/features/remote/settings.tsx:57 (Commands.invoke: user-initiated, listed as checked, not affected)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:382-389 (Settings rendered in a hidden tab panel)",
    "apps/hub-web/src/features/remote/sessions.tsx:421 (Settings always mounted with the workspace)",
    "src/hub/remote-v2/commands.ts:16 (row.pending set by every session command)",
    "src/hub/remote-v2/guards.ts:31 (idleFence)",
    "src/hub/remote-v2/index.ts:218, src/hub/remote-v2/sessions.ts:50, :83, src/hub/remote-v2/session-operations.ts:57 (fenced routes)"
   ],
   "enumeration_method": "`keryx ctx rg -n \"useReasoningInForce|commands/invoke\" apps/hub-web/src` (two invoke sites: the hook's effect and Commands.invoke; only the hook fires without a user action) and `keryx ctx rg -n \"idleFence\\(\" src/hub/remote-v2 --all` (5 hits: the definition plus 4 fenced call sites)."
  },
  "reported_by": [
   "review-frontend"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-frontend-w1:FE-002",
  "reviewer": "review-frontend",
  "severity": "minor",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "}, [ready, binding, catalogue.data, configVersion, path, action, control, record.version]);",
  "problem": "Three of the effect's dependencies are fresh objects on every render. `binding` is the object literal `{controllerLeaseId, expectedControllerVersion}` that useController builds each render (shared.tsx). `control` is the object useController returns. `action` is the useMutation result, which @tanstack/react-query 5.105.0 rebuilds each render (`return { ...result, mutate, mutateAsync: result.mutate }`, useMutation.ts:240; only `mutate` is stable). useController also ticks `setNow` every 1000 ms, and it lives in the same component that renders `<Settings>` (sessions.tsx:343 and :421). So the effect body runs at least once a second for as long as the session view is open. The dependency array scopes nothing, and the mutable `asked` ref, set before the send and never cleared, is the only thing that stops a request per render.",
  "impact": "The cost falls on whoever fixes the one-shot read. RR-102, UX-001 and LY-003 all propose clearing `asked.current` when the read fails so that it is asked again. With these dependencies, that edit does not give one retry. It gives one /commands/invoke per render: at least 1 Hz, with no backoff, for as long as the Hub keeps refusing. Each attempt also takes the session's pending slot (FE-001), and that slot is the very thing that makes the next attempt fail with session-busy. Nothing in the hook or its tests warns of this.",
  "suggested_fix": "Depend on primitives: `binding?.controllerLeaseId`, `catalogue.data?.catalogueDigest`, `configVersion`, `path`, and `action.mutate`, which is stable. Read `control.advanceVersion` and `record.version` from a latest-value ref inside the effect, as useController already does with `latest`. Model the retry as state (`attempt`, `retryAt`) with a bounded backoff, not as a ref reset. Then a failed read is asked again a bounded number of times, and the effect runs only when its inputs change.",
  "evidence": "Read at 921876592. reasoning-in-force.ts:36 (`const binding = control.binding;`), :46 (the dependency array). shared.tsx useController: `const binding:Control['ControllerBinding']|null=active&&lease?{controllerLeaseId:lease.controllerLeaseId,expectedControllerVersion:lease.version}:null;` (a new literal each render), `useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);...},[])`, and `return{binding,active,claim,...}` (a new object each render). apps/hub-web/node_modules/@tanstack/react-query/src/useMutation.ts:240 `return { ...result, mutate, mutateAsync: result.mutate }`, :220 `const mutate = React.useCallback`. sessions.tsx:343 `const control = useController(record);`, :421 Settings rendered by the same component. Not executed.",
  "confidence": "high",
  "location_class": "in-diff",
  "reported_by": [
   "review-frontend"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-frontend-w1:FE-003",
  "reviewer": "review-frontend",
  "severity": "info",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": null,
  "quote": "setDraft({...draft,sessionVersion:record.version,configVersion:record.config.configVersion})}>{t('rebase')}",
  "problem": "The new contract, in the comment at settings.tsx:21 ('the panel starts from the level the next turn sends'), holds only while `draft.reasoningEffort` is null. The first pick, even a pick of the level already in force, makes it non-null. Nothing ever makes it null again. The save at settings.tsx:23 does not clear the draft (useDraft's `clear` is not used). The stale notice's 'Use current versions' copies the draft and updates only the two versions. useDraft keeps the draft in memory for the whole SPA session, across tab switches and navigation. After that first pick the selector shows the pick, not the level in force. Base behaved the same way for every draft field, so this is not a new kind of staleness. But it now contradicts the fix's own stated contract.",
  "impact": "No demonstrated wrong send at this head, so this is info. It is a design input for the owner's explicit-flag fix. Suppose the panel sends 'the operator touched reasoning' derived from `draft.reasoningEffort !== null`. Then after one pick, every later routing-only or baseline-only save from this panel sends 'chosen' with the old pick. For example, after a header model switch (a carry-over, so the new model's own default applies) or a `/reasoning` change made in another client, a routing-only save would choose the stale level again and override the level in force.",
  "suggested_fix": "When the save's receipt is applied, or when the operator presses 'Use current versions', reset `reasoningEffort` to null in the draft, so the selector follows the level in force again. Make the explicit flag mean 'changed in this edit', not 'ever changed in this tab'. Add a hub-web case: pick a level, save (applied), then a config-version change; assert the selector shows the newly read level in force and the next untouched save carries no choice.",
  "evidence": "Read at 921876592. settings.tsx:20 (the useDraft initial value has `reasoningEffort:null`), :22 (`draft.reasoningEffort??(inForce...)`), :23 (save; no clear afterwards), :41 (the rebase handler quoted, which keeps `...draft`). state/drafts.ts (an in-memory zustand store; the draft only goes away through `clear`/`clearAll`). The tests pick a level only once per test, and beforeEach calls `clearAll()`. Not executed.",
  "confidence": "medium",
  "location_class": "in-diff",
  "publication": "question",
  "reported_by": [
   "review-frontend"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-frontend-w2:F-001",
  "reviewer": "review-frontend",
  "severity": "minor",
  "file": "src/tui/settings-model.ts",
  "line": 111,
  "quote": "      return { scope: \"saved\", detail: \"set this session and saved\" };",
  "problem": "The session tier is worded for the readline/TUI `/reasoning`, which also writes the saved shell default. A native session reports source 'session' (native-runtime.ts reasoningEffort: `if (reasoningChosen()) return { effort: level, source: \"session\" }`) with neither envWinsOnRestart nor modelWinsOnRestart, so reasoningScope falls through to scope 'saved' and 'set this session and saved'. The native `reasoning` command only changes record.config and reasoningChosen (handlers.ts commit, host.ts applyConfig); nothing under src/session calls saveShellConfig for the level. The choice lives with the session, not in the shell config. This is the session-tier sibling of review-logic-w2:F-002 (model tier) and of the config tier that this round re-worded for native.",
  "impact": "Trigger: a native or Hub session where `reasoning low` was chosen; open the settings inspection rows (settings-inspection.ts buildSettingsRows). Outcome: the reasoning row shows scope 'saved' and claims the level is saved, when a new session starts again from its own starting level and the model default. No wrong request is sent; the row misstates the choice's lifetime and scope.",
  "suggested_fix": "Have the native snapshot say it is host-resolved (a flag on live.reasoning, shared with the fix for review-logic-w2:F-002) and give both the session and model tiers native wording: 'set this session; kept with the session, not saved'. Add a settings-model.test case for a native session choice that asserts scope 'session'.",
  "evidence": "settings-model.ts:108-111 at head; native-runtime.ts reasoningEffort (slice-02 lines 645-650); handlers.ts reasoning branch (commit changes record.config only); keryx ctx rg 'saveShellConfig' src/session shows no call from the reasoning command path. Read, not executed.",
  "confidence": "medium",
  "reported_by": [
   "review-frontend"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-highload-w1:F-001",
  "reviewer": "review-highload",
  "severity": "minor",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 42,
  "quote": "    asked.current = key;",
  "problem": "Pattern: Part F, no recovery after a failed call; Part A, a check-then-act guard committed before the outcome is known. useReasoningInForce sends `reasoning.show` at most once per `${configVersion}:${controllerLeaseId}` key. It writes the key into `asked` before the mutation settles, and nothing clears the key when the outcome is `rejected` or the request errors. The key leaves out the controller version (`expectedControllerVersion`) and the catalogue digest that the invoke carries, so a renewal or a catalogue refetch does not re-ask. A refused or failed first read therefore stays `known: false` until the config version or the lease id changes.",
  "impact": "Trigger: the first invoke is refused or fails while the operator holds control. Three concrete causes: (1) a controller-lease renewal lands between render and host processing, so the invoke's `controller` binding carries a stale `expectedControllerVersion` (useController keeps controllerLeaseId and bumps lease.version on renewal; shared.tsx:37); (2) the cached catalogue digest is stale; (3) a transient network error. Outcome: the Reasoning selector keeps showing 'The level in force is read once you control the session', and `Request configuration change` stays disabled (`reasoningEffort===null`). This lasts until a page reload, a config change from another surface, or the user picking a level by hand. Picking a level by hand is itself recorded as the session's reasoning choice whenever it differs from the level in force (host.ts applyConfig choosesReasoning). So to save an unrelated routing or model change, the operator can be forced to make a reasoning choice. No wrong level is sent; the effect is degradation and a forced choice.",
  "suggested_fix": "Commit the guard on success only. Clear `asked.current` when the mutation errors or the outcome is not `applied` (in `onSettled`, or an effect on `action.data?.status` / `action.error`). Retry under a bounded policy, for example up to 3 attempts with backoff, or once on the next controller-version change. Alternatively, add `binding.expectedControllerVersion` and `catalogue.data.catalogueDigest` to the key, so a renewal or a catalogue refresh re-asks. Add a case to remote-settings-reasoning.case.tsx: the first `/commands/invoke` returns a `rejected` outcome, the second an `applied` one; assert that the selector ends at the shown level and that Save is enabled.",
  "evidence": "Read at head 921876592: reasoning-in-force.ts:38-46 (the effect: `const key = `${configVersion}:${binding.controllerLeaseId}`;` at :40, `asked.current = key;` at :42 before `action.mutate(...)`, which carries `controller: binding` and `catalogueDigest`); :48 (known only when `shown.configVersion === configVersion`); :24 (the doc comment accepts `known: false` for 'a refused read' but says nothing about retrying); settings.tsx:20-23 (`reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null)`; save returns early on null) and :41 (Save disabled on `reasoningEffort===null`); shared.tsx:30-37 (binding = `{controllerLeaseId, expectedControllerVersion: lease.version}`; renewal changes version, not leaseId). The test file covers only the success path and the never-claimed path. Not executed (read-only lane).",
  "confidence": "medium",
  "dedupe_key": "hub-web-reasoning-show-one-shot-no-retry",
  "degradation_class": "behaviour-delta",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-highload-w1:F-002",
  "reviewer": "review-highload",
  "severity": "info",
  "file": "src/acp/server.ts",
  "line": 2680,
  "quote": "  const modelDefaultOwners = new Map<string, object>();",
  "problem": "Pattern: Part B, an in-process Map with no eviction. The new ACP cache keeps one owner object per distinct (providerId, modelId) for the server's lifetime. Through resolveSessionCapability's WeakMap, each owner retains that model's resolved ModelCapabilityProfile. The map is never trimmed when a session closes or its model changes.",
  "impact": "What grows it: each distinct model a client of this ACP server binds a session to. It is bounded by the models the operator actually selects, not by requests or sessions, and each entry is one profile object. It cannot exhaust memory at any realistic count, so this is info only. It is noted because the comment presents the map as a cache, and the next editor may key it on something that grows faster, such as a per-session binding.",
  "suggested_fix": "None needed. Optionally key the owner on the session (and drop it on session close), or cap the map (an LRU of about 32 models).",
  "evidence": "server.ts:2680-2697 (modelDefaultEffort: `modelDefaultOwners.set(key, owner)`, no delete anywhere: `grep -n modelDefaultOwners src/acp/server.ts` gives 3 lines, 2680/2691/2694); session-capability.ts:31 (`new WeakMap<object, { key, value }>` keyed on the owner, so a live owner keeps its profile).",
  "confidence": "high",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-highload-w1:F-003",
  "reviewer": "review-highload",
  "severity": "info",
  "file": "src/session/native-runtime.ts",
  "line": 321,
  "quote": "        : loadModelOwnDefaultEffort({ providerId: binding.actualProviderId, modelId: binding.actualModelId });",
  "problem": "Pattern: Part C, an uncached read of a large store on a repeated path. The heartbeat and providers-list cost from round 2 is gone. NativeSessionRuntime.reasoningEffort still loads the model's default with an uncached synchronous loadModelCapabilityProfile (reads and parses model-profiles.json, overlays the seed). It runs once per native turn (run, :434), once per config change (host.ts:671 levelInForce), once per `reasoning.show` (the Hub panel now sends one per config version per controlling tab) and once per settings snapshot. ACP got a stamp-keyed cache for the same value in this round; the native runtime did not.",
  "impact": "Per user action or per turn only. The store load (about 394 KB per ADR-0001) runs once more per native turn before the model call. That is negligible next to the provider round trip, and it is not on a timer or a fan-out. No failure mode under a concrete trigger, hence info. It is recorded so that the two hosts' caching stays in step.",
  "suggested_fix": "Optional: read it the way ACP now does, `modelOwnDefaultEffort(resolveSessionCapability(ownerFor(binding), { providerId: binding.actualProviderId, modelId: binding.actualModelId }).profile)`, with one owner per binding kept in the runtime.",
  "evidence": "native-runtime.ts:315-324 (reasoningEffort), :434 (run calls it per turn), :290 (lazy settings port); host.ts:671 (levelInForce per applyConfig); commands/reasoning.ts:31 (reasoning.show); reasoning-effort-turn.ts loadModelOwnDefaultEffort (direct `load(...)`, no cache); acp/server.ts:2688-2697 (ACP's cached counterpart).",
  "confidence": "high",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-highload-w2:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "file": "src/session/host.ts",
  "line": 693,
  "quote": "      const choosesReasoning = commandName === \"reasoning\" || (commandName === undefined && config.reasoningEffort !== levelInForce() && !carriesStoredLevel);",
  "problem": "Pattern: Part A, check-then-act / TOCTOU across two reads of the same derived state. The panel and the host each work out 'the level in force' at a different time. The Hub settings panel reads it once per `${configVersion}:${controllerLeaseId}` (reasoning-in-force.ts:40). With the reasoning selector untouched, the panel sends that value as `reasoningEffort` (settings.tsx:22). The host recomputes the level in force at apply time (host.ts:671, `options.runtime.reasoningEffort(record.config)`, an uncached store read) and treats any difference as an explicit choice (host.ts:693). Two state changes separate the panel's read from the host's apply without the panel re-reading. (1) The model's own default changes in model-profiles.json. That bumps no config version, so the panel's key does not change; the operator writes it with `--effort-default` (commands/routing.ts:265). (2) A queued panel save is suspended by a config change applied ahead of it and then reauthorized. The replacement keeps the original body, echoed level and baseline included (host.ts:1115 `{ ...original, ... expectedConfigVersion: record.config.configVersion ... }`), but the host now compares it with the level in force under the newer config. `carriesStoredLevel` covers neither case: it needs the echo to equal the stored starting level.",
  "impact": "Trigger A: a Hub panel is open on a native session (unchosen, model m with default `high`). The operator runs the model-profile edit, setting m's default to `low`. The user then saves an unrelated change, such as busy policy or the routing profile. The request carries `high`. The host sees `high` !== `low`, sets `reasoningChosen = true` and commits `high`. Trigger B, using only Hub actions: a header model switch to n (default `medium`) is queued while a turn runs, followed by a panel save that echoes m's `high`. The switch applies and the save is suspended. The user reauthorizes it and confirms the card, whose summary is the generic 'Change the session model, reasoning effort or routing'. The host compares `high` with n's `medium` and records a choice. Outcome in both cases: the session is pinned to a level the user never selected. It stops following the model's default, against the owner rule 'only explicit', and the pin is persisted, so it survives a host restart (host.ts:164). On a non-metered candidate there is no card at all. On a metered one, the card (host.ts:678, same comparison) asks the user to confirm a reasoning change they did not make. The RR-003 fix claims the opposite, 'a panel save that re-sends the level in force chooses nothing' (host.test.ts:583), and holds only when nothing changes between the read and the apply.",
  "suggested_fix": "Make the 'untouched' signal explicit, not inferred from equality with a recomputed value. Option 1 (smallest): have `reasoning.show` return a token for the decision inputs, such as the store stamp plus configVersion plus reasoningChosen (resolveSessionCapability already keys on a stamp). The panel echoes the token with an untouched level. The host treats the save as 'no choice' when the token matches, and as stale (re-read, rejected with stale-version) when it does not. Option 2: let ConfigChange carry `reasoningEffort: null`, or a separate `reasoningTouched: false`, when the selector was not touched. The host then keeps the stored level and never chooses. Either way, have reauthorization drop or re-validate an untouched echo instead of copying it (host.ts:1115). Add host tests: (a) panel-untouched save after `setModelCapabilityField(... 'low')` expects `persistedReasoningChosen(root)` false and the next request `low`; (b) the reauthorized-queued variant of 'panel-untouched'.",
  "evidence": "Read at head 921876592: host.ts:670-671 (levelInForce recomputed per applyConfig from record.config); :678 (metered gate compares request.reasoningEffort with levelInForce()); :690-693 (commandName undefined for a PUT /config; carriesStoredLevel requires config.reasoningEffort === record.config.reasoningEffort); :1107-1116 (reauthorize copies the original ConfigChange, reasoningEffort and baselineCandidateId included); :164 (reasoningChosen restored from disk). native-runtime.ts:315-323 (level in force = store default clamped, unless chosen). hub-web reasoning-in-force.ts:35-46 (read once per configVersion:leaseId, no store stamp); settings.tsx:22-23 (untouched draft sends inForce.effort). commands/routing.ts:265 (operator writer of reasoning.defaultEffort). The host tests cover only the no-change path (host.test.ts:583) and the reauthorized `reasoning` command, not a reauthorized direct config change. The interleavings are read from the code, not executed (read-only lane).",
  "confidence": "medium",
  "dedupe_key": "host-choice-rule-stale-level-in-force-echo",
  "degradation_class": "behaviour-delta",
  "class_scope": {
   "sites": [
    "src/session/host.ts:693",
    "src/session/host.ts:678",
    "src/session/host.ts:1115",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:40",
    "apps/hub-web/src/features/remote/settings.tsx:22"
   ],
   "enumeration_method": "keryx ctx rg 'levelInForce|reasoningEffort\\(' over src/session/host.ts and src/session/commands/reasoning.ts: one definition (:671) and two readers (:678, :693), plus reasoning.show (reasoning.ts:31), the panel's source. keryx ctx rg '\"ConfigChange\"' in host.ts: the one place a stored ConfigChange is rebuilt with a new version is :1115 (:175 restores it unchanged). keryx ctx rg 'reasoningEffort' over apps/hub-web/src: the two hub-web senders are settings.tsx:22-23 (echoes the level in force) and session-workspace.tsx:184 (echoes the stored level, which carriesStoredLevel covers, so it is not a member)."
  },
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-highload-w2:F-002",
  "reviewer": "review-highload",
  "severity": "info",
  "file": "src/session/host.ts",
  "line": 104,
  "quote": "  const reauthorizedCommandNames = new Map<string, string>();",
  "problem": "Pattern: Part B, an in-process map with no eviction that is also persisted. Every reauthorization of a queued config command adds an entry. Nothing deletes one, and persist() serialises the whole map into the session state file on every write (host.ts:290). It copies the pre-existing `configCommandNames` (host.ts:99), which also only grows.",
  "impact": "What grows it: reauthorizations of queued config commands over a session's life, a handful per user action at most. The cost is a few bytes per entry in a file that receipts and events already dominate. No failure under a concrete load, so info.",
  "suggested_fix": "Optional: delete the entry for an operation id once its queue item is applied, removed or denied, or drop entries older than the queue's retained items. Do the same for configCommandNames.",
  "evidence": "keryx ctx rg over host.ts for configCommandNames|reauthorizedCommandNames: set at :1114 and :1202, read at :105, :690, :719 and :1067; no delete. persist body at :290 carries `reauthorizedCommandNames: [...reauthorizedCommandNames]`.",
  "confidence": "high",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-highload-w2:F-003",
  "reviewer": "review-highload",
  "severity": "info",
  "file": "src/session/commands/settings-inspection.ts",
  "line": 56,
  "quote": "      reasoning: { effort: snapshot.reasoning.effort, source: snapshot.reasoning.source, envWinsOnRestart: snapshot.reasoning.envWinsOnRestart === true },",
  "problem": "Counterpart note (operator asked for counterpart verification). This round adds `modelWinsOnRestart` to SettingsSnapshot['reasoning'] (settings-model.ts:69) and sets it in readReasoning (settings-state.ts). The Hub inspection's `observed.reasoning` projection copies `envWinsOnRestart` and drops the new flag. The rows the inspection builds from the same snapshot do carry the wording, so the row and the structured field disagree for a readline/TUI-style snapshot with a model default.",
  "impact": "No load trigger. A consumer that reads `observed.reasoning`, not the row text, cannot tell that a session choice is lost on restart to the model's default. Native sessions pass their own `reasoning` (source `session` or `model`, never the flag), so the gap is limited to snapshots built by readReasoning.",
  "suggested_fix": "Project `modelWinsOnRestart: snapshot.reasoning.modelWinsOnRestart === true` alongside envWinsOnRestart, or document that the row is the only carrier.",
  "evidence": "settings-inspection.ts:56 (projection), :118 (effective now from snapshot.reasoning); settings-model.ts:69 (type adds modelWinsOnRestart) and :102 (row wording); settings-state.test.ts expects `modelWinsOnRestart: true` on the snapshot.",
  "confidence": "medium",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-layout-w1:LY-001",
  "reviewer": "review-layout",
  "severity": "info",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": null,
  "quote": "{reasoningEffort===null&&<option value=\"\" disabled>{t('reasoningInForceUnknown')}</option>}",
  "problem": "UNVERIFIED (no measurement). The new placeholder option puts a full sentence into a single-line native select: en 'The level in force is read once you control the session' (55 chars), ru 'Действующий уровень читается, когда вы управляете сессией' (57 chars). The select is extrinsically sized (`.hub-input { width: 100%; min-width: 0 }`, styles.css), so the box does not grow; a closed <select> renders its selected option on one line and clips what does not fit. The meaning-bearing half of the sentence ('once you control the session' / 'когда вы управляете сессией') is at the end, the part that is cut.",
  "impact": "An observer, or a controller while the read is pending or refused, sees a truncated fragment such as 'The level in force is read o…' / 'Действующий уровень чита…' in the Reasoning effort field and loses the instruction that tells them what to do. Estimated, both locales, at every supported width: desktop inspector column and the 320px viewport. Geometry is identical per locale (Rule 3 holds); only the visible text differs.",
  "suggested_fix": "Keep the option short (for example an em dash or 'Unknown' / 'Неизвестно') and move the sentence into the Field's existing `hint` prop (components/ui.tsx Field renders it as a wrapping <p> wired through aria-describedby), shown only while `reasoningEffort===null`. That wraps instead of clipping and stays announced to screen readers.",
  "evidence": "Reasoned box, not measured. Box chain: the panel renders in the session workspace's settings tab (sessions.tsx:421 -> session-workspace.tsx tabpanel `session-configuration`), the third grid column `grid-template-columns: 190px minmax(0, 1fr) 320px` (session-workspace.css:76; 310px at <=1279px, 360px at >=1600px). Inside: .hub-panel border 1+1, .hub-panel-body padding 14+14 (12+12 at <=767px), select border 1+1, padding-start 10px, `.hub-select:not([multiple]):not([size]) { padding-inline-end:2.5rem }` (styles.css:678-680). Text content box estimate: 320-2-28 = 290px select, 290-2-10-40 = 238px text at 13px (`.hub-input font-size: 13px`). At a 320px viewport (single column, .workspace-main padding 12px each side): 296-2-24 = 270px select, 270-52 = 218px text at 16px (the <=767px rule sets .hub-input to 16px). Estimated text widths (~6.5px/char at 13px, ~8px/char at 16px, Cyrillic wider): en ~358px / ~440px, ru ~390px / ~480px, i.e. roughly 55-65% visible at desktop and ~50% at 320px. What would settle it: mount Settings in Chromium (Playwright) at 1280px and 320px, en and ru, with routing unresolved so the placeholder is selected, and compare `canvas.measureText` of the option text in the select's computed font against the select's content-box width; or take a screenshot of the field. Tried: nothing could be run (exec_budget_s 0); apps/hub-web/package.json has only `\"test\": \"vitest run\"` (jsdom).",
  "confidence": "medium",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx (Reasoning effort select placeholder option)",
    "apps/hub-web/src/i18n/remote.en.ts reasoningInForceUnknown",
    "apps/hub-web/src/i18n/remote.ru.ts reasoningInForceUnknown"
   ],
   "enumeration_method": "Every rendered element the slice's apps/hub-web hunks add or resize: the diff of settings.tsx adds one <option> and one disabled condition; the i18n hunks add the one key it renders. No other sizing, spacing or overflow class changed in the slice's hub-web files."
  },
  "reported_by": [
   "review-layout"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-layout-w1:LY-002",
  "reviewer": "review-layout",
  "severity": "minor",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": null,
  "quote": "const inForce=useReasoningInForce(record,control);const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);",
  "problem": "Counterpart gap between the panel and host.applyConfig. When the operator leaves the reasoning field alone, the panel PUTs the level in force (the model's own default, e.g. `high`), not the session's stored starting level (`none`). The host does not count it as a choice (host.ts:693, the level equals levelInForce()), but it still commits it: `record.config = config` stores reasoningEffort `high`. The comment on settings.tsx:21 says 'a save that leaves it alone changes nothing'; it changes the stored starting level, which is the level the session falls back to whenever the model default no longer applies.",
  "impact": "Trigger: a Hub session started at `none` on a model with an operator default `high`; the operator opens Settings and saves a routing change without touching reasoning. Outcome 1: the stored level is now `high`, unchosen. A later header model switch (session-workspace.tsx:184 carries `record.config.reasoningEffort`) to a model with no default of its own sends `high` on every turn, where without the save it would have sent nothing — a metered cost increase nobody chose (owner decision 'Только явный'). Outcome 2: the header model switcher now lists only candidates whose reasoningEfforts include `high` (session-workspace.tsx:169-170 `item.reasoningEfforts.includes(record.config.reasoningEffort)`), so models that publish only `none`/`low` disappear from it after a save that was meant to change nothing.",
  "suggested_fix": "Keep the untouched save neutral: when `draft.reasoningEffort === null`, PUT `record.config.reasoningEffort` (the stored level), and have the host treat 'level equals the stored level' as carry-over (extend carriesStoredLevel to the no-model/no-routing-change case). Route a level the operator actually picks in the panel through the session's `reasoning` command (which always chooses, host.ts:686), or add an explicit chosen flag to ConfigChange, so picking `none` over an in-force `high` still turns effort off. Add a host.test case: model default high, untouched panel save with a routing change, then a model switch to a model with no default; expect no reasoning sent. And a hub-web case asserting the untouched PUT carries the stored level.",
  "evidence": "Read at 921876592, not executed. settings.tsx:22-23 (untouched -> inForce.effort is the PUT's reasoningEffort; the new case file asserts this: `expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ reasoningEffort: 'high' })`). host.ts:671 levelInForce(); host.ts:691-693 carriesStoredLevel is true only with a model or routing change, choosesReasoning false when the level equals levelInForce(); host.ts:695 commit `record.config = config` and host.ts:697 `record.config = config; record.version++` store the new level regardless of the choice. Fallback path: with reasoningChosen false and no model default, the config level is the sent tier (decideTurnReasoningEffort precedence, owner decision 1). Header switch: session-workspace.tsx:169-170 and :184. Enumeration of hub-web writers of the level: `keryx ctx rg -n --all reasoningEffort apps/hub-web/src` (settings save and header model switch are the only two PUTs).",
  "confidence": "medium",
  "location_class": "in-diff",
  "degradation_class": "behaviour-delta",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:22-23 (untouched save sends the in-force level)",
    "src/session/host.ts:691-697 (not a choice, but stored)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:169-170 (switcher filters on the stored level)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (switch carries the stored level)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all reasoningEffort apps/hub-web/src` (8 hits, 3 files) for every hub-web reader/writer of the level, plus the host's applyConfig commit path read in full (host.ts:664-697)."
  },
  "reported_by": [
   "review-layout"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-layout-w1:LY-003",
  "reviewer": "review-layout",
  "severity": "info",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "    if (asked.current === key) return;\n    asked.current = key;",
  "problem": "UNVERIFIED. The reasoning.show read is attempted once per `${configVersion}:${controllerLeaseId}` and the key is recorded before the request. If that one read is refused or fails (the hook's own doc lists 'a refused read' as a known:false case), nothing retries it until the config version or the lease changes. The panel then keeps the placeholder 'The level in force is read once you control the session' and a disabled Save while the operator does control the session.",
  "impact": "A controller can be left unable to save any settings change (routing, fallback, busy policy) — Save is gated on `reasoningEffort===null` — with copy that tells them to do something they have already done. Whether a read-only invoke is ever refused in practice (stale expectedSessionVersion during a busy turn, transient network) was not checked.",
  "suggested_fix": "Reset `asked.current` when the outcome is not applied (or on mutation error) so the next render retries, or expose a retry/refresh affordance; and let the Save path proceed with the stored level when the read fails (see LY-002). Adjust the placeholder copy for the controller case.",
  "evidence": "reasoning-in-force.ts: doc comment ('`known: false` while it is being read, or cannot be read (no controller, a refused read)'), the effect keyed on configVersion and controllerLeaseId, `shownLevel` returns undefined for any non-applied outcome. settings.tsx Save button `disabled={...||reasoningEffort===null}`. Not executed; the host's refusal conditions for a read-only invoke were not traced. This is outside the layout lens proper and is recorded for the frontend/logic lenses as a counterpart note.",
  "confidence": "low",
  "location_class": "in-diff",
  "publication": "question",
  "reported_by": [
   "review-layout"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-logic-w1:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "file": "src/session/host.ts",
  "line": 691,
  "quote": "      const carriesStoredLevel = config.reasoningEffort === record.config.reasoningEffort",
  "problem": "choosesReasoning is false whenever a direct config change keeps the stored level and also changes baseline or routing (carriesStoredLevel, host.ts:691-693); that shape is meant for the header model switch. The Hub panel sends level, baseline and routing in one PUT, so a panel save where the user picks `none` (stored `none`, in force `high` from the model default) and also toggles routing, edits candidates or changes the baseline has the header-switch shape. The explicit off is not recorded as a choice.",
  "impact": "Trigger: operator default `high` on the session model, untouched session (stored `none`); in the Hub panel pick `none`, tick 'Routing enabled', save and confirm the card. Outcome: applied, reasoningChosen stays false, every turn still sends `high`, and reasoning.show reads `high`. This is the RR-003 outcome (the panel cannot turn effort off) on a sibling input the round-3 fix left live. Host tests cover only level-only panel saves (host.test.ts:565, :583) and the header switch (:611).",
  "suggested_fix": "The payload cannot tell the two writers apart, so let the client say so. (a) When draft.reasoningEffort !== null (the user changed the select), send the level through the `reasoning` command, which always chooses, and the rest through the config PUT. Or (b) add an explicit choice marker to ConfigChange that only the panel's reasoning select sets and choosesReasoning honours. Add a host test: model default `high`, direct config { reasoningEffort: 'none', routing: <changed> }, confirm; the next request carries no reasoning.",
  "evidence": "Read at 921876592: host.ts:691-695 (carriesStoredLevel, choosesReasoning, commit). apps/hub-web/src/features/remote/settings.tsx:23 (save PUTs reasoningEffort, baselineCandidateId and routing together). session-workspace.tsx:181-184 (header switch PUTs the stored level with a new baseline/routing: the shape carriesStoredLevel was written for). host.ts:677-678 (a routing/baseline change always asks for confirmation, so the confirmed re-run of applyConfig evaluates the same expression). `keryx ctx rg -n \"carries|header|panel\" src/session/host.test.ts`: no test combines a panel level change with a routing or baseline change. Not executed.",
  "confidence": "medium",
  "class_scope": {
   "sites": [
    "src/session/host.ts:691 (carriesStoredLevel)",
    "src/session/host.ts:693 (choosesReasoning)",
    "apps/hub-web/src/features/remote/settings.tsx:23 (panel save: level + baseline + routing in one ConfigChange)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (header switch: stored level + new baseline/routing; correct to not choose)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n \"'/config'|\\\"/config\\\"|satisfies Control\\['ConfigChange'\\]\" apps/hub-web/src src/remote-control src/hub --glob '!*.test.ts'`: exactly two non-generated ConfigChange writers (settings.tsx save, session-workspace.tsx model switch). Command-named config writes (`reasoning`, `model`, routing commands) go through configCommandNames and never reach the shape inference."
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
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 22,
  "quote": "const inForce=useReasoningInForce(record,control);const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);",
  "problem": "An untouched reasoning select makes the panel PUT the level in force (e.g. the model default `high`), not the stored level. The host correctly does not count it as a choice, but applyConfig still commits config.reasoningEffort, so the stored starting level `none` becomes `high`. The comment says 'a save that leaves it alone changes nothing'; remote-settings-reasoning.case.tsx pins the PUT body `reasoningEffort: 'high'`.",
  "impact": "Trigger: model A has operator default `high`; the user saves the panel only to change busy policy; later the session moves to a model with no default of its own (header switch or `model` command, both carry the stored level), or the operator removes A's default. Outcome: turns send `high` (tier `config`) where they sent `none` before the save, and no metered confirmation is ever asked for the rise. Views agree with the wire, but nobody chose the new starting level. The header picker also starts filtering candidates by it (session-workspace.tsx:170).",
  "suggested_fix": "Keep the stored level when a direct save does not choose. In applyConfig, when commandName === undefined && !choosesReasoning && config.reasoningEffort === levelInForce(), commit { ...config, reasoningEffort: record.config.reasoningEffort }. Or have the panel send record.config.reasoningEffort while draft.reasoningEffort === null, and use the in-force level only for display. Add a host test: untouched save, then remove the model default; the next request carries no reasoning.",
  "evidence": "settings.tsx:22-23 at head; host.ts:693-697 (not chosen, but record.config = config); host.test.ts:583-599 (the untouched save of `high` is applied; the test never removes the default or switches to a default-less model); session-workspace.tsx:170 and :184 (the header carries record.config.reasoningEffort); native-runtime.ts:315-323 (unchosen with no model default sends the config level, tier `config`).",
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
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 42,
  "quote": "    asked.current = key;",
  "problem": "The read is marked asked before action.mutate, and it is retried only when configVersion or controllerLeaseId changes. Several refusals leave `shown` undefined with nothing to retry: a stale expectedSessionVersion while the session version moves, a stale catalogueDigest, a state outside idle|busy|paused, or a network error. The hook then answers known:false indefinitely and the panel's save stays disabled.",
  "impact": "Saving the panel did not depend on any read before this change. A controller holding the lease now sees 'The level in force is read once you control the session' and a disabled save until the panel remounts or control is re-claimed. The message is wrong in that state.",
  "suggested_fix": "Reset asked.current when the read settles without an applied outcome (action.isError, or outcome.status !== 'applied') so the effect retries. Or surface action.error with a retry. Add a remote-settings-reasoning case whose first invoke answers `rejected`.",
  "evidence": "reasoning-in-force.ts:38-48 at head (key = configVersion:leaseId; no reset path; shownLevel requires status 'applied'); settings.tsx:38-39 (save disabled while reasoningEffort === null). Not executed.",
  "confidence": "medium",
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
  "file": "src/harness/provider/compat/reasoning-effort-wire.ts",
  "line": 74,
  "quote": "    const key = wire.ok ? wire.path[0]! : EFFORT_REQUEST_PARAM_KEYS.find((name) => carriesEffort(requestParams, name));",
  "problem": "With a usable wire only the wire's head key counts as an override. A profile wire `reasoning_effort` plus requestParams `reasoning: { effort: 'high' }` reports 'sent <level>', while the body carries both fields.",
  "impact": "The report names one of two efforts on the wire. The config is narrow, and no built-in preset uses it.",
  "suggested_fix": "Optionally test every EFFORT_REQUEST_PARAM_KEYS entry with carriesEffort, wire or not, and report overridden (or 'also sets') when another effort key is present.",
  "evidence": "reasoning-effort-wire.ts:71-82 at head; the merge writes every writable requestParams key (isWritableCompatPayloadKey).",
  "confidence": "medium",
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
  "file": "src/harness/routing/reasoning-effort-turn.ts",
  "line": 64,
  "quote": "    return distance < 0 || (distance === 0 && rank < closest) ? rank : closest;",
  "problem": "nearestPublishedLevel ranks `none` as `off` (rank 0) on the same scale as real levels and breaks a tie to the lower rank. The production Hub candidate publishes ['none','low','medium','high'] (hub-machine/production.ts:76), so a model default of `minimal` (rank 1) is 1 away from both `off` and `low` and resolves to `off`. The same holds for `low` on a ['none','high'] candidate. A model whose own default asks for reasoning is clamped to no reasoning, although a published level that reasons exists.",
  "impact": "Trigger: `keryx routing profile set <p>/<m> --effort-default minimal` (the CLI enum allows minimal, command-registry.ts:1910), or a measured or reported default of minimal, on the model of a Hub session that has not chosen. Outcome: NativeSessionRuntime.reasoningEffort returns { effort: 'off', source: 'model' }, the native turn sends no effort, and reasoning.show, the Hub panel, observed.reasoning and effective.reasoningEffort all show `none` attributed to the model's own default, which is not that model's default. No test covers a tie with off.",
  "suggested_fix": "Clamp a non-off default among the published levels that reason. Fall back to off only when no other level is published. In nearestPublishedLevel, when level !== 'off', drop rank 0 from `ranks` unless it is the only one. Add tests nearestPublishedLevel('minimal', ['none','low','medium','high']) === 'low' and nearestPublishedLevel('low', ['none','high']) === 'high'.",
  "evidence": "reasoning-effort-turn.ts:55-67 at head (ranks map none->off, tie to lower). REASONING_EFFORT_LEVELS = ['off','minimal','low','medium','high','xhigh','max'] (src/lib/reasoning-effort.ts:18). hub-machine/production.ts:76 publishes ['none','low','medium','high']. native-runtime.ts:322 applies the clamp to the model default. reasoning-effort-turn.test.ts covers only medium between low/high and high with only none. Read, not executed.",
  "confidence": "high",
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
  "severity": "minor",
  "file": "src/tui/settings-model.ts",
  "line": 113,
  "quote": "      return { scope: \"session\", detail: \"this model's own default; a choice here lasts this session, the model's default wins again after a restart\" };",
  "problem": "An unchosen native session whose model has a default reports source 'model' (native-runtime.ts:322), and readReasoning passes it through as given. reasoningScope words that tier with the readline/TUI restart semantics: a choice lasts this session, and the model default wins again after a restart. On the native host, a reasoning command choice is persisted (reasoningChosen) and a restarted host restores it and keeps sending it. This is a sibling of review-architecture-w2:F-001: the config tier got native wording, the model tier did not.",
  "impact": "Trigger: an operator default `high` on a Hub session's model, never chosen; read the session's settings inspection rows (settings-inspection.ts:123). Outcome: the row tells the controller that a choice does not survive a restart. After `reasoning low` and a host restart, `low` is still sent. The branch's own restart test proves it. The wording misstates the choice's lifetime, which is the class of round-2 review-degradation-w1:F-001 (minor). No wrong request is sent.",
  "suggested_fix": "Let the native host mark its snapshot, for example reasoning: { ..., persistsWithSession: true } from NativeSessionRuntime.reasoningEffort, or a native flag in LiveSettings. In reasoningScope, word the model tier for it as 'this model's own default; the session's reasoning command overrides it and the choice is kept with the session'. Extend host.test 'the Hub settings inspection shows the level a native turn sends' to assert that the reasoning row's detail makes no restart claim.",
  "evidence": "settings-model.ts:106-123 at head. settings-state.ts readReasoning `if (live.reasoning !== undefined) return live.reasoning;`. native-runtime.ts:315-323 (source model when unchosen with a default). native-services-production.ts:132 passes options.reasoning() into loadSettingsSnapshot. settings-inspection.ts:123 publishes buildSettingsRows(snapshot). host.test 'a restarted host reads the persisted choice back' (the choice survives dispose and reopen). Read, not executed.",
  "confidence": "medium",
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
  "location_class": "pr-process",
  "file": null,
  "line": null,
  "quote": null,
  "problem": "The reviewer payloads/review-logic-w2.json carries review_context.requirements.acceptance_criteria with the AC6/AC7 text from before cfb1dbaf3. AC6 names `reasoningEffortSupport(profile, requested)` and verifies with `bun test src/harness/routing/reasoning-effort-support.test.ts`. AC7 says 'using `reasoningEffortSupport`'. acceptance-criteria.md at head (lines 21-22) holds the rewritten text and the new AC6 exec targets.",
  "impact": "A reviewer judging Stage 1 from the payload, as the reviewer-input contract allows, judges AC6/AC7 against a function that no longer exists and an exec target the rewrite replaced. The other w2 payloads were built the same way (same size, same 19:46 timestamp), so they likely carry the same copy (not checked).",
  "suggested_fix": "Rebuild review_context.requirements.acceptance_criteria from acceptance-criteria.md at the round head when assembling payloads, and treat the file as the source when the two differ.",
  "evidence": "payloads/review-logic-w2.json review_context.requirements.acceptance_criteria AC6/AC7 entries vs .metaproject/flows/550-.../acceptance-criteria.md:21-22 at head.",
  "confidence": "high",
  "publication": "omit",
  "reported_by": [
   "review-logic"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-performance-w1:F-001",
  "reviewer": "review-performance",
  "severity": "minor",
  "file": "src/session/native-runtime.ts",
  "line": null,
  "quote": ": loadModelOwnDefaultEffort({ providerId: binding.actualProviderId, modelId: binding.actualModelId });",
  "problem": "T15 made the native turn decide its own effort: native-runtime.ts:434 `reasoningEffort: this.reasoningEffort(snapshot.config, snapshot.effectiveCandidateId).effort, reasoningEffortSource: \"session\"`. While the session has not chosen, `reasoningEffort` runs `loadModelOwnDefaultEffort(...)` (native-runtime.ts:321). That is loadModelCapabilityProfile → loadModelProfiles (model-profile.ts:719-722): a synchronous, uncached read and parse of the whole store, with seed overlay and account aliases. The loop still loads the store once per turn for its context window (agent.ts:2709, owner = a fresh deps object per turn). So a native turn went from one full store load (round 2) to two. The same method also runs uncached on reasoning.show, the settings snapshot and host.ts:671 `levelInForce`. In this same round, T16 gave ACP's identical read a stamp-keyed cache (server.ts:2688-2698).",
  "impact": "Reasoned count, not measured: one extra full-store parse (about 394 KB per ADR-0001) per native/Hub turn, and one per reasoning.show, settings snapshot or config change, on the event loop of a keryx serve process that can host several sessions. Small next to a model call, so not a bottleneck. It is redundant blocking I/O where the codebase already has the cache.",
  "suggested_fix": "Read the default through resolveSessionCapability's stamp-keyed cache, as ACP now does. Use one stable owner per binding (the binding object, or a per-model owner map): `modelOwnDefaultEffort(resolveSessionCapability(binding, { providerId: binding.actualProviderId, modelId: binding.actualModelId }).profile)`. The turn, reasoning.show, the settings snapshot and levelInForce then cost one statSync while the store is unchanged. Optionally pin it with a loadModelCapabilityProfile spy, like the ACP load-count test.",
  "evidence": "Read at 921876592: native-runtime.ts:315-324 (reasoningEffort, uncached loadModelOwnDefaultEffort at :321), :434 (per-turn call in run), :290 (settings thunk); host.ts:671 (levelInForce → options.runtime.reasoningEffort); session/commands/reasoning.ts:31; reasoning-effort-turn.ts loadModelOwnDefaultEffort (no cache); model-capability-resolve.ts:288-302 and model-profile.ts:719-722 (a full store load per call); agent.ts:2702-2710 (the loop's per-turn load keyed on deps); session-capability.ts:31-73 (the stamp-keyed WeakMap cache ACP now uses). Round 2 at e30f44a23 (git show, read into scratchpad): the turn passed the config level and let the loop place the default; reasoningEffort was not on the turn path. Callers of the uncached read, from `keryx ctx rg --all -n \"loadModelOwnDefaultEffort\\(|runtime\\.reasoningEffort\\(|this\\.reasoningEffort\\(|\\.ownDefault\\(\\)\" src apps` (non-test): native-runtime.ts:290, :321, :434; session/commands/reasoning.ts:31; host.ts:671; reasoning-report.ts:83; shell.ts:3427; tui-shell.ts:9552; settings-state.ts:54. Only the native ones are per turn; the rest are per user command or snapshot. Not executed.",
  "confidence": "high",
  "dedupe_key": "native-reasoning-effort-uncached-store-load-per-turn",
  "degradation_class": "performance",
  "class_scope": {
   "sites": [
    "src/session/native-runtime.ts:321 (the uncached load, the cause)",
    "src/session/native-runtime.ts:434 (per native turn)",
    "src/session/native-runtime.ts:290 (settings snapshot thunk)",
    "src/session/commands/reasoning.ts:31 (reasoning.show)",
    "src/session/host.ts:671 (levelInForce, once per config change)",
    "src/tui/settings-state.ts:54 (TUI snapshot: prior review-performance-w2:F-002, open)",
    "src/acp/server.ts:2697 (ACP: cached this round, correct)"
   ],
   "enumeration_method": "keryx ctx rg --all over src and apps (non-test) for loadModelOwnDefaultEffort(, runtime.reasoningEffort(, this.reasoningEffort( and .ownDefault(): 10 hits in 8 files, each followed to its trigger. Only ACP reads through resolveSessionCapability."
  },
  "reported_by": [
   "review-performance"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-regression-w1:RR-101",
  "reviewer": "review-regression",
  "severity": "major",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "      const carriesStoredLevel = config.reasoningEffort === record.config.reasoningEffort\n        && (config.baselineCandidateId !== record.config.baselineCandidateId || canonicalDigest(config.routing) !== canonicalDigest(record.config.routing));",
  "problem": "This is the remainder of RR-003. The T15 fix in src/session/host.ts applyConfig is `choosesReasoning = commandName === \"reasoning\" || (commandName === undefined && config.reasoningEffort !== levelInForce() && !carriesStoredLevel)`. It closes RR-003's exact trigger: a panel save of `none` alone over a model default of `high` now chooses. The new `carriesStoredLevel` exception treats any direct config change whose level equals the stored starting level and that also changes the baseline model or routing as the Hub header's model switch, and never as a choice. The changed settings panel (apps/hub-web/src/features/remote/settings.tsx, via useReasoningInForce) now shows the level in force, `high`. An operator who picks `none` there and also changes the baseline model or toggles routing in the same save sends a ConfigChange of exactly that shape. The host cannot tell it from the header switch, so the explicit `none` is not recorded and reasoningChosen stays false.",
  "impact": "Trigger: a Hub native session that has not chosen a level, stored config level `none` (the start level from sessions.ts:44), and an operator default `keryx routing profile set <p>/<m> --effort-default high` for the model the turn will use. In the Hub settings panel the operator picks Reasoning effort `none`, also changes the baseline model (or the routing toggle, profile or candidates), and saves. Outcome: the save applies and record.config.reasoningEffort stays `none`, but reasoningChosen stays false. Every later turn sends the model's default (`high`, clamped to the candidate's levels) instead of no effort, and the panel's next reasoning.show read shows `high` again. On origin/main the same save sent no effort. This is the RR-003 outcome (the panel cannot turn effort off) at a sibling path the fix's own heuristic created.",
  "suggested_fix": "Stop inferring intent from the level's value. Either have the Hub header's model switch (apps/hub-web/src/features/remote/session-workspace.tsx:184) go through a named command that carries the level and never chooses (configCommandNames set, like the `model` command), and drop carriesStoredLevel so that a direct config change chooses exactly when it changes the level in force. Or have the settings panel send a user-changed reasoning level as the `reasoning` command, which always chooses. Add a host.test case: model default `high`, stored `none`, a direct ConfigChange {baselineCandidateId: other, reasoningEffort: \"none\"} that the panel would send after the user picked `none`. The next request must carry no reasoning.",
  "evidence": "Read at head 921876592: src/session/host.ts:671 (levelInForce from options.runtime.reasoningEffort(record.config)), :686-689 (comment: the header switch 're-sends the stored level'), :691-693 (carriesStoredLevel and choosesReasoning), :694-695 (commit sets reasoningChosen only when choosesReasoning). apps/hub-web/src/features/remote/settings.tsx:20-23 (the draft starts at null and reasoningEffort = draft ?? inForce; save sends `reasoningEffort` together with the draft's baselineCandidateId and routing in one ConfigChange). apps/hub-web/src/features/remote/session-workspace.tsx:184 (the header switch sends `reasoningEffort: record.config.reasoningEffort` in a ConfigChange, the case carriesStoredLevel was written for). src/session/native-runtime.ts reasoningEffort: an unchosen session gets decideTurnReasoningEffort({ source: \"config\", modelDefault, allowed }), so the model default outranks the stored `none`. The new host.test cases and remote-settings-reasoning.case.tsx cover the panel picking `none` with no other change, never with a model or routing change. Not executed (read-only lane).",
  "confidence": "medium",
  "dedupe_key": "hub-panel-explicit-level-equal-to-stored-not-chosen",
  "degradation_class": "behaviour-delta",
  "class_scope": {
   "sites": [
    "src/session/host.ts:691 (carriesStoredLevel: the heuristic that misreads the panel save)",
    "src/session/host.ts:693 (choosesReasoning)",
    "apps/hub-web/src/features/remote/settings.tsx:23 (save: a level the user picked and a model/routing change in one ConfigChange)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (header model switch: the correct carry-over case; listed as checked)",
    "src/session/host.ts:1201-1205 (the `reasoning` and model commands reach applyConfig with a command name, so they are not affected; listed as checked)"
   ],
   "enumeration_method": "`keryx ctx rg -n \"config\\.reasoningEffort|reasoningEffort\\b\" apps/hub-web/src/features/remote` plus reading host.ts:1199-1205: every writer that reaches host.applyConfig. Those with no command name are the settings-panel save (settings.tsx:23) and the header model switch (session-workspace.tsx:184). Those with a command name are the `reasoning`, model and routing commands. Only the panel save can carry a level the user picked, and that save is the one carriesStoredLevel misreads when it also changes the model or routing."
  },
  "reported_by": [
   "review-regression"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-regression-w1:RR-102",
  "reviewer": "review-regression",
  "severity": "major",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": null,
  "quote": "    if (asked.current === key) return;\n    asked.current = key;",
  "problem": "The T15 change makes the Hub settings panel's Save depend on one `reasoning.show` read. In apps/hub-web/src/features/remote/settings.tsx, `save()` returns early and the Save button is disabled while `reasoningEffort === null`. The draft now starts at `reasoningEffort: null`, and `reasoningEffort = draft.reasoningEffort ?? (inForce.known ? inForce.effort : null)`. useReasoningInForce asks `reasoning.show` exactly once per `${configVersion}:${controllerLeaseId}`, and it records the key before it sends. useRemoteAction has `retry: false`. When that one invoke is refused or fails, `shown` stays undefined and the hook returns `{ known: false }` for the rest of that config version and lease. Refusals include 409 stale-version (guards.ts `version(actual, expected)` is an exact compare, and the expectedSessionVersion was read from a record that a busy session can move), machine-offline, and a 5xx or transport error. Nothing asks again: a version rebase, a lease renewal and a state change all keep the same key.",
  "impact": "Trigger: an operator claims control of a Hub native session whose catalogue publishes `reasoning.show` (every native session: src/session/commands/reasoning.ts:24-27), and that single read is refused or lost. Examples: the session's version moves between the panel's render and the POST while a turn runs, or the machine drops for a moment. Outcome: the Reasoning selector shows 'The level in force is read once you control the session' while the operator holds control, and 'Request configuration change' stays disabled. A baseline-model or routing change that saved on origin/main and at e30f44a23 cannot be saved. The ways out are to release and re-claim (a new lease id makes a new key) or to pick a reasoning level by hand. A hand-picked level that differs from the unseen level in force is recorded as the session's explicit choice (host.ts:693). That pins the effort and overrides the model default the operator never meant to touch.",
  "suggested_fix": "Ask again when the read did not produce a level. Clear `asked.current` in the mutation's onError, and when the outcome is rejected (for example `if (action.isError || observed rejected) asked.current = undefined`), with a bounded backoff. Also key the effect on record.version, or ask again when the panel's 'Use current versions' rebase runs. As a fallback, let Save go ahead for a change that does not touch reasoning by sending the stored `record.config.reasoningEffort` together with the model or routing change. The host already carries that over without choosing (carriesStoredLevel). Add a case to remote-settings-reasoning.case.tsx: /commands/invoke answers 409 once and then succeeds. The selector must reach the level in force and Save must enable without a re-claim.",
  "evidence": "Read at head 921876592: apps/hub-web/src/features/remote/reasoning-in-force.ts:36-46 (ready gate; the key is `${configVersion}:${binding.controllerLeaseId}`; `asked.current = key` is set before `action.mutate`; no onError reset), :47-48 (`{ known: false }` unless a shown level matches the config version). apps/hub-web/src/features/remote/settings.tsx:20-23 (draft reasoningEffort null; `save(){if(!control.binding||reasoningEffort===null)return;`) and :41 (`...||reasoningEffort===null} onClick={save}`). apps/hub-web/src/api/remote-hooks.ts:26-43 (useRemoteAction: `retry: false`). src/hub/remote-v2/guards.ts:22 (`version(actual, expected)`: exact compare, 409 stale-version). apps/hub-web/src/features/remote/shared.tsx:112-117 (advanceVersion falls back to the caller's base, so a moved record is sent stale). Base side (slice-01 '-' line): the draft started from `record.config.reasoningEffort` and save had no reasoning gate. The new test file covers only the success path and the never-claimed state. The graph has no edge for the hub-web -> Hub HTTP -> host path; I traced it by reading code. Not executed.",
  "confidence": "medium",
  "dedupe_key": "hub-panel-save-gated-on-one-shot-reasoning-show",
  "degradation_class": "behaviour-delta",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:42 (one-shot ask, key set before the send, never cleared)",
    "apps/hub-web/src/features/remote/settings.tsx:23 (save refuses while reasoningEffort is null)",
    "apps/hub-web/src/features/remote/settings.tsx:41 (Save button disabled while reasoningEffort is null)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (header model switch: does not use useReasoningInForce, unaffected; listed as checked)"
   ],
   "enumeration_method": "`keryx ctx rg -n useReasoningInForce apps/hub-web/src` (one caller, Settings) plus every `reasoningEffort===null` gate in settings.tsx (save and the button). The other config writer, the header switch, was read and does not depend on the read."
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
  "reviewer": "review-security-code",
  "severity": "info",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "      || (request.reasoningEffort !== levelInForce() && routing.availability().candidates.some((candidate) => config.routing.candidateIds.includes(candidate.candidateId) && candidate.costClass === \"metered\")))) {",
  "problem": "The Hub settings panel now starts from the level in force (reasoning.show), e.g. the model default `high`, so an untouched save PUTs `reasoningEffort: \"high\"`. The metered gate compares it with levelInForce() (`high`) and asks for nothing, and the commit stores `high` as record.config.reasoningEffort (still unchosen; host.test.ts:590 pins this: applied, no card, reasoningChosen false). The stored level was `none`. A native turn falls back to the config level when the model has no default (decideTurnReasoningEffort, source `config`), so a later loss of the model default makes the session send `high` on a metered candidate under a level that never passed the cost confirmation.",
  "impact": "No attacker: the actor is the authorized controller, who saw `high` in the selector. Trigger: an untouched panel save on a metered session whose model default is `high`, then the model default disappears (a profile-store edit or a measured-layer change; no unset API was found for the operator layer). Outcome: turns send `high` instead of `none`, with no metered-change card. While the default exists, the wire does not change.",
  "suggested_fix": "Optional. Either send the stored level when the user left the selector alone (a change the host already treats as no choice), or have the gate also ask when a change raises the stored fallback level on a metered candidate. Settle by owner ruling: is the stored fallback level part of the cost consent?",
  "evidence": "Read at 921876592: host.ts:671 (levelInForce from options.runtime.reasoningEffort(record.config)), :678 (the only metered gate; enumerated with `keryx ctx rg -n --all metered src/session src/hub/remote-v2 --glob '!*.test.ts'`), :693-697 (commit writes config; choosesReasoning false when the level equals the in-force one); native-runtime.ts:315-323 (unchosen: model default, else the config level, tier `config`); settings.tsx (slice-01: draft reasoningEffort null, save sends `reasoningEffort` = in-force level); host.test.ts:583-601 ('a panel save that re-sends the level in force chooses nothing': applied without a card, reasoningChosen false). `keryx ctx rg \"unsetModelCapabilityField|clearModelCapabilityField|export function (unset|clear|remove)\\w*Capability\" src/harness/routing`: no matches.",
  "confidence": "medium",
  "publication": "question",
  "reported_by": [
   "review-security-code"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-security-code-w2:F-001",
  "reviewer": "review-security-code",
  "severity": "major",
  "file": "src/session/host.ts",
  "line": null,
  "quote": "    const levelInForce = () => { if (inForce === undefined) { const { effort } = options.runtime.reasoningEffort(record.config); inForce = effort === \"off\" ? \"none\" : effort; } return inForce; };",
  "problem": "levelInForce() resolves the level in force with no candidate argument, i.e. on the baseline candidate (native-runtime.ts:315 `candidateId: string = config.baselineCandidateId`). A routed native turn sends `this.reasoningEffort(snapshot.config, snapshot.effectiveCandidateId)` (native-runtime.ts:434). Unchosen, that is each candidate's own clamped model default, or the stored config level when the candidate has none. The metered gate (host.ts:678 `request.reasoningEffort !== levelInForce() && ... costClass === \"metered\"`) and the choice rule (host.ts:693) therefore see only the baseline's change.",
  "impact": "No attacker: the actor is the authorized controller. Trigger: a Hub-machine session with routing enabled over two allowed metered candidates (production.ts:47-64 adds them, copied from the metered baseline, and production wires the classifier). Baseline model m has reasoning.defaultEffort `high`, candidate n has none, and the config is `none`, unchosen (n sends no effort). (a) `reasoning high`: host.ts:1199-1205 routes it to applyConfig, the gate sees `high` == m's in-force `high` and asks nothing, and the command chooses `high`, so every turn routed to n now sends `high`. (b) The Hub panel (it starts from reasoning.show, i.e. m's `high`) saves `high`: no card, unchosen, and the stored fallback becomes `high`, so n again goes from none to `high`. Outcome: a higher effort, and cost, on a metered candidate with no metered-change confirmation. On e30f44a23 and base the gate compared with record.config.reasoningEffort (`none`) and asked in both cases, so this round's fix introduced the gap.",
  "suggested_fix": "Measure the change per metered candidate a turn may use: for each metered c in {config.baselineCandidateId} ∪ config.routing.candidateIds, compare runtime.reasoningEffort(record.config, c) with the level c gets after the change (the request's level when it will be chosen; otherwise c's model default, else the new stored level), and require the confirmation when any of them changes. Make the choice rule at :693 use the same per-candidate comparison, or document that it is baseline-only. Add host.test cases with routing enabled, two metered candidates and a default only on the baseline: `reasoning high` and a panel save of `high` must both return confirmation-required.",
  "evidence": "Read at 921876592: host.ts:670-671 (levelInForce, no candidate), :677-679 (the gate), :690-695 (the choice rule), :1199-1205 (the reasoning command becomes a ConfigChange with baseline and routing unchanged); native-runtime.ts:315-323 (per-candidate decision; with no model default the `config` tier returns the stored level) and :434 (turn uses snapshot.effectiveCandidateId); routing.ts:23-45 (with routing.enabled, select() returns any classified candidate in routing.candidateIds); production.ts:47-64 (additional allowed candidates, metered like the baseline) and native-runtime-production.ts:189 (nativeClassifier wired). The tests do not cover it: host.test.ts's two-candidate cases (twoCandidates/onlyCandidate) all run with routing.enabled false. Not executed (read-only, exec budget 0).",
  "confidence": "medium",
  "dedupe_key": "metered-gate-baseline-only-level-in-force",
  "class_scope": {
   "sites": [
    "src/session/host.ts:671 (levelInForce: baseline candidate only)",
    "src/session/host.ts:678 (metered-change gate: the only one)",
    "src/session/host.ts:693 (choosesReasoning: baseline-only comparison decides whether a panel save chooses)",
    "src/session/commands/reasoning.ts:31 (reasoning.show: baseline-only view, known review-logic-w1:F-004, listed as checked, not a consent gate)",
    "src/session/native-runtime.ts:434 (the turn: effective candidate, correct)"
   ],
   "enumeration_method": "`keryx ctx rg -n \"levelInForce\\(|runtime\\.reasoningEffort\\(|\\.reasoningEffort\\(snapshot|costClass === \\\"metered\\\"\" src --glob '!*.test.ts'`: 5 hits, all listed. Wave 1's `keryx ctx rg -n --all metered src/session src/hub/remote-v2 --glob '!*.test.ts'` found host.ts:678 as the only metered gate."
  },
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
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": null,
  "quote": "  renderPanel();\n  expect(screen.getByLabelText('Reasoning effort')).toHaveValue('');\n  expect(screen.getByRole('button', { name: 'Request configuration change' })).toBeDisabled();",
  "problem": "The test 'until the level in force is read, the panel names none and cannot save' is meant to pin the RR-003 guard: a controller must not save until the session's `reasoning.show` has answered. It never reaches that state. It renders the panel without claiming control and asserts synchronously, before any query resolves. At that moment the save button's disabled expression (settings.tsx:41) is already true through earlier disjuncts: `!control.active` (no claim) and `!candidate?.available` (the routing query has not answered). The select's value is '' only because the catalogue query has not answered either. The new `reasoningEffort===null` disjunct on the button and the `reasoningEffort===null` early return in `save()` (settings.tsx:23) are therefore never the reason for what the test asserts. The other two tests in the file answer `reasoning.show` immediately, with the current configVersion, so none of the three drives the window between claiming and the answer. The freshness gate in useReasoningInForce, `shown.configVersion === configVersion` (reasoning-in-force.ts:48), is not driven either: every fixture answer carries `record.config.configVersion`. This test asserts only falsy state, with no positive artifact that the path it names ran.",
  "impact": "Suppose the null guards regress, for example the disjunct is dropped from `disabled`, or `save` falls back to `record.config.reasoningEffort`. A controller who saves in the window after the claim and before `reasoning.show` answers would then PUT the config's starting level. That is the RR-003 outcome this fix exists to prevent: the panel re-sends `none` and the model default keeps deciding, or an explicit off is lost. All three tests stay green. The same holds for a stale `reasoning.show` answer from the previous config version being shown as the level in force.",
  "suggested_fix": "Rewrite the third test to reach the state it names. Claim control, let `/routing` and `/commands` answer, and hold `/commands/invoke` on a deferred promise. Then assert one positive artifact that the panel is otherwise ready, such as the `none`/`low`/`high` options being present or the invoke call being recorded. Then assert the select shows the unknown placeholder and the save button is disabled. Resolve the promise and assert the button becomes enabled. Add a case where `/commands/invoke` answers `{ effort: 'high', configVersion: record.config.configVersion - 1 }` and assert the select stays on the placeholder and the save stays disabled.",
  "evidence": "Read at head 921876592. apps/hub-web/src/features/remote/settings.tsx:41: the save button's `disabled={!control.active||stale||action.isPending||!candidate?.available||draft.routing.candidateIds.length===0||reasoningEffort===null}`. settings.tsx:23: `function save(){if(!control.binding||reasoningEffort===null)return;...`. reasoning-in-force.ts:47-48: the config fallback when the catalogue has no `reasoning.show`, and `shown !== undefined && shown.configVersion === configVersion ? ... : { known: false }`. In the case file, the fetch mock answers every invoke with `shown` (configVersion = record.config.configVersion). The third test makes no claim and has no await before its two assertions. Not executed: the lane is read-only. Mutants M3-HUB-1, M3-HUB-2 and M3-HUB-3 below would settle survival.",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:41 (disabled `||reasoningEffort===null`)",
    "apps/hub-web/src/features/remote/settings.tsx:23 (save() null guard)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:48 (configVersion freshness)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:47 (no reasoning.show -> config level; driven indirectly by remote-settings.case.tsx, whose /commands answers {} and whose save must become enabled)"
   ],
   "enumeration_method": "I read every branch that reasoning-in-force.ts and the settings.tsx hunk add (shownLevel validation, ready, asked de-dupe, catalogue fallback, freshness, the null guards). For each, I checked the fixtures of remote-settings-reasoning.case.tsx and remote-settings.case.tsx, the only hub-web cases that render Settings (`keryx test related` / layers relatedTests). These four sites carry the RR-003 guard. The other branches are listed as mutant candidates."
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
  "file": "src/acp/shell-providers.test.ts",
  "line": null,
  "quote": "  { tier: \"session\", turnSettings: { reasoningEffort: \"low\", reasoningEffortSource: \"session\" } },",
  "problem": "The comment on the new tier table says it covers 'each tier the shell's resolution can carry'. Its `session` row hands ACP turnSettings whose source is `session`. The only production producer of ACP turnSettings cannot emit that value: commands/acp.ts:504 `...resolveReasoningEffortFields({ globalEffort: saved.reasoningEffort }),` passes no sessionOverride, so it yields env, global or default. Its other writers (acp.ts:234/245/254) are the fixture provider's `turnSettings: {}`. ACP's real session tier is `reasoningOverrides` (server.ts:2670-2671, set by `/reasoning <level>`), and the table does not drive it. Two earlier tests do drive that path, both only with a model default: shell-providers.test.ts:1424 checks /status and the wire, and :1398 checks the no-argument /reasoning label. Nothing drives an override with no model default across `_meta`, /status, /reasoning and the wire. The row the producer can emit, `{}` (the shownReasoning fallback at server.ts:2714-2716), is not in the table.",
  "impact": "The session row is the only row that kills a mutant dropping the source spread in turnReasoning (server.ts:2675), and that mutation does nothing in production, because the producer never sends `session`. The row therefore reads as coverage of ACP's session tier, which it is not. A regression in the real override path's view and wire agreement with no model default would not be caught by the table.",
  "suggested_fix": "Replace the `session` row with the producer's real session path. Start with `{ reasoningEffort: 'low', reasoningEffortSource: 'global' }` and run `/reasoning medium` through M.command. Then, with and without a model default, assert that `/status`, no-argument `/reasoning` (label 'set for this session') and the next request's `options.reasoning` all say `medium`. Optionally add a `{}` row for the fixture producer, which expects `off` and the 'saved setting' wording with no model default, and the model default with one. Correct the comment to name the tiers acp.ts:504 can emit.",
  "evidence": "src/commands/acp.ts:496-505 (resolveAcpTurnSettings, the only non-fixture producer). `keryx ctx rg -n --all \"turnSettings[:=]|turnSettings: \" src --glob '!*.test.ts' --glob '!*test-helpers*'` gives 9 hits: acp.ts:339 and :480 (resolveAcpTurnSettings), :234/:245/:254 (fixture `{}`), :669 (passes a resolution through), server.ts:2348 (`options.turnSettings ?? {}`) and two type declarations. `keryx ctx rg 'name: \"reasoning\", args: \"[a-z]+' src/acp` gives the only override drives, shell-providers.test.ts:1415 and :1562.",
  "confidence": "high",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "file": "src/commands/review-agents-runtime/keryx-general-worker.ts",
  "line": null,
  "quote": "  const monitoredProvider: ProviderPort = withReasoningEffortSentOf(input.provider, {",
  "problem": "Three of the wrappers this round moved onto withReasoningEffortSentOf have no test that the method survives. They are keryx-general-worker.ts `monitoredProvider`, native-adapter.ts `countedProvider` (`withReasoningEffortSentOf(binding.provider, {`) and native-turn.ts's per-probe `provider` (`withReasoningEffortSentOf(bounded, {`). The `decorators` table in forward-reasoning-effort.test.ts covers seven wrappers and none of these three. keryx-general-worker also changed shape: it used to spread `...input.provider`, which kept an own-property method and dropped a prototype one, and now it forwards both.",
  "impact": "No /reasoning host reaches these wrappers today (review agents and the probe), so a revert would print nothing wrong. It is recorded because the round-2 class_scope named both review-agents sites. A later host that reads through them would lose the line silently, the defect class this round closed.",
  "suggested_fix": "Add the three wrappers to the `decorators` table in forward-reasoning-effort.test.ts, or add one assertion each next to their existing suites (src/review/agents/keryx-general-worker.test.ts, native-adapter.test.ts, src/harness/probe/native-turn.test.ts).",
  "evidence": "I read forward-reasoning-effort.test.ts:68-76 in full, which lists 7 wrappers. `keryx ctx rg -n --all reasoningEffortSent src --glob '*.test.ts' --glob '!src/harness/provider/**'` gives 5 hits, in reasoning-report.test.ts, reasoning-effort-support.test.ts and shell-providers.test.ts, and none for these wrappers. Not executed: mutants M3-DEC-1..3.",
  "confidence": "high",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-testing-practices-w1:F-004",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "file": "src/harness/routing/reasoning-effort-turn.test.ts",
  "line": null,
  "quote": "    expect(nearestPublishedLevel(\"medium\", [\"low\", \"high\"])).toBe(\"low\");",
  "problem": "nearestPublishedLevel's tie-break, `distance < 0 || (distance === 0 && rank < closest)` (reasoning-effort-turn.ts), is pinned only by the order of its input. `reduce` with no seed starts from the first published rank. With `[\"low\", \"high\"]` the lower level is already the seed, so the `(distance === 0 && rank < closest)` disjunct never decides anything in the one tie case tested. This follows from reduce's semantics. It was not executed, so it stays info.",
  "impact": "Deleting the disjunct leaves the clamp choosing the first-listed level on a tie, the more expensive one if a candidate publishes its levels high-first. That breaks the 'lower, cheaper level' rule the test name states. Producers publish ascending today (hub-machine/production.ts:76), so it does not bite now.",
  "suggested_fix": "Add `expect(nearestPublishedLevel(\"medium\", [\"high\", \"low\"])).toBe(\"low\");` beside the existing tie case.",
  "evidence": "reasoning-effort-turn.ts nearestPublishedLevel (slice-01 hunk @@1,98): `const best = ranks.reduce((closest, rank) => { const distance = Math.abs(rank - wanted) - Math.abs(closest - wanted); return distance < 0 || (distance === 0 && rank < closest) ? rank : closest; });`. reasoning-effort-turn.test.ts:172-175 is the only tie case. Mutant M3-TURN-4.",
  "confidence": "medium",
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
  "line": 691,
  "quote": "      const carriesStoredLevel = config.reasoningEffort === record.config.reasoningEffort\n        && (config.baselineCandidateId !== record.config.baselineCandidateId || canonicalDigest(config.routing) !== canonicalDigest(record.config.routing));",
  "problem": "carriesStoredLevel was added this round in answer to RR-003. The premise judge required that a save which only re-sends the starting level must not count as a choice. It has three operands: the level equals the stored level, AND (the baseline changed OR the routing changed). Only one fixture makes it true: host.test.ts:620 'header-switch', where the level is the stored `none` and the baseline and routing both change (record() config routing is `candidateIds: [\"scripted:m\"]`, onlyCandidate gives `[\"scripted:n\"]`). The only fixture that makes it false is :565 'panel-none', where nothing but the level is sent and baseline and routing are unchanged. Neither fixture separates the two disjuncts, since both are true together or false together. Neither drives the equality conjunct either: no direct config change switches the model or routing AND changes the level. That input is the one in which a level change must still choose.",
  "impact": "Three single-operand mutations (M3-HOST-1, -2, -3) are expected to leave host.test.ts green (read, not run). With the equality conjunct dropped, a direct config change that switches the routing or model and also picks a new level is read as 'carries the stored level'. The new level then applies to the config without a choice, so the model's own default keeps deciding and the user's pick is ignored. That is the RR-003 outcome reached through another input. Dropping one disjunct changes nothing today, because the only producer of a model switch (the Hub header) changes both together. It will start to matter once a client sends one without the other.",
  "suggested_fix": "Add two flow550Steps cases to host.test.ts, with the model default `high` stored. (a) A direct config change that switches to `scripted:n` AND sends `reasoningEffort: \"low\"` (confirmed): expect persistedReasoningChosen true and the next request on n to carry `low`. (b) A direct config change that changes only `routing` (for example `enabled: true` or a fallback change, keeping the baseline) and re-sends the stored `none`: expect persistedReasoningChosen false and the next request to carry `high`. Optionally add (c), a baseline-only change with the routing unchanged, if the schema allows it.",
  "evidence": "Read at head 921876592: host.ts:686-693 (rule and comment); host.test.ts:31-35 (record() routing candidateIds [\"scripted:m\"]), :565-581 (panel-none: carriesStoredLevel false), :583-601 (panel-untouched: level differs from stored, equal to in force), :611-630 (header-switch and model command), :632-671 (the reauthorized replacement switches n->m but has commandName `reasoning`, so carriesStoredLevel does not decide). `keryx ctx rg -n --all 'steps.config\\(' src/session/host.test.ts` gives 4 direct config changes: panel-none, panel-untouched, header-switch, switch-n. None changes the baseline or routing together with the level. Not executed: M3-HOST-1..3 (expected to survive) and M3-HOST-4/-5 (expected to be killed) settle it.",
  "confidence": "high",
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
  "line": 1114,
  "quote": "          if (commandName !== undefined) reauthorizedCommandNames.set(operation.operationId, commandName);",
  "problem": "The fix for logic-w2:F-001 adds four things: reauthorizedCommandNames, its persist (host.ts:290 `reauthorizedCommandNames: [...reauthorizedCommandNames]`), its restore (the loop at :165 over both maps), and a lookup through configCommandNameOf at :1113 so that a chain of reauthorizations keeps the name. The new comment at :100-103 also states a contract: the replacement 'is still answered with a config receipt, as the Hub expects'. :719 keeps that by reading `configCommandNames` only. host.test.ts:632-671 drives one reauthorization on a live host and checks the outcome (persisted choice true, 2 requests, the second with no effort). It never disposes and reopens the host between reauthorization and admission, never reauthorizes a replacement a second time, and never observes which event the replacement emits. The restart test (:674-706) reopens after a plain `reasoning low` command and reads back only reasoningChosen.",
  "impact": "Expected to leave the suite green, read and not run: dropping the persist field or the restore tuple (M3-HOST-10, -11), reading `configCommandNames.get` at :1113 (M3-HOST-8), or switching :719 to configCommandNameOf (M3-HOST-12). In the first two, a serve restart between reauthorizing a queued `reasoning none` and its admission loses the name. The admitted off then counts as carrying the stored level, so the session keeps sending the model's default and the explicit off is silently dropped. That is exactly the logic-w2:F-001 outcome, reached across a restart. The third does the same after a second config change suspends the replacement. The fourth turns the Hub's config receipt into a command outcome.",
  "suggested_fix": "Extend the reauthorize test. After the `reauthorize-queue` apply, dispose the host and reopen it on the same root, as the restart test does with createSessionHost over `saved`. Then admit and confirm on the reopened host and assert the same three outcomes. Add a variant that suspends the replacement once more (one more applied config change) and reauthorizes it again before admission. Subscribe to the host's events and assert the replacement emits a `config-receipt`, not a command outcome.",
  "evidence": "Read at head 921876592: host.ts:100-105, :165-171, :290, :690, :719-724, :1109-1116. `keryx ctx rg -n --all 'reauthorizedCommandNames|reauthorize-queue|config-receipt' src/session/host.test.ts`: the only reauthorize of a config item in the flow-550 block is :658, on the original host. No test reads the state file's reauthorizedCommandNames or reopens after a reauthorization.",
  "confidence": "high",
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
  "file": "src/session/native-runtime.ts",
  "line": 434,
  "quote": "reasoningEffort: this.reasoningEffort(snapshot.config, snapshot.effectiveCandidateId).effort, reasoningEffortSource: \"session\"",
  "problem": "Since T15, the native runtime decides the turn's level itself and hands it to the loop as already decided (`reasoningEffortSource: \"session\"`). It decides for `snapshot.effectiveCandidateId`, which means that candidate's own model default, clamped to that candidate's published reasoningEfforts. Before this round the loop placed the default from the turn's own model profile. Every flow-550 host test that observes a sent level runs the turn on the baseline candidate. Routing is off in record() and onlyCandidate, and the header switch moves the baseline itself. So effectiveCandidateId always equals baselineCandidateId, and the argument is never what decides the outcome. `keryx ctx rg 'defaultEffort|options\\?\\.reasoning' src/session src/lib/hub-machine --glob '*.test.ts'` gives hits only in host.test.ts, none of them routed. native-runtime.routing.test.ts stores no model default and asserts no sent level.",
  "impact": "Dropping the argument (M3-NAT-4) is expected to stay green, read and not run. A routed turn on candidate n would then send the baseline m's default, clamped to m's levels, to n's model. The value could be a level n does not publish or a cost the operator set for another model, and nothing would show it, since reasoning.show also reads the baseline (logic-w1:F-004, open). The clamp test at :750-763 has the same blind spot: it clamps against the baseline's levels only.",
  "suggested_fix": "Add a host.test.ts case with twoCandidates and distinct defaults (m `high`, n `medium`). Enable routing on [m, n] with a classifier or a fixed route that picks n for one message, and assert that n's request carries `medium` and m's provider gets no request. Optionally give n narrower reasoningEfforts than m (for example `[\"none\", \"low\"]`) and assert the routed turn is clamped to n's levels, not m's.",
  "evidence": "Read at head 921876592: native-runtime.ts:311-325 (reasoningEffort(config, candidateId = baseline), clamp `allowed: candidate?.reasoningEfforts`), :378 (effective candidate lookup), :434. host.test.ts:31-35 (`enabled: false`), :855-860 of the slice (twoCandidates, onlyCandidate with `enabled: false`). Mutants M3-NAT-4 (expected to survive), M3-NAT-1/-2/-3/-5 (expected to be killed by host.test.ts:674-706, :750-763 and :510-524).",
  "confidence": "high",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-testing-practices-w2:F-004",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "file": "src/session/commands/settings-inspection.ts",
  "line": 118,
  "quote": "        reasoningEffort: snapshot.reasoning.effort === \"off\" ? \"none\" : snapshot.reasoning.effort,",
  "problem": "`effective.reasoningEffort` now publishes the level in force in the config vocabulary, mapping the snapshot's `off` to `none`. Every assertion on it uses a non-off level: settings-inspection.test.ts:16 `low`, host.test.ts:501 `high`, :505 `low`, native-services-production.test.ts:16 `high`. host.test.ts:1671 does not assert the field. The most common Hub state is never inspected: a session that starts at `none` on a model with no default, where the snapshot is off/config. Neither is an explicit `none` choice.",
  "impact": "Dropping the mapping (M3-SET-1) is expected to stay green, read and not run. `effective.reasoningEffort` would then read `off`, a value outside SessionConfig's vocabulary, for most Hub sessions. No consumer reads the field today (architecture-w2:F-004), which is why this is info.",
  "suggested_fix": "In host.test.ts:482-508, add `expect((await inspect()).effective.reasoningEffort).toBe(\"none\")` after an explicit `none` choice. Or add one case with no model default stored and the config at `none`.",
  "evidence": "`keryx ctx rg -n --all 'effective.*reasoningEffort' src apps --glob '*.test.ts'` gives 4 sites, listed above.",
  "confidence": "high",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-testing-practices-w2:F-005",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "file": "src/session/native-services-production.test.ts",
  "line": 16,
  "quote": "observed:{guard:true,plan:false,reasoning:{effort:\"high\",source:\"session\"}}",
  "problem": "The test named 'production settings read actual ... live session' builds the services with no `reasoning` port, so its snapshot rides the fallback at native-services-production.ts:135, `options.reasoning===undefined?{}:...`, and readReasoning treats the config's `high` as a session override. No production caller of createNativeSessionServices omits the port. native-runtime.ts:290-291 always passes `reasoning`, and native-runtime-production.ts:191 spreads that context through productionSessionServices. The test therefore pins `source: \"session\"` for an unchosen native config level. Production cannot emit that value: it gives `config` or `model`, which is the labelling architecture-w2:F-001 fixed. It also cannot tell `effective` from the config, because both are `high`.",
  "impact": "No missed regression today. The authoritative branch is pinned in host.test.ts:482-508 and :708-727 through the runtime's own services. The cost is the reading: the one test titled 'production' looks like coverage of the native reasoning label and asserts the retired one. That is coverage that lies, and it is filed as info only because the real branch is pinned elsewhere.",
  "suggested_fix": "Give the fixture a `reasoning: () => ({ effort: \"high\", source: \"config\" })` port and assert `source: \"config\"`. Or drop `reasoning` from this test's toMatchObject and leave it to host.test.ts.",
  "evidence": "Read native-services-production.test.ts:11-17, native-services-production.ts:135 (slice-02 hunk @@132), native-runtime.ts:290-291, native-runtime-production.ts:77, :89 and :191. `keryx ctx rg -n --all 'createNativeSessionServices\\(|servicesFactory' src scripts --glob '!*.test.ts'` gives 2 non-test producers, both of which pass `reasoning`.",
  "confidence": "high",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-testing-practices-w2:F-006",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "file": "src/session/host.test.ts",
  "line": 743,
  "quote": "      expect(captured?.sessionState()).not.toHaveProperty(\"reasoning\");",
  "problem": "The test is titled 'the reasoning level is computed only for the settings snapshot, never for the bus heartbeat or the providers list'. It replaces the services factory and asserts only the shape of the context the runtime hands over: sessionState has no `reasoning`, and `reasoning()` answers. It never runs the production services' bus status (native-services-production.ts:121) or providers list (:175-176), the two consumers named in highload-w1:F-001 and performance-w2:F-001, and it counts no `reasoning()` calls.",
  "impact": "It pins the cause the fix removed: the wrapped sessionState. It does not pin the claim in its title. If a later edit calls `options.reasoning()` from the list's `selected` or the bus status, the store load returns per row or per heartbeat and this test stays green.",
  "suggested_fix": "Build createNativeSessionServices with a counting `reasoning` port, call `integrations.providers.list()` over a few bindings and the bus `status`, and assert a count of 0. Then call `settings.snapshot()` and assert a count of 1.",
  "evidence": "host.test.ts:730-748 read in full; native-services-production.ts:121, :135, :175-176.",
  "confidence": "high",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-ui-ux-w1:UX-001",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: loading/error · UXG FND-13, FND-01, CMP-05] useReasoningInForce returns one `{ known: false }` for three states: no control, a read in flight, and a read the Hub refused or never answered. The panel shows one copy for all three, 'The level in force is read once you control the session', and disables the save button. A controller who is waiting on the read, or whose read failed, is told to take the control they already hold. The read's error (action.error of the hook's own mutation) is rendered nowhere. The hook asks once per `${configVersion}:${controllerLeaseId}`, so after a refused read it never asks again for that config version and lease. The Hub refuses `commands/invoke` with 409 on a stale session version (guards.ts:22, via session-operations.ts:56) and on any pending accepted operation (idleFence, guards.ts:31: 'An accepted operation is waiting for machine application'). If the machine is offline, the outcome stays `queued`. In every one of these cases the panel stays in the unknown state with no error and no retry.",
  "impact": "Trigger: a controller opens a session that has a pending accepted operation (for example a message just sent), or a read hits a stale session version, or the machine is offline. The Reasoning selector reads 'The level in force is read once you control the session' while the user holds control. 'Request configuration change' is disabled for every field in the panel (baseline model, routing, candidates, fallback, busy policy), and nothing says why. The user can recover in three ways: release and re-claim control (a new lease id), reload the page, or pick a reasoning level by hand. The last one is a trap. The user cannot see the level in force, so any level they pick that differs from it becomes the session's reasoning choice (host.ts:693) and outranks the model's own default from then on. That happens even if they only wanted to change routing.",
  "suggested_fix": "Split the state. Return `{ known: false, reason: 'no-control' | 'reading' | 'failed' }` and give each its own copy. 'Reading the level in force…' while reading. For a failure, show an inline error next to the selector that says the read was refused and offers a 'Read again' action, which clears asked.current. Show the hook's action.error through the existing ActionFeedback pattern. Do not block a save that leaves reasoning untouched: send the stored config level then, which the host already treats as not a choice when it equals the stored level and the baseline is unchanged. Or keep the button enabled and explain on press why the save cannot go yet.",
  "evidence": "Read at head 921876592. apps/hub-web/src/features/remote/reasoning-in-force.ts:40-41 (`const key = `${configVersion}:${binding.controllerLeaseId}`;` / `if (asked.current === key) return;`: one ask per config version and lease, no retry on failure). :48 (`return shown !== undefined && shown.configVersion === configVersion ? { known: true, effort: shown.effort } : { known: false };`: no reason field; action.error is never returned or rendered). apps/hub-web/src/features/remote/settings.tsx:41 (`{reasoningEffort===null&&<option value=\"\" disabled>{t('reasoningInForceUnknown')}</option>}` and the save button's `||reasoningEffort===null`). apps/hub-web/src/i18n/remote.en.ts (reasoningInForceUnknown: 'The level in force is read once you control the session'; the ru string says the same). src/hub/remote-v2/session-operations.ts:56-57 (`version(row.record.version, b.expectedSessionVersion)`, `idleFence(row)`). src/hub/remote-v2/guards.ts:22 (stale-version 409) and :31 (`if (row.pending) fail(409, \"session-busy\", ...)`). src/session/host.ts:693 (a direct change counts as a choice when its level differs from the level in force). Code trace only; not run in a browser.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "quote": "if (asked.current === key) return;",
  "location_class": "in-diff",
  "reported_by": [
   "review-ui-ux"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-ui-ux-w1:UX-002",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[UXG FND-01 · Nielsen #1, #4] The panel reads the level in force for the session's current baseline (reasoning.show calls runtime.reasoningEffort(record.config), and the native runtime decides from the baseline candidate's own default). The panel uses that level even after the user picks a different baseline in the same draft. Two problems follow. First, the selector previews model A's level next to a draft that switches to model B. After the save, B's own default (clamped) wins, because the level sent equals the level in force on A, so it is not a choice (host.ts:693). Second, when B has no default of its own, the untouched save has written A's in-force level into the config, and B then sends it. The header's model switch (session-workspace.tsx:184) re-sends the stored level and the host treats that as a carry-over (host.ts:691-692). So the same intent, 'switch the model, leave reasoning alone', gives different results depending on which control the user takes.",
  "impact": "Trigger: model A has an own default 'high'. The session started at 'none', and the user has not chosen a level. In the settings panel the user switches the baseline to model B and leaves Reasoning showing 'high'. If B has an own default of 'low', the next turn sends 'low', not the 'high' the panel showed when the user saved. The selector only changes to 'low' after the save re-reads. If B has no default, the panel save makes B send 'high', while the header switch to B would have sent nothing. The user cannot predict the level from the screen before saving.",
  "suggested_fix": "Make the reasoning preview follow the draft baseline. When draft.baselineCandidateId differs from the current baseline and the user has not touched reasoning, either (a) send the stored config level, as the header switch does, so the host treats it as a carry-over, and show the hint 'the new model's own default applies after the change', or (b) read the level for the draft candidate (reasoning.show taking a candidate id, which runtime.reasoningEffort already accepts) and show that. Either way, the panel and the header switch give one result for the same intent.",
  "evidence": "Read at head 921876592. apps/hub-web/src/features/remote/settings.tsx:22 (`const inForce=useReasoningInForce(record,control);const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);`: no dependency on draft.baselineCandidateId), :23 (save sends `reasoningEffort` with `baselineCandidateId:draft.baselineCandidateId`). src/session/commands/reasoning.ts:31 (`context.runtime.reasoningEffort(context.record.config)`: the current baseline). src/session/native-runtime.ts:315-322 (the candidate defaults to `config.baselineCandidateId`; modelDefault comes from that candidate's binding). src/session/host.ts:691-693 (`carriesStoredLevel` is true only when the level equals the stored `record.config.reasoningEffort`; `choosesReasoning` compares with `levelInForce()` from the current config). apps/hub-web/src/features/remote/session-workspace.tsx:184 (`reasoningEffort: record.config.reasoningEffort`: the header switch re-sends the stored level). Code trace only; not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "quote": "const inForce=useReasoningInForce(record,control);const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);",
  "location_class": "in-diff",
  "reported_by": [
   "review-ui-ux"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 },
 {
  "id": "review-ui-ux-w1:UX-003",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "The third case, 'until the level in force is read, the panel names none and cannot save', renders the panel without claiming control. The save button is therefore disabled by `!control.active` whatever the reasoning state is. The assertion cannot fail if the new `reasoningEffort===null` gate is removed, so the unknown-level gate (and its copy, for a controller) is not pinned.",
  "impact": "A regression that lets a controller save while the level in force is unknown would pass this suite.",
  "suggested_fix": "Claim control and keep the reasoning.show invoke pending (or answer it with a refusal). Then assert that the button is disabled, that the selector shows the reading or failed copy, and that the button becomes enabled once the read lands.",
  "evidence": "apps/hub-web/tests/remote-settings-reasoning.case.tsx:64-67 (no `claim` click before the assertions). settings.tsx:41 (button disabled by `!control.active||...||reasoningEffort===null`). Read only; hub-web tests are not in research-evidence/verify-tests-to-run-1.txt.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "quote": "expect(screen.getByRole('button', { name: 'Request configuration change' })).toBeDisabled();",
  "location_class": "in-diff",
  "reported_by": [
   "review-ui-ux"
  ],
  "merged_from": [],
  "source": "internal",
  "consolidated_by": "keryx review consolidate"
 }
]
```

## Token spend

token spend: unknown (20 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
