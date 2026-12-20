# Assistant v2: from working feature to dependable operator

Version: 0.1.0

## Status

**proposed — owner asked for the package on 2026-12-19; nothing implemented, no flow, no frozen criteria.**

The Desktop assistant and its Telegram daemon shipped in 0.6.7–0.6.9 (Desktop 0.4.7–0.4.8). A retrospective on
2026-12-19 found that most defects surfaced only in live runs, that one request lives in four places with four close
paths, that the safety model grew by allowlist patches, and that the assistant answers Telegram only while its
Desktop screen is open. This package turns that retrospective into a phased program (P0–P6). Each phase ships as a
series of small PRs into `main`, behind a flag where the behaviour changes.

## Goal

The assistant is the operator of everything Keryx runs on the machine, and is at least as good as the strongest
agent operators in the field:

- it works when no Desktop window is open;
- every request has one owner and one state, which every surface shows the same way;
- what it may do is decided by typed capabilities, not by parsing shell text;
- every release has passed scripted end-to-end scenarios and a short live checklist;
- from a phone the owner can review, approve, steer and get told when work is done;
- spend is visible and bounded.

## Reading order

1. [retrospective.md](retrospective.md) — what went wrong in v1 and what each lesson changes.
2. [prd.md](prd.md) — user stories and numbered, testable acceptance criteria (AV-*).
3. [specification.md](specification.md) — target architecture, phases P0–P6, migration, verification.
4. [open-questions.md](open-questions.md) — decisions the owner has to make before P3 and P4 start (Q1–Q5 decided).
5. [competitor-comparison.md](competitor-comparison.md) — dated feature-by-feature comparison (Q3); proposes moving AV-6.2 into P5.
6. [spike-a-daemon-agent.md](spike-a-daemon-agent.md), [spike-b-daemon-session.md](spike-b-daemon-session.md) — Q1 spikes; B′ picked.

## Phases at a glance

| Phase | Theme | Outcome |
|---|---|---|
| P0 | Release gate and live-run minors | No dead tags; the three known minors closed |
| P1 | Scenario gate | Scripted end-to-end scenarios in CI, live checklist per release |
| P2 | One request registry | One state machine and journal per request; surfaces subscribe |
| P3 | Assistant as a service | The agent loop runs in the daemon; Desktop and Telegram are clients |
| P4 | Capabilities, not allowlists | Typed tools for every action; shell audited |
| P5 | Phone-first operator | Diff and summary on cards, done notifications, daily digest |
| P6 | Memory, budget, errands | Owner preferences, spend limits, long-running errands |

P0 and P1 come first because without them every later phase repeats v1: defects found only live. P2 can start in
parallel with P1. P3 depends on P2. P4 can start after P1.

## Kept decisions (not reopened here)

- The narrow decider that answers other sessions' approvals stays separate and never sees the chat.
- An answer the owner relays through the assistant is confirmed on a card, never auto-approved.
- The chat keeps unconfined `shell_exec` under its permission mode (R21 as amended) — P4 adds audit, see
  open question Q2.
- Telegram roles split: the assistant is the operator with one general topic; the remote hub does direct work in one
  session. Package `telegram-roles-split` (branch `docs/telegram-roles-split`) is folded into P3 here.

## Related packages and code

- [keryx-operator-assistant](../keryx-operator-assistant/README.md) — v1 requirements R1–R26.
- `telegram-roles-split` — on branch `docs/telegram-roles-split`, not on `main`.
- [keryx-telegram-transport](../keryx-telegram-transport/README.md), [keryx-telegram-permissions](../keryx-telegram-permissions/prd.md),
  [keryx-remote-entry](../keryx-remote-entry/README.md).
- Code: `src/assistant/` (daemon, Telegram, rights, journal), `src/acp/assistant-*.ts` and `src/acp/client-requests.ts`
  (chat agent and request plumbing in `src/acp/server.ts`), `apps/desktop/src/assistant/` (screen, cards, chat).
- Docs: [assistant-chat](../../docs/guides/assistant-chat.md).
