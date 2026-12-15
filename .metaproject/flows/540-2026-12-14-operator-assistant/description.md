# Operator assistant: persistent per-machine agent that answers or escalates session requests

Status: draft
Source: user description (helyx-channel msg 317570, 2026-12-14)

Requirements package: `docs/requirements/keryx-operator-assistant/` (README, PRD, specification, implementation plan).

## Origin

- Запрос (дословно): «Я бы хотел в Keryx Desktop и, возможно, в Keryx Shell внедрить постоянного агента, помощника. ... если какая-то сессия, какой-то агент при выполнении задачи просит какой-то апрув, и я дал этому помощнику достаточные права, он бы мог делать это за меня ... у него был бы свой отдельный интерфейс в виде чата плюс каких-то настроек и он бы имел доступ ко всем сессиям Keryx».
- Эффект (формализация агента): запросы сессий (подтверждения, вопросы) сначала попадают к помощнику; он отвечает на разрешённые классы, остальное отправляет оператору в Telegram с пояснением и предложенным ответом; каждое решение в журнале.
- Как наблюдать (предложение агента): журнал решений за неделю в режиме suggest-only (доля принятых предложений без правки) и число подтверждений, дошедших до оператора за час работы сессий.

## Problem

Several sessions in several projects wait for the operator at once for routine approvals and clarifications. Only a client attached to the exact session can answer. The permission modes are per session and all-or-nothing, and the Telegram path delivers questions but has no one in front of it who can answer the routine ones.

## Expected Outcome

This flow delivers phases A0 and A1 of the package, including task A1.8 (the read-only slice of A3): a per-machine assistant process that intercepts requests of opted-in sessions, proposes an answer, and escalates every request to the operator in a Telegram topic with a suggested answer (suggest-only), with a rights file whose floor classes can never be set to automatic answering, a decision journal and revoke, and a read-only Desktop and Shell view of sessions and pending requests. Automatic answers (A2), the chat and settings panel (A3) and several machines (A4) follow in later flows.

## Outcome criteria

- After one week in suggest-only mode, the decision journal shows how many suggestions the operator accepted unchanged. Looked at in `src/decisions` records, once, a week after release.
- Approval prompts reaching the operator per session-hour. not measured — no baseline exists from before the assistant; the first suggest-only week becomes the baseline for the flow that opens automatic answers.

## Out of Scope

- Automatic answering (phase A2), the chat and settings panel (A3), several machines (A4).
- Any change to the permission modes of a session.
- Voice replies in the assistant topic.
