# ADR-0006: Owner preferences, the spend ledger, limits and errands

- **Status:** Accepted (2026-12-22). Slices S1 to S4 are implemented; see "As built" for S2, S3 and S4. The owner accepted every recommendation in Q6.1–Q6.8 on
  2026-12-22; a decision marked **(owner, Q6.n)** follows the answer recorded under that question. Slice S1 (the spend
  ledger, AV-6.2) moved to P5 (Q6.1).
- **Scope:** P6 of the assistant v2 program: AV-6.1 (owner preferences), AV-6.2 (spend tracking), AV-6.3 (limits),
  AV-6.4 (errands).
- **Relates to:** `docs/requirements/assistant-v2/prd.md` (P6), `specification.md` §3 P6, `open-questions.md` Q5 (no
  default spend limit; spend is only tracked), ADR-0001 (request registry), ADR-0002 (assistant service),
  ADR-0004 (capability inventory), ADR-0005 (project address book).

## Context: what exists

| Need | What exists today | Where | Gap for P6 |
|---|---|---|---|
| A store for owner decisions | Markdown memory entries with type, status, tags, provenance (`source`, `link`, `author`, `confirmedBy`) and a user scope at `~/.keryx/memory` | `src/memory/types.ts` (`MemoryEntry`, `MEMORY_TYPES`), `src/memory/store.ts` (`memoryRootFor`), `src/memory/write.ts` (`writeCanonicalEntry`, guarded by `security/guard`), `src/commands/memory.ts` (`new`, `transition`, `supersede`, `search`) | No tag or view for "the assistant's owner preferences"; nothing injects memory into the assistant chat (`src/memory/inject.ts` serves flow/task prompts only); `transition → deprecated` is the existing soft removal |
| Enforced owner rules | `rights.json`, read-only to the assistant, written by the operator-side writer | `src/assistant/rights.ts`, `src/assistant/rights-write.ts`, `rights-policy.ts` | Memory must not become a second place that widens rights |
| Per-call usage | `io.onUsage` sums tokens per turn and session and sends `usage_update`; nothing is written to disk | `src/acp/server.ts:4524` (`onUsage`), `:509` (`TokenTally`) | No durable per-session/project/day record |
| Pricing | `estimateTurnCostUsd` / `estimateTaskCostUsd` from the model capability profile; `undefined` when a price is unknown, never 0 | `src/harness/routing/turn-cost.ts:51` | Reusable as is |
| Shell turn cost | `recordTurnTaskCostBestEffort` appends to a rolling per-(provider, model, category) window | `src/tui/tui-shell.ts:1593`, `src/harness/routing/task-cost.ts` | Keyed by model, trimmed to 200 samples: no session, project or day |
| Live usage display | Per-turn/per-session totals in memory | `src/tui/usage-tracker.ts` | Not persisted |
| Project-level spend + ceilings | Trigger ledger `.metaproject/data/trigger/runs.jsonl` (append-only, O_APPEND lines), reservations under a project-wide spend lock, `evaluateSpendCap` (`>=` is over; unknown is `not-recorded`, never `under`) | `src/trigger/record.ts`, `src/trigger/run.ts:300` (`reserveTriggerSpend`), `src/review/caps.ts:294` | Unattended runs only; one project; no daily window |
| Spend report | `keryx governance report`: per-flow review spend and trigger spend | `src/governance/spend.ts`, `src/governance/report.ts` | Flow- and project-scoped, no session or day |
| Child/external cost | Child channel records `costUsd`; the Claude CLI codec maps `total_cost_usd`; full external results saved under `<data>/external-runs/` | `src/acp/child-channel.ts:768`, `src/harness/external/codec/claude-cli.ts:419`, `src/harness/external/run-result-store.ts` | Not tied to a session, project or errand |
| Sessions the assistant drives | `project_session_send` returns the `sessionId`; `DrivenSessions` watches their requests | `src/acp/assistant-tools.ts:580`, `:476`, `src/acp/assistant-project-requests.ts:124`, `src/acp/server.ts:1071` | In memory only: lost on a restart |
| Long-lived assistant process and cards | Assistant service with a turn queue in `service-chat.json`; request registry and journal | ADR-0002, `src/acp/assistant-service.ts`, `src/assistant/service-state.ts`, `src/assistant/request-registry.ts`, `src/assistant/paths.ts` | Not yet a place for limits or errands |
| Recurring unattended work | `keryx schedule` (draft → operator confirm → timer), `keryx trigger` | `src/trigger/schedules.ts`, `src/commands/schedule.ts` | Errands are owner-started and end, not recurring |

Summary: the pieces exist, but no ledger records spend by session, project and day, and nothing in the assistant is
persistent per goal. P6 adds one user-level ledger, an operator-written limits file, a small errand store, and a
memory view. No existing store changes shape.

## Decision

### 1. Owner preferences (AV-6.1)

- **Storage.** A preference is a user-scope memory entry (`memoryRootFor("user")`, `~/.keryx/memory/decisions/`),
  type `decision`, tag `assistant-preference`, status `accepted`. Provenance: `source: assistant`,
  `link: request:<registry id>` (the card that confirmed it), `author: owner`, `confirmedBy: card <id> on <surface>`.
  Written through `writeCanonicalEntry`, so the security guard applies. **(owner, Q6.5)**
- **Learning.** The chat gets `preference_save { text, why }`, capability `change-with-card` (ADR-0004). The card shows
  the exact text that will be stored. The model proposes; the owner's press writes. Nothing is saved without a press.
- **Listing and removal.** `preferences_list` (capability `read`) and `preference_remove { id }` (`change-with-card`).
  `keryx assistant preferences list|remove <id>` for the operator. Removal is `transition → deprecated`, so history
  stays and `memory search` still finds it as deprecated.
- **Applying.** On every assistant turn, the service puts the accepted preferences into the chat's system context as
  one block, "Owner preferences (confirmed by the owner)", capped at 50 entries and 4 KB; past the cap the block
  names how many were left out. Preferences are advice to the model. They never widen a right or a capability.
- **Preferences that tighten approvals.** When a saved preference maps to a request class in `rights.json` (for
  example "always ask before keryx update"), the save card offers a second button that also sets that class to
  `suggest-only` or `never` through the existing operator-side rights writer. **(owner, Q6.6)**

### 2. The spend ledger (AV-6.2)

- **Where spend is measured.** At the model call, in the process that makes it:
  - every ACP session (the assistant chat and project sessions): `io.onUsage` in `src/acp/server.ts`;
  - the TUI shell: next to `recordTurnTaskCostBestEffort` (per call, not per turn);
  - `keryx agents external run`: one line per run from the run result (`total_cost_usd` when reported, else tokens);
  - child agents: the child channel's `costUsd`.
  Trigger dispatches keep their own ledger (`runs.jsonl`) and its ceilings. The spend report shows them as a separate
  "unattended" row and never adds them to the assistant's totals, so nothing is counted twice.
- **Record.** One JSON line per model call in `<data>/spend/<YYYY-MM-DD>.jsonl` (local date; owner-only; O_APPEND,
  the same concurrency argument as `src/trigger/record.ts`):

  ```
  { v: 1, at, day, sessionId, turnId, projectRoot, projectId?, surface: "assistant-chat" | "acp" | "shell" | "external" | "child",
    provider, model, tokens: { in, out, cacheRead, cacheWrite },
    costUsd: number | null, costBasis: "profile-estimate" | "provider-reported" | "unknown" }
  ```

  `costUsd: null` means "price unknown", never 0. Reports say how many calls were unpriced.
- **"Driven by the assistant."** The assistant appends `{ at, sessionId, project, errandId? }` to
  `<config>/assistant/driven.jsonl` whenever `project_session_send` reaches a session. The report joins on
  `sessionId`: a session's calls from the first send onward count as driven. The project session's own process does
  not need to know. **(owner, Q6.7)**
- **Reading.** `keryx assistant spend [--day <date>|--days N] [--by session|project|errand] [--json]`. It shows the
  assistant chat, driven sessions, errands, the owner's own sessions (shown only, never limited), and unattended
  trigger spend. A missing day file is a real $0. An unreadable one is reported by name, never as $0. The P5 digest
  reads the same function. **(owner, Q6.1)**
- **Retention.** Day files older than 90 days are deleted on service start. They hold no prompt text.

### 3. Limits (AV-6.3)

- **Configuration.** `<config>/assistant/limits.json` `{ version: 1, dailyUsd?, perErrandUsd?, warnAt: 0.8 }`. Like
  `rights.json`, the assistant only reads it, and only the operator writes it, through
  `keryx assistant limits set|clear`. A missing file means no limit (Q5): spend is tracked and nothing stops.
- **What counts against the daily limit:** the assistant chat, driven sessions, and errands' external runs
  (`dailyUsd` minus today's spend on those). The owner's own sessions and triggers don't count. **(owner, Q6.2)**
- **Warning at 80 %.** Once per scope (the day, or each errand), the service posts one line to the general Telegram
  topic and the attached Desktop: spent, limit, and what counts. The dedupe key is kept in
  `<config>/assistant/limits-state.json`.
- **Stopping at 100 %.** Work stops only where no half-done action is left behind:
  1. **The service queue.** Before it sends a turn (`session/prompt`), the service checks the limit. At or over the
     limit, the turn stays queued, and a registry card asks: "Allow one turn", "Raise today's limit to …", or
     "Stop for today". The press is the operator's act, so the daemon writes `limits.json` with the operator-side
     writer.
  2. **Inside the assistant's own turn.** Before each model call after the first, the loop checks again. Over the
     limit, the turn ends with a visible message (like AV-1.2 scenario 9), never in the middle of a tool call.
  3. **Tools that start model work elsewhere** (`project_session_send`, external runs, errand steps) are refused with a
     result that names the limit, so the model tells the owner instead of retrying.
  4. **Driven sessions that are already running** finish their current turn. They are not cancelled. The most the
     limit can be overshot is the turns already running when it was reached. **(owner, Q6.3)**
- **No reservations.** Interactive turns have no known cost up front, so they reserve nothing, unlike trigger
  dispatch. Several processes can each start one turn at the edge of the limit; the overshoot above covers that.
- **When spend is unknown.** If the ledger can't be read and a limit is set, the check fails closed: it shows the same
  card with "spend unknown". Unpriced calls are listed in tokens. They do not count toward the dollar limit, and the
  first unpriced call of a day under a limit sends a warning once. **(owner, Q6.4)**

### 4. Errands (AV-6.4)

- **Record.** `<config>/assistant/errands/<id>.json` (atomic replace, owner-only) plus an append-only
  `errands.jsonl` event journal, the same shape as the request journal:

  ```
  { v: 1, id: "e-20261222-a1b2", name, goal, createdAt, createdFrom: { surface, requestId },
    state: "active" | "paused" | "done" | "failed" | "cancelled",
    limitUsd?, links: { sessions: [{ sessionId, project, linkedAt }], externalRuns: [{ runId, agent, resultPath }],
                        flows: [{ project, flowId }] },
    notes: [{ at, text }], end?: { at, outcome, summary, spentUsd, unpricedCalls },
    report?: { state: "pending" | "sent", messageId? } }
  ```

- **Start.** `errand_start { name, goal, limitUsd? }`, capability `change-with-card`. The card shows the name, the goal
  and the limit (default `perErrandUsd`). The owner can also start one with `keryx assistant errands start`.
- **Linking work.** `project_session_send` and the external-run tool take an optional `errand`. Linking records the
  session or run on the errand and in `driven.jsonl`. A flow the errand's sessions open can be linked by id. Errands
  do not run flows or triggers themselves.
- **Surviving a restart.** On start the service loads active and paused errands, re-adds their linked sessions to
  `DrivenSessions` (today that list lives only in memory), and sends any report still `pending`. A turn interrupted by
  the restart follows ADR-0002 decision 1: it is dropped, and the owner is told.
  A linked session's turn that ends during or after the restart still brings its reply (ADR-0002, decision 19), and its
  link is not marked ended before.
- **Progress on request.** `errand_status { id? }` (`read`) and `keryx assistant errands [show <id>]`: state, linked
  work and its state, notes, and spend against the limit (from the ledger: linked sessions since `linkedAt`, linked
  external runs, and assistant-chat turns started by those sessions' replies).
- **Ending.** `errand_finish { id, outcome, summary }`. In one atomic write it sets `end` and `report.state =
  pending`, then the report goes to Telegram (and Desktop if attached) and `report.state = sent` is written.
  Restarting sends a `pending` report again. A duplicate is possible only if the process crashes between Telegram
  accepting the report and the write that marks it sent. The owner can cancel an errand at any time.
- **Errand bookkeeping.** `errand_note` and `errand_finish` change only the assistant's own records. They are
  classified `read` in the capability inventory: no card. **(owner, Q6.8)**
- **Idle errands.** An active errand with no linked activity for 6 h triggers one card: "still working on X?",
  with Continue, Finish and Cancel.
- **Per-errand limit.** At 80 % the owner gets one warning. At 100 % the errand becomes `paused`: no new turns go to
  its sessions, and its tools are refused. A card offers "Raise to …", "Finish" or "Cancel".

### 5. Flags

The owner turned all four on by default on 2026-12-24, before the next release. `=0` turns one off. The table is the
state the slices shipped with.

| Flag | Turns on | Default until 2026-12-24 |
|---|---|---|
| `KERYX_SPEND_LEDGER=1` | Ledger writes in every process; `keryx assistant spend` reads what exists either way | off in S1, on by default once the scenarios pass (passive and local) |
| `KERYX_ASSISTANT_LIMITS=1` | The checks in §3 (the file alone does nothing without the flag) | off |
| `KERYX_ASSISTANT_PREFERENCES=1` | Preference tools and injection | off |
| `KERYX_ASSISTANT_ERRANDS=1` | Errand tools, store and restart recovery | off |

With every flag off, nothing changes: no files are written, no tools are offered, and the prompt is byte-for-byte the
same.

## Implementation slices

| Slice | Criteria | Depends on | Acceptance |
|---|---|---|---|
| **S1. Spend ledger and `keryx assistant spend`** — *moved to P5 (Q6.1, decided 2026-12-22); delivered by the P5 plan* | AV-6.2 | none (the ledger); ADR-0005 for `projectId` (optional) | (a) An ACP turn with two model calls writes two lines with session, project, provider, model, tokens and cost. (b) An unpriced model writes `costUsd: null`, and the report says "1 call unpriced", not $0. (c) Two processes appending at once leave every line intact (concurrency test like `record.test.ts`). (d) `spend --by session/project` and day windows match a fixture ledger. (e) A driven session's calls are reported under "driven" after `project_session_send` (P1 scenario: send → session turn → `spend` shows it). (f) An unreadable day file is named and not counted as $0. (g) With the flag off, no file is written. |
| **S2. Owner preferences** | AV-6.1 | P4 (capabilities), P2 (cards) | (a) `preference_save` raises a card with the exact text; reject → nothing written; approve → a user-scope `decision` entry with the tag and provenance. (b) `preferences_list` and `keryx assistant preferences list` show it with its source. (c) `remove` → `deprecated`; the next turn's context no longer has it. (d) The next assistant turn's context contains the block; past 50 entries / 4 KB it names the omitted count. (e) The rights button (if Q6.6 = A) changes `rights.json` only through the operator writer, and a scenario shows the narrowed class is then asked. (f) An injected "save preference" in a tool result does not save anything (P4 injection scenario extended). |
| **S3. Daily limits** | AV-6.3 (daily) | S1, P2, P3 (service queue) | (a) `limits set --daily 1` writes the file; the assistant cannot (file is read-only to its tools, as `rights.json`). (b) Crossing 80 % sends exactly one warning per day. (c) At 100 % a queued Telegram turn is not sent and a card appears; "Allow one turn" runs exactly one; "Raise" writes the file; "Stop for today" keeps the queue until the next day or a raise. (d) Within a running assistant turn the next model call is refused and the turn ends with a visible message. (e) `project_session_send` is refused with the limit named. (f) An unreadable ledger with a limit set produces the "spend unknown" card. (g) No limit file → no checks and no cards (Q5). |
| **S4. Errands** | AV-6.4 | P3 (service), P2 (cards); S1 for errand spend (falls back to "not tracked" without it) | (a) `errand_start` card → a file and a journal line. (b) A send with `errand` links the session; `errand_status` shows it and its state. (c) Daemon restart: the errand is still active, its session's requests still reach the assistant, and a pending report is sent once. (d) `errand_finish` sends exactly one report to Telegram with outcome, summary and spend; a second finish is refused. (e) The 6 h idle card appears once. (f) P1 scenario: errand → driven session on the fixture repo → session done → assistant finishes the errand → one Telegram report. |
| **S5. Per-errand limits and the digest** | AV-6.3 (per errand), AV-5.3 (spend line) | S3, S4, P5 digest | (a) An errand over its limit becomes `paused`; its tools are refused; the card's "Raise" resumes it. (b) 80 % warns once per errand. (c) The daily digest's spend section comes from the S1 reader: today's total, by project, errands with spend over their limit, and unpriced calls. |

Order: S1 ships in P5 (Q6.1), ahead of the digest that reads it. In P6, S2 can start once P4 and P2 are in. S3 follows
S1 (from P5) and P3. S4 follows P3. S5 comes last.

### As built: S2 (owner preferences)

- `preference_save` takes an optional `rightsClass` besides `text` and `why`: the model names the request class a
  preference is about, and the card then has the second button. keryx does not guess a class from the text.
- The button sets the class to `never`, for every project. `suggest-only` would not bring to the owner a request the
  assistant may answer itself, which is what the button promises.
- A confirmation record (`<config dir>/assistant/preferences.json`: id, hash of the text and reason, card, place, time) sits next to
  the memory entry. The block reads an entry only while both match the record, so an entry written into the memory
  folder another way, or edited after the press, never enters the context.
- A text is one plain line of at most 300 characters (the reason: 200), with no hidden characters and nothing that looks
  like a secret, so a Telegram card always shows it whole. The call's JSON is left off these cards for that reason.
- A removed preference stays on disk as `deprecated`, but `keryx memory search` reads a project's memory only, so it does
  not find it.
- "Questions" sets `question-clarify`, `review-confirm` and `unknown`: keryx classes a free-form question as `unknown`,
  and the assistant may answer it. "Review decisions" sets `review-confirm` and `unknown` for the same reason.
- The chat's workspace sits beside the memory folder, so a shell command or patch that reaches the memory or the
  assistant's config folder, by a relative path too, asks in every mode, and so does `keryx assistant rights set`.
  Plain reads, searches and commit messages do not ask, unless the command could write through them.
  Not seen: aliases, variables, links made by an earlier command, script files, a copied or renamed `keryx`, a tree
  copied or extracted from higher up (`cp -r tree ~`, `tar -C ~`, `rsync t/ ~/.config/`), a search from higher up that
  deletes (`find ~ -name 'assistant-preference*' -delete`), brace lists (`mem{ory,}`), and interpreter code that builds
  the path.
- Both files are the owner's: a process running as the owner that writes both by hand is outside what this protects against.

### As built: S3 (daily limits)

- **Unpriced calls (Q6.4).** The first one of a day under a limit sends one plain warning, once a day like the one at 80 %,
  and holds nothing. The status, `limits show` and the digest say these calls next to the limit. An unreadable ledger, a ledger that is
  switched off and a limit file that cannot be used hold the queue. The "spend unknown" card has no "Raise": a higher limit
  does not make the spend known.
- **`limits.json` has one more field**, `today: { day, usd }`, so that "Raise today's limit" ends with the day.
  `limits set` drops it. An unknown key or a write bit refuses the file.
- **"Stop for today" can be taken back.** §3 has no way back. The next waiting message is said once, on a card with one
  button, "Resume": it drops the stop and the limit's own card comes back. It allows no turn and lifts no limit. A limit
  set no higher than the one it was pressed at leaves the stop, and `limits set` says so.
- **A press only settles the registry record**; the first settle line in the journal wins. The assistant process alone
  applies it, once, and records the effect in `limits-state.json` before it uses it: the allowance is gone from the file
  before the turn is sent. A crash there costs the owner that turn's allowance; it never gives two.
- **Turns the queue did not send** (a project's reply, a wake, a chat with no service) are checked before their first
  model call too. The turn the owner allowed is not checked again and may start a subagent, but reaches no project session.
- **While the queue is held** every waiting text is on disk, also one typed in Desktop (without its pictures), and
  closing the app does not drop it. Stop in the app takes back that app's own.
- **The warning** is marked before it is sent. A send that failed is tried again (not one Telegram rejected); a crash in between loses
  that warning. A network failure after Telegram took the message can still show it twice.
- **What asks the operator** in every mode: `limits set|clear`, the limit and state files, the spend ledger (deleting it
  would lower the count), and a command that sets `KERYX_ASSISTANT_LIMITS` or `KERYX_SPEND_LEDGER` to anything but on
  (`1`, `true` or `on`; the switches are read by the same function), or empties the environment (`env -i keryx …`).
- **Not limited** (they count): a subagent already running finishes; the assistant process's own calls that judge a
  session's request go on; so do the single calls the owner asks for outside a turn: a side question in the assistant
  chat and a voice recap. §3 stops the queue, a turn's next call and the tools that start work, and these are none.
- **A damaged `driven.jsonl`** makes the spend unknown on every later day with a call of an owner session: the lost line
  may name that session, and a session is driven from its first send on, so no later day can be ruled out. The guide has the repair. A ledger line that could not be written (a full disk) leaves no trace to find.

### As built: S4 (errands)

- `limitUsd` came with S5, not here: a limit on the card that does not hold would mislead.
- At the daily limit (S3) an errand gets no way past it: a send for it is refused like any other, the idle card's Continue
  joins the held queue, and the turn about a session's reply is checked before its first call, also right after a turn the
  owner allowed. That reply stays in the chat's history; nothing runs again by itself when the limit is lifted, so the
  errand goes on with the owner's next message or its idle card. Its report and its idle card cost nothing and still go out.
- External runs are not linked: the chat has no tool of its own that starts one. A flow is linked by `errand_note` with
  `project` and `flowId`.
- The record also keeps, per session, the assistant chat session that drives it and the sends whose turns have not ended
  (request id and task), because a restart needs both to tell the chat's own requests from the owner's turns. When
  two errands sent to one session, a reply counts for the errand whose send it answers, and a request for the one whose
  text its turn carries. The session's spend counts for the errand that sent to it last before the call. A send without
  `errand` counts for the errand the chat's turn is about when that one uses the session, else for the one that sent to it
  last.
- A chat takes over an errand's sessions only when no live process holds the chat session that drove them. It looks when it
  opens and again at every lease age (15 s), since a killed chat's lease stays until it ages out. A holder whose process may
  still live must look aged twice in a row, so one that slept keeps its sessions. A lease dated in the future counts as aged.
- The random part of an id is letters: the relay reads a run of digits as a card number and would refuse the errand's card.
- `errand_finish` and `errand_note` ask nobody (Q6.8), so text from outside could reach a report unseen. In a turn that had
  read such text, and always once one of the errand's sessions has replied (a later turn may repeat the reply), they are
  stored with `outside: true`, the report says so, and `errand_status` marks its result as outside text.
- "Exactly one report" holds except where Telegram's answer is lost or keryx dies between the send and the mark: the Bot
  API cannot say whether it has a message, so the report is sent again rather than lost, and that message says it may be a
  repeat. `tried` is written before each send for this, and taken back when the send certainly failed (no connection,
  a refusal, a rate limit). Such a repeat waits 1 minute, then 1 hour, 6 hours and 12 hours each time, also across restarts.
  The idle card follows the same rule.
- An errand cancelled or finished by the owner also gets its one report. A report Telegram refuses outright stays pending
  and is tried again, at most every ten minutes. The report goes to Telegram; Keryx Desktop shows the end in the chat's own
  turn only, so an end from Telegram's card or the command line is not shown there.
- One event, one message: the card of a finished session (P5) waits while the chat's turn about it is
  queued or runs: the chat renews a 15-minute hold, so the card goes out by itself when the chat is gone, and at the latest after 12 hours. If that turn ends the errand, the report replaces the card, or the chat's mirrored words when the card is off.
- The idle card is in Telegram only.
- Ended errands and `journal/errands.jsonl` are not deleted.

### As built: S5 (the limit of an errand)

- **Where the limit comes from.** `limits set --per-errand` sets what an errand starts with; the errand then keeps its own
  `limitUsd`, so a later change of the file does not touch it. The start card shows the limit, and its yes is for that
  limit only. A limit file that cannot be used starts no errand. The operator changes the limit of an open errand with
  `errands limit <id> <usd>|none`, at a terminal only and on the operator floor like `limits.json`.
- **Who pauses.** The assistant process, on its poll. The chat looks at the spend itself before each send, so an errand over
  its limit sends nothing before that look either, nor in Keryx Desktop without the process. There nobody pauses it and no
  card asks: the refused tool result gives the reason and the command that raises the limit.
- **What is refused.** A call that names the errand; any call in a turn about it that names no other; and a call to a session
  it was the last to send to, also when only the project is named and that session may be the one shown, and also when the
  call names another errand: else a stopped errand's session would work on under a name without a limit. `newSession` and
  another session pass.
- **Limits or errands switched off after a pause.** The assistant process takes the answers already given, then closes
  the open cards and makes every errand active that its limit had paused, as it checks no errand's limit any more. A chat
  with limits on still refuses such an errand's sends by its spend. The chat server takes the pauses back, at its start and
  with limits off, only when no assistant process runs, as a running one may check the limits. A Finish or Cancel taken with
  errands off says that the report comes once they are on again. The pause says that the limit made it, and
  a pause for another reason stays.
- **Which turns end.** A turn about a session's reply makes no model call while its errand is stopped; the text stays in the
  chat's history. A turn the owner began goes on, only its sends for the errand are refused: it may be about
  anything else, and stopping it would stop the owner's own work.
- **A stopped turn is said in Telegram.** With the done card on, the turn about a session's end is not mirrored. When the daily
  limit or the errand's stops it, one note goes to the session's topic, once per stopped turn.
- **What counts.** As in S4, plus the chat turn that sends for the errand (the first errand, when it sends for two). External
  runs that the errand's sessions start are in it by the session's id. Chat turns of the owner that only talk about the
  errand are not, and the guide and the card say what is counted.
- **Unknown spend** (a damaged ledger, or one switched off) refuses the sends and is said once, with the repair, but does not
  pause: a Raise would not make the spend known, and the work goes on by itself after the repair. Unpriced calls warn once
  per errand and stand next to the figure on the card and in the digest (Q6.4).
- **Raise** is one write of the limit and the state. It never lowers a limit the operator set meanwhile. The chat is then
  told through the kept-message queue, so the daily limit holds that turn like any other. With no chat there to hear it
  nothing is queued, and the press and the closed card say that the errand does not go on by itself. A crash between the
  write and the mark can tell it twice; a state file that cannot be written does not, as the process remembers the card. An errand that ended meanwhile is neither raised nor told. `errands limit` tells the chat nothing.
- **Both limits at once.** The daily card comes first and names the errands that are paused, ten at most and the rest as a number; an errand's card opens when the
  day goes on, because its Raise would start nothing before.
- **The warnings** at 80 %, for unpriced calls and for unknown spend are each said once in an errand's life, also after a
  Raise. They are marked before they are sent, as for the day.
- **The digest** gives an errand a line when it is at its limit, when its spend is unknown, or when it has unpriced calls.
- **The operator floor** also asks for a command that sets `KERYX_ASSISTANT_ERRANDS`, `_LIMITS`, `_PREFERENCES` or
  `KERYX_SPEND_LEDGER` to anything but on, or unsets it, and for one that sets or unsets the variable of a config switch
  (`switches.*`), whatever the value, as `config set switches.*` does. Those keep their released reading (`1` and `0`
  override the setting, anything else leaves it), since Keryx Desktop reads `KERYX_ASSISTANT_SERVICE` that way by itself. The
  floor looks behind wrappers (`sudo env …`, `nohup`, `time`), at every word of an `env` line whatever its options, and asks whatever command follows, as it may start keryx. `KERYX_ASSISTANT` is not in it: it only turns the relay
  on or off. An `expect -c 'spawn keryx …'` is read as the keryx command it starts, and `set env(NAME)` there as the
  variable. Not seen: a braced block of an expect script (`if 1 {spawn …}`), `array set env {…}`, and the rest of S2's list.
- **Open.** `keryx assistant spend --by errand` does not exist; `errands show <id>` prints one errand's spend.

## Consequences

- One new user-level store (`<data>/spend/`) is written by every keryx process that calls a model while the flag is
  on. It holds no prompt text, and old days are deleted.
- `DrivenSessions` gains a persisted source (errand links and `driven.jsonl`), which also fixes the in-memory gap
  after an ADR-0002 restart.
- Memory gains a convention (tag `assistant-preference` in user scope), not a new type. `memory search` and the memory
  reports see these entries like any other.
- The trigger ledger and its ceilings are unchanged; `governance report` is unchanged.

## Owner questions

**Q6.1. Where does AV-6.2 (the spend ledger) go?**
- A. Move S1 into P5. The digest (AV-5.3) already lists spend, so P5 needs the ledger anyway.
- B. Keep it in P6, and have the P5 digest print "spend: not tracked yet" until S1 lands.
- C. Keep it in P6, and have the digest read the existing `task-cost` window and the trigger ledger in the meantime
  (incomplete: no session, project or day).
- **Recommendation: A.** S1 has no P6 dependency. Moving it removes the one thing in P5 that waits on P6, and the rest of
  P6 (S2–S5) stays where it is.
- **Decided 2026-12-22:** A — S1 moves into P5; the P5 plan (PR #1724) carries it as a slice.

**Q6.2. What does the daily limit count?**
- A. The assistant chat, the sessions it drives, and errands' external runs.
- B. Everything on the machine, including the owner's own sessions.
- C. The assistant chat only.
- **Recommendation: A.** It matches U6 ("what the assistant and the sessions it drives spent"). B would stop the owner's
  own work, and C misses most of the cost.
- **Decided 2026-12-22:** A — the assistant chat, the sessions it drives, and errands' external runs.

**Q6.3. Where does work stop at 100 %?**
- A. At turn start everywhere, plus before each further model call in the assistant's own turn. Running driven turns
  finish.
- B. At turn start only.
- C. As A, and also cancel driven sessions' running turns.
- **Recommendation: A.** The assistant's own tool loop can run long, and checking between calls is cheap and safe.
  Cancelling a driven turn (C) can leave a half-applied edit.
- **Decided 2026-12-22:** A — at turn start everywhere, plus before each further model call in the assistant's own turn; running driven turns finish.

**Q6.4. Unknown spend while a limit is set.**
- A. An unreadable ledger fails closed (card). Unpriced calls are listed in tokens and warned about once a day, but
  don't count toward the dollar limit.
- B. Treat every unpriced call as hitting the limit.
- C. Add a token limit alongside the dollar limit.
- **Recommendation: A.** B would block local models (Ollama) entirely. C can come later if unpriced use turns out to
  matter.
- **Decided 2026-12-22:** A — an unreadable ledger fails closed; unpriced calls are listed in tokens, warned about once a day, and not counted in dollars.

**Q6.5. How are owner preferences learned and stored?**
- A. The assistant proposes, the owner confirms on a card, stored in user-scope memory.
- B. The assistant saves without a card, and the owner can remove.
- C. As A, but stored in the assistant workspace's project memory.
- **Recommendation: A.** The card keeps a prompt injection from planting a "preference". User scope is shared by every
  project and by the owner's other harnesses.
- **Decided 2026-12-22:** A — the assistant proposes, the owner confirms on a card, stored in user-scope memory.

**Q6.6. Do preferences ever enforce anything?**
- A. Advice only, but the save card offers to tighten the matching rights class through the operator writer.
- B. Advice only.
- C. Compile matching preferences into `rights.json` automatically.
- **Recommendation: A.** Enforcement stays in the one file built for it, and the owner chooses per preference.
- **Decided 2026-12-22:** A — advice only; the save card offers to tighten the matching rights class through the operator writer.

**Q6.7. How precise is "driven by the assistant"?**
- A. Per session, from the assistant's first send onward (a join at read time; no Desktop change).
- B. Per turn. Desktop forwards a mark on prompts the assistant sent, and the session writes it into each ledger line.
- **Recommendation: A for S1.** It slightly overcounts if the owner types into a driven session. B can follow if that
  turns out to matter.
- **Decided 2026-12-22:** A — per session, from the assistant's first send onward.

**Q6.8. Do errand bookkeeping actions need a card?**
- A. No: `errand_note`, `errand_finish` and `errand_status` change only the assistant's own records (`read`).
- B. Yes: finishing an errand is `change-with-card`.
- **Recommendation: A.** Starting an errand and anything it changes in a project already go through cards. A card to
  close the errand would add a press and protect nothing.
- **Decided 2026-12-22:** A — errand notes, status and finish need no card.
