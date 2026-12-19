# Retrospective: assistant v1 (2026-12-15 → 2026-12-19)

Scope: PR #1529 (read-only view) → #1542 (chat agent, two review rounds) → flow 542 follow-ups (72 items) → #1633
(drives sessions) → #1636 (five lanes: projects and model, answer cards, `keryx_query`, Telegram topics, review
fixes) → 0.6.7 → #1642 → #1643 (production readiness) → #1644 (stale card) → 0.6.8 (tag never published) → 0.6.9.

Each lesson names what it changes in this package.

## L1. Breadth before one end-to-end path

Capabilities were added in breadth; the full path "Telegram → assistant → project session → card → answer" was first
run live late, in a flow-close run on a real project. That run, and the ones after it, found what the test suites had
not:

- questions reached Telegram without option buttons;
- the assistant's answer was queued instead of answering the waiting card;
- after a tool blocked for two hours every later turn made zero model calls, and the error was shown only as a system
  note;
- the Assistant screen's Run did nothing;
- a question card stayed in the chat after its wait had been settled elsewhere (fixed after the production-readiness
  pass, in #1644).

The suites used an in-process fake Bot API and unit-level fakes. They proved logic, not interaction.

**Changes:** P1 (scenario gate) comes before any new capability; every phase's PRs name the scenario they add.

## L2. The Telegram architecture changed mid-build

Per-session topics owned by the assistant were built on 2026-12-18 and superseded on 2026-12-19 by the roles split
(assistant = operator with one general topic; remote hub = one session per topic). The overlap with the existing
`/remote-control` integration was discovered late.

**Changes:** P3 settles the transport once, with the roles split folded in, before more Telegram surface is added.

## L3. No single lifecycle for a request

One question or approval lives in the project session, the assistant chat, the Desktop card queue and Telegram.
Each surface closed it its own way: the project view handled `_keryx/telegram/decision {phase:"closed"}`, the
assistant chat did not, and the server had five close sites with their own copy of the logic until #1644 folded them
into one helper.

**Changes:** P2 — one registry, one state machine, one journal; surfaces subscribe and never settle on their own.

## L4. Safety grew by allowlist patches

What the assistant may run or allow was decided by parsing shell text against lists: git options, package scripts,
`cd`, remotes, keryx verbs, `KERYX_ANSWERABLE`. The history has a long tail of "allowlist …" and "keep … off the
answerable list" fixes. The fail-closed rule and typed tools with cards (`keryx_query`, operator cards) came last.

**Changes:** P4 — typed capabilities for every action; shell text parsing stops being the security boundary.

## L5. PRs too large to review well

#1636 merged five lanes. Review rounds produced dozens of findings; flow 542 alone triaged 72 follow-ups. The Desktop
React code first went unreviewed by the frontend lens because the stack was detected from the root `package.json`.

**Changes:** every phase is a series of small PRs into `main`, each with one scenario and one review.

## L6. Tag before a green check of that commit

`release.yml` runs the full check after the tag is pushed. A test whose worker could exit before being killed failed
the 0.6.8 run twice; the tag could not be moved, so 0.6.9 was cut instead. `workflow_dispatch` is absent from
`release.yml` on purpose (provenance must be readable off the tag), so the fix belongs before the tag, not after it.

**Changes:** P0 — a pre-tag gate and a flaky-test quarantine.

## L7. No evaluation of the model's behaviour

Nothing measured how the assistant behaves: a model duplicated a session's question as its own ask_user; cost bounds
and output budgets came only in the production-readiness pass.

**Changes:** P1 records model replies for scenarios; P6 adds budgets the owner sets.

## L8. The assistant lives only while its Desktop screen is open

The daemon relays Telegram, but the agent loop runs inside the Desktop chat (`keryx acp --profile assistant`). With
the screen closed, a Telegram message is refused: "The assistant chat is not open in Keryx Desktop … Nothing was
queued." (`src/assistant/callbacks.ts`). For a phone-first operator this is the main gap.

**Changes:** P3 — the agent loop moves into a process that outlives Desktop.

## What worked and is kept

- The narrow decider, separate from the chat, keeps prompt injection away from approvals of other sessions.
- Relayed owner answers are confirmed on a card.
- The production-readiness review plus a live run before release caught real defects.
- The runbook and the hardened docs.
