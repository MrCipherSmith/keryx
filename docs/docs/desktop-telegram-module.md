# Desktop Telegram module

Keryx Desktop can start a local `keryx serve`, pair a bot with a Telegram account and forum, and share an individual Desktop session in a forum topic. The model and project policy still run in the session's ACP sidecar. For setup and everyday use, see [Use Keryx Desktop from Telegram](guides/desktop-telegram.md). For the terminal workflow and general serve API, see [Drive Keryx remotely](guides/drive-keryx-remotely.md).

The integration is on for every local session; nothing leaves the machine until a bot is connected and a session is shared. A listener on loopback announces it with `capabilities.desktopTelegram: 1`, and an older listener does not. The variable `KERYX_DESKTOP_TELEGRAM_PREVIEW`, which older releases needed, is ignored. The listener must bind to loopback and use the same local Keryx profile as Desktop.

## Component ownership

| Layer | Responsibilities | Entry points in the repository |
| --- | --- | --- |
| Desktop UI | Service status and lifecycle, bot pairing with explicit account and forum confirmation, session attachment and projected decisions | `apps/desktop/src/project/TelegramServeSettings.tsx`, `TelegramBotSettings.tsx`, `TelegramBotCard.tsx`, `apps/desktop/src/session/TelegramSessionDialog.tsx`, `useAcpSession.ts` |
| Native Desktop | Inspect and bootstrap the local service using the selected CLI, supervise its own child, pass a proposed bot credential over stdin | `apps/desktop/src-tauri/src/telegram_serve.rs`, `telegram_channel.rs` |
| Local listener | Verify local callers, manage the revisioned bot connection, own Telegram polling, authenticate dispatch, map topics to session owners and route outbound messages | `src/commands/serve.ts`, `src/lib/serve-server.ts`, `src/remote/service.ts`, `channel-control.ts`, `channel-staging.ts`, `channel-record.ts`, `bot-probe.ts` |
| ACP sidecar | Hold the session lease, admit Telegram-origin turns, emit Desktop updates, dispatch policy decisions and persist the conversation | `src/acp/server.ts`, `telegram-session.ts`, `telegram-approval.ts`, `telegram-decision.ts`, `src/session/store.ts` |

```text
Desktop Settings → native bridge → local CLI → keryx serve → Telegram Bot API
Desktop session  ↔ ACP sidecar   ↔ local remote protocol ↔ keryx serve
                                                        ↕
                                                 Telegram topic
```

Desktop manages a listener it started. A compatible external listener can serve the same Desktop and terminal clients, and continues running under its original owner. Closing Settings and switching projects leave the listener running. Quitting Desktop stops its owned listener and closes its ACP connections. An external listener alone cannot continue running a closed Desktop session.

## Local configuration and protocol

| Boundary | Contract |
| --- | --- |
| Service bootstrap and inspection | The native bridge uses the selected Keryx CLI. Setup validates the loopback configuration, checks the bind port and issues a profile-local service credential when needed. A listener must prove its identity and advertise the Desktop channel capability before Desktop manages the connection. |
| Bot management | The local channel status and control routes expose an allowlisted status and the `begin`, `status`, `confirm-account`, `confirm`, `cancel`, `test`, `group-link`, `disconnect`, `policy` and `rendering` actions. Desktop calls the operation-status action `operation-status` at its native boundary. Pairing operations use an operation ID and the expected connection revision. |
| Connected bot | While a bot is connected the status has `telegram.connection`: `health`, `botUsername`, `groupTitle`, `groupLink`, `allowedUsers` (a count) and `permissionMode`. It never holds a token, a chat id or a user id. The link to the group holds the chat id, so it is returned only by the `group-link` action. The names are Telegram's, reduced to one line of plain text of bounded length. An older service sends no `connection`, and Desktop then says that the bot and the group are unknown. An older Desktop ignores the field. |
| Approval questions | `src/acp/topic-approval.ts` turns a permission request into the topic's question with the assistant's card rules, or says why it stays in Desktop. `POST /v1/remote/approval` takes `denyOnly` and `openInDesktop`; `prompt-close` takes `where` (`desktop`, `assistant`, `hub`). The service announces them with `desktopApprovals: 1` in its register answer. Desktop sends no approval question to a service without it. |
| Credential staging | Desktop accepts the BotFather token through a password field and passes it to the local CLI via stdin. The CLI writes a short-lived, owner-only staging record for the listener. The control route receives the staging ID. The QR code and manual code contain a pairing nonce. |
| Session control | The negotiated ACP extension `_keryx/telegram/session` supports `status`, `attach` and `detach` for a session owned by the current ACP connection. Its states include `detached`, `attaching`, `active`, `reconnecting` and `unavailable`. For a session that is not shared, `status` also says what sharing it needs: `serve-unavailable`, `capability-unavailable`, `pairing-required` (no bot) or `bot-not-running`. |
| Questions | `src/acp/topic-question.ts` turns an `ask_user` question into the topic's question, or says why it stays in Desktop. It uses `POST /v1/remote/prompt` with `openInDesktop`, which an older service ignores: the question still works there, and only the closing text is less exact. The session no longer offers `_keryx/telegram/project-question`; Desktop keeps **Send to Telegram** for an older CLI that does. |
| Session transport | The local remote protocol registers and deregisters topic owners and transports inbound events, replies, status and decision results. During a channel handoff an owner can acknowledge revocation via `channel-revoke-ack`. |

The listener configuration and credentials are profile-wide, separate from each project's `.metaproject`. On macOS the normal profile directory is `$XDG_DATA_HOME/keryx` or `~/.local/share/keryx`. Desktop and an externally launched listener must resolve the same profile. The Telegram connection is an atomic, owner-only `remote/channel.json` record with a revision. A disconnected marker prevents legacy credentials from reactivating the bot. Existing `remote/config.json` and `remote/bot-token` supply the legacy connection only while a revisioned record is absent. Treat all of these files as private.

## Pairing and rotation lifecycle

1. The listener consumes the staged token and verifies bot identity. On pairing, the private chat must claim a short-lived, single-use nonce. Desktop asks the operator to confirm the claimed account. The listener observes a forum membership update for that account and checks bot rights. Desktop then asks for forum confirmation.
2. During rotation, the previous connection remains available until the operator confirms the candidate. For a same-bot rotation with an existing forum the service checks that the candidate can manage that forum. A different bot needs fresh account and forum confirmation.
3. Activation checks that Telegram accepts polling with the candidate, and the local record changes only against the expected revision. A concurrent Desktop or terminal operation can win the revision; the stale client must refresh before retrying.
4. Successful same-bot rotation preserves existing bindings. A different bot retires old bindings and sessions must attach again. A failed cutover can restore the old connection if it still has a valid credential. If the old bindings were already revoked, recovery can require fresh attachments.
5. **Test connection** sends a message to General. **Disconnect** removes the connection and reports failed topic deletions separately. **Stop** shuts down the managed listener while keeping its configuration and pairing.

## Health of the connected bot

`bot-probe.ts` asks Telegram who the bot is, what the group is and which rights the bot has there (`getMe`, `getChat`, `getChatMember`). It runs in the background when a status is read and the last answer is old: 60 seconds for a healthy one, 15 for a problem. The status never waits for it. An answer older than 150 seconds is reported as `checking`, not as healthy. Each call has its own time limit. When Telegram answers 429, the next check waits as long as Telegram asks, an hour at most, and the last answer goes on ageing. A test message that is sent ends the wait. Nothing is stored, so a bot paired before this check existed is covered, and the closed schema of `channel.json` does not change.

`health` is `ok`, `checking`, `unreachable`, `token-rejected`, `bot-removed`, `no-manage-topics`, `topics-off`, `conflict` (another poller holds the token), `bot-in-use` (the assistant on this machine uses the same bot) or `not-running`. While the hub is starting it is `checking`, not `not-running`. `telegram.state` keeps its earlier meaning: it says whether the hub is polling, so it can be `connected` while `health` names a problem. A failed `test` returns a code for the reason. A `test` that disagrees with the last check, sent or failed, makes the next status check again.

## Session execution and decision boundaries

1. An attachment belongs to the session lease and its current binding generation. The listener creates a topic for that owner. An inbound update must match the configured account, forum and exact topic. ACP also checks the current lease and generation before admitting work. Duplicate update IDs are dropped within the attachment's recent update window.
2. An accepted text message starts a turn in Ask mode. The turn's origin (`src/harness/tool/builtin/work-origin.ts`) goes with the work it starts: a managed child keeps it in its registry record, a message to a child carries it through the queue, and the turn that answers the child takes it over. Work of such an origin is decided in Ask mode; a missing origin counts as one. A turn typed in Desktop keeps the session's mode, whatever runs beside it. A message from a shared Team Hub session is held to the same rule. The assistant chat keeps its own mode for its own calls and hands the origin on: a send carries `workOrigin` from its tool through the native host and the project view into `session/prompt` (`_meta.keryx`, beside `source: "assistant"`), and the project session decides by it. A prompt marked as the assistant's that gives no origin counts as unknown and asks. The owner's own message to the assistant has the origin `assistant`: its work runs in the session's mode, held to Trust, and the approval gate asks for each call that `src/assistant/owner-risk.ts` judges a risk. The same judgement decides what the assistant may never answer. A forwarded text keeps the origin `telegram`. Requests of work from outside, and every risky one, are `operatorOnly` rows for the assistant's broker. Desktop renders it with **Via Telegram** and shows its busy state. If the session is already working, the service replies that it is busy. The operator can resend after the turn.
3. `/status` reports session availability. `/stop` targets the Telegram-origin turn for the attachment. Other shell slash commands do not run through the Desktop topic.
4. The topic receives final replies and limited progress. The service does not mirror internal reasoning, tool inputs, tool results or old history. The conversation is saved in the normal session store. Mirrored replies are queued in order after the transcript is saved. The ACP turn slot is released while the service accepts the reply. Desktop shows a session notice when queue acceptance cannot be confirmed. An accepted reply is queued for delivery to Telegram.
5. ACP owns the decision and determines eligibility using trusted tool or question metadata. Desktop remains the decision surface for privileged actions. Supported projections use one shared pending decision with deadline, choice validation and a first-valid-answer rule. A stale topic callback cannot settle a new operation.
6. Detaching or losing the ACP session's ownership tears down its binding and stops new input. When the Telegram API accepts the topic closure, previous messages remain readable. An external listener may still serve other sessions.

## Verification

The [Desktop Telegram specification and validation plan](https://github.com/MrCipherSmith/keryx/tree/main/docs/requirements/keryx-desktop-telegram) describe the target behavior and release evidence. The guide's screenshots exercise the Desktop components against simulated native responses. They show the intended controls and states with demonstration data.

| Concern | Focused coverage |
| --- | --- |
| Bootstrap and compatible listener detection | CLI coverage in `src/lib/desktop-serve-bootstrap.test.ts` and `src/remote/desktop-serve-status.test.ts` and owned-child cases in `apps/desktop/src-tauri/src/telegram_serve.rs` |
| Pairing, secrets, concurrent changes and recovery | `src/remote/channel-activation.test.ts`, `channel-control.test.ts`, `channel-staging.test.ts`, `channels-revisioned-client.test.ts`, `poller-readiness.test.ts` |
| Connected bot: names, health, privacy of the status and version mismatches | `src/remote/channel-connection.test.ts`, `apps/desktop/src/test/telegram-bot-card.fixture.tsx` |
| A turn from Telegram asks in a Desktop session set to Trust or Auto | `src/acp/telegram-session.server.test.ts` |
| What a Telegram or Team Hub turn starts asks too: children, their later turns, the turn that answers them, a nested shell; Desktop work is unchanged | `src/acp/work-origin.server.test.ts`, `work-origin.test.ts`, `child-channel-hub-share.test.ts` |
| What the owner asks the assistant for in Telegram asks only for what can do harm, on every route; forwarded text asks for everything | `src/assistant/owner-risk.test.ts`, `src/acp/assistant-origin.server.test.ts`, `work-origin.server.test.ts`, `assistant-service.test.ts`, `apps/desktop/src/test/terminal-run-delivery.fixture.tsx` |
| Approval requests and questions in the topic | `src/acp/topic-approval.test.ts` (what is asked, what stays in Desktop), `src/acp/topic-question.test.ts` (the same for questions), `topic-approval.loopback.test.ts` (the whole path of both over loopback), `src/remote/approval-mirror.test.ts` |
| Owning session, inbound messages and projected decisions | `src/acp/telegram-session.server.test.ts`, `telegram-approval.test.ts`, `telegram-decision.test.ts`, `src/remote/exact-owner.test.ts` |

For a live acceptance run, use a dedicated test bot and private Topics-enabled group. Start the service from Desktop, confirm the account and forum, and verify the test message in General. Attach two open sessions and verify their topics route independently. Send a prompt, compare the Desktop transcript with the Telegram reply, and exercise `/status`, `/stop`, **Detach**, and a same-bot token rotation. Confirm that Desktop reports a listener started in a terminal as external and leaves it running when Desktop quits.
