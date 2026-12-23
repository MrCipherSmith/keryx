**Changes requested — 6 Major, 16 Minor, 1 question.** The trace, the journal and the stall rules work on the main paths, but the PR's own incident shape still leaves gaps in the journal, and one documented notice is missing in the readline Shell.
Reviewed `023b59009b1a70abf8a03848355cd87f4487bd40` against `f36105b7c638a86c3d909422f54a66810c935964` · round 1 · 21 files, +1096/−368 · CI green (22 passed, 4 skipped).
Evidence level: ran — 198 related test files, 88 mutants, and scratch reproductions of every major at the reviewed head

Counts are distinct defects. The findings block keeps one record per reviewer (10 major, 25 minor, 1 info after the premise judge).

### Major

**review-logic-w1:F-002. A lease lost during a parallel spawn batch leaves no `session.detached.output_skipped` row.** [`src/commands/agent.ts:5309`](https://github.com/MrCipherSmith/keryx/blob/023b59009b1a70abf8a03848355cd87f4487bd40/src/commands/agent.ts#L5309), in the diff.
The lease-lost listener also cancels the turn, so the per-call loop returns through `batch.aborted` before `call.persist`, the only place that emits the event. Probe: real `runAgentRepl`, lease taken over while five spawns run: `session.lease_lost` 1, `output_skipped` 0, no tool-output file. This is the incident shape in the description.
Fix: emit the once-per-turn event in the `batch.aborted` block too when the ref is detached.

**review-logic-w1:F-001. `turn.end` says `completed` / `stop-hook` for every turn that returns.** [`src/commands/agent.ts:2911`](https://github.com/MrCipherSmith/keryx/blob/023b59009b1a70abf8a03848355cd87f4487bd40/src/commands/agent.ts#L2911), in the diff.
Normal, interrupted and provider-error turns write the same outcome and `lastPhase`; only a throw keeps the real phase. Probe: real `runAgentTurn` for each case.
Fix: keep the phase the core ended in, and pass an outcome that separates interrupted and provider error from completed.

**review-highload-w1:F-001. Another turn's call with the same provider id hides a stall.** [`src/lib/call-diagnostics.ts:365`](https://github.com/MrCipherSmith/keryx/blob/023b59009b1a70abf8a03848355cd87f4487bd40/src/lib/call-diagnostics.ts#L365), in the diff. Also reported as review-degradation-w1:F-001 and review-logic-w1:F-005.
Adapters build ids such as `spawn_subagent#0` or `call_idx:0` when the server sends none, and stripping `~n` merges them across turns. Probe: the stall is reported at 10 minutes with distinct ids, at 40 minutes or never with colliding ones. Only providers that omit call ids are affected.
Fix: record the owning turn on the call and compare turns, not ids.

**review-logic-w1:F-003. A reviewer's question to the operator is reported as a stall after 10 minutes.** [`src/commands/agent.ts:4888`](https://github.com/MrCipherSmith/keryx/blob/023b59009b1a70abf8a03848355cd87f4487bd40/src/commands/agent.ts#L4888), the await is outside the diff, the phase around it is in the diff. Also reported as review-degradation-w1:F-003.
`requestReviewerContext` runs in `model.done`, not in `operator.wait`. Probe: 0 `turn.stall` rows at 9 minutes, 1 at 10.5, 3 in total, for a turn that then finished normally. By reading only, the background-task hold sits in the same phase.
Fix: wrap the call in `whileOperatorAnswers`; give the background-task hold its own long phase.

**review-highload-w1:F-002. Desktop journal rows do not name the session.** [`src/acp/server.ts:4677`](https://github.com/MrCipherSmith/keryx/blob/023b59009b1a70abf8a03848355cd87f4487bd40/src/acp/server.ts#L4677), in the diff. Also reported as review-architecture-w1:F-002.
One `keryx acp` journal serves many sessions, but `session.lease_lost`, `session.save_refused` and `turn.begin` carry no session id. Probe: two sessions, one loses its lease; neither id appears in the journal.
Fix: pass the session id to these events and to `turnBegin`.

**review-architecture-w2:F-004. The readline Shell never prints "Not saved".** [`src/commands/shell.ts:2942`](https://github.com/MrCipherSmith/keryx/blob/023b59009b1a70abf8a03848355cd87f4487bd40/src/commands/shell.ts#L2942), documentation in the diff. Also reported as review-degradation-w1:F-002, review-logic-w1:F-004 and review-pr-contract-w1:F-001.
CHANGELOG, the guide and the description promise the notice without a limit; only the full-screen Shell uses it. Probe: in both readline loops a message sent after the loss was answered, not saved, and got no notice.
Fix: call the shared rule from both loops, or limit the three texts to the full-screen Shell.

### Minor

<details open><summary><b>Minor (16)</b></summary>

- **review-highload-w1:F-003. Other sessions' steps push a stalled turn's fine steps out of the dump.** `src/lib/call-diagnostics.ts` — measured: all 6 of its labels kept after 8 rounds elsewhere, none after 9; phase, batch and call still survive. Lowered from major by the premise judge. Also review-degradation-w1:F-004. Fix: a short history per turn.
- **review-architecture-w1:F-001. One lease loss can be journaled several times.** `src/acp/session.ts` — reloading a held session in the editor profile adds a listener each time. Also review-degradation-w1:F-005, review-logic-w1:F-006. Fix: emit once in `markLost`.
- **review-highload-w1:F-004. Every `keryx acp` start leaves a journal file nothing removes.** `src/commands/acp.ts`. Also review-performance-w1:F-001. Fix: best-effort cleanup by age or count.
- **review-degradation-w1:F-006. The journal path appears as the exit reason in Desktop's "stopped" banner.** `src/commands/acp.ts` — Desktop shows the stderr tail. Fix: drop that known line in Desktop.
- **review-degradation-w2:F-007. The notice also fires for herdr-core agent messages, and twice for a queued message.** `src/tui/tui-shell.ts`. Also review-logic-w2:F-007, review-pr-contract-w2:F-004. Fix: exclude agent-shaped lines and the queue drain.
- **review-architecture-w1:F-003. Phase names are untyped strings shared by two modules.** `src/lib/call-diagnostics.ts`. Fix: one exported table and a derived type.
- **review-degradation-w2:F-008. `leaseMarker` lost its doc comment to the function inserted above it.** `src/tui/tui-session-lease.ts`. Also review-logic-w2:F-008. Fix: move the comment back.
- **review-pr-contract-w1:F-002. "The journal does not grow with every tool call" is not true.** `docs/docs/guides/shell-startup.md` — `call.begin` and `call.end` are still written per call. Fix: say the turn trace adds no row per call.
- **review-pr-contract-w1:F-003. AI attribution in the PR footer and four commits.** pr-process — `agent-conduct.mdc` rule 1 forbids it. Fix: remove the footer; squash with a clean message.
- **review-testing-practices-w1:F-001. No test pins that a new phase restarts the stall clock.** `src/lib/call-diagnostics.ts`.
- **review-testing-practices-w1:F-002. The full-screen Shell's use of the notice is untested.** `src/tui/tui-shell.ts` — 0 of 5 mutants killed there.
- **review-testing-practices-w1:F-003. No test drives a refused save through a shell.** `src/commands/shell.ts`, `src/tui/tui-shell.ts`.
- **review-testing-practices-w1:F-004. No test notices if `keryx acp` stops starting the watcher.** `src/commands/acp.ts`.
- **review-testing-practices-w1:F-005. The phases and call ids `runAgentTurn` sends are only partly pinned.** `src/commands/agent.ts`.
- **review-testing-practices-w1:F-006. The `batch.spawn.settled` row and the `turn.end` outcome are unpinned.** `src/lib/call-diagnostics.ts`, `src/commands/agent.ts`.
- **review-testing-practices-w1:F-007. `session.lease_lost` is untested for a Desktop session opened from disk.** `src/acp/session.ts`.

</details>

### Questions

1. review-highload-w1:F-005 — is 1 MB plus one rotated copy enough for a Desktop process that serves many sessions for days? Not measured.

<details><summary><b>Verified clean</b></summary>

- Existing behaviour at the checked consumers — review-regression found none broken; 31 dropped files are not covered.
- Security of the changed code — review-security-code read both slices, no finding.
- Coarse phases only — `JOURNALED_TURN_PHASES` in `src/lib/call-diagnostics.ts` holds three entries; mutants that widen it were run.
- Report cap — a parked turn stopped at 3 `turn.stall` rows in the scratch run.
- Added tests — 17 of 18 fail with the base's production files; the exception is a negative control.

</details>

<details><summary><b>How this review was run</b></summary>

**Workflow:** review-orchestrator, inline, first round.
**Scope:** full depth; 21 files seen, 20 kept, 1 generated file dropped (`src/session/native-coverage.generated.ts`).
**Models:** strategy adaptive. keryx routing refused to authorise a model (`credentials-missing`); the operator allowed the reviewers to run on the session model.
**Subagents:** 9 reviewers, one execution each over both slices; 3 verifier executions in 4 passes; 1 premise judge.
**Verification:** verification_mode annotate; 11 majors checked, 11 confirmed, 0 refuted; minors unverified. Premise: 34 upheld, 1 downgraded, 0 held.
**Tests:** 3165 pass, 11 skipped, 5 fail; the same 5 fail on the unmodified base in this container (process-group stop and supervised cancellation).
**Mutation:** 88 run, 54 killed, 34 survived against the eight changed test files.
**Not run:** 12 regression passes over 31 dropped files (operator declined; the ones listed are stored graph files of older reviews); `tsc` and lint locally (CI passed them); the full-screen Shell and a real Desktop process; Jev reviewers (not configured).

</details>

## Skill Learning
- none

```json keryx:findings
[
  {
    "id": "review-architecture-w1:F-001",
    "severity": "minor",
    "file": "src/acp/session.ts",
    "line": null,
    "quote": "      lease,\n    };\n    state.lease.onLost(() => callDiagnostics.event(\"session.lease_lost\"));",
    "problem": "Journaling a lost lease is implemented twice. `watchLeaseLoss` (src/session/lease.ts) says the loss and the first refused save are \"journaled here, so every surface leaves the same trace\", but the ACP registry bypasses it: `create` and `load` each attach their own `onLost` listener that emits `session.lease_lost`, and server.ts emits `session.save_refused` itself. The copies already differ: the watch writes one refusal per lost lease, ACP one per refused turn, and the ACP listener is never unsubscribed.",
    "impact": "An editor-profile `session/load` of a session the connection already holds calls `registry.load` again; `openLeasedSession` returns the same lease handle, so a second listener is added and one later take-over writes two `session.lease_lost` rows. No user data is affected. A reader of the journal sees two losses for one, and a change to what is journaled must be made in each copy.",
    "suggested_fix": "Emit `session.lease_lost` once at the source, in `markLost` in src/session/lease.ts, which already runs once per handle, and drop the emission from `watchLeaseLoss` and both ACP listeners. Alternatively have the registry keep one `LeaseLossWatch` per session. Keep the per-turn refusal in ACP only if intended, and correct the \"every surface\" comment.",
    "evidence": "Sites: src/session/lease.ts:479 and :490 (watch), src/acp/session.ts:153 and :239 (listeners), src/acp/server.ts:4677 (refusal). Double registration: src/acp/server.ts `handleSessionLoad` returns early for a held session only when `shellProfile`; otherwise it calls `registry.load`. `leaseSession` returns `heldByThisProcess.get(lockPath)` when it is neither released nor lost, and `lostListeners` is a Set of distinct closures. src/session/host.ts:310 is another surface with its own `onLost` that journals nothing. Read from code; not executed.",
    "confidence": "high",
    "reviewer": "review-architecture",
    "dedupe_key": "lease-loss-journaling-duplicated",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/session/lease.ts:479",
        "src/session/lease.ts:490",
        "src/acp/session.ts:153",
        "src/acp/session.ts:239",
        "src/acp/server.ts:4677",
        "src/session/host.ts:310"
      ],
      "enumeration_method": "grep over src for `lease_lost|save_refused` and for `onLost|checkLost`, tests excluded"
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
    "severity": "minor",
    "file": "src/commands/acp.ts",
    "line": null,
    "quote": " * `turn.stall` reports reach the journal only while a watcher runs. One journal per process; turn ids keep",
    "problem": "A process-wide journal now holds events of several sessions with no session key. The comment says turn ids keep the sessions apart, but `turnBegin` receives only a random `turn-<hex>` id and no row maps it to a session. `session.lease_lost`, `session.save_refused` and `session.detached.output_skipped` carry no id at all: `event(kind, detail)` persists only `kind`, so even the batch and call ids passed for the skipped output stay in memory.",
    "impact": "With two Desktop sessions open in one `keryx acp` process, a take-over of one writes a bare `session.lease_lost`, and a `turn.stall` names a turn that cannot be tied to a conversation. The journal shows that something was lost but not which session, which is the question this change is meant to answer. In `keryx shell` one process normally drives one conversation, so the gap opens with the ACP use.",
    "suggested_fix": "Pass the session id as a typed correlation field: `turnBegin(id, { sessionId })`, written on `turn.begin`, and `event(kind, { ids: { sessionId, turnId, batchId, callId } })` with only those named ids persisted. Keep free-form `detail` out of the journal, as now.",
    "evidence": "src/lib/call-diagnostics.ts: `event(kind, detail)` ends in `persist(kind)`, and `turnBegin` persists only `{ turnId: key }`. src/commands/agent.ts:2906 mints the id from `randomBytes(6)`. src/commands/acp.ts passes `acp-<uuid>` as the watcher's sessionId, so `session.start` names the process, not a conversation. docs/docs/guides/shell-startup.md says the journal is \"for all the sessions it serves\".",
    "confidence": "high",
    "reviewer": "review-architecture",
    "dedupe_key": "acp-journal-rows-lack-session-id",
    "blocking_merge": false,
    "location_class": "in-diff",
    "reported_by": [
      "review-architecture"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-architecture-w1:F-003",
    "severity": "minor",
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "const LONG_TURN_PHASES: ReadonlySet<string> = new Set([\"model.request\", \"batch.spawn.wait\", \"call.exec\"]);",
    "problem": "The turn-phase vocabulary is an untyped contract between two modules. src/commands/agent.ts passes free string literals, while src/lib/call-diagnostics.ts decides by those same strings, in four separate sets, whether a phase may be long, waits on tools, waits on a human or is journaled. `turnPhase(id, phase: string)` and `ReadonlySet<string>` leave the two sides unconnected, and an unlisted phase silently counts as millisecond bookkeeping.",
    "impact": "Whoever adds or renames a phase in the turn loop gets no compiler error. A new long wait would be reported as `turn.stall` after 10 minutes, and a renamed `batch.end` would vanish from the journal. All current names match, so nothing is wrong today.",
    "suggested_fix": "Export one table from call-diagnostics.ts, for example `TURN_PHASES = { \"model.request\": { wait: \"long\" }, \"call.exec\": { wait: \"tools\" }, \"operator.wait\": { wait: \"human\" }, \"batch.end\": { wait: \"none\", journaled: true }, ... } as const`, derive `TurnPhase = keyof typeof TURN_PHASES`, and type `turnPhase` and agent.ts's wrapper with it.",
    "evidence": "Compared the literals passed to `turnPhase(` in src/commands/agent.ts (stop-hook, operator.wait, model.request, model.done, batch.start, batch.spawn.wait, batch.spawn.settled, batch.aborted, call.exec, call.result, call.persist, call.accepted, batch.end) with LONG_TURN_PHASES, TOOL_WAIT_TURN_PHASES, HUMAN_TURN_PHASES and JOURNALED_TURN_PHASES.",
    "confidence": "high",
    "reviewer": "review-architecture",
    "dedupe_key": "turn-phase-names-untyped-contract",
    "blocking_merge": false,
    "location_class": "in-diff",
    "reported_by": [
      "review-architecture"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-architecture-w2:F-004",
    "severity": "major",
    "file": "src/tui/tui-session-lease.ts",
    "line": null,
    "quote": "  return line.fromOperator && !line.isShellCommand && !line.canPersist;",
    "problem": "The \"Not saved\" rule applies to any interactive Shell but sits in the TUI module and is wired only into the full-screen Shell. The notice text is in src/session/lease.ts beside the shared watch, yet neither readline loop in src/commands/shell.ts uses the text or the rule, although both hold a `leaseWatch` and this change edits both for `noteSaveRefused`.",
    "impact": "Trigger: in the readline Shell, another shell takes the session over, then the operator sends a message. The turn runs, `save()` returns without writing, and no \"Not saved\" notice appears; the operator has only the one line printed when the lease was lost. The CHANGELOG and the Shell guide promise the notice for a message sent after the loss and do not limit it to the full-screen Shell.",
    "suggested_fix": "Move `needsLostLeaseNotice` next to `LOST_LEASE_INPUT_NOTICE` in src/session/lease.ts and call it from both readline loops where an operator line is accepted, after slash-command routing. If the notice is meant for the full-screen Shell only, say so in the CHANGELOG and docs/docs/guides/shell-startup.md.",
    "evidence": "grep for `LOST_LEASE_INPUT_NOTICE|needsLostLeaseNotice` over src, tests excluded: definitions in src/session/lease.ts:446 and src/tui/tui-session-lease.ts:31, one use in src/tui/tui-shell.ts:10235-10240, none in src/commands/shell.ts. The readline agent loop passes `operatorLine` to `runAgentTurn` at src/commands/shell.ts:2942; its watch (2515) prints `describeLeaseLoss` once. Read from code; not executed.",
    "confidence": "high",
    "reviewer": "review-architecture",
    "dedupe_key": "lost-lease-notice-missing-in-readline",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/tui/tui-shell.ts:10235 (wired)",
        "src/commands/shell.ts:908 (chat loop, not wired)",
        "src/commands/shell.ts:2515 (agent loop, not wired)"
      ],
      "enumeration_method": "grep over src for `watchLeaseLoss(` and `createTuiLeaseHolder(` outside tests to list the Shell surfaces holding a lease watch, then grep for `needsLostLeaseNotice|LOST_LEASE_INPUT_NOTICE` to see which use the notice"
    },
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
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "const ownCallInFlight = (t: DiagTurn): boolean => t.waitingOn.some((id) => inFlight.has(id));",
    "problem": "The description and the code comment say another turn's calls never hide a stall. `inFlight` holds every in-flight call of the process with its `~n` suffix stripped, and a turn owns a call only by matching that provider id. Two adapters mint ids that repeat in every response when the provider sends none: `call_<index>` (openai-compat) and `<tool>#<index>` (gemini). Another turn's `call_0` therefore counts as this turn's own call.",
    "impact": "With such a provider, a turn parked in `call.exec` or `batch.spawn.wait` after its calls settled is not reported while a subagent, an abandoned child or another ACP session runs a call with the same id. That is the missed stall this change was written to expose.",
    "suggested_fix": "Tie a call to its turn by the registry key returned from `begin()` (or pass the turn key into `begin`) instead of comparing stripped provider ids. Add a test where the other turn's call has the same id.",
    "evidence": "Read: src/harness/provider/compat/openai-compat-provider.ts `id: toolCallId ?? `call_${key...}``; src/harness/provider/gemini/gemini-provider.ts `?? `${callName}#${functionCallIndexInRound}`` (its comment says the id is absent on plenty of live responses); agent.ts `executeCallRegistered` calls `begin(id, name)` with that id. Refute: looked for a turn key on DiagCall or in `begin`, there is none; `begin`'s own doc says provider ids are not unique across turns. The added test for another turn uses the distinct id `child-call`, so it cannot see this. Not run.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "turn-stall-provider-id-collision",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "diff-vs-description",
    "evidence_kind": "consumer-trace",
    "class_scope": {
      "sites": [
        "src/lib/call-diagnostics.ts: ownCallInFlight",
        "src/lib/call-diagnostics.test.ts: another turn's call in flight does not hide a turn's stall"
      ],
      "enumeration_method": "read every use of waitingOn, baseCallId and inFlight in call-diagnostics.ts, and every tool_call_start emitter in src/harness/provider found with keryx ctx rg --all (search-derived)"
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
    "file": "docs/docs/guides/shell-startup.md",
    "line": null,
    "quote": "mark the moment this Shell stopped saving the conversation; an operator\nmessage sent after that is answered with a \"Not saved\" notice (a shell\ncommand such as `/new` is not).",
    "problem": "The guide promises, for every Shell session, that an operator message sent after the lease was lost gets a \"Not saved\" notice. Only the full-screen shell prints it. Neither readline loop (agent or `--chat`) uses `LOST_LEASE_INPUT_NOTICE`; there a later message still gets only the one-time loss line. The CHANGELOG entry reads the same way, right after naming both shells.",
    "impact": "An operator in `keryx shell --no-tui` or `--chat` whose session was taken over keeps typing, gets answers, and none of it is saved. The documented per-message notice never appears, so they can take its absence as a sign that saving works.",
    "suggested_fix": "Print the notice in both readline loops when an operator message is accepted and `leaseWatch.canPersist()` is false, or limit the guide and the CHANGELOG to the full-screen shell.",
    "evidence": "keryx ctx rg for LOST_LEASE_INPUT_NOTICE and needsLostLeaseNotice: the only print site is src/tui/tui-shell.ts `runLine`. In src/commands/shell.ts I read every leaseWatch use: `noteSaveRefused` in the two `save` functions and guards, no notice. Refute: the PR body points to a rule under src/tui, but it does not say readline is excluded, and the guide says \"this Shell\". The missing readline notice itself is the same on base; the new claim is what is wrong.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "lost-lease-notice-readline",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "diff-vs-description",
    "evidence_kind": "consumer-trace",
    "class_scope": {
      "sites": [
        "docs/docs/guides/shell-startup.md",
        "CHANGELOG.md",
        "src/commands/shell.ts: runShell chat loop",
        "src/commands/shell.ts: runAgentRepl loop"
      ],
      "enumeration_method": "keryx ctx rg for the notice constant and its rule over src, plus every leaseWatch use in shell.ts, the only other interactive shell surface that uses watchLeaseLoss"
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
    "severity": "minor",
    "file": "src/commands/agent.ts",
    "line": null,
    "quote": "turnPhase(\"model.done\", { batchId: `r${roundState.round}` });",
    "problem": "The turn stays in `model.done` until the next phase, and `model.done` is judged as a millisecond bookkeeping step. Two legitimate long waits sit inside it: `deps.requestReviewerContext` (a reviewer's question to the operator) and the text-only hold for a running background task (`resolveShellHoldMs`, 30 minutes by default). Neither enters `operator.wait` or another long phase.",
    "impact": "In a Desktop review run, a reviewer question left unanswered for 10 minutes writes a `turn.stall` naming `model.done` for a healthy child turn, up to three times. The operator-wait limit is 30 minutes for the other cards. On base there was no such row.",
    "suggested_fix": "Run `requestReviewerContext` through `whileOperatorAnswers`, and give the background-task hold its own long phase.",
    "evidence": "Traced: agent.ts `await deps.requestReviewerContext(assistantText)` -> ReviewerActivity.requestContext -> desktopReviewerQuestion -> askDesktopOperator, wired in shell.ts `shellCommand`, the process that starts the watcher. Refute: base already writes a `stall` dump for the parent spawn call in stage `reviewer-question` (HUMAN_STAGES holds only `approval`), so the added harm is the wrong turn row; hence minor. For the hold, I found only unattended turns using it and no unattended caller that starts the watcher, so that site is latent. Not run.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "model-done-covers-operator-wait",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "behaviour-delta",
    "evidence_kind": "consumer-trace",
    "reported_by": [
      "review-degradation"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-degradation-w1:F-004",
    "severity": "minor",
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "record(`turn ${id} ${phase}${ids?.batchId !== undefined ? ` batch=${ids.batchId}` : \"\"}${ids?.callId !== undefined ? ` call=${ids.callId}` : \"\"}`);",
    "problem": "Every turn phase now goes into the same ring the trace labels use, while the ring (300 lines) and the dump tail (120 lines) keep their base sizes. A round with one plain tool call wrote 5 lines on base (model request start, dispatch, returned, result shown, output spilled). It now writes 13: those plus model.request, model.done, batch.start, call.exec, call.result, call.persist, call.accepted and batch.end.",
    "impact": "A stall or `/diag` dump now reaches back about 9 such rounds instead of about 24, so the events before a hang are more likely to be gone from the dump. Parallel subagents share the ring and shorten it further.",
    "suggested_fix": "Raise `ringSize` and `SNAPSHOT_RECENT` in proportion, or keep turn phases in their own ring.",
    "evidence": "Counted tracePhase calls in agent.ts at base (`git show f36105b7:src/commands/agent.ts`) and turnPhase calls at head for a round with one non-spawn call; both size constants are the same at base and head. Refute: some phase lines are near-duplicates of trace lines, so they add ids but do not replace the older lines.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "diag-ring-dilution",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "behaviour-delta",
    "evidence_kind": "base-diff",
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
    "file": "src/acp/session.ts",
    "line": null,
    "quote": "lease: opened.lease,\n    };\n    state.lease.onLost(() => callDiagnostics.event(\"session.lease_lost\"));",
    "problem": "`load()` adds a loss listener on every call, but `openLeasedSession` returns the existing lease handle when this process already holds the session. A reload of a held session therefore adds a second listener to the same handle, and the unsubscribe function is dropped.",
    "impact": "With the editor profile, a session reloaded N times on one connection journals one lease loss as N+1 `session.lease_lost` rows, so the journal suggests several losses. No session data is affected.",
    "suggested_fix": "Register the listener only when the lease handle is new to the registry (compare with the current entry's `lease`), or keep the unsubscribe and call it before replacing the entry.",
    "evidence": "Read: lease.ts `leaseSession` returns `existing` when held; `onLost` adds each closure to a Set; server.ts `handleSessionLoad` returns early for a held session only under `if (shellProfile)`, and its comment says an editor-profile reload of a session it holds is the same hold. Refute: the shell profile is guarded by `loadHeldSession`, so Desktop is not affected. The added lease test loads no session twice.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "acp-lease-lost-duplicate-listener",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "behaviour-delta",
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
    "severity": "minor",
    "file": "src/commands/acp.ts",
    "line": null,
    "quote": "logError(`keryx: continuous diagnostics -> ${journal}`);",
    "problem": "Every `keryx acp` start now writes this line to stderr. Desktop keeps the stderr tail and shows it as the detail of an exit.",
    "impact": "When the assistant chat's process ends without printing anything else (killed, for example), the banner now reads \"The assistant chat stopped (exit code N). keryx: continuous diagnostics -> <path>\". A routine path stands where the reason belongs. In a project session, \"Show output\" now appears for an exit that printed nothing.",
    "suggested_fix": "Have Desktop drop this known line from the exit detail, or send the path over the protocol or into the log file only.",
    "evidence": "Traced: process.rs stderr -> tail -> ProcessEvent::Exit.stderr_tail -> assistantChatModel.ts `detail: exit.stderrTail.trim()` -> AssistantChat.tsx `{status.detail ? ...}`; SessionView.tsx ExitBanner uses the same tail. Refute: found no filter on that path. The stderr line is intended by the PR; its effect on the banner is not mentioned.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "acp-stderr-exit-detail",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "behaviour-delta",
    "evidence_kind": "consumer-trace",
    "reported_by": [
      "review-degradation"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-degradation-w2:F-007",
    "severity": "minor",
    "file": "src/tui/tui-shell.ts",
    "line": null,
    "quote": "fromOperator: origin === \"operator\" && source === undefined,",
    "problem": "The notice is decided at the top of `runLine`, before `agentShaped` is computed. A herdr-core message typed into the composer has origin `operator` and no source, so it gets the notice, although the rule's comment says a line from another agent does not. `runLine` also runs again when a queued operator line is drained, so a message queued while the main turn is busy prints the notice twice.",
    "impact": "After a lost lease, the operator sees \"Not saved\" for text they did not send, and sees it twice for one queued message. The notice stops matching one message to one warning.",
    "suggested_fix": "Compute `agentShaped` first and pass `fromOperator: origin === \"operator\" && source === undefined && !agentShaped`; skip the notice for a line coming from the queue drain.",
    "evidence": "Traced: `chrome.onSubmit` -> `runLine(line, \"operator\", undefined, false, draft)`; `agentShaped` uses `looksLikeHcMessage(line)` a few lines below the notice; the Main-queue choice calls `turnLoop.enqueue(line, displayLine)` with no origin, and remote-queue-wiring.ts `runQueued` calls `runLine(item.question, item.origin ?? \"operator\", item.source)`. Refute: pasted agent text and Telegram or Hub lines are excluded correctly; only these two paths are not. The added test checks the pure rule, not the caller's arguments.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "lost-lease-notice-caller",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "diff-vs-description",
    "evidence_kind": "consumer-trace",
    "reported_by": [
      "review-degradation"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-degradation-w2:F-008",
    "severity": "minor",
    "file": "src/tui/tui-session-lease.ts",
    "line": null,
    "quote": "/** The row marker for a session's lease state: held rows only; `mine` and `free` are unmarked. */",
    "problem": "`needsLostLeaseNotice` was inserted between `leaseMarker` and its doc comment. The row-marker comment now sits above the notice rule's own comment, and `leaseMarker` has none.",
    "impact": "A reader or editor hover gets no description for `leaseMarker`, and the first comment above `needsLostLeaseNotice` describes a different function.",
    "suggested_fix": "Move `needsLostLeaseNotice` with its comment above the row-marker comment, or below `leaseMarker`.",
    "evidence": "`git show f36105b7:src/tui/tui-session-lease.ts` has the comment directly above `export function leaseMarker`; at the head the new comment and function stand between them.\n\nAlso reported by review-logic (review-logic-w2:F-008, minor): src/tui/tui-session-lease.ts: two consecutive doc blocks precede needsLostLeaseNotice.",
    "confidence": "high",
    "reviewer": "review-degradation",
    "dedupe_key": "lease-marker-doc-detached",
    "blocking_merge": false,
    "location_class": "in-diff",
    "degradation_class": "debt",
    "evidence_kind": "base-diff",
    "merged_problems": [
      "needsLostLeaseNotice was inserted between leaseMarker and its comment, so the row-marker comment now sits above the notice rule and leaseMarker has none."
    ],
    "reported_by": [
      "review-degradation",
      "review-logic"
    ],
    "merged_from": [
      "review-logic-w2:F-008"
    ],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-highload-w1:F-001",
    "severity": "major",
    "title": "Another session's call with the same provider id hides a turn's stall",
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "const ownCallInFlight = (t: DiagTurn): boolean => t.waitingOn.some((id) => inFlight.has(id));",
    "problem": "\"Own call\" is decided by provider call id alone, with the ~n collision suffix stripped, against the process-wide call registry. Provider ids are not unique across turns: when the response has no id, the Gemini adapter uses `<tool>#<index in response>` (`spawn_subagent#0`, `shell_exec#0`), and the OpenAI-compatible adapter uses `call_idx:<n>`. Stripping the suffix therefore makes turn B's `spawn_subagent#0~2` count as turn A's `spawn_subagent#0`.",
    "impact": "Trigger: one `keryx acp` process runs two turns at once (two sessions, or a parent and its in-process subagent) on such a provider. Turn A is parked in batch.spawn.wait or call.exec with its own calls settled, while B has a same-named call in flight. No turn.stall and no dump for A is produced until a tick finds no matching id in flight: delayed by B's long call, or never if B's call hangs. This is the incident the PR targets, and it contradicts the stated rule that another turn's calls never hide a stall.",
    "suggested_fix": "Record the owning turn on the call: pass the turn key to `begin` (through executeCallRegistered and runWithCallWatchdog), store it on DiagCall, and test `[...calls.values()].some((c) => c.turnId === t.id)` in place of the id comparison. Drop baseCallId. Add a test with two turns that both wait on `spawn_subagent#0`, where only the other turn's call is in flight.",
    "evidence": "Read, not run. src/lib/call-diagnostics.ts tick(): `new Set([...calls.keys()].map(baseCallId))`, and the `begin` doc comment itself says provider call ids are not unique across turns. src/harness/provider/gemini/gemini-provider.ts: `asString(functionCall.id) ?? `${callName}#${functionCallIndexInRound}``, with the comment that the id is absent on plenty of live responses. src/harness/provider/compat/openai-compat-provider.ts: `toolCallId ?? `call_${key...}`` with toolCallKey returning `idx:<index>`. src/commands/agent.ts passes call.id unchanged to begin and to turnPhase. src/acp/server.ts keeps activeTurns per session, so turns overlap. The existing test 'another turn's call in flight does not hide a turn's stall' uses different ids (c1, child-call), so it does not cover this.",
    "confidence": "high",
    "reviewer": "review-highload",
    "blocking_merge": false,
    "location_class": "in-diff",
    "dedupe_key": "call-diagnostics:own-call-by-provider-id",
    "class_scope": {
      "sites": [
        "src/lib/call-diagnostics.ts (tick: inFlight / ownCallInFlight)",
        "src/commands/agent.ts (turnPhase batch.spawn.wait, callIds)",
        "src/commands/agent.ts (turnPhase call.exec, callId)"
      ],
      "enumeration_method": "Read every use of waitingOn and baseCallId in src/lib/call-diagnostics.ts (one comparison), then the two tool-wait phases in TOOL_WAIT_TURN_PHASES and their turnPhase calls in src/commands/agent.ts. Id sources: ctx rg for toolCallId fallbacks in src/harness/provider; two adapters synthesise repeating ids."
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
    "title": "The shared ACP journal does not say which session lost its lease or its save",
    "file": "src/acp/server.ts",
    "line": null,
    "quote": "callDiagnostics.event(\"session.save_refused\");",
    "problem": "One journal now serves every session of the `keryx acp` process, but no row names a session. `session.lease_lost` and `session.save_refused` are written with a kind and a timestamp only. turn.begin carries a random turn id that is never tied to a session id, so the turn rows cannot supply the link either.",
    "impact": "Trigger: a Desktop process holds several sessions with turns running and one lease is taken over. The journal then holds `session.lease_lost` beside interleaved turn rows from the others, and the reader cannot tell which conversation stopped being saved or which turn was refused. In `keryx shell` the file belongs to one shell, so the gap opens with this ACP wiring.",
    "suggested_fix": "Let `event` take journalable ids, for example `event(kind, detail, { sessionId })`, and persist only that id. Pass the session id at the three ACP sites. Give turnBegin an optional session id, supplied by the ACP turn, and write it on turn.begin. Session ids are ids, not content, so the journal's privacy rule still holds.",
    "evidence": "Read, not run. src/lib/call-diagnostics.ts event(): `persist(kind)`; even `detail` reaches only the ring. turnBegin persists `{ turnId: key }`, and src/commands/agent.ts builds the key from randomBytes(6). src/acp/session.ts has sessionId in scope at both onLost registrations and does not pass it. The session.start row carries the process journal id `acp-<uuid>`, not a conversation. The startAcpDiagnostics comment says turn ids keep the sessions apart: they separate turns but do not identify a session. The client does receive the session id in the refusal, but the journal does not.",
    "confidence": "high",
    "reviewer": "review-highload",
    "blocking_merge": false,
    "location_class": "in-diff",
    "dedupe_key": "acp-journal:no-session-id",
    "class_scope": {
      "sites": [
        "src/acp/session.ts (create: onLost)",
        "src/acp/session.ts (load: onLost)",
        "src/acp/server.ts (session.save_refused)",
        "src/commands/agent.ts (turnBegin)",
        "src/commands/agent.ts (session.detached.output_skipped)"
      ],
      "enumeration_method": "ctx rg --all for callDiagnostics.event( / turnBegin( / begin( over src without tests: 15 matches. Kept those that describe a session or turn and run in the ACP process; the lease.ts sites serve single-session shells."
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
    "severity": "major",
    "title": "Other active sessions push a stalled turn's fine steps out of the shared ring before its dump",
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "if (!JOURNALED_TURN_PHASES.has(phase)) return;",
    "problem": "Per-call phases are kept only in the process-wide ring (300 labels, the last 120 in a dump), and a stall is dumped at least 10 minutes after the turn's last phase. The ring is shared by all turns and evicts by age, not by turn.",
    "impact": "Trigger: one session's turn parks while another session in the same `keryx acp` process keeps working. A round with one plain tool call writes about 13 labels, so about 9 rounds elsewhere push the parked turn out of the 120 dumped labels and about 23 rounds push it out of the ring. The dump then shows the other session's steps. It still names the stalled turn's current phase, batch and call, but not the path that led there, which the docs say a dump contains.",
    "suggested_fix": "Keep a short per-turn history on DiagTurn (for example the last 30 phase labels with timestamps), include it for stalled turns in the dump, and free it at turnEnd. The shared ring can stay as it is.",
    "evidence": "Read, not run. src/lib/call-diagnostics.ts: ringSize 300, SNAPSHOT_RECENT 120, DEFAULT_STALL_MS 10 min. Labels per round, counted in src/commands/agent.ts: model.request, 'model request start', model.done, batch.start, call.exec, tool dispatch, tool returned, call.result, 'result shown', call.persist, 'output spilled', call.accepted, batch.end = 13. The tracePhase labels carry no turn id, so the ones that remain cannot be assigned to a session. The figure of 9 rounds in 10 minutes is a count from the code, not a measurement.",
    "confidence": "medium",
    "reviewer": "review-highload",
    "blocking_merge": false,
    "location_class": "in-diff",
    "dedupe_key": "call-diagnostics:shared-ring-eviction",
    "class_scope": {
      "sites": [
        "src/lib/call-diagnostics.ts (record / ring)",
        "src/lib/call-diagnostics.ts (snapshot: recent)",
        "src/lib/phase-trace.ts (tracePhase)"
      ],
      "enumeration_method": "Read every reader and writer of `ring` in src/lib/call-diagnostics.ts, and ctx rg --all for tracePhase( over src (12 call sites in 3 files), all feeding the one ring."
    },
    "reported_by": [
      "review-highload"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-highload-w1:F-004",
    "severity": "minor",
    "title": "Every `keryx acp` launch leaves a new journal file that nothing removes",
    "file": "src/commands/acp.ts",
    "line": null,
    "quote": "sessionId: options.sessionId ?? `acp-${randomUUID()}`,",
    "problem": "Each ACP process creates its own `diagnostics/acp-<uuid>.events.ndjson`, plus a `.1` copy and a dump file when those are needed. Rotation bounds one process's files, but no code removes the files of processes that have ended.",
    "impact": "The directory grows by one to three files per Desktop, assistant or editor launch, up to about 3 MB per process. Whoever looks for an incident must pick the right uuid among all of them, and has to clean up by hand. `keryx shell` already does this once per launch; the change adds the ACP launches.",
    "suggested_fix": "At start, delete `*.events.ndjson`, `.1` and dump files in `diagnostics/` older than a fixed age (for example 14 days) or beyond a fixed count, best effort. That covers shell and ACP together.",
    "evidence": "src/lib/diagnostics-journal.ts only renames to `.1`. ctx rg --all for events.ndjson and \"diagnostics\" over src and docs/docs shows no removal of these files. Launchers read: src/commands/assistant.ts, apps/desktop/src-tauri/src/bridge.rs and assistant_chat.rs.",
    "confidence": "high",
    "reviewer": "review-highload",
    "blocking_merge": false,
    "location_class": "in-diff",
    "dedupe_key": "diagnostics:no-retention",
    "reported_by": [
      "review-highload"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-highload-w1:F-005",
    "severity": "info",
    "title": "The 1 MB journal and dump caps now cover a whole multi-session process",
    "file": "src/commands/acp.ts",
    "line": null,
    "quote": "const stop = diagnostics.start({",
    "problem": "The caps chosen for one shell session are reused for a process that can hold 8 or more sessions for days. The journal keeps at most about 2 MB for all of them, and the dump file does not rotate: once it reaches 1 MB, later dumps are dropped for the rest of the process's life (turn.stall rows are still journaled).",
    "impact": "Evidence of an early lease loss or stall may already be rotated away when someone looks. No run shows how soon, so this is an observation.",
    "suggested_fix": "Measure the journal's growth in a busy Desktop process. If it is short, pass a larger maxFileBytes from startAcpDiagnostics, and rotate the dump file as the journal does.",
    "evidence": "startAcpDiagnostics passes no maxFileBytes, so DEFAULT_MAX_FILE_BYTES (1,000,000) applies. The dump sink in src/lib/call-diagnostics.ts throws at the cap; createDiagnosticsJournal renames to a single `.1`. src/acp/server.ts: MAX_HELD_SESSIONS = 8. Growth rate not measured.",
    "confidence": "medium",
    "reviewer": "review-highload",
    "blocking_merge": false,
    "location_class": "in-diff",
    "dedupe_key": "diagnostics:process-wide-caps",
    "reported_by": [
      "review-highload"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-logic-w1:F-001",
    "severity": "major",
    "file": "src/commands/agent.ts",
    "line": null,
    "quote": "callDiagnostics.turnPhase(turnKey, \"stop-hook\");",
    "title": "turn.end always says lastPhase=stop-hook and outcome=completed for a turn that returned",
    "problem": "runAgentTurn moves the trace to \"stop-hook\" after runAgentTurnCore returns and then ends it as \"completed\". Every internal return of the core (interrupted, provider error, budget, no-progress, blocked by a hook) funnels through these lines, so the journaled turn.end row is always lastPhase=\"stop-hook\", outcome=\"completed\". Only a throw keeps the real phase. The phase the turn actually ended in (\"batch.aborted\", \"model.done\", ...) is not in JOURNALED_TURN_PHASES either, so the journal never holds it.",
    "impact": "An operator interrupting a turn during a spawn batch, or a lease loss cancelling it, leaves a turn.end row identical to that of a normally finished turn. lastPhase, the field added to say where a turn ended, carries no information for any returned turn, which is the evidence this PR is meant to leave.",
    "suggested_fix": "Keep the phase the core ended in and journal that as lastPhase (for example do not let \"stop-hook\" overwrite it, or record it separately), and pass an outcome that separates interrupted, provider error and budget from completed. Add a runAgentTurn-level test that aborts a turn and reads turn.end.",
    "evidence": "src/commands/agent.ts runAgentTurn: turnPhase(turnKey, \"stop-hook\"), then turnOutcome = \"completed\", then turnEnd(turnKey, turnOutcome) in finally; src/lib/call-diagnostics.ts turnEnd writes lastPhase: turn.phase. The only journal test of lastPhase calls turnEnd directly on the registry, so it never passes through runAgentTurn.",
    "confidence": "high",
    "reviewer": "review-logic",
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/agent.ts (runAgentTurn, the only turnBegin/turnEnd caller)"
      ],
      "enumeration_method": "Searched callDiagnostics. and turnPhase( in src outside tests: one turnBegin/turnEnd pair, one stop-hook write; read every return of runAgentTurnCore."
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
    "severity": "major",
    "file": "src/commands/agent.ts",
    "line": null,
    "quote": "callDiagnostics.event(\"session.detached.output_skipped\", `batch=${batchId} call=${call.id}`);",
    "title": "session.detached.output_skipped is not journaled when the lease is lost during a parallel spawn batch",
    "problem": "In both shells the lease-lost listener cancels the running turn as well as detaching the slate ref. After a parallel spawn batch settles, the per-call loop checks isAborted() first, pushes the settled results in the batch.aborted block and returns. It never reaches call.persist, the only place that emits this event. A later turn is given no slateSession at all, so it cannot emit it either. In the shells the event is reachable only when the loss lands during a sequential call.",
    "impact": "For the incident shape in the PR body (five concurrent spawns, lease lost during the batch), tool-output files and Trail entries are skipped and the promised row is absent. A reader who trusts the docs would conclude that no output was skipped.",
    "suggested_fix": "Emit the once-per-turn event in the batch.aborted block too, when options.slateSession is set and liveSessionDir(options) is undefined. Test it with a ref detached and a signal aborted while the spawns run.",
    "evidence": "src/tui/tui-shell.ts sessionLease.onLost: foregroundOperation.cancel(\"session lease lost\"), detachSlateSession(slateSession), slateSession = undefined; the turn signal is foregroundOperation.signal. src/commands/shell.ts watchLeaseLoss callback: activeTurnAbort?.abort(...), same detach; that signal is in the turn's AbortSignal.any. src/commands/agent.ts: the abort block at the head of the per-call loop returns {} before call.persist. The new test passes an already detached ref and no signal, a state neither shell produces. Traced by reading, not run.",
    "confidence": "high",
    "reviewer": "review-logic",
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/agent.ts (batch.aborted block, silent)",
        "src/commands/agent.ts (call.persist, emits)"
      ],
      "enumeration_method": "Searched liveSessionDir( and output_skipped in agent.ts, and every non-test caller of detachSlateSession (tui-shell.ts, shell.ts, native-runtime.ts); traced the two shells' lease-lost listeners."
    },
    "reported_by": [
      "review-logic"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-logic-w1:F-003",
    "severity": "major",
    "file": "src/commands/agent.ts",
    "line": null,
    "quote": "const answer = await deps.requestReviewerContext(assistantText);",
    "title": "A reviewer subagent waiting for the operator's answer is reported as a turn.stall after 10 minutes",
    "problem": "A reviewer child turn that returns NEEDS_CONTEXT awaits the operator here. The trace is still in \"model.done\", a bookkeeping phase with the 10 minute limit. The new operator.wait phase wraps only the round-limit question and the UserPromptSubmit card.",
    "impact": "In a Desktop review run by keryx shell, where the watcher is on, an operator who takes more than 10 minutes to answer gets a false turn.stall and a dump, up to three times, for a healthy turn. The rule elsewhere is that an operator wait gets 30 minutes.",
    "suggested_fix": "Wrap the call: await whileOperatorAnswers(() => deps.requestReviewerContext!(assistantText)). Add a test like the round-limit one.",
    "evidence": "src/commands/shell.ts wires askReviewerContext from desktopReviewerQuestion into createSpawnSubagentTool; spawn-subagent-tool.ts turns it into the child's requestReviewerContext; desk-reviewer-question.ts awaits askDesktopOperator with only the turn signal. LONG_TURN_PHASES and HUMAN_TURN_PHASES in call-diagnostics.ts do not contain model.done. The parent call's own stall check already dumped at stage \"reviewer-question\" before this PR; the child turn.stall is new.",
    "confidence": "high",
    "reviewer": "review-logic",
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/agent.ts (requestReviewerContext, unwrapped)",
        "src/commands/agent.ts (task-registry hold wait, up to 30 min in model.done; unattended runs only, no watcher found there)",
        "src/commands/agent.ts (round-limit question, wrapped)",
        "src/commands/agent.ts (UserPromptSubmit approver, wrapped)"
      ],
      "enumeration_method": "Read every await in runAgentTurnCore outside model.request, batch.spawn.wait and call.exec, and kept those that can pass 10 minutes. Hook timeouts are capped at 60 s and a recovery wait at 5 min. Approvals and ask_user run inside call.exec while their call is registered."
    },
    "reported_by": [
      "review-logic"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-logic-w1:F-004",
    "severity": "major",
    "file": "src/commands/shell.ts",
    "line": null,
    "quote": "await runOperatorLine(line);",
    "title": "The readline Shell never shows the \"Not saved\" notice",
    "problem": "LOST_LEASE_INPUT_NOTICE and needsLostLeaseNotice are used only in src/tui/tui-shell.ts. The readline loop runs an operator line after the lease was lost with no notice. CHANGELOG and shell-startup.md describe the notice for the Shell, without limiting it to the full-screen one.",
    "impact": "In the readline Shell, an operator who types a message after the lease is lost gets an answer and no sign that this exchange is not kept. Only the one-time takeover line, printed at the moment of loss, says so. This is the case the notice was added for.",
    "suggested_fix": "Print the notice in the readline loop before the line is run or held, using needsLostLeaseNotice, and in the --chat loop. Otherwise limit the CHANGELOG and docs to the full-screen Shell.",
    "evidence": "keryx ctx rg for LOST_LEASE_INPUT_NOTICE|needsLostLeaseNotice, and a grep for \"Not saved\": the definition in lease.ts, the rule in tui-session-lease.ts, one call site in tui-shell.ts, tests. shell.ts changes in this PR add only noteSaveRefused. CHANGELOG: \"in the full-screen and the readline Shell alike. An operator message sent after the lease was lost gets a \\\"Not saved\\\" notice\".",
    "confidence": "high",
    "reviewer": "review-logic",
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/tui/tui-shell.ts (runLine, shows it)",
        "src/commands/shell.ts (readline agent loop, missing)",
        "src/commands/shell.ts (--chat loop, missing)"
      ],
      "enumeration_method": "Searched both symbols and the notice text across src, docs and CHANGELOG; matched against the two watchLeaseLoss users in shell.ts and the TUI lease holder."
    },
    "reported_by": [
      "review-logic"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-logic-w1:F-005",
    "severity": "minor",
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "const inFlight = new Set([...calls.keys()].map(baseCallId));",
    "title": "Another turn's call with the same provider id still hides a stall",
    "problem": "Ownership is decided by the provider call id with the ~n suffix removed, across all turns. This file's own begin() comment says provider ids are not unique across turns, and the OpenAI-compatible adapter builds ids such as call_idx:0 when the provider sends none. The PR body and the comment here say another turn's calls never hide a stall.",
    "impact": "With such ids, a turn parked in call.exec or batch.spawn.wait after its own call settled is treated as waiting while any other turn has a call under the same id. The window is narrow, because the turn must park between call.end and the next phase.",
    "suggested_fix": "Match on the registry key: record the key begin() returned against the turn. Otherwise soften the claim in the comment and the PR body.",
    "evidence": "src/harness/provider/compat/openai-compat-provider.ts: id: toolCallId ?? `call_${key...}` with key idx:<index>. The test \"a call registered under a collision key (id~n) still counts as the turn's own\" already has two different calls sharing c1.",
    "confidence": "medium",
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
    "id": "review-logic-w1:F-006",
    "severity": "minor",
    "file": "src/acp/session.ts",
    "line": null,
    "quote": "      lease: opened.lease,\n    };\n    state.lease.onLost(() => callDiagnostics.event(\"session.lease_lost\"));",
    "title": "Reloading a held session in the editor profile journals its lease loss more than once",
    "problem": "openLeasedSession returns the existing handle for a session this process already holds, and load() adds another onLost listener to it each time. The editor profile reaches registry.load for a held session; the shell profile returns earlier through loadHeldSession.",
    "impact": "After session/new followed by session/load of the same session, one loss writes two session.lease_lost rows, and one more per reload. The count no longer means lost leases.",
    "suggested_fix": "Subscribe only when the lease differs from the one already registered for this session id, or keep and call the unsubscribe function.",
    "evidence": "src/session/lease.ts leaseSession: an unreleased, unlost entry in heldByThisProcess is returned with minted: false; onLost adds to a Set of distinct closures. src/acp/server.ts handleSessionLoad: wasHeld is computed for exactly this editor-profile reload. Traced by reading, not run.",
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
    "id": "review-logic-w2:F-007",
    "severity": "minor",
    "file": "src/tui/tui-shell.ts",
    "line": null,
    "quote": "fromOperator: origin === \"operator\" && source === undefined,",
    "title": "An <hc> agent line typed into the composer gets the operator notice",
    "problem": "needsLostLeaseNotice documents that a line from another agent gets no notice. An <hc from=...> line typed by herdr-core arrives with origin \"operator\" and no source. It is recognised only a few lines later, by agentShaped (looksLikeHcMessage), after the notice was printed.",
    "impact": "After a lost lease, each agent-typed line prints the operator notice, against the documented rule. Nothing is lost; the rule and the call site disagree for the next editor.",
    "suggested_fix": "Compute agentShaped before the notice and pass fromOperator: origin === \"operator\" && source === undefined && !agentShaped.",
    "evidence": "src/tui/tui-shell.ts runLine: the notice block comes before const agentShaped = source === undefined && (origin === \"agent-message\" || looksLikeHcMessage(line)).",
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
    "id": "review-performance-w1:F-001",
    "severity": "minor",
    "file": "src/commands/acp.ts",
    "line": null,
    "quote": "sessionId: options.sessionId ?? `acp-${randomUUID()}`,\n    continuous: true,",
    "problem": "Every `keryx acp` process now creates a new journal file named with a random UUID, and nothing removes old ones. Rotation limits one process to 1 MB plus one `.1` copy; the number of files in `diagnostics/` has no limit.",
    "impact": "Keryx Desktop starts an ACP process per project window launch and one for the assistant chat, so the directory gains a file per launch, up to about 2 MB each for a long-lived process (plus a stall dump file of up to about 1 MB). The cost is slow disk growth and a directory that is harder to search for the incident journal. No slowdown of a user path was shown.",
    "suggested_fix": "When a continuous journal starts, delete `*.events.ndjson`, `*.events.ndjson.1` and stall dump files in `diagnostics/` older than a set age (for example 14 days), best-effort and once per process. Putting it in `createCallDiagnostics().start` covers `keryx shell` too. Skip recent files, which a live process may still be writing.",
    "evidence": "src/lib/diagnostics-journal.ts builds one file per sessionId and only renames it to `.1` at the cap. `keryx ctx rg` for prune|cleanup|retention|unlinkSync|rmSync over src/lib/config-dir.ts, call-diagnostics.ts, diagnostics-journal.ts and src/tui/diag-command.ts found only two unlinks of temporary files, and the search for \"diagnostics\" as a path segment in src found no other user of the directory. Launch sites: apps/desktop/src-tauri/src/bridge.rs `launch` (one window), assistant_chat.rs ASSISTANT_ACP_ARGS, src/commands/assistant.ts `assistantServiceHost`. `keryx shell` already had the same gap; this change extends it to ACP.",
    "confidence": "high",
    "reviewer": "review-performance",
    "dedupe_key": "diagnostics-journal-no-retention",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/acp.ts:startAcpDiagnostics",
        "src/commands/shell.ts:callDiagnostics.start (pre-existing)"
      ],
      "enumeration_method": "keryx ctx rg 'createDiagnosticsJournal|callDiagnostics\\.start|diagnostics\\.start\\(' src: 2 production callers of start"
    },
    "reported_by": [
      "review-performance"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-pr-contract-w1:F-001",
    "severity": "major",
    "file": "docs/docs/guides/shell-startup.md",
    "line": null,
    "quote": "mark the moment this Shell stopped saving the conversation; an operator\nmessage sent after that is answered with a \"Not saved\" notice (a shell\ncommand such as `/new` is not).",
    "problem": "The guide, the CHANGELOG and the PR body say, without limiting it to the full-screen shell, that an operator message sent after the lease was lost gets a \"Not saved\" notice. Only the TUI prints it. Neither readline loop in src/commands/shell.ts (agent REPL and --chat) does: the only change there is `leaseWatch.noteSaveRefused()`, which writes to the journal, not to the operator.",
    "impact": "Trigger: `keryx shell --no-tui` (or the readline fallback, or chat mode), another shell takes the session over, the operator types another message. Outcome: the turn runs, nothing of it is saved, and no notice is printed for that message. A reader who trusts the guide takes the missing notice to mean the message was kept. The one-time take-over line printed when the lease is lost is unchanged from base; it is the per-message notice that is missing.",
    "suggested_fix": "Print LOST_LEASE_INPUT_NOTICE before an operator turn in both readline loops when `leaseWatch.canPersist()` is false (move needsLostLeaseNotice next to the notice in src/session/lease.ts so all surfaces share it), or limit the sentence in the guide, CHANGELOG and PR body to the full-screen shell.",
    "evidence": "pr-context.md: \"An operator message sent after the lease was lost gets a \\\"Not saved\\\" notice (`LOST_LEASE_INPUT_NOTICE`)\", in a section headed `src/session/lease.ts`, `src/tui/*`, `src/commands/shell.ts`; and \"stops the shell from dropping input without telling the operator\". CHANGELOG says \"in the full-screen and the readline Shell alike\" one sentence before the notice claim. `keryx ctx rg \"LOST_LEASE_INPUT_NOTICE|needsLostLeaseNotice\"` finds the declaration in src/session/lease.ts, the rule in src/tui/tui-session-lease.ts, its test, and one use, in src/tui/tui-shell.ts; none in src/commands/shell.ts. Read there: `runOperatorLine` goes from the typed line to runAgentTurn with no lease check that prints, and the chat loop goes from the blank-line check to `history.push({ role: \"user\", ...})` likewise.",
    "confidence": "high",
    "reviewer": "review-pr-contract",
    "dedupe_key": "lost-lease-notice-missing-in-readline",
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "docs/docs/guides/shell-startup.md (Continuous Shell section, \"answered with a \\\"Not saved\\\" notice\")",
        "CHANGELOG.md (Unreleased, \"A Shell that stops saving says so\")",
        "src/commands/shell.ts runOperatorLine (readline agent REPL): no notice",
        "src/commands/shell.ts chat loop, before history.push of the user line: no notice",
        "src/tui/tui-shell.ts submit path: notice present"
      ],
      "enumeration_method": "keryx ctx rg \"LOST_LEASE_INPUT_NOTICE|needsLostLeaseNotice\" and \"watchLeaseLoss\\(|noteSaveRefused\" over src, docs, README.md, CHANGELOG.md, .metaproject/wiki; the three interactive surfaces are the three non-ACP watchLeaseLoss callers (two in shell.ts, one behind createTuiLeaseHolder). ACP answers each refused turn with an error."
    },
    "reported_by": [
      "review-pr-contract"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-pr-contract-w1:F-002",
    "severity": "minor",
    "file": "docs/docs/guides/shell-startup.md",
    "line": null,
    "quote": "not grow with every tool call. Snapshots list open turns with the phase each",
    "problem": "\"The journal does not grow with every tool call\" is not true, and the same guide section says so two paragraphs earlier (\"The journal records call start, stage and completion events\"). Every tool call still writes `call.begin` and `call.end` rows, and a watched call writes `call.stage` rows. What the change keeps out of the journal is the per-call turn phases.",
    "impact": "A reader sizing the 1 MB rotation, or looking for a call in the journal, is told tool calls add nothing to it. The same sentence is in the CHANGELOG and the PR body.",
    "suggested_fix": "Say \"so the turn trace adds no row per tool call; call start and completion are still journaled\" in the guide, CHANGELOG and PR body.",
    "evidence": "src/lib/call-diagnostics.ts at head: `persist(\"call.begin\", { id: key, name });` in begin() and `persist(\"call.end\", { id, outcome, ageMs: now() - call.startedAt });` in end(). src/commands/agent.ts executeCallRegistered calls callDiagnostics.begin/end around every non-spawn tool; spawn_subagent goes through runWithCallWatchdog, which does the same. PR body: \"so the journal does not grow with every tool call\".",
    "confidence": "high",
    "reviewer": "review-pr-contract",
    "dedupe_key": "journal-does-not-grow-overclaim",
    "location_class": "in-diff",
    "reported_by": [
      "review-pr-contract"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-pr-contract-w1:F-003",
    "severity": "minor",
    "file": null,
    "line": null,
    "quote": null,
    "problem": "The PR description ends with \"_Generated by [Claude Code](https://claude.ai/code)_\", and commits dd53e929, 197de4ac, 39167c0b and 997a0a07 carry \"Co-Authored-By: [model] <noreply@anthropic.com>\". The project rule .metaproject/rules/process/agent-conduct.mdc, rule 1, forbids both forms.",
    "impact": "The attribution lines enter the public history on merge; the rule file calls them noise in every log and review. No runtime effect.",
    "suggested_fix": "Remove the footer from the PR description. For the commits, a squash merge with a clean message avoids rewriting the branch; that is the owner's decision.",
    "evidence": "pr-context.md, last lines of \"Intent (round 1)\"; `git log f36105b7..023b5900`; agent-conduct.mdc: \"No `Co-Authored-By:` trailer that names an AI model, agent or tool, and no \\\"Generated by …\\\" / \\\"Generated with …\\\" line that names one, in commit messages, PR descriptions\".",
    "confidence": "high",
    "reviewer": "review-pr-contract",
    "dedupe_key": "ai-attribution-in-pr-and-commits",
    "location_class": "pr-process",
    "reported_by": [
      "review-pr-contract"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-pr-contract-w2:F-004",
    "severity": "minor",
    "file": "src/tui/tui-shell.ts",
    "line": null,
    "quote": "fromOperator: origin === \"operator\" && source === undefined,",
    "problem": "The rule the PR body points to documents that a line \"from another source (hub, Telegram) or another agent\" gets no notice, but this call site counts an agent line that herdr-core typed into the composer as the operator's. Such a line arrives with origin \"operator\" and no source; that is why `agentShaped`, computed a few lines below, also tests `looksLikeHcMessage(line)`.",
    "impact": "After a lost lease, an `<hc from=\"…\">` line prints the \"Not saved\" notice as if the operator had written it. The notice text is still true, so the cost is a rule comment and a call site that disagree for whoever edits them next.",
    "suggested_fix": "Compute `agentShaped` before the notice and pass `fromOperator: origin === \"operator\" && source === undefined && !agentShaped`, or drop \"another agent\" from the comment on needsLostLeaseNotice.",
    "evidence": "src/tui/tui-session-lease.ts, needsLostLeaseNotice comment: \"a line from another source (hub, Telegram) or another agent is answered where it came from\". src/tui/tui-shell.ts: \"Flow 481: another agent's line (herdr-core typed it), not the operator's\" above `const agentShaped = source === undefined && (origin === \"agent-message\" || looksLikeHcMessage(line));`. PR body: \"The rule is `needsLostLeaseNotice` in `src/tui/tui-session-lease.ts`\". By code reading; not run.",
    "confidence": "medium",
    "reviewer": "review-pr-contract",
    "dedupe_key": "lost-lease-notice-agent-typed-line",
    "location_class": "in-diff",
    "reported_by": [
      "review-pr-contract"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  },
  {
    "id": "review-testing-practices-w1:F-001",
    "severity": "minor",
    "repo": null,
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "      turn.phaseSince = now();",
    "problem": "No test pins that a new phase restarts the stall clock. Deleting `turn.phaseSince = now()` from `turnPhase` leaves both diagnostics suites green, because every stall test enters its phase at the same fake time the turn began. The test for the report cap does enter a second phase later, but it waits another 10 minutes, so it passes with or without the reset. The same gap covers `turn:<id>` in the freshness set: no test has a second suspect appear inside the 15 minute repeat window.",
    "impact": "The stall window is the core rule of this change. If a later edit drops the reset, every turn older than 10 minutes would be reported as stalled at its next bookkeeping phase, and the suite would stay green.",
    "suggested_fix": "Add a test: begin a turn, advance 9 minutes in `model.request`, move to `batch.end`, advance 2 minutes, tick, expect no dump; advance 8 more, tick, expect one. Add a second: turn A stalls and is dumped, turn B stalls 1 minute later, expect a second dump without waiting for the repeat window.",
    "evidence": "Mutants cd-phase-clock-not-reset and cd-turn-id-not-fresh: exit 0 with `bun test src/lib/call-diagnostics.test.ts src/lib/call-diagnostics-continuous.test.ts`. 26 of 32 mutants in this file were killed by the same command.",
    "confidence": "high",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-stall-clock",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/lib/call-diagnostics.ts (turnPhase: phaseSince reset)",
        "src/lib/call-diagnostics.ts (tick: `turn:` ids in the freshness set)"
      ],
      "enumeration_method": "mutated every state write and condition the diff adds to call-diagnostics.ts (32 mutants); these are the survivors that change when a stall is reported"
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
    "repo": null,
    "file": "src/tui/tui-shell.ts",
    "line": null,
    "quote": "      if (needsLostLeaseNotice({",
    "problem": "The \"Not saved\" notice is tested only as a boolean predicate. Nothing checks that the full-screen shell calls it or prints `LOST_LEASE_INPUT_NOTICE`, nor that the shell maps `origin`, `source` and the slash-command lookup to the predicate correctly. Disabling the call, treating every source as the operator, or treating commands as messages all leave the nearest suites green.",
    "impact": "This notice is the user-visible half of the change and an acceptance criterion. The next edit to `runLine` can remove it, or show it for `/new` or a Telegram line, without a failing test.",
    "suggested_fix": "Move the mapping and the print into a small helper in `tui-session-lease.ts`, for example `noticeForLostLease({ line, origin, source, skipSlashRouting, canPersist })` returning the text or undefined, and test it with a plain line, `/new`, a Telegram line and an agent message. Then pin the call in `runLine`, as the repository already does for `whilePersisting` in this file.",
    "evidence": "Mutants ts-notice-never, ts-notice-any-source, ts-notice-on-commands: exit 0 with `bun test src/tui/tui-shell.test.ts src/tui/tui-session-lease.test.ts src/tui/turn-loop.test.ts`. A search of src/tui and src/commands/shell*.test.ts finds no reference to LOST_LEASE_INPUT_NOTICE. A wider run over 68 suites that mention tui-shell was stopped at its time limit and gave no result. No mutant in tui-shell.ts was killed (0 of 5), so severity-audit may raise this finding.",
    "confidence": "medium",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-lost-lease-notice-wiring",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/tui/tui-shell.ts (runLine)"
      ],
      "enumeration_method": "grep for needsLostLeaseNotice and LOST_LEASE_INPUT_NOTICE over src: one production caller"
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
    "repo": null,
    "file": "src/tui/tui-shell.ts",
    "line": null,
    "quote": "        sessionLease.noteSaveRefused();",
    "problem": "No test drives a refused save through a shell. `watchLeaseLoss` is tested by calling `noteSaveRefused()` directly, but removing the call from any of the three save paths, or emptying the holder method that forwards it, leaves the suites green. In the readline agent REPL, disabling the reshaped guard itself, so that `save` goes on to `persistHistory` after the lease is lost, also survives.",
    "impact": "An acceptance criterion says both shells journal the first refused save. A later edit can lose that row in one shell, or the readline REPL guard that stops it overwriting another shell's transcript, with nothing red.",
    "suggested_fix": "In `shell-lease.test.ts`, where the chat shell already has a take-over scenario, assert that `callDiagnostics` counts one `session.save_refused` after two saves, and add the same scenario for `runAgentRepl` that also asserts the transcript on disk is unchanged. In `tui-session-lease.test.ts`, assert that the holder's `noteSaveRefused()` raises the counter.",
    "evidence": "Mutants sh-chat-refused-not-noted, sh-agent-repl-refused-not-noted, sh-agent-repl-save-guard-off, ts-refused-not-noted, tl-holder-refused-noop: exit 0. shell.ts was run against shell-lease, shell-lease.process, shell-chat-preservation, shell-chat-session-sync, shell-session-sync, shell-agent-repl, shell and shell-bus tests; the TUI files against tui-shell, tui-session-lease and turn-loop tests. The chat shell guard (sh-chat-save-guard-off) was killed, so the scenario to copy exists.",
    "confidence": "high",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-save-refused-wiring",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/shell.ts (runShell save)",
        "src/commands/shell.ts (runAgentRepl save)",
        "src/tui/tui-shell.ts (saveSession)",
        "src/tui/tui-session-lease.ts (createTuiLeaseHolder.noteSaveRefused)"
      ],
      "enumeration_method": "grep for noteSaveRefused over src: three save paths and the holder forwarder; each mutated"
    },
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
    "repo": null,
    "file": "src/commands/acp.ts",
    "line": null,
    "quote": "  const stopDiagnostics = startAcpDiagnostics(logError);",
    "problem": "Nothing checks that `keryx acp` starts the diagnostics watcher. The new test calls `startAcpDiagnostics` itself. Replacing the call in `acpCommand` with a no-op leaves `acp.test.ts` and the real-process suite green, and so does removing the stop in `finally`.",
    "impact": "An acceptance criterion says `keryx acp` runs the watcher. Without that one line Desktop turns reach no journal and `turn.stall` never fires, which is the state this change sets out to end, and no test would notice.",
    "suggested_fix": "In `acp.process.test.ts`, after `initialize`, wait until `conn.stderrText()` contains `continuous diagnostics -> `, read that file under the sandbox home and expect a `session.start` row. After a clean shutdown expect `session.stop`.",
    "evidence": "Mutants ac-watcher-never-started and ac-watcher-not-stopped: exit 0 with `bun test src/acp/session-lease.test.ts src/commands/acp.test.ts src/commands/acp.process.test.ts`. The mutant that prints the path on stdout was killed, so the protocol stream is pinned.",
    "confidence": "high",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-acp-watcher-start",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/acp.ts (acpCommand: start)",
        "src/commands/acp.ts (acpCommand: finally)"
      ],
      "enumeration_method": "grep for startAcpDiagnostics over src: one production caller"
    },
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
    "repo": null,
    "file": "src/commands/agent.ts",
    "line": null,
    "quote": "callIds: spawnConcurrencyCandidates.map((c) => c.id)",
    "problem": "The stall rules are tested with hand-made phases, but the labels and ids that `runAgentTurn` really sends are only partly pinned. Dropping `callIds` from the spawn wait, dropping the `call.exec` phase, or dropping `model.request` before either final round leaves every agent suite green.",
    "impact": "Each of these labels keeps a healthy long wait from being called a stall. Without `callIds`, a spawn batch running longer than 10 minutes is reported although its children are in flight; without `call.exec` or `model.request`, a long tool call or a long final answer is judged as bookkeeping. A later edit can bring back those false reports unseen.",
    "suggested_fix": "In the five-spawn test, read `callDiagnostics.openTurns()` from inside the spawn tool and expect phase `batch.spawn.wait` with `waitingOn` equal to the five ids. Do the same inside a plain tool for `call.exec`, and inside the provider stream of the wrap-up and submit-result rounds for `model.request`.",
    "evidence": "Mutants ag-spawn-wait-no-callids, ag-call-exec-dropped, ag-model-request-submit-final-dropped, ag-model-request-wrap-up-dropped: exit 0, first with agent, agent-lifecycle-hooks, agent.slate-trail, agent-tool-call-budget and agent-untrusted-batch tests, then with all src/commands/agent*.test.ts except the external and process ones.",
    "confidence": "high",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-turn-phase-wiring",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/commands/agent.ts (batch.spawn.wait callIds)",
        "src/commands/agent.ts (call.exec)",
        "src/commands/agent.ts (model.request before finishWithSubmitResult)",
        "src/commands/agent.ts (model.request before finishWithBudgetSummary)"
      ],
      "enumeration_method": "one mutant per turnPhase call in agent.ts (grep \"turnPhase(\"); listed are the survivors whose label or ids decide the stall verdict"
    },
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
    "repo": null,
    "file": "src/lib/call-diagnostics.ts",
    "line": null,
    "quote": "new Set([\"batch.spawn.wait\", \"batch.spawn.settled\", \"batch.end\"])",
    "problem": "Two parts of the journal contract are not pinned. Removing `batch.spawn.settled` from the journaled phases stays green, because the journal test never sends that phase and the five-spawn test reads the in-memory ring. The `turn.end` outcome sent by `runAgentTurn` is not checked either: making it always `error` or always `completed` survives.",
    "impact": "The settled row separates \"children still running\" from \"results lost afterwards\", which is the question the incident left open. Its loss, or a wrong outcome on every turn, would show only when someone reads a journal after the next incident.",
    "suggested_fix": "Send `batch.spawn.settled` in the continuous journal test and expect its row. Add an agent test that starts a continuous journal in a temporary directory, runs one normal turn and one whose core throws, and expects `outcome` to be `completed` and then `error`.",
    "evidence": "Mutants cd-journal-settled-dropped (`bun test src/lib/call-diagnostics.test.ts src/lib/call-diagnostics-continuous.test.ts`), ag-outcome-always-error and ag-outcome-always-completed (all src/commands/agent*.test.ts except external and process): exit 0.",
    "confidence": "high",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-journal-contract",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/lib/call-diagnostics.ts (JOURNALED_TURN_PHASES)",
        "src/commands/agent.ts (turnOutcome)"
      ],
      "enumeration_method": "one mutant per journal row the diff adds (turn.begin, turn.phase, turn.end, turn.stall) and per value it carries"
    },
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
    "repo": null,
    "file": "src/acp/session.ts",
    "line": null,
    "quote": "      lease: opened.lease,\n    };\n    state.lease.onLost(() => callDiagnostics.event(\"session.lease_lost\"));",
    "problem": "The Desktop lease-loss event is tested only for a session made with `session/new`. The second registration, for a session opened from disk, can be deleted with the suites green.",
    "impact": "A reopened session is an ordinary Desktop path. If its registration is lost, a take-over there leaves no `session.lease_lost` row.",
    "suggested_fix": "Run the existing take-over test a second time with `session/load` and assert the same two counters, or register the listener in one shared helper used by both paths.",
    "evidence": "Mutant se-load-loss-not-journaled: exit 0 with src/acp/session-lease.test.ts, src/commands/acp.test.ts and src/commands/acp.process.test.ts, and again with src/acp/session.test.ts, session-lease, server-archive and shell-session-switch tests. Its sibling se-new-loss-not-journaled was killed.",
    "confidence": "high",
    "reviewer": "review-testing-practices",
    "dedupe_key": "unpinned-acp-load-lease-loss",
    "blocking_merge": false,
    "location_class": "in-diff",
    "class_scope": {
      "sites": [
        "src/acp/session.ts (new session: pinned)",
        "src/acp/session.ts (opened session: unpinned)"
      ],
      "enumeration_method": "grep for session.lease_lost in src/acp: two registrations"
    },
    "reported_by": [
      "review-testing-practices"
    ],
    "merged_from": [],
    "source": "internal",
    "consolidated_by": "keryx review consolidate"
  }
]
```

## Token spend

token spend: unknown (17 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
