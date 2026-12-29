# How keryx fits together

keryx gives AI coding agents and people one shared, versioned description of a repository, and tools that work on top of it. This page explains the parts and helps you decide which ones you need.

## The parts

| Part | What it is | You need it when |
|---|---|---|
| **Metaproject** | The `.metaproject/` folder in your repository: code graph, wiki, memory, rules, skills, test and health reports, flows | Always. Everything else reads it |
| **CLI** | The `keryx` command. It creates the metaproject and keeps it current | Always |
| **Shell** | `keryx shell`, an AI agent in your terminal that knows the metaproject from the first turn | You want keryx's own agent in a terminal |
| **Keryx Desktop** | A macOS app over the same agent and the same sessions, with panels for changes, reviews, flows, a browser and folios | You prefer a window, or work on several projects at once |
| **Team Hub** | A server you host. It shares project context, sessions and results between machines and people | You work on more than one machine, or in a team |

You can stop after the first two. Codex, Claude Code, Cursor and other agents read the metaproject without the keryx shell.

```mermaid
flowchart LR
  subgraph repo["Your repository"]
    MP[".metaproject/<br/>graph · wiki · memory<br/>rules · skills · flows"]
  end
  CLI["keryx CLI"] -->|"creates, refreshes"| MP
  EXT["Codex · Claude Code · Cursor"] -->|"read, call the CLI or MCP"| MP
  AG["The keryx agent"] --> MP
  SH["keryx shell"] --> AG
  DT["Keryx Desktop"] --> AG
  HUB["Team Hub<br/>(optional, self-hosted)"] <-->|"context, sessions"| AG
```

## What happens in a normal task

1. `keryx init` creates the metaproject once and routes your agents to it.
2. An agent starts a task. It asks the graph what a change touches, the wiki why the code looks this way, and memory what went wrong before.
3. It reads your project rules and the skill for this kind of work.
4. It changes the code and runs the related tests.
5. For larger work, a [flow](guides/run-a-flow.md) holds the acceptance criteria and the evidence, and a [review](guides/review-a-change.md) records the findings.
6. What was learned goes back into memory and the wiki, in the same repository.

## Words used in this documentation

| Word | Meaning |
|---|---|
| Module | A part of the metaproject you can switch on or off: `gdgraph`, `gdctx`, `gdwiki`, `gdskills`, `health`, `testing`, `memory`, `tasks`, `security`, `mcp`, `sac` |
| Rule | A text an agent must follow in this project |
| Skill | Instructions for one kind of work, loaded when the work needs them |
| Flow | One managed piece of work with frozen acceptance criteria |
| Review package | The saved record of one review: scope, findings, decisions |
| Session | One conversation with the keryx agent, kept on disk |
| Permission mode | How much the agent may do without asking: `ask`, `trust` or `auto` |
| Provider | The service that runs the model, for example Anthropic, OpenAI or a local Ollama |
| Folio | One finished HTML page an agent made for you to read or share |

## What runs where, and what leaves your machine

- The graph, wiki index, memory search, tests, health and security scans run on your machine with no model.
- An agent turn sends your prompt and the context it needs to the model provider you chose. A local provider keeps that on your machine too.
- `keryx version check` asks the npm registry for the newest version.
- `keryx serve`, `keryx serve-mcp --http` and the Team Hub are off until you start them.
- Some review helpers use Jev, an external service, when a credential for it is present. [Keep private work in-house](guides/keep-work-in-house.md) shows how to switch that off.

## Where to go next

- [Install keryx and run it for the first time](onboarding.md)
- [Architecture](architecture.md), for people who work on keryx itself
