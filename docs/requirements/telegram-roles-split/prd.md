# PRD: Telegram Roles Split

Version: 0.1.0

## Problem

Two Telegram integrations do overlapping things. The assistant, built as the operator of all of Keryx Desktop, has
grown a topic per driven session and copies that session's cards into it. The remote hub was built for exactly that
(one topic = one session) but has never run against real Telegram. The result for the operator:

- two places that look like "the session's topic", with different content and different buttons;
- a card answered in one place can stay open in another until the next poll, and the session topic says "Answered in
  the shell" even when the answer came through the assistant (`src/acp/telegram-approval.ts`, comment on
  `closeByFor`);
- a question whose option buttons the assistant had to withhold (an option cut, hidden characters, an id too long)
  shows only "Cancel question" in Telegram, while Desktop shows the options; the card does not say why;
- nothing stops the same bot token from being configured for both, which makes the two pollers fight (HTTP 409);
- the assistant's general topic id is stored in the hub's `remote/service-topics.json`, so the hub's store holds a
  topic named `<host> assistant` (seen live: `MacBookPro.lan assistant`, thread 3) that the hub did not create.

## Goal

Each integration has one role. The assistant operates Keryx Desktop from one general topic per machine. The hub owns
every per-session topic. One request is one card with one answer, wherever it is answered.

## Users

- **Operator on a phone** — the primary user: reads short notifications, opens a session's topic to work in it.
- **Operator at the Desktop** — sees the same requests in Desktop cards and the assistant screen.
- **Maintainers and reviewers** — need clear module ownership and enforced guards.

## User stories

- US1 As the operator, I write to the assistant in one topic per machine to ask about projects, sessions, flows and
  to start or steer work.
- US2 As the operator, I open a session's hub topic to work directly in that session, and the assistant's
  notification about that session links me there.
- US3 As the operator, when a session is not remote-controlled, I still get a short notification and its card in the
  assistant's topic and can answer it there.
- US4 As the operator, when I answer a request anywhere, every other copy of that card stops offering buttons and says
  where it was answered.
- US5 As the operator, I cannot accidentally give both integrations the same bot; if I try, I am told why and what to
  do.
- US6 As the operator, before I rely on the hub topic as my main session surface, it has been shown to work on real
  Telegram.
- US7 As the operator, Desktop settings and the docs tell me which bot does what.

## Requirements and acceptance criteria

Each criterion is testable; "test" means an automated test with the fake Bot API unless marked **live**.

### R1 — Live hub verification (P0)

- AC1.1 **live** A throwaway bot and forum supergroup are paired through `/channels` (shell) and, separately, through
  Desktop settings with `KERYX_DESKTOP_TELEGRAM_PREVIEW=1`; pairing, test post and disconnect succeed.
- AC1.2 **live** Every scenario of specification §8.2 is run and its outcome recorded in
  `docs/requirements/telegram-roles-split/live-verification-<date>.md` (pass/fail, Keryx version, observed
  differences), with no token, chat id or user id in it.
- AC1.3 Each failure found is filed as a fix in the hub or as an entry in `docs/docs/limitations.md`; the "fake Bot
  API only" statements in the wiki, the guide and `limitations.md` are replaced by what was observed.
- AC1.4 P2 does not start until AC1.2 shows every scenario marked "required" as passed.

### R2 — Distinct bots (P1)

- AC2.1 Configuring the assistant's bot (`keryx assistant` CLI and Desktop Assistant → Telegram) with a token whose
  bot is the hub's bot is refused before anything is written, with the message of specification §6.1.
- AC2.2 Configuring the hub's bot (`/channels`, Desktop Telegram settings) with the assistant's bot is refused the same
  way.
- AC2.3 `keryx assistant run` and `keryx serve` each refuse to start polling when the other's configured bot is the
  same bot, with the same message, and report the state in their status output.
- AC2.4 The comparison never prints, logs or stores the token; a test feeds a token through every path and asserts it
  appears in no output, event, journal or file other than its own token file.
- AC2.5 Two different bots configured with the same supergroup id are accepted.

### R3 — Distinct general topics (P1)

- AC3.1 The assistant stores its general topic id in its own directory (`assistant/topics.json`), not in
  `remote/service-topics.json`.
- AC3.2 On first start after upgrade, a record in `remote/service-topics.json` whose name equals the assistant's
  resolved topic name and whose chat is the assistant's chat is copied to the assistant's store and removed from the
  hub's store; the topic itself is not recreated (same thread id).
- AC3.3 Hub service topics never use the assistant's name form: a hub service-topic name ending in ` assistant`
  (case-insensitive) is refused by the hub's name check.
- AC3.4 Each bot ignores topics the other owns: the hub stays silent in the assistant's topics (already true:
  unrouted), and the assistant posts no "write here instead" hint in a hub service topic or a hub session topic.

### R4 — Per-session topics belong to the hub (P2)

- AC4.1 The assistant creates no new per-session topic. `ensureSessionTopic` is no longer called for new sessions.
- AC4.2 For a session with a live record in the hub registry (`remote/sessions.json`, same session id), the
  assistant's notification about it carries a link to the hub topic (`telegramTopicUrl`) and no session-topic copy.
- AC4.3 For a session without a live hub record, the assistant posts a short notification and the card in its
  general topic only, with the project and session named.
- AC4.4 Existing assistant session topics are migrated per specification §5: each open one gets a final message
  pointing to the general topic (and to the hub topic when the session is remote-controlled), then is renamed with
  ` (moved)` and closed; the record is marked closed. A message written in a migrated topic still reaches the
  assistant with the session named until the topic is closed.
- AC4.5 Archive and delete of a session's topic follow the hub's lifecycle: the hub archives a session's topic when
  the session is closed, orphaned past `orphanMs`, or archived/deleted in Desktop; the assistant's "(gone)" cleanup
  no longer handles session topics (project topics of the earlier design keep it until they are migrated too).
- AC4.6 When the hub is not connected or not running, AC4.3 applies to every session.

### R5 — One card, one answer (P3)

- AC5.1 A request has one id that every surface uses: the assistant's inbox row and the hub's prompt for the same
  session request reference the same request id (specification §4.3).
- AC5.2 The first answer wins on every surface; later presses are answered "Already answered via <surface> at
  <time>" and change nothing.
- AC5.3 After an answer on any surface, every other Telegram copy is edited to "Answered via <surface> at <time>." with
  no buttons, within one poll interval of the surface that owns the copy. Surfaces named: `Desktop`, `hub topic`,
  `assistant topic`, `assistant chat`, `shell`.
- AC5.4 The hub topic names an answer given through the assistant as "via assistant", not "in the shell".
- AC5.5 Kept rules: a request too long to show whole gets Deny only, and says "answer at the session"; the assistant
  never answers rows of its own chat; the assistant may approve `KERYX_ANSWERABLE` commands only, `keryx update`
  always goes to the owner. Tests for each stay green.
- AC5.6 When option buttons are withheld, the card says why in one line (e.g. "an option is too long to show") and
  where to answer (Desktop or the session's topic).

### R6 — Docs and Desktop UX (P4)

- AC6.1 The wiki pages `remote-control.md` and `operator-assistant.md`, `docs/docs/desktop-telegram-module.md`,
  `docs/docs/guides/assistant-chat.md`, `docs/docs/guides/drive-keryx-remotely.md` and
  `docs/docs/guides/desktop-telegram.md` each state the two roles in their opening section, with the table of
  specification §1.
- AC6.2 Desktop settings show the two bots side by side or cross-linked, each with a one-line role, its bot username,
  its connection state, and a warning when the guard of R2 blocks one of them.
- AC6.3 The assistant's pinned "write here" text no longer promises a topic per driven session.

## Success criteria

- P0: live run recorded, required scenarios pass.
- P1–P3: acceptance tests green; manual check on the owner's machine with two bots in one supergroup.
- No regression in the assistant and remote test suites.

## Risks

See [brd.md](brd.md) §6.

## Recommendation

Ship P0 and P1 first; they are independent and low-risk. Start P2 only on a passed P0. Ship P3 for permissions first
(the race already exists in `raceProjectedApproval`), then questions.
