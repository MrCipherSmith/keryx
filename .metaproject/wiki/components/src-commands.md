---
Title: Module src/commands
Version: 1.1.3
Type: component
Status: accepted
Summary: "Groups 32 command files implementing all top-level CLI entry points for keryx, including workspace initialization, updates, capability management, and the interactive agent loop. Exports 6 public symbols."
---

# Module src/commands

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:cdf5ba02cc1f358d13e8bf4025780fcc80a528cbd956d9d368725bae778f31d5

## Summary

The `src/commands` module is the CLI command layer of keryx, providing implementations for every top-level `keryx <subcommand>` entry point. It handles:

- **Workspace lifecycle**: `init.ts` scaffolds new `.metaproject/` directories; `update.ts` refreshes existing workspaces after pulling changes
- **Interactive operations**: `shell.ts` and `agent.ts` drive the agent loop with tool-call validation and risk-separated budgets
- **Capability management**: Thin CLI adapters (`gdgraph.ts`, `ctx.ts`, `skills.ts`, `security.ts`) expose domain services via subcommands
- **User-facing effects**: Writing manifest files, installing git hooks, building dashboards, printing wizards

Depends on `src/lib` (117 imports), `src/gdskills` (17 imports), `src/session` (20 imports), and `src/sac` (18 imports). Exports 6 public symbols consumed by `src` (34 imports) and `src/tui` (25 imports).

## Overview

`src/commands` holds the implementation behind each top-level `keryx` subcommand. `initCommand` (`init.ts:249`) and `updateCommand` (`update.ts:225`) create and refresh the `.metaproject/` workspace, and `runAgentTurn` (`agent.ts:2641`) runs one turn of the interactive agent. Most other files parse their arguments and hand the work to a domain module in `src/lib`, `src/review`, `src/session` and similar modules.

## How it works

Each file exports one or more entry points that the top-level CLI in `src/` calls, for example `initCommand`, `updateCommand`, `dashboardCommand` (`dashboard.ts:12`), `reviewCommand` (`review.ts:813`) and `runGoalCommand` (`goal-command.ts:862`).

The workspace commands write `.metaproject/` files. `initCommand` builds the workspace and writes the `metaproject.json` manifest. `updateCommand` reads the existing manifest and calls `refreshServiceFiles` (`update.ts:498`), which rewrites the managed service files. Git hooks are installed through `installManagedHookOrWarn` from `src/lib/managed-git-hook.ts`, which owns a keryx block inside a hook file and leaves the rest of the hook alone. `buildDashboard` (`update.ts:881`) produces the dashboard data that `dashboardCommand` displays.

`agent.ts` runs the interactive agent turn. `runAgentTurn` (`agent.ts:2641`) calls `runAgentTurnCore` (`agent.ts:3379`) for one user message. `runAgentTurnCore` runs the provider round loop: each round may return tool calls, and their results are appended to the history as `role: "tool"` messages before the next round. The round cap comes from `round-limit.ts`. `resolveAgentMaxRounds` reads the `ENV_AGENT_MAX_ROUNDS` override (`KERYX_AGENT_MAX_ROUNDS`), clamps it to `MAX_AGENT_MAX_ROUNDS` (200), and without a valid override returns `DEFAULT_MAX_ROUNDS` (40) in ask mode, `TRUST_MAX_ROUNDS` (200) in trust mode, and `MAX_AGENT_MAX_ROUNDS` in auto mode or for an automatic review.

## Key concepts

- **Manifest**: `metaproject.json`, the workspace record that `initCommand` writes and `updateCommand` reads. It records which modules are enabled and which hooks keryx installed.
- **Managed hook block**: a keryx-owned region inside a git hook file, written by `installManagedHook` and removed by `removeManagedHook` (both in `src/lib/managed-git-hook.ts`). Content outside the block is left as it is.
- **Round limit**: the number of provider rounds one turn may use. `DEFAULT_MAX_ROUNDS`, `TRUST_MAX_ROUNDS`, `MAX_AGENT_MAX_ROUNDS` and `ENV_AGENT_MAX_ROUNDS` set it, and `resolveAgentMaxRounds` applies the environment override.
- **AgentIO / AgentDeps**: the I/O and dependencies a turn is given by its caller, so the turn does not reach for them itself.
- **ApprovalMeta / ApprovalResponse**: the request and answer types for a tool call that needs approval.
- **ReviewCommandSeams**: the optional dependencies `reviewCommand` accepts in place of its defaults.

## Main flows

**Flow 1 — Workspace setup (`keryx init`)**

1. `initCommand` (`init.ts:249`) reads its flags from the CLI arguments.
2. It writes the `.metaproject/` workspace files and the `metaproject.json` manifest.
3. It installs the git hooks the user chose through `installManagedHookOrWarn` (`src/lib/managed-git-hook.ts`).

**Flow 2 — Workspace refresh (`keryx update`)**

1. `updateCommand` (`update.ts:225`) reads the existing manifest.
2. It calls `refreshServiceFiles` (`update.ts:498`), which rewrites the managed service files.
3. The dashboard data is built by `buildDashboard` (`update.ts:881`), which `dashboardCommand` (`dashboard.ts:12`) uses.

**Flow 3 — Agent turn (`runAgentTurn`)**

1. `runAgentTurn` (`agent.ts:2641`) calls `runAgentTurnCore` (`agent.ts:3379`) for one user message.
2. `runAgentTurnCore` resolves the round limit with `resolveAgentMaxRounds` (`agent.ts:3412`) from the environment and the permission mode.
3. Each round's tool calls are executed, and their results are appended as `role: "tool"` messages.
4. The next round starts with the accumulated results, until the model stops calling tools or the round limit is reached.

---

<!-- keryx:reference:begin v=1 hash=b069704c344c2f8189d5adc609213548e05c79cb7971a62d5964286bc58e91b8 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ApprovalMeta` (interface)
- `ApprovalResponse`
- `ApproverProvenance` (interface)
- `AgentIO` (interface)
- `AgentDeps` (interface)
- `DEFAULT_MAX_ROUNDS`
- `describeRoundLimit`
- `ENV_AGENT_MAX_ROUNDS`
- `MAX_AGENT_MAX_ROUNDS`
- `resolveAgentMaxRounds`
- `CREATE_FLAGS`
- `COMMENTS_COLLECT_FLAGS`
- `COMMENTS_REPLY_FLAGS`
- `VERDICT_FLAGS`
- `REQUIRED_FLAGS`
- `ESTIMATE_FLAGS`
- `ReviewCommandSeams` (interface)
- `reviewCommand` (function)
- `DEFAULT_GRAPH_TIMEOUT_SECONDS`
- `MAX_GRAPH_TIMEOUT_SECONDS`

### Key files

- `src/commands/agent.ts` - imported by 84, imports 49
- `src/commands/review.ts` - imported by 39, imports 90
- `src/commands/shell.ts` - imported by 22, imports 96
- `src/commands/init.ts` - imported by 20, imports 42
- `src/commands/providers.ts` - imported by 42, imports 13
- `src/commands/flow.ts` - imported by 33, imports 16

### Depends on

- `src/lib` - 242 import(s)
- `src/review` - 137 import(s)
- `src/harness/tool/builtin` - 34 import(s)
- `src/trigger` - 30 import(s)
- `src/session` - 28 import(s)
- `src/tui` - 27 import(s)

### Depended on by

- `src` - 63 import(s)
- `src/tui` - 60 import(s)
- `src/scheduler` - 8 import(s)
- `src/harness/external` - 7 import(s)
- `scripts/benchmark` - 6 import(s)
- `src/acp` - 6 import(s)

### Dependency basis

- Production imports only: 729 import(s) from test file(s) (e.g. `scripts/benchmark/long-runner-turn.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 384
- Cross-module imports: 994
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/security](src-security.md)
- [Module src/gdgraph](src-gdgraph.md)
- [Module src/memory](src-memory.md)
- [Module src/ctx](src-ctx.md)
- [Module src](src.md)
- [Module src/capability](src-capability.md)

## Changelog

- 1.1.3 - Reference refreshed from the code graph (1675e433).
- 1.1.2 - Reference refreshed from the code graph (4e80355f).
- 1.1.1 - Reference refreshed from the code graph (5886c474).
- 1.1.0 - Documented the interactive agent driver, risk-separated `48/40/8` unique-signature budgets, side-worker total ceiling, and non-premature wrap-up behavior (2026-08-10).
- 1.0.0 - Prose sections enriched by gdwiki enrich workflow.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
