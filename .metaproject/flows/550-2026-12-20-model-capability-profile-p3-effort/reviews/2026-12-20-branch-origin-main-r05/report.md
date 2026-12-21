**Changes requested — 0 Blocker, 10 Major, 22 Minor, 13 Info, 0 questions.**

Round 5 (delta 343ccb591..1a8ec58a9) checks the round-4 fixes T20 (8cb9a2bce, Hub panel) and T21 (1a8ec58a9, host, Hub and native).

The round-4 roots are closed by every lens that checked them. That covers the save chain hang, the dropped pick, the offered levels, the fixed waits, the stale forced level, the dropped level-only change and the RR-201 stall.

The 10 majors reduce to two new roots and one test-practice finding:
- **Root A:** the new save chain ends on a signal that does not prove the config change is dead, and the operator's pick is never sent. Two triggers end it: a transient 409/413 card refusal, and the expiry timer firing after an accepted allow-once.
- **Root B:** the Hub half of the RR-201 fix skips a misfiled queue item. A machine on an older release can therefore wedge its session for good.
- **Test practice:** the card-expiry case runs on the real clock.

Both roots are confirmed by execution.

## Scope and evidence
- **Delta:** 343ccb591..1a8ec58a9, 27 files in 2 slices.
  - slice-01: 147 KB, 15 files.
  - slice-02: 72 KB, 11 files.
  - Generated files omitted: src/hub/web-assets.generated.ts, src/session/native-coverage.generated.ts, output/hub-remote-sessions/native-command-coverage.json.
- **Reviewers** (keryx review required): architecture, degradation, frontend, highload, layout, logic, performance, regression, security-code, testing-practices and ui-ux.
  - All ran on claude-opus-5-5: 20 dispatches in 2 waves, coverage done.
  - The drivers for review-frontend and review-regression were written by hand, because `keryx review slice` wrote none for them.
- **Tests at head:**
  - tests-to-run (verify-tests-to-run-1.txt): 377 pass, 0 fail.
  - The 10 changed bun test files (verify-tests-changed-1.txt): 247 pass, 0 fail.
  - Hub-web (verify-tests-hub-web-1.txt): 767 pass.
- **AC9 evidence, all exit 0:** verify-ac9-check-static-1.txt, verify-ac9-native-coverage-1.txt, verify-ac9-hub-web-fresh-1.txt.
- **Mutation:** research-evidence/mutation-1..15 and 17..19 (mutation-16 is the verifier's root-B probe). The reports are raw/mutation-r5-slice01.txt and raw/mutation-r5-slice02.txt.
  - slice-01: 61 mutants, 36 killed, 25 survived. 6 survivors are equivalent; 19 are real gaps, mapped to review-testing-practices-w1:F-002/F-003/F-004/F-005/F-007.
  - slice-02: 26 mutants, 20 killed, 6 survived.
    - M5-HOST-2 is a real gap, review-testing-practices-w2:F-001.
    - M5-HUB-5 is a minor real gap.
    - M5-HOST-3, HOST-6, HUB-3 and HUB-4 are equivalent or near-equivalent.
  - The round-4 survivors M4-HUB-14 and M4-HUB-15 are now killed.
- **Verified:** 10 findings confirmed by execution, none refuted (research-evidence/verifications.json).
  - raw/review-verifier-r5.txt reproduces root A on a panel case whose mock Hub matches the real one, and checks the real Hub's refusals. It also reproduces root D.
  - raw/review-verifier-r5b.txt reproduces root B with a real Hub, bridge and host. The older machine is simulated as head minus the host.ts:1165 refusal.
- **Not verified: 7** (no verdict of their own): review-degradation-w1:F-001 and review-frontend-w2:FE5-001 are duplicates of root A2, which was confirmed through review-logic-w1:F-001 and review-ui-ux-w1:UX-204; review-architecture-w2:F-001, review-degradation-w2:F-002, review-logic-w2:F-001 and review-regression-w2:RR-301 are duplicates of root B, which was confirmed through review-highload-w2:F-001; review-testing-practices-w1:F-001 (real clock in the card-expiry case) was checked by reading the case file only. Also not run:
  - Root B's restart leg (a suspended item refused by remove-queue) was not run.
  - The real Hub's 413 on confirm was checked by reading the code; only the panel's handling of a 413 was run.
- **Premise (Wave D):** 32 findings judged, all upheld, none held for the owner. A Hub at head with a machine on main is a supported pairing: one protocol version, no minimum machine release. Source: research-evidence/premises.json.
- **Blast radius:** the cap cut 82 in-scope files, which were not reviewed. The completion gate needs the operator's coverage waiver.

## Duplicate groups (one fix each)
- **Root A1, a transient card refusal ends the chain:** review-highload-w1:F-001 (root), review-frontend-w1:F-501, review-logic-w1:F-002. Test side: review-testing-practices-w1:F-004.
- **Root A2, the expiry timer fires after an accepted allow-once:** review-degradation-w1:F-001, review-frontend-w2:FE5-001, review-logic-w1:F-001, review-ui-ux-w1:UX-204, review-architecture-w1:F-004, review-layout-w1:LY-501.
- **Root B, the mixed-version queue wedge:** review-highload-w2:F-001 (root), review-architecture-w2:F-001, review-logic-w2:F-001, review-regression-w2:RR-301, review-degradation-w2:F-002. Test side: review-degradation-w2:F-001.
- **Root C, a suspension that leaves the config version unchanged:** review-architecture-w1:F-002, review-highload-w1:F-003. Test side: review-testing-practices-w1:F-006.
- **Root D, the wrong cause for a non-level validate failure:** review-logic-w1:F-003, review-frontend-w2:FE5-002, review-ui-ux-w1:UX-201, review-layout-w1:LY-502. Test side: review-testing-practices-w1:F-003.
- **Rule copies:** level admission (review-architecture-w1:F-001), the busy-policy rule (review-architecture-w2:F-002) and lease liveness (review-architecture-w1:F-003).

## Owner decisions for the fix round (2026-12-21)
- **Scope:** «Major + minor».
- **Root B:** «Отклонять + показывать». The Hub refuses a disallowed queue-at-idle invoke at its route, through the same shared rule as the host. An item an older machine already queued is shown in the Hub queue and can be removed.
- **UX-104:** «Чинить в раунде 6». In the forced case the selector stays active on a session without a `reasoning` command.
- **Fix lanes:** T22 (Hub panel, level admission) and T23 (host, Hub queue, busy-policy rule).

## Review parity

- **Gaps without a launch after the plan was authorized: 1, longest 17 min (waits for operator cards are possible).**

## Major (10)
- `review-architecture-w2:F-001` src/hub/remote-v2/events.ts:152 — The RR-201 fix on the Hub side breaks the Hub's queue projection contract. The Hub's queue rows are the only source the Hub uses to deliver queued work to the machine: drainSessionQueue takes the FIFO
- `review-degradation-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:160 — This is a save chain whose configuration change returns a confirmation card, with a picked level waiting behind it. The new timer ends that chain as 'config-expired' at the card's expiresAt, measured 
- `review-degradation-w2:F-002` src/hub/remote-v2/events.ts:155 — The RR-201 Hub change lets session events of an older machine keep flowing, but it leaves the session's queue wedged. Trigger: a machine on origin/main (or on any build before 1a8ec58a9) and a Hub at 
- `review-frontend-w1:F-501` apps/hub-web/src/features/remote/settings.tsx:69 — The fix for the hanging save chain ends the chain with 'confirm-refused' whenever the Hub refuses the answer to the configuration card with any 4xx except payload-conflict (settings.tsx:69, wired at :
- `review-frontend-w2:FE5-001` apps/hub-web/src/features/remote/settings.tsx:160 — The expiry effect ends a waiting chain at the card's expiresAt by the browser clock without reading the Hub. Answering the card does not move the original operation on the Hub: configConfirm (src/hub/
- `review-highload-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:69 — Pattern: Part A / Part 0, a terminal decision taken on a signal that does not prove the operation is dead (TOCTOU on an optimistic version check). The save chain now ends on any 4xx from the configura
- `review-highload-w2:F-001` src/hub/remote-v2/events.ts:154 — Pattern: Part E, a poison item with no dead-letter path, combined with Part 0, two sides of a queue diverging. The RR-201 fix closes the producer only on machines at head: host.ts:1165 refuses `queue-
- `review-logic-w2:F-001` src/hub/remote-v2/events.ts:154 — The RR-201 fix has two halves. The host half (host.ts:1165) protects only machines at this head. The Hub half (events.ts:149-156) is written for 'a machine before that fix', and for that machine it on
- `review-regression-w2:RR-301` src/hub/remote-v2/events.ts:154 — The RR-201 change to the queue-changed branch of src/hub/remote-v2/events.ts (lines 149-156) has a gap. When an item's stored request is not of the item's own kind, the Hub now writes no remote_queue 
- `review-testing-practices-w1:F-001` apps/hub-web/tests/remote-settings-reasoning.case.tsx:232 — tdd-workflow Rule 5 ('A unit test uses no real network and no wall-clock time; fake both'). The new case 'a configuration card that expires unanswered ends the wait…' gives the config card an expiresA

## Minor (22)
- `review-architecture-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:49 — One rule, more than one implementation (round obligation 7; class of review-architecture-w1:F-002 and w2:F-001). 'The host admits level L for this configuration' is routing.validate (src/session/routi
- `review-architecture-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:166 — The panel decides that a queued configuration change 'will not apply' by inferring one of the host's queue-suspension rules: an item pinned to an older config version is suspended (host.ts:734). The h
- `review-architecture-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:140 — Controller-lease liveness is owned by the controller hook: `leaseLive = operator && !failed && lease?.state === 'held' && Date.parse(lease.expiresAt) > now` (shared.tsx:25), exposed as `control.active
- `review-architecture-w2:F-002` src/session/host.ts:1165 — Round obligation 7, one rule and one implementation. The rule is: an invoke may wait for the idle boundary only when its catalogue entry's busyPolicy is queue-at-idle. It is now implemented in five pl
- `review-degradation-w2:F-001` src/hub/remote-v2/queue-replacement.network.test.ts:35 — The new test 'a config queue item that an older machine built from a reasoning command invoke is skipped, and the session keeps taking events' plays the machine by hand. After the Hub skips projecting
- `review-frontend-w2:FE5-002` apps/hub-web/src/features/remote/settings.tsx:183 — acceptsLevel ANDs non-level validate terms (policy and capability digests, profile in profileIds, fallback among the selected candidates, baseline and candidates available) with the level term. When a
- `review-highload-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:108 — Pattern: Part 0 / Part G, a second operation competing for the session's single Hub pending slot. The read half of round-4 F-002 is fixed: Save now waits while the panel's own reasoning.show read is i
- `review-highload-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:166 — Pattern: Part 0, a wait whose end depends on one producer of a state among several. A suspended queued config operation is recognised only when the config version moves (:166-174). The host also suspe
- `review-logic-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:154 — The card expiry timer (settings.tsx:154-162) is cleared only when the config operation's receipt stops being `confirmation-required`. On the real Hub that does not happen when the operator answers the
- `review-logic-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:69 — refusesCard classifies every 4xx except payload-conflict as 'the card can no longer be answered', and the panel ends the chain with 'confirm-refused' (settings.tsx:218-219). configConfirm first checks
- `review-logic-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:103 — acceptsLevel mirrors the whole of routing.validate. That is right for the offered set, but it also fails every level when the draft breaks validate for a reason that has nothing to do with levels: the
- `review-performance-w2:F-001` apps/hub-web/src/features/remote/settings.tsx:70 — The round-4 fix settles the reasoning-level follow on applied, rejected and recovery-required. It still follows a `reasoning` outcome that sits at confirmation-required after its card can no longer be
- `review-testing-practices-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:150 — This gate is unpinned: no fixture builds the input that separates it from the condition beside it. The follow-up now marks the chain 'skipped' with end 'not-sent' when sendLevel returns false (setting
- `review-testing-practices-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:53 — acceptsLevel was added in answer to root 3 (architecture-w1:F-001) and is documented as 'the same test as routing.validate'. Five of its terms are unpinned: no fixture builds the input that separates 
- `review-testing-practices-w1:F-004` apps/hub-web/src/features/remote/settings.tsx:69 — The predicate that turns a refused card answer into the 'confirm-refused' end (added for root 1) is driven by one input only: 409 approval-expired (case file :249). Two terms are unpinned: the payload
- `review-testing-practices-w1:F-005` apps/hub-web/src/features/remote/settings.tsx:140 — The lease-lost rule, and the control.active term this round added to `ready` (settings.tsx:141), are pinned only by the case 'control lost by the time the change applies', which swaps the controllerLe
- `review-testing-practices-w1:F-006` apps/hub-web/tests/remote-settings-reasoning.case.tsx:262 — A fixture whose shape contradicts the scenario it names. The case 'another configuration change applying first ends the wait…' says 'Queued at idle on a busy session: the operation stays queued, and t
- `review-testing-practices-w1:F-007` apps/hub-web/src/features/remote/settings.tsx:159 — Three more chain-end conditions added for root 1 have no fixture that decides them. (a) The MAX_TIMER_MS guard (settings.tsx:159): no config card has an expiresAt more than about 24.8 days ahead. The 
- `review-testing-practices-w2:F-001` src/session/host.ts:678 — A gate added this round in answer to round 4 (root 5, «Только свежий ConfigChange») is unpinned on one side. `replayed` must separate a reauthorized replacement (replacesOperationId set at host.ts:112
- `review-ui-ux-w1:UX-201` apps/hub-web/src/features/remote/settings.tsx:183 — [State: error · UXG FND-13 · Nielsen #9] acceptsLevel copies routing.validate exactly, and that test checks more than the level: every candidate must be available with reason 'none', the fallback must
- `review-ui-ux-w1:UX-202` apps/hub-web/src/i18n/remote.en.ts:104 — [State: error · UXG FND-13 · Nielsen #9] A pick that is not accepted in the forced state shows two error alerts, and their remedies conflict. Trigger: the session is on `other` at `medium`. The operat
- `review-ui-ux-w1:UX-203` apps/hub-web/src/i18n/remote.en.ts:104 — [State: error · UXG FND-13 · Nielsen #9] Every refused level step now names a running turn as the cause. `levelFailed` (any level.isError, `rejected` or `recovery-required`) selects 'levelRefused' for

## Info (13)
- `review-architecture-w1:F-004` apps/hub-web/tests/remote-settings-reasoning.case.tsx:125 — Counterpart mismatch in the producer-shaped fixture (review-testing-practices-w1:F-002 fix). On allow-once the fixture moves the followed operation (GET /operations/config-op) to `queued`. The Hub doe
- `review-architecture-w1:F-005` apps/hub-web/src/features/remote/settings.tsx:115 — The rule 'an invoke carries its catalogue entry's own busy policy' is now written twice in the same file: sendLevel (:115) and the Commands panel's invoke (:244, `busyPolicy:entry.busyPolicy==='queue-
- `review-frontend-w1:F-502` apps/hub-web/src/features/remote/settings.tsx:205 — When the pick is no longer accepted and the stored level is not accepted either (pickUnavailable and mustPick together), the panel shows two error notices that disagree. reasoningPickUnavailable says 
- `review-highload-w1:F-004` apps/hub-web/src/features/remote/reasoning-in-force.ts:47 — A queued read whose operation GET failed no longer counts as reading, so Save is re-enabled (settings.tsx:107-109). The read's invoke can still hold the Hub's pending slot. The follow failing says not
- `review-layout-w1:LY-501` apps/hub-web/src/features/remote/settings.tsx:160 — Outside the layout lens (owner: review-logic); recorded under round obligation 4. The card-expiry timer ends the waiting chain as 'config-expired' at the card's expiresAt, judged only from the receipt
- `review-layout-w1:LY-502` apps/hub-web/src/features/remote/settings.tsx:183 — Outside the layout lens (owner: review-ui-ux or review-logic); recorded under round obligation 4. acceptsLevel copies routing.validate, including its digest and profile clauses: `target.policyDigest =
- `review-performance-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:75 — Class siblings of review-performance-w1:F-001, left as they were. The configuration-change follow in Settings, `useAppliedReceipt(record, action.data)`, and the Commands panel follow, `useAppliedRecei
- `review-testing-practices-w1:F-008` null — The round's verify run ran neither the test files this delta changed nor the suite that pins the ACP change. The tests-to-run list run at head (research-evidence/verify-tests-to-run-1.txt, 57 files, e
- `review-testing-practices-w2:F-002` src/session/host.ts:679 — The `commandName === undefined` term of `direct` decides nothing any producer at head can reach. A lowered `model`, `connect.select`, `route.set` or `routing.configure` command carries the stored leve
- `review-ui-ux-w1:UX-204` apps/hub-web/src/features/remote/settings.tsx:160 — [State: status accuracy · Nielsen #1] The card-expiry timer ends the chain as 'config-expired' when the card's deadline passes and the followed receipt still reads `confirmation-required`. An Allow on
- `review-ui-ux-w1:UX-205` apps/hub-web/src/i18n/remote.en.ts:104 — [State: error · UXG FND-13] Two of the new chain-end messages give no next step. 'levelSkippedFollowFailed' ('the state of the configuration change could not be read') ends the chain on a failed GET a
- `review-ui-ux-w1:UX-206` apps/hub-web/src/features/remote/settings.tsx:195 — [WCAG 4.1.3 · polish] The UX-103 fix makes the whole Reasoning hint a polite live region, but that hint changes on many things besides the read: each pick, each baseline switch, the forced state. The 
- `review-ui-ux-w1:UX-207` apps/hub-web/src/features/remote/settings.tsx:109 — [State: disabled without reason · UXG FND-13] FE4-003 now disables Save while the panel's own read is in flight. 'reading' ends only when the machine answers or the follow fails (reasoning-in-force.ts

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One rule, more than one implementation (round obligation 7; class of review-architecture-w1:F-002 and w2:F-001). 'The host admits level L for this configuration' is routing.validate (src/session/routing.ts:16-21). This round removed the host's own copy (host.ts:686 now calls validate). It added a new hand copy in the hub-web view module, `acceptsLevel`, whose doc comment says it is 'the same test as routing.validate'. The Hub's `candidates()` (src/hub/remote-v2/config.ts:20-23) is a third, looser copy: it checks no digests and does not check that the fallback is a routing candidate. hub-web already imports pure runtime predicates from src/ (settings.tsx:3 imports `isOwnedControlCommand` from src/remote-control/owned-controls.ts, and quick-contract.ts imports src/hub/work/clarify), so the rule can have one home. routing.ts itself cannot be imported by the browser bundle because it imports node:crypto.",
  "impact": "No wrong outcome today: the panel copy matches validate term for term. The cost falls on the next edit to admission, for example a per-candidate level policy or a new availability reason. That edit must be repeated in settings.tsx and config.ts. Otherwise the panel offers a level that the host refuses after the configuration change has applied, which is the half-applied save that review-architecture-w1:F-001 was about.",
  "suggested_fix": "Move the predicate to a pure module under src/remote-control (for example `admitsConfigLevel(availability, config): boolean`, with the body of routing.ts:17-21). Have routing.validate, the Hub's candidates() (keeping its distinct HTTP error, but deciding with the shared predicate or a documented subset), and the panel's acceptsLevel all import it. Pin it once with a table test.",
  "evidence": "Read at 1a8ec58a9: settings.tsx:42-58 (LevelTarget and acceptsLevel, comment 'the same test as routing.validate'), :93-95 (used for offered), :103 (forced decision). routing.ts:12-21. config.ts:20-23. host.ts:683-687. settings.tsx:3 (runtime import from src/remote-control). Enumeration: `keryx ctx rg -n --all reasoningEfforts apps/hub-web/src src/hub/remote-v2 src/session --glob '!*.test.*' --glob '!*generated*'` gave 16 hits in 10 files. The admission deciders are routing.ts:13, config.ts:22 and settings.tsx:52. The turn-time filters are native-routing.ts:84, native-classifier.ts:91/275 and native-runtime.ts:334, which consume the admitted level. The header filter is session-workspace.tsx:170. The rest are fixtures.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 49,
  "quote": "export function acceptsLevel(availability: Control['RoutingAvailability'] | undefined, target: LevelTarget, effort: Effort): boolean {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 49
  },
  "dedupe_key": "level-admission-rule-copies",
  "class_scope": {
   "sites": [
    "src/session/routing.ts:16-21 (validate: the authority)",
    "apps/hub-web/src/features/remote/settings.tsx:49-58 (acceptsLevel: new hand copy, exact)",
    "src/hub/remote-v2/config.ts:20-23 (candidates(): looser copy, no digests, no fallback membership)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (header filter: baseline against the stored level; out of diff)",
    "src/session/host.ts:686 (now calls validate: closed)"
   ],
   "enumeration_method": "keryx ctx rg -n --all reasoningEfforts over apps/hub-web/src, src/hub/remote-v2 and src/session (non-test, non-generated): 16 hits in 10 files. Each hit was read and classed as admission decider, turn-time consumer or fixture."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E1 (level admission rule copies). acceptsLevel (settings.tsx:49-58) is a hand copy of routing.validate (routing.ts:16-21), introduced by this branch, so its own comment is no prior intent. routing.ts cannot be imported by the browser (node:crypto), but a pure module under src/remote-control can, as owned-controls already is. The Hub's candidates() (config.ts:19-22) is pre-existing (journal, lane E note) and looser. Minor, no wrong outcome today."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "The panel decides that a queued configuration change 'will not apply' by inferring one of the host's queue-suspension rules: an item pinned to an older config version is suspended (host.ts:734). The host suspends a queued item at four other sites that move no config version: restore after a serve restart (host.ts:186), close (:975), a controller generation change (:1451), and an admission authority failure (:640). In each case the Hub keeps the operation record at its last receipt, `queued`, because only a config-receipt event updates it (events.ts:90, :196). The fact the panel needs is already projected by the Hub: queue-changed writes the item's state to remote_queue (events.ts:115-131), and the Hub already translates queue state onto the operation for messages (events.ts:118-127). The SaveChain doc comment claims more than this: 'Every way the change can stop short of applying ends the wait with a named outcome (`ChainEnd`), so Save is never held by a change that will not apply.' (round obligation 2).",
  "impact": "Trigger: a model switch with a picked level and 'Apply at idle', saved while a turn runs (the host queues it, host.ts:708), followed by a serve restart before idle (host.ts:186 suspends it, and the session goes to recovery-required). Outcome: the panel keeps showing 'Sent once the configuration change applies.' for a change that will not apply unless reauthorized, and Save and 'Show level in force' stay disabled. It is recoverable: the queued PUT already moved record.version, so the stale notice's 'Use current versions' clears the chain. That is why this is minor, not the root-1 hang. Not executed; the restart path's effect on the panel's lease was not traced.",
  "suggested_fix": "End the wait from the state the Hub already projects, not from a proxy. Follow the session's queue item whose operationId is the config operation's, and end the chain ('superseded') when it is `suspended`, `removed` or `rejected`. Or have the Hub map a config item's queue state onto its operation the way it does for messages (events.ts:118-127), which every client then reads. Keep the version-moved check only as the fast path. Reword the SaveChain comment to the outcomes actually detected.",
  "evidence": "Read at 1a8ec58a9: settings.tsx:163-174 (moved, refetch, 'superseded'), the SaveChain doc comment (slice-01 '+' lines). host.ts:186, :640, :734, :975, :1451 (`keryx ctx rg -n --all 'state = \"suspended\"|\"suspended\"' src/session/host.ts`: 10 hits, 5 suspension sites). host.ts:708 (queued: record.version++). events.ts:90 and :196 (the operation record changes only on a receipt), :115-131 (queue projection), read-model.ts:48 (GET operation returns operation.response). Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 166,
  "quote": "  const moved = waiting !== null && record.config.configVersion > waiting.configVersion;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 166
  },
  "dedupe_key": "save-chain-infers-one-of-five-suspension-rules",
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root C (the chain sees a suspended queued change only when the config version moves). The host suspends queued items without a config move at host.ts:186, :640, :975 and :1451; only :734 moves the version. The SaveChain comment (settings.tsx:31-33) claims every way is covered. Minor and recoverable through 'Use current versions', as the finding says."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-003",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Controller-lease liveness is owned by the controller hook: `leaseLive = operator && !failed && lease?.state === 'held' && Date.parse(lease.expiresAt) > now` (shared.tsx:25), exposed as `control.active` / `control.failed`. The new chain end re-implements it in the view from a different source. It reads the Hub's projection `record.controller` (held state, lease id, expiry) instead of the hook's own lease. It also adds a rule the hook does not expose: 'inactive under the same live lease is a renewal, so keep waiting'. The Controller interface gives the panel no 'lost' signal, so the view reaches past it into the record (round obligation 7, module boundary).",
  "impact": "No wrong outcome shown today. The cost lands on the next change to lease semantics (renewal grace, takeover, the safe-renewal edge in safe-renewal.ts). That change has to be repeated here, or the chain ends 'no-control' while the controller still renews, or waits while the controller has given up. Any other surface that needs 'lost vs renewing' will copy this line a third time.",
  "suggested_fix": "Expose the distinction from useController, for example `control.lost: boolean` (failed, or the projected lease is no longer this tab's held, unexpired lease), and use `waiting !== null && control.lost` here.",
  "evidence": "Read at 1a8ec58a9: settings.tsx:137-140; shared.tsx:25 (leaseLive) and :65-66 (the renewal check on the same fields). Enumeration: `keryx ctx rg -n --all \"state *!?==+ *'held'|expiresAt\\)\" apps/hub-web/src/features/remote`: 19 hits in 7 files. Lease-liveness deciders are shared.tsx:25, safe-renewal.ts:10, chat-send.ts:75/87 and settings.tsx:140. The rest are card or approval expiries.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const leaseLost = waiting !== null && !control.active",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 140
  },
  "dedupe_key": "panel-rederives-lease-liveness",
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w1:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E3. leaseLost (settings.tsx:140) re-derives lease liveness from record.controller beside the hook's own rule (shared.tsx:25). The renewal-grace comment (:138-139) is the branch's own. Minor; no signal against it."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-004",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "Counterpart mismatch in the producer-shaped fixture (review-testing-practices-w1:F-002 fix). On allow-once the fixture moves the followed operation (GET /operations/config-op) to `queued`. The Hub does not do this. configConfirm sets `queued` only on the remote_confirmation row it returns (config.ts:34-37). The original operation record keeps the `confirmation-required` receipt with its card (events.ts:90) until the machine emits a config-receipt for it (events.ts:196, read-model.ts:48). The round-4 finding's own text ('the operation returns to queued (config.ts:35)') read that line as the operation, and the fixture followed that reading.",
  "impact": "No case fails because of it. With the real Hub the card stays rendered after allow-once (the panel tolerates a second answer through refusesCard's payload-conflict exemption), and the expiry timer keeps running. If the machine applies just before the deadline but the event reaches the panel after it, the chain ends 'config-expired' ('not confirmed before its card expired') although the operator confirmed and the change applied, so the level is never sent. No case can see that window, because in the fixture the card disappears on allow-once.",
  "suggested_fix": "Make `hub.confirm` leave `configOp.state` at 'card' and let the machine step (machineApplies or a host-like answer) move it on. Add a case where the change applies just after the card's deadline would fire, and decide whether the timer should end the chain once allow-once was accepted.",
  "evidence": "Read at 1a8ec58a9: case file `hub.confirm` and `receiptOf` (slice-01 lines 824-830, 899); config.ts:24-37; events.ts:84-92, :196; read-model.ts:48; settings.tsx:69, :154-162.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": 125,
  "quote": "confirm: (body) => { configOp!.state = body.decision === 'deny' ? 'rejected' : 'queued'; return Response.json(configReceipt('queued')); },",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 125
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w1:F-004",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub (hub-confirm-refusals.test.ts): after an accepted allow-once, GET /operations/<id> answers status confirmation-required with the same card. The committed fixture's confirm sets `configOp!.state = ... 'queued'` (remote-settings-reasoning.case.tsx:125), which the Hub does not do. With the real-Hub-shaped mock, case 'R5-A2' reproduces the hidden window: 0 reasoning invokes and the expired notice next to Applied.",
   "verifier": "review-verifier"
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-005",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "The rule 'an invoke carries its catalogue entry's own busy policy' is now written twice in the same file: sendLevel (:115) and the Commands panel's invoke (:244, `busyPolicy:entry.busyPolicy==='queue-at-idle'?'queue-at-idle':'reject'`). The host enforces the same rule (host.ts:1165). Round obligation 7.",
  "impact": "None today. A third invoking surface, or a new catalogue busy policy, has to update both expressions.",
  "suggested_fix": "One helper, `invokeBusyPolicy(entry)`, used by both producers.",
  "evidence": "settings.tsx:115 and :244 at head. host.ts:1165. `keryx ctx rg -n --all busyPolicy apps/hub-web/src` lists the producers.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 115,
  "quote": "busyPolicy: reasoningEntry.busyPolicy === 'queue-at-idle' ? 'queue-at-idle' : 'reject' } satisfies Control['CommandInvoke'] });",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 115
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w1:F-005",
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-001",
  "reviewer": "review-architecture",
  "severity": "major",
  "problem": "The RR-201 fix on the Hub side breaks the Hub's queue projection contract. The Hub's queue rows are the only source the Hub uses to deliver queued work to the machine: drainSessionQueue takes the FIFO head from remote_queue (queue.ts:16-17), and the machine admits a queued item only when the Hub delivers it (bridge.ts:813-829 calls host.admitQueued). The new branch at events.ts:149-156 does not project an item whose request fails its own kind's validation, yet still advances the cursor. The machine's queue then holds an item the Hub's queue lacks. The Hub also keeps forwarding the input that creates such an item. Its invoke admission checks the catalogue entry's busy policy only for workspace commands (session-operations.ts:64-65). A queue-at-idle `reasoning`, `model`, `connect.select`, `route.set` or `routing.configure` invoke is forwarded to the machine whatever its version. Only a machine at this head refuses it (host.ts:1165). A machine at the merge base lowers it with queue-at-idle intact (792e97a96 host.ts:1172) and queues a config item backed by a CommandInvoke, which is the shape events.ts now skips.",
  "impact": "Trigger: a Hub at this head and a machine older than 1a8ec58a9, for example one at the merge base. A Hub API client invokes `reasoning` (or `model`, or a routing command) with busyPolicy queue-at-idle on a busy session. A session already frozen by RR-201 on an older Hub hits the same path when its refused event is replayed after the Hub upgrade. Outcome: the Hub forwards the invoke. The older host queues a config item and the Hub skips it. The Hub's queue page shows nothing, and drainSessionQueue never delivers the item, so it stays queued on the machine indefinitely. While it is queued, the host refuses every direct message as busy (host.ts:1069) and every configuration change or reasoning command (host.ts:707, pendingQueueCount). Every later queued item is refused at admission because it is not the FIFO head (host.ts:1286), and the Hub's retry loop keeps redelivering. After a serve restart the item is suspended. Messages then run again, but configuration changes and the reasoning command stay refused as busy. The operator cannot remove or reauthorize the item from the Hub: both routes look up remote_queue and answer 404 (session-operations.ts:19). The Hub shows an idle session with an empty queue. Before this fix the same input froze the Hub projection with replay-gap notices: a total failure, but a visible one. The new failure is silent. The new network test does not see this. Its fake peer emits the item as applied by itself (queue-replacement.network.test.ts, emit(8, ... state:'applied')), which a real older machine cannot do without a Hub delivery.",
  "suggested_fix": "Fix it at the admission boundary that sees every machine version, and keep the projection whole. (1) In the Hub's invoke admission (session-operations.ts, beside queuedWorkspace at :64), refuse with 409 session-busy any invoke whose busyPolicy is queue-at-idle while its catalogue entry's busyPolicy is not. This is the host.ts:1165 rule, ideally from one shared predicate (see F-002). A Hub at head then never forwards the input, whatever the machine version. (2) For an item an older machine already queued, project it instead of dropping it. Store the row with the request as the operation holds it, so the queue page lists it and remove-queue can address it. Let drainSessionQueue refuse delivery for a config row whose request is not a ConfigChange; queue.ts:54 already throws a HubFailure there, and that path is caught and retryable. (3) Replace the test's self-applied fake with a check that the skipped or misfiled item is listed and removable through the Hub, and that a later message runs after the removal.",
  "evidence": "Read at 1a8ec58a9, not executed. events.ts:149-156 (new skip; request undefined, no repo.put) and :163 (cursor and queueVersion still advance). queue.ts:12-17 (drainSessionQueue: head from remote_queue only) and :53-55 (config delivery). bridge.ts:813-829 (machine: a queued config or command item is admitted only inside a Hub-delivered command). host.ts:1286 (admitQueued refuses an item that is not the queued or suspended FIFO head), :1069 (a direct message is refused while any item is queued), :707 (a config is refused while pendingQueueCount is above 0; :84 counts suspended too), :186 (a restart suspends queued items). session-operations.ts:19 (queue mutation: remote_queue lookup or 404), :64-65 (busy policy compared with the entry only for workspace commands; reasoning's entry lists states idle, busy and paused, so a busy session passes). Base: `git show 792e97a96:src/session/host.ts` line 1172 lowers config-class commands with busyPolicy queue-at-idle kept. queue-replacement.network.test.ts new case: emit(8) marks the skipped item applied with no delivery.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 152,
  "quote": "// Such an item is not projected, so no Hub admission or reauthorization reads it as a ConfigChange. Its event is still",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 152
  },
  "dedupe_key": "hub-skips-misfiled-queue-item-machine-queue-wedged",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:149-156 (the skip, new)",
    "src/hub/remote-v2/session-operations.ts:64-65 (Hub invoke admission: entry busy policy checked for workspace commands only)",
    "src/session/host.ts:1165 (host guard, new; protects machines at head only)",
    "792e97a96 src/session/host.ts:1172 (older machine lowers config-class commands with queue-at-idle)",
    "src/hub/remote-v2/queue.ts:16-17 (Hub drain reads projected rows only)",
    "src/lib/hub-machine/bridge.ts:813-829 (machine admits queued items only on Hub delivery)",
    "src/session/host.ts:1286 (FIFO head fence on admission)",
    "src/session/host.ts:1069 (direct message refused while an item is queued)",
    "src/session/host.ts:707 (config refused while an item is pending)",
    "src/hub/remote-v2/session-operations.ts:19 (queue remove and reauthorize need a projected row)",
    "src/hub/remote-v2/queue-replacement.network.test.ts (new case: fake peer self-applies the skipped item)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n remote_queue src/hub/remote-v2 src/lib/hub-machine --glob '!*.test.ts'`: every reader of the Hub queue projection (events.ts, queue.ts, session-operations.ts, queue-retry.ts, sessions.ts, recovery.ts, read-model.ts, flow-settledness.ts, storage.ts, index.ts). Each was checked for whether it can reach an unprojected item; none can. `keryx ctx rg --all -n admitQueued src/session src/lib/hub-machine --glob '!*.test.ts'`: the only machine-side caller is bridge.ts:829. `keryx ctx rg --all -n busyPolicy src/hub/remote-v2 --glob '!*.test.ts'`: 5 hits; only session-operations.ts:64 and queue.ts:59 compare with the entry, both for workspace commands only."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root B (mixed-version queue wedge). The Hub invoke route checks the entry's busy policy only for workspace commands (session-operations.ts:64-65) and forwards any other session-class invoke (:76). The merge-base host lowers it keeping queue-at-idle (792e97a96 host.ts:1172) and queues a config item. The head Hub skips projecting it (events.ts:154-155), and drain, remove and reauthorize all need a remote_queue row (queue.ts:16-17, session-operations.ts:19). The new Hub test itself admits such an invoke with 200 on a busy session (queue-replacement.network.test.ts:31) and then fakes the machine applying the item (:35). A head Hub with a main machine is a supported combination; see the version-skew note in the summary. One mechanism detail is off: later items are fenced, not redelivered, because forbidden is non-retryable (queue-retry.ts:29-35). The outcome is the same."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Round obligation 7, one rule and one implementation. The rule is: an invoke may wait for the idle boundary only when its catalogue entry's busyPolicy is queue-at-idle. It is now implemented in five places across two processes. The host has three: host.ts:1165 (new, all commands), host.ts:1237 (workspace path) and host.ts:1298-1299 (admitQueued for command items). The Hub has two: session-operations.ts:64 (invoke admission, workspace only) and queue.ts:59 (drain re-check, workspace only). The new guard at :1165 returns before :1237 is reached, so the `entry.busyPolicy !== \"queue-at-idle\"` term at :1237 can no longer decide anything. The copies already differ in scope: the Hub applies the rule to workspace commands only, the host to every command. That gap is what F-001 runs through.",
  "impact": "No wrong value at head with matching versions. The cost lands on the next editor of the rule. One example is letting `model` or `reasoning` wait for idle once the Hub can project a lowered config item. Five sites in two processes have to change in step, and the Hub copies are easy to miss because they sit under a workspace-only condition. The dead term at :1237 reads as a live guard.",
  "suggested_fix": "Put one pure predicate next to the existing shared remote-control helpers, for example `src/remote-control/busy-policy.ts`, which both Hub and host can import as they import owned-controls. It answers whether this entry admits this request's busyPolicy. Call it at host.ts:1165, :1299 and session-operations.ts:64 and queue.ts:59, and drop the now-dead entry term at host.ts:1237.",
  "evidence": "Read at 1a8ec58a9, not executed. host.ts:1165, :1236-1237, :1297-1299; session-operations.ts:64; queue.ts:59. `keryx ctx rg --all -n busyPolicy src/session src/lib/hub-machine --glob '!*.test.ts' --glob '!*test-support*'` and the same search over src/hub/remote-v2: every comparison of a request busyPolicy with an entry busyPolicy is listed above. handlers.ts:74 checks a different rule (reject while busy) and is not a member. goal.ts:6 is the only built-in entry with queue-at-idle.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 1165,
  "quote": "if (entry !== undefined && request.busyPolicy === \"queue-at-idle\" && entry.busyPolicy !== \"queue-at-idle\") return remember(operation, opReceipt(operation, \"rejected\", \"busy\"));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1165
  },
  "dedupe_key": "entry-busy-policy-rule-five-copies",
  "global_id": "2026-12-20-branch-origin-main-r05#review-architecture-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E2 (the rule 'an invoke may wait for idle only if its entry allows it' has several copies). host.ts:1165, :1237 and :1299 and Hub session-operations.ts:64 and queue.ts:59 implement it with different scope (Hub: workspace only), and that gap is what Root B runs through. hub-web and the Hub already import pure helpers from src/remote-control (settings.tsx:3), so one shared predicate is feasible. No signal against it."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "This is a save chain whose configuration change returns a confirmation card, with a picked level waiting behind it. The new timer ends that chain as 'config-expired' at the card's expiresAt, measured on the browser clock. Nothing stops the timer when the operator's allow-once succeeds. Confirmation passes only onError back to the panel, and the timer effect is torn down only once the panel's receipt stops being 'confirmation-required'. The receipt changes late: the Hub's configConfirm writes only the remote_confirmation row (src/hub/remote-v2/config.ts) and leaves the original operation alone. That operation changes only when the host re-runs applyConfig for it on allow-once (host.ts confirm-command) and its new config-receipt is ingested (events.ts) and then polled by useAppliedReceipt. If the deadline falls inside that window, the timer fires first. The host checks expiry on its own clock when it processes the confirm, so a confirm delivered in time does apply. A browser clock running ahead of the host widens the window.",
  "impact": "Trigger: the operator saves a model or routing change together with a picked level, gets the configuration card, and presses Allow once shortly before the card's deadline. Outcome: the chain is marked skipped with 'Not sent: the configuration change was not confirmed before its card expired'. The change then applies, so the panel shows both the applied receipt and the not-confirmed notice. The picked level is never sent as the 'reasoning' command, so the session keeps the stored (or carried) level, not the operator's choice. The draft also goes stale once the config version moves, and Rebase clears the pick. At 343ccb591 the chain had no timer: the same save waited for 'applied' and then sent the level.",
  "suggested_fix": "Do not end the chain on a client-side deadline alone. One option: when the timer fires, refetch the operation (as the 'moved' effect already does) and end with 'config-expired' only if it is still 'confirmation-required' and the panel has no accepted answer of its own for that card. Another option: have Confirmation report a successful allow-once (an onAnswered callback) and stop the timer for that confirmationId. Either way, add a case to remote-settings-reasoning.case.tsx where allow-once succeeds, the deadline then passes while the operation still reads 'confirmation-required', and the operation later turns 'applied'. Expect the level to be sent and no 'config-expired' notice.",
  "evidence": "Read at 1a8ec58a9, not executed. Panel, settings.tsx: the card and cardExpiresAt are derived from configStatus === 'confirmation-required'; the timer effect depends only on waitingId and cardExpiresAt; Confirmation calls action.mutate with only an onError handler (onRefused), and nothing on success. Hub, src/hub/remote-v2/config.ts configConfirm: on success it updates the pending receipt in remote_confirmation, not remote_operation. read-model.ts: the operation GET serves the remote_operation response. Host, src/session/host.ts confirm-command: allow-once re-runs applyConfig for the original operationId, which emits config-receipt; a confirm processed after the host-clock expiry is refused. Refutation attempt: (a) Confirmation's answer() refuses after expiresAt on the browser clock, but that only stops a click after the deadline; it does not cover a click accepted before it whose receipt arrives after. (b) The 'moved' superseded effect refetches before it ends the chain, but the expiry timer does not. (c) Once the receipt turns 'applied' the effect cleanup clears the timer, but by then the chain may already be marked skipped, and endChain does not reopen it. Base: at 343ccb591 the chain ended only on configFailed or ready (prior degradation-w1:F-002), so a late confirm still sent the level. No test in the slice drives a confirm that succeeds near its deadline: the expiry case expires an unanswered card.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 160,
  "quote": "const timer = setTimeout(() => end.current(waitingId, 'config-expired'), delay);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 160
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx card-expiry timer effect (the quoted line): ends the chain on a client-clock guess. This is the defect.",
    "apps/hub-web/src/features/remote/settings.tsx 'moved' effect: refetches the operation and ends as 'superseded' only if it is not applied. Correct.",
    "apps/hub-web/src/features/remote/settings.tsx Confirmation onRefused -> 'confirm-refused': ends only on a Hub 4xx refusal (refusesCard), never on a guess. Correct.",
    "apps/hub-web/src/features/remote/settings.tsx chain effect: 'config-failed', 'follow-failed', 'no-control' and 'ready' are each driven by a server answer or by lease state. Correct.",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts: no timer; reading ends on a server answer or on observed.error. Correct."
   ],
   "enumeration_method": "Every ChainEnd writer in settings.tsx (endChain or end.current call sites, plus the setChain phase transitions), read in full at head, plus every setTimeout in apps/hub-web/src/features/remote/settings.tsx and reasoning-in-force.ts. The timer is the only end that is decided by the browser clock without a server read."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r05#review-degradation-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root A2 (the expiry timer ends the chain after an accepted allow-once). configConfirm updates only remote_confirmation (config.ts:34-37), and the operation response moves only on the host's next config-receipt (events.ts:90). So the followed receipt keeps the card and its expiresAt, and the timer at settings.tsx:160 fires although the answer was accepted in time. Verifier r5 case R5-A2 gives 0 invokes and the false expired notice next to Applied; the control case gives 1 invoke."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-001",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "The new test 'a config queue item that an older machine built from a reasoning command invoke is skipped, and the session keeps taking events' plays the machine by hand. After the Hub skips projecting the item, the fake machine applies it by itself. It emits queue-changed with state 'applied' (line 35) and a session-state with reasoningEffort 'low' (line 36). The test then asserts an empty Hub queue and an idle session holding `low` (lines 37-38). No real host does that. A queued item is applied only through admitQueued (host.ts:1277), which only the bridge calls on a Hub delivery (bridge.ts:829). The Hub delivers only the head of its own projected queue: drainSessionQueue reads remote_queue rows (queue.ts:16-17), and the skipped item has no row. So the test pins an outcome the real path cannot reach, and it would stay green while the wedge in F-002 happens.",
  "impact": "Nothing runs incorrectly because of the test itself. The cost falls on whoever reads it: the test and its comment ('the session's later events keep arriving instead of every one being refused as a replay gap') read as if the older-machine case were handled. The queue head stays wedged (F-002), and no suite would show it.",
  "suggested_fix": "Keep the ack assertion, which is the real fix, but stop the fake machine from applying the skipped item. After the run ends, assert what a real Hub does: drainSessionQueue sends no delivery for the item, and GET /queue lists nothing. Then either record the remaining wedge as a known limit in the test comment, or fix it per F-002 and assert the fix.",
  "evidence": "consumer-trace, read not run: queue-replacement.network.test.ts:28-38 (slice-02 lines 122-135). host.ts:1277-1290, where admitQueued requires item === head of queued+suspended. bridge.ts:829 is the only caller of host.admitQueued (`keryx ctx rg admitQueued`). queue.ts:12-17: the drain reads projected remote_queue rows only. events.ts:154-155: an unmatched request leaves `request` undefined, so no row is written. Refute: I looked for a host path that applies a queued item without a Hub delivery (`keryx ctx rg 'admitQueued|drain|nextQueued' src/session/host.ts src/lib/hub-machine/bridge.ts`). There is none.",
  "confidence": "high",
  "file": "src/hub/remote-v2/queue-replacement.network.test.ts",
  "line": 35,
  "quote": "await emit(8,{kind:'queue-changed',queueVersion:2,item:{...item,state:'applied',version:2}});",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 35
  },
  "degradation_class": "blind-test",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r05#review-degradation-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root B, test side. The new case emits queue-changed applied for a skipped item (queue-replacement.network.test.ts:35). A real host applies a queued item only through admitQueued (host.ts:1277), which only bridge.ts:829 calls, on a Hub delivery of a projected row. The test pins an unreachable sequence."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-002",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "The RR-201 Hub change lets session events of an older machine keep flowing, but it leaves the session's queue wedged. Trigger: a machine on origin/main (or on any build before 1a8ec58a9) and a Hub at this head. A client invokes `reasoning`, `model`, `route.set` or `routing.configure` with busyPolicy queue-at-idle while a turn runs. That client is any caller of POST /commands/invoke, since the Hub forwards any policy (session-operations.ts:56-77). The older host lowers the command and queues it as a 'config' item (host.ts:1221-1228 has been on main since 5e6e33e7f, then applyConfig queues it at host.ts:707-708). Its Hub operation is a CommandInvoke, so events.ts:154-155 now writes no remote_queue row and acks the event. The item then stays `queued` at the head of the host queue for good. The Hub never delivers it, because queue.ts:16-17 drains only projected rows. The Hub cannot remove or reauthorize it either: session-operations.ts:19 answers 404 'Queue item not found'. On the host, pendingQueueCount() counts it (host.ts:84). A later message or config change is refused as busy, or queued behind it (host.ts:707, :943). A queued one the Hub then delivers is refused by admitQueued, because it is not the head (host.ts:1286). Compared with base, this is an improvement: there the event was refused and every later session event failed with replay-gap, which froze the whole projection. The wedge itself predates this branch.",
  "impact": "On a mixed-version deployment the session can no longer run queued work. Every later message or setting is refused as busy, or sits in the queue undelivered. Meanwhile the Hub panel shows an idle session with an empty queue and offers no action that clears it. The operator has to restart or abandon the session on the machine. The trigger needs an API client: no hub-web build, on main or at head, sends these commands with queue-at-idle (settings.tsx:115 and :244 send the entry's own policy). The head host refuses the shape itself (host.ts:1165).",
  "suggested_fix": "Record it with a disposition (round obligation 4). The smallest fix that keeps the protocol: project a skipped item as an opaque, removable row (kind and position only, no request) so QueueRemove can reach it. Or have the Hub send the machine a remove-queue for an item it cannot project. Either way, note in the PR body that machines older than 1a8ec58a9 still need an upgrade before API clients use queue-at-idle for config commands. Otherwise, name it out of scope in the PR body, or open an issue.",
  "evidence": "consumer-trace, read not run, following the item from the event to every path that could move it. events.ts:131-163: request is undefined, so no repo.put, while the cursor and queueVersion still advance. queue.ts:12-17: the Hub drain sees only projected rows. session-operations.ts:18-29: remove and reauthorize look up remote_queue and answer 404 for a missing row. bridge.ts:829 is the only caller of admitQueued. host.ts:1286: head-only admission. host.ts:84, :707, :943: busy while any item is queued or suspended. Base: git blame shows host.ts:1221-1228 lines from 5e6e33e7f (2026-10-28), an ancestor of merge base 792e97a96, so a main host queues the lowered command. On base, events.ts used `control(\"ConfigChange\", operation.request)` (slice-02 line 79), which throws and refuses the event. Refute: (a) does the host expire queued items? `keryx ctx rg drain|nextQueued src/session/host.ts` found no expiry. (b) Can a head machine produce the item? No: every config-command entry is `reject` (session-settings.ts:27, catalogue.ts:44), and host.ts:1165 refuses queue-at-idle for them. (c) Does any hub-web build produce it? No (busyPolicy enumeration in the summary). So the class is confined to older machines driven by API clients.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 155,
  "quote": "if (own.ok) request = own.value;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 155
  },
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:154-155 (the item is skipped, no remote_queue row)",
    "src/hub/remote-v2/queue.ts:16-17 (drain reads projected rows only: no delivery)",
    "src/hub/remote-v2/session-operations.ts:19 (remove/reauthorize: 404 for a missing row)",
    "src/lib/hub-machine/bridge.ts:829 (the only host.admitQueued caller, Hub-driven)",
    "src/session/host.ts:1286 (admitQueued requires the head: later items refused)",
    "src/session/host.ts:84 (pendingQueueCount counts the stuck item)",
    "src/session/host.ts:707 (config changes refused busy or queued behind it)",
    "src/session/host.ts:943 (message path treats the session as busy)"
   ],
   "enumeration_method": "Every path that can move a host queue item: `keryx ctx rg -n 'admitQueued|admissionCommandId' src/hub/remote-v2 src/lib/hub-machine/bridge.ts src/session/host.ts` (queue.ts drain, queue-retry.ts, session-operations.ts queueMutation, bridge.ts:829, host.ts:1277), then `keryx ctx rg -n 'pendingQueueCount' src/session/host.ts` for every reader of the stuck count (host.ts:84, :704, :707, :917, :943)."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r05#review-degradation-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root B; duplicate of review-architecture-w2:F-001. The finding concedes that head is better than base, where the projection froze. It is still an incomplete fix of round-4 RR-201: the owner ordered it fixed, and T21 names 'refuse a disallowed busy policy and keep the Hub from stalling'. Its fix offers a PR-body out-of-scope note as one disposition; that is the operator's call at disposition time, not a premise hold."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:F-501",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The fix for the hanging save chain ends the chain with 'confirm-refused' whenever the Hub refuses the answer to the configuration card with any 4xx except payload-conflict (settings.tsx:69, wired at :219). The /config/confirm route also answers two transient 409s that leave the card answerable. One is session-busy, from idleFence, which runs for every session mutation except open (src/hub/remote-v2/index.ts:218). The other is stale-version, from version(row.record.version, body.expectedSessionVersion) (src/hub/remote-v2/config.ts:25). The panel's own lease renewal produces both on a schedule. useController renews every 20 s at most (shared.tsx:49 `let due=Math.min(Date.now()+20000,expiresAt-10000)`). A renew goes through sessionCommand and takes row.pending until the machine applies it (index.ts:220, commands.ts:16). It also bumps row.record.version at once (sessions.ts:79). Confirmation sends the panel's record.version (settings.tsx:19), which lags by one until the post-renewal invalidation (shared.tsx:77) refetches the session. A refused answer changes nothing on the Hub. The card stays rendered (settings.tsx:218), and its buttons stay enabled, because `allowed` (settings.tsx:18) ignores the answer's error. A second Allow once is admitted and the change applies, but the chain is already 'skipped', and no level is sent. Same class, two lower-probability siblings: (a) the follow-up at settings.tsx:150 sends the level the moment the change applies, with no handling for the same transient session-busy, so it ends in levelFailedAfterConfig. (b) The expiry timer at settings.tsx:156-162 ends the chain at the card deadline even when this panel's answer was accepted just before it. The Hub does not move the original operation on confirm (config.ts:35 updates only the confirmation row), so the followed receipt reads confirmation-required until the host's next config-receipt arrives, which may be after the deadline.",
  "impact": "Trigger: a save with a picked level and a baseline or routing switch. The card is shown and the operator presses Allow once while the panel's lease renewal is in flight (once every 20 s at most) or before the post-renewal refetch lands. Outcome: the Hub answers 409 session-busy or stale-version. The level step shows 'Not sent: the Hub refused the answer to the configuration card.' and Save is freed. The card is still answerable, so the operator presses Allow once again, and the model or routing change applies. The level the operator picked is never sent, so the session keeps its old level and the save is applied only in part. Once the record moves, the draft is stale, and 'Use current versions' clears the pick, so the operator has to notice and pick again. Before this round, the same refusal only showed an error under the card, and the waiting chain sent the level after the second answer. The test 'a card answer the Hub refuses (409 approval-expired)' pins the terminal case only.",
  "suggested_fix": "End the chain on a refused answer only when the refusal is terminal for this card. Terminal codes are approval-expired, stale-reference, forbidden, session-closed, controller-conflict and controller-expired. stale-version is terminal only when record.config.configVersion !== card.expectedConfigVersion; otherwise it is the session version and the card can be answered again. On session-busy, or on stale-version with the config version unchanged, keep waiting and leave the error under the card, as before this round. The expiry timer and the superseded check still bound the wait. Treat the follow-up at :150 the same way. When level.error is an ApiError with code session-busy or stale-version, send again once on the next record change, or after a short backoff, as shared.tsx does for renewals. Only then report levelFailedAfterConfig. For the expiry sibling, once this panel's allow-once answer succeeded, refetch the operation when the timer fires and end only if it still reads confirmation-required after a short grace period. Add cases: /config/confirm answers 409 session-busy once and then succeeds, and the chain still waits and sends exactly one reasoning invoke after the change applies; the same with 409 stale-version and an unchanged config version.",
  "evidence": "settings.tsx:69 refusesCard; settings.tsx:219 `onRefused={error => { if (waitingId !== null && refusesCard(error)) endChain(waitingId, 'confirm-refused'); }}`; settings.tsx:18-20 Confirmation: `allowed` has no answer-error term, and the buttons are disabled only on `!allowed||action.isPending`; index.ts:218 `if (![\"open\"].includes(p[4] ?? \"\")) idleFence(row);` runs before configConfirm at :224; guards.ts:31 idleFence fails 409 session-busy; config.ts:25 `version(row.record.version, body.expectedSessionVersion)` fails 409 stale-version (guards.ts:22); index.ts:220 controller mutations, renew included, call sessionCommand; commands.ts:16 `row.pending = { commandId: raw.commandId, ... }`; sessions.ts:79 `row.record.version++` on renew; shared.tsx:49 the renew schedule; config.ts:35 confirm rewrites only the confirmation row's receipt, not the operation (events.ts:90 is the only writer of the config operation, on a machine config-receipt).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const refusesCard = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== 'payload-conflict';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 69
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (refusesCard: every 4xx but payload-conflict counts as terminal)",
    "apps/hub-web/src/features/remote/settings.tsx:219 (onRefused ends the chain 'confirm-refused')",
    "apps/hub-web/src/features/remote/settings.tsx:18-20 (Confirmation: card stays answerable after a refusal; sends record.version without advanceVersion)",
    "apps/hub-web/src/features/remote/settings.tsx:150 (follow-up: a transient 409 on the reasoning invoke ends in levelFailedAfterConfig; sibling)",
    "apps/hub-web/src/features/remote/settings.tsx:156-162 (expiry timer ends the chain at the card deadline even after an accepted answer; sibling, narrow window)",
    "apps/hub-web/src/features/remote/settings.tsx:146-148 (config-failed, follow-failed, no-control: checked; terminal for this save as the T20 brief defines them, not members)",
    "apps/hub-web/src/features/remote/settings.tsx:172 (superseded: checked against host emit order host.ts:739/748 and events.ts:90; correct, not a member)",
    "src/hub/remote-v2/index.ts:218 (idleFence on /config/confirm: transient session-busy)",
    "src/hub/remote-v2/config.ts:25 (session-version check: transient stale-version)",
    "src/hub/remote-v2/config.ts:26, :28, :30, :31, :32 and guards.ts:25-26 (session-closed, stale-reference, approval-expired, config-version stale-version, forbidden, controller-conflict/expired: terminal for the card, correctly ending)",
    "src/hub/remote-v2/sessions.ts:79 and index.ts:220 (renew bumps the session version and takes the pending slot: the recurring producer)"
   ],
   "enumeration_method": "Every ChainEnd producer in settings.tsx (`keryx ctx rg` was not needed: the file was read whole; endChain/end.current call sites are :146, :147, :148, :160, :172, :219; setChain at :125, :128, :151, :213), classified as ending on a signal that the configuration change will not apply versus one that it may still apply. For the confirm refusals, every fail() reachable on POST /config/confirm: index.ts projectMutation :216-224 (session(), idleFence) and configConfirm config.ts:24-38 with the guards it calls (version, held), each code classified as transient or terminal for the card. The producers of the transient codes came from the routes that take row.pending or bump row.record.version for this session from this panel (index.ts:220 controller mutations, sessions.ts:64-80)."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-frontend-w1:F-501",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub (hub-confirm-refusals.test.ts, 1 pass). The panel's own POST controller/renew moves the session version 2 -> 3 and takes row.pending. While it is pending: 'confirm (old version, renewal pending): 409 session-busy' and 'confirm (new version, renewal pending): 409 session-busy'. Then 'after session-busy: consumed false operation confirmation-required'. After the machine applies the renewal, the old version gives 409 stale-version and the current version gives 200: the card stayed answerable. Panel (verify-r5.case.tsx, 8 pass): '[A1 session-busy] after refusal: consumed = false ; Allow once enabled = true ; Save enabled = true', then 'after second answer and apply: reasoning invokes = 0 ; applied shown = 1 ; refused notice = true'. The stale-version variant gives the same result.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root A1 (refusal misclassified as terminal); duplicate of review-highload-w1:F-001. Verifier r5 confirmed on a real Hub that the panel's own renewal produces 409 session-busy (idleFence, guards.ts:31) and then 409 stale-version, both leaving the card unconsumed, and that the panel then sends 0 reasoning invokes. No intent or practice signal against it."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:F-502",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "When the pick is no longer accepted and the stored level is not accepted either (pickUnavailable and mustPick together), the panel shows two error notices that disagree. reasoningPickUnavailable says 'Pick another level, or Keep current, to save.' storedLevelUnpublished says 'Pick a level they offer to save.' The empty option reads 'Choose a level' (settings.tsx:200), not 'Keep current', and selecting it leaves Save disabled, because mustPick holds (settings.tsx:105, :215). Reach: a session on other at medium with routing ['other'] (the case file's onOther). Pick medium, then switch the baseline to local, which offers none and high.",
  "impact": "The operator is told to choose an option that is not in the list. Following the nearest equivalent does not enable Save. No wrong request is sent. This is the sibling copy of the fixed LY-103/UX-105.",
  "suggested_fix": "Show reasoningPickUnavailable only when !mustPick. Or give it a forced variant without 'or Keep current', for example 'The selected models do not all accept the level X. Pick a level they offer to save.', in en and ru.",
  "evidence": "settings.tsx:97 pickUnavailable, :103-105 storedUnpublished/carried/mustPick, :200 option label, :205 and :214 the two notices; remote.en.ts reasoningPickUnavailable text in slice-01 line 747.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 205,
  "quote": "{pickUnavailable && <Notice tone=\"error\">{t('reasoningPickUnavailable', { level: pick })}</Notice>}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 205
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-frontend-w1:F-502",
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE5-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The expiry effect ends a waiting chain at the card's expiresAt by the browser clock without reading the Hub. Answering the card does not move the original operation on the Hub: configConfirm (src/hub/remote-v2/config.ts) only updates the confirmation row and answers the confirm operation, and the original's record changes only on the host's config-receipt (events.ts:90). So after Allow once the followed receipt stays confirmation-required with the card until the applied receipt propagates (event, a 100 ms coalesced invalidation, a refetch). The host accepts the confirm by its own clock (host.ts:1081) and applies. If the answer lands within that propagation time of the deadline, or the browser clock runs ahead of the machine's, the timer fires first and the chain becomes skipped/config-expired; the applied receipt arrives after and the effect at :144-152 only acts on a waiting chain, so the reasoning command is never sent.",
  "impact": "Trigger: a save with a picked level plus a baseline or routing switch whose card is answered Allow once within the receipt propagation time of expiresAt (or with the browser clock ahead of the machine). Outcome: the model switch applies, the picked level is silently not sent, and the panel says 'Not sent: the configuration change was not confirmed before its card expired.', which is false.",
  "suggested_fix": "On the timer, wait a short grace for delivery and receipt propagation, then refetchOperation.current() and end with 'config-expired' only if the refetched receipt is still confirmation-required (the same refetch-then-decide pattern the superseded effect uses). Optionally let Confirmation report an accepted answer (onAnswered beside onRefused) and stop the clock-based end for that chain. Add a case: PUT answers confirmation-required with expiresAt a few ms ahead, Allow once is clicked, the operation reads applied only after the deadline; assert one reasoning invoke and no levelSkippedExpired notice.",
  "evidence": "settings.tsx:156-162 (timer ends the chain); settings.tsx:18-19 (Confirmation reports only refusals); config.ts configConfirm (no updateOperation for the original; returns pending.receipt for the confirm op, route at index.ts:224); events.ts:84-90 (original moves only on the machine's config-receipt); host.ts:1081 (host-clock expiry); remote-hooks.ts useRemoteEvents (100 ms coalesce before invalidation).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 160,
  "quote": "const timer = setTimeout(() => end.current(waitingId, 'config-expired'), delay);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 160
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:160 (config-expired: ends on the browser clock without reading the Hub; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:172 (superseded: refetch then end; correct pattern)",
    "apps/hub-web/src/features/remote/settings.tsx:146-148 (config-failed, follow-failed, no-control: derived from Hub state; correct)",
    "apps/hub-web/src/features/remote/settings.tsx:219 (confirm-refused: from the Hub's HTTP refusal; correct)",
    "apps/hub-web/src/features/remote/settings.tsx:150-151 (not-sent: from sendLevel's return; correct)",
    "apps/hub-web/src/features/remote/settings.tsx:18 (Confirmation: an accepted answer is not reported to Settings)"
   ],
   "enumeration_method": "Every caller of endChain/end.current and every setChain in settings.tsx at head, read in full (file is 253 lines): :125, :128, :146, :147, :148, :151, :160, :172, :213, :219. Only :160 ends a chain from a client clock instead of a Hub answer. Hub side: keryx ctx rg remote_confirmation src/hub/remote-v2 (config.ts, events.ts, session-operations.ts) and configConfirm's one route (index.ts:224); none updates the original config operation on an answer."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-frontend-w2:FE5-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root A2; duplicate of review-degradation-w1:F-001. Confirmed by execution (verifier r5, R5-A2). The proposed refetch-then-decide matches the sibling 'moved' effect at settings.tsx:169-174, so the fix makes the panel more consistent."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE5-002",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "acceptsLevel ANDs non-level validate terms (policy and capability digests, profile in profileIds, fallback among the selected candidates, baseline and candidates available) with the level term. When a non-level term fails, for example the fallback Select (independent of the candidate multi-select) points at a candidate the operator deselected, every level is rejected, offered is empty, and with a config change mustPick turns on: the panel says 'The selected models share no reasoning level. Change the baseline model or the routing candidates to save.' With a pick it says 'The selected models do not all accept the level X'. The reasoning selector is emptied.",
  "impact": "Save is correctly blocked (the host would refuse candidate-unavailable), but the only message points the operator at reasoning levels and models instead of the fallback, profile or digest that blocks the change.",
  "suggested_fix": "Split acceptsLevel into a configuration check (digests, profile, fallback among candidates, baseline/candidates available) and a level check; when the configuration check fails, show one notice naming that cause and do not empty or blame the level selector.",
  "evidence": "settings.tsx:49-58 (acceptsLevel), :95 (offered), :97 (pickUnavailable), :103-105 (storedUnpublished, mustPick), :183 (noSharedLevel), :205 and :214 (notices), :211 (fallback Select lists every candidate).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 183,
  "quote": "const noSharedLevel = mustPick && routing.data !== undefined && offered.length === 0;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 183
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-frontend-w2:FE5-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root D; duplicate of review-logic-w1:F-003. Confirmed by the same verifier runs."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern: Part A / Part 0, a terminal decision taken on a signal that does not prove the operation is dead (TOCTOU on an optimistic version check). The save chain now ends on any 4xx from the configuration card's answer other than payload-conflict (settings.tsx:69, wired at :218-219). The Hub's configConfirm returns several 4xx that leave the card answerable and the original operation live. (a) 409 stale-version from `version(row.record.version, body.expectedSessionVersion)` (config.ts:25). The Confirmation sends `expectedSessionVersion: record.version` (settings.tsx:19), not `control.advanceVersion(record.version)`. The session version moves every 20 s with the panel's own controller renewal (shared.tsx:49 schedules it; the Hub bumps `row.record.version++` at sessions.ts:79) and on every machine session-state publish. The same code also covers the config-version check at config.ts:31, which is terminal, so the code alone cannot tell the two apart. (b) 413 quota-exceeded from sessionCommand when the machine's pending-command budget is full (commands.ts:33/36/37), a capacity refusal that clears as commands drain. In both cases the throw happens before `pending.consumed = true` (config.ts:34), so the card can be answered again. The Confirmation stays rendered with both buttons enabled, because `allowed` does not depend on the chain. A second sibling sits in the new expiry timer (settings.tsx:156-162). After an allow-once the Hub does not move the original operation: configConfirm only rewrites the remote_confirmation row (config.ts:35-36), and GET /operations returns `operation.response`, which only the host's next config-receipt updates (read-model.ts:48, events.ts:90). So the receipt keeps the card and its expiresAt, and the timer still fires at the deadline even though the answer was accepted in time. If the host's config-receipt reaches the panel after that instant, the chain ends 'config-expired' and the change still applies.",
  "impact": "Trigger 1: the operator saves a model switch with a picked level, and clicks 'Allow once' within the round trip after any session-version bump: this panel's own lease renewal (every 20 s), or a machine session-state publish on a busy session. Trigger 2: the machine has 1000 unresolved commands or a full pending byte budget when the operator answers. Trigger 3: the operator answers in the last moments before expiresAt, inside the delivery-plus-event latency. Outcome: the panel shows 'Not sent: the Hub refused the answer to the configuration card.' (or '...not confirmed before its card expired.') and re-enables Save. The card is still answerable. The operator answers again (or the first answer is already on its way), the configuration change applies, and the picked level is never sent, because the chain is already skipped. The panel then shows the config change as 'Applied by the local executor' next to a notice that blames the Hub. The pick also stays in the draft, and the now-stale draft's 'Use current versions' clears it, so the operator must notice and pick again. Nothing persisted is wrong. What breaks is the operator's confirmed intent: model and level were meant to change together.",
  "suggested_fix": "Make only proofs of death terminal. (1) In refusesCard, treat as terminal only the codes that mean the card can never be answered: approval-expired, stale-reference, session-closed, forbidden, controller-conflict and controller-expired. For stale-version, end the chain only when record.config.configVersion no longer equals card.expectedConfigVersion; the `moved` effect at :166-174 already covers that. Let 413, 429, 408 and a session-version stale-version leave the chain waiting: the card stays answerable and the expiry timer still bounds the wait. (2) In Confirmation.answer, send `control.advanceVersion(record.version)`, as every other writer in the panel does, to close most of the renewal window. (3) Record when this panel's answer was accepted (Confirmation onSuccess). After an accepted allow-once, have the expiry timer refetch the operation and end only if it is still 'confirmation-required' after a short bounded grace. The Hub's authorizeConfirmation refuses delivery after expiresAt (config.ts:44), so the host either applies the change or leaves it carded within that grace. Add cases: the confirm answered 409 stale-version, then answered again and applied, must send the level; an accepted answer whose config-receipt arrives just after expiresAt must send the level.",
  "evidence": "Read at head 1a8ec58a9 (worktree clean for apps/hub-web and src). settings.tsx:19 (answer body `expectedSessionVersion:record.version`), :69 (refusesCard), :156-162 (timer keyed on cardExpiresAt from the receipt), :218-219 (onRefused ends the chain). src/hub/remote-v2/config.ts:25 (session-version check), :29 (payload-conflict, the only exclusion), :30 (approval-expired), :31 (config-version check, same stale-version code), :33 (sessionCommand), :34-36 (consumed set only after every check; the original operation is not updated). guards.ts:22 (`fail(409, \"stale-version\", ...)`). commands.ts:33/36/37 (413 quota-exceeded). sessions.ts:79 (renewal bumps the session version). apps/hub-web/src/features/remote/shared.tsx:49 (renewal due within 20 s), :112-117 (advanceVersion exists for exactly this race). read-model.ts:48 (GET returns operation.response). events.ts:90 (only the host's config-receipt updates it). host.ts:739 then :748 (config-receipt is emitted before session-state, so the `moved` path is ordered correctly; this finding is not about that path). The case file's fixture moves the original operation to 'queued' on confirm (`confirm: ... configOp!.state = ... 'queued'`), which the real Hub does not do, so no case can see sibling 3. Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const refusesCard = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== 'payload-conflict';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 69
  },
  "dedupe_key": "hub-panel-chain-ends-on-non-terminal-card-signal",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (refusesCard: every non-conflict 4xx is terminal)",
    "apps/hub-web/src/features/remote/settings.tsx:218-219 (onRefused ends the chain)",
    "apps/hub-web/src/features/remote/settings.tsx:19 (Confirmation answers with record.version, not advanceVersion)",
    "apps/hub-web/src/features/remote/settings.tsx:156-162 (expiry timer ignores an accepted answer)",
    "src/hub/remote-v2/config.ts:25 (transient stale-version: session version)",
    "src/hub/remote-v2/config.ts:33 via commands.ts:33/36/37 (transient 413 quota-exceeded)",
    "src/hub/remote-v2/config.ts:31 (terminal stale-version: config version; same code as :25)",
    "apps/hub-web/src/features/remote/settings.tsx:146-148,166-174 (the other chain ends: config-failed, follow-failed, no-control, superseded; each read and found to need a proof the operation is dead or unfollowable, so not members)"
   ],
   "enumeration_method": "Every end of the chain: the call sites of endChain/end.current in settings.tsx (:146, :147, :148, :160, :172, :219), each read. Every refusal the confirm endpoint can produce: each fail() in configConfirm (config.ts:25-33), plus the guards it calls (guards.ts:22 version, :23-26 held) and sessionCommand's fails (commands.ts:33-38), each classified as transient or terminal for the card. What the operation GET shows after an accepted answer: read-model.ts:48 and every writer of remote_operation responses (events.ts:196 updateOperation, called at :50, :90, :113, :114)."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-highload-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "A1, real Hub: `bun test .../verify-r5/hub-confirm-refusals.test.ts` -> 1 pass, 0 fail, 27 expect() calls. Output: 'renew sessionVersion 2 -> 3', 'confirm (old version, renewal applied): 409 stale-version', 'after stale-version: consumed false operation confirmation-required', then 'confirm (current version): 200'. A1, panel: `cd apps/hub-web && bunx vitest run tests/verify-r5.case.tsx --reporter=verbose` -> 8 passed. '[A1 stale-version] after refusal: consumed = false ; Allow once enabled = true', then 'after second answer and apply: reasoning invokes = 0 ; applied shown = 1 ; refused notice = true'. The 413 quota-exceeded variant prints the same: reasoning invokes = 0, refused notice = true. The Hub's 413 is a site check only: config.ts:33 sessionCommand -> commands.ts:36 fail(413,'quota-exceeded') runs before consumed=true at config.ts:34, and it was not triggered on a live Hub. A2, real Hub: 'operation after accepted allow-once: confirmation-required exact-native-card true' (same card, same expiresAt). A2, panel, fake timers advanced 6 s past a 5 s card after an accepted allow-once, then apply: 'reasoning invokes = 0 ; applied shown = 1 ; expired notice = true'. Control case without the advance: 'reasoning invokes = 1 ; Not sent shown = false'.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root A (save chain ends on a signal that does not prove the config change dead), both halves. refusesCard (settings.tsx:69) ends the chain on every 4xx but payload-conflict. configConfirm fails stale-version at config.ts:25 and 413 quota-exceeded via sessionCommand (commands.ts:36) before consumed=true (config.ts:34), so the card stays answerable. The expiry timer (settings.tsx:156-162) is not stopped by an accepted allow-once. Verifier r5 confirmed both by execution: 0 reasoning invokes after the change applies. The only intent signals are the branch's own comments (settings.tsx:68, :153), which cannot ratify themselves. The fix restricts terminal ends to proofs of death, consistent with the existing refetch-then-decide 'moved' effect (:169-174)."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-002",
  "reviewer": "review-highload",
  "severity": "minor",
  "problem": "Pattern: Part 0 / Part G, a second operation competing for the session's single Hub pending slot. The read half of round-4 F-002 is fixed: Save now waits while the panel's own reasoning.show read is in flight (:107-109). The level half remains. The Hub answers every invoke 'queued' (session-operations.ts:75) and holds `row.pending` until the machine answers (idleFence, guards.ts:31). After a level-only save, `level.isPending` turns false once the HTTP call returns 'queued', and the chain is 'sent'. So `sending` is false, Save is enabled again and the pick is still set (it clears only on 'applied', :178). A second Save sends `reasoning` again. The Hub refuses it 409 session-busy. That refusal replaces the first mutation in `level`, so `levelReceipt` (:76) no longer follows the first operation, and its 'applied' outcome is never observed.",
  "impact": "Trigger: the operator clicks Save a second time on a level-only change before the machine answers the first `reasoning` invoke (a double click, or a slow machine). Outcome: the panel shows 'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.', with the pick still selected, while the first invoke applies and the session's level did change. Nothing persisted is wrong, and a retry is harmless because the same level is re-sent. The cost is a status the operator will misread.",
  "suggested_fix": "Treat a level operation that is not terminal as holding the slot: `const sending = action.isPending || level.isPending || chain?.phase === 'waiting' || (chain?.phase === 'sent' && levelReceipt !== undefined && !terminalOutcome(levelReceipt) && levelReceipt.status !== 'confirmation-required');`. Do the same for the config receipt while it is 'queued' after an untouched save. Add a case where a second Save click while the first invoke is 'queued' sends nothing.",
  "evidence": "settings.tsx:76 (level follow), :108-109 (sending/saving), :122-126 (level-only save path), :178 (pick cleared only on applied), :215 (Save gate). src/hub/remote-v2/session-operations.ts:75 (invoke answered `status: \"queued\"`). guards.ts:31 (idleFence: session-busy while row.pending). Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 108,
  "quote": "  const sending = action.isPending || level.isPending || chain?.phase === 'waiting';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 108
  },
  "dedupe_key": "hub-panel-save-while-level-invoke-holds-slot",
  "global_id": "2026-12-20-branch-origin-main-r04#review-highload-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "sessionCommand sets row.pending without bumping the session version (commands.ts:16). So after a level-only save is answered 'queued', `sending` (settings.tsx:108) is false, the draft is not stale, and Save is enabled. A second Save gets 409 session-busy, which replaces level.data, so the first outcome is no longer followed. Minor; no signal against it."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-003",
  "reviewer": "review-highload",
  "severity": "minor",
  "problem": "Pattern: Part 0, a wait whose end depends on one producer of a state among several. A suspended queued config operation is recognised only when the config version moves (:166-174). The host also suspends queued items without moving it: on restart (host.ts:186), on an admission authority failure (:640), on close (:975) and on a controller generation change (:1451). That last one includes this same panel re-claiming control, in which case `leaseLost` stays false because `control.active` is true (:140). ConfigReceipt.status has no 'suspended', and the host emits only queue-changed for these, so the operation the panel follows stays 'queued'. If the operator reauthorizes the suspended item from the queue panel, the replacement runs under a new operation id (host.ts:1134-1148). Once it applies, the original reads 'queued', and the chain ends as 'superseded' with 'another configuration change applied first', although it was the operator's own change.",
  "impact": "Trigger: a chained save queued at idle on a busy session, followed by a serve restart, a re-claim of control or a session close. Outcome: the panel keeps 'Sent once the configuration change applies.' for a change that will not apply on its own, and names no outcome. The way out, 'Use current versions', is shown because those paths bump the session version, and it clears the chain. So this is a wrong pending notice, not a hang. After a reauthorization the end is named, but with the wrong cause.",
  "suggested_fix": "Follow the queue item as well as the operation: when the session's queue (already projected to the Hub) shows the chain's operation as 'suspended' or 'removed', end the chain with a 'suspended' outcome ('Not sent: the configuration change was suspended; reauthorize it and pick the level again'). Alternatively, end it on a controller lease id different from `waiting.leaseId` even while `control.active`. Add a case: a queued chained save, then a queue-changed suspension with no config-version move.",
  "evidence": "settings.tsx:140 (leaseLost needs !control.active), :166-174 (the only suspension detector). host.ts:186, :640, :975, :1451 (suspensions with no config-version move), :1134-1148 (reauthorization replaces the operation id). keryx ctx rg 'state = \"suspended\"|state: \"suspended\"' src/session/host.ts found the 5 sites; :734 is the config-move one already handled. Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 166,
  "quote": "  const moved = waiting !== null && record.config.configVersion > waiting.configVersion;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 166
  },
  "dedupe_key": "hub-panel-chain-blind-to-suspension-without-config-move",
  "global_id": "2026-12-20-branch-origin-main-r05#review-highload-w1:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root C; duplicate of review-architecture-w1:F-002. It adds the wrong-cause 'superseded' end after a reauthorization, which follows from the 'moved' effect reading the original operation."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-004",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "A queued read whose operation GET failed no longer counts as reading, so Save is re-enabled (settings.tsx:107-109). The read's invoke can still hold the Hub's pending slot. The follow failing says nothing about the machine having answered.",
  "impact": "Trigger: the operation GET fails while the read is queued, and the operator saves at once. Outcome: the save is refused 409 session-busy, and the error is shown. Nothing persists wrongly. Filed as a question: is offering 'Read again' and Save here intended, given the slot?",
  "suggested_fix": "If the slot matters, keep Save gated until a retry of the follow succeeds or a Hub event clears the pending operation. Otherwise leave it.",
  "evidence": "reasoning-in-force.ts:47 at head. settings.tsx:107-109. guards.ts:31 idleFence. The case 'a queued read whose operation cannot be followed is a failure' asserts Save enabled. Not executed.",
  "confidence": "low",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 47,
  "quote": "  const reading = action.isPending || (outcome?.status === 'queued' && !observed.error);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 47
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-highload-w1:F-004",
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern: Part E, a poison item with no dead-letter path, combined with Part 0, two sides of a queue diverging. The RR-201 fix closes the producer only on machines at head: host.ts:1165 refuses `queue-at-idle` for an entry whose busy policy is `reject`. The Hub invoke route still forwards such an invoke. session-operations.ts:64 checks `entry.busyPolicy === \"queue-at-idle\"` only for workspace commands, and :76 sends every other session-class invoke to the machine with the client's busy policy. A machine at any earlier version, main included (base 792e97a96 host.ts:1172 lowers `reasoning`, `model`, `connect.select`, `route.set` and `routing.configure` with `busyPolicy: request.busyPolicy === \"queue-at-idle\" ? \"queue-at-idle\" : \"reject\"`), queues it as a `config` item backed by the CommandInvoke. At head the Hub skips projecting that item (events.ts:154-155). It does so on every later event for the item too, because `existing` stays undefined. The machine admits a queued item only when the Hub delivers it (bridge.ts:829 is the only caller of host.admitQueued). The Hub drains only rows it has projected (queue.ts:16-17). The Hub's remove and reauthorize routes need the projected row as well. So the item can never be admitted, removed or reauthorized, yet the machine keeps counting it as pending and as the FIFO head.",
  "impact": "Trigger: a Hub at this head, a machine on an earlier release (any build from main), and a client of POST /commands/invoke that sends `reasoning`, `model` or a routing command with `busyPolicy: queue-at-idle` while a turn runs. The Hub accepts it, as the new Hub test itself shows: its invoke with `queue-at-idle` on a `reject` entry succeeds. No hub-web or terminal producer at head sends this, so the trigger is a non-UI API client or the unreleased round-4 panel. Outcome: the machine's queue holds an item the Hub never shows. Every later ConfigChange and config-class command is refused `busy` at idle (host.ts:707, `pendingQueueCount() > 0`). Every new direct turn is refused `busy` (host.ts:1069). Any message or config the Hub queues behind it is refused at admission, because it is not the machine's head (host.ts:1286), and the Hub keeps that item fenced with `admissionCommandId` set (queue.ts:17), with no retry. A serve restart only moves the hidden item to `suspended`. That frees new turns (:1069 counts only `queued`), but config changes stay refused at :707 for good, and host remove-queue refuses a suspended item (:1120). The operator cannot set the model, the level or routing from the Hub again, and the Hub queue looks empty. Before this round the same input froze the Hub's event stream. The fix makes events flow but leaves the session's work wedged. The new Hub test hides this: it emits an `applied` transition for the item at seq 8 that no real admission path can produce.",
  "suggested_fix": "Close the producer at the Hub for every machine version, using the host's rule: in session-operations.ts invoke, refuse with 409 session-busy (or invalid-arguments) when `b.busyPolicy === \"queue-at-idle\" && entry.busyPolicy !== \"queue-at-idle\"`, before line 76. Better still, move that predicate into one shared helper that host.ts:1165 also calls, so there is one rule and one implementation. For items an older machine already queued, give them a terminal path. Either project them as non-admittable rows that the Hub queue shows and the operator can remove, and let host remove-queue accept a `suspended` item, or have the host, on load, drop a queued `config` item whose persisted command name is not `reasoning`-compatible with a ConfigChange, emitting `queue-changed` removed. Replace the seq-8 `applied` emit in the Hub test with an assertion on what the Hub offers for that item: that it can be removed, or that the invoke is refused up front.",
  "evidence": "events.ts:149-156 at head (the skip, quoted). session-operations.ts:64 limits `queuedWorkspace` to `entry.mutationClass === \"workspace\"`, and :76 `sessionCommand(store.remote, machine(...), row, auth, operationId, \"invoke-command\", b)` forwards everything else. queue-replacement.network.test.ts at head: the `reasoning` entry has `busyPolicy:'reject'`, the invoke with `busyPolicy:'queue-at-idle'` returns success, and `await emit(8,{kind:'queue-changed',queueVersion:2,item:{...item,state:'applied',version:2}})`. bridge.ts:813-829: queued work is admitted only inside a Hub command. queue.ts:16-17: the Hub head comes from `remote_queue` rows. host.ts:84 `pendingQueueCount` counts queued and suspended. host.ts:707, :1069, :1120, :1286 as cited. Base 792e97a96 host.ts:1165-1172: the lowering keeps queue-at-idle. Derived from the code, not executed.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 154,
  "quote": "        const own = item.kind === \"message\" ? validateControl(\"MessageSubmit\", operation.request) : item.kind === \"config\" ? validateControl(\"ConfigChange\", operation.request) : validateControl(\"CommandInvoke\", operation.request);\n        if (own.ok) request = own.value;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 154
  },
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:154-155 (new skip: the item is never projected)",
    "src/hub/remote-v2/session-operations.ts:64 (busy-policy check limited to workspace commands)",
    "src/hub/remote-v2/session-operations.ts:76 (session-class invoke forwarded with the client's queue-at-idle)",
    "src/session/host.ts:1165 (the host gate: correct, but only on machines at head)",
    "src/hub/remote-v2/queue.ts:16-17 (Hub drain sees only projected rows)",
    "src/lib/hub-machine/bridge.ts:829 (the only path that admits a queued item)",
    "src/session/host.ts:707 (config refused busy while the hidden item is pending)",
    "src/session/host.ts:1069 (new turns refused while it is queued)",
    "src/session/host.ts:1286 (admission requires the machine's FIFO head)",
    "src/session/host.ts:1120 (remove-queue refuses a suspended item)",
    "src/hub/remote-v2/queue-replacement.network.test.ts:131 (test emits an applied transition no admission produces)"
   ],
   "enumeration_method": "Producers: `keryx ctx rg -n --all busyPolicy` over src/hub/remote-v2/commands.ts, session-operations.ts and sessions.ts (2 hits: sessions.ts:91, session-operations.ts:64), plus the panel and reasoning-in-force busyPolicy hits (settings.tsx:115 and reasoning-in-force.ts:54 both use the entry's policy or reject). Consumers: `keryx ctx rg -n --all \"admitQueued|authorizeQueued\"` over host.ts and bridge.ts (one admission path, bridge.ts:829). Fences: `keryx ctx rg -n --all \"pendingQueueCount\\(\\) > 0|state === \\\"suspended\\\"\\)\"` over host.ts (:707, :917, :943, :1106, :1236, :1286), with :1069 and :1120 read in the queue-mutation branch. Base lowering read from `git show 792e97a96:src/session/host.ts` at :1165-1172."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-highload-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "keryx review mutate --package $P --spec /private/tmp/claude-502/s/740852265146/scratchpad/verify-r5b/mutants-r5b.json --scratch tmp --timeout-ms 600000 --test \"cp <scratch>/verify-r5b.network.test.ts src/lib/hub-machine/ && GIT_TEMPLATE_DIR=$(mktemp -d) VERIFY_OBS=<scratch>/obs/run-$$.json bun test src/lib/hub-machine/verify-r5b.network.test.ts\" -> baseline (head 1a8ec58a9) exit 0 in 3521 ms; mutant V5B-OLD-MACHINE (deletes the host.ts:1165 queue-at-idle refusal, simulating a pre-T21 machine) killed, exit 1. Report: research-evidence/mutation-16.md. Probe, real Hub + real MachineBridge + real host, reasoning {effort:'low'} with busyPolicy queue-at-idle sent through POST /commands/invoke while a gated turn runs. Head control: Hub answers 200 status 'queued' (it forwards; session-operations.ts:64/:76), machine refuses rejected/busy, no queue-changed event, later turn succeeds, later idle `reasoning` applies (configVersion 2). Mutant: Hub 200 'queued'; machine emits queue-changed {kind:'config',state:'queued'}; Hub queue page stays [] (events.ts:154-155 skip); operation stays 'queued' after the turn ends and the session is idle; item never leaves 'queued' (no further queue-changed in the Hub's stored session events). Later turn: Hub admits, machine refuses ('The machine refused the message before starting it', run failed, provider requests stay 1; host.ts:1069). Hub DELETE /queue/<hidden id> -> 404 not-found 'Queue item not found'. Later idle `reasoning` (reject) -> rejected, errorCode 'forbidden', configVersion stays 1 (consistent with host.ts:707; the host's own reason code is not visible on the outcome). Restart/suspended/remove-queue leg (host.ts:1120) not executed.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root B; duplicate of review-architecture-w2:F-001. Confirmed by execution in verifier r5b, with a real Hub, bridge and host and a simulated pre-T21 machine; the restart leg was not executed. Its claims match the code: host remove-queue refuses a suspended item (host.ts:1120), pendingQueueCount counts it (host.ts:84), and config is refused at :707. The test line it cites (:131) does not exist; the faked applied emit is queue-replacement.network.test.ts:35."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-501",
  "reviewer": "review-layout",
  "severity": "info",
  "problem": "Outside the layout lens (owner: review-logic); recorded under round obligation 4. The card-expiry timer ends the waiting chain as 'config-expired' at the card's expiresAt, judged only from the receipt the panel last fetched. An allow-once sent shortly before the deadline is accepted by the Hub (config.ts checks expiry when the answer arrives) and moves the operation back to queued, but the panel learns that only on the next invalidation. If the timer fires inside that window, the chain is skipped although the change was confirmed. The host then applies the configuration change, and the level is never sent.",
  "impact": "Trigger: the operator answers 'Allow once' within roughly one Hub round trip of the card's deadline. Outcome: the model switch applies, the picked level is dropped, and the panel says 'Not sent: the configuration change was not confirmed before its card expired.', which is false. Save is enabled again while the configuration operation may still hold the session's pending slot. Recoverable by picking again, but the copy misleads. Not executed.",
  "suggested_fix": "On the timer, do what the superseded effect already does: refetch the operation and end the chain only when it still reads confirmation-required. Or do not end on expiry while the config Confirmation's answer is pending or has succeeded. Add a case: answer allow-once, keep the confirm POST unresolved past expiresAt, resolve it, apply, and assert the level follows.",
  "evidence": "Read at 1a8ec58a9. settings.tsx:154-162 (the timer effect keyed on waitingId and cardExpiresAt from `receipt?.confirmation`), :166-174 (the superseded effect refetches before ending, for the same race with a record that arrives first), :18-19 (Confirmation.answer refuses only after the browser's own deadline, so an answer can be in flight at expiry). Hub config.ts:30 (approval-expired is decided at the Hub when the answer arrives) and :35 (allow-once puts the receipt back to queued), cited from the round-4 findings, not re-read this round. The case 'a configuration card that expires unanswered' covers only the unanswered card. Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 160,
  "quote": "    const timer = setTimeout(() => end.current(waitingId, 'config-expired'), delay);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 160
  },
  "dedupe_key": "hub-panel-expiry-timer-races-inflight-allow",
  "global_id": "2026-12-20-branch-origin-main-r05#review-layout-w1:LY-501",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Case 'R5-A2' reproduces the claimed outcome: the timer ends the chain 'config-expired' after an accepted allow-once, the change applies, no level is sent, and the false 'not confirmed before its card expired' copy shows. The real-Hub run contradicts the finding's mechanism: the Hub does not move the operation back to queued; the GET keeps confirmation-required.",
   "verifier": "review-verifier"
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-502",
  "reviewer": "review-layout",
  "severity": "info",
  "problem": "Outside the layout lens (owner: review-ui-ux or review-logic); recorded under round obligation 4. acceptsLevel copies routing.validate, including its digest and profile clauses: `target.policyDigest === availability.policyDigest && target.capabilityDigest === availability.capabilityDigest` and `availability.profileIds.includes(...)`. When the routing availability the Hub serves carries other digests than record.config, every level is refused. The panel then shows the wrong cause. With a baseline or routing change, noSharedLevel says 'The selected models share no reasoning level. Change the baseline model or the routing candidates to save.', although no model choice can help. Without one, the selector lists only 'Keep current' and says nothing.",
  "impact": "Unverified reachability. The host refuses such a config anyway, so no wrong request is sent. The cost is copy that sends the operator to change models when the real cause is a digest or profile mismatch. I did not trace whether the Hub's /routing answer and the session record can disagree on digests in practice.",
  "suggested_fix": "Keep the mirror, but split the reason. When the digests or the profile do not match, show one notice such as 'The session's configuration is out of date; use current versions or refresh'. Keep noSharedLevel for the case where only the candidates' levels fail to intersect.",
  "evidence": "Read at 1a8ec58a9: settings.tsx:49-58 (acceptsLevel), :93-95 (target built from record.config digests, offered filtered by accepts), :103-105 (storedUnpublished and mustPick), :183 and :214 (noSharedLevel notice); src/session/routing.ts:16-21 (validate). The producer of RoutingAvailability digests on the Hub was not read. Not executed.",
  "confidence": "low",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 183,
  "quote": "  const noSharedLevel = mustPick && routing.data !== undefined && offered.length === 0;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 183
  },
  "dedupe_key": "hub-panel-digest-mismatch-reported-as-no-shared-level",
  "global_id": "2026-12-20-branch-origin-main-r05#review-layout-w1:LY-502",
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-001",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "The card expiry timer (settings.tsx:154-162) is cleared only when the config operation's receipt stops being `confirmation-required`. On the real Hub that does not happen when the operator answers the card. configConfirm (src/hub/remote-v2/config.ts:34-37) marks only the remote_confirmation row as consumed and queued. The operation GET (src/hub/remote-v2/index.ts:327) serves `operation.response`. The only writer of `operation.response` for a config operation is the machine's next config-receipt (src/hub/remote-v2/events.ts:90). The commands path states the same contract: 'only a native outcome changes the original operation's final disposition' (session-operations.ts:49-50). So after a successful Allow, the panel still holds the card receipt and the timer stays armed until the host's next receipt reaches the panel. If the operator allows near the deadline, the timer can fire before that receipt arrives. Delivery, host apply (host.ts:711 awaits commitManualModel for a baseline switch), the event and the 100 ms coalesced refetch all count against the deadline. The chain then ends 'config-expired', and the configuration change applies anyway. The test fixture hides this: its `confirm` sets the operation to 'queued' at once, so the GET stops returning the card the moment Allow is clicked.",
  "impact": "Trigger: a chained save (model switch plus a picked level). The operator clicks Allow a few hundred ms before card.expiresAt, or the host takes that long to apply the switch. Outcome: the panel shows 'Not sent: the configuration change was not confirmed before its card expired.' Then the configuration change applies, and the picked level is never sent. The operator was told the change was not confirmed, and it was. The level they picked is dropped. The case suite passes because the fixture's GET answers 'queued' after the confirm, which the Hub never does.",
  "suggested_fix": "Stop the expiry timer once this panel's answer to the card succeeded. Give Confirmation an `onAnswered` callback from the mutation's onSuccess, and keep the answered confirmationId in the chain (or in a ref). In the expiry effect, skip the timer when the card's confirmationId was answered. Fix the fixture so the operation GET keeps answering the card receipt after a confirm until the machine applies or rejects. Add a case: Allow succeeds, the card's expiresAt passes before the machine applies, then the change applies; expect the reasoning invoke and no 'Not sent' notice.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:154-162 (card from configStatus/receipt; the timer ends the chain at expiresAt). settings.tsx:75 (receipt = observed.data ?? action.data, the operation GET). Hub: config.ts:34-37 (configConfirm writes only remote_confirmation and returns pending.receipt as the POST answer); index.ts:319-327 (GET operations serves operation.response); events.ts:90 and :196 (updateOperation, written from a machine config-receipt); session-operations.ts:49-50 (same contract for commands). Host: host.ts:1103-1107 (confirm, then applyConfig); :711 (awaited commitManualModel before the receipt); :739 then :748 (receipt, then session-state). Fixture: remote-settings-reasoning.case.tsx `confirm: (body) => { configOp!.state = body.decision === 'deny' ? 'rejected' : 'queued'; ... }` with `operation: (operation) => Response.json(receiptOf(operation))`, and its comment 'An allowed card goes back to `queued` (Hub config.ts)', which describes the POST answer, not the operation GET.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 154,
  "quote": "const card = configStatus === 'confirmation-required' ? receipt?.confirmation ?? null : null;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 154
  },
  "dedupe_key": "panel-card-expiry-timer-survives-allow",
  "global_id": "2026-12-20-branch-origin-main-r05#review-logic-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub: the operation GET after an accepted allow-once reads 'confirmation-required exact-native-card', with expiresAt equal to the card's. Panel case 'R5-A2' (fake timers; mock GET keeps the card until the mock applies): '[A2] after expiresAt, before the receipt: expired notice = true' and '[A2] after apply: reasoning invokes = 0 ; applied shown = 1 ; expired notice = true'. Case 'R5-A2 control' (apply before expiry): reasoning invokes = 1.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root A2; duplicate of review-degradation-w1:F-001 and review-frontend-w2:FE5-001. Confirmed by execution (verifier r5). It is also right that the case fixture's confirm moves the operation to queued (remote-settings-reasoning.case.tsx:125), which the real Hub does not do. Rated minor while its duplicates are major; flagged."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-002",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "refusesCard classifies every 4xx except payload-conflict as 'the card can no longer be answered', and the panel ends the chain with 'confirm-refused' (settings.tsx:218-219). configConfirm first checks `version(row.record.version, body.expectedSessionVersion)` (config.ts:25), which fails 409 `stale-version` (guards.ts:22) whenever the session version moved after the panel's last record. That refusal leaves the confirmation row unconsumed and the operation where it was. The card stays on screen, `allowed` is still true (Confirmation does not compare session versions), and a second click succeeds. The chain is already 'skipped' by then, so the change applies and the level is never sent.",
  "impact": "Trigger: a model switch with a picked level on a busy session. The host cards it at once (host.ts:705 runs before the busy check at :707). The run ends, which moves the session version, and the operator clicks Allow before the panel has refetched the record. Outcome: 'Not sent: the Hub refused the answer to the configuration card.' The operator clicks Allow again, the configuration change applies, and the pick is dropped, with copy that says the Hub refused. This is a narrow race, but the new code exists to tell final refusals from recoverable ones, and this one is misclassified.",
  "suggested_fix": "Treat `stale-version` like `payload-conflict`: not final for the card. The answer can be resent once the record refreshes, and a real expiry is still caught by the timer and by 409 `approval-expired`. Final refusals are approval-expired, stale-reference, session-closed, forbidden and candidate-unavailable. Add a case where the first confirm answers 409 stale-version and the second answers queued, then the change applies; expect the reasoning invoke.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:69 (refusesCard), :218-219 (onRefused ends the chain), :18-19 (Confirmation: allowed ignores the session version; it sends expectedSessionVersion: record.version). Hub config.ts:25 (version check first), :28-31 (the other refusals), guards.ts:22 (`fail(409, \"stale-version\", ...)`). host.ts:705-709 (card before the busy check, so a card can be issued while a run is active).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const refusesCard = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== 'payload-conflict';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 69
  },
  "dedupe_key": "panel-card-refusal-stale-version-taken-as-final",
  "global_id": "2026-12-20-branch-origin-main-r05#review-logic-w1:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub: 409 stale-version on /config/confirm leaves 'consumed false operation confirmation-required', and the next answer is 200. Panel case 'R5-A1 ... 409 stale-version': the first answer is refused, the Allow once button stays enabled, the second answer is accepted and the change applies. Result: 'reasoning invokes = 0 ; refused notice = true'.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root A1, the stale-version leg; duplicate of review-highload-w1:F-001 and review-frontend-w1:F-501. Confirmed by execution in verifier r5. Rated minor while its duplicates are major. That disagreement is flagged for the operator, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-003",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "acceptsLevel mirrors the whole of routing.validate. That is right for the offered set, but it also fails every level when the draft breaks validate for a reason that has nothing to do with levels: the fallback no longer among the routing candidates, an unavailable or reasoned candidate, an unlisted profile, or digest drift. With configChanges true, `storedUnpublished` becomes true, `offered` is empty, `mustPick` is true and `noSharedLevel` is true. The panel disables Save and says 'The selected models share no reasoning level. Change the baseline model or the routing candidates to save.' The models may share levels; the level is not what is wrong. Before this round, offeredByAll checked levels only, the save went out, and the host's candidate-unavailable refusal was shown as a receipt.",
  "impact": "Trigger: record routing candidateIds ['local'] with fallback 'local'. In 'Allowed routing candidates' the operator selects only 'other' and leaves the fallback select alone. local and other both publish none and high. Outcome: the selector shows only the empty option, Save is disabled, and the notice says the models share no level. The operator is sent to change models, when the fix is the fallback. The block itself is right (host validate would refuse), but the stated reason is wrong.",
  "suggested_fix": "Split the predicate. Compute the level-independent part of validate once: digests, profile listed, baseline and every routing candidate listed, available and with reason none, fallback included in candidateIds. When that part fails, show its own notice (for example 'The fallback must be one of the routing candidates' or 'A selected model is unavailable'), and do not enter mustPick or noSharedLevel. Apply the level test (`reasoningEfforts.includes`) only when the structural part passes. Add a case with the fallback deselected: expect the structural notice and not noSharedLevel.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:49-58 (acceptsLevel includes `target.routing.candidateIds.includes(target.routing.fallbackCandidateId)` and the digest and profile terms); :95 (offered filtered by accepts); :103-105 (storedUnpublished, carried, mustPick); :183 (noSharedLevel = mustPick && offered.length === 0); :214 (the notice); :210-211 (the candidates and fallback selects are independent, and nothing re-points the fallback). routing.ts:16-21 (validate, the same terms). remote.en.ts noSharedLevel copy.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 103,
  "quote": "const storedUnpublished = configChanges && !accepts(stored);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 103
  },
  "dedupe_key": "panel-structural-validate-failure-blamed-on-levels",
  "global_id": "2026-12-20-branch-origin-main-r05#review-logic-w1:F-003",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same runs as UX-201. In 'R5-B2', the trigger the finding names (select only 'other' in Allowed routing candidates, leave the fallback 'local') shows 'The selected models share no reasoning level. Change the baseline model or the routing candidates to save.' with Save disabled, although local and other both publish none and high (control case).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root D (a non-level validate failure is reported as a level problem). acceptsLevel ANDs digests, profile, availability and fallback membership with the level term. A fallback outside the routing set empties offered and shows noSharedLevel. Confirmed by execution (verifier r5, R5-B2)."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The RR-201 fix has two halves. The host half (host.ts:1165) protects only machines at this head. The Hub half (events.ts:149-156) is written for 'a machine before that fix', and for that machine it only moves the failure. The Hub still admits a session-class invoke with busyPolicy queue-at-idle whose catalogue entry is reject: session-operations.ts:64-65 checks entry.busyPolicy only for workspace commands, and :76 forwards the invoke. The new queue-replacement test shows the Hub answering such a `reasoning` invoke with 200 while the session is busy. An unupgraded host (base 792e97a96 host.ts:1172 and :659) lowers the invoke and queues it as a `config` item. The Hub now skips projecting that item (events.ts:154-155) but keeps the cursor moving. Queued work on the host is admitted only through a Hub delivery: drainSessionQueue picks the head from the Hub's own remote_queue rows (queue.ts:16-17). The host admits only its own head among queued and suspended items (host.ts:1286, the same at base 792e97a96:1230). The skipped item stays first on the host and is never delivered. Every later queued item that the Hub does project gets an admission the host refuses with `forbidden`. queue-retry.ts:29-35 treats that refusal as non-retryable and keeps admissionCommandId, so drainSessionQueue stops at that row for good (queue.ts:17). The operator cannot remove the blocking item: it is not in the Hub queue page (read-model.ts:73), and Hub remove and reauthorize need a remote_queue row (session-operations.ts:19). The new test models a sequence this code cannot produce. It emits queue-changed `applied` for the skipped item (queue-replacement.network.test.ts:131), but only a Hub admission of a projected row can make the machine apply a queued item.",
  "impact": "Trigger: a Hub at this head, a machine at origin/main or any commit before 1a8ec58a9, and a client that invokes `reasoning`, `model`, `connect.select`, `route.set` or `routing.configure` with busyPolicy queue-at-idle while a turn runs. The new panel sends `reject`, so the client is an API client, or a tab still running a panel built from this branch's earlier commits. Outcome: the Hub reports the operation `queued` and shows an empty queue. Each message or configuration change queued on that session afterwards is never admitted. Each one stops behind an item that no Hub surface lists or can remove, and a serve restart only suspends that item (still a fence). Immediate idle messages still run. Before this round, the same trigger froze the whole Hub projection, so this is narrower than base, but the change written for the old-machine case leaves that case with a session whose queue cannot drain. Read from the code; not executed.",
  "suggested_fix": "Refuse the shape at the Hub, where every machine version is covered. In session-operations.ts invoke, before sessionCommand, refuse a request whose busyPolicy is queue-at-idle when entry.busyPolicy is not queue-at-idle, with 409 session-busy. This mirrors host.ts:1165, so an unupgraded machine never receives it. In queue-replacement.network.test.ts, replace the emitted `applied` transition with an assertion that the Hub refuses the invoke. Keep the projection skip for items an older machine queued before the Hub was upgraded. If those must also be recoverable, project them with their CommandInvoke so the operator can remove them from the Hub.",
  "evidence": "Read at 1a8ec58a9, not executed. Hub admission: src/hub/remote-v2/session-operations.ts:63-65 (queuedWorkspace requires mutationClass workspace; otherwise only entry.states is checked, and `reasoning` lists busy), :76 (sessionCommand forwards the invoke as sent). Base host behaviour: `git show 792e97a96:src/session/host.ts` lines 1172 (`busyPolicy: request.busyPolicy === \"queue-at-idle\" ? \"queue-at-idle\" : \"reject\"`) and 659 (`queuedItem = addQueue(operation, \"config\", null, null)`). The round-4 verifier observed the same on 343ccb591 (prior RR-201 verification: outcome 'queued', item never projected). Hub skip: events.ts:149-156 and :163 (cursor and queueVersion still advance). Delivery: queue.ts:16-17 (head from Hub rows only; returns while head.admissionCommandId is set). Host admission: host.ts:1286 (`queueItems.filter((entry) => entry.state === \"queued\" || entry.state === \"suspended\").sort(...)[0] !== item` gives rejected()), and host.ts:1281-1282 (rejected kind reauthorize-queue, reason forbidden). Retry: queue-retry.ts:5 (`forbidden` is a known refusal), :29 (retryable only for command-expired, machine-offline, stale-reference), :32-35 (non-retryable keeps admissionCommandId). Visibility: read-model.ts:73 (queue page lists remote_queue rows only), session-operations.ts:19 (queue mutations 404 without a row). Test: queue-replacement.network.test.ts:127 (Hub accepts the queue-at-idle `reasoning` invoke on a busy session), :131 (emits `applied` for the skipped item). Base Hub: `git show 792e97a96:src/hub/remote-v2/events.ts` refused the same frame, which froze the projection (the RR-201 outcome).",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 154,
  "quote": "const own = item.kind === \"message\" ? validateControl(\"MessageSubmit\", operation.request) : item.kind === \"config\" ? validateControl(\"ConfigChange\", operation.request) : validateControl(\"CommandInvoke\", operation.request);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 154
  },
  "dedupe_key": "hub-skips-old-machine-queued-config-command-invisible-queue-fence",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:149-156 (new: the item of an older machine is skipped, the cursor moves)",
    "src/hub/remote-v2/session-operations.ts:64-65,76 (Hub admits and forwards a queue-at-idle invoke of a reject entry; the producer gate that is missing)",
    "src/session/host.ts:1165 (new host refusal; covers only machines at this head)",
    "792e97a96:src/session/host.ts:1172 and :659 (unupgraded host lowers and queues the invoke as a config item)",
    "src/hub/remote-v2/queue.ts:16-17 (delivery head comes from Hub rows only)",
    "src/session/host.ts:1286 (host admits only its own head; same at base :1230)",
    "src/hub/remote-v2/queue-retry.ts:29-35 (forbidden is non-retryable; the fence is kept)",
    "src/hub/remote-v2/read-model.ts:73 and session-operations.ts:19 (the skipped item cannot be listed or removed)",
    "src/hub/remote-v2/queue-replacement.network.test.ts:131 (pins an applied transition no admission can reach)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n queue-at-idle src apps/hub-web/src` (non-test, non-generated): every producer and gate of a queue-at-idle invoke. In-repo producers send the entry's policy: settings.tsx:115, settings.tsx:244 (Commands), reasoning-in-force.ts:54 and terminal-adapter.ts:255 send reject. The only Hub gate is session-operations.ts:64, for workspace commands only. `keryx ctx rg --all -n remote_queue src/hub/remote-v2` (28 hits, 11 files): every reader that selects, lists or mutates a queue row. queue.ts:16 is the only delivery selector, read-model.ts:73 the only listing, and session-operations.ts:19 the only mutation lookup. Base behaviour comes from `git show 792e97a96:src/session/host.ts`, searched for the lowering and addQueue lines."
  },
  "degradation_class": "behaviour-delta",
  "global_id": "2026-12-20-branch-origin-main-r05#review-logic-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root B; duplicate of review-architecture-w2:F-001. Its account of the fence is the accurate one: forbidden is non-retryable and admissionCommandId is kept (queue-retry.ts:29-35, queue.ts:17). The fix (refuse at session-operations.ts beside :64, mirroring host.ts:1165) carries out the owner's T21 rule at the boundary every machine version sits behind."
  },
  "source": "internal"
 },
 {
  "id": "review-performance-w1:F-001",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "Class siblings of review-performance-w1:F-001, left as they were. The configuration-change follow in Settings, `useAppliedReceipt(record, action.data)`, and the Commands panel follow, `useAppliedReceipt(record,action.data)`, pass no settled predicate. After the operation is applied or rejected, each operation-kind invalidation batch for the session refetches GET /operations/<id>, although the answer cannot change any more. The level follow on the next line now settles (terminalOutcome), as do reasoning-in-force.ts:40, session-workspace.tsx:165 and sessions.tsx:623. The new save-chain code needs the config follow only while a chain waits: `followed`, the superseded refetch and the follow-failed end all act only while the receipt is not applied, and configFailed ends the chain on rejected. So a predicate is now safe to add.",
  "impact": "Hot path: each coalesced 100 ms Hub invalidation batch for the session (remote-hooks.ts:80-94). During a running turn that is up to about 10 batches a second. Settings stays mounted in the session workspace. After any configuration save, and after any Commands invoke, the tab keeps issuing one redundant GET per batch per finished operation for the life of the panel. Small per request and not an outage. It predates this branch and the lines are unchanged in this delta, so it is info under performance law 2, to be tracked separately. Reasoned count, not measured.",
  "suggested_fix": "Give both follows a terminal predicate. Config: `useAppliedReceipt(record, action.data, (r) => r.status === 'applied' || r.status === 'rejected')`. The chain's ready check reads the cached applied receipt, and the superseded effect calls observed.refetch explicitly, which still works on a disabled query. Commands: reuse sessions.tsx's `isSettled`. Optionally extend the 'a finished level operation is not read again' case to /operations/config-op.",
  "evidence": "Read at 1a8ec58a9: settings.tsx:75 (config follow, no third argument), settings.tsx:76 (level follow with terminalOutcome), settings.tsx:230 (Commands panel `observed=useAppliedReceipt(record,action.data)`), settings.tsx:134-174 (the chain reads configStatus/observed only while `waiting` is set), remote-hooks.ts:160-175 (enabled while `!settled(latest)`). Enumeration: `keryx ctx rg -n --all 'useAppliedReceipt|...' apps/hub-web/src src --glob '!*.test.*'` gives 5 call sites: settings.tsx:75, :76 and :230, reasoning-in-force.ts:40, session-workspace.tsx:165 and sessions.tsx:623. Three settle and two do not. Both non-settling lines are context lines in slice-01, unchanged by this delta. Not executed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 75,
  "quote": "const observed = useAppliedReceipt(record, action.data); const receipt = observed.data ?? action.data;",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 75
  },
  "dedupe_key": "hub-web-config-and-commands-operation-follow-never-settles",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:75 (config follow, no settled, pre-existing)",
    "apps/hub-web/src/features/remote/settings.tsx:230 (Commands panel follow, no settled, pre-existing)",
    "apps/hub-web/src/features/remote/settings.tsx:76 (level follow, settles: fixed this round)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:40 (settles)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:165 (settles)",
    "apps/hub-web/src/features/remote/sessions.tsx:623 (settles)"
   ],
   "enumeration_method": "keryx ctx rg -n --all for useAppliedReceipt over apps/hub-web/src and src, excluding tests and generated files: 5 call sites in 4 files, each read for its third argument."
  },
  "degradation_class": "performance",
  "global_id": "2026-12-20-branch-origin-main-r05#review-performance-w1:F-001",
  "source": "internal"
 },
 {
  "id": "review-performance-w2:F-001",
  "reviewer": "review-performance",
  "severity": "minor",
  "problem": "The round-4 fix settles the reasoning-level follow on applied, rejected and recovery-required. It still follows a `reasoning` outcome that sits at confirmation-required after its card can no longer be answered. On the Hub, a command card's outcome changes only through POST confirm (session-operations.ts:47 sets it to queued). That call is refused for an expired card (:38 approval-expired), a moved config version (:39) and a changed binding or catalogue (:37, :43). Nothing else rewrites the outcome, and the host has no expiry re-receipt. The panel ends its own save chain when the config card expires (settings.tsx:153-162) but has no counterpart for the level card. level.data is reset only by the next save (settings.tsx:128), so useAppliedReceipt keeps its query enabled.",
  "impact": "Trigger: on a metered session the operator picks a level, the `reasoning` command asks a card, and the operator lets it expire (120 s) or another change moves the config version first. Outcome: every later operation-kind invalidation batch of the session (coalesced 100 ms; up to about 10 per second while a turn streams) refetches GET /operations/<level-op>, whose answer can no longer change, until the next save. Settings stays mounted in a hidden tab, and the cost is multiplied by open tabs. Narrower than round 4: the common applied and rejected outcomes now settle. Reasoned count, not measured.",
  "suggested_fix": "Treat a card that can no longer be answered as settled, for example: outcome.status === 'applied' || outcome.status === 'rejected' || outcome.status === 'recovery-required' || (outcome.status === 'confirmation-required' && outcome.confirmation !== null && Date.parse(outcome.confirmation.expiresAt) <= Date.now()). The predicate is evaluated on render, so the first render after expiry disables the query. Optionally call level.reset() when the chain ends. Add a case to remote-settings-reasoning.case.tsx: a level invoke answered confirmation-required with an expiresAt a few ms ahead, then Hub invalidations, then assert no further GET of that operation.",
  "evidence": "Read at head 1a8ec58a9 (worktree at head). settings.tsx:70 (terminalOutcome), :76 (level follow uses it), :128 (only level.reset), :153-162 (expiry timer for the config card only), :226 (the level card is rendered while chain.phase is sent). remote-hooks.ts:160-175: enabled = !!initial?.operationId && !(latest && settled?.(latest)). session-operations.ts:34-48 (confirm refusals at :37, :38, :39 and :43; the only outcome rewrite at :47). `keryx ctx rg -n --all 'decisionTtlMs|approval-expired' src/session/host.ts`: no expiry re-receipt. Siblings: `keryx ctx rg -n --all 'useAppliedReceipt\\(' apps/hub-web/src` finds settings.tsx:75 (config follow, no settled argument, pre-existing on main), settings.tsx:230 (Commands panel, pre-existing), settings.tsx:76 (this one), reasoning-in-force.ts:40, session-workspace.tsx:165 and sessions.tsx:623 (all settle). Not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 70,
  "quote": "const terminalOutcome = (outcome: Control['CommandOutcome']) => outcome.status === 'applied' || outcome.status === 'rejected' || outcome.status === 'recovery-required';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 70
  },
  "dedupe_key": "hub-web-level-operation-follow-never-settles",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:70 (terminalOutcome: no case for a card that can no longer be answered)",
    "apps/hub-web/src/features/remote/settings.tsx:76 (level follow)",
    "apps/hub-web/src/features/remote/settings.tsx:75 (config follow, no settled argument, pre-existing)",
    "apps/hub-web/src/features/remote/settings.tsx:230 (Commands panel follow, pre-existing)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:40 (settles)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:165 (settles)",
    "apps/hub-web/src/features/remote/sessions.tsx:623 (settles)"
   ],
   "enumeration_method": "keryx ctx rg -n --all 'useAppliedReceipt\\(' apps/hub-web/src, each call read for its third argument; Hub writers of a command outcome read in session-operations.ts:34-48."
  },
  "degradation_class": "performance",
  "global_id": "2026-12-20-branch-origin-main-r04#review-performance-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "terminalOutcome (settings.tsx:70) does not settle a level outcome whose card can no longer be answered, and only POST confirm moves a command card's outcome (session-operations.ts:47). Minor; reasoned cost, no signal against it."
  },
  "source": "internal"
 },
 {
  "id": "review-regression-w2:RR-301",
  "reviewer": "review-regression",
  "severity": "major",
  "problem": "The RR-201 change to the queue-changed branch of src/hub/remote-v2/events.ts (lines 149-156) has a gap. When an item's stored request is not of the item's own kind, the Hub now writes no remote_queue row and only moves queueVersion. That is the case of a `config` item that an older machine (one without the host.ts:1165 refusal; origin/main lowers and queues the same way at its host.ts:1169-1172) built from a `reasoning`, `model`, `route.set`, `routing.configure` or `connect.select` CommandInvoke sent with queue-at-idle. The host still holds the item. Every exit from the host queue goes through the Hub row the skip never writes. drainSessionQueue reads only remote_queue (queue.ts:16-19). Remove and reauthorize fail with 404 when the row is missing (session-operations.ts:19). admitQueued is driven only by a Hub delivery (bridge.ts:829). The item therefore stays in the host queue forever. While it is `queued`, host.ts:1069 refuses every Hub-admitted turn as busy. After a serve restart it is `suspended`. pendingQueueCount (host.ts:84) then still counts it, so a direct config change and a lowered `reasoning`/`model` command at idle are refused busy (host.ts:707). Any item queued after it is refused at admission, because it heads the FIFO in admitQueued (host.ts:1286). The Hub keeps accepting such an invoke: its invoke route compares the request's busy policy with the entry's only for workspace commands (session-operations.ts:64). The new comment and the queue-replacement test claim the session recovers ('the session keeps taking events'). Events do arrive, but the session cannot take work. The test fakes the machine's `applied` queue event, which a real machine never sends for this item.",
  "impact": "Trigger: a Hub at this head and a machine on origin/main (or on any build before host.ts:1165), with an API client. The client POSTs /commands/invoke `reasoning` (or `model`, or a routing command) with busyPolicy queue-at-idle while a turn runs. The Hub admits it: session-operations.ts:56-77 does not refuse queue-at-idle for an entry whose busyPolicy is 'reject'. A second trigger is a session that recovers from an RR-201 freeze once the Hub is upgraded, because the replayed frame is now skipped. Outcome: the Hub shows an empty queue, and the host queue holds an item nobody can remove. Until a serve restart, every message the Hub admits is refused with session-busy. After the restart, every config change, `reasoning` or `model` command and queued message or goal is refused or never admitted. There is no operator action in the Hub UI that clears it. Base behaviour for the same input was worse: the Hub refused every later session event. So this is the RR-201 recovery claim not holding for older machines, rather than a break of a path that worked. Read from code, not executed.",
  "suggested_fix": "Close the gap on the Hub, which every machine version sits behind. In session-operations.ts invoke, refuse `b.busyPolicy === 'queue-at-idle' && entry.busyPolicy !== 'queue-at-idle'` with 409 session-busy before sessionCommand, mirroring host.ts:1165. No machine then receives the input, whatever its version. For an item already persisted, keep it visible and removable instead of dropping it. For example, write the row with the CommandInvoke request and let queueMutation remove a config row whose request is a CommandInvoke. Or have the host at head settle such an item on restore: a `config` item whose configCommandNames entry is a config-class command becomes `rejected`, with a rejected command outcome. Then reword the events.ts comment and the test name. Add a bridge or queue-replacement case that uses a real host queue item, not a faked `applied` event, and asserts that a later message is admitted.",
  "evidence": "Read at 1a8ec58a9, not executed (read-only lane). src/hub/remote-v2/events.ts:149-163: no row when `own.ok` is false; queueVersion still moves. src/hub/remote-v2/queue.ts:12-19: drainSessionQueue takes its head from remote_queue only. src/hub/remote-v2/session-operations.ts:19: `if (!q || q.sessionId !== row.record.sessionId) fail(404, \"not-found\", \"Queue item not found\")`. session-operations.ts:64: busyPolicy against entry.busyPolicy only inside `queuedWorkspace`. src/lib/hub-machine/bridge.ts:829: the only admitQueued caller, on a Hub frame. src/session/host.ts:84: pendingQueueCount counts queued and suspended. :707: busy refusal or queueing while pendingQueueCount() > 0. :1069: FIFO refusal of a turn while any item is `queued`. :1286: admitQueued refuses unless the item is the FIFO head among queued and suspended. Base: `git show origin/main:src/session/host.ts` has the same pendingQueueCount (:84), FIFO (:1020) and lowering with queue-at-idle intact (:1169-1172). That is the older machine's behaviour. queue-replacement.network.test.ts (new case) emits `{...item,state:'applied'}` from the fake peer, a transition the host never makes for an item it was never asked to admit. Restart suspends queued items: host.test.ts comment 'The restart suspends every queued item.' The Hub-UI remedy is inferred from session-operations.ts:19. Local CLI remedies were not checked.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 154,
  "quote": "const own = item.kind === \"message\" ? validateControl(\"MessageSubmit\", operation.request)",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 154
  },
  "dedupe_key": "hub-skipped-queue-item-wedges-host-fifo",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:154-156 (changed: the item is not projected)",
    "src/hub/remote-v2/session-operations.ts:64 (Hub invoke: busy policy checked against the entry only for workspace commands; the gap that lets the input reach an older machine)",
    "src/hub/remote-v2/session-operations.ts:19 (remove/reauthorize need the missing row: 404)",
    "src/hub/remote-v2/queue.ts:16-19 (drain reads only remote_queue: never delivered)",
    "src/session/host.ts:1069 (a queued stuck item refuses every Hub-admitted turn)",
    "src/session/host.ts:707 (pendingQueueCount includes it: config and lowered commands refused busy)",
    "src/session/host.ts:1286 (admitQueued FIFO head: every later queued item refused)",
    "src/session/host.ts:1165 (head host refuses the input; checked, not affected for machines at head)"
   ],
   "enumeration_method": "Every exit from a host queue item: `keryx ctx rg --all -n \"admitQueued|admissionCommandId\" src` (11 files; host.ts:1277 admitQueued is called only from bridge.ts:829 on a Hub delivery, and the Hub delivers only from remote_queue in queue.ts) and the host's queue mutations read in full (host.ts:1110-1158: remove and reauthorize arrive only as Hub operations, which session-operations.ts:14-31 gates on the remote_queue row). Producers of the input: `keryx ctx rg --all -n busyPolicy src apps/hub-web/src scripts` (non-test). In-repo producers send the entry's own policy or 'reject'. Only an API client through the Hub invoke route can send queue-at-idle for a 'reject' entry."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r05#review-regression-w2:RR-301",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root B; duplicate of review-architecture-w2:F-001. Its claims match the code at head and at 792e97a96. Framed as the RR-201 recovery claim not holding for older machines, which is accurate."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-001",
  "reviewer": "review-testing-practices",
  "severity": "major",
  "problem": "tdd-workflow Rule 5 ('A unit test uses no real network and no wall-clock time; fake both'). The new case 'a configuration card that expires unanswered ends the wait…' gives the config card an expiresAt 300 ms after the real Date.now(). The panel then arms a real setTimeout for the remaining time (settings.tsx:158-160). The case waits for the outcome text with findByText and a raised timeout of 3000 ms. The assertion therefore depends on real time passing: the case spends at least 300 ms of wall clock, and its pass depends on the timer firing inside 3000 ms. Fake timers would set the expiry and advance the clock deterministically. The same file already uses a fixed far-future expiry for the level card (line 433), and other hub-web cases use vi.useFakeTimers (remote-controller.case.tsx:14).",
  "impact": "The case is not deterministic in time. It is slow by construction, and under CI load it races the 3000 ms ceiling instead of a state. The raised timeout is the shape Rule 7 rejects as a fix for a flake. The T20 brief asked for every wait in this file to become deterministic, and this new case brings wall-clock time back into it. The rule table rates this major ('Real network or wall-clock dependence in a unit test (Rule 5)', when a time-based assertion is reachable).",
  "suggested_fix": "Drive the expiry with a faked clock. Call vi.useFakeTimers({ shouldAdvanceTime: true }) (or toFake: ['setTimeout','clearTimeout','Date']) before renderPanel, and keep the default inAMinute expiry. After chainedSave(), call `await act(async () => { vi.advanceTimersByTime(60_000); })`, then assert the 'Not sent: … before its card expired.' text with the default findByText timeout, and call vi.useRealTimers() in a finally block. An alternative that needs no fake timers: answer the card with an expiresAt already in the past, so the panel's timer fires with delay 0, and keep the 'expires while waiting' path for the fake-timer variant. Drop the { timeout: 3000 } option in both cases.",
  "evidence": "Read at head 1a8ec58a9 (worktree identical for apps/hub-web): remote-settings-reasoning.case.tsx:232 (expiry 300 ms after the real clock), :237 (`findByText('Not sent: the configuration change was not confirmed before its card expired.', {}, { timeout: 3000 })`). The production timer is settings.tsx:156-162 (`const delay = Math.max(0, Date.parse(cardExpiresAt) - Date.now()); … setTimeout(() => end.current(waitingId, 'config-expired'), delay)`). Rule table: .metaproject/rules/core/tdd-workflow.mdc, row 'Real network or wall-clock dependence in a unit test (Rule 5) | a real call or a time-based assertion is reachable | major | a faked clock or a mocked boundary'. Not executed (read-only lane).",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": 232,
  "quote": "hub.cardExpiresAt = () => new Date(Date.now() + 300).toISOString();",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 232
  },
  "dedupe_key": "hub-web-card-expiry-case-on-wall-clock",
  "class_scope": {
   "sites": [
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:232 (card expiry set 300 ms after the real clock)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:237 (findByText with a raised 3000 ms timeout waiting for the real timer)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:45 (inAMinute: the default card expiry is read from the real clock; no assertion depends on time passing, so it is checked and not a member)",
    "apps/hub-web/tests/session-workspace.case.tsx (no wall-clock use after the r4 fix; checked, not a member)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"Date\\.now|setTimeout|timeout:|useFakeTimers|setSystemTime\" apps/hub-web/tests/remote-settings-reasoning.case.tsx apps/hub-web/tests/session-workspace.case.tsx`: 3 matches (lines 45, 232, 237), all in the first file. No fake-timer call exists in either file."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The case at remote-settings-reasoning.case.tsx:232-237 uses a real 300 ms expiry and a raised 3000 ms findByText timeout. tdd-workflow.mdc rule 5 (line 20) forbids wall-clock time in a unit test, and its table (line 33) rates that major. The T20 brief asked for deterministic waits, and verifier r5 drove the same path with fake timers, so the fix is feasible. Not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-002",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "This gate is unpinned: no fixture builds the input that separates it from the condition beside it. The follow-up now marks the chain 'skipped' with end 'not-sent' when sendLevel returns false (settings.tsx:150-151), and is no longer marked 'sent' before the send. sendLevel returns false when the binding is gone, the catalogue is missing, or the catalogue has no available `reasoning` entry (settings.tsx:112). Only the last of these is reachable once `ready` holds: a switch whose new catalogue no longer offers `reasoning`. No case drives it. Every catalogue in the file is catalogueWith(...), and its `reasoning` entry is always 'available'. The copy key levelSkippedNotSent ('Not sent: the panel could not send the reasoning command.') is asserted nowhere in apps/hub-web/tests. The same branch in save() (settings.tsx:125) cannot be reached: save() returns early on the same conditions (settings.tsx:120), so M5-HUB-7 is listed as equivalent.",
  "impact": "This end was named in the T20 brief ('`sendLevel` cannot send. Do not mark the level 'sent' before it is sent.') as the sibling FE4-001 found. If it regresses to marking the chain 'sent' when nothing was sent, the panel shows the level step as sent, with an empty ActionFeedback, for a command that never left. The suite stays green.",
  "suggested_fix": "Add a case: chainedSave(), allow the card, then answer the catalogue with an entry list whose `reasoning` has availability 'unavailable' (or that lacks it) before machineApplies() and show(advanced(...)). Assert 'Not sent: the panel could not send the reasoning command.', no `reasoning` invoke, and Save enabled.",
  "evidence": "settings.tsx:112, :120, :125, :150-151 at head. `keryx ctx rg -n --all \"could not send|availability: 'unavailable'|reasoningEntry\" apps/hub-web/tests`: no match in remote-settings-reasoning.case.tsx. catalogueWith at case file :28-33 marks both entries 'available'. Mutant M5-HUB-6. Not run.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 150,
  "quote": "const sent = followUp.current(waiting.level, record.version, record.config.configVersion);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 150
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Test gap: the not-sent end at settings.tsx:150-151 has no fixture with an unavailable reasoning entry after the switch. A test gap stays as reported."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "acceptsLevel was added in answer to root 3 (architecture-w1:F-001) and is documented as 'the same test as routing.validate'. Five of its terms are unpinned: no fixture builds the input that separates any of them from the terms beside it. These are candidate.available, candidate.reason === 'none', both digest equalities, profileIds.includes(profileId), and candidateIds.includes(fallbackCandidateId). Every routing candidate in the case file comes from candidate(...), which hard-codes available: true and reason: 'none' (case file :35-36). availability(...) always carries policyDigest and capabilityDigest 'a'.repeat(64) and profileIds ['default'], and these equal sessionFixture's own (remote-fixtures.ts:4, profileId 'default'). Every routing set lists its fallback among its candidates. Only reasoningEfforts.includes, candidateIds.every, the baseline term and the unknown-candidate case decide a test.",
  "impact": "The brief required the mirror to be exact ('Mirror routing.validate exactly'), and the selector's offered set depends on it. If a term is dropped, the panel offers a level for a configuration the host refuses (an unavailable routing candidate, a fallback outside the set). That reopens root 3's half-applied save. Every case stays green.",
  "suggested_fix": "Add a table case over acceptsLevel (it is exported) or over the selector. Use one routing candidate with available false, one with reason other than 'none', an availability whose policyDigest differs from the record's, a profileId missing from profileIds, and a fallback outside candidateIds. Assert in each that the level is not offered, and keep a control row where it is.",
  "evidence": "settings.tsx:49-58 at head; src/session/routing.ts:12-21 (the producer it copies; every term matches). Case file :35-38 (candidate/availability builders), :462 and :513 (routing sets, each listing its fallback). remote-fixtures.ts:4 (profileId 'default', fallbackCandidateId 'local', candidateIds ['local']). `keryx ctx rg` for 'available: false|reason: ' over the case file: only the catalogue entries' reason fields. Mutants M5-HUB-11..15. Not run.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 53,
  "quote": "return target.policyDigest === availability.policyDigest && target.capabilityDigest === availability.capabilityDigest",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 53
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Test gap on acceptsLevel's non-level terms. It is related to Root D (the same terms cause the misleading copy) but stands as a separate test obligation."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-004",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The predicate that turns a refused card answer into the 'confirm-refused' end (added for root 1) is driven by one input only: 409 approval-expired (case file :249). Two terms are unpinned: the payload-conflict exclusion ('a conflict over an answer already given does not' end the wait) and the < 500 bound (a 5xx answer leaves the wait). No fixture answers /config/confirm with payload-conflict or with a 5xx. Replacing the whole predicate with `() => true` leaves every assertion unchanged.",
  "impact": "Suppose a regression ends the wait on a payload-conflict, which the comment says is an answer already given. The level is then shown as 'Not sent' and Save is freed while the change still applies. The level step is lost although the config change goes through. Nothing catches it.",
  "suggested_fix": "Add two cases next to the 409 one. In the first, /config/confirm answers 409 with code 'payload-conflict': assert the level still waits and is sent once machineApplies() and the advanced record arrive. In the second, it answers 500: assert the wait continues, or name the intended outcome.",
  "evidence": "settings.tsx:69 and the onRefused wiring at the config Confirmation (slice-01 settings.tsx hunk @@192,228). Case file :249 is the only hub.confirm override. Mutants M5-HUB-18, M5-HUB-19. Not run.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "const refusesCard = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== 'payload-conflict';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 69
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Test gap on refusesCard; Root A1, test side. Only 409 approval-expired drives it. The Root A1 fix will change this predicate, so the obligation stands."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-005",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The lease-lost rule, and the control.active term this round added to `ready` (settings.tsx:141), are pinned only by the case 'control lost by the time the change applies', which swaps the controllerLeaseId. Four things are unpinned. The comment's behaviour 'A renewal briefly leaves the panel inactive under the same lease; the level waits through it' has no case where control is inactive under the same held, unexpired lease while the chain waits. The !control.active conjunct has no case. The control.failed, state !== 'held' and expiry disjuncts are each unpinned. The control.active term in `ready` has no case. In the one case that drives the rule, leaseLost fires before `ready` is read.",
  "impact": "If the rule regresses to 'inactive means lost', every renewal during a chained save drops the level with 'Not sent: this panel lost control…'. If `ready` loses its control.active term, the level may go out under a lease mid-renewal. Both stay green.",
  "suggested_fix": "Add a renewal case modelled on remote-controller.case.tsx: start a chained save, make the panel inactive under the same lease (a renewal in flight), apply the change, and assert the level waits and goes once the renewal lands. Add a case for each other disjunct: a released lease (state not 'held') and a lease whose expiresAt has passed (with a faked clock, see F-001).",
  "evidence": "settings.tsx:138-141 at head. Case file :285-297 (lease-id swap only). remote-fixtures.ts:4 (expiresAt '2099-01-01T00:00:00Z', state 'held'). `keryx ctx rg -n --all \"renew|control.failed\" apps/hub-web/tests`: renewal cases exist only in remote-controller, remote-draft-renewal and remote-renewal, none with a settings chain. Mutants M5-HUB-30..33. Not run.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const leaseLost = waiting !== null && !control.active && (control.failed || holder?.controllerLeaseId !== waiting.leaseId || holder.state !== 'held' || Date.parse(holder.expiresAt) <= Date.now());",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 140
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Test gap: the renewal-grace and the other leaseLost disjuncts (settings.tsx:140) and control.active in `ready` (:141) are not driven."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-006",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "A fixture whose shape contradicts the scenario it names. The case 'another configuration change applying first ends the wait…' says 'Queued at idle on a busy session: the operation stays queued, and the host suspends it once another change applies.' Its request is a baseline switch made by chainedSave(), with the draft's default busyPolicy 'reject'. The case never sets 'When busy' to 'Apply at idle'. The producer cannot answer that request `queued`. host.ts asks the card first for any baseline or routing switch (:705), and with busyPolicy 'reject' on a busy session it answers rejected/busy (:707-708). Only queue-at-idle reaches addQueue, and only queued items are suspended (:732). So the case drives the 'moved' end through a state the host does not emit for this request. The suspended-queue path that T20 asked to close (a queue-at-idle switch, card, allow-once, queued, then suspended by another applied change) is not driven with its real shape.",
  "impact": "The case reads to the next author as coverage of the suspended queue item. If the chain mishandles the real sequence, every case stays green. Examples: the card answer resetting state, or the queued receipt after allow-once read as 'moved' too early.",
  "suggested_fix": "In this case, set 'When busy' to 'Apply at idle' and let hub.machine follow the producer: 'card' for the switch, then 'queued' after Allow once (hub.confirm already does this). Then show(advanced(record)) and assert the superseded end, and assert the PUT body carries busyPolicy 'queue-at-idle'. If the Hub-pending window (the machine has not answered yet) is the scenario meant, rename the comment to say so.",
  "evidence": "Case file :259-273 (the case), :116-118 (chainedSave: baseline('other'), pickLevel('high'), no busy-policy change), :364 (the only case that sets 'When busy'). Producer read at head: host.ts:705 (confirmation-required for a switch), :706-708 (`if (request.busyPolicy === \"queue-at-idle\") { status = \"queued\"; … } else { status = \"rejected\"; reason = \"busy\"; }`), :732 (only queued items become suspended).",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-reasoning.case.tsx",
  "line": 262,
  "quote": "hub.machine = () => 'queued';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 262
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-006",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root C, test side. The case at :260-262 claims a queued-at-idle shape, but it never sets 'When busy' to queue-at-idle, and with reject the host cannot answer queued (host.ts:705-709)."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-007",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "Three more chain-end conditions added for root 1 have no fixture that decides them. (a) The MAX_TIMER_MS guard (settings.tsx:159): no config card has an expiresAt more than about 24.8 days ahead. The default is inAMinute, and the case at :232 uses 300 ms. (b) `!result.isError` in the superseded refetch (:172): no case fails the refetch after the record moved. (c) The `followed` precondition (:168, :170): no case moves the record while the PUT is still in flight or after the receipt reads applied.",
  "impact": "(a) Without the guard, a card with a far deadline fires its browser timer at once and ends a live wait as 'expired'. (b) Without the isError term, a failed refetch is reported as 'another configuration change applied first' instead of the follow failure. (c) Without `followed`, a record move during the PUT refetches a disabled operation path. No case would notice any of these.",
  "suggested_fix": "(a) Add a case with a config card whose expiresAt is '2099-01-01T00:00:00Z' and assert the level still waits after idle(). (b) In the superseded case, make hub.operation answer 500 after the move, and assert the follow-failed copy. (c) Optional: move the record while the PUT promise is held open, and assert that no end is shown.",
  "evidence": "settings.tsx:156-174 at head. Case file :45 (inAMinute), :232 (300 ms), :307 (the only hub.operation failure, before any move). Mutants M5-HUB-35, M5-HUB-37, M5-HUB-38. Not run.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 159,
  "quote": "if (delay > MAX_TIMER_MS) return;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 159
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-007",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Test gap: the MAX_TIMER_MS guard, the refetch isError term and the `followed` precondition (settings.tsx:159, :168-172) are not driven."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-008",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "The round's verify run ran neither the test files this delta changed nor the suite that pins the ACP change. The tests-to-run list run at head (research-evidence/verify-tests-to-run-1.txt, 57 files, exit 0) leaves out every changed test file: src/harness/probe/native-turn.test.ts (this slice), src/review/agents/native-adapter.test.ts, src/review/agents/keryx-general-worker.test.ts, src/session/host.test.ts, src/session/native-runtime.routing.test.ts, src/lib/hub-machine/bridge.queue.network.test.ts and src/hub/remote-v2/queue-replacement.network.test.ts. It also leaves out src/acp/shell-providers.test.ts, which writes reasoning.defaultEffort into the shellConfigDir store and so pins the ACP reader change (server.ts createModelDefaultEffortReader({ dir: options.shellConfigDir })). The hub-web run (verify-tests-hub-web-1.txt, 767 passed) does cover the hub-web cases.",
  "impact": "The package has no head-run evidence for the new host, bridge, native-cache and decorator-seam tests that close root 5, root 6, RR-201 and this lens's w2 findings. The fix lanes' own runs are claims in their reports, not round evidence. Prior dispositions in this report rest on reading those tests, not on running them.",
  "suggested_fix": "Before the round closes, run them through `keryx review verify-run`: GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/harness/probe/native-turn.test.ts src/review/agents/native-adapter.test.ts src/review/agents/keryx-general-worker.test.ts src/session/host.test.ts src/session/native-runtime.routing.test.ts src/lib/hub-machine/bridge.queue.network.test.ts src/hub/remote-v2/queue-replacement.network.test.ts src/acp/shell-providers.test.ts. Also add changed test files to the tests-to-run selection.",
  "evidence": "`keryx ctx rg -n --all 'harness/probe|review/agents/|session/host\\.test|native-runtime\\.routing|queue-replacement|bridge\\.queue' tests-to-run.json`: one match, src/review/agents/host.test.ts (a different file). The verify-tests-to-run-1.txt command line lists no src/acp/shell-providers.test.ts. `keryx ctx rg -l defaultEffort src/acp`: shell-providers.test.ts:1399-1541 writes defaultEffort under configDir.",
  "confidence": "high",
  "file": null,
  "line": null,
  "quote": null,
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w1:F-008",
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-001",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "A gate added this round in answer to round 4 (root 5, «Только свежий ConfigChange») is unpinned on one side. `replayed` must separate a reauthorized replacement (replacesOperationId set at host.ts:1127) from the original queue item of a direct ConfigChange, which admitQueued applies under its own operation id (host.ts:1295). Every test that admits a queued ConfigChange whose changed candidates do not publish the stored level reaches the admission through reauthorization: host.test.ts:884 (switch-n-low, suspended by the untouched save, then reauthorized) and :917 (model-n, suspended by the restart, then reauthorized). No fixture admits an original, non-replacement queued direct ConfigChange that needs the forced level. So the `item.replacesOperationId !== null` conjunct never decides an outcome: with it deleted, every queued item admitted under its own operation id counts as replayed, and the suite cannot tell. The input is not an edge case. It is the panel's ordinary 'Apply at idle' save of a forced model switch on a busy session, admitted at idle with no config change in between.",
  "impact": "With the conjunct deleted (mutant M5-HOST-2), a forced switch queued behind a running turn and admitted at idle keeps the stored level, fails routing.validate and is refused candidate-unavailable. That is the blocked save the owner's «Вынужденная смена» decision exists to remove, now for every queued forced save. The root-5 fix made this conjunct the only thing that tells a fresh queued pick from a replay, and the next edit to it is unprotected on the side that must still force.",
  "suggested_fix": "Add a host case beside host.test.ts:884: twoCandidates(onN, m upToXhigh, n upToHigh) with the stored level `xhigh`; holdTurns(onM) and a busy message; steps.config(\"switch-n-low\", baseline scripted:n, routing onlyCandidate(\"scripted:n\"), reasoningEffort \"low\", busyPolicy \"queue-at-idle\", \"confirm\") expecting `queued`; release and idle; then admitQueuedItem(host, \"switch-n-low\", steps.digestOf(\"switch-n-low\")) expecting `applied` with no reauthorization in between. Assert config baselineCandidateId scripted:n and reasoningEffort low, persistedReasoningChosen unchanged, and the next turn on n sending `low`. That case kills M5-HOST-2, and the existing :884 keeps killing M5-HOST-1.",
  "evidence": "Read at 1a8ec58a9, not executed (read-only payload, exec_budget_s 0). host.ts:678 (replayed), :679 (direct), :686 (forced uses direct); host.ts:1127 (reauthorize sets replacesOperationId on the replacement); host.ts:1295 (admitQueued calls applyConfig with the item's own operationId). Enumeration: `keryx ctx rg -n queue-at-idle src/session/host.test.ts` (14 hits) read in full: the queued ConfigChanges are :847 switch-n and again-n (target n publishes the stored `none`, not forced), :850 queued-none, :896 untouched and :1672 queued-same-config (unchanged configs), :897 switch-n-low and :930 model-n (forced shape, both admitted only after reauthorizeQueuedItem), :959 level-only-queued (refused at once). `keryx ctx rg -l \"admitQueued|queue-at-idle\" src --glob \"*.test.ts\"`: the other suites are bridge.network and bridge.queue.network (real host, queued routing toggles with the published `none`) and three src/hub/remote-v2 network suites (synthetic machines that never run applyConfig). mutant:M5-HOST-2 proposed below, not run.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 678,
  "quote": "    const replayed = queueItems.some((item) => item.operationId === operation.operationId && item.replacesOperationId !== null);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 678
  },
  "dedupe_key": "replayed-gate-original-queued-forced-unpinned",
  "class_scope": {
   "sites": [
    "src/session/host.ts:678 (replayed: replacesOperationId conjunct, the only side not driven)",
    "src/session/host.ts:679 (direct: consumes replayed)",
    "src/session/host.ts:686 (forced: consumes direct)",
    "src/session/host.test.ts:884 (drives the replay side only)",
    "src/session/host.test.ts:917 (drives the replay side only)"
   ],
   "enumeration_method": "Every reader of `replayed` and `direct` in host.ts (`keryx ctx rg -n \"const replayed = |const direct = |const forced = \" src/session/host.ts`), and every test that admits a queued ConfigChange: `keryx ctx rg -n queue-at-idle src/session/host.test.ts` plus `keryx ctx rg -l \"admitQueued|queue-at-idle\" src --glob \"*.test.ts\"`, each hit read."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Test gap on the `replayed` conjunct (host.ts:678). The premise matches the owner's «Только свежий ConfigChange»: only a reauthorized replay or a lowered command is refused. An original queued direct ConfigChange is direct (host.ts:679) and must still force, and no test admits one."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-002",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "The `commandName === undefined` term of `direct` decides nothing any producer at head can reach. A lowered `model`, `connect.select`, `route.set` or `routing.configure` command carries the stored level read at the moment it is lowered (session-settings.ts:37, :40, :41 copy config.reasoningEffort), and host.ts:1221-1228 lowers and applies it at once. The RR-201 guard at host.ts:1165 forbids queueing it, and a confirmation re-run after any config change is refused stale-version at host.ts:701. So for those commands withLevel(proposed.reasoningEffort) equals keepingStored, forced or not. The only lowered body that can carry another level is an older host's persisted item, and that is always a replay: a restart suspends it and reauthorization sets replacesOperationId. The test at host.test.ts:917 therefore pins `!replayed`, not the command-name term.",
  "impact": "None at runtime. Mutant M5-HOST-3 (drop the command-name term) is expected to survive. It should be classified equivalent, not reported as an unpinned gate.",
  "suggested_fix": "Optional: say in the comment at host.ts:674-677 that the command-name term guards future producers whose lowered body could carry a level of its own. No test is needed while every lowered body copies the stored level.",
  "evidence": "host.ts:679, :1165, :1221-1228, :701; session-settings.ts:37/40/41 (`keryx ctx rg -n reasoningEffort src/session/commands/session-settings.ts`: every proposal copies config.reasoningEffort); host.ts:1127 and :1133 (replacement under a new id keeps the command name). Read, not executed.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 679,
  "quote": "    const direct = commandName === undefined && !replayed;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 679
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-testing-practices-w2:F-002",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-201",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: error · UXG FND-13 · Nielsen #9] acceptsLevel copies routing.validate exactly, and that test checks more than the level: every candidate must be available with reason 'none', the fallback must be one of the routing candidates, the profile must be listed, and both digests must match. When any of these fails, no level passes, so `offered` is empty for every level. In a configuration change this makes `storedUnpublished` true, then `mustPick`, then `noSharedLevel`, and the panel shows 'The selected models share no reasoning level. Change the baseline model or the routing candidates to save.' with Save disabled. The cause is usually not the levels. Example triggers: the operator sets 'Fallback candidate' to a model outside 'Allowed routing candidates' (that select lists every candidate), or a routing candidate already in the session went `not-connected`/`budget`/`consent-required`. With no configuration change, the same failure leaves the Reasoning selector holding only 'Keep current' and no text says why.",
  "impact": "The operator is told the models share no level when they do. They then change models or candidates, and the real cause stays hidden: the fallback is outside the set, or a candidate is unavailable. Before this round the panel sent the change, and the Hub's or host's refusal named candidate availability ('Connected locally permitted candidate required' / candidate-unavailable). The new pre-check is right to block the save, but its message misleads.",
  "suggested_fix": "Separate the reason the configuration is not admitted from the reason a level is missing. Run the non-level part of acceptsLevel once (profile, digests, fallback in candidateIds, each candidate available with reason none). If it fails, show that cause ('The fallback must be one of the allowed routing candidates' / 'Candidate X is unavailable: <reason>') and keep noSharedLevel only for the case where the configuration passes and the level sets do not intersect. Add a case that sets the fallback outside the candidates and asserts the fallback message, not noSharedLevel. Add one with an unavailable routing candidate and no edit, and assert that the empty selector explains itself.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:49-58 (acceptsLevel: digests, profileIds, available() with `candidate.available && candidate.reason === 'none'`, candidateIds.every, `candidateIds.includes(fallbackCandidateId)`), :95 (`offered` = baseline levels filtered by accepts), :103 (`storedUnpublished = configChanges && !accepts(stored)`), :105 (mustPick), :183 (noSharedLevel), :211 (the Fallback select lists `routing.data?.candidates`, every candidate), :214 (the notice). The RoutingCandidate.reason enum is none | not-connected | local-policy | budget | consent-required (src/remote-control/generated/types.ts:32). The host rule mirrored is src/session/routing.ts:12-21. The i18n noSharedLevel text in remote.en.ts and remote.ru.ts names only the models' levels. The case 'an unknown routing candidate offers nothing, as on the host' asserts options [''] and no explanatory text.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 183,
  "quote": "  const noSharedLevel = mustPick && routing.data !== undefined && offered.length === 0;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 183
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:183 (noSharedLevel: any acceptsLevel failure read as 'no shared level')",
    "apps/hub-web/src/features/remote/settings.tsx:214 (the notice that shows it)",
    "apps/hub-web/src/features/remote/settings.tsx:201 (options from offered: empty with no explanation when nothing changed)",
    "apps/hub-web/src/features/remote/settings.tsx:205 (reasoningPickUnavailable: 'do not all accept the level' for the same non-level causes)",
    "apps/hub-web/src/features/remote/settings.tsx:211 (Fallback select offers candidates outside the allowed set: the easiest trigger)"
   ],
   "enumeration_method": "Every reader of `accepts`/`offered` in settings.tsx (offered :95, pickUnavailable :97, storedUnpublished :103, carried :104, noSharedLevel :183, options :201-202), each checked for the copy it selects. The acceptsLevel conjuncts were read against routing.ts validate."
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-201",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "verify-r5.case.tsx. 'R5-B control' (candidates [local, other], fallback local): options = ['','none','high'] and no noSharedLevel, so the models do share levels. 'R5-B1' (fallback set to 'other', outside candidates ['local']): options = [''], noSharedLevel shown = true, Save enabled = false. 'R5-B2' (candidates deselected to ['other'], fallback left 'local'): options = [''], noSharedLevel shown = true, Save enabled = false.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root D; duplicate of review-logic-w1:F-003. Confirmed by execution (verifier r5, R5-B1 and R5-B2). The block itself is right; the copy names the wrong cause."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-202",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: error · UXG FND-13 · Nielsen #9] A pick that is not accepted in the forced state shows two error alerts, and their remedies conflict. Trigger: the session is on `other` at `medium`. The operator picks a level, for example `medium` (or `xhigh` on another model), then switches the baseline to a model that publishes neither that level nor the stored one. Then `pickUnavailable` and `mustPick` are both true. The panel renders 'The selected models do not all accept the level medium, so it cannot be sent. Pick another level, or Keep current, to save.' and, below it, 'The selected models do not offer the session level medium. Pick a level they offer to save.' In this state the empty option is labelled 'Choose a level', not 'Keep current', and choosing it leaves Save disabled, because mustPick still holds. When `noSharedLevel` is also true, the first alert says 'Pick another level' while the second says no shared level exists.",
  "impact": "The operator gets two role=alert messages at once, which a screen reader announces back to back. One of them names an option ('Keep current') that the selector does not show here and an action that does not enable Save. The operator has to work out which alert to trust.",
  "suggested_fix": "Show one error for the level field. When mustPick holds, let the mustPick or noSharedLevel notice speak alone and drop the reasoningPickUnavailable notice (the disabled '· not accepted' option already marks the pick). Or give reasoningPickUnavailable a forced-state variant without 'or Keep current'. Add a case: on `onOther`, pick `medium`, switch the baseline to `local`, and assert a single error notice with no 'Keep current' text.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:97 (pickUnavailable), :103-105 (storedUnpublished, carried null when the pick is not offered, mustPick), :200 (`t(mustPick ? 'reasoningChoose' : 'reasoningKeep')`), :205 (pickUnavailable notice), :214 (mustPick notice), :215 and :120 (Save disabled and save() refused while mustPick). components/ui.tsx:123 (Notice tone error is role=alert). The texts are in remote.en.ts (reasoningPickUnavailable, storedLevelUnpublished, noSharedLevel), and the RU copy matches ('или «Не менять»'). No case covers pickUnavailable and mustPick together: the 'not accepted' case uses the default record (stored `none`, offered on both models), so mustPick is false there.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "reasoningPickUnavailable:'The selected models do not all accept the level {{level}}, so it cannot be sent. Pick another level, or Keep current, to save.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-202",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "When a pick is not offered under a forced switch, pickUnavailable (settings.tsx:97) and mustPick (:105) hold together. Both notices render (:205 and :214). reasoningPickUnavailable says 'Pick another level, or Keep current', while the empty option reads 'Choose a level' (:200) and choosing it keeps Save disabled. The premise holds at head."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-203",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: error · UXG FND-13 · Nielsen #9] Every refused level step now names a running turn as the cause. `levelFailed` (any level.isError, `rejected` or `recovery-required`) selects 'levelRefused' for a level-only save and 'levelFailedAfterConfig' after a configuration change. Both say 'A session running a turn refuses it; request it again once the session is idle.' The host answers every rejected `reasoning` command with errorCode `forbidden`, whatever the reason (host.ts:1231). That covers an operator Deny of the metered level card (host.ts:1084-1091), which the panel itself offers through the kind=commands Confirmation in the level step. It also covers a validate refusal and an HTTP error from the invoke (for example 409 stale, where ActionFeedback adds the 'Base versions changed' copy beside it).",
  "impact": "The operator presses Deny on the level card. The panel then says the session refused the level because a turn was running and tells them to request it again when idle, which contradicts what they just did. For a stale-version 409 they get two different remedies at once. Before this round a level-only refusal showed only the receipt status, with no wrong cause.",
  "suggested_fix": "Choose the copy from what the panel knows. Show the busy wording only when `record.state` was busy when the outcome arrived. If this panel answered the level card with deny, say 'You denied the level change'. For an HTTP error, rely on ActionFeedback and give a generic 'The session did not take the level' with no cause. Add a case that denies the level card and asserts no 'running a turn' text.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:179 (levelFailed), :225 (the copy choice), :226 (the level step's Confirmation, kind commands). src/session/host.ts:1231 (`errorCode: configReceipt.status === \"rejected\" ? \"forbidden\" : null` for the lowered `reasoning` command), :1084-1091 (deny gives the original command a `rejected` outcome with errorCode `forbidden`). shared.tsx:15 (ActionFeedback adds the 'stale' copy on any 409). The case 'the level goes with the reasoning command's own busy policy ... and a refusal says why' answers `rejected`/`forbidden` and asserts the busy text, which shows that the copy does not depend on the cause.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelRefused:'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-203",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelRefused and levelFailedAfterConfig both blame a running turn. Yet the host answers a Deny of the level card as rejected/forbidden (host.ts:1084-1090), and the panel offers that card itself (settings.tsx:226). The owner's 'reasoning sent with reject' decision explains the busy wording for the busy case only, not for the other causes."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-204",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[State: status accuracy · Nielsen #1] The card-expiry timer ends the chain as 'config-expired' when the card's deadline passes and the followed receipt still reads `confirmation-required`. An Allow once pressed shortly before the deadline is accepted by the Hub (config.ts:30 checks only the Hub's clock at that moment). The panel's receipt changes only after the confirm POST returns and the invalidation refetches the operation. If the deadline falls inside that window, the chain ends anyway. The configuration change then applies, the level is never sent, and the panel reads 'Not sent: the configuration change was not confirmed before its card expired.' next to 'Applied'.",
  "impact": "This needs an answer in the last moment before expiry: within one POST plus one GET round trip. In that case the operator who confirmed in time is told they did not, and loses the level. They can pick it again.",
  "suggested_fix": "Have Confirmation report a successful answer (an onAnswered callback, like onRefused). Mark the waiting chain as answered so the expiry timer no longer ends it. Or clear the timer when the confirm mutation is pending or has succeeded.",
  "evidence": "Read at 1a8ec58a9, not executed. settings.tsx:154-162 (the timer keyed only on waitingId and cardExpiresAt), :19 (Confirmation's answer passes only onError to the parent), :218-219 (only onRefused is wired). remote-hooks.ts:44-45 (the refetch happens after the POST succeeds). src/hub/remote-v2/config.ts:30 and :35 (the Hub admits an answer before its own deadline and moves the receipt to queued).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 160,
  "quote": "    const timer = setTimeout(() => end.current(waitingId, 'config-expired'), delay);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 160
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-204",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Panel case 'R5-A2': an allow-once accepted before expiresAt, then the timer passes expiresAt, then the change applies. The panel shows 'Applied by the local executor' and 'Not sent: the configuration change was not confirmed before its card expired.' together, with 0 reasoning invokes. The real-Hub run shows that the window is wider than the finding states: the operation GET keeps the card until the machine's receipt, not just until the POST plus refetch.",
   "verifier": "review-verifier"
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-205",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[State: error · UXG FND-13] Two of the new chain-end messages give no next step. 'levelSkippedFollowFailed' ('the state of the configuration change could not be read') ends the chain on a failed GET and re-enables Save. The change itself may still be queued, or confirmed, and apply later, and nothing tells the operator to refresh before saving again. 'levelSkippedNotSent' ('the panel could not send the reasoning command') covers a new catalogue with no available `reasoning` command, a missing catalogue and a missing binding, and names none of them.",
  "impact": "After a failed follow the operator may save again while the first change is still pending (the Hub then answers session-busy), or never learn that the change applied without the level. These are rare paths, and the operator can recover with 'Use current versions' and a new pick.",
  "suggested_fix": "Give each message its remedy. For follow-failed: 'Refresh status to see whether the configuration change applied, then request the level again.' For not-sent, split the cause: 'This session no longer takes a reasoning level from the Hub' when reasoningEntry is undefined after the switch, otherwise 'Claim control and request the level again.'",
  "evidence": "Read at 1a8ec58a9. settings.tsx:147 (follow-failed on observed.error), :111-112 (sendLevel's three silent refusals), :223 (CHAIN_END_COPY), remote.en.ts and remote.ru.ts (levelSkippedFollowFailed, levelSkippedNotSent).",
  "confidence": "medium",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelSkippedFollowFailed:'Not sent: the state of the configuration change could not be read.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-205",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-206",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[WCAG 4.1.3 · polish] The UX-103 fix makes the whole Reasoning hint a polite live region, but that hint changes on many things besides the read: each pick, each baseline switch, the forced state. The same paragraph is also the select's aria-describedby. So the operator's own selection is announced as a status ('Sent as a separate reasoning command; …') and then read again as the description.",
  "impact": "This is extra speech for a screen-reader user while they edit, not lost information. UNVERIFIED: no screen reader was run.",
  "suggested_fix": "Announce only the read's state. Render the LevelHint text for the `reading`/`known`/`outdated`/`failed` read states in a visually hidden role=status element next to the Read button, and keep the field hint as a plain description. Or set `live` only while the hint shows a read state.",
  "evidence": "Read at 1a8ec58a9. components/ui.tsx:84 (aria-live on the hint paragraph, which is also the description id at :71-74 and :81). settings.tsx:59-67 (LevelHint switches on picked, switching and mustPick before the read state), :195 (`Field live`). Not run in a browser or with assistive technology.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 195,
  "quote": "<Field live label={t('reasoning')}",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 195
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-206",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-207",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[State: disabled without reason · UXG FND-13] FE4-003 now disables Save while the panel's own read is in flight. 'reading' ends only when the machine answers or the follow fails (reasoning-in-force.ts:47). A read the machine never answers, for example from an offline machine, keeps Save disabled for as long as the panel is mounted. The only text is the field hint 'Reading the level in force…', which sits on the Reasoning field and is not next to Save.",
  "impact": "This matches the Hub, which holds the session slot and would refuse a save with session-busy, so it is not a wrong outcome. The operator just sees a disabled 'Request configuration change' with no reason beside it and no way to cancel the read.",
  "suggested_fix": "While `reading`, show a short note by Save ('Waiting for the session to answer the level read'). Optionally, treat a queued read older than its delivery deadline as failed, which also closes FE4-004.",
  "evidence": "Read at 1a8ec58a9. settings.tsx:107-109 (reading in saving), :215 (Save disabled on saving). reasoning-in-force.ts:47 (reading exits only on an answer or observed.error).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 109,
  "quote": "  const saving = sending || reading;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 109
  },
  "global_id": "2026-12-20-branch-origin-main-r05#review-ui-ux-w1:UX-207",
  "source": "internal"
 }
]
```

## Token spend

token spend: unknown (20 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
