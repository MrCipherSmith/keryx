# Assistant scenarios

End-to-end scenarios of the operator assistant (assistant v2, phase P1, AV-1.1/AV-1.2). Each one runs in-process:

- the assistant daemon (`runAssistant`) against the fake Telegram Bot API (`src/remote/fake-bot-api.ts`),
- the assistant chat: a real ACP server in the `assistant` profile, sharing the daemon's broker directory,
- a stand-in for Keryx Desktop on the ACP wire (takes `_keryx/assistant/incoming`, sends prompts, answers cards),
- a model that replays a recording.

A scenario asserts what the **owner** would see: Telegram messages, buttons and edits, and the frames the chat gets.

Run: `bun run scenarios:assistant`. The files are `*.scenario.test.ts`, so the normal `bun test` (and the full-suite CI
partitions, which run on every PR) pick them up too.

| file | scenario (AV-1.2) |
|---|---|
| `telegram-question` | 1 – a question in Telegram is answered in Telegram and in the chat |
| `project-question` | 2 – a project session's question with options: one button per option, a press continues the session |
| `desktop-answer` | 3 – answered in Desktop: the Telegram card says so and loses its buttons |
| `question-timeout` | 4 – the assistant's own question times out: withdrawn from Desktop and Telegram (one open bug, `test.todo`) |
| `provider-error` | 8 – the real provider error reaches Telegram and the chat; the next turn works |

Not yet: 5 (relay an owner answer), 6 (start a session on a chosen model), 7 (`keryx_query`), and a real project
session on a fixture repo (here the project side is the broker row a session raises).

## Recording format

`recordings/<scenario>.jsonl`: one **model round** per line, each line a JSON array of provider events in the
shape of `src/acp/fixture-provider.ts` (`text_delta`, `tool_call_start`, `tool_call_end` with `input` as a JSON
string, `usage_update`, `provider_error`, `model_end`). The replay provider answers the Nth model call with the Nth line,
so a recording is exactly the scripted round list the ACP wire tests build with `toolRound` / `textRound`, stored as
data. `loadRecording(name)` in `harness.ts` reads it.

## Next

AV-1.3: `--record` against a live provider, which captures the rounds a real model gave to a scenario's prompts into
this format, so a scenario can be re-recorded when the prompts or tools change. Until then recordings are written by hand.
