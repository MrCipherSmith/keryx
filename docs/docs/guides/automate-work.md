# Automate work with schedules and triggers

keryx can do work while you are away. There are two tools, and the first is the one most people need:

| You want | Use |
|---|---|
| An agent does a task on a timetable, for example "check my open pull requests every 4 hours" | A **schedule** |
| Something happens after a git event, such as a graph refresh after a merge, or a flow's next task runs overnight | A **trigger** |

keryx has no background service for this. Your system's own scheduler (systemd, launchd or cron) starts each run, so the machine must be on.

## Schedule an agent task

In `keryx shell`, say it:

```text
Schedule a task every 4 hours: check my open PRs and tell me what needs attention.
```

`/schedule` opens the same form. From a terminal:

```bash
keryx schedule add --name pr-check --every "every 4 hours" \
  --prompt "Check the open pull requests and summarise what needs my attention." \
  --provider anthropic --model <model> \
  --tool gh.pr.list --tool gh.pr.checks --repo owner/name
```

keryx shows a **confirmation card** with the next run times, the prompt, the model, the network access and every tool the run may use. Nothing is saved or installed until you confirm.

### Times

Use `every 15 minutes`, `every 4 hours`, `hourly`, `daily at 09:30`, `weekdays at 08:00`, `every monday at 10:00`, or a five-field cron expression. Minutes must divide an hour evenly and hours a day.

### What an unattended run may do

Nobody is there to answer a question, so choose the mode with that in mind:

| `--mode` | The run |
|---|---|
| `ask` (default) | Reads only. Every command that would need your approval is denied |
| `trust` | Also runs ordinary commands, inside a sandbox |
| `auto` | Runs any command inside the sandbox, except those that touch credentials or hit another fixed limit |

- `trust` and `auto` need the OS sandbox and refuse to start without it.
- `--tool` names read-only GitHub tools, such as `gh.pr.list`. keryx runs them outside the sandbox with your account, and only for the repositories in `--repo`.
- `--network` is `off`, `full` or, on Linux, `allowlist` with one `--domain` per site. It covers the agent's shell commands, not the model call.
- Cost is reported after each run. It never stops one.

### Read the results and manage it

```bash
keryx schedule list
keryx schedule show pr-check      # with the last report
keryx schedule pause pr-check
keryx schedule resume pr-check
keryx schedule run pr-check       # one run now
keryx schedule remove pr-check
```

`/schedules` in the shell shows the same with keys for each action.

### Ready-made schedules

- `keryx schedule add --digest` sends a [GitHub and board digest](scheduled-digest.md) to Telegram. It covers this project's GitHub repository; name others with `--repo`.
- `keryx schedule add --review-pr <url>` [reviews a pull request](autonomous-review.md) with nobody at the keyboard.
- `--gate <program>` runs a check of your own first, and starts the model only when there is something to do.

## React to git events with triggers

You write triggers by hand in `.metaproject/triggers.json`:

```json
{
  "schemaVersion": 1,
  "triggers": [
    {
      "name": "refresh-after-merge",
      "on": { "kind": "event", "event": "post-merge" },
      "action": { "kind": "reconcile" }
    },
    {
      "name": "nightly",
      "on": { "kind": "schedule", "cron": "0 2 * * *" },
      "action": { "kind": "open-flow", "template": "Nightly maintenance", "skipIfOpen": true }
    }
  ]
}
```

| Action | Does |
|---|---|
| `reconcile` | `keryx sync --apply`: brings the graph and wiki up to date |
| `rebuild` | `keryx gdgraph build` |
| `open-flow` | Opens a flow with that title |
| `flow-next` | Reports the next task of a flow. With a `dispatch` block, an agent works on it |

```bash
keryx trigger install             # git hooks for the event triggers
keryx trigger schedule nightly    # prints a cron line and a systemd timer to install
keryx trigger run nightly         # one run now
keryx trigger status              # the last result of each
```

### Let an agent work on a flow's next task

A `dispatch` block names the provider, the model, its prices and a spending limit. The agent works in a separate worktree on a branch `trigger/<flow>-<task>`. keryx commits there and never pushes. A task counts as done when the turn ended normally, the branch has a commit and the health gate passes. Nobody has read the change at that point, so review the branch before you merge it.

The fields and refusal reasons are in the [CLI reference](../cli-reference.md#trigger).

## Limits

- A machine that is off misses runs. systemd and launchd catch up one run afterwards, cron does not.
- On Linux, user timers stop when you log out unless lingering is on. The card shows it.
- The sandbox works on Linux with `bubblewrap` and on macOS. Other systems cannot run `trust` or `auto`.
- More detail: [scheduled tasks need the machine on](../limitations.md#scheduled-agent-tasks-need-the-machine-on).
