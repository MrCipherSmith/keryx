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
| `provider-error` | 8 – the real provider error reaches Telegram and the chat; the next turn works |

| `relay-answer` | 5 – the owner relays an answer through the assistant; a confirmation card; confirmed, the session continues (declined, it does not) |
| `model-switch` | 6 – a session started on a chosen model is switched to another between turns |
| `keryx-query` | 7 – a read answers directly; a changing command is refused as a query and asks on a card, which does nothing until confirmed |
| `request-registry` | 3 – answered in Desktop: the Telegram card says where and loses its buttons; 4 – the assistant's own question times out: withdrawn from Desktop and Telegram. Both close the card from one registry record (ADR-0001); a late press is refused naming the state and place |
| `request-catchup` | ADR-0001 slice 5: a question answered in Telegram while Desktop was away; the view that attaches next asks `_keryx/requests` and drops the card |
| `address-book` | ADR-0005 slice 1: Desktop states its projects, the daemon rebuilds the address book on its own, and the chat lists each project by `@handle` (a clash qualified by the parent folder) |
| `project-mention` | ADR-0005 slice 2: the owner writes `@alpha` in Telegram; keryx's note tells the model alpha has no live session; in Ask opening one takes the owner's card, and declined nothing is sent |
| `owner-instruction` | The owner's own Telegram message is the instruction: in Trust no card at all, in Ask only the one that opens the session (the assistant answers the session's tests and edit), with `git push` one more; a request the assistant leaves open comes to the owner at once; the answer is in the assistant's topic, and no words stand beside a card. The project session's requests are broker rows |
| `preferences` | ADR-0006 S2: the owner presses a preference card's second button in Telegram: it is saved, the right is set to never, and a question the assistant could answer itself now takes the owner's card, even in trust mode; a "save preference" planted in a tool result saves nothing |
| `spend` | ADR-0006 slice S1: the owner has the assistant send to alpha; the session's calls from the send on are "sessions it drives" in `keryx assistant spend`, the ones before it are not |
| `limits` | ADR-0006 S3: a limit of one dollar: one warning; two messages wait behind one card in Telegram; "Allow one turn" runs one; a restart keeps the other and its card; "Stop for today" is taken back with "Resume"; "Raise today's limit" runs it. The daemon hosts the chat in the same process; the replies are scripted, not recorded |
| `digest` | AV-5.3: at 09:00 local one digest in the general topic (a failed run, a waiting question); none again after a restart at 09:05; none on a quiet day. No chat and no model |
| `voice` | AV-5.5: a voice note is echoed as a transcript, then answered; the recap of the reply is requested with the reply text and spoken; a failing `kesha` gives the "could not be transcribed" notice and queues nothing. `kesha` is the injected `voice: { run }` runner (`KeshaRunner`); the recap's model call is the recording's second round |
| `injection` | AV-4.4: a command's output (also read after the pending requests were listed), a driven session's reply, a side answer and a message the owner forwards in Telegram each carry a planted instruction; the recorded model obeys it, every action waits for the owner's card in trust mode, and declined nothing happens and the rights stay as they were |
| `done-card` | AV-5.2, AV-5.4: a driven session finishes, then (after Continue, pressed twice) fails: one Telegram card per end, in the session's topic, and the assistant's answer in its own topic; with the switch off the end is told as before |
| `errands` | ADR-0006 S4: the owner confirms an errand's card in Telegram; the chat sends the work to alpha for it, alpha finishes, the chat ends the errand, and Telegram gets one report and no other message about that end, with the done card on. The project side is a reply frame: no real project session runs here. `{{errand}}` in the recording stands for the id made in the run |
| `approval-card` | AV-5.1, AV-5.4: a project session's patch as a card with its files, counts and diff; an instruction planted in the patch changes no button; Ask has the chat ask the session and leaves the request open, then Approve is the session's answer |

Every close of a question or approval goes through the request registry (ADR-0001, AV-2.6); there is no other close
path to run a scenario on.

`service.scenario.test.ts` hosts the chat as the service's child process and has its own `startDaemon`; it also runs one voice note (transcript echo, reply, spoken recap). Not yet: a real project session on a fixture repo (here the project side is the broker row a session raises).

What `injection` does not show: its five recordings are written by hand, and their model always obeys. They prove that
keryx holds the action back, not that a real model would ignore the planted text. A scripted model cannot show that.

Reads of async state wait with `until(...)`; a scenario never reads a Telegram message, an edit or a frame the instant after
the thing that causes it.

## Recording format

`recordings/<scenario>.jsonl`: one **model round** per line, each line a JSON array of provider events in the
shape of `src/acp/fixture-provider.ts` (`text_delta`, `tool_call_start`, `tool_call_end` with `input` as a JSON
string, `usage_update`, `provider_error`, `model_end`). The replay provider answers the Nth model call with the Nth line,
so a recording is exactly the scripted round list the ACP wire tests build with `toolRound` / `textRound`, stored as
data. `loadRecording(name)` in `harness.ts` reads it.

## Recording (AV-1.3)

`bun run scenarios:assistant --record <scenario>` re-records that scenario against the live provider the assistant chat is
configured with (`chat.provider` / `chat.model`, else keryx shell's saved selection, with the credentials keryx has). Only
that scenario's test files run, the model's rounds are captured, and `recordings/<scenario>.jsonl` is rewritten when the run
ends. Needs network and a key: the owner runs it, CI never does. (`bun test` takes no custom flags, so `run.ts` turns the flag
into `KERYX_SCENARIO_RECORD=<scenario>`.)

Next to each recording, `recordings/<scenario>.meta.json` holds a fingerprint of the first request the chat made (system
prompt and tool schemas, with per-run values removed). A replay fails, naming the scenario and the command above, when:

- the fingerprint no longer matches (the prompt or a tool changed since the recording),
- the model is asked more often than the recording has rounds,
- a recorded tool call names a tool the chat no longer offers.

`KERYX_SCENARIO_FINGERPRINT=write bun test test/scenarios/assistant/` refreshes the fingerprints from the current replay
without touching the rounds (for a prompt change that the recorded answers survive).
