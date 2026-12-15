# Assistant chat agent: full agent above projects in Desktop, assistant settings tab

Status: formalized
Source: operator request in session, 2026-12-15, after reviewing the read-only Desktop Assistant view shipped by PR #1529 (flow 540, A0-A1)

## Problem

The operator assistant shipped in A0-A1 as a narrow "decider": it intercepts approvals of opted-in sessions and escalates them to Telegram with a suggested answer. In Desktop it is a read-only status page behind a bell icon ("Read-only. Chat, settings and rights editing arrive in a later phase."). There is no way to talk to the assistant, configure it, connect its Telegram bot, or edit its rights from Desktop: configuration is CLI-only and partly not settable at all (tiers, deadline, topic name).

The operator wants the assistant to be the product's "super agent": a full chat agent, like the chat of Kimi Code and similar tools, opened from the bottom of the Desktop sidebar under a Keryx mark, that sees every project and session on the machine and can act in them. Its settings, config, Telegram and rights belong in the global Settings, in an Assistant tab.

## Operator decisions (2026-12-15, recorded in journal.md)

1. The chat is a full agent.
2. It runs above projects: its own workspace (`~/.keryx/assistant`), sees all projects and sessions; it acts inside a project by starting or messaging that project's session through Desktop, not by editing the project's files itself.
3. Two roles, one brand: the chat agent is an ordinary agent session with its own approvals; the decider (R7-R9) stays narrow and never receives the chat.
4. Chat agent approvals go to the chat card and to Telegram through the assistant's own bot. The assistant process relays them verbatim, without a model proposal; when the process is stopped they stay in the chat card only.
5. Acting in a project goes through Desktop (visible in the UI, approval per send); it works while Desktop is open.
6. The Settings tab includes process, Telegram, config and the rights editor.
7. Sidebar icon: the existing `keryx-mark` asset for now (one asset, swappable for a mascot later).

## Expected Outcome

- Desktop sidebar bottom item "Assistant" with the Keryx mark opens a chat with the assistant agent. The chat is one machine-wide session that survives switching projects and is reachable from the welcome screen too. The former status (process, sessions, pending requests) is shown beside the chat.
- The chat agent runs as `keryx acp --profile assistant`: shell-profile behaviour, root pinned to its own workspace, plus tools to list projects, list live sessions, and send a message to a project session (through Desktop, approval-gated).
- Its approvals appear as chat cards and, when the assistant process runs with Telegram configured, as a message in the assistant's topic; an answer in either place resolves both, once.
- Global Settings has an Assistant tab, available from the welcome screen and from a project window without a project connection: start/stop and status, Telegram (bot token via stdin, chat id, allowed users, topic name, connection error class), tiers and deadline, and a rights editor that writes `rights.json` as the operator, refusing what the R8 floor forbids.
- The requirements package `docs/requirements/keryx-operator-assistant/` is updated to v0.3.0 with the new requirements and the reshaped A3.

## Outcome criteria

- not measured — no instrument for chat versus CLI usage exists; the operator judges after a week of use whether the Desktop chat replaced the CLI `keryx assistant` commands for daily work.

## Out of Scope

- A2 automatic answers, circuit breaker, spend cap (R3, R12) and the child-agent path.
- A4 several machines.
- Headless/background project sessions started without Desktop (operator chose the Desktop path).
- A drawn Keryx mascot asset (placeholder uses `keryx-mark.png`).
- Mirroring the assistant journal into `src/decisions`.
- A chat with the assistant agent inside `keryx shell`; Shell keeps the read-only `/assistant` view (R18 records why).
