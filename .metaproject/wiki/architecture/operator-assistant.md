---
Title: Operator Assistant
Version: 1.0.0
Type: architecture
Status: accepted
Summary: "The operator assistant is a background decider process that answers or escalates session requests through its own Telegram bot, plus a chat agent in Keryx Desktop that sees every project and acts in one by sending a message to its session. Automatic answers are not enabled."
---
# Operator Assistant

Describes:
  - src/assistant/**
  - src/acp/assistant-*.ts
  - src/acp/telegram-approval.ts
  - src/commands/assistant.ts
  - apps/desktop/src/assistant/**
  - apps/desktop/src-tauri/src/assistant_chat.rs

## Summary

The assistant has two parts under one name. The decider is a background process, one per machine, that receives the clarifying questions and approvals sessions raise, classifies them, and sends them to the operator in Telegram with a suggested answer. The chat agent is an ordinary agent session in Keryx Desktop (`keryx acp --profile assistant`) with its own workspace. It sees every project and live session and acts in a project by sending a message to that project's session through Desktop. The decider never receives the chat. Requirements and the full contract are in `docs/requirements/keryx-operator-assistant/` (`README.md`, `prd.md`, `specification.md`, `implementation-plan.md`).

## Details

### Decider process

- Started and stopped with `keryx assistant start|stop|status` (`src/commands/assistant.ts`, process in `src/assistant/process.ts`). Data directory: `<keryx-global-dir>/assistant/` (`paths.ts`). It holds `config.json`, `rights.json`, `inbox/` (one row per request), `journal/decisions.jsonl` and the Telegram files.
- Request pipeline (`classifier.ts`, `rights-policy.ts`, `answer-provider.ts`, `escalation.ts`): classify, check the floor, look up rights, check breaker and cap, let the model propose, let code decide, re-check session state, deliver. Unavailability, a timeout or an exception means escalate. Request classes in the floor (including `self-request`) and any unknown class are never answered automatically.
- Automatic answers (A2) are not enabled: `answer` in the rights file loads and validates but is treated as `suggest-only`. Nothing is answered without an operator button press.
- Rights file: `rights.json` has mode 0444, is opened read-only by the process, and is written only by `keryx assistant rights set` (`rights-write.ts`), never by an assistant tool. The mode check stops accidents and model-driven writes, not a deliberate `chmod` by the same user.
- Journal: every answer, press and revocation is appended to the assistant's own `journal/decisions.jsonl` (`journal.ts`). `keryx assistant revoke <id>` revokes.
- Telegram: its own bot token (`bot-token`), its own `getUpdates` lock (`telegram-lock.ts`) and its own topic named `<host> assistant`, stored in the assistant's own topic file. It is the only topic the assistant creates or posts in: a session's topic belongs to `keryx serve`, and a card about a session with a live topic there gets a link button (`hubSessionTopicUrl`, `src/remote/hub-topics.ts`, read-only). The sessions the chat drives are kept in `driven-sessions.json` for the digest and the cards. The sessions the chat *created* are a separate list, `created-sessions.json` (`created-sessions.ts`), written by the chat process when Desktop answers a send; their state is read from the session files each time. The session and project topics of earlier versions are closed once with the mark "(moved)" (`topic-migration.ts`). It is never the bot of `keryx serve`; see `architecture/remote-control.md`. Callback data is `ast:<verb>:<requestId>`. A press is handled only when the row is pending and the sender id and chat id pass the single allow check. It honours proxy and extra root certificates (`telegram-proxy.ts`).

### Settings writes

All settings go through CLI verbs (`config set`, `config set-chat-model`, `telegram set-chat|set-users|set-topic`, `rights set`); Desktop calls them from Settings, Assistant. Writes can be conditional: expected-value flags (`--expected`, `--expected-provider/--expected-model`, `--expected-chat`, `--expected-users`, `--expected-topic`, `--expected-revision`) are compared inside the write lock, and a moved value is refused as `Not saved (stale)` with nothing written. A lock is broken only when its holder process is dead on this host (`config-write.ts`, `rights-write.ts`).

### Chat agent

- Profile `assistant` is the `shell` profile plus the assistant roster and a pinned root, the workspace `~/.keryx/assistant` (`src/acp/assistant-workspace.ts`, `assistant-profile.test.ts`). It keeps the full shell roster under the session's permission mode.
- Tools (`src/acp/assistant-tools.ts`): `projects_list` and `sessions_list` read the project registry and the live session feed (`src/assistant/session-feed.ts`); `project_session_send {project, text, newSession?}` sends, with an approval. Results of `sessions_list` are marked untrusted, so a later send in the same turn asks even under `trust` and `auto`.
- Send path: after an allow, keryx issues the client request `_keryx/assistant/send_to_project`. Desktop serves it (`apps/desktop/src/assistant/sendToProject.ts`, `useAssistantDeliveries.ts`, `src-tauri/src/assistant_chat.rs`): it opens or focuses the project window and hands the text to its session, or queues it if the session is busy. The answer is `opened` or `opened: false` with a reason word (for example `open-failed`, `queue-full`, `timeout`); each reason means nothing was sent.
- Answer bound: the client states Desktop's bound at `initialize` as `clientCapabilities._meta.keryx.assistantSendToProjectAnswerMs`. keryx waits that long plus 5 s; without it, 60 s. Past the wait the tool says the outcome is unknown and tells the model to check `sessions_list` before sending again.
- Late delivery: an answer that arrives after keryx stopped waiting is written as a system note in the chat, shown to the operator only, and logged to stderr.
- Provenance: the sent text shows as "From the assistant" on the project session's user row and never sets that session's title.
- Approval relay (`src/acp/assistant-leg.ts`, `telegram-approval.ts`): an approval raised in the chat is also posted to the assistant topic as class `self-request`, verbatim, with no model call, but only when the assistant process is running with its Telegram loop active. Otherwise the chat card alone decides. The first answer from either place wins through one exclusive-create resolution file. The assistant never answers a relayed request. The deadline (`deadlineSeconds`, default 120) only expires the Telegram message.
- Model: the chat uses `chat.provider` and `chat.model` of the assistant config when both are set, otherwise the shell's current selection. They are written only as a pair by `keryx assistant config set-chat-model`; a lone key is refused. They are read again at each `session/new`, so a save applies to the next new chat without a restart. A model picked in the chat is saved to these keys, never to the shell's saved model.

## Known gaps

- Automatic answers (A2) are not enabled.
- Live checks on real Telegram: `docs/requirements/telegram-roles-split/live-verification-2026-12-23.md`. Still to run before the release: `docs/requirements/assistant-v2/before-release.md`.
- Hub session sync drops the "assistant" source mark on a stored copy of a project session.
- The model does not see the late-delivery note; only the operator does.
- Saving the chat model waits on the config lock inside the ACP handler. The wait is bounded.
- Several machines (A4) are future.

## Related

- `architecture/remote-control.md`: the `keryx serve` bot and poller. The assistant's bot is separate and is never that bot.
- `docs/requirements/keryx-operator-assistant/`: requirements, specification and plan.
