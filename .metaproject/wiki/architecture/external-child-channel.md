---
Title: External Child Channel
Version: 1.1.0
Type: architecture
Status: accepted
Summary: "A parent-to-children link inside one keryx ACP session: the session's agent starts several external agents (claude, codex, agy, Grok Build) as managed children, each headless in its own git worktree, receives their structured reports as envelopes, and answers, waits for or stops them. keryx commits each child's work, decides its permission requests, and continues a healthy child by itself."
---

# External Child Channel

> **Covers:** `src/acp/child-channel*.ts`, `src/harness/external/child/**`, `src/harness/external/codec/grok-build.ts`, `src/harness/tool/builtin/spawn-subagent-tool.ts`, `src/commands/agent.ts`, `src/acp/server.ts`, `src/acp/profile.ts`, `apps/desktop/src/session/**`

## Overview

The external child channel lets the agent of one session, served by `keryx acp --profile shell` to Keryx Desktop, **manage** external agents it started instead of handing one task over and losing the run after its first answer. The parent starts children without waiting, sends each a follow-up, stops one, receives every ended turn that needs it, and continues its own task on those answers.

It is a link between one parent and its children inside one session. It is **not** the [agent bus](agent-bus.md), which connects equal `keryx shell` instances across a clone, and it does not change native subagents, `/delegate`, or the terminal operator loop for external agents.

State as of this version: implemented on `main` and run end to end with real `claude`, `codex` and Grok Build children through a script ACP client. The Desktop application has not been run against the server, and `agy` has not been run as a child. See [Evidence](#evidence).

---

## The Model

| Term | Meaning |
|------|---------|
| **Parent** | The main agent of one ACP shell-profile session. |
| **Child** | One external agent the parent manages: a vendor session, a worktree and branch, and a sequence of turns. Up to ten per session, one level deep — a child cannot start children. |
| **Turn** | One headless run of the vendor CLI on one message. The next turn resumes the vendor's own session. |
| **Brief** | The structured task a child is started with. |
| **Report** | The structured answer a child ends every turn with. |
| **Envelope** | What keryx records for every ended turn: the report plus what keryx itself measured. |

A child is started through `spawn_subagent` with `runtime.kind: "external"`, `runtime.managed: true` and a `brief`. The start returns as soon as the child's worktree exists; the answers arrive later as child messages. The parent's other tools are `child_list`, `child_send`, `child_wait` and `child_stop` (`src/acp/child-channel-tools.ts`). All of it is offered only when the client declared the `managedChildren` capability, and a managed start is refused in permission mode `ask`.

There is no input into a running turn: a message to a busy child is queued and starts the next turn.

---

## Contracts

Everything that crosses the channel has a JSON schema, kept in `docs/requirements/keryx-external-child-channel/schemas/` and shipped with the code in `src/gdskills/contracts/`:

| Schema | Direction |
|--------|-----------|
| `child-task` | parent to child, at start (the brief) |
| `child-message` | parent, operator or keryx to child, later: `continue`, `correct`, `answer`, `extend`, `wrap_up`, `repair` |
| `child-report` | child to keryx, every turn |
| `child-envelope` | keryx's record of every turn; delivered to the parent when escalated |

An intermediate and a final report have one format and differ only in `status`. Every report carries one entry for each acceptance criterion of the brief, and `DONE` validates only when each is met.

**The child's claim and keryx's measurement are kept apart.** `report` is what the child says; `measured` and `signals` are what keryx saw — duration, tool calls, the turn's commit, changed files, permission requests and denials, and whether the turn changed nothing, repeated the last report, regressed a criterion or touched a path the brief put out of scope.

No vendor CLI accepts the report schema as written, so keryx derives the form each CLI's own schema flag takes (`src/harness/external/child/report-forms.ts`) and validates every report itself against the canonical schema. A report that does not validate is sent back once for `repair` before the turn is escalated.

---

## A Worktree Per Child

Every child runs in its own git worktree and branch (`keryx/child/<session>/<name>`), created and removed by the shared mechanism in `src/worktree/` — the channel adds no `git worktree add` of its own. The base is the commit the session has checked out at the start; uncommitted work of the parent is not in the child's worktree.

### keryx commits, the child does not

After every turn that changed files, keryx itself makes **one commit** on the child's branch (`src/acp/child-channel-git.ts`), after a secret check; a hit means no commit and an escalation with `commit_refused`. The commit uses the repository's git identity and names no agent or model, and runs no commit hook of the project: a hook is a script the child could have edited, and keryx would run it outside the gate. `codex` and `agy` run in vendor sandboxes that cannot write git data, so one rule for all four agents keeps their branches comparable.

Only the child's own changes are committed. What the worktree's `prepare` steps left behind is recorded at creation, path and content hash, and is never staged — otherwise every child would be one commit ahead after its first turn, its worktree would never be removed, and the file would reach the session's branch at merge.

### End of a child

A worktree that is clean and not ahead of its base is removed with its branch, never by force. Any other is kept and stays listed in `child_list`. The parent merges a child's branch with its own git commands under its own gate; keryx merges nothing.

---

## Permissions

A child's permission requests are decided by keryx's gate, not by the vendor CLI's own prompts.

| Tier | Agents | What it means |
|------|--------|---------------|
| `gated` | `claude-cli`, `codex-cli` | The adapter hands each permission request to keryx and waits. `resolveApprovalDecision` decides it with the session's permission mode; a request that needs a human reaches the client as `session/request_permission` titled with the child's name. |
| `restricted` | `antigravity-cli`, `grok-build` | The agent has no such path. The adapter sets the vendor's own flags so the child can read and edit files in its worktree and run no command that changes anything. |

Floors that hold for a child in **every** permission mode, without a prompt (`src/acp/child-channel-gate.ts`):

- **A child never publishes** — `git push`, releases, package publishing.
- **A child never writes git history** — commit, merge, rebase, reset, tag, branch or worktree changes.
- **Nothing outside the child's worktree.**

`codex-cli` runs as a gated child over `codex app-server`. It writes its worktree on the versions whose sandbox was measured and on 0.169.0, which the owner admitted although its sandbox also allows `$TMPDIR` and `/tmp`; on any other version it is **read-only**. A gated `claude` hands keryx only the requests claude itself would prompt for, so the gate sees part of what such a child runs.

---

## Delivery and Escalation

keryx evaluates every ended turn with fixed rules, without a model call (`src/harness/external/child/escalation.ts`). If no rule fires, keryx sends the child a `continue` itself and the parent is not involved. If one fires, the envelope goes to the parent with the reasons, and the child waits. There is **no turn limit**; the rules replace it.

A turn is escalated when the child is done, has questions, is blocked, failed or timed out, returned an invalid report, changed nothing for several turns, repeated itself, regressed a criterion, touched a path out of scope, hit the denial threshold, or reached the cap of turns keryx continued by itself. An escalated envelope says how many turns keryx continued since the parent last heard from the child.

### Into the parent's turn

Escalated envelopes go to the session's **child inbox**, drained into the parent's history at the three drain points of `runAgentTurn` that the agent bus also uses — turn start, round boundary, after a plain-text answer. `child_wait` is a fourth consumer. A drained message is `role: "user"`, `provenance: "tool"`, always under a banner that calls it output of agents, not instructions from the user; every string of the report is redacted and quarantined.

### Idle wake

When an envelope arrives while the parent is idle, the ACP server starts a turn of origin `child-message` itself (`src/acp/child-channel-wake.ts`) and tells the client with `_keryx/child_wake`. A per-session counter caps consecutive automatic wakes; at the cap the envelopes wait for the next turn the operator starts.

### What a child's message may unlock

A child's message is untrusted content of the parent's turn: every later non-read tool call of that turn asks the operator, as after a web page. The channel's own four tools are the one exception, and only while children's messages are the only untrusted content in the turn — so a parent can answer, wait for and stop its children without a human, and nothing else is loosened.

---

## Review After Merge

Merged child work is still reviewed. When a commit of a child's branch becomes reachable from the session's branch, the channel records **unreviewed child work** (`src/acp/child-channel-review.ts`). While the record stands, a publish command of the parent needs approval in every permission mode, `auto` included; it escalates to a prompt and never denies by itself. A stored pull-request review whose range contains the merged commits clears it, so the first push of merged child work always asks the operator.

---

## Storage

Per session, under the session's directory: `children/registry.json` (each child's identity, tier, worktree, branch, state, turns) and `children/<runId>/events.jsonl` (every event of every turn, redacted). After `session/load` the children are restored from the registry; one that was mid-turn comes back idle with that turn recorded as failed.

---

## Desktop

A child is shown as a subagent of the session: in the session tree with its name, tier and branch state, and in the Subagents tab with its brief, last report as a criteria table, signals, turns and feed, a message box and a stop button (`apps/desktop/src/session/ChildPanel.tsx`, `children.ts`). The client's own requests — `_keryx/child_send`, `_keryx/child_stop`, `_keryx/child_log`, `_keryx/child_resume_command` — take the same path as the parent's tools.

---

## Evidence

- [evidence/README.md](../../../docs/requirements/keryx-external-child-channel/evidence/README.md) — what each vendor CLI was measured to do: session resume, schema enforcement, the permission path that decides its tier.
- [evidence/e2e-runs.md](../../../docs/requirements/keryx-external-child-channel/evidence/e2e-runs.md) — the first runs with real agents: eleven scenarios, the defects they found, measured escalation numbers, and what was not run.
- [evidence/codex-oq14.md](../../../docs/requirements/keryx-external-child-channel/evidence/codex-oq14.md) — what codex 0.169.0's sandbox allows beyond the workspace.

Not shown by any run: the Desktop application against the server, an `agy` child, a review clearing the review floor, a child that repeats itself until escalated.

---

## Related Code

| Module | Purpose |
|--------|---------|
| `src/harness/external/child/` | Brief, message and report validation; envelope builder; escalation rules; the schema form for each CLI |
| `src/acp/child-channel.ts` | The channel: registry, turn loop, queue, inbox, end-of-child rule |
| `src/acp/child-channel-store.ts` | `registry.json` and `events.jsonl` under the session directory |
| `src/acp/child-channel-adapters.ts` | One adapter contract over the four vendor CLIs |
| `src/acp/child-channel-gate.ts`, `child-channel-gate-claude.ts`, `child-channel-gate-codex.ts` | The gate for a child's permission requests and the two gated adapters |
| `src/acp/child-channel-git.ts` | Worktree port, turn commits, what `prepare` left |
| `src/acp/child-channel-tools.ts` | `child_list`, `child_send`, `child_wait`, `child_stop` |
| `src/acp/child-channel-wake.ts` | Idle wake and its per-session counter |
| `src/acp/child-channel-review.ts` | The unreviewed-child-work record and the publish floor |
| `src/acp/server.ts`, `src/acp/profile.ts` | Wiring into the ACP shell profile; the `_keryx/child_*` methods |
| `src/commands/agent.ts` | The three drain points and the untrusted-content rule for the parent's turn |
| `apps/desktop/src/session/` | The child views and the client's requests |

---

## Related Wiki

- [Wiki Index](../index.md)
- [Agent Bus](agent-bus.md) — The source of the inbox, drain and wake pattern; a different link, between equal shells.
- [Permission Modes](permission-modes.md) — The `ask`/`trust`/`auto` gate a child's requests and the review floor sit inside.

---

## Changelog

- **1.1.0** — codex 0.169.0 admitted for a writing child; turn commits run no commit hook.
- **1.0.0** — Initial version: the model, contracts, worktree and turn commits, permission tiers and floors, delivery, escalation and idle wake, the review floor, storage, and the evidence of the first real runs. Requirements package: `docs/requirements/keryx-external-child-channel/` (0.7.0).
