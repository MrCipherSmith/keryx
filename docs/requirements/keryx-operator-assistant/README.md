# Keryx Operator Assistant
Version: 0.2.0

**Status: A0-A1 implemented (flow 540, PR 1529); A2-A4 future.** Suggest-only operation through Telegram, the read-only Shell and Desktop surfaces and the assistant's own journal are in the code. Automatic answers (A2), the Desktop chat and settings (A3) and several machines (A4) are `future`. Limits of what shipped are listed in the specification, section "Known gaps after A0-A1".

## Purpose

A persistent assistant agent that lives outside any one session. The operator configures it once (model tier, rights, channel). It sees every Keryx session on its machine, answers the clarifying questions and routine approvals that sessions raise when the operator's rights allow it, and sends everything else to the operator in Telegram with a short explanation. It has its own chat and settings in Keryx Desktop, a `/assistant` entry in Keryx Shell, and one Telegram topic per machine.

It is not another session. It carries no task context of the sessions it serves.

## Document index

| File | Content |
|---|---|
| [prd.md](prd.md) | Problem, goal, users, requirements R1-R19 with verification fields, release and outcome criteria, risks, recommendation |
| [specification.md](specification.md) | Identity, storage, config and rights file, request pipeline, Telegram contract, data contracts, integration points, acceptance criteria |
| [implementation-plan.md](implementation-plan.md) | Phases A0-A4, tasks, dependencies, open decisions |

## Scope

- One assistant process per machine, started and stopped from Desktop and from the CLI.
- Interception of session approval requests and agent questions before they reach a human.
- A rights policy with a hard floor of request classes that are never answered automatically.
- Escalation to the operator through a Telegram topic, with a short explanation and a suggested answer.
- A decision journal entry for every answer, with one-step revoke.
- Desktop panel (chat plus settings) and a Shell command, both required for each capability.

## Non-goals

- Running tasks or writing code for the operator. The assistant answers requests; it does not start work.
- Replacing the permission modes of a session. `ask`, `trust` and `auto` keep their meaning.
- A hosted or shared assistant across machines. Each machine has its own.
- Answering requests of a session the assistant cannot identify.

## Related modules

- [keryx-telegram-transport](../keryx-telegram-transport/README.md), [keryx-telegram-permissions](../keryx-telegram-permissions/prd.md), [keryx-remote-entry](../keryx-remote-entry/README.md), [keryx-desktop-telegram](../keryx-desktop-telegram/README.md): the Telegram path and its policies.
- `src/decisions`: the journal that records who decided.
- `src/harness/routing`: the model tiers (`light`, `standard`, `deep`) the assistant resolves through.
- `src/governance`: spend caps.
