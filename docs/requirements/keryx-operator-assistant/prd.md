# Keryx Operator Assistant: PRD
Version: 0.3.3

Status: A0-A1 implemented (flow 540, PR 1529). A3 reshaped by the operator on 2026-12-15 and implemented in flow 541: R17 and R18 rewritten, R20-R26 added. A2 and A4 future. R3 and R12 are `future`; the other A0-A1 requirements are implemented with the limits named in each Status line and in the specification section "Known gaps after A0-A1".

## Problem

Several sessions run at once, in several projects and on several machines. Each one stops and waits for the operator: a tool approval, a clarifying question, a review confirmation. Most of these are routine and low risk, but each one still needs the operator's attention, wherever the session happens to be. Today only a client attached to that exact session can answer. The existing Telegram path delivers a question to the operator but has no one in front of it who can answer the routine ones, and the permission modes (`ask`, `trust`, `auto`) are per session and all-or-nothing.

## Goal

A persistent per-machine assistant that answers the requests the operator has granted it rights over, escalates the rest to the operator in Telegram with a short explanation and a suggested answer, and leaves a decision record for every answer. The operator can read, revoke and tighten what it did.

From A3 the assistant also has a chat in Keryx Desktop: a full agent that runs above the projects of the machine, sees every project and live session, and acts in a project by sending a message to that project's session through Desktop. Two roles, one brand: the chat agent is an ordinary agent session with its own approvals; the decider (R5-R11) stays narrow and never receives the chat.

## Users

- The operator running several sessions in Keryx Desktop and Keryx Shell, on one or more machines.
- A session (agent) that raises an approval request or a question and needs an answer.
- Anyone auditing what was decided on the operator's behalf.
- The operator talking to the assistant chat in Desktop to see and steer work across projects.

## Requirements

### Process and model

**R1.** One assistant process per machine, with its own data directory, independent of any session or project, started and stopped from Desktop and from the CLI.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/process.test.ts`

**R2.** The assistant resolves its model through the global routing tiers (`light` for triage, `standard` for judgement) and never stores a model id. A change to the routing config takes effect without a restart.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/model-tier.test.ts`

**R3.** The assistant has a spend cap enforced by governance. When the cap is reached it stops answering and escalates everything.
Status: future.
Verification: exec `bun test src/assistant/spend-cap.test.ts`

### Seeing sessions

**R4.** The assistant has one read-only list of every live session on the machine, across projects, built from the remote-session registry, Hub sessions and bus presence. It shows project, session name and pending request count.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/session-feed.test.ts`

### Interception and answering

**R5.** A request (tool approval, `ask_user` question, review confirmation) from a session that opted in goes to the assistant before it goes to a human. The interception sits behind one `AnswerProvider` interface returning `answer` or `escalate`. A request from a session that did not opt in is untouched.
Status: implemented for A0-A1 (flow 540, PR 1529); automatic answers and the child-agent path are A2.
Verification: exec `bun test src/assistant/answer-provider.test.ts`

**R6.** If the assistant is stopped, unreachable, over its cap, or fails to answer within its deadline, the request goes to the operator as if the assistant did not exist. It never denies by default and never allows by default.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/fail-open-to-human.test.ts`

**R7.** The deciding layer is deterministic code over a rights file. The model proposes an answer and a reason. Code decides whether that proposal may be sent. The model cannot widen its own rights.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/rights-policy.test.ts`

**R8.** A hard floor of request classes is never answered automatically, in any mode and by any rights file: agent launch outside Keryx limits, publish or push, destructive shell, any request the permission layer marks as escalated, any request whose asker is the assistant itself, and any request in a class the assistant cannot classify.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: invariant `bun test src/assistant/never-auto-floor.test.ts`

**R9.** The assistant sees only the request fields (kind, tool, arguments, project, session name, stated reason). It never receives the asking agent's reasoning, and it treats tool output and question text as untrusted data.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/input-minimisation.test.ts`

**R10.** An answer is never sent against stale state. If the session state differs from the state recorded when the request was raised, the answer is dropped and the request is asked again.
Status: implemented in part. An answer that arrives after the session's own race has ended, or after the session is gone, is dropped. The recorded state reference is not compared and the request is not asked again (specification, 5.2).
Verification: exec `bun test src/acp/assistant-leg.test.ts src/assistant/telegram-escalation.test.ts`

### Rights and modes

**R11.** The rights file belongs to the operator. The assistant has no tool that writes it, the file carries no write bit, and the process refuses to answer if it finds one; a deliberate `chmod` by code running as the same user is out of reach of this check and is a stated limit. A default or floor class set to `answer` is rejected at load. In phases A0-A1 the value `answer` is treated as `suggest-only`. It lists, per request class and per project, `answer`, `suggest-only` or `never`. The default for every class is `suggest-only`.
Status: implemented for A0-A1 (flow 540, PR 1529); `answer` is treated as `suggest-only`.
Verification: exec `bun test src/assistant/rights-file.test.ts`

**R12.** A circuit breaker stops automatic answering after a configured number of consecutive escalations, denials or errors, or on a flood of requests, and tells the operator. It stays stopped until the operator resets it.
Status: future.
Verification: exec `bun test src/assistant/circuit-breaker.test.ts`

### Telegram

**R13.** Each machine's assistant is a bot of its own and posts into one topic of a shared Telegram supergroup, named for the machine. An escalation is one message: what is asked, project and session, why it was escalated, the suggested answer with its reason, and buttons. The topic is verified to exist before each send.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/telegram-escalation.test.ts src/assistant/telegram-topic.test.ts`

**R14.** Buttons are idempotent: a second press, a press on an answered request, or a press by a user who is not allowed is ignored, and the message shows the answered state. A send failure or an unanswered timeout leaves the request with the operator's other channels and records `undelivered`.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/telegram-callbacks.test.ts`

**R15.** Pending requests survive a restart of the assistant or of Keryx: each request has a durable row with a status, and the assistant resumes the pending ones.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/restart-recovery.test.ts`

**R19.** The assistant's Telegram connection works from a machine behind a TLS-inspecting corporate proxy. It uses long polling (outbound HTTPS only, no inbound endpoint), honours `HTTPS_PROXY` and the usual proxy variables, and trusts extra root certificates named by `NODE_EXTRA_CA_CERTS` or the system store. A failure caused by a blocked or intercepted connection is reported distinctly from an invalid token and from a network outage, with the host that failed. It does not tunnel around, disguise or disable the proxy.
Status: implemented for A0-A1 (flow 540, PR 1529).
Verification: exec `bun test src/assistant/telegram-proxy.test.ts`

### Audit and control

**R16.** Every answer, whether by the assistant or by the operator through it, is written to the decision journal with request id, session, project, class, matched rule, rights file version (`rightsVersion`, derived from the file's content hash), model, and who decided. The operator can revoke one answer, and can stop the assistant at once.
Status: implemented for A0-A1 (flow 540, PR 1529); the assistant's own journal, mirroring into `src/decisions` deferred.
Verification: exec `bun test src/assistant/audit-journal.test.ts`

### Interfaces

**R17.** Keryx Desktop has a global assistant surface outside any project window: the assistant chat (R23) with a side section for process status, the session list and pending requests, and the assistant's settings (process, tiers, deadline, Telegram, rights) in the Assistant tab of the global Settings (R24, R25). Keryx Shell has an `/assistant` command with the same status and the pending list.
Status: implemented. The read-only slice shipped in flow 540 (PR 1529): Shell `/assistant` and a read-only Desktop panel. The chat and the Settings tab are implemented in flow 541.
Verification: exec `bun test src/commands/assistant.test.ts && cd apps/desktop && bun test src/assistant`

**R18.** Each capability reachable through the assistant has a Desktop surface and a Shell or CLI surface, or states here why it has only one:

| Capability | Desktop | Shell or CLI |
|---|---|---|
| Status, sessions, pending | side section of the assistant chat | `/assistant`, `keryx assistant status`, `keryx assistant pending` |
| Process start and stop | Settings, Assistant tab | `keryx assistant start`, `keryx assistant stop` |
| Tiers and deadline | Settings, Assistant tab | `keryx assistant config set` |
| Telegram | Settings, Assistant tab | `keryx assistant telegram set-token`, `set-chat`, `set-users`, `set-topic` |
| Rights | Settings, rights editor | `keryx assistant rights show`, `keryx assistant rights set` |
| Revoke | none in flow 541 | `keryx assistant revoke` |
| Chat with the assistant agent | assistant chat | none |

The chat is Desktop-only. The chat agent acts in a project by asking Desktop to open or focus that project's window and submit a message to its session (R21); `keryx shell` has no project windows to forward to, and the operator chose this Desktop path over headless project sessions. `keryx shell` is itself an agent session bound to one directory, so a chat inside it would be a session inside a session. Shell keeps the read-only `/assistant` view, and the CLI verbs (R26) cover every setting. Revoke has no Desktop control yet; it stays a CLI verb until a later phase adds one.
Status: implemented (flow 541).
Verification: judged

### Assistant chat agent (A3, flow 541)

**R20.** `keryx acp --profile assistant` starts the assistant chat session. It behaves as the `shell` profile, and its root is pinned to the assistant workspace (`~/.keryx/assistant`, created when missing), also when a parent directory of the workspace is a git repository; shell and file tools are bound to that root. The workspace is separate from the decider's data directory. The chat has its own model: it starts on `chat.provider` and `chat.model` of the assistant config when both are set and on the shell's current selection otherwise, and a model picked in the chat is saved to those keys, never to the shell's saved provider and model. The keys are read again for every new chat session, so a save in Settings or with `keryx assistant config set` applies to the next New chat without a restart; a model picked in the chat carries over to the next session until such a save replaces it. The chat's model runs on the endpoint keryx shell saved for its provider (its `baseUrls` entry, else the saved `baseUrl` when the shell's saved provider is the same one); `--base-url` wins. Desktop always launches the session with its bundled keryx; when that keryx is too old to know the profile, the assistant view says "update keryx" instead of the project fatal error.
Status: implemented (flow 541).
Verification: exec `bun test src/acp/assistant-profile.test.ts && cd apps/desktop && bun test src/assistant`

**R21.** The assistant session has three tools beyond the shell roster: `projects_list` (rows from the project registry), `sessions_list` (rows from the machine-wide live session feed of R4, with the sources it covers) and `project_session_send {project, text, newSession?}`. `project_session_send` asks for approval under the session's permission mode and only after an allow sends the client request `_keryx/assistant/send_to_project`; Desktop opens or focuses that project's window and submits the text to its session. A denied approval, a client that did not advertise the capability, or a project that cannot be opened sends nothing and returns a tool error naming the cause. The chat keeps the full shell roster, including the unconfined `shell_exec`, under the session's permission mode (operator decision in review round 1): it may act outside its workspace and on project files, `ask` asks for each such action, `trust` lifts approval for non-destructive ones and `auto` lifts it for all. `project_session_send` is how the chat acts through a project's own session; it is not the only way the chat can change a project. The tool result tells the model whether the text went to the session now (`sent: true`), waits in its queue (`sent: false, queued: true`), or waits in a paused queue (`paused: true` as well). Desktop answers keryx itself, once per request id. If the target session is busy (a turn, a command such as `/compact`, or a load holds it), Desktop puts the text in that session's composer queue and answers opened with `queued: true`; the text is sent when the session is free. When that queue is paused, the answer also carries `paused: true`, and the text is sent only when the operator resumes that project's queue. At most 16 texts wait for one project view (more are refused as `queue-full`). Desktop waits 45 s for the project's session to take the text and refuses with `timeout` when it does not. The refusal words are `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`, `cancelled` (keryx withdrew the send before a session took the text), `closed` and `timeout`; each means nothing was sent. A text the session took but did not report on within a further 120 s, or whose view closed first, is answered with a JSON-RPC error (code -32000) whose message says whether it was sent is unknown, never that nothing was sent; keryx's own wait for the answer is derived from Desktop's stated bound (the open, 30 s, plus the wait for a session, 45 s: 75 s) plus 5 s, at most 10 min plus 5 s; only a client that states no bound gets 60 s. The tool therefore usually reports that the outcome is unknown first, and a late answer is shown to the operator as a system note in the chat, never fed to the model. A `shell` profile session does not get these tools. `sessions_list` results are marked untrusted, so a `project_session_send` later in the same turn asks even under `trust` and `auto`. A text `project_session_send` delivers is marked "From the assistant" in the project session's transcript and never sets that session's title.
Status: implemented (flow 541).
Verification: exec `bun test src/acp/assistant-tools.test.ts && cd apps/desktop/src-tauri && cargo test assistant`

**R22.** An approval raised by the assistant chat session is shown as a chat card and also written to the assistant inbox with asker `assistant-chat`. The assistant process posts it to its own Telegram topic verbatim, without a model call, and never answers it: the R8 floor class `self-request` covers it under any rights file. The relay waits at most `deadlineSeconds` (default 120), as the session read it when it asked: the request carries that deadline, and a later raise never posts or answers it after the session stopped waiting; when it runs out the request is closed `dropped` with reason `deadline-passed`, journaled, and the Telegram message is edited to show it expired, so the chat card stays the only place to answer. An answer given in either place resolves the request once, and the Telegram message then shows the answered state. With the process stopped or Telegram not configured, the request resolves through the chat card alone and the assistant records no allow and no deny (R6).
Status: implemented (flow 541).
Verification: exec `bun test src/assistant/chat-relay.test.ts`

**R23.** Keryx Desktop has an assistant chat surface. The bottom sidebar item "Assistant" shows the Keryx mark (`BrandMark`) and opens the chat: transcript, composer, approval cards, and a side section with process, sessions and pending. The welcome screen has an entry point too (its footer). The chat is one session per machine, run in its own ACP process apart from project sessions and never registered as a project; the window that opens it takes it over and another window offers "Use here". A composer queue of a view that lost the chat comes back paused when it connects again. Switching projects and back keeps the same session and transcript, with no second assistant process. When the agent process exits, the view offers Restart, which starts exactly one new process; a bundled keryx too old for the profile shows "Update keryx" with a "Check again" action. New chat asks for confirmation when the chat has messages and starts without asking when it is empty; messages still queued move to the new chat, paused.
Status: implemented (flow 541).
Verification: exec `cd apps/desktop && bun test src/assistant src/shell`

**R24.** The global Settings has an Assistant tab, in the project window and on the welcome screen, that loads without a project connection. It shows process status with start and stop, the assistant's own Telegram bot (token shown only as set or not set, from `tokenSet` in `status --json`; chat id, allowed users, topic name, the connection error class of R19), tiers, deadline and the rights editor (R25). The bot token travels on standard input only. A save the CLI refuses shows an inline error naming the field or class and keeps the previously saved values on screen; a retry after correction saves once.
Status: implemented (flow 541).
Verification: exec `cd apps/desktop && bun test src/shell/SettingsView.dom.test.tsx src/assistant`

**R25.** The rights editor writes the rights file as the operator, never through the assistant process or its tools. It refuses a file that sets a floor class or the default to `answer`, names the class, and writes nothing. An accepted file is written with no write bit and a `revision` one above the previous file's (the schema `version` stays 1), and the decider loads it. R11 still holds: the assistant itself has no tool that writes the file.
Status: implemented (flow 541).
Verification: exec `bun test src/assistant/rights-write.test.ts`

**R26.** The CLI has write verbs for every setting the Settings tab shows: `keryx assistant config set <key> <value>` and `config show [--json]` (validated by the existing loader, unknown keys and invalid values refused with a named error, the file left unchanged), `keryx assistant config set-chat-model <provider> <model>` (the chat's provider and model as one locked edit; `config set` refuses either one alone), `keryx assistant telegram set-users` and `set-topic`, and `keryx assistant rights show [--json]` and `rights set` (JSON on standard input, the R25 rules). The Desktop tab calls these verbs, and every save it makes is conditional on what it read (`--expected-revision` for the rights, `--expected-provider`/`--expected-model` for the chat model, `--expected-chat`/`--expected-users`/`--expected-topic` for Telegram and `config set --expected` for the tiers and deadline), checked by keryx inside its write lock, so a save never overwrites another editor's change. Every new verb is documented in `docs/docs/cli-reference.md`.
Status: implemented (flow 541).
Verification: exec `bun test src/commands/assistant.test.ts src/assistant/rights-write.test.ts`

## Success criteria

### Release criteria

1. `bun run check:static` passes on the branch.
2. Every requirement R1-R17 and R19-R26 that is not `future` has a passing test at the path named in its `Verification:` field.
3. A test proves that each class in the R8 floor is escalated under a rights file that says `answer` for it.
4. A test proves that stopping the assistant mid-request leaves the request with the operator, with no allow and no deny recorded.
5. A live run against a fake Telegram Bot API posts one escalation, handles a duplicate press, and returns the answer to the session (`bun test src/assistant/telegram-live-fake.test.ts`).
6. Desktop and Shell show the same pending list for the same state.
7. A live run in Desktop dev (flow 541): the assistant chat answers a message, lists the machine's projects, sends a message to a project session after an approval shown in the chat, and the Settings tab saves a Telegram chat id that `keryx assistant status --json` then reports.

### Outcome criteria

1. After one week of use in suggest-only mode, the share of suggested answers the operator accepted unchanged is read from the decision journal. Target not set; measured to decide which classes may move to `answer`.
2. After classes are moved to `answer`, the number of approval prompts that reach the operator per session-hour is compared with the suggest-only week, using the decision journal. No baseline exists from before the assistant, so that first week is the baseline.
3. Wrong answers the operator revoked are counted from the journal each week. Observation: `keryx governance report` once it reads the new records. A single revoked answer in a never-auto class is treated as a defect.
4. Operator trust in answering from the Telegram topic of another machine: not measured — no instrument exists and one would have to be built for a single user.
5. The Desktop chat replaces the CLI `keryx assistant` commands for daily work: not measured — no instrument for chat versus CLI usage exists; the operator judges after a week of use.

## Risks

- Prompt injection through request text or tool output tries to make the assistant approve something. Mitigated by R7, R8 and R9. Not eliminated.
- Approval fatigue moves from the operator to the escalation topic. Mitigated by the suggest-only default and by grouping, which this package does not yet specify.
- A sub-agent or child agent bypasses the gate. Mitigated by R5 only for sessions that opted in; the managed child channel needs the same interception, and the plan carries it as a task.
- Telegram quirks: duplicate callbacks, a deleted topic that still accepts messages, stale cached topic ids. Mitigated by R13 and R14.
- Several machines in one group: bots do not see each other's messages, and a request belongs to the topic of its own machine. Answering one machine's request from another machine's topic is an open decision.
- The model is wrong and the operator trusts it. Mitigated by the rights floor, the journal and revoke, not by the model.
- Prompt injection from project content into the chat agent, which reads session lists and tool output. Mitigated because, in `ask` mode, every send to a project and every mutating tool is approval-gated (R21, R22), and the decider never sees the chat; `trust` and `auto` lift that approval, and the chat's shell and file tools are not confined to its workspace. Not eliminated.
- Two bot token files (the `keryx serve` bot and the assistant bot) confuse the operator. Mitigated by the Settings tab naming the assistant bot explicitly.
- The chat agent can act in a project only while Desktop is open. Stated, not mitigated: the operator chose the Desktop path over headless sessions.

## Recommendation

Build in this order: suggest-only first, so no request is answered without the operator; automatic answering only for classes the operator moves to `answer` after reading a week of suggestions. Reuse the Telegram path of the existing transport and desktop packages and add only the interception seam, the rights policy and the assistant topic. Freeze the acceptance criteria with the operator before implementation.

For A3, build the chat as an ordinary agent session on the `shell` profile with a pinned root, not as a part of the decider, so the decider's narrow input (R9) and its floor (R8) stay unchanged. Put every setting behind a CLI verb first and let Desktop call it, so Shell and Desktop write the same files through the same checks.
