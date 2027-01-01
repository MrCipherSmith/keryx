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

The agent proposes the schedule and you confirm it on a card. In Keryx Desktop you can also fill in a form, or [agree the task in a chat](../desktop/schedules.md#make-a-task-in-a-chat) and check the form before you save it. From a terminal:

```bash
keryx schedule add --name pr-check --every "every 4 hours" \
  --prompt "Check the open pull requests and summarise what needs my attention." \
  --provider anthropic --model <model>
```

keryx shows a **confirmation card** with the next run times in local time, the prompt, the model, where the task runs, the GitHub account it uses and what it may send. Nothing is saved or installed until you confirm.

### Times

Use `every 15 minutes`, `every 4 hours`, `hourly`, `daily at 09:30`, `weekdays at 08:00`, `every monday at 10:00`, or a five-field cron expression. Minutes must divide an hour evenly and hours a day.

For one run, name one time: `tomorrow at 10:00`, `in 2 hours`, `next friday at 10:00` or `2027-01-05 10:00`. keryx removes the timer after the run and keeps the report.

### When a run fails

keryx tells you once, with a notification on this machine and, when Telegram is connected and `keryx serve` runs, a message there. It stays quiet until the schedule works again or fails for another kind of reason: a key that is refused after an outage is a second message. `keryx schedule list` shows `FAILING` in the meantime.

To keep the work going when a provider is down or a key is refused, add a second model:

```bash
keryx schedule add ... --fallback-model <model> --fallback-provider <provider>
```

keryx tries the first model again for up to a minute. Then the run starts again on the second one, and the report, and the Schedules screen in Keryx Desktop, say which one did the work. More in the [CLI reference](../cli-reference.md#schedule).

### What an unattended run may do

By default each run is a new session of the project, in auto mode. It has what your own sessions there have: the settings, rules, skills, hooks, MCP servers, folios, subagents, the network and the GitHub account selected for the project. It can change the project's files and run commands as you. Nobody is there to answer a question, so whatever auto mode would still ask about is denied. The session is stored: the report names it, and you can open it and go on. keryx makes no `/rewind` points during such a run, so undo its changes with git.

It sends nothing to GitHub unless you allow it for this schedule:

| `--allow` | What the task may do alone |
|---|---|
| `push-branches` | Push to branches other than the default one, open and edit pull requests |
| `post-comments` | Post comments, and reviews as comments |

No permission merges, pushes to the default branch, approves, releases or publishes. keryx enforces this by reading the commands: a script that pushes, or an MCP server with its own token, is not seen. A command it cannot read (the program or the query is held in a variable, or a git alias is used) is refused, and so is adding a remote or changing its address.

When a run ends without doing its task, for example because the account cannot see the repository, it is recorded as `blocked`, not `ok`.

#### A task that only reads

`--sandbox` keeps the task away from the project's files and from everything you do not grant. Use it for a task that reads what strangers write. The options below belong to it, and any of them chooses it:

| `--mode` | The run |
|---|---|
| `ask` (default) | Reads only. Every command that would need your approval is denied |
| `trust` | Also runs ordinary commands, inside a sandbox |
| `auto` | Runs any command inside the sandbox, except those that touch credentials or hit another fixed limit |

- `trust` and `auto` in the sandbox need the OS sandbox and refuse to start without it.
- `--tool` names read-only GitHub tools, such as `gh.pr.list`. keryx runs them outside the sandbox with your account, and only for the repositories in `--repo`.
- `--network` is `off`, `full` or, on Linux, `allowlist` with one `--domain` per site. It covers the agent's shell commands, not the model call.
- Schedules created before project sessions existed stay in the sandbox. Move one with `keryx schedule edit <name> --session`, and back with `--sandbox`.
- Cost is reported after each run. It never stops one.

### Read the results and manage it

```bash
keryx schedule list
keryx schedule show pr-check      # with the last report
keryx schedule pause pr-check
keryx schedule resume pr-check
keryx schedule run pr-check       # one run now
keryx schedule remove pr-check
keryx schedule edit pr-check --every "every 10 minutes from 09:00 to 21:00 on weekdays"
```

`edit` takes the flags of `add`, only the ones to change. It shows what changes, before and after, and asks; the run history stays. Or ask the agent: "run pr-check only on weekdays". In Keryx Desktop, open the task on the [Schedules screen](../desktop/schedules.md#pause-change-remove).

A long task is easier to keep in a file: `--prompt-file task.md`. `--effort high` makes the model reason more in each run, if the model has such a level.

`/schedules` in the shell lists them too. Open one to read its report or to pause, resume, run or delete it:

![The /schedules window: five schedules with their state, next run and last result](../images/shell/schedules.png)

### Ready-made schedules

- `keryx schedule add --digest` sends a [GitHub and board digest](scheduled-digest.md) to Telegram. It covers this project's GitHub repository; name others with `--repo`.
- `keryx schedule add --review-pr <url>` [reviews a pull request](autonomous-review.md) with nobody at the keyboard.
- `keryx schedule add --work prs,issues,reviews` [repairs your pull requests, fixes issues and prepares reviews](#let-a-schedule-work-on-code).
- `--gate <program>` runs a check of your own first, and starts the model only when there is something to do.

### Start the model only when something happened

Many tasks check a condition and find nothing most of the time. Let a script do the check: it costs no tokens, and the model starts only when the script prints something. Ask the agent in `keryx shell` or Keryx Desktop:

> Every 10 minutes check whether the build on main of owner/name failed. If it did, explain why. Do not spend tokens while it is green.

The agent uses the `condition-watch` skill. It writes a short script, runs it the way the timer will, checks that it answers both ways, and proposes the schedule. The confirmation card shows the whole script. Read it: it runs outside the sandbox with your account.

![A confirmation card in the shell: the times, where the task runs, that it sends nothing to GitHub, the task, the model, and the text of the check script](../images/shell/schedule-card.png)

| The script | What happens |
|---|---|
| Prints nothing | The run is recorded as `skipped-no-work`. No model, no cost |
| Prints lines | One run, with those lines as its list of work |
| Prints the same lines again | Nothing, until they disappear and come back |
| Cannot reach the network, or is not signed in | Recorded as `gate-unreachable`. No model |
| Fails in another way | One full run, at most once in the interval on the card |

With your own script, use the command line:

```bash
keryx schedule add --name watch-build --every "every 10 minutes" \
  --prompt "Explain why each listed run failed. If there is no list, report the script's error." \
  --provider anthropic --model <model> \
  --gate-script ./check-build.sh --gate-only-new --gate-fallback-minutes 1440
```

An update of the system can replace the interpreter (`sh`, `python3`). keryx then refuses to run the schedule until you confirm it again with `keryx schedule edit <name>`, because the program is not the one you confirmed. `keryx schedule list` shows the refusal.

### Let a schedule work on code

```bash
keryx schedule add --work prs,issues,reviews --name watch-my-work --every "every 30 minutes" \
  --provider anthropic --model <model>
```

Each run looks at your open pull requests, the issues assigned to you and the pull requests that ask for your review. When nothing is new, no model starts. Otherwise the agent prepares fixes, each on its own local branch, and reviews. Nothing is sent to GitHub until you say so:

```bash
keryx schedule proposals          # what waits for you
keryx schedule publish <id>       # shows the whole change, asks, then sends it
keryx schedule discard <id>       # drops it
```

In Keryx Desktop, the results are on the [Schedules screen](../desktop/schedules.md#let-a-task-work-on-code) under **Waiting for you**. In a chat there, type `/schedules proposals`.

You can let one schedule send some results without asking. Decide this for each schedule when you create it:

| `--allow` | What the schedule may do alone |
|---|---|
| `push-fixes` | Push a fix to the branch of your own pull request |
| `publish-reviews` | Publish a finished review as a comment, in your name |

A new pull request for an issue always waits for you. No schedule can merge or push to the default branch.

Comments and issues are written by other people, and the agent reads them. It works in a sandbox with no network, and only comments from people with write access to the repository start work. Still, read a change before you publish it, and think about who can comment before you allow `push-fixes`.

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
- The sandbox works on Linux with `bubblewrap` and on macOS. Other systems cannot run `trust` or `auto` there.
- More detail: [scheduled tasks need the machine on](../limitations.md#scheduled-agent-tasks-need-the-machine-on).
