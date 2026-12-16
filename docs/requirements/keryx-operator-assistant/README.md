# Keryx Operator Assistant
Version: 0.3.1

**Status: A0-A1 implemented (flow 540, PR 1529); A3 implemented (flow 541); A2 and A4 future.** Suggest-only operation through Telegram, the read-only Shell surface, the assistant's own journal, the Desktop assistant chat (a full agent above projects) and the Assistant tab in the global Settings with its CLI write verbs are in the code (R17, R18, R20-R26). A3 was reshaped by the operator on 2026-12-15. Automatic answers (A2) and several machines (A4) are `future`. Limits of what shipped are listed in the specification, section "Known gaps after A0-A1".

## Purpose

A persistent assistant agent that lives outside any one session. The operator configures it once (model tier, rights, channel). It sees every Keryx session on its machine, answers the clarifying questions and routine approvals that sessions raise when the operator's rights allow it, and sends everything else to the operator in Telegram with a short explanation. It has its own chat and settings in Keryx Desktop, a `/assistant` entry in Keryx Shell, and one Telegram topic per machine.

The assistant has two roles under one brand. The decider answers and escalates requests; it is not a session and carries no task context of the sessions it serves. The chat agent (from A3) is an ordinary agent session in Desktop with its own workspace and its own approvals; it sees every project and live session and acts in a project by sending a message to that project's session through Desktop. The decider never receives the chat.

## Document index

| File | Content |
|---|---|
| [prd.md](prd.md) | Problem, goal, users, requirements R1-R26 with status and verification fields, release and outcome criteria, risks, recommendation |
| [specification.md](specification.md) | Identity, storage, config and rights file, request pipeline, Telegram contract, chat agent, data contracts, integration points, acceptance criteria |
| [implementation-plan.md](implementation-plan.md) | Phases A0-A4, tasks, dependencies, open decisions, operator decisions of 2026-12-15 |

## Scope

- One assistant process per machine, started and stopped from Desktop and from the CLI.
- Interception of session approval requests and agent questions before they reach a human.
- A rights policy with a hard floor of request classes that are never answered automatically.
- Escalation to the operator through a Telegram topic, with a short explanation and a suggested answer.
- A decision journal entry for every answer, with one-step revoke.
- A Desktop assistant chat (a full agent above projects, from the sidebar's Keryx mark) and an Assistant tab in the global Settings for process, Telegram, config and rights.
- A Shell `/assistant` read-only view and CLI verbs for every setting; R18 lists which capability has which surface.

## Non-goals

- The decider running tasks or writing code. It answers requests; it does not start work.
- Confining the chat agent to its workspace. It keeps the full shell roster under the session's permission mode and may act on project files; sending a message to a project's session through Desktop is its way to act through that session, with an approval per send (R21, operator decision in review round 1).
- Headless project sessions started without Desktop. Acting in a project works while Desktop is open.
- A chat with the assistant agent inside `keryx shell` (R18 states why).
- Replacing the permission modes of a session. `ask`, `trust` and `auto` keep their meaning.
- A hosted or shared assistant across machines. Each machine has its own.
- Answering requests of a session the assistant cannot identify.

## Related modules

- [keryx-telegram-transport](../keryx-telegram-transport/README.md), [keryx-telegram-permissions](../keryx-telegram-permissions/prd.md), [keryx-remote-entry](../keryx-remote-entry/README.md), [keryx-desktop-telegram](../keryx-desktop-telegram/README.md): the Telegram path and its policies.
- `src/decisions`: the journal that records who decided.
- `src/harness/routing`: the model tiers (`light`, `standard`, `deep`) the assistant resolves through.
- `src/governance`: spend caps.
- `src/acp`: the `shell` profile the chat agent builds on, and the approval race its relay joins.
- `src/lib/project-registry.ts`: the project list the chat agent reads.
