<p align="center">
  <img src="https://raw.githubusercontent.com/MrCipherSmith/keryx/main/docs/assets/keryx-logo.png" alt="keryx" width="440">
</p>

<h1 align="center">keryx</h1>

<p align="center"><strong>One project-local brain for your AI agents and your team.</strong></p>

<p align="center">
  Version-controlled repository context for Codex, Claude, Cursor,<br>
  and any other AI coding agent.
</p>

<p align="center">
  <a href="https://github.com/MrCipherSmith/keryx/actions/workflows/ci.yml"><img src="https://github.com/MrCipherSmith/keryx/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@mrciphersmith/keryx"><img src="https://img.shields.io/npm/v/@mrciphersmith/keryx.svg" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

keryx turns what agents keep rediscovering about your repository into files in
the repository: code relationships, architecture, decisions, project rules,
relevant tests, code health and task state. They live in `.metaproject/`, as
Markdown and JSON. Every agent and every teammate reads the same context, and
you review it in a diff like the rest of the code.

This core is deterministic, runs on your machine, and needs no model. Keep using
Codex, Claude Code or Cursor on top of it, or use keryx's own agent: in the
terminal (`keryx shell`), in a macOS app (Keryx Desktop), or on several machines
through a server you host (Team Hub).

**Documentation: <https://mrciphersmith.github.io/keryx/>**

## Quick start

**Requirements:** `git` (>= 2.24) and `bun` (>= 1.3.14).

```bash
npm install -g @mrciphersmith/keryx
```

> **Mind the scope.** The unscoped name `keryx` on npm belongs to
> [an unrelated project](https://github.com/actionhero/keryx). Install
> `@mrciphersmith/keryx`; the command is called `keryx`.

No bun, git or node on the machine? Install the standalone binary:

```bash
curl -fsSL https://raw.githubusercontent.com/MrCipherSmith/keryx/main/scripts/install-binary.sh | bash
```

[Onboarding](docs/docs/onboarding.md#install) compares all four ways to install.

Then set up a project:

```bash
cd path/to/your-project
keryx init --yes             # create .metaproject/ and connect your agents
keryx gdgraph build          # code dependency graph
keryx test analyze           # test setup
keryx health run --changed   # code health
keryx dash                   # open the dashboard
```

`keryx init` leaves the files your team tracks alone. It writes its routing
block and hooks to per-developer, gitignored files. A team can
[commit them instead](docs/docs/workspace-and-lifecycle.md#where-the-block-goes-local-and-shared-scope).

### Connect a model provider

You need this only for keryx's own agent. The first `keryx shell` opens a
picker: choose a provider (Anthropic, OpenAI, Gemini, Ollama, OpenRouter,
DeepSeek and others, or any OpenAI-compatible endpoint), enter a key if it needs
one, and pick a model. ChatGPT, GitHub Copilot and Grok subscriptions work too:

```bash
keryx auth login openai-codex   # or: github-copilot, grok
keryx providers list            # what is connected
```

### Your first session

```bash
keryx shell
```

Ask it something about your project, for example "What breaks if I change
`src/payments/retry.ts`?". Useful from the start:

- `/help` lists every command.
- `/connect` and `/model` change the provider and the model.
- `/mode [ask|trust|auto]` sets how much the agent may do without asking.
- `/settings` shows all settings in one place.
- `/resume` continues an earlier session.

### The macOS app (preview)

The same agent and the same sessions in a window, with panels for changes, pull
request reviews, flows, a browser the agent can test your app in, and folios:

```bash
npm install -g @mrciphersmith/keryx@latest
keryx app install --relaunch
```

<p align="center">
  <img src="https://raw.githubusercontent.com/MrCipherSmith/keryx/main/docs/docs/images/desktop/index-overview.png" alt="Keryx Desktop: the session list, a chat where the agent tested a page, and the page in the browser panel" width="880">
</p>

See [Keryx Desktop](docs/docs/desktop/index.md).

### Where to go next

| You want to | Read |
|---|---|
| Understand the parts and choose what you need | [How the parts fit together](docs/docs/concepts.md) |
| Go through the first run step by step | [Onboarding](docs/docs/onboarding.md) |
| Make agents follow your rules, add your own skills | [Metaproject: rules, skills and how to extend them](docs/docs/metaproject/index.md) |
| Find a command | `keryx help`, or [Commands by task](docs/docs/commands-by-task.md) |
| Fix a problem | `keryx doctor`, or [Troubleshooting](docs/docs/troubleshooting.md) |

## Why keryx

An agent starts every task by working out what your repository already knows:
which files are connected, what a change affects, which decision constrains it,
which tests check it, what broke last time, and which rules apply. That work is
repeated for each task, each agent and each person, and the answers get lost in
chats and CI logs.

keryx puts those answers into the repository, versioned with the code.

| Need | keryx provides |
|------|----------------|
| Understand a change | Dependency and call graph, and the set of files a change affects |
| Recover the intent | An architecture wiki linked to the code |
| Avoid repeating an investigation | Project memory: lessons, decisions, constraints, known mistakes |
| Choose what to verify | Related tests for a file, and runs limited to what changed |
| Judge readiness | One health report and gate over lint, types, tests, coverage and complexity |
| Follow your conventions | Project rules and skills that agents load when the work needs them |
| Coordinate work | [Flows](docs/docs/guides/run-a-flow.md) with frozen acceptance criteria, and [saved reviews](docs/docs/guides/review-a-change.md) |
| Keep agents inside boundaries | Secret, personal data and prompt-injection scanning, permission modes, an OS sandbox |
| Work while you are away | [Schedules and triggers](docs/docs/guides/automate-work.md), and [work intake from GitHub](docs/docs/guides/work-intake.md) as Telegram cards |

## A typical agent workflow

```bash
keryx gdgraph affected src/payments/retry.ts   # what a change here touches
keryx wiki ask "How are payment retries designed?"
keryx memory search "payment retry"            # decisions and past failures
keryx test related src/payments/retry.ts       # what to run
keryx health run --changed                     # the result
```

Real output from a fresh clone of [express](https://github.com/expressjs/express),
right after `init`:

```console
$ keryx gdgraph build
gdgraph build complete: 139 nodes, 153 edges

$ keryx gdgraph affected lib/express.js
# Affected context for lib/express.js

## Dependencies
- lib/application.js
- lib/request.js
- lib/response.js

## Dependents
- examples/route-map/index.js
- examples/route-middleware/index.js
- index.js
```

### What lands in your repository

```text
.metaproject/
├── metaproject.json      # which modules are on
├── index.md              # the entry point every agent reads first
├── rules/                # bundled rules; rules/project/ holds yours and is read first
├── skills/               # bundled agent skills
├── project-skills/       # your own skills
├── wiki/                 # architecture, domain, decisions
├── memory/               # lessons, decisions, constraints
├── flows/                # managed work with acceptance criteria
└── data/                 # generated: graph, test and health reports
```

`keryx dash` shows it as a page:

<p align="center">
  <img src="https://raw.githubusercontent.com/MrCipherSmith/keryx/main/docs/assets/dashboard.png" alt="The keryx dashboard: health score, attention signals, and the enabled modules" width="880">
</p>

## The agent harness

keryx ships an agent runtime of its own. It starts each turn with the project's
graph, wiki, memory, rules and skills, and it cannot finish managed work by
simply saying that it is done.

```bash
keryx shell                                    # full-screen terminal interface
keryx shell --no-tui                           # plain terminal
keryx shell --provider ollama --model <model>  # local model
```

<p align="center">
  <img src="https://raw.githubusercontent.com/MrCipherSmith/keryx/main/docs/docs/images/shell/finished-turn.png" alt="keryx shell after a finished task: the approved patch, the test run and the summary" width="880">
</p>

- **Any provider.** The loop, tools and policy stay the same when you change the
  model. [Route kinds of work](docs/docs/shell/models-and-routing.md) to different
  models.
- **Permission modes.** `ask`, `trust` and `auto` decide what needs your yes.
  Commands that touch credentials always ask.
  [More](docs/docs/shell/approvals-and-modes.md)
- **OS sandbox.** Seatbelt on macOS and bubblewrap on Linux contain a command
  under the policy. [More](docs/docs/guides/contain-an-agent.md)
- **Durable sessions.** Resume, fork, search and export them, or undo a turn with
  [`/rewind`](docs/docs/guides/rewind.md).
- **Subagents.** Named agents with their own model and limits, and other coding
  CLIs as [child agents](docs/docs/guides/external-agent-write.md) whose changes
  you review before they land.
- **Open at both ends.** Use keryx [in an ACP editor](docs/docs/cli-reference.md#acp),
  connect [MCP servers](docs/docs/guides/use-mcp-servers.md), or
  [drive it over HTTP](docs/docs/guides/drive-keryx-remotely.md).

Start with [your first session](docs/docs/shell/first-session.md). The full tour,
including what it does not do yet, is on [the harness page](docs/docs/harness.md).

## Core capabilities

| Module | Command | Does |
|---|---|---|
| gdgraph | `keryx gdgraph` | File graph for TypeScript, JavaScript, Java and Python, with an optional symbol and call graph |
| gdwiki | `keryx wiki` | Architecture wiki with link checks and answers that cite their source |
| gdctx | `keryx ctx` | Short command, search and file output for agents. The full output stays on disk |
| memory | `keryx memory` | Lessons, decisions and constraints, with search |
| gdskills | `keryx skills` | Bundled skills, your own skills, routing and export to other agents |
| testing | `keryx test` | Related tests, runs limited to what changed |
| health | `keryx health` | Code health scores and a gate |
| tasks | `keryx flow` | Managed work with acceptance criteria, evidence and an accountable owner |
| security | `keryx security` | Secret, personal data and prompt-injection scanning, redaction, hooks |
| mcp (opt-in) | `keryx serve-mcp` | The metaproject as tools for any MCP client |
| sac (opt-in, experimental) | `keryx workspace` | [Shared Agent Context](docs/docs/guides/shared-agent-context.md) for one piece of work |

Everything except a few clearly named commands runs without a model. The
[module reference](docs/docs/modules.md) has the details, and
[limitations](docs/docs/limitations.md#commands-that-require-a-model-credential)
lists the commands that need one.

## Agent integrations

| Runtime | Integration |
|---------|-------------|
| Claude Code | Routing in `CLAUDE.local.md`, orientation and security hooks, MCP |
| Codex | Routing in `AGENTS.override.md`, orientation hook |
| Cursor | Rules and orientation, security hooks, MCP |
| OpenCode, VS Code | MCP through `keryx integrate opencode\|vscode` |
| Any other agent | The Markdown and JSON files in `.metaproject/` |

[Integrations](docs/docs/integrations.md) lists every supported agent and what
is installed for it. Routing files exist per checkout: run `keryx update` in a
new worktree.

## Privacy

The core sends nothing anywhere. An agent turn sends your prompt and its context
to the model provider you chose. When an OpenRouter credential is present, some
review helpers also use Jev, an external service. `keryx external off` blocks it
and a list of other providers you can edit. See
[Keep private work in-house](docs/docs/guides/keep-work-in-house.md). `keryx lab up` goes
further: an agent, a copy of the project and a local model in a Docker network
without internet. See [Work without internet](docs/docs/guides/work-without-internet.md).

## Team Hub

A server you host that shares project context, sessions, flows and folios between
machines and people. You can start and approve work on your own machines from a
browser or a phone. It never runs an agent itself. See
[how it works](docs/docs/hub/index.md) and
[how to install it](docs/docs/hub/install.md).

## Remote entry (opt-in, off by default)

`keryx serve` opens an authenticated HTTP door on your machine, so that a bot or
another product can use the same agent. See
[Drive keryx from a bot](docs/docs/guides/drive-keryx-remotely.md). In Keryx
Desktop, the [assistant](docs/docs/guides/assistant-chat.md) works across all
your projects from one chat, also through Telegram.

### Remote control from Telegram (opt-in, off by default)

`/remote-control` mirrors a running session into its own topic of a Telegram
group: send lines, get the replies, and answer approvals with buttons. Connect
your own bot once per machine with `/channels` in the shell, or in
[Keryx Desktop](docs/docs/guides/desktop-telegram.md).

From the topic you can also run a fixed list of
[slash commands](docs/docs/guides/drive-keryx-remotely.md#commands-from-the-topic),
such as `/status`, `/model` and `/resume`. Commands that widen what the agent may
do, such as `/mode trust`, run only after a Yes press, and others, such as `/mcp`,
stay local. A reaction on your message shows its state.

An answer you give with Allow or Deny is confirmed by the shell. If the shell no
longer waited for it, the message says "Not applied". If the shell did not reply in
time, it says that the answer was sent but is not confirmed.

Replies keep their shape: a table goes out as a real table, and nested lists stay
nested. The setting `remote.rendering` (`auto`, `rich`, `html` or `plain`, in
`/settings`) chooses how. A message Telegram refuses falls back to a simpler form
and is never dropped. `keryx remote format-sample` prints a sample of every mode,
and `/channels` shows the current one. See
[how replies look in Telegram](docs/docs/guides/drive-keryx-remotely.md#how-replies-look-in-telegram)
and the [setup, permissions and limits](docs/docs/guides/drive-keryx-remotely.md#remote-control-from-telegram).

## CI integration

```bash
keryx gdgraph build
keryx test analyze
keryx health run --changed
keryx health gate --strict-warn   # fails the job
```

See [Run keryx in CI](docs/docs/guides/run-in-ci.md). A GitHub Action can also
[review every pull request](docs/docs/guides/review-as-a-pr-bot.md).

## Requirements and compatibility

| | |
|---|---|
| macOS | Full support, including the complete sandbox. Keryx Desktop needs macOS 12 or newer |
| Linux | Full core support. The sandbox needs `bubblewrap` |
| Windows | Not tested. Use WSL |
| ripgrep | Needed for `keryx ctx rg` and the agent's code search |

Known gaps and what to use instead: [Limitations](docs/docs/limitations.md).

## Contributing

```bash
bun install
bun ./src/cli.ts --help
bun run check      # lint, types and tests
```

See [CONTRIBUTING.md](CONTRIBUTING.md). What changed in each release is in the
[changelog](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).
