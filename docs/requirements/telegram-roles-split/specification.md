# Specification: Telegram Roles Split

Version: 0.1.0

Markers: *(exists)* — confirmed in code on `main` at b0dd67b28 (2026-12-19); *(planned)* — this package;
*(assumption)* — not confirmed in code, to be checked when the phase starts.

## 0. Status

Written 2026-12-19 as a proposal. *(planned)* below means planned on that day; [README.md](README.md#status) says what
is on `main` now.

## 1. Roles

| | Assistant | Remote hub |
|---|---|---|
| Job | Operate all of Keryx Desktop | Work inside one session |
| Process | `keryx assistant run` (`src/assistant/process.ts`) *(exists)* | `keryx serve` (`src/remote/service.ts`, `hub.ts`) *(exists)* |
| Bot token | `<keryx dir>/assistant/bot-token` (`assistantBotTokenPath`) *(exists)* | `<keryx dir>/remote/bot-token` + `remote/config.json`, or the revisioned `remote/channel.json` (`channel-record.ts`) *(exists)* |
| getUpdates lock | `assistant/telegram-poller.lock` (`telegram-lock.ts`) *(exists)* | `remote/poller.lock` (`poll-lock.ts`) *(exists)* |
| Topics | One general topic per machine, `<host> assistant` (`defaultTopicName`) *(exists)* | One topic per remote-controlled session (`registry.ts`, `remote/sessions.json`) + service topics such as Digest and intake (`service-topics.ts`) *(exists)* |
| What it posts | Short notifications; question/approval cards of sessions; operator cards (`project_flow_start`, `project_flow_block`, `project_gdgraph_build`); chat relay | The session's replies, progress, tool calls, approvals and questions |
| What the operator types there | Instructions to the assistant chat (`keryx acp --profile assistant`) | Input to the session |
| Answering cards | `ast:opt:<i>:<id>` option buttons, Allow/Deny, Other (`escalation.ts`, `callbacks.ts`); chat tool `project_request_answer` (`request-answer.ts`) *(exists)* | Allow/Deny and question buttons in the session topic (`shell-bridge.ts`, `http-surface.ts`) *(exists)* |
| Other tools | `project_session_set_model`, `keryx agents external run --summary`, allowlisted read-only `keryx_query` (`src/acp/assistant-keryx.ts`, `assistant-tools.ts`) *(exists)* | `/channels`, `/history`, `/model`, `/remote-policy` in the topic *(exists)* |

The two bots may sit in the same supergroup in separate topics. They must be different bots (§6.1).

## 2. Components touched

| Component | Change | Phase |
|---|---|---|
| `src/assistant/telegram-topic.ts` | General topic id moves from `ServiceTopics` (hub store) to `assistant/topics.json`; `sendToTopics` stops copying to session topics; `WRITE_HERE_TEXT` reworded | P1, P2 |
| `src/assistant/paths.ts` | `assistantTopicsPath()` for `topics.json` | P1 |
| `src/assistant/telegram-config.ts` | Write `assistant/bot-identity.json` at configure time and start; same-bot guard | P1 |
| `src/remote/channels.ts`, `pairing.ts`, `channel-record.ts`, `channel-control.ts` | Write `remote/bot-identity.json` on connect and start; same-bot guard on pairing/connect and in `startHubNow`; hub service-topic name check (`checkName`, `naming.ts`) refuses the assistant form | P1 |
| `src/assistant/callbacks.ts` (`hintWhereToWrite`) | Treat hub session topics (registry) as foreign, not only hub service topics | P1 |
| `src/assistant/session-topics.ts`, `topic-cleanup.ts` | No new records; one-time migration; cleanup no longer covers session topics | P2 |
| `src/remote/hub-topics.ts` (`hubSessionTopicUrl`) | Read-only lookup of a session's live hub topic in `remote/sessions.json`, link via `telegramTopicUrl` (`src/remote/topic-url.ts`) | P2 |
| `src/remote/hub.ts` (`archive`) | Archive on Desktop session archive/delete, not only on close and orphan | P2 |
| `src/acp/telegram-approval.ts`, `src/remote/client.ts` (`closeByFor`), `src/remote/http-surface.ts` (close texts) | Carry the answering surface through to the close text | P3 |
| `src/acp/assistant-leg.ts`, `src/assistant/callbacks.ts` | Record the settling surface on a `dropped` row; edit the assistant card to "Answered via …" | P3 |
| `src/acp/server.ts` (ask_user race, `telegramQuestions`, `assistant.askLeg`) | Same for questions | P3 |
| Desktop: `apps/desktop/src/assistant/settings/TelegramSection.tsx`, `AssistantTelegramPointer.tsx`, `apps/desktop/src/project/TelegramBotSettings.tsx`, `TelegramServeSettings.tsx`, `apps/desktop/src/session/TelegramSessionDialog.tsx` | Role lines, bot usernames, guard warning, cross-links | P4 |
| Docs (§9) | Roles stated | P4 |

## 3. Data and state

### 3.1 Files today *(exists)*

| File | Writer | Content |
|---|---|---|
| `assistant/bot-token` | assistant CLI / Desktop | token, owner-only |
| `assistant/config.json` | assistant CLI / Desktop | `telegram { chatId, allowedUserIds, topicName? }`, … |
| `assistant/session-topics.json` | assistant process | `{version:1, records:[{sessionId, project, chatId, threadId, name, closed?}]}` |
| `assistant/project-topics.json` | assistant process (legacy, nothing new posted) | per-project topics of the earlier design |
| `remote/service-topics.json` | hub **and the assistant** (`telegram-topic.ts` stores its general topic id here; the file comment states the overwrite race) | `{version:1, records:[{name, chatId, threadId}]}` |
| `remote/sessions.json` | hub | `RemoteSessionRecord { sessionId, project, chatId, threadId, name, status, owner?, … }` |
| `remote/channel.json` | hub channel control | `{schemaVersion:1, revision, state, token, bot:{id, username?}, config, bindingId?}` |

### 3.2 Files after the split *(planned)*

| File | Writer | Change |
|---|---|---|
| `assistant/topics.json` | assistant process | new: `{version:1, records:[{name, chatId, threadId, pinnedMessageId?}]}` — the general topic (and any future assistant service topic) |
| `assistant/bot-identity.json`, `remote/bot-identity.json` | the owning integration | new: `{botId, username?, writtenAt}`, public bot identity for the same-bot guard (§6.1); no secret |
| `assistant/session-topics.json` | assistant process | read for migration and inbound routing of migrated topics only; records gain `migratedAt` |
| `remote/service-topics.json` | hub only | the assistant no longer writes it |
| `remote/sessions.json` | hub only | read-only for the assistant (hub link) |

No new file holds a token or a token hash.

## 4. Flows

### 4.1 Notification about a session request (P2)

1. A session raises a question or approval; the assistant leg writes the inbox row *(exists)*.
2. The assistant process classifies and escalates *(exists)*.
3. `hubSessionTopicUrl(dir, sessionId)` (`src/remote/hub-topics.ts`) reads the hub's `sessions.json` while a hub
   holds the poller lock: a record with the same `sessionId`, `status: "live"`, not closing, and a chat id that has
   topic links (a supergroup).
4. If found: the assistant posts in its general topic a short card — project, session, one-line summary, the
   buttons it would offer today, and a link button "Open the session's topic". No copy goes to any assistant session topic.
5. If not found (session not remote-controlled, hub down, or no bot): the same card without the link. This is the
   behaviour for every session when the hub is not configured.

The hub, independently, shows the same request in the session topic when that session is remote-controlled *(exists)*.

### 4.2 Operator writes (P1/P2)

| Where | Who acts |
|---|---|
| Assistant general topic | assistant chat *(exists)* |
| Hub session topic | the session *(exists)*; the assistant stays silent *(exists)* |
| Hub service topic (Digest, intake) | hub service handler or nobody *(exists)*; assistant silent *(exists)* |
| Migrated assistant session topic, before it is closed | assistant chat with session named *(exists)* |
| General / unknown topic | assistant hint, rate-limited *(exists)* |

### 4.3 One card, one answer (P3)

Identity. For an ACP session the session-side request is the one being decided: a permission request settled by
`raceProjectedApproval` (`ProjectedDecision`) or a `_keryx/ask_user` question. Every surface already holds a handle
that maps to it: the assistant row (`AssistantRequest`, inbox id), the hub prompt (`approvalId`/`promptId` in
`src/remote/client.ts`), the team-hub projection and the Desktop card. *(planned)* Each of them records the same
`correlationId` = the session's request id (permission tool-call id or ask id), so logs, journals and tests can join
them.

Settlement *(exists for permissions, partially for questions)*: the first valid claim settles; the race aborts every
other projection with a reason. *(planned)* The reason carries the source: `desktop | telegram | hub | assistant |
assistant-chat | cancelled | timeout`.

Close texts *(planned)*:

| Surface that shows the copy | Text after settlement elsewhere |
|---|---|
| Hub session topic | "Answered via <Desktop / the assistant / the assistant chat / the shell> at HH:MM." — replaces today's "Answered in the shell" for every non-Telegram source |
| Assistant topic | "Answered via <Desktop / the session's topic / the assistant chat> at HH:MM." — the row is closed `dropped` with `settledBy` |
| Desktop card | already closes when the race settles *(exists)*; shows the source *(planned, P4)* |

A late press on any copy is acknowledged "Already answered via X" and writes nothing *(exists in spirit: replayed
presses keep the first answer, `approval-edit.test.ts`; the wording is planned)*.

Kept rules (unchanged, tests must stay green):

- Too long to show whole → Deny only, "answer at the session" (`escalation.ts` `DETAIL_MAX`; `shell-bridge.ts`
  operator card too long).
- `self-request` rows (the assistant's own chat) are posted verbatim, never answered by the assistant
  (`assistant-leg.ts`, `request-answer.ts`).
- `KERYX_ANSWERABLE` (`shell-answerable.ts`): the assistant may approve e.g. `gdgraph build`, `wiki index`,
  `health run`, `doctor`; `keryx update` and anything not listed go to the owner.
- Option buttons withheld (option cut, hidden characters, id too long) → *(planned)* the card states the reason in one
  line and names where the full question can be answered. This is the likely cause of the 2026-12-18 observation (two
  options in Desktop, only "Cancel question" in Telegram) *(assumption: the specific request was not inspected)*.

## 5. Migration (P2)

Runs in the assistant process once Telegram is connected (`src/assistant/topic-migration.ts`), idempotent, with a
`topic-migrated` event for each topic. Before the first topic is closed the sessions are copied to
`assistant/driven-sessions.json`, which the digest and the cards read.

For every record in `assistant/session-topics.json` with `closed` not set and `chatId` equal to the configured chat:

1. Look up the hub topic for `sessionId` (§4.1 step 3).
2. Post a final message in the old topic: "This topic is closed: the assistant no longer keeps a topic for each
   session. Write to the assistant in “<general topic name>”." plus, when a hub topic exists, "Work in this session
   here: <link>". Mark the record `movedNote`, so a later pass does not post it again.
3. Rename the topic to `<name> (moved)` (within 128 characters) and close it.
4. Mark the record `closed: true`.

A network or 5xx failure leaves the record for the next pass, a minute later; a refusal by Telegram (the topic was
deleted, the bot may not manage topics) marks it closed. Project topics (`project-topics.json`) get the same treatment,
so the earlier "(gone)" cleanup is removed.

Messages written in a migrated topic before it is closed still reach the assistant with the session named
(`sessionOfThread`) *(exists)*. After closing, nothing is posted there.

Sessions that are not remote-controlled lose nothing: their cards are in the general topic, as they already are
today (the session topic was a copy, `sendToTopics`).

The general-topic record migration (P1, §6.2) runs before this one.

## 6. Guards

### 6.1 Same-bot guard (P1)

Identity: the bot id. A Telegram token has the form `<bot id>:<secret>`; the bot id is the bot's public user id, not a
secret. Same bot id = same bot = the same getUpdates stream, whatever token revision is used, so comparing bot ids is
stricter than comparing tokens.

- Identity files *(planned)*: each integration writes a non-secret `bot-identity.json` (`{botId, username?,
  writtenAt}`, owner-only) in its own directory — `assistant/bot-identity.json` and `remote/bot-identity.json` — when
  its token is configured and again at each start (it already reads its own token then). The guard reads only the
  other side's identity file. It never opens the other side's token file or `remote/channel.json` (which holds the
  token): `src/assistant/callbacks.ts` states that the hub's token, config and lock are never read by the assistant,
  and that rule stays.
- At configure time (assistant CLI/Desktop, `/channels` and Desktop pairing): derive the candidate's bot id from the
  token prefix (`isBotTokenShape` already checks the form), confirm it with `getMe` where the path already calls it
  (pairing *(exists)*), compare with the other side's identity file, and refuse on equality before writing anything.
- At start: `keryx assistant run` and `keryx serve` (`startHubNow`) write their own identity file, compare with the
  other's, and on equality report `blocked: same-bot` in their status instead of acquiring the poller lock.
- Missing identity file on the other side (a legacy install that has not started since the upgrade): the check
  cannot decide; configuration proceeds with a warning "could not check the <other> bot; start it once so Keryx can
  compare". The start-time check of the other side then closes the gap.
- Error text (fixed words, no token, no id): "This bot is already used by the <remote hub / assistant> on this
  machine. Each needs its own bot: create a second bot with BotFather and use its token here. Both bots may join
  the same group."
- Never stored: the token outside its file, a token hash, or the secret part. A salted hash was considered and
  rejected: the bot id gives a stronger identity (it also catches a re-issued token of the same bot) with nothing
  secret to store.
- Not covered: the same bot used on another machine. That still shows up only as HTTP 409, which both the hub and
  the assistant already report as `conflict` *(exists: `hub.ts` poller status; `src/assistant/callbacks.ts` ends its
  loop on 409 and shows `conflict`)*.

### 6.2 Topic storage and naming (P1)

- The assistant stores its general topic in `assistant/topics.json`. Migration: if `remote/service-topics.json` holds
  a record whose name (case-insensitive, `nameKey`) equals the assistant's resolved `topicName` and whose `chatId` is
  the assistant's chat, copy it to `assistant/topics.json` and remove it from the hub file. The remove goes through
  the hub's own process when it is running *(assumption: needs a small hub reload or a removal the hub tolerates;
  today the hub loads the file once and writes it whole, `telegram-topic.ts` comment)*. When the hub is not running,
  the assistant rewrites the file once, atomically.
- The hub refuses service-topic names ending in ` assistant` (case-insensitive) in its name check (`checkName`,
  `naming.ts`).
- The assistant's default name stays `<host> assistant`. Hub session topics keep their `/remote-control <name>`
  names.
- Each side reads the other's store read-only to stay silent in the other's topics: the assistant reads
  `remote/service-topics.json` *(exists)* and `remote/sessions.json` *(planned)*; the hub stays silent in unknown
  topics already (`route` logs `update-unrouted`) *(exists)*.

### 6.3 Topic ownership (P2)

- Only the hub creates per-session topics. A test asserts no `createForumTopic` call from the assistant other than for
  its general topic.
- Topic lifecycle is the hub's: archive on session close and orphan *(exists, `hub.ts` `archive`)*, and on Desktop
  session archive/delete, through the detach of the Desktop connection that holds the session
  (`TelegramSessionBindings.archived` and `release`, `src/acp/telegram-session.ts`). A session another process holds (a
  terminal shell) keeps its topic until that process ends or is orphaned.

## 7. Phases

Each phase is shippable alone; acceptance criteria refer to [prd.md](prd.md).

### P0 — Live hub verification

- Scope: run §8.2 with a throwaway bot and group; fix what breaks or record it as a limitation; update the "fake Bot
  API only" statements.
- Prerequisites (owner): create the bot with BotFather, create a forum supergroup, enter the token through `/channels`
  or Desktop settings. Agents never see or type the token.
- Acceptance: AC1.1–AC1.4.

### P1 — Distinct bots and distinct topics

- Scope: §6.1, §6.2, the hint fix in `callbacks.ts`.
- Acceptance: AC2.1–AC2.5, AC3.1–AC3.4.
- Independent of P0.

### P2 — Topic ownership and linking

- Scope: §4.1, §4.2, §5, §6.3; `WRITE_HERE_TEXT` reworded (AC6.3).
- Gate: P0 passed.
- Acceptance: AC4.1–AC4.6.

### P3 — Cross-surface answer resolution

- Scope: §4.3. Permissions first (the race exists), questions second.
- Acceptance: AC5.1–AC5.6.

### P4 — Docs and Desktop UX

- Scope: §9; Desktop settings show both bots with their roles.
- Acceptance: AC6.1–AC6.3. Doc updates for P1–P3 may ship with those phases.

## 8. Verification plan

### 8.1 Automated (every phase)

- Fake Bot API tests (`src/remote/fake-bot-api.ts`) for: same-bot refusal on every path and at start; token absent
  from all outputs; general-topic migration out of `service-topics.json`; no assistant hint in hub session topics;
  no assistant session-topic creation; hub link present/absent; session-topic migration (open, deleted, network
  error); close texts per source; late press after settlement; kept rules (too long → Deny only, `self-request`,
  `KERYX_ANSWERABLE`, `keryx update`).
- Desktop DOM tests for the settings role lines and guard warning.
- Run through `keryx test related <file>`; CI runs the full suites.

### 8.2 Live run (P0, and a short re-run after P1–P3)

Throwaway bot and forum supergroup, owner present, Keryx built from the branch under test. Record each scenario in
`live-verification-<date>.md` in this package: result, Keryx version, what differed from the fake. No token, chat
id or user id in the record.

| # | Scenario | Required for P2 |
|---|---|---|
| S1 | Pair through `/channels`: one-time code in a private message, bot added to the group, forum and manage-topics checks, test post to General | yes |
| S2 | `/remote-control <name>` creates the session topic with the expected name | yes |
| S3 | A line typed in the topic runs in the session; the reply comes back | yes |
| S4 | Progress notes, tool calls and the typing indicator appear; long output is split or truncated as specified | yes |
| S5 | Approval Allow and Deny from the topic; callback answered (no spinning button); message edited to its settled state | yes |
| S6 | Approval answered in the shell/Desktop; the topic copy is edited | yes |
| S7 | Question with options: buttons, Other text, cancel | yes |
| S8 | A request too long to show: Deny only, "answer at the session" | yes |
| S9 | `/history` in the topic | no |
| S10 | Restart `keryx serve`: topic binding survives, outbound queue flushes | yes |
| S11 | Session stops: unavailable note, archive after `orphanMs` (set short for the run) | yes |
| S12 | Second poller on the same token: 409, `conflict` status, polling stops | yes |
| S13 | A user not on the allowlist writes and presses: refused, journaled | yes |
| S14 | Desktop share with `KERYX_DESKTOP_TELEGRAM_PREVIEW=1`: attach, topic link, detach | no (preview) |
| S15 | Disconnect: topics deleted, files erased | yes |
| S16 | `keryx serve` under launchd (`com.keryx.serve`) picks up a connection made with `/channels` without a manual restart | no |
| S17 | After P1/P2: assistant bot and hub bot in the same supergroup; each silent in the other's topics; assistant card links to the hub topic | re-run |
| S18 | After P3: one approval answered in each surface in turn; every other copy reads "Answered via …" | re-run |

### 8.3 Observed live facts (owner's Mac, 2026-12-18/19)

Recorded as given by the coordinating session; not re-checked by this package's author.

- `keryx serve` runs under launchd `com.keryx.serve` on 127.0.0.1:7377, profile `remote-restricted`, with no bot
  configured: no `remote/bot-token`, no `remote/config.json`, no `remote/channel.json`.
- `remote/service-topics.json` holds a `MacBookPro.lan assistant` topic (thread 3). In code, that record is written by
  the assistant (`telegram-topic.ts` stores its general topic id in the hub's `ServiceTopics` store), not by the hub;
  the hub with no bot cannot have created it. §6.2 moves it out.
- `com.keryx.hub-forward` exits with status 255. Out of scope; noted for whoever owns the hub forward.

## 9. Documentation changes (P4)

| Document | Change |
|---|---|
| `.metaproject/wiki/architecture/remote-control.md` | Role: per-session work; per-session topics owned here; live verification result replaces "fake Bot API only" |
| `.metaproject/wiki/architecture/operator-assistant.md` | Role: operator of Desktop; one general topic; links to hub topics; no session topics |
| `docs/docs/desktop-telegram-module.md` | Role table; two bots, same group allowed, same bot refused |
| `docs/docs/guides/assistant-chat.md` | Where to write; what the assistant posts; links to session topics |
| `docs/docs/guides/drive-keryx-remotely.md`, `docs/docs/guides/desktop-telegram.md` | Role statement; "What is not verified" updated from P0 |
| `docs/docs/limitations.md` | Replace the fake-Bot-API note with the observed limits |
| `src/assistant/session-topics.ts`, `topic-cleanup.ts`, `telegram-topic.ts` header comments | Reflect the new ownership |
