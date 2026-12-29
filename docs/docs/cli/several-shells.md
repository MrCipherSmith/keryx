# Several shells and projects

This page is for people who run more than one `keryx shell` at a time, or whose work
spans several repositories. It covers the agent bus, pauses and linked projects.

## The agent bus

Every shell in a clone, and in all git worktrees of that clone, joins a local message bus
when it starts:

```text
bus: joined as @agent-1 · 0 peers
```

Shells can see each other, send messages and ask each other to wait. The bus is a set of
files in the git folder of the clone. Nothing leaves the machine.

Give a shell a name you will recognise:

```bash
keryx shell --name api
```

### Send a message

Inside a shell:

```text
/bus list
/bus @api The schema is merged, you can regenerate the client
/bus reply #12 Done
/bus name client
```

From a terminal or a script:

```bash
keryx bus list
keryx bus send @api --kind question "Is the migration ready?"
keryx bus log --limit 20
```

`@all` reaches everyone. A message is context for the agent that receives it, not an order
from you: it does not lift any approval. An idle agent wakes up for a question, a reply, a
handoff, or a notice sent to its name.

### Ask the others to wait

A pause stops new turns in other shells while you do something that would disturb them:

```bash
keryx bus pause @all --reason "Rebasing the branch" --ttl 30m
keryx bus list                 # shows the pause and its id
keryx bus resume <leaseId>
```

| `--scope` | Effect |
|---|---|
| `turns` (default) | New turns wait. What you type is kept and runs afterwards. |
| `git-publish` | Pushing and publishing ask for approval, in every permission mode. |
| `advisory` | Only a notice. |

A pause ends by itself after its `--ttl`: 30 minutes by default, from 1 minute to 4 hours.
In a shell, `/bus pause`, `/bus resume` and `/bus override` do the same; `override` releases
only your own shell.

`keryx bus` commands that change something are refused inside an agent's tool call. An agent
uses its own bus tools.

### Messages from other programs

A script or another agent can report to a running shell:

```bash
keryx report --to @api "The nightly build is green"
```

The shell shows it as unverified.

### Turn the bus off

`KERYX_BUS=off` does it for one process. In CI it is off by itself.

## Use worktrees for parallel work

Two agents in one folder overwrite each other's changes. Give each a git worktree; they
still share the bus:

```bash
git worktree add ../notes-app-search -b search
cd ../notes-app-search
keryx shell --name search
```

`keryx worktree` prepares a new worktree with environment files and dependencies; see
[`worktree`](../cli-reference.md#worktree).

## Link projects

When a task touches more than one repository, link the others to the project you start from:

```bash
keryx ref add ../notes-api --name api --note "HTTP API of the notes app"
keryx ref list
keryx ref remove api
```

The agent then knows that the folder exists, what it is and where its own rules are. It can
start a helper agent inside it. That always asks you first, even for reading, because it
leaves the project.

The list is in `.metaproject/linked-projects.json`. Paths are relative, so it works for
everyone who keeps the repositories side by side. Removing a link does not touch the
folder. In the shell, use `/ref`.

## Which projects keryx knows

`keryx projects list` shows the projects registered on this machine. The registry is used
when a project is chosen from outside, for example from Telegram; the shell does not need
it. See [`projects`](../cli-reference.md#projects).
