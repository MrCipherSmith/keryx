# P5 plan: phone-first operator (AV-5.1 – AV-5.5)

Status: plan, no code; owner decisions Q1–Q9 recorded in §4 (Q7 changed to option b). Written 2026-12-22 against `feat/assistant-v2-rest` at `7c1299e26`. Requirements live on branch `docs/assistant-v2`
(`docs/requirements/assistant-v2/`): `prd.md` §P5, `specification.md` §P5, `open-questions.md` Q5,
`competitor-comparison.md` ("keep P5 before P6, move AV-6.2 into P5", the owner decides). They are not on this branch yet, so they are named, not linked.

Paths below are in `src/` unless they say otherwise. "#1702" means the flow 562 work (PR #1702, fixes #1716/#1717).

## 1. What exists, what is missing

| AC | Exists (cited) | Missing | Build on |
|---|---|---|---|
| **5.1** diff summary on a file-change card | The card shows the request's arguments in full, as text: `renderEscalation` ([assistant/escalation.ts:726](../../../src/assistant/escalation.ts)) and `fullRequestText`. `apply_patch` requests carry the patch text; `parsePatchTargets` / `extractPatchText` ([lib/patch-risk.ts:113,165](../../../src/lib/patch-risk.ts)) read **file and action only**. `editTargets` ([assistant/edit-paths.ts:15](../../../src/assistant/edit-paths.ts)) names the files of any edit call. A row's args are capped at `REQUEST_ARGS_MAX` = 16 000 and flagged `truncated` ([assistant/types.ts](../../../src/assistant/types.ts)). | No line counts, no first hunk, no summary. A long patch is cut at `DETAIL_MAX` = 1 500 and then **loses its Allow button** ("answer in Keryx Desktop"), so exactly the big diffs the owner wants to judge are not approvable from the phone. No link to the full diff: Desktop has no URL scheme (the only opener is `plugin-opener` for web URLs, `apps/desktop/src/platform/commands.ts:188`). Edit tools other than `apply_patch` (`path` / `file_path` / `paths` arguments) carry no diff text at all, so for them only the file list is possible. | A pure `summariseDiff()` over the patch text (reuse the `parsePatchTargets` section walk), rendered in `renderEscalation` ahead of the full-text block. Same redaction and hidden-character marking the card already applies (`oneLine`, `markHidden`, `redactSensitiveText`). |
| **5.2** one "done" message when a session the assistant started finishes | The end of a driven turn is already reported: Desktop sends `_keryx/assistant/project_reply` with `status` (`answered`, `failed`, `cancelled`, `closed`) and the session's final text (≤ 4 000 chars) ([acp/assistant-project-replies.ts:81](../../../src/acp/assistant-project-replies.ts), handler `handleProjectReply` [acp/server.ts:1190](../../../src/acp/server.ts)). That **starts a model turn** of the assistant, whose words are mirrored to the machine topic and to the session's topic. | There is no "done" message: what reaches Telegram is whatever the model writes about it, one or more messages, only if the chat is free (held replies are capped at 16, `PROJECT_REPLY_QUEUE_MAX`), and costs a model turn. It has no fixed summary, no failed / stopped wording, no buttons. Only `project_session_send` sends are watched; a session started another way (`project_flow_start`, `agents external run`) reports nothing. | A deterministic card built from the `ProjectReply` the server already holds, posted once through the mailbox (`queueMirror` / `flushMirror`, [assistant/chat-mailbox.ts:160,248](../../../src/assistant/chat-mailbox.ts)). Text safety from #1702: `sanitiseNotifyText` / `defangLinks` ([trigger/run-report.ts:204,186](../../../src/trigger/run-report.ts)) — a session's final message is untrusted text that leaves the machine, exactly the case that file was written for. |
| **5.3** daily digest at the owner's time | #1702 and flow 389 built **a per-project GitHub digest** (PRs, issues, reviews, CI, board): `runDigestDispatch` ([scheduler/digest-run.ts:119](../../../src/scheduler/digest-run.ts)), fired by serve's ticker ([commands/serve-digest.ts:59](../../../src/commands/serve-digest.ts), [scheduler/digest-ticker.ts](../../../src/scheduler/digest-ticker.ts)), queued in a per-schedule `delivery.json` and sent by serve's `RemoteHub` to the project's remote-session topic or the service topic "Digest" ([scheduler/digest-delivery.ts:95,242](../../../src/scheduler/digest-delivery.ts)). #1702 also records, per run, a run report and one notification (`RunReportRecord`, `RunNotificationRecord` in [trigger/record.ts:205-233](../../../src/trigger/record.ts); state in `trigger/schedule-state.ts`). Q5 is decided: 09:00 local, general assistant topic, configurable. | The AV-5.3 digest is a different document: what ran, what waits on the owner, what failed, spend — across projects and across the assistant's own work. Nothing builds it. Nothing sends it to the **assistant's** topic: the #1702 path goes through the remote hub's bot, and the assistant and the hub are deliberately on different bots and topics (`a5e06785a`). No assistant-side clock: `runAssistant` ticks every second ([assistant/process.ts:315](../../../src/assistant/process.ts)) but only has the "gone topics" interval. Spend: `governance/spend.ts` reads flow review and trigger spend only; the assistant chat's own turns are not recorded (tokens are tallied in memory for `usage_update` in `acp/server.ts`, never persisted). AV-6.2 does not exist. | Daemon timer + a pure digest builder over journals that already exist: the request registry journal (`assistant/request-registry.ts`: open = waits on the owner, `expired` / `withdrawn` = failed), `readTriggerRuns` + run reports (scheduled runs that ran, failed, were blocked — #1702's data, read, not copied), the shell audit journal (`assistant/shell-audit.ts`), the driven-session list. Sanitising from `run-report.ts` again. |
| **5.4** Approve / Reject / Ask / Continue, settled through the registry | Buttons today: `✅ Allow`, `❌ Deny` (`❌ Cancel question` on a question), `✏️ Other answer`, option buttons, `📋 Copy` ([escalation.ts:668-670,812-829](../../../src/assistant/escalation.ts)); `CallbackVerb` = `allow | deny | other | opt`, 64-byte callback data ([escalation.ts:90-105](../../../src/assistant/escalation.ts)). Registry (P2) is on by default: the **session's** process settles the record (`where: telegram`) when it reads the press; the assistant process only reads the journal and answers a late press with `lateAnswerNotice` ([assistant/registry-closure.ts:122](../../../src/assistant/registry-closure.ts), `callbacks.ts:474`). The record source kind `telegram-escalation` is defined and parsed but **nothing opens one** (`request-registry.ts:21,152`; the only `registry.open` calls are in `acp/request-registry.ts`). | The words Approve / Reject are not used (Allow / Deny, and Desktop's closing text is built on them: `outcomeOf` [escalation.ts:840](../../../src/assistant/escalation.ts), `registry-closure.ts:76-86`). **Ask** and **Continue** do not exist: no verb, no handler. A "done" card is not a registry request, so a Continue on it would settle nothing and have no late-press protection. | New verbs on the existing `ast:<verb>:<id>` scheme. Done card as a registry record opened by the daemon (source `telegram-escalation`, question with options Continue / Dismiss) so AV-2.2–2.4 apply unchanged (open, expiry, "already settled in …"). `queueIncoming` ([chat-mailbox.ts:343](../../../src/assistant/chat-mailbox.ts)) already puts an owner message into the chat; Continue and Ask are that with a fixed text. |
| **5.5** voice notes keep working with the loop in the service | Transcription runs in the daemon's Telegram handler: `transcribe()` → `transcribeAudio(... deps.voice ...)` with the `KeshaRunner` seam ([assistant/callbacks.ts:813-844](../../../src/assistant/callbacks.ts), [assistant/voice.ts:37,125](../../../src/assistant/voice.ts)). The transcript is echoed to the topic (folded, as a reply to the voice note) **before** the chat turn is queued, and the spoken recap goes out through `queueVoice` / `flushVoice`. In service mode `chatTakesMessages` is true without a Desktop (`callbacks.ts:740`, `chatService`). Unit coverage: `voice.test.ts`, `chat-mailbox.test.ts`, `telegram-live-fake.test.ts`, `remote/bot-api-voice.test.ts`. | The **P1 scenario** AV-5.5 requires does not exist: `test/scenarios/assistant/` has no voice scenario, and `startDaemon` ([harness.ts:103](../../../test/scenarios/assistant/harness.ts)) neither accepts a `voice` seam (`RunAssistantOptions.voice` exists, [process.ts:190](../../../src/assistant/process.ts)) nor sets `chatHost`, so the scenarios cannot run the daemon in service mode. "Works in the service" is therefore claimed by reading the code, not by a test. | Harness option `voice` (pass-through) and, if cheap, a service-mode world; a scenario with an injected `KeshaRunner` asserting transcript-before-reply order in `FakeBotApi`. |

## 2. Findings that shape the slices

1. **P5 mostly reuses #1702's safety, not its delivery.** The run-report text rules (strip control and bidi characters, scrub, defang links, cap by code points, dedupe by block key, rate-limit) are the right boundary for anything model- or session-written that goes to Telegram. Its delivery queue is not reusable: it is per-project, drained by `keryx serve`, and sent through the hub's bot. P5 messages go through the assistant's own bot and mailbox.
2. **"One done message" conflicts with today's behaviour.** The model follow-up turn already tells the owner something on Telegram when a driven session ends. Adding a deterministic card without deciding what happens to that turn produces two messages. This is owner question Q1.
3. **A "done" card can only honour "every button settles through the registry" if it is a registry request.** That needs the daemon to open records, which no code does today (the kind exists, unused). Owner question Q2.
4. **Two lanes touch the same files.** The parallel lane (`project_session_ask`, `project_session_stop` and their cards) edits `acp/assistant-tools.ts` and, for the cards, almost certainly `escalation.ts` and `callbacks.ts`. Slices B and A below change those files too; B depends on the lane for **Ask**.
5. **Spend has no source for the assistant itself.** The digest can show scheduled-run and flow spend today; the assistant chat's and driven sessions' spend needs the AV-6.2 ledger. Owner question Q7.

## 3. Slices

Each slice is one small PR into `main` behind its own switch (assistant `switches.ts` pattern, off until its scenario passes), with a scenario in `test/scenarios/assistant/` and the review lenses for security (untrusted text leaving the machine) and the Telegram message budget (4 096 chars after entity parsing).

### Slice A — "Done" card and Continue (AV-5.2, AV-5.4 Continue)

- **Files:** new `assistant/done-card.ts` (pure: `ProjectReply` + project + session → text, options, one-line summary); `acp/server.ts` `handleProjectReply` (hand the reply to the mailbox; one new call, no logic); `assistant/chat-mailbox.ts` (a `done` entry kind or reuse of the mirror queue, flushed by `flushMirror`); `assistant/callbacks.ts` (verb `continue` → `queueIncoming` with a fixed text naming the project, session and "continue"); `assistant/escalation.ts` (`CallbackVerb`, pattern, `kindVerbs`) only if Q2 = registry; `assistant/registry-closure.ts` words; a switch.
- **Acceptance:** (1) a driven session's turn ending as `answered`, `failed`, `cancelled` or `closed` posts **exactly one** Telegram message to the session's topic (and none other from that event — see Q1) within one poll; (2) it carries project, session, outcome word, a summary of at most 500 code points that passes `sanitiseNotifyText` (no link survives, secrets scrubbed, control characters gone); (3) a Continue press queues one chat message and the card closes as "Continued in Telegram"; a second press or a press after Dismiss / expiry is refused with the state and place (AV-2.4); (4) a restart between the end and the post neither loses nor repeats the card (mailbox is durable); (5) a scenario with a fake project session ending covers `answered` and `failed`.
- **Depends on:** Q1, Q2, Q8, Q9. Independent of the parallel lane for the card itself; its callbacks.ts edit should merge after the lane's.

### Slice B — Approval card: diff summary, Approve / Reject / Ask (AV-5.1, AV-5.4)

- **Files:** new `assistant/diff-summary.ts` (pure, no I/O: files with action, `+n −m`, the first hunk cut to a fixed number of lines, a note when the patch was cut or only paths are known); `assistant/escalation.ts` (`renderEscalation`: summary block before the full text; the Allow-lost-when-long rule revisited so a summary-bearing card can keep its buttons when the owner chose that, see Q5); button labels and `outcomeOf` words (Q3); verb `ask`; `assistant/callbacks.ts` (`ask` → `queueIncoming` carrying the request's headline and id, so the chat can use `project_session_ask`); tests in `escalation.test.ts`.
- **Acceptance:** (1) an `apply_patch` card for a three-file patch shows the three paths, per-file and total `+/−`, and the first hunk; a one-file `path`-only edit shows the path and says no diff is available; (2) a 40 000-character patch still shows the summary and the card says the full text is in Desktop, with the pointer chosen in Q5; (3) hidden characters, secrets and a prompt-injection string in a hunk are marked or redacted as on the existing card, and a scenario proves the injected text does not change which buttons appear; (4) Approve / Reject (names per Q3) settle through the registry and a late press reads "Already allowed in Keryx Desktop …"; (5) Ask posts one chat message and does not settle the request.
- **Depends on:** the parallel lane merged (for `project_session_ask`, and to avoid editing `escalation.ts` / `callbacks.ts` in parallel); Q3, Q4, Q5.

### Slice C — Daily digest (AV-5.3, with the spend line per Q7)

- **Files:** new `assistant/digest.ts` (pure builder: inputs are plain records from the registry journal, `readTriggerRuns`, the shell audit journal and the driven-session list; output is text ≤ 3 800 chars like `DELIVERY_TEXT_MAX`) and `assistant/digest-clock.ts` (next-due computation from a local `HH:MM`, last-sent date in the assistant dir so a restart neither skips nor repeats); `assistant/process.ts` (one timer step beside `closeGoneTopics`); `assistant/config.ts` + `config-write.ts` (`digest.time`, default `09:00`, `digest.enabled`); `commands/assistant.ts` (`keryx assistant digest [--now]` to print or send one on demand, for the live checklist); reuse of `trigger/run-report.ts` sanitising for every project-written string (run summaries, block reasons).
- **Acceptance:** (1) with a fake clock, one digest goes to the assistant's general topic at the configured time, once per day, also after a restart at 09:05; none if nothing happened and the owner chose "quiet days" (Q6); (2) it lists what ran (scheduled runs and driven sessions in the last 24 h), what waits on the owner (open registry records, oldest first), what failed (failed or blocked runs, expired requests) and spend; (3) it does not repeat what the per-project #1702 digest already sent (it reads those runs, it does not rebuild the GitHub digest); (4) a project with an unreadable journal is named in the digest, not skipped silently; (5) the text passes the same link-defang and secret rules as a run notification.
- **Depends on:** Q6; **slice E for the spend line** (the digest builder takes spend as an optional input, so C can merge first and show "spend: not tracked yet" until E lands). Independent of A and B; can run in parallel (different files; `process.ts` is touched by the P3 lane only for the chat host, merge order is the only risk).

### Slice D — Voice scenario (AV-5.5)

- **Files:** `test/scenarios/assistant/harness.ts` (`voice` and, if cheap, a `service` option on `startDaemon` / `startWorld`); new `test/scenarios/assistant/voice.scenario.test.ts` (+ recording if the chat model answers); no product code unless the scenario finds a defect.
- **Acceptance:** with an injected `KeshaRunner`, a voice note in the assistant's topic produces (in `FakeBotApi` order) the transcript echo, then the reply; the spoken recap is requested with the reply text; a failing runner produces the "could not be transcribed" notice and queues nothing. Run once in service mode if the harness can host the chat (otherwise the gap is recorded in the scenario README, not hidden).
- **Depends on:** nothing. Smallest slice; do it first, it also gives A and C a harness option pattern.

### Slice E — Spend ledger (AV-6.2, moved from P6 by Q7 = b)

- **Design:** ADR-0006 S1 (PR #1723); this plan does not restate it. Per model call one JSON line in `<data>/spend/<day>.jsonl` (unknown price = `null`, never 0); driven sessions are joined at read time from `driven.jsonl`; `keryx assistant spend` shows per session, project and day. Limits (AV-6.3) stay in P6.
- **Files (to be confirmed against the ADR):** a ledger writer called where the assistant chat's turns report usage (`acp/server.ts` token tally, `acp/assistant-chat-bridge.ts`), a reader `assistant/spend.ts`, `commands/assistant.ts` (`spend` verb), plus the digest's reader call in `assistant/digest.ts`.
- **Acceptance:** per ADR-0006 S1; for P5 additionally: the digest's spend line equals `keryx assistant spend --since 24h` for the same window, and a null price renders as "price unknown", not 0.
- **Depends on:** ADR-0006 S1 merged (PR #1723). Independent of A, B, D.

### Order

D first (alone, tiny) → A, C and E in parallel (E needs only ADR-0006 S1; C shows spend once E lands) → B after the parallel lane merges. A before B because Continue and Ask share the new `callbacks.ts` verb plumbing.

## 4. Questions for the owner — decided 2026-12-22: all recommendations accepted

The owner took the recommended option (marked **Recommended**) for Q1–Q6, Q8 and Q9, including the sub-questions of Q5 and Q6. **Q7 is option b** (confirmed 2026-12-22), not the recommendation: AV-6.2 moves into P5 as slice E. Q2 stays conditional on the record-ownership check named in §5.

Each has a recommendation; none changes a decided item (Q1–Q5 of `open-questions.md`).

**Q1. What happens to the model's follow-up message when a driven session ends?** (blocks A)
- a. Keep it and add the deterministic card: two Telegram messages per finished task. Breaks "one".
- b. **The card is the only Telegram message for that event; the follow-up turn still runs for the Desktop chat, its Telegram mirror is suppressed. (Recommended.)** Costs a flag on the turn's mirror entry.
- c. No follow-up turn at all unless Continue is pressed. Cheapest, but the Desktop chat stops learning what came back.

**Q2. Is the "done" card a registry request?** (blocks A, B)
- a. **Yes: the daemon opens a record (source `telegram-escalation`, options Continue / Dismiss) and every surface renders it. (Recommended.)** AV-2.2–2.4 apply for free; Desktop will show it as a pending question too, and it expires like any other.
- b. No: plain buttons on a message; Continue is not protected against a second press. Contradicts "every button settles through the registry".

**Q3. Button words.** (blocks B)
- a. **Approve / Reject on permission cards in Telegram, "Cancel question" unchanged; Desktop wording unchanged. (Recommended.)**
- b. Keep Allow / Deny and amend AV-5.4. Fewest edits (`outcomeOf`, closing words, tests).
- c. Rename in Desktop as well, for one vocabulary. Largest change.

**Q4. What does Ask do?** (blocks B)
- a. **Posts a fixed message into the assistant chat ("what does this request do?", with the request's headline) and leaves the request open; the chat answers by `project_session_ask` from the parallel lane. (Recommended.)**
- b. Asks the owner for free text and sends it to the session. Needs a second conversation state in Telegram.

**Q5. A card whose diff is too long, and the "link to the full diff".** (blocks B)
- Telegram link buttons take web links; Desktop registers no app URL scheme, so a "Desktop link" would be a new feature (scheme registration in Tauri plus a route), not a P5 renderer change. I did not verify which URL schemes Telegram accepts on inline buttons; check before choosing b or c.
- a. **A text pointer: "full diff: Keryx Desktop → project → session → Changes", and the card keeps Approve when the summary plus the cut text is shown. (Recommended.)**
- b. A Hub web link when the session is synced to the Hub; text pointer otherwise.
- c. Register a Desktop URL scheme. Real link, separate PR, needs the owner's call on scope.
- Sub-question: may a card whose full text did **not** fit still offer Approve? Today it does not (the rule exists so the owner cannot approve what they could not read). Recommendation: only if the summary lists every file touched and the card says what was cut; otherwise keep today's rule.

**Q6. Digest scheduling and noise.** (blocks C)
- a. **A timer in the assistant daemon, time in the assistant config (default 09:00 local, per Q5). (Recommended.)** Works whenever the daemon runs; no dependency on `keryx serve`.
- b. A `keryx schedule` agent-task as the spec wording says. Reuses the ticker, but it runs in serve and delivers through the hub's bot and the "Digest" topic, not the assistant's topic, so it cannot meet Q5's "general assistant topic" without bridging two bots.
- Also decide: on a day with nothing to report, send "quiet day" or nothing? Recommendation: nothing, but `keryx assistant digest --now` still prints it.
- Also decide: what to do about the per-project #1702 digests that already post to the hub's "Digest" topic at their own time. Recommendation: leave them; the assistant digest links their outcome in one line ("project X digest sent 08:30") instead of repeating it.

**Q7. Spend in the digest (AV-6.2 into P5?) — DECIDED: option b.** (blocks C's spend line)
- a. (Was the recommendation; not chosen.) Digest shows spend that exists today (flow review and scheduled-run spend from `governance/spend.ts`) and says "assistant chat spend: tracked from P6". (Recommended.)** Ships C without new storage.
- b. **CHOSEN.** Move AV-6.2 into P5 as slice E: persist per-turn token and cost for the assistant and driven sessions, per session, project and day. As the competitor comparison suggests. Adds a ledger and `keryx assistant spend`; P5 grows by about a third. Design: ADR-0006 S1 (PR #1723): one JSON line per model call in `<data>/spend/<day>.jsonl`, unknown price recorded as `null`, driven sessions joined at read time from `driven.jsonl`. The digest's spend line reads that ledger.
- c. Leave spend out of the digest until P6 and amend AV-5.3.

**Q8. Which finished work gets a done card?** (blocks A)
- a. **Sessions started or driven by `project_session_send`. (Recommended.)** It is the one path that already reports back.
- b. Also `project_flow_start` and external agent runs. Needs a completion signal for each; larger.

**Q9. Where the card's summary comes from.** (blocks A)
- a. **The first 500 code points of the session's final message, sanitised. (Recommended.)** No new instruction to sessions.
- b. Ask the session to end with the run-report JSON of #1702 (`RUN_REPORT_PROMPT`). Cleaner summaries and a `blocked` flag, but it changes every driven session's prompt.

## 5. Not covered here

- No code, no flow packages (flows are created when each slice starts).
- Not verified: Telegram's accepted URL schemes for inline buttons; whether a non-owner process may settle a registry record the daemon opened (the record `owner` field is the opening process, `request-registry.ts:56`) — Slice A's first task is to check it, and Q2 = a depends on the answer.
- Service mode (P3) behaviour of A, B and C is assumed from `chatService` and the supervised-child design; the P3 soak is where it is proved.
