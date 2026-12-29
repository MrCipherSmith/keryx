# Metaproject

The metaproject is the `.metaproject/` folder that keryx keeps in your repository.
It holds what an AI agent needs to know about the project: rules, skills, a code
graph, a wiki, decisions, test and quality reports. This page is for anyone who
sets keryx up in a project or wants to know what an agent reads there.

## Why it exists

Without it, every agent session starts from zero: the agent reads files at random
to find out how the project is built, which conventions it follows and what was
decided before. The metaproject writes that down once, as Markdown and JSON next to
the code. Claude Code, Codex, `keryx shell` and Keryx Desktop all read the same
folder, and your team reviews it in pull requests like any other file.

## Set it up

```console
$ cd your-project
$ keryx init --yes
$ keryx gdgraph build
```

`init` creates `.metaproject/`, turns on nine modules, installs git hooks and finds
the project's stack. `gdgraph build` creates the code graph, which `init` leaves to
you. Without `--yes`, `init` asks which modules you want.

Check the result:

```console
$ keryx modules status
$ keryx standard validate
$ keryx doctor
```

`modules status` lists what is on, `standard validate` checks the folder's shape,
and `doctor` names anything that is missing or out of date, with the command that
fixes it.

## How an agent finds its way

Nothing here depends on the agent knowing keryx commands. The path is a chain of
small files, and each one points to the next:

```mermaid
flowchart LR
  E["CLAUDE.local.md /<br/>AGENTS.override.md"] --> I[".metaproject/index.md"]
  I --> C["skills/catalog.md"]
  I --> W["wiki/index.md"]
  I --> T["keryx commands"]
  C --> S["a skill"]
  S --> R["rules for these files"]
```

1. **The entrypoint.** `init` writes a short block into `CLAUDE.local.md` (Claude
   Code) and, if the project has an `AGENTS.md`, into `AGENTS.override.md` (Codex). It tells the agent to read
   `.metaproject/index.md` before it does anything else. Both files are local to
   your clone and ignored by git; your team's `CLAUDE.md` and `AGENTS.md` are not
   changed. `keryx shell` puts `index.md` into its own system instruction.
2. **The index.** `index.md` is a short table: what the agent needs, and which file
   or command gives it. It also carries the
   [conduct rules](../guides/agent-conduct.md) that every agent must follow.
3. **The skill.** For implementing, reviewing or planning, the index points to
   `skills/catalog.md`, where the agent picks a [skill](skills.md): the instructions
   for that kind of work.
4. **The rules.** The skill asks keryx which [rules](rules.md) apply to the files it
   is about to change, and reads those.

Only the first two files are read every time. Skills and rules are read when the
task needs them, so a large library does not fill the agent's context.

## Rules, skills, agents: what is the difference

| | Answers | Example | Page |
|---|---|---|---|
| **Rule** | What must be true of the code | "Money is integer cents" | [Rules](rules.md) |
| **Skill** | How to do a kind of work | "Review a pull request" | [Skills](skills.md) |
| **Agent definition** | Who does it: a role, its tools, its model tier | "Read-only security auditor" | [Agent catalog](../guides/agent-catalog.md) |

Keryx ships a set of each. You add your own beside them:
[write your own rules, skills and agents](extend.md).

## What is in the folder

| Path | What it holds | Who writes it |
|---|---|---|
| `index.md`, `routing.md` | Where to look for what | keryx |
| `metaproject.json` | Modules, settings and the list of your skills and rules | keryx commands |
| `rules/core`, `process`, `activity`, `stacks` | Rules that come with keryx | keryx |
| `rules/project/` | **Your rules** | you |
| `skills/` | Skills that come with keryx, and `catalog.md` | keryx |
| `project-skills/` | **Your skills and reviewers** | you |
| `agents/` | **Your agent definitions** (not created until you add one) | you |
| `wiki/` | Architecture, domain, business rules, decisions | you and agents |
| `memory/` | Lessons, decisions, constraints, known mistakes | you and agents |
| `flows/` | Tasks tracked by `keryx flow` | `keryx flow` |
| `reviews/` | Saved review packages | `keryx review` |
| `*.config.json` | Settings of a module, for example `health.config.json` | created once, then yours |
| `data/` | Generated output: the graph, reports, logs | keryx commands |

Do not edit the folders marked "keryx": `keryx update` writes them again. What
happens to such an edit is described in
[Update keryx and keep your changes](updates.md). The full layout and the manifest
are in [Workspace & lifecycle](../workspace-and-lifecycle.md).

## Modules

Each part of the metaproject is a module that you can turn on or off:

| Module | What it gives | Command |
|---|---|---|
| `gdgraph` | Which file depends on which | `keryx gdgraph` |
| `gdctx` | Short output instead of long logs | `keryx ctx` |
| `gdwiki` | Project knowledge base | `keryx wiki` |
| `gdskills` | Rules and skills | `keryx skills` |
| `health` | Quality score and gate | `keryx health` |
| `testing` | Which tests to run, test reports | `keryx test` |
| `memory` | Decisions and lessons | `keryx memory` |
| `tasks` | Tracked work with acceptance criteria | `keryx flow` |
| `security` | Search for secrets, personal data and prompt injection | `keryx security` |
| `mcp` | The same tools over MCP. Off by default | `keryx serve-mcp` |
| `sac` | [Shared agent context](../guides/shared-agent-context.md). Off by default | `keryx workspace` |

```console
$ keryx modules disable health
$ keryx modules enable health
```

[Everyday commands](tools.md) shows what to run for each one.

## In Keryx Desktop

Desktop shows the graph and the wiki of a project without the terminal:
[Explore project knowledge in Desktop](../guides/desktop-metaproject.md).

## Where to go next

- [Rules](rules.md): the layers, and how keryx chooses the rules for a task.
- [Skills](skills.md): what a skill is made of, and how an agent gets to it.
- [Write your own rules, skills and agents](extend.md).
- [Everyday commands](tools.md): memory, health, tests, security and more.
- [Update keryx and keep your changes](updates.md): what to commit, what is overwritten.
