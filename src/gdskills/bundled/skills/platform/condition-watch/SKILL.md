---
name: condition-watch
description: "Use when a schedule should wake the model only if something happened (tell me when the build breaks, check every 10 minutes but spend no tokens while all is well): writes the check script, tests it, and attaches it to a keryx schedule as its gate. NOT for: a scheduled task whose every run needs the model, or pausing and removing schedules (see scheduled-tasks)."
triggers:
  - "wake the model only when"
  - "watch for a condition"
  - "without spending tokens"
  - "check script before the model"
  - "gate script"
  - "не тратить токены"
  - "при выполнении условия"
  - "следи и сообщи когда"
metadata:
  author: "MrCipherSmith"
  version: "1.0.0"
  category: "platform"
  compatible_harnesses: "cursor,codex,zed,opencode,claude"
license: "MIT"
---

# Condition Watch

Split "watch X and do Y" into a script that costs nothing and a model turn that runs only when
the script finds something. keryx calls the script a gate: it runs first on every fire, and its
output decides.

| The script | keryx does |
|---|---|
| exits 0 and prints nothing | records `skipped-no-work`; no model, no tokens |
| exits 0 and prints lines | starts one turn with those lines as its work items |
| fails on network or credentials | records `gate-unreachable`; starts nothing |
| fails any other way, or times out | starts one FULL turn, at most once per `fallbackIntervalMinutes` |

## Workflow

### Step 1: Split the request
- **Condition**: a fact a script can read and compare: a status, a count, a date, a file's
  age, an HTTP code. "Is this email important?" is not one. Then let the script find the
  candidates (new emails) and leave the judgement to the turn.
- **Work**: what the model does with each item. This becomes the schedule's `prompt`.
- **Cadence**: the script is cheap, so it may run often.

If no part of it can be checked without a model, say so and use scheduled-tasks.
Ask for what the request does not say and you cannot look up: a threshold, a URL, a repository.

### Step 2: Write the script
Prefer `sh`; use `python3` for JSON or dates. Under 150 lines, because the operator reads all of
it on the card.

- One line per item, starting with what identifies it: `PR #12 failed CI: Fix login`. The same
  event must print the same line every time. A counter, an age or a timestamp in the line makes
  it a new event on every fire. Print `disk / is over 90%`, never `disk / is at 91.3%`.
- Start `sh` with `set -eu`. Put a fetch in its own assignment, `out=$(curl -fsS "$url")`, so its
  failure stops the script. In a pipe the failure is lost and looks like "nothing happened".
- `grep` exits 1 when nothing matches, which is a failure under `set -e`. End such a filter with
  `|| true`, and only the filter, never the fetch.
- When the failure IS the condition (a site is down), catch it and print the item.
- Name programs outside `/usr/bin`, `/bin` and `/usr/local/bin` by absolute path (`command -v gh`):
  a timer does not have the operator's `PATH`.
- Only read. No writes, no messages, no state file: keryx remembers which lines were dealt with.
- No secret in the text; it is stored with the schedule. Use a signed-in tool (`gh`).
- Do not name this project's path; keryx refuses it, because an agent can edit the project. Ask
  the remote: `git ls-remote <url>`, `gh ... --repo owner/name`.

```sh
set -eu
runs=$(/usr/local/bin/gh run list --repo owner/name --branch main --status failure --limit 10 \
  --json databaseId,workflowName --jq '.[] | "run \(.databaseId) failed: \(.workflowName)"')
if [ -n "$runs" ]; then printf '%s\n' "$runs"; fi
```

### Step 3: Test it where the timer runs it
Save it to a temporary file and run it with the timer's environment, from an empty directory:

```console
$ cd "$(mktemp -d)" && env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin sh /tmp/check.sh; echo "exit $?"
```

See both answers with your own eyes: **quiet** (no output, exit 0) and **found** (the expected
lines, exit 0). When the real state gives only one, force the other: lower the threshold, or point
a copy at a repository or URL that has the event. Then break the fetch (a wrong host) and
check that the script exits non-zero.

### Step 4: Propose the schedule
Call `schedule_create`, or `schedule_editor` where scheduled-tasks says so, with the usual fields and `gate`:
- `script`: the tested text, unchanged; `interpreter` unless it is `sh`.
- `onlyNew`: leave it on, so a build that stays red starts one turn, not one every ten
  minutes. Set `false` only when the operator wants a turn on every fire while it lasts.
- `timeoutSeconds`: 60 is enough for most checks.
- `fallbackIntervalMinutes`: 1440. A broken script then costs at most one full turn a day.

Write `prompt` for both cases: what to do with each listed item, and what to do when the script
failed and there is no list (report the script's error, change nothing).

Without `schedule_create` (another harness), give the operator the command for their own terminal:
`keryx schedule add ... --gate-script <file> --gate-only-new --gate-fallback-minutes 1440`.

### Step 5: Report back
Say what is checked, how often, what wakes the model, and which of the two answers you saw for real and
which you forced. State the limit: the machine must be on.

## Rules

- NEVER propose a script you did not run. The operator's yes lets it run unattended with their
  credentials, outside the sandbox.
- NEVER change the script between the test and the card. A change means testing again.
- NEVER swallow a fetch error (`|| true`, `2>/dev/null`) to make the script quiet.

## Red Flags

| Rationalization | Why it is wrong |
|---|---|
| "It printed nothing, so it works" | A misspelled filter prints nothing too. Make it find something first |
| "It ran fine in my shell" | The timer has another `PATH` and directory. `gh` not found means a full turn every fallback interval |
| "I'll add the current value, it is useful" | The line then changes on every fire and every fire starts a turn |
| "The model can check the condition itself" | Then every fire costs a turn, which is what the operator asked to avoid |

## Verification

Do not report the watch as created until all of the following hold:

- You saw the script answer quiet and found, both with exit 0, in the timer's environment
- `schedule_create` returned "stored and installed", not "not confirmed" or an error
- `schedule_list` shows the entry, enabled, with the next run you told the operator
