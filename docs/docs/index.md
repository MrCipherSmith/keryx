# keryx — Documentation Index

Developer documentation for the **keryx** CLI.

These pages describe what the current `main` implementation actually does.
Product intent and future design work live separately, under
`docs/requirements/` in the repository; where the two disagree, this section is
the one that describes shipped behaviour.

## Contents

- [onboarding.md](./onboarding.md) — Install, first-run walkthrough, the typical build loop, and TTY/CI behavior.
- [complete-setup-and-agent-workflows.md](./complete-setup-and-agent-workflows.md) — Complete global installation, project configuration, commands, operational scripts, and agent prompts.
- [agent-installation-playbook.md](./agent-installation-playbook.md) — Agent-executable Gherkin setup, repair, validation, and handoff scenarios.
- [architecture.md](./architecture.md) — System overview, layered architecture, invariants, cross-module data flows, integrations.
- [harness.md](./harness.md) — The agent runtime: doors, providers, sessions and forking, policy, containment, evidence and the completion gate, record/replay.
- [desktop-app.md](./desktop-app.md) — Keryx for macOS (preview): install the `.dmg` or build it, choose which keryx it runs, sessions, approvals, permission modes, the Flows board, shortcuts and troubleshooting.
- [desktop-telegram-module.md](./desktop-telegram-module.md) — Desktop Telegram setup, bot credentials, and session sharing internals.
- [shell-preservation.md](./shell-preservation.md) — What `keryx shell` preserves on a handled exit: checkpoint, immutable snapshot, and how local preservation differs from workspace delivery.
- [shell-recovery.md](./shell-recovery.md) — How the interactive shell and Keryx Desktop wait and retry a temporary model-provider failure within the original turn.
- [integrations.md](./integrations.md) — The harness adapter registry: `keryx integrations install|doctor|uninstall|matrix`, install-state and drift, the generated capability matrix, and per-harness notes (Gemini CLI, Kiro, GitHub Copilot agent, Zed).
- [hooks.md](./hooks.md) — The `keryx shell` lifecycle hook runtime: the ten events, config files, composition with the policy engine, built-ins, the `keryx hooks` CLI, and the W3/W8 extension points.
- [modules.md](./modules.md) — Per-module reference: purpose, CLI surface, key files, mechanics, and data paths.
- [jev-in-review.md](./jev-in-review.md) — What we measured putting Jev in the review domain: where it helps, where it does not, and what is still unmeasured.
- [learning.md](./learning.md) — The self-learning loop: observe, extract, review/accept, apply, promote, graduate, prune — what is observed, what is never stored, the confidence model, and consent guarantees.
- [cli-reference.md](./cli-reference.md) — Every command, subcommand, flag, and exit code.
- [commands-by-task.md](./commands-by-task.md) — Every command grouped by task, generated from the same table `keryx help` and the TUI's `/help` modal use.
- [workspace-and-lifecycle.md](./workspace-and-lifecycle.md) — The `.metaproject/` contract, manifest, agent entrypoints, and `init`/`update` lifecycle.
- [team-hub.md](./team-hub.md) — Team Hub: how it works — what the Hub stores and never runs, topology, keys and roles, machines and pairing, remote sessions and approvals, session sync, phone access, operations, the security model and a command map, with diagrams ([на русском](./team-hub.ru.md)).
- [team-hub-deployment.md](./team-hub-deployment.md) — Self-hosting the Team Hub: the three install modes and what each secures, `install.sh`, `hubctl` upgrade, backup, restore and rollback, key issuance, and what is not offered.
- [limitations.md](./limitations.md) — Known gaps, platform support, optional AI features, and what to use instead.

## Releases

- [Changelog](https://github.com/MrCipherSmith/keryx/blob/main/CHANGELOG.md) — what has landed in each release, with a standing known-gaps list.
- [Releases](https://github.com/MrCipherSmith/keryx/releases) — tagged versions, each published to npm with provenance.

## Guides — organised by what you are trying to do

- [Give an agent context about my repository](guides/give-an-agent-context.md)
- [Make agents follow my project's own rules](guides/apply-project-rules.md)
- [Build and review interfaces with research-backed UX guidelines](guides/build-and-review-ui.md)
- [What every agent is told: the agent conduct block and the commit-msg hook](guides/agent-conduct.md)
- [Give a subagent a name instead of a paragraph](guides/agent-catalog.md)
- [Use Shared Agent Context (workspaces, FWK, proposals)](guides/shared-agent-context.md)
- [Choose an approval mode: ask, trust, auto](guides/permission-modes.md)
- [Diagnose shell startup](guides/shell-startup.md)
- [Run an agent against a repository without giving it my machine](guides/contain-an-agent.md)
- [Drive a foreign ACP agent (Gemini CLI) under keryx's policy](guides/acp-client.md)
- [Let an external agent write, then review and land its diff](guides/external-agent-write.md)
- [Run Keryx in the Herdr app: status, the "+" menu, delegation through hc](guides/herdr.md)
- [Agent web search](guides/web-search.md)
- [Use local SearXNG for agent web search](guides/use-local-searxng.md)
- [Drive keryx from a bot or another product](guides/drive-keryx-remotely.md)
- [Use Keryx Desktop from Telegram](guides/desktop-telegram.md)
- [Use the assistant chat in Desktop](guides/assistant-chat.md)
- [Answer a remote approval from a bot or another product](guides/answer-remote-approvals.md)
- [Understand how the Team Hub fits together](team-hub.md)
- [Run Keryx sessions on your machines from Team Hub (beta)](guides/team-hub-remote-sessions.md)
- [Session sync to the Team Hub](guides/team-hub-session-sync.md)
- [Run a flow's tasks in lanes, one pull request per task](guides/flow-task-lanes.md)
- [Review a branch and keep a durable record](guides/review-with-a-record.md)
- [Review every pull request with a bot, and measure it](guides/review-as-a-pr-bot.md)
- [Run a review unattended, on a schedule or a trigger](guides/autonomous-review.md)
- [Let an arbiter answer the orchestrator's questions](guides/review-arbiter.md)
- [Jev in the delivery loop](guides/jev-in-the-delivery-loop.md)
- [Get a GitHub and board digest on a schedule](guides/scheduled-digest.md)
- [Work on a GitHub issue in Desktop](guides/desktop-issues.md)
- [Explore project knowledge in Desktop](guides/desktop-metaproject.md)
- [Make and share a page with folios](guides/desktop-folios.md)
- [Take work in from GitHub as cards in Telegram](guides/work-intake.md)
- [`/goal` — deterministic starts, optional autonomous continuation](guides/goal.md)
- [Slate for external agents](guides/slate.md)
- [Keep the wiki current](guides/keep-the-wiki-current.md)
- [Run keryx in CI](guides/run-in-ci.md)
- [Undo a turn with /rewind](guides/rewind.md)
- [Keep a record of what an agent recommended and what you chose](guides/recommendation-journal.md)
- [Move skills, rules, agents, and memory between projects and machines](guides/portability.md)
- [Write a rubric (judge) eval scenario](guides/write-a-rubric-scenario.md)

**Start here:** new to the project? Begin with [onboarding.md](./onboarding.md),
then pick the guide that matches your task.
