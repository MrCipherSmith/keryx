# ADR-0005: The assistant's project address book and `@project` mentions

- **Status:** Accepted (2026-12-20). The owner decided 1–7 on 2026-12-20: decisions 1, 3, 4 and 7 were chosen on
  option cards, and 2, 5 and 6 went ahead as proposed. Everything is behind `KERYX_ASSISTANT_ADDRESS_BOOK=1`, off by
  default, except decision 7, which has its own Desktop setting.
- **Scope:** slice 1 `src/assistant/address-book.ts`, `src/commands/assistant.ts` (`keryx assistant projects`),
  `src/assistant/process.ts` (the daemon's refresh), `src/acp/assistant-tools.ts` (`projects_list` shows handles);
  slice 2 the chat's prompt path in `src/acp/server.ts`; slice 3 `apps/desktop/src/assistant/`; decision 7 Desktop's
  launch (`apps/desktop`).
- **Relates to:** ADR-0001 (request registry, `_keryx/requests`), ADR-0002 (the assistant service), the owner's request
  of 2026-12-20 (start the daemon with Desktop, an address book of keryx projects, `@project` in the chat, an `@`
  popup in Desktop).

## Context

The assistant can already address projects. `projects_list` merges the CLI project registry with the project list
Keryx Desktop states over `_keryx/assistant/desktop_projects` (`assistant-project-refresh.ts`), and
`project_session_send` sends text to a project's session through Desktop. Three things are missing:

- **A short name per project.** A send names a project by path, display name or projectId, and nothing makes names
  unique. The owner cannot type a project the way they would type a person.
- **A list that outlives Desktop.** Desktop's list lives in the chat process, and only while Desktop is connected. The
  daemon that ADR-0002 makes the chat's host knows no projects of its own.
- **A way to pick a project while typing.** The Desktop chat composer has no `@` completion.

The owner asked that the assistant does not study the projects. It only records which projects exist and how they are
named.

## Decision

### Shape

- `src/assistant/address-book.ts` holds the logic and has no ACP code: discovery, handles and the stored file. Every
  process uses it: the daemon, the chat child and the CLI. From `src/acp/` it imports only the pure parser of Desktop's
  list (`parseDesktopProjects`), so the stored list is checked by the same rules as the notification.
- An entry is `{ handle, name, path, sources, worktree?, stale? }`. The only check per folder is that
  `<path>/.metaproject/index.md` is a file. The book reads nothing else in a project.
- The book is stored in `<config>/assistant/address-book.json` (schema version 1, written atomically). It holds
  `refreshedAt`, the entries, how many candidates were skipped, and warnings.
- **The daemon** holds the book in memory, with the flag on. It refreshes it as decision 2 says and writes the file.
  Processes that do not share its memory read the file: the chat child, the CLI, and Desktop (through the chat).
- **`keryx assistant projects [--json] [--refresh]`** prints the stored book. `--refresh` runs discovery in the
  command itself and writes the result, so it does not need the daemon. It works with the flag off: it is read-only
  and explicit. `projects` joins `GROUP_SUBCOMMANDS`.
- **The chat** reads the stored book. With the flag on, `projects_list` adds `handle` to each row whose folder is in
  the book, and its filter matches handles. There is no new tool, so the capability inventory of PR #1672 (ADR-0004)
  is not affected. A project only the session registry or a configured root names is in the book but not yet in
  `projects_list`, because `project_session_send` sends only to what `projects_list` shows. Slice 2 widens both
  together, when a send learns to take a handle.
- **Mentions (slice 2).** With the flag on, the chat server reads the operator's own prompt (not a wake, a terminal
  result, a project's reply or a Hub line) for `@handles` (`src/assistant/mentions.ts`). It resolves each one in code
  against the stored book: an exact handle, else the one qualified handle that ends in it; several are ambiguous. An
  unknown handle rebuilds the book once, at most every 30 seconds, before it is called unknown. One injected note,
  in keryx's words, goes before the operator's line. It names each project and its live sessions by id and source
  (never a session's own name), and it says what the chat may do (decision 4). It also says when the client cannot send.
  The tools' project rows fold in the book (`src/acp/assistant-address-book.ts`): a matching row takes its `handle`,
  and a project only the book holds becomes its own row marked `addressBook`. `projects_list`, `project_session_send`,
  `keryx_query` and `project_session_set_model` therefore all accept `@handle`. With the flag on, a send with
  `newSession: true` asks the operator on a card, "Open a new session in @<handle> and send this?", in every mode (but
  see the exception in decision 4). It sends only the exact project, text and model the card showed, and only once.
- **The session feed walks the book.** With the flag on, `listLiveSessions` (`src/assistant/session-feed.ts`) looks for
  leases and bus presence in the registry's active projects and in the stored book's projects, each folder once. A stale
  entry is skipped, so a hung mount is not touched. A project Desktop put in the book need not be registered. Before
  this its live session was not seen: the note said "no live session" and offered the new-session card.
- **The note is never shown.** Like the live turn, `session/load` sends the client nothing for the injected note.
- **Where the files live.** The chat server uses the assistant's broker folder (`options.assistant.dir`) for
  `desktop-projects.json` and `address-book.json`, the folder the daemon shares with it. Without one it uses
  `shellConfigDir`. In the product both are `<config>/assistant/`.
- **Owner settings** are in their own file, `<config>/assistant/projects.json`: `{ "roots": [...], "aliases": {...} }`.
  They are not in `config.json`, because an older keryx refuses any key it does not know there, so a new key would
  break a downgrade. A bad entry is a warning in the book, never an error.
- **Desktop's project list is kept.** With the flag on, the chat server writes the list Desktop states to
  `<config>/assistant/desktop-projects.json`. That holds both when Desktop spawns the chat and when the service
  forwards the notification to its child. The daemon reads that file, so the book keeps Desktop's projects after
  Desktop closes.

### Decisions (owner, 2026-12-20)

1. **Where projects come from.** There are four sources, and none of them crawls the home folder by default:
   1. **The CLI project registry.** Every `keryx init` since flow 127 writes to it, and `keryx projects register
      <path>` adds an older project.
   2. **Desktop's project list.** These are Desktop's recent and saved local projects, read from the file Desktop's
      last statement left. SSH projects are not included, because their keryx runs on the remote host.
   3. **Folders keryx has run sessions in.** These are the project paths in the remote session registry
      (`<keryx>/remote/sessions.json`). Session leases and bus presence are stored per project, so they find nothing
      that the first two sources did not already name.
   4. **Configured roots, off by default.** This is `roots` in `<config>/assistant/projects.json` (the owner's
      "`projects.roots`"): folders searched two levels deep for `.metaproject/index.md`. The search skips dot-folders and `node_modules`, visits at most
      2 000 folders per root, and shares the refresh deadline.

   A candidate is in the book only when `.metaproject/index.md` is there. Registry entries without it (folder gone,
   or never initialized) are left out and counted under `skipped`. The registry is never changed.
2. **When the book refreshes.** The daemon refreshes it at start, and at least every 5 minutes. Every 2 seconds it
   also compares the modification time and size of its four source files (the registry, Desktop's stored list,
   `projects.json` and the remote session registry), and refreshes when one changed. So a new list from Desktop, a
   `keryx init` and an edit of `projects.json` reach the book within seconds. It also refreshes on
   `keryx assistant projects --refresh`, and once before answering that an `@` handle is unknown (slice 2).
   Without a running daemon the chat does it when the `@` popup opens: if there is no readable book, or a source file
   changed after the book was written, or the book is over 10 minutes old (two missed daemon refreshes). With no book the
   popup waits for the rebuild. With an old one it waits at most 1 s, then shows it, and the next opening is current.
   - A new project appears at the next refresh.
   - A project whose `index.md` is gone drops out at the next refresh.
   - A folder that does not answer within 2 s keeps its last entry, marked `stale`. The probe is bounded and
     de-duplicated as in `assistant-project-refresh.ts`, so a hung network mount holds one worker, not one per
     refresh.
3. **Name clashes.** A handle is the project's name made lowercase, with spaces turned into `-`, keeping only
   `[a-z0-9._-]`. The name comes from the registry, from Desktop's saved configuration, or from the folder name, in
   that order.
   - When two or more projects share a handle, none of them gets the bare handle. Each gets `parent/name`
     (`goodea/keryx`, `keryx-wt/keryx`), with more parent folders added until each is unique.
   - A bare `@keryx` is then ambiguous. The chat names the candidates and asks, and the popup shows each one with its
     path.
   - The owner can pin a handle with `aliases` in `projects.json` (the owner's "`projects.aliases`"), for example
     `{ "keryx": "/Users/…/goodea/keryx" }`. An alias wins over a derived handle.
   - A git worktree (where `.git` is a file) is listed with `worktree: true`, after the main checkouts.
4. **`@project` with no live session.** The mention is resolved in code, not by the model. The chat server turns
   each known `@handle` in a prompt into a marked context line: the project, its path and its live sessions from the
   session feed. The model then routes the request:
   - **A live session:** relay with `project_session_send`, under the chat's permission mode as today. The reply comes
     back as a project-reply turn.
   - **No live session:** never open one on its own. The chat answers read-only questions with `keryx_query` in that
     project. For anything else it asks one card: "Open a new session in `@<handle>` and send this?". A yes is
     `project_session_send` with `newSession: true`. This follows U3: an action that changes something, or that
     costs a model session, reaches the owner as a card first.
     Exception (owner decision, 2026-12-23): the owner's own Telegram message, with the chat in Trust or Auto, is that
     yes. The session opens without a card. The card stays in Ask, for a message typed in Desktop, for a forwarded
     message, and once the turn has read outside text.
   - **With the service on and no Desktop attached:** a send cannot happen (ADR-0002 decisions 4 and 6). The chat
     says so instead of offering the card.
   - **An unknown or ambiguous handle:** the text is left as typed. After the one refresh in decision 2, the chat says
     the handle is unknown or lists the candidates.
5. **Telegram.** `@project` works there unchanged, because a Telegram message reaches the same chat prompt path.
   - Telegram has no popup.
   - Only known handles are resolved, so `@botname` and people's `@username` are left as text. A clash between a
     handle and a Telegram username is settled by an alias.
   - A `/projects` reply that lists the handles can follow later, if the owner wants it.
6. **What the flag covers.** `KERYX_ASSISTANT_ADDRESS_BOOK=1` turns on:
   - the daemon's book and its refresh;
   - the stored Desktop list;
   - handles in `projects_list`;
   - mention resolution (slice 2);
   - the Desktop popup (slice 3).

   With the flag off, nothing changes, except that `keryx assistant projects` can be run by hand.
7. **Desktop starts the assistant.** This is the owner's point 1, in a small PR of its own. At launch, Desktop runs
   `keryx assistant start`, which does nothing when the assistant already runs. It does so behind a Desktop setting
   that is off by default until `KERYX_ASSISTANT_SERVICE` is on by default.

### Slices

1. Address book in the daemon: discovery, the stored file, refresh, `keryx assistant projects`, handles in
   `projects_list`.
2. `@project` in the chat: resolution in the prompt path, the context line, and the fallback of decision 4. It adds a
   scenario in `test/scenarios/assistant/`.
3. The Desktop `@` popup, above the assistant chat input:
   - **Contents:** projects first, filtered by what follows `@`. Then "Waiting on you" (open requests, from
     `_keryx/requests`) and "Running" (live sessions, from the session feed).
   - **Data:** one new chat extension method, `_keryx/assistant/address_book`, returns the book and the sessions.
     Requests come from the registry Desktop already reads.
   - **Keyboard:** ↑/↓ moves, Enter or Tab picks, Esc closes.
   - **Mouse:** a click picks.
   - **What a pick does:** a project inserts `@handle `. A request opens its card. A session inserts its project's
     handle.

## Consequences

- With the flag off, the daemon writes no file and the chat behaves as before.
- The book can be wrong for up to 5 minutes after a project folder is deleted, because deleting a folder changes no
  source file. A mention made in that time gets "no such project" from the send. A project added by `keryx init`
  reaches the book within a few seconds, through the registry file.
- `keryx assistant projects` writes the book when there is none yet, so the first run by hand creates
  `address-book.json` even with the flag off. The flag-off daemon and chat never read it.
- Desktop's list survives Desktop closing. It is a statement of the owner's own projects and is stored in the
  owner-only assistant folder.
- Two writers can refresh at once: the daemon and a hand-run `--refresh`. Each writes the whole file atomically, and
  the last one wins. Both computed the book from the same sources.

## Not decided here

- **Sends with Desktop closed.** Project work without Desktop stays out of scope (ADR-0002 decision 4).

## Verification

- Slice 1 unit tests:
  - `src/assistant/address-book.test.ts`: the flag; handles (slug, clash, deeper clash, alias, alias reserved); the
    settings file; Desktop's stored list; discovery (the three sources and the `index.md` filter, one folder named two
    ways, worktree order, clash and alias, the bounded root search, a stale folder, a hung folder probed once); the
    stored book; the refresher picking up a changed source file.
  - `src/assistant/process.test.ts`: the daemon starts and stops the book, writes it with the flag on and not with it off.
  - `src/commands/assistant.test.ts`: `keryx assistant projects` builds a missing book, `--json`, `--refresh`, a
    corrupt book, an unknown flag.
  - `src/acp/assistant-tools.test.ts`: `projects_list` shows handles and filters by them; over the wire, Desktop's list
    is stored with the flag on and not with it off.
- Slice 1 scenario: `test/scenarios/assistant/address-book.scenario.test.ts`. Desktop states its projects. The daemon
  rebuilds the book from the stored list on its own. The chat lists `@alpha`, `@one/app` and `@two/app`, and leaves out
  a folder that is not a keryx project. `keryx assistant projects --json` prints the same book.
- Not verified live: a real daemon under launchd, a hung network mount, and roots on a large disk.
- Slice 2 unit tests:
  - `src/assistant/mentions.test.ts`: finding handles (not in an e-mail address or a path), the cap, exact, suffix,
    ambiguous and unknown resolution, and the note for a live session, no session, a client that cannot send, and
    sanitized names.
  - `src/acp/assistant-address-book.test.ts`: rows take handles, book-only projects are added, and a stale one stays stale.
  - `src/acp/assistant-tools.test.ts`: `@handle` addressing; the new-session card (the exact text only, once, refused
    without the operator's confirmation, and no card with the flag off).
  - `src/acp/assistant-mentions.server.test.ts`: over the wire, the note sits right before the operator's line and
    leaves out a session's name. A client that cannot send gets no send offer. There is no note with the flag off, with
    no mention, or in the shell profile.
- Slice 2 scenario: `test/scenarios/assistant/project-mention.scenario.test.ts`. The owner writes `@alpha …` in
  Telegram, and the model sees keryx's note. In Ask, the send with `newSession: true` shows the card.
  Confirmed, Desktop gets the exact text. Declined, nothing is sent. In Trust there is no card
  (`owner-instruction.scenario.test.ts`).
- Slice 3 unit and wire tests:
  - `src/acp/assistant-address-book-method.server.test.ts`: over the wire, `_keryx/assistant/address_book` returns the
    stored book and the live sessions by id, project and source (no name) with the flag on; `{ enabled: false, ... }`
    with it off; a missing or old book rebuilt first; unknown (-32601) in the shell profile.
    `src/acp/assistant-profile.test.ts` lists the method among the assistant profile's extensions.
  - `apps/desktop/src/assistant/addressBook.test.ts`: reading the answer (malformed entries dropped), the sections in
    order, the filter by handle or name, a session shown with its project's handle, a request's label, the cap of eight.
  - `apps/desktop/src/assistant/AssistantChat.dom.test.tsx` (`@ popup:` tests, over a fake keryx): the three sections and
    the listbox and `aria-activedescendant`; Up/Down and Enter; Tab; Esc; a click; a project, a session and a request
    pick; the popup closed with the flag off, with a keryx too old for the method (Enter still sends) and with an empty book.
- Decisions of slice 3 (not the owner's, the conservative choice): Requests and sessions are filtered by the same text as
  projects (a request by its summary, session name, project folder or handle; a session by its handle). A session whose
  project has no handle in the book is left out of "Running", because there is nothing to insert. A picked request leaves
  no `@` behind in the text. Each section shows at most eight rows.
- Live check, 2026-12-21 (main at 924c579cd, Desktop 0.4.9 Tauri build, a real daemon, bot and group, one real model):
  - Passed: Desktop's list reaching the book and qualified handles for a name clash; the popup's three sections by keyboard and
    click, and a request's detail opening from it; `keryx_query` for a read-only question and the card for anything else, in
    trust mode, from Desktop and Telegram, confirmed and declined; the relay to a live session; ambiguous and unknown handles.
  - Found and fixed after it: the session feed saw only registered projects; the note was replayed in the operator's bubble;
    projects of the same name could not be told apart in the popup; a long request label hid its detail; the card named
    the project without its handle; the popup waited for the requests before it showed anything.
  - Re-checked the same day on a Desktop build with the fixes, on an unregistered project: its session in the popup and in
    `keryx assistant status`, the relay to it, the clean replay, the paths, the card's `@handle`, and a project session's long
    request in the popup, which arrived after the projects.
  - Found in that re-check and fixed after it: with the daemon stopped and no stored book the popup showed nothing. The
    chat now rebuilds the book itself (decision 2).
  - Not checked: a worktree or stale entry in the popup.
