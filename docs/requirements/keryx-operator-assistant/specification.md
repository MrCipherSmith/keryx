# Keryx Operator Assistant: Specification
Version: 0.3.3

Status: A0-A1 implemented (flow 540, PR 1529); A3 implemented in flow 541 (chat agent, Settings tab, CLI write verbs, section 6); A2 and A4 future. Parts that belong to A2 and A4 (automatic answers, circuit breaker, spend cap, several machines) are future. Where an existing seam is named, it was found in the code on main at bde606294.

## 1. Identity

- Module name: `assistant`. Code: `src/assistant/`, Desktop view `apps/desktop/src/assistant/`, Shell command `src/commands/assistant.ts`.
- CLI, shipped in A0-A1: `keryx assistant start|stop|status|pending|revoke <id>`, `keryx assistant telegram set-token|set-chat`.
- CLI, added in flow 541 (section 6.6): `keryx assistant config set|set-chat-model|show`, `keryx assistant telegram set-users|set-topic`, `keryx assistant rights show|set`.
- CLI, A2: `keryx assistant reset-breaker`.
- One decider process per machine. Data directory: `<keryx-global-dir>/assistant/` (the user-global keryx directory that already holds `remote/`; `keryxConfigDir()` in code).
- Chat agent (A3, implemented in flow 541): ACP profile `assistant` (`keryx acp --profile assistant`), workspace `~/.keryx/assistant`. The workspace is not the decider's data directory and holds none of its files.

## 2. Storage

```text
<keryx-global-dir>/assistant/
  state/             durable request rows and the breaker state (format chosen in plan task A0.2)
  rights.json        the rights file; written only by the operator (section 4)
  config.json        telegram topic, deadlines, breaker limits
  journal/           local copy of what was written to src/decisions
```

The assistant process opens `rights.json` read-only and has no tool that writes it. The file mode is `0444`, and the process checks on every read that no write bit is set, refusing to answer otherwise. Limit, stated honestly: the process runs as the operator's own user, so the mode check stops accidents and a model-driven write through the assistant's own tools, not a deliberate `chmod` by code running as the same user. A separate user or an immutable flag is the stronger option and is task A1.3's open choice.

The operator-side writer is `keryx assistant rights set` (section 6.6), called by the Desktop rights editor. It runs as the operator's own command, not inside the assistant process, and the assistant's tools never call it.

The chat agent's workspace is a separate tree:

```text
~/.keryx/assistant/   root of the assistant chat session; created on demand; shell and file tools are bound to it
```

## 3. Request pipeline

```text
request raised -> AnswerProvider.consider(request)
  1 classify          -> class | unknown
  2 floor check       -> if class in floor or unknown: escalate
  3 rights lookup     -> never | suggest-only | answer
  4 breaker, cap     -> if tripped or over cap: escalate
  5 model proposes    -> { answer, reason, confidence }   (tier light, then standard)
  6 code decides      -> answer only if rights = answer and proposal is within the class's allowed answers
  7 re-check state    -> if session state changed since raise: drop and ask again
  8 deliver           -> send answer, write journal
  otherwise           -> escalate to the operator with the proposal as suggestion
```

`AnswerProvider` returns `answer | escalate`. Unavailability, a timeout, an exception, or a cap return `escalate`.

### 3.1 Request classes

| Class | Examples | Floor |
|---|---|---|
| `read-only-tool` | read, search, list | no |
| `project-write` | edit or create files in the project | no |
| `project-shell` | shell command inside the project, non-destructive | no |
| `question-clarify` | `_keryx/ask_user` with a bounded set of options | no |
| `review-confirm` | review confirmation prompts | no |
| `agent-launch-unbounded` | agent launch outside Keryx limits | yes |
| `publish` | push, release, merge, post externally | yes |
| `destructive` | delete, reset, force, drop | yes |
| `escalated-by-permission-layer` | any request `permissionIsEscalated` flags | yes |
| `self-request` | request raised by the assistant | yes |
| `unknown` | anything the classifier cannot place | yes |

The class names above are the spec's; the classifier is built in task A1.2 from the existing permission reason codes in `src/acp/permission.ts`.

### 3.2 What the model sees

Kind, tool name, arguments, project name, session name, and the stated reason. It does not see the asking agent's reasoning, earlier messages, or other requests. Text from the request is wrapped as untrusted data in the prompt.

## 4. Rights file

```json
{
  "version": 1,
  "revision": 3,
  "default": "suggest-only",
  "classes": { "read-only-tool": "answer", "project-write": "suggest-only" },
  "projects": { "<project-path>": { "project-shell": "never" } },
  "breaker": { "consecutive": 3, "flood": 20 },
  "deadlineSeconds": 120
}
```

- Classes in the floor accept only `never` or `suggest-only`; a file that sets one to `answer`, or that sets `"default": "answer"`, is rejected at load and the assistant refuses to start.
- In phases A0-A1 the value `answer` is loaded and validated but treated as `suggest-only`: nothing is answered without a button press. Automatic answering starts in A2.
- `version` is the schema version and stays 1. `revision` is the operator-facing counter: optional, a positive whole number, set by `keryx assistant rights set`. The `rightsVersion` recorded in every journal record is derived from the file's content hash, so a record names the exact file it was decided under.
- The assistant cannot write this file. Its own tools do not include a write to it.
- `keryx assistant rights set` (flow 541) reads the whole file as JSON on standard input, validates it with the loader's floor rules, refuses a floor class or default set to `answer` by naming the class and writes nothing, and otherwise writes the file with no write bit (mode `0444`) and a `revision` one above the previous file's (any `revision` in the input, valid or not, is replaced). A write that fails the read-back after the rename reports `Rights written but not verified` instead of `Nothing was written`, and a success tells the operator to restart an assistant started before the upgrade, because its loader refuses the `revision` key. `keryx assistant rights show [--json]` prints the current file.
- `rights set --expected-revision <n>` (added in 0.3.3, review r1 F-011) makes the write conditional: `n` is the revision the caller read (0 for no file, or one with no `revision`). Inside the writer's lock, a file at another revision is refused with `Rights not saved (stale): …`, exit 1, and nothing is written, so a save from a stale read never replaces another editor's change. Without the flag the file is replaced whatever its revision, as before. The Desktop rights editor always passes the revision it loaded.

## 5. Telegram contract

- One bot per machine; one shared supergroup; one topic per machine named `<host> assistant`.
- Topic checked before each send with a probe that confirms the returned `message_thread_id`; the topic id is read again from state on every send, never cached.
- Escalation message, in this order: the request in one line; project and session; the reason for escalation; the suggested answer with its reason; buttons.
- Callback data: `ast:<verb>:<requestId>`, at most 64 bytes in total, so `requestId` is at most 40 bytes. Verbs: `allow`, `deny`, and `other`, which opens a reply in the topic whose text becomes the operator's own answer.
- A button press is handled only when the request row is `pending`, the chat matches, and the user passes the single allow-check. That check tests both the sender id and the chat id and denies when its config is missing.
- A send failure sets the row `undelivered`; a deadline (`deadlineSeconds`) sets the row `dropped`. In both cases the request is not answered; it stays with the other channels.
- Rate: one budget per chat with a priority lane for escalations and a background lane for status.
- Corporate networks: the bot connection uses long polling only and needs no inbound endpoint. It honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, and trusts extra root certificates from `NODE_EXTRA_CA_CERTS` or the system store, because a TLS-inspecting proxy re-signs `api.telegram.org`. Errors are classified as `proxy-blocked` (the proxy refused or returned a block page), `tls-untrusted` (certificate chain not trusted, with the issuer named), `token-invalid` (Telegram answered 401) or `network-down`; each names the host that failed. No code path tunnels around or disables the proxy; if the proxy blocks the host, the fix is an allow rule or a trusted certificate, and the assistant says so.
- Voice replies: not in scope for A0-A2.

### 5.1 Files created by phase A1 (Telegram and journal)

Added in 0.1.4 to record what flow 540 task T7 built; no requirement above changed.

- `<assistant dir>/bot-token`: the assistant's own bot token, owner-only. It is never the serve-side hub's `remote/bot-token`.
- `<assistant dir>/config.json`, `telegram` block: `chatId`, `allowedUserIds`, `topicName` (default `<hostname> assistant`). Without `chatId` and `allowedUserIds`, or without the token file, the assistant stays idle on Telegram and `status` shows `telegram: not-configured`.
- `<assistant dir>/telegram-poller.lock`: the assistant's own `getUpdates` lock. The hub's `remote/poller.lock` is never read or written.
- `<assistant dir>/inbox/<id>.escalation.json`: the posted message id, topic id and the text as sent, kept beside the row. It is a separate file so the request and resolution formats do not change.
- `<assistant dir>/journal/decisions.jsonl`: the assistant's own append-only decision journal (records of `AssistantDecision` plus session, project and class, and revocation records). Mirroring into `src/decisions` is deferred.
- The assistant topic record lives in the shared service-topics file, `<keryx-global-dir>/remote/service-topics.json`, written through `ServiceTopics` under the topic's name (the hub's file, not a file of the assistant's own), and is read again on every send. The probe is `sendChatAction` with `messageThreadId`; a refusal that names the topic makes the assistant forget the id, create the topic again and retry once.
- Source: `src/assistant/telegram-config.ts`, `telegram-topic.ts`, `telegram-lock.ts`, `escalation.ts`, `callbacks.ts`, `journal.ts`; wired into `process.ts`.

### 5.2 Known gaps after A0-A1

Stated so the package does not claim more than the code does.

- Automatic answers are not enabled. `answer` in the rights file is loaded and validated but treated as `suggest-only`; nothing is answered without a button press (A2).
- The stale-state reference (`sessionStateRef`) is minted by the session but compared only through the race abort: the answer is dropped when the session's own race has already ended, not by comparing the reference to the live session state.
- The assistant topic record is stored in the hub's shared service-topics file (`remote/service-topics.json`), not in a file of the assistant's own.
- Mirroring the assistant journal into `src/decisions` is deferred; R16 is met by the assistant's own `journal/decisions.jsonl`.
- `keryx assistant telegram` config is read per press, not cached, so a config change applies to the next press and a missing or unreadable config denies it.
- This list describes A0-A1 as shipped. Flow 541 has since added the Desktop chat, the Settings tab and the rights editor (section 6); the Desktop panel's session list and pending requests are now the chat's side section.
- Tests were not run locally for this revision; they run in CI.

## 6. Chat agent and settings (A3, implemented in flow 541)

Implemented in flow 541. Decided by the operator on 2026-12-15; the decisions are listed in the implementation plan.

### 6.1 Session

- `keryx acp --profile assistant` resolves to the `shell` profile's behaviour plus the assistant roster and a pinned root. It is not a third profile branch through the ACP server.
- The root is `~/.keryx/assistant`, created when missing, and stays the root when a parent directory is a git repository. Both the TypeScript root resolution (`session/paths.ts` and `lib/contained-path.ts`) and the Desktop Rust side respect the pin. The workspace and its parent `~/.keryx` are owner-only, and the workspace path is absolute even for a relative `KERYX_HOME`. In the assistant profile `_keryx/hub_sessions`, `_keryx/hub_session_pull` and `_keryx/routing/get|set` use the workspace and ignore the client's `cwd` (owner decision, flow 542, r1 F-052); the `shell` profile keeps the client's project.
- The session sees every project and live session and keeps the full shell roster, including the unconfined `shell_exec`, under the session's permission mode (operator decision in review round 1, R21). It may act outside its workspace and on project files: `ask` asks for each such action, `trust` lifts approval for non-destructive ones, `auto` for all. `project_session_send` is how it acts through a project's own session; it is not the only way it can change a project.
- The chat has its own model: `chat.provider` and `chat.model` of the assistant config when both are set, the shell's current selection otherwise. A model picked in the chat is saved to those keys and never to the shell's saved provider and model.
- The keys are read again for every new chat session (`session/new`), so a save in Settings → Assistant or with `keryx assistant config set-chat-model <provider> <model>` (the paired write; `config set chat.provider` or `config set chat.model` alone is refused) applies to the next New chat of the running process, with no restart; a session already open keeps its model. A model picked in the chat carries over to the next session of the same process until a later save of the keys replaces it, also when the pick could not be saved.
- The chat's selection keeps no endpoint of its own: it runs on the endpoint keryx shell saved for that provider, its `baseUrls` entry, else the saved `baseUrl` when the shell's saved provider is the same one (the rule `src/commands/review-desk-provider.ts` applies). A `--base-url` flag wins.

### 6.2 Tools

| Tool | Reads or writes | Source | Approval |
|---|---|---|---|
| `projects_list` | reads | project registry (`src/lib/project-registry.ts`) | no |
| `sessions_list` | reads | live session feed (`src/assistant/session-feed.ts`), with the sources it covers | no |
| `project_session_send {project, text, newSession?}` | sends | client request `_keryx/assistant/send_to_project` | yes, under the session's permission mode |

A `shell` profile session does not get these tools.

`sessions_list` results are marked untrusted (owner decision 2026-12-16, r1 F-082): session names are other processes' text, so a `project_session_send` later in the same turn asks even under `trust` and `auto`. `project_session_send` text is marked "From the assistant" on the project session's user row, live and after a reload, and never sets that session's title (owner decision 2026-12-16, r1 F-024). Its approval is a tool call of ACP kind `other`, worded by Desktop as a send to a project.

`project_session_send` sends the client request only after an allow. Desktop opens or focuses that project's window, opening it when closed, and submits the text to its session. A denied approval, a client that did not advertise the send-to-project capability, or a project that cannot be opened sends nothing and returns a tool error naming the cause. A client without the capability gets an error that names Desktop.

Desktop delivery (`apps/desktop/src/assistant/sendToProject.ts`, `useAssistantDeliveries.ts`, `src-tauri/src/assistant_chat.rs`):

- Desktop's host answers keryx itself, once per request id, whichever view drives the chat: `{opened: true, sessionId, queued?: true, paused?: true}` or `{opened: false, reason}`. The reason starts with one of these words: `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`, `cancelled`, `closed`, `timeout`; each one means nothing was sent. `cancelled` is a send keryx withdrew (`$/cancel_request`: a stopped turn, or keryx's own wait running out) before a session took the text. The answer is final: a queued text that its view drops later (the view or session closed first) is not reported again.
- If the project's session is busy (a turn, a command such as `/compact`, or a load holds its turn slot), the text goes into that session's composer queue and is sent once the session is free; the answer is `opened` with `queued: true`. When that queue is paused, the answer also carries `paused: true`: the text is sent only when the operator resumes that project's queue, and keryx's tool result says so. Otherwise the session takes it as a prompt at once.
- Deliveries for one project view are taken one at a time, oldest first. At most 16 may wait for one view; beyond that the answer is `queue-full`.
- Desktop bounds the open: a project that has not opened (or come forward) within 30 s is answered `open-failed`, and nothing is queued for it. It then waits 45 s for the project's session to take the text, then answers `timeout`. A text the session took is waited for up to a further 120 s for its report; when that report does not come, or the view closes first, the answer is a JSON-RPC error (code -32000) whose message says whether the text was sent is unknown, never that nothing was sent.
- keryx's wait is derived from Desktop's bound (owner decision 2026-12-16, r1 F-034). Every start answer of Desktop's host carries that bound, the open plus the wait for a session (75 s), and the chat's client states it at `initialize` as `clientCapabilities._meta.keryx.assistantSendToProjectAnswerMs`. keryx waits that long plus 5 s (at most 10 min plus 5 s); a client that states no bound gets 60 s. Past its wait the tool reports that whether the text reached a session is unknown, and tells the model to check `sessions_list` before sending again.
- A late answer is never dropped (owner decision 2026-12-16, r1 F-034). When Desktop answers a send after keryx stopped waiting for it (its wait ran out, or the operator stopped the turn, whether or not a view had taken the text), keryx writes a system note in the assistant chat: the session the text reached after all, why nothing was sent, or that the outcome stays unknown. A note is also written when the operator stopped the turn before any view took the text: a late `cancelled`. The note is shown to the operator only; the model never sees it. It is also logged to keryx's stderr.

### 6.3 Approval relay

```text
chat session raises an approval
  -> chat card (the ACP approval race, as today)
  -> relay leg: inbox row with asker "assistant-chat"
       assistant process running and reporting its Telegram loop active:
         class self-request (floor) -> post to the assistant topic verbatim, no model call
       otherwise:
         leg resolves "unavailable" at once; only the chat card remains
answer in either place -> one O_EXCL resolution file -> Telegram message shows the answered state
```

The relay waits for an answer in Telegram for at most `deadlineSeconds` from `config.json` (default 120, at most 3600; the same deadline as every other request). When it runs out, the relay leg says nothing and the chat card stays the only place to answer; the assistant closes the row `dropped` with reason `deadline-passed`, journals it, and edits the Telegram message to "Expired" without buttons. A press after the deadline is not an answer. The deadline never allows or denies anything.

The running assistant reads `deadlineSeconds` again on every request, press and poll, as a session does when it asks, so `config set deadlineSeconds` holds without a restart. The asking session stamps the deadline it waits with on the request (`deadlineMs`), and the assistant posts and judges the row by the shorter of that and the value config.json holds now; the escalation record keeps the deadline the row was posted with. So a raise between the ask and the post, or after the post, never posts or answers a row whose session already stopped waiting, and a lower value holds at once. A request written before the field is judged by the value read at the post, as before.

"Running" means the process reports its own Telegram loop `active` in `<assistant dir>/telegram-state.json` (written by that process, keyed by its pid). A token or chat saved after the start is picked up on the next poll with no restart; until then, and while the loop's lock is held elsewhere or Telegram reports a conflict, the relay is unavailable and the chat card alone decides.

When the chat closes a row, the assistant edits the Telegram message into its final state once. Telegram's "message is not modified" counts as done; any other refusal (message, topic or access gone) ends it; a network, server or rate-limit failure is retried with a doubling backoff, at most five times in all across restarts. The outcome is kept on the escalation record (`closedAt`, `closeOutcome`), and a press that closes the message marks it the same way, so no restart edits it again.

The assistant never answers a relayed request, under any rights file. With the process stopped the assistant records no allow and no deny for it. The chat agent's approvals go only through the assistant's own bot, never the `keryx serve` bot.

### 6.4 Desktop chat

- One assistant chat per app, in its own ACP process apart from project sessions: a dedicated bridge channel or webview, whichever is smaller; the implementing task records the choice. It is never registered as a project and never shown in the projects rail.
- The view reuses the transcript, composer and approval components, not the project-bound session view. The former read-only status becomes a side section: process, sessions, pending.
- The bottom sidebar item "Assistant" shows `BrandMark` (the `keryx-mark` asset, swappable later); the command palette entry follows. The welcome screen has an entry point in its footer.
- The chat is a singleton. The window that opens it takes it over; any other window showing it says it is open elsewhere and offers "Use here", which takes it back on the same session with no new process. A view that lost the chat keeps its composer queue and sends none of it; when it connects again (Use here, Restart, opening the view again) the queue comes back paused, and the operator resumes it or sends one item now.
- The session launches with the bundled keryx. A usage error on `--profile assistant` (a bundled keryx too old to know the profile) shows "Update keryx" with a "Check again" action in the assistant view, never the project fatal error. When the agent process exits, the view shows the error with a Restart action that starts exactly one new process.
- Switching projects keeps the same session id and transcript; a running turn and a pending approval card survive the switch.
- New chat asks for confirmation when the chat has messages and starts without asking when it is empty; messages still queued move to the new chat, paused (Resume queue sends them, or delete them). The side section's status block is headed "Background assistant" and points to Settings → Assistant.

### 6.5 Settings, Assistant tab

- Present in both call sites of the Settings view (project window and welcome screen) and loads without a project connection.
- Shows: process status with start and stop; the assistant's own Telegram bot (token as set or not set, from `tokenSet` in `status --json`; chat id, allowed users, topic name, the last connection error class: `token-invalid`, `proxy-blocked`, `tls-untrusted`, `network-down`); model tiers and deadline; the chat's own provider and model (`chat.provider`, `chat.model`); the rights editor. Fields are prefilled from `keryx assistant config show --json` and `rights show --json`.
- Every write goes through a CLI verb of section 6.6, called by a Desktop Rust command that has a `dev/bridge.ts` mirror. The bot token travels on standard input only and is never shown.
- After a save the tab re-reads and shows the saved values. A refused save shows an inline error naming the field or class and keeps the previous values on screen.
- A save refused because the settings changed elsewhere since the tab read them (another window, the CLI, the chat's own model switch) writes nothing and keeps the operator's unsaved edits: the newly read saved values are shown beside them as "Saved elsewhere: …", fields the operator did not edit take the newly read values, and the message is said at section level. A second Save writes the operator's values over the newly read ones, on purpose. Every section's write is checked by keryx inside its write lock against what the tab read: the rights (`--expected-revision`), the chat model (`--expected-provider`/`--expected-model`), and, added in 0.3.3 (review r1 F-011), the Telegram chat, users and topic (`--expected-chat`/`--expected-users`, `--expected-users`, `--expected-topic`) and the tiers and deadline (`config set --expected`). No section re-reads before it writes: a check before the write cannot see a change that lands between that read and the write.

### 6.6 CLI write verbs

| Verb | Writes | Input | Refuses |
|---|---|---|---|
| `keryx assistant config set <key> <value> [--expected <value>]` | `config.json` | key (`deadlineSeconds`, `tiers.triage`, `tiers.judgement`, `telegram.topicName`) and value; optionally the value the caller read | an unknown key (`chat.provider` and `chat.model` included: a lone chat key is refused with a hint to `set-chat-model`) or an invalid value, with a named error; with `--expected`, a stored value that differs, as `Not saved (stale): …`; the file is left unchanged |
| `keryx assistant config set-chat-model <provider> <model> [--expected-provider <p> --expected-model <m>]` | `config.json`, `chat.provider` and `chat.model` in one locked edit | the pair (`""`: not chosen); optionally the pair the caller read | an invalid pair (a name the validator refuses, a model without a provider), with a named error; with the expected pair, a stored pair that differs, as `Not saved (stale): …`; neither key is written |
| `keryx assistant config show [--json]` | nothing | none | none; a file the loader refuses exits 1, an unreadable one 2 |
| `keryx assistant telegram set-token` | the owner-only token file | the token on standard input only, or a prompt without echo; no argument | any argument, without echoing it |
| `keryx assistant telegram set-chat <chatId> <allowedUserId,...> [--expected-chat <id> --expected-users <list>]` | `config.json`, `telegram.chatId` and `telegram.allowedUserIds` | chat id and comma-separated user ids; optionally the chat and users the caller read (both or neither) | a non-integer id, or a user id that is not positive; with the expected values, a stored chat or user list that differs, as `Not saved (stale): …`, and nothing is written |
| `keryx assistant telegram set-users <allowedUserId,...> [--expected-users <list>]` | `config.json`, `telegram.allowedUserIds` | comma-separated user ids; optionally the list the caller read | an invalid value, with a named error; with `--expected-users`, a stored list that differs, as `Not saved (stale): …`; the file is left unchanged |
| `keryx assistant telegram set-topic "<topic name>" [--expected-topic <name>]` | `config.json`, `telegram.topicName` | topic name; optionally the name the caller read | an invalid value, with a named error; with `--expected-topic`, a stored name that differs, as `Not saved (stale): …`; the file is left unchanged |
| `keryx assistant rights show [--json]` | nothing | none | none; a file the loader refuses exits 1, an unreadable one 2 |
| `keryx assistant rights set [--expected-revision <n>]` | `rights.json` | JSON on standard input (`< rights.json`); optionally the revision the caller read | a floor class or the default set to `answer`, naming the class (section 4); with `--expected-revision`, a file at another revision, as `Rights not saved (stale): …` |

`config set` validates through the existing config loader. The expected-value flags (added in 0.3.3, review r1 F-011) take the values as `config show` prints them, the defaults included when the file does not set a key: an empty value (`--flag=`) is "not set", user ids are a comma list, a deadline a whole number. keryx compares them with the stored values inside the config write lock and refuses a moved one with `(stale)` in the message and exit 1, writing nothing; a flag with no value or one it cannot read is refused before anything is written. Without the flags a write is unconditional, as before. `keryx assistant status --json` also carries `tokenSet` (true when the bot token file holds a usable token; never the token) and `chatId` (the Telegram chat id saved in `config.json`, from the moment it is saved, before the token too; `null` when none is saved), which the plain-text `status` shows as `Telegram chat: <id>`. The exact argument shapes are documented in `docs/docs/cli-reference.md`.

`chat.provider` and `chat.model` hold the provider and model of the assistant's own chat session, chosen in Settings → Assistant: each a name of at most 200 characters with no spaces, an empty value meaning not chosen. They are one choice, and `config set chat.provider` or `config set chat.model` alone is refused with a hint to `config set-chat-model` (owner decision 2026-12-16, review r2 F-014, F-032); Settings → Assistant never saves a provider without a model, and the Desktop write path takes the pair only through `set-chat-model` (the Rust command's `ConfigSet` takes any key, but keryx refuses the lone chat keys, and the `dev/bridge.ts` mirror refuses a lone key in keryx's words). Settings → Assistant writes them with `config set-chat-model` (added in 0.3.3, review r2 F-018), one locked edit over the pair it read, so a New chat never reads one key of the new pair beside one of the old, and a pair the chat switched to meanwhile is refused instead of half-overwritten. That verb's success message says the pair applies immediately, from the chat's next new session. `config show --json` prints them as `config.chat: { provider, model }` (`null` when not chosen). They are the operator's choice for the chat session only: a model picked there never becomes the saved model of `keryx shell` or of project sessions, and the request decider still resolves its model from `tiers` (AC2 of flow 540).

## 7. Data contracts

The contracts below are inline in this version. Machine-readable `schemas/*.json` for the rights file, `AssistantRequest` and `AssistantDecision` are produced in task A0.2 and referenced from here when they exist.

`AssistantRequest`: `id`, `sessionId`, `project`, `class`, `kind`, `tool`, `args`, `reason`, `raisedAt`, `sessionStateRef`; optional `sessionName`, `asker` and `deadlineMs` (the deadline in ms the asking session waits with, a positive whole number, stamped when it asks).

`AssistantDecision`: `requestId`, `outcome` (`answered` | `escalated` | `dropped`), `answer`, `ruleMatched`, `rightsVersion`, `model`, `decidedBy` (`assistant` | `operator`), `decidedAt`.

An inbox request may carry `asker` (shipped in flow 541; `AssistantAsker`, `src/assistant/types.ts`). A request with asker `assistant-chat`, raised by a session of the `assistant` profile (`src/acp/assistant-leg.ts`), classifies as `self-request` (`src/assistant/classifier.ts`), a floor class. A request without `asker` is classified as before.

`decidedBy: assistant` is written through the `src/decisions` journal. The assistant cannot write `decidedBy: operator`; only a verified operator answer from Telegram, Desktop or Shell can.

## 8. Integration points (found on main, not verified to fit)

- Interception seam: the approval and choice calls in `src/remote/client.ts` (`askApproval`, `askChoice`) and the ACP prompts `session/request_permission` and `_keryx/ask_user` in `src/acp/server.ts` and `src/acp/ask-user.ts`. Child agents pass through `decideChildRequest` in `src/acp/child-channel-gate.ts`.
- Model tiers: `resolveRoutingDecision` in `src/harness/routing/resolver.ts` and `routingDigest` in `src/harness/routing/config.ts`.
- Sessions: `src/remote/registry.ts`, `src/acp/hub-sessions.ts`, the bus presence in `src/bus`.
- Spend: `src/governance/spend.ts`.
- Decisions: `src/decisions`.
- Desktop: `AcpClient` in `apps/desktop/src/acp/client.ts`, settings in `RoutingSettings.tsx`, panels registered through `sideSlots.ts`.
- Telegram: `src/remote/hub.ts`, `command-router.ts`, `service-topics.ts`. Whether service topics can host the assistant chat is an open question (plan task A0.1).
- Chat agent (flow 541): the `shell` profile in `src/acp`, the project registry `src/lib/project-registry.ts`, the session feed `src/assistant/session-feed.ts`, the Desktop Settings view `apps/desktop/src/shell/SettingsView.tsx` and the sidebar `BrandMark`.

## 9. Acceptance criteria

1. A session that opted in and raises a `read-only-tool` request under `answer` is answered by the assistant, and the journal has one record with `decidedBy: assistant`.
2. The same request under `suggest-only` produces one Telegram message with a suggested answer, no answer reaches the session until a button is pressed, and the journal records `decidedBy: operator`.
3. For each floor class, a rights file set to `answer` is rejected at load.
4. Stopping the assistant while a request is pending leaves the request with the operator. No allow and no deny is recorded for it.
5. A duplicate button press changes nothing.
6. A request whose session state changed before delivery is dropped and asked again.
7. After a restart, a pending request is shown again and can still be answered once.
8. Revoking an answer sets the record to revoked and shows it in Desktop and Shell.
9. The Desktop panel and `keryx assistant pending` show the same pending list for the same state.
10. With a spend cap of zero, every request is escalated.
11. The assistant chat session's root is its workspace, also under a git repository parent, and only it has the assistant tools.
12. `project_session_send` sends nothing without an allow, without the client capability, or when the project cannot be opened.
13. A chat-session approval is posted to the assistant topic without a model call and is never answered by the assistant; with the process stopped it resolves through the chat card alone.
14. Switching projects in Desktop keeps the same assistant session and transcript, with one assistant process.
15. The Settings tab loads without a project connection, and a refused save names the field or class and keeps the saved values.
16. `keryx assistant rights set` refuses a floor class set to `answer` and writes nothing; an accepted file has no write bit and a higher `revision`.

Verification for each criterion is the test named in the PRD requirement it covers. Mapping of specification criteria to the PRD requirements and tests:

| Criterion | Requirement | Test |
|---|---|---|
| 1 | R5, R16 | `src/assistant/answer-provider.test.ts` (A2), `audit-journal.test.ts` |
| 2 | R13, R14, R16 | `telegram-escalation.test.ts`, `audit-journal.test.ts` |
| 3 | R8, R11 | `never-auto-floor.test.ts`, `rights-file.test.ts` |
| 4 | R6 | `fail-open-to-human.test.ts` |
| 5 | R14 | `telegram-callbacks.test.ts` |
| 6 | R10 (in part, see 5.2) | `src/acp/assistant-leg.test.ts`, `telegram-escalation.test.ts` |
| 7 | R15 | `restart-recovery.test.ts` |
| 8 | R16 | `audit-journal.test.ts` |
| 9 | R17 | `src/commands/assistant.test.ts`, `apps/desktop/src/assistant/` |
| 10 | R3 | `spend-cap.test.ts` (A2) |
| 11 | R20, R21 | `src/acp/assistant-profile.test.ts`, `src/acp/assistant-tools.test.ts` |
| 12 | R21 | `src/acp/assistant-tools.test.ts`, `cargo test assistant` in `apps/desktop/src-tauri` |
| 13 | R22 | `src/assistant/chat-relay.test.ts` |
| 14 | R23 | `apps/desktop/src/assistant`, `apps/desktop/src/shell` |
| 15 | R24 | `apps/desktop/src/shell/SettingsView.dom.test.tsx`, `apps/desktop/src/assistant` |
| 16 | R25, R26 | `src/assistant/rights-write.test.ts`, `src/commands/assistant.test.ts` |

Criteria 1 and 10 need phase A2 and are not in flow 540; the flow's own criteria are in its `acceptance-criteria.md`. Criteria 11-16 are implemented in flow 541, whose `acceptance-criteria.md` is the binding list for that flow.
