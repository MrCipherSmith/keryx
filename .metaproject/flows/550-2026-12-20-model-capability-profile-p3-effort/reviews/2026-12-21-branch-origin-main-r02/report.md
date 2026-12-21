# Review round 8: flow 550, P3 effort

**Changes requested — 0 Blocker, 9 Major, 23 Minor, 19 Info, 0 questions.**

Round 8 (delta 90d9873db..8f90f025c) checks the round-7 fixes T26 (faf4eaa57, Hub panel) and T27 (8f90f025c, host, bridge, Hub). By the owner's rule it is the last round: errors in the new fixes are fixed in this branch, and defects that were on main before the branch become separate tasks.

**New in the reviewed fixes: 2 majors**
- **An edited queued message reads applied and is never sent** when its admission had ended.
- **A queued configuration change or command stays stuck** when the machine's bridge, not the host, refuses its admission.

**Already on main: 7 majors, six defects**
- One event the Hub refuses stops the session's event stream and, after a reconnect, the whole machine: a refused card answer (review-frontend-w3:F-001), and `/new` with an open command card (review-architecture-w3:F-001).
- A lost answer holds the session's slot for good (review-highload-w2:F-001 and review-degradation-w2:F-001, one defect).
- A run refused after its deadline stays `unknown` (review-degradation-w2:F-002).
- A refused resume holds the slot for good (review-logic-w3:F-001).
- The queue stops after 100 items in a session's life (review-degradation-w3:F-001).

All nine are confirmed by execution. A tenth, review-logic-w1:F-001, was reported as major and is minor after the premise judge: after Allow once on a workspace command the panel keeps Invoke disabled for the whole run, up to 150 s after the card.

## Scope and evidence
- **Delta:** 90d9873db..8f90f025c, 3 slices. Generated files are omitted.
- **Reviewers** (keryx review required): architecture, degradation, frontend, highload, layout, logic, performance, regression, security-code, testing-practices and ui-ux.
  - All ran on claude-opus-5-5: 28 dispatches in three waves.
  - The drivers for review-frontend were written by hand.
- **Raw replies normalised by the coordinator:** the fence of the result block, finding ids that repeated the reviewer's name, and two numeric confidence values in review-architecture-w1 (0.7 became medium, 0.9 became high). No finding text was changed.
- **Tests at head:**
  - Changed and related bun tests (4 parts): 919 pass, 0 fail, 1 todo.
  - Hub-web: 905 pass.
- **AC9 evidence, all exit 0:** check:static, native coverage and web asset freshness.
- **Mutation:** research-evidence/mutation-1 to mutation-9. 123 mutants, 90 killed, 33 survived.
  - Panel: 41 mutants, 40 killed, 1 survived.
  - Hub: 44 mutants, 27 killed, 17 survived.
  - Host and bridge: 38 mutants, 23 killed, 15 survived. Four were run twice; three of them survived only because the first run did not include their test file, and mutation-9 has their result.
- **Verified:** 19 findings confirmed by execution, none refuted (research-evidence/verifications.json). raw/review-verifier-r8a.txt covers the panel, r8b.txt the queue, r8c.txt, r8d.txt and r8e.txt the defects already on main and the refused card answers.
  - Narrowed: review-architecture-w2:F-001 has no natural sequence for a final refusal by a host guard, and review-architecture-w2:F-002 holds for reauthorized messages only.
  - No browser was run against a live Hub.
- **Premise (Wave D):** 32 findings judged, 31 upheld, none held for the owner (raw/review-premise-r8.txt). One downgraded: review-logic-w1:F-001, major to minor, because no shipped machine offers the long commands that make it major. It stays in the fixes of this branch.
- **Blast radius:** 170 candidate files, 40 kept. The cap cut 46, which were not reviewed and need a coverage waiver. Six changed files are not in the code graph.

## Where the findings go
- **Fixed in this branch:** T28 (64fdb0285, the Hub reports the slot and the panel follows it), T29 (queue items after a refused admission) and T30 (cards, refusal causes).
- **Separate tasks, started by the owner on 2026-12-21:** the event that stops a machine (branch from main), and the slot, run, resume and 100-item defects (branch from this one).
- **Left as they are:** info findings, unless a fix removes them.

## Review parity

- **Not verified:** AC1-AC6 name exec commands that this round's research-evidence does not contain. The delta touches no file under src/harness, src/lib/reasoning-effort.ts, src/commands, src/acp or src/tui, so the earl (review-logic-w1:fu1, narrowed, remains: the AC1 to AC6 commands are run once more on the final head before the PR)
- **Not verified:** AC10 needs a PR. Confirm it when CI has run. (review-logic-w1:fu2, narrowed, remains: AC10 is judged when CI of the PR has run)
- **Not verified:** AC10 and the P3 row of the ADR rollout table (`PR pending`) need the pull request: fill in its number and judge its CI once it is open. (review-logic-w2:fu1, narrowed, remains: the ADR P3 row gets the PR number in the PR branch)
- **Not verified:** Limit of the retry, not caused here and with no trigger found: bridge.ts:806-807 answers payload-conflict when the session version moved between the Hub's dispatch of a queued change and the bridge's (review-regression-w3:fu3, narrowed, remains: sent to T29: a moved version is told apart from a real conflict of content)

## Major (9)
- `review-architecture-w3:F-001` src/session/host.ts:1289 — Already on main: releaseSource closes the source session of `/new`, `/clear` and a same-checkout `/sessions resume` without ending a workspace command that still waits on its confirmation card. This d
- `review-degradation-w2:F-001` src/hub/remote-v2/delivery.ts:24 — Already on main: a refusal whose receipt is lost settles only if the machine is back before the command's 60 s delivery deadline. The Hub marks a delivered, unanswered command `unknown` at the deadlin
- `review-degradation-w2:F-002` src/hub/remote-v2/events.ts:320 — Already on main: a delivered start-turn or run-scoped workspace command that passes its deadline and is then refused leaves its run `unknown`. The expiry moves the run from `dispatching` to `unknown` 
- `review-degradation-w3:F-001` src/lib/hub-machine/bridge.ts:726 — Already on main: the bridge looks for the queued item only in the host's first queue page. host.queue() without a query returns the first 100 entries of queueItems, and that list keeps every item the 
- `review-frontend-w3:F-001` src/session/host.ts:1503 — Already on main: a card answer that the host refuses publishes a session event the Hub can never ingest, and that stops the session's event stream. For a refused `confirm-command`, opReceipt builds a 
- `review-highload-w2:F-001` src/hub/remote-v2/delivery.ts:24 — Already on main: a session command that the Hub sent, and whose answer it did not commit within the command's 60 s life, holds the session's single pending slot for good, although the machine can stil
- `review-logic-w2:F-001` src/hub/remote-v2/queue-retry.ts:48 — The fix for a queued change that is refused while it is being delivered covers the refusals the host makes, not the ones the machine bridge makes before the host is asked. The bridge reads the operati
- `review-logic-w3:F-001` src/session/host.ts:1152 — Already on main: a refused `resume-session` leaves the session's pending slot on the Hub held for good. The host refuses a resume without a proven code (`keepsFence`, host.ts:1122), so `knownRefusal` 
- `review-regression-w2:F-001` src/hub/remote-v2/session-operations.ts:33 — queueMutation now lets a PATCH through when the item's admission command has ended (claimedQueueRow), but drainSessionQueue, which this delta did not change, still skips any head that has an admission

## Minor (23)
- `review-architecture-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:151 — holdsSlot does not see every way the Hub's slot is freed after a card's answer. When the machine refuses the answer because the session version moved in between, the Hub deletes row.pending at once. T
- `review-architecture-w2:F-001` src/hub/remote-v2/queue-retry.ts:69 — The new retry rule decides by the refusal's code, but for a queued message the machine does not send that code. The host's admitQueued now names the cause of every guard refusal, and its comment says 
- `review-architecture-w2:F-002` src/hub/remote-v2/events.ts:122 — The new terminal failure of a refused queued message is written only when the operation has messageDelivery. That record is created only for POST /messages. A message that was reauthorized or edited i
- `review-architecture-w2:F-003` src/hub/remote-v2/queue-request.ts:34 — One rule, one implementation (round obligation 7). This delta makes queue-request.ts the home of two queue rules and leaves copies beside it. (1) queueBacklog says which items the machine still holds,
- `review-architecture-w3:F-002` src/session/commands/terminal-adapter.ts:302 — One rule, four implementations (round obligation: one rule, one implementation). 'Which queue item may be removed: a queued one, or a suspended configuration change' is written separately in the host,
- `review-architecture-w3:F-003` src/lib/hub-machine/bridge.ts:1607 — Module boundary: the bridge now reads the session host's private state file itself. savedRefusalOf rebuilds the host's path (control directory, 'remote-sessions', session id) and parses the file with 
- `review-degradation-w3:F-002` src/lib/hub-machine/bridge.ts:749 — The code the host now gives a refused admission does not reach the Hub for a message. admitQueued's new comment says the code tells the Hub whether to deliver the item again, and the commit says every
- `review-frontend-w2:F-001` apps/hub-web/tests/remote-settings-hub.tsx:2 — The header of the shared mock Hub says it is shared by two case files and serves the settings panel. This delta added two more consumers, remote-settings-answers.case.tsx and session-slot.case.tsx, an
- `review-frontend-w3:F-002` src/session/host.ts:1131 — When the host refuses an accepted answer to a direct (not queued) configuration or level card, nothing ends the card's own operation. The refusal belongs to the confirm command, and no deadline timer 
- `review-highload-w1:F-001` apps/hub-web/src/features/remote/work.tsx:699 — Already on main: each queue row gates only on its own request (origin/main apps/hub-web/src/features/remote/work.tsx:694 and :706-707). Pattern Concurrency A, a second operation competing for the sess
- `review-highload-w3:F-001` src/session/host.ts:843 — Pattern Async, a swallowed rejection in new background work. The card-deadline timer ends with `.catch(() => undefined)` and no reason given. endCard drops the card and marks the queue item `rejected`
- `review-layout-w1:LY-801` apps/hub-web/src/features/remote/settings.tsx:151 — holdsSlot treats every answered card as holding the session's slot until the card's deadline plus 30 s. Its comment gives the reason: the panel's next request 'would be refused session-busy'. That rea
- `review-logic-w1:F-001` apps/hub-web/src/features/remote/settings.tsx:151 — holdsSlot takes an answered card as proof that the slot is held until the operation stops reading confirmation-required, the config version moves, or the card's deadline plus 30 s passes. For a worksp
- `review-logic-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:139 — Already on main: queue rows do not hold each other (origin/main apps/hub-web/src/features/remote/work.tsx:706-707, `!stale && !action.isPending` per row). At head the hold is still per QueueRow (work.
- `review-logic-w3:F-002` src/session/host.ts:1088 — Already on main: closing an idle session suspends the queued configuration change but keeps its open confirmation card. `closeOwnedIdleSession` withdraws only execution cards; `pendingConfigurations` 
- `review-security-code-w3:F-001` src/lib/hub-machine/bridge.ts:1607 — The new savedRefusalOf reads the host's saved session state with a raw readFileSync. The host reads the same file through readTranscriptFile (host.ts:127), which refuses a file that is not regular or 
- `review-testing-practices-w1:F-001` apps/hub-web/tests/session-queue.case.tsx:91 — The case 'a removal a machine of an older release refuses is shown as a failure, and can be asked for again' (session-queue.case.tsx:83) makes the operation read answer 409 `recovery-required`. The Hu
- `review-testing-practices-w2:F-001` src/session/host.ts:834 — The new rule here is that a workspace command still waiting on its card ends its reserved run when the card goes for a reason other than an answer. No test drives it. The rule runs on a controller tak
- `review-testing-practices-w2:F-002` src/lib/hub-machine/bridge.ts:1586 — settle-crashed-command got new evidence branches, and only two of them have a test. The new case covers a refused submit-message (no operation at Hub, the saved refusal) and a refused edit-queue (an o
- `review-testing-practices-w2:F-003` src/lib/hub-machine/bridge.refusal-cause.network.test.ts:136 — Two new cases race a real 1.5 s card deadline. Here the same deadline also applies to the first card, which the test itself has to answer through the Hub before the change is queued. If that takes mor
- `review-testing-practices-w2:F-004` src/session/host.test.ts:2537 — The title says that a handler that only reads names its cause, but the assertion compares codes[3] with itself and then asks only that it exists. Any code passes. The case above has the same gap at :2
- `review-testing-practices-w2:F-005` src/lib/hub-machine/bridge.refusal-cause.network.test.ts:191 — The fixture is not the state its comment describes. It sets the item's claim to the last change-config command sent before the turn ends. That is the command that queued the change, and the machine ap
- `review-ui-ux-w1:UX-501` apps/hub-web/src/features/remote/settings.tsx:151 — [State: status accuracy · Nielsen #1, #9] An answered card counts as holding the session's slot until its deadline plus the 30 s grace, unless the config version moves. When the machine refuses the an

## Info (19)
- `review-architecture-w1:F-002` apps/hub-web/src/features/remote/work.tsx:32 — holdsSlot is now the slot rule of four panels, but it and its card-timing helpers (cardEndsAt, cardLive) live in the settings component file. The queue row and the model picker import the settings pan
- `review-architecture-w3:F-004` src/session/host.ts:437 — One condition, two outcomes for a queued message. When the checkout no longer matches the session's baseline, the bridge answers stale-reference before the host is asked, which queue-retry.ts treats a
- `review-degradation-w1:D8-001` apps/hub-web/src/features/remote/settings.tsx:32 — The notice for an answer whose reply was lost says 'You can answer again until the card expires' whenever the card has not expired. It does not look at `allowed`, so it also shows when the buttons are
- `review-degradation-w2:F-003` src/hub/remote-v2/session-operations.ts:33 — Question on mixed versions, Hub at head with a machine on main. A queued change whose admission raised a card has an admission command that ended `applied`, so claimedQueueRow is now false and DELETE 
- `review-degradation-w2:F-004` src/hub/remote-v2/flow-settledness.ts:31 — Already on main: a workspace command's card that ends without an answer sent through the Hub never has its confirmation row marked consumed. Only an answer does that (config.ts:42, session-operations.
- `review-frontend-w1:FE8-001` apps/hub-web/src/features/remote/settings.tsx:205 — An answered level card now holds Save, but the card and its status are rendered only while `chain` is set, and 'Use current versions' (line 357) sets `chain` to null. When the level follows an applied
- `review-frontend-w1:FE8-002` apps/hub-web/src/features/remote/work.tsx:699 — Already on main: each queue row knows only its own request, so while one row's removal waits for the machine, Remove, Save and Reauthorize of every other row stay enabled, and the Hub refuses them ses
- `review-frontend-w3:F-003` apps/hub-web/src/features/remote/settings.tsx:74 — The host now refuses a moved session version as `stale-version` instead of `forbidden`. refusalErrorCode maps that to `policy-changed`, so the panel says the session's configuration or policy changed 
- `review-highload-w1:F-002` apps/hub-web/src/features/remote/settings.tsx:151 — Observation, no change asked. When the Hub accepts an answer and a guard of the host then refuses the confirm-command (a session version that moved in between, for example), the Hub frees the slot but
- `review-logic-w1:F-003` apps/hub-web/src/features/remote/settings.tsx:142 — The comment says the slot is free 'from then on'. At the idle boundary the Hub delivers the queued operation as a new command, which sets row.pending again until the machine answers.
- `review-logic-w3:F-003` src/session/host.ts:437 — A queued message refused at launch now ends as `rejected`. The same line refuses when `routing.validate` does not accept the session's own config, for example while its model is unavailable, so severa
- `review-performance-w1:F-001` apps/hub-web/src/features/remote/work.tsx:697 — The new follow of a queue mutation stops once the receipt is no longer `pending`, but it does not stop when the Hub ends the operation as an HTTP error. useAppliedReceipt gives the predicate the cache
- `review-performance-w2:F-001` src/hub/remote-v2/index.ts:489 — The Hub now calls dispatch() after every command-receipt and session-command-receipt, whether or not the drain added in the same change created a command. Each dispatch() opens a write transaction and
- `review-security-code-w1:SEC8-001` apps/hub-web/src/features/remote/settings.tsx:151 — Not a security defect; owner lens is review-logic or review-frontend. holdsSlot counts an accepted card answer as holding the session's slot until the original operation changes, the config version mo
- `review-security-code-w2:F-001` src/session/host.ts:1212 — Already on main: a confirmation card of a queued configuration change survives a session close and resume. Close suspends the queue item but keeps the card in pendingConfigurations, and resume does no
- `review-testing-practices-w1:F-002` apps/hub-web/tests/session-queue.case.tsx:67 — The title says the Hub would not remove a suspended message or command item, and the file header says the Hub removes a suspended item only of kind `config`. The Hub also accepts the removal of a susp
- `review-testing-practices-w1:F-003` apps/hub-web/tests/remote-settings-hub.tsx:2 — The header of the shared mock Hub still names two users. This delta added two more: remote-settings-answers.case.tsx and session-slot.case.tsx.
- `review-ui-ux-w1:UX-502` apps/hub-web/src/features/remote/settings.tsx:29 — [Copy: certainty of status] The texts around an answer of unknown outcome disagree. Before the deadline the card says it is not known whether the Hub recorded the answer. After the deadline the same c
- `review-ui-ux-w1:UX-503` apps/hub-web/src/features/remote/work.tsx:803 — [Copy: error does not name the next step · Nielsen #9] A misfiled suspended item still shows the Reauthorize form. The Hub refuses it with 'A misfiled queue item cannot be reauthorized; remove it', bu

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "holdsSlot does not see every way the Hub's slot is freed after a card's answer. When the machine refuses the answer because the session version moved in between, the Hub deletes row.pending at once. The original operation stays `confirmation-required`, because the failure is written to the confirm command's own operation, which the panel is never given (the confirm response names the original operation). The config version has not moved either, so holdsSlot keeps reporting the slot as held until the card's deadline (120 s from its creation) plus the 30 s grace. An answer that expires undelivered after 60 s has the same effect. The doc comment at settings.tsx:136-146 names only the machine's next answer to the operation, a moved config version and the clock, so the next reader is told the rule matches the Hub's slot when it does not.",
  "impact": "Trigger: the operator answers a level or configuration card at the moment a turn ends or starts, so the host's session version moves between the Hub's acceptance and host.apply, and the host refuses the answer as stale-version. Outcome: for up to 150 s from the card's creation the panel keeps Save, the level read, the model picker or Run disabled although the Hub would accept a request, and the card says the answer waits for the session. The answer cannot be repeated: the Hub has marked the card consumed. Before this delta Save was not held here. Rated minor: the window is about one message latency, the only cost is a wait that ends by itself or on a remount, and nothing stored is wrong. The undelivered case matters less: Allow once is refused while the machine is known to be offline (sessions.ts:15), and after a Deny the panel usually loses its 60 s controller lease first, which disables Save anyway.",
  "suggested_fix": "Bound the hold by the answer's own delivery deadline as well as the card's: record in card-answers.ts when the answer was given, and stop the hold at the earlier of that time plus the Hub's command lifetime (60 s, READ_ANSWER_MS in reasoning-in-force.ts) and cardEndsAt. That shortens the wait but does not remove it. To end it at once, the confirm response would have to carry the confirm command's operation id so the panel can follow it. If the wait is accepted as it is, name this limit in the comment at settings.tsx:136-146.",
  "evidence": "Read at head, not executed. Refusal: src/session/host.ts:363 compares expectedSessionVersion with record.version, :1129-1131 refuses with stale-version. src/hub/remote-v2/events.ts:367 `delete row.pending; delete row.pendingController;` frees the slot on that receipt, and nothing there changes the original operation. src/hub/remote-v2/session-operations.ts:54-62 marks the card consumed and returns the original operation's id. Expiry: commands.ts:8 (60000 ms), delivery.ts:16-24. Card lifetime: src/session/host.ts:62 (120_000). The test mock names the state: apps/hub-web/tests/remote-settings-hub.tsx:71-72, `settled` once the slot is free with the operation still carded: 'the command expired undelivered (delivery.ts), or the machine refused the answer'. Of the cases that use `settled`, remote-settings-answers.case.tsx:305 and remote-settings-save-chain.case.tsx:822 also move the config version, and remote-settings-save-chain.case.tsx:166 does not assert Save. remote-settings-answers.case.tsx:312 pins that a moved session version does not end the hold.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 151,
  "quote": "latest.status === 'confirmation-required' && answered && latest.confirmation?.expectedConfigVersion === record.config.configVersion && cardLive(latest.confirmation, record, true)",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 151
  },
  "dedupe_key": "hub-web:holdsSlot:answered-card-outlives-hub-slot",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:204 (configuration card: Save and the level read)",
    "apps/hub-web/src/features/remote/settings.tsx:205 (level card: Save and the level read)",
    "apps/hub-web/src/features/remote/settings.tsx:380 (Commands: a command's card)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (model picker's card)",
    "checked, not a member: apps/hub-web/src/features/remote/work.tsx:699 (queue row passes answered=false)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n \"holdsSlot\"` over apps/hub-web/src/features/remote: every call site was read for its `answered` argument. The hold is shared, so one change in holdsSlot covers all four."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same runs as UX-501 for the refusal: slot free in about 0.2 s, original operation still carded, panels held until 150 s after the card. The own operation of the answer does not report a HOST refusal as the finding says: it stays 200 queued; it reads 409 recovery-required only when the bridge refuses before the host is asked. Expiry, cases 'deadline' on the real Hub in real time: Allow once never delivered -> slot free at +79 s, original 200 confirmation-required, own operation 409 command-expired. By then the 60 s controller lease has expired (renewals got 409 session-busy) and a plain claim gets 409 controller-conflict, so Save is disabled for that reason too, as the finding notes. In the panel the hold still applies after control is taken over: enabled 150 s after the card.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "No prior intent: the hold for an answered card and the tests that pin it came with this branch, and at 90d9873db the controls stayed enabled. The Hub frees the slot, the panel does not follow it. Fix limit: a bound by the answer's own delivery deadline only shortens the wait, and following the answer's own operation does not work alone, because it stays queued after an applied, denied or host-refused answer. Only the Hub reporting the slot is exact. Naming the limit in the comment is the smallest acceptable fix."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w1:F-002",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "holdsSlot is now the slot rule of four panels, but it and its card-timing helpers (cardEndsAt, cardLive) live in the settings component file. The queue row and the model picker import the settings panel's module to get it, while its counterpart, the record of answers, got a module of its own (card-answers.ts).",
  "impact": "None today: there is no import cycle and the bundle already contains settings.tsx. This is a placement preference, not a violated rule.",
  "suggested_fix": "Optional, best done together with F-001: move holdsSlot, cardEndsAt, cardLive and ANSWER_GRACE_MS next to useCardAnswers, so the answer's time and the rule that reads it are in one module.",
  "evidence": "settings.tsx:124-151 defines the helpers; imported at work.tsx:32 and session-workspace.tsx:26. `keryx gdgraph affected` on settings.tsx shows session-workspace.tsx, sessions.tsx and work.tsx as dependents; settings.tsx imports none of them.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 32,
  "quote": "import { Commands, holdsSlot } from \"./settings\";",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 32
  },
  "dedupe_key": "hub-web:holdsSlot:module-placement",
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-001",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "The new retry rule decides by the refusal's code, but for a queued message the machine does not send that code. The host's admitQueued now names the cause of every guard refusal, and its comment says the code 'tells Hub whether to deliver the item again (queue-retry.ts)'. The bridge passes the cause on only for session commands, through knownRefusal (bridge.ts:847). The start-turn branch, which admits queued messages, never reads provenRefusal or knownRefusal: without a nonAdmission observation it answers stale-reference for every refusal (bridge.ts:749). stale-reference is in the Hub's `passing` set. So for messages, the most common queue item, the split between passing and final refusals and the session-busy exception on this line cannot take effect.",
  "impact": "A queued message refused by an admitQueued guard for a final cause (scope-denied, controller-conflict, payload-conflict, invalid-arguments) is treated as a passing refusal. While the Hub still sees the same live holder, configuration and policy, it delivers the message again, each time with a new run that ends failed, instead of keeping the fence as the comment at queue-retry.ts:70 says. A session-busy refusal at an unmoved version waits for a new session event as well as the pause, which the exception on this line was written to avoid. The slot is freed either way and nothing runs twice. Main already sends stale-reference here and retried every 5 s, so the outcome is not worse than before; what this delta adds is a rule, and a comment, that do not hold for messages.",
  "suggested_fix": "In the start-turn branch, use the proven cause when there is one and the run receipt's errorCode enum has it, and map the others explicitly: for example session-busy to machine-busy or another passing code, and controller-conflict and invalid-arguments to a final one. Without a protocol change, the smaller option is to say in host.ts:1393 and queue-retry.ts:67 that a message admission always reports stale-reference. Add a bridge case: a queued message refused by an admitQueued guard, asserting the receipt's code and whether the Hub delivers it again.",
  "evidence": "Read at 8f90f025c, not executed. host.ts:1392-1395 (comment and rejected()), :1396-1406 (guards), :1424. bridge.ts:735 (admitQueued for a queued message), :747-749 (receipt), :847 (the only knownRefusal call on a delivery path; the search for knownRefusal and provenRefusal over src/lib/hub-machine and src/session found one more use, the crash evidence at :1594). refusal.ts:16-22. queue-retry.ts:5-7, :48, :67-71. git blame: bridge.ts:749 is from 5e6e33e7f, host.ts:1392-1394 and this rule are from 8f90f025c. A refusal by launchStart is not affected in the same way: refuseStart ends the item as rejected, so it is not delivered again. protocol.md:50 lists the protocol error codes without session-busy, stale-version or controller-conflict; I did not read the run receipt's enum in full. I did not show a live sequence that reaches one of the final guards while the Hub still finds the item deliverable, hence medium confidence.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/queue-retry.ts",
  "line": 69,
  "quote": "requeue(repo,row,queued,receipt.errorCode!=='session-busy'&&pinned===row.record.version);",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 69
  },
  "dedupe_key": "queued-message-refusal-cause-dropped-by-start-turn-receipt",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:749 (start-turn receipt: the cause is dropped; where the fix goes)",
    "src/hub/remote-v2/queue-retry.ts:69 (consumer of the code for run-scoped admissions)",
    "src/session/host.ts:1392-1393 (comment that promises the code reaches the Hub)",
    "checked, correct: src/lib/hub-machine/bridge.ts:847 (session commands, queued configuration changes and queued workspace commands)"
   ],
   "enumeration_method": "`keryx ctx rg --all` for knownRefusal, provenRefusal and nonAdmission over src/lib/hub-machine and src/session without tests (19 matches), then each receipt built in the bridge's command handler was read."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "The mechanism is real, a natural final refusal by the host's guards was not found. Probe 'C3 guard' (admitQueued forced to refuse, payload-conflict and scope-denied, on every delivery): each receipt is not-applied/stale-reference; the Hub sent the message 4 times in 80 s (pauses 5, 10, 20, 40 s), each with a new run that ends failed, and the next message waits. Probe 'C3 consent' (nothing injected; the message carries an ad-hoc consent version the machine does not have): the bridge refuses with local-policy before the host, receipt rejected/stale-reference, delivered 4 times in 100 s, the 5th due. Probe 'C3 busy message' (host disconnected for 200 ms, no renewals): host cause session-busy, receipt not-applied/stale-reference, not sent again in 40 s because it waits for a session event, while a config and a command refused for the same cause went out again after about 19 s. Base 792e97a96: consent delivered 7 times in 100 s; 'C3 busy message' the same as head. 'Always' is too wide: the bridge's own refusals can also say machine-busy, command-expired, quota-exceeded, checkout-dirty or payload-conflict.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The cause of a refusal was asked for refused messages in this round's fix, and the comments at host.ts:1392 and in queue-retry.ts promise it, so a fixed stale-reference is a gap and not a choice. Fix limits: session-busy has no value in the command-receipt enum and must map to machine-offline, not machine-busy, which leaves the item claimed. A final code must also end the item (protocol.md:169), otherwise repeated delivery becomes a stuck head. No natural final refusal by a host guard was found; the bridge's consent refusal (bridge.ts:567) is a real one. Correcting the comments is the smaller option."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "The new terminal failure of a refused queued message is written only when the operation has messageDelivery. That record is created only for POST /messages. A message that was reauthorized or edited is delivered under the operation of that reauthorization or edit, which has none. The host now ends such an item as rejected when the launch is refused (refuseStart), and the comment here says the turn's receipt does not carry that, 'so the message fails here'. For these two kinds it does not fail here or anywhere else: drainSessionQueue had set the operation's response to the admitted TurnReceipt, and releaseQueuedAttempt returns early because the item is no longer queued or suspended.",
  "impact": "GET /operations/<id> of the reauthorization or edit keeps answering 200 with status admitted for a message that was refused for good and never ran. The queue item itself shows rejected, the run ends and the slot is freed, so the panel's queue row is right; a client that follows the operation is not told. Before this delta the item stayed queued and the operation was restored to its accepted receipt, so the stale admitted answer is new.",
  "suggested_fix": "On a rejected item of kind message, set status 409 and deliveryFailure whether or not messageDelivery exists, and keep only the observeMessageDelivery calls behind that check. Add a case to refusal-settlement.network.test.ts: a reauthorized message whose item the machine ends as rejected, asserting that its operation reads machine-rejected.",
  "evidence": "Read at 8f90f025c, not executed. index.ts:194-197 (messageDelivery is created only through initialMessageDelivery for the messages route; the search over src/hub finds no other caller). queue.ts:25-34 (a reauthorized or edited head is drained under its own operation) and :54-55, :65 (response set to the admitted receipt). host.ts:413-416 and :425-433 (refuseStart ends the item; a TurnReceipt emits no receipt event, only queue-changed and session-state). queue-retry.ts:55 (returns false unless the item is queued or suspended). events.ts:325-330 (observeMessageReceipt needs messageDelivery too) and :303-309 (failRejectedDelivery acts only on status rejected; the bridge sends not-applied, bridge.ts:749). read-model.ts:48 (serves deliveryFailure or response). Workspace commands are not affected: refuseStart emits their command-outcome. The managed-work reservation is not affected by this reading (src/hub/work/execution.ts:91-107). The order read is queue-changed before the receipt. If the receipt came first, releaseQueuedAttempt would restore the accepted receipt and the operation would read applied, which is not a failure either. The trigger needs routing.validate or the workspace check to refuse at launch after the bridge's own checks passed (host.ts:437, bridge.ts:713).",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 122,
  "quote": "if (operation.messageDelivery && item.kind === \"message\") {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 122
  },
  "dedupe_key": "reauthorized-message-refused-at-launch-operation-stays-admitted",
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Confirmed for a reauthorized message, not for an edited one. Probe 'C4 reauthorized' (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify8b.network.test.ts -t 'C4 '; the checkout file changes after the real grant and before the host's launch): item rejected v2, run failed, slot free, receipt not-applied/stale-reference, and the reauthorization's operation reads 200 admitted for the 30 s watched. 'C4 edited', same trigger: an edit keeps the message's original operation, and that operation reads 409 machine-rejected, as for an untouched message ('C4 original'); the edit's own operation reads 200 applied. Base 792e97a96: the item stays queued and is delivered again, the reauthorization's operation reads 200 applied, so the stale admitted answer is new.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "protocol.md:169 wants a rejected queued operation to stay visible with its reason, so an operation that still reads admitted after a rejected admission is a defect. The verifier narrowed it: it holds for reauthorized messages, not for edited ones. The stale answer is new in this branch."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-003",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One rule, one implementation (round obligation 7). This delta makes queue-request.ts the home of two queue rules and leaves copies beside it. (1) queueBacklog says which items the machine still holds, queued and suspended alike. drainSessionQueue keeps the same query and predicate inline to find the FIFO head. (2) claimedQueueRow adds another literal of the ended command statuses. The same four names are already in flow-settledness.ts:32 and in four SQL conditions in storage.ts.",
  "impact": "No wrong outcome today: the copies agree. If a queue item state is added or moved in one place only, the Hub's queue limit and its drain disagree about which items are ahead. If a new ended command status is missed in claimedQueueRow, a queue head whose admission ended with it cannot be removed, which is the block this fix was written to end.",
  "suggested_fix": "Use queueBacklog(repo, sessionId) in drainSessionQueue. Export one set of ended command statuses next to StoredCommand, use it in claimedQueueRow and flow-settledness.ts, and build the storage.ts conditions from it if that stays readable.",
  "evidence": "Read at 8f90f025c. queue-request.ts:33-35 and :44-48 (both added by 8f90f025c); queue.ts:17 (from 5e6e33e7f, unchanged); flow-settledness.ts:32; storage.ts:97, :104, :105, :125. The older copies are on main; the new home that does not absorb them is this delta's.",
  "confidence": "high",
  "file": "src/hub/remote-v2/queue-request.ts",
  "line": 34,
  "quote": "return repo.all<QueueRow>(\"remote_queue\", { sessionId }).filter((row) => row.item.state === \"queued\" || row.item.state === \"suspended\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 34
  },
  "dedupe_key": "queue-backlog-and-ended-command-rules-hand-copied",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/queue-request.ts:34 (queueBacklog, the new home)",
    "src/hub/remote-v2/queue.ts:17 (same query and predicate inline)",
    "src/hub/remote-v2/queue-request.ts:47 (ended command statuses, new copy)",
    "src/hub/remote-v2/flow-settledness.ts:32 (same four statuses)",
    "src/hub/remote-v2/storage.ts:97, :104, :105, :125 (same four statuses in SQL)",
    "checked, different question: src/hub/remote-v2/events.ts:123 and queue-retry.ts:55 (test one item's state), src/hub/remote-v2/index.ts:359 (a wider status list)"
   ],
   "enumeration_method": "`keryx ctx rg --all` over src/hub, src/session and src/lib/hub-machine without tests for the queued-or-suspended predicate (11 matches), and over src/hub for the four-status list (6 matches); each Hub remote-v2 match was read."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w2:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The branch created the shared home for this rule and left the inline copy in queue.ts:17 and one more status list, so the duplication is unfinished work and not a choice. The copies agree today, which fits a minor. Fix limit: queueBacklog and one exported status set are enough; building the SQL from the set is optional."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-001",
  "reviewer": "review-architecture",
  "severity": "major",
  "problem": "Already on main: releaseSource closes the source session of `/new`, `/clear` and a same-checkout `/sessions resume` without ending a workspace command that still waits on its confirmation card. This delta made that ending a rule: 'When its card goes for another reason than an answer, the run ends too' (host.ts:833), and it added withdrawExecutions to closeOwnedIdleSession (host.ts:1088) and clearCards to the other paths. releaseSource (host.ts:1285-1290) is the one closing path that was not changed. It sets the state to closed and calls neither. The card's new timer does not repair it: for a closed session it calls dropCard only (host.ts:841), which emits no outcome, so the run stays reserved.",
  "impact": "Trigger: the operator invokes a command whose catalogue entry asks a human (the analysis commands, for example ci.triage), leaves its card unanswered, and sends `/new` from the same session. The Hub accepts `/new`, because the record is idle and the card has already freed the pending slot. Outcome, by reading: the host closes the source, and the Hub refuses that closed session-state with 409 recovery-required because the reserved run is unresolved. The event is never acknowledged, so every later event of that session is refused as a replay gap and the Hub does not show the session closed. The bridge keeps the run and its execution slot. A machine set up with --max-runs 1 then answers machine-busy to every new turn, the new session's included; with 2, one of the two slots is lost. Nothing on this path frees it while the daemon runs.",
  "suggested_fix": "Call withdrawExecutions() in releaseSource before record.state becomes closed, as closeOwnedIdleSession does, so the rejected outcome reaches the Hub ahead of the closed state. Better, let both paths share one 'session is closing' step. Add a real Hub, bridge and host case: an analysis command waiting on its card, then `/new`; assert that the run ends rejected, the source shows closed and a turn runs in the new session with maxConcurrentRuns 1.",
  "evidence": "Read at 8f90f025c, not executed. Host: host.ts:833-834, :841, :1088, :1285-1290, :1317 (the lifecycle guard asks only for an active run), :1355-1356 and :971-982 (executionConfirmation leaves the record idle with no activeRunId). Entry: src/session/commands/analysis.ts:204 (confirmation human). Hub: lifecycle.ts:55-64 (needs state idle, no active run), application-proof.ts:11 (confirmation-required frees the slot), events.ts:31 (closed refused while a run is unresolved), events.ts:22 (contiguous events), index.ts:497-507 (error frame, no ack). Bridge: bridge.ts:466-469 (an error frame is only a notice), :403-413 (the run is released only on a rejected outcome), :715 (machine-busy), :799 (the run is recorded before the card), :1070-1076 (applyLifecycle calls releaseSource with no check for reserved runs). Main: `git blame origin/main` shows the same body at origin/main src/session/host.ts:1118-1123 (commit 5e6e33e7f); main's pendingExecutions set at :814 has no ending on close either.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1289,
  "quote": "syncHistory(); await options.runtime.preserveSession(); releaseSessionLease(opened.lease); record.state = \"closed\"; state(); return structuredClone(record);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1289
  },
  "dedupe_key": "lifecycle-release-source-leaves-carded-run-reserved",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1289 (releaseSource: closes with the card pending; the defect)",
    "src/session/host.ts:841 (the timer of a card on a closed session drops the card and leaves the run)",
    "src/lib/hub-machine/bridge.ts:1034 and :1071 (the two callers of releaseSource: resume into the same checkout, and new or clear)",
    "checked, correct: src/session/host.ts:1088 (closeOwnedIdleSession, also behind the exit command and a when-idle close)",
    "checked, correct: src/session/host.ts:1046, :1063, :1535 and :1572 (plan, approval mode, expired-idle recovery, controller generation change: clearCards)",
    "checked, correct: src/session/host.ts:1231 (queue removal withdraws the item's card)",
    "not claimed: src/session/host.ts:841 for recovery-required, where the effect is unknown and the fence is intended"
   ],
   "enumeration_method": "`keryx ctx rg --all` for releaseSource, pendingExecutions, withdrawExecutions and clearCards over src/session/host.ts (14 matches, each read), and for releaseSource over src/hub/remote-v2, src/lib/hub-machine and src/session without tests (two callers, both in bridge.ts)."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w3:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probes C2a, C2b (r8d-c2.network.test.ts), maxConcurrentRuns 1, same at head and base for /new, /clear and same-checkout sessions.resume. Afterwards: run dispatching, 1 pool row, 1 open run in the bridge; the host's source session is closed (version 3), the Hub's is idle (version 2, event cursor 5) with pending=invoke-command; events 6 (closed), 7 and 8 stay unacknowledged with notices hub-recovery-required, hub-replay-gap, hub-replay-gap. A turn in the new or resumed session is rejected/machine-busy, 0 model calls. For /new and /clear: unchanged after the card's deadline; deny, renew, close and release on the source are 409 session-busy; a turn in another checkout is rejected/machine-busy too. The finding is understated: after one dropped connection the machine does not become ready again (notice replay-gap, connected=false 16 s later), commands for every session stay pending, and a daemon restart does not help. Control C2c, plain close with the card waiting: head ends the run and frees the pool, base wedges the same way.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The close path withdraws waiting executions; releaseSource does not, and no comment, commit or document gives a reason. The verifier showed that the machine cannot come back after a reconnect. The suggested order, withdraw before the closed state, is right. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-002",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "One rule, four implementations (round obligation: one rule, one implementation). 'Which queue item may be removed: a queued one, or a suspended configuration change' is written separately in the host, the terminal adapter, the Hub route and the Hub panel. They are tied only by comments that name each other. The neighbouring busy-policy rule was given one shared home for this reason (src/remote-control/busy-policy.ts), and the panel already imports rules from src/remote-control.",
  "impact": "No wrong outcome found today. The cost is already visible: the round-6 change to this rule reached the Hub and the host but not the panel or the terminal, and round 7 had to file and fix both. The copies also differ now: the Hub admits the removal of a suspended misfiled item of any kind, while the host admits only a config item. I found no way to produce a misfiled message or command, so this is a difference, not a defect.",
  "suggested_fix": "Add one predicate beside entryAdmitsBusyPolicy in src/remote-control, for example queueItemRemovable({ state, kind }), and use it at the four sites. The Hub keeps its own additions, the claimed check and the misfiled row, around that call.",
  "evidence": "Read at 8f90f025c. src/session/host.ts:1228; src/session/commands/terminal-adapter.ts:302; src/hub/remote-v2/session-operations.ts:32-33; apps/hub-web/src/features/remote/work.tsx:712-714. Shared precedent: src/remote-control/busy-policy.ts, and settings.tsx:3-4 for the panel's imports from src/remote-control. History: prior findings review-logic-w2:F-002 and review-testing-practices-w1:F-001.",
  "confidence": "high",
  "file": "src/session/commands/terminal-adapter.ts",
  "line": 302,
  "quote": "const reachable = (entry: Control[\"QueueItem\"]) => entry.state === \"queued\" || (entry.state === \"suspended\" && entry.kind === \"config\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 302
  },
  "dedupe_key": "removable-queue-item-rule-written-four-times",
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w3:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Four copies of the removable-item rule cross the project's duplicated-block threshold (3), and busy-policy.ts is the precedent for one shared rule used by the Hub and the host. The ban on touching src/remote-control in one fix lane explains the copies but is not product intent. Fix limit: the Hub's extra conditions for misfiled and claimed items stay on the Hub side."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-003",
  "reviewer": "review-architecture",
  "severity": "minor",
  "problem": "Module boundary: the bridge now reads the session host's private state file itself. savedRefusalOf rebuilds the host's path (control directory, 'remote-sessions', session id) and parses the file with a raw readFileSync. The host owns that layout and reads the same file through readTranscriptFile, the bounded reader. Only the shape of a saved refusal is owned by the session side (savedRefusal in refusal.ts); the location and the way to read it are not.",
  "impact": "Maintenance cost at bridge.ts:1605. If the host moves or renames its state file, nothing fails to compile and nothing is reported: the catch returns undefined, and settle-crashed-command goes back to saying that nothing is known about a refusal the host did save. The older existence check at bridge.ts:912, which is on main, holds another copy of the path.",
  "suggested_fix": "Export one helper from src/session next to the owner of the file, for example readSavedRefusal(controlDir, sessionId, operationId, digest), built on the same path function and bounded reader host.ts uses. Call it from savedRefusalOf, and use the path function at bridge.ts:912 too.",
  "evidence": "Read at 8f90f025c. bridge.ts:1603-1612 (added by 8f90f025c per git blame) and :912 (origin/main bridge.ts:922); host.ts:80-81 (path) and :127 (readTranscriptFile); bridge.ts:1101 passes controlDir = machineStateDir, so the paths agree today; refusal.ts:24-32 (savedRefusal).",
  "confidence": "high",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 1607,
  "quote": "return savedRefusal(JSON.parse(readFileSync(file, 'utf8')), operationId, canonicalDigest(command.body));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1607
  },
  "dedupe_key": "bridge-reads-session-host-private-state-file",
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w3:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reads its state file through the bounded content reader and says so (host.ts:78-79), and config-dir.ts states that rule for every reader of the shared directory. The bridge's raw read of the same file is an unexplained exception; one helper in src/session fixes both findings. The layering point stands too: the file's shape belongs to the host."
  },
  "source": "internal"
 },
 {
  "id": "review-architecture-w3:F-004",
  "reviewer": "review-architecture",
  "severity": "info",
  "problem": "One condition, two outcomes for a queued message. When the checkout no longer matches the session's baseline, the bridge answers stale-reference before the host is asked, which queue-retry.ts treats as passing, so the item is kept and delivered again. If the same change is first seen by the host's own check a moment later, refuseStart ends the item as rejected for good.",
  "impact": "The operator has to send the message again in the second case. The window is the Hub's authorization round trip. The panel is told that nothing was started, so nothing is hidden. I did not measure how often it happens, and ending the item may be the intended choice.",
  "suggested_fix": "If the difference is not intended, let launchStart keep a queued item for a workspace conflict and answer with a passing code, or state in refuseStart's comment why the host's answer is final.",
  "evidence": "Read at 8f90f025c, not executed. bridge.ts:713-714; host.ts:436-437 and :425-433; src/hub/remote-v2/queue-retry.ts (passing codes: command-expired, machine-offline, stale-reference, stale-version, session-busy).",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 437,
  "quote": "if (!workspace.ok || !routing.validate(record.config)) return refuseStart(operation, workspace.ok ? \"policy-changed\" : \"workspace-conflict\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 437
  },
  "dedupe_key": "queued-message-workspace-conflict-two-outcomes",
  "global_id": "2026-12-21-branch-origin-main-r02#review-architecture-w3:F-004",
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:D8-001",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "The notice for an answer whose reply was lost says 'You can answer again until the card expires' whenever the card has not expired. It does not look at `allowed`, so it also shows when the buttons are disabled because this tab no longer holds the lease the card is bound to. A lost connection long enough to lose the reply can also outlast the 60 s lease.",
  "impact": "The text promises an action the panel does not offer at that moment. Nothing else is lost: Save is disabled without control anyway, and the hold ends with the card's deadline plus 30 s (a card lives 120 s).",
  "suggested_fix": "No change needed in this round. If the copy is touched again, show the 'answer again' half only while the buttons are enabled.",
  "evidence": "settings.tsx:30 computes `allowed` from the lease binding; settings.tsx:32 shows answerUnknown from `answer` and `expired` only; host.ts:62 DECISION_TTL_MS = 120_000; shared.tsx:77 and :110 request a 60 s lease. Refutation tried: a lease renewal does not disable the buttons, because it keeps the lease id and version (sessions.ts:67-79), so only a real loss of control reaches this state. By reading, not run.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 32,
  "quote": "answer==='unknown'&&<Notice>{t('answerUnknown')}</Notice>",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w1:D8-001",
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "Already on main: a refusal whose receipt is lost settles only if the machine is back before the command's 60 s delivery deadline. The Hub marks a delivered, unanswered command `unknown` at the deadline and keeps the session's slot. From then on nothing brings the receipt again: the Hub redelivers only `pending` commands (storage.ts:98), and the machine sends a stored receipt only as the reply to a redelivery (bridge.ts:610-614); its reconnect replay covers events, not receipts. The new `settleExpiredRefusal` (events.ts:291) therefore helps only a receipt that still arrives by itself, so the T27 claim that a refusal settles late 'also after the delivery expired' holds for that case alone.",
  "impact": "Trigger: the host refuses a change without effect, the socket drops before the Hub commits the receipt, and the machine stays away past the deadline (a sleeping laptop, a long Hub restart). Outcome: every later slot-taking request of the session is refused 409 session-busy. The operator tool does not help: `settle-crashed-command` refuses a ledger row that is already `rejected` as stale-reference (bridge.ts:1649).",
  "suggested_fix": "Separate task, by the round-8 rule. Let the Hub ask again for the stored answer of an `unknown` command that still holds a slot, or let the machine resend stored terminal receipts after a reconnect. The Hub side already accepts such a receipt. Until then, name the 60 s limit next to the 'can stay fenced' case in recovery-runbook.md:189.",
  "evidence": "Base diff at main 792e97a96: delivery.ts:22 has the same branch, storage.ts:98 the same `status='pending'` query, bridge.ts:622 the same reply-on-redelivery. Head: index.ts:97-101 runs the expiry on every dispatch, the maintenance timer included, so it fires while the machine is away. Refutation tried: (1) the refusal's own session event is replayed, but events.ts:83 skips a rejected config receipt, and events.ts:116-117 needs a stored `waiting.receipt`, which a lost one is not; (2) session-state frees the slot only through applicationObserved, which needs an accepted or applied command; (3) the new test (bridge.refusal-cause.network.test.ts:226) waits at most 3 s for the resend, inside the deadline. Not executed.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/delivery.ts",
  "line": 24,
  "quote": "if(uncertain&&!control)row.baselineVerified=false;else{delete row.pending;delete row.pendingController;}",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "dedupe_key": "lost-refusal-receipt-after-delivery-deadline-holds-slot",
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/delivery.ts:24",
    "src/hub/remote-v2/storage.ts:98",
    "src/hub/remote-v2/index.ts:101",
    "src/lib/hub-machine/bridge.ts:416",
    "src/lib/hub-machine/bridge.ts:611",
    "src/lib/hub-machine/bridge.ts:1649"
   ],
   "enumeration_method": "keryx ctx rg for deliveredAt and \"unknown\" over src/hub/remote-v2 and for commandReceipt( over src/lib/hub-machine, then each hit read for a path that sends or asks for a stored receipt: only the reply to a redelivery (bridge.ts:611) and settle-crashed-command do."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Same probe, `refused` cases with the machine away past expiry, clock injected and with the real 80 s wait: slot held for good at both commits, settle-crashed-command answers stale-reference. Same defect as review-highload-w2:F-001 (its refusal case), one cause, one task. What the branch adds, settling a refusal that still arrives after expiry, passes at head and fails at base (refusal-settlement.network.test.ts: 8 pass at head, 7 fail at base), but no side ever sends that receipt again, so it does not reach this case.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The accepted limitation (owner-verification.ru.md:203 and :208, commit a1914e51d) is a crash whose effect is unknown. Here the machine holds the stored refusal, or the command never ran, and the protocol's crash matrix asks for stored receipts to be replayed and reconciled. So the limitation does not cover it. Fix limits: resending stored receipts fits the protocol; redelivering an expired command does not (deliveries must be unexpired, expired ones stay tombstoned), so the never-arrived case needs a specification decision. The slot must not be freed by a timer. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-002",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "Already on main: a delivered start-turn or run-scoped workspace command that passes its deadline and is then refused leaves its run `unknown`. The expiry moves the run from `dispatching` to `unknown` (delivery.ts:28). The late refusal now frees the slot, but endRefusedRun acts only on `dispatching`, and releaseQueuedAttempt leaves `unknown` out of its run states (queue-retry.ts:55). For a queued item the attempt is then not given back either, although `command-expired` is in the new `passing` set, so the item waits at the queue head until someone removes it. A queued configuration change has no run and is requeued correctly.",
  "impact": "Trigger: the machine takes the command from its serial queue after the 60 s deadline and answers `rejected` / `command-expired`, and the Hub ran its expiry first. Outcome: a run that never started still counts in activeRuns() (sessions.ts:111, :126) and unresolvedSessionRuns(), so it uses the active-work budget and the session's closed projection is refused (events.ts:31). It clears only through the crash recovery of a run, and that refuses a launch of the running daemon (bridge.ts:1458), so `serve` must be restarted first.",
  "suggested_fix": "Separate task, by the round-8 rule. When a proven `rejected` receipt arrives for the run's own command and the run is `unknown` with no native identity and no admitted turn, end it as rejected and free its capacity, and let releaseQueuedAttempt accept the same state.",
  "evidence": "Base diff at main 792e97a96: events.ts:276 has the same `dispatching` guard, delivery.ts:26 the same move to `unknown`, and queue-retry.ts the same state list. For start-turn main also freed the slot, because a command-receipt had no version check; for a run-scoped session command main could keep the slot, so head is better there. Refutation tried: a reconnect reports observation `unknown` for a run the bridge does not hold (bridge.ts:261-262), which recovery.ts:36 refuses; `transitions.unknown` is empty (events.ts:208). The race is narrow: the refusal must reach the Hub after an expiry pass. New cases of a late refusal do not cover a run. Not executed.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/events.ts",
  "line": 320,
  "quote": "if (!run || run.commandId !== command.envelope.commandId || run.state !== \"dispatching\") return;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "late-refusal-leaves-run-unknown",
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/events.ts:320",
    "src/hub/remote-v2/queue-retry.ts:55",
    "src/hub/remote-v2/delivery.ts:28"
   ],
   "enumeration_method": "keryx ctx rg for \"unknown\" over src/hub/remote-v2 (non-test), then each run-state writer and reader read: these three decide the state of a refused or expired run; recovery.ts:37 is the only exit from unknown."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w2:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "bridge.verify8c3.network.test.ts, start-turn, run-scoped workspace command and queued message, refused `rejected/command-expired` after the Hub's expiry: run stays `unknown` at both commits although nothing ran; with an active-work budget of 1 a message in another session gets 413 quota-exceeded; close is accepted (200 pending) but the Hub refuses the closed projection and the session stays idle/closing. Control with the machine answering first: run `rejected`, budget free, close works. The `unknown` run was repeated with a real 79 s hold at both commits.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "`unknown` stands for missing evidence (protocol.md, transition table), and a rejected receipt is that evidence: events.ts:265-274 on main says it proves nothing was applied, whatever the code. Leaving the run unknown is not a choice. Fix limit: only for the run's own command, with no native identity and no admitted turn; protocol.md:68 leaves every other way out of unknown to reconciliation. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-003",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "Question on mixed versions, Hub at head with a machine on main. A queued change whose admission raised a card has an admission command that ended `applied`, so claimedQueueRow is now false and DELETE is accepted; main refused it as claimed. The host at head withdraws the card (host.ts:1231). The host on main removes the item and keeps the card. If true: Remove succeeds, the card stays answerable, and Allow once still applies the removed configuration change.",
  "impact": "The operator has to press Allow once on the card of a change already removed, so the last explicit answer is still theirs. That is why this is a question and not a defect.",
  "suggested_fix": "Check: with a machine built from main, remove a queued routing change while its card is open, then answer Allow once. If the change applies, refuse the answer on the Hub when the card's queue item is `removed`.",
  "evidence": "main 792e97a96 session-operations.ts:25 refuses any item with an admissionCommandId. main host.ts:1072 removes the item without touching pendingConfigurations, and host.ts:1058 then calls applyConfig(pending.operation, false), which checks the configuration version but not the item. Head config.ts:35-41 does not look at the queue item. Not executed.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 33,
  "quote": "if (!removableSuspended && (q.item.state !== \"queued\" || claimedQueueRow(store.remote, q)))",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w2:F-003",
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-004",
  "reviewer": "review-degradation",
  "severity": "info",
  "problem": "Already on main: a workspace command's card that ends without an answer sent through the Hub never has its confirmation row marked consumed. Only an answer does that (config.ts:42, session-operations.ts:55). T27 adds a second way for a card to end unanswered, `withdrawn`. If true: a legacy flow named by such a command can never be converted, refused 409 execution-unsettled.",
  "impact": "Limited to converting a legacy flow that had a workspace command with an expired or withdrawn card.",
  "suggested_fix": "Check: let such a card expire and call the legacy conversion preview. If it is refused, treat a row whose card deadline has passed as settled.",
  "evidence": "flow-settledness.ts:31 reads `!row.consumed` with no deadline; the caller is src/hub/work/legacy.ts:56. main has the same line and the same two writers. I did not check whether retention deletes these rows, and nothing was executed.",
  "confidence": "low",
  "file": "src/hub/remote-v2/flow-settledness.ts",
  "line": 31,
  "quote": "return 'Legacy command confirmation is unsettled';",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": null
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w2:F-004",
  "source": "internal"
 },
 {
  "id": "review-degradation-w3:F-001",
  "reviewer": "review-degradation",
  "severity": "major",
  "problem": "Already on main: the bridge looks for the queued item only in the host's first queue page. host.queue() without a query returns the first 100 entries of queueItems, and that list keeps every item the session ever had, including applied, admitted, removed and rejected ones. From the 101st item on, a queued message is not found, so the bridge treats its admission as a new turn. It then calls rememberOperation under an id the ledger already holds with other content, which throws payload-conflict after markStarting.",
  "impact": "Trigger: a session that has queued more than 100 items over its life, or one with 100 suspended items of which one is reauthorized, since a reauthorization adds an item. When the 101st item is a message and reaches the head, it never runs. The failure falls into the started branch of commandFailure: the host is set disconnected and, for a start-turn, no receipt is sent. The command was delivered, so the Hub keeps the session's slot and later changes get 409 session-busy. For a queued configuration change or workspace command head is better than main: the conflict is now thrown before the start marker, so the slot is freed, but the item still cannot be admitted. Reauthorizing an item past the first page is refused each time.",
  "suggested_fix": "Look the item up by operation id or queue item id instead of by page: add a host read for one item, or page until hasMore is false in one bridge helper used by all three lookups. The terminal adapter needs the same. Add a case where item 101 is a message and runs.",
  "evidence": "Main: `git show origin/main:src/session/host.ts` lines 40-43 (page, limit 100) and 1321 (queue reads queueItems); `git show origin/main:src/lib/hub-machine/bridge.ts` lines 737, 789 and 813 (the three lookups), 735 (markStarting) and 753 (rememberOperation after it). Head: host.ts:48-51 and :1496; bridge.ts:724, :726, :742; ledger.ts:516-526 (payload-conflict when the content differs); bridge.ts:532-581 (a started start-turn gets setConnected(false) and no receipt). Refutation attempted: looked for pruning of queueItems. A search for push, splice, shift and assignment over host.ts shows only three pushes (:181, :869, :1256), and persist() saves the whole list, so a restart does not shorten it. Looked for a lookup with a cursor: none of the bridge's calls passes a query. The existing full-queue test stops at exactly 100 items (bridge.refusal-cause.network.test.ts:239-245). Not executed.",
  "confidence": "medium",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 726,
  "quote": "const queued = (await hosted.host.queue()).items.find(item => item.operationId === req.messageId && item.state === 'queued');",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 726
  },
  "dedupe_key": "bridge-queue-lookup-first-page-only",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:726 (queued message admission: wedges the slot)",
    "src/lib/hub-machine/bridge.ts:778 (reauthorize: item past the first page is refused recovery-required before the start marker)",
    "src/lib/hub-machine/bridge.ts:802 (queued config or workspace command: refused payload-conflict)",
    "src/session/commands/terminal-adapter.ts:299 (same first-page read; no production importer found)"
   ],
   "enumeration_method": "`keryx ctx rg --all` for `queue(` over src/lib/hub-machine and src/session without tests, and for `.queue()` over src without tests; every call that reads the session host's queue was read."
  },
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w3:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probes C1a-C1d (r8d-c1.network.test.ts), items queued through the Hub's own routes. Message as item 101, same at head and base: notice payload-conflict, start-turn command stays pending without a receipt, run dispatching, the model is never called for messages 101 and 102, Hub pending=start-turn; PUT config, message, renew, release, close and DELETE of the item are all 409 session-busy. Still held after a bridge reconnect and 66 s later (command and run unknown). Head, maxConcurrentRuns 1: a message in another session of the machine was rejected/machine-busy. 100 messages queued and then deleted still count: the next queued message wedges the same way at both commits. Queued config change as item 101: base holds the slot with change-config unknown/recovery-required; head answers rejected/payload-conflict and frees the slot, but the change stays at the head of the queue and the message behind it stays queued; DELETE of the change works, and the message then wedges the slot. Reauthorizing a suspended item past the first page, same at both: rejected/recovery-required, slot free, item stays suspended, DELETE 409 stale-version. Control with 3 filler items: message, config change and reauthorization all work (head only).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "No sign that reading only the first page was chosen: the list is paged, the lookup expects a full list, and nothing names a limit. Confirmed by execution for item 101. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-degradation-w3:F-002",
  "reviewer": "review-degradation",
  "severity": "minor",
  "problem": "The code the host now gives a refused admission does not reach the Hub for a message. admitQueued's new comment says the code tells the Hub whether to deliver the item again, and the commit says every refusal names its cause. That holds for session commands, which go through knownRefusal. The start-turn path still builds its receipt from nonAdmission alone and answers stale-reference for every other refusal, so session-busy, controller-expired, scope-denied and workspace-conflict all arrive as stale-reference.",
  "impact": "The slot is freed and nothing runs twice, so the cost is small. A queued message refused session-busy, for example while the machine's outbox is briefly congested, is not redelivered on the 5 s pause as a queued configuration change is. If the session version has not moved, the Hub reads the code as a refusal of the pins and also waits for a new session event, so on a quiet session the message stays queued until something else happens there. A direct message refused because the checkout changed is reported as a stale reference. The next editor of queue-retry.ts will rely on codes that never arrive for messages.",
  "suggested_fix": "In the start-turn receipt use provenRefusal(result.value) when there is no nonAdmission reason, mapped to the codes command-receipt allows. If its enum has no suitable code, say in the admitQueued comment that a message's cause is not carried.",
  "evidence": "bridge.ts:749 (no use of knownRefusal or provenRefusal; the only caller of knownRefusal on a live command is :847). host.ts:1392-1400 (comment, and session-busy for a guard) and :375 (session-busy while disconnected). queue-retry.ts:69 (`untilChange` is true for any code but session-busy when the pinned version is unchanged) and queue.ts:19 (such an item waits for a newer session event). Refutation attempted: looked for a session event that would wake the item. The admitQueued wrapper (host.ts:1509) emits none, setConnected (host.ts:1599) emits none, and releaseRefusedAttempt writes only a run event (bridge.ts:1206). A controller renewal does emit one, so the wait ends at the next renewal. Base comparison: main maps the code the same way and always waited for a session event, so the outcome is not worse than main; the fix claim is what does not hold. The new redelivery case covers only a configuration change (bridge.refusal-cause.network.test.ts:140-151). Not executed.",
  "confidence": "medium",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 749,
  "quote": "nonAdmission?.reason === 'revoked-or-forbidden' ? 'scope-denied' : 'stale-reference' };",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 749
  },
  "dedupe_key": "start-turn-receipt-drops-host-refusal-code",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:749 (start-turn receipt: code dropped)",
    "src/lib/hub-machine/bridge.ts:847 (session-command receipt: code carried; correct)",
    "src/lib/hub-machine/bridge.ts:1594 (crash settle: code carried; correct)"
   ],
   "enumeration_method": "`keryx ctx rg` for knownRefusal, provenRefusal and savedRefusal over src without tests, then every receipt built after a host.apply or host.admitQueued call in bridge.ts command()."
  },
  "degradation_class": "diff-vs-description",
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main-r02#review-degradation-w3:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The cause of a refusal was asked for refused messages in this round's fix, and the comments at host.ts:1392 and in queue-retry.ts promise it, so a fixed stale-reference is a gap and not a choice. Fix limits: session-busy has no value in the command-receipt enum and must map to machine-offline, not machine-busy, which leaves the item claimed. A final code must also end the item (protocol.md:169), otherwise repeated delivery becomes a stuck head. No natural final refusal by a host guard was found; the bridge's consent refusal (bridge.ts:567) is a real one. Correcting the comments is the smaller option."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE8-001",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "An answered level card now holds Save, but the card and its status are rendered only while `chain` is set, and 'Use current versions' (line 357) sets `chain` to null. When the level follows an applied configuration change, the draft is on the older config version, so that button is on screen next to the level card. If the operator answers the card and then presses it, the card and the level step disappear while the hold stays: Save is disabled and nothing on the panel says why. If the answer is still in flight at that moment, Confirmation unmounts, its per-call onError does not run, and a refused answer stays recorded as `given`.",
  "impact": "Normally the hold ends in one delivery round trip, when the machine reports the level. If the machine does not report, or the in-flight answer was refused, Save stays disabled with no explanation until the card's deadline plus 30 seconds. Nothing wrong is sent, and before this delta the same press met session-busy.",
  "suggested_fix": "Keep the level step on screen while its operation holds the slot (do not clear a `sent` chain in the rebase handler while the level holds), or show the answerAwaiting text beside Save whenever `slotHeld` is true and no card is shown.",
  "evidence": "Read at 8f90f025c, not executed. settings.tsx:357 (setChain(null)), :368-377 (level status and card only inside `chain &&`), :204-205 and :216-217 (the hold does not depend on `chain`), :167 (stale after the config step), :31 (onFailed is a per-call mutate callback), card-answers.ts:37-43 (only `failed` removes a `given` answer).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 205,
  "quote": "|| holdsSlot(level.data, levelReceipt, levelObserved.error !== null, record, answers.of(levelReceipt?.confirmation) !== undefined);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 205
  },
  "dedupe_key": "hub-panel-rebase-hides-answered-level-card-holding-save",
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main-r02#review-frontend-w1:FE8-001",
  "source": "internal"
 },
 {
  "id": "review-frontend-w1:FE8-002",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "Already on main: each queue row knows only its own request, so while one row's removal waits for the machine, Remove, Save and Reauthorize of every other row stay enabled, and the Hub refuses them session-busy. The new hold is per row, while the comment at settings.tsx:139-140 names 'the queue' as a panel that asks this of the operations it sent itself.",
  "impact": "An operator clearing several queue items in a row sees a session-busy refusal on the second one and must press again. The error is shown, and nothing is lost.",
  "suggested_fix": "Separate task: lift the row's followed operation to QueueControls and hold every row while one of them holds the slot.",
  "evidence": "Main at 3334c22b6: apps/hub-web/src/features/remote/work.tsx:706-707 (`allowed` uses only the row's own `action.isPending`). Head: work.tsx:695-714. src/hub/remote-v2/index.ts:218 (idleFence before the queue route). Read, not executed.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 699,
  "quote": "const unanswered = action.isPending || holdsSlot(action.data, receipt, followed.error !== null, record, false);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 699
  },
  "dedupe_key": "hub-queue-rows-hold-only-their-own-slot",
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main-r02#review-frontend-w1:FE8-002",
  "source": "internal"
 },
 {
  "id": "review-frontend-w2:F-001",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "The header of the shared mock Hub says it is shared by two case files and serves the settings panel. This delta added two more consumers, remote-settings-answers.case.tsx and session-slot.case.tsx, and the second one mounts the chat model picker and the Commands panel, not only Settings.",
  "impact": "Someone who changes the mock's slot or card rules and follows the header reruns two of the four files that depend on it, and learns of the break in the other two only from the full suite.",
  "suggested_fix": "Name all four case files on line 2, or say 'shared by every case file that imports it', and say on line 1 that the chat picker and the Commands panel also run against it.",
  "evidence": "apps/hub-web/tests/remote-settings-hub.tsx:1-2 names remote-settings-reasoning.case.tsx and remote-settings-save-chain.case.tsx only. `keryx ctx rg \"from './remote-settings-hub'\" apps/hub-web/tests` lists four importers: remote-settings-reasoning.case.tsx:18, remote-settings-save-chain.case.tsx:18, remote-settings-answers.case.tsx:16, session-slot.case.tsx:14.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 2,
  "quote": "// Shared by remote-settings-reasoning.case.tsx and remote-settings-save-chain.case.tsx.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 2
  },
  "dedupe_key": "hub-web-mock-hub-header-consumers",
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main-r02#review-frontend-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The header names two of the mock's four importers, so it is stale; a stale comment is a minor by the project's own table. Wording such as `every case file that imports it` ages better than a corrected list."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w3:F-001",
  "reviewer": "review-frontend",
  "severity": "major",
  "problem": "Already on main: a card answer that the host refuses publishes a session event the Hub can never ingest, and that stops the session's event stream. For a refused `confirm-command`, opReceipt builds a CommandOutcome named `confirmation`, and the apply wrapper emits it as a `command-outcome` event. The Hub looks that name up in the session's command catalogue, finds no such command, and fails the event with 400. The transaction rolls back, so sessionEventCursor does not move, and every later event of the session fails `replay-gap`. A reconnect replays the same event and fails again.",
  "impact": "Trigger: the operator presses Allow or Deny, the Hub accepts it, and the host refuses it, because the session version moved, the controller lease ran out, or the card's deadline passed on the machine's clock in between. The machine's receipt is a separate frame, so it still frees the slot. From then on the panel gets no state, queue, message or operation change for this session: it shows the old record while the machine keeps working. The window is short, but nothing in the code read recovers from it. The delta did not cause this. Its claim that every refusal is settled holds for the slot, not for the event stream.",
  "suggested_fix": "Do not emit a `command-outcome` for a refused confirm-command: the session-command-receipt already carries the refusal. If the panel needs the fact, let the Hub accept the outcome of a confirm-command by its stored command instead of the catalogue; that also lets machines already in use recover. Add a bridge network test where the host refuses an accepted answer and a later session event still reaches the Hub.",
  "evidence": "Head 8f90f025c: src/session/host.ts:335 (commandName `confirmation`), :1131 and :1202 (refusals of confirm-command), :1503 (emit). src/hub/remote-v2/events.ts:96-100 (catalogue lookup, `if (!entry || ...) fail(400, \"invalid-arguments\", ...)`) and the contiguity check in ingestSessionEvent (`event.sessionEventSeq !== row.record.sessionEventCursor + 1` -> `replay-gap`). src/hub/remote-v2/index.ts:497-509 answers an error frame and sends no ack; src/lib/hub-machine/bridge.ts:466-469 only raises a notice. persistSession (bridge.ts:403) filters nothing. No command named `confirmation` was found in src/session or src/hub. On origin/main (c3a0af504): src/session/host.ts:308, :962, :1033, :1328 and src/hub/remote-v2/events.ts:99 are the same path. The confirm tests found in bridge.queue.network.test.ts are refused by the Hub, not by the host. Found by reading; not reproduced, since this reviewer runs no tests.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1503,
  "quote": "emit({ kind: \"command-outcome\", outcome: receipt }); projected = true;",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 1503
  },
  "class_scope": {
   "sites": [
    "src/session/host.ts:335",
    "src/session/host.ts:1131",
    "src/session/host.ts:1202",
    "src/session/host.ts:1503",
    "src/hub/remote-v2/events.ts:96"
   ],
   "enumeration_method": "keryx ctx rg for the literal \"confirmation\" as a command name over src/session, src/lib/hub-machine and src/hub, and for `command-outcome` over src/lib/hub-machine and src/hub/remote-v2; then read each emit site in host.ts. Every guard refusal of a confirm-command in host.apply reaches the one emit at :1503."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-frontend-w3:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.verify8e.network.test.ts -t 'C1 ' (real Hub + MachineBridge + native host; only the timing is injected, between the Hub's authorization and host.apply) at 8f90f025c and at origin/main c3a0af504. For each cause (session version moved, controller lease ran out, card deadline passed) the Hub accepts Allow once (200 queued), the host refuses it and sends command-outcome 'confirmation' rejected; the Hub answers 400 invalid-arguments 'Command result violates selected schema'; the next session-state gets 409 replay-gap. Hub cursor stays at 10 (host 12) for version, 5 (host 7) for lease and deadline. At head a later message is accepted, its turn-admitted, session-state and message events are all refused replay-gap, the run stays 'starting', the model is never called and the slot is then held by start-turn. At c3a0af504 the slot is held by confirm-command at once. Probe C1b, both commits: after one dropped connection the machine replays the same event, gets the same 400, and never becomes ready again, so a second healthy session on that machine is not served either; same after a Hub restart and a daemon restart. Control C1c (answer not refused): the same reconnect settles and both sessions run a turn. Probe C1d, nothing injected (Deny sent 0-8 ms before the turn is allowed to end): 3 of 23 accepted answers left the Hub's cursor behind at head, 1 of 20 at c3a0af504. Pre-existing on origin/main.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host emits an outcome under a command name that the Hub's catalogue check always refuses. Two sides of one contract disagree, so it cannot be intended, and the verifier showed that one refused answer plus one reconnect takes the machine out. Fix limits: dropping the event does not help a machine whose ledger already holds it, the Hub side has to tolerate it; settle-crashed-command must then rely on the saved refusal. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w3:F-002",
  "reviewer": "review-frontend",
  "severity": "minor",
  "problem": "When the host refuses an accepted answer to a direct (not queued) configuration or level card, nothing ends the card's own operation. The refusal belongs to the confirm command, and no deadline timer is armed for an unqueued card (host.ts:798, `if (queued) armCard(confirmation);`). The Hub has marked the card consumed and freed the slot, but the original operation still reads `confirmation-required`. The panel's new holdsSlot rule reads that as an answered card that still holds the slot.",
  "impact": "The panel says the answer was sent and it is waiting for the session, does not offer the card again, and keeps Save, the command form and the chat model picker disabled until the card's deadline plus 30 s. With the 120 s card window that is up to about 150 s, although the Hub would accept a new request at once. Before this delta the panel did not hold Save on an answered card. It ends by itself and nothing is lost.",
  "suggested_fix": "When the host refuses an answer to a card it still holds, end the card's original operation with the same reason (as endCard does for expired and denied cards), so the panel sees `rejected`. Otherwise have the panel follow the confirm command's own result and drop the hold when it is refused.",
  "evidence": "Head 8f90f025c: host.ts:1131 and :1202 refuse only the confirm operation; host.ts:798 arms a timer for queued cards only. src/hub/remote-v2/config.ts:42 (`pending.consumed = true`) and :37 (a second answer is payload-conflict). apps/hub-web/src/features/remote/settings.tsx:149-151 (holdsSlot) and :204-205 (Save). The mock Hub documents the same state: remote-settings-hub.tsx, CardAnswer `settled`, 'or the machine refused the answer'; the case at remote-settings-answers.case.tsx:301 covers it only when the config version moved too. Independent of F-001: fixing F-001 leaves this state.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1131,
  "quote": "return refuse(operation, code === \"stale-version\" ? \"stale-version\" : \"forbidden\", code);",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 1131
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-frontend-w3:F-002",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.verify8e.network.test.ts -t 'C2 ' at 8f90f025c: after the host refuses the accepted answer to a direct routing card, confirm-command is not-applied/stale-version and the slot is free, but the original operation still reads confirmation-required with its card, also 3 s later; the confirm operation reads 'queued'. The Hub's card row is consumed, a second answer is 409 payload-conflict 'Confirmation already submitted'. The host still holds the card: the same answer put straight to host.apply is applied. Probe C3 with a scratch patch that removes the refused command-outcome (V8P=c) leaves the original operation at confirmation-required for all three causes, so this is independent of F-001. At c3a0af504 the original operation reads the same, but the slot is held as well, so the state 'slot free, card operation not ended' is new. Limit: the panel effect (Save and the model picker held for up to about 150 s) was not run.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The comment at host.ts:1210 that a refused answer leaves the card to its deadline is the branch's own, so it is not prior intent. Its reason also fails: the Hub consumes the card with the answer, so nobody can use the card the host keeps. Fix limits: the end event must go out before the refused outcome, and a host-only fix misses the route where the bridge refuses the authorization before the host is asked."
  },
  "source": "internal"
 },
 {
  "id": "review-frontend-w3:F-003",
  "reviewer": "review-frontend",
  "severity": "info",
  "problem": "The host now refuses a moved session version as `stale-version` instead of `forbidden`. refusalErrorCode maps that to `policy-changed`, so the panel says the session's configuration or policy changed meanwhile. A session version also moves when a turn ends or a lease is renewed, with no configuration or policy change.",
  "impact": "The operator may be told a wrong cause. The advice in the same message (use current versions, pick the level again, request it) is still right, and the earlier text named no cause at all.",
  "suggested_fix": "Word the `changed` copy so it covers a session that moved on, for example 'the session changed meanwhile', in English and Russian.",
  "evidence": "Head 8f90f025c: host.ts:1131; src/session/refusal.ts refusalErrorCode (`reason === \"stale-version\" || reason === \"policy-changed\" ? \"policy-changed\"`); settings.tsx:73-74; levelRefusedChanged in remote.en.ts and remote.ru.ts.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 74,
  "quote": "outcome?.errorCode === 'policy-changed' ? 'changed' : 'unknown';",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 74
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-frontend-w3:F-003",
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-001",
  "reviewer": "review-highload",
  "severity": "minor",
  "problem": "Already on main: each queue row gates only on its own request (origin/main apps/hub-web/src/features/remote/work.tsx:694 and :706-707). Pattern Concurrency A, a second operation competing for the session's one pending slot. This round made the row follow its own operation, but the hold still lives in QueueRow, so the other rows of the same QueueControls panel stay enabled while one row's removal, edit or reauthorization holds the slot. The new comment on holdsSlot (settings.tsx:139-140) says each panel, 'the queue' included, asks this of the operations it sent itself. For the queue that is true of a row, not of the panel. The declared limit 'one panel does not hold another panel's controls' does not name this case.",
  "impact": "Trigger: two removable items in the queue; the operator presses Remove on one and then on the other before the machine answers the first. Outcome: the second request is refused 409 session-busy and the row shows the error. Nothing is lost and the first removal proceeds; the operator takes current versions and presses Remove again. The delta neither caused nor worsened this. What it adds is a comment that tells the next editor the queue is covered.",
  "suggested_fix": "Separate task: lift the hold to QueueControls (each row reports whether its operation holds the slot, and every row's `ready` reads the shared value), with a two-item case in session-queue.case.tsx. In this branch it is enough to say in the comment at settings.tsx:139-140 that the queue asks it per row.",
  "evidence": "Read at 8f90f025c, not executed. work.tsx:661-669 (one QueueRow per item, no shared state), :695-699 (own action and own follow), :711-714 (ready, editable, removable). src/hub/remote-v2/index.ts:218 (idleFence before every session route but open) and commands.ts:16 (sessionCommand sets row.pending for a queue mutation). origin/main read with git blame: work.tsx:694 `const action = useRemoteAction();`, :706-707 the gate with `!action.isPending`. session-queue.case.tsx lists a single item in every case.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 699,
  "quote": "const unanswered = action.isPending || holdsSlot(action.data, receipt, followed.error !== null, record, false);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 699
  },
  "dedupe_key": "hub-panel-queue-row-hold-is-per-row",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:699 (hold per row; the gap)",
    "apps/hub-web/src/features/remote/settings.tsx:139 (the comment that claims the queue)",
    "checked, whole panel held: apps/hub-web/src/features/remote/settings.tsx:204 (Settings), :380 (Commands), apps/hub-web/src/features/remote/session-workspace.tsx:170 (model picker)"
   ],
   "enumeration_method": "keryx ctx rg --all -n 'holdsSlot\\(|slotHeld' apps/hub-web/src: 8 matches in 3 files, every caller read."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-highload-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub at both commits: second DELETE before the first is answered gets 409 session-busy ('An accepted operation is waiting for machine application'); pressed again later it is accepted and both items end removed. Panel with two rows (queue-r8c.case.tsx): after the first Remove is answered `pending`, Remove is enabled on [row 1, row 2] = [false, true] at head and [true, true] at base; the second DELETE goes out and the row shows (session-busy).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The hold is kept per queue row while the Hub has one slot per session. Nothing says the difference is wanted. The second press is refused session-busy and nothing is lost, which fits a minor. The behaviour was on main before the branch (separate task); the comment at settings.tsx:139-140 is the branch's and should say that each queue row holds only for itself."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w1:F-002",
  "reviewer": "review-highload",
  "severity": "info",
  "problem": "Observation, no change asked. When the Hub accepts an answer and a guard of the host then refuses the confirm-command (a session version that moved in between, for example), the Hub frees the slot but the original operation still reads confirmation-required. The panel cannot see that, so it keeps holding Save, the Commands button or the model picker until the card's deadline plus 30 s, although the slot is free.",
  "impact": "Bounded: the host gives a card 120 s, so at most about 150 s with the text 'Your answer was sent. Waiting for the session to act on it.' It needs the session to move between the Hub's authorization and the host's apply. The bound is deliberate and pinned: 'an answer accepted that the machine never acts on holds Save to the end of the grace period and no longer'.",
  "suggested_fix": "None for this round. If it is ever worth closing, the Hub could mark the original operation when its confirm-command ends as a known non-application, and the hold would end by itself.",
  "evidence": "Read, not executed. host.ts:1129-1132, :1202 and :1209 (guard refusals of a confirm-command leave the original operation alone), :62 (DECISION_TTL_MS = 120_000). src/hub/remote-v2/events.ts:360-369 (the slot is freed; failRejectedDelivery acts only on `rejected`, on the confirm's own operation). config.ts:41-45 (the original operation is not rewritten). remote-settings-answers.case.tsx:286-299 and :312-319 (the bound, and that a moved session version does not end the hold).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 151,
  "quote": "record.version <= accepted.sessionVersion : latest.status === 'confirmation-required' && answered",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 151
  },
  "dedupe_key": "hub-panel-hold-outlives-guard-refused-answer",
  "global_id": "2026-12-21-branch-origin-main-r02#review-highload-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-highload-w2:F-001",
  "reviewer": "review-highload",
  "severity": "major",
  "problem": "Already on main: a session command that the Hub sent, and whose answer it did not commit within the command's 60 s life, holds the session's single pending slot for good, although the machine can still prove that nothing was applied. Expiry marks the delivered command `unknown` and keeps `row.pending`. From then on no side sends anything that could free it. The Hub redelivers only commands whose status is `pending` and which are not expired (storage.ts:98, index.ts:101). The bridge sends a stored receipt again only when the Hub redelivers the command (bridge.ts:610-615); its reconnect replays session and run events, not receipts (bridge.ts:213, :416). This round made a late refusal settle the slot (events.ts:291-298, :363-368), and the comment there says 'a lost connection resends it'. That holds only while the command is younger than 60 s.",
  "impact": "Trigger 1: the host refuses a change (busy, stale version), the connection drops before the Hub commits the receipt, and the machine or the Hub is away until the command has expired. Trigger 2: the Hub writes the command to a socket whose machine has just gone to sleep, so the machine never receives it, and the machine returns after the expiry. Outcome in both: every later change of that session (message, configuration, queue removal, controller claim) is refused 409 session-busy. A restart of either side does not help, `settle-crashed-command` has no unresolved ledger command to settle, and the recovery runbook (line 189) says there is no Hub route for a human to lift the fence. The branch did not cause this and narrows it for short outages.",
  "suggested_fix": "Separate task. Let the Hub redeliver an expired `unknown` session command while `row.pending` still names it. The bridge already answers safely: it returns the stored receipt before it looks at the expiry (bridge.ts:610-615), and a command it never claimed is refused `rejected` / `command-expired` before any effect (bridge.ts:619, :554-559). The round's settleExpiredRefusal then frees the slot and names the cause. Alternatively let the bridge re-send, after the event replay on reconnect, the stored receipts of commands the Hub has not confirmed. Add a real Hub and bridge case for each trigger with the outage longer than the command's life. Run commands (`start-turn`) need their own decision, because their run is already `unknown` by then.",
  "evidence": "Read at 8f90f025c, not executed. Same code on origin/main 792e97a96: src/hub/remote-v2/delivery.ts:15 and :22 (delivered and expired becomes `unknown`, slot kept), src/hub/remote-v2/index.ts:97-107 (dispatch loop), src/lib/hub-machine/bridge.ts:427 (replay covers event cursors only) and :622 (the stored receipt is read only when a command arrives), src/hub/remote-v2/guards.ts:31 (idleFence answers session-busy). `git diff origin/main 8f90f025c` shows no change to replay.ts or client.ts, so hello adds no redelivery. The round's case for a late refusal (refusal-settlement.network.test.ts:90-92) expires the command and then has the fake peer send the receipt itself; it does not show that a real bridge would send it.",
  "confidence": "high",
  "file": "src/hub/remote-v2/delivery.ts",
  "line": 24,
  "quote": "if(uncertain&&!control)row.baselineVerified=false;else{delete row.pending;delete row.pendingController;}",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 24
  },
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/delivery.ts:15-16 and :24 (expiry of a delivered command keeps the slot)",
    "src/hub/remote-v2/index.ts:101 (an expired command is never redelivered)",
    "src/hub/remote-v2/storage.ts:98 (dispatchCommands selects `pending` only, so an `unknown` command is never a candidate)",
    "src/lib/hub-machine/bridge.ts:213 and :416 (reconnect replays events, not receipts)",
    "src/lib/hub-machine/bridge.ts:610-615 (the only resend of an ordinary command's stored receipt)",
    "src/hub/remote-v2/events.ts:114-117 (checked: the replayed operation-receipt event settles a refused removal only when a receipt is already stored)",
    "docs/requirements/hub-remote-sessions/recovery-runbook.md:189 (names one case that stays fenced; this one is not named)"
   ],
   "enumeration_method": "Every `delete row.pending` in src/hub without tests (`keryx ctx rg --all`, 8 matches in 5 files) read for what must arrive to reach it, then every place in bridge.ts that sends a command-receipt or session-command-receipt (26 matches) read for whether it can run without a redelivery."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-highload-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real Hub, MachineBridge and host, same probe at 8f90f025c and 3334c22b6 (bridge.verify8c.network.test.ts, C1 cases; logs head/base-c1a, -c1b, -c1real, -c1x). Refusal (`tasks.kill` of an unknown task, not-applied/scope-denied) with its receipt lost, and a command that never reached the machine: after expiry the command is `unknown`, the slot is held, and it is still held after the machine is back, after a further reconnect, after a Hub restart and after a serve restart. Config, message, release, close and takeover all answer 409 session-busy. Same with the real 80 s wait (no clock injection) at both commits. Applied commands do NOT hold it: with only the receipt lost, or the receipt and every event lost, the replayed events free the slot (reasoning, queued submit-message, release-controller).",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The accepted limitation (owner-verification.ru.md:203 and :208, commit a1914e51d) is a crash whose effect is unknown. Here the machine holds the stored refusal, or the command never ran, and the protocol's crash matrix asks for stored receipts to be replayed and reconciled. So the limitation does not cover it. Fix limits: resending stored receipts fits the protocol; redelivering an expired command does not (deliveries must be unexpired, expired ones stay tombstoned), so the never-arrived case needs a specification decision. The slot must not be freed by a timer. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-highload-w3:F-001",
  "reviewer": "review-highload",
  "severity": "minor",
  "problem": "Pattern Async, a swallowed rejection in new background work. The card-deadline timer ends with `.catch(() => undefined)` and no reason given. endCard drops the card and marks the queue item `rejected` in memory first, and only then writes the state file (remember) and emits the outcome. If that write throws, the card and its timer are gone, no event is emitted, and nothing reports it. On the Deny and Remove paths the same failure reaches the bridge as a thrown error; only the timer path is silent.",
  "impact": "Trigger: the session state file cannot be written (for example a full disk) at the moment an unanswered card of a queued change or a queued workspace command reaches its deadline. Outcome: the Hub never receives `rejected`, so it keeps showing the item as queued and the queue behind it does not move. A later Remove is refused stale-version, because the host already holds the item as rejected (host.ts:1218). For a workspace command the reserved run and its pool slot stay taken until the daemon restarts, because the bridge frees them only on the outcome event. Rated minor and not the error-handling default of major: the same disk failure makes every other host operation fail loudly at that time, so this adds a stuck item and a lost trace to an outage that is already visible.",
  "suggested_fix": "Do not end silently. Either write before the card is dropped and arm the timer again in the catch, so the next attempt ends the item, or fence the session as settlePendingClose does when its close is not proven. If the silence is kept, state the reason in a comment, as error-handling.mdc Rule 3 asks. Add a case where the state write fails once at the deadline and the item still ends `rejected`.",
  "evidence": "Read at 8f90f025c, not executed. host.ts:838-843 (timer and catch), :851-863 (endCard: dropCard, rejectQueued, remember, emit), :344-346 and :298-303 (remember calls persist, a synchronous atomic write that can throw), :1218-1219 (a rejected item is refused stale-version). bridge.ts:403-413 (run and pool slot are released only on the rejected command-outcome event). git blame: lines 827-845 are all from 8f90f025c. error-handling.mdc Rule 3 and its severity table. refute: a throwing listener cannot cause this, since emit catches sink errors (host.ts:321); the remaining sources are the file write and receipt validation.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 843,
  "quote": "}).catch(() => undefined); }, Math.max(1, Date.parse(confirmation.expiresAt) - now()));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 843
  },
  "dedupe_key": "card-deadline-timer-swallows-failed-write",
  "class_scope": {
   "sites": [
    "src/session/host.ts:843 (card-deadline timer: the rejection is swallowed; the defect)",
    "src/session/host.ts:618 (settlePendingClose: fire-and-forget without a catch, not swallowed; not changed in this range)",
    "src/session/host.ts:690, :1497, :1509, :1511 (awaited or returned to the caller: correct)"
   ],
   "enumeration_method": "`keryx ctx rg --all 'serialized\\('` over src/session/host.ts (6 matches, complete), each read for what happens to its rejection."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-highload-w3:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.verify8e.network.test.ts -t 'C4 ' at 8f90f025c; the state directory is made read-only for about 1.5 s around the card's deadline, so the real state write fails, then it is writable again. Queued configuration change and queued workspace command alike: the host holds the item as rejected, the Hub still shows it queued and claimed, the operation still reads confirmation-required, no event was sent, no bridge notice, no console output, no unhandled rejection. Remove is accepted by the Hub and refused by the host with stale-version, twice, also after a reconnect plus release and takeover. The message behind never runs, and a new message sent after the takeover does not run either. For the workspace command the run stays 'dispatching' and its pool row stays; with maxConcurrentRuns 1 another session's message is rejected machine-busy. Control without the failure: the item ends rejected at the Hub, the run ends rejected, the pool row is freed and the message behind runs. At c3a0af504 there is no deadline timer: the unanswered item stays queued and the message behind does not run even without a failed write.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "error-handling.mdc Rule 3 asks a catch to say why its fallback is correct, and this one is silent. The timer is new in this branch and the stuck item was confirmed by execution. Either suggested direction works."
  },
  "source": "internal"
 },
 {
  "id": "review-layout-w1:LY-801",
  "reviewer": "review-layout",
  "severity": "minor",
  "problem": "holdsSlot treats every answered card as holding the session's slot until the card's deadline plus 30 s. Its comment gives the reason: the panel's next request 'would be refused session-busy'. That reason is wrong in two states the panel can reach. (1) The answer's request is lost before the Hub records it: the answer reads `unknown`, which counts as answered, but no slot was ever taken. (2) The Hub accepted the answer, and its confirm command ended at the 60 s delivery deadline: the Hub deletes row.pending for an undelivered command, and for a Deny whether delivered or not, while the original operation still reads confirmation-required. The card's own comment in card-answers.ts names state (2) ('after the first answer expired undelivered'), but the hold does not use it.",
  "impact": "Save, the level read, Invoke and the chat's model picker stay disabled although the Hub would accept the request. A card lives 120 s, so the extra hold is at most about 150 s in state (1) and about 90 s in state (2). In state (1) the operator can end it by answering again; in state (2) both card buttons are disabled, so they wait or reload. Nothing wrong is sent or stored, and state (2) needs a machine that did not take or report the answer, hence minor. Before this delta a configuration change with no level to follow, the commands panel and the model picker did not hold in these states; a save with a waiting level already did.",
  "suggested_fix": "End the hold when something proves the slot free. Either follow the answer's own operation and stop holding when it reads command-expired, or stop holding once this panel's lease renewal has been accepted after the answer, because the Hub refuses a renewal while the slot is taken. If the bounded wait is acceptable, say in the holdsSlot comment that an answered card may hold longer than the Hub does, and add it to the named limits.",
  "evidence": "Read at 8f90f025c, not executed. Panel: settings.tsx:149-151 (holdsSlot), :204-205, :351, :359, :380, :403; session-workspace.tsx:170, :299; card-answers.ts:42 (a lost request becomes `unknown`), :44-47 (`of` returns it, and callers test `!== undefined`). Hub: src/hub/remote-v2/commands.ts:8 (expiresAt is 60 s) and :31 (a denying confirm-command has capacity `denial`); delivery.ts:13-19 (the failure goes to the answer's own operation) and :24 (row.pending deleted unless delivered and not a control command); config.ts:41-45 (the original stays carded, and the card is consumed); index.ts:218 with sessions.ts:51 and guards.ts:31 (a renewal is refused session-busy while the slot is held). Card lifetime: src/session/host.ts:62 (DECISION_TTL_MS = 120_000). remote-settings-answers.case.tsx:286-299 pins the hold to the end of the grace only with the mock's slot still taken; no case I read covers a hold with the slot free and the config version unmoved.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 151,
  "quote": "? accepted.sessionVersion !== undefined && record.version <= accepted.sessionVersion : latest.status === 'confirmation-required' && answered",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 151
  },
  "dedupe_key": "panel-hold-outlives-hub-slot-for-answered-card",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:204 (configuration card: Save and the level read)",
    "apps/hub-web/src/features/remote/settings.tsx:205 (level card: Save and the level read)",
    "apps/hub-web/src/features/remote/settings.tsx:380 (commands panel: Invoke)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (chat model picker)",
    "apps/hub-web/src/features/remote/work.tsx:699 (queue row: passes answered=false, not affected)"
   ],
   "enumeration_method": "`keryx ctx rg --all \"holdsSlot|modelHeld|useCardAnswers|modelAction\" apps/hub-web/src`: every holdsSlot call, each read at head."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-layout-w1:LY-801",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "State 1, lost before the Hub recorded it (case '2c'): own operation 404 not-found, the slot was never taken by the answer, original 200 confirmation-required, next request 200. Panel, cases 'claim 2 lost': Save, level read, picker and Invoke disabled, enabled 150 s after the card; the card's buttons stay enabled, so it can be answered again. State 2 (cases 'deadline'): Allow once never delivered, Deny offline and Deny delivered but unanswered all free the slot at +79 s with the original operation still carded and own operation 409 command-expired; Allow once delivered but unanswered keeps the slot (409 recovery-required). The panel stays held until 150 s after the card. Limit for state 2: the lease has expired by the time the slot frees, so the Hub would not take this panel's request either until control is taken over; the extra hold shows only after that.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "No prior intent: the hold for an answered card and the tests that pin it came with this branch, and at 90d9873db the controls stayed enabled. The Hub frees the slot, the panel does not follow it. Fix limit: the answer's own operation is not proof of a free slot (recovery-required was read with the slot free and with it held). An accepted lease renewal is never early but is late, and it is not available once the lease has expired."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-001",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "holdsSlot takes an answered card as proof that the slot is held until the operation stops reading confirmation-required, the config version moves, or the card's deadline plus 30 s passes. For a workspace command with human confirmation (ci.triage, conform.run and the other analysis commands) that is not when the slot is freed. On Allow once the host admits the run and emits turn-admitted and session-state, but no command-outcome; the outcome is emitted only when the run ends. The bridge reports the confirm-command as applied at admission, and the Hub deletes row.pending then. So the original operation still reads confirmation-required for the whole run while the slot is free. This delta added slotHeld to the Commands panel, for every command. Before it, the button was held only by action.isPending. The same branch also over-holds in a second case, in all three panels that pass `answered`: when the answer itself expires undelivered after 60 s, or the host refuses it, the Hub frees the slot and the operation stays carded.",
  "impact": "Trigger: in the Commands panel, invoke an analysis command, press Allow once, then try /status, tasks.kill, demote or interrupt while the run is going. Outcome: Invoke is disabled until the run ends or up to 150 s after the card was raised (120 s card life plus 30 s grace), although the Hub and the host accept these commands on a busy session. The composer's Stop button still works, so cancelling the run has another route; tasks.kill, demote and the read commands have none in this panel.",
  "suggested_fix": "Release the answered branch the way the queued branch is released: keep the session version the answer was sent under (the expectedSessionVersion of the confirm request) in the Answer entry, and hold only while record.version <= that version. Run admission moves the session version, so the panel is freed when the slot is. Add a case to session-slot.case.tsx: answer a command's card, move the record to busy with a higher version while the operation still reads confirmation-required, and expect Invoke enabled for an owned control. The undelivered or refused answer stays bounded by the grace period; name that limit in the comment.",
  "evidence": "Host: src/session/host.ts:1206 (Allow once -> admitCommand), :466-469 (admission emits queue-changed, turn-admitted, session-state; no command-outcome), :606 (command-outcome only in the run's finally). Bridge: src/lib/hub-machine/bridge.ts:847 (status 'applied' for a non-rejected result). Hub: src/hub/remote-v2/events.ts:377-379 with application-proof.ts:11-12 (applied receipt deletes row.pending); events.ts:54-66 (turn-admitted does not update the operation's response); session-operations.ts:56-62 (the confirm changes the stored card, not the original operation). Panel: settings.tsx:380 (slotHeld in Commands; `allowed` admits reads and owned controls while busy), :394 and :403 (Invoke gated by slotHeld). Command definition: src/session/commands/analysis.ts:204. Second case: src/hub/remote-v2/delivery.ts:16 and :24. Found by reading the code; not run.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 151,
  "quote": "latest.status === 'confirmation-required' && answered && latest.confirmation?.expectedConfigVersion === record.config.configVersion && cardLive(latest.confirmation, record, true)",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 151
  },
  "dedupe_key": "holds-slot-answered-card-overhold",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:380",
    "apps/hub-web/src/features/remote/settings.tsx:204",
    "apps/hub-web/src/features/remote/settings.tsx:205",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170"
   ],
   "enumeration_method": "All holdsSlot callers in apps/hub-web/src/features/remote, from the files read in full. The run case reaches only settings.tsx:380, because only Commands can start a workspace command. The undelivered or refused answer reaches all four. work.tsx:699 passes answered=false and is not affected."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w1:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real side: bun test src/lib/hub-machine/verify-r8-slot.network.test.ts, cases '1 run' and '1b run'. Allow once sent under session version 2; the slot is held at +5 ms and free at +79 ms, in the same observed step as session version 3 and state busy. The original operation reads 200 confirmation-required at 0.6, 1.1, 1.6 and 2.1 s, until the run ends (then applied, or rejected after an interrupt). During the run the Hub accepts reasoning.show (200, applied), a lease renewal (200) and interrupt (200, applied, stopped). Panel: cd apps/hub-web && bunx vitest run --reporter=verbose tests/verify-r8-slot.case.tsx, cases 'claim 1'. With the slot free, version +1 and state busy, Invoke is disabled and a press sends nothing for reasoning.show and for interrupt, with no stale-version notice; the same request sent to the mock directly gets 200. Invoke is enabled when the operation turns final (control: disabled at 35 s, enabled at 40 s) or, for a longer run, 150 s after the card was raised. The same probe with the panel source of 90d9873db finds Invoke enabled. tasks.kill, demote and /status were not invoked; interrupt and reasoning.show stand for the owned-control and read classes.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "downgraded",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "severity": "minor",
   "original_severity": "major",
   "intent_signals": [
    {
     "ref": "origin/main:docs/requirements/hub-remote-sessions/owner-verification.ru.md:202",
     "says": "Jev (analysis) variants without local setup are explicit boundaries (spec 3.1): they answer that they are not supported"
    },
    {
     "ref": "origin/main:src/session/commands/analysis.ts:206",
     "says": "an analysis command that is not locally enabled is published as setup-required, reason missing-local-analysis-setup"
    },
    {
     "ref": "src/lib/hub-machine/production.ts:56 (unchanged from origin/main)",
     "says": "the shipped machine publishes its catalogue with no extra contributions, so no analysis command is enabled"
    }
   ],
   "reasoning": "A real defect that this branch introduced, but its major trigger is not offered by a shipped machine. The long run it names (ci.triage, conform.run and the other analysis commands) needs a local analysis setup that production does not wire; main lists that as an explicit boundary. The commands that do ask a human there are rewind.apply, autoreview.start and .stop, connect.test and connect.select. autoreview.start returns once its task has started and connect.test is limited to 10 s, so their runs, and with them the extra hold, are expected to be short; I did not measure them. The verifier's long run used a fixture command. What remains is the refused, lost or expired answer, which three other reviewers report as minor. It still has to be fixed in this branch, and it is major again if analysis is enabled on a machine. Fix limit: the session version alone is early when a run's receipt is lost, never fires for a lost answer or an unmoved refusal, and contradicts the test at remote-settings-answers.case.tsx:312; only the Hub reporting the slot is exact."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-002",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "Already on main: queue rows do not hold each other (origin/main apps/hub-web/src/features/remote/work.tsx:706-707, `!stale && !action.isPending` per row). At head the hold is still per QueueRow (work.tsx:695-699), so while row A's removal waits for the machine, Remove on row B is enabled and the Hub refuses it 409 session-busy. The comment added in this delta says the queue panel asks this of the operations it sent itself, which is not so across rows.",
  "impact": "The refusal is shown, nothing changes, and a repeat works, so the user loses one click. The cost is for the next reader, who will take the queue as covered.",
  "suggested_fix": "Either say 'each queue row' in the comment, or lift the held state to QueueControls and pass it to every row. The second is a separate task.",
  "evidence": "apps/hub-web/src/features/remote/work.tsx:661-669 (one QueueRow per item), :695-699 (own action and followed), :711-714 (ready, removable). src/hub/remote-v2/index.ts:218 applies idleFence to every session mutation except open.",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 139,
  "quote": "Each panel asks this of the operations it sent itself: the settings, the commands,",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 139
  },
  "dedupe_key": "queue-rows-do-not-share-slot-hold",
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w1:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The hold is kept per queue row while the Hub has one slot per session. Nothing says the difference is wanted. The second press is refused session-busy and nothing is lost, which fits a minor. The behaviour was on main before the branch (separate task); the comment at settings.tsx:139-140 is the branch's and should say that each queue row holds only for itself."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-003",
  "reviewer": "review-logic",
  "severity": "info",
  "problem": "The comment says the slot is free 'from then on'. At the idle boundary the Hub delivers the queued operation as a new command, which sets row.pending again until the machine answers.",
  "impact": "In that short window the panel offers a control that the Hub refuses with session-busy. The refusal is shown and clears by itself.",
  "suggested_fix": "Say 'free until the Hub admits it at the idle boundary'. No code change needed.",
  "evidence": "src/hub/remote-v2/queue.ts:58 and :66 (drain sends change-config through sessionCommand); src/hub/remote-v2/commands.ts:16 (sets row.pending).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 142,
  "quote": "answers with `queued` too, and moves the session past the version the operation was accepted under; the slot is free",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 142
  },
  "dedupe_key": "queued-operation-retakes-slot",
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w1:F-003",
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "The fix for a queued change that is refused while it is being delivered covers the refusals the host makes, not the ones the machine bridge makes before the host is asked. The bridge reads the operation and asks for the grant first (bridge.ts:756 and :801). If either request fails (connection to the Hub drops, Hub restarts, Hub answers 409 or 5xx), commandFailure sends `rejected` with `recovery-required`, or with `scope-denied` when the connection changed during the grant (bridge.ts:555). `recovery-required` is not in knownRefusals, so releaseQueuedAttempt returns at line 48 without touching the item; `scope-denied` is known but not in `passing`, so line 42 does not requeue it either. commandReceipt then frees the session slot, failRejectedDelivery skips the operation because its item is claimed, and the item keeps its admissionCommandId. drainSessionQueue stops at that head for good (queue.ts:18).",
  "impact": "Trigger: a configuration change (or a workspace command) is queued during a turn, the turn ends, and the Hub connection drops or the Hub restarts between the Hub's delivery and the machine's grant. The change is never applied and never reported as refused: it reads `queued` on an idle session, and every message queued behind it waits until the operator finds the item and removes it by hand. The same dropped request for a queued message is reported as `stale-reference` and is delivered again. This contradicts protocol.md:169, which this delta wrote: a refusal that clears by itself is delivered again, a final one ends the item as rejected. It is not a regression: on origin/main any refused queued configuration change stuck the same way and could not be removed.",
  "suggested_fix": "Give the bridge's pre-start transport and grant failures of a session command a code that passes, as the start-turn branch does (bridge.ts:567): map machine-request-failed, an aborted request, machine-offline, authorization-not-applied and machine-http-408/409/429/5xx to `machine-offline` or `stale-version`, and keep `recovery-required` for what really needs a person. Alternatively let releaseQueuedAttempt requeue a claimed item on a `rejected` receipt with `recovery-required`, since `rejected` already proves nothing started. Add a network test in which the operation read and the grant request themselves fail for a queued configuration change and for a queued command, then the connection returns and the item is applied.",
  "evidence": "Read at 8f90f025c, not reproduced by a run (exec budget 0). bridge.ts:756 (operation read, `await this.connection!.request(...)`) and :801 `await this.connection!.authorization(...)` both precede markStarting at :812, so row.phase is still `received`. client.ts:192 `throw new MachineError('machine-request-failed', { cause });`, :197 `machine-http-${response.status}`, :206 machine-offline, :218 authorization-not-applied. bridge.ts:555 maps authorization-not-applied and machine-http-403 to `scope-denied` and everything unlisted to `'recovery-required'`, with `status: 'rejected'` (:556); the receipt is stored in the ledger (:557) and sent again after a reconnect. queue-retry.ts:5 knownRefusals has no `recovery-required`; :7 `const passing=new Set(['command-expired','machine-offline','stale-reference','stale-version','session-busy']);`. events.ts:305 returns for a claimed item; events.ts:367 frees row.pending. queue.ts:18 `if (!head || head.item.state !== \"queued\" || head.admissionCommandId) return;`. queue-request.ts:47 makes the item removable once the command is `rejected`, so manual removal is the only way out found. Tests: bridge.refusal-cause.network.test.ts:140-151 only switches the host to disconnected after the grant; in that file and in refusal-settlement.network.test.ts recovery-required appears only with `not-applied`, and scope-denied not at all. Base: origin/main queue-retry.ts has `if(!runId)return false;`, so no admission without a run was ever released there.",
  "confidence": "high",
  "file": "src/hub/remote-v2/queue-retry.ts",
  "line": 48,
  "quote": " if(!['not-applied','rejected'].includes(receipt.status)||receipt.errorCode===null||!knownRefusals.has(receipt.errorCode))return false;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 48
  },
  "dedupe_key": "queued-admission-prestart-refusal-stays-claimed",
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:555 queued change-config: transport, abort, machine-http-409/5xx and invalid answers -> recovery-required; authorization-not-applied, machine-http-403 -> scope-denied (affected)",
    "src/lib/hub-machine/bridge.ts:555 queued workspace command, run or session scope: same mapping; endRefusedRun ends the run, the item stays claimed (affected)",
    "src/lib/hub-machine/bridge.ts:567 queued message (start-turn): unlisted failures -> stale-reference, delivered again (correct); machine-busy from the shared run pool stays machine-busy, which is known but not passing, so the item stays claimed (affected, same on origin/main)",
    "src/hub/remote-v2/queue-retry.ts:7 passing set and :42 requeue for a queued configuration change",
    "src/hub/remote-v2/queue-retry.ts:48 knownRefusals gate and :69 requeue for a queued run",
    "src/hub/remote-v2/queue-retry.ts:31 requeueUndelivered, an admission that expired before it was sent (correct)",
    "src/session/host.ts admitQueued: final guard refusals (controller-conflict, scope-denied, payload-conflict, invalid-arguments) leave the item queued and claimed although protocol.md:169 says a final refusal ends it (affected; removable by hand)",
    "src/session/host.ts admitQueued: policy refusal, denied card, expired card -> item rejected, the next item runs (correct)"
   ],
   "enumeration_method": "Listed the error codes that can reach commandFailure while row.phase is `received` (client.ts request/authorize, bridge.ts:754-811), mapped each through bridge.ts:555 and :567, and compared the result with knownRefusals and passing in queue-retry.ts; then listed the uses of admissionCommandId with `keryx ctx rg releaseQueuedAttempt|requeueUndelivered|admissionCommandId src/hub/remote-v2` and read the refusal returns of host.ts admitQueued."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe 'C2 config' and 'C2 command' (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify8b.network.test.ts -t 'C2 config'), head. Seven faults per kind before the host is asked: operation read with HTTP 500, Hub restart, dropped socket; grant request with HTTP 409, HTTP 500, Hub restart, dropped socket. All 14 end alike: receipt rejected/recovery-required, item queued with its admissionCommandId kept, operation 200 queued, pending slot free, a command's run rejected, session idle, the message behind it not sent in 45 s with the panel renewing its lease. With V8_LONG=1 (config read drop, command grant hub-restart) still so 25 s after another reconnect and 45 s after a Hub restart. PATCH 409 invalid-arguments (only messages can be edited); DELETE 200, then the next message runs. The Hub restart and the dropped socket are real, the HTTP statuses are thrown at the client's request. Base 792e97a96, three faults per kind: the same stuck head, and DELETE is 409 stale-version too. So not new; removal is what the branch adds.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The bridge already answers `rejected`, which by events.ts:265-274 proves that nothing started, yet the queue treats recovery-required as an unknown effect. The older fence comment (queue-retry.ts:70-71) is about holder, policy and role refusals, not about a dropped request, so it does not cover this. Fix limits: machine-offline is not in the session-command-receipt enum, use stale-version or session-busy; if a message's grant failure becomes passing, the leftover `runs` entry (bridge.ts:722) must go too, or the next delivery is refused machine-busy."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w3:F-001",
  "reviewer": "review-logic",
  "severity": "major",
  "problem": "Already on main: a refused `resume-session` leaves the session's pending slot on the Hub held for good. The host refuses a resume without a proven code (`keepsFence`, host.ts:1122), so `knownRefusal` returns `recovery-required` (refusal.ts:72), the bridge sends `not-applied` with it (bridge.ts:847), and `knownNonApplication` (events.ts:272-274) keeps `row.pending`. The comment this delta adds at host.ts:353-356 gives as the reason that the 'Hub settles them by their own receipt'. That is true of a close: lifecycle.ts:40 moves it out of `row.pending` into `pendingClosure`, and closure.ts:6-18 frees that on `rejected`. It is not true of a resume: `row.pending` stays (lifecycle.ts:40 only sets `resumingOperationId`), and closure.ts:29-32 reads only an `applied` resume.",
  "impact": "An operator closes conversation A, opens conversation B on the same checkout, then presses Resume on A. The checkout lease belongs to B, so `reacquire` throws before anything changes and the resume is refused. From then on every action on A except opening it (resume again, controller claim or renew, close, fork, message, settings, queue) answers 409 session-busy, also after B is closed and the checkout is free. I found no path that frees it.",
  "suggested_fix": "Separate task, since main behaves the same. Give the resume refusals that precede any effect their code: the guards at host.ts:1130, :1133, :1150 and :1151, and in `resumeOwnedSession` the pin check and a `reacquire` that threw. Keep the fence for a failure after the lease was reopened (host.ts:1009-1014). Add a bridge test beside bridge.lifecycle.network.test.ts:38 that resumes A while B still holds the checkout, then again after B closes. If the fix is deferred, correct the comment at host.ts:355 now, because it is wrong for a resume.",
  "evidence": "Traced by reading, not run. Main (c3a0af504): src/session/host.ts:982 is the same catch; src/lib/hub-machine/bridge.ts:39-46 `knownRefusal` returns recovery-required for a receipt without `errorCode`, and :857 sends it as not-applied; src/hub/remote-v2/events.ts:252-254 is the same `knownNonApplication`; src/hub/remote-v2/guards.ts:31 `idleFence`. lifecycle.ts, guards.ts, closure.ts, application-proof.ts and checkout-lease.ts are unchanged between merge base 792e97a96 and head. The Hub lets the resume through: `resume` calls `inventory(target,\"existing\")` (lifecycle.ts:104), and the busy-checkout test runs only when launching (lifecycle.ts:96). checkout-lease.ts:39 throws checkout-busy while another lease file exists. The panel enables Resume whenever control is active and the session is not busy (sessions.tsx:441-444). No other exit: the expiry pass skips a command whose status is `not-applied` (delivery.ts:10), and recovery.ts:48 clears the slot only for a resolved run. The existing test covers only the free checkout ('the original can resume when it is free'). host.test.ts:2506 pins the missing code for a stale resume, and T27.md fix 1 decided that close and resume keep the fence, so the choice is deliberate; its stated reason does not hold for resume.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1152,
  "quote": "try { await resumeOwnedSession(request); } catch { return remember(operation, opReceipt(operation, \"rejected\", \"busy\")); }",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1152
  },
  "dedupe_key": "host.resume-session:refusal-holds-hub-slot",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1124 (mismatched payload; close and resume carry no code)",
    "src/session/host.ts:1130 (authority)",
    "src/session/host.ts:1133 (selection in progress)",
    "src/session/host.ts:1150 (turn running)",
    "src/session/host.ts:1151 (stale history or baseline)",
    "src/session/host.ts:1152 (resumeOwnedSession failed, busy checkout included)",
    "src/session/host.ts:355 (comment with the wrong reason)",
    "src/session/host.ts:1320 (`new`, `clear`, `sessions.fork`, `sessions.resume` refused by the lifecycle port: the source session's slot is held; here an effect such as a closed source can precede the refusal, so the fence can be right)",
    "close-session at the same guards: not affected, closure.ts:14 frees pendingClosure"
   ],
   "enumeration_method": "Read host.ts apply() 1122-1154 and 1315-1327 for every `opReceipt(..., \"rejected\", ...)` that does not go through `refuse`; `keryx ctx rg --all -n 'idleFence|lifecycle\\(|row\\.pending\\b|\\.pending\\)' src/hub/remote-v2` for every place that sets or frees the slot; `keryx ctx rg --all -n resumingOperationId src` for every reader of the resume marker."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w3:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe C3a (r8d-c3.network.test.ts), same at head and base: close A, create B on the same checkout, resume A: 200 pending, then operation rejected/busy, command not-applied/recovery-required, A closed on both sides, Hub pending=resume-session. Resume, PUT config, message, renew, release, close and fork of A are 409 session-busy. Still held after B closed, after a bridge reconnect, 66 s later and after a daemon restart; /sessions resume of A from a third session is 409 recovery-required. B and later sessions on the checkout run normally. Control C3b, B closed before the resume: applied, slot free. The comment at src/session/host.ts:353-356 is wrong for a resume: the Hub does not settle a refused resume by its receipt. src/hub/remote-v2/closure.ts frees a close on a rejected receipt, but reads a resume receipt only when it is applied.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Keeping the fence for a refused resume is a fix-lane decision, not the owner's, and its reason does not hold for a resume: closure.ts reads only an applied one. The older comment at events.ts:265-271 wants a refused resume to be retryable. Fix limit: give a code only to refusals raised before the lease is reopened. The behaviour was on main before the branch (separate task); the comment at host.ts:353-356 is the branch's and is wrong now."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w3:F-002",
  "reviewer": "review-logic",
  "severity": "minor",
  "problem": "Already on main: closing an idle session suspends the queued configuration change but keeps its open confirmation card. `closeOwnedIdleSession` withdraws only execution cards; `pendingConfigurations` keeps the card. After a resume under the same controller lease, Allow finds no `queued` item for the operation (host.ts:1208 looks for state `queued`), so `applyConfig` runs as if the change were new, meets a non-empty queue and calls `addQueue` again.",
  "impact": "The operator allows a change and it is not applied. The queue then shows two items for one operation: the suspended original at the head and a new queued copy. The admission looks an item up by operation id and finds the suspended original first, so the copy is refused. The operator can remove both and save again; nothing is lost. It needs a close and a resume within the card's deadline.",
  "suggested_fix": "Separate task. On close, end the configuration cards of the items being suspended, as `withdrawExecutions` does for executions, so a later Allow is refused as stale and the item is reauthorized.",
  "evidence": "Traced by reading, not run. Head: host.ts:1088-1090 (close), 1208 and 1212 (Allow), 774-775 (`addQueue` for a config change when the queue is not empty), 1390 (admission lookup). Main (c3a0af504): src/session/host.ts:926 suspends the items and withdraws no card; :1056 and :1058 are the same lookup and call.",
  "confidence": "medium",
  "file": "src/session/host.ts",
  "line": 1088,
  "quote": "    withdrawExecutions();\n    // Old queued work never replays automatically after close: a later resume reauthorizes it with fresh grants.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1088
  },
  "dedupe_key": "host.closeOwnedIdleSession:config-card-survives",
  "class_scope": {
   "sites": [
    "src/session/host.ts:1088 (close)"
   ],
   "enumeration_method": "Read every caller of dropCard, clearCards, withdrawExecutions and every write to pendingConfigurations in host.ts; the generation change (1568-1572), plan.set and mode.ask clear all cards."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w3:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "protocol.md:169 wants fresh confirmations after a reauthorization, so a configuration card that survives a close is not intended. The verifier saw more harm than reported, under a related finding that is not in this input: the machine cannot reconnect. This judge cannot raise a severity; the coordinator should weigh it. On main before the branch: separate task."
  },
  "source": "internal"
 },
 {
  "id": "review-logic-w3:F-003",
  "reviewer": "review-logic",
  "severity": "info",
  "problem": "A queued message refused at launch now ends as `rejected`. The same line refuses when `routing.validate` does not accept the session's own config, for example while its model is unavailable, so several queued messages can end one after another for one shared cause.",
  "impact": "The operator would send those messages again; their text stays in the queue items. Before this delta the first one stayed stuck and held the rest, which is worse, so no change is asked.",
  "suggested_fix": "None required. If it is seen in practice, treat an unavailable model as a refusal that clears by itself.",
  "evidence": "host.ts:425-433 (`refuseStart` calls `rejectQueued`) and :437. Not run; how often `routing.validate` fails between queueing and admission was not measured.",
  "confidence": "low",
  "file": "src/session/host.ts",
  "line": 437,
  "quote": "if (!workspace.ok || !routing.validate(record.config)) return refuseStart(operation, workspace.ok ? \"policy-changed\" : \"workspace-conflict\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 437
  },
  "dedupe_key": "host.launchStart:queued-message-rejected-on-unavailable-model",
  "global_id": "2026-12-21-branch-origin-main-r02#review-logic-w3:F-003",
  "source": "internal"
 },
 {
  "id": "review-performance-w1:F-001",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "The new follow of a queue mutation stops once the receipt is no longer `pending`, but it does not stop when the Hub ends the operation as an HTTP error. useAppliedReceipt gives the predicate the cached data only. On a final 409 (command-expired or recovery-required) the query has no data, or keeps the last `pending` receipt, so the query stays enabled and every later invalidation batch asks again and gets the same 409. This is a new member of a known class: round-6 review-performance-w1:F-002 reported it for the level, read and configuration follows, and the owner left it as info.",
  "impact": "Trigger: a removal, edit or reauthorization that the machine does not answer before the delivery deadline, or that an older machine refuses with no usable cause. Result: one redundant GET per coalesced batch of session events for that one row, until the operator repeats the action or the panel unmounts. The queue panel stays mounted in a hidden tab. The cost is small, limited to rows the operator acted on, and the panel shows the right state. The count is reasoned, not measured.",
  "suggested_fix": "No change is needed in this round. When the class is taken up, fix it once in useAppliedReceipt: pass query.state.error to the rule and stop on an ApiError with code command-expired or recovery-required.",
  "evidence": "Read at 8f90f025c, not executed. work.tsx:697; apps/hub-web/src/api/remote-hooks.ts useAppliedReceipt (`const latest = data ?? initial; return !!initial?.operationId && !(latest && settled?.(latest))`); src/hub/remote-v2/delivery.ts:13-18 (the operation becomes 409 with deliveryFailure); src/hub/remote-v2/read-model.ts (`json(operation.deliveryFailure ?? operation.response,operation.status)`); apps/hub-web/src/api/browser-invalidations.ts (kind `operation` matches session, config, queue, history and command-catalogue events).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 697,
  "quote": "const followed = useAppliedReceipt(record, action.data, receipt => receipt.status !== \"pending\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 697
  },
  "dedupe_key": "hub-web-operation-follow-ignores-final-delivery-failure",
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/work.tsx:697 (new in this delta)",
    "apps/hub-web/src/features/remote/settings.tsx:156 (configuration follow, no predicate)",
    "apps/hub-web/src/features/remote/settings.tsx:162 (level follow)",
    "apps/hub-web/src/features/remote/settings.tsx:380 (Commands follow, no predicate)",
    "apps/hub-web/src/features/remote/reasoning-in-force.ts:51 (read follow)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:166 (picker follow)",
    "apps/hub-web/src/features/remote/sessions.tsx:623 (outcome list)"
   ],
   "enumeration_method": "keryx ctx rg for useAppliedReceipt over apps/hub-web/src, then each call read for its third argument. All seven share the hook, which never passes the error to the predicate."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-performance-w1:F-001",
  "source": "internal"
 },
 {
  "id": "review-performance-w2:F-001",
  "reviewer": "review-performance",
  "severity": "info",
  "problem": "The Hub now calls dispatch() after every command-receipt and session-command-receipt, whether or not the drain added in the same change created a command. Each dispatch() opens a write transaction and runs two queries over remote_command (dispatchCommands and expiringCommands) that filter on json_extract fields with no matching index, so each reads the whole table. No code in src/hub deletes remote_command rows, so the table grows for the life of the Hub.",
  "impact": "One extra pass per receipt, synchronous on the Hub's single process. The size of the cost is not measured. The same pass already runs on origin/main after every session event and every 20-second heartbeat, so the added share is probably small. For most receipts it finds nothing new, because the drain returns at once on a busy session or an empty queue.",
  "suggested_fix": "No change is needed for this round. If Hub latency is ever measured as a problem, call dispatch() after a receipt only when drainSessionQueue created a command, or add a partial index on remote_command for status 'pending', which would help every existing caller too.",
  "evidence": "Read at 8f90f025c, not executed or timed. index.ts:472 (drain on a receipt) and :489 (dispatch on a receipt), both new in this delta; index.ts:95-112 (dispatch); storage.ts:98 dispatchCommands and :99 expiringCommands; the indexes created at storage.ts:64-70 cover remote_command only by sessionId and operationId. A search for remote_command over src/hub without tests showed no delete.",
  "confidence": "medium",
  "file": "src/hub/remote-v2/index.ts",
  "line": 489,
  "quote": "if (frame.type === \"session-event\" || frame.type === \"session-command-receipt\" || frame.type === \"command-receipt\" || frame.type === \"capability-page\" || frame.type === \"heartbeat\") dispatch();",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 489
  },
  "dedupe_key": "hub-dispatch-full-scan-on-every-receipt",
  "global_id": "2026-12-21-branch-origin-main-r02#review-performance-w2:F-001",
  "source": "internal"
 },
 {
  "id": "review-regression-w2:F-001",
  "reviewer": "review-regression",
  "severity": "major",
  "problem": "queueMutation now lets a PATCH through when the item's admission command has ended (claimedQueueRow), but drainSessionQueue, which this delta did not change, still skips any head that has an admissionCommandId. Nothing drops that id on an edit: the queue-changed projection copies it onto the edited version (events.ts:170), and the only code that deletes it is requeue (queue-retry.ts:15), which runs only for a passing refusal or an admission that expired unsent. So the edit is applied on the machine and in the Hub, and the edited message is never delivered. The fix claim 'an item whose admission has ended is no longer claimed' holds for edit and remove, not for delivery. The comment at queue-retry.ts:6 says such a refusal needs 'a person, or a change of the item', and here a change of the item has no effect.",
  "impact": "Trigger: a message waits in a session's queue; the session goes idle and the Hub sends the start-turn; the machine refuses it with machine-busy because other sessions use up maxConcurrentRuns. The item stays queued with an ended claim. The operator edits the text and presses Save in the queue panel. Outcome: the panel reports the edit as applied, but the message is never sent, also after the machine is free, and it fences every later queue item. Nothing tells the operator that the item is dead; they must remove it and send the message again. On origin/main and at 90d9873db the undelivered item was already stuck, but the same Save was refused with 409 stale-version, so this delta turns an explicit refusal into a false success.",
  "suggested_fix": "Make delivery follow the same rule as the mutation. When a queue-changed event brings a newer version of a still queued item whose claim has ended (claimedQueueRow is false), do not carry admissionCommandId over, and drop retryAfter, retryAfterSessionCursor and retries. Do not simply use claimedQueueRow in the drain: an unedited item with a final refusal would then be sent again at once, without a pause. If an edit is not meant to redeliver, keep refusing PATCH for an item with any admissionCommandId and allow only DELETE. Add a case to refusal-settlement.network.test.ts: queued message, start-turn receipt rejected with machine-busy, PATCH applied, next session-state, and a new start-turn with the edited text arrives.",
  "evidence": "Read at 8f90f025c, not executed. bridge.ts:715-716 throws machine-busy when the machine's run limit is reached, and :567 sends it as a rejected command-receipt. events.ts:359 calls releaseQueuedAttempt; machine-busy is in knownRefusals but not in passing (queue-retry.ts:5, :7), so :69 does not requeue and the claim stays. events.ts:382 stores the command status `rejected`, so claimedQueueRow returns false (queue-request.ts:44-48) and session-operations.ts:33 lets the PATCH through. The host edits in place, keeping queueItemId and operationId (host.ts:1223). events.ts:170 copies existing.admissionCommandId. queue.ts:18 returns on `head.admissionCommandId`; retryableSessions (storage.ts:102) also selects only rows without it. queue.ts is not in the range's changed files. Old guard, origin/main and 90d9873db session-operations.ts: `q.item.state !== \"queued\" || q.admissionCommandId` gives 409. The panel enables Save for every queued item (work.tsx:712, :742). Refutation tried: queueObserved and reconcileSession in work/execution.ts do not clear the claim, and the only test of an ended claim (refusal-settlement.network.test.ts, 'a claim whose admission has ended does not hold its item') removes the item and never edits it.",
  "confidence": "high",
  "file": "src/hub/remote-v2/session-operations.ts",
  "line": 33,
  "quote": "if (!removableSuspended && (q.item.state !== \"queued\" || claimedQueueRow(store.remote, q))) fail(409, \"stale-version\", \"Claimed or suspended item cannot be edited\");",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 33
  },
  "dedupe_key": "edited-queue-item-with-ended-claim-never-delivered",
  "class_scope": {
   "sites": [
    "src/hub/remote-v2/session-operations.ts:33 (accepts the edit once the admission has ended: changed)",
    "src/hub/remote-v2/queue.ts:18 (drain reads the raw claim: the defect's other half, not changed)",
    "src/hub/remote-v2/events.ts:170 (copies the claim onto the edited version)",
    "src/hub/remote-v2/storage.ts:102 (retryableSessions skips a row with a claim)",
    "src/hub/remote-v2/queue-retry.ts:15 (the only place that deletes the claim)",
    "src/hub/remote-v2/recovery.ts:56 (lost-run recovery also reads the raw claim, so it does not suspend such an item; already so on main)",
    "src/hub/remote-v2/flow-settledness.ts:26 (looks up the run of the claim; correct)"
   ],
   "enumeration_method": "keryx ctx rg --all for retryableSessions|drainSessionQueue|releaseQueuedAttempt|requeueUndelivered|claimedQueueRow|admissionCommandId over src/hub and apps/hub-web/src (32 matches in 13 files, complete), then read every non-test site"
  },
  "evidence_kind": "consumer-trace",
  "global_id": "2026-12-21-branch-origin-main-r02#review-regression-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Probe 'C1 original' (GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/lib/hub-machine/bridge.verify8b.network.test.ts -t 'C1 original', real Hub + MachineBridge + native host at 8f90f025c; only the taking of the shared run slots is timed). A queued message is delivered and refused start-turn rejected/machine-busy; the slots are free again at once. For 30 s: item queued v1, admissionCommandId kept (its command is rejected), operation 200 queued, run rejected, pending slot free, next message queued. PATCH: 200, edit operation reads 200 applied, item becomes queued v2 'Edited text' with the same ended claim. No start-turn is sent in the next 60 s, nor in 25 s after a reconnect, nor in 45 s after a Hub restart; the provider never received the edited text. DELETE 200: the next message runs at once. Base 792e97a96, same probe: the item is stuck the same way, PATCH and DELETE both answer 409 stale-version 'Claimed or suspended item cannot be edited', so the false success is new and the working DELETE is an improvement.",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The edit is accepted and reported applied, but the message is never sent; main refused the same edit with 409. The branch's own rule says that an ended admission no longer claims its item, and the drain does not follow it. Fix limits: claimedQueueRow alone in the drain is not enough, because editing a reauthorized message breaks the event stream (on main too). Either cover that case or refuse PATCH and keep DELETE."
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w1:SEC8-001",
  "reviewer": "review-security-code",
  "severity": "info",
  "problem": "Not a security defect; owner lens is review-logic or review-frontend. holdsSlot counts an accepted card answer as holding the session's slot until the original operation changes, the config version moves, or the card's deadline plus 30 s passes. When the host refuses the answer itself, that refusal is recorded under the confirm command's own operation, the Hub frees the slot, and the original operation still reads confirmation-required. The panel follows only the original operation, so it keeps holding.",
  "impact": "Trigger: the Hub accepts Allow once or Deny, and the host then refuses the answer before acting on it, for example because the session version moved between the Hub's authorization and the host's check, or because the host no longer has the card. Outcome: the card says the answer is awaited, and the panel that sent it keeps its own control disabled (Save, Invoke or the chat model picker) although the slot is free. The clock ends the hold: at most the host's 120 s card life plus the 30 s grace. Other panels are not held, nothing wrong is applied and no authority widens. I did not run this and have no measured frequency.",
  "suggested_fix": "Optional. Follow the confirm request's own operation too, and end the hold and the `given` state when it reads rejected. Or name this case in the holdsSlot comment as a known limit.",
  "evidence": "Read at 8f90f025c, not executed. settings.tsx:149-151 (the rule), :204-205 and :380, session-workspace.tsx:170 (its uses with a card). bridge.ts:761 (a confirm command runs under its own commandId as the operation id). host.ts:1131 and :1196-1202 (refusals of the answer, remembered under that id; the original is ended only when its card had expired). events.ts:101 and :113-114 (an outcome updates only the operation it names), :360-369 (slot freed). host.ts:62 (120 s card life). card-answers.ts:44-47 (a given answer stays given).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 151,
  "quote": "? accepted.sessionVersion !== undefined && record.version <= accepted.sessionVersion : latest.status === 'confirmation-required' && answered",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 151
  },
  "dedupe_key": "panel-holds-slot-after-host-refuses-the-card-answer",
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main-r02#review-security-code-w1:SEC8-001",
  "source": "internal"
 },
 {
  "id": "review-security-code-w2:F-001",
  "reviewer": "review-security-code",
  "severity": "info",
  "problem": "Already on main: a confirmation card of a queued configuration change survives a session close and resume. Close suspends the queue item but keeps the card in pendingConfigurations, and resume does not clear it. If the card is then allowed, the queued item is no longer found (it is suspended), so applyConfig runs as an unqueued change and, with queue-at-idle, adds a second queue item under the same operation id.",
  "impact": "By reading only: the queue could show the same change twice, and the second copy would be queued without the explicit reauthorization a suspended item needs. The operator did allow this exact change (operation digest, policy, config version and controller are still checked), and the suspended original stays ahead of the copy until it is removed. I did not establish that the Hub lets this answer through after a close and resume, so no reachable harm is claimed.",
  "suggested_fix": "If this is taken up later: when a session closes, drop the cards of the configuration items it suspends, as withdrawExecutions already does for workspace commands.",
  "evidence": "Head: src/session/host.ts:1088-1090 (close withdraws only pendingExecutions, then suspends queued items), :998-1024 (resume clears no card), :1208-1212 (looks only for a queued item, then calls applyConfig with queued=false), :774-775 (adds a queue item). Same path on origin/main: src/session/host.ts:926, :1056-1058, :658-659. The branch narrows it: a card raised for a queued item now has a deadline timer (host.ts:798, :836-845).",
  "confidence": "low",
  "file": "src/session/host.ts",
  "line": 1212,
  "quote": "const receipt = await applyConfig(pending.operation, queuedItem !== undefined);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": null
  },
  "dedupe_key": "host-config-card-survives-close-resume",
  "blocking_merge": false,
  "global_id": "2026-12-21-branch-origin-main-r02#review-security-code-w2:F-001",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "bridge.verify8c5.network.test.ts: a reauthorized routing change with its card open, close, resume. The card stays answerable through /config/confirm at both commits. Allow once: the host adds a second queue item with the same operation id and replacesOperationId null; the Hub refuses that queue-changed event (stale-reference), so it is never acknowledged, the slot stays with confirm-command, and nothing is applied (routing stays off, config version 1). After the next reconnect the machine is never ready again (0% of 25 s, 20 s after a Hub restart, 20 s after a serve restart), so its other checkout cannot be used either. Deny: harmless at head, holds the slot for good at base.",
   "verifier": "review-verifier"
  },
  "source": "internal"
 },
 {
  "id": "review-security-code-w3:F-001",
  "reviewer": "review-security-code",
  "severity": "minor",
  "problem": "The new savedRefusalOf reads the host's saved session state with a raw readFileSync. The host reads the same file through readTranscriptFile (host.ts:127), which refuses a file that is not regular or is over 64 MiB before it reads. The doc comment of readConfigFile (config-dir.ts:264) says every reader of the shared directory must go through a bounded helper. The surrounding catch cannot replace that check: config-dir.ts:226-236 records that an oversized read aborts the Bun process and a FIFO blocks it, and neither throws.",
  "impact": "No wrong outcome with a normal state file, and no attacker path is shown: the state directory is the operator's own. The cost is hardening. If this file is ever damaged into a huge or non-regular file, settle-crashed-command could abort or hang the live daemon, where the host refuses the same file with a named error. The source guard does not catch it, because its resolver list has no machineStateDir.",
  "suggested_fix": "Use readTranscriptFile(file) in savedRefusalOf, return undefined when it is not ok, and parse read.text inside the existing try. Optionally add machineStateDir( to CONFIG_PATH_RESOLVERS so the guard covers this directory.",
  "evidence": "Read at 8f90f025c, not executed. bridge.ts:1604-1612 (the read), called at :1579, :1590 and :1594. host.ts:127-129 (the same file, bounded, with a named refusal). config-dir.ts:120 (64 MiB), :222-259 (the checks and their reason), :264 (the rule). config-dir.scan.ts:35-49 and :155: keryx ctx rg for machineStateDir in that file gave no match. The abort and hang behaviour is taken from the comments in config-dir.ts and was not reproduced.",
  "confidence": "high",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 1607,
  "quote": "return savedRefusal(JSON.parse(readFileSync(file, 'utf8')), operationId, canonicalDigest(command.body));",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1607
  },
  "dedupe_key": "saved-refusal-read-bypasses-bounded-reader",
  "class_scope": {
   "sites": [
    "src/lib/hub-machine/bridge.ts:1607 (the raw read; the defect)",
    "checked, correct: src/session/host.ts:127 (same file, bounded)",
    "checked, correct: src/lib/hub-machine/secure-state.ts:18 (size and type checked on the descriptor)",
    "checked, not a member: src/lib/hub-machine/bridge.ts:912 (existsSync only)"
   ],
   "enumeration_method": "keryx ctx rg for 'readFileSync(' and 'readTranscriptFile(' over src/lib/hub-machine and src/session without tests (19 matches), and for 'remote-sessions' over src (27 matches). The sites that open the session state file were read."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-security-code-w3:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The host reads its state file through the bounded content reader and says so (host.ts:78-79), and config-dir.ts states that rule for every reader of the shared directory. The bridge's raw read of the same file is an unexplained exception; one helper in src/session fixes both findings. The finding itself names no attacker path; it is upheld as reported."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-001",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The case 'a removal a machine of an older release refuses is shown as a failure, and can be asked for again' (session-queue.case.tsx:83) makes the operation read answer 409 `recovery-required`. The Hub at head does not give that code for this scenario. settleRefusedRemoval (src/hub/remote-v2/events.ts:281-289) frees the slot and fails the operation with `stale-version`, `session-busy` or `machine-rejected`. For a removal, `recovery-required` comes from another event: a delivered command that expired unanswered (src/hub/remote-v2/delivery.ts:19). In that state the Hub still holds the slot (delivery.ts:24), so asking again, which the title promises, would be refused session-busy. The answer a current machine's refusal gives, HTTP 200 with a receipt of status `rejected`, has no case in the queue panel either.",
  "impact": "The panel behaves correctly for all three answers as I read it, so this costs the next maintainer, not the user. The title is taken as the contract for older machines while the fixture shows the expiry. The two refusal answers the Hub really sends to this panel are not pinned: a change to `holdsSlot` or to the `followed` settle rule in work.tsx that kept Remove disabled after a `rejected` receipt would pass this file.",
  "suggested_fix": "Answer this case with 409 `machine-rejected` or `stale-version`. Add a case where the operation read answers `receipt('rejected')` with a reason, and assert the 'Rejected; no application confirmed' status and that Remove is enabled again. Keep the `recovery-required` answer as its own case, titled for a removal the machine never answered.",
  "evidence": "Read at 8f90f025c, not executed. The real path is pinned in the same delta: src/lib/hub-machine/bridge.refusal-cause.network.test.ts:221 expects HTTP 409 with `stale-version` for the older machine's refused remove-queue, :77 expects a `rejected` receipt with reason `stale-version` for a current one, and src/hub/remote-v2/refusal-settlement.network.test.ts:71 expects `stale-version`. `keryx ctx rg --all -n \"remove-queue|'rejected'\" apps/hub-web/tests apps/hub-web/src/features/remote` shows no queue-panel case with a rejected receipt; the only 'rejected' in session-queue.case.tsx is an item state (:66).",
  "confidence": "high",
  "file": "apps/hub-web/tests/session-queue.case.tsx",
  "line": 91,
  "quote": "  operation = () => Response.json({ error: { code: 'recovery-required', message: 'refused' } }, { status: 409 });",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 91
  },
  "dedupe_key": "queue-panel-older-machine-refusal-fixture-code",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w1:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The fixture's recovery-required is what an expiry gives; a refusal from an older machine gives stale-version, session-busy or machine-rejected (events.ts:281-289). The test therefore does not exercise what its name says."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-002",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "The title says the Hub would not remove a suspended message or command item, and the file header says the Hub removes a suspended item only of kind `config`. The Hub also accepts the removal of a suspended misfiled item of any kind (src/hub/remote-v2/session-operations.ts:32). The statement is true only for a well-formed item.",
  "impact": "No known machine release produces a misfiled message or command item: the round-5 case in queue-replacement.network.test.ts:101 builds them by hand. So there is no user effect that I can show, only a comment that is slightly wider than the rule.",
  "suggested_fix": "Say 'a well-formed suspended item' in the header and the title. No code change.",
  "evidence": "Read at 8f90f025c. session-operations.ts:32: `(q.item.kind === \"config\" || misfiledQueueRow(q))`.",
  "confidence": "high",
  "file": "apps/hub-web/tests/session-queue.case.tsx",
  "line": 67,
  "quote": "  test(`a ${state} ${kind} item, which the Hub would not remove, offers no removal`, async () => {",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 67
  },
  "dedupe_key": "queue-panel-title-omits-misfiled-items",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w1:F-002",
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "reviewer": "review-testing-practices",
  "severity": "info",
  "problem": "The header of the shared mock Hub still names two users. This delta added two more: remote-settings-answers.case.tsx and session-slot.case.tsx.",
  "impact": "A maintainer who changes the mock may run only the two named files.",
  "suggested_fix": "Name the four files, or drop the list.",
  "evidence": "`keryx ctx rg --all -n \"remote-settings-hub\" apps/hub-web/tests -g '*.tsx'`: imported by remote-settings-reasoning, remote-settings-save-chain, remote-settings-answers and session-slot.",
  "confidence": "high",
  "file": "apps/hub-web/tests/remote-settings-hub.tsx",
  "line": 2,
  "quote": "// Shared by remote-settings-reasoning.case.tsx and remote-settings-save-chain.case.tsx.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 2
  },
  "dedupe_key": "settings-hub-header-names-two-of-four-users",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w1:F-003",
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-001",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The new rule here is that a workspace command still waiting on its card ends its reserved run when the card goes for a reason other than an answer. No test drives it. The rule runs on a controller takeover (host.ts:1572), a close (:1088), an expired-idle recovery (:1535), an applied plan.set or mode.ask (:1046, :1063) and the removal of a queued command that waits on its card (:1231). The new bridge case covers denied, expired and allowed-after-a-checkout-change only. The one withdrawal test removes a configuration change, which reserves no run.",
  "impact": "The code is right as I read it. The next edit to clearCards or to the removal branch can drop the outcome that names the run, and the suite would not show it. That outcome is what lets the machine end the run and free its capacity.",
  "suggested_fix": "Extend the 'a queued workspace command whose card is ...' loop with two more ends: a takeover, and a DELETE of the item while its card is open. Assert the same things as today: the operation reads rejected, one run ends rejected, poolRows is 0 and the next work runs.",
  "evidence": "Read at 8f90f025c, not executed. `keryx ctx rg -n --all \"confirmation: ?.human|commands/confirm|execution card|pendingExecution\" src --glob '*.test.ts' --glob '*test-support*'`: the host and bridge cases with a human-confirmed workspace command are host.test.ts:1251, :1358 (allow), :1997 (deny), bridge.network.test.ts:247 (deny) and the new loop in bridge.refusal-cause.network.test.ts. None of them withdraws the card. `withdraw` in src/session/host.test.ts matches only :2582, a config change. Mutants M8-HOST-1 to -4.",
  "confidence": "high",
  "file": "src/session/host.ts",
  "line": 834,
  "quote": "const withdrawExecutions = () => { for (const confirmationId of [...pendingExecutions.keys()]) endCard(confirmationId, \"withdrawn\"); };",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 834
  },
  "dedupe_key": "withdrawn-execution-card-run-untested",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w2:F-001",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The existing loop covers denied, expired and allowed after a checkout change; withdrawing a card that has reserved a run has no test. No sign that this was left out on purpose."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-002",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "settle-crashed-command got new evidence branches, and only two of them have a test. The new case covers a refused submit-message (no operation at Hub, the saved refusal) and a refused edit-queue (an operation-receipt event). Three branches have none: the exception for a queue item that ended `rejected`, the code taken from a config-receipt, and the code taken from a command-outcome. The first one decides between `applied` and `not-applied` for a crashed admission.",
  "impact": "If the exception breaks, the older rule wins: any queue event of the operation means applied. The operator would then be told that a refused queued change was applied and need not be sent again. Nothing in the suite would fail.",
  "suggested_fix": "Add 'change-config' to the crash loop: refuse a queued change at its admission, lose the receipt, put the ledger row back to `starting` as the loop does, then settle it. Assert outcome `not-applied`, the cause and a free slot. An unqueued refused change-config would cover the config-receipt code.",
  "evidence": "Read at 8f90f025c, not executed. `keryx ctx rg -n --all \"settle-crashed-command|settled-crashed-command\" src --glob '*.test.ts'`: 5 files. Only bridge.network.test.ts:728 (an applied enqueue) and bridge.refusal-cause.network.test.ts:248 (submit-message, edit-queue) reach crashedCommandEvidence; the other three use a stub or the ledger alone. host.ts:1502 emits the operation-receipt that the edit-queue case takes. Mutants M8-HOST-5 and -6.",
  "confidence": "high",
  "file": "src/lib/hub-machine/bridge.ts",
  "line": 1586,
  "quote": "const refusedItem = matched.some(({ payload }) => payload.kind === 'queue-changed' && payload.item.state === 'rejected');",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 1586
  },
  "dedupe_key": "crashed-admission-evidence-branches-untested",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w2:F-002",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The refusedItem branch decides between applied and not-applied, and no test reaches it. No sign that this was left out on purpose."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-003",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "Two new cases race a real 1.5 s card deadline. Here the same deadline also applies to the first card, which the test itself has to answer through the Hub before the change is queued. If that takes more than 1.5 s, the answer is refused and the case fails in its setup. askedChange then expects that nothing behind the second card has run, which stops being true once that card expires. The `expired` command case (:174-175) reads the queue and the capacity while its card must still be open.",
  "impact": "The support file says that these processes and sockets can take seconds to settle under a loaded parallel run, and its waits allow for at least 10 s. These two cases can fail on a slow runner with no defect in the code. They passed in this round's run.",
  "suggested_fix": "Give the setup the normal deadline and shorten only the card under test, for example with a decision window the test can change after the first answer. If a real deadline has to stay, wait for the expired state and drop the checks that need the card to be open.",
  "evidence": "Read at 8f90f025c; the round's run passed (verify-tests-to-run-part3-1.txt, exit 0). queuedChange answers the first card when `over` has `routing`, and askedChange passes the same options to that machine. bridge.test-support.ts, comment above `wait`: \"Real processes and sockets under a loaded parallel run can take seconds to settle.\" host.ts:795 sets the deadline for every card and :1199 refuses an answer after it. Rated minor, not the major of tdd-workflow Rule 5: this is a network integration test and I saw no failing run.",
  "confidence": "medium",
  "file": "src/lib/hub-machine/bridge.refusal-cause.network.test.ts",
  "line": 136,
  "quote": "const q=await askedChange({decisionTtlMs:1500}),{s,id}=q;",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 136
  },
  "dedupe_key": "refusal-cause-tests-race-1500ms-card-deadline",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w2:F-003",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "Short real deadlines are existing practice on main (2 to 3 s), so the deadline itself is fine. In those tests it covers only the card whose expiry is awaited; here 1.5 s also covers a setup card that must be answered in time, against the support file's note that setup can take seconds. Fix limit: a longer deadline for the setup is enough, the test need not change its shape."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-004",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The title says that a handler that only reads names its cause, but the assertion compares codes[3] with itself and then asks only that it exists. Any code passes. The case above has the same gap at :2499: a reauthorization of an item that is not suspended is checked with toBeDefined(). The two causes are `scope-denied` and `stale-version`.",
  "impact": "Hub acts on the code, not only on its presence: it is what the operator reads as the cause. A wrong mapping in commandRefusalCode or in the reauthorize guard would pass both cases.",
  "suggested_fix": "Write the values: \"scope-denied\" as the fourth code, and toBe(\"stale-version\") at :2499.",
  "evidence": "Read at 8f90f025c, not executed. handlers.ts:81-85 turns a thrown read into errorCode `forbidden`, and commandRefusalCode (:128-129) maps it to `scope-denied`. host.ts:1235-1236 refuses the reauthorization with `stale-version`. Mutant M8-HOST-7.",
  "confidence": "high",
  "file": "src/session/host.test.ts",
  "line": 2537,
  "quote": "expect(codes).toEqual([\"unknown-command\", \"stale-catalogue\", \"invalid-arguments\", codes[3], undefined]); expect(codes[3]).toBeDefined();",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 2537
  },
  "dedupe_key": "refusal-code-asserted-against-itself",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w2:F-004",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "codes[3] is compared with itself, so the assertion cannot fail. The expected values can be read from the code: scope-denied (handlers.ts:128-129) and stale-version from the reauthorize guard."
  },
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w2:F-005",
  "reviewer": "review-testing-practices",
  "severity": "minor",
  "problem": "The fixture is not the state its comment describes. It sets the item's claim to the last change-config command sent before the turn ends. That is the command that queued the change, and the machine applied it. No admission was ever sent or refused here, so the claim points at an `applied` command, not at one that ended `not-applied`.",
  "impact": "claimedQueueRow treats both states alike today, so the case passes for the right reason. If someone narrows its list of ended states, this case would not show that a really wedged session is stuck again. Its title says it would.",
  "suggested_fix": "Let the machine refuse a real admission and put that command's id back on the item, or set the stored command's status to `not-applied` in the same edit. Otherwise reword the comment and name refusal-settlement.network.test.ts:120, which does pin the `not-applied` state on the Hub.",
  "evidence": "Read at 8f90f025c, not executed. `commands('change-config').at(-1)` runs before turn.open(), when queuedChange has sent one change-config command. src/hub/remote-v2/queue-request.ts:44-48 lists applied, not-applied, rejected and expired-unconfirmed as ended. The removal is accepted, so the stored status is one of these.",
  "confidence": "high",
  "file": "src/lib/hub-machine/bridge.refusal-cause.network.test.ts",
  "line": 191,
  "quote": " // The wedge as an earlier release left it: the admission ended, the machine refused it, and the item kept its claim.",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 191
  },
  "dedupe_key": "wedge-fixture-claims-applied-enqueue",
  "global_id": "2026-12-21-branch-origin-main-r02#review-testing-practices-w2:F-005",
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "The fixture records an applied enqueue while its comment says a refused admission, so data and stated case disagree. Aligning either one fixes it."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-501",
  "reviewer": "review-ui-ux",
  "severity": "minor",
  "problem": "[State: status accuracy · Nielsen #1, #9] An answered card counts as holding the session's slot until its deadline plus the 30 s grace, unless the config version moves. When the machine refuses the answer without a config version moving, the Hub frees the slot at once and leaves the original operation carded. The panel follows only the original operation, so it never reads that refusal. It keeps saying 'Your answer was sent. Waiting for the session to act on it.' and keeps Save, the chat model picker and Invoke disabled while nothing holds the slot.",
  "impact": "Trigger: the operator allows the card of a queued configuration change and the host refuses the answer as busy (host.ts:1209), or the session version moved on the machine before the answer was authorized. The change will not apply through this card, because the Hub counts it as answered. The operator is told to wait and cannot send another change for the rest of the card's life (host cards last 120 s) plus 30 s. At 90d9873db the picker, Invoke and a Save with no level to follow stayed usable in this state, so the hold is new. Rated minor: the wait is bounded, a page reload clears it, and nothing stored is wrong.",
  "suggested_fix": "Send each card answer under an operation id the panel knows (useRemoteAction already takes operationId) and follow that operation too. When it fails, drop the hold, replace the waiting notice with 'The session did not accept your answer' and offer a new request. Add a case with held.configOp.answer = 'settled' and an unmoved config version for Settings, the picker and Commands.",
  "evidence": "Read at 8f90f025c, not executed. settings.tsx:149-151 (hold ends only on the deadline, a moved config version or a failed read), :29 and :32 (the waiting notice). Host: src/session/host.ts:1207-1210 (busy refusal; comment: 'a refused one leaves it to its deadline'), :62 (DECISION_TTL_MS = 120_000). Hub: src/hub/remote-v2/events.ts:360-368 (the refusal deletes row.pending and fails command.operationId, which for an answer is the confirmation's own operation: config.ts:41), config.ts:37 (a consumed card is payload-conflict). The mock Hub documents this state ('settled ... or the machine refused the answer', tests/remote-settings-hub.tsx:71-73), but the one hold case that uses it also moves the config version (tests/remote-settings-answers.case.tsx:301-310). The bound itself is deliberate (:287-298, a machine that never acts); this finding is about a machine that did answer. How often a refusal happens in practice was not measured.",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 151,
  "quote": "latest.status === 'confirmation-required' && answered && latest.confirmation?.expectedConfigVersion === record.config.configVersion && cardLive(latest.confirmation, record, true)",
  "locator": {
   "state": "derived",
   "method": "substring",
   "reported_line": 151
  },
  "dedupe_key": "hub-panel-refused-card-answer-keeps-hold-and-waiting-notice",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/remote/settings.tsx:204 (configuration change; Save and the level read)",
    "apps/hub-web/src/features/remote/settings.tsx:205 (level command; Save and the level read)",
    "apps/hub-web/src/features/remote/settings.tsx:380 (Commands; Invoke)",
    "apps/hub-web/src/features/remote/session-workspace.tsx:170 (chat model picker)"
   ],
   "enumeration_method": "keryx ctx rg --all 'useAppliedReceipt|holdsSlot|useCardAnswers|<Confirmation' apps/hub-web/src: five holdsSlot calls; work.tsx:699 passes answered=false and is not affected."
  },
  "global_id": "2026-12-21-branch-origin-main-r02#review-ui-ux-w1:UX-501",
  "verification": {
   "verdict": "confirmed",
   "method": "execution",
   "evidence": "Real side, cases '2a', '2d', '2e': the session version moves before the answer is authorized -> slot free at +183 ms (host refusal) or +176 ms (bridge refusal), the original operation stays 200 confirmation-required, the config version stays 1, and after the host refusal the next request is accepted (200). Panel, cases 'claim 2 refused': Save, the level read, the chat model picker and Invoke are all disabled with the slot free, and enabled 150 s after the card was raised. With the panel source of 90d9873db the probe's 'disabled' assertion fails in all four panels. Limit: of the two triggers named, the stale-version one reproduces. The busy one (host.ts:1209, a QUEUED change with a card) was not constructed; a card raised while idle and answered during a turn made the original operation read rejected, which frees the panel at once (case '2b').",
   "verifier": "review-verifier"
  },
  "premise": {
   "verdict": "upheld",
   "judge": "review-premise",
   "model": "claude-opus-5-5",
   "reasoning": "No prior intent: the hold for an answered card and the tests that pin it came with this branch, and at 90d9873db the controls stayed enabled. The Hub frees the slot, the panel does not follow it. The waiting notice is also untrue after a refusal. Fix limit: following the answer's own operation does not end the hold after a host refusal, because that operation stays queued; only the Hub reporting the slot is exact. Of the two triggers, the version-moved one was reproduced; the busy one was not constructed."
  },
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-502",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[Copy: certainty of status] The texts around an answer of unknown outcome disagree. Before the deadline the card says it is not known whether the Hub recorded the answer. After the deadline the same card says 'Your answer was sent. Waiting for the session to act on it.', and at the end of the grace the chain says the card 'was answered'. The first text also promises 'You can answer again until the card expires', but the buttons follow `allowed`, so they are disabled once control is lost or the config version moved.",
  "impact": "Only after a lost reply. The operator may take an unconfirmed answer for a recorded one, or look for a button that is disabled. The wait and the outcome are right.",
  "suggested_fix": "For an unknown answer past the deadline, say that the panel is still checking whether the change applied. Show the 'You can answer again' sentence only while `allowed` is true.",
  "evidence": "Read, not rendered. settings.tsx:29-32; remote.en.ts and remote.ru.ts line 104 (answerAwaiting, answerUnknown, levelSkippedConfirmLapsed). The cases pin the sequence: tests/session-slot.case.tsx:98-116 and tests/remote-settings-answers.case.tsx:93-107. A lease renewal does not disable the buttons: it keeps the lease version (src/hub/remote-v2/sessions.ts:67-79).",
  "confidence": "high",
  "file": "apps/hub-web/src/features/remote/settings.tsx",
  "line": 29,
  "quote": "const awaitingSession=(recorded||(answer==='unknown'&&expired))&&now<cardEndsAt(card.expiresAt,true);",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 29
  },
  "dedupe_key": "hub-panel-unknown-answer-copy-inconsistent",
  "global_id": "2026-12-21-branch-origin-main-r02#review-ui-ux-w1:UX-502",
  "source": "internal"
 },
 {
  "id": "review-ui-ux-w1:UX-503",
  "reviewer": "review-ui-ux",
  "severity": "info",
  "problem": "[Copy: error does not name the next step · Nielsen #9] A misfiled suspended item still shows the Reauthorize form. The Hub refuses it with 'A misfiled queue item cannot be reauthorized; remove it', but the panel drops the Hub's message, shows its own text for the code and adds the generic 'Base versions changed' sentence it adds to every 409.",
  "impact": "Only for items an older machine left behind. The operator picks an association, is refused, and is not told that Remove is the way out. Remove now works on the same row, so there is an exit.",
  "suggested_fix": "On a refused reauthorization of a suspended configuration item, add one sentence: if it cannot be reauthorized, remove it and request the change again.",
  "evidence": "Read, not executed. work.tsx:793-820 (the form shows for every suspended item), :714 (Remove enabled for a suspended config item). src/hub/remote-v2/session-operations.ts:26 (the refusal). shared.tsx:15 (error text plus the stale sentence on any 409).",
  "confidence": "medium",
  "file": "apps/hub-web/src/features/remote/work.tsx",
  "line": 803,
  "quote": "disabled={!ready || !association}",
  "locator": {
   "state": "derived",
   "method": "exact",
   "reported_line": 803
  },
  "dedupe_key": "hub-queue-misfiled-reauthorize-refusal-does-not-name-remove",
  "global_id": "2026-12-21-branch-origin-main-r02#review-ui-ux-w1:UX-503",
  "source": "internal"
 }
]
```

## Token spend

token spend: unknown (28 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
