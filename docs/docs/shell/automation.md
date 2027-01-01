# One-shot runs

`keryx shell --print` runs one task without the interface and exits. It is for
scripts, editor tasks and quick questions from another terminal. For work that must
be recorded or gated in CI, use [`keryx harness`](../harness.md) or
[Run keryx in CI](../guides/run-in-ci.md) instead.

## Run one task

```bash
keryx shell --provider ollama --model llama3.1:latest \
  --print "Which files define the public API?"
```

`-p` is the short form. Name the provider and the model in a script: without a saved
choice the shell asks for them and there is nobody to answer. A key saved in keryx
works here as in the full shell. If you saved another server address for the provider,
add it with `--base-url`: together with `--provider` and `--model` the saved address is
not used, and the key goes to the provider's default one.

The answer goes to standard output, together with the start banner and the tool
lines. To read the result with a program, use the [events file](#read-the-result).

## Decide what it may do

Nobody can answer a question during a `--print` run, so a call that needs approval is
refused and the agent goes on without it.

| You want | Start with |
|---|---|
| Reading and explaining only | the default mode; edits and commands are refused |
| Edits and ordinary commands | `--trust`; commands that [cannot be taken back](approvals-and-modes.md#what-trust-asks-about) are refused |
| Everything | `--auto`, in a container or a throw-away checkout only |

Remove tools the task does not need:

```bash
keryx shell -p "Summarise the open TODO comments" \
  --allow-tools read_file,search_code,list_dir
```

`--deny-tools` removes single tools, `--allow-tools` keeps only the named ones. Both
take a comma-separated list, can be repeated, and work in an interactive session too.
An unknown name stops the run and prints the valid ones.

## Always set a retry limit

When the provider is down or overloaded, the shell keeps trying until someone cancels
it. A script must set a limit:

```bash
keryx shell -p "…" --retry-limit 60
```

After 60 seconds of waiting for one request, the turn ends with the provider's error.
The option belongs to line mode, which `--print` always uses.

## Read the result

`--events-file` appends one JSON object per line:

```bash
keryx shell -p "Run the tests and fix what fails" --trust \
  --retry-limit 60 --events-file run.ndjson
```

| `type` | Fields |
|---|---|
| `turn_start` | `prompt`, `provider`, `model` |
| `assistant` | `text` |
| `tool_call` | `name`, `input` |
| `tool_result` | `name`, `isError`, `output` |
| `usage` | `usage`: `inputTokens`, `outputTokens`, `totalTokens`, `exact` |
| `recovering` | `attempt`, `delayMs`, `at` |
| `turn_end` | `text`, `toolCalls`, `usage`, and `errorMessage` when the turn failed |

Long fields are cut at 4000 characters; `--events-max-field <n>` changes that. The file
holds prompts and tool output, so treat it like a log with private content.

## Check whether it worked

`--print` exits with `0` when the model answered and with `1` when it did not: a provider
error, a stopped turn or an empty reply. The reason is in `errorMessage` of the last
`turn_end` event.

A refused tool or a failed test does not change the exit code, because the model still
answers. If the result matters, check it yourself after the run, for example with your
tests.

```bash
#!/usr/bin/env bash
set -euo pipefail

log="$(mktemp)"
if ! keryx shell -p "Update the changelog for the last commit" --trust \
  --retry-limit 60 --events-file "$log"; then
  jq -rs 'map(select(.type == "turn_end")) | last | .errorMessage // "no answer"' "$log" >&2
  exit 1
fi
jq -rs 'map(select(.type == "turn_end")) | last | .text' "$log"
```

## Start an interactive session with a task

Without `--print`, a prompt on the command line is the first message of a normal
session:

```bash
keryx shell "Explain the failing test in test/notes.test.ts"
```

Quote it as one argument, and put `--` before a prompt that starts with `-`.

## Other ways to run without a person

- Scheduled tasks and triggers: the guide [Automate work](../guides/automate-work.md), and the
  reference of [`keryx schedule`](../cli-reference.md#schedule) and
  [`keryx trigger`](../cli-reference.md#trigger).
- From an editor: [Use keryx as an ACP agent](../guides/acp-client.md).
- From a phone: [Drive keryx remotely](../guides/drive-keryx-remotely.md).
