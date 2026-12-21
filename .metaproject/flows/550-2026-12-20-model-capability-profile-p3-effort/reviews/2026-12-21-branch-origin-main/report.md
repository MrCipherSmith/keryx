# Review round 7: flow 550, P3 effort

**Changes requested — 0 Blocker, 25 Major, 35 Minor, 13 Info, 0 questions.**

Round 7 (delta 8e80b9b8e..90d9873db) checks the round-6 fixes T24 (8a389fbc0, Hub panel) and T25 (90d9873db, host, bridge, Hub).

The round-6 roots E, F and G are closed at every site round 6 named. Roots F and G are not closed as a class: their siblings were left.

The 25 majors reduce to eight defects:
- **The panel cannot remove a suspended misfiled queue item.** Only a direct API call uses the round-6 fix of root F.
- **An older machine refuses that DELETE** and the Hub then keeps the session's slot. New in this round.
- **Refusals without an errorCode keep the slot:** queue edit, remove and reauthorize, and messages. Already on main.
- **A queued configuration change refused, denied or expired at admission** stays claimed at the queue head and blocks the queue.
- **A refusal lost in transit** is rejected on every retry once the session version moved. Already on main.
- **The panel treats a lost answer response as a refusal,** so the change can apply without the picked level.
- **Save stays enabled** while the panel's own operation holds the slot. One reviewer rates it major, eight rate it minor.
- **The `busy` copy** blames a running turn on an idle session. Two reviewers rate it major, eight rate it minor.

All eight are confirmed by execution.

## Scope and evidence
- **Delta:** 8e80b9b8e..90d9873db, 2 slices. Generated files are omitted.
- **Reviewers** (keryx review required): architecture, degradation, frontend, highload, layout, logic, performance, regression, security-code, testing-practices and ui-ux.
  - All ran on claude-opus-5-5: 19 dispatches.
  - The drivers for review-frontend were written by hand.
- **Raw replies normalised by the coordinator:** finding ids lost a doubled reviewer prefix, and where several findings carried the same round-6 id one kept it. No finding text was changed.
- **Tests at head:**
  - Changed and related bun tests (verify-tests-to-run-part1-1.txt to part3-1.txt): 386 pass, 0 fail, 1 todo.
  - Hub-web (verify-tests-hub-web-1.txt): 845 pass.
  - Hub-web lint fails with 3 unused names (review-frontend-w2:FE7-006). It is not part of CI.
- **AC9 evidence, all exit 0:** verify-ac9-check-static-1.txt, verify-ac9-native-coverage-1.txt, verify-ac9-hub-web-fresh-1.txt.
- **Mutation:** research-evidence/mutation-1 to mutation-5. 71 mutants, 56 killed, 15 survived.
  - Web: 36 mutants, 31 killed, 5 survived (M7-WEB-1, 8, 9, 18, 24).
  - Host: 26 mutants, 20 killed, 6 survived (M6-HOST-4, M7-HOST-16, 17, 18, 20, 21).
  - Hub: 9 mutants, 5 killed, 4 survived (M6-HUB-8, M7-HUB-4, 5, 6).
  - HOST-4, 17 and 18 may be equivalent. The others are test gaps, routed to T26 and T27.
- **Verified:** 21 finding ids confirmed by execution, none refuted (research-evidence/verifications.json).
  - raw/review-verifier-r7a.txt: the panel, against the shared mock Hub in jsdom; the real Hub and host were probed separately. No browser run.
  - raw/review-verifier-r7b.txt: the real Hub, bridge and host, with an older machine built from 792e97a96.
- Not verified: 9
  The nine majors without a verdict of their own each repeat a confirmed one:
  - panel Remove: review-degradation-w2:F-002, review-highload-w2:F-004, review-logic-w2:F-002, review-regression-w2:RR-501 (confirmed as review-testing-practices-w1:F-001);
  - refusals without a code: review-architecture-w2:F-001 (review-testing-practices-w1:F-002);
  - queued change at admission: review-degradation-w2:F-001 (review-logic-w2:F-001);
  - older machine: review-degradation-w2:F-003 (review-regression-w2:RR-502);
  - lost refusal: review-degradation-w2:F-004 (review-highload-w2:F-003);
  - busy copy: review-frontend-w2:FE7-001 (review-highload-w1:F-002).
- **Premise (Wave D):** 65 findings judged, all upheld, none held for the owner (raw/review-premise-r7.txt).
- **Blast radius:** 111 candidate files, 40 kept. The cap cut 23, which were not reviewed and need a coverage waiver. The pre-filters left out 441 by rule. Seven changed files are not in the code graph.

## Owner decisions for the fix round (2026-12-21)
- **Scope:** «Всё здесь». Every major and minor and the surviving mutants, including the two defects already on main.
- **Round 8:** «Последний, с правилом». It checks only the new fixes; defects that were on main before this branch become separate tasks.
- **Fix lanes:** T26 (Hub panel) and T27 (host, bridge, Hub).

## Review parity

- **Not verified:** Run F-003 trigger A with a host and bridge at 8e80b9b8e against the Hub at head, and trigger B with a full mixed queue. (review-logic-w2:fu2, narrowed, remains: the limit with a mix of queued and suspended items was not run; T27 makes the Hub count both)
- **Not verified:** Trace the run side of a denied queued workspace command and of a launchStart refusal; I read only the item and slot state. (review-logic-w2:fu3, narrowed, remains: the run side of a denied queued workspace command and of a launchStart refusal; sent to T27)
- **Not verified:** bridge.ts:1680 reports a crash-settled command as not-applied with recovery-required even when the host's recorded refusal is known. Check whether the Hub then keeps the pending slot; this is outside (review-logic-w2:fu4, narrowed, remains: whether a crash-settled command with a known refusal keeps the slot; sent to T27)

## Major (25)
- `review-architecture-w2:F-001` src/session/refusal.ts:38 — Root G is fixed for config changes, lowered commands, confirmations and Deny, but not for the other session commands the host refuses in the same guards. knownRefusal returns recovery-required for eve
- `review-degradation-w1:D7-001` apps/hub-web/src/features/remote/work.tsx:707 — The root F exit does not reach the Hub panel. The Hub and the host now allow DELETE of a suspended misfiled item, and the Hub refuses its reauthorization with 'A misfiled queue item cannot be reauthor
- `review-degradation-w2:F-001` src/session/refusal.ts:36 — A refused queued configuration admission now settles the Hub's pending slot but leaves the queue head claimed for good. Path: the Hub drains a queued ConfigChange and stores admissionCommandId on the 
- `review-degradation-w2:F-002` src/hub/remote-v2/session-operations.ts:26 — Residual of round-6 root F. The Hub and the host now accept DELETE of a suspended misfiled item, but the Hub panel cannot send it. In apps/hub-web/src/features/remote/work.tsx:707 `allowed` requires i
- `review-degradation-w2:F-003` src/hub/remote-v2/session-operations.ts:31 — With the Hub at head and a machine on main, the new DELETE wedges the session. The Hub now forwards remove-queue for a suspended misfiled item. A host before 90d9873db refuses it: `if (item.state !== 
- `review-degradation-w2:F-004` src/hub/remote-v2/events.ts:332 — A refusal whose receipt the Hub did not ingest before a disconnect never settles once the session version has moved. Trigger: a config save refused busy while a turn runs, and the socket drops before 
- `review-frontend-w1:FE7-001` apps/hub-web/src/features/remote/settings.tsx:140 — Every error except payload-conflict removes the answered mark, including errors that do not say whether the Hub recorded the answer: network-error (status 0, which also covers the client's own 15 s ti
- `review-frontend-w2:FE7-001` apps/hub-web/src/i18n/remote.en.ts:104 — The panel now reads the host's errorCode, but the text shown for `busy` was not widened. The host refuses a `reasoning` command as busy when a turn runs or when any queue item is queued or suspended (
- `review-highload-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:197 — Pattern Concurrency A, a second operation competing for the session's single Hub pending slot. `sending` holds Save only for a level invoke that reads `queued`. Three states of this panel's own work s
- `review-highload-w1:F-002` apps/hub-web/src/i18n/remote.en.ts:104 — Pattern Async / Queues, a blocked queue head reported as a transient condition. The panel now takes the cause from the outcome's errorCode, which is right. The host answers `busy` for a running turn a
- `review-highload-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:140 — Pattern Retry / Timeout, an uncertain outcome handled as a definite failure. The new mark is set before the POST leaves and removed on every error except payload-conflict. A lost connection, the clien
- `review-highload-w2:F-001` src/session/host.ts:1342 — Pattern Part E: a poison queue head with no dead-letter path. When the Hub delivers a queued configuration change, it marks the head as claimed (queue.ts:66, admissionCommandId). If the machine then r
- `review-highload-w2:F-002` src/session/refusal.ts:38 — Pattern Part 0: the session's single pending slot is still held after refusals that precede every effect. knownRefusal treats a receipt without errorCode as an unknown effect, and its doc says so. But
- `review-highload-w2:F-003` src/hub/remote-v2/events.ts:332 — Pattern Part F: a release signal that is valid once and then rejected on every retry. The Hub accepts a settled refusal only when the version the machine observed equals the Hub's current one. The mac
- `review-highload-w2:F-004` apps/hub-web/src/features/remote/work.tsx:707 — Counterpart mismatch: the producer now allows a removal its only panel surface blocks. The round lets the Hub and the host DELETE a suspended misfiled item, and makes the Hub refuse its reauthorizatio
- `review-highload-w2:F-005` src/hub/remote-v2/session-operations.ts:31 — Pattern Part G: a new Hub behaviour sent to consumers that do not have it. Misfiled items come from machine releases before the RR-201 fix. The Hub now accepts DELETE of a suspended one and sends remo
- `review-logic-w2:F-001` src/session/host.ts:1118 — A refusal or a Deny of a queued configuration change settles the Hub's pending slot but never releases the queue item. The Hub marks the head with admissionCommandId when it delivers the admission (qu
- `review-logic-w2:F-002` apps/hub-web/src/features/remote/work.tsx:707 — The panel cannot use the root F fix. The Hub and the host now accept DELETE of a suspended misfiled item, but the queue card enables Remove only when item.state is 'queued' (work.tsx:706-707). For a s
- `review-logic-w2:F-003` src/session/refusal.ts:38 — knownRefusal returns recovery-required for every receipt with no errorCode, on the ground that its effect is not known. For two shapes that is untrue. A rejected SessionOperationReceipt of edit-queue,
- `review-regression-w2:RR-501` apps/hub-web/src/features/remote/work.tsx:706 — The changed queueMutation in src/hub/remote-v2/session-operations.ts (:26, :31-32) makes removal the only way to clear a suspended misfiled item and refuses its reauthorize. QueueRow in hub-web, the o
- `review-regression-w2:RR-502` src/hub/remote-v2/session-operations.ts:31 — The Hub now forwards remove-queue for a suspended misfiled item to whatever machine hosts the session. Misfiled items exist only because a machine from before the RR-201 host fix queued them, so the m
- `review-security-code-w2:F-001` src/session/refusal.ts:38 — Root G is closed for ConfigReceipt and for lowered commands, but the class is not. knownRefusal returns recovery-required for every receipt without an errorCode. Two receipt kinds never have one: Sess
- `review-security-code-w2:F-002` src/session/host.ts:1342 — When the host refuses a queued configuration change at its admission, or the operator denies the card it raised there, the queue item stays `queued` on the host: admitQueued changes the item only on a
- `review-testing-practices-w1:F-001` apps/hub-web/src/features/remote/work.tsx:706 — Root F is fixed on the Hub and the host, but not in the Hub web panel, which is where the operator acts. The queue editor in work.tsx enables Remove only for a `queued` item (`allowed` at :706-707, us
- `review-testing-practices-w1:F-002` src/session/refusal.ts:38 — Root G is closed for ConfigReceipts and CommandOutcomes only. A refused queue mutation (remove-queue, edit-queue, reauthorize-queue) returns a SessionOperationReceipt, which carries `reason` but no `e

## Minor (35)
- `review-architecture-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:69 — Counterpart mismatch left over from round-6 F-001. The cause is now read from the producer's errorCode, which is right. The words for that code still describe only half of what the producer means by i
- `review-architecture-w1:F-002` apps/hub-web/src/features/remote/reasoning-in-force.ts:12 — The drift test closes the copied-value half of round-6 F-002. The new comment that justifies the copy is wrong about the Hub. It says that for a delivered command the machine never answers, the Hub ap
- `review-architecture-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:186 — The sibling named in review-frontend-w1:F-601 is still there. The fix gave the panel one record of answered cards and one liveness rule, but the rule that decides whether the level operation still hol
- `review-architecture-w1:F-004` apps/hub-web/src/features/remote/settings.tsx:357 — One fact, this panel's answer to a card, is recorded in two places on two different events. The round-6 fix moved 'an answer was sent' to onSent, because the per-call onSuccess runs only after the mut
- `review-architecture-w2:C-F-001` apps/hub-web/src/i18n/remote.en.ts:104 — Residual of the round-6 finding. The cause now comes from the outcome's errorCode, which was the main defect. The last part of the suggested fix was not done: the busy copy still says only that a sess
- `review-architecture-w2:C-F-002` apps/hub-web/src/features/remote/reasoning-in-force.ts:12 — Residual of the round-6 finding. The drift is now caught by remote-read-deadline.case.ts, but the rewritten comment on READ_ANSWER_MS states a Hub rule that does not hold. It says the Hub applies no d
- `review-architecture-w2:F-002` src/session/commands/session-settings.ts:33 — One rule written in several places (round obligation 7). The new CONFIG_LOWERED_COMMANDS lists the five commands the host lowers to a config transaction. The same five names are an inline literal in h
- `review-degradation-w1:D7-002` apps/hub-web/src/features/remote/settings.tsx:72 — Reading the cause from errorCode is right, but it now shows the running-turn copy on an idle session. The host answers busy also when a queued or suspended item is pending, as the comment at settings.
- `review-degradation-w1:D7-005` src/hub/remote-v2/session-operations.ts:31 — The Hub now sends this DELETE to any machine, including one that predates 90d9873db. Such a host refuses remove-queue for a suspended item as forbidden, and its bridge reports that as recovery-require
- `review-degradation-w2:F-005` src/session/commands/session-settings.ts:33 — The new set is a second copy of the list the host already keeps as a literal at host.ts:176, where it validates restored command names. The two answer the same question, which commands are lowered to 
- `review-frontend-w1:FE7-002` apps/hub-web/src/i18n/remote.en.ts:104 — The busy copy names only a running turn, but the host also reports busy on an idle session that has a queued or suspended item. The same applies to levelFailedAfterConfig and to both keys in remote.ru
- `review-frontend-w1:FE7-003` apps/hub-web/src/features/remote/settings.tsx:186 — Save is held while a level command is queued, but not while its card has been answered and the machine has not reported. The Hub's pending slot is taken in both states.
- `review-frontend-w1:FE7-004` apps/hub-web/src/features/remote/settings.tsx:357 — The operator's own Deny is recorded in the per-call onSuccess, which runs only after the awaited invalidation. If the rejected outcome is read during that invalidation, the card unmounts first and Tan
- `review-frontend-w1:FE7-005` apps/hub-web/src/features/remote/reasoning-in-force.ts:11 — The comment says the Hub applies no deadline to a delivered command the machine never answers. It does: past expiresAt such a command becomes unknown and its operation fails with 409 recovery-required
- `review-frontend-w1:FE7-006` apps/hub-web/tests/remote-settings-save-chain.case.tsx:706 — The title says an answered card on an older config version is not followed. cardLive says the opposite, and the test never answers the card. No case I read moves the record's config version between an
- `review-frontend-w2:FE7-002` apps/hub-web/src/features/remote/settings.tsx:186 — Unfixed sibling of round-6 review-frontend-w1:F-601, listed there in class_scope. After Allow once on a level card, the confirm-command holds the session's pending slot on the Hub, while the level ope
- `review-frontend-w2:FE7-003` apps/hub-web/tests/remote-settings-hub.tsx:216 — fakeClock holds every timer that has a delay, including Testing Library's own waitFor timeout. waitFor calls the global setTimeout(handleTimeout, timeout) with its 1000 ms default, so under fakeClock 
- `review-frontend-w2:FE7-004` apps/hub-web/tests/remote-settings-save-chain.case.tsx:706 — The title claims more than the case does, and it contradicts the code. The case never answers the card. For an answered card, cardLive does the opposite of the title: `answered || card.expectedConfigV
- `review-frontend-w2:FE7-005` apps/hub-web/tests/remote-settings-save-chain.case.tsx:677 — This assertion cannot fail for the reason it is there. `within` counts all reads of the level operation since the case began. The follow already read it once when the card appeared, and again after th
- `review-frontend-w2:FE7-006` apps/hub-web/tests/remote-settings-hub.tsx:6 — Two unused imports were left by this fix. notifyManager is never used in remote-settings-hub.tsx, and it is a second import from a module already imported on line 4. `vi` on line 7 of remote-settings-
- `review-highload-w1:F-004` apps/hub-web/tests/remote-settings-hub.tsx:89 — Counterpart mismatch in the mock Hub this suite relies on. It answers a second answer to a card 409 payload-conflict from the moment the first is accepted. The real Hub runs idleFence before both conf
- `review-layout-w1:LY-701` apps/hub-web/src/features/remote/settings.tsx:69 — Outside the layout lens (owner: review-frontend or review-ui-ux). Residual of review-frontend-w3:FE6-001. The panel now takes the cause from the outcome's errorCode, which is right, but the copy for b
- `review-layout-w1:LY-703` apps/hub-web/src/features/remote/reasoning-in-force.ts:11 — Outside the layout lens (owner: review-architecture). The rewritten comment on READ_ANSWER_MS says that for a delivered command the machine never answers, the Hub applies no deadline. The Hub code doe
- `review-logic-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:186 — The sibling that round-6 review-frontend-w1:F-601 named is still live. After an accepted Allow once on a level card, the Hub leaves the `reasoning` operation at confirmation-required until the machine
- `review-logic-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:297 — pickHasNoCommand does not exclude a configuration fault. With a fault, storedUnpublished is false by definition (:174), so carriedOnly is false and sendsLevel is true. A forced pick on a session witho
- `review-logic-w1:F-004` apps/hub-web/src/features/remote/reasoning-in-force.ts:12 — The new comment states a false fact about the Hub. expirePendingCommands expires a command that was delivered and never answered, as long as it is still `pending`. The bridge sends no `received` sessi
- `review-logic-w2:F-004` src/session/refusal.ts:28 — The doc comment justifies settling an owned control's `forbidden` because it is 'authorized before its effect'. Authorization does precede the effect, but a refusal can still follow one: executeSessio
- `review-security-code-w1:SEC7-001` apps/hub-web/src/features/remote/settings.tsx:69 — Not a security defect; owner lens is review-ui-ux or review-frontend. The cause now comes from the host's errorCode, which closes the main half of the round-6 finding. The copy half is still open. The
- `review-security-code-w2:F-003` src/session/commands/session-settings.ts:33 — This round added CONFIG_LOWERED_COMMANDS as the set of commands the host lowers to a configuration change, and knownRefusal reads it. The host's restore check still spells out the same five names in i
- `review-testing-practices-w1:F-003` apps/hub-web/tests/remote-settings-save-chain.case.tsx:706 — The title says 'answered or not', but the case never answers the card. The code does the opposite for an answered one: cardLive follows it whatever the config version is (`answered || card.expectedCon
- `review-testing-practices-w1:F-004` src/hub/remote-v2/events.ts:145 — Round-6 mutant M6-HUB-8 survived, and the coordinator's note on the round-7 fixes says it still does (the flow's journal.md:264). When a reauthorized item is projected, the Hub puts the reauthorizatio
- `review-testing-practices-w1:F-005` apps/hub-web/tests/remote-settings-hub.tsx:6 — The shared mock Hub imports `notifyManager` and never uses it. It is also a second import from '@tanstack/react-query', two lines below the first. It looks like a leftover from an earlier version of t
- `review-ui-ux-w1:UX-401` apps/hub-web/src/i18n/remote.en.ts:104 — [Copy: error does not name the cause · UXG FND-13 · Nielsen #9] The level refusal now follows the host's errorCode, but the text for `busy` still names only a running turn. The host answers `busy` in 
- `review-ui-ux-w1:UX-402` apps/hub-web/src/features/remote/settings.tsx:186 — [State: action offered while it cannot succeed · Nielsen #5] The fix follows an answered level card past its deadline, but the sibling site named in F-601 is unchanged. After an accepted Allow once th
- `review-ui-ux-w1:UX-403` apps/hub-web/src/features/remote/settings.tsx:357 — [State: status accuracy · Nielsen #1] onSent now records an answer before the request leaves, but the decision itself is still recorded only in onAnswered. That callback is a per-call onSuccess, which

## Info (13)
- `review-architecture-w2:F-003` src/session/host.ts:1342 — A queued config change that the host refuses at admission now frees the Hub's slot, but nothing settles its queue item. The host changes the item only on applied or admitted, and the Hub row keeps adm
- `review-degradation-w2:F-006` src/session/refusal.ts:38 — Pre-effect refusals that carry no errorCode still hold the slot: the guard refusals of admitQueued (host.ts:1310-1319), the stale-version and forbidden refusals of edit-queue, remove-queue and reautho
- `review-frontend-w2:FE7-007` apps/hub-web/src/features/remote/settings.tsx:115 — The rule that a card answered elsewhere counts as answered holds only for the configuration card. For an already consumed command card, the Hub answers 409 stale-reference, not payload-conflict. A lev
- `review-logic-w1:F-005` apps/hub-web/src/features/remote/settings.tsx:140 — Every error except payload-conflict clears `answered`, including network-error and 5xx, where the Hub may have accepted the answer and only the response was lost. A second press of the same button rec
- `review-logic-w1:F-006` apps/hub-web/src/features/remote/settings.tsx:357 — `denied` is recorded in onAnswered, a per-call mutation callback that runs only after the hook's awaited invalidation and is dropped if Confirmation unmounts first. If the refetch already returns the 
- `review-performance-w2:F-001` src/session/host.ts:1148 — This round drops a queue item's stored request when the item is removed. The other terminal transitions still keep it: a direct apply (host.ts:749-750), an admission (host.ts:1342) and the source item
- `review-performance-w2:F-002` src/hub/remote-v2/queue.ts:18 — Question, outside the performance lens (logic or highload): what frees the queue when the host refuses a well-formed queued config item at admission without suspending it, for example after a candidat
- `review-security-code-w1:SEC7-003` apps/hub-web/src/features/remote/settings.tsx:140 — Not a security defect; owner lens is review-logic. answerRefused treats every error except payload-conflict as proof that the card was not answered. The API client reports a lost or timed-out response
- `review-testing-practices-w1:F-006` apps/hub-web/tests/remote-settings-hub.tsx:216 — fakeClock holds every setTimeout that has a delay, and that includes Testing Library's own overall timeout in waitFor and findBy. In a case on this clock, a condition that never becomes true does not 
- `review-ui-ux-w1:UX-404` apps/hub-web/src/features/remote/settings.tsx:352 — [State: status accuracy] Residual of UX-301. After an accepted answer the card correctly says the answer was sent and is awaited, but the operation line outside it still says that exact human confirma
- `review-ui-ux-w1:UX-405` apps/hub-web/src/features/remote/settings.tsx:140 — [Copy] A payload-conflict refusal keeps the card in `answered` on purpose, because the card was answered here or elsewhere. The card then says 'Your answer was sent' directly above an error that this 
- `review-ui-ux-w1:UX-406` apps/hub-web/src/features/remote/settings.tsx:29 — [State: no next step] An answered level card that gets no outcome within the grace falls back to 'Expired' with the confirmation-required status. Nothing says that the answer was given and that the re
- `review-ui-ux-w1:UX-407` apps/hub-web/src/features/remote/settings.tsx:334 — [Copy · UXG FND-13] The reasons are now readable in both locales, which closes the first half of UX-303. The remedy half stands: an unavailable candidate already in the routing set is a disabled optio

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Counterpart mismatch left over from round-6 F-001. The cause is now read from the producer's errorCode, which is right. The words for that code still describe only half of what the producer means by it. The type comment this round added says `busy` is 'a run or a queue head is in the way' (settings.tsx:39). The host refuses with busy when a turn is active or when any queued or suspended item is pending (host.ts:719). Both copies mapped to busy say only 'A session running a turn refuses it; request it again once the session is idle.' The round-6 suggested fix asked for wording that covers both. The new test pins the mismatch: the case 'busy on an idle session (a queue head is in the way)' expects the running-turn sentence (remote-settings-reasoning.case.tsx:268).",
  "impact": "Trigger: an idle session with a suspended or misfiled queue item, and the operator picks a level that needs no cost card. The host answers rejected/busy. The panel says a running turn refused the level and to retry when the session is idle, but it is already idle, so a retry is refused again until the queue item is cleared. Copy only: no wrong request and nothing persisted is wrong, so it keeps the minor rating the round-6 finding had.",
  "suggested_fix": "Reword levelRefused and levelFailedAfterConfig in en and ru to cover both causes, for example 'The session was busy (a running turn or work waiting in its queue) and did not take the level. Check the queue, then request it again.' Update BUSY_REFUSAL in both test files. The hint reasoningPicked names only a running turn too; align it in the same edit.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:39 (LevelCause comment), :68-69 (LEVEL_FAILURE_COPY), :71-72 (levelCauseOf). host.ts:719-721 (busy on `active !== undefined || pendingQueueCount() > 0`), :38-39 and refusal.ts:14-15 (errorCode busy). remote.en.ts and remote.ru.ts levelRefused and levelFailedAfterConfig, unchanged in slice-01. remote-settings-reasoning.case.tsx:266-269 (the idle case expects the running-turn sentence); remote-settings-save-chain.case.tsx:27.\n\nAlso reported by review-logic (review-logic-w1:F-002, minor): Read at 90d9873db, not executed. src/session/host.ts:719-721 (busy on active or pendingQueueCount() > 0) and :92 (the count includes suspended items); refusal.ts:14 maps busy to busy. apps/hub-web/src/i18n/remote.en.ts:104 levelRefused and levelFailedAfterConfig, with the same wording in remote.ru.ts:104. tests/remote-settings-reasoning.case.tsx:266-268 pins it.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "busy: ['levelRefused', 'levelFailedAfterConfig'], changed: ['levelRefusedChanged', 'levelFailedAfterConfigChanged'], unknown: ['levelRefusedUnknown', 'levelFailedAfterConfigUnknown'] };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 69
  },
  "dedupe_key": "panel-busy-copy-names-only-running-turn",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (busy mapped to the two running-turn copies)",
    "apps/hub-web/src/i18n/remote.en.ts levelRefused, levelFailedAfterConfig, reasoningPicked",
    "apps/hub-web/src/i18n/remote.ru.ts levelRefused, levelFailedAfterConfig, reasoningPicked",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:266-268 (pins the sentence on an idle session)",
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:27 (the same constant)"
   ],
   "enumeration_method": "LEVEL_FAILURE_COPY read whole; the en and ru i18n lines read in slice-01; `keryx ctx rg --all -n \"BUSY_REFUSAL|did not take the level\" apps/hub-web/tests apps/hub-web/src/i18n`: 13 matches in 3 files."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal",
  "reported_by": [
   "review-architecture",
   "review-logic"
  ],
  "merged_from": [
   "review-logic-w1:F-002"
  ]
 },
 {
  "id": "review-architecture-w1:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "The drift test closes the copied-value half of round-6 F-002. The new comment that justifies the copy is wrong about the Hub. It says that for a delivered command the machine never answers, the Hub applies no deadline. The Hub does apply it. Delivery sets deliveredAt and leaves the command's status `pending`; only a receipt or an event moves it. expirePendingCommands skips only non-pending commands, so at expiresAt it sets such a command to `unknown` and fails its operation with 409 recovery-required. It keeps row.pending. The operation GET then answers that failure, and `observed.error` ends the read without the timer. The round-6 premise judge recorded this correction, and the fix wrote the opposite into the code. SaveChain's comment carries the same false claim for a configuration change: 'A delivered change the machine never answers keeps the wait: nothing on the Hub moves it' (settings.tsx:59, unchanged in this delta).",
  "impact": "No wrong behaviour: the timer and the Hub's expiry fire at about the same moment, and a late answer is still read. The cost is on the next editor. The comment presents the timer as the only thing that frees the panel in this case, so nobody will see that it repeats a Hub rule and could be dropped. The settings.tsx sentence hides that a delivered, unanswered change ends the chain as follow-failed after 60 s.",
  "suggested_fix": "Correct both comments: past the deadline the Hub fails a queued command either way (command-expired when undelivered, recovery-required when delivered and unanswered, where it also keeps the session's slot), and the operation read ends the read or the wait. State what the timer still adds, for example a panel whose event socket is down, or remove the timer and rely on observed.error.",
  "evidence": "Read at 90d9873db, not executed. delivery.ts:9-18 (only a non-pending, non-control command is skipped; `uncertain=command.deliveredAt!==undefined` gives status unknown and deliveryFailure recovery-required) and :22 (row.pending kept). index.ts:95-114 (dispatch sets deliveredAt and leaves status pending, runs the expiry and sends invalidations). read-model.ts:55 (the GET serves deliveryFailure). bridge.ts:846-848 (one session-command-receipt, sent after the host answered). reasoning-in-force.ts:66-69 (observed.error ends reading). Prior judge text: premise.reasoning of review-architecture-w1:F-002 in the payload.\n\nAlso reported by review-degradation (review-degradation-w1:D7-004, minor): Reading only. delivery.ts:9-22; index.ts:97 (expiry runs) and :106-107 (delivery sets deliveredAt and does not change the status there); read-model.ts:55 (the GET serves deliveryFailure); bridge.ts:846-848 (the receipt is sent after the host answered). A search for 'received' in the bridge found no such receipt for a session command. The drift case remote-read-deadline.case.ts pins the value only, not this claim.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 12,
  "quote": "the Hub applies no deadline, and this timer frees the panel while the Hub may still hold the session's slot. The value",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 12
  },
  "dedupe_key": "panel-comment-misstates-hub-expiry-of-delivered-command",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:11-12 (new this round)",
    "apps/hub-web/src/features/remote/settings.tsx:59 (same claim for a configuration change; unchanged line)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:55-57 (says only that the read is unanswered past the deadline; correct)",
    "apps/hub-web/src/features/remote/settings.tsx:59 (same claim, b5cf951b7)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n \"never answers\"` over apps/hub-web/src/features/remote, each hit read against delivery.ts."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-architecture-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The comment says nothing on the Hub changes a delivered, unanswered command at its deadline. delivery.ts:9-22 does: it marks the command unknown and fails its operation with recovery-required, and only the slot stays held. The project's rule rates a stale or contradicting comment minor (solid-principles.mdc, Review severities). settings.tsx:59 repeats the claim, so correct both."
  },
  "source": "internal",
  "reported_by": [
   "review-architecture",
   "review-degradation"
  ],
  "merged_from": [
   "review-degradation-w1:D7-004"
  ]
 },
 {
  "id": "review-architecture-w1:F-003",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "The sibling named in review-frontend-w1:F-601 is still there. The fix gave the panel one record of answered cards and one liveness rule, but the rule that decides whether the level operation still holds the session's slot does not use them. After an accepted Allow once on a level card, the original operation still reads confirmation-required while the Hub holds the slot for the confirm-command. levelHolds counts only `queued`, so Save is enabled. The configuration side does not have this gap while a level waits, because a waiting chain holds Save.",
  "impact": "Trigger: the operator allows a level card and presses Save again before the machine reports, which takes longer with a slow or offline machine. Outcome: the second `reasoning` invoke is refused 409 session-busy. level.mutate has replaced level.data, so the first operation is no longer followed. The panel says 'The session did not take the level.' although the allowed level can still apply, and the pick is not cleared. Nothing persisted is wrong, and the round-6 finding was rated minor.",
  "suggested_fix": "Let levelHolds use the same rule: also hold while levelReceipt.status is confirmation-required, its card is in `answered` and cardLive is true for it. Assert Save is disabled in the case 'site a: the answered card says it waits for the session, offers no second answer...', and enabled again once the outcome arrives or the grace ends. The end of the grace needs a re-render, which the configuration card gets from its timer.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:186 (levelHolds), :197-198 (sending, saving), :137-143 (answered and levelSettled), :202 (level.mutate replaces the followed operation), :339 (Save gate). session-operations.ts:53-61 (confirm calls sessionCommand, which takes the slot, and leaves the original operation unchanged), guards.ts:31 and index.ts:218 (idleFence gives 409 session-busy). remote-settings-save-chain.case.tsx:650-661 checks the card's buttons but not Save. The round-6 verifier observed Save enabled right after the accepted answer (verification of F-601); the expression is unchanged.\n\nAlso reported by review-degradation (review-degradation-w1:D7-003, minor): Consumer trace by reading, not executed. settings.tsx:137-143, :186, :197-198, :202, :339; index.ts:218 and guards.ts:31 (idleFence answers session-busy). The round-6 verifier observed Save enabled in this state, and the expression has not changed since b5cf951b7.\n\nAlso reported by review-layout (review-layout-w1:LY-702, minor): Read at 90d9873db, not executed this round. settings.tsx:186 (queued only), :196-198 (sending and saving; retryPending needs afterConfig), :211-215 (level-only save sends again), :339 (Save gate), :288 (level.isError gives levelFailed). src/hub/remote-v2/session-operations.ts:53-61: the confirm command goes through sessionCommand, which sets row.pending (commands.ts:16), and the original operation is not moved. index.ts:218 and guards.ts:31: idleFence answers 409 session-busy. The round-6 verifier observed Save enabled right after the accepted answer (evidence on F-601); line 186 is unchanged by the fix commit. No case in remote-settings-save-chain.case.tsx asserts Save between the accepted answer and the outcome: the 'site a' case checks Save only after the level applied (:647).\n\nAlso reported by review-security-code (review-security-code-w1:SEC7-002, minor): Read at 90d9873db, not executed this round. settings.tsx:186 is unchanged since b5cf951b7 (git log -L186,186). :197 and :339 (Save is gated by levelHolds through sending). :202 (sendLevel calls level.mutate, which replaces the followed operation). Hub: session-operations.ts:53-61 (confirm reserves a session command and leaves the original operation alone), commands.ts sessionCommand (sets row.pending), guards.ts:31 and index.ts:218 (409 session-busy). The round-6 verifier observed Save enabled right after the accepted answer (evidence on F-601).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 186,
  "quote": "const levelHolds = chain?.phase === 'sent' && levelReceipt?.status === 'queued' && !levelObserved.error;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 186
  },
  "dedupe_key": "hub-panel-save-enabled-while-answered-level-card-holds-slot",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:186 (levelHolds ignores an answered card)",
    "apps/hub-web/src/features/remote/settings.tsx:197 (configuration side: a waiting chain holds Save; correct when a level waits)",
    "apps/hub-web/src/features/remote/settings.tsx:143 and :249 (the two deciders that do use the answered state)",
    "apps/hub-web/src/features/remote/settings.tsx:186 (level card)",
    "apps/hub-web/src/features/remote/settings.tsx:197 (a configuration-only save with an answered card has no waiting chain, so nothing holds Save either)",
    "apps/hub-web/src/features/remote/settings.tsx:186 (levelHolds, the open site)",
    "apps/hub-web/src/features/remote/settings.tsx:197 (sending; a chained configuration card is covered by phase waiting, a configuration-only save is not)"
   ],
   "enumeration_method": "Every use of `answered`, cardLive, cardEndsAt and levelHolds in settings.tsx (`keryx ctx rg`, and the file read whole)."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w1:F-601",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelHolds covers only queued (settings.tsx:186) and sending has no term for a configuration-only save (:197), so Save can send a change the Hub answers session-busy. The sibling model picker holds on queued (session-workspace.tsx:167-172), so the fix makes the two agree. The configuration-only part was left open in round 7 for Apply at idle; that was the coordinator's reason, not an owner's decision, and it does not cover the time before the machine answers. r7a showed the version moves once the host queues the change, so a hold tied to the unchanged version ends by itself. Confirmed by execution (r7a). Reported as major once and minor eight times; flagged, not re-graded."
  },
  "source": "internal",
  "reported_by": [
   "review-architecture",
   "review-degradation",
   "review-layout",
   "review-security-code"
  ],
  "merged_from": [
   "review-degradation-w1:D7-003",
   "review-layout-w1:LY-702",
   "review-security-code-w1:SEC7-002"
  ]
 },
 {
  "id": "review-architecture-w1:F-004",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One fact, this panel's answer to a card, is recorded in two places on two different events. The round-6 fix moved 'an answer was sent' to onSent, because the per-call onSuccess runs only after the mutation hook's awaited invalidation refetch. The decision itself did not move: SaveChain.denied is still set from onAnswered, that same late callback. If the refetch it waits for already returns the machine's rejected outcome, that outcome has no confirmation, so the level Confirmation unmounts. TanStack then skips the per-call onSuccess of an observer with no listeners, and `denied` is never set.",
  "impact": "Trigger: the operator denies a level card and the machine reports the refusal while the confirm mutation's own refetch is still running. Outcome: the panel says 'The session did not take the level.' instead of 'Not changed: you denied the level change.' It is copy only, because the host codes a Deny `forbidden` and levelCauseOf then gives no cause. For the next editor, the state of an answered card is split between `answered` and `chain.denied`, with different timing.",
  "suggested_fix": "Record the decision with the answer: pass it to onSent, keep `answered` as a map from confirmationId to decision, and derive denied from the entry for the level card. Clear it in answerRefused, as now. The level's confirmationId must be remembered once the outcome drops the card, for example on the chain at onSent. SaveChain.denied and the onAnswered prop can then go. Add a case where the refetch triggered by the Deny already returns the rejected outcome, and assert the denied copy.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:31 (onSent before mutate, onAnswered in the per-call onSuccess), :138 (answerSent), :354-357 (Confirmation rendered only while levelReceipt.confirmation exists; denied set in onAnswered), :291 (levelCause). remote-hooks.ts:44-45 (hook onSuccess returns the invalidation, so it is awaited). query-core mutationObserver.ts:139-143 and :257-258 (no per-call callbacks without listeners). host.ts:1107-1121 (Deny emits the original's rejected outcome at once, errorCode forbidden, confirmation null). The existing Deny case (remote-settings-save-chain.case.tsx:442-456) waits for idle() before the outcome is delivered, so it does not cover this order. How often a real machine answers inside that window was not measured.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 357,
  "quote": "onAnswered={decision => { if (decision === 'deny') { const id = chain.id;",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 357
  },
  "dedupe_key": "hub-panel-deny-recorded-after-refetch",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:357 (deny recorded through onAnswered; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:343 and :355 (answer recorded through onSent; correct)",
    "apps/hub-web/src/features/remote/settings.tsx:377 and apps/hub-web/src/features/remote/session-workspace.tsx:283 (pass no answer callbacks; not members)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n \"<Confirmation\"` over apps/hub-web/src: four render sites, each read for onSent and onAnswered (session-workspace.tsx from its match line)."
  },
  "global_id": "2026-12-21-branch-origin-main#review-architecture-w1:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The denial is recorded only after the request and its refetch settle (settings.tsx:357), while the answered mark is already set before the request leaves. In between, the operator's own Deny reads as a refusal by the session. No signal shows the difference is deliberate. Recording it before the request, and clearing it if the answer is refused, follows the answered mark. Confirmed by execution (r7a)."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-001",
  "reviewer": "review-architecture",
  "severity": "major",
  "problem": "Root G is fixed for config changes, lowered commands, confirmations and Deny, but not for the other session commands the host refuses in the same guards. knownRefusal returns recovery-required for every receipt without an errorCode. Two receipt shapes never have one: SessionOperationReceipt (edit-queue, remove-queue, reauthorize-queue), although it carries the refusal in `reason`, and TurnReceipt (submit-message). host.apply refuses these before any effect: authorized() at host.ts:1034 (it requires expectedSessionVersion === record.version), selecting at :1035, the closed and sealed guards at :1058-1059, submit-message at :1062, and the queue guards at :1137, :1140, :1146, :1153. The module's comment says that a receipt without a code keeps the fence because its effect is not known. For these refusals it is known: nothing was applied.",
  "impact": "Trigger: an operator removes or edits a queued item, or sends a follow-up message, while a turn is finishing. The host's session version moves when the turn ends. If the Hub authorizes the command before it ingests that session-state event, or the turn ends between the grant and host.apply, authorized() is false and the host rejects. The bridge then sends not-applied with recovery-required (bridge.ts:846). The Hub does not treat that as a known non-application (events.ts:264-266, :328), so row.pending stays. expirePendingCommands skips it, because the command's status is now not-applied (delivery.ts:9-13), and applicationObserved is false for it. Every later mutation of the session, a controller claim included, gets 409 session-busy (index.ts:218). For a message, the operation also reports that the machine has not confirmed whether it started. This is the outcome root G was filed for, reached through a sibling. The window is about one event latency; I did not reproduce it.",
  "suggested_fix": "Decide by the guard, not by whether the receipt type has an errorCode. In knownRefusal, for command.kind edit-queue, remove-queue and reauthorize-queue, map a rejected SessionOperationReceipt's `reason` (busy to session-busy, stale-version to stale-version, forbidden to scope-denied). For submit-message, give a rejected TurnReceipt a settling code: every rejection on that path precedes the enqueue. Keep recovery-required for close, resume and lifecycle refusals. Add a real Hub, bridge and host case in bridge.refusal.network.test.ts: a remove-queue and a submit-message pinned to a version that the host moves after the grant, then pendingClear.",
  "evidence": "Read at 90d9873db, not executed. refusal.ts:29-30 (comment) and :38; host.ts:329-342 (opReceipt shapes), :346-352 (authorized), :1034-1035, :1058-1072, :1133-1153, :1408-1419 (a refused queue mutation is published as an operation-receipt event, so the Hub learns it was rejected while the slot stays held). bridge.ts:801 (Hub authorization), :829 (apply), :846 (receipt). index.ts:366 (the Hub checks its own projected version at the grant, which bounds the window but does not close it). events.ts:264-266, :328-336, :342-345; delivery.ts:6-25; application-proof.ts:5-14. settleCrashedCommand is no exit: it refuses a row whose phase is already rejected (bridge.ts:1628). `keryx ctx rg` for TurnReceipt, SessionOperationReceipt, submit-message and remove-queue in refusal.test.ts and bridge.refusal.network.test.ts gave 0 matches, so no case there names these shapes. The behaviour predates this round; the new module states it as a rule.",
  "confidence": "medium",
  "file": "src/session/refusal.ts",
  "line": 38,
  "quote": "if (!(\"errorCode\" in receipt) || receipt.errorCode === null) return \"recovery-required\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 38
  },
  "dedupe_key": "known-refusal-misses-queue-and-message-guard-refusals",
  "class_scope": {
   "sites": [
    "src/session/refusal.ts:38 (a receipt without errorCode is never known)",
    "src/session/host.ts:1034 and :1035 (authority or version moved, selection in progress: edit-queue, remove-queue, reauthorize-queue, submit-message)",
    "src/session/host.ts:1058 and :1059 (closed or sealed session, the same kinds)",
    "src/session/host.ts:1062 and :1065 (submit-message stale, busy or over the queue limit)",
    "src/session/host.ts:1137, :1140, :1146, :1153, :1172 (queue mutation guards)",
    "src/session/host.ts:1310-1319 (admitQueued's own rejected() receipt for a queued config change: no effect precedes it)",
    "src/session/commands/handlers.ts:67-75 (generic commands: stale-catalogue, invalid-arguments, unknown-command are decided before the handler and also stay recovery-required)",
    "checked, not members: host.ts:1054 and :1237 (resume and lifecycle refusals after an attempted effect)"
   ],
   "enumeration_method": "`keryx ctx rg --all` for `remember(operation, opReceipt(operation, \"rejected\"` in src/session/host.ts gave 28 matches. For the kinds that reach bridge.ts:846 I matched each to the receipt shape opReceipt builds (host.ts:329-342) and to the branches of knownRefusal. admitQueued's rejected() and the handlers.ts guards were read separately."
  },
  "global_id": "2026-12-21-branch-origin-main#review-architecture-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. knownRefusal returns recovery-required for a receipt that carries no errorCode (refusal.ts:38), yet the host refuses submit-message and queue mutations before any effect (host.ts:1034-1068, 1133-1172). The base rule at 792e97a96 kept every other refusal fenced because its effect is unknown, and that reason does not cover these. The comment in refusal.ts is the branch's own and is no prior intent. Fix limit: the two recovery-required statuses (host.ts:1158, :1169) and the close and resume refusals must keep the fence."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One rule written in several places (round obligation 7). The new CONFIG_LOWERED_COMMANDS lists the five commands the host lowers to a config transaction. The same five names are an inline literal in host.ts:176, which validates saved state. The decision to lower is made a third way, by the name test and sessionConfigProposal's branches (host.ts:1249-1250, session-settings.ts:34-45). Nothing ties the three together, and refusal.test.ts repeats the names by hand as well.",
  "impact": "No wrong outcome today: the copies agree. The next lowered command needs all of them edited. If the set is missed, that command's forbidden and policy-changed refusals go back to recovery-required and hold the Hub slot (root G again). If host.ts:176 is missed, a session that saved the command refuses to load with invalid-local-config-command.",
  "suggested_fix": "Use CONFIG_LOWERED_COMMANDS.has(value[1]) at host.ts:176, and gate the lowering branch at host.ts:1249-1250 on the same set, so a command cannot be lowered without being in it. Iterate the exported set in refusal.test.ts.",
  "evidence": "Read at 90d9873db. session-settings.ts:33 (the set, added by 90d9873db) and :34-45; host.ts:176 (literal) and :1249-1250 (predicate); refusal.ts (consumer, refusedBeforeEffect); refusal.test.ts:34 (names repeated). `keryx ctx rg` for CONFIG_LOWERED_COMMANDS shows refusal.ts as the only production consumer.",
  "confidence": "high",
  "file": "src/session/commands/session-settings.ts",
  "line": 33,
  "quote": "export const CONFIG_LOWERED_COMMANDS: ReadonlySet<string> = new Set([\"reasoning\", \"model\", \"connect.select\", \"route.set\", \"routing.configure\"]);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 33
  },
  "dedupe_key": "lowered-command-set-hand-copied",
  "global_id": "2026-12-21-branch-origin-main#review-architecture-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The five names are a named set in session-settings.ts:33 and an inline literal in host.ts:176, and a miss in either has a named outcome: a held slot or a session that cannot be restored. solid-principles.mdc:26 and :87 do not count two copies of a duplicated block, but this is a repeated literal with business meaning beside its own named constant, which the same table rates minor. host.ts already imports from session-settings, so nothing suggests the copy is deliberate. Both copies come from this branch."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:C-F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Residual of the round-6 finding. The cause now comes from the outcome's errorCode, which was the main defect. The last part of the suggested fix was not done: the busy copy still says only that a session running a turn refuses the level. The host's busy is wider: it also refuses when the queue holds a queued or suspended item (host.ts:719-721). The new case 'busy on an idle session (a queue head is in the way)' pins that copy on an idle record.",
  "impact": "On an idle session with a suspended or misfiled queue head, the panel tells the operator to request the level again once the session is idle. It already is, so the retry is refused the same way, and nothing points at the queue item that has to be reauthorized or removed.",
  "suggested_fix": "Reword levelRefused and levelFailedAfterConfig in both locales to cover both causes, for example: 'A running turn or an item in the queue is in the way; wait for the turn, or clear the queue, then request it again.' Update BUSY_REFUSAL in remote-settings-reasoning.case.tsx.",
  "evidence": "Read at 90d9873db, not rendered. remote.en.ts:104 (levelRefused). settings.tsx:68-72 (cause to copy; the comment at :39 itself says busy means a run or a queue head). host.ts:719-721. remote-settings-reasoning.case.tsx:266 and :268 (the pinned copy and the idle case). The Russian text was not compared.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelRefused:'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "dedupe_key": "panel-level-cause-from-session-state-not-outcome-errorcode",
  "global_id": "2026-12-21-branch-origin-main#review-architecture-w2:C-F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:C-F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Residual of the round-6 finding. The drift is now caught by remote-read-deadline.case.ts, but the rewritten comment on READ_ANSWER_MS states a Hub rule that does not hold. It says the Hub applies no deadline to a delivered command the machine never answers. The Hub does: such a command stays pending, because neither the bridge nor the Hub writes a received status for it, and expirePendingCommands then sets the operation's deliveryFailure to recovery-required and invalidates the session. Only the pending slot stays held.",
  "impact": "No wrong request. The comment is now the documented reason for keeping a second timer, and it is wrong in the one case the timer is for. The next editor will take the timer as the only thing that ends that read, while the Hub ends it at the same deadline. The round-6 premise judge had already corrected this point.",
  "suggested_fix": "Say what the Hub does: past the deadline it fails both an undelivered command (command-expired, slot freed) and a delivered, unanswered one (recovery-required, slot kept). The timer then only covers a missed invalidation. If that is not worth a timer, drop it and rely on observed.error.",
  "evidence": "Read at 90d9873db, not executed. reasoning-in-force.ts:8-15. delivery.ts:6-22 (`uncertain` is deliveredAt set; deliveryFailure recovery-required; row.pending kept). index.ts:95-114 (expiry runs in dispatch and sends invalidations). `keryx ctx rg` for a received status assignment in src/lib/hub-machine and src/hub/remote-v2 gave 0 matches. The file is outside slice-02; its pinning test is inside.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 12,
  "quote": "the Hub applies no deadline, and this timer frees the panel while the Hub may still hold the session's slot.",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 12
  },
  "dedupe_key": "panel-copies-hub-session-command-ttl",
  "global_id": "2026-12-21-branch-origin-main#review-architecture-w2:C-F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The comment says nothing on the Hub changes a delivered, unanswered command at its deadline. delivery.ts:9-22 does: it marks the command unknown and fails its operation with recovery-required, and only the slot stays held. The project's rule rates a stale or contradicting comment minor (solid-principles.mdc, Review severities). settings.tsx:59 repeats the claim, so correct both."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-003",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "A queued config change that the host refuses at admission now frees the Hub's slot, but nothing settles its queue item. The host changes the item only on applied or admitted, and the Hub row keeps admissionCommandId, because releaseQueuedAttempt returns early without a run id. The item stays the queue head: drain skips it, DELETE answers 409 'Claimed or suspended item cannot be edited', and reauthorize needs a suspended item.",
  "impact": "Better than before this round, when the whole session was held. The remaining exit I found is a controller release and claim, which suspends the item; after that it can only be reauthorized, and that is refused again while the candidate stays unavailable. UNVERIFIED: whether a candidate can become unavailable on a live host while a change is queued. That is the only refusal reason I found that could first appear at admission.",
  "suggested_fix": "If the trigger is reachable, have the host mark the item rejected when applyConfig refuses a queued config change, and emit queue-changed. The panel already maps a rejected item to config-failed.",
  "evidence": "Read at 90d9873db, not executed. host.ts:1321-1324 and :1342-1344; queue.ts:18, :56-66; queue-retry.ts:11-13 and :33-34 (keeping the fence after a nonretryable refusal is deliberate for run admissions); session-operations.ts:32; host.ts:1480-1481 (suspension on a controller generation change); settings.tsx:195 (rejected item handling).",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1342,
  "quote": "if (item.state === \"queued\" && (receipt.status === \"applied\" || receipt.status === \"admitted\"))",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 1342
  },
  "dedupe_key": "queued-config-refused-at-admission-keeps-queue-head",
  "global_id": "2026-12-21-branch-origin-main#review-architecture-w2:F-003",
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D7-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "The root F exit does not reach the Hub panel. The Hub and the host now allow DELETE of a suspended misfiled item, and the Hub refuses its reauthorization with 'A misfiled queue item cannot be reauthorized; remove it'. QueueRow still enables Remove only for a `queued` item and offers a suspended item only Reauthorize. For this item the one available button is always refused, and the button the refusal tells the operator to use is disabled.",
  "impact": "Trigger: a misfiled config item left by an older machine is suspended, for example by a release and takeover of control. In the panel the operator presses Reauthorize and gets 409 invalid-arguments; Remove is disabled. The item stays pending, so the host refuses each later level or configuration change on the idle session as busy. The owner decision 'Разрешить удаление' and the T25 goal (an operator can always clear a misfiled item, whatever its state) are met over the HTTP API but not in the Hub panel.",
  "suggested_fix": "Let QueueRow offer Remove for a suspended item the Hub will accept. The page's QueueItem carries no misfiled mark, so either have the Hub project one (for example removable, computed with misfiledQueueRow), or enable Remove for suspended `config` items and show the Hub's refusal for a well-formed one. The first avoids offering a button that is refused. Add a panel case: a suspended misfiled config item, Remove enabled, one DELETE sent.",
  "evidence": "Consumer trace by reading at 90d9873db, not executed. work.tsx:706-707 (allowed), :752-766 (Remove, disabled when not allowed), :786-815 (a suspended item gets only Reauthorize). session-operations.ts:26 (reauthorize refused), :31-32 (DELETE let through). host.ts:1146 (host removes it), host.ts:719-721 (busy while a queue item is pending). Refutation attempted: searched apps/hub-web/src for another DELETE caller on the queue path; work.tsx:759 is the only one. Searched apps/hub-web/tests for `suspended`; remote.case.tsx:251 covers reauthorization of a suspended item, and no case covers removal of one. The bridge test for root F (bridge.refusal.network.test.ts:137) sends the DELETE directly, so it cannot see the panel. terminal-adapter.ts:304 also issues remove-queue on the host; I did not check whether an operator can reach it for a daemon-hosted session. The lines are old (c82fe19e4); the gap is between them and this round's fix.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 707,
  "quote": "control.active && item.state === \"queued\" && !stale && !action.isPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 707
  },
  "dedupe_key": "hub-panel-cannot-remove-suspended-misfiled-item",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:706-707 and :752-766 (Remove disabled; the defect)",
    "apps/hub-web/src/features/remote/work.tsx:786-815 (Reauthorize offered for an item the Hub always refuses)",
    "src/hub/remote-v2/session-operations.ts:26 and :31-32 (Hub side; correct)",
    "src/session/host.ts:1146 (host side; correct)"
   ],
   "enumeration_method": "Search-derived: `keryx ctx rg` for the DELETE method and /queue/ over apps/hub-web/src, for remove-queue over src, and for misfiled over src and apps/hub-web/src (18 matches in 5 files, none in the panel)."
  },
  "degradation_class": "diff-vs-description",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w1:D7-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same defect and same runs as review-testing-practices-w1:F-001: tests/verify-r7-queue.case.tsx -> Remove disabled and Reauthorize enabled for a suspended config item, Reauthorize answered 409 invalid-arguments, no DELETE sent; the real Hub, bridge and host accept the DELETE and refuse the reauthorization (root F cases, 3 pass).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The panel offers Remove only for state queued (work.tsx:706), while the Hub and the host now accept DELETE of a suspended misfiled item. The state check dates from the first queue UI (c82fe19e4) and gives no reason. protocol.md:169 allows removal only of a queued, unclaimed item, but the owner's round-6 decision made this the exception, and recovery-runbook.md:177 already says a suspended item is reauthorized or removed. The panel is the last place that does not follow the decision. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D7-002",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "Reading the cause from errorCode is right, but it now shows the running-turn copy on an idle session. The host answers busy also when a queued or suspended item is pending, as the comment at settings.tsx:39 says. The copy for busy says 'A session running a turn refuses it; request it again once the session is idle.' Before this round an idle session got the neutral 'did not take the level' text, because the copy depended on record.state.",
  "impact": "Trigger: an idle session with a pending queue item and a picked level. The panel blames a running turn and advises waiting for idle, which is already the state, so a retry is refused again. Copy only; no wrong request and nothing persisted. The test pins the misleading sentence for exactly this state.",
  "suggested_fix": "Reword levelRefused and levelFailedAfterConfig in en and ru to cover a running turn or work waiting in the queue, and point to the queue. Update BUSY_REFUSAL and BUSY_AFTER_CONFIG in the two case files.",
  "evidence": "Base comparison and reading, not executed. host.ts:719-721; settings.tsx:38-43, :68-72; remote-settings-reasoning.case.tsx:266-283 (the case 'busy on an idle session (a queue head is in the way)' expects BUSY_REFUSAL); remote-settings-save-chain.case.tsx:27-28. The two i18n strings are not changed in slice-01.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 72,
  "quote": "denied ? 'denied' : outcome?.errorCode === 'busy' ? 'busy' : outcome?.errorCode === 'policy-changed' ? 'changed' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 72
  },
  "dedupe_key": "panel-busy-copy-names-only-running-turn",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 and :72",
    "apps/hub-web/src/i18n/remote.en.ts levelRefused, levelFailedAfterConfig",
    "apps/hub-web/src/i18n/remote.ru.ts levelRefused, levelFailedAfterConfig",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:266-283",
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:27-28"
   ],
   "enumeration_method": "`keryx ctx rg` for levelRefused and for the sentence over apps/hub-web/src/features and apps/hub-web/tests, plus the i18n lines read in the slice."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w1:D7-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D7-005",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "The Hub now sends this DELETE to any machine, including one that predates 90d9873db. Such a host refuses remove-queue for a suspended item as forbidden, and its bridge reports that as recovery-required. The Hub keeps the slot for a not-applied receipt with that code. Before this round the Hub refused the request itself with 409 stale-version and took no slot. Misfiled items come from older machines, so this pairing is the expected one until the machine is updated.",
  "impact": "Trigger: Hub updated, machine not, and a DELETE of a suspended misfiled item. Each later mutation of the session is refused 409 session-busy. No shipped client sends this request today because the panel button is disabled (D7-001), so it is rated minor; once D7-001 is fixed it becomes reachable from the panel and should be treated as major.",
  "suggested_fix": "Decide this together with D7-001. Options: settle a refused remove-queue on the Hub when the item is misfiled and suspended (the old host changes nothing on that path), or offer the removal only when the machine is known to support it, and tell the operator to update the machine first.",
  "evidence": "Reading only; no old machine was run against the new Hub. The removed lines in `git show 90d9873db` give the old host rule (item.state !== queued is forbidden) and the old knownRefusal (forbidden outside owned controls gives recovery-required). origin/main has the same host rule (host.ts:1071) and a knownRefusal at bridge.ts:39, whose body I did not read there. events.ts:264-266 and :328-335 (the slot is not released for not-applied with recovery-required); index.ts:218 (session-busy). Refutation attempted: a search of src/hub/remote-v2 for a machine version gate (minMachineVersion, machineVersion, keryxVersion) found none.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 31,
  "quote": "const removableMisfiled = method === \"DELETE\" && q.item.state === \"suspended\" && misfiledQueueRow(q);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 31
  },
  "dedupe_key": "hub-forwards-misfiled-delete-to-older-machine-keeps-slot",
  "degradation_class": "cross-pr",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w1:D7-005",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P1 with the Hub at 90d9873db and the whole machine side (MachineBridge, ledger, native host) imported from 792e97a96 (cross.verify7b.network.test.ts): DELETE of the suspended misfiled item 200 pending -> operation rejected/forbidden -> command not-applied/recovery-required, item still suspended, slot held by remove-queue, PUT /config and release 409 session-busy; still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Same result with the machine at 8e80b9b8e (immediately and after a reconnect), where a new message was 409 session-busy too. Controls: both sides at 90d9873db, the same DELETE is applied and the slot is free; both sides at 8e80b9b8e, the Hub answers 409 stale-version itself and takes no slot. ",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading: the Hub accepts the DELETE without knowing what the machine supports (session-operations.ts:31), and an older host refuses it as not-applied with recovery-required, which keeps the fence. Hub first, machine later is a pairing round 5 recorded as supported. The older rule that such a receipt keeps the fence (events.ts:257-263, owner-verification.ru.md:203) rests on an unknown effect, and a refused remove-queue has a known one: every rejection in that branch comes before the item is touched. Settling not-applied for remove-queue only is therefore sound; widening it to other kinds would break that rule. Land it with the panel's Remove fix, which makes this path easy to reach. The four reports differ in severity (minor and major); flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "A refused queued configuration admission now settles the Hub's pending slot but leaves the queue head claimed for good. Path: the Hub drains a queued ConfigChange and stores admissionCommandId on the head (queue.ts:66). The host's admitQueued calls applyConfig with queued=true, which refuses; the item is moved only on applied or admitted (host.ts:1342), so it stays `queued`. knownRefusal returns invalid-arguments or scope-denied, and events.ts:333 deletes row.pending. Nothing deletes admissionCommandId: the only delete is queue-retry.ts:32, and releaseQueuedAttempt returns early for a command with no runId. Triggers: (a) a forced-level switch queued behind a turn, suspended by a controller takeover or a serve restart, then reauthorized: candidate-unavailable, the case host.test.ts:906-925 pins; (b) Deny of the card a reauthorized model or routing switch raises at its admission (host.ts:1107-1120 rejects the operation and does not touch the item).",
  "impact": "drainSessionQueue returns at queue.ts:18 on every later pass. The panel shows the item as queued with Remove enabled, and the Hub answers 409 stale-version `Claimed or suspended item cannot be edited`. A direct turn is refused session-busy, an enqueued message is accepted and never runs, and every config, model or reasoning change is refused busy because pendingQueueCount counts the item. Release plus takeover, or a serve restart, only turns it into a suspended well-formed item, which cannot be removed; in trigger (a) its reauthorization is refused again each time, so the session can never change its settings.",
  "suggested_fix": "End the queue item when its admission is refused before an effect. In the host, when applyConfig rejects a queued admission or its card is denied, move the item to `rejected`, bump the item and queue versions and emit queue-changed; the Hub then projects it and the next item drains. Clearing only admissionCommandId on the Hub would make the drain resend the same refused change. Add a case through the real Hub, bridge and host for both triggers, ending with an accepted config change and a turn.",
  "evidence": "Consumer trace: queue.ts:18 and :66; host.ts:1324, :1342, :1107-1120; refusal.ts:34-37; events.ts:328-333 and :162 (admissionCommandId is kept across queue-changed); queue-retry.ts:14 and :32; session-operations.ts:32. host.test.ts:927-930 states that the operator drops the refused item and does it with remove-queue on the host directly; through the Hub that same removal is the 409 above. refute: looked for any other release of the claim. A search for admissionCommandId and admissionReceipt over src and apps/hub-web/src gives one delete, queue-retry.ts:32. recovery.ts:56 skips claimed items. The comment at queue-retry.ts:33 keeps the fence `until an actual suspended event`, but no such event follows a refused config admission. Base comparison: at 8e80b9b8e the same refusal held the pending slot, so the session was also stuck; this is an incomplete fix, not a new wedge. What changed is that messages are now accepted behind the dead head instead of refused. Not executed.",
  "confidence": "high",
  "file": "src/session/refusal.ts",
  "line": 36,
  "quote": "receipt.reason === \"candidate-unavailable\" ? \"invalid-arguments\"",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 36
  },
  "dedupe_key": "queued-config-admission-refused-leaves-claimed-head",
  "class_scope": {
   "sites": [
    "src/session/host.ts:714",
    "src/session/host.ts:715",
    "src/session/host.ts:727",
    "src/session/host.ts:1107",
    "src/session/host.ts:1342",
    "src/hub/remote-v2/queue.ts:18",
    "src/hub/remote-v2/session-operations.ts:32"
   ],
   "enumeration_method": "Read every rejected exit of applyConfig reachable with queued=true, plus the Deny branch and the item transition in admitQueued; then keryx ctx rg admissionCommandId|admissionReceipt over src and apps/hub-web/src (15 hits) for every reader and the single delete. host.ts:713 (stale version) is excluded: admitQueued checks the config version first."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. After the refusal the item stays queued with admissionCommandId set, so it neither drains nor can be removed. The older comments (queue.ts:70-75, events.ts:268-270, queue-retry.ts:33) leave the item's end to a machine event, and the machine never emits one for this case. protocol.md:169 says a queued operation rejected at application stays visible with a reason, and the Hub already accepts item state rejected (events.ts:122). So ending the item on the host is the consistent fix. Clearing only the Hub's claim would redeliver the same refused change. host.test.ts:906-937, added by this branch, pins that the refused item stays queued and must change with the fix."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-002",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "Residual of round-6 root F. The Hub and the host now accept DELETE of a suspended misfiled item, but the Hub panel cannot send it. In apps/hub-web/src/features/remote/work.tsx:707 `allowed` requires item.state === \"queued\", so Remove is disabled for every suspended item. The only enabled action for that item is Reauthorize (work.tsx:786-815), which this line now always refuses, telling the operator to do what the panel disables. Trigger: a misfiled `reasoning` or `model` item from an older machine, suspended by a serve restart or a controller takeover, opened in the panel.",
  "impact": "The operator still has no way to clear the item from the product. It keeps every later queue item from running and every config, model or reasoning change refused busy (host pendingQueueCount counts suspended items). Direct turns still run. The T25 goal, that an operator can always clear a misfiled item whatever its state, holds only for a hand-written HTTP request.",
  "suggested_fix": "Let the panel offer Remove for a suspended misfiled item. The queue page carries only the QueueItem, so the panel cannot tell a misfiled item today: either publish that fact from the Hub's queue read, or enable Remove on suspended config items and show the Hub's refusal for a well-formed one. Hide Reauthorize for a misfiled item. Add a panel case next to remote.case.tsx:251.",
  "evidence": "work.tsx:706-707 and :752-755 (Remove uses `disabled={!allowed}`); work.tsx:786-815. work.tsx was not changed in this range; T25 was told not to touch apps/hub-web and T24 did not take it. refute: looked for another client. A search for QueueRemove over apps and src (14 hits, generated files excluded) finds one place that sends it over HTTP, work.tsx:761; the others are the schema check, the host, the Hub route, the terminal grammar and tests. createTerminalSessionAdapter is imported by tests only. The real-bridge test (bridge.refusal.network.test.ts:137) calls the route directly. The owner decision covers allowing the DELETE; it does not say the panel should not offer it.",
  "confidence": "high",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 26,
  "quote": "if (misfiledQueueRow(q)) fail(409, \"invalid-arguments\", \"A misfiled queue item cannot be reauthorized; remove it\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 26
  },
  "dedupe_key": "suspended-misfiled-item-remove-disabled-in-panel",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:707",
    "apps/hub-web/src/features/remote/work.tsx:786",
    "src/hub/remote-v2/session-operations.ts:26"
   ],
   "enumeration_method": "keryx ctx rg QueueRemove over apps and src without generated files (14 hits), and keryx ctx rg suspended over apps/hub-web/src/features/remote; work.tsx is the only component that renders queue item actions."
  },
  "degradation_class": "diff-vs-description",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-20-branch-origin-main-r06#review-degradation-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The panel offers Remove only for state queued (work.tsx:706), while the Hub and the host now accept DELETE of a suspended misfiled item. The state check dates from the first queue UI (c82fe19e4) and gives no reason. protocol.md:169 allows removal only of a queued, unclaimed item, but the owner's round-6 decision made this the exception, and recovery-runbook.md:177 already says a suspended item is reauthorized or removed. The panel is the last place that does not follow the decision. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-003",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "With the Hub at head and a machine on main, the new DELETE wedges the session. The Hub now forwards remove-queue for a suspended misfiled item. A host before 90d9873db refuses it: `if (item.state !== \"queued\") return remember(operation, opReceipt(operation, \"rejected\", \"forbidden\"))`. That receipt is a SessionOperationReceipt with no errorCode, so the old bridge's knownRefusal returns recovery-required, and events.ts:265 treats that as an unknown effect and keeps row.pending. Misfiled items come from older machines by definition, and round 5 recorded Hub at head with a machine on main as a supported pairing with the Hub updated first.",
  "impact": "Every later mutation of the session, controller renewal included, gets 409 session-busy with no expiry, because the command was delivered. At 8e80b9b8e the Hub refused this DELETE before sending anything, and direct turns still ran past the suspended item. The reach today is a direct API call, since the panel disables Remove (F-002); fixing F-002 alone would put it one click away.",
  "suggested_fix": "Settle a remove-queue the machine reports as not-applied: a refused removal changed nothing on either host version, so the Hub can release the slot for that kind whatever the code. Also give queue-mutation refusals a known code in knownRefusal for head machines. Add a case with a host that refuses the removal as main does.",
  "evidence": "base-diff: the `-` line of host.ts in 90d9873db is the old guard; the same guard is in host.ts at merge-base 792e97a96 and dates from 5e6e33e7f. The old knownRefusal, removed from bridge.ts in the same commit, returns recovery-required when `errorCode` is absent. Hub side: events.ts:264-266, guards.ts idleFence, delivery.ts:13 (expiry skips a command that is no longer pending). refute: checked whether a later session-state could release the slot. applicationObserved (application-proof.ts:11-12) needs an admitted or applied receipt or domainAccepted, and a refused removal gives none. Not executed.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 31,
  "quote": "const removableMisfiled = method === \"DELETE\" && q.item.state === \"suspended\" && misfiledQueueRow(q);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 31
  },
  "dedupe_key": "hub-forwards-suspended-delete-older-host-wedges",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/session-operations.ts:31"
   ],
   "enumeration_method": "Read the whole session-operations.ts change in this range: it relaxes one route, DELETE of a suspended item. The other change (reauthorize of a misfiled item) sends less than before, so it cannot reach an older host."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w2:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading: the Hub accepts the DELETE without knowing what the machine supports (session-operations.ts:31), and an older host refuses it as not-applied with recovery-required, which keeps the fence. Hub first, machine later is a pairing round 5 recorded as supported. The older rule that such a receipt keeps the fence (events.ts:257-263, owner-verification.ru.md:203) rests on an unknown effect, and a refused remove-queue has a known one: every rejection in that branch comes before the item is touched. Settling not-applied for remove-queue only is therefore sound; widening it to other kinds would break that rule. Land it with the panel's Remove fix, which makes this path easy to reach. The four reports differ in severity (minor and major); flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-004",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "A refusal whose receipt the Hub did not ingest before a disconnect never settles once the session version has moved. Trigger: a config save refused busy while a turn runs, and the socket drops before the Hub takes the receipt. While disconnected the host pauses or ends the turn, and each bumps the session version (host.ts:368 and :557 through state() at :322). On reconnect the bridge replays session events and waits for their acks before it handles commands (bridge.ts:213-237). The Hub then redelivers the command, and the bridge resends the stored ledger receipt with the old observedSessionVersion (bridge.ts:610-613). With a known code that receipt now enters this check and fails 409.",
  "impact": "The transaction rolls back and the bridge only logs the error frame (bridge.ts:466-468). The same receipt is refused at each redelivery until the 60 s delivery deadline; then delivery.ts:15-22 marks the command unknown and keeps the pending slot, because it was delivered. The session answers session-busy to every later mutation, which is the outcome root G was fixed to remove.",
  "suggested_fix": "Accept a known refusal when the observed version is not newer than the projection: a refusal that changed nothing stays true after later events. Keep the strict check for a newer observed version. Add a case that drops the socket between the host's refusal and the Hub's ingest while a turn is running.",
  "evidence": "refute: (1) if the version did not move (an idle session), the replayed receipt matches and settles, so the trigger needs a running turn; trigger E and a `reject` save during a turn supply one. (2) If the slot was already released before the drop, the replay is a no-op. (3) The error reply does not close the socket: index.ts:505 closes only for unauthorized, scope-denied, stale-epoch and internal-error. The check itself is older code, and at 8e80b9b8e these receipts skipped it and held the slot anyway, so the user outcome is unchanged from base and the fix is incomplete here. T25 lists reconnect after a settled refusal as not verified. Not executed; the window is the time between the host's refusal and the Hub's ingest.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 332,
  "quote": "frame.payload.observedSessionVersion !== row.record.version)) fail(409, \"stale-reference\", \"Rejection requires the same applied session projection\")",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 332
  },
  "dedupe_key": "replayed-refusal-receipt-stale-version-holds-slot",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:332",
    "src/hub/remote-v2/events.ts:344"
   ],
   "enumeration_method": "keryx ctx rg over src/hub/remote-v2 for writers of the pending slot (14 hits), then read each for a comparison with observedSessionVersion: two compare it. events.ts:344 (applied) is already covered, because the replayed session-state releases an applied command through events.ts:42."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w2:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. events.ts:332 requires the observed version to equal the row's version. The guard (5e6e33e7f) says a rejection needs the same applied projection and gives no further reason. The bridge replays events before commands and resends the stored receipt unchanged (bridge.ts:205-240, 610-614), so a later event makes a true refusal unacceptable for good. closure.ts:23 and :31 already accept observedSessionVersion <= the row's version. The suggested <= follows that sibling, as long as a receipt ahead of the projection and an applied receipt keep the strict check."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-005",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "The new set is a second copy of the list the host already keeps as a literal at host.ts:176, where it validates restored command names. The two answer the same question, which commands are lowered to a config change.",
  "impact": "Whoever adds a lowered command must find both. Missing host.ts:176 makes a restored session throw invalid-local-config-command; missing the new set makes that command's refusals hold the Hub's slot again.",
  "suggested_fix": "Use CONFIG_LOWERED_COMMANDS.has(value[1]) at host.ts:176, with the string check the literal gives for free.",
  "evidence": "keryx ctx rg for CONFIG_LOWERED_COMMANDS and \"route.set\" over src: production lists at session-settings.ts:33 and host.ts:176 only. The two lists are equal at head, so nothing misbehaves today.",
  "confidence": "high",
  "file": "src/session/commands/session-settings.ts",
  "line": 33,
  "quote": "export const CONFIG_LOWERED_COMMANDS: ReadonlySet<string> = new Set([\"reasoning\", \"model\", \"connect.select\", \"route.set\", \"routing.configure\"]);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 33
  },
  "dedupe_key": "lowered-command-list-duplicated",
  "degradation_class": "debt",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w2:F-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The five names are a named set in session-settings.ts:33 and an inline literal in host.ts:176, and a miss in either has a named outcome: a held slot or a session that cannot be restored. solid-principles.mdc:26 and :87 do not count two copies of a duplicated block, but this is a repeated literal with business meaning beside its own named constant, which the same table rates minor. host.ts already imports from session-settings, so nothing suggests the copy is deliberate. Both copies come from this branch."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-006",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "Pre-effect refusals that carry no errorCode still hold the slot: the guard refusals of admitQueued (host.ts:1310-1319), the stale-version and forbidden refusals of edit-queue, remove-queue and reauthorize-queue (host.ts:1137-1153), and the rejected TurnReceipt at the queue limit (host.ts:1081). The refusal.ts comment documents this as intended, but its reason, `their effect is not known`, does not describe these guards. I did not find a sequence in which the Hub sends a command that passes its own checks and then meets one of these guards on a head machine. If true: major, the session answers session-busy to every later mutation.",
  "impact": "Unknown until a trigger is shown.",
  "suggested_fix": "Check: whether the version can move between the Hub's admission and the host's guard for a queue mutation or a queued admission (a turn ending, a lease change); if it can, give these receipts a known code.",
  "evidence": "Read refusal.ts:32-45 against every rejected() and opReceipt(\"rejected\") site of the queue branch and admitQueued. The bridge's own authorization re-checks the session version first (index.ts:366), which narrows the window.",
  "confidence": "low",
  "file": "src/session/refusal.ts",
  "line": 38,
  "quote": "if (!(\"errorCode\" in receipt) || receipt.errorCode === null) return \"recovery-required\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 38
  },
  "dedupe_key": "codeless-pre-effect-refusals-hold-slot",
  "global_id": "2026-12-21-branch-origin-main#review-degradation-w2:F-006",
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE7-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "Every error except payload-conflict removes the answered mark, including errors that do not say whether the Hub recorded the answer: network-error (status 0, which also covers the client's own 15 s timeout) and an unreadable or gateway 5xx reply. The panel then treats a card it did answer as unanswered.",
  "impact": "Trigger: the operator presses Allow once on a configuration card, the Hub records the answer, the response is lost, and the card's deadline passes before the panel reads the machine's outcome. The chain ends as config-expired at the deadline without reading the operation again, the panel says the change was not confirmed before its card expired, and the level is never sent although the configuration change applies. For a level card, the follow settles at the deadline, so the applied level is not shown and the pick stays. The window is narrow: a second press before the deadline with unchanged versions reuses the same idempotency key and is replayed as accepted, which restores the mark. After the deadline, or once the lease version moves, the buttons are disabled and that recovery is gone.",
  "suggested_fix": "Drop the mark only on a reply that proves the Hub refused the answer, i.e. a parsed Hub refusal below 500. Keep it for network-error, invalid-response and 5xx; the 30 s grace and the re-read at its end already bound the wait. Decide separately whether the card's buttons stay enabled in that uncertain state, because a repeat press is safe. Add a case per card kind where the confirm handler records the answer and the fetch then rejects, the deadline passes, and the outcome arrives as applied. The existing case at remote-settings-save-chain.case.tsx:768 expects a 500 to end the wait as expired and would need to change if 5xx is kept.",
  "evidence": "apps/hub-web/src/api/client.ts:82-94 turns a timeout or lost connection into ApiError(0, 'network-error'); client.ts:100-112 gives invalid-response for an unreadable reply. settings.tsx:115 answeredBefore matches payload-conflict only. settings.tsx:247-257: with cardAnswered false the timer ends the wait as config-expired with no re-read. settings.tsx:142-143 settles the level follow through cardLive with answered false. Replay: client.ts:62-73 and :131 keep the key after a network error or 5xx; src/hub/remote-v2/index.ts:171 returns the stored response before idleFence at :218. Found by reading; not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const answerRefused = (confirmationId: string, error: unknown) => { if (!answeredBefore(error)) setAnswered(current => current.filter(id => id !== confirmationId)); };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 140
  },
  "dedupe_key": "hub-web-settings-uncertain-answer-treated-as-refusal",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:140",
    "apps/hub-web/src/features/remote/settings.tsx:115",
    "apps/hub-web/src/features/remote/settings.tsx:142-143 (level follow)",
    "apps/hub-web/src/features/remote/settings.tsx:247-257 (configuration timer)",
    "apps/hub-web/src/features/remote/settings.tsx:345 (configuration card)",
    "apps/hub-web/src/features/remote/settings.tsx:356 (level card)"
   ],
   "enumeration_method": "keryx ctx rg for Confirmation render sites, then a full read of settings.tsx for every reader of `answered` and `answerRefused`. The Commands card (settings.tsx:377) and session-workspace.tsx:283 pass no answered mark and are not affected."
  },
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w1:FE7-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same defect and same runs as review-highload-w1:F-003 (tests/verify-r7-panel.case.tsx, cases '2 ...'): lost response of an accepted answer, deadline passes, change applies, 0 reasoning invokes, for a network error, a timeout, a 504 HTML page and a 502 JSON body; level card not followed and pick kept. The recovery this finding describes was also observed: a repeat press before the deadline reuses the key, the real Hub replays the stored 200, and the level is sent.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "A 5xx or a dropped connection does not say the answer was refused, yet settings.tsx:140 takes the mark back as if it did. The comment at :105-109 lists these cases as leaving the card answerable, but it is the branch's own and was written for unanswered cards. The API client keeps the idempotency key after such an outcome (client.ts, operations.delete only below 500), so it already treats the result as unknown. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE7-002",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The busy copy names only a running turn, but the host also reports busy on an idle session that has a queued or suspended item. The same applies to levelFailedAfterConfig and to both keys in remote.ru.ts.",
  "impact": "On an idle session with a suspended queue item, the operator is told a turn is running and to retry once the session is idle. The retry fails the same way until the queue item is dealt with, and nothing in the message points there. Now that the cause comes from errorCode, this wording appears every time in that state.",
  "suggested_fix": "Word both keys, in en and ru, to cover both causes, for example: 'The session did not take the level: a turn is running or work is waiting in its queue. Request it again once both are clear.' Update BUSY_REFUSAL in remote-settings-reasoning.case.tsx.",
  "evidence": "src/session/host.ts:719 refuses with busy when `active !== undefined || pendingQueueCount() > 0`; host.ts:92 counts queued and suspended items. The LevelCause comment at settings.tsx:39 says 'a run or a queue head is in the way'. remote-settings-reasoning.case.tsx:268 pins the running-turn copy for the case titled 'busy on an idle session (a queue head is in the way)'.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelRefused:'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "dedupe_key": "hub-web-level-busy-copy-names-only-running-turn",
  "global_id": "2026-12-20-branch-origin-main-r06#review-frontend-w3:FE6-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE7-003",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "Save is held while a level command is queued, but not while its card has been answered and the machine has not reported. The Hub's pending slot is taken in both states.",
  "impact": "After Allow once on a level card the panel says the answer was sent and it is waiting, yet Save is enabled with the pick still set. Pressing it replaces the followed operation, the Hub answers 409 session-busy, and the panel says the session did not take the level while the first one applies.",
  "suggested_fix": "Also hold while levelReceipt.status is confirmation-required and its card is in `answered` and passes cardLive. Add a case asserting Save is disabled between the accepted answer and the outcome, and enabled again after the grace.",
  "evidence": "settings.tsx:186 and :197 build `sending` from `queued` only. src/hub/remote-v2/guards.ts:31 idleFence refuses while row.pending is set and is called at index.ts:218. The round-6 verifier recorded Save enabled right after the accepted answer; the round-7 fix changed the follow but not this line. Not re-executed this round.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 186,
  "quote": "const levelHolds = chain?.phase === 'sent' && levelReceipt?.status === 'queued' && !levelObserved.error;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 186
  },
  "dedupe_key": "hub-web-level-holds-ignores-answered-card",
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w1:FE7-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelHolds covers only queued (settings.tsx:186) and sending has no term for a configuration-only save (:197), so Save can send a change the Hub answers session-busy. The sibling model picker holds on queued (session-workspace.tsx:167-172), so the fix makes the two agree. The configuration-only part was left open in round 7 for Apply at idle; that was the coordinator's reason, not an owner's decision, and it does not cover the time before the machine answers. r7a showed the version moves once the host queues the change, so a hold tied to the unchanged version ends by itself. Confirmed by execution (r7a). Reported as major once and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE7-004",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The operator's own Deny is recorded in the per-call onSuccess, which runs only after the awaited invalidation. If the rejected outcome is read during that invalidation, the card unmounts first and TanStack Query drops the callback.",
  "impact": "When the machine reports the denial quickly, the operator who pressed Deny sees the unknown-cause copy ('The session did not take the level.') instead of the denied copy.",
  "suggested_fix": "Pass the decision to onSent and record the denial before the request leaves, as the answered mark already is; clear it if the answer is refused. Add a case where the operation already reads rejected at the confirm's own refetch.",
  "evidence": "apps/hub-web/src/api/remote-hooks.ts:26-47: the hook-level onSuccess awaits invalidateQueries. @tanstack/query-core mutationObserver.ts:258 runs per-call callbacks only when `this.hasListeners()`. src/session/host.ts:1112-1114 reports a Deny as rejected with errorCode forbidden, which levelCauseOf maps to unknown. The Deny case at remote-settings-save-chain.case.tsx:442 delivers the outcome only after idle(), so it does not cover this order. Found by reading; not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 357,
  "quote": "onAnswered={decision => { if (decision === 'deny') { const id = chain.id; setChain(current => current?.id === id ? { ...current, denied: true } : current); } }} />}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 357
  },
  "dedupe_key": "hub-web-level-deny-recorded-after-refetch",
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w1:FE7-004",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "bunx vitest run --reporter=verbose tests/verify-r7-deny.case.tsx -> 4 pass. The operation already reads rejected (errorCode forbidden) at the confirm's own refetch and another read of the same awaited invalidation (the catalogue) answers later -> 'The session did not take the level.', the denial is not named. The condition is narrower than the title: with the rejection in the refetch but every read answering together, the panel names the denial. Controls with the rejection arriving after the refetch, fast or slow, also name it. host.ts Deny branch (:1108-1120) emits errorCode forbidden for a command; read, not run.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The denial is recorded only after the request and its refetch settle (settings.tsx:357), while the answered mark is already set before the request leaves. In between, the operator's own Deny reads as a refusal by the session. No signal shows the difference is deliberate. Recording it before the request, and clearing it if the answer is refused, follows the answered mark. Confirmed by execution (r7a)."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE7-005",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The comment says the Hub applies no deadline to a delivered command the machine never answers. It does: past expiresAt such a command becomes unknown and its operation fails with 409 recovery-required. What stays is the session's pending slot.",
  "impact": "A maintainer who trusts the comment would treat this timer as the only end of a delivered read, and would not expect recovery-required here.",
  "suggested_fix": "Say that past the deadline the Hub fails both: an undelivered command as command-expired, and a delivered one as recovery-required while it keeps the session's slot. The timer is then a bound for when the panel cannot read that failure. Check the similar sentence at settings.tsx:59 ('nothing on the Hub moves it') at the same time.",
  "evidence": "src/hub/remote-v2/delivery.ts:9-18: commands in pending, received or admitted past expiresAt become unknown when delivery is uncertain, and the operation is set to status 409 with deliveryFailure code recovery-required.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 11,
  "quote": "undelivered command itself, and the operation read then ends the read; for a delivered command the machine never answers",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 11
  },
  "dedupe_key": "hub-web-read-deadline-comment-wrong-for-delivered",
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w1:FE7-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The comment says nothing on the Hub changes a delivered, unanswered command at its deadline. delivery.ts:9-22 does: it marks the command unknown and fails its operation with recovery-required, and only the slot stays held. The project's rule rates a stale or contradicting comment minor (solid-principles.mdc, Review severities). settings.tsx:59 repeats the claim, so correct both."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE7-006",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The title says an answered card on an older config version is not followed. cardLive says the opposite, and the test never answers the card. No case I read moves the record's config version between an accepted answer on a level card and its outcome, so the `answered ||` term at settings.tsx:129 appears unpinned.",
  "impact": "Removing that term would bring back a dropped follow for an answered level card whenever the config version moves first, and by my reading the suite would stay green. The title documents the wrong rule.",
  "suggested_fix": "Rename the case to 'an unanswered level card pinned to an older config version is not followed', and add one that answers the card, moves the record's config version, then delivers applied and expects the pick to clear.",
  "evidence": "settings.tsx:128-129 returns live for an answered card whatever the config version. The case at :706-716 renders, saves, waits for the card and asserts zero reads without calling allowOnce(). The site-a cases at :636-704 never change the record's config version. The mutant was not run.",
  "confidence": "medium",
  "file": "apps/hub-web/tests/remote-settings-save-chain.case.tsx",
  "line": 706,
  "quote": "test('a level card pinned to an older config version is not followed, answered or not', async () => {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 706
  },
  "dedupe_key": "hub-web-level-card-answered-config-moved-untested",
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w1:FE7-006",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The case at remote-settings-save-chain.case.tsx:706-716 never answers the card, so half of what its title states is not checked. No signal of intent. Either add the answered half or narrow the title."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "The panel now reads the host's errorCode, but the text shown for `busy` was not widened. The host refuses a `reasoning` command as busy when a turn runs or when any queue item is queued or suspended (host.ts:719). Both busy texts, in en and ru, name only a running turn. The new case is titled 'busy on an idle session (a queue head is in the way)' and pins this text for that situation. At the previous head an idle session got the neutral text, because the cause came from record.state. So this fix turned a missing cause into a wrong one for that input.",
  "impact": "Trigger: an idle session with a suspended or queued item, for example after a serve restart (the root F scenario of this round); the operator picks a level and saves. Outcome: the panel says a running turn refused it and asks the operator to try again once the session is idle. It is already idle, so every retry is refused the same way. The item that must be reauthorized or removed is never mentioned.",
  "suggested_fix": "Word both busy texts for both causes, in en and ru. For example: 'The session did not take the level: it is running a turn or has work in its queue. Request it again once the turn has ended and the queue is clear.' Do the same for levelFailedAfterConfig. Update BUSY_REFUSAL in the reasoning cases, BUSY_REFUSAL and BUSY_AFTER_CONFIG in the save-chain cases, and the literal at remote-settings-reasoning.case.tsx:333.",
  "evidence": "Read at 90d9873db, not executed. host.ts:92 (pendingQueueCount counts queued and suspended), :719-721 (busy when a turn is active or that count is above zero). refusal.ts refusalErrorCode maps busy to 'busy'. settings.tsx:71-72 (levelCauseOf) and :69 (busy row). remote-settings-reasoning.case.tsx:268 pins the text on state 'idle'. T24.md 'Contract with lane K' defines busy as 'a run or a queue head is in the way'. Round-6 review-architecture-w1:F-001 and review-frontend-w3:FE6-001 both asked for this rewording; no journal or dispatch text I found declines it.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelRefused:'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "apps/hub-web/src/i18n/remote.en.ts:104 levelRefused",
    "apps/hub-web/src/i18n/remote.ru.ts:104 levelRefused",
    "apps/hub-web/src/i18n/remote.en.ts:104 levelFailedAfterConfig",
    "apps/hub-web/src/i18n/remote.ru.ts:104 levelFailedAfterConfig",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:266 and :333 (pin the wording)",
    "apps/hub-web/tests/remote-settings-save-chain.case.tsx:27-28 (pin the wording)"
   ],
   "enumeration_method": "Read LEVEL_FAILURE_COPY (settings.tsx:68-69), the only map from cause to text; its busy row has two keys. Read both keys in remote.en.ts and remote.ru.ts, then searched the settings case files for the two sentences."
  },
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-002",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "Unfixed sibling of round-6 review-frontend-w1:F-601, listed there in class_scope. After Allow once on a level card, the confirm-command holds the session's pending slot on the Hub, while the level operation still reads confirmation-required. levelHolds counts only `queued`, so Save stays enabled with the pick still set. The new 'site a' cases follow the answered card but never assert Save during the wait.",
  "impact": "If the operator presses Save again while the card says 'Waiting for the session to act on it', a second `reasoning` command goes out. The Hub refuses it 409 session-busy. The panel says the session did not take the level, and it drops the follow of the first command, so the pick does not clear when that command applies. No stored state is wrong, hence minor. The window is the machine's answer time, capped by the grace period.",
  "suggested_fix": "Also hold Save while levelReceipt is confirmation-required, its card is in `answered`, and cardLive still returns true. The grace period bounds this hold, so the reason given for leaving review-highload-w2:F-002 (an Apply at idle wait) does not apply here. In 'site a: the answered card says it waits for the session', assert that Save is disabled and that a click sends no second invoke.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:197 (`sending` has no other term for this state), :211-215 (a level-only save resets `action` and mutates `level` again). Hub: session-operations.ts:53 sends confirm-command through sessionCommand, which sets row.pending (commands.ts); idleFence (guards.ts:31) refuses the next mutation as session-busy. apps/hub-web/tests/remote-settings-save-chain.case.tsx:650-661 asserts the card and its buttons, not Save.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 186,
  "quote": "const levelHolds = chain?.phase === 'sent' && levelReceipt?.status === 'queued' && !levelObserved.error;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 186
  },
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelHolds covers only queued (settings.tsx:186) and sending has no term for a configuration-only save (:197), so Save can send a change the Hub answers session-busy. The sibling model picker holds on queued (session-workspace.tsx:167-172), so the fix makes the two agree. The configuration-only part was left open in round 7 for Apply at idle; that was the coordinator's reason, not an owner's decision, and it does not cover the time before the machine answers. r7a showed the version moves once the host queues the change, so a hold tied to the unchanged version ends by itself. Confirmed by execution (r7a). Reported as major once and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-003",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "fakeClock holds every timer that has a delay, including Testing Library's own waitFor timeout. waitFor calls the global setTimeout(handleTimeout, timeout) with its 1000 ms default, so under fakeClock that timer goes into the held list, and nothing advances it while the case awaits. Polling still works because setInterval stays real. So a findBy or waitFor that would fail never rejects. The comment 'so awaiting the page still works' is true only when the awaited state arrives. The same comment says every timer with a delay is held, but setInterval is not, so useController's 1 s tick still follows real time.",
  "impact": "When one of the 22 fakeClock cases regresses, the report is Vitest's generic test timeout, not the missing text, the query and the DOM dump. With `--retry=2` in CI the case waits out that timeout three times. The abandoned waitFor also keeps polling, because its interval is cleared only when it finishes. Under the previous shouldAdvanceTime clock, waitFor timed out normally.",
  "suggested_fix": "Give waitFor the real clock. For example, while the clock is fake, set Testing Library's asyncWrapper through `configure` so that the real setTimeout is in place while waitFor starts, then restore it. clearTimeout already passes real handles through. Correct the comment to say setInterval stays real.",
  "evidence": "Read, not executed. @testing-library/dom/dist/wait-for.js:40 (setTimeout(handleTimeout, timeout)), :91 (setInterval poll), onDone clears both. The jest branch is not taken: jestFakeTimersAreEnabled needs a global `jest`. remote-settings-hub.tsx:211-222. shared.tsx:48 (setInterval tick). fakeClock() is called at 21 sites in the save-chain file and 1 in the reasoning file.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 216,
  "quote": "if ((delay ?? 0) <= 0) return real.set(handler, delay, ...args);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 216
  },
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. waitFor sets its timeout with the global setTimeout (wait-for.js:40), and fakeClock holds every timer with a delay while the poll interval stays real, so a failing wait never rejects by itself. The comment that awaiting the page still works is the branch's own and is true only when the awaited state arrives. React Testing Library sets its own asyncWrapper (react/dist/pure.js:84), so a fix through configure must wrap that one, not replace it."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-004",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The title claims more than the case does, and it contradicts the code. The case never answers the card. For an answered card, cardLive does the opposite of the title: `answered || card.expectedConfigVersion === record.config.configVersion` keeps following it whatever version the record has. No case moves the config version while an answered level card is being followed; the 'site a' cases re-render the same record.",
  "impact": "The `answered ||` term can be removed with, as I read the cases, none of them failing. That term matters on the normal path: an applied `reasoning` command moves the config version, and the new record can arrive before the operation's outcome is read. A reader who trusts the title would remove it.",
  "suggested_fix": "Rename the case to 'an unanswered level card pinned to an older config version is not followed'. Add a case: answer the level card, show(advanced(record)) while the operation is still carded, then set held.levelNow to applied, send hubEvent, and assert that the selector clears.",
  "evidence": "Read, not mutated. settings.tsx:124-129 (comment and cardLive), :142-143 (levelSettled). apps/hub-web/tests/remote-settings-save-chain.case.tsx:706-716: no allowOnce call. levelCarded is used at :407, :424, :443, :625, :687 and :707; none of those cases calls show() with an advanced record after an answer.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-save-chain.case.tsx",
  "line": 706,
  "quote": "test('a level card pinned to an older config version is not followed, answered or not', async () => {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 706
  },
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The case at remote-settings-save-chain.case.tsx:706-716 never answers the card, so half of what its title states is not checked. No signal of intent. Either add the answered half or narrow the title."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-005",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "This assertion cannot fail for the reason it is there. `within` counts all reads of the level operation since the case began. The follow already read it once when the card appeared, and again after the answer, before the clock moved. So the case does not show that the card is still followed one second before the grace period ends.",
  "impact": "The case passes even if the follow stops right at the deadline, so its first half pins nothing. The neighbouring case covers only 1 s past the deadline. A level-card grace shortened to a few seconds would survive both.",
  "suggested_fix": "Count reads just before the hubEvent that follows the first advance, and assert that the count grew after it: `const before = levelReads(); await hubEvent(); await idle(); expect(levelReads()).toBeGreaterThan(before);`.",
  "evidence": "Read, not mutated. apps/hub-web/tests/remote-settings-save-chain.case.tsx:663-677. remote-hooks.ts useAppliedReceipt enables the query as soon as the operation id exists and the outcome is not settled. useRemoteAction invalidates all project queries on success. The case at :636 advances 6 s against a 5 s card.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-save-chain.case.tsx",
  "line": 677,
  "quote": "expect(within).toBeGreaterThan(0);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 677
  },
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "within counts every read since the case started (remote-settings-save-chain.case.tsx:669, :677), so it is above zero before the step under test and the assertion proves nothing. No signal of intent. Counting from the step fixes it."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-006",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "Two unused imports were left by this fix. notifyManager is never used in remote-settings-hub.tsx, and it is a second import from a module already imported on line 4. `vi` on line 7 of remote-settings-save-chain.case.tsx lost its last use when fakeClock moved to the shared file.",
  "impact": "The app's ESLint config uses the typescript-eslint recommended set, where no-unused-vars is an error, so `bun run check:hub-web` should stop at its lint step. The round's green checks do not show it: the root ESLint config ignores apps/hub-web, and the CI hub-web job runs tests and the bundle check but not lint.",
  "suggested_fix": "Delete line 6 of remote-settings-hub.tsx and drop `vi` from the import on line 7 of the save-chain file. Then run `bun run --cwd apps/hub-web lint`.",
  "evidence": "`keryx ctx rg` finds notifyManager in apps/hub-web/src and tests only at the import, and no `vi.` in the save-chain file. At 8e80b9b8e the hub file had no such import and the save-chain file used vi. apps/hub-web/eslint.config.js, eslint.config.js ignores, package.json check:hub-web, .github/workflows/ci.yml hub-web-tests. I did not run lint, and I do not know whether it was clean before this commit.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 6,
  "quote": "import { notifyManager } from '@tanstack/react-query';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 6
  },
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-006",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The import is unused. solid-principles.mdc:83 leaves unused imports to the linter, and that would be a reason to hold this if the linter were watching. Here it is not: the root ESLint config ignores apps/hub-web and the CI job hub-web-tests runs no lint, so the error reaches main while bun run check:hub-web fails at its lint step. The app's own ESLint reports notifyManager and vi as errors at 90d9873db; it also reports configReceipt at remote-settings-save-chain.case.tsx:15. The fix only deletes the names."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:FE7-007",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "The rule that a card answered elsewhere counts as answered holds only for the configuration card. For an already consumed command card, the Hub answers 409 stale-reference, not payload-conflict. A level card answered in another tab is therefore treated as unanswered here, and its follow stops at the deadline.",
  "impact": "It matters only if two tabs answer the same level card and the outcome arrives after the deadline. I have not shown that sequence happening.",
  "suggested_fix": "Optional: have the Hub answer payload-conflict for a consumed command card, as config.ts does, or say in the comment that the rule covers the configuration card only.",
  "evidence": "session-operations.ts:45 (`pending.consumed` is in the stale-reference condition). settings.tsx:140 and :354-356. Read, not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 115,
  "quote": "const answeredBefore = (error: unknown) => error instanceof ApiError && error.code === 'payload-conflict';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 115
  },
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main#review-frontend-w2:FE7-007",
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Concurrency A, a second operation competing for the session's single Hub pending slot. `sending` holds Save only for a level invoke that reads `queued`. Three states of this panel's own work still hold the slot with Save free. (1) A configuration-only save, or a forced pick on a session without a `reasoning` command: chain is null and the receipt reads `queued`. (2) A configuration-only save whose card was answered: the operation still reads `confirmation-required` while the confirm-command is pending. (3) A level card answered Allow once: the same, and levelHolds tests `queued` only. State 3 is the sibling review-frontend-w1:F-601 listed in its class_scope; verifier r6e observed Save enabled there. This round added the `answered` state that states 2 and 3 need, but `sending` does not read it. State 1 was left unchanged on purpose, with the reason that holding Save would also hold it for a whole Apply at idle wait. That reason is weak: when the host queues a change it moves the session version (host.ts:720), so the draft is already stale in that wait and Save is already disabled by `stale`.",
  "impact": "Trigger: a second press of Save after the first PUT returned, or after a card was answered, and before the machine reports. The window is one machine round trip, and up to the 60 s delivery deadline with a slow or offline machine. Outcome: idleFence refuses the second request 409 session-busy. The refusal replaces the mutation's data, so the panel stops following the first operation. For a level it says 'The session did not take the level.' while the allowed level applies, and the pick is not cleared. For a configuration change that is about to ask for a card, the card is never shown in this panel, so the change cannot be allowed from it. Persisted state is not corrupted. Round 6 rated this minor; it is rated major here because the canonical rubric asks only for a trigger and an observable wrong outcome.",
  "suggested_fix": "Hold Save while this panel's operation occupies the slot. Add to `sending`: the followed receipt or level outcome is `confirmation-required`, its confirmationId is in `answered`, and cardLive is still true. For the configuration receipt add: status `queued`, no observed.error, and record.version still equal to the version the PUT was sent under. The Hub does not move the version while it holds the slot, and the host moves it when it queues the change, so this term ends by itself for Apply at idle. Add cases: a configuration-only PUT answered `queued`, then a second Save sends nothing; a level card and a configuration-only card answered Allow once, then Save is disabled until the outcome arrives.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:186 (levelHolds, `queued` only), :197 (sending), :208-221 (save: a level-only save calls action.reset, a configuration save calls level.reset, chain null without a level), :339 (Save gate). src/hub/remote-v2/index.ts:218 (idleFence before the config and commands routes). src/hub/remote-v2/commands.ts sessionCommand (sets row.pending, does not move record.version). session-operations.ts invoke confirm (sends confirm-command, changes only the confirmation row). host.ts:717-718 (confirmation-required moves no version), :720 (queued moves it). session-workspace.tsx:167 (the sibling model picker holds on `queued`). Tests: save-chain case :387 covers a queued level invoke only; :406 answers a level card and never presses Save.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 197,
  "quote": "const sending = action.isPending || level.isPending || chain?.phase === 'waiting' || levelHolds || retryPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 197
  },
  "dedupe_key": "hub-panel-save-while-config-op-holds-slot",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:197 (sending: no term for a configuration-only save or its answered card; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:186 (levelHolds: an answered level card is not counted; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:339 (Save gate, reads saving)",
    "apps/hub-web/src/features/remote/settings.tsx:331 (Show level in force button, reads sending; the same gap)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:167 (model picker: holds on queued; its answered card was not traced)"
   ],
   "enumeration_method": "Every state of the panel's two operations (config receipt, level outcome) read against what sets row.pending on the Hub (invoke, PUT config, both confirm routes), then checked for a term in `sending`. Card renders from `keryx ctx rg --all -n '<Confirmation'` over apps/hub-web/src: settings.tsx:342, :354, :377 and session-workspace.tsx:283."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "All three states reproduce. Panel: tests/verify-r7-panel.case.tsx, cases '3a', '3b', '3c'. Real Hub: bun test src/hub/remote-v2/verify-r7-slot.network.test.ts -> 3 pass; in each state row.pending is true, the session version is unmoved (2 -> 2) and a second request gets 409 session-busy. (a) Configuration-only save answered queued: Save enabled, second Save refused session-busy, the first operation is no longer followed and its card is not shown when it arrives (control with one press: card shown); a forced pick without a reasoning command also leaves Save enabled. (b) Answered configuration-only card: Save enabled, second Save refused, and when the change applies the panel shows the session-busy error and no 'Applied by the local executor' (control shows it). (c) Answered level card: Save enabled, second Save refused, 'The session did not take the level.' while the level applies, pick stays 'high'. Disputed fact, real Hub, bridge and host, bun test src/lib/hub-machine/verify-r7-host.network.test.ts -> 2 pass, three runs: when the host queues an Apply at idle change the session version moves 3 -> 4, the config version stays 1, the Hub slot is free, a repeat pinned to the old version gets 409 stale-version. In the panel that version move disables Save through stale until 'Use current versions' is pressed.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelHolds covers only queued (settings.tsx:186) and sending has no term for a configuration-only save (:197), so Save can send a change the Hub answers session-busy. The sibling model picker holds on queued (session-workspace.tsx:167-172), so the fix makes the two agree. The configuration-only part was left open in round 7 for Apply at idle; that was the coordinator's reason, not an owner's decision, and it does not cover the time before the machine answers. r7a showed the version moves once the host queues the change, so a hold tied to the unchanged version ends by itself. Confirmed by execution (r7a). Reported as major once and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-002",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Async / Queues, a blocked queue head reported as a transient condition. The panel now takes the cause from the outcome's errorCode, which is right. The host answers `busy` for a running turn and also for any queued or suspended item (pendingQueueCount). The copy for that cause was not changed and names only a running turn. Before this fix an idle session got the neutral 'The session did not take the level.' Now it gets a false cause and a remedy that cannot work. review-architecture-w1:F-001 and review-frontend-w3:FE6-001 both asked for wording that covers queued work; that half was not done, and the claim does not mention it.",
  "impact": "Trigger: an idle session with a suspended queue item, for example after a serve restart or a takeover, and an operator who saves a level that needs no card. Outcome: the panel says 'A session running a turn refuses it; request it again once the session is idle.' The session is already idle, so the operator waits or retries, and every retry is refused until the queue item is reauthorized or removed. Nothing points at the queue.",
  "suggested_fix": "Reword levelRefused and levelFailedAfterConfig in en and ru to cover both reasons, for example 'The session was busy: a turn is running or its queue holds an item. Clear or reauthorize the queued item, or wait for the turn, then request the level again.' Update BUSY_REFUSAL and BUSY_AFTER_CONFIG in the cases.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:68-72 (LEVEL_FAILURE_COPY and levelCauseOf: errorCode busy gives the busy copy). host.ts:92 (pendingQueueCount counts queued and suspended), :719-721 (busy when a turn is active or that count is above 0). remote-settings-reasoning.case.tsx:268 pins the copy for 'busy on an idle session (a queue head is in the way)', so the test names the state that the text contradicts. bridge.refusal.network.test.ts:95-104 drives a configuration save refused busy behind a suspended head on an idle session, through the same host check.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelRefused:'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 104
  },
  "dedupe_key": "hub-panel-busy-copy-names-running-turn-on-idle-session",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/i18n/remote.en.ts:104 (levelRefused, levelFailedAfterConfig)",
    "apps/hub-web/src/i18n/remote.ru.ts (the same two keys; listed as the pair, wording not re-read)",
    "apps/hub-web/src/features/remote/settings.tsx:69 (the busy row of LEVEL_FAILURE_COPY)",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:268 (pins the text on an idle session)"
   ],
   "enumeration_method": "LEVEL_FAILURE_COPY read whole for the keys the busy cause selects, then `keryx ctx rg` for errorCode and 'busy' over remote-settings-reasoning.case.tsx (11 hits)."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w1:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub, bridge and host, bun test src/lib/hub-machine/verify-r7-host.network.test.ts case '4' -> pass in three runs: session idle, activeRunId null, queue [suspended]; the reasoning command is rejected with errorCode busy, and a second one the same way. Panel, tests/verify-r7-panel.case.tsx '4', idle record and outcome errorCode busy -> 'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'; no alert mentions the queue.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-003",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Retry / Timeout, an uncertain outcome handled as a definite failure. The new mark is set before the POST leaves and removed on every error except payload-conflict. A lost connection, the client's 15 s timeout or an unreadable gateway reply also arrives there, although the Hub may have accepted the answer. The client itself treats these as unresolved: it keeps the operation key for a network error and for a 5xx. Once the mark is gone, the card counts as unanswered: the configuration timer ends the chain at the deadline with no refetch, and levelSettled stops the level follow at the same moment. This is the root E outcome through one more path. The comment above CARD_ENDING_REFUSALS says the deadline bounds a lost connection, so the bound is documented, but it was written for a card that is still unanswered.",
  "impact": "Trigger: Allow once is accepted by the Hub near the card's deadline, its response is lost or takes longer than 15 s, and the machine's receipt has not reached the panel when the deadline passes. Outcome: the panel shows 'Not sent: the configuration change was not confirmed before its card expired.', the change applies, and the picked level is never sent. For a level card the level applies and the pick is never cleared. The window is narrow, and a phone on a weak network is the likely case.",
  "suggested_fix": "Separate 'may be answered again' from 'counts as unanswered at the deadline'. On an uncertain error (status 0, 502, 503, 504 or invalid-response) keep the card's id in a second list that only extends cardEndsAt by the grace, and let the buttons work again; the repeat reuses the same operation key. Remove the id only on a definite refusal. A 500 the Hub sends itself can stay as it is. Add a case: hubConfirm accepts the answer and fetch then rejects, the clock passes the deadline, the change applies, and one `reasoning` invoke is expected.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:140 (answerRefused), :115 (answeredBefore: payload-conflict only), :123 (cardEndsAt), :143 (levelSettled), :253 (an unanswered card ends with no refetch), :105-109 (the comment naming a lost connection). apps/hub-web/src/api/client.ts request: AbortSignal.timeout(15000), network-error with status 0, invalid-response, and the operation key deleted only below status 500. save-chain case :768 pins the end as expired for a 500 the Hub sends; no case loses the response of an accepted answer.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const answerRefused = (confirmationId: string, error: unknown) => { if (!answeredBefore(error)) setAnswered(current => current.filter(id => id !== confirmationId)); };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 140
  },
  "dedupe_key": "hub-panel-lost-answer-response-drops-answered-mark",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:140 (removes the mark on an uncertain error; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:253 (config timer: ends the chain at the deadline without the mark)",
    "apps/hub-web/src/features/remote/settings.tsx:143 (levelSettled: stops the level follow without the mark)",
    "apps/hub-web/src/features/remote/settings.tsx:345 and :356 (the two onRefused callers)"
   ],
   "enumeration_method": "Every reader and writer of `answered` in settings.tsx, read in the file at head: writers :138 and :140, readers :143, :246, :343 and :355."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w1:F-003",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "bunx vitest run --reporter=verbose tests/verify-r7-panel.case.tsx (cases '2 ...'). Chained save, card expiring in 5 s, Allow once accepted by the mock Hub (configOp.answered true), response lost as a network error, a client timeout, a 504 HTML page and a 502 JSON body. In all four the clock passes the deadline -> 'Not sent: the configuration change was not confirmed before its card expired.', 0 reads of the operation at the deadline, Save enabled; the change then applies ('Applied by the local executor') and reasoning invokes stay 0. Control with the same timing and the response delivered -> 1 invoke. If the machine applied before the deadline but no event reached the panel, the wait still ends, with 0 reads. If an operation read already shows applied before the deadline, the wait survives and the level is sent. Level card: response lost -> after the deadline 0 further reads, pick stays 'high'; control delivered -> read and pick cleared. Repeat press before the deadline: same Idempotency-Key and body, level sent. Real Hub, bun test src/hub/remote-v2/verify-r7-slot.network.test.ts ('3b and 2'): the same key replays 200 with an identical body while the slot is held; another key gets 409 session-busy. After the deadline Allow once is disabled.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "A 5xx or a dropped connection does not say the answer was refused, yet settings.tsx:140 takes the mark back as if it did. The comment at :105-109 lists these cases as leaving the card answerable, but it is the branch's own and was written for unanswered cards. The API client keeps the idempotency key after such an outcome (client.ts, operations.delete only below 500), so it already treats the result as unknown. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-004",
  "reviewer": "review-highload",
  "severity": "minor",
  "problem": "Counterpart mismatch in the mock Hub this suite relies on. It answers a second answer to a card 409 payload-conflict from the moment the first is accepted. The real Hub runs idleFence before both confirm routes, so while the first answer is pending the second gets 409 session-busy. payload-conflict appears only after the slot is released, and only on the configuration route: the command route answers a consumed card stale-reference. The panel's exception for 'answered before' matches payload-conflict alone, so it does not cover a second tab's answer in flight, and it never matches for a level card. The r6 premise judge noted the same order under review-ui-ux-w1:UX-301.",
  "impact": "Two cases pass on a sequence the real Hub does not produce while an answer is pending, and the comment on answeredBefore says one rule covers both cards. The next editor will trust a cross-tab grace that the real Hub does not trigger.",
  "suggested_fix": "Make hubConfirm answer session-busy while the first answer is pending and payload-conflict only after the machine's receipt, and give the level confirm its real stale-reference. Then either drop the payload-conflict exception or state when it can occur.",
  "evidence": "Read at 90d9873db, not executed. src/hub/remote-v2/index.ts:218 (idleFence before every session route but open), src/hub/remote-v2/config.ts:35 (consumed: payload-conflict), src/hub/remote-v2/session-operations.ts:45 (consumed: stale-reference). settings.tsx:114-115 (answeredBefore). remote-settings-hub.tsx:67 (the comment) and :89. save-chain cases :74 and :158 use the payload-conflict answer right after the first one.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 89,
  "quote": "if (operation.answered) return refusal(409, 'payload-conflict');",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 89
  },
  "dedupe_key": "mock-hub-second-answer-order-differs-from-real-hub",
  "global_id": "2026-12-21-branch-origin-main#review-highload-w1:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. idleFence runs before both confirm routes (index.ts:218), so a second answer meets session-busy while the first is pending; payload-conflict appears only afterwards and only on the configuration route (config.ts:35), and the command route answers stale-reference (session-operations.ts:45). The mock's comment that one rule covers both cards is the branch's own. The round-6 judge noted the same order under review-ui-ux-w1:UX-301. Matching the mock to the real order may leave the answeredBefore exception without a case; decide its place in the same change."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Part E: a poison queue head with no dead-letter path. When the Hub delivers a queued configuration change, it marks the head as claimed (queue.ts:66, admissionCommandId). If the machine then refuses that admission, nothing moves the item on either side. On the host, admitQueued changes item.state only for applied or admitted, and applyConfig touches the queue only in its applied branch (host.ts:748-753). The refusal is remembered under the item's operation id (host.ts:754), so any later admission returns the old refusal (host.ts:1314). On the Hub, this round's code settles row.pending, but releaseQueuedAttempt returns at once for a session-scope command (queue-retry.ts:11-13), so admissionCommandId is never cleared. The drain then skips the head (queue.ts:18), and DELETE is refused because the item is claimed (session-operations.ts:32). Deny of the card such an admission raises has the same result: host.ts:1107-1120 drops the card and never touches the queue item. A card left to expire has it too, because the Hub refuses the late answer (config.ts:36) and nothing else ends the item.",
  "impact": "Trigger 1: a routing or model change is suspended in the queue (takeover, serve restart, or an earlier queued change moved the config version). The operator reauthorizes it, the replay asks for a card again, and the operator presses Deny or lets the card expire. Trigger 2: the replay needs the forced level, which the owner decided is refused (candidate-unavailable). host.test.ts:906-937 pins that exact flow and then has the operator drop the refused item, but it does so with host.apply directly. Through the Hub the same removal is a 409. Outcome: the item stays queued. On the host every configuration change and lowered reasoning or model command is refused busy (host.ts:719, :92), and a new turn is refused busy while an item is queued (host.ts:1092). On the Hub everything behind the head stays undelivered. Release plus takeover does not help: the item becomes suspended, a well-formed suspended item can only be reauthorized, and trigger 2 is refused again. The remedy the owner decision relies on, re-issuing the change from the panel, is itself refused busy. Before this round a refusal or Deny here held the pending slot instead, so this is the part of root G that is left, not a new trigger.",
  "suggested_fix": "Give a refused queued configuration admission a terminal state. On the host, when applyConfig(queued) is rejected, and on Deny or expiry of a card whose operation is still a queued item, set the item to rejected, bump the item, queue and session versions, and emit queue-changed with session-state. Independently, make the Hub robust: clear admissionCommandId when a session-scope admission gets a known non-application, or let DELETE accept a queued head whose admission command is terminal without application. The Hub half alone must not re-deliver the item automatically, because the host answers the remembered refusal. Add real Hub, bridge and host cases to bridge.refusal.network.test.ts: a reauthorized switch refused candidate-unavailable, and a reauthorized routing change whose card is denied. After each, assert the queue has no live item, a config change applies and a turn runs.",
  "evidence": "Read at 90d9873db, not executed. Host: host.ts:671-767 (applyConfig), :1107-1131 (Deny and Allow once), :1306-1345 (admitQueued), :92, :719, :1092, :1314, :1477-1481 (takeover suspends). Hub: queue.ts:18 and :66, queue-retry.ts:11-13, events.ts:162 (a queue event carries the claim forward), :273 and :328-335, session-operations.ts:22-32, config.ts:36. Panel: work.tsx:706-707 offers Remove for the queued item, which the Hub answers 409 Claimed or suspended item cannot be edited. bridge.queue.network.test.ts:103-104 shows that a reauthorized routing change raises a card at admission; that case allows it. No case in bridge.refusal.network.test.ts refuses or denies a queued admission: its Deny case and its refusals are for changes sent directly.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 1342,
  "quote": "if (item.state === \"queued\" && (receipt.status === \"applied\" || receipt.status === \"admitted\"))",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 1342
  },
  "dedupe_key": "refused-queued-config-admission-poisons-queue-head",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1342 (admitQueued: a rejected admission leaves the item queued)",
    "src/session/host.ts:713-727 with queued=true (candidate-unavailable, level-only policy-changed and stale-version refusals of a queued item)",
    "src/session/host.ts:1107-1120 (Deny of the card a queued admission raised)",
    "src/session/host.ts:1128-1131 (Allow once for a queued item, refused by applyConfig)",
    "src/session/host.ts:1101-1105 (an expired card of a queued item)",
    "src/hub/remote-v2/queue-retry.ts:13 (claim release only for run-scoped admissions)",
    "src/hub/remote-v2/queue.ts:18 (the drain skips a claimed head)",
    "src/hub/remote-v2/session-operations.ts:32 (DELETE refuses a claimed head)",
    "checked, not a member: src/session/host.ts:637-652 (a message admission refused after selection suspends its item or keeps it for retry)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all admissionCommandId src apps` (12 matches, one deleter: queue-retry.ts:32) and `keryx ctx rg -n --all` for writes of a rejected state and for suspended in src/session and src/hub/remote-v2 without tests (17 matches; no writer of a rejected queue item in the host). Every refusal of applyConfig, admitQueued and confirm-command was then read for a queued item."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe C2c (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t C2c, 90d9873db, nothing injected): a routing change queued behind a turn, suspended by a takeover, reauthorized, card answered Deny. Head item stays config/queued with admissionCommandId set on the Hub and queued on the host; pending slot free. DELETE 409 stale-version 'Claimed or suspended item cannot be edited'; PUT /config accepted by the Hub, then rejected/busy by the host; a new message queues behind the item and never runs (provider requests 1->1), unchanged 66 s later. After release and takeover the item is suspended: a new turn runs, DELETE is still 409, a new configuration change is still rejected/busy. Reauthorizing again and answering Allow once applies it and clears the block. Probe C2b (nothing injected): a queued model switch reauthorized with a stored level the new model does not publish: refused candidate-unavailable, command not-applied/invalid-arguments, the same stuck state; a second reauthorization is refused again. Probe C2f: the same card left to expire (decision limit set to 2.5 s): a late Allow once is 409 approval-expired, then the same stuck head; identical at 8e80b9b8e. At 8e80b9b8e the same steps leave the pending slot held instead (all mutations 409 session-busy). ",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. After the refusal the item stays queued with admissionCommandId set, so it neither drains nor can be removed. The older comments (queue.ts:70-75, events.ts:268-270, queue-retry.ts:33) leave the item's end to a machine event, and the machine never emits one for this case. protocol.md:169 says a queued operation rejected at application stays visible with a reason, and the Hub already accepts item state rejected (events.ts:122). So ending the item on the host is the consistent fix. Clearing only the Hub's claim would redeliver the same refused change. host.test.ts:906-937, added by this branch, pins that the refused item stays queued and must change with the fix."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-002",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Part 0: the session's single pending slot is still held after refusals that precede every effect. knownRefusal treats a receipt without errorCode as an unknown effect, and its doc says so. But the shape of the receipt, not its effect, decides this. opReceipt builds a TurnReceipt for submit-message and a SessionOperationReceipt for edit-queue, remove-queue and reauthorize-queue (host.ts:329-342); neither type has errorCode. Every rejection of those kinds is a guard: authorized() at host.ts:1034, the submit-message checks at :1062-1068, the queue mutation guards at :1136-1172, and admitQueued's rejected() at :1310-1323. None follows an effect. Each reaches the Hub as not-applied with recovery-required, and row.pending stays for good.",
  "impact": "Trigger: the operator removes, edits or reauthorizes a queue item, or sends a message to be queued, while the running turn changes state (it ends or pauses). The Hub authorizes the command against version N. The host has already moved to N+1, or moves before the command is applied, and authorized() requires the exact version (host.ts:350), so the host answers forbidden. Outcome: every later mutation of that session is refused 409 session-busy, including messages, configuration, queue removal, controller renewal and close. The previous round's execution showed that such a held slot survives the expiry, a bridge restart and a Hub restart. The window is about one Hub round trip per command, so it is occasional, but it needs no fault and falls when operators act on the queue. The mechanism predates the branch; it is the member of the class this round's fix leaves out by rule.",
  "suggested_fix": "Decide by command kind and status, as knownRefusal already does for a ConfigReceipt. For submit-message, edit-queue, remove-queue and reauthorize-queue, and for a rejected receipt from admitQueued on a change-config command, map a rejected status to a settling code: stale-version for the version guards, scope-denied for forbidden, session-busy for busy. Keep recovery-required for a receipt whose own status is recovery-required, and for close and resume, where a rejection can follow work. Correct the doc sentence about receipts without a code. Add unit rows for each kind and one real case: a queue removal whose session version moves between the Hub's authorization and host.apply.",
  "evidence": "Read at 90d9873db, not executed. refusal.ts:29-30 (doc) and :38. host.ts:329-342 (opReceipt), :346-352 (authorized), :1034, :1062-1068, :1133-1172, :1306-1319. bridge.ts:801-846: for a session-scope command there is no local version check between the Hub's authorization and host.apply; the check at :791 is for run scope only. index.ts:366 (the Hub authorizes on its own row version). events.ts:264-266 and :328-335 (held for recovery-required). delivery.ts:13 (expiry skips a non-pending command). guards.ts:31 through index.ts:218 (session-busy). Persistence of a held slot: execution evidence in prior finding review-highload-w2:F-001.",
  "confidence": "medium",
  "file": "src/session/refusal.ts",
  "line": 38,
  "quote": "if (!(\"errorCode\" in receipt) || receipt.errorCode === null) return \"recovery-required\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 38
  },
  "dedupe_key": "codeless-pre-effect-refusal-holds-hub-slot",
  "class_scope": {
   "sites": [
    "src/session/refusal.ts:38 (the rule: no errorCode means unknown effect)",
    "src/session/host.ts:1034 (authorized fails: submit-message and the three queue mutations)",
    "src/session/host.ts:1035, :1058, :1059 (selection in progress, closed or sealed session, same kinds)",
    "src/session/host.ts:1062 and :1063-1067 (submit-message stale, busy or queue limit)",
    "src/session/host.ts:1136-1137, :1140, :1146, :1152-1153, :1172 (queue mutation guards)",
    "src/session/host.ts:1310-1319 and :1323 (admitQueued guard refusals for a queued configuration)",
    "correctly held, not members: src/session/host.ts:1045, :1048, :1158, :1169 (status recovery-required) and :1054 (a resume refused after it began)"
   ],
   "enumeration_method": "Read opReceipt for the receipt type of each operation kind, then every rejected return in apply, the queue mutation block and admitQueued (host.ts:1030-1186 and :1306-1345), and classed each as before or after the first effect. The bridge has one caller of knownRefusal, bridge.ts:846."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P2 (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t P2, real Hub + MachineBridge + native host at 90d9873db; only the timing is injected: the turn ends after the real Hub authorization and before host.apply). remove-queue, edit-queue and reauthorize-queue each: request 200 pending, host session version moved (4->5, 4->5, 9->10), operation rejected/forbidden, command not-applied/recovery-required, queue item unchanged, pending slot held, PUT /config and controller release 409 session-busy. With V7_LONG=1 the remove-queue slot was still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Probe P3: a submit-message refused after the session version moved: request 200 queued, command not-applied/recovery-required, operation 'recovery-required', provider requests unchanged, queue empty, slot held 67 s later and after a bridge reconnect, Hub restart and bridge restart. Probe P4, nothing injected: a message sent 0-5 ms around the end of a turn, up to 12 rounds in 8 sessions, left the slot held in 8 of 8 sessions (8 of 48 accepted messages) at 90d9873db and in 7 of 8 at 792e97a96. Probe C2d: admitQueued's own refusal (the host's connected flag forced false between grant and admission): change-config not-applied/recovery-required, slot held, head claimed. All reproduce at 792e97a96 as well. The session close call was not sent.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. knownRefusal returns recovery-required for a receipt that carries no errorCode (refusal.ts:38), yet the host refuses submit-message and queue mutations before any effect (host.ts:1034-1068, 1133-1172). The base rule at 792e97a96 kept every other refusal fenced because its effect is unknown, and that reason does not cover these. The comment in refusal.ts is the branch's own and is no prior intent. Fix limit: the two recovery-required statuses (host.ts:1158, :1169) and the close and resume refusals must keep the fence."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-003",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Part F: a release signal that is valid once and then rejected on every retry. The Hub accepts a settled refusal only when the version the machine observed equals the Hub's current one. The machine stores the receipt with the version at the time of the refusal and re-sends it unchanged for a redelivered command (bridge.ts:610-614). After a reconnect the machine replays its session events before it takes commands (bridge.ts:213-237). If the session version moved in between, the Hub's row is already ahead when the old receipt arrives, and it is refused stale-reference. The Hub redelivers and gets the same receipt until the command's 60 s expiry. Expiry then marks the delivered command unknown and leaves the slot held (delivery.ts:14-15 and :22).",
  "impact": "Trigger: a change is refused busy while a turn runs, the case this round's trigger E pins (Allow once after a turn started), or a reasoning command sent behind a running turn. The socket drops, or the Hub restarts, before the Hub commits the receipt. The running turn then ends, or pauses at its next action because the machine is disconnected (host.ts:368), which moves the version. Outcome: the refusal that proved nothing applied never settles the slot. Its operation reads recovery-required, and every later mutation of the session is 409 session-busy. The window is the time between the host's refusal and the Hub's commit, but a Hub restart with turns running opens it for every session at once. On an idle session the version does not move and the replayed receipt settles correctly.",
  "suggested_fix": "For a known non-application accept an observed version at or below the row's version. The refusal applied nothing, so a newer projection cannot contradict it, and the commandId match already ties the receipt to the pending command. Keep refusing a receipt that is ahead of the projection: it is redelivered after the events arrive. Keep the exact match for applied receipts at events.ts:344. Add a case that restarts the Hub between the host's refusal and the Hub's commit while a turn is running, lets the turn end, and asserts the slot is free after the reconnect.",
  "evidence": "Read at 90d9873db, not executed. events.ts:328-335; git blame gives 5e6e33e7f for the guard, so it predates the branch. bridge.ts:842-848 (receipt stored with actual.version, then sent), :610-614 (replay of the stored receipt), :213-237 (events first, then commands). index.ts:98-110 (redelivery while the command is pending) and :495-505 (a refused frame is not acknowledged, and stale-reference does not close the socket). commands.ts:8 (60 s expiry). delivery.ts:8-22. host.ts:322 and :368 (each state change moves the version). bridge.refusal.network.test.ts has no restartHub or bridge restart, so no case covers a reconnect after a refusal.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 332,
  "quote": "frame.payload.observedSessionVersion !== row.record.version)) fail(409, \"stale-reference\", \"Rejection requires the same applied session projection\");",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 332
  },
  "dedupe_key": "settled-refusal-stale-after-reconnect-holds-slot",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:332 (session-command receipts: both rejected and known not-applied)",
    "src/lib/hub-machine/bridge.ts:613 (the stored receipt is re-sent unchanged)",
    "src/hub/remote-v2/delivery.ts:15 and :22 (expiry of a delivered command keeps the slot)",
    "checked, not a member: src/hub/remote-v2/events.ts:344 (an applied receipt; the session-state path at :42-46 can also release it)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all` for observedSessionVersion and for the receipt senders in src/hub/remote-v2 and src/lib/hub-machine without tests (62 matches). The Hub compares a receipt's observed version with the row in two places, events.ts:332 and :344; both were read, with every release path of row.pending."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w2:F-003",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe C3c (90d9873db; injected: the socket closes instead of sending the first receipt). Allow once is refused busy because a turn started, the receipt is lost, the turn ends (session version 3->4), the machine reconnects. The re-sent receipt is refused by the Hub with stale-reference; 12 s later the command is still pending. Past 60 s: 4 re-sends (3 in the Hub-restart variant), none accepted, command 'unknown', slot held, baselineVerified false, PUT /config and release 409 session-busy. In the reconnect variant it is also held after a further reconnect, a Hub restart and a bridge restart. Control C3b: the same loss on an idle session, version unmoved, settles on the re-send and frees the slot. Baseline: commandReceipt is byte-identical at 792e97a96, and probe C3d (a message the machine rejects before starting it, receipt lost, turn ends) gives the same stale-reference and held slot at 792e97a96 and 90d9873db; with the version unmoved it settles at both. The C3c refusal itself never reached the guard at 792e97a96: it was recovery-required there and held the slot anyway. ",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. events.ts:332 requires the observed version to equal the row's version. The guard (5e6e33e7f) says a rejection needs the same applied projection and gives no further reason. The bridge replays events before commands and resends the stored receipt unchanged (bridge.ts:205-240, 610-614), so a later event makes a true refusal unacceptable for good. closure.ts:23 and :31 already accept observedSessionVersion <= the row's version. The suggested <= follows that sibling, as long as a receipt ahead of the projection and an applied receipt keep the strict check."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-004",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Counterpart mismatch: the producer now allows a removal its only panel surface blocks. The round lets the Hub and the host DELETE a suspended misfiled item, and makes the Hub refuse its reauthorization with 'A misfiled queue item cannot be reauthorized; remove it'. The queue panel enables Remove only for a queued item and offers Reauthorize for every suspended one. So on exactly this item the enabled action is always refused, and the action the refusal names is disabled.",
  "impact": "Trigger: a session whose suspended queue item is misfiled (an older machine queued a reasoning, model or routing command, then its serve restarted or control was taken over). The operator opens the queue in the Hub panel. Outcome: Reauthorize answers 409 'remove it', and Remove cannot be pressed. The item keeps fencing the queue and keeps configuration changes refused busy. The owner's decision to allow the removal is reachable only by calling the HTTP route directly.",
  "suggested_fix": "Enable Remove for a suspended item the Hub would accept. The page item carries no misfiled mark, so either add one to the queue projection from misfiledQueueRow and use it to enable Remove and hide Reauthorize, or, with no protocol change, enable Remove for a suspended config item and show the Hub's refusal when the item is well-formed. Add a panel case for a suspended misfiled item.",
  "evidence": "Read at 90d9873db, not executed. work.tsx:706-707 (allowed), :752-766 (Remove uses it), :786-815 (Reauthorize for every suspended item). session-operations.ts:22-32 (Hub rules). work.tsx is not in slice-02, and a search of both slices for it gave no match, so the round did not change it. A search of apps/hub-web/tests for suspended gives one queue-panel case (remote.case.tsx:251, the reauthorization of a suspended item) and none for removing one.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 707,
  "quote": "control.active && item.state === \"queued\" && !stale && !action.isPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 707
  },
  "dedupe_key": "hub-panel-remove-disabled-for-suspended-misfiled-item",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:707 (Remove needs a queued item)",
    "apps/hub-web/src/features/remote/work.tsx:786-815 (Reauthorize offered for every suspended item)",
    "src/hub/remote-v2/session-operations.ts:26 and :31-32 (the Hub's rules)",
    "src/session/commands/terminal-adapter.ts:304 (the other in-repo sender of remove-queue; it applies on the host directly, not through the Hub)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"QueueRemove|/queue/|remove-queue\" src apps` without tests, generated files and JSON (19 matches, each classed). work.tsx is the only in-repo sender of the Hub's queue DELETE."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w2:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The panel offers Remove only for state queued (work.tsx:706), while the Hub and the host now accept DELETE of a suspended misfiled item. The state check dates from the first queue UI (c82fe19e4) and gives no reason. protocol.md:169 allows removal only of a queued, unclaimed item, but the owner's round-6 decision made this the exception, and recovery-runbook.md:177 already says a suspended item is reauthorized or removed. The panel is the last place that does not follow the decision. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-005",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Pattern Part G: a new Hub behaviour sent to consumers that do not have it. Misfiled items come from machine releases before the RR-201 fix. The Hub now accepts DELETE of a suspended one and sends remove-queue to whatever release the machine runs. Every release before this commit refuses remove-queue of a suspended item as forbidden, in a SessionOperationReceipt without errorCode, and its bridge reports that as recovery-required. The Hub then keeps the pending slot. At the previous head the Hub answered 409 and sent nothing.",
  "impact": "Trigger: the Hub is upgraded first, a still-old machine holds a suspended misfiled item, and a client sends the DELETE the Hub now recommends. Outcome: the item stays, and the session's slot is held for good. The session was already fenced for configuration changes and queued work; it now also refuses messages, controller renewal and claim, and close, and upgrading the machine afterwards does not free the slot. Today this needs a direct HTTP call, because the panel disables Remove (F-004); fixing F-004 makes it one click.",
  "suggested_fix": "Settle on proof the old machine already sends. Its host emits a rejected operation-receipt event for the removal, and a rejected remove-queue changed nothing, so the Hub can release the slot for a remove-queue command that gets not-applied, whatever its code. That also covers the remove part of F-002 for older machines. Otherwise gate the DELETE on the machine's release and answer that the machine must be updated first. Add a fake-peer case in queue-replacement.network.test.ts: the peer answers the removal with not-applied and recovery-required, and the session still takes the next mutation.",
  "evidence": "Read, not executed. Old host guard: `git log -L1146,1146:src/session/host.ts` shows that remove-queue refused any item that is not queued from 5e6e33e7f until 90d9873db. Old bridge: `git log -L38,46:src/lib/hub-machine/bridge.ts 8e80b9b8e` shows knownRefusal from 5e6e33e7f returning recovery-required when the receipt has no errorCode. Previous Hub rule: the removed line in `git show 90d9873db` for session-operations.ts refused any item that is not queued with 409 before sending. Slot retention: events.ts:264-266 and :328-335.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 31,
  "quote": "const removableMisfiled = method === \"DELETE\" && q.item.state === \"suspended\" && misfiledQueueRow(q);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 31
  },
  "dedupe_key": "suspended-misfiled-delete-wedges-older-machine",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/session-operations.ts:31-32 (the one new command shape the Hub sends to older machines)",
    "checked, not a member: src/hub/remote-v2/session-operations.ts:26 (the reauthorize refusal is answered at the Hub and nothing is sent)"
   ],
   "enumeration_method": "Read the whole Hub production diff of 90d9873db (session-operations.ts is its only Hub production file) and listed each request whose outcome changed from refused to forwarded: one, the DELETE of a suspended misfiled item."
  },
  "global_id": "2026-12-21-branch-origin-main#review-highload-w2:F-005",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P1 with the Hub at 90d9873db and the whole machine side (MachineBridge, ledger, native host) imported from 792e97a96 (cross.verify7b.network.test.ts): DELETE of the suspended misfiled item 200 pending -> operation rejected/forbidden -> command not-applied/recovery-required, item still suspended, slot held by remove-queue, PUT /config and release 409 session-busy; still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Same result with the machine at 8e80b9b8e (immediately and after a reconnect), where a new message was 409 session-busy too. Controls: both sides at 90d9873db, the same DELETE is applied and the slot is free; both sides at 8e80b9b8e, the Hub answers 409 stale-version itself and takes no slot. Not run: the machine upgraded afterwards on the same state; claim and close calls.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading: the Hub accepts the DELETE without knowing what the machine supports (session-operations.ts:31), and an older host refuses it as not-applied with recovery-required, which keeps the fence. Hub first, machine later is a pairing round 5 recorded as supported. The older rule that such a receipt keeps the fence (events.ts:257-263, owner-verification.ru.md:203) rests on an unknown effect, and a refused remove-queue has a known one: every rejection in that branch comes before the item is touched. Settling not-applied for remove-queue only is therefore sound; widening it to other kinds would break that rule. Land it with the panel's Remove fix, which makes this path easy to reach. The four reports differ in severity (minor and major); flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-701",
  "reviewer": "review-layout",
  "severity": "minor",
  "problem": "Outside the layout lens (owner: review-frontend or review-ui-ux). Residual of review-frontend-w3:FE6-001. The panel now takes the cause from the outcome's errorCode, which is right, but the copy for busy was not changed. The host answers busy for a running turn and also for any queued or suspended queue item. Both busy texts, in en and ru, name only a running turn and tell the operator to ask again once the session is idle. The new doc comment on LevelCause itself says busy means a run or a queue head is in the way. Before this round an idle session with a busy refusal got the cause-free text; now it gets a wrong cause.",
  "impact": "Trigger: an idle session whose host queue holds a queued or suspended item (for example after a takeover or a serve restart), and the operator sends a level. Outcome: the panel says a session running a turn refuses it and to request it again once the session is idle. The session is already idle, so each retry is refused the same way, and nothing points to the queue item that has to be reauthorized or removed. Nothing persisted is wrong. Rated minor, as the same class was in round 6.",
  "suggested_fix": "Reword levelRefused and levelFailedAfterConfig in en and ru to cover both causes, for example: 'The session did not take the level: a turn is running or its queue holds an item. Request it again once the turn ends and the queue is clear.' Update BUSY_REFUSAL and BUSY_AFTER_CONFIG in the two case files; the case named 'busy on an idle session (a queue head is in the way)' currently pins the misleading text.",
  "evidence": "Read at 90d9873db, not executed. src/session/host.ts:719-721 rejects with reason busy when active is defined or pendingQueueCount() > 0; host.ts:92 counts queued and suspended items; host.ts:39 and src/session/refusal.ts refusalErrorCode map it to errorCode busy; host.ts:1249-1260 lowers the reasoning command through applyConfig. The Hub does not refuse it earlier: src/hub/remote-v2/session-operations.ts:74-87 uses the backlog only for workspace commands. Panel: settings.tsx:39 (comment), :69 (copy keys), :71-72 (levelCauseOf), :353 (render). Copy: levelRefused and levelFailedAfterConfig in apps/hub-web/src/i18n/remote.en.ts and remote.ru.ts, unchanged in slice-01. Test: apps/hub-web/tests/remote-settings-reasoning.case.tsx:266-268 asserts the running-turn copy on an idle record.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "busy: ['levelRefused', 'levelFailedAfterConfig'], changed: ['levelRefusedChanged', 'levelFailedAfterConfigChanged']",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 69
  },
  "dedupe_key": "busy-level-refusal-copy-names-only-running-turn",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:69 (both busy copy keys)",
    "apps/hub-web/src/i18n/remote.en.ts levelRefused and levelFailedAfterConfig",
    "apps/hub-web/src/i18n/remote.ru.ts levelRefused and levelFailedAfterConfig",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:266-268 (pins the text on an idle session)"
   ],
   "enumeration_method": "Read LEVEL_FAILURE_COPY, the only map from a level cause to copy in settings.tsx, and both locale files in slice-01; read the errorCode case table in remote-settings-reasoning.case.tsx."
  },
  "global_id": "2026-12-21-branch-origin-main#review-layout-w1:LY-701",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-703",
  "reviewer": "review-layout",
  "severity": "minor",
  "problem": "Outside the layout lens (owner: review-architecture). The rewritten comment on READ_ANSWER_MS says that for a delivered command the machine never answers, the Hub applies no deadline. The Hub code does apply one. expirePendingCommands skips a non-control command only when its status is no longer pending. The Hub sets deliveredAt on delivery and leaves the status pending until a receipt arrives, and the bridge sends no interim received receipt for a session command. At the 60 s expiry the Hub therefore marks the command unknown and fails the operation with 409 recovery-required. Only the last clause is true: the session's slot stays held, because row.pending is kept in that branch.",
  "impact": "No wrong behaviour: the timer and the Hub's failure end the read at about the same time. The cost is on the next editor, who will believe the client timer is the only thing that ends a delivered, unanswered read and will keep the copied constant and its drift test for that reason. In fact the operation's own failure also ends it through observed.error.",
  "suggested_fix": "Correct the sentence: for a delivered command with no receipt, the Hub fails the operation with recovery-required at the same deadline and keeps the session's slot; the timer covers a panel that has not read that failure yet.",
  "evidence": "Read at 90d9873db, not executed. src/hub/remote-v2/delivery.ts:13 (skip only when status is not pending), :14-15 (deliveredAt gives status unknown), :18 (operation 409 recovery-required), :22 (row.pending kept when delivered). index.ts:106-107 sets deliveredAt and deliveryEpoch on delivery; index.ts:97 runs the expiry. src/lib/hub-machine/bridge.ts:846-848 sends the session-command receipt only after the host's apply; a search for a received status in bridge.ts and events.ts found only run events and ledger phases. reasoning-in-force.ts:69 and :84: observed.error ends the read. The round-6 premise judge stated the same fact on review-architecture-w1:F-002.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 11,
  "quote": " * undelivered command itself, and the operation read then ends the read; for a delivered command the machine never answers",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 11
  },
  "dedupe_key": "read-answer-ms-comment-denies-hub-expiry-of-delivered-command",
  "global_id": "2026-12-21-branch-origin-main#review-layout-w1:LY-703",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The comment says nothing on the Hub changes a delivered, unanswered command at its deadline. delivery.ts:9-22 does: it marks the command unknown and fails its operation with recovery-required, and only the slot stays held. The project's rule rates a stale or contradicting comment minor (solid-principles.mdc, Review severities). settings.tsx:59 repeats the claim, so correct both."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-001",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "The sibling that round-6 review-frontend-w1:F-601 named is still live. After an accepted Allow once on a level card, the Hub leaves the `reasoning` operation at confirmation-required until the machine reports, and the confirm command holds the session's single pending slot. levelHolds counts only `queued`, so `sending` is false and Save is enabled with the pick still set. The panel already knows the card was answered (`answered`, set by onSent at :355), but levelHolds does not read it. F-601's suggested fix asked for this explicitly; T24 closed F-601 without naming this half.",
  "impact": "Trigger: a level-only save on a metered session, Allow once accepted, then Save pressed again before the machine's outcome arrives. That is normally one round trip, and up to the 60 s command deadline when the machine is slow or offline. The second `reasoning` invoke gets 409 session-busy and replaces level.data, so the first operation is no longer followed. The panel says 'The session did not take the level.' while the level applies, and the pick is not cleared. Nothing persisted is wrong and a resend is harmless.",
  "suggested_fix": "Also hold Save while the level receipt is confirmation-required, its confirmationId is in `answered`, and cardLive(card, record, true) holds. Extend the case 'a level card answered Allow is followed until the level applies': after allowOnce and idle, expect Save to be disabled and a second click to send no second invoke.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:186 (levelHolds), :196 (retryPending needs afterConfig, so a level-only save gets no retry), :197-198 (sending, saving), :339 (Save gate), :288 and :353 (levelFailed copy). src/hub/remote-v2/session-operations.ts:53-61 (confirm leaves the original operation unmoved), commands.ts:16 (row.pending set, session version not moved, so `stale` stays false), index.ts:218 (idleFence runs before the routes). Tests: save-chain.case.tsx:387 pins Save only for a queued invoke; :406 and :636 never assert Save between the answer and the outcome. After a chained save the config version has moved, so `stale` disables Save; only the level-only save is exposed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 186,
  "quote": "const levelHolds = chain?.phase === 'sent' && levelReceipt?.status === 'queued' && !levelObserved.error;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 186
  },
  "dedupe_key": "hub-panel-save-while-answered-level-card-holds-slot",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:186",
    "apps/hub-web/src/features/remote/settings.tsx:143",
    "apps/hub-web/src/features/remote/settings.tsx:187"
   ],
   "enumeration_method": "Every place in Settings that decides from a card's state whether an operation is still in progress: :143 levelSettled counts `answered` (fixed), :187 and :197 cover the config card through chain.phase waiting, :186 levelHolds does not count it (this finding). A config-only save without a chain is review-highload-w2:F-002, left unchanged by the coordinator."
  },
  "global_id": "2026-12-21-branch-origin-main#review-logic-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "State (c) of review-highload-w1:F-001. tests/verify-r7-panel.case.tsx '3c': after an accepted Allow once on the level card Save is enabled with the pick 'high'; the second press sends a second reasoning invoke, refused session-busy; the first level then applies and the panel shows 'The session did not take the level.' with the pick kept. Real Hub, verify-r7-slot.network.test.ts '3c': after the accepted answer the operation reads confirmation-required, row.pending is true, the session version is unmoved and a second invoke gets 409 session-busy.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelHolds covers only queued (settings.tsx:186) and sending has no term for a configuration-only save (:197), so Save can send a change the Hub answers session-busy. The sibling model picker holds on queued (session-workspace.tsx:167-172), so the fix makes the two agree. The configuration-only part was left open in round 7 for Apply at idle; that was the coordinator's reason, not an owner's decision, and it does not cover the time before the machine answers. r7a showed the version moves once the host queues the change, so a hold tied to the unchanged version ends by itself. Confirmed by execution (r7a). Reported as major once and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-003",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "pickHasNoCommand does not exclude a configuration fault. With a fault, storedUnpublished is false by definition (:174), so carriedOnly is false and sendsLevel is true. A forced pick on a session without a `reasoning` command, which travels in the change once the fault is gone, then triggers the UX-302 alert.",
  "impact": "Trigger: no `reasoning` command, a changed model that needs a forced pick, a pick made, then a routing fault such as a fallback outside the candidates or a digest that moved. Next to the fault notice the panel says 'the level cannot be sent with this change. Choose Keep current to save.' Keep current does not enable Save while the fault stands, and once the fault clears the pick is required again. The advice is wrong, but Save is blocked either way.",
  "suggested_fix": "Add `&& fault === null`, as pickUnavailable and storedUnpublished already have. Add a case with a forced pick, no command and a routing fault that asserts only the fault notice shows.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:170, :174-175, :178-179, :182, :297-301, :338.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 297,
  "quote": "const pickHasNoCommand = pick !== null && sendsLevel && noCommand && !pickUnavailable;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 297
  },
  "dedupe_key": "panel-no-command-alert-under-config-fault",
  "global_id": "2026-12-21-branch-origin-main#review-logic-w1:F-003",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "tests/verify-r7-panel.case.tsx '5': catalogue without reasoning, baseline switched to local, forced pick high -> Save enabled, no alert. Fallback then set outside the routing set -> two alerts, 'This session takes no reasoning command, so the level cannot be sent with this change. Choose Keep current to save.' and the fallback fault; Save disabled. Choosing Keep current leaves Save disabled with the fault alert. Clearing the fault then leaves Save disabled again with 'Pick a level they offer to save.'",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. pickUnavailable and storedUnpublished both require fault === null, and pickHasNoCommand (settings.tsx:297) does not, so beside a fault it gives advice that cannot enable Save. No reason for the difference is given. The fix makes the three conditions agree."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-004",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "The new comment states a false fact about the Hub. expirePendingCommands expires a command that was delivered and never answered, as long as it is still `pending`. The bridge sends no `received` session receipt, so an unanswered command does stay pending. At expiresAt the Hub sets the operation to 409 recovery-required and keeps row.pending. The comment at settings.tsx:59 makes the same claim ('nothing on the Hub moves it'). The round-6 premise judge had already corrected this point on review-architecture-w1:F-002.",
  "impact": "Maintenance cost. The next editor will take the timer, or the endless config wait, as the only possible end, although the operation read reports recovery-required at the deadline and the chain then ends as follow-failed. No wrong behaviour was found.",
  "suggested_fix": "Say that at the deadline the Hub fails an unanswered command too: command-expired with the slot freed when it was undelivered, recovery-required with the slot kept when it was delivered. Correct settings.tsx:59 in the same way.",
  "evidence": "Read at 90d9873db, not executed. src/hub/remote-v2/delivery.ts:13-18 (`uncertain` = deliveredAt set, deliveryFailure recovery-required) and :22 (slot kept). index.ts:107 sets deliveredAt and leaves status pending. bridge.ts:846 sends only not-applied, admitted or applied; no session-command-receipt with status received was found in bridge.ts.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/reasoning-in-force.ts",
  "line": 12,
  "quote": "the Hub applies no deadline, and this timer frees the panel while the Hub may still hold the session's slot.",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 12
  },
  "dedupe_key": "panel-comment-hub-applies-no-deadline-to-delivered-command",
  "global_id": "2026-12-21-branch-origin-main#review-logic-w1:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The comment says nothing on the Hub changes a delivered, unanswered command at its deadline. delivery.ts:9-22 does: it marks the command unknown and fails its operation with recovery-required, and only the slot stays held. The project's rule rates a stale or contradicting comment minor (solid-principles.mdc, Review severities). settings.tsx:59 repeats the claim, so correct both."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-005",
  "reviewer": "review-logic",
  "severity": "info",
  "problem": "Every error except payload-conflict clears `answered`, including network-error and 5xx, where the Hub may have accepted the answer and only the response was lost. A second press of the same button recovers, because client.ts keeps the idempotency key after such an error and the Hub replays the stored 200.",
  "impact": "Only when the response is lost, the operator does not press again, and the change applies after the card's deadline does the chain end as config-expired for a change that applied. The window is very narrow. The comment at :108-109 accepts a lost connection as bounded by the deadline.",
  "suggested_fix": "Optional: keep the mark on status 0 and 5xx so the grace applies. That needs a separate flag, because `answered` also disables the buttons.",
  "evidence": "Read at 90d9873db, not executed. apps/hub-web/src/api/client.ts:94 and :131 (the key is dropped only below 500); src/hub/remote-v2/index.ts:171 (replay before idleFence). save-chain.case.tsx:684 pins the 500 case.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const answerRefused = (confirmationId: string, error: unknown) =>",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 140
  },
  "global_id": "2026-12-21-branch-origin-main#review-logic-w1:F-005",
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-006",
  "reviewer": "review-logic",
  "severity": "info",
  "problem": "`denied` is recorded in onAnswered, a per-call mutation callback that runs only after the hook's awaited invalidation and is dropped if Confirmation unmounts first. If the refetch already returns the rejected outcome, which carries no card, the callback never runs.",
  "impact": "The operator's own Deny would read 'The session did not take the level.' instead of 'you denied the level change'. Copy only. It needs the machine to reject before the refetch finishes.",
  "suggested_fix": "Let onSent carry the decision, set `denied` there, and clear it in onRefused.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:31 (per-call onSuccess), :354-357; apps/hub-web/src/api/remote-hooks.ts:26-47 (awaited invalidation). The Deny case at save-chain.case.tsx:442 moves the outcome only after the confirm has settled.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 357,
  "quote": "if (decision === 'deny') { const id = chain.id;",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 357
  },
  "global_id": "2026-12-21-branch-origin-main#review-logic-w1:F-006",
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "A refusal or a Deny of a queued configuration change settles the Hub's pending slot but never releases the queue item. The Hub marks the head with admissionCommandId when it delivers the admission (queue.ts:66). Only releaseQueuedAttempt clears that mark, and it returns at once for a command with no run (queue-retry.ts:13), which every change-config admission is. On the host, a rejected applyConfig (host.ts:1324, :1342) and the Deny branch (host.ts:1107-1120) leave the item `queued`; no code path sets an item to `rejected`. So the head stays queued and claimed: drainSessionQueue returns on admissionCommandId (queue.ts:18), and DELETE and PATCH are refused 409 'Claimed or suspended item cannot be edited' (session-operations.ts:32). Before this delta the same case held the whole pending slot; the fix moved the block from the slot to the queue.",
  "impact": "Trigger 1: a queued model or routing switch is suspended (a controller release and takeover, a restart, or another change applying first) and the operator reauthorizes it. The replacement asks for a card again, because confirmedConfigurations holds only the old operation id (bridge.queue.network.test.ts:103-104 shows this through the real bridge). The operator presses Deny. Trigger 2: a queued switch reaches the idle boundary after its candidate became unavailable; the drain does not re-check candidates (queue.ts:56-58) and the host refuses candidate-unavailable. Outcome: the item stays at the head as queued. New messages are queued behind it and never run (sessions.ts:89-94, host.ts:1092), and later config changes are refused busy or queue behind it (host.ts:719-721). The panel shows Remove enabled, and the Hub refuses it. The only way out is to release and retake control, which suspends the item; a well-formed suspended item cannot be removed, only reauthorized. A denied change can then only be allowed, denied again into the same state, or left blocking config changes. With an unavailable candidate the reauthorization is refused again until the candidate returns.",
  "suggested_fix": "Make a pre-effect refusal of a queued config admission terminal for its item. In the host, when admitQueued gets a rejected receipt for a config item, and when Deny answers a card whose original operation is a queued item, set the item to `rejected`, bump its version and the queue version, and emit queue-changed; the protocol, the Hub projection (events.ts:122) and the panel (settings.tsx queueEnd) already know that state. If a refused item must stay for retry instead, clear admissionCommandId on the Hub for a settled change-config admission so DELETE works. Add real Hub, bridge and host cases: reauthorize a queued routing change, Deny its card, then assert the queue is clear and a turn runs; and a queued switch whose candidate disappears before idle.",
  "evidence": "Read at 90d9873db, not executed. queue.ts:18, :56-58, :66; queue-retry.ts:11-13, :32; events.ts:162 (admissionCommandId is carried over on every queue-changed) and :328-335 (slot released); session-operations.ts:32; host.ts:717, :1107-1120, :1126, :1306-1345; `keryx ctx rg 'state = \"(rejected|suspended|removed)\"' src/session/host.ts` (7 hits, none sets rejected). Exits checked: host.ts:1480-1485 (generation change suspends), :998 (close suspends), :1146 (a well-formed suspended item is not removable). bridge.refusal.network.test.ts denies only a direct card (:127-134). The flow journal, line 264, lists 'a refused queued configuration admission end to end' as not verified by T25. Refuted alternatives: the item is not re-delivered with a retry (retryable needs a run id), and the queue-retry comment about keeping the fence 'until an actual suspended event' covers run admissions, not a denied config change.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 1118,
  "quote": "rejected = remember(original, receipt); emit({ kind: \"config-receipt\", receipt });",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1118
  },
  "dedupe_key": "refused-queued-config-admission-leaves-claimed-head",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1107-1120 (Deny of a card raised by a queued config item: item stays queued)",
    "src/session/host.ts:1324 and :1342 (a rejected queued config admission: item stays queued)",
    "src/session/host.ts:1129 (Allow once of a queued item refused busy: item stays queued, still claimed on the Hub)",
    "src/session/host.ts:1332 with :1107-1120 (Deny of a human-confirmed queued workspace command: same item state; its run side was not traced)",
    "src/hub/remote-v2/queue-retry.ts:13 (returns for a command with no run id)",
    "src/hub/remote-v2/queue.ts:18 and :66 (claimed head is never drained again)",
    "src/hub/remote-v2/session-operations.ts:32 (claimed queued item cannot be removed or edited)",
    "src/session/host.ts:648 (a refused message selection suspends its item: correct, not a member)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all admissionCommandId` over src/hub, src/session, src/lib/hub-machine and apps/hub-web/src (12 matches; the same call named a nonexistent `tests` directory, so rg exited 2 after listing them), every writer read; every item.state assignment in host.ts; every return of admitQueued and of the confirm-command branch."
  },
  "global_id": "2026-12-21-branch-origin-main#review-logic-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe C2c (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t C2c, 90d9873db, nothing injected): a routing change queued behind a turn, suspended by a takeover, reauthorized, card answered Deny. Head item stays config/queued with admissionCommandId set on the Hub and queued on the host; pending slot free. DELETE 409 stale-version 'Claimed or suspended item cannot be edited'; PUT /config accepted by the Hub, then rejected/busy by the host; a new message queues behind the item and never runs (provider requests 1->1), unchanged 66 s later. After release and takeover the item is suspended: a new turn runs, DELETE is still 409, a new configuration change is still rejected/busy. Reauthorizing again and answering Allow once applies it and clears the block. Probe C2b (nothing injected): a queued model switch reauthorized with a stored level the new model does not publish: refused candidate-unavailable, command not-applied/invalid-arguments, the same stuck state; a second reauthorization is refused again. At 8e80b9b8e the same steps leave the pending slot held instead (all mutations 409 session-busy). Limit: trigger 2 as worded (a candidate that becomes unavailable while the change waits) was not reproduced; changing the harness's availability table while the change waited had no effect and the change applied. The same candidate-unavailable refusal was reached through reauthorization.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. After the refusal the item stays queued with admissionCommandId set, so it neither drains nor can be removed. The older comments (queue.ts:70-75, events.ts:268-270, queue-retry.ts:33) leave the item's end to a machine event, and the machine never emits one for this case. protocol.md:169 says a queued operation rejected at application stays visible with a reason, and the Hub already accepts item state rejected (events.ts:122). So ending the item on the host is the consistent fix. Clearing only the Hub's claim would redeliver the same refused change. host.test.ts:906-937, added by this branch, pins that the refused item stays queued and must change with the fix."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-002",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The panel cannot use the root F fix. The Hub and the host now accept DELETE of a suspended misfiled item, but the queue card enables Remove only when item.state is 'queued' (work.tsx:706-707). For a suspended item it offers only Reauthorize, which the Hub now always refuses for a misfiled item with 'A misfiled queue item cannot be reauthorized; remove it' (session-operations.ts:26). work.tsx is not in this delta.",
  "impact": "Trigger: an older machine queued a `reasoning`, `model` or routing command as a config item, and a restart, upgrade or takeover suspended it. The operator opens the Hub queue. Remove is disabled, and Reauthorize answers with an instruction to remove the item. The item keeps counting as pending, so every config change and lowered command is refused busy (host.ts:719-721). Only a hand-written API call clears it, which is the block root F was meant to remove.",
  "suggested_fix": "Enable Remove for a suspended item the Hub will let go. The panel cannot tell by itself, because QueueItem carries no request, so have the Hub's queue read model mark it (for example a removable flag computed with misfiledQueueRow), enable Remove from that and hide Reauthorize. A smaller option is to enable Remove on suspended config items and show the Hub's refusal for well-formed ones. Add a panel case for a suspended misfiled item.",
  "evidence": "Read at 90d9873db, not executed. work.tsx:706-707 (allowed), :752-754 (Remove uses allowed), :786-815 (Reauthorize for suspended). session-operations.ts:26 and :31-32. `keryx ctx rg -n 'QueueItem|/queue' apps/hub-web/src` gives four matches in work.tsx and settings.tsx; work.tsx is the only component that mutates the queue. The new root F case in bridge.refusal.network.test.ts:137-153 sends DELETE directly to the Hub. The owner decision ('Разрешить удаление') names the Hub and the host; the round-5 decision says the item is shown in the Hub queue and can be removed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 707,
  "quote": "    control.active && item.state === \"queued\" && !stale && !action.isPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 707
  },
  "dedupe_key": "panel-remove-disabled-for-suspended-misfiled-item",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:706-707 (Remove and Save gate: queued only)",
    "apps/hub-web/src/features/remote/work.tsx:786-815 (Reauthorize offered for every suspended item, misfiled included)",
    "src/hub/remote-v2/session-operations.ts:26 and :31-32 (Hub rule: refuses reauthorize, allows DELETE)",
    "src/session/host.ts:1146 (host rule: allows removal; correct)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all 'QueueItem|/queue' apps/hub-web/src` (4 matches in 2 files, each read) and a search of src/commands, src/tui and src/mcp for a remove-queue client (none)."
  },
  "global_id": "2026-12-21-branch-origin-main#review-logic-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The panel offers Remove only for state queued (work.tsx:706), while the Hub and the host now accept DELETE of a suspended misfiled item. The state check dates from the first queue UI (c82fe19e4) and gives no reason. protocol.md:169 allows removal only of a queued, unclaimed item, but the owner's round-6 decision made this the exception, and recovery-runbook.md:177 already says a suspended item is reauthorized or removed. The panel is the last place that does not follow the decision. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-003",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "knownRefusal returns recovery-required for every receipt with no errorCode, on the ground that its effect is not known. For two shapes that is untrue. A rejected SessionOperationReceipt of edit-queue, remove-queue or reauthorize-queue comes only from guards that run before the item changes (host.ts:1034-1059, :1137, :1140, :1146, :1153, :1172). A rejected TurnReceipt of submit-message comes only from guards or the queue limit (host.ts:1034-1068). Both still hold the Hub's pending slot for good, the root G outcome. This delta also adds a way in: the Hub now forwards DELETE of a suspended misfiled item to any machine, whatever its release (session-operations.ts:31-32).",
  "impact": "Trigger A (new in this delta): a machine still on the previous release, the kind that produced misfiled items, has one suspended, and an API client sends the DELETE the Hub now allows. That host refuses a suspended item as `forbidden` in a SessionOperationReceipt, its bridge answers recovery-required, and the Hub keeps row.pending. Every later mutation, controller renewal included, gets 409 session-busy. Before this delta the Hub refused the DELETE with a harmless 409. The panel does not send this today (F-002); fixing F-002 alone would expose it there. Trigger B (pre-existing): the host counts queued plus suspended items against the 100-item limit (host.ts:92, :1063), while the Hub counts only queued ones (sessions.ts:89-92). With, say, 60 suspended and 40 queued items, a message is forwarded, refused with a TurnReceipt, and the slot is held.",
  "suggested_fix": "In knownRefusal, give a settling code to a rejected receipt of edit-queue, remove-queue, reauthorize-queue and submit-message, mapping `reason` as for a ConfigReceipt where there is one and using session-busy for the queue limit; keep recovery-required for lifecycle kinds. For machines already released, let the Hub settle a not-applied remove-queue itself, or refuse to forward the new DELETE unless the machine's release supports it. Count suspended items in the Hub's message limit. Update refusal.test.ts:56, which pins the current answer for a receipt without a code using a `reasoning` invoke.",
  "evidence": "Read at 90d9873db, not executed. refusal.ts:38; host.ts:329-342 (receipt shapes), :1034-1073, :1133-1186; bridge.ts:843-846; events.ts:264-266 and :328-335; index.ts:218 with guards.ts:31. Previous release: `git show 90d9873db -- src/session/host.ts src/lib/hub-machine/bridge.ts` shows the removed host line refusing any non-queued item as forbidden and the removed knownRefusal returning recovery-required when there is no errorCode; `git show 8e80b9b8e:src/hub/remote-v2/session-operations.ts` shows the Hub refusing that DELETE itself.",
  "confidence": "medium",
  "file": "src/session/refusal.ts",
  "line": 38,
  "quote": "if (!(\"errorCode\" in receipt) || receipt.errorCode === null) return \"recovery-required\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 38
  },
  "dedupe_key": "pre-effect-host-refusal-wedges-hub-pending-slot",
  "class_scope": {
   "sites": [
    "src/session/refusal.ts:38 (SessionOperationReceipt and TurnReceipt refusals: recovery-required)",
    "src/hub/remote-v2/session-operations.ts:31-32 (forwards the new DELETE to any machine release)",
    "src/session/host.ts:1137, :1140, :1146, :1153, :1172 (queue mutation refusals, all before the item changes)",
    "src/session/host.ts:1062 and :1063-1068 (submit-message refusals)",
    "src/session/host.ts:1034, :1035, :1058, :1059 (shared guards, for those kinds)",
    "src/hub/remote-v2/sessions.ts:89-92 (message limit counts queued only) against src/session/host.ts:92 (queued plus suspended)",
    "src/session/commands/handlers.ts:70-75 (stale-catalogue, unknown-command, invalid-arguments, and policy-changed or forbidden guards: pre-effect but coded recovery-required; the Hub checks the same facts at admission, no reachable trigger found)",
    "src/session/host.ts:382 (launchStart policy-changed or workspace-conflict for a workspace command: before the turn starts; its run-side settling was not traced)",
    "src/session/host.ts:1054 and :1237 (resume and lifecycle refusals: effect may be unknown, correctly fenced)"
   ],
   "enumeration_method": "Every opReceipt or rejected receipt in host.apply (host.ts:1030-1305, read whole) crossed with the shape opReceipt gives each operation kind (host.ts:329-342) and with each branch of knownRefusal; the single caller of knownRefusal is bridge.ts:846 (`keryx ctx rg -n knownRefusal src`)."
  },
  "global_id": "2026-12-21-branch-origin-main#review-logic-w2:F-003",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P1 with the Hub at 90d9873db and the whole machine side (MachineBridge, ledger, native host) imported from 792e97a96 (cross.verify7b.network.test.ts): DELETE of the suspended misfiled item 200 pending -> operation rejected/forbidden -> command not-applied/recovery-required, item still suspended, slot held by remove-queue, PUT /config and release 409 session-busy; still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Probe P2 (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t P2, real Hub + MachineBridge + native host at 90d9873db; only the timing is injected: the turn ends after the real Hub authorization and before host.apply). remove-queue, edit-queue and reauthorize-queue each: request 200 pending, host session version moved (4->5, 4->5, 9->10), operation rejected/forbidden, command not-applied/recovery-required, queue item unchanged, pending slot held, PUT /config and controller release 409 session-busy. Probe P5, nothing injected: 100 suspended items, 0 queued, a turn running. The Hub accepts the message (200 queued), the host refuses it, command not-applied/recovery-required, slot held, PUT /config and release 409 session-busy; still held after the turn ended, 67 s later, and after a bridge reconnect, Hub restart and bridge restart. Control: with 100 queued items the Hub itself answers 413 quota-exceeded and takes no slot. Same at 8e80b9b8e and 792e97a96. Limit: the limit probe used 100 suspended items, not the 60 + 40 mix in the finding.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. knownRefusal returns recovery-required for a receipt that carries no errorCode (refusal.ts:38), yet the host refuses submit-message and queue mutations before any effect (host.ts:1034-1068, 1133-1172). The base rule at 792e97a96 kept every other refusal fenced because its effect is unknown, and that reason does not cover these. The comment in refusal.ts is the branch's own and is no prior intent. Fix limit: the two recovery-required statuses (host.ts:1158, :1169) and the close and resume refusals must keep the fence."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-004",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "The doc comment justifies settling an owned control's `forbidden` because it is 'authorized before its effect'. Authorization does precede the effect, but a refusal can still follow one: executeSessionCommand turns any handler failure into `forbidden` (handlers.ts:77-81). questions.answer consumes the waiting question as cancelled and then reports a rejection when its evidence cannot be recorded (user-questions.ts:67-73, :102) or its authority has expired (:89). The rule itself is carried over unchanged from the old bridge code; the new file restates it as proof that no effect can precede.",
  "impact": "The comment is the stated test for adding a code here, and it is wrong for one of its own bullets. Someone adding an owned control or a settling code will copy the reasoning. No harmful outcome was found for the existing case: the question's end is visible in the session, and freeing the slot is the useful result.",
  "suggested_fix": "Say what is true: an owned control's `forbidden` is settled because its target's state is visible in the session, even though a questions.answer refusal can follow the question's cancellation. Or give that late refusal its own outcome.",
  "evidence": "Read at 90d9873db. refusal.ts:28 and :43; handlers.ts:76-81; questions.ts:20-27; user-questions.ts:67-73, :89, :102. Checked and not members: tasks.kill returns not-ok only for an unknown or already finished job (background-job-registry.ts:1115-1121), and demote likewise (:1299-1311).",
  "confidence": "medium",
  "file": "src/session/refusal.ts",
  "line": 28,
  "quote": " * - an owned control's `forbidden`, authorized before its effect.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 28
  },
  "dedupe_key": "owned-control-forbidden-can-follow-effect",
  "global_id": "2026-12-21-branch-origin-main#review-logic-w2:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The wording is older than the branch (bridge.ts at 792e97a96), but it states a fact, not a choice, and the fact is wrong for questions.answer: user-questions.ts:89 cancels the waiting question and then returns rejected, and handlers.ts turns that into forbidden. refusal.ts now offers the sentence as the test for adding a code. The reviewer found no harmful outcome, so correcting the comment is enough and the rule itself can stay."
  },
  "source": "internal"
 },
 {
  "id": "review-performance-w2:F-001",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "This round drops a queue item's stored request when the item is removed. The other terminal transitions still keep it: a direct apply (host.ts:749-750), an admission (host.ts:1342) and the source item of a reauthorize (host.ts:1173, which deletes only the queuedOperations entry). Their request bodies stay in queuedConfigurations, queuedCommands and queuedMessages for the life of the session.",
  "impact": "persist() (host.ts:297-303) serialises these maps in one synchronous atomic write on every emitted event (host.ts:319), so a session that queues many items rewrites every finished request each time. The cost is reasoned, not measured. publicHistory, the receipts and the event log of up to 2000 entries are written in the same body, so the share of these maps may be small.",
  "suggested_fix": "If the state file is ever trimmed, drop an item's stored request in one helper called from every terminal transition. Do not move only the deletes: admitQueued reads the stored request first (host.ts:1309-1312) and answers `rejected` when it is missing, so a replayed admission of a finished item would lose its prior receipt unless that replay is answered from `receipts` before the check.",
  "evidence": "Read at 90d9873db. `keryx ctx rg` for deletes on the five maps over src returned host.ts:1148 and :1149 only. git blame: lines 749-750 and 1173 predate this round; 1148-1149 are from 90d9873db.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1148,
  "quote": "queuedConfigurations.delete(item.queueItemId); queuedCommands.delete(item.queueItemId); queuedMessages.delete(item.queueItemId);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "host-finished-queue-requests-kept-in-persisted-state",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1147-1149 (removed: cleaned up this round)",
    "src/session/host.ts:749-750 (applied directly: kept)",
    "src/session/host.ts:1342 (applied or admitted from the queue: kept)",
    "src/session/host.ts:1173 (reauthorize source: only queuedOperations is deleted)"
   ],
   "enumeration_method": "keryx ctx rg --all for `.delete(` on queuedConfigurations, queuedCommands, queuedMessages, configCommandNames and reauthorizedCommandNames over src (2 matching lines), then each place in host.ts that sets a terminal item.state was read."
  },
  "global_id": "2026-12-21-branch-origin-main#review-performance-w2:F-001",
  "source": "internal"
 },
 {
  "id": "review-performance-w2:F-002",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "Question, outside the performance lens (logic or highload): what frees the queue when the host refuses a well-formed queued config item at admission without suspending it, for example after a candidate became unavailable? host.ts:1342 moves the item only on `applied` or `admitted`, so it stays `queued`. The pending slot now settles, but the Hub row appears to keep admissionCommandId, because the only place that deletes it is the retry path (queue-retry.ts:32).",
  "impact": "If that reading is right, the drain skips the item for good (queue.ts:18), DELETE answers 409 `Claimed or suspended item cannot be edited` (session-operations.ts:32), and the item fences later queue work until something suspends it. Not a regression: before this round the pending slot was held as well.",
  "suggested_fix": "Have the logic or highload reviewer trace or run this case: a queued config change whose candidate becomes unavailable before the idle boundary, then a DELETE of that item. If it is stuck, either the host marks the item rejected on a refused admission, or the Hub clears the claim when it settles a known refusal.",
  "evidence": "Read at 90d9873db, not executed: host.ts:1342-1344, queue.ts:18 and :66, session-operations.ts:32, queue-retry.ts:32, events.ts:264-278 and :328-336. A search for admissionCommandId over src/hub/remote-v2 (tests excluded) found one delete, at queue-retry.ts:32.",
  "confidence": "low",
  "file": "src/hub/remote-v2/queue.ts",
  "line": 18,
  "quote": "if (!head || head.item.state !== \"queued\" || head.admissionCommandId) return;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "refused-queued-config-keeps-admission-claim",
  "global_id": "2026-12-21-branch-origin-main#review-performance-w2:F-002",
  "source": "internal"
 },
 {
  "id": "review-regression-w2:RR-501",
  "reviewer": "review-regression",
  "severity": "major",
  "problem": "The changed queueMutation in src/hub/remote-v2/session-operations.ts (:26, :31-32) makes removal the only way to clear a suspended misfiled item and refuses its reauthorize. QueueRow in hub-web, the only UI client of that route, was not changed. Its Remove button is disabled unless `allowed` holds, and `allowed` requires item.state === \"queued\". For a suspended item the row instead offers Reauthorize (work.tsx:786-815), which for a misfiled item now always answers 409 invalid-arguments. The two halves of the owner decision («Разрешить удаление») are on the Hub and the host, and neither reaches the operator.",
  "impact": "Trigger: a misfiled config item is suspended by a serve restart or by a controller release and takeover, and the operator opens the session's queue in hub-web. Outcome: Remove is greyed out, and Reauthorize fails with the generic text for invalid-arguments, because errorMessage (apps/hub-web/src/api/client.ts:141-161) shows the copy for the code and drops the Hub's message, which is the part that says to remove the item. The item keeps fencing the queue: drainSessionQueue returns at a suspended head, and the host refuses later configuration changes and lowered commands as busy. Only a hand-made DELETE request clears it. The terminal is no way out either: /queue remove selects only queued items (src/session/commands/terminal-adapter.ts:300).",
  "suggested_fix": "Give Remove its own condition in QueueRow: enabled for a queued item as today, and also for a suspended item whose kind is config. The page carries no misfiled flag, so a well-formed suspended config item would get the Hub's existing 409, which changes nothing. If that is not acceptable, have the Hub's queue page say which actions an item takes; that needs a protocol change. Show the Hub's reason when the reauthorize of a misfiled item is refused. Add a hub-web case: a suspended config item, Remove enabled, DELETE sent. Fix RR-502 in the same change, because enabling the button makes RR-502 reachable from the UI.",
  "evidence": "Read at 90d9873db, not executed. work.tsx:706-707 (allowed), :752-766 (Remove, disabled when not allowed, the only DELETE sender in hub-web), :786-815 (Reauthorize for any suspended item). session-operations.ts:26 (409 invalid-arguments, 'A misfiled queue item cannot be reauthorized; remove it') and :31-32 (removal allowed). host.ts:1146 (host side). git log -L on work.tsx:706-707 shows the condition dates from the first queue UI and is not touched in this range. The new real-bridge test (bridge.refusal.network.test.ts, 'r6 root F: a suspended misfiled config item is removable ...') sends DELETE over HTTP and does not go through the UI. In apps/hub-web/tests the only case that renders a suspended queue item is remote.case.tsx:251, which is about reauthorization; none covers removing one.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 706,
  "quote": "  const allowed =\n    control.active && item.state === \"queued\" && !stale && !action.isPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 706
  },
  "dedupe_key": "hub-web-remove-disabled-for-suspended-misfiled-item",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:706-707 and :752-766 (Remove disabled for a suspended item: the defect)",
    "apps/hub-web/src/features/remote/work.tsx:786-815 (Reauthorize offered for a misfiled item, always refused now: the defect's other half)",
    "src/session/commands/terminal-adapter.ts:300 (the terminal selects only queued items, so it cannot remove a suspended one; same shape, pre-existing)",
    "src/hub/remote-v2/session-operations.ts:26 and :31-32 (the Hub rule; correct)",
    "src/session/host.ts:1146 (the host rule; correct)"
   ],
   "enumeration_method": "keryx ctx rg --all for QueueRemove|QueueControls|remove-queue over src and apps (37 matches in 15 files, complete), then for suspended|reauthorize|\"DELETE\"|remove over work.tsx, session-workspace.tsx and sessions.tsx (6 matches, all in work.tsx), and for suspended|reauthorize|QueueItem over apps/desktop/src and apps/desktop/src-tauri (0 matches). The non-test senders of a queue removal are work.tsx and terminal-adapter.ts."
  },
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main#review-regression-w2:RR-501",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The panel offers Remove only for state queued (work.tsx:706), while the Hub and the host now accept DELETE of a suspended misfiled item. The state check dates from the first queue UI (c82fe19e4) and gives no reason. protocol.md:169 allows removal only of a queued, unclaimed item, but the owner's round-6 decision made this the exception, and recovery-runbook.md:177 already says a suspended item is reauthorized or removed. The panel is the last place that does not follow the decision. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-regression-w2:RR-502",
  "reviewer": "review-regression",
  "severity": "major",
  "problem": "The Hub now forwards remove-queue for a suspended misfiled item to whatever machine hosts the session. Misfiled items exist only because a machine from before the RR-201 host fix queued them, so the machine that still holds one is often an older one. Every machine before this commit refuses to remove a suspended item, and its bridge reports that refusal as recovery-required. sessionCommand has already set the session's pending slot by then, and knownNonApplication does not release the slot on recovery-required. This is the wedge the round fixed as root G, reached through the root F fix.",
  "impact": "Trigger: Hub at head, machine on the merge base or on 8e80b9b8e, a misfiled item suspended by a serve restart or a takeover, and a DELETE of it. Outcome: the machine changes nothing, the Hub keeps row.pending, and idleFence answers later session mutations with 409 session-busy. The round-6 verifier found that this kind of hold survives the 60 s expiry, a machine reconnect and a Hub restart. At the previous round's head the same DELETE answered 409 stale-version before any command was sent, and the slot stayed free. The round-5 premise check recorded Hub at head with a machine on main as a supported pairing, updated Hub first. Today the request has to come from an API client, because hub-web disables the button (RR-501); fixing RR-501 alone would put this one click away.",
  "suggested_fix": "Let the Hub settle a not-applied receipt of a remove-queue command as a known non-application: in the host at 792e97a96, 8e80b9b8e and head, every rejection in the remove branch comes before the item is touched. Limit it to remove-queue so other recovery-required receipts keep their fence. Alternatively, refuse the DELETE before sending it when the machine cannot perform it, but the Hub has no per-release check today. Add a queue-replacement case with the fake peer: suspended misfiled item, DELETE, the peer answers not-applied with recovery-required, and the next mutation is accepted.",
  "evidence": "Read, not executed. Hub at head: session-operations.ts:31-32, then sessionCommand at :37, which sets row.pending (commands.ts). Older hosts: `if (item.state !== \"queued\") return remember(operation, opReceipt(operation, \"rejected\", \"forbidden\"))` in the remove-queue branch of src/session/host.ts at 792e97a96 and at 8e80b9b8e. opReceipt builds a SessionOperationReceipt there, which has a reason and no errorCode. Older bridges, src/lib/hub-machine/bridge.ts at both commits: knownRefusal returns recovery-required when the receipt has no errorCode. Hub: events.ts:264-266 excludes recovery-required from knownNonApplication, and guards.ts:31 idleFence refuses while row.pending is set. Previous Hub, session-operations.ts at 8e80b9b8e: `if (q.item.state !== \"queued\" || q.admissionCommandId) fail(409, \"stale-version\", ...)`. A search for agentVersion in src/hub outside tests and generated files found only test-support files, so no release gate exists. Premise and lock persistence: flow journal, rounds 5 and 6. The new real-bridge test runs a machine at head, so it does not cover this pairing.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 31,
  "quote": "const removableMisfiled = method === \"DELETE\" && q.item.state === \"suspended\" && misfiledQueueRow(q);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 31
  },
  "dedupe_key": "older-machine-refuses-suspended-misfiled-removal-holds-slot",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/session-operations.ts:31-32 (newly forwards a removal that older machines refuse: the defect)",
    "src/hub/remote-v2/events.ts:264-266 (the refusal is not a known non-application, so the slot is held)",
    "src/session/host.ts at 792e97a96 and 8e80b9b8e, remove-queue branch (refuses any item that is not queued)",
    "src/lib/hub-machine/bridge.ts at 792e97a96 and 8e80b9b8e, knownRefusal (no errorCode gives recovery-required)",
    "src/session/refusal.ts knownRefusal at head (still gives recovery-required for a SessionOperationReceipt, so any queue mutation a head machine refuses also holds the slot; pre-existing, see follow_ups)",
    "src/hub/remote-v2/session-operations.ts:26 (reauthorize of a misfiled item is refused before a command is sent; correct)"
   ],
   "enumeration_method": "Read queueMutation whole at head and at 8e80b9b8e and compared which queue mutations the Hub forwards: the removal of a suspended misfiled item is the only one newly forwarded. For it, read the host's remove-queue branch and the bridge's knownRefusal with git show at 792e97a96 and 8e80b9b8e, and the Hub's receipt handler in events.ts at head."
  },
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main#review-regression-w2:RR-502",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P1 with the Hub at 90d9873db and the whole machine side (MachineBridge, ledger, native host) imported from 792e97a96 (cross.verify7b.network.test.ts): DELETE of the suspended misfiled item 200 pending -> operation rejected/forbidden -> command not-applied/recovery-required, item still suspended, slot held by remove-queue, PUT /config and release 409 session-busy; still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Same result with the machine at 8e80b9b8e (immediately and after a reconnect), where a new message was 409 session-busy too. Controls: both sides at 90d9873db, the same DELETE is applied and the slot is free; both sides at 8e80b9b8e, the Hub answers 409 stale-version itself and takes no slot. ",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading: the Hub accepts the DELETE without knowing what the machine supports (session-operations.ts:31), and an older host refuses it as not-applied with recovery-required, which keeps the fence. Hub first, machine later is a pairing round 5 recorded as supported. The older rule that such a receipt keeps the fence (events.ts:257-263, owner-verification.ru.md:203) rests on an unknown effect, and a refused remove-queue has a known one: every rejection in that branch comes before the item is touched. Settling not-applied for remove-queue only is therefore sound; widening it to other kinds would break that rule. Land it with the panel's Remove fix, which makes this path easy to reach. The four reports differ in severity (minor and major); flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w1:SEC7-001",
  "reviewer": "review-security-code",
  "severity": "minor",
  "problem": "Not a security defect; owner lens is review-ui-ux or review-frontend. The cause now comes from the host's errorCode, which closes the main half of the round-6 finding. The copy half is still open. The host answers busy for an active turn and also for any queued or suspended queue item, and the panel's own doc comment says so (settings.tsx:39, a run or a queue head is in the way). Both busy texts still name only a running turn and tell the operator to retry once the session is idle.",
  "impact": "Trigger: the session is idle with a suspended or queued item at its queue head, and the operator saves a level that needs no card. The host refuses it busy. The panel says a session running a turn refuses it and to request it again once the session is idle, although the session is already idle. Retrying gives the same refusal until the queue item is cleared, and the text never mentions the queue. Before this round the panel showed the neutral text in this state. Nothing wrong is persisted or sent, so this stays minor, as rated in round 6.",
  "suggested_fix": "Reword levelRefused and levelFailedAfterConfig in en and ru to cover both causes, for example: The session was busy (a running turn or a waiting queue item) and did not take the level. Request it again once the turn has ended and the queue is clear. Update BUSY_REFUSAL and BUSY_AFTER_CONFIG in the settings cases.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:71-72 (levelCauseOf maps errorCode busy to busy), :69 (copy pair). remote.en.ts and remote.ru.ts, levelRefused and levelFailedAfterConfig, are unchanged by this round (slice-01 lines 642 and 651). host.ts:92 (pendingQueueCount counts queued and suspended items), :719 (busy when a turn is active or pendingQueueCount is above 0), :38-39 and :1259 (that reason becomes the outcome's errorCode). remote-settings-reasoning.case.tsx:268 pins the text for this exact state: the case named 'busy on an idle session (a queue head is in the way)' expects BUSY_REFUSAL. The round-6 premise check upheld this part of the finding.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 69,
  "quote": "busy: ['levelRefused', 'levelFailedAfterConfig'], changed: ['levelRefusedChanged', 'levelFailedAfterConfigChanged']",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 69
  },
  "dedupe_key": "panel-busy-copy-names-only-a-running-turn",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/i18n/remote.en.ts levelRefused and levelFailedAfterConfig",
    "apps/hub-web/src/i18n/remote.ru.ts levelRefused and levelFailedAfterConfig",
    "apps/hub-web/src/features/remote/settings.tsx:69 (the only reader of both keys)"
   ],
   "enumeration_method": "Read LEVEL_FAILURE_COPY and its one use in settings.tsx (read whole), and the four texts in slice-01. Host busy sources from keryx ctx rg --all pendingQueueCount over src/session/host.ts, 16 matches in the combined query."
  },
  "global_id": "2026-12-21-branch-origin-main#review-security-code-w1:SEC7-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w1:SEC7-003",
  "reviewer": "review-security-code",
  "severity": "info",
  "problem": "Not a security defect; owner lens is review-logic. answerRefused treats every error except payload-conflict as proof that the card was not answered. The API client reports a lost or timed-out response as ApiError status 0, network-error, and an unreadable reply as a 5xx. In those cases the Hub may already have accepted the answer. The client itself treats them as uncertain: it keeps the idempotency key for status 0 and for 5xx. The second exception is also route-specific. /config/confirm answers payload-conflict for a consumed card, but /commands/confirm answers stale-reference, so the level card never matches answeredBefore.",
  "impact": "Possible path, not executed: Allow once reaches the Hub just before the deadline, the connection drops before the reply, and it returns after the deadline. The configuration chain then ends as not confirmed before its card expired, or the level follow stops, although the change can still apply. This is the root E outcome through a narrower door. No unauthorised action follows: a Deny pressed afterwards is refused by the Hub, and the Allow was the operator's own. Filed as a question because the 5xx behaviour is a stated choice, pinned by two cases, and the lost-response case is not covered by any case I found.",
  "suggested_fix": "If the owner wants it closed, separate two facts the code now joins: whether the card may be answered again, and whether an answer may already have been accepted. After status 0 or a 5xx, offer the buttons again but keep the grace period for the deadline rule. Treat stale-reference on /commands/confirm after a sent answer the same way.",
  "evidence": "Read at 90d9873db, not executed. settings.tsx:115 (answeredBefore), :137-140, :246-257 (the timer is recomputed when cardAnswered turns false), :142-143 (levelSettled). client.ts:82-94 (15 s timeout and lost connection become network-error with status 0), :107 (unreadable reply becomes 5xx or 502), :131 (the key is dropped only below 500). config.ts:35 (consumed gives payload-conflict) against session-operations.ts:45 (consumed gives stale-reference). Deliberate part: remote-settings-save-chain.case.tsx:684 and :768 pin a 500 as a card nobody answered; keryx ctx rg for network-error over the three settings test files gave no match.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const answerRefused = (confirmationId: string, error: unknown) => { if (!answeredBefore(error)) setAnswered(current => current.filter(id => id !== confirmationId)); };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 140
  },
  "dedupe_key": "hub-panel-unknown-answer-outcome-treated-as-refusal",
  "global_id": "2026-12-21-branch-origin-main#review-security-code-w1:SEC7-003",
  "source": "internal"
 },
 {
  "id": "review-security-code-w2:F-001",
  "reviewer": "review-security-code",
  "severity": "major",
  "problem": "Root G is closed for ConfigReceipt and for lowered commands, but the class is not. knownRefusal returns recovery-required for every receipt without an errorCode. Two receipt kinds never have one: SessionOperationReceipt (edit-queue, remove-queue, reauthorize-queue, and every refusal admitQueued builds itself) and TurnReceipt (submit-message). Their rejected forms come only from guards that run before any effect. The doc comment added this round says of a receipt without a code that its effect is not known; for these sites the host code shows that nothing was applied. The Hub therefore keeps row.pending, and idleFence answers 409 session-busy to every later mutation, which is the outcome round 6 confirmed for configuration changes.",
  "impact": "Trigger 1, a race: the operator removes or edits a queued item, or sends a message to be queued, while a turn is ending. The Hub issues the grant against its own projected session version. The host has already moved record.version, so authorized() is false and the operation is refused as forbidden. Trigger 2, no race: the host counts queued and suspended items against the limit of 100, while the Hub counts only queued ones. With 100 pending items of which some are suspended, and a turn running, the Hub accepts a message with busyPolicy enqueue and the host refuses it as queue full. Outcome in both: the bridge answers not-applied with recovery-required, the pending slot stays, and messages, configuration changes, queue removal and controller renewal are all refused as session-busy. Trigger 1 also applies to the DELETE that root F offers as the only way to clear a misfiled item. The race window is short and I did not measure it.",
  "suggested_fix": "In knownRefusal, settle a receipt whose status is rejected when the command kind is edit-queue, remove-queue, reauthorize-queue or submit-message, and when a change-config command is answered by a SessionOperationReceipt from admitQueued. Keep recovery-required for a receipt whose status is recovery-required, which the host uses for a missing stored request (host.ts:1158, :1169). Leave close-session and resume-session as they are: a rejected resume can follow an attempted re-acquire (host.ts:1054). SessionOperationReceipt already carries a reason to map; TurnReceipt has none, so use session-busy or stale-version. Correct the doc comment at refusal.ts:29-30. Add real Hub, bridge and host cases: a queue DELETE refused because the version moved, and a message refused at the limit with suspended items, each followed by an accepted mutation.",
  "evidence": "Read at 90d9873db, not executed. refusal.ts:32-45. host.ts:329-342 (opReceipt builds TurnReceipt and SessionOperationReceipt without errorCode), :346-352 (authorized compares expectedSessionVersion with record.version), :1034, :1035, :1058, :1059 (guards), :1062-1068 (submit-message), :1136-1153 and :1172 (queue mutations, each refusal before the item is changed), :1310-1319 (admitQueued rejected). bridge.ts:843-848 (rejected becomes not-applied with knownRefusal's code); there is no version comparison for a session-scoped command between :754 and :829. index.ts:366 (the grant is checked against the Hub's projected version). events.ts:264-266 and :328-335 (slot kept). delivery.ts:9 (expiry skips a not-applied command). guards.ts:31. Limit mismatch: sessions.ts:89-92 filters state queued; host.ts:92 counts queued and suspended; host.ts:1063. refusal.test.ts:56 pins the uncoded case only under a `reasoning` invoke with a cast object, not under a queue mutation. T25.md:22 states the goal as: a machine refusal that provably changed nothing never leaves the slot held. The behaviour predates this round. Round 6 confirmed by execution that a slot held this way survives expiry, a reconnect and a Hub restart.",
  "confidence": "medium",
  "file": "src/session/refusal.ts",
  "line": 38,
  "quote": "if (!(\"errorCode\" in receipt) || receipt.errorCode === null) return \"recovery-required\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 38
  },
  "dedupe_key": "uncoded-pre-effect-refusal-holds-hub-pending-slot",
  "class_scope": {
   "sites": [
    "src/session/refusal.ts:38 (every receipt without errorCode becomes recovery-required)",
    "src/session/host.ts:1034 (authority or version guard, for edit-queue, remove-queue, reauthorize-queue, submit-message)",
    "src/session/host.ts:1035 (selection in progress, same kinds)",
    "src/session/host.ts:1058 and :1059 (closed or sealed session, same kinds)",
    "src/session/host.ts:1062 and :1063-1067 (submit-message: stale config or busy, queue limit)",
    "src/session/host.ts:1137, :1140, :1146, :1153, :1172 (queue mutation refusals before the item changes)",
    "src/session/host.ts:1310-1319 (admitQueued's own refusals, delivered for change-config and invoke-command)",
    "checked, correctly held: src/session/host.ts:1158 and :1169 (status recovery-required)",
    "checked, not claimed: src/session/host.ts:1054 (resume refused after an attempted re-acquire)",
    "checked, already settled: every rejected ConfigReceipt and the lowered or confirmation CommandOutcome (refusal.ts:34-43)"
   ],
   "enumeration_method": "Read SessionHost.apply and admitQueued whole (host.ts:1030-1345) and listed every rejected return by receipt type, using opReceipt (host.ts:329-342) to decide which types carry errorCode. Read knownRefusal and its only caller (bridge.ts:846). Slot release paths were taken from events.ts, delivery.ts, application-proof.ts and queue-retry.ts, each read."
  },
  "global_id": "2026-12-21-branch-origin-main#review-security-code-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P5, nothing injected: 100 suspended items, 0 queued, a turn running. The Hub accepts the message (200 queued), the host refuses it, command not-applied/recovery-required, slot held, PUT /config and release 409 session-busy; still held after the turn ended, 67 s later, and after a bridge reconnect, Hub restart and bridge restart. Control: with 100 queued items the Hub itself answers 413 quota-exceeded and takes no slot. Same at 8e80b9b8e and 792e97a96. Probe P2 (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t P2, real Hub + MachineBridge + native host at 90d9873db; only the timing is injected: the turn ends after the real Hub authorization and before host.apply). remove-queue, edit-queue and reauthorize-queue each: request 200 pending, host session version moved (4->5, 4->5, 9->10), operation rejected/forbidden, command not-applied/recovery-required, queue item unchanged, pending slot held, PUT /config and controller release 409 session-busy. Probe P3: a submit-message refused after the session version moved: request 200 queued, command not-applied/recovery-required, operation 'recovery-required', provider requests unchanged, queue empty, slot held 67 s later and after a bridge reconnect, Hub restart and bridge restart. Probe P4, nothing injected: a message sent 0-5 ms around the end of a turn, up to 12 rounds in 8 sessions, left the slot held in 8 of 8 sessions (8 of 48 accepted messages) at 90d9873db and in 7 of 8 at 792e97a96. ",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. knownRefusal returns recovery-required for a receipt that carries no errorCode (refusal.ts:38), yet the host refuses submit-message and queue mutations before any effect (host.ts:1034-1068, 1133-1172). The base rule at 792e97a96 kept every other refusal fenced because its effect is unknown, and that reason does not cover these. The comment in refusal.ts is the branch's own and is no prior intent. Fix limit: the two recovery-required statuses (host.ts:1158, :1169) and the close and resume refusals must keep the fence."
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w2:F-002",
  "reviewer": "review-security-code",
  "severity": "major",
  "problem": "When the host refuses a queued configuration change at its admission, or the operator denies the card it raised there, the queue item stays `queued` on the host: admitQueued changes the item only on applied or admitted, and the Deny branch does not touch the queue. On the Hub the row keeps admissionCommandId. The retry path that clears it handles only commands with a run, and a configuration change has none. This round frees the pending slot in that case, so the session looks healthy, but the item is now stuck: the drain skips a head that has admissionCommandId, and DELETE is refused with 'Claimed or suspended item cannot be edited'.",
  "impact": "Trigger A: a queued model switch that carries a forced level is suspended (release and takeover, a serve restart, or an earlier change moving the config version) and then reauthorized. The host refuses the replay as candidate-unavailable, by the owner's decision. Trigger B: a reauthorized routing or model change raises its card again at admission and the operator answers Deny. Outcome: the queue behind the item never drains, and new messages queue behind it. The documented way out does not work through the Hub: host.ts:685 says the operator re-issues the change from the panel, and host.test.ts:927-931 pins 'drops the refused item and re-issues', but the Hub refuses that DELETE and the re-issued change is refused busy because the item still counts as pending. Release and takeover suspends the item, which lets new turns run, but a well-formed suspended item cannot be deleted, and in trigger A each reauthorization ends in the same refusal. The session's configuration then stays blocked through the Hub while the item is pending.",
  "suggested_fix": "Settle the item on the machine when its admission ends in a final refusal. After a rejected ConfigReceipt with reason candidate-unavailable or policy-changed, and in the Deny branch when the denied operation has a queued item, set the item to `rejected`, raise its version and the queue version, clear its stored request and names as remove-queue does, and emit queue-changed. The Hub already accepts that state (events.ts:122). This keeps the owner's rule that a well-formed suspended item is reauthorize-only. A smaller alternative is to clear admissionCommandId on the Hub when the admission's receipt is a known non-application, but the drain must then not redeliver the same refused change in a loop. Add a real Hub, bridge and host case for each trigger, ending with an applied configuration change.",
  "evidence": "Read at 90d9873db, not executed. host.ts:1342 (item changes only on applied or admitted), :1107-1121 (Deny), :715 (candidate-unavailable), :688-698 (a replay never forces a level), :719-721 and :92 (a pending item makes a reject change busy), :1128-1129. queue-retry.ts:11-13 (returns false without a run). queue.ts:18 (drain skips a head with admissionCommandId) and :66. events.ts:162 (admissionCommandId kept across queue-changed), :273 and :328-335 (slot freed, the admitted item left alone). session-operations.ts:31-32 (DELETE refused). sessions.ts:89-93 (new messages queue behind it). bridge.queue.network.test.ts:102-104 shows that a reauthorized routing change asks for its card again at admission. host.test.ts:923-931 removes the refused item by calling host.apply directly, so it does not cross the Hub's check. The flow journal, line 264, lists a refused queued configuration admission end to end as not verified by T25.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1342,
  "quote": "if (item.state === \"queued\" && (receipt.status === \"applied\" || receipt.status === \"admitted\")) { item.state = receipt.status === \"admitted\" ? \"admitted\" : \"applied\"; item.version++; record.queueVersion++;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1342
  },
  "dedupe_key": "refused-queued-config-admission-leaves-undeletable-item",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1342 (a refused queued admission leaves the item queued)",
    "src/session/host.ts:1107-1121 (Deny of a card raised by a queued item leaves the item queued)",
    "src/hub/remote-v2/queue-retry.ts:13 (admissionCommandId is never cleared for a command without a run)",
    "src/hub/remote-v2/queue.ts:18 (drain skips the claimed head)",
    "src/hub/remote-v2/session-operations.ts:32 (DELETE of a claimed item refused)",
    "checked, not a member: queued messages and commands, whose admission has a run and goes through releaseQueuedAttempt",
    "checked, not a member: a misfiled item, which is never delivered and so never claimed"
   ],
   "enumeration_method": "`keryx ctx rg -n --all admissionCommandId src/hub/remote-v2 --glob '!*.test.ts'` gave 11 matches in 8 files; the writers and clearers are queue.ts:66, events.ts:162 and queue-retry.ts:32, each read. Host writers of item.state came from `keryx ctx rg` over host.ts for assignments of removed, suspended, rejected and queued, plus :750 and :1342, each read."
  },
  "global_id": "2026-12-21-branch-origin-main#review-security-code-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe C2c (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t C2c, 90d9873db, nothing injected): a routing change queued behind a turn, suspended by a takeover, reauthorized, card answered Deny. Head item stays config/queued with admissionCommandId set on the Hub and queued on the host; pending slot free. DELETE 409 stale-version 'Claimed or suspended item cannot be edited'; PUT /config accepted by the Hub, then rejected/busy by the host; a new message queues behind the item and never runs (provider requests 1->1), unchanged 66 s later. After release and takeover the item is suspended: a new turn runs, DELETE is still 409, a new configuration change is still rejected/busy. Reauthorizing again and answering Allow once applies it and clears the block. Probe C2b (nothing injected): a queued model switch reauthorized with a stored level the new model does not publish: refused candidate-unavailable, command not-applied/invalid-arguments, the same stuck state; a second reauthorization is refused again. At 8e80b9b8e the same steps leave the pending slot held instead (all mutations 409 session-busy). ",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. After the refusal the item stays queued with admissionCommandId set, so it neither drains nor can be removed. The older comments (queue.ts:70-75, events.ts:268-270, queue-retry.ts:33) leave the item's end to a machine event, and the machine never emits one for this case. protocol.md:169 says a queued operation rejected at application stays visible with a reason, and the Hub already accepts item state rejected (events.ts:122). So ending the item on the host is the consistent fix. Clearing only the Hub's claim would redeliver the same refused change. host.test.ts:906-937, added by this branch, pins that the refused item stays queued and must change with the fix."
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w2:F-003",
  "reviewer": "review-security-code",
  "severity": "minor",
  "problem": "This round added CONFIG_LOWERED_COMMANDS as the set of commands the host lowers to a configuration change, and knownRefusal reads it. The host's restore check still spells out the same five names in its own literal.",
  "impact": "Behaviour is correct today because the two lists are equal. A sixth lowered command added only to the set would be persisted by name and then rejected on the next start with invalid-local-config-command, so the session could not be restored.",
  "suggested_fix": "Use CONFIG_LOWERED_COMMANDS.has(value[1]) at host.ts:176, after a string check on value[1].",
  "evidence": "Read at 90d9873db. session-settings.ts:33 (the set) and host.ts:176 (the literal, same five names, throws SessionHostError). `keryx ctx rg -n --all 'CONFIG_LOWERED_COMMANDS|\"connect.select\"' src --glob '!*.test.ts'` gave 10 matches in 5 files; these two are the only full lists of the five names.",
  "confidence": "high",
  "file": "src/session/commands/session-settings.ts",
  "line": 33,
  "quote": "export const CONFIG_LOWERED_COMMANDS: ReadonlySet<string> = new Set([\"reasoning\", \"model\", \"connect.select\", \"route.set\", \"routing.configure\"]);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 33
  },
  "dedupe_key": "lowered-config-command-list-written-twice",
  "global_id": "2026-12-21-branch-origin-main#review-security-code-w2:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The five names are a named set in session-settings.ts:33 and an inline literal in host.ts:176, and a miss in either has a named outcome: a held slot or a session that cannot be restored. solid-principles.mdc:26 and :87 do not count two copies of a duplicated block, but this is a repeated literal with business meaning beside its own named constant, which the same table rates minor. host.ts already imports from session-settings, so nothing suggests the copy is deliberate. Both copies come from this branch."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-001",
  "reviewer": "review-testing-practices",
  "severity": "major",
  "problem": "Root F is fixed on the Hub and the host, but not in the Hub web panel, which is where the operator acts. The queue editor in work.tsx enables Remove only for a `queued` item (`allowed` at :706-707, used by the DELETE button at :752-754). For a `suspended` item it offers only Reauthorize (:786). At head the Hub refuses to reauthorize a misfiled item with 409 'A misfiled queue item cannot be reauthorized; remove it' (session-operations.ts:26). So the panel offers the one action that is always refused, and disables the one the refusal asks for. The new cases send the DELETE request themselves (bridge.refusal.network.test.ts deleteItem, queue-replacement.network.test.ts remove), so they pass without the panel. I found no hub-web test that drives the queue editor's Remove.",
  "impact": "Trigger: a machine on an earlier release queued a `reasoning`, `model` or routing command as a config item, a serve restart or a controller takeover suspended it, and the operator opens the session's queue in the Hub panel. Outcome: Remove is disabled and Reauthorize answers 409, so the item cannot be cleared from the panel. While it is there, a configuration change sent with `reject` is refused busy (host.ts:719-721). The machine's terminal does not help either: its queue command addresses only `queued` items (src/session/commands/terminal-adapter.ts:300). Only a direct API call can remove it. The owner decision to allow the removal does not reach the operator in the panel.",
  "suggested_fix": "In work.tsx, enable Remove for a suspended config item as well and keep Edit for queued items only. The Hub already refuses a well-formed suspended item with a visible 409, so the panel does not have to know which item is misfiled. Add a hub-web case that renders a suspended config item, clicks Remove and asserts the DELETE body, plus one that a suspended message item keeps today's rule.",
  "evidence": "Read at 90d9873db, not executed. work.tsx:706-707, :752-764 and :786-814. session-operations.ts:22-32. The only QueueRemove sender in the web client is work.tsx:761 (`keryx ctx rg -n --all \"QueueRemove|/queue/\" apps/hub-web/src apps/hub-web/tests`, 5 matches; the 3 in tests are the generic remoteMutate client case). work.tsx is not in this round's delta; the finding is that the fix's claim, removable by the operator, stops before this consumer.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 706,
  "quote": "  const allowed =\n    control.active && item.state === \"queued\" && !stale && !action.isPending;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 706
  },
  "dedupe_key": "misfiled-suspended-item-remove-disabled-in-panel",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:706-707 (Remove needs state queued; the defect site)",
    "apps/hub-web/src/features/remote/work.tsx:752-764 (the DELETE button, the web client's only QueueRemove sender)",
    "apps/hub-web/src/features/remote/work.tsx:786-814 (the only action offered for a suspended item, Reauthorize)",
    "src/hub/remote-v2/session-operations.ts:26 (refuses that action for a misfiled item and says to remove it)",
    "checked, correct: src/hub/remote-v2/session-operations.ts:31-32 and src/session/host.ts:1146 (both admit the DELETE)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"QueueRemove|/queue/|states.suspended\" apps/hub-web/src apps/hub-web/tests` for every web sender of a queue mutation, and `keryx ctx rg -n --all \"suspended\" apps/hub-web/src/features/remote --glob \"*.tsx\"` for every place the panel treats a suspended item. Each match was read."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-regression-w2:RR-401",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "cd apps/hub-web && bunx vitest run --reporter=verbose tests/verify-r7-queue.case.tsx -> 2 pass. The real QueueControls with a suspended config item, control claimed and an ad-hoc association picked: buttons are Remove disabled, Reauthorize enabled. Pressing Reauthorize sends POST /queue/q/reauthorize, the 409 invalid-arguments shows as an alert, Remove stays disabled, and a click on it sends no DELETE. Control: the same item in state queued has Remove enabled and one DELETE goes out. The panel's mock Hub returns the refusal of src/hub/remote-v2/session-operations.ts:26. The real refusal and the real DELETE were run with: bun test src/lib/hub-machine/bridge.refusal.network.test.ts src/hub/remote-v2/queue-replacement.network.test.ts -t \"root F\" -> 3 pass, 0 fail (reauthorize 409 invalid-arguments, DELETE 200). Site check: keryx ctx rg \"QueueRemove|QueueControls|/queue/\" apps/hub-web/src -> work.tsx:761 is the only QueueRemove sender in the web client; terminal-adapter.ts applyQueue selects only items in state queued.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The panel offers Remove only for state queued (work.tsx:706), while the Hub and the host now accept DELETE of a suspended misfiled item. The state check dates from the first queue UI (c82fe19e4) and gives no reason. protocol.md:169 allows removal only of a queued, unclaimed item, but the owner's round-6 decision made this the exception, and recovery-runbook.md:177 already says a suspended item is reauthorized or removed. The panel is the last place that does not follow the decision. Verifier r7a confirmed it by execution."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-002",
  "reviewer": "review-testing-practices",
  "severity": "major",
  "problem": "Root G is closed for ConfigReceipts and CommandOutcomes only. A refused queue mutation (remove-queue, edit-queue, reauthorize-queue) returns a SessionOperationReceipt, which carries `reason` but no `errorCode` and no `configVersion` (host.ts:340-341). knownRefusal therefore answers `recovery-required`, and the Hub keeps `row.pending` (events.ts:264-266, :328-335). The doc comment gives the reason 'a receipt without a code keep the fence: their effect is not known'. For these mutations that is not so: every rejected return in the branch (host.ts:1137, :1140, :1146, :1152-1153, :1172) and the authority guard before it (:1034) come before the item, the maps or the versions change. The two unknown cases (:1158, :1169) already use the status `recovery-required`. No test sends a refused queue mutation through the real bridge, and refusal.test.ts pins only a synthetic receipt without a code (:56) as holding the fence.",
  "impact": "Trigger 1, new in this round: the Hub at head, and a machine on a release without the root F host fix, which is the only kind of machine that produces a misfiled item. A DELETE of the suspended misfiled item used to get a clean 409 from the Hub. The Hub now forwards it. The older host refuses it `forbidden` (origin/main host.ts:1071), and its bridge reports recovery-required (origin/main bridge.ts:39-45, :857). Trigger 2, both sides at head: the operator removes or edits a queued message while the session's version moves on the machine (a turn ends, an approval opens) and the Hub has authorized the command before it ingested that event. The host then refuses it `forbidden` as a stale session version. Outcome in both: the pending slot is not released, expirePendingCommands skips the command because its status is `not-applied` (delivery.ts:9), and idleFence answers 409 session-busy to every later operation of the session.",
  "suggested_fix": "In knownRefusal, give a rejected SessionOperationReceipt whose command kind is remove-queue, edit-queue or reauthorize-queue a settling code by its reason: stale-version to stale-version, busy to session-busy, forbidden to scope-denied. Keep recovery-required for close and resume, whose refusals can follow an effect (host.ts:1054). For the older machine, the Hub can settle the slot itself when the operation receipt of a queue mutation it holds pending says `rejected`, or forward the DELETE of a suspended item only to a machine known to accept it. Add a bridge.refusal case that ends a refused queue mutation with an accepted follow-up, and a Hub case with a peer that answers the DELETE as an older machine does.",
  "evidence": "Read at 90d9873db, not executed. refusal.ts:32-44. host.ts:329-342 (opReceipt: a queue mutation falls through to SessionOperationReceipt), :346-352 (authorized compares expectedSessionVersion), :1133-1172. host.ts:1408-1416 emits the rejected operation-receipt and then a session-state. That session-state does not release the slot, because applicationObserved needs an admitted or applied command (application-proof.ts:11-12). events.ts:115 only updates the operation. bridge.ts:843-846. At 8e80b9b8e session-operations.ts refused every non-queued item before sending a command. Trigger 2 depends on a narrow ordering I read but did not reproduce; trigger 1 needs no race.",
  "confidence": "medium",
  "file": "src/session/refusal.ts",
  "line": 38,
  "quote": "  if (!(\"errorCode\" in receipt) || receipt.errorCode === null) return \"recovery-required\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 38
  },
  "dedupe_key": "pre-effect-host-refusal-wedges-hub-pending-slot",
  "class_scope": {
   "sites": [
    "src/session/refusal.ts:38 (a receipt without errorCode keeps the fence; the defect site)",
    "src/session/host.ts:1137 (stale item or queue version, any of the three mutations)",
    "src/session/host.ts:1140 (edit-queue of an item that is not a queued message)",
    "src/session/host.ts:1146 (remove-queue of a well-formed suspended item)",
    "src/session/host.ts:1152-1153 (reauthorize-queue with stale pins)",
    "src/session/host.ts:1172 (reauthorize-queue of an item with no stored text)",
    "src/session/host.ts:1034 (authority guard, for a queue mutation)",
    "src/hub/remote-v2/session-operations.ts:31-37 (the Hub now forwards the DELETE an older host refuses)",
    "sibling, same shape, to check with the fix: src/session/host.ts:1034, :1062 and :1063-1067 for submit-message, whose rejected TurnReceipt has no errorCode either",
    "checked, must keep the fence: src/session/host.ts:1054 (a resume that failed after it started), :1158 and :1169 (status recovery-required)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"knownRefusal|opReceipt|refusalErrorCode|remove-queue\" src/session/host.ts src/session/refusal.ts src/lib/hub-machine/bridge.ts` and every opReceipt return in the queue-mutation branch read for an effect before it. Tests: `keryx ctx rg -n --all \"remove-queue|edit-queue|reauthorize-queue\" src --glob \"*.test.ts\"`, 21 matches; the only refused queue mutations that reach a host (host.test.ts:218, :1976) call host.apply directly."
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-highload-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe P2 (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify7b.network.test.ts -t P2, real Hub + MachineBridge + native host at 90d9873db; only the timing is injected: the turn ends after the real Hub authorization and before host.apply). remove-queue, edit-queue and reauthorize-queue each: request 200 pending, host session version moved (4->5, 4->5, 9->10), operation rejected/forbidden, command not-applied/recovery-required, queue item unchanged, pending slot held, PUT /config and controller release 409 session-busy. With V7_LONG=1 the remove-queue slot was still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Probe P1 with the Hub at 90d9873db and the whole machine side (MachineBridge, ledger, native host) imported from 792e97a96 (cross.verify7b.network.test.ts): DELETE of the suspended misfiled item 200 pending -> operation rejected/forbidden -> command not-applied/recovery-required, item still suspended, slot held by remove-queue, PUT /config and release 409 session-busy; still held 67 s later, after a bridge reconnect, a Hub restart and a bridge restart. Controls: both sides at 90d9873db, the same DELETE is applied and the slot is free; both sides at 8e80b9b8e, the Hub answers 409 stale-version itself and takes no slot. Baseline: P2 reproduces with both sides at 792e97a96, so trigger 2 is pre-existing; trigger 1 is new.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Holds by reading. knownRefusal returns recovery-required for a receipt that carries no errorCode (refusal.ts:38), yet the host refuses submit-message and queue mutations before any effect (host.ts:1034-1068, 1133-1172). The base rule at 792e97a96 kept every other refusal fenced because its effect is unknown, and that reason does not cover these. The comment in refusal.ts is the branch's own and is no prior intent. Fix limit: the two recovery-required statuses (host.ts:1158, :1169) and the close and resume refusals must keep the fence."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The title says 'answered or not', but the case never answers the card. The code does the opposite for an answered one: cardLive follows it whatever the config version is (`answered || card.expectedConfigVersion === record.config.configVersion`, settings.tsx:129), and its comment says an answered card waits for the machine's receipt 'whatever moved since'. So the title states a rule the product does not have, and the `answered ||` term has no case I could find: no test answers a level card and then moves the config version before the machine reports.",
  "impact": "The next reader takes the title as the contract and may 'fix' cardLive to match it. An answered level card would then stop being followed as soon as the config version moved, and the panel would never show that the level applied. Nothing in the suite is written to catch that.",
  "suggested_fix": "Rename the case to 'an unanswered level card pinned to an older config version is not followed'. Add its counterpart: answer the level card, call show(advanced(record)), report the level applied, and assert that the pick clears.",
  "evidence": "Read at 90d9873db, not executed. save-chain:706-716 has no allowOnce call and asserts levelReads() is 0. settings.tsx:124-129 and :142-143. The site a cases (:636-704) answer the card but keep the record at one config version.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-save-chain.case.tsx",
  "line": 706,
  "quote": "test('a level card pinned to an older config version is not followed, answered or not', async () => {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 706
  },
  "dedupe_key": "level-card-older-config-title-claims-answered",
  "global_id": "2026-12-21-branch-origin-main#review-testing-practices-w1:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The case at remote-settings-save-chain.case.tsx:706-716 never answers the card, so half of what its title states is not checked. No signal of intent. Either add the answered half or narrow the title."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-004",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "Round-6 mutant M6-HUB-8 survived, and the coordinator's note on the round-7 fixes says it still does (the flow's journal.md:264). When a reauthorized item is projected, the Hub puts the reauthorization's own association on the replacement of a message or a command. The mutant that drops that association passed the round-6 suite, so no test notices when the replacement keeps the association of the original request.",
  "impact": "The behaviour is correct at head. The cost is on the next edit of this line: an operator who reauthorizes a suspended message under another flow association could have it admitted under the old one, and the suite would stay green.",
  "suggested_fix": "In queue-replacement.network.test.ts or bridge.queue.network.test.ts, reauthorize a suspended message with an association that differs from the original one, and assert that the run the Hub then starts carries the new association.",
  "evidence": "Survival is the round-6 result (reviews/2026-12-20-branch-origin-main-r06/raw/mutation-r6-bun.txt), run at 8e80b9b8e. events.ts is not in this round's delta, and the flow's journal.md:264 lists mutant HUB-8 as surviving. Not re-run by me; it is the first mutant candidate below.",
  "confidence": "high",
  "file": "src/hub/remote-v2/events.ts",
  "line": 145,
  "quote": "      request = stored.shape === \"ConfigChange\" ? { ...stored.request, ...pins } : { ...stored.request, ...pins, association: replacement.value.association };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 145
  },
  "dedupe_key": "reauthorized-replacement-association-unpinned",
  "global_id": "2026-12-21-branch-origin-main#review-testing-practices-w1:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "A surviving mutant stays as reported unless intent or practice shrinks it, and neither does. protocol.md:169 requires reauthorization to use a freshly pinned association, so events.ts:145 is specified behaviour that no test holds. Survival is the round-6 result (mutation-r6-bun.txt, M6-HUB-8); I did not re-run it."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-005",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The shared mock Hub imports `notifyManager` and never uses it. It is also a second import from '@tanstack/react-query', two lines below the first. It looks like a leftover from an earlier version of the fake clock.",
  "impact": "Small. A reader of the clock helper looks for the notifyManager scheduling it suggests, and there is none.",
  "suggested_fix": "Delete the import line.",
  "evidence": "`keryx ctx rg -n --all \"shouldAdvanceTime|notifyManager\" apps/hub-web/tests` gives one match, this import.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 6,
  "quote": "import { notifyManager } from '@tanstack/react-query';",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 6
  },
  "dedupe_key": "settings-hub-unused-notify-manager-import",
  "global_id": "2026-12-21-branch-origin-main#review-testing-practices-w1:F-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The import is unused. solid-principles.mdc:83 leaves unused imports to the linter, and that would be a reason to hold this if the linter were watching. Here it is not: the root ESLint config ignores apps/hub-web and the CI job hub-web-tests runs no lint, so the error reaches main while bun run check:hub-web fails at its lint step. The app's own ESLint reports notifyManager and vi as errors at 90d9873db; it also reports configReceipt at remote-settings-save-chain.case.tsx:15. The fix only deletes the names."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-006",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "fakeClock holds every setTimeout that has a delay, and that includes Testing Library's own overall timeout in waitFor and findBy. In a case on this clock, a condition that never becomes true does not end with waitFor's message and DOM dump. It polls on the real setInterval until the vitest case times out.",
  "impact": "No wrong pass or failure. A red run of a fake-clock case is harder to read, because it reports a timeout instead of the missing text.",
  "suggested_fix": "No change is needed. If it becomes a nuisance, name it in the fakeClock comment, or hold only the timers the panel sets.",
  "evidence": "apps/hub-web/node_modules/@testing-library/dom/dist/wait-for.js:40 (overallTimeoutTimer = setTimeout(handleTimeout, timeout)) and :91 (setInterval, which the clock leaves real). remote-settings-hub.tsx:211-222. Read, not executed.",
  "confidence": "medium",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 216,
  "quote": "    if ((delay ?? 0) <= 0) return real.set(handler, delay, ...args);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 216
  },
  "dedupe_key": "fake-clock-holds-testing-library-timeout",
  "global_id": "2026-12-21-branch-origin-main#review-testing-practices-w1:F-006",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-401",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[Copy: error does not name the cause · UXG FND-13 · Nielsen #9] The level refusal now follows the host's errorCode, but the text for `busy` still names only a running turn. The host answers `busy` in two cases: a run is active, or the session has pending queue items. The second happens on an idle session, for example with a suspended queue item. There the panel says 'A session running a turn refuses it; request it again once the session is idle.' The session is already idle, so the instruction is met and a repeat fails the same way. The comment in settings.tsx on LevelCause states both causes, and the new test row pins the running-turn text for an idle session with a queue head.",
  "impact": "Trigger: the operator requests a level on an idle session that holds a queued or suspended item. The panel gives a wrong cause and a remedy that cannot work, and never points at the queue, which is what must be cleared. Before this round an idle session got the neutral 'did not take the level' copy, so the text became less accurate in this case. Nothing wrong is stored, so this is minor.",
  "suggested_fix": "Name both causes in levelRefused and levelFailedAfterConfig, en and ru, for example: 'The session did not take the level: it is running a turn or has queued work. Wait for the turn to end or clear the queue, then request it again.' Update BUSY_REFUSAL and the after-config expectation in remote-settings-reasoning.case.tsx.",
  "evidence": "src/session/host.ts:719-721: `(active !== undefined || pendingQueueCount() > 0) && !queued` gives reason busy for a reject policy. settings.tsx:39 ('`busy` (a run or a queue head is in the way)'), :68-72 (LEVEL_FAILURE_COPY busy maps to these two keys), :353. tests/remote-settings-reasoning.case.tsx:268 ('busy on an idle session (a queue head is in the way)') expects BUSY_REFUSAL. The round-6 verifier saw rejected/busy on an idle session with a suspended head. Related to review-architecture-w1:F-001 and review-frontend-w3:FE6-001: their errorCode half is fixed, the wording half is not.",
  "confidence": "high",
  "file": "apps/hub-web/src/i18n/remote.en.ts",
  "line": 104,
  "quote": "levelRefused:'The session did not take the level. A session running a turn refuses it; request it again once the session is idle.'",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "dedupe_key": "hub-panel-busy-copy-names-only-running-turn",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/i18n/remote.en.ts levelRefused",
    "apps/hub-web/src/i18n/remote.en.ts levelFailedAfterConfig",
    "apps/hub-web/src/i18n/remote.ru.ts levelRefused",
    "apps/hub-web/src/i18n/remote.ru.ts levelFailedAfterConfig",
    "apps/hub-web/tests/remote-settings-reasoning.case.tsx:268 (pins the copy)"
   ],
   "enumeration_method": "Read LEVEL_FAILURE_COPY (settings.tsx:68-69), the only map from a level cause to copy: the busy row names two keys, each present once per locale. The changed and unknown rows do not name a running turn."
  },
  "global_id": "2026-12-21-branch-origin-main#review-ui-ux-w1:UX-401",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reports busy also when a queued or suspended item is in the way (pendingQueueCount, host.ts), and the panel's own comment at settings.tsx:39 says so, while the copy (remote.en.ts:104 and its Russian twin) blames a running turn and advises waiting for idle. On an idle session with a blocked queue that advice never works. The case at remote-settings-reasoning.case.tsx:266-283 pins this copy for a queue head, but it is the branch's own. Change both locales and that case together. Confirmed by execution (r7a). Reported as major twice and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-402",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: action offered while it cannot succeed · Nielsen #5] The fix follows an answered level card past its deadline, but the sibling site named in F-601 is unchanged. After an accepted Allow once the level operation still reads confirmation-required until the machine's outcome, and the confirm command holds the session's one pending slot on the Hub. levelHolds counts only `queued`, so Save is enabled with the pick still set. A second Save sends `reasoning` again and the Hub refuses it 409 session-busy.",
  "impact": "Trigger: the operator allows the level card and presses 'Request configuration change' before the outcome arrives. level.mutate replaces the followed operation, so the panel shows the conflict text and 'did not take the level' for a level that is about to apply, and the first operation's outcome is no longer followed. The pick stays set. The level itself still applies, and the window is one delivery round trip, so this is minor.",
  "suggested_fix": "Count an answered, still live level card as holding the slot: true also when levelReceipt is confirmation-required, its card is in `answered`, and cardLive holds. Add a case beside the answered-level-card one: Allow once accepted, no outcome yet, Save disabled; after `applied`, the pick clears.",
  "evidence": "settings.tsx:186 (levelHolds), :197 and :339 (Save), :202 (level.mutate replaces the operation), :143 (cardLive with `answered` already exists for the follow). src/hub/remote-v2/session-operations.ts:53-61 (confirm reserves a session command; the original operation is not moved) and :65 (invoke runs idleFence); guards.ts:31 (409 session-busy while pending). The round-6 verifier observed 'right after the accepted answer, before the deadline, saveEnabled is true'; line 186 did not change this round. No case asserts Save between the accepted level answer and its outcome. Not executed by me.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 186,
  "quote": "const levelHolds = chain?.phase === 'sent' && levelReceipt?.status === 'queued' && !levelObserved.error;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-panel-save-enabled-while-level-answer-holds-slot",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:186 (level answer not counted; the defect)",
    "apps/hub-web/src/features/remote/settings.tsx:197 (a waiting chain holds Save for the config card; correct when a level follows)"
   ],
   "enumeration_method": "Read every term of `sending` and `saving` (settings.tsx:184-198) against the Hub operations that set row.pending. The config-only case without a level is the declined review-highload-w2:F-002 and is not re-filed."
  },
  "global_id": "2026-12-21-branch-origin-main#review-ui-ux-w1:UX-402",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "levelHolds covers only queued (settings.tsx:186) and sending has no term for a configuration-only save (:197), so Save can send a change the Hub answers session-busy. The sibling model picker holds on queued (session-workspace.tsx:167-172), so the fix makes the two agree. The configuration-only part was left open in round 7 for Apply at idle; that was the coordinator's reason, not an owner's decision, and it does not cover the time before the machine answers. r7a showed the version moves once the host queues the change, so a hold tied to the unchanged version ends by itself. Confirmed by execution (r7a). Reported as major once and minor eight times; flagged, not re-graded."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-403",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: status accuracy · Nielsen #1] onSent now records an answer before the request leaves, but the decision itself is still recorded only in onAnswered. That callback is a per-call onSuccess, which runs after the hook-level onSuccess has awaited the invalidation of the remote queries. If that refetch already reads the machine's outcome for a Deny (`rejected`, errorCode forbidden, no confirmation), the card unmounts first and the per-call callback is dropped. `denied` is then never set, and the cause falls to `unknown`.",
  "impact": "Trigger: the operator presses Deny and the machine answers before the refetch finishes. The panel says the session did not take the level, instead of 'Not changed: you denied the level change.' The operator's own decision reads as a refusal by the session. The outcome is right and only the explanation is wrong, so this is minor.",
  "suggested_fix": "Pass the decision to onSent and mark the chain denied there; clear it in onRefused unless the refusal is payload-conflict. Add a case where the confirm response arrives with held.levelNow already rejected/forbidden, and expect the denied copy.",
  "evidence": "Read, not executed. settings.tsx:31 (onSent before mutate, onAnswered in per-call onSuccess), :354-357 (denied set only in onAnswered; the card renders only while levelReceipt.confirmation is set), :71-72 (forbidden without denied gives unknown). src/session/host.ts:1107-1114 (a Deny emits rejected/forbidden with confirmation null). remote-hooks.ts useRemoteAction returns the invalidation promise from onSuccess. query-core mutationObserver.ts:139-143 removes the observer on unsubscribe. tests/remote-settings-save-chain.case.tsx:442-456 sets the rejected outcome only after the panel is idle, so it does not cross this window. Same mechanism as review-logic-w1:F-001, which onSent fixed for `answered` only.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 357,
  "quote": "onAnswered={decision => { if (decision === 'deny') { const id = chain.id; setChain(current => current?.id === id ? { ...current, denied: true } : current); } }} />}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "hub-panel-own-deny-lost-when-card-unmounts",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:357 (level card; the only onAnswered consumer)"
   ],
   "enumeration_method": "keryx ctx rg '<Confirmation' over apps/hub-web/src: 4 render sites (settings.tsx:342, :354, :377, session-workspace.tsx:283); only :354 passes onAnswered."
  },
  "global_id": "2026-12-21-branch-origin-main#review-ui-ux-w1:UX-403",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The denial is recorded only after the request and its refetch settle (settings.tsx:357), while the answered mark is already set before the request leaves. In between, the operator's own Deny reads as a refusal by the session. No signal shows the difference is deliberate. Recording it before the request, and clearing it if the answer is refused, follows the answered mark. Confirmed by execution (r7a)."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-404",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[State: status accuracy] Residual of UX-301. After an accepted answer the card correctly says the answer was sent and is awaited, but the operation line outside it still says that exact human confirmation is required, and the card's own ActionFeedback shows the queued text of the confirm response. Three status texts for one step, one of which still asks for a confirmation already given.",
  "impact": "The operator can read the outer line as a request still open. The card's buttons are disabled, so nothing wrong can be sent.",
  "suggested_fix": "While the shown card is in `answered` and live, replace the confirmation-required status with the answerAwaiting text, or hide it, for the config and level steps.",
  "evidence": "Read, not rendered. settings.tsx:32 (answerAwaiting plus ActionFeedback inside the card), :341 and :352 (operation status passed through unchanged). session-operations.ts:55-61 and config.ts:41-43 (the confirm response is queued).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 352,
  "quote": "{chain.phase === 'sent' && <ActionFeedback action={{ ...level, data: levelReceipt, error: retryPending ? null : level.error ?? levelObserved.error }} />}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-21-branch-origin-main#review-ui-ux-w1:UX-404",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-405",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[Copy] A payload-conflict refusal keeps the card in `answered` on purpose, because the card was answered here or elsewhere. The card then says 'Your answer was sent' directly above an error that this answer was refused, with the generic 'Base versions changed' text added to every 409. If another tab gave the opposite answer, 'Your answer' is wrong.",
  "impact": "Rare (two tabs or a duplicate answer). The wait itself is right; only the wording contradicts itself.",
  "suggested_fix": "Show a separate text for this state, for example 'This request was already answered. Waiting for the session to act on it.', and suppress the 409 suffix for payload-conflict.",
  "evidence": "Read, not executed. settings.tsx:115 and :140 (kept on payload-conflict), :32 (answerAwaiting beside ActionFeedback). shared.tsx:15 (any 409 appends the stale copy). config.ts:35 (payload-conflict for a consumed card).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 140,
  "quote": "const answerRefused = (confirmationId: string, error: unknown) => { if (!answeredBefore(error)) setAnswered(current => current.filter(id => id !== confirmationId)); };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-21-branch-origin-main#review-ui-ux-w1:UX-405",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-406",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[State: no next step] An answered level card that gets no outcome within the grace falls back to 'Expired' with the confirmation-required status. Nothing says that the answer was given and that the result is unknown. The config card has a text for exactly this state (levelSkippedConfirmLapsed); the level card has none.",
  "impact": "Only when the machine does not report within 30 s after the deadline. The operator is told the card expired although they answered it, and is not told to read the level again.",
  "suggested_fix": "For a card in `answered` past its grace, show a lapsed text: the session did not confirm the change in time; read the level in force before requesting it again.",
  "evidence": "Read, not executed. settings.tsx:29 and :32 (awaitingSession ends with the grace, then Expired), :288 and :353 (levelFailed does not cover confirmation-required), :65 and :254 (the config counterpart ends as confirm-lapsed).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 29,
  "quote": "const awaitingSession=recorded&&now<cardEndsAt(card.expiresAt,true);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "global_id": "2026-12-21-branch-origin-main#review-ui-ux-w1:UX-406",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-407",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[Copy · UXG FND-13] The reasons are now readable in both locales, which closes the first half of UX-303. The remedy half stands: an unavailable candidate already in the routing set is a disabled option in 'Allowed routing candidates', without its reason, so the control the notice points at may not let the operator remove just that item. UNVERIFIED: not rendered.",
  "impact": "The operator knows why Save is blocked but may have to reselect the whole set to unblock it.",
  "suggested_fix": "Keep a selected candidate enabled so it can be deselected, add the reason to the option label as the baseline list does, and name the field in the notice.",
  "evidence": "settings.tsx:334 (options `disabled={!c.available}` whatever the selection, no reason), :335 (fallback, same), :313 (the baseline list shows the translated reason), :338 (the notice). Whether a browser lets a disabled selected option be toggled was not checked.",
  "confidence": "low",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 334,
  "quote": "<Field label={t('candidates')}><Select multiple value={draft.routing.candidateIds}",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "global_id": "2026-12-20-branch-origin-main-r06#review-ui-ux-w1:UX-303",
  "source": "internal"
 }
]
```

## Token spend

token spend: unknown (19 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
