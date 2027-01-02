# keryx

keryx gives AI coding agents and people one shared, versioned description of a repository: how the code is connected, why it looks this way, which rules apply, what was tried before, and what state the work is in. It also has an agent of its own that uses all of this, in the terminal and in a macOS app.

## Start here

1. [How keryx fits together](./concepts.md): the parts, and which ones you need.
2. [Install and first run](./onboarding.md): from nothing to a working project.
3. Choose your way below.

If something does not work, run `keryx doctor` and look at [Troubleshooting](./troubleshooting.md). [Limitations](./limitations.md) says what keryx does not do yet.

## Keryx Desktop

The macOS app: sessions, approvals, changes, pull request reviews, flows, a built-in browser and folios.

- [Overview](desktop/index.md) and [how to install it](desktop/install.md)
- [Work in a session](desktop/sessions.md), [approvals and questions](desktop/approvals.md), [side panel and changes](desktop/side-panel.md)
- [Test your app in the built-in browser](desktop/browser.md)
- [Pull requests](desktop/pull-requests.md) and [reviews](desktop/reviews.md)
- [Flows and issues](desktop/flows-and-issues.md)
- [Schedules](desktop/schedules.md): tasks that run on a timer
- [Assistant and Telegram](desktop/assistant-and-telegram.md), [voice](desktop/voice.md)
- [Settings](desktop/settings.md) and [troubleshooting](desktop/troubleshooting.md)
- [Develop the app](desktop/develop.md)

In detail:

- [Use the assistant chat](guides/assistant-chat.md) across all your projects
- [Use Desktop from Telegram](guides/desktop-telegram.md)
- [Work on a GitHub issue](guides/desktop-issues.md)
- [Explore project knowledge](guides/desktop-metaproject.md)
- [Make and share a page with folios](guides/desktop-folios.md)
- [Telegram module internals](./desktop-telegram-module.md)

## Metaproject

The `.metaproject/` folder: what is in it, how rules and skills work, and how to add your own.

- [Overview](metaproject/index.md)
- [Rules](metaproject/rules.md) and [skills](metaproject/skills.md): where they live and when an agent reads them
- [Write your own rules, skills and agents](metaproject/extend.md)
- [Everyday commands](metaproject/tools.md): graph, wiki, memory, health, tests, security
- [Update keryx and keep your changes](metaproject/updates.md)

In detail:

- [Workspace and lifecycle](./workspace-and-lifecycle.md)
- [Give an agent context about my repository](guides/give-an-agent-context.md)
- [Make agents follow my project's own rules](guides/apply-project-rules.md)
- [What every agent is told: the conduct block](guides/agent-conduct.md)
- [Give a subagent a name instead of a paragraph](guides/agent-catalog.md)
- [Build and review interfaces with UX guidelines](guides/build-and-review-ui.md)
- [Keep the wiki current](guides/keep-the-wiki-current.md)
- [The self-learning loop](./learning.md)
- [Move skills, rules, agents and memory between projects](guides/portability.md)
- [Shared Agent Context](guides/shared-agent-context.md) (experimental)
- [Module reference](./modules.md)

## Shell

`keryx shell`, the agent in your terminal.

- [Overview](shell/index.md) and [your first session](shell/first-session.md)
- [Screen and keys](shell/interface.md) and [slash commands](shell/commands.md)
- [Approvals and modes](shell/approvals-and-modes.md)
- [Sessions](shell/sessions.md): resume, fork, compact
- [Models and routing](shell/models-and-routing.md) and [settings](shell/settings.md)
- [One-shot runs](shell/automation.md) without a screen
- [Shell troubleshooting](shell/troubleshooting.md)

In detail:

- [Choose an approval mode: ask, trust, auto](guides/permission-modes.md)
- [Undo a turn with `/rewind`](guides/rewind.md)
- [Keep going with `/goal`](guides/goal.md)
- [Slate for external agents](guides/slate.md)
- [Record what an agent recommended and what you chose](guides/recommendation-journal.md)
- [Web search](guides/web-search.md), also [with your own SearXNG](guides/use-local-searxng.md)
- [Run an agent without giving it your machine](guides/contain-an-agent.md)
- [Drive a foreign ACP agent under keryx's policy](guides/acp-client.md)
- [Let an external agent write, then review its diff](guides/external-agent-write.md)
- [Run Keryx in the Herdr app](guides/herdr.md)
- [Diagnose shell startup](guides/shell-startup.md)
- [When the model provider fails](./shell-recovery.md) and [what is saved on exit](./shell-preservation.md)
- [Lifecycle hooks](./hooks.md)
- [The agent harness](./harness.md), the runtime behind the shell and Desktop

## CLI

- [Overview](cli/index.md) and [everyday tasks](cli/everyday-tasks.md)
- [Configuration](cli/configuration.md): files, variables, what wins
- [Use keryx in scripts](cli/scripting.md): JSON output and exit codes
- [Several shells and projects](cli/several-shells.md) at once
- [Commands by task](./commands-by-task.md), the same list as `keryx help`
- [CLI reference](./cli-reference.md): every command, flag and exit code

## Team Hub

A server you host that shares context, sessions and results between machines and people.

- [Overview](hub/index.md) ([на русском](./team-hub.ru.md))
- [Install it](hub/install.md) and [operate it](hub/operations.md)
- [The web application](hub/web-app.md)
- [Connect a project](hub/project-context.md) and [connect a machine](hub/machines.md)
- [Publish a folio](hub/folios.md)
- [Remote sessions](hub/remote-sessions.md) (beta)
- [Session sync](hub/session-sync.md) and its [reference](hub/session-sync-reference.md)
- [Access and security](hub/access-and-security.md)
- [Upgrade notes and releasing](./team-hub-deployment.md)

## Guides

**Manage work**

- [Run a piece of work as a flow](guides/run-a-flow.md)
- [Run a flow's tasks in lanes, one pull request each](guides/flow-task-lanes.md)
- [Work in several checkouts](guides/work-in-several-checkouts.md)

**Review**

- [Review a change](guides/review-a-change.md)
- [Review reference: rounds, limits, gates](guides/review-with-a-record.md)
- [Review every pull request with a bot](guides/review-as-a-pr-bot.md)
- [Review with nobody at the keyboard](guides/autonomous-review.md)
- [Let an arbiter answer policy questions](guides/review-arbiter.md)
- [Jev in the delivery loop](guides/jev-in-the-delivery-loop.md) and [what we measured](./jev-in-review.md)

**Automate and connect**

- [Automate work with schedules and triggers](guides/automate-work.md)
- [Get a GitHub and board digest on a schedule](guides/scheduled-digest.md)
- [Take work in from GitHub as cards in Telegram](guides/work-intake.md)
- [Run keryx in CI](guides/run-in-ci.md)
- [Give the agent tools from MCP servers](guides/use-mcp-servers.md)
- [Connect other coding agents](./integrations.md)
- [Drive keryx from a bot or another product](guides/drive-keryx-remotely.md)
- [Answer a remote approval](guides/answer-remote-approvals.md)

**Privacy**

- [Keep private work in-house](guides/keep-work-in-house.md)
- [Work without internet](guides/work-without-internet.md)

**Set up in detail**

- [Complete setup guide](./complete-setup-and-agent-workflows.md)
- [Playbook for an agent that installs keryx](./agent-installation-playbook.md)

## About keryx itself

- [Architecture](./architecture.md)
- [Write a rubric eval scenario](guides/write-a-rubric-scenario.md) for keryx's own stack packs
- [Changelog](https://github.com/MrCipherSmith/keryx/blob/main/CHANGELOG.md) and [releases](https://github.com/MrCipherSmith/keryx/releases)
- [Contributing](https://github.com/MrCipherSmith/keryx/blob/main/CONTRIBUTING.md)

These pages describe what the current version does. Plans and design documents are in the repository under `docs/requirements/`.
