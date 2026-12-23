**Changes requested — 2 Major, 18 Minor, 1 question.** The turn trace, stall rules and lost-lease notice work and are mostly well tested, but `turn.end` gives the wrong outcome for a failed model call in every interactive host, and one new save-refusal path has no test.
Reviewed `841f07f4b` against `f36105b7c` · round 1 in this checkout (the earlier round's package was not available) · 24 files, +1504/−380 · CI green.
Evidence level: ran — the 191 impacted tests and the changed tests at the head, the failing tests again on the base, probes for the main findings, and a 117-mutant pass. Typecheck, lint and build were not run locally; CI covers typecheck and lint.

### Prior findings

The earlier findings were supplied as text with the review request and carry no ids. Each was checked against the code at `841f07f4b`.

| Finding | Status | Evidence |
|---|---|---|
| Lease lost during a parallel batch left no `output_skipped` row | closed | mutants A25, A30 killed |
| `turn.end` said completed for every returned turn | partial | see the Major below |
| Another turn's call hid a stall | closed | mutants D01, D02, A07 killed |
| Reviewer's question reported as a stall | partial | turn fixed; parent call is not |
| Desktop journal rows did not name the session | partial | `call.*`, `turn.phase`, `turn.end` do not |
| Readline shell never printed "Not saved" | closed | mutants S03, S05 killed |
| Per-turn step history in dumps | closed | mutants D12, D33 killed |
| Lease loss journaled more than once | closed | mutants L01, L02 killed; one emitter |
| Journal path shown as Desktop exit reason | closed | path no longer printed |
| Notice shown for agent messages and queued lines | partial | chat loop still shows it |
| `TURN_PHASES` typing | closed | one typed table, read |
| `leaseMarker` comment misplaced | closed | comment moved, read |
| Docs claim on journal growth | closed | wording now limited to trace |
| Test gaps | partial | 38 of 117 mutants survive |

Left open on purpose by the author, not raised again: no clean-up of old `acp-*` journals, and no behaviour test for the full-screen shell's call to the notice rule.

### Major

**review-logic-w1:F-001. A failed model call is journaled as `interrupted` in every interactive host.** [`src/commands/agent.ts:2912`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.ts#L2912), in the diff.
With `recovery` set, the core returns `finishReason: "interrupted"` together with `providerError`, and this expression tests `finishReason` first, so `provider-error` is never chosen. The full-screen shell, both readline turns and Keryx Desktop all pass `recovery`. Probe: an authentication error with `recovery: {}`, and retries that ran out with `maxRetries`, both journaled `outcome: "interrupted"`; without `recovery` the row says `provider-error`. An expired key therefore reads as an operator stop, although the body, CHANGELOG and guide promise the distinction.
Also at: `src/commands/agent.ts:4676` (the overload retry limit returns no `providerError`) and `src/commands/agent.ts:5789` (a failed wrap-up request is journaled `completed`). Both were reproduced.
Fix: test the abort signal first, then `providerError`, then `finishReason`; return the provider error from the overload-limit exit; let the wrap-up report its failure. The fix was not run.
Reported independently by review-logic, review-degradation and review-testing-practices.

**review-testing-practices-w2:F-103. No test covers the full-screen shell's record of a refused save.** [`src/tui/tui-session-lease.ts:211`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/tui/tui-session-lease.ts#L211), in the diff.
Emptying `createTuiLeaseHolder().noteSaveRefused` (TL1), or removing its call in the full-screen `saveSession` (T01), leaves the suites green, so the full-screen shell could stop journaling refused saves unnoticed. The code works today. The reviewer reported this as minor; `keryx review severity-audit` raised it, because no mutant in `src/tui/tui-session-lease.ts` was killed. TL1 was the only mutant proposed for that file.
Also at: `src/tui/tui-shell.ts:8469`, its only caller. The chat-mode save at `src/commands/shell.ts:1009` has the same gap (review-testing-practices-w1:F-005).
Fix: in `src/tui/tui-session-lease.test.ts`, hold a lease, take it over on disk, call `noteSaveRefused()` twice and expect the counter to rise by one. No terminal is needed. The fix was not run.

### Minor

<details open><summary><b>Minor (18)</b></summary>

- **review-architecture-w1:F-001. `session.save_refused` is written by two owners with two meanings.** [`src/acp/server.ts:4677`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/acp/server.ts#L4677), in the diff — `LeaseLossWatch` writes it once per lost lease, the ACP server writes its own literal once per refused turn, and the `LeaseLossWatch` comment says every surface leaves the same trace. Fix: one exported helper in `src/session/lease.ts`, and correct the comment.
- **review-architecture-w2:F-101. The full-screen shell prints "Not saved" for a mistyped `/foo` or a chat-only `/models`.** [`src/tui/tui-shell.ts:10238`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/tui/tui-shell.ts#L10238), in the diff — It counts only registered agent commands as commands, while its own router treats every `/…` line as one; the readline shell does not print it. Fix: `isShellCommand: !skipSlashRouting && line.startsWith("/")`.
- **review-degradation-w1:F-002. The chat loop also gives the notice to agent messages.** [`src/commands/shell.ts:1327`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/shell.ts#L1327), in the diff — It passes `fromOperator: true` for every line, so an `<hc …>` message gets "Not saved"; the probe printed three notices where two were expected. The body says agent messages do not get it. Fix: `fromOperator: !looksLikeHcMessage(line)`.
- **review-degradation-w2:F-101. `call.*` rows cannot be tied to a turn or session.** [`src/lib/call-diagnostics.ts:457`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L457), in the diff — The registry stores `turnId` for each call but writes it neither to the rows nor to the calls in snapshots. In a Desktop journal, which holds every session of the process, the reader must guess whose call hung. Fix: add `turnId` to `call.begin` and to snapshot calls. Also reported as review-logic-w2:F-101.
- **review-degradation-w2:F-102. A dump now covers less than half of the earlier history.** [`src/lib/call-diagnostics.ts:515`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L515), in the diff — Every turn phase also goes into the shared ring, whose sizes did not change: a round with one plain call adds 13 labels instead of 5, so 120 entries cover about 9 rounds instead of 24. Fix: raise `ringSize` and `SNAPSHOT_RECENT`, or keep phases only in the per-turn list and lengthen it.
- **review-highload-w2:F-101. Snapshots can push once-only rows out of the Desktop journal.** [`src/lib/call-diagnostics.ts:311`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L311), in the diff — Each 30 s snapshot lists every open turn, all sessions share one 1 MB file plus one `.1` copy, and `session.lease_lost` is written once. Under a synthetic load of two sessions with eight subagents each, the journal kept about two hours. Fix: write the turn list only when it changed, or repeat lost sessions in each snapshot.
- **review-highload-w2:F-102. A tool wait is aged from its start, not from when its last call ended.** [`src/lib/call-diagnostics.ts:417`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L417), in the diff — After a call of 10 minutes or more settles, the turn counts as stalled at once until the next phase is set; the probe got a false `turn.stall`. The window is milliseconds, so it is rare. Fix: age from the later of `phaseSince` and the last own call's end.
- **review-logic-w1:F-002. A round-limit wait writes a second `batch.end` row.** [`src/commands/agent.ts:3624`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.ts#L3624), in the diff — `whileOperatorAnswers` restores the phase through the journaling path, so one batch appears to end twice, the second time when the operator answers. The probe shows two `batch.end` rows for `r1`. Fix: restore the phase without journaling it.
- **review-logic-w1:F-003. Wrap-up requests never report `model.done`.** [`src/commands/agent.ts:5793`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.ts#L5793), in the diff — `finishWithBudgetSummary` and `finishWithSubmitResult` leave the turn in `model.request`, which the watcher never judges, so parking after those streams is not flagged. Fix: report `model.request` just before `streamWrapUpRound` and `model.done` just after it.
- **review-pr-contract-w1:F-001. The guide's way to find the process id fails after rotation.** [`docs/docs/guides/shell-startup.md:56`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/docs/docs/guides/shell-startup.md#L56), in the diff — The pid is only in the `session.start` row. After one rotation the current file has no pid, and after another neither file has it. Fix: repeat the pid after each rotation, or say so in the guide.
- **review-pr-contract-w2:F-101. `turn.phase` and `turn.end` rows do not name the session.** [`src/lib/call-diagnostics.ts:519`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L519), in the diff — They carry only `turnId`, although the body says turn rows name the saved session and the CHANGELOG says the Desktop rows do. Filtering by session id misses every outcome. Fix: add `sessionId` to both rows, or use the guide's wording.
- **review-testing-practices-w1:F-002. The outcome test covers only the path without `recovery`.** [`src/commands/agent.test.ts:4773`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.test.ts#L4773), in the diff — This is why the Major stayed green. `error` is not covered either (mutants A02 and A05 survive). Fix: run the authentication case with and without `recovery`, and add a turn that throws.
- **review-testing-practices-w1:F-003. What the turn loop tells the watcher is not pinned.** [`src/commands/agent.ts:5284`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.ts#L5284), in the diff — A17, A18, A21, A23, A27, A33 and A35 survive. Losing `callIds` (A21) would report healthy long spawn batches as stalls. Fix: assert `openTurns()` phase and `waitingOn` from inside a fake tool.
- **review-testing-practices-w1:F-004. One ownership test passes on the base code.** [`src/commands/agent.test.ts:4798`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.test.ts#L4798), in the diff — Both sides are `[undefined]`, and the `as string` cast hides it. Fix: assert that the `turn.begin` row and its `turnId` are defined first.
- **review-testing-practices-w1:F-005. Two readline branches are not pinned.** [`src/commands/shell.ts:3629`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/shell.ts#L3629), in the diff — Skipping the notice for a held line (S06) and dropping `noteSaveRefused()` in the chat-mode save (S01) both stay green. Fix: add a held line to the REPL test and assert the counter in the `runShell` take-over test.
- **review-testing-practices-w1:F-006. Smaller changed branches are not pinned.** [`src/commands/agent.ts:3620`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/commands/agent.ts#L3620), in the diff — A26, A28, A29, A36, A38 and C03 survive. A36 matters most: it keeps parallel spawns out of a turn with a tool-call budget. Fix: extend the existing trace assertions and add a two-spawn case with `maxToolCalls`.
- **review-testing-practices-w2:F-101. The stall rule of the phase the incident describes is not pinned.** [`src/lib/call-diagnostics.ts:176`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L176), in the diff — Changing `batch.spawn.settled` to never judged (D53) stays green, as do six other phases (D40, D42, D43, D44, D46, D47). Fix: drive the test from `TURN_PHASES` against an expected list.
- **review-testing-practices-w2:F-102. Parts of the `turn.stall` report are not pinned.** [`src/lib/call-diagnostics.ts:425`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L425), in the diff — D03, D14, D16, D17, D30, D31 and D32 survive. Under D32 a second turn that stalls soon after the first is not reported. Fix: a test with two turns stalling five minutes apart, comparing the whole row.

</details>

### Questions

1. **review-logic-w2:F-103.** [`src/session/lease.ts:455`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/session/lease.ts#L455) says a queued line was already answered when it was typed. A line queued before the lease was lost got no notice then and gets none when it runs. Is the one-time take-over message meant to be enough for that line?

## Regressions the fixes introduced

These sit on lines that commit `841f07f4b` added or rewrote: review-logic-w1:F-001 (the outcome mapping is new and wrong under `recovery`), review-architecture-w1:F-001, review-degradation-w1:F-002, review-degradation-w2:F-102, review-highload-w2:F-102, review-pr-contract-w1:F-001, and the test gaps review-testing-practices-w1:F-002, F-004, F-005 and w2:F-101.

<details><summary><b>Pre-existing (not blocking)</b></summary>

- **review-logic-w2:F-102. A reviewer's question still causes a `stall` dump after 10 minutes.** [`src/lib/call-diagnostics.ts:205`](https://github.com/MrCipherSmith/keryx/blob/841f07f4b39157e987784cdb1d83c5e8687f7cef/src/lib/call-diagnostics.ts#L205), pre-existing — the turn now gets 30 minutes, but the parent's `spawn_subagent` call sits in stage `reviewer-question`, which is not in `HUMAN_STAGES`. The body and guide now promise 30 minutes. Fix: add the stage to `HUMAN_STAGES`. Also reported as review-degradation-w2:F-103.

</details>

<details><summary><b>Scope</b></summary>

- **review-pr-contract-w1:F-002.** pr-process — the PR body ends with an AI attribution footer and four of the seven commits carry an AI `Co-Authored-By` trailer (997a0a073, 39167c0ba, 197de4ac9, dd53e9297). `.metaproject/rules/process/agent-conduct.mdc` forbids both. The planned squash merge removes the trailers only if the squash message is clean; the footer needs an edit.
- **review-pr-contract-w2:F-102.** pr-process — the body calls 06eb360 `main`. It is this branch's own merge commit and already contains the turn trace. Fix: name f36105b.

</details>

<details><summary><b>Verified clean</b></summary>

- Every opened turn is closed: `turnEnd` runs in a `finally`, and removing it fails tests (A04).
- Call ownership across turns, including equal provider ids: mutants D01, D02, D04 and A07 are killed.
- Lease journaling and the notice rule in `src/session/lease.ts`: all nine mutants (L01–L09) are killed.
- Existing behaviour at 35 dependent code files: read by review-regression, no break found.
- Four impacted tests fail at the head (two in `native-runtime.cancel`, one each in `bridge.control.network` and `bridge.network`). All four also fail on the base in the same container.
- No new secret, prompt or file content reaches the journal: new rows carry ids and fixed words only.

</details>

<details><summary><b>How this review was run</b></summary>

- **Workflow:** `review-orchestrator`, run inline; canonical severity rubric.
- **Scope:** `f36105b7c..841f07f4b`, PR #1223. Unchecked commits: none.
- **Models:** not recorded. The host's session model ran every reviewer; keryx refused to route the dispatch because it has no provider credentials here, and the operator approved the session model.
- **Tools:** `keryx review` commands, `bun test`, `keryx review mutate`, `gh api` (read only).
- **Subagents:** 9 reviewers, each covering both waves in one run, then review-verifier (2 passes) and review-premise.
- **Fallback:** all of them ran through `general-purpose` with the reviewer's own skill file.
- **Not run:** 33 blast-radius files beyond the 40-file cap (the operator chose to skip the extra passes; a coverage waiver is still needed); the radius of 4 changed files that are not in the code graph; the live full-screen shell, readline and Desktop processes; Jev reviewers and CI triage (not configured); style reviewers (off); `src/session/native-coverage.generated.ts` (generated) and full reading of the coverage JSON (sampled only).
- **Selection:** reviewers computed by `keryx review required`; models accepted by the operator.
- **Verification:** annotate. 27 claims: confirmed 27, refuted 0, unverifiable 0 (24 by execution, 3 by site check). Removed 0. Info findings were not verified.
- **Premise:** upheld 23, downgraded 0, held 0.
- **Stage counts:** 34 raw findings, 5 merged as duplicates, 29 retained (2 major, 21 minor, 6 info, after the severity audit raised one minor).
- **Mutation:** 117 run, 79 killed, 38 survived. Four of the survivors are the author's recorded full-screen limit. The testing reviewer named mutants without the `mutant:` prefix the severity audit reads; the orchestrator added the prefix to the evidence of seven findings and changed nothing else. The audit then raised one finding and held six (survivors in files where other mutants were killed): review-testing-practices-w1:F-002, F-003, F-005, F-006 and w2:F-101, F-102.

</details>

## Skill Learning
- none

```json keryx:findings
[
 {
  "id": "review-architecture-w1:F-001",
  "severity": "minor",
  "file": "src/acp/server.ts",
  "line": 4677,
  "quote": "callDiagnostics.event(\"session.save_refused\", undefined, { sessionId });",
  "problem": "The `session.save_refused` journal event has two owners with two different meanings. `LeaseLossWatch.noteSaveRefused()` in src/session/lease.ts writes it once per lost lease; the ACP server builds the same row itself, with its own string literal, once per refused turn. The LeaseLossWatch doc comment says the refusal \"is journaled here ... so every surface leaves the same trace\", which is not true for the ACP server: it does not go through the watch.",
  "impact": "Whoever changes the row (kind, ids, how often) through the documented owner in lease.ts leaves the Desktop row behind, and a reader counting rows must know which surface wrote the journal. No runtime harm: the guide documents the per-turn meaning for `keryx acp`.",
  "suggested_fix": "Give src/session/lease.ts one exported helper that writes the row (for example `journalSaveRefused(sessionId)`), call it from both `noteSaveRefused` and the ACP server, and correct the LeaseLossWatch comment to say that the interactive shells journal once per loss and the ACP server once per refused turn.",
  "evidence": "src/acp/server.ts persist guard after runAgentTurn calls callDiagnostics.event directly; src/session/lease.ts noteSaveRefused emits the same kind behind `refusalJournaled`; comment above `export interface LeaseLossWatch`. A search of src for `session.save_refused` outside tests finds exactly these two emitters. The per-turn behaviour itself is stated in the PR body and docs/docs/guides/shell-startup.md, so only the split ownership and the comment are reported.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "dedupe_key": "save-refused-two-emitters",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "src/acp/server.ts (runAgentTurn persist guard)",
    "src/session/lease.ts (noteSaveRefused)"
   ],
   "enumeration_method": "grep -rn \"session.save_refused|session.lease_lost\" over src/**/*.ts without tests: two emitters of save_refused, one of lease_lost"
  },
  "reported_by": [
   "review-architecture"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-architecture-w2:F-101",
  "severity": "minor",
  "file": "src/tui/tui-shell.ts",
  "line": 10238,
  "quote": "isShellCommand: !skipSlashRouting && findAgentCommand(line, \"agent\") !== undefined,",
  "problem": "The rule `needsLostLeaseNotice` is shared, but its input `isShellCommand` is decided differently per surface. The readline agent loop asks only after its slash branch has consumed the line, so any `/...` line counts as a command. The full-screen shell asks before routing and counts only commands registered for agent mode, while its own router treats every line starting with \"/\" as a command and never starts a turn for it.",
  "impact": "After the lease is lost, a mistyped `/foo` or a chat-only `/models` in the full-screen shell prints \"Not saved: ...\" and then \"Unknown command\" (or the unavailable-command text), although no message was sent; the readline shell prints only the latter. The notice is spurious but costs the operator nothing, hence minor.",
  "suggested_fix": "Use the router's own predicate: `isShellCommand: !skipSlashRouting && line.startsWith(\"/\")`. `fromOperator` already excludes agent-shaped lines, so this matches the unknown-command branch exactly. Alternatively move the check to the point where a line is accepted as a message.",
  "evidence": "src/tui/tui-shell.ts: the notice call sits at the top of runLine; further down `if (!skipSlashRouting && !agentShaped && line.startsWith(\"/\"))` prints describeUnavailableCommand(...) ?? \"Unknown command\" and returns. src/commands/agent-commands.ts findAgentCommand returns undefined for an unknown token or a command of the other mode. src/commands/shell.ts runAgentRepl reaches its check only after the slash branch has ended in `continue`. Read, not run.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "dedupe_key": "lost-lease-notice-slash-classification",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "src/tui/tui-shell.ts (runLine)",
    "src/commands/shell.ts (runShell)",
    "src/commands/shell.ts (runAgentRepl)"
   ],
   "enumeration_method": "every non-test caller of needsLostLeaseNotice in the diff; the two readline sites are correct"
  },
  "reported_by": [
   "review-architecture"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-degradation-w1:F-002",
  "severity": "minor",
  "file": "src/commands/shell.ts",
  "line": 1327,
  "quote": "if (needsLostLeaseNotice({ fromOperator: true, isShellCommand: false, canPersist: () => leaseWatch.canPersist() })) {",
  "problem": "The chat loop passes `fromOperator: true` for every line, so an `<hc from=...>` agent message gets the \"Not saved\" notice there. The PR body says agent messages do not get it; the agent loop and the full-screen shell check `looksLikeHcMessage`.",
  "impact": "The three call sites of one rule disagree. The cost is small: a notice meant for the operator is printed for an agent's line in a chat-mode shell that lost its lease.",
  "suggested_fix": "Pass `fromOperator: !looksLikeHcMessage(line)`, as the agent loop does; the function is already imported in this file.",
  "evidence": "Read: src/commands/shell.ts:1327 (chat) against :3631 (agent loop) and src/tui/tui-shell.ts:10237. Refute: `looksLikeHcMessage` is used nowhere in runShell, so no upstream filter removes such lines; chat mode has never treated them specially, on base either, which is why this is minor.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "degradation_class": "diff-vs-description",
  "evidence_kind": "base-diff",
  "blocking_merge": false,
  "location_class": "in-diff",
  "dedupe_key": "chat-loop-lost-lease-notice-agent-line",
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-101",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 457,
  "quote": "persist(\"call.begin\", { id: key, name });",
  "problem": "`call.begin`, `call.stage` and `call.end` rows, and the calls in snapshot rows, carry no turn or session id, although the registry now stores `turnId` for each call. In the new Desktop journal, which holds the rows of every session one process serves, a call row cannot be tied to its session. The CHANGELOG and the `startAcpDiagnostics` comment say the rows name the session.",
  "impact": "On base a journal belonged to one shell. With two Desktop sessions working at once the reader has to guess whose call hung, and ids do not help: a compatible provider that sends no ids gets made-up ones such as `call_0` in every turn.",
  "suggested_fix": "Add `turnId` to the `call.begin` row and to snapshot calls when it is known; `turn.begin` then gives the session. Otherwise narrow the CHANGELOG and comment to the rows that do name it, as the guide already does.",
  "evidence": "Read base and head: the `call.begin` row is `{ id, name }` on both (base call-diagnostics.ts:295, head :457), while head sets `turnId` on the DiagCall one line above. src/commands/acp.ts starts one journal per process and src/acp/server.ts:492 allows 8 held sessions. Made-up ids: src/harness/provider/compat/openai-compat-provider.ts:1272. Refute: docs/docs/guides/shell-startup.md lists only `turn.begin`, `turn.stall` and `session.*` as naming the conversation, so the guide is accurate; the CHANGELOG and the code comment are not.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "diff-vs-description",
  "evidence_kind": "base-diff",
  "blocking_merge": false,
  "location_class": "in-diff",
  "dedupe_key": "journal-call-rows-no-turn-id",
  "reported_by": [
   "review-degradation",
   "review-logic"
  ],
  "merged_from": [
   "review-logic-w2:F-101"
  ],
  "source": "internal"
 },
 {
  "id": "review-degradation-w2:F-102",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 515,
  "quote": "record(`turn ${id} ${label}`);",
  "problem": "Every turn phase also goes into the shared ring, whose sizes did not change (300 kept, 120 written to a dump). A round with one plain tool call added 5 labels on base and adds 13 now, so the `recent` part of a dump covers about 9 such rounds instead of 24.",
  "impact": "A stall or `/diag` dump shows less than half the earlier history that it did on base, and several new labels repeat existing ones (`tool X result shown` and `call.result`, `model request start` and `model.request`). The per-turn list keeps only 20 steps, about two and a half rounds, so it does not make up for it.",
  "suggested_fix": "Raise `ringSize` and `SNAPSHOT_RECENT` in proportion, or keep phases only in the per-turn list and make that longer.",
  "evidence": "Counted by reading, not measured. Base labels per round: model request start, dispatch, returned, result shown, output spilled. Head adds model.request, model.done, batch.start, call.exec, call.result, call.persist, call.accepted, batch.end. Constants: base call-diagnostics.ts:100 and :144, head :201 and :264. Refute: the `recent` field on DiagTurn says the shared ring is soon filled by other turns, which explains the per-turn list but not the unchanged ring size.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "blocking_merge": false,
  "location_class": "in-diff",
  "dedupe_key": "diagnostics-ring-diluted-by-turn-phases",
  "reported_by": [
   "review-degradation"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "reviewer": "review-highload",
  "line": 311,
  "blocking_merge": false,
  "location_class": "in-diff",
  "id": "review-highload-w2:F-101",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "quote": "    turns: turnSnapshots(now()),",
  "problem": "Every 30 s snapshot row now also carries one entry per open turn, and `keryx acp` puts all its sessions (up to 8 held) and their subagents into one journal. The size limit is still 1 MB plus one `.1` copy per process. Rows written once, such as `session.lease_lost`, `session.save_refused` and `turn.begin`, share that space with the periodic rows and are rotated out with them.",
  "impact": "With two Desktop sessions each running 8 parallel subagents, snapshots alone are estimated at about 0.9 MB per hour, so the journal keeps roughly 1 to 2 hours. A lost lease that happened earlier is no longer in the file when the operator looks, although that row is the evidence this change adds.",
  "suggested_fix": "Keep the once-only rows out of the periodic churn. Either write the turn list only when it changed since the last snapshot, or repeat lost-lease session ids in each snapshot, or scale the cap / number of rotated copies for the ACP process.",
  "evidence": "src/lib/diagnostics-journal.ts: cap 1_000_000, `renameSync(file, `${file}.1`)` replaces the only older copy. src/commands/acp.ts `startAcpDiagnostics` passes no `maxFileBytes`; MAX_HELD_SESSIONS = 8 (src/acp/server.ts:492); DEFAULT_REVIEW_PARALLEL = 10. Sizes computed from sample rows, not measured in a run: 171 B per turn, 127 B per call in flight; 18 turns + 34 calls = 7.6 KB per snapshot x 120 per hour = 0.91 MB/h (0.54 MB/h without the turn list). One idle turn is only 0.04 MB/h. The settled decision covers per-call phases in the journal, not snapshot growth or the shared ACP file.",
  "confidence": "medium",
  "dedupe_key": "diagnostics-journal-shared-cap-rotation",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "reviewer": "review-highload",
  "line": 417,
  "blocking_merge": false,
  "location_class": "in-diff",
  "id": "review-highload-w2:F-102",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "quote": "      if (wait === \"long\" || (wait === \"tools\" && ownCallInFlight(t))) return false;",
  "problem": "A tool-wait phase is aged from the moment the wait began, not from the moment its last own call settled. Once a call that ran 10 minutes or longer ends, the turn counts as stalled immediately, with no grace time, until the next phase is set.",
  "impact": "An `ask_user` answered after 10 minutes or more ends its call, then the turn awaits `rememberAskUserAnswer` (disk I/O) while still in `call.exec`. A watcher tick in that window writes a false `turn.stall` row and a dump. The window is milliseconds in a 30 s cycle, so it is rare; the cost is a misleading report, and the turn itself is unaffected.",
  "suggested_fix": "Record on the turn when its last own call ended (in `end`, via `call.turnId`) and age a tool wait from the later of that time and `phaseSince`.",
  "evidence": "src/commands/agent.ts: `await rememberAskUserAnswer(...)` runs after `executeCall` returned and before `turnPhase(\"call.result\", ...)`; it reaches `rememberAnswer` -> `writeAnswer` in src/session/ask-answer-notes.ts when a live, opened slate session exists. The zero grace is visible in call-diagnostics.test.ts, 'waiting on tool calls is a stall only once none of the turn's own calls is in flight': `diag.end(\"c2\")` followed at once by `diag.tick()` gives one dump. For the parallel batch I found no comparable await between the last settle and `batch.spawn.settled`.",
  "confidence": "medium",
  "dedupe_key": "turn-stall-tool-wait-age-from-phase-start",
  "reported_by": [
   "review-highload"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-logic-w1:F-001",
  "severity": "major",
  "file": "src/commands/agent.ts",
  "line": 2912,
  "quote": "coreResult.finishReason === \"interrupted\" || options.signal?.aborted === true ? \"interrupted\"\n        : coreResult.providerError !== undefined ? \"provider-error\" : \"completed\";",
  "problem": "`turn.end` records a failed model call as `interrupted` in every interactive host. With same-round recovery on, the core returns `{ finishReason: \"interrupted\", ...providerErrorResult(...) }` for a provider failure it does not retry, and this expression tests `finishReason` before `providerError`, so `provider-error` is never chosen. The full-screen Shell, both readline agent turns and Desktop all pass `recovery`. Two neighbouring exits lose the failure entirely: the overload-retry limit returns `interrupted` without `providerError`, and a failed no-progress wrap-up request is journaled `completed`.",
  "impact": "The PR body, CHANGELOG and docs promise that `turn.end` separates an interrupted turn from one that ended on a failed model call. In the hosts the journal is written for, an expired key, a rejected request or exhausted Desktop retries reads as an operator stop or a lost-lease cancel, which is the very distinction the incident analysis needs.",
  "suggested_fix": "Decide from the signal and the error first: `options.signal?.aborted === true ? \"interrupted\" : coreResult.providerError !== undefined ? \"provider-error\" : coreResult.finishReason === \"interrupted\" ? \"interrupted\" : \"completed\"`. Return `providerErrorResult(attemptError, transportCause)` from the overload-limit exit too, and let `finishWithBudgetSummary` report a failed wrap-up. Extend the turn-outcome test with `recovery: { maxRetries: 0 }`.",
  "evidence": "Read, not run. Trace: tui-shell.ts passes `recovery: {}`, shell.ts passes `rich.recovery ?? {}` twice, acp/server.ts passes `{ maxRetries: DESKTOP_RECOVERY_MAX_RETRIES }`. An `authentication` error is not retryable (`retryStructuredError`), so agent.ts reaches `return { finishReason: \"interrupted\", ...providerErrorResult(attemptError, transportCause) };` with the signal not aborted. The new test `turn.end tells a completed turn from one that ended on a failed model call` passes no `recovery`, so it takes the other exit (`...rateLimitedResult, ...providerErrorResult`) and stays green.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "turn-outcome-provider-error-recovery",
  "blocking_merge": true,
  "class_scope": {
   "sites": [
    "src/commands/agent.ts:2912 (the mapping)",
    "src/commands/agent.ts:4710 (unretried or given-up provider error under recovery; carries providerError, masked by the mapping)",
    "src/commands/agent.ts:4676 (overload retry limit; no providerError returned)",
    "src/commands/agent.ts:5789 (wrap-up after no progress; provider failure not returned, ends as completed)",
    "src/commands/agent.ts:4835 (no recovery, or context overflow; already correct)"
   ],
   "enumeration_method": "grep -n 'finishReason: \"interrupted\"' and 'providerErrorResult' in src/commands/agent.ts (13 and 3 lines), keeping the exits reached without an operator abort after a failed model call; plus reading finishWithBudgetSummary/streamWrapUpRound; hosts from grep 'recovery:' over non-test src (tui-shell.ts:11960, shell.ts:2951 and 3063, acp/server.ts:4647)"
  },
  "reported_by": [
   "review-degradation",
   "review-logic",
   "review-testing-practices"
  ],
  "merged_from": [
   "review-degradation-w1:F-001",
   "review-testing-practices-w1:F-001"
  ],
  "source": "internal",
  "location_class": "in-diff"
 },
 {
  "id": "review-logic-w1:F-002",
  "severity": "minor",
  "file": "src/commands/agent.ts",
  "line": 3624,
  "quote": "turnPhase(before.phase, before.ids);",
  "problem": "Restoring the phase after an operator wait goes through the ordinary `turnPhase`, which journals it. At the round limit the phase before the wait is normally `batch.end`, a journaled phase, so the journal gets a second `turn.phase batch.end` row with the same turn and batch id. It also happens when no operator is asked: `offerRoundLimitReset` returns at once if `askUser` is not wired, but the wrapper has already run.",
  "impact": "The journal shows one batch ending twice, the second time minutes later when the operator answers. `operator.wait` is not journaled, so nothing in the file explains the extra row. The body presents the row as the moment a tool batch ends.",
  "suggested_fix": "Restore without journaling, for example an explicit resume option on `callDiagnostics.turnPhase` that resets the clock and ring only, or skip `persist` when the restored phase and ids equal those before the wait.",
  "evidence": "Loop order in runAgentTurnCore: `turnPhase(\"batch.end\", { batchId })`, next iteration `roundState.round >= roundState.maxRounds`, `stopAtRoundLimit`, `whileOperatorAnswers`. `TURN_PHASES[\"batch.end\"]` is `journaled: true`. The round-limit test asserts the phase comes back in the ring but does not read the journal.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "operator-wait-restore-rejournals-batch-end",
  "blocking_merge": false,
  "reported_by": [
   "review-logic"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff"
 },
 {
  "id": "review-logic-w1:F-003",
  "severity": "minor",
  "file": "src/commands/agent.ts",
  "line": 5793,
  "quote": "const wrapUp = await finishWithBudgetSummary(",
  "problem": "The two wrap-up requests report `model.request` but never `model.done`. `finishWithBudgetSummary` and `finishWithSubmitResult` also prune or compact before their request and write history after it, and all of that is attributed to `model.request`, which the watcher never judges.",
  "impact": "The body states that `model.done` marks the end of a stream, so parking after it is flagged. That holds for the main loop only; for these two paths a turn parked before or after the stream is not reported, and their `turn.end` always shows `lastPhase: model.request`, as if the turn ended inside the stream.",
  "suggested_fix": "Move the `model.request` report to just before `streamWrapUpRound` and add `model.done` just after it, by passing the phase reporter into both helpers.",
  "evidence": "The three `turnPhase(\"model.request\"…)` sites in agent.ts are the main loop, finishSubagentWithSubmitResult and the no-progress wrap-up; only the main loop is followed by `turnPhase(\"model.done\"…)`. No concrete parked wait in these helpers was found, hence minor.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "wrapup-model-done-missing",
  "blocking_merge": false,
  "reported_by": [
   "review-logic"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff"
 },
 {
  "id": "review-logic-w1:F-004",
  "severity": "info",
  "file": "src/commands/acp.ts",
  "line": 640,
  "quote": "sessionId: options.sessionId ?? `acp-${randomUUID()}`,",
  "problem": "`startAcpDiagnostics` passes no `onJournalError`, so a failed journal write uses the default handler, which writes `keryx: diagnostics journal unavailable (CODE).` to stderr. The function's own comment avoids stderr lines because Desktop shows the end of stderr as the reason a process stopped.",
  "impact": "With an unwritable config directory, a later silent stop could be shown with this line as its reason. How Desktop picks the text is outside this repository, so this is an observation.",
  "suggested_fix": "Pass an `onJournalError` that words the line as a non-fatal warning, or route it through the server's `logError`.",
  "evidence": "`start()` in call-diagnostics.ts: `warnJournal = opts.onJournalError ?? ((code) => { process.stderr.write(...) })`.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "acp-journal-warning-stderr",
  "blocking_merge": false,
  "reported_by": [
   "review-logic"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff"
 },
 {
  "id": "review-logic-w2:F-102",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 205,
  "quote": "const HUMAN_STAGES: ReadonlySet<string> = new Set([\"approval\"]);",
  "problem": "A reviewer's question gets the 30 minute limit only on the child's turn. The parent's `spawn_subagent` call is at stage `reviewer-question` for the same wait, and that stage is not in `HUMAN_STAGES`, so the call check dumps a `stall` after 10 minutes.",
  "impact": "The body and guide say a turn waiting on a reviewer's question gets 30 minutes. An operator who takes 10 to 30 minutes to answer still causes a stall dump, and repeats every 15 minutes, with nothing stuck. The stage gap predates this change (02b0f35f8, #1165); the new promise makes it visible.",
  "suggested_fix": "Add `\"reviewer-question\"` to `HUMAN_STAGES` here, and add a test with a watched call in that stage at 29 and 30 minutes.",
  "evidence": "Path: spawn-subagent-tool.ts subscribes `activity.onWait(toolCtx.onReviewerWait)`; agent.ts maps it to `mark(waiting ? \"reviewer-question\" : \"invoke\")`; call-watchdog.ts forwards it to `callDiagnostics.stage` and pauses its own timer for exactly this stage; `tick()` applies the human factor only to `HUMAN_STAGES`.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "reviewer-question-call-stage-limit",
  "blocking_merge": false,
  "location_class": "pre-existing",
  "reported_by": [
   "review-degradation",
   "review-logic"
  ],
  "merged_from": [
   "review-degradation-w2:F-103"
  ],
  "source": "internal"
 },
 {
  "id": "review-logic-w2:F-103",
  "severity": "info",
  "file": "src/session/lease.ts",
  "line": 455,
  "quote": " * answered when it was typed.\n */",
  "problem": "The reason given for not notifying a queued line, that it was answered when it was typed, does not hold for a line queued before the lease was lost. Such a line had no notice when typed and gets none when it runs.",
  "impact": "The line runs unsaved without its own notice. The operator has just been shown the one-time take-over message that this shell no longer saves, so this is a wording gap in a stated decision, not silent loss.",
  "suggested_fix": "No change required. If wanted, let the queue remember whether a line was already answered instead of passing `fromQueue: true` for all.",
  "evidence": "tui-shell.ts passes `true` for every line the turn loop drains; the readline held queue behaves the same because its check runs before `heldQueue.push`.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "queued-before-loss-no-notice",
  "blocking_merge": false,
  "publication": "question",
  "reported_by": [
   "review-highload",
   "review-logic"
  ],
  "merged_from": [
   "review-highload-w2:F-103"
  ],
  "source": "internal",
  "location_class": "in-diff"
 },
 {
  "id": "review-performance-w2:F-101",
  "severity": "info",
  "file": "src/lib/call-diagnostics.ts",
  "line": 311,
  "quote": "    turns: turnSnapshots(now()),",
  "problem": "Every 30 s snapshot row lists every open turn, and only turnEnd removes a turn. The stall report cap (3 per phase) limits turn.stall rows and dumps, but not this list: a turn that never ends stays in the map and in every later snapshot row until the process exits.",
  "impact": "By estimate about 170 bytes per abandoned turn per snapshot, roughly 490 KB a day each, against a journal that keeps 1 MB plus one .1 copy. Several abandoned turns would shorten how far back the journal reaches. No path that leaves a turn open for good was demonstrated, so this is an observation.",
  "suggested_fix": "No change required. If abandoned turns turn out to be real, omit from snapshot rows the turns that have reached MAX_TURN_STALL_REPORTS, or give a count for them.",
  "evidence": "Read at head: persistSnapshot maps all of `turns`; `turns.delete` appears only in turnEnd; tick calls persistSnapshot unconditionally. invokeWithBackstop aborts the child and stops waiting for it, so a child that ignores the abort would keep its turn open. The PR body names such a turn ('a turn whose owner was abandoned and never ends'). What would settle it: a child whose provider stream or tool ignores abort past the backstop. Sizes are calculated from the row's fields, not measured.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "dedupe_key": "call-diagnostics-snapshot-abandoned-turns",
  "blocking_merge": false,
  "location_class": "in-diff",
  "reported_by": [
   "review-performance"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-pr-contract-w1:F-001",
  "severity": "minor",
  "file": "docs/docs/guides/shell-startup.md",
  "line": 56,
  "quote": "the newest `acp-*` file; its first row holds the process id. There,",
  "problem": "The guide says the first row of the newest `acp-*` journal holds the process id. That is true only until the journal rotates. The pid is written once, in the `session.start` row; at 1 MB the file is renamed to `.1` and the new file starts with whatever row comes next. After a second rotation the `session.start` row is gone. The same page says further down that files rotate at 1 MB.",
  "impact": "`keryx acp` does not print its journal path, so the pid is the documented way to match a file to a process. In a long-running Desktop process, the case this journal is meant for, a reader who follows the guide finds no pid in the first row.",
  "suggested_fix": "Say that the first row holds the process id until the file rotates, and that the `.1` copy holds it after the first rotation; or write the pid again as the first row after each rotation.",
  "evidence": "src/lib/call-diagnostics.ts: `persist(\"session.start\", { pid: process.pid, sessionId });` is the only journal row with a pid; `persist` adds only `ts` and `kind`. src/lib/diagnostics-journal.ts: `if (size + Buffer.byteLength(line) + 1 > cap) renameSync(file, `${file}.1`);`, then the row is appended to a new file with no header row. Read, not run.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "shell-startup:acp-first-row-pid-rotation",
  "blocking_merge": false,
  "location_class": "in-diff",
  "reported_by": [
   "review-pr-contract"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-pr-contract-w1:F-002",
  "severity": "minor",
  "file": ".metaproject/rules/process/agent-conduct.mdc",
  "line": 18,
  "quote": "No `Co-Authored-By:` trailer that names an AI model, agent or tool, and no \"Generated by …\" / \"Generated with …\" line that names one, in commit messages, PR descriptions, ticket descriptions, or comments.",
  "problem": "The PR body ends with `_Generated by [Claude Code](https://claude.ai/code)_`, and four of the seven commits carry a `Co-Authored-By: <AI model name> <noreply@anthropic.com>` trailer. The project's mandatory conduct rule forbids both forms.",
  "impact": "The attribution lines go into the public PR and, if the commits are merged as they are, into the history of `main`, which the rule exists to prevent.",
  "suggested_fix": "Remove the footer from the PR body. For the trailers, squash-merge with a clean message, or let the owner decide whether to rewrite the four commits.",
  "evidence": "Last line of `pr.body` in the reviewer input. `git log --format=%B` on f36105b..841f07f4b: the trailer is in 997a0a073, 39167c0ba, 197de4ac9 and dd53e9297, and not in 06eb360d8, 023b59009 or 841f07f4b.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-process:ai-attribution",
  "blocking_merge": false,
  "location_class": "pr-process",
  "reported_by": [
   "review-pr-contract"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-pr-contract-w1:F-003",
  "severity": "info",
  "file": "src/commands/agent.test.ts",
  "line": 4770,
  "quote": "test(\"turn.end tells a completed turn from one that ended on a failed model call\", async () => {",
  "problem": "The ticked 'Tests added or updated' box lists 'turn outcomes', and the body names four: `completed`, `interrupted`, `provider-error` and `error`. The changed tests check the first three through `runAgentTurn`. No test makes a turn throw and checks `outcome: \"error\"`; the only test use of that value is `turnEnd(\"nope\", \"error\")` on an unknown turn, which writes nothing.",
  "impact": "A reader of the box would take all four outcomes as tested.",
  "suggested_fix": "Add a case where the turn throws and expect `outcome: \"error\"`, or name the three tested outcomes in the box.",
  "evidence": "grep for `\"error\"`, `outcome:` and `turnEnd(` in the call-diagnostics tests and src/commands/agent*.test.ts at the head; the added test hunks were read.",
  "confidence": "medium",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-body:turn-outcome-error-untested",
  "blocking_merge": false,
  "location_class": "in-diff",
  "reported_by": [
   "review-pr-contract"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-pr-contract-w2:F-101",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 519,
  "quote": "persist(\"turn.phase\", {",
  "problem": "The PR body says of the turn rows 'Rows name the saved session', and the CHANGELOG says of the `keryx acp` journal that 'its rows name the session'. `turn.phase` and `turn.end` rows carry only `turnId`, with no session id. The guide has it right: only `turn.begin`, `turn.stall` and the `session.*` rows name the conversation. (The `call.*` rows were reported separately; this is about the turn rows and the wording.)",
  "impact": "Someone filtering a Desktop journal by session id, as the body and CHANGELOG suggest, misses every phase and end row, including the outcome. They have to join on `turnId` through `turn.begin`, which can already have rotated out.",
  "suggested_fix": "Add `sessionId` to the `turn.phase` and `turn.end` rows (the turn already holds it), or word the body and CHANGELOG as the guide does.",
  "evidence": "src/lib/call-diagnostics.ts: the `turn.phase` persist writes turnId, phase, batchId and callId; `persist(\"turn.end\", { turnId: id, outcome, ageMs: now() - turn.startedAt, lastPhase: turn.endedIn ?? turn.phase })`. `turn.begin` and `turn.stall` do add sessionId.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "turn-rows:no-session-id",
  "blocking_merge": false,
  "location_class": "in-diff",
  "reported_by": [
   "review-pr-contract"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-pr-contract-w2:F-102",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 221,
  "quote": "turnBegin(id: string, opts?: { sessionId?: string }): string;",
  "problem": "The PR body says it was 'Checked against `main` at 06eb360' and that 'none of this exists on `main`'. 06eb360 is not a `main` commit: it is this branch's own merge commit, 'Merge origin/main into feat-/funny-archimedes-6akzur', and it already contains the turn trace. The `main` side of that merge is f36105b.",
  "impact": "Anyone repeating the check at the named commit finds `turnBegin` and the lease-loss events there, which contradicts the sentence.",
  "suggested_fix": "Name f36105b in the body instead of 06eb360.",
  "evidence": "`git log -1 --format='%h %p %s' 06eb360`: parents 997a0a073 and f36105b7c. `git merge-base --is-ancestor 06eb360 f36105b` is false. `git show 06eb360:src/commands/agent.ts` has `callDiagnostics.turnBegin(`; `git show f36105b:src/lib/call-diagnostics.ts` has no `turnBegin`.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-body:wrong-main-sha",
  "blocking_merge": false,
  "location_class": "pr-process",
  "reported_by": [
   "review-pr-contract"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-security-code-w2:F-101",
  "severity": "info",
  "file": "src/lib/call-diagnostics.ts",
  "line": 438,
  "quote": "persist(\"turn.stall\", {",
  "problem": "Tool-call ids are copied as the provider sent them, with no length or character limit, into the new `turn.stall` row, the new `turns[].callId` field of the 30 s snapshot, the ring and each turn's `recent` list. The code comments call these fields ids only, but the value is an arbitrary provider string. `call.begin` and the snapshot's `calls[]` already did this for the shell; this change adds the turn fields and brings the same rows to `keryx acp`.",
  "impact": "No attacker gain is shown: the files are owner-only and JSON-encoded. An id close to the 1 MB cap would make its rows fail with ROW_TOO_LARGE, so snapshots are missing while that call is open. No real provider is shown to send such an id.",
  "suggested_fix": "No change required. If hardened, cap the id (for example 128 characters) once where it enters `begin` and `turnPhase`, applying the same cap to `callIds` so the own-call match in `tick()` still works.",
  "evidence": "src/harness/provider/compat/openai-compat-provider.ts assigns `acc.id = toolCallId` straight from the stream; src/commands/agent.ts passes `call.id` to `turnPhase`; src/lib/diagnostics-journal.ts refuses a row over the cap with ROW_TOO_LARGE. A captured provider response with an oversized or content-bearing id would settle whether this is reachable.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "call-diagnostics:provider-call-id-unbounded",
  "location_class": "in-diff",
  "reported_by": [
   "review-security-code"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-security-code-w2:F-102",
  "severity": "info",
  "file": "src/tui/diag-command.ts",
  "line": 35,
  "quote": "lines.push(`  ${c.id} ${c.name} stage=${c.stage} running ${age(c.ageMs)} (in stage ${age(c.stageAgeMs)})`);",
  "problem": "Pre-existing, and this file is unchanged by the PR: `/diag` prints the provider-supplied call id and tool name without `terminalSafe`, which other shell lines use for untrusted text.",
  "impact": "Control characters in an id could reach the terminal if `/diag` runs while that call is in flight. That path was not demonstrated.",
  "suggested_fix": "Out of scope here; recommended as a separate issue: pass `c.id` and `c.name` through `terminalSafe(...).text`.",
  "evidence": "src/tui/diag-command.ts is identical at f36105b and 841f07f4b. `terminalSafe` is in src/lib/terminal-safe.ts. Running `/diag` during a call whose id holds an ESC byte would settle it.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "diag-command:unescaped-call-id",
  "location_class": "pre-existing",
  "reported_by": [
   "review-security-code"
  ],
  "merged_from": [],
  "source": "internal"
 },
 {
  "id": "review-testing-practices-w1:F-002",
  "severity": "minor",
  "file": "src/commands/agent.test.ts",
  "line": 4773,
  "quote": "const rows = await journalRowsDuring(() => runAgentTurn(io, baseDeps(scriptedProvider(events).provider), [], \"hello\"));",
  "problem": "The outcome test drives only the path without `recovery`, while the interactive hosts all pass it. No test covers the `error` outcome either: starting `turnOutcome` as \"completed\" (mutant A05) leaves the suite green, and so does removing the `finishReason === \"interrupted\"` operand (A02).",
  "impact": "The provider-error assertion passes while the outcome is wrong on the surfaces operators use (F-001), and a turn that throws could be journaled as completed unnoticed.",
  "suggested_fix": "Run the authentication case with and without `recovery`, and add a turn that throws (for example an `onHistoryChange` that throws) expecting `outcome: \"error\"`.",
  "evidence": "A02 and A05: 841 pass, 0 fail across the 45 src/commands/agent*.test.ts files. A probe with a throwing onHistoryChange passes at the head and fails under A05, so the behaviour is right today and only unpinned. Surviving mutants cited: mutant:A02, mutant:A05",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "held": {
    "severity": "minor",
    "mutant": "A02",
    "kind": "covered",
    "evidence": "mutation-1.json#A02",
    "reason": "mutant A02 survived but 24 of 38 mutants in src/commands/agent.ts were killed: the suite covers this code, so it is a gap in covered code, severity held"
   }
  }
 },
 {
  "id": "review-testing-practices-w1:F-003",
  "severity": "minor",
  "file": "src/commands/agent.ts",
  "line": 5284,
  "quote": "if (runsSpawnBatch) turnPhase(\"batch.spawn.wait\", { batchId, callIds: spawnConcurrencyCandidates.map((c) => c.id) });",
  "problem": "What the turn loop tells the stall watcher about its waits is not pinned. These survive: dropping `callIds` here (A21), waiting on spawns with no parallel batch (A23), and deleting the phases `call.exec` (A27), `tasks.wait` (A17), `model.done` after the hold (A18) and `model.request` before both wrap-up calls (A33, A35). The watcher tests pass hand-written phases, and the loop test compares labels, which leave `callIds` out.",
  "impact": "An edit that loses `callIds` or `call.exec` would make every healthy spawn batch or tool call longer than 10 minutes a false `turn.stall`, with all tests green. Losing `tasks.wait` does the same for the background hold.",
  "suggested_fix": "From inside the fake tool, assert `openTurns()` phase and `waitingOn` for a parallel batch and for a single call; in an existing hold test, assert `tasks.wait` at `onCompletion`. Add a wrap-up case for `model.request`.",
  "evidence": "Each mutant ran against the 45 src/commands/agent*.test.ts files: 841 pass, 0 fail. A probe asserting phase and waitingOn passes at the head and fails under A17, A21 and A27. Surviving mutants cited: mutant:A17, mutant:A18, mutant:A21, mutant:A23, mutant:A27, mutant:A33, mutant:A35",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "held": {
    "severity": "minor",
    "mutant": "A17",
    "kind": "covered",
    "evidence": "mutation-1.json#A17",
    "reason": "mutant A17 survived but 24 of 38 mutants in src/commands/agent.ts were killed: the suite covers this code, so it is a gap in covered code, severity held"
   }
  }
 },
 {
  "id": "review-testing-practices-w1:F-004",
  "severity": "minor",
  "file": "src/commands/agent.test.ts",
  "line": 4798,
  "quote": "expect(owners).toEqual([rows.find((row) => row.kind === \"turn.begin\")?.turnId as string]);",
  "problem": "This test passes on the base commit, where neither call ownership nor `turn.begin` exists: both sides are `[undefined]`, and the `as string` cast hides it.",
  "impact": "If the trace row and the ownership both went missing, the test would still be green.",
  "suggested_fix": "Assert the `turn.begin` row and its `turnId` are defined before comparing.",
  "evidence": "With the production files of f36105b7c restored, src/commands/agent.test.ts gives 175 pass, 6 fail, and this test is among the passes. It does fail on 023b59009, and under A07 (inTurn removed).",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff"
 },
 {
  "id": "review-testing-practices-w1:F-005",
  "severity": "minor",
  "file": "src/commands/shell.ts",
  "line": 3629,
  "quote": "// Here, not in `runOperatorLine`: a line held below is answered once, when it is typed.",
  "problem": "Two readline branches are unpinned. The comment promises the notice for a held line, but skipping the notice when `isHeld()` (S06) keeps the suite green. So does removing `noteSaveRefused()` from the chat-mode `save` in `runShell` (S01).",
  "impact": "An operator whose line is held by a bus lease could stop being told it is not saved, and a chat-mode shell could stop journaling its refused save, without a failing test.",
  "suggested_fix": "Add a held line after the lease loss to the runAgentRepl test and expect one notice. In the runShell take-over test, assert the `session.save_refused` counter rises by one.",
  "evidence": "S01 and S06: 0 fail across the 30 src/commands/shell*.test.ts files. The agent-REPL twin (S02) and both notices (S03, S05) go red. Surviving mutants cited: mutant:S01, mutant:S06",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "held": {
    "severity": "minor",
    "mutant": "S01",
    "kind": "covered",
    "evidence": "mutation-4.json#S01",
    "reason": "mutant S01 survived but 4 of 6 mutants in src/commands/shell.ts were killed: the suite covers this code, so it is a gap in covered code, severity held"
   }
  }
 },
 {
  "id": "review-testing-practices-w1:F-006",
  "severity": "minor",
  "file": "src/commands/agent.ts",
  "line": 3620,
  "quote": "turnPhase(\"operator.wait\", before.ids?.batchId !== undefined ? { batchId: before.ids.batchId } : undefined);",
  "problem": "Five smaller changed branches are unpinned: the batch id kept during an operator wait (A38), the `call.result` and `call.persist` phases (A28, A29), the \"parallel batch only\" guard on the abort-path skip event (A26), and the `maxToolCalls === undefined` guard moved into `runsSpawnBatch` (A36). In src/commands/acp.ts, removing `stopDiagnostics()` (C03) also survives.",
  "impact": "The next edit to these lines is unprotected. A36 matters most: it keeps parallel spawns out of a turn with a tool-call budget.",
  "suggested_fix": "Add the two phases and the operator-wait batch id to the existing trace assertions, a two-spawn case with `maxToolCalls`, and a `session.stop` check after the ACP process closes.",
  "evidence": "A26, A28, A29, A38: green in src/commands/agent.test.ts and its neighbours; A26, A36, A38 also green across the 45 agent*.test.ts files. C03: green in acp.test.ts and acp.process.test.ts. Surviving mutants cited: mutant:A26, mutant:A28, mutant:A29, mutant:A36, mutant:A38, mutant:C03",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "held": {
    "severity": "minor",
    "mutant": "A26",
    "kind": "covered",
    "evidence": "mutation-2.json#A26",
    "reason": "mutant A26 survived but 24 of 38 mutants in src/commands/agent.ts were killed: the suite covers this code, so it is a gap in covered code, severity held"
   }
  }
 },
 {
  "id": "review-testing-practices-w2:F-101",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 176,
  "quote": "\"batch.spawn.settled\": { wait: \"short\", journaled: true },",
  "problem": "The stall rule of the phase the incident describes, results settled and nothing written back, is not pinned. Changing it to `long` (never judged, D53) leaves the suite green. The same holds for `start`, `batch.start`, `batch.aborted`, `call.result`, `call.accepted` and `stop-hook` (D40, D42, D43, D44, D46, D47). Only `model.done`, `call.persist` and `batch.end` have a stall test.",
  "impact": "An edit to the table could switch off the report this pull request exists for, with no failing test.",
  "suggested_fix": "Drive the test from `TURN_PHASES`: for each phase, advance the clock past the limit and compare with an expected list of phases that report.",
  "evidence": "Seven mutants green, eight table mutants of the same shape red (D41, D45, D48 to D52, D54), run against call-diagnostics.test.ts, call-diagnostics-continuous.test.ts, agent.test.ts, lease.test.ts and acp/session-lease.test.ts. Surviving mutants cited: mutant:D40, mutant:D42, mutant:D43, mutant:D44, mutant:D46, mutant:D47, mutant:D53",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "held": {
    "severity": "minor",
    "mutant": "D40",
    "kind": "covered",
    "evidence": "mutation-3.json#D40",
    "reason": "mutant D40 survived but 37 of 51 mutants in src/lib/call-diagnostics.ts were killed: the suite covers this code, so it is a gap in covered code, severity held"
   }
  }
 },
 {
  "id": "review-testing-practices-w2:F-102",
  "severity": "minor",
  "file": "src/lib/call-diagnostics.ts",
  "line": 425,
  "quote": "const ids = new Set([...suspects.map((c) => c.id), ...stuckTurns.map((t) => `turn:${t.id}`)]);",
  "problem": "Parts of the turn report are unpinned: the turn ids in this set (D32), the session and call id in the `turn.stall` row (D16, D17), the check that the call in flight is one the phase waits on (D03), the `~n` key for a repeated turn id (D14), and clearing batch and call ids on a new phase (D30, D31).",
  "impact": "Without the turn ids here, a second turn that stalls within 15 minutes of the first would not be reported until the repeat window. Without the session id, a Desktop `turn.stall` row could not be traced to its session.",
  "suggested_fix": "Add a test with two turns stalling five minutes apart, expecting a report for each, and compare the whole `turn.stall` row of a turn that has a session and a call id.",
  "evidence": "Seven mutants green in the five suites listed in F-101. The neighbours went red: ownership (D01, D02), `~n` call keys (D04), report cap (D08, D26), limits (D05 to D07), journal filter (D13), event ids (D20, D21). Surviving mutants cited: mutant:D03, mutant:D14, mutant:D16, mutant:D17, mutant:D30, mutant:D31, mutant:D32",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "held": {
    "severity": "minor",
    "mutant": "D03",
    "kind": "covered",
    "evidence": "mutation-3.json#D03",
    "reason": "mutant D03 survived but 37 of 51 mutants in src/lib/call-diagnostics.ts were killed: the suite covers this code, so it is a gap in covered code, severity held"
   }
  }
 },
 {
  "id": "review-testing-practices-w2:F-103",
  "severity": "major",
  "file": "src/tui/tui-session-lease.ts",
  "line": 211,
  "quote": "      watch.noteSaveRefused();",
  "problem": "`createTuiLeaseHolder().noteSaveRefused` has no test. Emptying it (TL1), or removing its call in the full-screen `saveSession` (T01), leaves the suites green. The recorded limit covers only the shell's call to the notice rule; the holder can be tested without a terminal and already has a test file.",
  "impact": "The full-screen Shell could stop journaling refused saves, the trace this change adds for the incident, with nothing failing.",
  "suggested_fix": "In src/tui/tui-session-lease.test.ts, hold a lease, take it over on disk, call `noteSaveRefused()` twice and expect the `session.save_refused` counter to rise by one.",
  "evidence": "TL1 and T01: 0 fail in 14 suites under src/tui (lease, session, hold and tui-shell tests). The same method on `watchLeaseLoss` is pinned (L03, L04, L09 red). Surviving mutants cited: mutant:T01, mutant:TL1",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "reported_by": [
   "review-testing-practices"
  ],
  "merged_from": [],
  "source": "internal",
  "location_class": "in-diff",
  "severity_audit": {
   "from": "minor",
   "to": "major",
   "evidence": "mutation-4.json#TL1"
  },
  "class_scope": {
   "sites": [
    "src/tui/tui-session-lease.ts:211 (no test; TL1 survived)",
    "src/tui/tui-shell.ts:8469 (its only caller, no test; T01 survived)",
    "src/commands/shell.ts:1009 (chat-mode save, no test; S01 survived, reported as review-testing-practices-w1:F-005)",
    "src/commands/shell.ts:2778 (readline agent save, pinned; S02 killed)"
   ],
   "enumeration_method": "keryx ctx rg --all 'noteSaveRefused' src: every non-test forwarder and caller; added by the orchestrator after the severity audit raised the finding"
  }
 }
]
```

## Token spend

token spend: unknown (18 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
