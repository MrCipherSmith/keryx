# Use keryx in scripts

keryx commands are made to be called by programs too: they print plain text without
colours when the output is not a terminal, many offer JSON, and the exit code tells
success from failure. This page has the rules and the exceptions.

## JSON output

Commands that report something take `--json`:

```bash
keryx doctor --json | jq -r '.checks[] | select(.status != "ok") | "\(.id): \(.detail)"'
keryx providers status --json | jq -r '.providers[] | select(.status == "ok") | .name'
keryx sessions list --json
keryx bus list --json
keryx test related src/notes.ts --json
```

`keryx help <command>` shows whether a command has it. The JSON goes to standard output and
messages for people to standard error, so do not join them with `2>&1`. Where the
output has a `schemaVersion`, check it: the number changes when the format does.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Done. |
| `1` | Failed, refused, or called with wrong arguments. |
| `2` | Used by some commands for a usage error or data they cannot read. The [CLI reference](../cli-reference.md) says which. |
| `127` | `keryx ctx run`: the command does not exist. |

Treat every code other than `0` as a failure. These cases are easy to get wrong:

| Command | Behaviour |
|---|---|
| `keryx shell --print` | `1` when the model gave no answer. `0` also when a tool was refused. See [Check whether it worked](../shell/automation.md#check-whether-it-worked). |
| `keryx health gate` | `1` when the gate fails, and also when there is no report yet. Run `keryx health run` first. |
| `keryx doctor` | `0` with warnings; `1` only when a check fails. |
| `keryx version check` | `0` also when the registry cannot be reached. |
| `keryx wiki ask` | `0` also when nothing matched. |
| `keryx sandbox status` | A report, always `0`. |
| `keryx ctx rg` | Like ripgrep: `1` when nothing matched. |
| `keryx ctx run -- <command>` | The exit code of the command it ran. |

## Without a terminal

A command that would ask a question refuses when there is no terminal, instead of waiting.
Give the answer as a flag:

| Command | Flag |
|---|---|
| `keryx init`, `keryx update` | `--yes` |
| `keryx update` with changed files | `--accept-version` or `--keep-existing` |
| `keryx providers remove`, `keryx sessions forget`, `keryx sessions pull` | `--yes` |
| `keryx providers add` | `--key-stdin` |

Pass a secret on standard input or in an environment variable, never as an argument:
arguments are visible to other processes.

```bash
keryx providers add deepseek --key-stdin < key.txt
```

## A check before a push

```bash
#!/usr/bin/env bash
set -euo pipefail

keryx sync --apply
keryx test run --changed
keryx health run --changed
keryx health gate
```

For a server, use the ready-made steps in [Run keryx in CI](../guides/run-in-ci.md).

## Run an agent from a script

| You need | Use |
|---|---|
| One task on your machine | [`keryx shell --print`](../shell/automation.md) |
| A recorded run with a strict policy | [`keryx harness`](../harness.md) |
| Regular runs | [`keryx schedule`](../cli-reference.md#schedule) and [`keryx trigger`](../cli-reference.md#trigger) |
| Your own client | [`keryx acp`](../guides/acp-client.md) over standard input and output |

A command started by an agent has `KERYX_TOOL_CALL=1` in its environment. Your scripts can
use it to skip questions or expensive work.
