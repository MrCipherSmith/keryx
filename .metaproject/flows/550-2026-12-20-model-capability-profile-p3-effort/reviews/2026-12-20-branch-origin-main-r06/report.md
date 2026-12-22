**Changes requested — 0 Blocker, 10 Major, 14 Minor, 20 Info, 0 questions.**

Round 6 (delta 1a8ec58a9..8e80b9b8e) checks the round-5 fixes T22 (b5cf951b7, Hub panel and level admission) and T23 (8e80b9b8e, host, Hub queue and busy-policy rule).

The round-5 producer side of root B is closed: the Hub refuses a disallowed queue-at-idle invoke for every machine release, and a queued misfiled item is listed and removable. Roots C and D and the rule copies are closed.

The 10 majors reduce to three roots and two test-practice findings:
- **Root E:** the panel treats a card as dead at its deadline without counting its own accepted answer, so a change applies and the level is never sent or never read. The level-card half is a regression from the round-5 fix for review-performance-w2:F-001.
- **Root F:** a suspended misfiled config item cannot be cleared on a real machine. The bridge rebuilds the replacement from its ledger record and answers payload-conflict, and remove of a suspended item is refused.
- **Root G:** a host refusal before any effect reaches the Hub as recovery-required, and the Hub then keeps the session's pending slot for good. It is older than this round; round 5 made one more trigger reachable.
- **Test practice:** fixed real sleeps prove "never delivered", and a faked clock that follows real time decides three negative checks.

All three roots are confirmed by execution.

## Scope and evidence
- **Delta:** 1a8ec58a9..8e80b9b8e, 3 slices (121 KB, 137 KB, 15 KB). Generated files are omitted.
- **Reviewers** (keryx review required): architecture, degradation, frontend, highload, layout, logic, performance, regression, security-code, testing-practices and ui-ux.
  - All ran on claude-opus-5-5: 27 dispatches, coverage done.
  - The drivers for review-frontend and review-regression were written by hand, because `keryx review slice` wrote none for them.
- **Tests at head:**
  - tests-to-run and every changed bun test file (verify-tests-to-run-1.txt): 275 pass, 0 fail.
  - Hub-web (verify-tests-hub-web-1.txt): 820 pass.
- **AC9 evidence, all exit 0:** verify-ac9-check-static-1.txt, verify-ac9-native-coverage-1.txt, verify-ac9-hub-web-fresh-1.txt.
- **Mutation:** research-evidence/mutation-1..9; reports raw/mutation-r6-web.txt and raw/mutation-r6-bun.txt. 84 mutants, 60 killed, 24 survived.
  - Web: 53 mutants, 39 killed, 14 survived (M6-WEB-3, 5, 7, 8, 11, 12, 14, 19, 21, 22, 23, 30, 34, 37).
  - Bun: 31 mutants, 21 killed, 10 survived (M6-HOST-2, 4, 5; M6-RC-3; M6-ROUT-1; M6-HUB-3, 4, 6, 8, 9).
  - The reviewer predicted HOST-4, WEB-7 and WEB-21 to be equivalent. The other survivors are test gaps, routed to T24 and T25.
- **Verified:** 12 findings confirmed by execution, none refuted (research-evidence/verifications.json).
  - raw/review-verifier-r6e.txt reproduces both sites of root E and the clock finding.
  - raw/review-verifier-r6f.txt reproduces root F on a real Hub, bridge and host, and shows the 300 ms sleeps are load-bearing.
  - raw/review-verifier-r6g.txt reproduces root G with four triggers. The lock survives the 60 s delivery limit, a machine reconnect and a Hub restart.
- **Not verified: 4** (no verdict of their own): review-degradation-w3:F-001 is a duplicate of root E, which was confirmed through review-frontend-w2:FE6-001; review-highload-w3:F-002 is a duplicate of root F, which was confirmed through review-regression-w2:RR-401; review-highload-w3:F-001 and review-logic-w3:F-001 are duplicates of root G, which was confirmed through review-highload-w2:F-001.
- **Premise (Wave D):** 24 findings judged, all upheld, none held for the owner. Nine of the minors rest on reading only (research-evidence/premises.json, raw/review-premise-r6.txt).
- **Blast radius:** 87 candidate files, 39 kept; the cap cut none. The pre-filters left out 219 by rule (165 text hubs, 48 test consumers, 6 unrelated symbols), and those were not reviewed.

## Duplicate groups (one fix each)
- **Root E, an accepted answer is not counted at the deadline:** review-frontend-w2:FE6-001 (root), review-degradation-w3:F-001, review-frontend-w1:F-601, review-degradation-w1:D6-001, review-logic-w1:F-001, review-degradation-w2:F-002, review-layout-w1:LY-601, review-ui-ux-w1:UX-301, review-performance-w1:F-002.
- **Root F, a suspended misfiled item cannot be cleared:** review-regression-w2:RR-401 (root), review-degradation-w2:F-001, review-highload-w3:F-002.
- **Root G, a refusal before any effect holds the pending slot:** review-highload-w2:F-001 (root), review-highload-w3:F-001, review-logic-w3:F-001.
- **The panel guesses the level refusal cause instead of reading errorCode:** review-architecture-w1:F-001, review-architecture-w3:F-001, review-frontend-w2:FE6-002, review-frontend-w3:FE6-001, review-degradation-w1:D6-003.
- **Raw reason codes in the fault copy:** review-frontend-w2:FE6-004, review-frontend-w1:F-602, review-ui-ux-w1:UX-303.
- **A second Save competes for the pending slot (config half):** review-highload-w2:F-002, review-highload-w1:F-002, review-highload-w3:F-003.

## Owner decisions for the fix round (2026-12-21)
- **Scope:** «E+F+G и minor». Info findings stay as they are.
- **Root F:** «Разрешить удаление». The Hub and the host allow DELETE of a suspended item when it is misfiled, with a test through the real bridge.
- **Fix lanes:** T24 (Hub panel) and T25 (host, bridge, Hub).

## Major (10)
- `review-degradation-w2:F-001` src/hub/remote-v2/queue-replacement.network.test.ts:75 — The fix claims the restart leg of root B: 'a suspended one by reauthorize then remove'. No real machine can take that path. On the machine, a reauthorize-queue for a config item goes through the bridg
- `review-degradation-w3:F-001` apps/hub-web/src/features/remote/settings.tsx:220 — Residual of round-5 F-001 after b5cf951b7. The fix stops the expiry timer from ending a chain whose card answer the Hub has already accepted: cardAnswered (:213) adds ANSWER_GRACE_MS and re-reads. But
- `review-frontend-w2:FE6-001` apps/hub-web/src/features/remote/settings.tsx:110 — The panel decides a card is dead from its deadline alone, but does not count the operator's own answer. Two sites. (1) Level card. The round-5 fix for performance-w2 F-001 makes levelSettled stop foll
- `review-highload-w2:F-001` src/session/host.ts:39 — Pattern: Part 0 / Part E, a single-slot resource with no release path for a known refusal. The Hub holds one pending operation per session (commands.ts sessionCommand sets row.pending; guards.ts:31 id
- `review-highload-w3:F-001` src/session/host.ts:39 — Pattern Part 0: the Hub session's single pending slot (row.pending) is held after a refusal that proves nothing applied. The round's fix gives `busy` its own code because 'a busy refusal precedes ever
- `review-highload-w3:F-002` src/lib/hub-machine/bridge.ts:794 — Pattern Part E: a poison queue item with no dead-letter path. The round claims that a misfiled item a serve restart has suspended is cleared by 'reauthorize then remove' (commit 8e80b9b8e; host.test.t
- `review-logic-w3:F-001` src/session/host.ts:39 — The round's fix gives a lowered command refused `busy` the errorCode `busy`. The bridge turns that code into session-busy (bridge.ts:42-43), which the Hub treats as a known non-application and uses to
- `review-regression-w2:RR-401` src/lib/hub-machine/bridge.ts:794 — The round-5 fix for root B changed src/hub/remote-v2/events.ts and added queue-request.ts misfiledQueueRow. It now projects a config queue item whose stored request is a lowered CommandInvoke. The cha
- `review-testing-practices-w1:F-001` src/hub/remote-v2/queue-replacement.network.test.ts:56 — tdd-workflow Rule 6 ('Never wait with a sleep or a fixed delay. Await the result, the event or the signal.'). The root B tests added this round prove 'the Hub never delivers a misfiled item' by sleepi
- `review-testing-practices-w1:F-002` apps/hub-web/tests/remote-settings-save-chain.case.tsx:30 — tdd-workflow Rule 5 ('no wall-clock time; fake both'). The clock is faked, but with `shouldAdvanceTime: true`, so the faked Date and timers also move with real elapsed time. Three negative assertions 

## Minor (14)
- `review-architecture-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:258 — Counterpart mismatch: the consumer re-derives a fact its producer publishes. This round the host started emitting the cause of a refused lowered command on the CommandOutcome. In host.ts:38-39, lowere
- `review-architecture-w1:F-002` apps/hub-web/src/features/remote/reasoning-in-force.ts:9 — Cross-process coupling through a copied value, and a Hub rule re-run on the browser clock (round obligation 7; the same shape as round-5 roots A2 and C). READ_ANSWER_MS is documented as 'The Hub's del
- `review-architecture-w3:F-001` apps/hub-web/src/features/remote/settings.tsx:258 — One fact, two sources (round obligation 7, counterpart contract). In this round T23 made the host report why a lowered command was refused: loweredCommandErrorCode (host.ts:38-39) writes errorCode 'bu
- `review-degradation-w1:D6-001` apps/hub-web/src/features/remote/settings.tsx:110 — The level follow stops on an answered level card once its deadline passes, before the applied outcome can arrive. The round-5 performance fix (review-performance-w2:F-001) added a term to levelSettled
- `review-degradation-w2:F-002` apps/hub-web/src/features/remote/settings.tsx:220 — Root A2 residual. The grace and re-read now apply only once this panel has heard the Hub accept its answer. cardAnswered is set by markAnswered from Confirmation's onAnswered, which runs on success (s
- `review-frontend-w1:F-601` apps/hub-web/src/features/remote/settings.tsx:110 — The round-5 performance fix (levelSettled) stops following the `reasoning` operation once its card can no longer be answered by the browser clock. The rule does not know whether this panel's answer wa
- `review-frontend-w2:FE6-002` apps/hub-web/src/features/remote/settings.tsx:258 — This is a counterpart mismatch introduced this round. T23 (8e80b9b8e) made the host report the busy refusal of a lowered `reasoning` command with its own code: host.ts:38-39 loweredCommandErrorCode re
- `review-frontend-w2:FE6-003` apps/hub-web/tests/remote-settings-save-chain.case.tsx:276 — The case 'a late refusal of an earlier save's card answer does not end the save that replaced it' cannot reach the code it names. When the second save starts, action.mutate builds a new mutation. acti
- `review-frontend-w2:FE6-004` apps/hub-web/src/features/remote/settings.tsx:276 — The new fault copy interpolates the raw reason code into both locales: configFaultCandidate in remote.en.ts and remote.ru.ts reads '... cannot be used now (budget)' and 'сейчас недоступна (budget)'. T
- `review-frontend-w3:FE6-001` apps/hub-web/src/features/remote/settings.tsx:258 — The level-refusal copy infers 'busy' from record.state at the moment the panel sees the refusal. At head the producer states the cause. host.ts loweredCommandErrorCode (slice-03) gives a lowered `reas
- `review-highload-w2:F-002` apps/hub-web/src/features/remote/settings.tsx:155 — Pattern: Part 0 / Part G, a second operation competing for the session's single Hub pending slot. This is the config half of round-5 highload-w1:F-002, which its suggested fix named ('Do the same for 
- `review-logic-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:220 — cardAnswered becomes true only through markAnswered, which the config Confirmation calls from its per-mutate onSuccess (settings.tsx: onAnswered={() => { if (waitingId !== null && card !== null) markA
- `review-ui-ux-w1:UX-301` apps/hub-web/src/features/remote/settings.tsx:24 — [State: status accuracy · UXG FND-13 · Nielsen #1] The Hub accepts an Allow once but keeps the configuration operation at confirmation-required with the same card until the machine's receipt. The new 
- `review-ui-ux-w1:UX-302` apps/hub-web/src/features/remote/settings.tsx:149 — [State: disabled without reason · UXG FND-13 · Slop T2: pre-disabled submit] UX-104 makes the selector active when `storedUnpublished && noCommand`, and it stays active whenever `pick !== null`. On a 

## Info (20)
- `review-architecture-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:101 — One rule written twice in one module (round obligation 7). The new cardAnswerable (settings.tsx:101-102) checks that the deadline has not passed and that the card's expectedConfigVersion equals the re
- `review-architecture-w3:F-002` src/session/native-routing.ts:83 — Pre-existing, recorded under round obligation 4. level-admission.ts says it is 'one home for the rule', and routing.ts's turn-time `available` now composes candidateReady and candidatesPublish from it
- `review-architecture-w3:F-003` src/hub/remote-v2/session-operations.ts:68 — The busy-policy refusal is permanent for a given catalogue. The entry's busyPolicy does not change while the session idles. Yet both sides report it with the code clients treat as transient. The Hub a
- `review-degradation-w1:D6-002` apps/hub-web/src/features/remote/settings.tsx:23 — The Confirmation answer now sends control.advanceVersion(record.version), which reads as the round-5 highload F-001 fix item (2), 'close most of the renewal window'. advanceVersion(base) returns the a
- `review-degradation-w1:D6-003` apps/hub-web/src/features/remote/settings.tsx:258 — Counterpart mismatch inside this round. T23 made the host publish errorCode 'busy' for a lowered command it refuses as busy (host.ts:38-39; 'busy' is in the CommandOutcome errorCode enum). T22's panel
- `review-frontend-w1:F-602` apps/hub-web/src/features/remote/settings.tsx:276 — The new fault notice puts the candidate's raw reason code into the localized sentence: 'The model local/other cannot be used now (budget).' and the RU 'Модель … сейчас недоступна (budget).'. The codes
- `review-frontend-w2:FE6-005` apps/hub-web/src/features/remote/settings.tsx:153 — Two different rules cover an unanswered session command in the same panel. The `reasoning.show` read stops holding Save once READ_ANSWER_MS, the Hub's delivery deadline, has passed (reasoning-in-force
- `review-frontend-w3:FE6-002` apps/hub-web/src/features/remote/settings.tsx:154 — The transient retry added for round-5 F-501 covers only a level sent after a configuration change. A level-only save whose invoke the Hub refuses with 409 session-busy or stale-version goes straight t
- `review-highload-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:190 — Pattern Resource B / api-contracts, an unbounded list with no pagination. Pre-existing in the contract this change now depends on. The Hub's GET /queue returns every remote_queue row the session ever 
- `review-highload-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:155 — Pattern Part 0 / A, a second operation competing for the session's single Hub pending slot. This is the config half of round-5 review-highload-w1:F-002; the level half is fixed. After a configuration-
- `review-highload-w2:F-003` src/hub/remote-v2/session-operations.ts:68 — Pattern: Part F, a permanent refusal carried under a transient code. The route refuses a busy policy the catalogue entry forbids, busy or idle, with 409 session-busy. The branch's own clients read ses
- `review-highload-w3:F-003` apps/hub-web/src/features/remote/settings.tsx:155 — This is the configuration half of prior highload-w1:F-002, whose suggested fix named it. The level half is now gated by levelHolds. A configuration-only save (no pick, so no chain) frees Save as soon 
- `review-layout-w1:LY-601` apps/hub-web/src/features/remote/settings.tsx:220 — This is outside the layout lens (owner: review-logic). It is recorded because it is the residual of this lens's own round-5 LY-501. cardAnswered becomes true only when the confirm POST succeeds (Confi
- `review-performance-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:107 — Neither the configuration-change follow (settings.tsx:107) nor the Commands panel follow (settings.tsx:331, `observed=useAppliedReceipt(record,action.data)`) passes a settled predicate. After the oper
- `review-performance-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:109 — This round rewrote the level follow's predicate to settle on every outcome that can no longer change, but it decides only from the cached data (useAppliedReceipt passes query.state.data to the enabled
- `review-performance-w2:F-001` src/hub/remote-v2/queue.ts:57 — This delta projects a misfiled queue item (events.ts:153-163). drainSessionQueue now reaches it as the queue head. It passes every early return (queue.ts:15-34: queued, no admissionCommandId, no retry
- `review-security-code-w3:SEC6-001` src/session/routing.ts:14 — The old available() was one find that required id, available, reason none and the level on the same RoutingCandidate row. The new one is two independent some() scans (candidateReady, candidatesPublish
- `review-testing-practices-w1:F-003` apps/hub-web/tests/remote-settings-hub.tsx:102 — Fixture shape against the producer. machineQueues says 'as the host does on a busy session'. The cases that use it, remote-settings-reasoning.case.tsx:144-160 (whose comment says '"Apply at idle" on a
- `review-ui-ux-w1:UX-303` apps/hub-web/src/i18n/remote.en.ts:104 — [Copy · UXG FND-13] The new configFaultCandidate notice interpolates the raw RoutingCandidate reason code into prose in both locales, for example '(not-connected)', '(consent-required)', '(unlisted)' 
- `review-ui-ux-w1:UX-304` apps/hub-web/src/features/remote/settings.tsx:324 — [State: loading · Nielsen #1] A level sent after its change applied can meet a transient refusal (session-busy, stale-version). While the resend waits, which lasts up to LEVEL_RETRY_MS (2 s) or until 

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Counterpart mismatch: the consumer re-derives a fact its producer publishes. This round the host started emitting the cause of a refused lowered command on the CommandOutcome. In host.ts:38-39, loweredCommandErrorCode returns errorCode 'busy' when the config receipt's reason is busy, and 'forbidden' for every other refusal. It is used at host.ts:754 and :1243 (commit 8e80b9b8e, lane I). In the same round, lane H (commit b5cf951b7) wrote the panel's UX-203 fix without that fact. The panel guesses the cause from `record.state === 'busy'` at the moment it sees the failure, and never reads levelReceipt.errorCode. The two lanes ran in parallel (T22.md and T23.md in this slice name each other's files as off-limits), which is how the mismatch arose. The host's busy decision is also wider than 'a turn is running'. applyConfig refuses busy when `(active !== undefined || pendingQueueCount() > 0) && !queued` (host.ts:719-721), and the order is stale-version, then policy-changed, then validate (candidate-unavailable), then busy (host.ts:713-721).",
  "impact": "There are two wrong-cause outcomes and no wrong request. (1) The session is idle with a suspended or queued item, for example after a serve restart. The host refuses the reasoning command with errorCode busy, and record.state is not busy. The panel says only 'The session did not take the level.', although the producer stated the cause. (2) A refusal for another reason (validate on stale availability, stale-version, policy-changed, all mapped to forbidden) reaches a session that is running a turn. The panel then says 'A session running a turn refuses it; request it again once the session is idle.' That is the UX-203 wrong cause, still reachable on a busy session. The cause is also sampled at render time rather than at the refusal, so a turn that starts after the refusal flips it. The 'busy' copy itself names only a running turn, while busy also covers pending queue items.",
  "suggested_fix": "Take the cause from the outcome: `chain?.denied === true ? 'denied' : levelReceipt?.errorCode === 'busy' ? 'busy' : 'unknown'`. Then drop the record.state term and the effect that freezes the first-seen cause, because the outcome does not change. Give the busy copy wording that covers both a running turn and pending queue work. Add a case where the outcome is rejected with errorCode 'forbidden' on a busy record and assert the cause-free copy. Add another where it is rejected with errorCode 'busy' on an idle record and assert the busy copy.",
  "evidence": "Read at 8e80b9b8e, not executed. settings.tsx:258 (seenCause), :259-263 (cause frozen on first failure), :325 (LEVEL_FAILURE_COPY by cause). host.ts:38-39 (loweredCommandErrorCode, added in 8e80b9b8e per `keryx ctx run -- git log -L36,42:src/session/host.ts`), :754 and :1243 (outcome errorCode from it), :713-721 (refusal order; busy also on pendingQueueCount() > 0). src/remote-control/generated/types.ts:51 (CommandOutcome.errorCode includes 'busy'). Slice: T22.md lines 13-20 and T23.md lines 100-105 (parallel lanes with disjoint files).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 258,
  "quote": "const seenCause: LevelCause = chain?.denied === true ? 'denied' : level.isError ? 'unknown' : record.state === 'busy' ? 'busy' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 258
  },
  "dedupe_key": "panel-level-cause-from-session-state-not-outcome-errorcode",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:258 (seenCause reads record.state)",
    "apps/hub-web/src/features/remote/settings.tsx:325 (copy chosen from that cause)",
    "src/session/host.ts:38-39 (producer: errorCode busy or forbidden)",
    "src/session/host.ts:754 and :1243 (the two lowered-outcome writers using it)"
   ],
   "enumeration_method": "`keryx ctx rg` for loweredCommandErrorCode over src/session and src/remote-control gave 3 hits: 1 definition and 2 writers. In hub-web, every reader of a level failure cause in settings.tsx (seenCause, levelCause, LEVEL_FAILURE_COPY) was read in the slice. No hub-web file reads CommandOutcome.errorCode for the reasoning level."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root H (the level-refusal cause is guessed). settings.tsx:258 reads record.state, while host.ts:38-39 now sends errorCode busy on both lowered paths (:754, :1243) and the Hub serves it unchanged (events.ts:114; failRejectedDelivery returns early for not-applied, :272). The :256-257 comment is the branch's own and is no prior intent. Two details are off. stale-version and policy-changed at :713-714 cannot reach a freshly lowered `reasoning` (:1235 checks the version first, and levelOnly excludes choosesReasoning), so candidate-unavailable is the real non-busy case. The effect at :259-263 freezes the cause, so a later turn cannot flip it after the first observation. The outcome holds without them."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Cross-process coupling through a copied value, and a Hub rule re-run on the browser clock (round obligation 7; the same shape as round-5 roots A2 and C). READ_ANSWER_MS is documented as 'The Hub's delivery deadline for a session command'. That deadline is an anonymous literal written twice in src/hub/remote-v2/commands.ts (`expiresAt: iso(Date.now() + 60000)` at :8 and :19), so nothing ties the copy to its source. The Hub already acts on it and projects the result. expirePendingCommands (delivery.ts:6-27) turns a still-pending command past its TTL into an operation deliveryFailure (409 command-expired) and clears row.pending. The operation GET then answers with that failure (read-model.ts:55, index.ts:327), which the panel already treats as the end of the read (`!observed.error`). For a command that was delivered but never answered (status received or admitted), the Hub applies no TTL (delivery.ts:13 skips non-pending, non-control commands). So the 60 s client timer is not the Hub's deadline in exactly the case FE4-004 is about.",
  "impact": "No wrong request: a save sent too early gets a visible 409 session-busy. The cost is on the next editor. If the Hub's TTL changes, the panel ends the read on a different clock than the Hub, and it is not obvious which value to change. The comment also says something false about the delivered-but-unanswered case: the panel frees Save while the Hub still holds the session's slot, and the copy calls this the Hub's deadline. acceptedAt is the browser's submit time, so the client timer fires before the Hub's own expiry even when the values agree.",
  "suggested_fix": "Let the Hub's projection decide the undelivered case: drop the timer, and rely on the operation's deliveryFailure, which already ends `reading` through observed.error. If the panel must also release a delivered read the machine never answers, make that a named panel policy (its own constant and comment, for example PANEL_READ_PATIENCE_MS), not a copy of the Hub value. If the Hub's TTL is meant to be shared, put it in src/remote-control (for example SESSION_COMMAND_TTL_MS) and import it in commands.ts:8, :19 and in the panel.",
  "evidence": "Read at 8e80b9b8e, not executed. reasoning-in-force.ts:8-9 (constant and doc comment), :52-60 (timer from action.submittedAt), :43 (follow settles when not queued). commands.ts:8 and :19 (the literal 60000). delivery.ts:6-27 (expiry: only pending, non-control commands get deliveryFailure command-expired; row.pending cleared). read-model.ts:55 (`if (operation.deliveryFailure) return json(operation.deliveryFailure, operation.status);`). Whether the expiry invalidation reaches the panel's operation query was not traced.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 9,
  "quote": "export const READ_ANSWER_MS = 60_000;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 9
  },
  "dedupe_key": "panel-copies-hub-session-command-ttl",
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The copied constant is real: reasoning-in-force.ts:9 repeats the literal 60000 of commands.ts:8 and :19 with nothing tying them, and the only signal for it is the branch's own comment. One supporting claim is wrong. For a read delivered and never answered, the bridge sends no received receipt, so the command stays pending and the Hub's expiry does run (delivery.ts:13-18). It writes deliveryFailure recovery-required, keeps row.pending (:22) and sends invalidations (index.ts:114). The 60 s is therefore the Hub's deadline in the FE4-004 case too; only an undelivered command gets command-expired and a freed slot. It is still true that the slot stays held after the timer. This makes the first fix option (rely on the operation's failure) stronger."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-003",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "One rule written twice in one module (round obligation 7). The new cardAnswerable (settings.tsx:101-102) checks that the deadline has not passed and that the card's expectedConfigVersion equals the record's. Confirmation, in the same file at :22, computes the same pair inline: `const expired=Date.parse(card.expiresAt)<=Date.now()` and `!expired&&card.expectedConfigVersion===record.config.configVersion`.",
  "impact": "None today. The two copies decide different things: whether the level follow settles, and whether the card buttons are enabled. If one is edited and the other is not, the follow stops reading a card the operator can still answer, or keeps reading one the buttons refuse.",
  "suggested_fix": "Have Confirmation's `allowed` use cardAnswerable(card, record) for its card terms, and keep only the controller terms inline.",
  "evidence": "settings.tsx:22 (Confirmation: expired and allowed), :101-102 (cardAnswerable), :111-112 (levelSettled uses it). Read, not executed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 101,
  "quote": "const cardAnswerable = (card: Control['CommandConfirmationRequest'] | null, record: Control['SessionRecord']) => card !== null",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 101
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w1:F-003",
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One fact, two sources (round obligation 7, counterpart contract). In this round T23 made the host report why a lowered command was refused: loweredCommandErrorCode (host.ts:38-39) writes errorCode 'busy' for a busy refusal and 'forbidden' for every other refusal, on both lowered paths (host.ts:754 and :1243). The Hub stores that CommandOutcome unchanged as the operation response (events.ts:96-114, updateOperation). In the same round T22 made the panel name a running turn as the cause of a refused level. It does not read the outcome's errorCode. It infers the cause from the session record's state when the refusal is observed (settings.tsx:258). The cause the panel shows and the cause the host decided therefore come from different places and can disagree.",
  "impact": "The code works today, and the cost falls on whoever reads or edits it next. The proxy is wrong in two narrow cases. (a) A `reasoning` invoke on a busy session is refused for a reason other than busy. For example, the host's availability drifted from the Hub projection the panel filtered on, so routing.validate refuses it (candidate-unavailable, errorCode 'forbidden'). The panel then shows the busy copy, 'request it again once the session is idle', and a retry at idle fails again. (b) A busy refusal is observed after the run has ended. The panel then falls back to the neutral 'unknown' copy, although the host said busy. A later change to the host's refusal reasons, such as a new reason code, must also be mirrored into a state guess that cannot express it.",
  "suggested_fix": "Read the cause from the outcome the host now sends: `levelReceipt?.errorCode === 'busy' ? 'busy' : 'unknown'` (Deny still comes first). Keep record.state out of the decision. Pin it with two panel cases: an outcome `rejected` with errorCode 'forbidden' on a busy record shows the neutral copy, and an outcome `rejected` with errorCode 'busy' on an idle record shows the busy copy.",
  "evidence": "Read at 8e80b9b8e, not executed. Host: host.ts:38-39 (loweredCommandErrorCode), :754 and :1243 (its two call sites; `keryx ctx rg -n --all 'loweredCommandErrorCode|? \"forbidden\"|errorCode: \"forbidden\"' src/session/host.ts` shows no other lowered-outcome mapping; :1102 is a Deny and :947 and :549 are other paths). The order of refusals in applyConfig is host.ts:713-721: stale-version, then policy-changed, then candidate-unavailable, then the queue limit, then confirmation, then busy. A non-busy refusal therefore reaches the outcome as 'forbidden' while a run may still be active. Bridge: bridge.ts:42 maps 'busy' to 'session-busy'. Hub: events.ts:96-114 stores the outcome with its errorCode. Panel: settings.tsx:56-57 (LEVEL_FAILURE_COPY), :258 (seenCause from record.state), :259-263 (kept as first seen). Consumers of errorCode values: `keryx ctx rg -n --all \"errorCode ?===? ?['\\\"](busy|forbidden)['\\\"]\" src apps/hub-web/src` lists only bridge.ts:42 and :44, so no hub-web code reads it.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 258,
  "quote": "const seenCause: LevelCause = chain?.denied === true ? 'denied' : level.isError ? 'unknown' : record.state === 'busy' ? 'busy' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 258
  },
  "dedupe_key": "level-refusal-cause-two-sources",
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w3:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root H; duplicate of review-architecture-w1:F-001. Its example (availability drifted, so routing.validate refuses with candidate-unavailable, coded forbidden, on a busy session) is the reachable one. The fix gives the fact one source."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-002",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "Pre-existing, recorded under round obligation 4. level-admission.ts says it is 'one home for the rule', and routing.ts's turn-time `available` now composes candidateReady and candidatesPublish from it (routing.ts:14-15 at head). Three other turn-time filters still write the same 'candidate ready and publishes the session level' test by hand: native-routing.ts:83-84, native-classifier.ts:90-91 and native-classifier.ts:274-275. Each one is `candidate.available && candidate.reason === \"none\" && candidate.reasoningEfforts.includes(level)`. These lines are not in this round's diff. git blame dates them to 29aadbb45 and e721699b3 (2026-11-04), before the merge base.",
  "impact": "No wrong value today, because every copy agrees. A later change to readiness or to the level clause, for example a per-candidate level policy, has to be made in the shared module and in these three sites. Otherwise the admission and the turn-time choice drift apart: a configuration is admitted, and then its turn refuses the candidate.",
  "suggested_fix": "Disposition per round obligation 4. Either route these three filters through candidateReady and candidatesPublish (a small change in the same contract), or name them out of scope in the PR body or open an issue. Then reword level-admission.ts's doc comment to list the sites that decide through it.",
  "evidence": "`keryx ctx rg -n --all 'reason === \"none\"|reasoningEfforts\\.includes' src apps/hub-web/src --glob '!*.test.*' --glob '!*generated*'` gives native-classifier.ts:90-91 and :274-275, native-routing.ts:83-84, level-admission.ts:16/22/44 (the shared module), sessions.ts:40 (the Hub's default baseline, readiness only, a different rule), session-workspace.tsx:170 (the header filter, listed in the round-5 F-001 class as out of diff) and session-settings.ts:20 (candidate listing for the model command). `git blame -L 83,84 src/session/native-routing.ts` and `git blame -L 89,92 / 273,276 src/session/native-classifier.ts` show commits 29aadbb45 and e721699b3.",
  "confidence": "high",
  "file": "src/session/native-routing.ts",
  "line": 83,
  "quote": "const available = candidate.available && candidate.reason === \"none\"",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 83
  },
  "dedupe_key": "turn-time-readiness-rule-hand-copies",
  "class_scope": {
   "sites": [
    "src/session/native-routing.ts:83-84",
    "src/session/native-classifier.ts:90-91",
    "src/session/native-classifier.ts:274-275",
    "src/session/routing.ts:14-15 (uses the shared predicates; correct)",
    "src/remote-control/level-admission.ts:15-24 (the shared predicates)"
   ],
   "enumeration_method": "keryx ctx rg -n --all for `reason === \"none\"` and `reasoningEfforts.includes` over src and apps/hub-web/src, excluding tests and generated files. Each hit was read and classed as a readiness-and-level decider or a different rule."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w3:F-002",
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-003",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "The busy-policy refusal is permanent for a given catalogue. The entry's busyPolicy does not change while the session idles. Yet both sides report it with the code clients treat as transient. The Hub answers 409 session-busy (session-operations.ts:68). The host answers rejected/busy (host.ts:1177), which the bridge maps to session-busy (bridge.ts:42). It is refused on an idle session too. The panel's own save chain classes session-busy as transient and retries on it (round-5 fix claim: 'transient codes (... session-busy ...) ... a refused level is retried').",
  "impact": "No in-repo producer reaches it, because every producer sends the entry's own policy or 'reject'. An API client that retries on session-busy would retry a request that can never succeed. Asked as a question: is session-busy the intended contract here, or should it be invalid-arguments, as for other requests the entry does not allow?",
  "suggested_fix": "If the refusal is meant to be permanent, answer 409 invalid-arguments, or another non-transient code, at session-operations.ts:68, and reject with a matching non-busy reason at host.ts:1177. Keep the two in step through busy-policy.ts, for example with an exported refusal code.",
  "evidence": "session-operations.ts:60 (idleFence runs first, so this refusal is not about the pending slot) and :68. host.ts:1177. bridge.ts:39-45 (knownRefusal). busy-policy.ts:11-13 (the predicate does not read the session state). Not executed.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 68,
  "quote": "if (!entryAdmitsBusyPolicy(entry, b.busyPolicy)) fail(409, \"session-busy\", \"Command catalogue entry does not let it wait for the idle boundary\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 68
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w3:F-003",
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D6-001",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "The level follow stops on an answered level card once its deadline passes, before the applied outcome can arrive. The round-5 performance fix (review-performance-w2:F-001) added a term to levelSettled: an outcome at confirmation-required whose card is no longer answerable (deadline passed, or config version moved) settles the follow. useAppliedReceipt turns that into enabled=false (remote-hooks.ts:170-173). TanStack evaluates enabled on every invalidation (query-core query.js:174-176 isActive), so a settled query is not refetched again. That is right for a card nobody answered. It is wrong for a card this panel answered Allow once just before the deadline. The Hub's command confirm changes only the confirmation row (session-operations.ts:49-51), and the original operation keeps confirmation-required with the same card and expiresAt until the machine's command-outcome (session-operations.ts:52-56, events.ts command-outcome updateOperation). The host lowers `reasoning` to applyConfig, cards a metered level change (host.ts:717-718), applies it on allow-once (host.ts:728) and only then emits the applied outcome (host.ts:753-756). If that outcome's invalidation reaches the panel after expiresAt, the follow is already disabled and the applied outcome is never read. Nothing else refetches the level operation: levelObserved.refetch is never called (settings.tsx uses only levelObserved.data and .error at :111, :153 and :324), and the Confirmation's onSuccess invalidation ran before the deadline. At 1a8ec58a9 the follow settled only on applied, rejected or recovery-required (terminalOutcome), so this sequence read 'applied' and cleared the pick. The config chain has the same window (Root A2) and got a 30 s grace for an answered card (ANSWER_GRACE_MS, settings.tsx:214-224). The level follow, a sibling of the same class, got none.",
  "impact": "Trigger: on a metered session the operator picks a level, the `reasoning` command asks a card, and the operator presses Allow once shortly before its deadline. Delivery, the host's apply, the event and the 100 ms coalesced invalidation then land after expiresAt; this is the window verifier r5 confirmed for the config card (R5-A2). Outcome: the session takes the level, but the panel's level step keeps 'Exact human confirmation is required' with the card marked Expired and its buttons disabled. The pick is never cleared (settings.tsx:254 clears it only on applied). Because the reasoning apply moved the config version, the draft turns stale. The operator is told nothing applied and has to use 'Use current versions' to clear the step. Nothing persisted is wrong; the panel reports the wrong result.",
  "suggested_fix": "Settle an expired level card only when this panel did not answer it. Record the answered confirmationId on allow-once in the level Confirmation's onAnswered, beside the existing deny branch at settings.tsx:327. In levelSettled, treat an answered card as settled only past expiresAt + ANSWER_GRACE_MS, or not at all, and leave applied, rejected and recovery-required to end it, as the config chain does. Add a case to remote-settings-save-chain.case.tsx on fake timers: levelCarded(now + 5 s), Allow once accepted, advance 6 s, then held.levelNow = applied and hubEvent(). Expect the pick cleared and no expired card. Keep the case at :443 for the unanswered card.",
  "evidence": "consumer-trace, read not run, at 8e80b9b8e. Producer of the predicate: settings.tsx:109-111 (levelSettled), :101-102 (cardAnswerable: Date.parse(card.expiresAt) > Date.now() and config version). Consumer: remote-hooks.ts:160-175 (useAppliedReceipt enabled = !(latest && settled(latest))), :11-24 (useRemoteQuery passes the function as enabled); apps/hub-web/node_modules/@tanstack/query-core/build/modern/query.js:174-176 (isActive resolves enabled at invalidation time; @tanstack/react-query 5.105.0). Hub: session-operations.ts:49-56 (confirm writes the confirmation row; 'only a native outcome changes the original operation's final disposition'). Host: host.ts:690 (proposed configVersion+1), :717-718 (confirmation-required for a metered level change), :728 (apply), :753-756 (command-outcome emitted after apply). Panel effects: settings.tsx:254 (pick cleared only on applied), :326-327 (level Confirmation; onAnswered handles deny only). Base: 1a8ec58a9 terminalOutcome = applied || rejected || recovery-required (prior review-performance-w2:F-001 quote). Refutation attempts: (a) Does the Hub move the level operation on confirm? No, :52-56. (b) Is there another refetch of the level operation? None: levelObserved.refetch is not referenced, and the next save resets it. (c) Does the record move (the reasoning apply bumps configVersion) settle it first? That arrives in the same invalidation batch as the operation, and the operation refetch starts before the re-render, so only the deadline leg survives. (d) Tests: save-chain case at :428 answers a card expiring in 2099, and :443 drives only an unanswered card, so no case sees this.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 110,
  "quote": "|| (outcome.status === 'confirmation-required' && !cardAnswerable(outcome.confirmation, record));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 110
  },
  "dedupe_key": "hub-panel-level-follow-settles-answered-card-at-deadline",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:109-111 (levelSettled: settles an answered level card at its deadline; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:214-224 (config card timer: answered card gets ANSWER_GRACE_MS and a refetch; correct)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:40 (read follow settles on status !== queued; a read has no card; not a member)",
    "apps/hub-web/src/features/remote/settings.tsx:107 (config follow: no settled predicate; not a member)",
    "apps/hub-web/src/features/remote/settings.tsx:345 (Commands panel follow: no settled predicate; not a member)"
   ],
   "enumeration_method": "Every useAppliedReceipt call in apps/hub-web/src read for its settled argument (keryx ctx rg useAppliedReceipt over apps/hub-web/src, plus the prior performance findings' list: settings.tsx config, level and Commands follows, reasoning-in-force.ts, session-workspace.tsx and sessions.tsx). Only the level follow settles on a deadline, and only the config chain handles an answered card past its deadline."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r06#review-degradation-w1:D6-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Behaviour delta reproduced by running one probe at both ends. Head 8e80b9b8e: level card answered Allow once, advance 6 s past a 5 s deadline, applied outcome then delivered -> readsAfterOutcome 0, selector 'high', assertion expected '' fails. Round base 1a8ec58a9 (scratch worktree, same probe): same sequence -> readsAfterOutcome 1, selector '', 'Applied by the local executor', test passes. Logs: scratchpad/verify-r6e/head-probe.log and base-probe.log.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E, level card. levelSettled (settings.tsx:109-110) settles on the deadline alone, and an accepted confirm changes only the remote_confirmation row (session-operations.ts:49-56), so the applied outcome is never read. Verifier r6e confirmed it by execution, and the same probe passes at 1a8ec58a9, so it is a regression of this round. Duplicate of review-frontend-w1:F-601 and of site 1 of review-frontend-w2:FE6-001. Rated minor while FE6-001 is major; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D6-002",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "The Confirmation answer now sends control.advanceVersion(record.version), which reads as the round-5 highload F-001 fix item (2), 'close most of the renewal window'. advanceVersion(base) returns the advanced value only when it equals record.version, else base (shared.tsx:117-122). Called with base = record.version, it returns record.version on every branch, so the request is byte-identical to before. The wrap decides nothing.",
  "impact": "No wrong outcome: the A1 fix now treats stale-version as transient and keeps the card answerable. The cost is to the next reader, who will believe the renewal race on /config/confirm is narrowed here when it is not. The same identity call sits in reasoning-in-force.ts read() (pre-existing).",
  "suggested_fix": "Send record.version plainly and say that the card tolerates the renewal's stale-version (CARD_ENDING_REFUSALS). Or advance from a version this panel actually sent, as the draft-based writers do (advanceVersion(draft.sessionVersion)).",
  "evidence": "base-diff, read: slice-01 lines 440 (base: expectedSessionVersion:record.version) and 446 (head: control.advanceVersion(record.version)); shared.tsx:117-122 (advanceVersion body).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 23,
  "quote": "body:{expectedSessionVersion:control.advanceVersion(record.version),controller:control.binding,confirmationId:card.confirmationId",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 23
  },
  "degradation_class": "debt",
  "global_id": "2026-12-20-branch-origin-main-r06#review-degradation-w1:D6-002",
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D6-003",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "Counterpart mismatch inside this round. T23 made the host publish errorCode 'busy' for a lowered command it refuses as busy (host.ts:38-39; 'busy' is in the CommandOutcome errorCode enum). T22's panel still infers the cause from record.state at the moment the refusal is first seen. Each half was written in its own lane, and the panel does not read the code the host now sends. Two outcomes follow. A busy refusal read after the turn ended shows the neutral copy. A non-busy refusal while a turn runs is blamed on the running turn: the lowered reasoning command checks routing.validate before the busy check (host.ts:715 before :719), so a candidate-unavailable refusal on a busy session carries errorCode 'forbidden'.",
  "impact": "Copy only, on rare paths. The second case is the UX-203 shape in a narrower form: the operator is told to retry once idle, and that retry will be refused again.",
  "suggested_fix": "Take the busy cause from levelReceipt.errorCode === 'busy', and fall back to neutral wording otherwise. Keep 'denied' from the panel's own Deny.",
  "evidence": "read: host.ts:38-39 (loweredCommandErrorCode), :713-721 (validate, then the busy branch), :1243 (outcome errorCode); src/remote-control/generated/types.ts:51 (errorCode enum includes busy); settings.tsx:255-264 (levelFailed, seenCause, cause effect).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 258,
  "quote": "const seenCause: LevelCause = chain?.denied === true ? 'denied' : level.isError ? 'unknown' : record.state === 'busy' ? 'busy' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 258
  },
  "degradation_class": "behaviour-delta",
  "global_id": "2026-12-20-branch-origin-main-r06#review-degradation-w1:D6-003",
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "The fix claims the restart leg of root B: 'a suspended one by reauthorize then remove'. No real machine can take that path. On the machine, a reauthorize-queue for a config item goes through the bridge before the host. The bridge derives the replacement ConfigChange from the ledger's record of the original operation: `validateControl('ConfigChange', { ...(validateControl('ConfigChange', source.body).ok ? source.body as object : {}), ...pins, busyPolicy: 'queue-at-idle' })` (bridge.ts:794). If that fails, it throws `MachineError('payload-conflict')` (bridge.ts:795-796). The ledger body of a misfiled item is the Hub's invoke-command body, the CommandInvoke (bridge.ts:822 `rememberOperation(operationId, ... body: command.body)`). So the derived ConfigChange has no baselineCandidateId, routing or reasoningEffort, and the bridge refuses. host.apply is never called. The item cannot be removed either: the host refuses remove-queue of a suspended item (host.ts:1132 `if (item.state !== \"queued\") ... forbidden`, the same on 792e97a96 host.ts:1071), and so does the Hub (session-operations.ts:27). These lines have been unchanged since 5e6e33e7f, so the base bridge and the head bridge behave alike, and upgrading the machine does not help. The new tests cannot see this. host.test.ts 'review r5 root B: a suspended config item an older host queued from `reasoning` is cleared by reauthorizing and removing it' reauthorizes through reauthorizeQueuedItem, which calls host.apply directly (host.test.ts:770). queue-replacement.network.test.ts uses a fake peer that answers the reauthorize as applied and emits the replacement itself (the quoted line, then :76-79). bridge.queue.network.test.ts drives the real Hub, bridge and host, but only for the queued leg.",
  "impact": "Trigger: an older machine queued a lowered `reasoning`, `model` or routing invoke (the root B producer). A serve restart, or the machine upgrade that is the natural remedy, then suspends the item (host.ts:186). Outcome: the Hub now lists the item as suspended. The operator's only action, Reauthorize, is refused by the machine. Remove is refused by both the Hub and the host. The item stays suspended for good. pendingQueueCount counts it (host.ts:84), so every later ConfigChange and lowered config command is refused busy at idle (host.ts:707; host.test.ts asserts exactly this for 'held'). The operator can never again change the model, the level or routing of that session from the Hub. It is better than base: the queued leg is fixed, and the projection no longer freezes. It is still the user-blocking half of round-5 root B that the fix claims closed.",
  "suggested_fix": "Give a suspended misfiled item a terminal path that survives the real bridge. One option: let the host's remove-queue accept a suspended item, and let the Hub's queueMutation accept DELETE of a suspended misfiled row (misfiledQueueRow). The head host then clears it directly. Another option: in bridge.ts reauthorize-queue, for a config item whose ledger body is a CommandInvoke, reauthorize with the host's own queued ConfigChange instead of deriving one from the ledger body. Either way, add a bridge.queue.network.test case with the real Hub, bridge and host: the waitingReasoning entry queues the item, a host restart suspends it (the restartHost pattern), it is cleared through the Hub, and a later ConfigChange applies. Reword the host.test and queue-replacement comments so they no longer claim a path the bridge refuses.",
  "evidence": "consumer-trace, read not run. Followed the Hub's reauthorize-queue for a misfiled config row to its effect. session-operations.ts:22-25 (Hub admits it) -> sessionCommand -> machine bridge.ts:788-797: `item` found suspended, `source = this.ledger!.operation(item.operationId, sessionId)`, then the config derivation at :794 and the `payload-conflict` throw at :795-796. This runs before the application block at :812-838 that calls host.apply. Ledger body: bridge.ts:822 records `command.body` for every non-queued command, the CommandInvoke for invoke-command (ledger.ts:516-526). Remove of a suspended item: host.ts:1131-1132 at head, 792e97a96 host.ts:1070-1071 at base, session-operations.ts:27 on the Hub. `keryx ctx run -- git log -L788,796:src/lib/hub-machine/bridge.ts` shows only 5e6e33e7f (main) for those lines. Refute: (a) Another machine path that reauthorizes a config item: no. bridge.ts:794 is the only derivation, and `replacementOperation` feeds the only rememberOperation for it (:822). (b) The ledger might store the lowered ConfigChange: no. The lowering happens inside host.apply (host.ts:1236-1240) after the ledger write. (c) A Hub-side clearance without the machine: no. drain never delivers it (queue.ts:57), and queueMutation always goes to the machine (:32). (d) The tests: host.test.ts:770 calls host.apply, and the queue-replacement peer is fake. No test drives a restart through the bridge.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/queue-replacement.network.test.ts",
  "line": 75,
  "quote": "const sentReauthorize=await q.s.peer.next('session-command');expect((sentReauthorize.payload as FrameOf<'session-command'>['payload']).kind).toBe('reauthorize-queue');",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 75
  },
  "dedupe_key": "misfiled-suspended-config-item-reauthorize-refused-by-bridge",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:794-796 (reauthorize derivation for a config item: payload-conflict when the ledger body is not a ConfigChange; the defect site, unchanged since 5e6e33e7f)",
    "src/lib/hub-machine/bridge.ts:822 (ledger stores the invoke-command body, a CommandInvoke)",
    "src/session/host.ts:1131-1132 (remove-queue refuses a suspended item)",
    "src/hub/remote-v2/session-operations.ts:27 (Hub refuses DELETE of a suspended row)",
    "src/session/host.ts:84, :707 (the suspended item keeps config changes refused busy)",
    "src/session/host.test.ts:989 (new root B case: reauthorizes on the host directly, bypassing bridge.ts:794)",
    "src/session/host.test.ts:934 (pre-existing class member: a reauthorized lowered `model` item, also reachable only bypassing the bridge)",
    "src/hub/remote-v2/queue-replacement.network.test.ts:75-79 (new root B case: fake peer answers the reauthorize)",
    "src/lib/hub-machine/bridge.queue.network.test.ts (new real Hub+bridge+host case covers the queued leg only; correct for that leg)"
   ],
   "enumeration_method": "Every machine path that can move a suspended host queue item: `keryx ctx rg -n --all \"remove-queue|\\\"removed\\\"\" src/session/host.ts` (host.ts:1122-1157, the only queue mutation branch) and the bridge's queue-mutation handling at bridge.ts:788-797 (the only reauthorize derivation). Every test that reauthorizes a config item: `keryx ctx rg -n --all \"sentReauthorize=await|reauthorizeQueuedItem\\(current\"` over host.test.ts and queue-replacement.network.test.ts (host.test.ts:854, 859-865, 934, 989, and queue-replacement:75). Only the misfiled ones (lowered-command items: :934, :989, queue-replacement:75) hit the bridge refusal. The ConfigChange-backed ones pass bridge.ts:794."
  },
  "degradation_class": "blind-test",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r06#review-degradation-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Duplicate of review-regression-w2:RR-401: same root, same sites bridge.ts:794-796, session-operations.ts:27 and host.ts:1132. The same probe run applies: the reauthorize of a suspended misfiled config item was refused with payload-conflict by the real bridge before host.apply, DELETE was refused with 409 stale-version, the item stayed suspended, and a later reasoning change and routing switch were rejected busy. The control without the item applied both. The blind-test half holds too: no existing test drives this path through the bridge. host.test.ts calls host.apply directly, and queue-replacement.network.test.ts uses a fake peer that answers the reauthorize as applied.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root F. bridge.ts:794-796 rebuilds the replacement from the ledger body, a CommandInvoke, and throws payload-conflict; DELETE of a suspended item is refused by the Hub (session-operations.ts:27) and the host (host.ts:1132). Confirmed by execution (r6f). The quoted test pins a sequence no real machine produces. Its host.ts:186, :84 and :707 are line numbers of the round base; at head they are :194, :92 and :719. Duplicate of review-regression-w2:RR-401."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-002",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "Root A2 residual. The grace and re-read now apply only once this panel has heard the Hub accept its answer. cardAnswered is set by markAnswered from Confirmation's onAnswered, which runs on success (settings.tsx:166, :314), or from a payload-conflict (:318). An Allow once clicked just before the deadline can reach the Hub in time and be accepted. If its response comes back after the browser timer fired at expiresAt, the timer sees cardAnswered false and ends the chain 'config-expired'. markAnswered then does nothing, because the phase is no longer 'waiting' (:166). The change applies, and the level is not sent.",
  "impact": "Trigger: Allow once in the last moments before the card's deadline. The request arrives before the Hub's deadline, and the response arrives after the browser's. The window is about one network leg, wider when the Hub's clock runs behind the browser's. Outcome: the false notice 'Not sent: the configuration change was not confirmed before its card expired.' next to 'Applied by the local executor', and the picked level is lost. Narrow window, so minor.",
  "suggested_fix": "Mark the chain as answering when the allow-once request starts (an onAnswering callback, or the mutation's onMutate), and treat an answer in flight like an accepted one: wait out the grace, then re-read. A refusal of that answer then ends the chain or clears the mark, as it does now. Add a case: hold the /config/confirm response past the advanced deadline, then resolve it 200 and apply the change. Expect one reasoning invoke and no expired notice.",
  "evidence": "consumer-trace, read not run. settings.tsx:213 (cardAnswered from waiting.answered), :216-221 (timer: unanswered ends at the deadline without a read), :166 (markAnswered only in phase 'waiting'), :314 (onAnswered on success), :23 (answer() refuses a click only after expiresAt by the browser clock). The Hub accepts by its own clock (config.ts configConfirm and authorizeConfirmation). Refute: (a) no 'answering' state exists (`keryx ctx rg markAnswered|onAnswered settings.tsx`: 4 hits, all on success or payload-conflict); (b) the save-chain cases answer and await `confirms()` before advancing the clock (answeredSave, then advance), so none holds a response across the deadline.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 220,
  "quote": "if (!cardAnswered) { end.current(waitingId, 'config-expired'); return; }",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 220
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r06#review-degradation-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe (b1) at head, the case this finding proposes: hold the /config/confirm response past the advanced deadline, resolve it, apply the change -> 0 reasoning invokes and the expired notice beside 'Applied by the local executor' (test expected 1 invoke and failed). markAnswered arrives after endChain and changes nothing.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E, config card with the answer in flight; duplicate of site 2 of review-frontend-w2:FE6-001. Confirmed by execution (r6e, case b1): 0 reasoning invokes and the expired notice beside the applied receipt. Rated minor while review-degradation-w3:F-001 and FE6-001 are major; flagged."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w3:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "Residual of round-5 F-001 after b5cf951b7. The fix stops the expiry timer from ending a chain whose card answer the Hub has already accepted: cardAnswered (:213) adds ANSWER_GRACE_MS and re-reads. But cardAnswered turns true only through markAnswered, which runs from Confirmation's onSuccess (:23 'onSuccess:()=>onAnswered?.(decision)', wired at :314). It does not turn true while the allow-once POST is still in flight. Confirmation.answer (:23) accepts a click up to the browser's own deadline. So a click in the last round trip before expiresAt leaves the request pending when the timer fires. With cardAnswered false, the timer ends the chain 'config-expired' (:220). The POST then succeeds, because the Hub checks the deadline on its own clock when the answer arrives (config.ts authorizeConfirmation). markAnswered then does nothing, because it acts only while phase === 'waiting' (:166). onAnswered also does nothing: it captured the earlier render's waitingId, and that chain is already skipped.",
  "impact": "Trigger: a save with a picked level plus a baseline or routing switch. The configuration card is shown, and the operator presses Allow once within one /config/confirm round trip of the card's expiresAt (browser clock). Outcome: the panel shows 'Not sent: the configuration change was not confirmed before its card expired.' and frees Save. The Hub accepted the answer, the host applies the switch, and the picked level is never sent, so the session keeps the stored level. This is the same wrong, lost result as round 5. The window has shrunk from host apply plus event latency to one POST round trip, but it is still reachable whatever the clock skew, because the click gate and the timer read the same browser clock.",
  "suggested_fix": "Treat an answer in flight as answered for the expiry decision. Let Confirmation report the click before the request, for example an onAnswering(confirmationId) called just before action.mutate, and record it in the chain (answered, or a separate answering field cleared by onRefused). Then the timer at :219-222 takes the grace-and-re-read branch whenever an answer is pending or accepted, and keeps the immediate 'config-expired' only for a card nobody answered. Add a case to remote-settings-save-chain.case.tsx: hold hub.confirm open, advance fake timers past expiresAt, resolve the confirm with 200, then apply the change, and assert one reasoning invoke and no levelSkippedExpired text.",
  "evidence": "consumer-trace, read at 8e80b9b8e, not run. settings.tsx:22-23 (Confirmation: a click is refused only when Date.parse(card.expiresAt)<=Date.now(); onAnswered is called only on onSuccess). :166 (markAnswered acts only on phase 'waiting'). :211-224 (the timer reads cardAnswered, and an unanswered card ends at once with 'config-expired'). :313-319 (onAnswered and onRefused wiring). The Hub keeps the operation carded after an accepted answer until the machine's receipt (round-5 verifier, config-confirm-refusals.network.test.ts:13). Refute attempts: (a) Does any effect reopen a chain ended 'config-expired' when the applied receipt or the answer success arrives later? No: endChain and end.current set phase 'skipped' (:165), and the chain effect (:200-207) acts only on a waiting chain. (b) Does the timer effect depend on the confirm mutation's pending state? No: its dependencies are [waitingId, cardExpiresAt, cardAnswered] (:224), and the chain cannot see Confirmation's action.isPending. (c) Is the window covered by a test? `keryx ctx rg` over apps/hub-web/tests finds the grace cases (save-chain.case.tsx:133, :152, which answer and resolve before the deadline), an in-flight answer refused after a supersede (:285-299), and the unanswered expiry (reasoning.case.tsx:120). No case resolves a pending answer with 200 after expiresAt. Base: at 343ccb591 the chain had no timer, and a late confirm still sent the level.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 220,
  "quote": "if (!cardAnswered) { end.current(waitingId, 'config-expired'); return; }",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 220
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:220 (timer: unanswered branch ends 'config-expired' while an answer may be in flight; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:221 (timer: answered branch re-reads after the grace; correct)",
    "apps/hub-web/src/features/remote/settings.tsx:23 (Confirmation.answer: reports the answer only on success, so pending is invisible to the chain)",
    "apps/hub-web/src/features/remote/settings.tsx:166 and :314 (markAnswered/onAnswered: no effect once the chain is skipped)",
    "apps/hub-web/src/features/remote/settings.tsx:200-203 (config-failed, follow-failed, queue end, no-control: server or lease driven; not members)",
    "apps/hub-web/src/features/remote/settings.tsx:233 (superseded: refetch then end; not a member)",
    "apps/hub-web/src/features/remote/settings.tsx:317 (confirm-refused: on a card-ending Hub refusal only; not a member)"
   ],
   "enumeration_method": "keryx ctx rg -n --all 'endChain\\(|end\\.current\\(|setTimeout\\(' apps/hub-web/src/features/remote/settings.tsx at head: 9 chain-end writers and 2 timers, each read. The expiry timer (:219) is the only end decided by the browser clock without a server answer. The other timer (:248) resends a level and ends nothing."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r05#review-degradation-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E, config card with the answer in flight; duplicate of site 2 of review-frontend-w2:FE6-001. Confirmed by execution (r6e). Two details: the check on arrival is configConfirm (config.ts:36), while authorizeConfirmation (:45-50) checks again at delivery and the host once more (host.ts:1093), so the answer must also reach the machine in time. The window is wider than one POST, because markAnswered waits for the invalidation refetch (review-logic-w1:F-001)."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:F-601",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The round-5 performance fix (levelSettled) stops following the `reasoning` operation once its card can no longer be answered by the browser clock. The rule does not know whether this panel's answer was accepted. On the Hub, an accepted answer does not move the original command operation. session-operations.ts invoke('confirm') rewrites only the remote_confirmation row and returns the reservation, and its comment says 'only a native outcome changes the original operation's final disposition'. So after Allow once, GET /operations/<level-op> still reads confirmation-required with the same card until the machine's command-outcome. If the deadline passes before that outcome reaches the panel, the next invalidation finds the query settled (useAppliedReceipt's enabled function runs cardAnswerable against Date.now()). The applied outcome is then never fetched. This is the root-A2 shape the round fixed for the configuration card, now on the level card. The config card got `answered` plus ANSWER_GRACE_MS. The level card records only `denied`, so it has no accepted-answer state. Sibling in the same class: while the accepted confirm-command holds the session's Hub slot, levelHolds is false, because the operation reads confirmation-required, not queued. Save stays enabled with the pick still set. A second Save sends `reasoning` again, the Hub refuses it 409 session-busy, and that error replaces the first operation's follow. This is the highload F-002 outcome by another state.",
  "impact": "Trigger: a metered session asks a card for the `reasoning` command, and the operator presses Allow once within the time the confirm takes to reach the machine and its outcome takes to reach the panel (delivery, host apply, event, 100 ms coalesce) before the card's browser-clock deadline. A browser clock ahead of the Hub's moves the same window. Outcome: the level applies on the session, but the panel keeps the level card with its 'Expired' notice and the status 'Exact human confirmation is required'. The pick is never cleared, because clearPick runs only on 'applied'. Save is enabled, and saving again resends the level or gets session-busy. Nothing persisted is wrong, and a resend of the same level is harmless. The cost is a status the operator will read as 'my level did not go'. The window is narrow, about one round trip before a 120 s deadline (host DECISION_TTL_MS), and the deadline is shown on the card.",
  "suggested_fix": "Give the level card the config card's treatment. Pass onAnswered for 'allow-once' too, and record the answered confirmationId on the chain (as markAnswered does for the config card). In levelSettled, settle a confirmation-required outcome only when its card was not answered by this panel and is past its deadline. For an answered card, settle only after a grace period (ANSWER_GRACE_MS) past the deadline. Count an answered, not yet terminal level operation as holding the slot in levelHolds. Add a case beside 'a level card that can no longer be answered is not read again': levelCarded with a deadline 5 s ahead, Allow once accepted, the clock advanced past the deadline, then held.levelNow = applied and a Hub event. Expect the selector to clear to '' and Save to stay disabled before the outcome arrives.",
  "evidence": "Read at 8e80b9b8e, not executed. settings.tsx:101-102 (cardAnswerable: deadline and config version only), :109-111 (levelSettled passed to useAppliedReceipt), :153 (levelHolds: status 'queued' only), :254 (clearPick on 'applied' only), :326-327 (level Confirmation: onAnswered records only 'deny'). Config-card counterpart: :166 (markAnswered), :213-224 (answered plus ANSWER_GRACE_MS plus refetch). api/remote-hooks.ts useAppliedReceipt: enabled = !(latest && settled(latest)), evaluated when an invalidation arrives. Hub: src/hub/remote-v2/session-operations.ts invoke('confirm') sets pending.outcome on the remote_confirmation row only and returns `{ ...pending.outcome, operationId: original.id }`. The original operation is not updated (comment 'only a native outcome changes the original operation's final disposition'). src/session/host.ts:756 emits command-outcome for a lowered command. Tests: remote-settings-save-chain.case.tsx:428 drives Allow once only with a 2099 deadline; :443 drives an unanswered card past its deadline. No case answers a level card and then crosses its deadline.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 110,
  "quote": "|| (outcome.status === 'confirmation-required' && !cardAnswerable(outcome.confirmation, record));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 110
  },
  "dedupe_key": "hub-panel-level-follow-settles-after-accepted-answer",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:109-111 (levelSettled: settles an answered card at the deadline; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:153 (levelHolds: an answered card's confirm-command holds the Hub slot but is not counted; sibling)",
    "apps/hub-web/src/features/remote/settings.tsx:326-327 (level Confirmation: no accepted-answer state recorded)",
    "apps/hub-web/src/features/remote/settings.tsx:213-224 (config card: answered plus grace plus refetch; correct, the pattern to mirror)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:43 (read follow settles on any non-queued status; reasoning.show asks no card, not a member)",
    "apps/hub-web/src/features/remote/settings.tsx:107 and :331 (config and Commands follows pass no settled predicate, so they keep following; not members)"
   ],
   "enumeration_method": "Every useAppliedReceipt call in apps/hub-web/src/features/remote read at head (settings.tsx:107, :111, :331; reasoning-in-force.ts:43), each checked for whether it can settle while the Hub still holds an accepted answer's original operation at confirmation-required. Every Confirmation render in settings.tsx (:313 config, :326 level, :347 Commands) checked for what it reports on success."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w1:F-601",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same probe, site (a), head 8e80b9b8e: after an accepted level Allow once and expiresAt passing, the applied outcome is never fetched (GET /operations/level-op stays at 2 across two Hub events), the pick stays 'high', Save is enabled, status reads 'Exact human confirmation is required', 'Expired' shows on re-render. Sibling claim also observed: right after the accepted answer, before the deadline, saveEnabled is true while the operation is still confirmation-required. Control before the deadline clears the pick. At 1a8ec58a9 the after-deadline case passes (pick cleared, reads continue).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E, level card; duplicate of review-degradation-w1:D6-001. Confirmed by execution (r6e). Its sibling claim also reproduced: Save is enabled right after the accepted answer (levelHolds reads only queued, settings.tsx:153), while on the Hub the confirm command holds the slot. Rated minor while review-frontend-w2:FE6-001 is major; flagged."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:F-602",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "The new fault notice puts the candidate's raw reason code into the localized sentence: 'The model local/other cannot be used now (budget).' and the RU 'Модель … сейчас недоступна (budget).'. The codes are not-connected, local-policy, budget, consent-required, plus the module's own unlisted and unavailable. They are English protocol identifiers in both languages. The baseline select already shows the raw reason (settings.tsx:284), so this follows an existing pattern, now in error copy that tells the operator what to fix.",
  "impact": "No wrong behaviour. A RU operator reads an English code, and consent-required or local-policy does not say which local step to take. The cost is copy quality.",
  "suggested_fix": "Map ConfigurationFault['reason'] to translated phrases in remote.en.ts and remote.ru.ts, for example configFaultReasons.budget, and pass the translated phrase.",
  "evidence": "settings.tsx:274-277 (faultCopy), src/remote-control/level-admission.ts:31 (reason union), remote.en.ts and remote.ru.ts configFaultCandidate (slice-01 lines 857, 866), save-chain case :531 asserts '(budget)'.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 276,
  "quote": "t('configFaultCandidate', { candidate: candidateLabel(value.candidateId), reason: value.reason })",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 276
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w1:F-602",
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE6-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The panel decides a card is dead from its deadline alone, but does not count the operator's own answer. Two sites. (1) Level card. The round-5 fix for performance-w2 F-001 makes levelSettled stop following the `reasoning` operation once its card can no longer be answered by the browser clock. The Hub does not move the original operation when a command card is answered: session-operations.ts:50-53 rewrites only the remote_confirmation row, with the comment 'only a native outcome changes the original operation's final disposition'. So after an accepted Allow once, GET /operations/<level-op> still answers confirmation-required with the card until the machine's outcome is ingested. If that outcome arrives after expiresAt, the follow query has already been disabled by levelSettled. Later Hub events do not refetch it; the case 'a level card that can no longer be answered is not read again on later Hub events' pins that suppression. The level card's onAnswered (settings.tsx:327) records only a Deny, so nothing tells levelSettled that this panel's answer was accepted. The config side solved the same race with `answered` and ANSWER_GRACE_MS. The level side has no counterpart. (2) Config card, answer in flight. The expiry timer's unanswered branch (settings.tsx:220) ends the chain at once as config-expired. `cardAnswered` turns true only in the confirm mutation's onSuccess (settings.tsx:23, :314). An Allow once clicked less than one round trip before expiresAt is accepted by the Hub, because the Hub checks expiry on arrival (config.ts:36). But the panel's timer fires while the POST is still in flight, and endChain then makes markAnswered a no-op because the phase is no longer 'waiting'. LY-501's fix text named this pending case. The round-5 tests answer and await the confirm before the clock moves (answeredSave), so neither site is pinned.",
  "impact": "(1) A level the operator allowed applies on the machine, but the panel stops reading it. The pick is never cleared, because levelStatus never becomes 'applied'. The level step keeps showing the card marked Expired, with status 'Exact human confirmation is required', for a level that is in force. (2) The configuration change applies, the picked level is never sent, and the panel says 'Not sent: the configuration change was not confirmed before its card expired.' beside an applied receipt. This is the same wrong outcome that degradation-w1 F-001 and FE5-001 were filed for, reached through the in-flight window.",
  "suggested_fix": "Give both cards one rule. A card this panel answered, or is answering, stays live until ANSWER_GRACE_MS past its deadline. Let Confirmation report the start of an answer as well as its outcome, for example onAnswering(confirmationId) called before action.mutate, with onRefused clearing the mark. Keep the answered or answering confirmationId for both kinds of card: on the chain for the config card, and in a ref or on the chain for the level card. In levelSettled, a confirmation-required outcome whose card was answered is settled only after expiresAt + ANSWER_GRACE_MS. In the config timer, take the answered branch (grace, then refetch) when an answer is in flight. Add two fake-clock cases. In the first, the level card is answered, the clock moves past its deadline, then held.levelNow becomes applied and a Hub event arrives: assert the pick clears. In the second, the confirm POST is held open across expiresAt, then resolves queued, and the change applies: assert the level is sent.",
  "evidence": "Read at 8e80b9b8e. settings.tsx:101-102 cardAnswerable (deadline and config version only). :109-111 levelSettled passed to useAppliedReceipt. remote-hooks.ts useAppliedReceipt: enabled is false once settled(latest), so invalidations do not refetch. :327 level-card onAnswered stores only deny. :213 cardAnswered, :216 grace applied only when answered, :220 unanswered branch ends immediately. :23 Confirmation calls onAnswered only from mutate onSuccess. Hub: session-operations.ts:41 approval-expired check on arrival, :50-53 original operation untouched on confirm. config.ts:36 the same arrival check for config cards. Tests: save-chain case 'an answer accepted just before the deadline keeps the wait past it' answers and awaits idle() before advance(6_000). 'a level card answered Allow is followed until the level applies' uses a 2099 deadline. No case holds the confirm open across the deadline.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 110,
  "quote": "    || (outcome.status === 'confirmation-required' && !cardAnswerable(outcome.confirmation, record));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 110
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:110",
    "apps/hub-web/src/features/remote/settings.tsx:220",
    "apps/hub-web/src/features/remote/settings.tsx:327",
    "apps/hub-web/src/features/remote/settings.tsx:23"
   ],
   "enumeration_method": "keryx ctx rg -n 'expiresAt|cardAnswerable' apps/hub-web/src/features/remote. The panel's decisions that a card is dead by its deadline are cardAnswerable (settings.tsx:101) used by levelSettled (:110), and the config expiry timer (:214-224). Confirmation's own expired flag and answer guard (:22-23) only gate a new answer, and are correct. The Commands panel follow (:331) passes no settled predicate and keeps following. runs.tsx:30-31 is a tool approval, not a reasoning or config card, so it is out of this contract."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w2:FE6-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "cd apps/hub-web && bunx vitest run --reporter=verbose tests/verify-r6e-probe.case.tsx (probe on the shared mock Hub tests/remote-settings-hub.tsx, fakeClock as in the suite; copy kept at /private/tmp/claude-502/s/740852265146/scratchpad/verify-r6e/verify-r6e-probe.case.tsx; log head-probe.log) -> 3 failed, 2 passed. Site (a): level-only save, levelCarded(now+5 s), Allow once accepted (levelConfirms 1), advance 6 s, then held.levelNow = applied and two hubEvent() -> GET /operations/level-op count stays 2 (readsAfterOutcome 0), selector stays 'high' (expected ''), Save enabled, status 'Exact human confirmation is required', and the card shows the 'Expired' alert on the next render. Control with the outcome delivered 3 s after the answer (before expiresAt): reads 4, pick cleared, 'Applied by the local executor' -> pass. Same probe at round base 1a8ec58a9 (scratch git worktree, head's remote-settings-hub.tsx copied in as verify-r6e-hub.tsx; log base-probe.log): the after-deadline case passes, reads continue (readsAfterOutcome 1) and the pick clears, so (a) is new this round. Site (b1): chained save, card expiresAt now+5 s, /config/confirm accepted on arrival (held.configOp.answered true) but the response held; advance 6 s -> 'Not sent: the configuration change was not confirmed before its card expired.', Save enabled; release the response, machineApplies(), show(switched()) -> config 'Applied by the local executor' shown beside the Not sent notice, reasoning invokes 0 (expected 1). Site (b2): confirm answered at once, the awaited invalidation refetch of GET /operations/config-op held (isFetching 1, isMutating 1, so markAnswered has not run); advance 6 s -> same config-expired end; after release and apply, reasoning invokes 0. Control (b) with the POST and its refetch settled before the deadline -> reasoning invokes 1, pass.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E, both sites, confirmed by execution (r6e). Site 1 is the levelSettled regression. Site 2 is the unanswered branch at settings.tsx:220, taken while the confirm is in flight. The config side already has the grace rule (:213-222), so one rule for both cards makes the panel more consistent. This is the fullest statement of the root."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE6-002",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "This is a counterpart mismatch introduced this round. T23 (8e80b9b8e) made the host report the busy refusal of a lowered `reasoning` command with its own code: host.ts:38-39 loweredCommandErrorCode returns 'busy' for a busy refusal and 'forbidden' for every other refusal. The panel ignores the outcome's errorCode. It still infers the cause from record.state at the render where the refusal is first seen. Its own fixtures show both directions of the mismatch. The case at remote-settings-reasoning.case.tsx:305 sends errorCode 'busy' on an idle record, and the panel takes the no-cause branch. The case at :253 sends errorCode 'forbidden' on a busy record, a refusal the host never gives for a running turn, and asserts the running-turn copy.",
  "impact": "There are two failure modes. When a turn ends and the idle session-state arrives in the same invalidation batch as the busy refusal, which is likely for short turns, the operator reads 'The session did not take the level.' with no remedy, although the host said busy. When the host refuses for another reason while the record shows busy, the panel says 'A session running a turn refuses it; request it again once the session is idle', and retrying at idle fails again.",
  "suggested_fix": "Read the cause from the producer: 'busy' when levelReceipt.errorCode === 'busy', 'denied' when this panel denied the card, otherwise 'unknown'. Keep record.state only as a fallback for an HTTP refusal, if at all. Change the :253 fixture to errorCode 'busy'. Add a case where errorCode 'forbidden' arrives on a busy record and assert the no-cause copy.",
  "evidence": "settings.tsx:258-264 (seenCause, kept first-seen), :56-57 LEVEL_FAILURE_COPY. host.ts:33-39 (added in 8e80b9b8e, per git log -- src/session/host.ts). bridge.queue.network.test.ts round-5 case expects status rejected with errorCode 'busy' for a reasoning command behind a running turn. remote-settings-reasoning.case.tsx:253-262 (forbidden on busy shows busy copy) and :305-314 (busy on idle, regex matches the unknown copy too).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 258,
  "quote": "  const seenCause: LevelCause = chain?.denied === true ? 'denied' : level.isError ? 'unknown' : record.state === 'busy' ? 'busy' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 258
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w2:FE6-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root H; duplicate of review-architecture-w1:F-001. It is right that the fixtures contradict the producer: remote-settings-reasoning.case.tsx:254 answers forbidden for a running turn, where the host answers busy, and the case at :305 answers busy on an idle record with a pattern that both copies match."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE6-003",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The case 'a late refusal of an earlier save's card answer does not end the save that replaced it' cannot reach the code it names. When the second save starts, action.mutate builds a new mutation. action.data becomes undefined while the PUT is pending, and the follow's key carries an undefined operation id. So `receipt` is undefined and the first config Confirmation unmounts (settings.tsx:313). TanStack Query 5.105's MutationObserver drops an unsubscribed observer from its mutation (mutationObserver.ts onUnsubscribe, :139-142). Per-call mutate callbacks run only through onMutationUpdate on a subscribed observer. So `refuse(refusal(409, 'approval-expired'))` reaches no onRefused, and the chain-id guard in endChain is never exercised. The neighbouring case at :283 keeps the card mounted and does exercise the phase guard.",
  "impact": "The case passes whether or not onRefused checks the chain identity. A later change that ends whichever chain is waiting would stay green here. The comment tells the next reader that a guard is pinned when it is not.",
  "suggested_fix": "Either drop the case and state that a replaced save always unmounts the earlier card's answer, or make it reach the guard. Keep the first Confirmation mounted while a second chain starts: for example, a level-only follow-up that does not reset `action`, or a test-only wrapper that invokes onRefused with a stale id. Assert that onRefused ran, for example through a spy on endChain's effect or by checking the copy appears in the unguarded mutant.",
  "evidence": "settings.tsx:107 (receipt = observed.data ?? action.data), :176-179 (save calls action.mutate), :313 (Confirmation rendered only while receipt.confirmation). apps/hub-web/node_modules/@tanstack/query-core/src/mutationObserver.ts:139-143 onUnsubscribe removes the observer, :217-231 mutate stores the per-call options, which are notified only to a subscribed observer. package.json @tanstack/react-query 5.105.0. Not run: I ran no tests. Mutation pass M6-PREV-21 (guard fully removed) was killed, most likely by the :283 phase-guard case.",
  "confidence": "medium",
  "file": "apps/hub-web/tests/remote-settings-save-chain.case.tsx",
  "line": 276,
  "quote": "  // Only now does the Hub refuse the first save's answer.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 276
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w2:FE6-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. The second save's action.mutate leaves action.data undefined, so receipt is undefined and the first Confirmation unmounts (settings.tsx:107, :313). Query-core 5.105.0 then removes the unsubscribed observer (mutationObserver.ts onUnsubscribe), so onRefused never runs and the case cannot reach the chain-id term of endChain. Mutant M6-PREV-21 removes the id and the phase terms together, so its kill does not pin the id term. Not executed."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE6-004",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The new fault copy interpolates the raw reason code into both locales: configFaultCandidate in remote.en.ts and remote.ru.ts reads '... cannot be used now (budget)' and 'сейчас недоступна (budget)'. Two of these codes are minted by the shared rule, not by the session: 'unlisted' and 'unavailable' (level-admission.ts ConfigurationFault). The operator reads an identifier, not a reason, and in Russian an English token inside a Russian sentence. The test pins the raw token ('(unlisted)').",
  "impact": "The text gives no translatable cause. A Russian-locale operator meets 'not-connected', 'consent-required' or 'unlisted' in the middle of a Russian sentence. Adding a reason later needs no copy change and silently ships another raw token.",
  "suggested_fix": "Map ConfigurationFault reasons to i18n keys, for example configFaultReason.unlisted, configFaultReason.unavailable, plus one per RoutingCandidate reason, in en and ru. Interpolate the translated text. Let the localization case check that every reason has both keys.",
  "evidence": "settings.tsx:274-277 faultCopy. remote.en.ts and remote.ru.ts configFaultCandidate (round diff slice-01 lines 857 and 866). level-admission.ts ConfigurationFault reason union. save-chain case expects 'The model gone cannot be used now (unlisted).' and '(budget)', '(unavailable)'.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 276,
  "quote": "    : value.kind === 'candidate' ? t('configFaultCandidate', { candidate: candidateLabel(value.candidateId), reason: value.reason })",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 276
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w2:FE6-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "configFaultCandidate interpolates value.reason into both locales, and level-admission.ts:44 mints unlisted and unavailable itself. There is one older signal the other way: the model list has shown the raw option.reason since before this branch (settings.tsx:284; line 33 at 792e97a96). That is a short tag, not a sentence, and unlisted never appears there, so it does not show that a raw code inside translated text was chosen. The suggested fix leaves :284 raw unless it is mapped too."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE6-005",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "Two different rules cover an unanswered session command in the same panel. The `reasoning.show` read stops holding Save once READ_ANSWER_MS, the Hub's delivery deadline, has passed (reasoning-in-force.ts:52-60). The `reasoning` invoke, which this round made hold Save (highload F-002), has no deadline. It holds Save until the machine answers or the follow errors. An undelivered command does expire to a 409 on the Hub (delivery.ts), which ends the hold through levelObserved.error. A command the machine admitted but never answers holds Save for the life of the panel, with no text next to Save. The config wait documents keeping the wait as deliberate (settings.tsx:47). The level hold says nothing.",
  "impact": "There is no demonstrated wrong value. The next reader cannot tell which policy is intended for a queued level, and only a reload frees Save in the admitted-but-unanswered case.",
  "suggested_fix": "Decide once. Either give the level hold the read's lapse, with a note by Save, or state beside levelHolds that it deliberately waits like the config change.",
  "evidence": "settings.tsx:151-156, :47. reasoning-in-force.ts:49-63. commands.ts sessionCommand expiresAt 60 s. delivery.ts expirePendingCommands skips commands whose status is not pending (admitted).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 153,
  "quote": "  const levelHolds = chain?.phase === 'sent' && levelReceipt?.status === 'queued' && !levelObserved.error;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 153
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w2:FE6-005",
  "source": "internal"
 },
 {
  "id": "review-frontend-w3:FE6-001",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The level-refusal copy infers 'busy' from record.state at the moment the panel sees the refusal. At head the producer states the cause. host.ts loweredCommandErrorCode (slice-03) gives a lowered `reasoning` command errorCode 'busy' exactly when applyConfig refused it with reason busy, and 'forbidden' for every other refusal. The bridge maps that to a not-applied session-busy receipt, which leaves the operation's command-outcome response (status rejected, errorCode busy) as what GET /operations serves. The panel ignores levelReceipt.errorCode, so the copy and the host can disagree. (1) A 'forbidden' refusal while a turn runs is worded as 'A session running a turn refuses it'. stale-version, candidate-unavailable and policy-changed are all checked before the busy branch. (2) A 'busy' refusal at idle gets no cause. The host answers busy whenever queued or suspended items are pending (host.ts pendingQueueCount() > 0). (3) A turn that ends before the refetch turns a real busy refusal into 'unknown'. The case fixture 'the level goes with the reasoning command's own busy policy ... and a refusal on a busy session says why' answers rejected/forbidden on a busy record. For that input the head host sends 'busy', so the test pins the proxy and not the producer's contract.",
  "impact": "Copy only; nothing persisted is wrong. The operator is told the level was refused because a turn was running when the host refused it for another reason, or gets no cause when the host refused it as busy because queued work is pending. The UX-203 fix is weaker than the contract now allows. The fixture would stay green if the panel kept guessing after the host contract changed again.",
  "suggested_fix": "Choose the cause from the outcome. If the chain was denied, 'denied'. Else if levelReceipt.status is rejected and levelReceipt.errorCode is 'busy', 'busy'. Else 'unknown'. Keep record.state out of it. Reword levelRefused and levelFailedAfterConfig (en and ru) so that busy covers both a running turn and pending queued work, for example 'The session was busy (a running turn or queued work) and did not take the level; request it again once it is idle.' In remote-settings-reasoning.case.tsx:254 answer errorCode 'busy' for the busy case. Add a case where a busy record gets rejected/forbidden and assert no busy copy, and one where an idle record gets rejected/busy and assert the busy copy.",
  "evidence": "Read at 8e80b9b8e, not executed. Producer: slice-03 host.ts `loweredCommandErrorCode = (receipt) => receipt.status !== \"rejected\" ? null : receipt.reason === \"busy\" ? \"busy\" : \"forbidden\"`, used at host.ts:754 (applyConfig command-outcome) and in the invoke path (slice-03 @@1240). host.ts:713-721: stale-version, policy-changed and candidate-unavailable are checked before the busy branch, and the busy branch fires on `active !== undefined || pendingQueueCount() > 0`. Transport: bridge.ts:39-45 knownRefusal maps busy to session-busy, and bridge.ts:857 sends status not-applied. Hub: events.ts:264-265 knownNonApplication, :271-272 failRejectedDelivery returns early for not-applied, :96-114 command-outcome writes the response through updateOperation (:197), read-model.ts:48 serves it. Panel: settings.tsx:255 levelFailed, :258 seenCause, :264 levelCause, :325 copy. remote.en.ts levelRefused and levelFailedAfterConfig both say 'A session running a turn refuses it'. Fixtures: remote-settings-reasoning.case.tsx:254-255 (forbidden on a busy record, busy copy asserted), :306 (busy errorCode after a config change), remote-settings-save-chain.case.tsx:474 and :481 (deny and idle, forbidden; consistent with the producer).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 258,
  "quote": "const seenCause: LevelCause = chain?.denied === true ? 'denied' : level.isError ? 'unknown' : record.state === 'busy' ? 'busy' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 258
  },
  "dedupe_key": "panel-level-refusal-cause-from-state-not-errorcode",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:258 (seenCause from record.state)",
    "apps/hub-web/src/features/remote/settings.tsx:56-57 (LEVEL_FAILURE_COPY busy row)",
    "apps/hub-web/src/i18n/remote.en.ts levelRefused, levelFailedAfterConfig (and the ru pair)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:254 (fixture answers forbidden where the producer sends busy)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:80 (reads outcome.errorCode; consistent, not a member)",
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:474, :481 (deny and idle forbidden; consistent, not members)"
   ],
   "enumeration_method": "keryx ctx rg -n --all errorCode over apps/hub-web/src/features/remote (sessions.tsx and reasoning-in-force.ts read it; settings.tsx does not), and keryx ctx rg -n --all \"'forbidden'|'busy'\" over the three settings test files (5 outcome fixtures, each checked against host.ts loweredCommandErrorCode)."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w3:FE6-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root H; duplicate of review-architecture-w1:F-001. It adds that busy also covers queued or suspended work (host.ts:719, pendingQueueCount :92), so copy that names only a running turn is too narrow. That holds. As in F-001, stale-version and policy-changed are not reachable for this command at :713-714."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w3:FE6-002",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "The transient retry added for round-5 F-501 covers only a level sent after a configuration change. A level-only save whose invoke the Hub refuses with 409 session-busy or stale-version goes straight to levelFailed. The producer of that refusal is this panel's own lease renewal, which takes the session slot at most every 20 s (shared.tsx:54). The panel shows 'The session did not take the level.', and ActionFeedback appends the generic 409 stale copy.",
  "impact": "Low. Save stays enabled and the pick stays in the draft, so one more click sends it. The copy implies the session refused the level when only the Hub's slot was briefly held.",
  "suggested_fix": "Optional: drop the chain.afterConfig term so a level-only save gets the same single resend, or show the Hub's transient refusal as 'try again' rather than as a session refusal.",
  "evidence": "settings.tsx:154 (retryPending requires chain.afterConfig), :170-173 (level-only save path), :255 (levelFailed), :324-325 (feedback and copy). shared.tsx:15 (409 adds the stale copy), :54 (renewal cadence). The producer of session-busy during renewal was confirmed by execution in round 5 (verifier evidence on F-501). Not executed here.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 154,
  "quote": "const retryPending = chain?.phase === 'sent' && chain.afterConfig && chain.retried !== true && level.error instanceof ApiError && LEVEL_RETRY_REFUSALS.has(level.error.code);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 154
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w3:FE6-002",
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-001",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "Pattern Resource B / api-contracts, an unbounded list with no pagination. Pre-existing in the contract this change now depends on. The Hub's GET /queue returns every remote_queue row the session ever had: read-model.ts:73 answers `cursor: 0, hasMore: false` with `store.remote.all<QueueRow>(\"remote_queue\", ...)`. No code path deletes a remote_queue row: no `delete(\"remote_queue\"` or `DELETE FROM remote_queue` outside tests. Applied, removed and rejected items stay in the table for the life of the session. The Root C fix makes the Settings save chain read this page while a chained save waits on a configuration change the Hub answered `queued`. That is every chained save, because configChange answers every PUT `queued` (config.ts). The page is refetched on each coalesced queue or session invalidation batch.",
  "impact": "Trigger: a long-lived session that has queued many messages or settings over its life, and an operator who saves a model or routing change with a picked level. Outcome: each invalidation batch while the chain waits fetches and serialises the session's whole queue history. Payload and Hub CPU grow with the history, not with the live queue, which the Hub caps at 100 queued items (sessions.ts:92, session-operations.ts:77). There is no crash: the 512 KiB bound used elsewhere (read-model.ts boundedRecords) does not apply to this route. When the queue panel (work.tsx:652, same query key) is mounted, the read is shared and the chain adds nothing.",
  "suggested_fix": "Record a disposition: out of scope for this PR, or an issue. The smallest Hub change bounds the page like the history route does, or lists only live items (queued and suspended) plus terminal rows newer than a retention window. The panel needs only the item for its own operation, so a by-operation lookup (the remote_queue_managed_operation index already exists, storage.ts:64) would serve the chain without the list.",
  "evidence": "Read at 8e80b9b8e, not executed. read-model.ts:73 (the queue route), events.ts:162-163 (every queue-changed event is a put; removed and applied rows are kept), storage.ts:64 (index on sessionId and item.operationId), settings.tsx:188-193 (queueWatched, queue query, queuedItem lookup), config.ts configChange (answers status 'queued'), work.tsx:652-655 (same query key). Enumeration of deleters: `keryx ctx rg -n --all \"delete\\(\\s*['\\\"]remote_queue|DELETE FROM remote_queue|remove\\(\\s*['\\\"]remote_queue\" src --glob '!*.test.ts'` gave 0 hits. The generic `delete(table, id)` at storage.ts:127 has no remote_queue caller: `keryx ctx rg -n --all \"\\.delete\\(\\\"remote_queue\" src` gave 0 hits.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 190,
  "quote": "const queue = useRemoteQuery<Control['QueuePage']>(['queue', record.sessionId], path + '/queue', queueWatched);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 190
  },
  "dedupe_key": "hub-queue-page-unbounded-read-by-save-chain",
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w1:F-001",
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-002",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "Pattern Part 0 / A, a second operation competing for the session's single Hub pending slot. This is the config half of round-5 review-highload-w1:F-002; the level half is fixed. After a configuration-only save (no level pick, so no chain), the Hub answers `queued` and sets row.pending until the machine applies the change (config.ts configChange, commands.ts:16). Nothing in `sending` covers that. The draft does not go stale, because the Hub does not bump the session version on the PUT. So Save is enabled again, and a second click gets 409 session-busy from idleFence (index.ts:218). That error replaces action.data, so `useAppliedReceipt(record, action.data)` stops following the first operation.",
  "impact": "Trigger: a double click on 'Request configuration change', or a second save before a slow machine answers the first. Outcome: the panel shows the session-busy error while the first change applies unobserved. The draft then goes stale and must be rebased. Nothing persisted is wrong. The cost is a status the operator will misread. The base gates Save on `action.isPending` alone (792e97a96 settings.tsx), so this predates the branch.",
  "suggested_fix": "Hold Save while the configuration receipt is `queued` and its follow has not failed, as levelHolds does for the level invoke: add `(action.data !== undefined && receipt?.status === 'queued' && !observed.error)` to `sending`. A host-queued change (queue-at-idle) would then also hold Save until it applies. If that is not wanted, distinguish the Hub's pending answer from a host queue item through the queue projection the chain already reads. Add a case: a second Save while the first PUT reads queued sends nothing.",
  "evidence": "Read at 8e80b9b8e, not executed. settings.tsx:155 (sending), the Save button gate (`saving || blocked`), settings.tsx:107 (config follow on action.data). config.ts configChange (sessionCommand, then status 'queued'); commands.ts:16 (row.pending set, record.version unchanged); guards.ts:31 and index.ts:218 (idleFence). Base: `git show 792e97a96:apps/hub-web/src/features/remote/settings.tsx` Save `disabled={!control.active||stale||action.isPending||...}`.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 155,
  "quote": "const sending = action.isPending || level.isPending || chain?.phase === 'waiting' || levelHolds || retryPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 155
  },
  "dedupe_key": "hub-panel-save-while-config-change-holds-slot",
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern: Part 0 / Part E, a single-slot resource with no release path for a known refusal. The Hub holds one pending operation per session (commands.ts sessionCommand sets row.pending; guards.ts:31 idleFence refuses every later session mutation with 409 session-busy). The pending slot is released on a machine refusal only when the receipt is a known non-application (events.ts:264-266 knownNonApplication: status rejected, or not-applied with an errorCode other than recovery-required). The bridge codes a host refusal as known only when the host receipt carries errorCode 'busy' (bridge.ts:40-44 knownRefusal), or 'forbidden' for an owned control. Everything else becomes not-applied/recovery-required (bridge.ts session-command receipt, `status: rejected ? 'not-applied' ...`). The round fixed one member: a lowered command rejected `busy` now carries errorCode 'busy' (host.ts:38-39), with the stated reason 'A busy refusal precedes every effect'. The same reason holds for every other refusal in applyConfig's refusal chain, which run before any mutation: stale-version, policy-changed (level-only, host.ts:714), candidate-unavailable (host.ts:715), queue limit, and busy behind a running turn or a queued or suspended item (host.ts:719). Two siblings are left. (1) loweredCommandErrorCode still maps those to 'forbidden', which becomes recovery-required. (2) A direct ConfigChange's receipt is a ConfigReceipt, whose type has no errorCode field (generated/types.ts:35), so knownRefusal returns recovery-required for every rejected ConfigChange, busy included. After that receipt nothing clears the slot. A session-state event cannot do it: applicationObserved needs an admitted or applied receipt for a change-config delivery (application-proof.ts). The delivery expiry cannot do it either: delivery.ts:13 skips commands whose status is no longer 'pending'. This round makes the trigger routine. A misfiled item is now kept 'until the operator removes it' (queue-request.ts doc). The Hub's configChange forwards a 'reject' change whenever activeRunId is null (config.ts:15). It does not look at the queued or suspended backlog the host counts (host.ts:719 pendingQueueCount).",
  "impact": "Trigger: a session whose machine queue head is a misfiled item (an older machine, root B) or any suspended item (after a serve restart). The session is idle with no active run. The operator presses 'Request configuration change' in the Hub panel with 'When busy' left at its default 'reject'. Outcome: the Hub forwards the change. The host refuses it busy (host.ts:719), as host.test.ts itself pins for this exact state ('While it is suspended a config change waits behind it' gives rejected/busy). The bridge answers not-applied/recovery-required, and the Hub keeps row.pending. From then on the Hub refuses every mutation of that session with 409 session-busy at index.ts:218. That covers the queue remove and reauthorize the round-5 fix offers as the way out, controller renew and claim, messages, config changes and command invokes. The Hub UI has no way out, and the lease then expires because renewals are refused. Other triggers in the same class: a lowered `reasoning` with a level some selected candidate does not publish. The Hub invoke route checks only the entry's input schema, so an API or terminal client can send it, and so can the panel's level step after a candidate went budget or not-connected between offer and apply. Each such refusal is candidate-unavailable and becomes 'forbidden', so the slot wedges the same way. Another is a level-only ConfigChange from an API client or a stale panel build, refused policy-changed since round 4 where main applied it. The new test config-confirm-refusals.network.test.ts pins the Hub forwarding a change the host refuses (a fallback outside the routing set). Through a real machine, that change wedges the slot. Not executed: whether a machine reconnect's recovery reconciliation eventually clears such a pending was not traced.",
  "suggested_fix": "Make every host refusal that precedes its effects a known non-application, in one place. (1) In bridge.ts knownRefusal, treat a rejected ConfigReceipt as known: every rejection in applyConfig's refusal chain precedes its effects. Map reason 'busy' to 'session-busy' and give the others a non-recovery code the session-command-receipt enum allows. Keep recovery-required only for an outcome whose effect is unknown. (2) In host.ts, give lowered commands the same reason-specific codes opReceipt already uses for commands (host.ts:336: busy to busy, stale-version or policy-changed to policy-changed), and have knownRefusal accept them. That also covers the candidate-unavailable case. (3) Optionally, have the Hub's configChange refuse a 'reject' change while its own projection holds a queued or suspended item, mirroring host.ts:719, so the common case never reaches the machine. Add a bridge network case: a suspended or misfiled head, idle, PUT /config with 'reject'. Assert the operation is rejected busy, hubSessionPending turns false, and the following DELETE /queue/<item> succeeds. Add one for a lowered `reasoning` with an unpublished level.",
  "evidence": "Read at 8e80b9b8e, not executed. host.ts:38-39 (loweredCommandErrorCode), :710-724 (applyConfig's refusal chain: :714 policy-changed, :715 candidate-unavailable, :719 busy behind active or pending queue, all before any record mutation), :336 (opReceipt codes for commands), :1236-1245 (lowering calls applyConfig and codes the outcome with loweredCommandErrorCode). bridge.ts:39-44 (knownRefusal: `if (receipt.status !== 'rejected' || !('errorCode' in receipt)) return 'recovery-required'`), bridge.ts:854-857 (rejected host receipt becomes status 'not-applied' with errorCode knownRefusal). generated/types.ts:35 (ConfigReceipt has reason, no errorCode). events.ts:264-266 (knownNonApplication), :329-335 (pending deleted only for a known non-application), :82-83 (a rejected config-receipt never marks the delivery admitted), :42-46 (session-state clears pending only with applicationObserved). application-proof.ts (change-config needs domainAccepted, admitted, or an applied or admitted receipt). delivery.ts:13 (expiry skips non-pending commands). guards.ts:31 and index.ts:218 (idleFence before queue mutations, controller routes, messages, config). config.ts:15 (busy refused only on activeRunId). host.test.ts in slice-02, the case 'a suspended config item an older host queued from `reasoning` is cleared by reauthorizing and removing it' (config while suspended gives rejected/busy at the host). bridge.queue.network.test.ts in slice-02, the comment at the new busy case (recovery-required kept the Hub pending and refused every later mutation as session-busy, observed by the r5 verifier) confirms the wedge mechanism. Bridge history: `git log 792e97a96..HEAD -- src/lib/hub-machine/bridge.ts` is empty, so knownRefusal is unchanged on this branch. The direct-ConfigChange half is pre-existing for suspended items. This round adds the standing misfiled fence and relies on Hub removal as its recovery.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 39,
  "quote": "receipt.status !== \"rejected\" ? null : receipt.reason === \"busy\" ? \"busy\" : \"forbidden\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 39
  },
  "dedupe_key": "pre-effect-host-refusal-wedges-hub-pending-slot",
  "class_scope": {
   "sites": [
    "src/session/host.ts:38-39 (loweredCommandErrorCode: only busy is coded known; stale-version, policy-changed, candidate-unavailable become forbidden)",
    "src/session/host.ts:714 (policy-changed level-only ConfigChange refusal, pre-effect)",
    "src/session/host.ts:715 (candidate-unavailable refusal, pre-effect)",
    "src/session/host.ts:719 (busy behind an active turn or a queued or suspended item, pre-effect)",
    "src/session/host.ts:336 (opReceipt for commands: busy coded known; the policy-changed code it emits is still recovery-required at the bridge)",
    "src/lib/hub-machine/bridge.ts:39-44 (knownRefusal: a ConfigReceipt has no errorCode, so every rejected ConfigChange is recovery-required)",
    "src/hub/remote-v2/events.ts:264-266 and :329-335 (pending released only for a known non-application)",
    "src/hub/remote-v2/delivery.ts:13 (expiry never releases a command that already has a receipt)",
    "src/hub/remote-v2/config.ts:15 (Hub forwards a 'reject' change while its projection holds queued or suspended rows)",
    "src/hub/remote-v2/index.ts:218 (idleFence: the misfiled item's removal is refused while the slot is held)",
    "src/hub/remote-v2/config-confirm-refusals.network.test.ts (pins the Hub forwarding a change the host refuses: fallback outside the routing set)"
   ],
   "enumeration_method": "Pending-slot release paths: `keryx ctx rg -n \"delete row.pending|function knownNonApplication\" src/hub/remote-v2` (events.ts:45, :333; delivery.ts:22; recovery.ts:48 run commands only; queue-retry.ts:35 queued admissions only; lifecycle.ts:40 close only), each read. Refusal coding: `keryx ctx rg -n recovery-required src/lib/hub-machine/bridge.ts` and knownRefusal read whole; `keryx ctx rg -n \"errorCode: *[^,]*forbidden\" src/session/host.ts` (host.ts:336, :549, :1102, plus loweredCommandErrorCode). Host refusals that precede effects: applyConfig read whole (host.ts:671-760). ConfigReceipt fields from generated/types.ts:35."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe src/lib/hub-machine/bridge.verify-r6g.network.test.ts (untracked, built on bridgeHarness from bridge.test-support.ts, copy kept at /private/tmp/claude-502/s/740852265146/scratchpad/verify-r6g/bridge.verify-r6g.network.test.ts, deleted from the tree after the run). Command: GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify-r6g.network.test.ts at HEAD 8e80b9b8e -> 3 pass, 0 fail (A, B, C), then -t 'r6g D' -> 1 pass, 0 fail. The probe logs observations and does not assert them. Scenario A, the misfiled head: a reasoning command queued at idle (fixture entry queue-at-idle) gives queue head config/queued; the session is idle, activeRunId null, Hub pending false. A no-op PUT /config with busyPolicy reject -> HTTP 200 status queued (config.ts:15 forwards it). Machine receipt for change-config: status not-applied, errorCode recovery-required. Operation: status rejected, reason busy. hubSessionPending -> true. Follow-ups: PUT /config -> 409 session-busy 'An accepted operation is waiting for machine application'. DELETE /queue/<misfiled item> -> 409 session-busy. POST /messages -> 409 session-busy. After Bun.sleep(66000), past the 60 s envelope expiresAt, with maintenance ticks running: pending true, command still not-applied/recovery-required, DELETE -> 409 session-busy. After bridge.stop() and restartBridge(): pending true, session idle, queue still config/queued, DELETE and PUT /config -> 409 session-busy. After h.restartHub() on the same data dir: pending true, DELETE -> 409 session-busy. Scenario B, candidate-unavailable: at idle, a reasoning invoke with effort high, a level the only candidate does not publish (it publishes none and low) -> Hub HTTP 200 queued. Receipt not-applied/recovery-required. Operation rejected, errorCode forbidden. pending true. PUT /config and POST /messages -> 409 session-busy. Scenario C, policy-changed: at idle with an empty queue, a level-only PUT /config (reasoningEffort low, same baseline and routing) -> HTTP 200 queued. Receipt not-applied/recovery-required. Operation rejected, reason policy-changed. pending true. PUT /config -> 409 session-busy. Scenario D, a suspended head: release plus takeover during an approval, then cancel, leaves head message/suspended with the session idle and pending false. A no-op PUT /config reject -> 200 queued, receipt not-applied/recovery-required, operation rejected busy, pending true. PUT /config and DELETE of the suspended head -> 409 session-busy, still true after a bridge restart. Prior state: the same probe was run in a scratch git worktree at 1a8ec58a9 (removed afterwards). B -> receipt not-applied/recovery-required, operation rejected forbidden, pending true, follow-ups 409 session-busy. C -> identical to HEAD. D -> identical to HEAD (busy, recovery-required, pending true, DELETE 409, still held after bridge restart). A could not be built at the base: the wait for the misfiled item to appear in the Hub queue timed out, because at the base the item was not projected (root B). The wedge mechanism (bridge.ts knownRefusal unchanged, the expiry skipping non-pending commands, the idleFence) predates this round. The round makes the misfiled-head trigger routine and relies on Hub-side removal, which the wedge refuses.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root G. knownRefusal (bridge.ts:39-45) returns recovery-required for every rejected ConfigReceipt and for every refused `reasoning`, `model` or routing command but busy, and the Hub keeps row.pending (events.ts:264-265, :328-335). Confirmed by execution on the real Hub, bridge and host (r6g); the lock survives the TTL, a reconnect and a Hub restart. One trigger detail: only a save that needs no card is refused busy directly (r6g used a no-op PUT; host.test.ts:988 pins an unchanged config). A model or routing switch meets the card check (host.ts:717) before the busy check (:719), so it is refused busy only after Allow once, through :1119-1120, with the same uncoded ConfigReceipt. The mechanism predates the round: r6g reproduces three of its four scenarios at 1a8ec58a9."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-002",
  "reviewer": "review-highload",
  "severity": "minor",
  "problem": "Pattern: Part 0 / Part G, a second operation competing for the session's single Hub pending slot. This is the config half of round-5 highload-w1:F-002, which its suggested fix named ('Do the same for the config receipt while it is queued after an untouched save'). levelHolds now holds Save while a level invoke is queued. A save with no level chain does not hold it: a config-only save, or the new UX-104 forced pick on a session without a `reasoning` command (carriedOnly, settings.tsx:145-147), where chain is null (settings.tsx:176). Once the PUT returns 'queued', action.isPending is false and chain is null. The Hub does not move the session version on sessionCommand, so the draft is not stale and Save is enabled while the Hub holds the slot. A second click is refused 409 session-busy. That refusal replaces action.data, so useAppliedReceipt(record, action.data) (settings.tsx:107) stops following the first operation.",
  "impact": "Trigger: a double click, or a second click before the machine answers a config-only save (any session), or a forced pick saved on a session without a reasoning command. Outcome: the panel shows the 409 refusal and loses the first change's applied or carded receipt. If the first change asks for a card, its Confirmation is no longer rendered from the followed receipt, so the operator cannot answer it from this panel until a reload. Nothing persisted is wrong.",
  "suggested_fix": "Hold Save while the followed config receipt is not final: add `|| (receipt?.status === 'queued' && !observed.error)` to `sending`, mirroring levelHolds. Add a case: a config-only save answered queued, then a second Save click sends no second PUT.",
  "evidence": "Read at 8e80b9b8e, not executed. settings.tsx:107 (config follow on action.data), :145-147 (carriedOnly, sendsLevel, sendsConfig), :153 (levelHolds, level only), :155 (sending), :176 (chain null without sendsLevel), :310 (Save gate). commands.ts sessionCommand sets row.pending without bumping record.version, so `stale` (settings.tsx:116) stays false. guards.ts:31 idleFence. The UX-104 case in remote-settings-save-chain.case.tsx clicks Save once only.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 155,
  "quote": "const sending = action.isPending || level.isPending || chain?.phase === 'waiting' || levelHolds || retryPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 155
  },
  "dedupe_key": "hub-panel-save-while-config-op-holds-slot",
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The config half of the round-5 slot finding. After the PUT answers queued, `sending` (settings.tsx:155) is false for a save without a level chain, and sessionCommand does not bump the version, so Save is enabled while the Hub holds the slot. The sibling model picker does hold on queued (session-workspace.tsx:167-172). Two trigger details are wrong: a true double click is stopped by action.isPending, and a reload does not bring the card back, because the operation id lives only in the mutation's state. Fix note: receipt.status also stays queued for an 'Apply at idle' change waiting in the host's queue, so the plain condition holds Save for that whole wait, not only while the slot is taken. Not executed."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-003",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "Pattern: Part F, a permanent refusal carried under a transient code. The route refuses a busy policy the catalogue entry forbids, busy or idle, with 409 session-busy. The branch's own clients read session-busy as clearing on its own: settings.tsx:99 LEVEL_RETRY_REFUSALS, the card-answer comment at settings.tsx:87-88, and shared.tsx:86 renewal refresh. This refusal never clears: the same request gets the same answer at idle (bridge.queue.network.test.ts asserts 409 at idle too).",
  "impact": "No in-repo producer sends this shape today: the panel and reasoning-in-force send the entry's own policy or reject. An API client that retries session-busy until idle retries a request that can never pass. Filed as a question: is session-busy chosen to match the host's `busy` reason on purpose, or would a non-transient code (invalid-arguments or forbidden) state the contract better?",
  "suggested_fix": "If the code is not deliberate, refuse with a code clients do not retry, for example 400 invalid-arguments, 'the command does not wait for the idle boundary'. Keep the host's busy reason for the machine side.",
  "evidence": "session-operations.ts:68 at head. settings.tsx:87-88 and :99. shared.tsx:86. bridge.queue.network.test.ts in slice-02 ('Idle does not make the policy acceptable either' gives 409).",
  "confidence": "low",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 68,
  "quote": "if (!entryAdmitsBusyPolicy(entry, b.busyPolicy)) fail(409, \"session-busy\", \"Command catalogue entry does not let it wait for the idle boundary\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 68
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w2:F-003",
  "source": "internal"
 },
 {
  "id": "review-highload-w3:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Part 0: the Hub session's single pending slot (row.pending) is held after a refusal that proves nothing applied. The round's fix gives `busy` its own code because 'a busy refusal precedes every effect', and its own comment names the failure this prevents: 'Reported as forbidden, the bridge answered recovery-required and the Hub's session kept its pending operation, refusing every later mutation as busy'. The same holds for every other applyConfig refusal before the effect branch: stale-version (host.ts:713), policy-changed for a level-only change (:714), candidate-unavailable (:715), queue-limit busy (:716) and backlog busy (:719-721). Only the policy-changed at :727 can follow an effect (commitManualModel at :723). Two producers still reach the Hub as recovery-required. (a) A lowered command refused for any reason but busy gets errorCode 'forbidden' (host.ts:39). For a non-owned command such as `reasoning`, `model` or `route.set`, the bridge maps that to 'recovery-required' (bridge.ts:44). (b) A direct ConfigChange (PUT /config) refused by the host returns a ConfigReceipt. ConfigReceipt has no errorCode field (generated/types.ts:35), so knownRefusal returns 'recovery-required' for every reason, busy included (bridge.ts:40-41). The bridge sends status not-applied with errorCode recovery-required (bridge.ts:857). knownNonApplication is false for that (events.ts:264-266), so commandReceipt keeps row.pending (events.ts:328-335). Nothing else clears it. Expiry skips a command whose status is already not-applied (delivery.ts:9). A later session-state clears it only on applicationObserved, which needs domainAccepted, admitted or applied (application-proof.ts:12), and a rejected config-receipt or command-outcome sets none of them (events.ts:83, :113).",
  "impact": "Three triggers, each with a Hub and machine at head. (1) On a session whose routing candidates publish up to `high`, the operator opens the Hub Commands panel and invokes `reasoning` with `max`. The panel lists every catalogue entry (settings.tsx:341-343), and the entry's schema offers all seven levels (catalogue.ts:41). The Hub validates only that schema. The host lowers the command, and routing.validate refuses it as candidate-unavailable. (2) At idle, with a suspended queue item (after a serve restart, a takeover or a close), or with the misfiled item this round makes listable, the operator saves a configuration change. The Hub admits it, because config.ts:15 checks only activeRunId. The host refuses it as busy because pendingQueueCount counts the item (host.ts:719-721; host.test.ts:988 pins exactly this refusal). (3) A ConfigChange the Hub admits by design but the host refuses: the fallback is outside the candidates, the digests drifted (config.ts:22-24 'the host refuses those'), or the change is level-only from an older panel or an API client. Outcome in each case: the Hub keeps the session's pending slot. Every later Hub mutation on that session is answered 409 session-busy ('An accepted operation is waiting for machine application', index.ts:218 before every route except open). That includes configuration changes, messages, command invokes, queue remove and reauthorize, and controller claim and renew, so the panel's lease then lapses. In trigger 2 it also blocks the queue DELETE that the round offers as the remedy for a misfiled item. The panel shows a busy session that never frees. No expiry or event clears it. Not executed. The r5 verifier observed the same mechanism for the lowered-busy case, which is why the round added host.ts:38-39.",
  "suggested_fix": "Report every applyConfig refusal that precedes an effect as a known non-application, and keep recovery-required only where an effect may have happened. On the host: give loweredCommandErrorCode a settled code for stale-version, candidate-unavailable and the level-only policy-changed, and keep `forbidden` (or a distinct code) only for the :727 path after commitManualModel. On the bridge: in knownRefusal, treat a rejected ConfigReceipt whose reason is busy, stale-version, candidate-unavailable or the level-only policy-changed as known. The host can mark the post-effect case, for example with a distinct reason, so the bridge does not have to guess. A protocol-free alternative is to have the Hub refuse up front what it can see: backlog-busy for a reject ConfigChange (config.ts:15, read remote_queue as sessions.ts:89 does) and level publication for a `reasoning` invoke. That still leaves the host-only refusals, so the bridge mapping is needed anyway. Add a real Hub+bridge+host case for each trigger: after the refusal, row.pending is cleared and the next PUT /config, queue DELETE and controller renew are admitted.",
  "evidence": "Read at 8e80b9b8e, not executed. host.ts:38-39 (loweredCommandErrorCode; its comment at :33-36 states the mechanism), :713-:721 (pre-effect refusals), :723 and :727 (the only post-effect refusal), :754 and :1243 (both lowered paths use loweredCommandErrorCode), :333-336 (opReceipt busy). generated/types.ts:35 (ConfigReceipt: reason, no errorCode). bridge.ts:39-45 (knownRefusal), :857 (the only caller; status not-applied). events.ts:264-266, :328-335, :344, :42-45, :83, :113. application-proof.ts:12. delivery.ts:9 and :13. guards.ts:31, index.ts:218 (idleFence before controller, config, queue and commands routes). config.ts:15 (busy only on activeRunId), :22-28 (looser admission). catalogue.ts:41 (reasoning enum of seven levels). settings.tsx:341-343 (Commands panel lists every entry). host.test.ts:988 (a config change at idle behind a suspended item is refused busy). An untracked probe from another lane (src/lib/hub-machine/bridge.verify-r6g.network.test.ts) drives triggers 1 and 2; its result is not known to me.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 39,
  "quote": "receipt.status !== \"rejected\" ? null : receipt.reason === \"busy\" ? \"busy\" : \"forbidden\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 39
  },
  "dedupe_key": "hub-pending-slot-held-after-pre-effect-host-refusal",
  "class_scope": {
   "sites": [
    "src/session/host.ts:38-39 (loweredCommandErrorCode: busy settled, every other reason forbidden)",
    "src/session/host.ts:713 (stale-version, pre-effect)",
    "src/session/host.ts:714 (policy-changed level-only, pre-effect, new on this branch)",
    "src/session/host.ts:715 (candidate-unavailable, pre-effect)",
    "src/session/host.ts:716 (queue-limit busy, pre-effect)",
    "src/session/host.ts:719-721 (backlog busy, pre-effect)",
    "src/session/host.ts:727 (policy-changed after commitManualModel at :723: the one refusal that may follow an effect; correctly not settled)",
    "src/lib/hub-machine/bridge.ts:39-45 (knownRefusal: a ConfigReceipt has no errorCode, so recovery-required for every reason)",
    "src/lib/hub-machine/bridge.ts:857 (the only knownRefusal caller)",
    "src/hub/remote-v2/events.ts:264-266 and :328-335 (pending cleared only on a known non-application)",
    "src/hub/remote-v2/delivery.ts:9 (expiry skips a not-applied command)",
    "src/hub/remote-v2/application-proof.ts:12 (state snapshot clears only an accepted or applied command)",
    "src/hub/remote-v2/config.ts:15 and :22-28 (Hub admission leaves backlog, fallback membership, digests and level-only to the host)"
   ],
   "enumeration_method": "Every refusal in applyConfig read in order (host.ts:713-727) and classed as before or after the first effect. Every caller of knownRefusal: `keryx ctx rg -n --all knownRefusal src/lib/hub-machine/bridge.ts` (definition plus one caller, :857). Every place the Hub clears a session's pending slot: `keryx ctx rg -n --all 'delete row\\.pending;|delete .*\\.pending\\b' src/hub/remote-v2 --glob '!*.test.ts'` gave events.ts:45, :333 and :344, delivery.ts:22, recovery.ts:48 (runs only) and queue-retry.ts:35 (queued admission only); each condition was read. Producers of a reasoning invoke with an arbitrary level: `keryx ctx rg -n --all 'busyPolicy|commands/invoke' apps/hub-web/src` (settings.tsx:160, :345 Commands panel, reasoning-in-force.ts:68)."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w3:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root G; duplicate of review-highload-w2:F-001, confirmed by the same execution. Of the three it is the most exact on the fix: a rejection at host.ts:727 follows commitManualModel (:723) and must keep recovery-required, although an admitted level gives that branch no known trigger. In its trigger 2 a model or routing switch is carded first (:717 before :719) and is refused busy only after Allow once, through :1119-1120; the slot is held the same way."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w3:F-002",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Part E: a poison queue item with no dead-letter path. The round claims that a misfiled item a serve restart has suspended is cleared by 'reauthorize then remove' (commit 8e80b9b8e; host.test.ts:965-967). The real bridge cannot carry out the reauthorize half. For a reauthorize-queue command, it builds the replacement from its ledger record of the original operation (bridge.ts:789-790). For a misfiled item, that record is the CommandInvoke the Hub delivered, because the bridge remembers the delivered body (bridge.ts:822). A `config` item is rebuilt as a ConfigChange from that body. The body is not a ConfigChange, so it becomes the pins and busyPolicy alone, which fails validation, and the bridge throws payload-conflict (bridge.ts:795-796). That reaches the Hub as a rejected session-command-receipt (bridge.ts:566-567), and the item stays suspended. No other path removes a suspended item: the Hub refuses DELETE on a suspended row (session-operations.ts:27) and the host refuses remove-queue on it (host.ts:1132). The host's own reauthorize would succeed, because it rebuilds from queuedConfigurations, which holds the lowered ConfigChange (host.ts:1140-1147). It is never reached. The tests that pin the path bypass the bridge: host.test.ts:968-992 calls host.apply directly, and queue-replacement.network.test.ts:66-79 uses a fake peer that emits the applied receipt itself. bridge.queue.network.test.ts:201 covers only the queued (not suspended) item.",
  "impact": "Trigger: a machine on a release before 1a8ec58a9 queued a `reasoning`, `model` or routing command sent with queue-at-idle (by an API client, before the Hub route refusal existed). The machine's serve then restarts, which includes upgrading the machine to head. The item is now suspended, whatever bridge release runs, since bridge.ts:794 dates from 5e6e33e7f, an ancestor of the merge base. Outcome: the operator presses reauthorize in the Hub queue and gets a payload-conflict failure. Remove is refused for a suspended item. The item stays at the head of the host FIFO for good. pendingQueueCount counts it (host.ts:92), so every configuration change and every lowered `reasoning` or `model` command is refused busy at idle (host.ts:719-721). Through F-001, each such refusal from the Hub also holds the session's pending slot. The Hub drain stops at a suspended head (queue.ts:17-18), so every message or command queued behind it is never delivered. The session can no longer have its model, level or routing changed from the Hub. This is the restart leg of root B that this round reports as fixed.",
  "suggested_fix": "Make the reauthorize replacement come from what the host holds rather than from the ledger body. For example, for item.kind 'config', ask the host for its queued request (it holds queuedConfigurations), or let host.apply derive the replacement itself, as it already does at host.ts:1140-1147, and record that derived body in the ledger. Alternatively, give a suspended misfiled item a direct exit: let the Hub's DELETE accept a suspended row for which misfiledQueueRow is true, and let the host's remove-queue accept a suspended item. Add a real Hub+bridge+host case: a misfiled config item (entry fixture with queue-at-idle, as in bridge.queue.network.test.ts:197-198), a bridge restart that suspends it, then reauthorize and remove through the Hub, then an applied PUT /config.",
  "evidence": "Read at 8e80b9b8e, not executed. bridge.ts:788-797 (reauthorize derivation from ledger source.body), :822 (rememberOperation stores the delivered command body), :566-567 (payload-conflict becomes a rejected receipt). `keryx ctx run -- git blame -L 794,794 src/lib/hub-machine/bridge.ts` gives 5e6e33e7f (2026-10-28), so every machine release has this line. host.ts:1122-1161 (queue mutations: remove requires queued at :1132, reauthorize from queuedConfigurations at :1140-1147), :92 (pendingQueueCount counts suspended), :719-721. session-operations.ts:27 (Hub DELETE refuses suspended). queue.ts:17-18 (suspended head fences the drain). Tests: host.test.ts:968-992 (direct host.apply, no bridge), queue-replacement.network.test.ts:66-79 (fake peer), bridge.queue.network.test.ts:201 (queued item only).",
  "confidence": "medium",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 794,
  "quote": "validateControl('ConfigChange', { ...(validateControl('ConfigChange', source.body).ok ? source.body as object : {}), ...pins, busyPolicy: 'queue-at-idle' })",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 794
  },
  "dedupe_key": "misfiled-suspended-item-reauthorize-refused-by-bridge",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:794-796 (config replacement built from the ledger body; payload-conflict for a misfiled item)",
    "src/lib/hub-machine/bridge.ts:822 (ledger stores the delivered CommandInvoke body for the original)",
    "src/session/host.ts:1140-1147 (host-side derivation would succeed; unreached)",
    "src/session/host.ts:1132 (host remove refuses a suspended item)",
    "src/hub/remote-v2/session-operations.ts:27 (Hub DELETE refuses a suspended row)",
    "src/hub/remote-v2/queue.ts:17-18 (a suspended head fences delivery)",
    "src/session/host.ts:92 and :719-721 (the stuck item makes config changes busy)",
    "src/session/host.test.ts:968-992 and src/hub/remote-v2/queue-replacement.network.test.ts:66-79 (pin the path without the real bridge)"
   ],
   "enumeration_method": "Every exit of a suspended host queue item: the host queue mutations read in full (host.ts:1122-1161: remove needs queued, reauthorize needs suspended) and admitQueued (head and queued only). Every bridge site that derives or records a queued operation's body: `keryx ctx rg -n --all \"reauthorize-queue|rememberOperation\\(\" src/lib/hub-machine/bridge.ts` gave :753, :776, :788 and :822. Hub-side exits: session-operations.ts queueMutation (:16-34)."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w3:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root F; duplicate of review-regression-w2:RR-401. Confirmed by execution (r6f). Its trace of why the host's own reauthorize (host.ts:1140-1147) is never reached is correct. Its direct-exit option is the one the owner chose."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w3:F-003",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "This is the configuration half of prior highload-w1:F-002, whose suggested fix named it. The level half is now gated by levelHolds. A configuration-only save (no pick, so no chain) frees Save as soon as the Hub answers the PUT with 'queued' (config.ts:18), while the Hub still holds the session's pending slot until the machine answers. The draft is not stale either, because sessionCommand does not move the session version. A second Save is answered 409 session-busy. That replaces action.data, so the panel stops following the first change. If the first change was carded, its card is no longer rendered from receipt (settings.tsx:107, :313).",
  "impact": "Trigger: a double click on Save, or a second Save before the machine answers a configuration-only change. Outcome: an error shown for the second click, and the first change's follow (and its card, if any) drops from this panel. I did not check whether another surface still shows that card, so this is filed as a question.",
  "suggested_fix": "Gate Save while the config receipt reads 'queued' or 'confirmation-required' and is still followed, as levelHolds does for the level.",
  "evidence": "settings.tsx:107 (receipt from action.data), :153-156 (sending and saving), :176-179 (config-only save), :310 (Save gate), :313 (card from receipt). config.ts:18 (PUT answers queued). guards.ts:31 (idleFence). Not compared with the merge base, so marked pre-existing on the reading that the configuration-only path did not change in this delta.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 155,
  "quote": "const sending = action.isPending || level.isPending || chain?.phase === 'waiting' || levelHolds || retryPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 155
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w3:F-003",
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-601",
  "reviewer": "review-layout",
  "severity": "info",
  "problem": "This is outside the layout lens (owner: review-logic). It is recorded because it is the residual of this lens's own round-5 LY-501. cardAnswered becomes true only when the confirm POST succeeds (Confirmation onSuccess -> onAnswered -> markAnswered). Confirmation.answer sends the POST only before the browser deadline. If the response arrives after the deadline, the expiry timer has already fired with cardAnswered false and ended the chain as config-expired. The late markAnswered is then a no-op, because it updates only a chain in phase waiting (settings.tsx markAnswered). The Hub accepted the answer, since it arrived before the Hub's own deadline, and the machine applies the change.",
  "impact": "Trigger: the operator presses Allow once within one confirm POST round trip of the card's deadline. Outcome: the model or routing change applies, the picked level is not sent, and the panel shows 'Not sent: the configuration change was not confirmed before its card expired.' beside the applied receipt. Round 5's window (delivery, host apply and receipt propagation) is closed. What remains is one HTTP round trip. Recoverable by picking again. Not executed.",
  "suggested_fix": "Treat an in-flight answer like an accepted one. Have Confirmation report the start of an answer, for example onAnswering(confirmationId) before action.mutate, and mark the chain with it. The timer then takes the grace path and re-reads the operation. Or, when the timer fires with cardAnswered false, re-read the operation and end as config-expired only if it is still carded after a short grace. Add a case: hold the /config/confirm response past expiresAt on the fake clock, resolve it, apply, and expect one reasoning invoke and no 'Not sent'.",
  "evidence": "Read at 8e80b9b8e. settings.tsx:23 Confirmation.answer: refuses when Date.parse(card.expiresAt)<=Date.now(), else mutate with onSuccess:()=>onAnswered?.(decision). settings.tsx:166 markAnswered acts only when current.phase === 'waiting'. settings.tsx:217-224: the timer's delay adds ANSWER_GRACE_MS only when cardAnswered, and on fire ends config-expired when !cardAnswered. The real Hub admits an answer that arrives before its own deadline (round-5 verifier, hub-confirm-refusals). Case coverage: remote-settings-save-chain.case.tsx:107 'an answer accepted just before the deadline' resolves the POST before the deadline. No case holds the POST across it. Not executed (exec budget 0).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 220,
  "quote": "if (!cardAnswered) { end.current(waitingId, 'config-expired'); return; }",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 220
  },
  "dedupe_key": "hub-panel-expiry-timer-races-inflight-allow",
  "global_id": "2026-12-20-branch-origin-main-r05#review-layout-w1:LY-501",
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-001",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "cardAnswered becomes true only through markAnswered, which the config Confirmation calls from its per-mutate onSuccess (settings.tsx: onAnswered={() => { if (waitingId !== null && card !== null) markAnswered(waitingId, card.confirmationId); }}). In TanStack Query v5, Mutation.execute awaits the hook-level onSuccess before it dispatches success and before the per-call onSuccess runs. useRemoteAction's hook-level onSuccess returns client.invalidateQueries for the key [scopeKey, projectId, 'remote'], which awaits the refetch of every active project remote query. An answer the Hub accepted before the card's expiresAt is therefore marked only after that whole refetch settles. If the deadline timer fires in between, it takes the unanswered branch and ends the chain as config-expired without the grace period.",
  "impact": "Narrow but real: an operator who answers Allow near the deadline can see 'expired' and lose the picked level, while the machine authorizes and applies the change. config.ts authorizeConfirmation checks the deadline at delivery, which follows the accepted POST at once, so delivery normally lands before the deadline. The configuration then changes, but the level is never sent and the message is wrong. This is the residual of the A2 group (logic-w1 F-001, degradation-w1 F-001, FE5-001, LY-501, UX-204, highload-w1 F-001).",
  "suggested_fix": "Mark the answer as in flight when the Hub accepts it, without waiting on the invalidation. Two ways: have Confirmation report the decision from mutationFn's resolution (for example an onAccepted callback called before the hook's onSuccess, or useRemoteAction returning the invalidation without awaiting it for this caller), or have the timer re-read the operation and defer while a confirm mutation for this card is pending (useIsMutating keyed on the confirm path). Pin it with a case that holds the confirm POST, or the refetch it triggers, unresolved across expiresAt, then lets it resolve and expects the level to follow.",
  "evidence": "settings.tsx at head: the expiry effect computes delay with ANSWER_GRACE_MS only when cardAnswered; the unanswered branch ends 'config-expired'. remote-hooks.ts useRemoteAction: onSuccess: () => client.invalidateQueries({ queryKey: [scopeKey, projectId, \"remote\"] }), so the promise is returned and awaited. apps/hub-web/node_modules/@tanstack/query-core/build/modern/mutation.js execute awaits this.options.onSuccess before dispatch success, and mutationObserver.js runs the per-mutate onSuccess only on the success notification. apps/hub-web/tests/remote-settings-save-chain.case.tsx, the case 'an answer accepted just before the deadline keeps the wait past it...', answers, calls idle() (which waits for the answer and its refetches to settle) and only then advances 6 s, so the window between Hub acceptance and markAnswered is never crossed by the deadline.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 220,
  "quote": "if (!cardAnswered) { end.current(waitingId, 'config-expired'); return; }",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 220
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-logic-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe (b2) at head: /config/confirm answered 200 at once, the refetch its hook-level onSuccess awaits (GET /operations/config-op) held open; with isMutating still 1 the clock passes expiresAt -> chain ends config-expired ('Not sent: the configuration change was not confirmed before its card expired.'); after the refetch resolves and the change applies, reasoning invokes 0 (expected 1). Control with the refetch settled before the deadline sends the level.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root E, config card; it names a second cause of the same window. useRemoteAction returns invalidateQueries from onSuccess (remote-hooks.ts:44-45), so the per-call onAnswered runs only after the refetch. Confirmed by execution (r6e, case b2). Same outcome as review-degradation-w3:F-001. Rated minor while its duplicates are major; flagged. A fix that marks the answer before the POST leaves covers both causes."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w3:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The round's fix gives a lowered command refused `busy` the errorCode `busy`. The bridge turns that code into session-busy (bridge.ts:42-43), which the Hub treats as a known non-application and uses to release row.pending (events.ts:264-266, :328-335). The doc comment's reason, 'A busy refusal precedes every effect', holds for every refusal in applyConfig's chain: stale-version (:713), policy-changed for a level-only change (:714), candidate-unavailable (:715), the queue limit (:716) and busy (:719-721). All of them come before record.config, the version or the queue change. Three siblings are left. (1) loweredCommandErrorCode maps every non-busy reason to `forbidden`. For a non-owned command, knownRefusal answers recovery-required (bridge.ts:44). (2) A direct ConfigChange returns a ConfigReceipt, which has `reason` and no `errorCode`. knownRefusal therefore returns recovery-required for every rejected ConfigChange, busy included (bridge.ts:40-41). (3) The allow-once confirm of any configuration card, direct or lowered, re-runs applyConfig and returns its ConfigReceipt as the confirm operation's receipt (host.ts:1119-1120). When a turn started after the card was shown and the item is not queued, the re-run is refused busy at :719-721 and is reported as recovery-required. The neighbouring queued case at :1118 uses opReceipt and is coded correctly. Once a not-applied/recovery-required receipt arrives, nothing releases the slot. session-state cannot, because applicationObserved needs an admitted or applied receipt (application-proof.ts:11-12, events.ts:42, :83). Delivery expiry cannot, because it skips a command whose status is no longer pending (delivery.ts:9, :13).",
  "impact": "Trigger A, the most direct: a session at idle whose host queue holds a suspended item (any serve restart suspends queued items), or the misfiled item that this round now keeps until removal. The operator saves a configuration change in the Hub panel with 'When busy' left at 'reject'. The Hub forwards it (config.ts:15 checks only activeRunId), and the host refuses it busy (host.ts:719, pendingQueueCount counts suspended items). host.test.ts:987-988 pins that refusal ('While it is suspended a config change waits behind it'). Trigger B: the operator saves a model switch, the card appears, a message starts a turn, and the operator presses Allow once. No Hub confirm route checks activeRunId (config.ts:30-44, session-operations.ts:37-57), and the host refuses busy at :719. Trigger C: a level-only ConfigChange from an API client or a stale panel build. This branch refuses it policy-changed (host.ts:714, owner decision «Отклонять»), where main applied it. Trigger D: a terminal or API `reasoning` with a level the baseline does not publish. The Hub checks only the input schema, and the host refuses candidate-unavailable, which is coded forbidden. Outcome in every case: the Hub keeps row.pending, and idleFence (guards.ts:31, index.ts:218) refuses every later mutation of that session with 409 session-busy. That covers controller renew, messages, configuration changes, command invokes, and the queue remove and reauthorize that the round-5 root-B fix offers as the way out. The lease then lapses, because renewals are refused. The Hub UI has no exit. The r5 verifier observed this wedge for the lowered-busy member, and the test comment at bridge.queue.network.test.ts:178-180 records it. The other members go through the same code path. Not executed by me.",
  "suggested_fix": "Code every pre-effect host refusal as known, in one place, and keep recovery-required only for an outcome whose effect is unknown. (1) In bridge.ts knownRefusal, treat a rejected ConfigReceipt as known: map reason `busy` to session-busy and every other reason to a non-recovery code that the session-command-receipt enum allows. applyConfig's refusal chain runs before any mutation, and the executeReasoningCommand failure at :727 runs before its commit callback. (2) In host.ts, code lowered commands as opReceipt already does (host.ts:336: busy to busy, stale-version and policy-changed to policy-changed). Give candidate-unavailable a code that knownRefusal accepts, or let knownRefusal accept the existing codes for a config-class command. (3) Optionally, have the Hub's configChange and both confirm routes refuse while the projection shows an active run or a queued or suspended row, mirroring host.ts:719, so the common case never reaches the machine. Add bridge.queue.network cases, each asserting the operation is rejected, hubSessionPending turns false, and a following DELETE /queue or message succeeds: (a) suspended head, idle, PUT /config with reject; (b) a card answered allow-once after a turn started; (c) a level-only PUT /config; (d) a lowered `reasoning` with an unpublished level.",
  "evidence": "Read at 8e80b9b8e, not executed. host.ts:33-39 (loweredCommandErrorCode and its doc comment), :713-721 (the refusal chain, before any record mutation at :723-728), :751 (a direct change emits only a config-receipt and returns the ConfigReceipt), :754 and :1243 (lowered outcomes coded through loweredCommandErrorCode), :1112-1120 (confirm: :1118 opReceipt busy for a queued item; :1119-1120 return applyConfig's ConfigReceipt), :329-339 (opReceipt: commands get errorCode, config gets reason only), host.test.ts:987-988 (busy behind a suspended item). bridge.ts:39-45 (knownRefusal: `if (receipt.status !== 'rejected' || !('errorCode' in receipt)) return 'recovery-required'`; busy to session-busy; forbidden to scope-denied only for owned controls), :854-857 (a rejected host receipt becomes not-applied with knownRefusal's code). owned-controls.ts:2 (reasoning, model and the routing commands are not owned controls). events.ts:264-266 (knownNonApplication), :328-335 (pending deleted only for a known non-application), :42-46 and :83 (no clear for a rejected config), application-proof.ts:11-12, delivery.ts:9 and :13, guards.ts:31, index.ts:218, config.ts:15 and :30-44, session-operations.ts:37-57. Execution evidence for the mechanism: the bridge.queue.network.test.ts:178-188 comment and its case for the lowered-busy member. Duplicate of review-highload-w2 F-001 this round, which shares the dedupe key. This finding adds the confirm-path site host.ts:1119-1120 (trigger B).",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 39,
  "quote": "  receipt.status !== \"rejected\" ? null : receipt.reason === \"busy\" ? \"busy\" : \"forbidden\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 39
  },
  "dedupe_key": "pre-effect-host-refusal-wedges-hub-pending-slot",
  "class_scope": {
   "sites": [
    "src/session/host.ts:38-39 (loweredCommandErrorCode: only busy is known; stale-version, policy-changed, candidate-unavailable become forbidden)",
    "src/session/host.ts:754 and :1243 (the two lowered-outcome sites that use it)",
    "src/session/host.ts:713-716 (stale-version, level-only policy-changed, candidate-unavailable, queue limit: pre-effect)",
    "src/session/host.ts:719-721 (busy behind an active turn or a queued or suspended item: pre-effect)",
    "src/session/host.ts:751 (a direct ConfigChange returns a ConfigReceipt with no errorCode)",
    "src/session/host.ts:1119-1120 (allow-once re-run returns applyConfig's ConfigReceipt to the confirm operation)",
    "src/session/host.ts:1118 (queued confirm refused busy through opReceipt: correctly coded, not a member)",
    "src/session/host.ts:1094 (confirm refused policy-changed through opReceipt: errorCode policy-changed, which knownRefusal also turns into recovery-required)",
    "src/session/host.ts:336 (opReceipt coding for commands: correct for busy)",
    "src/lib/hub-machine/bridge.ts:39-45 (knownRefusal: ConfigReceipt and non-busy codes become recovery-required)",
    "src/hub/remote-v2/events.ts:264-266 and :328-335 (slot released only for a known non-application)",
    "src/hub/remote-v2/delivery.ts:13 (expiry never releases a command that already has a receipt)",
    "src/hub/remote-v2/config.ts:15 (Hub forwards a reject change whenever activeRunId is null)",
    "src/hub/remote-v2/config.ts:30-44 and session-operations.ts:37-57 (confirm routes: no busy check)",
    "src/hub/remote-v2/config.ts:25-28 (looser Hub admission forwards changes the host refuses candidate-unavailable)"
   ],
   "enumeration_method": "Host refusals that come before effects: applyConfig read whole (host.ts:671-762) and every return of a rejected receipt in the confirm-command branch (host.ts:1085-1121). Receipt coding: `keryx ctx rg -n 'const sendable|loweredCommandErrorCode|errorCode: ' src/session/host.ts` (12 hits, each read). Bridge classification: `keryx ctx rg -n 'errorCode|\"busy\"' src/lib/hub-machine/bridge.ts` (16 hits), with knownRefusal and its one caller at :857 read. Slot release paths: `keryx ctx rg -n 'delete row\\.pending|...' src/hub/remote-v2` (11 hits in 6 files), each read. events.ts:45 and :333 and delivery.ts:22 are the only ones that apply to a change-config or confirm-command delivery."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-logic-w3:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root G; duplicate of review-highload-w2:F-001, confirmed by the same execution for triggers A, C and D. Trigger B (Allow once after a turn started, host.ts:1119-1120) was not run by r6g, but the code supports it: the Hub confirm route checks no active run (config.ts:30-44), and r6f saw an allowed switch end rejected busy. One fix detail is unsafe as worded: coding every rejected ConfigReceipt as known would include :727, which comes after commitManualModel at :723. Its remark that :727 runs before the commit callback is true of the level only."
  },
  "source": "internal"
 },
 {
  "id": "review-performance-w1:F-001",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "Neither the configuration-change follow (settings.tsx:107) nor the Commands panel follow (settings.tsx:331, `observed=useAppliedReceipt(record,action.data)`) passes a settled predicate. After the operation is applied or rejected, every operation-kind invalidation batch for the session refetches GET /operations/<id>, although the answer can no longer change. The round-6 fix lane did not touch either line.",
  "impact": "Hot path: every coalesced 100 ms invalidation batch for the session (remote-hooks.ts schedule), up to about 10 a second while a turn streams. Every successful mutation in the tab also invalidates all remote queries (remote-hooks.ts useRemoteAction onSuccess), the lease renewal included, which runs every 20 s or less. The cost is one redundant GET per batch per finished operation, for the life of the mounted Settings panel. It is small per request and not an outage. It is pre-existing and unchanged in this delta, so it is info under performance law 2. The count is reasoned, not measured.",
  "suggested_fix": "Config: `useAppliedReceipt(record, action.data, (r) => r.status === 'applied' || r.status === 'rejected')`. This is still safe at head: the new confirm-lapsed timer (settings.tsx:219-221) and the superseded effect (:230-235) call observed.refetch explicitly, which works on a disabled query, and queueWatched (:189) needs the follow only while it reads `queued`. Commands: reuse sessions.tsx's isSettled. Record the disposition: fix it here, or name it out of scope in the PR body.",
  "evidence": "Read at 8e80b9b8e: settings.tsx:107 (no third argument); settings.tsx:331 (Commands, `observed=useAppliedReceipt(record,action.data)` with no third argument; `keryx ctx rg -n --all \"observed=useAppliedReceipt\\(record,action\\.data,\" settings.tsx` finds none); remote-hooks.ts useAppliedReceipt (enabled while not settled). Enumeration: `keryx ctx rg -n --all \"useAppliedReceipt\\(\" apps/hub-web/src` found settings.tsx:107, :111 and :331, reasoning-in-force.ts:43 and session-workspace.tsx:165, and sessions.tsx:623 found separately. Only :107 and :331 lack a predicate. Not executed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 107,
  "quote": "const action = useRemoteAction<Control['ConfigReceipt']>(); const observed = useAppliedReceipt(record, action.data); const receipt = observed.data ?? action.data;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 107
  },
  "dedupe_key": "hub-web-config-and-commands-operation-follow-never-settles",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:107 (config follow, no settled)",
    "apps/hub-web/src/features/remote/settings.tsx:331 (Commands follow, no settled)",
    "apps/hub-web/src/features/remote/settings.tsx:111 (level follow, settles)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:43 (settles)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:165 (settles)",
    "apps/hub-web/src/features/remote/sessions.tsx:623 (settles)"
   ],
   "enumeration_method": "keryx ctx rg -n --all 'useAppliedReceipt' over apps/hub-web/src; each call site read for its third argument."
  },
  "degradation_class": "performance",
  "global_id": "2026-12-20-branch-origin-main-r05#review-performance-w1:F-001",
  "source": "internal"
 },
 {
  "id": "review-performance-w1:F-002",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "This round rewrote the level follow's predicate to settle on every outcome that can no longer change, but it decides only from the cached data (useAppliedReceipt passes query.state.data to the enabled function). The Hub can finalize a session command's operation as an HTTP error, not as an outcome. delivery.ts:18 sets operation.status=409 with deliveryFailure command-expired for a command not delivered before its 60 s expiry (commands.ts:8), or recovery-required for a delivered command with no receipt. events.ts:276 (failRejectedDelivery) does the same for a machine refusal before start. read-model.ts:55 serves `json(operation.deliveryFailure, operation.status)`. React Query keeps the last successful data, here `queued`, after the error, so levelSettled stays false and each later invalidation batch refetches a 409. The same shape affects the read follow (reasoning-in-force.ts:43, settled only when the status is not queued) and the config follow (no predicate at all). The common host busy refusal does not trigger this: the real Hub and host test in slice-02 waits for a 200 `rejected` outcome with errorCode busy, which settles.",
  "impact": "Trigger: the operator saves a level while the machine is offline past the 60 s delivery deadline, or the machine takes the command and never sends a receipt. Outcome: one redundant GET that returns 409 per invalidation batch, or per controller renewal (every 20 s or less, through useRemoteAction onSuccess), until the next Save resets `level` or the panel unmounts. While the machine is offline the batch rate is low, so this is info: real, with a named path, but a small cost. The count is reasoned, not measured.",
  "suggested_fix": "Let the follow settle on a final error. One option: useAppliedReceipt passes the query's error to `settled` (for example, settled(latest, query.state.error)), and levelSettled, the read predicate and a config predicate treat an ApiError with code command-expired, or a 409 deliveryFailure, as settled. Another: stop the follow in the panel once `levelObserved.error` is an ApiError with status 409 and one of those codes. Add a case to remote-settings-save-chain.case.tsx: a level invoke whose GET /operations/level-op answers 409 command-expired, then several Hub events, with an assertion that no further GET is made.",
  "evidence": "Read at 8e80b9b8e, not executed. settings.tsx:109-111 (levelSettled and the level follow); remote-hooks.ts useAppliedReceipt (`enabled` gets `data` only: `const latest = data ?? initial; return !!initial?.operationId && !(latest && settled?.(latest))`); App.tsx:159 (queries retry false, so one GET per invalidation); delivery.ts:13-18 (an expired pending command becomes not-applied or unknown, and the operation 409 command-expired or recovery-required); events.ts:271-277 and :328-334 (a rejected session-command receipt fails the operation with 409); read-model.ts:55 (the GET serves deliveryFailure). For a non-queued `reasoning` invoke, the only paths that clear deliveryFailure are queue-retry.ts:26 (queued items), message-delivery.ts:36 (messages) and closure.ts:13/26 (close), so the 409 is final. Busy path: slice-02 line 1537, the real Hub and host test, expects `status:'rejected', errorCode:'busy'` from the operation GET.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 109,
  "quote": "const levelSettled = (outcome: Control['CommandOutcome']) => outcome.status === 'applied' || outcome.status === 'rejected' || outcome.status === 'recovery-required'",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 109
  },
  "dedupe_key": "hub-web-operation-follow-ignores-final-delivery-failure",
  "degradation_class": "performance",
  "global_id": "2026-12-20-branch-origin-main-r06#review-performance-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-performance-w2:F-001",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "This delta projects a misfiled queue item (events.ts:153-163). drainSessionQueue now reaches it as the queue head. It passes every early return (queue.ts:15-34: queued, no admissionCommandId, no retryAfter). The function then parses QueueReauthorize and QueueEdit, structuredClones the row, the head and the operation, opens repo.atomic, and runs the authority, hold and config-version checks and completeProjection. Only after all that does the head's shape read throw a HubFailure, which is caught, and the transaction is discarded. The misfiled shape never changes, so every attempt does the same wasted work.",
  "impact": "Hot path: index.ts:471 calls drainSessionQueue on every session-state event for the session. For an idle session with a misfiled head, that means a controller renewal about every 20 s while a panel holds control, plus any config or queue change, for as long as the item stays, which can be until someone notices it. Each call costs a few small clones and one rolled-back SQLite transaction. The maintenance loop does not reach it, because retryableSessions (storage.ts:102) needs a retryAfter. This is low frequency, not an outage and not a bottleneck. The cost is reasoned from the call frequency, not measured.",
  "suggested_fix": "Return early before the clones and the transaction, right after the admissionCommandId check at queue.ts:18: `if (misfiledQueueRow(head)) return;`, importing it from ./queue-request. The head still fences later items exactly as now, and the attempt that cannot succeed is skipped.",
  "evidence": "Read at head 8e80b9b8e, not executed. queue.ts:13-77 (drainSessionQueue in full; clones at :38, atomic at :41, the shape reads at :53, :57 and :60, the catch at :69-75). index.ts:471 (drain per session-state event) and :514 (maintenance drains only retryableSessions). storage.ts:102 (retryableSessions requires json_extract retryAfter <= now; NULL never matches). events.ts:153-163 (the misfiled item is now stored as a row with no retryAfter). queue-request.ts misfiledQueueRow (exported, pure). Enumeration: `keryx ctx rg -n --all drainSessionQueue src --glob '!*.test.ts'` gives 2 call sites, both in index.ts.",
  "confidence": "high",
  "file": "src/hub/remote-v2/queue.ts",
  "line": 57,
  "quote": "      const request = control(\"ConfigChange\", head.request);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 57
  },
  "degradation_class": "performance",
  "global_id": "2026-12-20-branch-origin-main-r06#review-performance-w2:F-001",
  "source": "internal"
 },
 {
  "id": "review-regression-w2:RR-401",
  "reviewer": "review-regression",
  "severity": "major",
  "problem": "The round-5 fix for root B changed src/hub/remote-v2/events.ts and added queue-request.ts misfiledQueueRow. It now projects a config queue item whose stored request is a lowered CommandInvoke. The change says the operator clears such an item through the Hub: a queued one by removal, and a suspended one by reauthorizing it and then removing the replacement (events.ts:140-145 comment, the T23 claim, and the second root-B case in queue-replacement.network.test.ts). The suspended leg fails on any real machine. The Hub's queueMutation forwards reauthorize-queue for the projected row (session-operations.ts:22-25). The bridge handles reauthorize-queue before it reaches the host. For a config item it builds the replacement as a ConfigChange from the ledger body of the original operation (bridge.ts:794). For a misfiled item that body is the CommandInvoke the bridge remembered when the invoke arrived (bridge.ts:822 stores kind invoke-command with command.body). validateControl('ConfigChange', source.body) fails, so the spread is empty. The derived object then holds only the pins and busyPolicy. It lacks baselineCandidateId, reasoningEffort and routing, which are required by ConfigChange in generated/types.ts:34. derived.ok is false, so the bridge throws MachineError payload-conflict (bridge.ts:795-796), and the host's reauthorize branch (host.ts:1140-1147) is never reached. The item stays suspended. The Hub refuses to remove a suspended row (session-operations.ts:27 'Claimed or suspended item cannot be edited'), and the host refuses too (host.ts:1132 forbidden). bridge.ts:794 is unchanged since 5e6e33e7f, an ancestor of the merge base, so machines at head and older machines behave the same.",
  "impact": "Trigger: an older machine queued a misfiled config item. That needed an API client sending queue-at-idle `reasoning`, `model` or a routing command through a Hub before this head. Then serve restarts, and upgrading the machine is itself a restart: host.ts:194 suspends every queued item. Outcome: the Hub queue lists the item as suspended and accepts Reauthorize. The machine refuses it with payload-conflict, and Remove is refused. pendingQueueCount still counts the item, so every later configuration change and lowered `reasoning` or `model` command is refused busy (host.ts:719 and :1248). The owner's decision says such an item 'is shown in the Hub queue and can be removed' («Отклонять + показывать»). That holds only for the queued state, not for the suspended state that an upgrade produces. Compared with base the session was already stuck, so this is the round-5 recovery claim not holding on the real bridge, not a break of a path that worked. Not executed. I did not trace what the Hub shows after the rejected reauthorize receipt (events.ts failRejectedDelivery).",
  "suggested_fix": "Make the suspended leg reachable on the real path. One option is to let the Hub and host remove a suspended misfiled item directly: session-operations.ts:27 would allow DELETE for a suspended row when misfiledQueueRow(q) holds, and host.ts:1132 would allow remove-queue of a suspended item. That is the smallest change and matches 'can be removed'. Another option is to have bridge.ts:794 take the replacement body from the host's own queued configuration when the ledger body is not a ConfigChange. That needs a host accessor, and it widens the reauthorize contract. In either case, add a case to bridge.queue.network.test.ts with the real Hub, bridge and host: the waitingReasoning item is queued, the host restarts, the item is suspended, the operator clears it through the Hub, and a configuration change then applies. Until then, reword the events.ts:140-145 comment and the queue-replacement test title so they do not claim the suspended recovery.",
  "evidence": "Read at 8e80b9b8e, not executed. bridge.ts:788-797 (the reauthorize-queue branch: item found suspended, source = ledger.operation(item.operationId), derived ConfigChange from source.body, then payload-conflict on !derived.ok). bridge.ts:822 (rememberOperation with kind command.kind and body command.body for a non-queued command, so the original invoke is stored as an invoke-command CommandInvoke). bridge.ts:566 (a MachineError payload-conflict on a session command is sent as a rejected receipt with errorCode payload-conflict). generated/types.ts:34 (ConfigChange requires baselineCandidateId, reasoningEffort and routing). session-operations.ts:22-27 (the Hub forwards reauthorize and refuses removal of a suspended row). host.ts:1132 (remove-queue forbidden unless queued) and :1140-1147 (the host would accept the reauthorize). host.ts:194 (restore suspends queued items). git blame bridge.ts:794 gives 5e6e33e7f, and merge-base --is-ancestor against 792e97a96 succeeds. Tests: host.test.ts reauthorizeQueuedItem (:764-771) calls host.apply directly. The second root-B case in queue-replacement.network.test.ts uses a fake peer that emits the replacement queue-changed itself. The root-B case in bridge.queue.network.test.ts removes only a queued item.",
  "confidence": "medium",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 794,
  "quote": "item.kind === 'config' ? validateControl('ConfigChange', { ...(validateControl('ConfigChange', source.body).ok ? source.body as object : {}), ...pins, busyPolicy: 'queue-at-idle' })",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 794
  },
  "dedupe_key": "misfiled-suspended-item-reauthorize-refused-by-bridge",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:794 (reauthorize derives the ConfigChange from the ledger body, which is a CommandInvoke for a misfiled item: payload-conflict; the defect)",
    "src/lib/hub-machine/bridge.ts:822 (the ledger stores the original invoke as kind invoke-command with a CommandInvoke body)",
    "src/hub/remote-v2/session-operations.ts:22-25 (the Hub forwards reauthorize-queue for the newly projected misfiled suspended row)",
    "src/hub/remote-v2/session-operations.ts:27 (the Hub refuses to remove a suspended row)",
    "src/session/host.ts:1132 (the host refuses remove-queue of a suspended item)",
    "src/session/host.ts:1140-1147 (the host's config reauthorize; correct, but never reached through the bridge)",
    "src/hub/remote-v2/events.ts:140-145 (replacement projection of a misfiled source; correct, but unreachable on a real machine)",
    "src/session/host.ts:194 (restore suspends queued items: the upgrade path that produces the state)",
    "src/lib/hub-machine/bridge.queue.network.test.ts root-B case (queued-state removal through the real bridge; correct, not a member)",
    "src/session/host.test.ts reauthorizeQueuedItem and src/hub/remote-v2/queue-replacement.network.test.ts suspended case (both skip the bridge: the blind tests)"
   ],
   "enumeration_method": "Every path by which a Hub queue mutation of a projected row reaches the host: `keryx ctx rg --all -n reauthorize-queue src/session/host.ts src/lib/hub-machine/bridge.ts` gives host.ts:1010, :1122, :1295 and :1297, and bridge.ts:776 and :788. Each was read, along with the Hub sender session-operations.ts queueMutation (:16-33, read whole). The remove path was read at session-operations.ts:27 and host.ts:1132. The bridge ledger writer for the original operation was read at bridge.ts:822. The test helpers were read at host.test.ts:764-771 and in the slice. The member at bridge.ts:794 is the only one that refuses the misfiled reauthorize."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r06#review-regression-w2:RR-401",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe verify-r6f.claim1.network.test.ts (untracked, now deleted; a copy is at /private/tmp/claude-502/s/740852265146/scratchpad/verify-r6f/) on bridgeHarness, which runs the real Hub, MachineBridge and native host. The waitingReasoning entry queued a lowered reasoning invoke behind a gated busy turn, which gives a config item with state queued. The bridge ledger record for it has kind invoke-command and body keys arguments,busyPolicy,catalogueDigest,commandName,controller,expectedConfigVersion,expectedSessionVersion, a CommandInvoke. After the turn ended, a controller release plus takeover put the host item into suspended. Results: (1) DELETE /queue/<item> gave HTTP 409 stale-version, Claimed or suspended item cannot be edited. (2) POST /queue/<item>/reauthorize gave HTTP 200 status pending. The operation GET then gave 409 payload-conflict, The machine refused this operation before starting it; nothing was applied. The hub remote_command row was status rejected, errorCode payload-conflict, and the bridge notice was payload-conflict. (3) The queue after the reauthorize was the same single item, still config suspended, and no replacement was created, so there is nothing for the second step of reauthorize then remove. (4) A second DELETE gave 409 with the same refusal. (5) Wedge: invoke reasoning effort low with reject gave rejected, errorCode busy. A routing-switch PUT /config with reject went to confirmation-required, was allowed once, and ended rejected reason busy. Config stayed at version 1, routing disabled, reasoning none. Control test, same harness and the same release plus takeover without the misfiled item: reasoning applied, the routing switch applied as configVersion 3, the queue was empty. Run logs: claim1-takeover.txt, 2 pass. Not reproduced: the serve-restart route to suspension. bridge.stop plus restartBridge did not show the item as suspended within 30 s in this harness. The bridge reauthorize branch, bridge.ts:789-796, reads only item.state === suspended and the durable ledger record, so the route to suspension does not change the refusal.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Root F, confirmed by execution on the real Hub, bridge and host (r6f): reauthorize gives payload-conflict, DELETE gives 409, and later changes end rejected busy. r6f suspended the item by release and takeover, not by a restart. The restart leg rests on host.ts:194 and on trial.process.test.ts:231-233, where a restarted host's queued item reaches the Hub as suspended. The bridge refusal depends only on that state. Its smallest fix, removal of a suspended misfiled item, is the owner's choice."
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w3:SEC6-001",
  "reviewer": "review-security-code",
  "severity": "info",
  "problem": "The old available() was one find that required id, available, reason none and the level on the same RoutingCandidate row. The new one is two independent some() scans (candidateReady, candidatesPublish in src/remote-control/level-admission.ts). admitsConfiguration splits the same way. If an availability lists one candidateId twice, one row can satisfy readiness and the other the level. validate and select would then admit a candidate that the per-row turn-time filter (native-routing.ts:83-84) treats as unavailable.",
  "impact": "No wrong outcome with unique candidate ids, and no attack vector: availability is built on the machine from local options (native-runtime.ts:366-373), and no remote input reaches it in the code read. native-routing.ts:75 refuses two candidateIds for one target, but not the same candidateId listed twice. What would settle it: whether any availability producer can emit a duplicated candidateId.",
  "suggested_fix": "Refuse duplicate candidateIds where availability is built, or make candidatesPublish test readiness on the same row (one some() with all four terms), keeping candidateReady for configurationFault only.",
  "evidence": "Read at 8e80b9b8e: routing.ts:14-15 and :18-19; level-admission.ts:15-17 (candidateReady), :20-25 (candidatesPublish), :52-55 (admitsConfiguration). Base predicate from slice-03 '-' lines: a single find with candidateId, available, reason none and reasoningEfforts.includes. native-routing.ts:73-84 (per-row availability; identity conflict only across different candidateIds). native-runtime.ts:366-373 (availability from local options). Not executed.",
  "confidence": "medium",
  "file": "src/session/routing.ts",
  "line": 14,
  "quote": "  const available = (id: string, config: Control[\"SessionConfig\"]) => candidateReady(options.availability.candidates, id)\n    && candidatesPublish(options.availability.candidates, [id], config.reasoningEffort);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 14
  },
  "dedupe_key": "level-admission-split-row-match",
  "global_id": "2026-12-20-branch-origin-main-r06#review-security-code-w3:SEC6-001",
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-001",
  "reviewer": "review-testing-practices",
  "severity": "major",
  "problem": "tdd-workflow Rule 6 ('Never wait with a sleep or a fixed delay. Await the result, the event or the signal.'). The root B tests added this round prove 'the Hub never delivers a misfiled item' by sleeping a fixed real delay and then asserting that nothing arrived: queue-replacement.network.test.ts:57, :81 and :99 (`await Bun.sleep(300);expect(q.undelivered()).toEqual([]);`) and bridge.queue.network.test.ts:212 (`await Bun.sleep(800);` before the change-config check). turnAfter (queue-replacement :46-49) also retries the POST up to 20 times with `Bun.sleep(50)` until the Hub has read the machine's receipt. A deterministic signal exists: drainSessionQueue runs inside the handling of the session-state event, before its ack is returned (src/hub/remote-v2/index.ts:471), and a delivery writes the session's pending command and the hub command row in that same transaction (queue.ts:56-71). The peer's pendingFrames, which the test reads, are dispatched after that transaction, which is why the test needs a sleep at all.",
  "impact": "The central root B claim ('listed, never delivered') is pinned by a timing window rather than a state. A delivery the Hub dispatches later than 300 ms on a loaded runner passes the check, and every run spends about 1.7 s of fixed wall time on the four sleeps. The tdd-workflow table rates 'Sleep or fixed delay for async work (Rule 6)' as major, always.",
  "suggested_fix": "Assert on the Hub's own state, written synchronously by the drain, right after the triggering event is acknowledged. In queue-replacement, after `await q.emit(8, ...session-state idle...)` read the session's pending command from f.dataDir (the hub.sqlite read config-confirm-refusals already does, or the hubSessionPending helper the bridge suite uses) and assert none, and assert the item is still listed `queued` with no admission. As a positive control, the same assertion turns true once a well-formed config item is at the head. In bridge.queue, drop the sleep at :212: the `wait(... hubSessionPending ... false)` after the Hub reads the idle state already orders it, and `h.hubCommands()` reads the command rows the drain would have written. Replace turnAfter's retry loop with a wait on the state it races (the Hub's pending cleared after the receipt), then POST once.",
  "evidence": "Read at 8e80b9b8e, not executed (read-only payload, exec_budget_s 0). queue-replacement.network.test.ts:46-49, :57, :81, :99. bridge.queue.network.test.ts:210-213. index.ts:471 (`if (frame.payload.kind === \"session-state\") drainSessionQueue(...)` before the ack is returned). queue.ts:38-71 (the drain's atomic transaction writes sessionCommand and admissionCommandId). Rule: .metaproject/rules/core/tdd-workflow.mdc Rule 6 and its table row 'Sleep or fixed delay for async work (Rule 6) | always | major'.",
  "confidence": "high",
  "file": "src/hub/remote-v2/queue-replacement.network.test.ts",
  "line": 56,
  "quote": " q.record={...q.record,state:'idle',version:5,activeRunId:null,activeTurnId:null,sessionEventCursor:9};await q.emit(8,{kind:'session-state',session:q.record});\n await Bun.sleep(300);expect(q.undelivered()).toEqual([]);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 56
  },
  "dedupe_key": "root-b-never-delivered-fixed-sleep",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/queue-replacement.network.test.ts:57 (Bun.sleep(300) before the undelivered check, first root B case)",
    "src/hub/remote-v2/queue-replacement.network.test.ts:81 (same, reauthorize-then-remove case)",
    "src/hub/remote-v2/queue-replacement.network.test.ts:99 (same, message/command misfiled case)",
    "src/hub/remote-v2/queue-replacement.network.test.ts:48 (turnAfter: retry with Bun.sleep(50), up to 20 attempts)",
    "src/lib/hub-machine/bridge.queue.network.test.ts:212 (Bun.sleep(800) before the change-config check)",
    "pre-existing, not in this diff and not counted: src/lib/hub-machine/bridge.queue.network.test.ts:100, :124, :135, :141, :143 (the same pattern from earlier rounds)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"Bun.sleep|setTimeout\" src/hub/remote-v2/queue-replacement.network.test.ts src/lib/hub-machine/bridge.queue.network.test.ts src/hub/remote-v2/config-confirm-refusals.network.test.ts src/session/host.test.ts` gave 20 matches, each read. The 9 in host.test.ts are bounded polls on a state (5 ms steps until a host state holds), so they are not members. config-confirm-refusals has none. In-diff membership was taken from the slice-02 hunks."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-testing-practices-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe verify-r6f.claim2.network.test.ts (untracked, now deleted; a copy is in scratchpad/verify-r6f/) on the queue-replacement fixture, run with --rerun-each 10, 20 pass. A config item was put at the head behind a busy run, then the idle session-state was emitted and its ack awaited. A well-formed head, meaning a Hub that delivers, gave 10 of 10: frames 0 at ack, hubPending true at ack, 1 frame after Bun.sleep(0), 1 after a heartbeat round trip, 1 after 300 ms. A misfiled head gave 10 of 10: 0, false, 0, 0, 0. So a check of undelivered with no wait passes even when the Hub delivers, because index.ts sends the ack first and calls dispatch() after it, and the 300 ms sleeps at queue-replacement :57, :81 and :99 are what give that assertion its power. One yield is enough, and the Hub pending state, written in the same transaction as the drain (index.ts:471), separates the two cases at ack time. Copies with the 300 ms sleeps removed: 20 of 20 pass across --rerun-each 5. That is green, but by the probe it would also be green for a delivering Hub, so the copy passes for the wrong reason. bridge.queue :212: a copy with the 800 ms sleep removed passed 3 of 3. The drain runs inside the same session-state transaction that wait(s.read idle) observes, and hubCommands reads the remote_command rows that the drain writes there. So that sleep is decorative. Originals: queue-replacement 20 of 20, bridge.queue root-B case 1 of 1. turnAfter's Bun.sleep(50) retry was not executed separately. It is a bounded poll before a positive assertion and cannot pass for the wrong reason. Not shown: a mutant that delivers after more than 300 ms. Dispatch is synchronous after the ack, so the fixed window is the issue, not a real late delivery.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "tdd-workflow rule 6 forbids a fixed delay, and its table rates it major always. No signal of prior intent. r6f confirmed that the three 300 ms sleeps carry the assertion's power and that the Hub's pending state at ack time separates the two cases without a wait. Two details are weaker: the 800 ms sleep in bridge.queue is decorative, and no real delivery later than 300 ms was shown, since dispatch directly follows the ack. The turnAfter retry is a bounded poll before a positive assertion and cannot pass for the wrong reason."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-002",
  "reviewer": "review-testing-practices",
  "severity": "major",
  "problem": "tdd-workflow Rule 5 ('no wall-clock time; fake both'). The clock is faked, but with `shouldAdvanceTime: true`, so the faked Date and timers also move with real elapsed time. Three negative assertions sit 1 s before a deadline that was fixed earlier in the case. (1) save-chain:133-134: `advance(5_000 + ANSWER_GRACE_MS - 1_000)`, then WAITING is still visible. The deadline was set at the PUT, and answeredSave (several waitFor loops and idle()) runs in between. (2) save-chain:624-625: `advance(READ_ANSWER_MS - 1_000)`, then the read is still in flight. The deadline is the read's submit time. (3) remote-settings-reasoning.case.tsx:117-118: `advanceTimersByTime(59_000)` against the card's inAMinute expiry, set at the PUT. Each assertion holds only while less than 1 s of real time passes between the deadline being set and the advance. Beyond that, the grace, read or expiry timer fires inside the advance and the 'still waiting' assertion fails.",
  "impact": "Each of these assertions passes or fails on real elapsed time. Per run that is unlikely, but it is reachable on a loaded CI runner (the hub-web run executes 74 jsdom files in parallel). It is the class round 5 F-001 was filed for, moved from the positive step to the negative one. The round-5 suggestion proposed shouldAdvanceTime itself, but it did not propose a negative check 1 s inside the deadline. The table rates 'Real network or wall-clock dependence (Rule 5) | a time-based assertion is reachable' as major.",
  "suggested_fix": "Advance relative to the deadline at the moment of advancing, not by a constant. For example, `await advance(Date.parse(held.configOp!.expiresAt) + ANSWER_GRACE_MS - Date.now() - 1_000)`; for the read, capture the faked Date.now() right after the click and advance to that + READ_ANSWER_MS - 1_000 - (Date.now() - captured); for the card in remote-settings-reasoning, the same from held.configOp!.expiresAt. Or widen the negative margin to several seconds (for example deadline - 10 s) and keep the +1 s positive step. Or drop shouldAdvanceTime and drive testing-library's waits with vi.advanceTimersByTimeAsync.",
  "evidence": "Read at 8e80b9b8e, not executed. remote-settings-save-chain.case.tsx:30 (fakeClock), :129-134, :618-625; remote-settings-reasoning.case.tsx:111, :113-118; remote-settings-hub.tsx:43 (inAMinute from the faked Date.now()) and :189 (the PUT handler stores expiresAt at request time). Production timers: settings.tsx:216 (delay from Date.parse(cardExpiresAt) + ANSWER_GRACE_MS - Date.now()), reasoning-in-force.ts:57 setTimeout(Math.max(0, acceptedAt + READ_ANSWER_MS - Date.now())). shouldAdvanceTime is the fake-timers option that advances the mocked clock by the real time that passes; it is library behaviour I did not re-verify in this run.",
  "confidence": "medium",
  "file": "apps/hub-web/tests/remote-settings-save-chain.case.tsx",
  "line": 30,
  "quote": "const fakeClock = () => vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 30
  },
  "dedupe_key": "fake-clock-advances-real-time-1s-margin",
  "class_scope": {
   "sites": [
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:30 (fakeClock: shouldAdvanceTime true)",
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:133 (negative check 1 s before the grace deadline)",
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:624 (negative check 1 s before READ_ANSWER_MS)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:111 (same fake-timer options inline)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:117 (negative check 1 s before the card's expiry)",
    "checked, not members: save-chain :116 and :168 (6 s against a 35 s deadline), :182 (deadline 2099), :135, :152, :365, :402, :453, :626 and reasoning :119 (positive direction, past the deadline)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"shouldAdvanceTime|advance\\(|advanceTimersByTime|useFakeTimers\" apps/hub-web/tests/remote-settings-save-chain.case.tsx apps/hub-web/tests/remote-settings-reasoning.case.tsx apps/hub-web/tests/remote-settings-hub.tsx` gave 16 matches. For each advance I read the deadline it runs against and the direction of the assertion after it."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-testing-practices-w1:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Library: apps/hub-web vitest 5.0.5 bundles @sinonjs/fake-timers (node_modules/vitest/dist/chunks/index.aTZaPVhf.js:6417-6421 shouldAdvanceTime -> setTickMode interval; :6316-6317 originalSetInterval(intervalTick, delta); :5329-5330 doIntervalTick = clock.tick(advanceTimeDelta), delta 20). So the faked Date and timers advance 20 ms per real 20 ms interval callback while the event loop turns. Scratch copies of both case files with a real-time delay inserted just before save-chain:133, save-chain:624 and reasoning:117 (copies at scratchpad/verify-r6e/verify-r6e-savechain.case.tsx and verify-r6e-reasoning.case.tsx), run with bunx vitest run tests/verify-r6e-savechain.case.tsx tests/verify-r6e-reasoning.case.tsx -t on the three cases: yielding sleep 500 ms -> 3 pass; yielding sleep 900 ms -> 1 fail (save-chain grace case, 'Unable to find ... Sent once the configuration change applies.' at the still-waiting check); yielding sleep 1200 ms -> 3 fail, each at its still-waiting assertion (save-chain:134, save-chain:625, reasoning:118 in original numbering). Synchronous busy-wait 1200 ms and 3000 ms -> 3 pass: a blocked event loop yields one 20 ms tick, so only real time during which the loop keeps turning (slow async steps, a starved but not blocked worker) eats the 1 s margin. Unloaded, the window uses under 0.5 s of that margin for the grace case and the 59 s card case.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The table exempts a faked clock, but with shouldAdvanceTime the clock also moves with real time, so the exemption does not cover it. r6e confirmed it: a yielding 1.2 s delay fails all three checks, and 0.9 s already fails the grace case. The trigger is narrower than a loaded runner, because a blocked event loop advances the clock by one 20 ms tick only. Prefer the deadline-relative advance or a clock that does not run by itself; widening the margin only makes the race rarer."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "Fixture shape against the producer. machineQueues says 'as the host does on a busy session'. The cases that use it, remote-settings-reasoning.case.tsx:144-160 (whose comment says '\"Apply at idle\" on a busy session') and save-chain queuedSave (:42-48, used at :195, :209, :220), render `record`, which is sessionFixture with state 'idle', activeRunId null and queueVersion 0. On that session the host applies an allowed change at once: it queues only while a turn is active or items are pending (host.ts:719-722). When it queues, it also moves record.version and queueVersion (host.ts:720, :758-760), and the fixture moves neither. The panel's queued path reads neither record.state nor the session version, so every queued case still drives the code it names. The record does not have the shape of the scenario the case names.",
  "impact": "No outcome changes today. The cost falls on the next author: a later panel rule that reads record.state or the session version while a change is queued (levelCause already reads record.state for the level step) would be tested against a state the producer never emits.",
  "suggested_fix": "In queuedSave and the superseded case, render `{ ...record, state: 'busy', activeRunId: 'run' }`. Have machineQueues publish the record move the host makes together with the queue item: one session version and one queue version further.",
  "evidence": "Read at 8e80b9b8e. remote-fixtures.ts:4 (state 'idle', activeRunId null, queueVersion 0). remote-settings-hub.tsx:102-107. host.ts:719-722 (queues only when `active !== undefined || pendingQueueCount() > 0`), :720 (record.version++), :758-760 (queue-changed and session-state emitted).",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 102,
  "quote": "/** The machine queues the allowed change at idle, as the host does on a busy session; the Hub's event socket tells the panel. */\nexport const machineQueues = async () => {\n  held.configOp!.state = 'queued';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 102
  },
  "dedupe_key": "queued-save-fixture-idle-session",
  "global_id": "2026-12-20-branch-origin-main-r06#review-testing-practices-w1:F-003",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-301",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: status accuracy · UXG FND-13 · Nielsen #1] The Hub accepts an Allow once but keeps the configuration operation at confirmation-required with the same card until the machine's receipt. The new mock fixture shows this, and the case 'an answer accepted just before the deadline' asserts the card text is still visible after the answer. The panel now records the accepted answer (markAnswered) and keeps waiting up to ANSWER_GRACE_MS past the deadline, but the Confirmation component does not use that fact. (a) After the accepted answer, both Allow once and Deny stay enabled, because `allowed` ignores the confirm mutation's success. (b) Once the deadline passes, any re-render shows the card's 'Expired' error alert, while the level step still says 'Sent once the configuration change applies.' and the operation status reads 'Exact human confirmation is required'. In that window the operator sees three statuses that disagree: Expired (error), Queued (under the card, from the confirm response) and confirmation required. Pressing Deny after the accepted Allow once does not cancel anything. The Hub answers 409 payload-conflict, and ActionFeedback appends the generic 409 'Base versions changed' copy, which gives the wrong remedy.",
  "impact": "An operator who confirmed in time is told the card expired, while the change can still apply and the panel is still waiting for it. They may think they must save again, or that Deny cancels the change, when it cannot. The outcome is still correct, so this is minor: what the panel shows contradicts what it is doing.",
  "suggested_fix": "Let Confirmation show its own accepted answer. Once its mutation succeeds, disable both buttons and show receiptStatuses.recorded ('Answer recorded in Hub') in place of the buttons. Suppress the 'Expired' alert for an answered card, or reword it to 'Deadline passed; waiting for the session to apply your answer'. Add a case: Allow once is accepted, the fake clock passes expiresAt, and the case asserts no 'Expired' alert and disabled Allow once/Deny buttons. The other two Confirmation call sites (Commands, session-workspace) get the same behaviour for free.",
  "evidence": "Read at 8e80b9b8e, not rendered. settings.tsx:22-24. In Confirmation, `expired` and `allowed` are computed at render from Date.now and the card only. The buttons are disabled on `!allowed||action.isPending`, not on success. The 'Expired' Notice tone=error renders role=alert (components/ui.tsx:123). settings.tsx:213-224: cardAnswered extends the wait by ANSWER_GRACE_MS (30 s) past expiresAt. settings.tsx:313-314: onAnswered marks the chain only. shared.tsx:15: ActionFeedback appends t('stale') on any 409. tests/remote-settings-save-chain.case.tsx:114-118: the card text 'Change the session model' stays visible after the accepted answer, and WAITING stays visible 6 s later, past a 5 s deadline. No case asserts the card's buttons or its Expired alert in that window.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 24,
  "quote": "{expired&&<Notice tone=\"error\">{t('expired')}</Notice>}",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 24
  },
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:313 (config card in Settings: the grace window makes the contradiction visible)",
    "apps/hub-web/src/features/remote/settings.tsx:326 (level card in Settings: buttons stay enabled after an accepted answer)",
    "apps/hub-web/src/features/remote/settings.tsx:347 (Commands panel card)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:283 (workspace card)"
   ],
   "enumeration_method": "keryx ctx rg --all -n '<Confirmation' apps/hub-web/src: 4 render sites, all of the one component in settings.tsx:22-24."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-ui-ux-w1:UX-301",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe '(ux)' cases at head (log scratchpad/verify-r6e/ux-probe.log, 2 passed as observations): after this panel's Allow once was accepted (Hub answered true) and before the deadline, Allow once and Deny are both enabled. Past the 5 s deadline with a re-render, the card shows role=alert 'Expired' while 'Sent once the configuration change applies.' and 'Exact human confirmation is required' are still shown (chain still waiting in the grace period). A Deny after the accepted Allow once is sent (second confirm, decision deny) and shows 'The request could not be completed. (payload-conflict) Base versions changed. Your draft is preserved...'. The 'Queued' text under the card was not checked.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Confirmation disables its buttons only on !allowed or isPending and shows Expired by the clock (settings.tsx:22-24), so it contradicts the grace wait at :213-222. Confirmed by execution against the mock Hub (r6e). One detail differs on the real Hub: while the accepted confirm holds the slot, idleFence (index.ts:218) answers the later Deny 409 session-busy before configConfirm can answer payload-conflict (config.ts:35). The outcome holds, because ActionFeedback adds the 'Base versions changed' copy to any 409 (shared.tsx:15). Related to root E, but a separate defect. The Queued text was not checked."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-302",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: disabled without reason · UXG FND-13 · Slop T2: pre-disabled submit] UX-104 makes the selector active when `storedUnpublished && noCommand`, and it stays active whenever `pick !== null`. On a session with no reasoning command, the operator picks a level in the forced state and the hint reads 'Stored with the configuration change…'. If they then change the baseline or routing so the stored level is admitted again, the forced state lifts. Now carried is null, so carriedOnly is false and sendsLevel is true. `blocked` holds through `(sendsLevel && reasoningEntry === undefined)`, so Save is disabled. levelAlert is null, because pickUnavailable is false when the pick is offered. The selector still shows the picked level as selected and enabled. The only text is the hint 'This session takes no reasoning level change from the Hub.' It does not tell the operator to choose 'Keep current', and it is not beside Save.",
  "impact": "The operator sees an enabled level selector holding a level and a disabled 'Request configuration change' with no error saying why. To save the model change they must guess that the level has to go back to 'Keep current'. Nothing wrong is sent. The new active-selector rule makes this state reachable. Before it, the selector was disabled whenever the session had no reasoning command.",
  "suggested_fix": "When `sendsLevel && reasoningEntry === undefined`, show one error notice at the level field, in the same levelAlert slot: 'This session takes no reasoning command; choose Keep current to save.' (en and ru). Or drop the pick automatically when the forced state lifts on a session without the command. Add a case: no reasoning entry, forced switch, pick a level, switch back to the original baseline, then assert the notice and that choosing Keep current enables Save.",
  "evidence": "Read at 8e80b9b8e, not executed. settings.tsx:122 noCommand, :141-149 (storedUnpublished, carried, mustPick, carriedOnly, sendsLevel, selectable, blocked), :270-272 levelAlert (null unless mustPick or pickUnavailable), :289-291 (hint and `disabled={!selectable}`), :70-79 LevelHint precedence (fault, mustPick, carriedOnly, then !command gives reasoningNoCommand), :310 Save disabled on blocked. No case in remote-settings-save-chain.case.tsx or remote-settings-reasoning.case.tsx covers a pick on a session without the command once the forced state lifts.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 149,
  "quote": "const blocked = fault !== null || mustPick || pickUnavailable || (sendsLevel && reasoningEntry === undefined);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 149
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-ui-ux-w1:UX-302",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. After the forced state lifts, carriedOnly is false and sendsLevel is true, so blocked (settings.tsx:149) disables Save. levelAlert (:270-272) is null, and the hint says only that the session takes no level change. The selector stays enabled through pick !== null (:148); at 1a8ec58a9 it was disabled without a reasoning command, so the state is new. The owner's UX-104 decision covers the forced state, not its end. Not executed."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-303",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[Copy · UXG FND-13] The new configFaultCandidate notice interpolates the raw RoutingCandidate reason code into prose in both locales, for example '(not-connected)', '(consent-required)', '(unlisted)' or '(unavailable)'. candidateLabel falls back to the raw candidate id for an unlisted candidate. The remedy 'Choose available models to save' often means deselecting a candidate that is already in the session's routing set. The 'Allowed routing candidates' multi-select renders unavailable candidates as `disabled` options, so the operator cannot Ctrl/Cmd-click that selected option to remove it. They have to reselect the whole set with a plain click. UNVERIFIED: no render was run, so the behaviour of the disabled selected option was not checked in a browser.",
  "impact": "The cause is now named, which fixes UX-201. But the reason reads as a machine code (the Russian copy shows English codes), and the remedy points at a control whose blocking item cannot be toggled the usual way.",
  "suggested_fix": "Map the reason codes to short localized phrases ('not connected', 'blocked by local policy', 'over budget', 'needs consent', 'no longer listed'). The baseline option label could reuse the same map later. Name the field to change ('Remove it from Allowed routing candidates'). A render check would settle whether the disabled selected option can be removed.",
  "evidence": "remote.en.ts and remote.ru.ts, the configFaultCandidate key (slice-01 lines 857 and 866). settings.tsx:273-276 (candidateLabel, faultCopy pass `value.reason` through). src/remote-control/level-admission.ts:27-31 and :44 (the reason is the enum code, 'unlisted' or 'unavailable'). settings.tsx:305 (candidate options `disabled={!c.available}`). The existing baseline select at :284 also prints `option.reason` raw, which is pre-existing.",
  "confidence": "medium",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "configFaultCandidate:'The model {{candidate}} cannot be used now ({{reason}}). Choose available models to save.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-ui-ux-w1:UX-303",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-304",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[State: loading · Nielsen #1] A level sent after its change applied can meet a transient refusal (session-busy, stale-version). While the resend waits, which lasts up to LEVEL_RETRY_MS (2 s) or until the record moves, the level step's ActionFeedback gets `error: null` and no data, so it renders nothing. Under 'Reasoning level X' the operator sees no status, and Save is disabled (sending includes retryPending).",
  "impact": "For up to two seconds the level step is blank and Save is disabled without a reason. This is brief and recovers on its own.",
  "suggested_fix": "While retryPending, render a neutral status, for example a Notice 'Sending the level again…', in the place of the suppressed error.",
  "evidence": "settings.tsx:154-155 (retryPending feeds sending), :236-250 (the resend effect and timer), :324 (error suppressed while retryPending; no isPending or data during the wait). shared.tsx:15 (ActionFeedback renders only error, isPending or data).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 324,
  "quote": "{chain.phase === 'sent' && <ActionFeedback action={{ ...level, data: levelReceipt, error: retryPending ? null : level.error ?? levelObserved.error }} />}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 324
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-ui-ux-w1:UX-304",
  "source": "internal"
 }
]
```

## Token spend

token spend: unknown (27 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
