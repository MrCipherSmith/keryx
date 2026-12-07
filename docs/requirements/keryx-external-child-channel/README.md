# Keryx External Child Channel
Version: 0.5.0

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

**Draft — not implemented.** Nothing in this package exists in code. Every
tool, ACP method, config key and limit named here is proposed.

Facts the design depends on that are not verified yet. They are the first
implementation step (P0 in [specification.md](specification.md) §12):

- whether a headless `claude` can hand its permission requests to keryx;
- whether `codex mcp-server` can take a second turn in one thread;
- how a turn that keryx starts by itself (a wake) is begun over ACP;
- whether a worktree made by the shared mechanism has the project's Metaproject
  when `.metaproject` is not tracked by git;
- Grok Build's real headless flags and event format (its own documents
  disagree, and keryx has no adapter for it);
- what `agy` can do in a headless turn without an approval;
- how reliably each agent produces a report that validates, and for which of
  them the CLI can enforce the schema;
- which stored review counts as covering merged child work.

## Document index

| Document | Purpose |
|---|---|
| [README.md](README.md) | Status, scope and index. |
| [prd.md](prd.md) | Problem, goal, users, requirements, success criteria, risks, recommendation. |
| [specification.md](specification.md) | Identity, model, permissions, worktrees, review after merge, storage, tools, adapters, contracts, delivery, ACP contract, Desktop surface, limits, decisions, acceptance criteria, phases. |
| [implementation-plan.md](implementation-plan.md) | Order of work, what runs in parallel, file ownership, and the checklist. |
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
