# ADR-0002: The assistant daemon hosts the assistant chat (the assistant service)

- **Status:** Accepted for slice 1 (2026-12-20), behind `KERYX_ASSISTANT_SERVICE=1`, off by default. Decisions 1–4 are
  provisional: they hold for slice 1 and are reviewed before the flag turns on by default.
- **Scope:** `src/acp/assistant-service.ts`, `src/assistant/service-state.ts`, `src/assistant/process.ts` (`chatHost`),
  `src/assistant/callbacks.ts` (`chatService`), `src/acp/server.ts` (service turns are unwatched),
  `src/commands/assistant.ts` (`assistantServiceHost`), `src/commands/acp.ts` (the Desktop guard)
- **Relates to:** assistant v2 PRD P3 (AV-3.1–3.6), Q1 (B′ picked by the owner, 2026-12-20),
  `docs/requirements/assistant-v2/spike-b-daemon-session.md`

## Context

The assistant chat is `keryx acp --profile assistant`, and only Keryx Desktop starts it. With Desktop closed, a
Telegram message is refused ("is not open in Keryx Desktop"), and nothing can ask the owner a question or an approval
on the chat's behalf. Spike B showed the daemon can host the chat; Q1 picked B′, where the daemon runs the
**unchanged** ACP server as a child process instead of in its own process, so a crash in a turn cannot take Telegram
polling down with it.

## Decision

### Shape

- With `KERYX_ASSISTANT_SERVICE=1`, `keryx assistant` (the daemon) starts `keryx acp --profile assistant` as a child
  and is its only ACP client over the child's stdio. The daemon module stays free of ACP code: it gets an injected
  `chatHost` (`RunAssistantOptions.chatHost`), which `keryx assistant run` fills in from `assistantServiceHost`.
- The service handshakes each child with `initialize` (client capabilities `assistantIncoming`, `askUser` and
  `assistantService`), then `session/load` of the kept session id, falling back to `session/new`.
- State on disk, in `<config>/assistant/`:
  - `service.json`: the service pid and its child (pid, state, restarts, last exit). Written on every change,
    removed on a clean stop.
  - `service-chat.json`: the session id, the turn queue and the turn running now.
- Telegram messages reach the child through the existing chat inbox and the chat bridge (`_keryx/assistant/incoming`).
  The service accepts each one into its queue and runs one `session/prompt` at a time.
- While the child is down, Telegram polling keeps running. `callbacks.ts` queues a message into the inbox instead of
  refusing it (`chatService`), and the restarted child drains it (the inbox's 10-minute TTL applies).
- A crash restarts the child after a backoff of 1 s, 2 s, 5 s, 10 s, then 30 s. A child that ran for 60 s or longer
  restarts after 1 s again.
- The chat's questions and approvals use the existing relay leg (`assistant-leg.ts`). With no Desktop attached, the
  service leaves them open, so the Telegram card is the one that answers them.
- History and model survive a restart because `session/load` replays the stored session and restores its recorded
  model.

### Provisional decisions

1. **A turn interrupted by a restart is dropped, and the owner is told in Telegram.** The service records the running
   turn before sending it (at most once). A child crash, or a daemon that stopped mid-turn, leaves that record. The
   next start posts "The assistant restarted while it was working on …; send it again if you still need it" and does
   not run the turn again. Re-running could repeat side effects (a confirmed tool call), so that needs the owner.
2. **An unanswered card in a turn the service started expires at the existing permission/question wait.** A prompt
   from a client that declares the `assistantService` capability may carry `_meta.keryx.unwatched`. The server then
   treats that turn as unwatched, like a project reply: `KERYX_ASSISTANT_PERMISSION_WAIT_SEC` (default 5 min)
   declines it, and the Telegram card closes as expired. Without the capability, the mark is ignored.
3. **The chat Desktop spawns does not run while the service is on.** A `keryx acp --profile assistant` whose parent is
   not the live service named in `service.json` refuses to open a session, and stays out of the chat
   inbox. The service child is recognized by its parent pid, or by `KERYX_ASSISTANT_SERVICE_PARENT`, which survives
   the CLI's own re-exec. In the other direction, the service does not start its child while a live Desktop chat
   listener holds `chat-listener.json`; it waits in the `waiting-for-desktop-chat` state.
4. **Project work while Desktop is closed is out of scope for slice 1.** The chat answers what its own tools answer.
   A project session still needs Desktop (or the Hub machine).

### Slice 2: Desktop attach (not in this slice)

- `keryx assistant attach` proxies an ACP client (Desktop) to the service's child, which keeps running when Desktop
  closes. Desktop then starts `keryx assistant attach` instead of `keryx acp --profile assistant` while the service
  is on (`apps/desktop/src-tauri/src/assistant_chat.rs`).
- An attach must be allowed during a running turn (spike B: `server.ts` refuses a `session/load` of a busy session).
  Questions and approvals go to the attached client first and to Telegram as the fallback, as they do today.
- `service.json` then lists the attached clients, so `keryx assistant status` can show them.

## Consequences

- With the flag off, nothing changes. `chatHost` is not passed, no state files are written, and `serviceOwnsChat` is
  false because there is no `service.json`.
- With the flag on, the Desktop assistant chat shows the refusal instead of a chat until slice 2 lands. This slice is
  for Telegram-only use and testing.
- `keryx assistant run --dir <dir>` works with the service only when the folder is named `keryx`: the child finds its
  configuration through `XDG_DATA_HOME`, which is set to the folder's parent. Any other `--dir` logs why and keeps
  the chat in Desktop.
- A turn the service started that cannot be sent (`session-busy`, for example during a project reply) is put back at
  the head of the queue and retried after a second.

## Verification

- Unit tests: `src/acp/assistant-service.test.ts` (in-process chats: queue, crash, restart with model, stop mid-turn,
  open questions, busy retry, backoff, waiting for Desktop, expiry at the wait), `src/assistant/service-state.test.ts`,
  `src/acp/server-service-turn.test.ts`, `src/commands/assistant-service-host.test.ts`, and
  `src/acp/assistant-service-guard.process.test.ts` (a real `keryx acp` refusing while a service runs).
- Scenarios: `test/scenarios/assistant/service.scenario.test.ts` runs the daemon against the fake Bot API with a real
  child process and a replayed model. It covers a message answered with no Desktop, a question answered from
  Telegram, a question expiring at the wait, a child crash mid-question, and a daemon restart that keeps the session.
- Not verified: live Telegram, a real installed daemon under launchd, and voice messages through the service.
