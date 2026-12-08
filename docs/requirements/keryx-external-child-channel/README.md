# Keryx External Child Channel
Version: 0.8.0

## Purpose

Let the agent of one keryx session **manage several external agents it started**
(`claude`, `codex`, `agy`, Grok Build), instead of handing one task over and
losing the run after its first answer. The parent starts children without
waiting, sends each a follow-up, stops one, receives every finished turn as a
message, and continues its own task on those answers.

A child is started with a **structured brief** and ends every turn with a
**structured report**; keryx adds what it measured and hands the parent one
envelope. keryx continues a healthy child by itself and hands a turn to the
parent only when the child is done, needs context, is blocked, or shows a
loop or drift.

Each child runs **headless**, one turn at a time, in **its own git worktree**.
A child makes no commit: **keryx commits its work after every turn**. Its permission requests are decided by **keryx's own gate**. In Keryx
Desktop a child is shown as a subagent of the session: in the session tree and
in the Subagents tab, with its feed.

The channel is a parent-to-children link inside one session. It is not the
[agent bus](../keryx-agent-bus/README.md), which connects equal `keryx shell`
instances across a clone.

## Status

**Implemented on `main`; not yet run in Keryx Desktop.** Waves 1 to 3 of the
[implementation plan](implementation-plan.md) are merged: the contracts, the
channel core, the gate, the idle wake, the review floor and the Desktop views.
The channel has run end to end with real agents through a script client that
speaks ACP ([evidence/e2e-runs.md](evidence/e2e-runs.md)). The Desktop
application itself has not been run against the server: its views, and the
fixes of the seam between server and client, are covered by tests only.

| Agent | Confirmed on | Tier in this version | Shown by a real run |
|---|---|---|---|
| `claude` | 2.1.332 | gated | yes |
| `codex` | 0.169.0 | gated over `codex app-server`; writes its worktree on 0.169.0 (D-28) and on the write-verified versions, read-only on any other | yes, one turn, while 0.169.0 was still read-only |
| `agy` | 1.5.15 | restricted, with `--mode accept-edits` | no: the test machine had no recorded consent for `antigravity-cli` |
| Grok Build | 1.0.104 | restricted; a gated path over ACP is planned later | yes |

Not done yet:

- the PRD's first release criterion, a run in Keryx Desktop with two children
  of different vendors;
- a real run of `agy`, of a writing `codex` child, of a review that clears the review floor (AC43), and of
  a child that repeats itself until keryx escalates it;
- tuning of the escalation thresholds: the defaults of the specification are
  in force.

Decided since: codex 0.169.0 is admitted for a writing child although its
sandbox also allows `$TMPDIR` and `/tmp`
([evidence/codex-oq14.md](evidence/codex-oq14.md), D-28), and a turn commit
runs no commit hook of the project (D-29).

Still open: whether `grok` needs `--trust` in a worktree of this repository,
and how long `claude` and `codex` wait for an unanswered permission request
(OQ-15 and OQ-16 of the specification).

## Document index

| Document | Purpose |
|---|---|
| [README.md](README.md) | Status, scope and index. |
| [prd.md](prd.md) | Problem, goal, users, requirements, success criteria, risks, recommendation. |
| [specification.md](specification.md) | Identity, model, permissions, worktrees, review after merge, storage, tools, adapters, contracts, delivery, ACP contract, Desktop surface, limits, decisions, acceptance criteria, phases. |
| [implementation-plan.md](implementation-plan.md) | Order of work, what runs in parallel, file ownership, and the checklist. |
| [desktop-test-plan.md](desktop-test-plan.md) | The first run in Keryx Desktop 0.2.34: preparation, five scenarios with the prompts to paste, the report table and known limits. Written in Russian, for an operator who drives the application through the screen. |
| [schemas/child-task.schema.json](schemas/child-task.schema.json) | The brief a child is started with. |
| [schemas/child-message.schema.json](schemas/child-message.schema.json) | A follow-up message to a child. |
| [schemas/child-report.schema.json](schemas/child-report.schema.json) | The report a child ends every turn with. |
| [schemas/child-envelope.schema.json](schemas/child-envelope.schema.json) | What keryx delivers to the parent for every ended turn. |

## Scope

In scope for v1:

- external agents only, started by the model through `spawn_subagent` with
  `runtime.kind: "external"` and `managed: true`;
- four agents through one adapter contract: `claude-cli`, `codex-cli`,
  `antigravity-cli`, and `grok-build` (a new registry entry and codec);
- a session served by `keryx acp --profile shell` to a client that can show
  children and their permission requests (Keryx Desktop);
- up to ten children of one parent at the same time, one level deep;
- formal JSON schemas for the brief, a follow-up, the report of every turn and
  the envelope keryx delivers;
- no turn limit: keryx continues a child turn after turn and escalates to the
  parent by fixed rules;
- the parent merges children's branches, and merged work is held to the
  project's review before it is published;
- headless turns continued by the vendor's own session resume;
- a git worktree and branch of its own for every child, made by the shared
  worktree mechanism (`src/worktree/`);
- one commit by keryx on the child's branch after every turn that changed
  files, for every agent;
- a child's permission requests decided by keryx's gate, or a restricted child
  where the agent cannot hand them over;
- parent to child: follow-up message, stop, list, wait;
- child to parent: each ended turn, delivered into a running turn or waking an
  idle parent;
- Desktop: children in the session tree and the Subagents tab, with a message
  box, a stop button and the full feed.

## Non-goals

- Native subagents. They keep their current one-call, one-result contract.
- `keryx shell` in a terminal (TUI and readline). Its operator loop for
  external children (`src/tui/external-operator.ts`) is unchanged.
- `/delegate` and its terminal run. Both stay as they are.
- A terminal tab per child, and typing into a vendor's terminal.
- A second level: a child cannot start children.
- Input into a running turn. A message starts the next turn.
- Publishing by a child, in any permission mode.
- A child committing or changing git history by itself.
- keryx merging a child's branch by itself, and force-removing a worktree.
- A money budget for children. Cost is reported where the agent reports it.
- An OS sandbox around a child's commands in this version.
- `gemini-acp`, which cannot resume a session.
- Children of one parent talking to each other, and any link across sessions
  or clones.
- Changing the agent bus, its store or its rules.

## Related modules

| Module | Relation |
|---|---|
| [keryx-external-agent-runtime](../keryx-external-agent-runtime/README.md) | Registry, gates, codecs and supervision this channel builds on. Its single-shot entry point is not used. |
| [keryx-antigravity-agent](../keryx-antigravity-agent/README.md) | The `agy` adapter the channel reuses. |
| [keryx-worktree-readiness](../keryx-worktree-readiness/README.md), `src/worktree/` | The one mechanism that creates, prepares and removes every child's worktree. |
| [keryx-agent-bus](../keryx-agent-bus/README.md) | Source of the delivery pattern (inbox, three drain sites, shared wake cap) and of the trust wording. Not extended. |
| [keryx-desktop-client](../keryx-desktop-client/README.md) | The ACP shell profile, the `_keryx/subagent` events and the subagent views this extends. |
| Permission modes (`src/commands/permission-mode.ts`) | The gate that decides a child's permission requests. |
| `apps/desktop/src/session/ActivityPanel.tsx`, `SessionSidebar.tsx`, `activity.ts` | The subagent views and their model. |
