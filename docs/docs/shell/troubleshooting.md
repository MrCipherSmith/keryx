# Shell troubleshooting

Problems with `keryx shell` itself: it does not start, a provider fails, the screen
stops reacting. For the installation, run `keryx doctor` first: it prints a fix next
to every problem it finds.

## A provider fails

| What you see | What to do |
|---|---|
| `[recovering]` with an attempt number | A temporary error: rate limit, overload, network. The shell waits and tries again by itself. `Esc` stops it. |
| An authentication error | Open `/connect` and press **[Test]**. For a subscription, sign in again with `keryx auth login <provider>`. |
| The model list is empty | `keryx providers status --refresh` prints the reason for each provider. |
| An error about an unknown field or parameter | Run `keryx model probe <provider>/<model>`. |
| `[output limit]` | The answer hit the output budget. The agent continues in smaller steps. Raise `KERYX_MAX_OUTPUT_TOKENS` if the model allows more. |
| `[thinking]` | A small model thought for a long time without taking a step. keryx stopped it and asked for the next step. If it happens often, give it a smaller task or use a stronger model. |
| `[repeat]` | The model goes in circles: one reply repeats the same text, or several steps in a row bring nothing new. keryx stops the reply or asks for another approach. After 12 such steps the turn ends. Say more exactly what to do, or use a stronger model. |
| `timed out waiting` twice, then `The model server took the request but did not answer` | Check that the server runs and is not busy. A slow computer may only need more time: set `KERYX_MODEL_SILENCE_TIMEOUT` to more seconds. |

How long the shell waits and what is never retried:
[Interactive shell recovery](../shell-recovery.md).

## The screen does not react

The spinner moves but keys do nothing? From another terminal:

```bash
kill -USR2 <pid of keryx>
```

Every session then opens its keyboard input again. The usual cause is an old Bun
version; keryx needs [1.3.14 or newer](../onboarding.md#bun-version).

If it happens again, start with `keryx shell --debug`. It records terminal input
state, key names (never the text you type), dialogs and tool calls, and a second process
restores the input when it stops. The log is in the `debug` folder of the
[keryx data folder](../cli/configuration.md#user-files); `debug/latest.txt` names the
newest one.

## The screen looks wrong

- Broken lines or symbols: use a font with box-drawing characters, or
  `keryx shell --no-tui`.
- Unreadable colours: `/theme auto`, or a light theme on a light terminal.
- No room for the text: `Ctrl+L` makes the sidebar narrow.
- `Shift+Enter` sends the message: use `Alt+Enter`.

## A tool call hangs

`Esc` interrupts the turn. If you want to report the problem, type `/diag` first,
while it hangs. It writes the running calls, how long each stage took and the
waiting questions to a file and prints the path. The file is in the `diagnostics`
folder of the keryx data folder. Read it before you attach it to an issue.

## "The session is open in another shell"

A session has one writer. Fork it with `keryx shell -r <id> --fork`. If the other
shell crashed, use `--take-over`; keryx allows it only when that shell stopped
reporting. `keryx sessions list` shows `live` or `stale`.

## The agent does not see my files or rules

- Start the shell in the project folder. Sessions and rules belong to it.
- Code search needs `rg` (ripgrep) on `PATH`. `keryx doctor` checks it.
- The code graph shows the state of the last build. Run `keryx gdgraph build` after
  you add, move or delete files.
- A `.env` file in the project is not loaded, on purpose. Export the variables, or save
  the key with `/connect`.

## The agent stops too early or asks too much

- "Increase limit and continue": a turn has 40 rounds in `ask` and 200 in `trust`.
  Accept, or change the mode with `/mode`.
- It asks for ordinary commands after reading a web page: text from outside could
  contain instructions, so keryx asks again in that turn. The `why:` line says so.
- It asks for the same command again: **Always allow** usually remembers the exact
  command. Another argument is another command.
- `[route blocked: …]`: the routing table names a model that cannot be used now. See
  [When routing stops a turn](models-and-routing.md#when-routing-stops-a-turn).

## The first start is slow

Set `KERYX_SHELL_STARTUP_TRACE` to a file name to see where the time goes:
[Diagnose shell startup](../guides/shell-startup.md).

## Still stuck

Open an issue with the output of `keryx doctor`, the terminal and operating system, and
the `/diag` file, after you removed anything private from it:
[github.com/MrCipherSmith/keryx/issues](https://github.com/MrCipherSmith/keryx/issues).
