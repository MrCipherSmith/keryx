# Project Wiki

Version: 0.1.0

## Purpose

This is the local project knowledge base. It stores knowledge that should
outlive a single task: architecture, domain models, business rules, user
scenarios, components, services, integrations, and known decisions.

Read this index first. Do not read every page unless necessary.

## Page Types

- `architecture` - system or module architecture
- `domain-model` - entities, invariants, relationships
- `business-rule` - business constraints and decisions
- `user-scenario` - user workflows and expected outcomes
- `component` - UI/component behavior and ownership
- `service` - backend/service responsibility and APIs
- `integration` - external systems and contracts
- `decision` - known decisions and ADR-like records

## Create A Page

```bash
keryx wiki new <type> <slug> --title "<title>"
keryx wiki index
```

## Pages

<!-- keryx:wiki-index:begin -->
<!-- generated: 2026-12-16T19:43:26.227Z | pages: 182 -->

### Architecture

- [Agent Bus](architecture/agent-bus.md) (accepted)
- [Supervised Shell Tasks (formerly Background Shell Jobs)](architecture/background-jobs.md) (accepted) - **Every `shell_exec` call is a supervised task.** The call returns within a bounded yield (`KERYX_SHELL_YIELD_MS`, 10 s by default): a command that finishes inside the yield returns its output exactly as a blocking call would, while one still running when the yield elapses keeps running as a background task and hands back `{task_id, pid, status, output}` instead of freezing the turn. Backgrounding is not a mode the model has to choose — it is what happens to any command that turns out to be slow. The model cannot forget to ask for it.
- [External Child Channel](architecture/external-child-channel.md) (accepted)
- [Operator Assistant](architecture/operator-assistant.md) (accepted) - The assistant has two parts under one name. The decider is a background process, one per machine, that receives the clarifying questions and approvals sessions raise, classifies them, and sends them to the operator in Telegram with a suggested answer. The chat agent is an ordinary agent session in Keryx Desktop (`keryx acp --profile assistant`) with its own workspace. It sees every project and live session and acts in a project by sending a message to that project's session through Desktop. The decider never receives the chat. Requirements and the full contract are in `docs/requirements/keryx-operator-assistant/` (`README.md`, `prd.md`, `specification.md`, `implementation-plan.md`).
- [OS Sandbox](architecture/os-sandbox.md) (accepted) - The OS sandbox is a kernel-enforced containment layer that sits *below* keryx's policy engine, structural command guard, env allowlist, and approval gate. Those layers decide **whether a command may start**; the OS sandbox constrains **what the process can do once running** — which paths it can write, which secrets it can read, and which network it can reach — using macOS Seatbelt (`sandbox-exec`) or Linux bubblewrap (`bwrap`). It adds no npm dependencies: containment is delegated to system binaries. When containment cannot be applied, a run is **refused**, never silently downgraded.
- [Permission Modes](architecture/permission-modes.md) (accepted) - The interactive agent session (`keryx shell`, supporting both the OpenTUI surface and the readline fallback) exposes three user-selectable permission modes — `ask`, `trust`, and `auto` — that determine whether a mutating tool call prompts for approval before execution. Affected operations include `shell_exec`, `spawn_subagent`, and any tool declaring `risk: "destructive"`.
- [Project Map](architecture/project-map.md) (accepted)
- [Quality Map](architecture/quality-map.md) (accepted)
- [Remote Control (Telegram)](architecture/remote-control.md) (accepted) - `/remote-control <name>` in a full-screen `keryx shell` opens a topic in a Telegram supergroup and mirrors that session into it. A line sent in the topic runs in the shell as if typed there; replies and approval questions go back to the topic. It is off unless two files exist and validate (`remote/bot-token`, `remote/config.json` in the user-global keryx directory) and a shell has turned it on. Terminal sessions are verified against an in-process fake Bot API only; Desktop sessions in a topic were checked on real Telegram on 2026-12-23.
- [Testing Map](architecture/testing-map.md) (accepted) - This page provides a high-level overview of the project's testing infrastructure. It documents the testing framework in use, the available test scripts, configuration files, and the location of test files. This map is auto-generated to serve as a quick reference for developers and CI/CD pipelines.
- [Wiki, Graph, and Shared Agent Context](architecture/wiki-graph-sac.md) (accepted) - The project wiki, the code graph, and Shared Agent Context (SAC) form a unified knowledge stack with three distinct owners. Each layer has a clear responsibility:

### Domain Model

_No pages yet._

### Business Rule

- [Code Search Routing Rule](business-rules/code-search-routing.md) (accepted) - Every text, symbol, or pattern search an agent runs over this project's code goes through `keryx ctx rg` — never a bare `rg` or `grep`. A `PreToolUse` hook enforces the rule before the command runs and refuses the raw form with a message naming the routed replacement. The one sanctioned exception is an inline escape marker that states a reason.

### User Scenario

_No pages yet._

### Component

  - [apps/desktop/dev](components/apps-desktop-dev.md) (draft)
  - [apps/desktop/src](components/apps-desktop-src.md) (draft)
      - [apps/desktop/src-tauri/src/ssh_workspace](components/apps-desktop-src-tauri-src-ssh-workspace.md) (draft)
    - [apps/desktop/src/acp](components/apps-desktop-src-acp.md) (draft)
    - [apps/desktop/src/components](components/apps-desktop-src-components.md) (draft)
    - [apps/desktop/src/flows](components/apps-desktop-src-flows.md) (draft)
    - [apps/desktop/src/github](components/apps-desktop-src-github.md) (draft)
    - [apps/desktop/src/issues](components/apps-desktop-src-issues.md) (draft)
    - [apps/desktop/src/lib](components/apps-desktop-src-lib.md) (draft)
    - [apps/desktop/src/metaproject](components/apps-desktop-src-metaproject.md) (draft)
    - [apps/desktop/src/panels](components/apps-desktop-src-panels.md) (draft)
    - [apps/desktop/src/platform](components/apps-desktop-src-platform.md) (draft)
    - [apps/desktop/src/project](components/apps-desktop-src-project.md) (draft)
    - [apps/desktop/src/review](components/apps-desktop-src-review.md) (draft)
    - [apps/desktop/src/reviews](components/apps-desktop-src-reviews.md) (draft)
    - [apps/desktop/src/session](components/apps-desktop-src-session.md) (draft)
    - [apps/desktop/src/shell](components/apps-desktop-src-shell.md) (draft)
    - [apps/desktop/src/test](components/apps-desktop-src-test.md) (draft)
- [apps/hub-web](components/apps-hub-web.md) (draft)
  - [apps/hub-web/src](components/apps-hub-web-src.md) (draft)
    - [apps/hub-web/src/api](components/apps-hub-web-src-api.md) (draft)
    - [apps/hub-web/src/app](components/apps-hub-web-src-app.md) (draft)
    - [apps/hub-web/src/components](components/apps-hub-web-src-components.md) (draft)
    - [apps/hub-web/src/features](components/apps-hub-web-src-features.md) (draft)
      - [apps/hub-web/src/features/acceptance](components/apps-hub-web-src-features-acceptance.md) (draft)
      - [apps/hub-web/src/features/managed-work](components/apps-hub-web-src-features-managed-work.md) (draft)
      - [apps/hub-web/src/features/push](components/apps-hub-web-src-features-push.md) (draft)
      - [apps/hub-web/src/features/remote](components/apps-hub-web-src-features-remote.md) (draft)
      - [apps/hub-web/src/features/session-library](components/apps-hub-web-src-features-session-library.md) (draft)
    - [apps/hub-web/src/i18n](components/apps-hub-web-src-i18n.md) (draft)
    - [apps/hub-web/src/state](components/apps-hub-web-src-state.md) (draft)
  - [apps/hub-web/tests](components/apps-hub-web-tests.md) (draft)
- [bench/jev-review](components/bench-jev-review.md) (accepted)
  - [bench/jev-review/adapters](components/bench-jev-review-adapters.md) (accepted)
- [components/src-health-metrics.md](components/src-health-metrics.md) (accepted)
- [components/src-health.md](components/src-health.md) (accepted)
  - [deploy/team-hub/release](components/deploy-team-hub-release.md) (draft)
    - [docs/requirements/keryx-acceptance-layer/tools](components/docs-requirements-keryx-acceptance-layer-tools.md) (accepted)
      - [docs/requirements/keryx-external-child-channel/evidence/probe](components/docs-requirements-keryx-external-child-channel-evidence-probe.md) (draft)
  - [fixtures/change-impacted-test/src](components/fixtures-change-impacted-test-src.md) (accepted)
  - [fixtures/churn-complexity/src](components/fixtures-churn-complexity-src.md) (accepted)
    - [fixtures/import-policy/allowed-client-imports-core-facade/gdgraph](components/fixtures-import-policy-allowed-client-imports-core-facade-gdgraph.md) (accepted)
    - [fixtures/import-policy/tree-shaken-through-barrel/harness](components/fixtures-import-policy-tree-shaken-through-barrel-harness.md) (accepted)
- [fixtures/mcp-servers](components/fixtures-mcp-servers.md) (accepted)
- [prototypes/keryx-cockpit](components/prototypes-keryx-cockpit.md) (draft)
  - [prototypes/keryx-cockpit/herdr](components/prototypes-keryx-cockpit-herdr.md) (draft)
- [scripts](components/scripts.md) (accepted)
- [scripts/benchmark](components/scripts-benchmark.md) (accepted)
- [scripts/smoke](components/scripts-smoke.md) (draft)
- [scripts/stress](components/scripts-stress.md) (accepted)
- [src](components/src.md) (accepted)
- [src/acp](components/src-acp.md) (accepted)
- [src/agents](components/src-agents.md) (accepted)
- [src/assets](components/src-assets.md) (accepted)
- [src/bundle](components/src-bundle.md) (accepted)
- [src/bus](components/src-bus.md) (accepted)
- [src/capability](components/src-capability.md) (accepted)
- [src/commands](components/src-commands.md) (accepted)
  - [src/commands/review-agents-runtime](components/src-commands-review-agents-runtime.md) (draft)
- [src/contracts](components/src-contracts.md) (accepted)
- [src/ctx](components/src-ctx.md) (accepted)
- [src/decisions](components/src-decisions.md) (accepted)
- [src/docs](components/src-docs.md) (accepted)
- [src/eval](components/src-eval.md) (accepted)
- [src/flow](components/src-flow.md) (accepted)
  - [src/flow/tracker](components/src-flow-tracker.md) (accepted)
- [src/forgetting](components/src-forgetting.md) (accepted)
- [src/gdgraph](components/src-gdgraph.md) (accepted)
  - [src/gdgraph/treesitter](components/src-gdgraph-treesitter.md) (accepted)
- [src/gdskills](components/src-gdskills.md) (accepted)
  - [src/gdskills/governance](components/src-gdskills-governance.md) (accepted)
  - [src/gdskills/manifest](components/src-gdskills-manifest.md) (accepted)
- [src/governance](components/src-governance.md) (accepted)
- [src/harness](components/src-harness.md) (accepted)
  - [src/harness/branch](components/src-harness-branch.md) (accepted)
  - [src/harness/budget](components/src-harness-budget.md) (accepted)
  - [src/harness/child](components/src-harness-child.md) (accepted)
  - [src/harness/completion](components/src-harness-completion.md) (accepted)
  - [src/harness/context](components/src-harness-context.md) (accepted)
  - [src/harness/decision](components/src-harness-decision.md) (accepted)
  - [src/harness/evidence](components/src-harness-evidence.md) (accepted)
  - [src/harness/extension](components/src-harness-extension.md) (accepted)
  - [src/harness/external](components/src-harness-external.md) (accepted)
    - [src/harness/external/child](components/src-harness-external-child.md) (draft)
    - [src/harness/external/codec](components/src-harness-external-codec.md) (accepted)
  - [src/harness/flow](components/src-harness-flow.md) (accepted)
  - [src/harness/hooks](components/src-harness-hooks.md) (accepted)
  - [src/harness/monitor](components/src-harness-monitor.md) (accepted)
  - [src/harness/mutation](components/src-harness-mutation.md) (accepted)
  - [src/harness/parallel](components/src-harness-parallel.md) (accepted)
  - [src/harness/policy](components/src-harness-policy.md) (accepted)
  - [src/harness/probe](components/src-harness-probe.md) (draft)
  - [src/harness/process](components/src-harness-process.md) (accepted)
    - [src/harness/process/sandbox](components/src-harness-process-sandbox.md) (accepted)
  - [src/harness/provider](components/src-harness-provider.md) (accepted)
    - [src/harness/provider/anthropic](components/src-harness-provider-anthropic.md) (accepted)
    - [src/harness/provider/compat](components/src-harness-provider-compat.md) (accepted)
    - [src/harness/provider/gemini](components/src-harness-provider-gemini.md) (accepted)
    - [src/harness/provider/ollama](components/src-harness-provider-ollama.md) (accepted)
    - [src/harness/provider/openai](components/src-harness-provider-openai.md) (accepted)
    - [src/harness/provider/openai-codex](components/src-harness-provider-openai-codex.md) (accepted)
  - [src/harness/replay](components/src-harness-replay.md) (accepted)
  - [src/harness/resume](components/src-harness-resume.md) (accepted)
  - [src/harness/routing](components/src-harness-routing.md) (accepted)
  - [src/harness/run](components/src-harness-run.md) (accepted)
  - [src/harness/search](components/src-harness-search.md) (accepted)
  - [src/harness/session](components/src-harness-session.md) (accepted)
  - [src/harness/tool](components/src-harness-tool.md) (accepted)
    - [src/harness/tool/builtin](components/src-harness-tool-builtin.md) (accepted)
  - [src/harness/web](components/src-harness-web.md) (accepted)
  - [src/health/sources](components/src-health-sources.md) (accepted)
- [src/hub](components/src-hub.md) (draft)
  - [src/hub/fixtures](components/src-hub-fixtures.md) (draft)
  - [src/hub/push](components/src-hub-push.md) (draft)
  - [src/hub/remote-v2](components/src-hub-remote-v2.md) (draft)
  - [src/hub/session-sync](components/src-hub-session-sync.md) (draft)
  - [src/hub/work](components/src-hub-work.md) (draft)
- [src/impact-evidence](components/src-impact-evidence.md) (accepted)
- [src/intake](components/src-intake.md) (accepted)
- [src/integrations](components/src-integrations.md) (accepted)
- [src/job](components/src-job.md) (accepted)
- [src/learning](components/src-learning.md) (accepted)
  - [src/learning/signals](components/src-learning-signals.md) (accepted)
- [src/lib](components/src-lib.md) (accepted)
  - [src/lib/hub-machine](components/src-lib-hub-machine.md) (draft)
  - [src/lib/oauth](components/src-lib-oauth.md) (accepted)
- [src/mcp](components/src-mcp.md) (accepted)
- [src/mcp-client](components/src-mcp-client.md) (accepted)
- [src/mcp-servers](components/src-mcp-servers.md) (accepted)
  - [src/mcp/transport](components/src-mcp-transport.md) (accepted)
- [src/memory](components/src-memory.md) (accepted)
  - [src/memory/embedding](components/src-memory-embedding.md) (accepted)
- [src/metrics](components/src-metrics.md) (accepted)
- [src/openspec](components/src-openspec.md) (draft)
- [src/product](components/src-product.md) (accepted)
- [src/remote](components/src-remote.md) (accepted)
- [src/remote-control](components/src-remote-control.md) (draft)
- [src/retention](components/src-retention.md) (accepted)
- [src/review](components/src-review.md) (accepted)
  - [src/review/agents](components/src-review-agents.md) (draft)
  - [src/review/bot](components/src-review-bot.md) (accepted)
  - [src/review/session](components/src-review-session.md) (draft)
- [src/rewind](components/src-rewind.md) (accepted)
- [src/rules](components/src-rules.md) (accepted)
- [src/sac (Shared Agent Context)](components/src-sac.md) (accepted)
- [src/scheduler](components/src-scheduler.md) (accepted)
- [src/security](components/src-security.md) (accepted)
  - [src/security/agent-hooks](components/src-security-agent-hooks.md) (accepted)
  - [src/security/audit-harness](components/src-security-audit-harness.md) (accepted)
  - [src/security/detect](components/src-security-detect.md) (accepted)
    - [src/security/detect/injection](components/src-security-detect-injection.md) (accepted)
    - [src/security/detect/pii](components/src-security-detect-pii.md) (accepted)
  - [src/security/eval](components/src-security-eval.md) (accepted)
- [src/session](components/src-session.md) (accepted)
  - [src/session/commands](components/src-session-commands.md) (draft)
  - [src/session/issues](components/src-session-issues.md) (draft)
  - [src/session/sync](components/src-session-sync.md) (draft)
- [src/stack](components/src-stack.md) (accepted)
- [src/standard](components/src-standard.md) (accepted)
- [src/sync](components/src-sync.md) (accepted)
- [src/testing](components/src-testing.md) (accepted)
- [src/trigger](components/src-trigger.md) (accepted)
- [src/tui](components/src-tui.md) (accepted)
  - [src/tui/games](components/src-tui-games.md) (accepted)
    - [src/tui/games/tic-tac-toe](components/src-tui-games-tic-tac-toe.md) (accepted)
- [src/wiki](components/src-wiki.md) (accepted)
  - [src/wiki/freshness](components/src-wiki-freshness.md) (accepted)
- [src/worktree](components/src-worktree.md) (draft)
- [vscode-extension/src](components/vscode-extension-src.md) (accepted)

### Service

_No pages yet._

### Integration

_No pages yet._

### Decision

- [SAC: SAC harness integration demo](decisions/sac-proposal-a41fc4152ad147e2.md) (draft)
<!-- keryx:wiki-index:end -->
