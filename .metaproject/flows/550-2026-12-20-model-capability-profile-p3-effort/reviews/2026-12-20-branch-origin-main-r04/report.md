**Changes requested — 0 Blocker, 17 Major, 18 Minor, 10 Info, 0 questions.** Round 4 (delta 921876592..343ccb591) checks the round-3 fixes: T19 (1f0b0855b), T17 part 1 (630b95b92), T18 (5a60449ea) and T17 parts 2+3 (343ccb591). Nearly every round-3 finding is closed, including the value-inference root, the metered gate, the stale echo and the native cache. The 17 majors reduce to 7 roots. Four sit in the new Hub panel save chain: it hangs, drops a pick, offers levels the host refuses, and its tests wait a fixed time. Two sit in the host's forced-level rule (a stale replayed level, and a dropped level-only change answered `applied`). The last is a Hub projection stall when `reasoning` is sent with queue-at-idle (RR-201). All 7 are confirmed by execution.

## Scope and evidence
- Delta 921876592..343ccb591: 27 files in 2 slices (slice-01 149 KB with 17 files, slice-02 68 KB with 9 files). Generated files omitted: src/hub/web-assets.generated.ts, src/session/native-coverage.generated.ts, output/hub-remote-sessions/native-command-coverage.json.
- Reviewers (keryx review required): architecture, degradation, frontend, highload, layout, logic, performance, regression, security-code, testing-practices, ui-ux. All ran on claude-opus-5-5: 20 dispatches in 2 waves, coverage done. review-frontend's two drivers were written by hand, because `keryx review slice` wrote none for it (the same as in round 3).
- Tests at head (research-evidence/verify-tests-to-run-1.txt): 574 files, 10024 pass, 1 fail, 15 skip. The failure is src/tui/review-readiness.test.ts, which this branch does not touch: a timeout under load. It passes 10/10 alone (verify-tests-readiness-rerun-1.txt). Hub-web (verify-tests-hub-web-1.txt): 748 pass.
- AC9 evidence, all exit 0: verify-ac9-check-static-1.txt, verify-ac9-native-coverage-1.txt, verify-ac9-hub-web-fresh-1.txt.
- Mutation (research-evidence/mutation-1..10): 54 mutants, 39 killed, 15 survived, no errors.
  - Survivors: M4-HUB-1/2/3/4/14/15, M4-HOST-4/6/12/13/14/16/20, M4-NAT-4, M4-ACP-1.
  - HOST-6/16/20 are equivalent, as predicted.
  - The rest map to review-testing-practices-w1:F-003/F-004 and w2:F-001/F-002/F-003.
- Verified: 16 findings confirmed by execution, none refuted (research-evidence/verifications.json; raw/review-verifier-r4.txt and raw/review-verifier-r4b.txt). Together they cover every major root.
- Not verified: 2 (review-frontend-w1:FE4-001 and FE4-002 rest on confirmed roots 1 and 3 but were not run separately; review-ui-ux-w1:UX-101's failed-GET exit was not run).
- Premise (Wave D): 35 findings judged; 33 upheld, 2 held as owner-decision (review-logic-w2:F-002 and review-degradation-w2:F-001). The owner then ruled on both: «Отклонять». Source: research-evidence/premises.json.
- Blast radius: the cap cut 39 in-scope files, which were not reviewed. The completion gate needs the operator's coverage waiver.

## Duplicate groups (one fix each)
- Save chain hangs on an expired or unanswered config card: review-highload-w1:F-001 (root), review-layout-w1:LY-101, review-logic-w1:F-003, review-ui-ux-w1:UX-101, review-frontend-w1:FE4-001, review-degradation-w1:F-002.
- A touched pick equal to the stored level and the level in force is dropped: review-logic-w1:F-001 (root), review-layout-w1:LY-102, review-frontend-w2:F-001; test side review-testing-practices-w1:F-003.
- The selector offers levels that routing.validate refuses, and a hidden pick is still sent: review-architecture-w1:F-001 (root), review-logic-w1:F-002, review-frontend-w2:F-002, review-frontend-w1:FE4-002, review-degradation-w1:F-001, review-ui-ux-w1:UX-102.
- Fixed 50 ms negative waits: review-testing-practices-w1:F-001.
- The forced branch stores a stale replayed or lowered level: review-highload-w2:F-001 (root), review-logic-w2:F-001.
- A level-only ConfigChange is dropped but answered `applied`: review-logic-w2:F-002 (root), review-degradation-w2:F-001.
- A queue-at-idle `reasoning` from the panel stalls the Hub projection: review-regression-w2:RR-201; test side review-testing-practices-w2:F-004.

## Owner decisions for the fix round (2026-12-20)
- Root 6: «Отклонять». The host refuses a ConfigChange whose only change is the level. It uses an existing reason and does not bump the version.
- Root 5: «Только свежий ConfigChange». The forced branch applies only to a direct ConfigChange. A reauthorized replay or a lowered command that would need it is refused, as before this branch.
- Scope: «Major + minor».

## Review parity

- **Gaps without a launch after the plan was authorized: 1, longest 26 min (waits for operator cards are possible).**

## Major (17)
- `review-architecture-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:69 — Counterpart contract between the Hub panel and the host's admission of the `reasoning` command. The panel builds the selectable levels from the draft baseline only, and applies the all-candidates filt
- `review-frontend-w1:FE4-001` apps/hub-web/src/features/remote/settings.tsx:88 — The SaveChain added in this round ends only when the configuration change applies (`ready`, line 90: configStatus === 'applied') or fails (`configFailed`, line 88: a transport error or status 'rejecte
- `review-frontend-w1:FE4-002` apps/hub-web/src/features/remote/settings.tsx:69 — The levels the selector offers, and the pick a save sends, are not the levels the host accepts for the `reasoning` command. The reasoning command goes through applyConfig (host.ts:1211). There, routin
- `review-frontend-w2:F-001` apps/hub-web/src/features/remote/settings.tsx:62 — The panel skips the reasoning command when the pick equals the stored level, the baseline is unchanged and the read level in force equals the pick, on the assumption (line 61) that such a pick changes
- `review-frontend-w2:F-002` apps/hub-web/src/features/remote/settings.tsx:69 — Outside the forced case the selector offers the baseline's levels only, although the panel computes offeredByAll over baseline, routing candidates and fallback (line 67). The host validates the level 
- `review-highload-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:72 — Pattern: Part F / Part 0, a wait with no timeout and no terminal signal. When a save carries both a reasoning pick and a config change, save() sets the chain to `waiting` (settings.tsx:82). Only the e
- `review-highload-w2:F-001` src/session/host.ts:680 — Pattern: Part A/G, a snapshot captured before an interleaved write is replayed as if it were current. The rule that decides whether a level is forced, `publishesStoredLevel()` (host.ts:676-678), reads
- `review-layout-w1:LY-101` apps/hub-web/src/features/remote/settings.tsx:72 — A save that switches the baseline or routing and also carries a picked level sets the chain to phase 'waiting' (settings.tsx:82). Only two transitions leave 'waiting'. The effect at :92-98 moves to 's
- `review-layout-w1:LY-102` apps/hub-web/src/features/remote/settings.tsx:62 — The panel drops an explicit pick when it equals the stored level and the level read in force is that same level. The comment at :61 states the reason: 'A pick the panel knows changes nothing (the stor
- `review-logic-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:62 — The panel treats a pick as 'changes nothing', and sends no reasoning command, when it equals the stored level and the level read as in force (settings.tsx:61-62). Equal values do not mean the level is
- `review-logic-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:69 — The selector applies the 'every selected model offers it' rule only in the forced case (storedUnpublished). Otherwise it offers every level the draft baseline publishes. The pick then goes as the `rea
- `review-logic-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:88 — A save with a touched level and a model or routing change sets chain.phase to 'waiting' (settings.tsx:82). The chain leaves 'waiting' only when the config receipt is applied (ready, :90) or rejected, 
- `review-logic-w2:F-001` src/session/host.ts:680 — The forced-level branch takes the carried level as a deliberate pick whenever the changed candidates do not publish the stored level. A carried level is a deliberate pick only for a fresh panel save, 
- `review-logic-w2:F-002` src/session/host.ts:670 — A direct ConfigChange whose level differs from the stored one (and is not forced) is accepted: the receipt is `applied` and a new config version is issued, but the level is dropped with no signal. Thi
- `review-regression-w2:RR-201` apps/hub-web/src/features/remote/settings.tsx:77 — Round 4 (T18, 5a60449ea) moved a level the Hub panel picks from the ConfigChange body to the session's `reasoning` command. sendLevel in settings.tsx sends that invoke with `busyPolicy: draft.busyPoli
- `review-testing-practices-w1:F-001` apps/hub-web/tests/remote-settings-reasoning.case.tsx:67 — tdd-workflow Rule 6 ('Never wait with a sleep or a fixed delay. Await the result, the event or the signal'). The new cases prove each 'nothing was sent' claim by waiting 50 ms of real time, then asser
- `review-ui-ux-w1:UX-101` apps/hub-web/src/features/remote/settings.tsx:72 — [State: error/recovery · UXG FND-13 · Nielsen #9] The two-step save (a touched level together with a model or routing change) puts the chain in phase 'waiting'. Only two transitions leave it: `ready` 

## Minor (18)
- `review-architecture-w2:F-001` src/session/host.ts:676 — One rule, four implementations (round obligation 7). 'Every candidate of this config publishes level L' now exists as: routing.validate's `available()` (src/session/routing.ts:12-21), the Hub's `candi
- `review-architecture-w2:F-002` src/session/native-runtime.ts:205 — The fix for performance-w1:F-001 and highload-w1:F-003 copies ACP's reader instead of sharing it. Both hosts now keep their own `modelDefaultOwners` map: one cache owner per model, read through resolv
- `review-architecture-w2:F-004` src/session/host.ts:670 — Quantified over-claim (round obligation 2). host.ts:670 says a model switch 'can never choose or move' the stored level. The block comment in host.test.ts:573-575 says a ConfigChange 'never chooses an
- `review-degradation-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:69 — Outside the forced case («Вынужденная смена»), the panel checks a picked level only against the draft baseline. offered is filtered by offeredByAll only when storedUnpublished is true, and sendsLevel 
- `review-degradation-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:72 — A save that changes the configuration and also carries a picked level sets chain = waiting. The chain leaves `waiting` only when the config receipt is `applied` (ready) or when the PUT errored or the 
- `review-degradation-w2:F-001` src/session/host.ts:680 — Take a direct ConfigChange whose only difference from the stored config is reasoningEffort, outside the forced case. The host now drops the level and still answers `applied`. It gives the change a new
- `review-frontend-w1:FE4-003` apps/hub-web/src/features/remote/settings.tsx:72 — The panel's own `reasoning.show` read is a fenced session command: the Hub keeps row.pending until the machine answers, and idleFence answers 409 session-busy to the config PUT and to every other invo
- `review-performance-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:48 — Lane E (5a60449ea) added a second operation follow for the reasoning command, useAppliedReceipt(record, level.data), with no settled predicate. useAppliedReceipt keeps its query enabled while the init
- `review-testing-practices-w1:F-002` apps/hub-web/tests/remote-settings-reasoning.case.tsx:72 — This is a fixture that pins a value the producer cannot emit. The default Hub answer for the PUT /config, and for its GET /operations/config-op, is an `applied` ConfigReceipt. The chain cases send exa
- `review-testing-practices-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:62 — This gate, added this round, is unpinned. No fixture builds the input that separates it from `pick !== null`. The exemption holds only when the operator picks the stored level, there is no switch, and
- `review-testing-practices-w1:F-004` apps/hub-web/src/features/remote/settings.tsx:90 — Two gates of the save chain have no fixture that drives them. (a) `!catalogue.isFetching`: the case fixture serves one catalogue digest throughout, and no case has a catalogue refetch in flight when t
- `review-testing-practices-w1:F-005` src/harness/probe/native-turn.test.ts:74 — tdd-workflow Rule 4: an internal collaborator is mocked instead of the boundary. The three tests that close M3-DEC-1..3 replace `runAgentTurn`, the agent loop, through a spy on the `commands/agent` mo
- `review-testing-practices-w2:F-001` src/session/host.ts:677 — Two gates are unpinned. No fixture builds the input that separates either one from the condition beside it. The input is a direct ConfigChange that switches the baseline and leaves routing unchanged. 
- `review-testing-practices-w2:F-002` src/session/host.ts:688 — meteredLevelChanges was added in answer to review-security-code-w2:F-001. Its two exclusions are unpinned: `candidate.costClass === "metered"` and `reachable.has(candidate.candidateId)`. Both only eve
- `review-testing-practices-w2:F-003` src/session/native-runtime.ts:206 — The native runtime's model-default cache is unpinned. It closes review-performance-w1:F-001 and review-highload-w1:F-003. The gate is the owner reuse: one owner per binding, kept in modelDefaultOwners
- `review-testing-practices-w2:F-004` src/lib/hub-machine/bridge.network.test.ts:292 — This diff removes the only network-level pin that a level set from the Hub reaches the machine's session. Before, bridge.network.test.ts sent `reasoningEffort:'low'` in a queued ConfigChange and asser
- `review-ui-ux-w1:UX-102` apps/hub-web/src/features/remote/settings.tsx:119 — [UXG FND-01 · Nielsen #1] The selector hides a pick it does not list, but the pick is still sent. `sendsLevel` tests only `pick !== null` (settings.tsx:62), while the select shows the pick only when `
- `review-ui-ux-w1:UX-103` apps/hub-web/src/features/remote/settings.tsx:118 — [WCAG 4.1.3 Status Messages · UXG FND-13] Pressing 'Show level in force' reports progress ('Reading the level in force…') and the result ('Level in force: high.', or 'The level read earlier belongs to

## Info (10)
- `review-architecture-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:67 — One admission rule, 'every selected candidate (baseline, routing set, fallback) publishes the level', now has four implementations. They treat edge candidates differently. Hub config.ts:22: an unknown
- `review-architecture-w2:F-003` src/session/host.ts:680 — The forced level («Вынужденная смена») lives in applyConfig, which every config writer reaches, but only one producer can use it. The Hub panel picks a published level and carries it (settings.tsx:68-
- `review-degradation-w2:F-002` src/lib/hub-machine/bridge.network.test.ts:280 — Before this round, bridge.network.test.ts and bridge.queue.network.test.ts were the Hub-to-real-host tests that changed a reasoning level: a queued ConfigChange with `low`, then a reauthorized one bac
- `review-frontend-w1:FE4-004` apps/hub-web/src/features/remote/reasoning-in-force.ts:46 — The read's 'reading' state has no exit of its own. The Hub answers the invoke 'queued', and the hook follows the operation until it leaves 'queued'. The Hub changes an operation's record only on machi
- `review-highload-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:136 — Pattern: Part 0, two operations from one panel competing for the session's single Hub pending slot. reasoning-in-force.ts counts a read as in flight until the machine answers (`reading = action.isPend
- `review-layout-w1:LY-103` apps/hub-web/src/features/remote/settings.tsx:123 — In the forced-level state (mustPick), the selector's selected option still reads 'Keep current' / 'Не менять' while the notice beside it says the current level cannot be kept ('The selected models do 
- `review-testing-practices-w1:F-006` apps/hub-web/tests/remote-settings-reasoning.case.tsx:83 — The fixture's comment says 'the GET of an operation answers what the operation holds now'. For the read, it does not: `/operations/show` always answers `high` at configVersion 1, while the invoke answ
- `review-testing-practices-w2:F-005` src/session/host.ts:687 — Half of the reachable set is dead. meteredLevelChanges runs only when switchesModelOrRouting is false (host.ts:694, `switchesModelOrRouting || meteredLevelChanges()`), that is, when the baseline is th
- `review-ui-ux-w1:UX-104` apps/hub-web/src/features/remote/settings.tsx:135 — UNVERIFIED reachability. In the forced-level state on a session whose catalogue has no available `reasoning` command, the copy contradicts the control. The error Notice says 'Pick a level they offer t
- `review-ui-ux-w1:UX-105` apps/hub-web/src/features/remote/settings.tsx:123 — In the forced-level state (`mustPick`), the selected option still reads 'Keep current' ('Не менять'), while the hint and the error Notice say that the current level cannot be kept. The option label de

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "reviewer": "review-architecture",
  "severity": "major",
  "problem": "Counterpart contract between the Hub panel and the host's admission of the `reasoning` command. The panel builds the selectable levels from the draft baseline only, and applies the all-candidates filter only in the forced case. The pick then travels as the `reasoning` command. host.ts:1211-1213 lowers that command to a ConfigChange over `record.config.routing`. applyConfig then runs routing.validate, which requires the baseline AND every routing candidate to publish the level (routing.ts:19-20, host.ts:692). The Hub checks the same rule for a ConfigChange body (config.ts:22), but not for a `/commands/invoke`. So the panel offers, and enables Save for, levels the host will refuse. On base and at 921876592, the pick rode in the one PUT and the Hub refused it atomically at admission, so nothing applied. Under the two-operation save, the configuration change applies first. Then the pick is refused, with outcome `rejected` and errorCode `forbidden`. The panel already holds the right predicate (`offeredByAll`, settings.tsx:67), but applies it only when the stored level is unpublished.",
  "impact": "Trigger: a session whose routing candidates include a model that does not publish a level the draft baseline publishes. The default record is enough: routing.candidateIds ['local'] with fallback 'local', where the operator switches the baseline to a model offering `medium`, which `local` does not. The operator picks `medium` and saves. Outcome: the baseline switch is applied and confirmed. The follow-up `reasoning medium` is then rejected by the host (validate fails on `local`), and the panel shows 'The configuration change applied, the level change did not'. The operator got a level the UI offered and the session cannot take, plus a committed model switch they meant to make together with it. The panel case 'a touched level with a model switch ...' (remote-settings-reasoning.case.tsx) drives exactly this input: fixture routing ['local'] (remote-fixtures.ts:4), local publishes ['none','low','high'], pick `medium` on `other`. It passes only because the mocked Hub answers `applied` for the invoke. A level-only pick of the same kind (no config change) is also refused, as on base. That is not a regression, but it is the same offered-set gap.",
  "suggested_fix": "Offer only levels the whole selected set publishes, whatever the stored level. `const offered = (candidate?.reasoningEfforts ?? []).filter(offeredByAll);`, where `offeredByAll` treats an unknown candidate as not offering, as the host does. This makes the panel's offered set equal to routing.validate's admission set for the `reasoning` command. It also leaves only one place in the panel that encodes the rule. Fix the case: either give the fixture routing a candidate set that publishes `medium`, or assert that `medium` is not offered while routing ['local'] is selected. Add a case where the draft baseline offers a level a routing candidate does not, and assert that the level is absent from the selector.",
  "evidence": "Read at 343ccb591, not executed. Panel: settings.tsx:66-69 (`targets`, `offeredByAll`, `storedUnpublished`, `offered` filtered only when storedUnpublished); :81-83 (save: a pick goes as `reasoning` after the PUT). Host: host.ts:1206-1213 (a `reasoning` command is lowered with `routing: proposedConfig?.routing ?? record.config.routing`); host.ts:692 (`else if (!routing.validate(config)) { status = \"rejected\"; reason = \"candidate-unavailable\"; }`); host.ts:1216 (a rejected config receipt becomes outcome errorCode `forbidden`). routing.ts:12-13 and :19-20 (`available` requires `candidate.reasoningEfforts.includes(config.reasoningEffort)` for the baseline and `config.routing.candidateIds.every(...)`). Hub: config.ts:19-22 checks the set only for ConfigChange bodies. Test: remote-settings-reasoning.case.tsx routingAvailability (local ['none','low','high'], other ['none','medium','high']) and the case that switches to `other`, picks `medium` and expects `invokes('reasoning')[0]` with `arguments: { effort: 'medium' }` and two 'Applied' receipts. remote-fixtures.ts:4 routing `candidateIds:['local'],fallbackCandidateId:'local'`. Base: the 921876592 panel (slice-01 '-' lines) put the pick in the single PUT, which config.ts:22 refuses whole.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const offered = (candidate?.reasoningEfforts ?? []).filter(effort => !storedUnpublished || offeredByAll(effort));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "panel-offers-level-host-routing-validate-refuses",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (offered: the draft baseline's levels; all-candidates filter only when forced)",
    "apps/hub-web/src/features/remote/settings.tsx:67 (offeredByAll: the right predicate, already present; unknown candidate counts as offering)",
    "apps/hub-web/src/features/remote/settings.tsx:81-83 (save: the pick is sent as `reasoning`, after the PUT when both)",
    "src/session/host.ts:1206-1213 (reasoning command lowered over record.config.routing)",
    "src/session/host.ts:692 (routing.validate refusal)",
    "src/session/routing.ts:13,19-20 (validate: baseline and every routing candidate must publish the level)",
    "src/hub/remote-v2/config.ts:22 (Hub admission: the same set, ConfigChange only; not applied to /commands/invoke)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (header switch: filters targets by the stored level and sends no level; checked, not affected)",
    "src/session/native-routing.ts:84 and src/session/native-classifier.ts:91 (turn-time candidate filters by config level; checked, consumers of the admitted level, not producers)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n reasoningEfforts apps/hub-web/src src/session src/hub/remote-v2 --glob '!*.test.*' --glob '!*.generated.*'`: 17 hits in 11 files, 4 in fixtures and test support. Each non-fixture hit is listed above and was classified as offering, admitting, or consuming. The panel is the only producer of a picked level."
  },
  "degradation_class": "behaviour-delta",
  "global_id": "2026-12-20-branch-origin-main-r04#review-architecture-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Host: `bun test src/session/zz-verify-r4.test.ts -t verify-r4` (copy of host.test.ts plus appended tests) -> 4 pass. Routing candidates m [none,low,medium,high] and n [none,medium,high], with routing enabled true and false. `reasoning low` -> status rejected, errorCode forbidden (logged 'verify-r4 R3 outcome true rejected forbidden' and 'false rejected forbidden'). The stored level stays none. Control: `reasoning medium` -> applied. Hub-web R3a (5-pass run): a session routed over local and other (other lacks low). The selector options are ['', 'none', 'low', 'high'], and Save sends a reasoning invoke with effort low.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root 3 lead. The only place the selector narrows to every candidate is the forced case (settings.tsx:64-69), and that comment and filter were added by this branch. The host's refusal (routing.ts:19-20 via host.ts:692 and :1211) predates the branch. The owner accepted that a model-plus-level save is two operations (journal.md:150), but that covers a second operation that can fail, not one the panel already knows will be refused. The suggested fix reuses the panel's own offeredByAll, giving one rule in the panel that matches the host's admission set, which makes the system more consistent. The baseline-only offer predates the branch; what this round added is the half-applied save. Confirmed by execution (verifier R3, R3a)."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-002",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "One admission rule, 'every selected candidate (baseline, routing set, fallback) publishes the level', now has four implementations. They treat edge candidates differently. Hub config.ts:22: an unknown or unavailable candidate fails. session/routing.ts:13: an unknown or unavailable candidate is invalid. host.ts:676-678 (new, the forced-level test): an unknown candidate does not publish, and availability is ignored. settings.tsx:67 (new): an unknown candidate offers, and availability is ignored. Two of these are new in this delta.",
  "impact": "No wrong outcome found today. Each divergent case ends in a validate or Hub refusal anyway. The cost lands on the next editor of the rule: each copy has to be changed in step, and F-001 shows that the panel already applies its copy at one site only.",
  "suggested_fix": "Optional. Keep the host's routing.validate as the authority and let the host's forced-level test call the same `available` predicate. In the panel, use one `offeredByAll` everywhere (see F-001), with unknown treated as not offering.",
  "evidence": "Read at 343ccb591: src/hub/remote-v2/config.ts:19-22; src/session/routing.ts:12-21; src/session/host.ts:676-678; apps/hub-web/src/features/remote/settings.tsx:66-67. Enumerated with the reasoningEfforts search in F-001.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 67,
  "quote": "const offeredByAll = (effort: Effort) => targets.every(id => { const item = routing.data?.candidates.find(c => c.candidateId === id); return item === undefined || item.reasoningEfforts.includes(effort); });",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-architecture-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One rule, four implementations (round obligation 7). 'Every candidate of this config publishes level L' now exists as: routing.validate's `available()` (src/session/routing.ts:12-21), the Hub's `candidates()` (src/hub/remote-v2/config.ts:21-22), the new host copy `publishesStoredLevel` (host.ts:676-678), and the panel's `offeredByAll` (apps/hub-web/src/features/remote/settings.tsx:66-67). The copies already differ. routing.validate and the Hub also require `available` and `reason === \"none\"`, and the host copy does not. The panel treats a candidate it cannot find as offering the level (`item === undefined ||`), while the host treats one as not publishing it (`?.includes(...) === true`). The host's own comment justifies its set as 'the set the Hub checks', which means it was kept in step with the other copies by hand.",
  "impact": "No wrong outcome today. routing.validate runs right after the decision (host.ts:692), so an unavailable or unknown candidate is refused on either branch. The cost lands on the next editor of the candidate check. A new condition added to routing.validate or to the Hub's candidates(), such as a per-candidate level policy, has to be repeated in applyConfig, or 'forced' and 'refused' drift apart: the host would keep the stored level for a set that validate then refuses, or force a carried level that validate would have accepted as stored. The panel copy's offered-levels defect is already filed in wave 1 (slice-01) and is not re-filed here.",
  "suggested_fix": "Let session/routing.ts own the rule. Either export a `publishes(config, level)` that validate uses for its level clause, and call it from applyConfig, or derive the branch from validate itself: keep the stored level when `routing.validate({ ...candidateConfig, reasoningEffort: record.config.reasoningEffort })` passes, else take the carried level. Either way the host's set and conditions come from the same code the refusal comes from.",
  "evidence": "Read at 343ccb591: host.ts:671-680 (comment 'the set the Hub checks', the predicate, its use in the stored config); routing.ts:12-21 (available(): candidateId, available, reason none, reasoningEfforts.includes; validate checks baseline and every candidateId and requires the fallback among them); src/hub/remote-v2/config.ts:21-22 (Set of baseline, candidateIds, fallback; available, reason none, includes(body.reasoningEffort)); settings.tsx:66-68 (targets, offeredByAll with `item === undefined ||`, storedUnpublished). Enumeration: `keryx ctx rg -n --all reasoningEfforts src/hub/remote-v2 src/remote-control --glob '!*.test.ts'` (config.ts:22 is the Hub's only check; the rest are generated validators and fixtures), `keryx ctx rg -n --all \"validate|reasoningEfforts\" src/session/routing.ts`, and `keryx ctx rg -n --all reasoningEffort` over settings.tsx and session-workspace.tsx (the header filter at session-workspace.tsx:169-170 is a fifth reader of the same fact). Not executed.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 676,
  "quote": "    const publishesStoredLevel = () => { const candidates = routing.availability().candidates;\n      return [proposed.baselineCandidateId, ...proposed.routing.candidateIds, proposed.routing.fallbackCandidateId]\n        .every((id) => candidates.find((candidate) => candidate.candidateId === id)?.reasoningEfforts.includes(record.config.reasoningEffort) === true); };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "candidate-set-publishes-level-four-copies",
  "class_scope": {
   "sites": [
    "src/session/host.ts:676-678 (new: publishesStoredLevel, ignores available/reason)",
    "src/session/routing.ts:12-21 (available() inside validate)",
    "src/hub/remote-v2/config.ts:21-22 (Hub candidates(), body level)",
    "apps/hub-web/src/features/remote/settings.tsx:66-68 (offeredByAll; unknown candidate counts as offering)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:169-170 (header compatibleCandidates filter)"
   ],
   "enumeration_method": "keryx ctx rg -n --all for reasoningEfforts over src/hub/remote-v2, src/remote-control (non-test), src/session/routing.ts, and reasoningEffort over the two hub-web producers; each hit read."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-architecture-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "One rule in four copies that already differ: available/reason are checked in validate and the Hub but not in the host copy, and an unknown candidate counts as offering in the panel but not in the host. The host comment 'the set the Hub checks' is new on this branch. No signal of intent."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "The fix for performance-w1:F-001 and highload-w1:F-003 copies ACP's reader instead of sharing it. Both hosts now keep their own `modelDefaultOwners` map: one cache owner per model, read through resolveSessionCapability and reduced by modelOwnDefaultEffort (src/acp/server.ts:2680-2697 and native-runtime.ts:197-208). The copies already differ in their key format (`JSON.stringify([providerId, modelId])` against `bindingKey(...)`) and in the store they name (`dir: options.shellConfigDir` against no dir). The point of both is that the value equals what the turn's loop reads.",
  "impact": "No wrong value today. The cost lands on the next change to how a host reads a model's own default. A change to the store location, the cache key or eviction (highload-w1:F-002 asks for a cap on this very map) has to be made twice. A host added later, for example a third shell, would copy it a third time. This is the shape round obligation 7 names.",
  "suggested_fix": "Move the owner map into harness/routing next to modelOwnDefaultEffort/resolveSessionCapability, for example `createModelDefaultEffortReader(options: { dir?: string })` returning `(providerId, modelId) => ReasoningEffortLevel | undefined`. ACP builds it with `shellConfigDir`, the native runtime with no dir, and any eviction policy then has one home.",
  "evidence": "Read at 343ccb591: native-runtime.ts:197-208; acp/server.ts:2679-2697. `keryx ctx rg -n --all \"modelDefaultOwners|modelOwnDefaultEffort\\(|loadModelOwnDefaultEffort\\(|resolveSessionCapability\\(\" src --glob '!*.test.ts'`: two owner maps (server.ts:2680, native-runtime.ts:198); the other readers are settings-state.ts:54 and reasoning-report.ts:83 (uncached, per command), and agent.ts:2709 (the loop's own owner = deps). Not executed.",
  "confidence": "high",
  "file": "src/session/native-runtime.ts",
  "line": 205,
  "quote": "    let owner = modelDefaultOwners.get(key);\n    if (owner === undefined) { owner = {}; modelDefaultOwners.set(key, owner); }\n    return modelOwnDefaultEffort(resolveSessionCapability(owner, { providerId: binding.actualProviderId, modelId: binding.actualModelId }).profile);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "model-default-owner-map-duplicated-acp-native",
  "class_scope": {
   "sites": [
    "src/session/native-runtime.ts:197-208 (new copy)",
    "src/acp/server.ts:2679-2697 (ACP copy)"
   ],
   "enumeration_method": "keryx ctx rg over src (non-test) for modelDefaultOwners, modelOwnDefaultEffort(, loadModelOwnDefaultEffort( and resolveSessionCapability(: 17 hits in 7 files, two owner maps."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-architecture-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The brief asked for the ACP pattern ('as ACP does', dispatches/T17.md:72). That asks for the same caching approach, not a second copy, and the copies already differ in key and dir. Upheld as reported."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-003",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "The forced level («Вынужденная смена») lives in applyConfig, which every config writer reaches, but only one producer can use it. The Hub panel picks a published level and carries it (settings.tsx:68-70, 84). The `model`, `connect.select`, `route.set` and `routing.configure` commands are lowered at host.ts:1206-1213 into a ConfigChange whose level comes from sessionConfigProposal. That is always the stored `config.reasoningEffort` (session-settings.ts:37, :40, :41). For a target set that does not publish it, the forced branch takes that same stored level back, and routing.validate refuses it (`candidate-unavailable`, reported as `forbidden` in the command outcome). The header switch hides such candidates instead (session-workspace.tsx:169-170). So 'switch to a model that does not publish the session's level' works from one surface and is refused or hidden on the others. The applyConfig comment lists 'the model and routing commands' among the changes the forced rule covers. The level written in the forced case is also chosen by the producer, not by the host, although this branch has a host-side clamp rule (nearestPublishedLevel, which clamps up to a level that reasons).",
  "impact": "No regression: on origin/main the same command was refused by the same routing.validate, and the operator decision addressed the panel's blocked Save. It is recorded so the owner can decide whether the CLI/TUI/Hub `model` command should get the same forced change. Trigger: a session at `xhigh` (on m), then `model n` where n publishes up to `high`. Outcome: refused, while the panel completes the same switch with a forced pick.",
  "suggested_fix": "Owner question. Option A: when the carried level is not published by the new set, the host derives the forced level itself (nearestPublishedLevel over the levels every new candidate publishes). Every producer then gets one outcome, and sessionConfigProposal needs no change. Option B: keep commands refused, but say so in the applyConfig comment and give the refusal a reason that names the level. Today `candidate-unavailable` / `forbidden` does not say why.",
  "evidence": "Read at 343ccb591: host.ts:667-680 (comment and branch), :691-692 (validate after the decision), :1206-1213 (command lowering); session-settings.ts:32-41 (every proposal carries config.reasoningEffort); routing.ts:13 (includes(config.reasoningEffort)); session-workspace.tsx:169-185; settings.tsx:64-70, :84. Decision text: journal.md:157-162 and dispatches/T17.md:131-144 (the panel carries the pick; the header switch is 'a separate entry point'; commands are not mentioned). Not executed.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 680,
  "quote": "      reasoningEffort: choosesReasoning || !publishesStoredLevel() ? proposed.reasoningEffort : record.config.reasoningEffort, routing: proposed.routing,",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "forced-level-reachable-only-from-panel",
  "global_id": "2026-12-20-branch-origin-main-r04#review-architecture-w2:F-003",
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-004",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Quantified over-claim (round obligation 2). host.ts:670 says a model switch 'can never choose or move' the stored level. The block comment in host.test.ts:573-575 says a ConfigChange 'never chooses and never moves the stored level, whatever level it carries'. The forced branch two lines later (host.ts:680) moves it. The same test file asserts the move: 'a model switch to a model that does not publish the stored `xhigh` stores the carried `high`', and the routing-forced case stores `medium`.",
  "impact": "The code is correct. The cost lands on the next reader of applyConfig or of the flow-550 test block. They read 'never moves' as an invariant, for example when deciding whether a reauthorized or queued ConfigChange can change what a metered candidate sends, and miss the forced path, which only the following comment sentence carves out.",
  "suggested_fix": "Word both as 'keeps the stored level unless the changed candidates do not publish it (the forced level, which is stored without becoming a choice)'. In host.test.ts, put the forced cases under the same block comment or name the exception there.",
  "evidence": "`keryx ctx rg -n --all \"never moves the stored level|can never choose or move it\" src/session`: host.ts:670, host.test.ts:574. Contradicting code and tests: host.ts:680; host.test.ts forced cases (slice-02, 'stores the carried `high`', 'routing-forced' -> `reasoningEffort: \"medium\"`).",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 670,
  "quote": "    // stored level, whatever level it carries, so an untouched save or a model switch can never choose or move it.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "never-moves-stored-level-overclaim",
  "global_id": "2026-12-20-branch-origin-main-r04#review-architecture-w2:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "'Can never choose or move' (host.ts:670, host.test.ts:574) contradicts the forced branch two lines later. The carve-out sentence at :671-673 softens the claim but does not remove it. Both comments are new on this branch."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:F-001",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "Outside the forced case («Вынужденная смена»), the panel checks a picked level only against the draft baseline. offered is filtered by offeredByAll only when storedUnpublished is true, and sendsLevel (settings.tsx:62) never checks that the pick is offered at all. A pick that the routing set or fallback does not publish (for example `medium`, with `local` in routing.candidateIds) therefore goes out as the `reasoning` command after the configuration change has applied. The host lowers that command to a config whose reasoningEffort is the pick, and routing.validate refuses it, because every routing candidate must publish the level (routing.ts available()). The result is a partial save: the baseline switch, confirmed on its card, applies, and the level is rejected. The notice then says 'Use current versions, pick the level again and request it', and the same pick fails again for as long as the routing set is unchanged. A variant: when the operator picks a level and then switches the baseline to a model that does not offer it, the selector shows 'Keep current' (value is '' because offered lacks the pick). The draft still holds the pick, so LevelHint says 'Sent as a separate reasoning command' and the level is sent and refused after the switch applies. On base (origin/main) the same panel input went in one PUT with the pick, and the Hub's candidates() refused it with 409 candidate-unavailable before anything changed.",
  "impact": "Trigger: a Hub session whose routing candidates or fallback do not all publish a level that the draft baseline publishes. The operator picks that level and also changes baseline or routing, then saves (and confirms the model-change card, which a baseline switch always asks for). Outcome: the model changes and the level does not. The retry the panel suggests cannot succeed, and the selector keeps offering the level. On base the save was refused atomically and the session was unchanged. Minor: the error is visible and nothing is sent at a level the user did not pick. The user's intended save is split, though, and the panel's guidance is wrong.",
  "suggested_fix": "Filter offered by offeredByAll always, not only when storedUnpublished. Require offered.includes(pick) in sendsLevel (or clear draft.reasoningEffort when the baseline or routing change drops the pick), so a pick the new candidate set does not publish is never sent and never hidden behind 'Keep current'. Fix the case 'a touched level with a model switch' in remote-settings-reasoning.case.tsx: today it picks `medium` while sessionFixture's routing.candidateIds is ['local'], which publishes only none/low/high, and its mocked Hub answers 'applied' where the real host rejects. Either put `other` in the routing set or pick a level both candidates publish. Add a case where the pick is not offered by a routing candidate and assert that Save is disabled or the option is absent.",
  "evidence": "Head 343ccb591, read: settings.tsx:62 (sendsLevel: no check against offered), :66-70 (targets = baseline + routing.candidateIds + fallback; offered filtered only `!storedUnpublished || offeredByAll`; carried only when storedUnpublished), :119 (Select value `pick !== null && offered.includes(pick) ? pick : ''`, option '' = 'Keep current'), :81-84 (save: PUT with `carried ?? stored`, then chain), :93-98 (level sent once the config applies). Host: host.ts:1207-1213 lowers `reasoning` to applyConfig with reasoningEffort = the pick and the current routing; host.ts:674-682 (choosesReasoning -> config.reasoningEffort = proposed); host.ts:690 `else if (!routing.validate(config)) { status = \"rejected\"; reason = \"candidate-unavailable\"; }`; routing.ts:12-21 (validate requires available(id, config) for the baseline and every routing.candidateIds entry, and available() requires reasoningEfforts.includes(config.reasoningEffort)). Hub invoke (session-operations.ts:56-61) checks only versions, idleFence, catalogue digest and the argument schema, so the refusal comes from the host. Base: `git show origin/main:apps/hub-web/src/features/remote/settings.tsx` save() PUTs `reasoningEffort:draft.reasoningEffort` in the one ConfigChange, and config.ts:20-23 candidates() fails 409 candidate-unavailable when any of baseline/routing/fallback lacks it. Test: remote-settings-reasoning.case.tsx 'a touched level with a model switch' uses record = sessionFixture with routing candidateIds ['local'] (remote-fixtures.ts:4), and routingAvailability gives local ['none','low','high']. It picks 'medium' and the mocked /commands/invoke answers applied, so the case pins the flow the real host refuses. Refute: I looked for any other check of the pick against routing candidates in the panel (offeredByAll is used only in storedUnpublished/offered/carried) and for a Hub-side check on the invoke path (none). Not executed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "  const offered = (candidate?.reasoningEfforts ?? []).filter(effort => !storedUnpublished || offeredByAll(effort));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:62 (sendsLevel does not require the pick to be offered)",
    "apps/hub-web/src/features/remote/settings.tsx:69 (offered filtered by every selected candidate only in the forced case)",
    "apps/hub-web/src/features/remote/settings.tsx:119 (selector shows 'Keep current' for a pick that is still sent)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx 'a touched level with a model switch' (pins a pick the routing candidate does not publish as applied)"
   ],
   "enumeration_method": "Every reader of pick/draft.reasoningEffort in settings.tsx (keryx ctx rg over the file: sendsLevel, carried, Select value, save, clearPick), plus the one consumer of the sent level: the host's `reasoning` lowering (host.ts:1207) into applyConfig/routing.validate."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-degradation-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-architecture-w1:F-001 (root 3), with the hidden-pick variant of review-logic-w1:F-002."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:F-002",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "A save that changes the configuration and also carries a picked level sets chain = waiting. The chain leaves `waiting` only when the config receipt is `applied` (ready) or when the PUT errored or the receipt is `rejected` (configFailed). A configuration card that expires unanswered reaches neither state. The Hub refuses the late confirm with 409 approval-expired and does not touch the operation (config.ts:30). The host keeps the pending confirmation and never re-answers the operation (host.ts:1066-1071 answers only a confirm request). So the receipt stays `confirmation-required`, the chain stays `waiting`, and `saving` disables Save and the 'Show level in force' button. The 'Use current versions' rebase (settings.tsx:134) resets the draft but not the chain, so even a later config-version change does not free Save. Nothing in the panel clears the chain except a new save(), which returns early while saving. On base (origin/main), the Save gate was `!control.active||stale||action.isPending||!candidate?.available||draft.routing.candidateIds.length===0`, so after an expired card the operator could simply save again.",
  "impact": "Trigger: the operator picks a level and switches the baseline (always a card) or changes routing on a metered set, saves, and lets the card expire (or leaves and returns after the deadline). Outcome: Save stays disabled with 'Sent once the configuration change applies.' until the session view is left and reopened (Settings is mounted with the workspace, sessions.tsx:421, so only a remount resets the useState chain). No configuration change can be saved from the panel meanwhile, and no message says why. Minor: recoverable by navigating away, and it needs an abandoned card. A configuration change queued at idle and later suspended by another applied change probably holds the chain the same way (its receipt stays `queued`), but I did not trace the Hub's operation status for a suspended queue item.",
  "suggested_fix": "Treat every terminal or stuck state as an end of the chain, not just `rejected`. Move the chain to `skipped` when the config card has expired (receipt.confirmation and Date.parse(expiresAt) <= now), when the receipt's configVersion can no longer apply (record.config.configVersion moved past draft.configVersion without this operation applying), and when the operator rebases. Clear the chain in the 'Use current versions' handler. Or keep Save enabled and let a new save() replace a waiting chain. Add a case: config answers confirmation-required with a past expiresAt; assert that Save becomes enabled again (or a rebase re-enables it).",
  "evidence": "Head 343ccb591, read: settings.tsx:72 (saving includes chain waiting), :88 (`configFailed = action.isError || configStatus === 'rejected'`), :90 (ready needs configStatus === 'applied'), :93-98 (the effect only ever moves waiting to skipped or sent), :80 (save returns early while saving), :134 (rebase resets draft only), :136 (Save disabled on `saving`). Hub: config.ts:30 `if (Date.parse(pending.card.expiresAt) <= Date.now()) fail(409, \"approval-expired\", ...)` throws before any write. A search of src/hub/remote-v2 for expiresAt handling (keryx ctx rg 'confirmation-required|expiresAt' src/hub/remote-v2) shows the remote_confirmation deadline checked only on the confirm routes (config.ts:30, :44; session-operations.ts:38), with no sweep that rewrites the operation's receipt. Host: pendingConfigurations is answered only through a confirm-command (host.ts:1066-1095), and deny emits a rejected receipt, so deny is handled (configFailed). Base: `git show origin/main:apps/hub-web/src/features/remote/settings.tsx` Save gate quoted above, with no chain. Tests: remote-settings-reasoning.case.tsx covers rejected config ('a configuration change that does not apply leaves the level unsent') but no expired or abandoned card. Refute: I looked for any other setChain(null) or a phase transition on expiry or rebase in settings.tsx and found only save() and the effect. Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 72,
  "quote": "  const saving = action.isPending || level.isPending || chain?.phase === 'waiting';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:72 (saving gates Save on chain waiting)",
    "apps/hub-web/src/features/remote/settings.tsx:88 (configFailed covers only error and rejected)",
    "apps/hub-web/src/features/remote/settings.tsx:134 (rebase does not clear the chain)"
   ],
   "enumeration_method": "Every setChain call and every reader of chain in settings.tsx (keryx ctx rg 'setChain|chain\\?' over the file): save() lines 81-82, the effect lines 94/96, saving :72, and the render block."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-degradation-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-highload-w1:F-001 (root 1), reported at minor."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-001",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "Take a direct ConfigChange whose only difference from the stored config is reasoningEffort, outside the forced case. The host now drops the level and still answers `applied`. It gives the change a new configVersion (host.ts:705 `record.config = config; record.version++`), and the applied branch suspends every queued item pinned to the previous config version (host.ts:723). No card is asked, because meteredLevelChanges() sees no change in what is sent. Nothing in the receipt tells the sender that the level was not applied: ConfigReceipt reason stays `none`. The panel on this branch never sends this shape, since it PUTs `carried ?? stored` and sends a pick as the `reasoning` command. The producers that do send it are the base panel, served by a Hub that has not been upgraded, any other client of PUT /config, and a ConfigChange queued in the Hub or host before the machine was upgraded and replayed after (events.ts:140/148, host.ts:175). On base (merge base 792e97a96), the same request stored the level: host.ts:651 `reasoningEffort: proposed.reasoningEffort`. The base panel produced exactly this request when the user picked a level (settings.tsx:20 `reasoningEffort:draft.reasoningEffort,routing:draft.routing`).",
  "impact": "Trigger: version skew, which the owner's round-4 decision itself names as the reason for not changing the protocol. A Hub still on base serves the panel that sets the level through PUT /config, and the machine runs this branch. The operator picks a level and saves. Outcome: the save reports applied, and the level is unchanged after the next refresh. The operator's explicit pick is lost with a success receipt. Any message or command queued behind it is suspended and must be reauthorized, although nothing changed. This is minor: the trigger needs mixed versions or a non-panel client, nothing is sent at a level the user did not pick, and the Commands panel's `reasoning` remains a way to set the level. I do not dispute the decision to keep the stored level when a save also changes the model or routing. This finding is about the receipt and the version bump for a change that, after the level is dropped, changes nothing.",
  "suggested_fix": "When a direct ConfigChange (no command name) carries a level that differs from the stored one, is not forced, and leaves the baseline and the routing unchanged, answer `rejected` with an existing reason (for example `policy-changed`) instead of `applied`. An older panel then shows a failure the operator can act on. At least, do not bump configVersion or suspend the queue for a change that is identical to the stored config once the level is dropped. Add a host.test case: a level-only ConfigChange { reasoningEffort: 'high' } over a stored `none` gives a non-applied receipt (or an unchanged configVersion), and a queued message stays queued.",
  "evidence": "Head 343ccb591, read: host.ts:674 (choosesReasoning only for the `reasoning` command), :676-680 (non-forced: config keeps record.config.reasoningEffort), :682 (switchesModelOrRouting false for a level-only change), :685-690 and :694 (no card: the metered levels before and after are equal), :705 (applied: record.config = config, record.version++), :716-718 (ConfigReceipt status `applied`, configVersion = the new version, reason `none`), :723 (queued items with the old expectedConfigVersion become suspended). The ConfigReceipt type has no reason for a dropped field (generated/types.ts:35: reason none | busy | stale-version | policy-changed | confirmation-required | candidate-unavailable). Hub: config.ts:10-17 accepts the PUT after candidates() (which checks the request's level, not the stored one), and events.ts:90-93 records the operation as applied, with the config read from the machine's SessionRecord. Base, read: `git show 792e97a96:src/session/host.ts` :651 stores `proposed.reasoningEffort`; `git show 792e97a96:apps/hub-web/src/features/remote/settings.tsx` :20 save PUTs `reasoningEffort:draft.reasoningEffort`. The head tests pin `applied` for this shape as intended for in-repo echoes: host.test.ts 'panel-untouched-high' and 'stale-save', both `steps.config(..., { reasoningEffort: \"high\" })` with 'apply'. Refute: I looked for a guard that refuses or flags a dropped level in applyConfig, the Hub's configChange and events.ts, and found none. I looked for a protocol version gate that keeps a base Hub off a new machine, and found none in the files read; the owner decision text in the payload ('older Hubs and machines refuse unknown ConfigChange fields') treats skew as real. The in-repo producers of ConfigChange are settings.tsx:83 and session-workspace.tsx:184 (`keryx ctx rg` for ConfigChange over src, apps and scripts, excluding tests: 11 files, the rest Hub replay and host restore). Neither sends a dropped level at head, so the harm is limited to skew and outside clients. Not executed.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 680,
  "quote": "reasoningEffort: choosesReasoning || !publishesStoredLevel() ? proposed.reasoningEffort : record.config.reasoningEffort",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "dedupe_key": "configchange-level-only-applied-as-noop",
  "class_scope": {
   "sites": [
    "src/session/host.ts:680 (the level is dropped from a non-choosing, non-forced change)",
    "src/session/host.ts:705 (the no-op is still committed with a new configVersion)",
    "src/session/host.ts:716-718 (the receipt says applied, reason none)",
    "src/session/host.ts:723 (queued items pinned to the old version are suspended)",
    "src/hub/remote-v2/events.ts:140 and :148 (a stored ConfigChange replayed after an upgrade)"
   ],
   "enumeration_method": "search-derived: `keryx ctx rg -n --all` for the ConfigChange type over src, apps and scripts, excluding tests and generated files (20 hits in 11 files), then the applyConfig commit path read in full (host.ts:663-734)."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-20-branch-origin-main-r04#review-degradation-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same scratch test as logic-w2:F-002 (3 pass, 0 fail): level-only ConfigChange `high` on stored low -> receipt applied, reason none, configVersion bumped 1 -> 2, stored level still low, no confirmation card. The finding's further consequence (queued items pinned to the old configVersion become suspended, host.ts:723) was not exercised in this run; the version bump that triggers it was observed.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "owner-decision",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "intent_signals": [
    {
     "ref": "journal.md:145-150",
     "says": "owner «Командой reasoning»: a ConfigChange always keeps the stored level and never chooses; protocol unchanged"
    },
    {
     "ref": "792e97a96:src/session/host.ts applyConfig (base ~649-668)",
     "says": "base applies an unchanged ConfigChange with a configVersion bump and suspends older-version queued items"
    }
   ],
   "reasoning": "Duplicate of review-logic-w2:F-002 (root 6), held on the same question. The reviewer does not dispute keeping the stored level, only the `applied` receipt and the version bump. The bump matches the base host's handling of an unchanged change, and the receipt for a skewed producer is the owner's mixed-version call.",
   "question": "review-degradation-w2:F-001 (same root as review-logic-w2:F-002): should a level-only ConfigChange whose level is dropped be answered with something other than `applied` and a new configVersion, or is that accepted under «Командой reasoning»?",
   "options": [
    "uphold — answer a dropped-level, otherwise unchanged ConfigChange as rejected or skip the version bump",
    "dismiss — accepted: it behaves like any unchanged ConfigChange, and the level is kept by the owner's rule"
   ]
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-002",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "Before this round, bridge.network.test.ts and bridge.queue.network.test.ts were the Hub-to-real-host tests that changed a reasoning level: a queued ConfigChange with `low`, then a reauthorized one back to `none`, asserting config.reasoningEffort through the Hub. Both now toggle routing.enabled, and that is correct for the new rule. Nothing replaced them for the path the panel now depends on to set a level: POST /commands/invoke `reasoning` through a real Hub to a real host. That path includes the host lowering the command into applyConfig, the card that a metered change of a config-class command produces and the Hub's command-outcome checks on it (events.ts:103-110), the confirm route (session-operations.ts:34-53), and the Hub's resultSchema validation of sessionConfigCommandResult (events.ts:99). The hub-web case mocks the Hub and writes the catalogue entry by hand. host.test drives the host in-process.",
  "impact": "No defect shown. A Hub-side regression on that path would leave every suite green, for example a refused command-outcome card for a lowered config command, or a result that fails the catalogue's resultSchema. The panel would then be unable to set a level at all.",
  "suggested_fix": "Add one network test to bridge.network.test.ts: claim control, invoke `reasoning` with { effort: 'high' } through the Hub on a metered candidate, answer the card through /commands/confirm, and assert the session config's reasoningEffort is `high` and that the next turn's request carries it.",
  "evidence": "slice-02 hunks @@277,299 (bridge.network.test.ts) and @@81,89 / @@100,108 (bridge.queue.network.test.ts): the `reasoningEffort:'low'` expectations were replaced by `routing.enabled` ones. `keryx ctx rg` for a `reasoning` commandName invocation over src and apps tests (*.test.ts, *.case.tsx) gives hits only in remote-settings-reasoning.case.tsx (mocked Hub), terminal-adapter.test.ts (request shape only) and host.test.ts (in-process). `keryx ctx rg reasoning` over src/lib/hub-machine and src/hub tests gives no invoke of `reasoning`. Not executed.",
  "confidence": "high",
  "file": "src/lib/hub-machine/bridge.network.test.ts",
  "line": 280,
  "quote": "// Flow 550: a configuration change keeps the stored level, so the first queued change turns routing on and the second turns it off again.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "degradation_class": "blind-test",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-degradation-w2:F-002",
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE4-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The SaveChain added in this round ends only when the configuration change applies (`ready`, line 90: configStatus === 'applied') or fails (`configFailed`, line 88: a transport error or status 'rejected'). ConfigReceipt has four statuses (src/remote-control/generated/types.ts:35: queued | applied | rejected | confirmation-required). A chain with afterConfig is created only when one save sends both a level and a configuration change, and sendsConfig with a level means configChanges (line 63): the baseline or the routing changes. The host answers every such change with confirmation-required until a card is allowed (host.ts:694, `switchesModelOrRouting`). If that card is never answered and expires (the Hub admits cards of at most 5 minutes, events.ts:86), or the host drops it (pendingConfigurations.clear() at host.ts:921, :938, :1401 and :1438 emits no receipt for the original operation), or the Hub refuses the answer (config.ts:28-31: stale-reference, approval-expired, stale config version), then the original operation stays confirmation-required and the chain stays 'waiting' forever. `saving` (line 72) includes `chain?.phase === 'waiting'`, so Save (line 136) and 'Show level in force' (line 128) stay disabled, and 'Sent once the configuration change applies.' stays on screen. 'Use current versions' (line 134) resets the pick, not the chain. Two siblings of the same missing end state: the follow-up sets phase 'sent' (line 96) before calling sendLevel, and sendLevel returns with no request when control.binding is null (line 74). A lease lost while waiting therefore drops the level silently: there is no outcome, levelFailed (line 103) stays false so no levelFailedAfterConfig notice appears, and the hint still says the pick is sent. Also, configFailed ignores observed.error, the GET of the operation failing.",
  "impact": "Trigger: in the Hub settings panel the operator switches the baseline model, or changes routing, and picks a reasoning level, then saves. The configuration card appears, as it always does for that change (host.ts:694). The operator does not answer it before it expires, or the session's lease or generation changes so that the host drops it. Outcome: for as long as the session view stays mounted, the panel cannot save any settings change and cannot read the level in force, and nothing says why. The only ways out are to open another session and come back (SessionSurface is keyed by sessionId, sessions.tsx:328, so the chain state resets) or to reload the page. On origin/main and at 921876592, Save was disabled only while the PUT itself was pending. The case file never drives this path: every chained case answers the PUT with applied, queued or rejected (remote-settings-reasoning.case.tsx:37-39, :121, :136, :175), never with the confirmation-required the host returns for a baseline switch.",
  "suggested_fix": "Give the chain an end for every outcome other than applied. Treat configStatus 'confirmation-required' as 'skipped' when receipt.confirmation.expiresAt has passed (the 1 Hz controller tick re-renders) or when its expectedConfigVersion no longer equals record.config.configVersion. Also skip on observed.error. Or count 'waiting' as `saving` only while the configuration receipt is pending or queued, and let 'Use current versions' clear a chain that is not 'sent'. In the follow-up, check control.binding and catalogue.data before setting 'sent'; when the level cannot be sent, set 'skipped' with its own copy. Add a case where the PUT answers confirmation-required with a card that expires, and assert that Save becomes enabled again and the level step says the level was not sent. Add a second case where the card is allowed, and assert that the level goes only after the original operation reads applied.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:72 (`const saving = action.isPending || level.isPending || chain?.phase === 'waiting';`), :82 (chain created 'waiting' only when sendsLevel and sendsConfig), :88 (configFailed), :90 (`ready` requires configStatus === 'applied'), :92-98 (the only effect that moves a 'waiting' chain), :96-97 (phase set to 'sent' before followUp), :74 (sendLevel returns silently without a binding), :103 (levelFailed reads only level.isError and levelStatus), :128 and :136 (both buttons disabled by `saving`), :134 (rebase resets reasoningEffort only). `keryx ctx rg -n \"setChain|chain\\?\\.|chain\\.phase\" settings.tsx` lists every transition: :81 'sent', :82 'waiting' or null, :94 'skipped', :96 'sent'; none leaves 'waiting' on confirmation-required. Host: host.ts:694 (`else if (!confirmedConfigurations.has(operation.operationId) && (switchesModelOrRouting || meteredLevelChanges()))` gives confirmation-required); host.ts:1073-1085 (only an explicit deny emits a 'rejected' receipt for the original operation); `keryx ctx rg -n pendingConfigurations src/session/host.ts`: the clears at :921, :938, :1401 and :1438 emit nothing. Hub: events.ts:90 (the original operation's record changes only on a machine config-receipt); config.ts:28-31 (the confirm is refused on expiry or a stale binding, and the original stays as it was). Test: remote-settings-reasoning.case.tsx `hub.config` is configReceipt('applied', 2) by default, configReceipt('queued') at :121 and configReceipt('rejected') at :175.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 88,
  "quote": "const configFailed = action.isError || configStatus === 'rejected';",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "dedupe_key": "hub-settings-save-chain-no-terminal-for-unresolved-card",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:88 (configFailed: transport error or 'rejected' only)",
    "apps/hub-web/src/features/remote/settings.tsx:90 (ready: 'applied' only)",
    "apps/hub-web/src/features/remote/settings.tsx:72 (saving includes the 'waiting' phase)",
    "apps/hub-web/src/features/remote/settings.tsx:128 (Show level in force disabled by saving)",
    "apps/hub-web/src/features/remote/settings.tsx:136 (Save disabled by saving)",
    "apps/hub-web/src/features/remote/settings.tsx:134 (rebase resets the pick, not the chain)",
    "apps/hub-web/src/features/remote/settings.tsx:96-97 with :74 ('sent' set before a send that can return silently)",
    "apps/hub-web/src/features/remote/settings.tsx:81 (level-only chain: starts 'sent', ends with the level outcome; not affected, listed as checked)",
    "src/session/host.ts:694 (every baseline or routing change returns confirmation-required)",
    "src/session/host.ts:921, :938, :1401, :1438 (pending configuration cards dropped with no receipt)"
   ],
   "enumeration_method": "`keryx ctx rg -n \"setChain|chain\\?\\.|chain\\.phase\" apps/hub-web/src/features/remote/settings.tsx` (16 hits: every transition and every reader of the chain), mapped against the four ConfigReceipt statuses in src/remote-control/generated/types.ts:35; `keryx ctx rg -n pendingConfigurations src/session/host.ts` for every place a pending card is dropped; `keryx ctx rg -n \"updateOperation\\(\" src/hub/remote-v2` (events.ts:50, :90, :113, :114) for every way the original operation's record can change."
  },
  "degradation_class": "behaviour-delta",
  "global_id": "2026-12-20-branch-origin-main-r04#review-frontend-w1:FE4-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-highload-w1:F-001 (root 1). It also names the host's silent pendingConfigurations.clear() sites and a sibling end state: 'sent' is set before sendLevel can return silently without a binding (settings.tsx:74, :96). That sibling has no intent signal either. Not in the verifier's run; same root."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE4-002",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The levels the selector offers, and the pick a save sends, are not the levels the host accepts for the `reasoning` command. The reasoning command goes through applyConfig (host.ts:1211). There, routing.validate (src/session/routing.ts:16-21) requires the new level in the baseline and in every routing.candidateIds entry, whether or not routing is enabled. A level that fails it is rejected as candidate-unavailable (host.ts:692), and the command outcome becomes rejected/forbidden (host.ts:1214-1216). The panel already computes the right set (`offeredByAll` over `targets`, lines 66-67) but narrows the list with it only when the stored level is unpublished (line 69). Otherwise it lists every level of the draft baseline. Separately, the baseline onChange (line 110) and the routing onChanges (lines 129-132) keep draft.reasoningEffort. The Select then masks a pick the new list lacks (line 119: `value={pick !== null && offered.includes(pick) ? pick : ''}`) and shows 'Keep current'. But sendsLevel (line 62), the chain (line 82) and LevelHint `picked` (line 118) still count the hidden pick. So two kinds of level go out as the reasoning command after the configuration change has applied, and the host refuses both: a listed level that a routing candidate does not publish, and a pick hidden behind 'Keep current'.",
  "impact": "Trigger 1, using the case file's own fixture: a session on `local`, stored `none`, routing candidateIds ['local'] (remote-fixtures.ts:4). Switch the baseline to `other`, pick `medium` (listed, because `other` publishes it), save, and allow the card. Outcome: the model switch applies. Then `reasoning medium` is refused, because `local`, a routing candidate, does not publish medium. The panel shows 'The configuration change applied, the level change did not. Use current versions, pick the level again and request it.', and picking it again can never succeed. The case 'a touched level with a model switch' (remote-settings-reasoning.case.tsx:120-149) pins exactly this sequence as applied, only because the mock answers every invoke with applied. Trigger 2: on `local`, pick `low`, then switch the baseline to `other`. The selector shows 'Keep current' while the hint says 'Sent as a separate reasoning command; the session keeps it as its choice.'. Save sends `reasoning low` after the switch, and the host refuses it. The operator sees a level change they never saw selected fail. Before this round, the same unpublished level was refused up front: it travelled in the one PUT, and the Hub's candidates() check (config.ts:22) refused the whole save, so nothing applied. Now the model switch applies, and the level fails afterwards as a separate operation.",
  "suggested_fix": "Narrow the list the way the Hub and the host check it, always: `const offered = (candidate?.reasoningEfforts ?? []).filter(offeredByAll);`. That also removes offered's dependency on storedUnpublished, and through it on sendsLevel. Derive the effective pick as `draft.reasoningEffort !== null && offered.includes(draft.reasoningEffort) ? draft.reasoningEffort : null`, and use it for sendsLevel, carried, the chain and LevelHint. Alternatively, clear the pick in the baseline and routing onChange handlers when the new list lacks it. Fix the case fixture so that the chained case uses a level every routing candidate publishes. Add two cases: with routing candidateIds ['local'] and baseline `other`, `medium` is not offered; and picking `low` on `local` then switching to `other` sends no reasoning invoke and does not show the 'picked' hint.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:58 (`pick = draft.reasoningEffort`), :62 (sendsLevel does not check `offered`), :66-67 (targets and offeredByAll, the same set as config.ts:21 and host.ts:677), :69 (narrowing only when storedUnpublished), :70 (carried checks offered: correct), :82 (the chain takes the raw pick), :110 (baseline onChange keeps reasoningEffort), :118-119 (hint from sendsLevel; Select value masked to ''), :129-132 (routing onChanges keep reasoningEffort). Host: routing.ts:12-13 (`available` requires `candidate.reasoningEfforts.includes(config.reasoningEffort)`) and :19-20 (baseline and `config.routing.candidateIds.every(...)`); host.ts:680 (the reasoning command stores the requested level, because choosesReasoning), :692 (`else if (!routing.validate(config)) { status = \"rejected\"; reason = \"candidate-unavailable\"; }`), :1209-1216 (command outcome errorCode 'forbidden' on rejected). Fixture: remote-fixtures.ts:4 routing `candidateIds:['local']`; case file :31-32 (`local` publishes none, low, high; `other` publishes none, medium, high); :124-125 (baseline `other`, pick `medium`); :143-144 (expects the `reasoning medium` invoke and an applied outcome). Base: slice-01 line 706 (the old Select listed candidate levels, and the pick went in the single PUT that config.ts:22 checks).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const offered = (candidate?.reasoningEfforts ?? []).filter(effort => !storedUnpublished || offeredByAll(effort));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-settings-level-offered-beyond-host-validate",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (offered narrowed by offeredByAll only when the stored level is unpublished)",
    "apps/hub-web/src/features/remote/settings.tsx:62 (sendsLevel counts a pick not in offered)",
    "apps/hub-web/src/features/remote/settings.tsx:82 (the chain takes the raw pick)",
    "apps/hub-web/src/features/remote/settings.tsx:118 (LevelHint picked={sendsLevel} for a hidden pick)",
    "apps/hub-web/src/features/remote/settings.tsx:119 (Select masks the hidden pick as 'Keep current')",
    "apps/hub-web/src/features/remote/settings.tsx:110 (baseline onChange keeps the pick)",
    "apps/hub-web/src/features/remote/settings.tsx:129-132 (routing onChanges keep the pick)",
    "apps/hub-web/src/features/remote/settings.tsx:70 (carried checks offered: correct, listed as checked)",
    "src/session/routing.ts:16-21 and src/session/host.ts:692 (the host check the panel must match)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:120-149 (the case pins a level the host would refuse)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all reasoningEffort apps/hub-web/src` (every reader and writer of the level in hub-web: settings.tsx :21, :51, :58, :67, :69, :84, :102, :121, :134; reasoning-in-force.ts; session-workspace.tsx :170, :184), plus every setDraft call in settings.tsx (:110, :121, :129-133, :134) for writers that keep the pick. The host side is the one validator the reasoning command reaches (host.ts:1211 into applyConfig :692, routing.ts validate)."
  },
  "degradation_class": "behaviour-delta",
  "global_id": "2026-12-20-branch-origin-main-r04#review-frontend-w1:FE4-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-architecture-w1:F-001 (root 3), and it includes the hidden-pick shape of review-logic-w1:F-002. Not in the verifier's run, but it rests on the same executed root."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE4-003",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The panel's own `reasoning.show` read is a fenced session command: the Hub keeps row.pending until the machine answers, and idleFence answers 409 session-busy to the config PUT and to every other invoke meanwhile. The read button is disabled while saving (line 128), but Save is not disabled while the read is in flight: `saving` does not include `inForce.level.state === 'reading'`. The case 'while the read is on its way the panel says so, and Save stays enabled' (remote-settings-reasoning.case.tsx:297-309) pins this. The brief's 'Save never waits on a level-in-force read' was about not gating Save on the read's result, not about letting Save run into the slot the read holds.",
  "impact": "Trigger: the operator clicks 'Show level in force' and then Save before the machine answers (one Hub-to-machine round trip). Outcome: the PUT, or the level-only reasoning invoke, is refused with 409 session-busy. In a chained save, the level step shows 'Not sent: the configuration change did not apply.'. The refusal is shown and saving again works, so nothing is lost. The cost is a Save button the panel knows will be refused.",
  "suggested_fix": "Add `inForce.level.state === 'reading'` to the Save button's disabled expression and to save()'s early return, with the existing 'Reading the level in force…' hint as the reason. Change the case at :297-309 to assert that Save is disabled while reading and enabled after the answer.",
  "evidence": "settings.tsx:72, :128 (`disabled={!inForce.canRead || saving}`), :136 (the Save disabled expression has no reading term). reasoning-in-force.ts:46 (`reading`). Hub: session-operations.ts:57 (`idleFence(row)` on invoke), config.ts:12-15 (configChange goes through sessionCommand, and the Hub's session routes fence on row.pending). The round-3 verifier ran this by execution (prior finding review-frontend-w1:FE-001, verification): while a reasoning.show was pending, 'config save' and 'second invoke' returned 409 session-busy. Not executed this round.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 72,
  "quote": "const saving = action.isPending || level.isPending || chain?.phase === 'waiting';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-frontend-w1:FE4-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The case 'Save stays enabled' while the read is pending and the brief's 'Save never waits on a level-in-force read' (dispatches/T18.md:34) both come from this branch. That brief answered RR-102, a Save gated on a read's result that could block it. Disabling Save only for the read's own round trip does not reopen RR-102. No prior choice stands against the finding."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE4-004",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "The read's 'reading' state has no exit of its own. The Hub answers the invoke 'queued', and the hook follows the operation until it leaves 'queued'. The Hub changes an operation's record only on machine events (events.ts:50, :90, :113, :114). If the machine never answers, the outcome stays 'queued', canRead stays false, and 'Show level in force' stays disabled for the mount.",
  "impact": "No demonstrated wrong outcome. While the machine does not answer, the Hub refuses every session operation anyway (the pending slot is held), so the disabled read button matches the session state. I did not trace whether delivery expiry (commands.ts expiresAt) ever releases the slot without a machine event.",
  "suggested_fix": "Optional: treat a 'queued' read older than the command's delivery deadline as 'failed' with its own copy, so that 'Read again' comes back once the Hub admits operations again.",
  "evidence": "reasoning-in-force.ts:40 (observed until status !== 'queued'), :46-47 (reading blocks canRead). `keryx ctx rg -n \"updateOperation\\(\" src/hub/remote-v2` gives only the machine-event sites events.ts:50, :90, :113, :114. Not executed.",
  "confidence": "low",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 46,
  "quote": "const reading = action.isPending || outcome?.status === 'queued';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-frontend-w1:FE4-004",
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:F-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The panel skips the reasoning command when the pick equals the stored level, the baseline is unchanged and the read level in force equals the pick, on the assumption (line 61) that such a pick changes nothing. The host records every reasoning command as the session's choice: host.ts:674 sets choosesReasoning for the reasoning command and host.ts:703 commits reasoningChosen = true whatever the level. The panel cannot know whether the session already chose, because reasoning.show returns only effort and configVersion.",
  "impact": "Trigger: an unchosen session whose stored level equals the level in force (the baseline has no default of its own, or a forced level was stored). The operator reads high, picks high to pin it, and saves. Outcome: no reasoning command is sent and Save becomes a no-op ConfigChange, so the session stays unchosen. After a later header switch to a model whose default is low, or an edit of the model default, turns send low although the operator explicitly picked high. This contradicts the owner decision that a touched selector makes the choice through the reasoning command.",
  "suggested_fix": "Send the reasoning command for every touched pick (sendsLevel = pick !== null). If a skip is wanted, have reasoning.show also return the tier and skip only when it is 'session'. Add a hub-web case: stored high, no model default, read high, pick high, Save, and assert one /commands/invoke reasoning with effort high.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:61-63 (skip and sendsConfig), :81-85 (a no-op ConfigChange is sent instead). host.ts:674 `const choosesReasoning = configCommandNameOf(operation.operationId) === \"reasoning\";`, host.ts:703 `commit: () => { record.config = config; if (choosesReasoning) reasoningChosen = true; }`, and reasoning.ts:11-17 (executeReasoningCommand commits any non-empty level). reasoning.ts:34 returns only effort and configVersion. journal.md:160: 'If the operator touched the selector, the `reasoning` command then makes the choice.' The hub-web case file has 'picking the stored level over a different level in force' (line 162) but no case for a pick equal to the level in force. Blame: line 62 added in 5a60449ea (this round).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 62,
  "quote": "  const sendsLevel = pick !== null && !(pick === stored && !switching && inForce.level.state === 'known' && inForce.level.effort === pick);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 62
  },
  "dedupe_key": "hub-panel-skips-reasoning-command-for-pick-equal-to-level-in-force",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:62 (the skip)",
    "apps/hub-web/src/features/remote/settings.tsx:63 (sendsConfig derived from it)",
    "apps/hub-web/src/features/remote/settings.tsx:118 (LevelHint picked={sendsLevel}: the hint hides that the pick is dropped)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"sendsLevel|sendLevel\\(|commandName: 'reasoning'\" apps/hub-web/src`: every decision to send the reasoning command is in settings.tsx (lines 62, 63, 73-77, 80-82, 118, 136); only line 62 skips a touched pick."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-frontend-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and runs as review-logic-w1:F-001 (hub-web R2 pass; host verify-r4 R2 and its control pass).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-logic-w1:F-001 (root 2). Same gate at settings.tsx:62, same owner decision against it; confirmed by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:F-002",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "Outside the forced case the selector offers the baseline's levels only, although the panel computes offeredByAll over baseline, routing candidates and fallback (line 67). The host validates the level a reasoning command sets against every routing candidate (routing.ts:20, with available() requiring reasoningEfforts.includes), rejects (host.ts:692) and answers errorCode forbidden (host.ts:1216). The Hub does not check the reasoning command's level.",
  "impact": "Trigger: routing candidates [m, n], m publishes xhigh and n does not, stored high. The operator picks xhigh. Outcome: alone, the reasoning command is refused with forbidden for an offered level. With a baseline or routing change, the ConfigChange is confirmed and applied, and then the level step is refused (levelFailedAfterConfig), so the session ends on the new model without the operator's pick. At 921876592 the level travelled in the ConfigChange and Hub config.ts:22 refused the whole save atomically. The baseline-only offer predates the branch; this round turned an atomic refusal into a half-applied save.",
  "suggested_fix": "Always filter by every target: `const offered = (candidate?.reasoningEfforts ?? []).filter(offeredByAll);`. Add a case with a two-candidate routing set where only the baseline publishes xhigh, and assert that xhigh is not offered.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:66-69, :124 (options from offered). routing.ts:12-13 and :20 `&& config.routing.candidateIds.every((id) => available(id, config) !== undefined)`. host.ts:1207-1216 routes the reasoning command through applyConfig with the current routing and maps a rejection to errorCode forbidden. Hub: the only level check is config.ts:22 on ConfigChange (`keryx ctx rg -n --all reasoning src/hub/remote-v2` excluding tests). Base: origin/main and 921876592 offered `candidate?.reasoningEfforts` too, but sent the level inside the ConfigChange. Blame: line 69 last changed in 343ccb591.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "  const offered = (candidate?.reasoningEfforts ?? []).filter(effort => !storedUnpublished || offeredByAll(effort));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 69
  },
  "dedupe_key": "hub-panel-offers-levels-the-routing-set-does-not-publish",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (offered: baseline only unless forced)",
    "apps/hub-web/src/features/remote/settings.tsx:124 (options rendered from offered)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (header switch: filters by the stored level; checked, correct)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"reasoningEfforts|reasoningEffort:\" apps/hub-web/src`: two files. settings.tsx lines 67 and 69 are the only level-offer source for the selector; session-workspace.tsx:170 is the header's model filter, which is already correct."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-frontend-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and runs as review-architecture-w1:F-001 (host verify-r4 R3 rejected/forbidden for both routing.enabled values; hub-web R3a offers low).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-architecture-w1:F-001 (root 3). Same site and fix; confirmed by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern: Part F / Part 0, a wait with no timeout and no terminal signal. When a save carries both a reasoning pick and a config change, save() sets the chain to `waiting` (settings.tsx:82). Only the effect at :92-98 leaves `waiting`, and only on two signals: `configFailed` (`action.isError || configStatus === 'rejected'`, :88) or `ready` (`configStatus === 'applied'` and the record at that config version, :90). ConfigReceipt.status is `queued | applied | rejected | confirmation-required` (remote-control/generated/types.ts:35). Several reachable paths leave the original config operation at `confirmation-required` or `queued` for good. (1) Every save that switches the baseline or routing asks for confirmation (host.ts:694-695, `switchesModelOrRouting`). The card expires after DECISION_TTL_MS = 120 s (host.ts:54), the Hub refuses a late answer with approval-expired (src/hub/remote-v2/config.ts:30), and the Confirmation component disables both buttons once it has expired. Nothing rewrites the original operation's status: no Hub writer expires `remote_confirmation` rows. (2) The card is answered allow-once after another client's config change landed. The host's confirm branch then returns `remember(operation, opReceipt(operation, \"rejected\", \"policy-changed\"))` for the confirm operation only (host.ts:1067-1071), so the original receipt stays `confirmation-required`. A lease change (re-claim) also makes the card unanswerable from this panel (`allowed` compares the lease). (3) busyPolicy `queue-at-idle` while the session is busy gives a `queued` receipt. A config change applied ahead of it suspends the item (host.ts applyConfig, `item.state = \"suspended\"`). Reauthorization then runs the replacement under the reauthorize operation's id (host.ts:1115 `operationId: operation.operationId`), so the operation the panel follows never turns `applied`. Meanwhile `saving` includes `chain?.phase === 'waiting'` (:72), and both the Save button (:136) and \"Show level in force\" (:128) are disabled on `saving`. The rebase button (:134) resets the draft but not the chain, and no other code calls setChain.",
  "impact": "Trigger: in the Hub settings panel the operator switches the baseline model (or routing), picks a reasoning level, and saves. The confirmation card appears, and the operator lets it expire (120 s), or answers it after another tab or the header switch changed the config. Second trigger: with 'Apply at idle' on a busy session, the queued change is suspended by another config change and then reauthorized in the queue. Outcome: the panel shows 'Sent once the configuration change applies.' indefinitely. 'Request configuration change' and 'Show level in force' stay disabled for every field: baseline, routing, candidates, fallback, busy policy and reasoning. 'Use current versions' does not clear the state. Settings is always mounted in the session workspace (sessions.tsx:421, session-workspace.tsx hidden tab), so switching tabs does not remount it either. The only ways out are a page reload or leaving the session view. The operator is told nothing about why. On origin/main and at 921876592 no client-side chain gated Save.",
  "suggested_fix": "Give the chain a terminal signal for every way the config operation can stop being able to apply. (a) End it (phase `skipped`) when the receipt is `confirmation-required` and `Date.parse(receipt.confirmation.expiresAt) <= Date.now()`. Schedule one timer for the expiry; do not poll. (b) End it when `record.config.configVersion` has moved past the `expectedConfigVersion` the PUT was pinned to and the receipt, observed after that move, is still not `applied`. A change pinned to an older config version can never apply: direct changes are rejected stale, queued ones are suspended. Keep the record-and-receipt ordering the `ready` check already handles, so the chain's own applied change is not mistaken for a foreign one. (c) Clear the chain in the rebase handler. Optionally, stop gating Save on a waiting chain whose config HTTP call has settled: a new save already replaces the chain. Add cases to remote-settings-reasoning.case.tsx: a config PUT answered `confirmation-required` with an `expiresAt` a few ms ahead, after which Save becomes enabled and 'Not sent' is shown; and a queued PUT followed by a record whose configVersion advanced with the receipt still `queued`.",
  "evidence": "Read at head 343ccb591 (the worktree matches head for apps/hub-web and src/session). settings.tsx:72 (`saving`), :81-82 (the only setChain calls in save), :88 (`configFailed = action.isError || configStatus === 'rejected'`), :90 (`ready`), :92-98 (the effect; its only setChain calls are :94 skipped and :96 sent), :128 (read button disabled on saving), :134 (rebase: setDraft only), :136 (Save disabled on saving). types.ts:35 (ConfigReceipt.status enum). host.ts:54 (`DECISION_TTL_MS = 120_000`), :694-695 (a baseline or routing change always needs confirmation), :1067-1071 (a stale or expired confirm is rejected as the confirm operation; pendingConfigurations is not cleared and the original is not re-receipted), :1113-1124 (the reauthorize replacement uses the new operation id). src/hub/remote-v2/config.ts:30 (approval-expired). `keryx ctx rg -n --all remote_confirmation src/hub --glob '!*.test.ts'`: writers only at events.ts:88/:110, config.ts:36 and session-operations.ts (consume). No expiry sweep. The hub-web case file covers config `applied`, `queued`->`applied` and `rejected`, plus a level-side confirmation. It has no config-side `confirmation-required` case and no suspension case. Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 72,
  "quote": "  const saving = action.isPending || level.isPending || chain?.phase === 'waiting';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-panel-save-chain-waits-on-never-settling-config-op",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:72 (saving includes a waiting chain)",
    "apps/hub-web/src/features/remote/settings.tsx:88 (configFailed: only isError or rejected)",
    "apps/hub-web/src/features/remote/settings.tsx:90-98 (the only exit from waiting)",
    "apps/hub-web/src/features/remote/settings.tsx:128 (Show level in force disabled on saving)",
    "apps/hub-web/src/features/remote/settings.tsx:134 (rebase does not clear the chain)",
    "apps/hub-web/src/features/remote/settings.tsx:136 (Save disabled on saving)",
    "src/session/host.ts:1067-1071 (confirm rejected without re-receipting the original: producer of a never-settling status)",
    "src/session/host.ts:1115 (reauthorized replacement applies under a new operation id: producer of a never-settling status)"
   ],
   "enumeration_method": "`grep -n setChain settings.tsx`: 4 calls (:81, :82, :94, :96), each read. These are every transition into and out of `waiting`. Every reader of `saving` in settings.tsx: :80, :128, :136. Producers of a config operation that stays non-terminal: ConfigReceipt.status enum (types.ts:35); the host's applyConfig, confirm and reauthorize branches read in full (host.ts:663-730, 1062-1090, 1108-1128); Hub writers of remote_confirmation via `keryx ctx rg --all`."
  },
  "degradation_class": "behaviour-delta",
  "global_id": "2026-12-20-branch-origin-main-r04#review-highload-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Ran `cd apps/hub-web && bunx vitest run tests/zz-verify-r4.case.tsx --reporter=verbose` -> 5 passed (5). Case R1a: the config PUT answers queued, then confirmation-required with an expired card. The card shows 'Expired' and 'Allow once' is disabled. After 600 ms and a Hub event, 'Sent once the configuration change applies.' is still shown, 'Not sent…' is absent, and Save is disabled. After an unrelated version bump, 'Use current versions' and a baseline switch back, the selector is '' but the chain still waits. 'Show level in force' and Save stay disabled, with no invoke. Case R1b: a fresh card is answered 'Allow once' and /config/confirm answers 409 approval-expired. The chain still waits and Save stays disabled. Hub side: config.ts:30 fails approval-expired before it touches pending.receipt. `keryx ctx rg remote_confirmation src/hub --all` finds writers only at events.ts:88/110, config.ts:36 and session-operations.ts:48, and no expiry sweep. Only the expired-card and late-confirm paths were run, not the reauthorized-replacement path.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root 1 lead. settings.tsx:72/88/90/94 leave 'waiting' only on applied or rejected/isError; host.ts:694 always asks a card for a baseline or routing switch, and Hub config.ts:30 refuses a late confirm without moving the original receipt. The chain and its Save gate were added on this branch (5a60449ea, 343ccb591), so no prior choice protects them. The owner accepted two non-atomic operations (journal.md:150), not a panel that cannot save again. Confirmed by execution (verifier R1a/R1b). The queue-suspension path was not executed but reads the same way."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-002",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "Pattern: Part 0, two operations from one panel competing for the session's single Hub pending slot. reasoning-in-force.ts counts a read as in flight until the machine answers (`reading = action.isPending || outcome?.status === 'queued'`, :46), and its doc comment states that every other operation of the session gets 409 session-busy meanwhile. Save does not consider that state, and the case 'while the read is on its way the panel says so, and Save stays enabled' pins it as intended. The same window opens after a level-only save: once the `reasoning` invoke's HTTP call returns `queued`, `level.isPending` is false and the chain is `sent`, so Save is enabled while that invoke still holds the slot.",
  "impact": "Trigger: the operator clicks 'Show level in force' (or saves a level alone) and then clicks 'Request configuration change' before the machine answers. Outcome: the PUT is refused 409 session-busy (guards.ts idleFence). If it carried a pick, the chain goes to 'Not sent'. Nothing persists wrongly and the error is shown, so the operator retries. Filed as a question because the owner's ruling 'Save never waits on a level-in-force read' may be meant to cover this window.",
  "suggested_fix": "If the ruling means only that Save need not depend on the read's result, add `inForce.level.state === 'reading'` and a `queued` level outcome to the Save gate, or show a short 'the session is answering another request' hint next to Save. Otherwise, leave it as is.",
  "evidence": "reasoning-in-force.ts:46-47 at head, and its doc comment on the pending slot. settings.tsx:72 and :136 (Save gate without `reading`). The case file test 'while the read is on its way the panel says so, and Save stays enabled'. src/hub/remote-v2/session-operations.ts invoke path: `idleFence(row)` before every invoke. Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 136,
  "quote": "<Button disabled={!control.active || stale || saving || !candidate?.available || draft.routing.candidateIds.length === 0 || mustPick || (sendsLevel && reasoningEntry === undefined)} onClick={save}>",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-highload-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern: Part A/G, a snapshot captured before an interleaved write is replayed as if it were current. The rule that decides whether a level is forced, `publishesStoredLevel()` (host.ts:676-678), reads the stored level at admission time, `record.config.reasoningEffort`. The level it stores when forcing, `proposed.reasoningEffort`, comes from the request body. For a reauthorized queue item, that body is the original ConfigChange copied unchanged: `{ ...original, ... expectedConfigVersion: record.config.configVersion }` (host.ts:1123-1124). The `model`, `route.set` and `routing.configure` commands put `reasoningEffort: config.reasoningEffort` into that body at invocation time (session-settings.ts:37, :40, :41, lowered at host.ts:1206-1213). The Hub panel and header switch PUT the stored level they saw. So when a change ahead of the item moves the stored level, and the item's candidates do not publish the new stored level, the host stores the stale carried level. The owner's ruling «Вынужденная смена» assumes the panel narrows the selector so that the operator picks the forced level. On the replay path no panel step runs, and the stale echo is taken as the pick. The new test 'a forced level keeps an earlier choice a choice' shows that `reasoningChosen` stays true across a forced store, so the stale level becomes the session's explicit choice.",
  "impact": "Trigger: Hub session on metered `m` (publishes up to `xhigh`), stored `low`, unchosen. A turn is running. The operator queues `reasoning xhigh` (queue-at-idle, confirmed). Then, from the panel or the header, the operator queues a switch to `n` (publishes up to `high`). The panel checks `n` against the stored `low`, so it does not narrow the selector, and the PUT carries `low`. When the turn ends, `reasoning xhigh` applies: stored `xhigh`, reasoningChosen true, configVersion bumped. The switch is suspended. The operator reauthorizes it, and also after any serve restart, which suspends queued items, as the new restart test does. The card asks only 'Change the session model, reasoning effort or routing'. On allow-once, `publishesStoredLevel()` is false (`n` lacks `xhigh`), so `low` from the stale body is stored and validates on `n`. Outcome: the session is persisted as having chosen `low`. Every later turn on `n` sends `low` as tier session and outranks `n`'s own default, although the operator's last explicit choice was `xhigh` and nobody picked `low` for `n`. With reasoningChosen false, the stale level instead becomes the stored starting level that a default-less model sends. Not executed: derived from host.ts:674-705, :1115-1124 and :1206-1213, and from the slice's own forced-level and reauthorize-restart tests.",
  "suggested_fix": "Do not take a forced level from a body that was captured under another stored level. Options, smallest first. (a) In the reauthorize branch (host.ts:1117-1124), when the replacement's candidates (baseline, routing set, fallback) do not publish the current `record.config.reasoningEffort`, refuse the reauthorization with `candidate-unavailable` (or `stale-version`), so the operator re-issues the change from the panel, which narrows the selector to what the new candidates publish. (b) Alternatively, when forcing on a queued or reauthorized admission, derive the level from the current stored level with the same clamp the turn uses (`nearestPublishedLevel` over the intersection of the candidates' published levels), not from `proposed.reasoningEffort`. Only a direct, current-version ConfigChange keeps the carried level. (c) At minimum, name the forced level in the confirmation summary so the operator sees what the card applies. Add a host.test case: m publishes up to xhigh, n up to high, stored `low`. Queue `reasoning xhigh`, then a switch to n carrying `low`, behind a busy turn. Release, reauthorize the switch and confirm. Expect a refusal (a) or the clamped `high` (b), never a chosen `low`.",
  "evidence": "Read at head 343ccb591 (worktree clean for src). host.ts:674 (`choosesReasoning = configCommandNameOf(operation.operationId) === \"reasoning\"`), :675 (`proposed = { ...record.config, ...request, ... }`), :676-678 (publishesStoredLevel reads `record.config.reasoningEffort` at admission), :680 (forced branch stores `proposed.reasoningEffort`), :691 (stale-version only compares expectedConfigVersion, which reauthorization rewrites), :694 (the card asks with a generic summary at :712), :702-703 (commit: `record.config = config`, reasoningChosen untouched when not choosing). :1115-1124 (replacement copies the original ConfigChange, reasoningEffort included). :1206-1213 (config commands lowered with `proposedConfig!.reasoningEffort` from sessionConfigProposal). session-settings.ts:37/40/41 (`reasoningEffort: config.reasoningEffort` at invocation). slice-02 host.test.ts 'a forced level keeps an earlier choice a choice...' (`reasoningChosen` stays true after a forced `medium`). The reauthorize-restart test (a restart suspends a queued item, so reauthorization is the routine path after a restart). No test combines a reauthorized item with a forced level. `keryx ctx rg --all 'reasoningEffort: config.reasoningEffort|sessionConfigProposal' src/session` enumerates the body producers. Not executed.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 680,
  "quote": "      reasoningEffort: choosesReasoning || !publishesStoredLevel() ? proposed.reasoningEffort : record.config.reasoningEffort, routing: proposed.routing,",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 680
  },
  "dedupe_key": "forced-level-from-stale-reauthorized-body",
  "class_scope": {
   "sites": [
    "src/session/host.ts:680 (forced branch stores the body's level)",
    "src/session/host.ts:676-678 (forcing decided against the current stored level)",
    "src/session/host.ts:1123-1124 (reauthorized config replacement copies the original body)",
    "src/session/host.ts:1206-1213 (config commands lowered with the level captured at invocation)",
    "src/session/commands/session-settings.ts:37 (model / connect.select carry config.reasoningEffort)",
    "src/session/commands/session-settings.ts:40 (route.set carries it)",
    "src/session/commands/session-settings.ts:41 (routing.configure carries it)"
   ],
   "enumeration_method": "Every writer of a queued ConfigChange body: `keryx ctx rg --all 'reasoningEffort: config.reasoningEffort|sessionConfigProposal' src/session` (session-settings.ts:37/40/41, host.ts:1206) plus the direct PUT path (host.ts:1061) and the only body rewrite (host.ts:1123, found by reading the reauthorize branch in full). The one reader that turns the body's level into stored state is host.ts:680. Direct non-queued PUTs are excluded: a stored-level change in between bumps configVersion and :691 rejects them as stale."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-highload-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Scratch copy of src/session/host.test.ts with appended tests: `GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/session/zz-verify-r4b-host.test.ts -t verify-r4b` -> 3 pass, 0 fail. Fixture twoCandidates(onN,{m:upToXhigh,n:upToHigh}), stored low, busy turn. Queued `reasoning xhigh` (confirmed, queue-at-idle) then a ConfigChange switch to n carrying `low` (confirmed, queued). After idle, admitQueued applies `reasoning xhigh`: stored=xhigh cfgV=2 chosen=true; the switch item is 'suspended'. Reauthorize -> applied; admission -> confirmation-required with the generic summary 'Change the session model, reasoning effort or routing for subsequent turns'; allow-once -> applied: baseline=scripted:n, stored=low (not a clamp of xhigh to high), cfgV=3, persisted reasoningChosen=true; the next turn on n sends reasoning \"low\".",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root 5 lead. Does «Вынужденная смена» mean a level carried in a queued or replayed body to count? It does not. The owner's text and the brief that implemented it name 'the operator's pick': the panel carries a pick 'the new candidates publish' (journal.md:158, dispatches/T17.md:136-143). A reauthorized replacement copies the original body (host.ts:1123-1124). The lowered model/route.set/routing.configure commands carry a snapshot of the stored level taken at invocation, not a pick. So a stale snapshot stored by the forced branch (host.ts:680) falls outside the decision. With reasoningChosen kept true, that snapshot then acts as the session's choice. Before this branch the same replay was refused by validate. The confirmation card does not name the level (host.ts:712), so the operator's allow-once does not ratify it. Not verified by execution in this package."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-101",
  "reviewer": "review-layout",
  "severity": "major",
  "problem": "A save that switches the baseline or routing and also carries a picked level sets the chain to phase 'waiting' (settings.tsx:82). Only two transitions leave 'waiting'. The effect at :92-98 moves to 'skipped' when the configuration change failed (action.isError or receipt status 'rejected'), and to 'sent' when it applied. A configuration change that switches the model or routing always comes back as confirmation-required first (host.ts:694, switchesModelOrRouting). If that card is never answered, its receipt stays at confirmation-required and the chain waits forever. That happens when the card expires at decisionTtlMs: the Hub then refuses the confirm with 409 approval-expired (src/hub/remote-v2/config.ts:30) and does not reject the original operation. It also happens when the card becomes unanswerable, because Confirmation's `allowed` requires the current binding to match the card's controller version. While the chain waits, `saving` is true. That disables Save (:136), returns early from save() (:80) and disables 'Show level in force' / 'Read again' (:128). No control resets `chain`: 'Use current versions' (:134) clears only the draft.",
  "impact": "Trigger: the controller picks a level and switches the baseline model in the panel, presses 'Request configuration change', and leaves the cost/privacy card unanswered until it expires (or until a lease renewal makes its buttons inert). Outcome: the panel shows 'Sent once the configuration change applies.' indefinitely. 'Request configuration change' and the read button stay disabled for every field, and the only recovery is to leave the session view or reload the page, which remounts Settings and drops the useState chain. On 921876592 and on origin/main an unanswered config card never disabled Save, because Save was gated only on action.isPending. The lock is new with the chain from 5a60449ea and 343ccb591.",
  "suggested_fix": "Give 'waiting' an exit for a card that will not resolve. Treat a config receipt whose confirmation has expired (Date.parse(receipt.confirmation.expiresAt) <= now) as failed, which moves the chain to 'skipped', or keep the waiting chain out of `saving` once the receipt is confirmation-required, so a new save (which resets the chain at :82) is possible. Clearing the chain on 'Use current versions' would also give a manual exit. Add a case to remote-settings-reasoning.case.tsx: touched level plus a baseline switch, /config answers confirmation-required with a card whose expiresAt is in the past, and Save must be enabled again with the level-skipped notice shown.",
  "evidence": "Read at 343ccb591, not executed (exec budget 0). settings.tsx:72 (`saving` includes `chain?.phase === 'waiting'`), :80 (save returns while saving), :82 (chain set to waiting only for a save that also sends config), :88 (`configFailed = action.isError || configStatus === 'rejected'`), :90 (`ready` needs status 'applied'), :92-98 (the only phase transitions), :128 and :136 (both buttons disabled by `saving`), :134 (rebase resets reasoningEffort, not chain), :139 (the config card). host.ts:694 (`switchesModelOrRouting || meteredLevelChanges()` gives confirmation-required on any baseline or routing switch that is not yet confirmed); host.ts:1073-1085 (only an explicit deny turns the original config operation into 'rejected'); host.ts:712 (the card expires at now + decisionTtlMs). src/hub/remote-v2/config.ts:30 (an expired card's confirm is refused with 409 approval-expired, and the original operation is not touched). settings.tsx:17 Confirmation `allowed` (controller version, expiry and config version must all match, else both buttons are disabled). The test file drives 'queued'->'applied' and 'rejected' config receipts only; it has no case of a card that is left unanswered.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 72,
  "quote": "const saving = action.isPending || level.isPending || chain?.phase === 'waiting';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-panel-save-chain-stuck-on-unanswered-config-card",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:72 (saving includes the waiting chain)",
    "apps/hub-web/src/features/remote/settings.tsx:80 (save() returns while saving)",
    "apps/hub-web/src/features/remote/settings.tsx:92-98 (the only exits from waiting: failed -> skipped, applied -> sent)",
    "apps/hub-web/src/features/remote/settings.tsx:128 (read button disabled by saving)",
    "apps/hub-web/src/features/remote/settings.tsx:136 (Save disabled by saving)",
    "apps/hub-web/src/features/remote/settings.tsx:134 (rebase: does not reset chain)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all 'chain|saving|sendsLevel' apps/hub-web/src/features/remote/settings.tsx` (19 hits, all read). Every reader of `saving` and every writer of `chain` is listed. No other file reads SaveChain: it is module-local."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-layout-w1:LY-101",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and run as review-highload-w1:F-001: `bunx vitest run tests/zz-verify-r4.case.tsx` passes R1a and R1b. The chain stays waiting after an expired card and after a 409 approval-expired confirm. Save and 'Show level in force' stay disabled, including after 'Use current versions'.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-highload-w1:F-001 (root 1: the save chain never leaves 'waiting' on an expired or unanswerable config card). No intent signal; confirmed by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-102",
  "reviewer": "review-layout",
  "severity": "major",
  "problem": "The panel drops an explicit pick when it equals the stored level and the level read in force is that same level. The comment at :61 states the reason: 'A pick the panel knows changes nothing (the stored level, already in force on this model) is not sent.' That reason is wrong whenever the session has not chosen. The `reasoning` command is what sets reasoningChosen (host.ts:674 and :703). Under ADR-0001 decision 1 a chosen level outranks the model's own default on every later model. So sending it changes the tier, even though it does not change the current level. The panel cannot tell chosen from unchosen, because reasoning.show returns only effort and configVersion (src/session/commands/reasoning.ts:26). When sendsLevel is false, sendsConfig becomes true (:63). So a save with nothing else changed PUTs a no-op ConfigChange (:83-85) instead of doing nothing, and that change bumps the config version.",
  "impact": "Trigger: an unchosen native or Hub session whose stored level is `high` and whose model has no own default, so `high` is in force at tier config (or a model default that clamps to the stored level). The operator presses 'Show level in force' ('Level in force: high.'), picks `high` to pin it, and saves, with or without a routing change. Outcome: no `reasoning` invoke is sent. A ConfigChange is applied (a no-op when nothing else changed), and reasoningChosen stays false. The hint never says 'Sent as a separate reasoning command' (picked=false). A later header model switch to a model whose own default is `low` then sends `low` on every turn, where the operator's pinned choice would have sent `high`. This is the RR-003 family (an explicit panel pick not recorded as the session's choice) on the one branch the round-4 test 'picking the stored level over a different level in force' does not drive.",
  "suggested_fix": "Send the pick whenever the operator touched the selector: `const sendsLevel = pick !== null`. The host's `reasoning` command is the only operation that chooses, and its metered gate already asks when a metered candidate's level changes. If the suppression is kept for the already-chosen case, it needs a fact the panel does not have (the tier), so it cannot be decided client-side. Separately, when neither a level nor a config change is to be sent, make Save a no-op (or disable it) instead of PUTting an unchanged ConfigChange. Add a case: read 'Level in force: none' on the stored `none`, pick `none`, save; expect one `reasoning` invoke with effort `none` and no PUT.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:61-63 (the comment, sendsLevel, sendsConfig), :81 (only `!sendsConfig && pick !== null` sends the level alone), :82-85 (otherwise a PUT carrying `carried ?? stored`, with chain null when !sendsLevel), :118 (LevelHint picked={sendsLevel}). host.ts:674 (`choosesReasoning = configCommandNameOf(...) === \"reasoning\"`), :680 (a direct change keeps the stored level), :703 (commit sets reasoningChosen only for the reasoning command), :705 (record.version++ and a new config version for every applied change). src/session/commands/reasoning.ts:26 and :34 (the result is only effort and configVersion, with no tier). The round-4 cases: 'picking the stored level over a different level in force still sends it' covers in-force `high` versus stored `none` only. No case picks a level equal to both the stored level and the level in force. Law 4: the reason in the comment was read and is shown wrong above.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 62,
  "quote": "const sendsLevel = pick !== null && !(pick === stored && !switching && inForce.level.state === 'known' && inForce.level.effort === pick);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-panel-same-level-pick-not-sent-as-choice",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:62 (the suppression: the only site that decides whether a pick is sent)",
    "apps/hub-web/src/features/remote/settings.tsx:63 (sendsConfig true whenever the pick is suppressed: the no-op PUT)",
    "apps/hub-web/src/features/remote/settings.tsx:118 (hint picked={sendsLevel}: silent about the drop)",
    "apps/hub-web/src/features/remote/session-workspace.tsx header switch (sends no reasoning command by design; listed as checked, not affected)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all 'chain|saving|sendsLevel' apps/hub-web/src/features/remote/settings.tsx` for every reader of sendsLevel (lines 62, 63, 80, 82, 118, 136). `commandName: 'reasoning'` in hub-web is sent only from sendLevel (settings.tsx:76); the header switch test pins that it sends no invoke."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-layout-w1:LY-102",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and runs as review-logic-w1:F-001. Hub-web R2: no reasoning invoke, and a no-op PUT is sent instead. Host R2: the session stays unchosen and a later switch sends the new model's default high, while the control with the reasoning command keeps none. Not run: the sub-claim that the no-op change bumps the config version.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-logic-w1:F-001 (root 2). It adds the no-op ConfigChange that replaces the dropped pick. That PUT bumping the config version is pre-existing host behaviour: 792e97a96 applyConfig commits any unchanged change. So the bump does not by itself enlarge this finding, and the dropped choice stands. Confirmed by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-103",
  "reviewer": "review-layout",
  "severity": "info",
  "problem": "In the forced-level state (mustPick), the selector's selected option still reads 'Keep current' / 'Не менять' while the notice beside it says the current level cannot be kept ('The selected models do not offer the session level X'). When the selected models share no level at all, `offered` is empty. The selector then holds only that option, and the hint 'Pick a level the selected models offer.' asks for something the operator cannot do.",
  "impact": "No wrong request: Save stays disabled, and the Hub would refuse such a change anyway (candidates() in src/hub/remote-v2/config.ts). The cost is copy that contradicts itself in the forced state. No demonstrated harm, so info. Measured nothing.",
  "suggested_fix": "While mustPick, label the empty option as a prompt ('Pick a level' / 'Выберите уровень') rather than 'Keep current'. When `offered` is empty, say that the selected models share no level and the baseline or routing must change.",
  "evidence": "settings.tsx:66-71 (offeredByAll over baseline, routing candidates and fallback; offered filtered by it; mustPick), :119-125 (the select and its empty option), :135 (the storedLevelUnpublished notice). The round-4 case 'when the selected models do not offer the session level and nothing is picked' asserts the options ['', 'none', 'high'] and the notice, which shows both texts side by side. Read only.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 123,
  "quote": "<option value=\"\">{t('reasoningKeep')}</option>",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-layout-w1:LY-103",
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The panel treats a pick as 'changes nothing', and sends no reasoning command, when it equals the stored level and the level read as in force (settings.tsx:61-62). Equal values do not mean the level is already the session's choice. reasoning.show returns only effort and configVersion (src/session/commands/reasoning.ts:34). The in-force level equals the stored level just as often when reasoningChosen is false: the model has no default and the session sends its starting level (tier config), or the model's default clamps to the stored level (tier model). Example: stored none, model with no default, operator clicks 'Show level in force' and sees none, picks none to pin it, and saves. sendsLevel is false and sendsConfig is true, so the panel PUTs a ConfigChange that changes nothing, and the host applies it without choosing (host.ts:674, 703). reasoningChosen stays false. When the operator later switches to a model whose default is high, the turns send high, not the none they picked. The hint shows 'Level in force: none.', not reasoningPicked, so nothing says the pick was dropped. Here the panel decides 'no choice' from equal values, the class that review-logic-w1:F-001 and review-architecture-w1:F-001 closed on the host.",
  "impact": "An explicit choice is silently lost. The decision journal says that when the operator touched the selector, the reasoning command makes the choice. Here it does not, and the precedence session > model default is broken for that pick on every later model switch. The save also spends a ConfigChange that changes nothing: a config version bump that takes the Hub's pending slot.",
  "suggested_fix": "Send the reasoning command whenever the operator picked a level: sendsLevel = pick !== null. When a pick equals the stored level and the session already chose it, the host applies it idempotently. If the round-trip should be avoided, make reasoning.show return the tier as well (for example a `chosen` boolean, or the tier from runtime.reasoningEffort) and suppress only when the read says the session already chose that level. Add a hub-web case: read in force none (stored none), pick none, save, and expect one `reasoning` invoke with effort none and no PUT.",
  "evidence": "settings.tsx:61-63 at 343ccb591. reasoning.ts:29-35 returns only effort and configVersion. host.ts:674 sets choosesReasoning only for the reasoning command. host.ts:703 sets reasoningChosen only when choosesReasoning. remote-settings-reasoning.case.tsx covers only the opposite case: 'picking the stored level over a different level in force still sends it'.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 62,
  "quote": "const sendsLevel = pick !== null && !(pick === stored && !switching && inForce.level.state === 'known' && inForce.level.effort === pick);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:62"
   ],
   "enumeration_method": "keryx ctx rg \"commandName: 'reasoning'\" apps/hub-web/src: one sender, sendLevel at settings.tsx:76, reached from save() (lines 80-82) and the follow-up effect (line 97), both gated only by sendsLevel at line 62. The header switch (session-workspace.tsx) sends no reasoning command by design (owner decision), so it is not a member."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-logic-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Hub-web case R2 (in the 5-pass run): the read shows 'Level in force: none.' (stored none), the operator picks none and saves. One PUT goes with {baselineCandidateId:'local', reasoningEffort:'none'}, and after 200 ms invokes('reasoning') is []. Host: a copy of host.test.ts with appended tests, `GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/session/zz-verify-r4.test.ts -t verify-r4` -> 4 pass, 0 fail. The twoCandidates fixture has n's default set to high. reasoning.show gives none, and the panel's unchanged ConfigChange applies with persistedReasoningChosen false. The switch to n then sends reasoning 'high'. Control test: the same pick sent as `reasoning none` sets chosen true, and the switch to n sends no reasoning (none).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root 2 lead. The owner's words are «Командой reasoning»: a touched level travels as the `reasoning` command and only that command chooses. «Вынужденная смена» says 'If the operator touched the selector, the `reasoning` command then makes the choice' (journal.md:147-149, :160). ADR-0001 ranks a session choice above the model's own default, so a pick equal to the stored level still changes the tier for later models. Two intent signals were weighed and do not hold. The comment at settings.tsx:61 was added by this branch and cannot ratify itself. The lane brief (dispatches/T18.md:22) says 'only when the picked level differs from the stored one', but that is the orchestrator's addition to the owner's answer. It predates the finding that reasoning.show returns no tier, and it would drop this same pick. Confirmed by execution (verifier R2: no invoke, reasoningChosen false, a later switch sends the new default)."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-002",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The selector applies the 'every selected model offers it' rule only in the forced case (storedUnpublished). Otherwise it offers every level the draft baseline publishes. The pick then goes as the `reasoning` command, which the host runs through applyConfig and routing.validate (host.ts:1207-1213, 692). That check requires the baseline and every routing candidate to publish the level (src/session/routing.ts:13, 19-20). Example with the test fixtures: routing candidates local [none, low, high] and other [none, medium, high]. The operator picks low, which is offered because the baseline is local. The command is refused: status rejected, errorCode forbidden. There is a second shape: the operator picks medium on draft baseline other, then switches the draft back to local. The select shows 'Keep current' (value is '' because offered excludes medium, settings.tsx:119), but draft.reasoningEffort is still medium. So sendsLevel is true and Save sends reasoning medium, which the host refuses. When the same save also switches the model, the ConfigChange applies first. The operator then gets model B without the level, and the levelFailedAfterConfig copy tells them to 'pick the level again and request it'. The same pick is refused the same way. In round 3 the one PUT was refused atomically by the Hub's candidates(), so this partial application is new.",
  "impact": "The panel offers, and silently keeps, a level it cannot apply. A save that switches the model and sets such a level half-applies: the model changes and the level does not. The recovery advice cannot succeed.",
  "suggested_fix": "Filter `offered` by offeredByAll in every case, not only when storedUnpublished, since the reasoning command goes through the same validate. Drop a pick that leaves `offered`: either clear draft.reasoningEffort when the baseline or routing changes and the pick is no longer offered, or define sendsLevel on the visible value (pick !== null && offered.includes(pick)). Add cases for a pick not published by a routing candidate (not offered) and for a pick left behind by a baseline change (not sent).",
  "evidence": "settings.tsx:62, 66-70, 119 at 343ccb591. routing.ts:12-21: validate requires reasoningEfforts.includes(config.reasoningEffort) for the baseline and every candidateId. host.ts:1207-1216: the reasoning command becomes applyConfig, and a rejection becomes CommandOutcome rejected/forbidden. i18n remote.en.ts levelFailedAfterConfig asks the operator to pick the level again.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const offered = (candidate?.reasoningEfforts ?? []).filter(effort => !storedUnpublished || offeredByAll(effort));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69",
    "apps/hub-web/src/features/remote/settings.tsx:62",
    "apps/hub-web/src/features/remote/settings.tsx:119",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170"
   ],
   "enumeration_method": "keryx ctx rg reasoningEfforts apps/hub-web/src: 3 hits. settings.tsx:67 (offeredByAll, correct), settings.tsx:69 (offered, narrowed only when the stored level is unpublished), session-workspace.tsx:170 (the header filters models by the stored level for its PUT, correct). Plus the two readers of the pick that do not check `offered`: sendsLevel at :62 and the select value at :119, which does check it. The host rule it must match is routing.ts:19-20."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-logic-w1:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and runs as review-architecture-w1:F-001: host refusal rejected/forbidden, and hub-web R3a offers and sends low. The second shape was also run (hub-web R3b): pick medium on draft baseline other, then switch the draft back to local. The selector shows '' but Save sends a reasoning invoke with effort medium.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-architecture-w1:F-001 (root 3). It adds the hidden-pick shape: settings.tsx:119 shows 'Keep current' while :62 still sends the pick. Confirmed by execution (verifier R3b)."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-003",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "A save with a touched level and a model or routing change sets chain.phase to 'waiting' (settings.tsx:82). The chain leaves 'waiting' only when the config receipt is applied (ready, :90) or rejected, or when the PUT errors (configFailed, :88, :94). A Hub config change that switches the model or routing always comes back confirmation-required (host.ts:694, switchesModelOrRouting with no prior confirmation). Its card expires after DECISION_TTL_MS = 120000 (host.ts:54, 712). Nothing moves the original operation off confirmation-required when the card expires unanswered. On the host, an expired confirm rejects only the confirm operation (host.ts:1070-1071). On the Hub, configConfirm fails 409 approval-expired without touching it (config.ts:30). The keryx ctx rg over remote_confirmation in src/hub finds no expiry sweep. A card that can no longer be answered because the record moved on (Confirmation `allowed` requires card.expectedConfigVersion === record.config.configVersion) ends the same way. Once the chain is stuck, `saving` stays true (:72). Save is disabled (:136), the read button is disabled (:128), and 'Sent once the configuration change applies.' stays up. 'Use current versions' does not reset the chain. Only setChain in save() could, and save() returns early while saving. Settings is always mounted, so only a remount or reload recovers it.",
  "impact": "The settings panel hangs. After one unanswered 2-minute confirmation, the operator cannot request any configuration change from the panel, or read the level in force, until they reload. Nothing on screen says why.",
  "suggested_fix": "End the wait on every terminal or dead state of the config operation. Treat confirmation-required whose card has expired (Date.parse(receipt.confirmation.expiresAt) <= Date.now(), checked on a timer or on render) as skipped. Also let 'Use current versions', or any config-version change that the waiting chain did not produce, set the chain to skipped. Leave `waiting` out of `saving` once the config receipt is confirmation-required and the card is no longer answerable. Add a case where /config answers confirmation-required with an already-expired card: expect the levelSkipped notice and Save enabled.",
  "evidence": "settings.tsx:72, 82, 88-98 at 343ccb591. host.ts:54 (DECISION_TTL_MS 120_000), 694-695 (confirmation for every switch), 1066-1071 (an expired confirm rejects only the confirm op). hub remote-v2/config.ts:24-37 (configConfirm). keryx ctx rg remote_confirmation src/hub: writers in events.ts:88/110, config.ts:36 and session-operations.ts:48, no expiry handler. No hub-web case covers a config confirmation inside the chain.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 88,
  "quote": "const configStatus = receipt?.status; const appliedConfig = receipt?.configVersion ?? null; const configFailed = action.isError || configStatus === 'rejected';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:72",
    "apps/hub-web/src/features/remote/settings.tsx:82",
    "apps/hub-web/src/features/remote/settings.tsx:88",
    "apps/hub-web/src/features/remote/settings.tsx:94"
   ],
   "enumeration_method": "keryx ctx rg 'setChain|chain\\?\\.phase|chain\\.phase' apps/hub-web/src: one state owner. Writers: :81 (sent), :82 (waiting or null), :94 (skipped), :96 (sent). Readers: :72 (saving), :90-91, :142-146. The only exits from waiting are :94 (configFailed) and :96 (ready). Neither fires for a confirmation-required receipt that never settles."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-logic-w1:F-003",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and run as review-highload-w1:F-001 (R1a, R1b pass). Hub site-check: configConfirm (config.ts:30) refuses a late answer with approval-expired and leaves the original operation's receipt unchanged. No Hub writer expires remote_confirmation rows (keryx ctx rg over src/hub).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-highload-w1:F-001 (root 1). Same sites and trigger; confirmed by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The forced-level branch takes the carried level as a deliberate pick whenever the changed candidates do not publish the stored level. A carried level is a deliberate pick only for a fresh panel save, where the panel narrows the selector (T17 Part 3). Every other ConfigChange that reaches applyConfig carries a copy of the stored level as it was when the change was built. That includes the lowered `model`, `connect.select`, `route.set` and `routing.configure` commands (session-settings.ts:37/40/41 carry config.reasoningEffort; host.ts:1212 passes it on), and any queued item replayed by reauthorization (host.ts:1123 copies the original body and rebases only the versions). When a `reasoning` choice applies between the queueing and the reauthorization, the replay's carried level is stale. If the target candidates do not publish the newly chosen level, the forced branch stores the stale level. reasoningChosen stays true (T17: 'reasoningChosen is unchanged'), so native-runtime.ts reasoningEffort returns the stale level with source `session`. The operator's explicit choice is replaced by a level nobody picked, and that level outranks the new model's own default.",
  "impact": "Trigger: a busy native or Hub session on m (publishes none..xhigh), stored `none`, unchosen. The operator queues `reasoning xhigh` (queue-at-idle), then queues `model n` (n publishes none..high), confirming both cards. At idle, `reasoning xhigh` applies (config v2, reasoningChosen true), and the `model n` item is suspended (expectedConfigVersion 1). The operator reauthorizes it and confirms the generic card 'Change the session model, reasoning effort or routing'. Outcome: publishesStoredLevel() is false (n lacks xhigh), so the config stores the replayed `none`. reasoningChosen stays true, and every turn on n sends no reasoning effort as the session's own choice. n's own default and the nearest level to xhigh (`high`) are both ignored. Before the forced rule (T17 Part 2), the same replay was refused with candidate-unavailable, because validate checks xhigh on n. The card names no level, so the operator has no sign the choice was reverted. Read from the code, not executed.",
  "suggested_fix": "Accept a carried level under the forced rule only from a fresh direct ConfigChange, never from a lowered config-class command or a reauthorized replay. In applyConfig, treat `configCommandNameOf(operation.operationId) !== undefined` (a lowered command, reauthorized or not) and any operation created by reauthorize-queue (record the replacement ids in a set beside reauthorizedCommandNames, persisted the same way) as carrying no level of their own. When their candidates do not publish the stored level, either refuse with candidate-unavailable as before, or clamp the stored level to the nearest level every candidate publishes (nearestPublishedLevel over the intersection), keeping reasoningChosen. Alternatively, fix the root shared with review-architecture-w2:F-002: re-lower a queued config-class command against record.config at admission instead of replaying its snapshot. Add a host test with the sequence above that expects either a refusal or `high`, never `none`, and expects the chosen xhigh not to be silently replaced.",
  "evidence": "host.ts:674 (choosesReasoning only for the `reasoning` name), :676-678 (publishesStoredLevel checks record.config.reasoningEffort over baseline, routing set and fallback), :680 (forced: proposed.reasoningEffort, which comes from the request), :703 (commit sets reasoningChosen only when choosing and never clears it), :723 (items queued under an older config version are suspended), :1113-1124 (reauthorize: same command name, `{ ...original, ... expectedConfigVersion: record.config.configVersion }`, so the carried level is the original's), :1206-1213 (lowering passes `proposedConfig!.reasoningEffort`). session-settings.ts:37, :40 and :41 carry `config.reasoningEffort` at lowering time. native-runtime.ts reasoningEffort (`if (chosen) return { effort: level, source: \"session\" }`). T17.md Part 3: 'The host then stores that carried level without making it a choice (reasoningChosen is unchanged)', and the panel requires a pick among published levels, which is the only producer the rule was designed for. host.test.ts 'reauthorized again and again' covers replays whose carried level is still published, not a forced replay. Not executed.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 680,
  "quote": "      reasoningEffort: choosesReasoning || !publishesStoredLevel() ? proposed.reasoningEffort : record.config.reasoningEffort, routing: proposed.routing,",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "forced-level-accepts-stale-replayed-level",
  "class_scope": {
   "sites": [
    "src/session/host.ts:680 (forced branch takes the request's level)",
    "src/session/host.ts:1123 (reauthorize replays the original ConfigChange, level included)",
    "src/session/host.ts:1212 (config-class commands lowered with the stored level of that moment)",
    "src/session/commands/session-settings.ts:37 (model / connect.select carry config.reasoningEffort)",
    "src/session/commands/session-settings.ts:40 (route.set carries it)",
    "src/session/commands/session-settings.ts:41 (routing.configure carries it)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:184 (header switch carries the stored level; busyPolicy reject, so it never queues and cannot reach the stale replay; checked, not a member)"
   ],
   "enumeration_method": "Every producer of a ConfigChange that reaches applyConfig: direct PUTs from hub-web (`keryx ctx rg -n --all reasoningEffort apps/hub-web/src/features/remote/session-workspace.tsx` and the slice-01 panel), the host's lowering of config-class commands (`keryx ctx rg -n --all \"configCommandNames.set|sessionConfigProposal|reauthorizedCommandNames.set\" src/session`: host.ts:1122, :1206, :1210, and session-settings.ts:32), and the one replay site (host.ts:1123). Each was checked for whether its carried level can differ from record.config.reasoningEffort at apply time: only queued-then-reauthorized items can, because a fresh change with a stale level is refused by expectedConfigVersion."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-logic-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same scratch run as highload F-001 (3 pass, 0 fail), variant with the `model` command: stored none, m up to xhigh, n up to high. Queued `reasoning xhigh`, then queued `model {candidateId:'scripted:n'}` (queue-at-idle, confirmed; lowered body carries `none`). `reasoning xhigh` applies (stored=xhigh cfgV=2 chosen=true), the model switch is suspended; reauthorize -> card -> allow-once -> applied: baseline=scripted:n, stored=none, cfgV=3, reasoningChosen=true; the next turn on n sends no reasoning option (undefined), i.e. the stale off is sent as the session's choice.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-highload-w2:F-001 (root 5). It reaches the same answer on the owner decision: the forced rule was designed for a fresh panel pick (T17 Part 3), and a replayed snapshot is not one."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-002",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "A direct ConfigChange whose level differs from the stored one (and is not forced) is accepted: the receipt is `applied` and a new config version is issued, but the level is dropped with no signal. This does not challenge the owner rule that a ConfigChange keeps the stored level. The defect is the silent success. The Hub panel at origin/main sets the level exactly this way. Its save PUTs `reasoningEffort:draft.reasoningEffort`, the user's pick, and the base host applied it, with a metered card when it differed from the stored level. Hub and machine deploy separately, and the decision to route the level through the `reasoning` command was taken to keep older Hubs working. With an origin/main Hub and a machine at this head, the old panel's Reasoning selector becomes a no-op that reports success. The same holds for any API client of PUT /config.",
  "impact": "Trigger: a Hub still on origin/main (a741a024b) serving its hub-web, and a machine upgraded to this head. The operator picks `high` in Settings and saves. Outcome: the Hub accepts it (`high` is published), the host returns `applied` with no card, and the stored level and every later turn keep `none`, or the model's default. The old panel's draft keeps showing `high`, so nothing on screen says the pick was ignored. On origin/main on both sides, the same save set `high` and turns sent it.",
  "suggested_fix": "Make the drop visible without a protocol change. When a direct ConfigChange (no config command name) carries a level other than the one stored and the forced rule does not apply, either refuse it (rejected, for example reason `forbidden` or `policy-changed`), so the old panel shows a failure and the operator falls back to the Commands panel, or apply it and publishMessage a system receipt such as 'The reasoning level in a configuration change is ignored; use the reasoning command'. The system receipt keeps the stale-save and untouched-save tests' `applied` outcome. If the owner accepts the mixed-version no-op as it is, record that in the journal and close this.",
  "evidence": "host.ts:667-673 (the rule and its comment), :680 (non-forced: record.config.reasoningEffort replaces the request's level), :694 (no card unless a switch or a metered send changes), :697-705 (applied, configVersion bumped). Base: `git show origin/main:apps/hub-web/src/features/remote/settings.tsx` line 20, the save PUT `reasoningEffort:draft.reasoningEffort`, and line 38, the select writes draft.reasoningEffort. `git show origin/main:src/session/host.ts` line 656: the base gate compares `request.reasoningEffort !== record.config.reasoningEffort`, so the base applied the carried level. Hub admission (src/hub/remote-v2/config.ts candidates()) checks only that the carried level is published. host.test.ts 'an untouched save carrying another level' and 'a stale panel save' pin `applied` for a carried level that differs. Mixed Hub and machine versions are the premise of the round-3 protocol decision recorded in the brief. Not executed.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 670,
  "quote": "    // stored level, whatever level it carries, so an untouched save or a model switch can never choose or move it.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "configchange-level-dropped-silently-applied",
  "class_scope": {
   "sites": [
    "src/session/host.ts:680 (the carried level is dropped)",
    "src/session/host.ts:716-718 (the receipt reports applied with no reason)",
    "apps/hub-web/src/features/remote/settings.tsx at origin/main a741a024b:20 (old panel PUT carrying the pick)",
    "src/hub/remote-v2/config.ts:19-22 (Hub admits any published carried level; checked, not a defect)"
   ],
   "enumeration_method": "The only place applyConfig decides the committed level is the `config` construction at host.ts:679-681 (read in full, :663-739). Producers that put a non-stored level in a ConfigChange: the origin/main panel (git show, above) and the head panel only in the forced case (T17 Part 3). The header switch and lowered commands carry the stored level (session-workspace.tsx:184, session-settings.ts:37/40/41)."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-logic-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same scratch run (3 pass, 0 fail): twoCandidates, stored low, direct ConfigChange with only reasoningEffort 'high' (baseline and routing unchanged, busyPolicy reject). No card; receipt status=applied, reason=none, configVersion=2; stored level after = low; configVersion 1 -> 2; reasoningChosen=false. This reproduces the host side of the claim (silent applied with the level dropped). The mixed-version trigger (an origin/main Hub panel against this machine) was not run.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "owner-decision",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "intent_signals": [
    {
     "ref": "journal.md:145-150",
     "says": "owner «Командой reasoning»: the protocol does not change; a ConfigChange always keeps the stored level and never chooses; only the `reasoning` command chooses"
    },
    {
     "ref": "journal.md:143",
     "says": "the owner's protocol decision was taken because older Hubs and machines strictly refuse unknown ConfigChange fields, so mixed versions were weighed in that decision"
    },
    {
     "ref": "792e97a96:src/session/host.ts applyConfig (base ~649-668)",
     "says": "the base host already commits an unchanged ConfigChange as `applied` with a new configVersion and suspends queued items pinned to the old version; there is no no-op check"
    }
   ],
   "reasoning": "Root 6. Root 6 asks whether an `applied` receipt with a configVersion bump is a defect here. Dropping the level is the owner's rule, and the finding accepts that. The version bump and queue suspension for a change that commits nothing are not new: the base host did the same for any unchanged ConfigChange. What remains is whether a level-only change from an older panel or another API client should be refused or flagged under version skew, or accepted as a quiet no-op. That is a mixed-version support choice. The owner weighed version skew when choosing «Командой reasoning» but did not rule on this receipt. The code cannot settle it either way, and the reviewer proposes closing it if the owner accepts the no-op.",
   "question": "review-logic-w2:F-002: a ConfigChange keeps the stored level (your «Командой reasoning»). A level-only ConfigChange from an older Hub panel or another API client therefore reports `applied`, gets a new configVersion and changes nothing. Should the host refuse or flag that case, or is the quiet no-op accepted?",
   "options": [
    "uphold — refuse (or flag with a system receipt) a level-only ConfigChange whose level is dropped, so an older panel shows a failure",
    "dismiss — accepted under «Командой reasoning»: an older panel's level pick under version skew is a no-op that reports applied, as any unchanged ConfigChange does"
   ]
  },
  "source": "internal"
 },
 {
  "id": "review-performance-w1:F-001",
  "reviewer": "review-performance",
  "severity": "minor",
  "problem": "Lane E (5a60449ea) added a second operation follow for the reasoning command, useAppliedReceipt(record, level.data), with no settled predicate. useAppliedReceipt keeps its query enabled while the initial operationId is set and no settled predicate says the receipt is final (remote-hooks.ts:170-173). level.data is reset only by the next save. Once the level operation is applied or rejected, every later operation-kind invalidation of this session (session, history, queue, config or command-catalogue, browser-invalidations.ts) refetches GET /operations/<level-op>, whose answer can no longer change. The hook in the same feature settles its own follow (reasoning-in-force.ts:40), and so does the header switch (session-workspace.tsx:165).",
  "impact": "Hot path: each coalesced 100 ms Hub invalidation batch for the session; during a running turn the history stream produces up to about 10 a second. The cost runs for the rest of the panel's life, and Settings is always mounted in a hidden tab panel (session-workspace.tsx:383). It is one redundant Hub GET per batch per tab, on top of the pre-existing never-settling config follow on the line above, so after a model-plus-level save a tab polls two finished operations through every streamed turn. Small per request, not an outage, but unbounded in time and multiplied by open tabs. Reasoned count, not measured.",
  "suggested_fix": "Pass a terminal-status predicate and keep following queued and confirmation-required, since the card answer moves the outcome to applied and clearPick waits for it: useAppliedReceipt(record, level.data, (o) => o.status === 'applied' || o.status === 'rejected' || o.status === 'recovery-required'). Track the pre-existing siblings separately (settings.tsx:47 config follow, the Commands panel follow).",
  "evidence": "Read at 343ccb591: settings.tsx:47-48 (two follows without a settled argument); remote-hooks.ts:160-175 (enabled = !!initial?.operationId && !(latest && settled?.(latest)); the doc says settled stops the following); browser-invalidations.ts take(): operation queries are invalidated on session, config, queue, history or command-catalogue changes; remote-hooks.ts:80-94 (100 ms coalescing); session-workspace.tsx:383 (Settings mounted with hidden=); settings.tsx save() is the only caller of level.reset(). Enumeration: keryx ctx rg -n --all 'useAppliedReceipt\\(' apps/hub-web/src gives 5 calls. Two settle: reasoning-in-force.ts:40 and session-workspace.tsx:165. Three do not: settings.tsx:47 (config, pre-existing on main, visible as the removed line in the slice), settings.tsx:48 (level, new in this round) and the Commands panel in settings.tsx:150 (pre-existing). Not executed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 48,
  "quote": "const level = useRemoteAction<Control['CommandOutcome']>(); const levelObserved = useAppliedReceipt(record, level.data); const levelReceipt = levelObserved.data ?? level.data;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-web-level-operation-follow-never-settles",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:48 (level follow, new, no settled)",
    "apps/hub-web/src/features/remote/settings.tsx:47 (config follow, pre-existing, no settled)",
    "apps/hub-web/src/features/remote/settings.tsx:150 (Commands panel follow, pre-existing, no settled)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:40 (settles, correct)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:165 (settles, correct)"
   ],
   "enumeration_method": "keryx ctx rg -n --all 'useAppliedReceipt\\(' apps/hub-web/src: 5 matches in 3 files, each read for its third argument."
  },
  "degradation_class": "performance",
  "global_id": "2026-12-20-branch-origin-main-r04#review-performance-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The siblings are mixed: settings.tsx:47 and :150 do not settle, and reasoning-in-force.ts:40 and session-workspace.tsx:165 do. The newer siblings settle, so the fix follows the newer pattern and the new line follows the older one. No signal makes it intended."
  },
  "source": "internal"
 },
 {
  "id": "review-regression-w2:RR-201",
  "reviewer": "review-regression",
  "severity": "major",
  "problem": "Round 4 (T18, 5a60449ea) moved a level the Hub panel picks from the ConfigChange body to the session's `reasoning` command. sendLevel in settings.tsx sends that invoke with `busyPolicy: draft.busyPolicy`, which is 'queue-at-idle' whenever the operator picked 'Apply at idle' (settings.tsx:133). The Hub admits a session-class command in busy state and forwards it (session-operations.ts:56-77). The host's command path lowers `reasoning` into applyConfig and keeps queue-at-idle (host.ts:1206-1213). A busy session then queues it with addQueue(operation, \"config\", ...) (host.ts:697, :740-746) and emits queue-changed for an item of kind 'config'. The Hub's operation record for that item is the CommandInvoke. In the queue-changed branch, events.ts:148 builds the stored request as `item.kind === \"config\" ? control(\"ConfigChange\", operation.request)`. A CommandInvoke fails that validation (no baselineCandidateId, reasoningEffort or routing, and additionalProperties false), so unwrap throws and the Hub answers with an error frame instead of an ack. The machine only logs a notice for an error frame (bridge.ts:477-479) and does not drop the event. ingestSessionEvent requires contiguous sequence numbers (events.ts:21), so every later session event of that session (session-state, config receipts, history) is refused with replay-gap. Each replay of the same event is refused again in the same way. On main the panel sent the level inside the ConfigChange. Its queue item was kind 'config' backed by a ConfigChange, and the Hub projected it. No hub-web producer sent `reasoning` with queue-at-idle: the Commands panel maps the reasoning entry's busyPolicy 'reject' (settings.tsx:164, catalogue.ts:44), and the terminal adapter sends 'reject' (terminal-adapter.ts:255).",
  "impact": "Trigger: in the Hub settings panel, the controller sets Busy policy to 'Apply at idle', picks a reasoning level, and saves while a turn is running. Either the level is the only change (sent at once, settings.tsx:81), or the config change applied and a new turn started before the follow-up was sent. Outcome: the Hub refuses the machine's queue-changed frame and, through the contiguity rule, every later session event of that session. The Hub's projection of the session freezes. The run's end never reaches it as session-state. row.pending, set by the invoke, is never cleared, so idleFence answers 409 session-busy to messages, config saves and release (guards.ts:31). The queued level never shows in the Hub queue. The machine keeps replaying the refused event and gets the same refusal. On main, the same operator action queued the level and applied it at idle. Read from the code, not executed.",
  "suggested_fix": "Keep the round-4 design (the `reasoning` command chooses), but do not send it with queue-at-idle until the Hub can project it. Smallest fix: in sendLevel, send `busyPolicy: 'reject'`, the reasoning entry's own busyPolicy, as the Commands panel does at settings.tsx:164. If the session is busy, show the busy refusal and let the operator re-send at idle, or hold the follow-up until record.state is idle. Make the host enforce it too: refuse a `reasoning` invoke whose busyPolicy is not allowed by its catalogue entry, so an API client cannot reach the same path. If queued reasoning picks must stay, the Hub's queue projection (events.ts:148, and the admission and reauthorize paths that read QueueRow.request) must keep a CommandInvoke for a 'config' item that came from an invoke. That is a Hub change, so state the merge order. Add a bridge network test: a busy native session, a panel-shaped `reasoning` invoke with queue-at-idle, then assert that the Hub queue lists the item, that session-state after the run lands, and that the level applies at idle.",
  "evidence": "Read at 343ccb591. apps/hub-web/src/features/remote/settings.tsx:74-77 (sendLevel: commandName 'reasoning', busyPolicy draft.busyPolicy), :81 (level-only save sends at once), :133 (Busy policy select offers queue-at-idle), :136 (Save is not gated on record.state), :164 (Commands sends queue-at-idle only when entry.busyPolicy is queue-at-idle). src/session/commands/catalogue.ts:43-44 (reasoning: mutationClass session, states idle/busy/paused, busyPolicy reject). src/hub/remote-v2/session-operations.ts:56-77 (invoke: no check that b.busyPolicy matches entry.busyPolicy for a non-workspace command; sessionCommand forwards the body). src/session/host.ts:1206-1213 (the `reasoning` command is lowered with `busyPolicy: request.busyPolicy === \"queue-at-idle\" ? \"queue-at-idle\" : \"reject\"`), :697 (queued as addQueue(operation, \"config\", null, null)), :740-746 (QueueItem kind config, commandName null). host.test.ts 'a queued `reasoning none` ... keeps its name' shows the host queues the command with queue-at-idle. src/hub/remote-v2/events.ts:117-148 (the queue-changed branch: existing is undefined for a new queueItemId, QueueReauthorize and QueueEdit fail, then `control(\"ConfigChange\", operation.request)`), events.ts:21 (`Contiguous critical session events required`), guards.ts:16-17 (control = unwrap(validateControl), which throws on failure). src/hub/remote-v2/index.ts:471 and :497-505 (an ingest failure sends an error frame and no ack). src/lib/hub-machine/bridge.ts:477-479 (an error frame is only noticed). Base: `git show origin/main:apps/hub-web/src/features/remote/settings.tsx` has no `commandName: 'reasoning'` (count 0), and its Commands invoke uses the entry's busyPolicy. Tests: `keryx ctx rg \"'reasoning'|\\\"reasoning\\\"\" src/lib/hub-machine src/hub --glob '*.test.ts'` gives no matches. The changed bridge tests queue routing changes only. Wave 1 (raw/review-regression-w1.txt line 17) checked the host side only. Not executed: read-only lane, exec_budget_s 0.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 77,
  "quote": "busyPolicy: draft.busyPolicy } satisfies Control['CommandInvoke'] });",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 77
  },
  "dedupe_key": "hub-queued-reasoning-command-projected-as-configchange",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:77 (sendLevel: the `reasoning` invoke carries draft.busyPolicy, the producer this round added)",
    "apps/hub-web/src/features/remote/settings.tsx:81 (a level-only save sends at once, busy or not)",
    "src/session/host.ts:1213 (the `reasoning` command is lowered with its queue-at-idle intact)",
    "src/session/host.ts:697 (queued as a 'config' item backed by the lowered ConfigChange, while the Hub holds a CommandInvoke)",
    "src/hub/remote-v2/events.ts:148 (the Hub validates the stored CommandInvoke as a ConfigChange, so the frame is refused)",
    "src/hub/remote-v2/events.ts:21 (contiguity: every later session event of the session is refused)",
    "apps/hub-web/src/features/remote/settings.tsx:164 (Commands panel: maps reasoning to 'reject'; checked, not affected)",
    "src/session/commands/terminal-adapter.ts:255 (terminal `reasoning`: 'reject'; checked, not affected)"
   ],
   "enumeration_method": "Every producer of a `reasoning` CommandInvoke that can reach a Hub session: `keryx ctx rg -n busyPolicy apps/hub-web/src` (settings.tsx:77 sendLevel, settings.tsx:164 Commands, reasoning-in-force.ts:53 reasoning.show with 'reject', session-workspace.tsx:184 ConfigChange) and `keryx ctx rg -n busyPolicy src/session/commands/terminal-adapter.ts src/remote src/tui/remote-control-surface.ts src/commands/sessions-hub.ts` (terminal-adapter.ts:255 only). Only sendLevel can send queue-at-idle. Consumers of a queued 'config' item on the Hub: `keryx ctx rg ingestSessionEvent src` (index.ts:471, the one caller) and the queue-changed branch of events.ts read in full."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r04#review-regression-w2:RR-201",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Bridge network test (scratch zz-verify-r4b-rr201.network.test.ts, modelled on bridge.queue.network.test.ts, real Hub + MachineBridge + native host): `GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/zz-verify-r4b-rr201.network.test.ts` -> 2 pass, 0 fail. Busy session (gated provider), then s.invoke(lease,'reasoning',{effort:'low'},{busyPolicy:'queue-at-idle'}). The host does NOT refuse it: Hub HTTP 200, outcome status 'queued'. Bridge notices right after: [\"hub-invalid-frame\",\"hub-replay-gap\"]; Hub queue page stays [] (the item is never projected); Hub session events stop at 7. After the turn is released and the run is 'succeeded': Hub projection still state=busy, activeRunId set, sessionEventCursor=7, hubSessionPending=true, notices grow to [hub-invalid-frame, hub-replay-gap x3]; the next message gets HTTP 409 session-busy 'An accepted operation is waiting for machine application'; the reasoning operation stays 'queued'. Control in the same file (same flow without the reasoning invoke): Hub returns to idle, pending=false, cursor advances, next message 200, notices [].",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root 7. The `reasoning` catalogue entry has used busyPolicy 'reject' since before the branch (catalogue.ts:44, 5e6e33e7f), and the Commands panel sibling sends the entry's own policy (settings.tsx:164). The new sendLevel sends draft.busyPolicy (settings.tsx:77), so it is the only hub-web producer of a queue-at-idle `reasoning`. The Hub then validates the stored CommandInvoke as a ConfigChange (events.ts:148, read). The pre-branch choice therefore supports the finding, and the smallest fix restores consistency with it. Not verified by execution in this package."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-001",
  "reviewer": "review-testing-practices",
  "severity": "major",
  "problem": "tdd-workflow Rule 6 ('Never wait with a sleep or a fixed delay. Await the result, the event or the signal'). The new cases prove each 'nothing was sent' claim by waiting 50 ms of real time, then asserting that no `/commands/invoke` call was recorded. The FE-001 fix rests on these claims: no read on mount, on claim or on a config-version bump, and no level invoke while the configuration change is queued or before the panel holds the applied record. The case file defines `settle` and calls it 8 times, and session-workspace.case.tsx adds the same 50 ms wait inline before its header-switch assertion. A sleep that guards a negative assertion does not flake red. It passes trivially whenever the event it guards arrives after 50 ms, for example a slower query resolution or a refetch queued behind `invalidateQueries` under CI load. That is the silent kind of failure the rule exists to prevent.",
  "impact": "Suppose a regression reintroduces an automatic `reasoning.show`, or the level invoke fires before the record advances, but only after a refetch that takes more than 50 ms. The cases stay green, and the session's single pending slot is again taken behind the operator's back (FE-001: 409 session-busy on their next action). The suite also spends 8 × 50 ms (plus 50 ms in session-workspace) of wall-clock time and gains no signal from it.",
  "suggested_fix": "Wait on the state that would have triggered the send, then assert synchronously. After `claimReady()` the effect inputs are the catalogue and routing queries, so use `await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0))`, or the positive sign the first case already has (`Show level in force` enabled, which needs `catalogue.data`), then `expect(invokes()).toEqual([])`. For the 'level waits' points, await the visible state first ('Sent once the configuration change applies.', 'Applied by the local executor'), then wait for `client.isFetching() === 0` before asserting no invoke. For session-workspace.case.tsx, await the Settings catalogue query, or `client.isFetching() === 0`, instead of the 50 ms timer. Delete `settle`.",
  "evidence": "Head 343ccb591, read (not executed: read-only lane). Definition at remote-settings-reasoning.case.tsx:67. Call sites, from `keryx ctx rg -n --all 'settle|setTimeout\\(resolve' apps/hub-web/tests`: lines 92 and 97 (mount/claim/bump), 116 (untouched save), 133 and 140 (queued configuration change, then applied with the old record), 183 (rejected configuration change), 238 (forced level before the record advances), 256 (mustPick). session-workspace.case.tsx:322 `await act(() => new Promise((resolve) => setTimeout(resolve, 50)));`. The rule table in .metaproject/rules/core/tdd-workflow.mdc rates 'Sleep or fixed delay for async work (Rule 6) | always | major'. Not a finding there: fake timers advanced by the test, and these use real timers. Two pre-existing cases on origin/main use the same shape (session-command-outcomes.case.tsx:202, context.case.tsx:386, found with `git grep -c 'setTimeout(resolve' origin/main -- apps/hub-web/tests`). They are outside this diff and are listed only so the class is complete.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": 67,
  "quote": "const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-web-fixed-delay-negative-assertions",
  "class_scope": {
   "sites": [
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:67 (settle definition)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:92",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:97",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:116",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:133",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:140",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:183",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:238",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:256",
    "apps/hub-web/tests/session-workspace.case.tsx:322 (inline 50 ms wait, added in this diff)",
    "apps/hub-web/tests/session-command-outcomes.case.tsx:202 (pre-existing on origin/main, out of diff)",
    "apps/hub-web/tests/context.case.tsx:386 (pre-existing on origin/main, out of diff)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all 'settle|isFetching|refetch|invalidat' apps/hub-web/tests/remote-settings-reasoning.case.tsx` (9 settle hits) and `keryx ctx rg -n --all 'setTimeout\\(resolve' apps/hub-web/tests` (7 files; the .mjs browser helpers and the 0 ms macrotask in service-worker-registration are not fixed-delay waits on async work in a unit case). The base side came from `git grep -c 'setTimeout(resolve' origin/main -- apps/hub-web/tests`."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Scratch mutant without editing the tree: the unchanged case files were copied with a vi.mock appended that wraps useReasoningInForce to send reasoning.show VERIFY_DELAY ms after canRead. Run with `VERIFY_DELAY=<d> bunx vitest run tests/zz-r4-mut-settings.case.tsx -t 'mounting the panel'` and `... tests/zz-r4-mut-workspace.case.tsx -t 'claiming control and the header model switch'`. Delay 0 and 60: both fail (AssertionError expected [ {…} ] to deeply equal []). Delay 120: the settings case fails (later steps catch it), but session-workspace.case.tsx passes with the delayed send ('verify-r4 mutant: delayed reasoning.show sent after 120 ms', 'Tests 1 passed'). Delay 400: both pass. A send delayed past the fixed window goes undetected.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root 4. The project rule (.metaproject/rules/core/tdd-workflow.mdc, Rule 6, rated major) forbids fixed delays for async work. Two hub-web cases on origin/main use the same shape (session-command-outcomes.case.tsx:202, context.case.tsx:386), which counts as a sibling signal. The verifier showed that the rule's reason is right here: a reasoning.show delayed 120 ms escapes session-workspace.case.tsx, and one delayed 400 ms escapes both cases. The suggested fix, waiting on isFetching/isMutating or a positive readiness sign, is sound."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-002",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "This is a fixture that pins a value the producer cannot emit. The default Hub answer for the PUT /config, and for its GET /operations/config-op, is an `applied` ConfigReceipt. The chain cases send exactly the changes that never apply on the first answer. One is a baseline switch to `other`: the case 'touched level with a model switch', the 'refused level' case, the two RR-102 cases and the forced-level case. Another is a routing change. The Hub's PUT answers `queued` (src/hub/remote-v2/config.ts:17). The host answers any baseline or routing switch with `confirmation-required` until the card is confirmed (src/session/host.ts:694, `else if (!confirmedConfigurations.has(operation.operationId) && (switchesModelOrRouting || meteredLevelChanges()))`). The one case that starts from `queued` then jumps straight to `applied`. So no case drives the save chain across the configuration card. The chain is: the PUT is queued, the receipt turns to confirmation-required, the operator answers the `kind=\"config\"` Confirmation, the operation returns to queued (config.ts:35), and only then does it apply. Throughout, `chain.phase` must stay `waiting` and the level invoke must not leave until `applied` and the advanced record.",
  "impact": "The two-operation save is the accepted cost of «Командой reasoning». In production every model or routing save that carries a pick passes through the card. If the chain loses its `waiting` state over the card, the level is skipped or never sent. That could happen through a remount, a Confirmation answer that resets `action`, or a `rejected` that a `deny` produces. Every case stays green, because none of them goes through a card. The next author reads these cases as coverage of the production path.",
  "suggested_fix": "Make the default config answer follow the producer: the PUT answers `configReceipt('queued')`, and a baseline or routing change first reads `confirmation-required` with a config card. Add one case: switch the baseline, pick `medium`, save, see the card and the 'Sent once the configuration change applies.' notice with no `reasoning` invoke, answer `Allow once` (assert the POST to `/config/confirm`), let the operation go `queued` then `applied`, advance the record, and assert exactly one `reasoning` invoke pinned to the new versions. Add a `deny` variant that ends at 'Not sent: the configuration change did not apply.'",
  "evidence": "Read at 343ccb591, not executed. The fixture is at remote-settings-reasoning.case.tsx:72 and :84 (`/config` and `/operations/config-op` both answer `hub.config`). These cases switch the baseline and keep that default or a queued→applied jump: 'a touched level with a model switch' (queued, then `hub.config = configReceipt('applied', 2)`), 'a configuration change that applies with a refused level', the two RR-102 cases and the forced-level case. Producer: config.ts:17 (`status: \"queued\"` for every PUT), :32-35 (allow-once puts the receipt back to queued), host.ts:682 and :694 (confirmation-required for any baseline or routing switch). The only confirmation case in the file is for the level command (`kind=\"commands\"`).",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": 72,
  "quote": "level: () => outcome('level-op', 'reasoning', 'applied', 'reasoning high'), config: configReceipt('applied', 2) };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The fixture answers `applied` for changes the producers answer `queued` and then `confirmation-required` (config.ts:17, host.ts:694). That gap is how root 1 went untested."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "This gate, added this round, is unpinned. No fixture builds the input that separates it from `pick !== null`. The exemption holds only when the operator picks the stored level, there is no switch, and the level in force has been read and equals that pick. No case reaches that state. The only case that reads and then picks the stored level ('picking the stored level over a different level in force…') reads `high` and picks `none`, so the exemption is false. Every other pick differs from the stored `none`. With the conjunct deleted, or `!switching` dropped, no assertion changes. The exemption decides two observable things: whether a `reasoning` invoke goes out, and whether the save falls back to a configuration PUT (`sendsConfig = !sendsLevel || configChanges`).",
  "impact": "If the exemption regresses, for example the effort comparison is dropped or `known` is read from a stale `outdated` value, nothing catches it. Either a pick of a level that differs from the one in force is silently not sent as the session's choice, which is the RR-003 class this flow keeps closing, or a no-op pick becomes a reasoning command. The T18 brief asks for 'Send it only when the picked level differs from the stored one', and the code narrows that further. Neither rule is pinned.",
  "suggested_fix": "Add a case with a `hub.show` answer of `none` at the current config version. Click 'Show level in force', pick `none` and save. Assert no `reasoning` invoke and assert the PUT body, or assert that Save does what the comment says. Add a second case with the same pick and a baseline switch, and assert the `reasoning` invoke follows the applied configuration change (the `!switching` conjunct).",
  "evidence": "settings.tsx:62 at head. Every pick in the case file, read in full: `medium` with a switch, `low`, `none` over a read `high`, `medium` and `high` over a rejected or refused chain, `high` for the card, `high` and `none` in the forced cases over stored `medium`. None equals the stored level while the read level equals it. Mutants M4-HUB-1 and M4-HUB-2 below settle it. Not run.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 62,
  "quote": "const sendsLevel = pick !== null && !(pick === stored && !switching && inForce.level.state === 'known' && inForce.level.effort === pick);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w1:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The gate at settings.tsx:62 is unpinned. If the root-2 fix makes sendsLevel = pick !== null, this gap is moot. Until then it stands as reported."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-004",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "Two gates of the save chain have no fixture that drives them. (a) `!catalogue.isFetching`: the case fixture serves one catalogue digest throughout, and no case has a catalogue refetch in flight when the advanced record arrives. Deleting the conjunct changes no request body, because the digest the invoke carries is the same either way. (b) `configFailed = action.isError || configStatus === 'rejected'` (line 88): only the `rejected` receipt is driven ('a configuration change that does not apply…'). No case fails the PUT itself at the HTTP level, for example 409 session-busy or 409 stale-version, which the Hub answers on this route. The `action.isError` disjunct never decides.",
  "impact": "(a) exists so the level invoke carries the catalogue digest of the session after the switch. A regression would send the old digest and the host would refuse the level ('catalogueDigest === catalogue().catalogueDigest', host.ts:1207). Nothing would catch it. (b) Without the disjunct, an HTTP refusal of the PUT leaves `chain.phase` at `waiting` forever. Save stays disabled through `saving`, and the operator sees 'Sent once the configuration change applies.' for a change the Hub refused. The suite stays green.",
  "suggested_fix": "(a) Make the catalogue answer depend on the record's baseline, with a different `catalogueDigest` after the switch. Assert that the `reasoning` invoke carries the new digest. (b) Add a case where `/config` answers `Response.json(..., { status: 409 })`. Assert 'Not sent: the configuration change did not apply.', no invoke, and Save enabled again.",
  "evidence": "settings.tsx:88 and :90 at head. In the case fixture, `/commands` always answers the one `catalogue` const (line 79), and `/config` answers `Response.json(hub.config)` with HTTP 200 in every case (line 84). Mutants M4-HUB-3 and M4-HUB-4. Not run.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 90,
  "quote": "const ready = chain?.phase === 'waiting' && configStatus === 'applied' && appliedConfig !== null && record.config.configVersion >= appliedConfig && !catalogue.isFetching;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w1:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Two chain gates (!catalogue.isFetching, action.isError) have no driving fixture. No signal of intent."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-005",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "tdd-workflow Rule 4: an internal collaborator is mocked instead of the boundary. The three tests that close M3-DEC-1..3 replace `runAgentTurn`, the agent loop, through a spy on the `commands/agent` module namespace, and catch the provider it is handed. The loop is an in-process collaborator of `nativeProbeTurn`, `runNativeReviewAdapter` and the general worker, not a network, filesystem or clock boundary. The test also passes only while each unit calls the loop through the module's live binding: an import alias or a direct reference taken at load time would bypass the spy and fail the test for a reason unrelated to forwarding. For one of the three layers, native-turn.ts already exports the wrapper (`boundedProbeProvider`), which the same test calls directly.",
  "impact": "The cost falls on maintenance, not correctness. The tests pin the forwarding today, and `asked` proves the inner method ran. A refactor of how these units import the loop breaks three unrelated tests, and the spy on a shared module namespace is global state inside the file.",
  "suggested_fix": "Export the composed provider builder that each unit hands its turn: in native-turn.ts the `withReasoningEffortSentOf(bounded, …)` at :67, and the `monitoredProvider` and `countedProvider` builders in the two review-agents runtimes. Assert `reasoningEffortSent` on that builder's result, as the test already does for `boundedProbeProvider`. The loop then stays real.",
  "evidence": "`keryx ctx rg -n --all 'spyOn\\(' src/review/agents/native-adapter.test.ts src/review/agents/keryx-general-worker.test.ts src/harness/probe/native-turn.test.ts` finds 3 sites, the same shape: native-turn.test.ts:74, native-adapter.test.ts:68, keryx-general-worker.test.ts:159. The rule table rates 'Internal collaborator mocked instead of the boundary (Rule 4) | always | minor'.",
  "confidence": "medium",
  "file": "src/harness/probe/native-turn.test.ts",
  "line": 74,
  "quote": "const turn = spyOn(agentModule, \"runAgentTurn\").mockImplementation(async (_io, deps) => {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w1:F-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Rule 4 of the project's tdd-workflow rule rates mocking an internal collaborator as minor. The spy on the commands/agent namespace is that case. No signal of intent."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-006",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "The fixture's comment says 'the GET of an operation answers what the operation holds now'. For the read, it does not: `/operations/show` always answers `high` at configVersion 1, while the invoke answer (`hub.show`) follows the request's config version and each case's level. Today no case answers a read with `queued`, so the followed GET is never enabled and the mismatch decides nothing. The level outcome is similar: `result` is always 'reasoning high', whatever effort was sent.",
  "impact": "None today. The next case that holds a read as `queued` and lets the operation settle (the producer's path when the machine is slow) would read `outdated` instead of the level, and would look like a panel bug.",
  "suggested_fix": "Record the last `hub.show` answer the way `levelNow` records the level, and answer `/operations/show` with it. Build the level result from `body.arguments.effort`.",
  "evidence": "remote-settings-reasoning.case.tsx:71, :81-83 at head; reasoning-in-force.ts `useAppliedReceipt(record, action.data, (outcome) => outcome.status !== 'queued')` (only a queued read is followed).",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": 83,
  "quote": "if (path.endsWith('/operations/show')) return Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: 1 }));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w1:F-006",
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-001",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "Two gates are unpinned. No fixture builds the input that separates either one from the condition beside it. The input is a direct ConfigChange that switches the baseline and leaves routing unchanged. Every baseline switch in host.test.ts and the bridge suites also replaces the routing set, with onlyCandidate(\"scripted:n\") or the model command's candidate-set rewrite. So both of these hold together every time: `config.routing` differs, and the new baseline is in `routing.candidateIds`. That leaves two parts never deciding anything. (a) The `config.baselineCandidateId !== record.config.baselineCandidateId` disjunct of switchesModelOrRouting (host.ts:682): the routing disjunct is always true beside it. (b) The `proposed.baselineCandidateId` term of publishesStoredLevel (host.ts:677): the baseline is always also listed in candidateIds. The input is the panel's ordinary action, not an edge case. settings.tsx:110 changes only `draft.baselineCandidateId`, and :84 sends `routing: draft.routing` unchanged. routing.validate (routing.ts:16-21) requires the baseline to publish the level, but not to be in candidateIds.",
  "impact": "With (a) deleted, a panel switch of the baseline alone applies with no 'Change the session model' card whenever no metered level moves, so the cost and privacy consent is skipped. With (b) deleted, a panel switch to a baseline that does not publish the stored level, while routing [m] does, keeps the stored level. validate then rejects the save as candidate-unavailable. That is the blocked save the owner's «Вынужденная смена» decision exists to remove. The suite stays green in both cases.",
  "suggested_fix": "Add two flow550Steps cases with twoCandidates and routing left at [scripted:m]. (1) steps.config(\"baseline-only\", { baselineCandidateId: \"scripted:n\" }, \"confirm\"): the card is asked although routing is unchanged, and the stored level is kept. (2) The same with twoCandidates(onN, { m: upToXhigh, n: upToHigh }) and reasoningEffort \"xhigh\", carrying \"high\": expect applied, a stored \"high\", persistedReasoningChosen false, and the turn on n sending \"high\". The second case pins the baseline term of publishesStoredLevel; the existing forced-high test cannot, because n is also its whole routing set.",
  "evidence": "Read at 343ccb591, not executed. host.ts:677-682. routing.ts:16-21 (validate: baseline available with the config level, every candidateId available, fallback in candidateIds; no baseline-in-set rule). session-settings.ts sessionConfigProposal: `model` with routing disabled sets candidateIds [picked]; with routing enabled it sets fallback to picked and adds it to the set, so the routing digest always changes unless picked is already the fallback. settings.tsx:59, :84, :110. Every baseline switch in the suite, from `keryx ctx rg -n --all 'baselineCandidateId: \"[a-z]+:[a-z]\"|\"model\", \\{ candidateId' src/session/host.test.ts`: :585, :613, :695, :726, :744, :748, :767, :811 (all with onlyCandidate or the model command) and :1597 (model command after route.set enabled, which moves the fallback). The bridge suites switch no baseline. Mutants M4-HOST-4 and M4-HOST-12.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 677,
  "quote": "      return [proposed.baselineCandidateId, ...proposed.routing.candidateIds, proposed.routing.fallbackCandidateId]",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "A baseline-only switch with routing kept is the panel's ordinary action (settings.tsx:110, :84), and no host test drives it. Two gates the owner decisions rely on are therefore unpinned."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-002",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "meteredLevelChanges was added in answer to review-security-code-w2:F-001. Its two exclusions are unpinned: `candidate.costClass === \"metered\"` and `reachable.has(candidate.candidateId)`. Both only ever remove a card, so a fixture pins them only when a level change must apply without a card. The suite has no such input. Every candidate that reaches host.applyConfig is metered: twoCandidates at :679, the runtime default at native-runtime.ts:372, and :1581. The only `costClass: \"local\"` candidate (:188) is fed to createSessionRouting directly, not to the host. Every `reasoning` command in host.test.ts passes \"confirm\" or asserts confirmation-required (:431, :468, :525, :591, :709, :769, :814, :880, :919). Every \"apply\" step is a config change that keeps the stored level, so no candidate's level moves and the gate is false whatever it filters.",
  "impact": "Delete either exclusion and the suite stays green. A `reasoning` command on a session whose reachable candidates are all local, or whose only changing candidate is an availability row outside the baseline and routing set, would then ask for a metered-cost card the user has no reason to see. That is the over-asking side of the gate the security fix tuned. The next edit to the gate is unprotected on that side.",
  "suggested_fix": "Add one case per exclusion, each expecting \"apply\". (a) Reachability: twoCandidates with routing left at [scripted:m], m default `high`, n no default; `reasoning high` (m sends high before and after, unreachable n would go off -> high). Expect applied with no card and persistedReasoningChosen true. (b) Cost class: an availability whose baseline is `costClass: \"local\"`; `reasoning high` expects no card, and the same on a metered twin expects one.",
  "evidence": "Read at 343ccb591, not executed. host.ts:685-690 (the gate) and :694 (it adds a card only). flow550Steps at host.test.ts:541-549 (\"apply\" asserts no card). `keryx ctx rg -n --all 'costClass: \"(local|free|included|subscription|none)' src/session src/lib/hub-machine`: one hit, host.test.ts:188, outside the host. `keryx ctx rg -n --all 'commandName: \"reasoning\"|\"reasoning\", \\{ effort' src/session/host.test.ts`: every drive expects the card. Mutants M4-HOST-13 and M4-HOST-14.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 688,
  "quote": "return routing.availability().candidates.some((candidate) => candidate.costClass === \"metered\" && reachable.has(candidate.candidateId)",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The exclusions in the metered gate (costClass, reachable) never decide a host test. No signal of intent."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-003",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The native runtime's model-default cache is unpinned. It closes review-performance-w1:F-001 and review-highload-w1:F-003. The gate is the owner reuse: one owner per binding, kept in modelDefaultOwners, so that resolveSessionCapability's stamp-keyed entry is hit. resolveSessionCapability keys its entry on provider, model, dir and the store stamp (session-capability.ts:52-54). Removing the reuse, or sharing one owner for every binding, therefore returns the same values on every call, and only the number of store loads changes. No test in src/session counts them. The stale-save test (host.test.ts:621-635) pins the other side, that a store edit is read, and that holds with or without the cache.",
  "impact": "If the cache regresses to a full model-profiles.json load per turn, per config change, and now once per metered candidate in meteredLevelChanges (host.ts:689 calls runtime.reasoningEffort twice for each candidate), the suite stays green. The fix this round claims is then undone without notice. The round-3 finding's own suggested fix asked for the load-count pin the ACP path already has.",
  "suggested_fix": "Give modelDefaultEffort the loader seam resolveSessionCapability already takes (its third parameter, used by session-capability.test.ts:40-46): a `loadModelCapabilityProfile` option on NativeRuntimeOptions that defaults to the real one. Add a test that runs runtime.reasoningEffort several times over two bindings with the store unchanged and asserts one load per binding. Then edit the store and assert one more load.",
  "evidence": "Read at 343ccb591, not executed. native-runtime.ts:197-208 (owner map, reuse), :330-339 (reasoningEffort reads modelDefaultEffort). session-capability.ts:46-73 (key includes provider and model, so owner sharing is behaviour-equivalent). `keryx ctx rg -n --all 'resolveSessionCapability|loadModelCapabilityProfile|loadModelProfiles|modelDefaultOwners' src/session src/harness/routing/session-capability.test.ts`: the only counting loader is in session-capability.test.ts, and nothing in src/session counts. Mutant M4-NAT-4, which is behaviour-equivalent without a count.",
  "confidence": "high",
  "file": "src/session/native-runtime.ts",
  "line": 206,
  "quote": "    if (owner === undefined) { owner = {}; modelDefaultOwners.set(key, owner); }",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w2:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The native owner-map cache has no load-count pin. The round-3 finding it closes asked for one, and ACP has one."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-004",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "This diff removes the only network-level pin that a level set from the Hub reaches the machine's session. Before, bridge.network.test.ts sent `reasoningEffort:'low'` in a queued ConfigChange and asserted `config.reasoningEffort` 'low' through the real Hub and bridge. bridge.queue.network.test.ts did the same. Both now assert a routing change and the kept `none`, which is correct for «Командой reasoning». The production path that replaces it is not driven at the network level by any test: Hub `/commands/invoke` with `commandName: 'reasoning'`, delivered over the bridge, applied by host.applyConfig as a config-class command, answered with a command outcome, and seen in the Hub's GET /config. The host side is pinned in host.test.ts, and the client side in the hub-web cases with a mocked fetch. Nothing joins them.",
  "impact": "Suppose the Hub or the bridge mishandles a config-class command. Examples: the outcome kind for `reasoning` (host.ts:727-729 emits a command outcome, not a config receipt), the session-state the Hub needs to advance record.config, or queueing it behind a busy run. The Hub panel's level then never applies, or applies without the Hub seeing the new config version that the panel's chain waits on. Every suite stays green, because the only end-to-end level assertion now checks routing.",
  "suggested_fix": "Add a bridge network case on the existing fixture: claim, invoke `reasoning` with `{ effort: 'low' }` and busyPolicy 'reject' (and a queue-at-idle variant behind the approval run), answer its metered card with `/config/confirm` or the command confirmation the Hub expects, then wait for the operation to read `applied` and assert GET /config has reasoningEffort 'low' and configVersion 2, and that the next provider request carries `low`.",
  "evidence": "slice-02 hunks @@ 277,299 (bridge.network.test.ts, '-' lines asserting `reasoningEffort).toBe('low')`) and @@ 100,108 (bridge.queue.network.test.ts, '-' line asserting 'low'). `keryx ctx rg -n --all \"commandName: ?['\\\"]reasoning['\\\"]|invoke\\([a-zA-Z0-9_]+, ?['\\\"]reasoning['\\\"]\" src --glob '*.test.ts'`: 3 hits, in terminal-adapter.test.ts (request shape only) and host.test.ts:429 (host only), none in a network suite. `keryx ctx rg -n --all \"reasoningEffort:'(low|medium|high|xhigh|minimal|max)'\" src/lib/hub-machine src/hub apps/hub-web/tests --glob '*.test.ts'`: 0 hits, so no network test sends a level other than none any more. Read only, not executed.",
  "confidence": "medium",
  "file": "src/lib/hub-machine/bridge.network.test.ts",
  "line": 292,
  "quote": "expect(config.routing.enabled).toBe(true);expect(config.reasoningEffort).toBe('none');",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w2:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The brief told lane D to turn the bridge level assertions into routing assertions (dispatches/T17.md:145-147). The finding does not dispute that change. It names the missing network-level pin for the replacement `reasoning` path, which is the gap root 7 (review-regression-w2:RR-201) falls into."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-005",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "Half of the reachable set is dead. meteredLevelChanges runs only when switchesModelOrRouting is false (host.ts:694, `switchesModelOrRouting || meteredLevelChanges()`), that is, when the baseline is the same and the routing digest is equal. The 'after' half, config.baselineCandidateId and config.routing.candidateIds, therefore always equals the 'before' half. The comment's 'before or after the change' describes a case that never reaches the gate. The same holds for the third argument `reasoningChosen` on the before call. It equals the default the runtime reads through bindReasoningChoice (host.ts:237).",
  "impact": "No wrong behaviour. A mutation run that drops either half, or that drops that argument, will report a survivor that is not a gap (M4-HOST-16, M4-HOST-20). The main session should classify those as equivalent, not as unpinned.",
  "suggested_fix": "Optional: build the set from record.config only, and reword the comment to say the gate runs only when the model and routing stay the same, which a card already covers. Or keep it as a guard for a future reordering and say so.",
  "evidence": "host.ts:682 (switchesModelOrRouting), :685-690 (the gate), :694 (short-circuit), :237 (bindReasoningChoice), native-runtime.ts:330 (`chosen: boolean = reasoningChosen()`). Read, not executed.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 687,
  "quote": "const reachable = new Set([record.config.baselineCandidateId, ...record.config.routing.candidateIds, config.baselineCandidateId, ...config.routing.candidateIds]);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-testing-practices-w2:F-005",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-101",
  "reviewer": "review-ui-ux",
  "severity": "major",
  "problem": "[State: error/recovery · UXG FND-13 · Nielsen #9] The two-step save (a touched level together with a model or routing change) puts the chain in phase 'waiting'. Only two transitions leave it: `ready` (config receipt `applied` and the record caught up) or `configFailed` (`action.isError || configStatus === 'rejected'`). Every save that reaches this chain changes baseline or routing, so the host always answers `confirmation-required` with a card that has a deadline (host.ts:694-695, :712 `expiresAt: new Date(now() + decisionTtlMs)`). If the card expires unanswered, nothing moves the receipt. Confirmation disables both buttons once `expired`. The Hub refuses a late answer with 409 approval-expired and leaves `pending.receipt` as it was (config.ts:30). The host emits nothing on expiry (no `pendingConfigurations` cleanup on a timer; host.ts:921, :938, :1074, :1089, :1401, :1438 are the only deletes). The receipt the panel follows therefore stays `confirmation-required`. The chain stays 'waiting', and `saving` stays true. That disables 'Request configuration change' (settings.tsx:136) and 'Show level in force' (settings.tsx:128) for every field of the panel. The notice 'Sent once the configuration change applies.' stays on screen. The same dead end is reached when the operation GET fails, because `observed.error` is not part of `configFailed`.",
  "impact": "Trigger: the operator picks a reasoning level, switches the baseline model or touches routing, and presses Save. The card appears and the operator does not answer it before its deadline (for example they look elsewhere, or answer after it expired). Outcome: the panel shows an expired card with disabled buttons, the 'Sent once the configuration change applies.' notice, and a disabled Save. No control on the panel leaves this state. 'Use current versions' appears only when the record moves, and it does not reset the chain. The operator cannot change any setting from this panel until the page is reloaded. On origin/main and at 921876592 the same expired card left Save enabled, so the operator could simply save again.",
  "suggested_fix": "Give the waiting phase an exit that matches every terminal or dead state of the config receipt. Treat an expired confirmation (`receipt.confirmation` with `Date.parse(expiresAt) <= Date.now()`) and `observed.error` as `configFailed`, which moves the chain to 'skipped' and shows the existing 'Not sent: the configuration change did not apply.' copy. Alternatively, drop `chain?.phase === 'waiting'` from `saving` and offer a 'Cancel the level step' action next to the waiting notice. Add a case to remote-settings-reasoning.case.tsx where the PUT answers `confirmation-required` with an `expiresAt` in the past (or one that passes during the test). Assert that the level step shows 'skipped' and that Save is enabled again.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:72 (`saving`), :88 (`configFailed = action.isError || configStatus === 'rejected'`), :90 (`ready` needs `configStatus === 'applied'`), :92-98 (the only effect that moves the chain out of 'waiting'), :128 and :136 (both buttons disabled on `saving`), :139 (the config Confirmation card), :17 (Confirmation `allowed` requires `!expired`). ConfigReceipt status enum: types.ts:35 `\"queued\" | \"applied\" | \"rejected\" | \"confirmation-required\"`. host.ts:694-695 (a baseline or routing change is always `confirmation-required` until confirmed), :712 (the card's `expiresAt`), :1073-1085 (only an explicit deny turns the original receipt `rejected`). src/hub/remote-v2/config.ts:30 (`if (Date.parse(pending.card.expiresAt) <= Date.now()) fail(409, \"approval-expired\", ...)` runs before the receipt changes at :35). remote-hooks.ts:160-175 (useAppliedReceipt follows the operation only on invalidation, with no polling). The case file covers `rejected`, a queued-then-applied config and a level card, but no unanswered or expired config card while a level waits.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 72,
  "quote": "  const saving = action.isPending || level.isPending || chain?.phase === 'waiting';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:72 (saving includes chain 'waiting')",
    "apps/hub-web/src/features/remote/settings.tsx:88 (configFailed: isError or 'rejected' only; no expired card, no observed.error)",
    "apps/hub-web/src/features/remote/settings.tsx:94 (the only non-applied exit from 'waiting')",
    "apps/hub-web/src/features/remote/settings.tsx:128 ('Show level in force' disabled on saving)",
    "apps/hub-web/src/features/remote/settings.tsx:136 (Save disabled on saving)",
    "apps/hub-web/src/features/remote/settings.tsx:82 (chain set to 'waiting' only when a level and a config change are both sent; level-only saves start in 'sent' and are not affected)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:165-168 (header model switch: no chain and no Save gate; checked, not affected)"
   ],
   "enumeration_method": "Every `setChain(` call in settings.tsx (4: :81, :82, :94, :96) and every term of `saving` and of the Save/Read `disabled` expressions, read against the four ConfigReceipt statuses in src/remote-control/generated/types.ts:35 and the host paths that produce or change them (host.ts applyConfig :663-729 and the confirmation handler :1066-1095). Only `applied` (via ready) and `rejected`/isError leave 'waiting'. The other dialog writer, the header switch, holds no chain."
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-ui-ux-w1:UX-101",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same root and run as review-highload-w1:F-001 (R1a, R1b pass): 'Sent once the configuration change applies.' stays up, and Save and 'Show level in force' stay disabled. Not run: the sub-claim that an operation GET error (observed.error) leads to the same dead end.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-highload-w1:F-001 (root 1). It adds the observed.error exit, which the verifier did not run. Nielsen #9 and the base behaviour (Save gated only on action.isPending) both support it."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-102",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[UXG FND-01 · Nielsen #1] The selector hides a pick it does not list, but the pick is still sent. `sendsLevel` tests only `pick !== null` (settings.tsx:62), while the select shows the pick only when `offered.includes(pick)` and otherwise shows 'Keep current'. `offered` comes from the draft baseline's levels and is filtered by the whole target set (baseline, routing candidates, fallback) only when the stored level is unpublished (:69). There are two ways to get here. (a) The operator picks `low` on model A and then switches the baseline to B, which does not publish `low`. The select now reads 'Keep current', but the hint says 'Sent as a separate reasoning command; the session keeps it as its choice.' and Save stays enabled. (b) The operator picks a level the baseline publishes but a routing candidate or the fallback does not. In both cases the save applies the config change and then sends `reasoning <level>`. The host's `routing.validate` rejects that level whenever any selected candidate lacks it (session/routing.ts:13, host.ts:692 via :1211).",
  "impact": "Trigger (a): pick a level, then change the baseline to a model that lacks it, then save and confirm the card. Outcome: the model switch applies and the reasoning step is refused. The panel then reads 'The configuration change applied, the level change did not. Use current versions, pick the level again and request it.', a level the new model does not even offer. What the operator saw before saving ('Keep current') never matched what was sent. Trigger (b) gives the same half-applied result for a pick the selector did list. Before this branch the Hub refused that whole PUT up front (config.ts:22), so nothing applied. The owner accepted that a save is two operations. The panel, though, sends a second operation it can already tell will fail.",
  "suggested_fix": "Compute `offered` from `offeredByAll` over the draft target set at all times, not only when the stored level is unpublished. Treat a pick outside `offered` as untouched: set `sendsLevel` only when `pick !== null && offered.includes(pick)`, or clear `draft.reasoningEffort` when the baseline or routing change drops it from `offered`. Show a hint such as 'Your pick {level} is not offered by the selected models' when that happens. Add a case: pick `low` on `local`, switch the baseline to `other`, and assert the select, the hint and that no `reasoning` invoke follows the PUT.",
  "evidence": "Read at 343ccb591, not executed. settings.tsx:62 (`sendsLevel`), :66-69 (`targets`, `offeredByAll`, `storedUnpublished`, `offered`), :119 (select value), :38 (hint 'reasoningPicked' chosen from `picked={sendsLevel}`), :81-82 (save sends the level command whenever `sendsLevel`). Host: host.ts:1206-1213 (the `reasoning` invoke becomes applyConfig with the record's routing), :692 (`!routing.validate(config)` -> rejected candidate-unavailable), session/routing.ts:13 (each candidate must publish `config.reasoningEffort`). Fixture: remote-settings-reasoning.case.tsx:31-32 (`local` offers none/low/high, `other` none/medium/high), so trigger (a) is reachable with the test's own data. No case picks before switching.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 119,
  "quote": "      <Select value={pick !== null && offered.includes(pick) ? pick : ''} disabled={reasoningEntry === undefined} onChange={event => {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-ui-ux-w1:UX-102",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Duplicate of review-architecture-w1:F-001 and review-logic-w1:F-002 (root 3, both shapes). Nielsen #1 supports it: the selector shows 'Keep current' while the level is sent."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-103",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[WCAG 4.1.3 Status Messages · UXG FND-13] Pressing 'Show level in force' reports progress ('Reading the level in force…') and the result ('Level in force: high.', or 'The level read earlier belongs to an older configuration.') only by changing the field hint. Field renders the hint as a plain `<p>` that is referenced by aria-describedby and has no live region (components/ui.tsx:80-84). A screen-reader user who presses the button hears nothing. The button also becomes disabled while reading and is relabelled 'Read again'. Only the failure path is announced, because its Notice has role=alert (ui.tsx:120).",
  "impact": "Trigger: a keyboard or screen-reader operator presses 'Show level in force'. Outcome: no announcement of progress or of the level read. To learn the result, the operator must move focus back to the Reasoning select and have its description read. This is the panel's one way to learn the level in force before choosing.",
  "suggested_fix": "Announce the read state where it changes. Render the LevelHint text a second time in a visually hidden `role=\"status\"` region next to the Read button, or put `aria-live=\"polite\"` on the hint `<p>` for this field only (a Field prop). Keep the error Notice as it is.",
  "evidence": "Read at 343ccb591. components/ui.tsx:80-84 (`<p id={hintId} className=\"text-xs leading-relaxed text-slate-500\">{hint}</p>`, no role or aria-live), :119-120 (Notice role alert/status). settings.tsx:118 (the level state goes into the hint), :127 (only the failure gets a Notice), :128 (the Read button). The case file asserts the hint text visually and via toHaveAccessibleDescription. No case checks an announcement. Not run in a browser or with a screen reader.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 118,
  "quote": "    <Field label={t('reasoning')} hint={<LevelHint level={inForce.level} picked={sendsLevel} switching={switching} command={catalogue.data === undefined || reasoningEntry !== undefined} mustPick={mustPick} />}>",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-ui-ux-w1:UX-103",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "WCAG 2.2 SC 4.1.3 (Status Messages) supports the finding. The read result goes only to a plain hint paragraph with no live region (components/ui.tsx:80-84), and no prior choice opposes the change."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-104",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "UNVERIFIED reachability. In the forced-level state on a session whose catalogue has no available `reasoning` command, the copy contradicts the control. The error Notice says 'Pick a level they offer to save.' The hint, by precedence, says 'This session takes no reasoning level change from the Hub.' The select is disabled (`disabled={reasoningEntry === undefined}`), so no pick is possible. `mustPick` keeps Save disabled. A forced change only needs the pick inside the ConfigChange (`carried`), but `sendsLevel && reasoningEntry === undefined` blocks that save too.",
  "impact": "If such a session exists, the operator cannot switch to a model that lacks the stored level from this panel and is told to do something the disabled select does not allow. Not checked: whether a Hub native session can publish `reasoning.show` without an available `reasoning`.",
  "suggested_fix": "When `reasoningEntry === undefined`, keep the select enabled for the forced case only. Send the pick in the ConfigChange without the follow-up command (the host stores it without making it a choice). Or explain in one message that the model cannot be switched here.",
  "evidence": "settings.tsx:36-37 (LevelHint precedence: `!command` before `mustPick`), :119 (select disabled), :80 and :136 (save blocked on `sendsLevel && reasoningEntry === undefined`), :135 (this Notice). Read only.",
  "confidence": "low",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 135,
  "quote": "    {mustPick && <Notice tone=\"error\">{t('storedLevelUnpublished', { level: stored })}</Notice>}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-ui-ux-w1:UX-104",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-105",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "In the forced-level state (`mustPick`), the selected option still reads 'Keep current' ('Не менять'), while the hint and the error Notice say that the current level cannot be kept. The option label describes a choice that the state rules out.",
  "impact": "Small copy contradiction. The operator reads 'Keep current' in the control and 'Pick a level the selected models offer' beneath it. The Notice resolves it, so this is not a blocker to the task.",
  "suggested_fix": "While `mustPick`, label the empty option 'Choose a level' ('Выберите уровень') and keep 'Keep current' for the normal state.",
  "evidence": "settings.tsx:123 (the option), :71 (`mustPick`), :37 and :135 (hint and Notice in that state). remote-settings-reasoning.case.tsx:246-262 asserts the options `['', 'none', 'high']` with the empty one selected while Save is disabled.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 123,
  "quote": "        <option value=\"\">{t('reasoningKeep')}</option>",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r04#review-ui-ux-w1:UX-105",
  "source": "internal"
 }
]
```

## Token spend

token spend: unknown (20 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
