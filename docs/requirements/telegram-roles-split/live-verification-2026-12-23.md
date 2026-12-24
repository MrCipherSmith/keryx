# Live verification, 2026-12-23

Build: `feat/assistant-v2-rest` with the Telegram-origin change (`ab92373fc`), macOS, real Telegram groups, provider openai-codex. The project was an empty test repository. No token, chat id or user id is recorded here.

## Hub bot: Desktop sessions in a topic

| Scenario | Result |
| --- | --- |
| Bot card: bot, group, state; test message | pass |
| Share a session: topic with a pinned intro | pass |
| S3: a line in the topic reaches the session and the reply comes back | pass |
| A command from Telegram in a Trust session waits for approval; nothing runs before it | pass (approved in Desktop) |
| Rejecting it is reported in the topic | pass |
| Starting a managed child agent, and each command of it, asks | pass |
| Long reply is split | pass |
| S10: a message sent while the service was down arrives after its restart | pass |
| S11: quitting Desktop closes the topic | pass |
| S5-S8: buttons in the topic | not run: Desktop topics have no buttons yet |
| S12 second poller, S13 a stranger, S14 detach, S15 disconnect, S17 separate groups | not run |

## Assistant bot

| Scenario | Result |
| --- | --- |
| Answer to a question in the topic (background chat) | pass |
| Give work to a project session, background chat on (the default) | **fail**: refused with or without Desktop open; a documented limit |
| The same with the background chat off | pass: card, approval in Telegram, reply returned |
| Done card for the session | shown; its buttons were not pressed |
| `project_session_ask` to a busy session | pass, answered in 7 s, the turn went on |
| `project_session_stop` | pass, always a card |
| Preference: save, list, remove | pass, save and remove each by a card |
| Errand: card, work, one report with spend | pass |
| Limits, the "still working" card, restart during an errand | not run |

## Findings

1. A project session opened by the chat takes the chat's Trust mode, so a shell command that began in Telegram ran without its own card.
2. With the background chat on, the assistant cannot give work to projects, ask or stop their sessions.
3. A provider error (HTTP 402) shows in Desktop only; the topic stays silent.
4. A question with options cannot be answered from a Desktop session's topic.
5. Desktop started without the preview variable cannot share a session, and says the version does not support it.
6. The approval card explains Telegram-started work with the Trust-mode text.
7. The brief of `spawn_subagent` is checked after the approval, so an invalid call is approved and asked again.
8. `/history` is in the bot's menu, but a Desktop topic answers "Input refused." without a reason.
9. The chat says that today's spend is unavailable to it while the ledger is on.
10. A project without `.metaproject/index.md` that is open in Desktop is refused as unknown, with no hint about the missing file.
11. The done card shows a code fence as raw backticks and writes `file[.]txt`.
12. Rows of numbers are masked as card numbers.

## Second run, the same day, 15:08–15:38

Build: #1760 (d6969c8e2) and #1763 (df2663774) together. From 15:26 also a one-word local fix: `"assistant"` in
`WORK_ORIGINS` (`assistant_chat.rs`). `KERYX_DESKTOP_TELEGRAM_PREVIEW` was not set.

| Scenario | Result |
| --- | --- |
| Background chat opens a project and a session through a Desktop that shows only its start screen | pass |
| Ordinary work asked for from Telegram, session in Trust, before the fix | **fail**: a card for ordinary work |
| The same with the fix: patch, tests, commit | pass, no card from the session |
| `git push` in that session | pass, exactly one card, with its reason; rejected in Desktop |
| Share a session in a hub topic without the preview variable | pass |
| Allow in the hub topic | pass; the same request's card in the assistant's group closed itself |
| Question with three options in the hub topic | pass, answered by a button |
| Reject on an approval card of the assistant | pass |
| Continue on a done card | pass; the question it led to was answered by a button |
| Errand: card, start | pass |
| Assistant restarted while the errand's session worked | **fail**: the session finished, its reply never reached the chat |
| Errand finished when asked about, one report | pass |
| Daily limit of $0.01 on a subscription provider | never reached: calls have no price; the owner is told so |

Not run: a limit reached with a priced provider, raising it, the "still working" card.

Deny in the hub topic was not run that day. It was checked on 2026-12-24 and passes: the command was not run, the card
says who answered and when, and the topic was closed when the session ended.

### Findings of the second run

1. Desktop drops the `assistant` origin, so the session treats the owner's own request as unknown work and always asks.
2. Opening a session asks also when the chat is in Trust, and the new session starts in Ask.
3. The reply of a project session is lost when the assistant service restarts before the session's turn ends.
4. The background chat's mode falls back to Ask when its service restarts, until the chat is opened in Desktop.
5. The result of the work shows in the Desktop chat and in the session's topic, not in the assistant's topic.
6. Each approval card is followed by a message that repeats it.
7. The title on the chat's own cards is the chat's first message, from days before.
8. The hub topic names the person who answered by their numeric Telegram id.
9. Done cards show raw Markdown on one line, and file names as `sum[.]js`.

## Third run, 2026-12-24: P2

Build: the P2 branch (`c73344207`, later merged with #1808), with the owner's own bots and groups. The hub was the
released 0.7.1.

| Scenario | Result |
| --- | --- |
| Twelve old session topics get a last message and " (moved)", and are closed | pass; Telegram's rate limit made it take about 1.5 minutes. The last message was read in one topic only |
| New pinned message in the assistant's topic | pass |
| A message in a closed topic is answered with a hint where to write | pass |
| Card in the general topic with **Open the session's topic**, approved there | pass; the link itself was not pressed |
| Archiving a session in Desktop closes its hub topic | pass, within seconds |
| Terminal session with `/remote-control`: a task from Telegram, an approval with buttons, Deny, the topic closed on exit | pass |
| Second poller on the same machine | pass: refused, the holder named, no file changed, the running hub not disturbed. The remote service was started alone, not a second full `keryx serve` |

Not run on real Telegram:

- The same bot on another machine (409): it would interrupt the working bot. Covered by `src/remote/single-poller.test.ts`.
- A stranger's message: no second account. Covered by `src/remote/allowlist.test.ts`.
- Disconnecting the bot: it deletes the topics with their history. Covered by `src/remote/channels-disconnect.test.ts`.
- Answering a Desktop request in the session's topic: hub 0.7.1 cannot do it. It passed on 2026-12-23 with a newer hub,
  and is to be repeated after the release.
