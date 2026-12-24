# BRD: Telegram Roles Split

Version: 0.1.0

## 1. Business context

Keryx reaches the operator through Telegram in two independent ways, built in different programs:

- **The remote hub** (flows 376/389 and later; `keryx serve`, `src/remote/`). One bot per machine, one forum topic
  per remote-controlled session (`/remote-control <name>` in `keryx shell`, or Desktop's preview "share session to
  Telegram"). The topic is the session: a line typed there runs in the session, and replies, progress, tool calls
  and approvals are mirrored back. It has been tested only against an in-process fake Bot API; it has never run
  against real Telegram (wiki `remote-control.md`, guide `drive-keryx-remotely.md` "What is not verified",
  `limitations.md`).
- **The operator assistant** (flows 540/541 and the operator-tools stack of 2026-12-18; `keryx assistant`,
  `src/assistant/`, `src/acp/assistant-*.ts`). Its own bot, one general topic per machine, and since 2026-12-18 one
  extra topic per session the assistant chat drives (`src/assistant/session-topics.ts`), into which cards about that
  session are copied. It is used live on the owner's machine.

On 2026-12-18/19 the owner saw an open question form with two option buttons in Desktop while Telegram showed only a
Cancel button for the same request. Investigating it surfaced the overlap: both integrations create per-session
topics, both can show the same session's cards, and nothing stops them from being configured with the same bot. The
owner's decision (2026-12-19): **split the roles**. The assistant operates all of Keryx Desktop; the hub is for direct
work inside one session.

## 2. Stakeholders

| Who | Interest |
|---|---|
| Operator (owner) | One obvious place to write for each intent; a card answered once is answered everywhere; no duplicate topics; reads on a phone. |
| Keryx maintainers | Clear ownership of per-session topics and their lifecycle; no two pollers fighting over one token; fewer cross-module writes into another module's files. |
| Reviewers | Guards enforced in code (token identity, topic ownership), not only documented; no token ever printed or stored outside its file. |

## 3. Objectives

1. Each Telegram surface has one stated role, visible in docs and Desktop settings.
2. Per-session topics belong to the remote hub only; the assistant links to them instead of creating its own.
3. A session's question or approval answered on any surface (Desktop card, hub topic, assistant topic, assistant
   chat) is resolved on every surface, and the others show where it was answered.
4. Configuring the same bot for both integrations is refused at configuration time and at startup, with a clear
   error and without the token ever being printed or copied.
5. The hub is verified live against real Telegram before it becomes the primary per-session surface.

## 4. Success metrics

- After migration, `assistant/session-topics.json` creates no new records; every remote-controlled session has
  exactly one topic (the hub's).
- In the P0 live run, every scenario in specification §8.2 passes, with evidence recorded.
- A same-bot configuration attempt is refused on every path (CLI, Desktop, start) in tests and in one manual check.
- In the cross-surface tests, no request shows live buttons on one surface after it was answered on another, for
  longer than one poll interval of that surface.
- `remote/service-topics.json` holds no record written by the assistant after P1.

## 5. Constraints

- **Telegram:** exactly one `getUpdates` consumer per bot token; a second one makes the first receive HTTP 409.
  Topic names are capped at 128 characters. Two bots may sit in the same supergroup, in separate topics.
- **Secrets:** a bot token is never printed, logged, returned in a reason string or written outside its owner-only
  file (`src/assistant/telegram-config.ts`, `src/remote/channel-record.ts` header comments).
- **Existing answer rules stay:** a request too long to show in full gets no Allow button in Telegram (Deny only) and
  is answered at the session (`src/assistant/escalation.ts`, `src/remote/shell-bridge.ts`); the assistant never
  answers its own chat's requests (`self-request` floor); the assistant may approve only the `KERYX_ANSWERABLE`
  keryx commands (`src/assistant/shell-answerable.ts`: e.g. `gdgraph build`, `wiki index`, `health run`, `doctor`),
  while `keryx update` always asks the owner; the first answer wins (`src/assistant/broker.ts`,
  `src/acp/telegram-approval.ts`).
- **Modules stay separate:** the assistant must not write the hub's files and the hub must not write the assistant's.
  Reading the other's store, read-only, is allowed.
- **Live verification needs the owner:** a throwaway bot and group are created by the owner (BotFather, Telegram
  client); agents do not create accounts or handle the token in chat.

## 6. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| The hub behaves differently on real Telegram (topic permissions, callbacks, 409) and P2 makes it primary too early | medium | high | P0 gates P2; P2 keeps a fallback (assistant notifications in its general topic) when the hub is not connected. |
| Migration loses the operator's place: old assistant session topics vanish mid-conversation | medium | medium | Old topics are renamed and closed with a pointer, not deleted; the history stays. |
| A request answered on one surface leaves live buttons on another | high today | medium | P3: one request id across surfaces, edit-on-settle on every surface, a stale press answered "already answered via X". |
| Same token configured twice, two pollers fight with 409 | low–medium | high (both integrations go silent) | P1 guard at configure time and at start. |
| Assistant posts "write here instead" hints inside hub session topics | high once both bots share a group | low–medium | P2: assistant treats hub registry topics as foreign and stays silent there. |
| The Desktop share path stays behind a preview flag, so "remote-controlled" means only shell sessions for a while | high | medium | P2 works for both paths; the linking rule reads the hub registry, whatever registered the session. |

## 7. Decision

Proceed with the split as recorded on 2026-12-19. Order: P0 first (no code change required beyond fixes it finds),
P1 independent of P0, P2 only after P0 passes, P3 after P2 or in parallel for the permission path, P4 last or with
each phase. Open items are listed in [open-questions.md](open-questions.md).
