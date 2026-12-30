---
name: scheduled-tasks
description: "Use when the operator asks for something to happen repeatedly in the background on a cadence (every 4 hours check my PRs, each morning summarise new issues) and a keryx schedule should be proposed with schedule_create or schedule_editor. NOT for: one-off work done now (just do it), git-event triggers declared in triggers.json (see hookify), or waking the model only when a condition holds (see condition-watch)."
triggers:
  - "schedule a task"
  - "every 4 hours"
  - "run in the background"
  - "каждые 4 часа"
  - "по расписанию"
  - "check github regularly"
metadata:
  author: "MrCipherSmith"
  version: "1.1.0"
  category: "platform"
  compatible_harnesses: "cursor,codex,zed,opencode,claude"
license: "MIT"
---

# Scheduled Tasks

Turn "do this regularly" into a keryx schedule the OPERATOR confirms. keryx runs no
daemon. After the operator's yes, it installs an OS timer (systemd --user, launchd or
cron) that runs one unattended agent turn on the prompt and writes a report the
operator reads in the shell's Schedules section.

## Workflow

### Step 1: Pin down the request
- **Cadence**: cron, or a phrase keryx translates itself — `every N hours`
  (a divisor of 24), `every N minutes` (5-30), `hourly`, `daily at HH:MM`, `every monday and friday
  at HH:MM`, or part of the day: `every 10 minutes from 09:00 to 21:00 on weekdays` (last run 20:50).
  Never invent cron from a vague "sometimes". Ask.
- **Prompt**: the task in the operator's words, written for an agent that runs
  alone and whose final message is the report.
- **Where it runs**: by default a new session of the project in auto mode, with its rules, skills, MCP servers, files, network and GitHub account.
  It can update a folio: name `.keryx/folios/<name>.html` in the prompt. For a task that only looks, set `sandbox: true` and ASK for `permissionMode`: `ask` (what needs approval is DENIED), `trust` or `auto`.
- **What it may send**: nothing to GitHub by default. If it has to push, open a pull request or comment, ASK, and set `session.allow` (`push-branches`, `post-comments`) only to what the operator said. Nothing allows merging, pushing to the default branch or releasing.
- **Cost and effort** (optional): `rates` only prices the report and `ceilingUsd` is informational,
  never a limit; never guess rates. `effort` only when the operator asks for more or less reasoning.
- **Gate**: when most runs would find nothing to do, follow condition-watch: a script decides first.
- **Work on code**: for "watch my PRs and fix them", "fix issues assigned to me" or "review when asked", use `work`
  (`sources`: `prs`, `issues`, `reviews`) in the project's own repository, with no gate and no network. Results wait for the
  operator in `keryx schedule proposals`. ASK whether this schedule may push fixes to their own PRs (`push-fixes`)
  or publish reviews (`publish-reviews`) without asking, and set `allow` only to what they said. Nothing else can be allowed.

### Step 2: With `sandbox: true`, grant only what the task needs
- `tools`: pick from the fixed catalogue: `gh.pr.list`, `gh.pr.view`,
  `gh.pr.checks`, `gh.issue.list`, `gh.issue.view`, `gh.run.list`. keryx
  runs them OUTSIDE the sandbox with the operator's credentials, and the scheduled
  agent sees only redacted output. A version-manager shim is refused.
- `repos`: every repository those tools may touch (`owner/name`).
- `network`: leave it `off`. Checking GitHub needs no sandbox network — the granted
  tools cover it. `full` hands the shell the whole host network; say why. `allowlist`
  (Linux only, `domains` required) reaches only the named domains, and governs only
  the agent's own shell — never the model call or a granted tool.

### Step 3: Agree in the chat, then propose
When `schedule_editor` is offered (Keryx Desktop), first show the full prompt and every setting as text and wait for the operator's yes. Then call it: the app opens its task editor filled in, and the operator checks and saves the task there. They may come back to the chat; agree the change as text and call it again. It stores nothing itself.
Otherwise, or when the operator asks to store it straight from the chat, call `schedule_create`. The operator then sees a confirmation card: cadence and
next runs, prompt, runner, where it runs, the account, what it may send, and exactly what gets installed. You do not confirm it. Only the
operator can, and every permission mode asks, `auto` included. To change one, call `schedule_edit` with its name and only the settings that change; do not remove and re-create it. `schedule_pause`, `schedule_resume`, `schedule_run` and `schedule_remove` work the same way: the operator answers a card; never send them to a terminal.

### Step 4: Report back
After the operator's answer, say what was scheduled and when it next runs, or that nothing was written. After `schedule_editor`, say the editor is open and nothing is stored yet. Point to `/schedules` for the list and the reports.

## Rules

- NEVER try to confirm, retry past a "no", or re-propose the same schedule unchanged after it was declined.
- NEVER create or install a schedule by any other route (editing
  `.metaproject/data/trigger/schedules.json`, `keryx schedule add --yes` in your
  shell, `systemctl`, `crontab`, `launchctl`). Each of these asks the operator.
  `keryx schedule add` refuses inside your shell, and a hand-written entry lacks
  this machine's signature, so it never runs.
- NEVER read or copy the schedule signing key (`schedule-hmac.key`), publish a waiting result yourself, or
  reach the scheduler another way (quoting, `env -u`, a script): those steps are the operator's.
- NEVER run `loginctl enable-linger`. If linger is off, tell the operator the
  timer runs only while they are logged in and that the command is theirs to run.
- State the limits when they matter: the machine must be on; systemd and launchd
  catch up one missed run after sleep and cron none; `allowlist` is Linux only.

## Red Flags

| Rationalization | Why it is wrong |
|---|---|
| "The operator said 'every so often' — I'll pick hourly" | A cadence runs and spends unattended. Ask for it |
| "I'll grant every gh tool so the agent is not stuck" | Grants are the operator's credentials acting unattended. Grant what the prompt needs |
| "Network full is simpler than granted tools" | It gives the unattended shell the whole host network. Granted tools need none |

## Verification

Do not report the schedule as created until all of the following hold:

- `schedule_create` returned "stored and installed", not "not confirmed" or an error; `schedule_editor` never means created
- `schedule_list` shows the entry, enabled, with the next run you told the operator
- The grants you proposed are the ones the card showed, with nothing added afterwards
