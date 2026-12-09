# Hub session sync, shared metaproject and phone client — specification
Version: 0.3.5

Status: every phase is merged into the package branch `docs/hub-session-sync`
(pull requests 1383 to 1407, then review fixes 1417 to 1423); nothing is
released and nothing is merged into `main`. Statements about current behaviour
cite the source path they were read from.

## 1. Identity

- Package: `hub-session-sync`.
- Three capabilities, shippable separately: **session sync** (sections 3–7),
  **shared metaproject kinds** (section 8), **phone client** (section 9).
- Terms:
  - *local session* — a directory in the local session store
    (`src/session/store.ts`).
  - *synced session* — the Hub copy of one local session.
  - *origin installation* — the Keryx installation that created a synced
    session and is the only one allowed to append to it.
  - *restore* — creating a new local session from a synced session.

## 2. Current state the design starts from

| Fact | Source |
|---|---|
| History is written as whole files (`context.jsonl`, `archive.jsonl`, `transcript.jsonl`, `summary.json`) through one checkpoint function. The shell calls it on every history change, including streamed assistant text on a short timer, so a checkpoint is not a turn boundary and the last archive line can still be growing. | `src/session/store.ts` `persistHistory`, `src/commands/shell.ts` `onHistoryChange` |
| Lines without their own timestamp are stamped with the flush time on every write, so their bytes change between checkpoints. | `src/session/store.ts` `serializeJsonl` |
| The desktop path persists through the same function. External-agent and unattended runs do too. | `src/acp/server.ts`, `src/harness/external` |
| History is redacted before it reaches disk; `reasoning.replay` is deliberately left unredacted because the provider needs it byte-exact. | `src/session/store.ts` `redactHistory` |
| The project key is the URL-encoded absolute path of the git top level, so it differs per machine and per directory. | `src/session/paths.ts` `projectKeyFromPath` |
| A fork copies context and archive into a new session, optionally into another checkout, and never copies slate. | `src/session/store.ts` `forkSession` |
| A checkout is tied to a Hub project by a binding with `url`, `projectId`, `checkoutId` and the name of the environment variable holding the token. | `src/hub/connector.ts` `HubBinding` |
| Starting state, before phase P7: import uploads `openspec/specs`, `openspec/changes` and `.metaproject/wiki` Markdown as kind `wiki` or `spec`, without a secret scan; a changed existing document becomes a proposal. Section 8 records what P7 changes. | `src/hub/connector.ts` `importDocuments`, `src/hub/contracts.ts`, as they were before P7 |
| A Hub principal has an id, kind, role, optional email, issuer, subject and project list; visibility is per project. The shared operator token resolves to one fixed human principal; a per-person identity exists only for browser sign-in. | `src/hub/contracts.ts` `Principal`, `src/hub/server.ts` |
| The remote-session contract sends the Hub only operator-facing text, progress and tool summaries, and states "No hidden reasoning". | `docs/requirements/hub-remote-sessions/specification.md` |
| At least one provider mode rejects a tool-bearing request whose earlier assistant turns lack their replay data. | `src/harness/provider/compat/openai-compat-provider.ts` |
| The Hub web application has no web manifest, service worker or push code. | `apps/hub-web` |
| The desktop application contains no Hub client code. | `apps/desktop` |

## 3. Session sync: storage structure

### 3.1 Hub

New tables in the Hub database, following the generic row pattern of the
remote-session tables (`src/hub/remote-v2/storage.ts`). Names are normative
only as far as their content.

| Table | One row per | Content |
|---|---|---|
| `synced_session` | synced session | identity, owner, visibility, origin, title, provider, model, git state, counters, generation, timestamps, deletion marker |
| `synced_session_entry` | archive line | `sessionId`, `generation`, `seq`, redacted line body |
| `synced_session_context` | context generation | `sessionId`, `generation`, `contextVersion`, digest, the context window as ordered line bodies |

`seq` is a zero-based index into the archive of one generation. The Hub stores
a rolling digest of the archive prefix per session so an append can be checked
against it. The digest is computed over a canonical form of each line that
excludes the write timestamp, because the store restamps lines that have none.

### 3.2 Client

- A per-session sync state file in the session directory records the Hub
  session identifier, the last acknowledged `generation`, `seq`,
  `contextVersion` and prefix digest.
- A per-installation outbox records sessions with unsent history. It holds
  identifiers and counters, never history bodies; bodies are read from the
  session store at send time.
- A per-installation identifier, created once, names the origin installation.

Nothing else is added to the session directory. The session store's files and
their writer are unchanged.

## 4. Session sync: configuration

- A checkout opts in through its Hub binding: session sync is `off` (default),
  `manual` (only on command) or `auto` (after every completed turn).
- Only interactive sessions of `keryx shell` and the desktop app sync.
  Unattended runs, scheduled runs and external-agent run sessions do not, in
  any mode.
- The Hub administrator can disable session sync for the whole Hub or per
  project, and set a retention period in days for synced history. The default
  retention is "keep until deleted".
- Size limits are Hub configuration with documented defaults: maximum request
  body, maximum line body, maximum archive lines per session. A session that
  exceeds a limit stops syncing with a visible reason; it is never truncated
  silently.

## 5. Session sync: protocol

### 5.1 What is uploaded

From `context.jsonl` and `archive.jsonl`:

- each line as stored, passed again through the redaction used before disk
  writes. One pass is not idempotent — a second pass can change the output of
  the first — so the serializer repeats it until the line stops changing, and
  the canonical form and digest are computed over that fixed point;
- with the whole `reasoning` field removed — both the opaque replay data
  (D-4) and the visible reasoning text (D-14);
- with `spillPath` removed and the line marked as having withheld output.

From `summary.json`, only: title, created and updated times, provider, model,
message counts, compaction count, parent session identifier and, for a session
restored from the Hub, `restoredFrom` (the Hub session identifier, generation
and `seq` of its origin; see "Chain of origin" in section 7.3). A provider or
model that is not shaped like a name, or in which a credential detector finds a
secret, is sent as `[withheld]` (`WITHHELD_MODEL_FIELD`,
`src/session/sync/upload-serializer.ts`). A restore reads `[withheld]` in
either field as no recorded model: both fields are emptied, nothing is adopted
and no note names the placeholder (`recordedModelOf`,
`src/session/sync/restore.ts`). The project
key and the remote-control record (Telegram topic name and intervals) are not
uploaded.

From the checkout at upload time: normalized repository remote (host and path,
no scheme, no credentials, no `.git` suffix), branch, `HEAD` commit, and
whether the working copy has uncommitted changes. The original absolute project
path is uploaded as a display string.

Never uploaded: reasoning text, `reasoning.replay`, `slate.json` and the slate archive, the
rewind shadow repository, preservation data, the lease, spilled tool-output
files, delegate and remote-turn logs.

### 5.2 Upload

Delivery state: phase P2b implements the client upload of sections 3.2 to 7 —
the outbox, the sender, `keryx sessions sync`, the `SYNC` column of
`keryx sessions list` and the client's reaction to limits, deletion and refusals —
and is merged into the package branch (pull request 1396, merge commit
f6c2e822a). It is not released; until it is, the rule in the header applies. The
source paths are
`src/session/sync/` (`sender.ts`, `uploader.ts`, `upload-plan.ts`,
`hub-client.ts`, `outbox.ts`, `state.ts`, `status.ts`), `src/commands/sessions-sync.ts`,
`src/commands/sessions.ts`, `src/hub/connector.ts` and `src/hub/client-command.ts`.
The choices the implementation made where this specification leaves a point
open are listed in section 7.1; they are notes on the code, not requirements.

1. When a turn completes, and when a session is finalized on exit, the client
   records the session in the outbox and returns. The turn does not wait. The
   trigger is a turn-completed signal, which the session store does not emit
   today and which this work adds for the shell and the desktop path.
   Mid-turn checkpoints are never uploaded.
2. A background sender takes the outbox, and for each session compares the
   local archive with the acknowledged state:
   - the acknowledged prefix digest still matches → **append** the tail lines
     with their starting `seq`;
   - it does not match (history was rewound or rewritten) → **replace**: open a
     new `generation` and upload the archive from the start.
3. The context window is uploaded as a whole when its digest changed, with an
   incremented `contextVersion`.
4. Requests are idempotent: each carries an operation identifier, the expected
   `generation` and the expected next `seq`. A repeated request returns the
   original receipt. A request with a stale expectation is rejected with the
   Hub's current counters and the client recomputes.
5. Failures back off and retry. After a bounded number of attempts the session
   is marked "sync failing" in the session list with the last error; the
   outbox entry stays.

### 5.3 Single writer

The Hub accepts append and replace for a synced session only when the request
comes from the owner principal and names the origin installation. The owner
check is the security boundary. The installation identifier is asserted by the
client and only prevents two of the owner's own installations from writing one
session by accident. Any other installation that wants to continue the
conversation restores it.

### 5.4 Restore

Delivery state: phase P3 implements this section; see section 7.3.

1. The client downloads the synced session's latest context and archive of the
   current generation.
2. It creates a new local session in the target checkout with a new
   identifier, writes context and archive through the session store's normal
   write path, and records in the summary where it came from: Hub URL, Hub
   session identifier, generation and `seq`.
3. It does not create slate, rewind data or tool-output files. Lines whose
   output was withheld keep their text and carry a marker that the spilled
   output is not available.
4. It prepends one system note to the next turn stating the origin machine
   label, the original project path, the current project path, and the
   recorded versus current repository, branch, commit and uncommitted-changes
   flag.
5. If the target checkout is bound to a different Hub project, restore is
   refused. If the recorded repository differs from the target's, restore asks
   for confirmation and records the answer.
6. A restored session is a normal local session. If its checkout has sync on,
   it becomes a new synced session that references the one it was restored
   from.
7. The restored session keeps the recorded provider and model unless this
   machine certainly cannot run them (D-21). Before anything is written, the
   command line and both shells ask `hubRestoreModelCheck`
   (`src/commands/hub-restore-model.ts`), which reads the provider catalog
   `/model` uses. It answers "not here" only for a provider that needs a key
   and is absent from the catalog, or for a model missing from a live, fetched
   model list; the session then starts on the default model with one note line
   (`modelUnavailableLine`). A provider found by probing a local server
   (Ollama), a list that is not `ok` or is empty, a catalog that fails to load,
   a wait past `HUB_RESTORE_MODEL_CHECK_TIMEOUT_MS` (the catalog fetch bound of
   8 s plus 2 s) or a stopped restore mean "cannot tell", and the recorded
   model is kept. The agent server answers the same question from its own
   model choices (section 7.3). A `[withheld]` field is no recorded model
   (section 5.1).

### 5.5 Reasoning without replay

Delivery state: phase P3 implements this section; see section 7.3.

Reasoning is not uploaded at all (D-4, D-14), so a restored session shows no
reasoning for earlier turns. No provider adapter sends stored reasoning text
back to the provider; what matters on a later request is the replay data.
Restore therefore depends on the provider's replay mode:

- the provider needs no replay data: the history is restored as is;
- the provider tolerates missing replay data: the history is restored as is
  and continuity of hidden reasoning is lost;
- the provider rejects a tool-bearing history without replay data: restore
  must not hand it that history. The earlier tool rounds are converted into
  plain-text records of what was called and what came back (D-15). The
  conversion applies to the context given to that provider; the restored
  archive keeps the structured lines, so switching to a provider of the first
  two kinds uses them again.

Which native adapter falls into which case is fixed by test (AC-9). The origin
note of section 5.4 says when the history was simplified.

## 6. Session sync: ownership, visibility, deletion

- The owner of a synced session is the human principal that uploaded it. A
  shared principal is one that more than one person can present: the bootstrap
  operator, reviewer and agent tokens. A token that resolves to a shared or
  agent principal cannot create or append to a synced session.
- A command-line client proves a person's identity with a personal token
  (D-9). A person signed in to the Hub web application under their own account
  creates the token there, names it, and can list and revoke their tokens. The
  token resolves to that person's principal and carries no more access than
  the person has. The value is shown once, stored on the Hub only as a digest,
  and supplied to the client through the environment variable the checkout's
  binding already names.
- Personal tokens can be created only from a per-person sign-in. A Hub where
  people sign in with a shared bootstrap token has no persons, cannot issue
  personal tokens, and therefore cannot use session sync; the product says so.
- Visibility is `private` (default) or `project`. Only the owner changes it.
- `private`: only the owner can list, read or restore. `project`: any principal
  with access to the project can list, read and restore; only the owner can
  append, change visibility or delete.
- Delete removes entries and context rows and leaves a tombstone with
  identifier, owner and deletion time. A tombstoned session rejects appends,
  and the client turns sync off for that local session.
- Retention deletes in the same way.
- The Hub web application and `keryx hub status` state that synced history is
  stored unencrypted at the application level and is readable by the Hub
  operator.

## 7. Session sync: client surface

| Surface | Behaviour |
|---|---|
| `keryx sessions sync [<id>]` | Send pending history now; print per-session result. |
| `keryx sessions list --hub` | List synced sessions visible to the caller for the bound project, with owner, visibility, origin machine label, updated time and git state. |
| `keryx sessions pull <hub-session-id> [--into <path>]` | Restore into the current or named checkout. |
| `keryx sessions share <id> --project` / `--private` | Change visibility. |
| `keryx sessions forget <id>` | Delete the Hub copy; the local session is untouched. |
| Session picker in `keryx shell` and the desktop app | A "From Hub" group listing the same sessions; choosing one restores it. |
| Hub web application | Session library per project: list, read-only transcript, visibility control and delete for the owner. |

The shell and the desktop app share the session store and therefore the same
upload hook; the desktop application needs no Hub client of its own for sync.
Its picker and commands go through the existing shell-profile command
extension.

### 7.1 Implementation notes, phase P2b

These notes record choices the client implementation made where sections 3.2 to
7 are silent. They describe the code in the pull request named in section 5.2;
they do not change a requirement or an acceptance criterion in section 11.

- Mode. `manual` records each completed turn in the outbox and sends nothing
  until `keryx sessions sync` runs. `auto` records the turn and also sends in the
  background. `off` records nothing, and a checkout that is not connected to a
  Hub does too. The mode is set with `keryx hub session-sync [off|manual|auto]`
  and stored in the checkout's Hub binding (`sessionSync`); a stored value that
  is not exactly `manual` or `auto` reads as `off`, and connecting again to the
  same Hub and project keeps it.
- Binding and token. The binding is looked up at the checkout root, the
  directory `keryx hub connect` ran in; a connection made from a subdirectory is
  not found. A binding that exists but cannot be read sends nothing and deletes
  nothing. The personal token is read at send time from the environment
  variable the binding names (`KERYX_HUB_TOKEN` unless `connect` was given
  another name). It is never written to the outbox, the sync state, a log or
  command output.
- Files. The outbox is one owner-only file per session under
  `<data dir>/sync/outbox/`, holding identifiers, the retry bookkeeping and the
  last error, never a history line. The upload lock is under
  `<data dir>/sync/locks/` and the installation identifier is
  `<data dir>/sync/installation.json`. The only file added to a session
  directory is `sync-state.json`. Besides the counters of section 3.2 it records
  the Hub URL and project the session was created on, the context digest, and
  the stop record below. A session whose state names another Hub or project than
  the binding is not uploaded (blocked `binding-changed`).
- States. `keryx sessions list` derives the state of a session from the sync
  state and the outbox: none (blank), `pending`, `synced`, `retrying`, `failing`,
  `blocked` and `stopped`. A completed turn makes a session `pending`. A
  successful upload removes the outbox entry, so the session is `synced`; a turn
  that was queued while the upload ran leaves it `pending`. A failure that can
  be retried (no usable answer from the Hub, a 5xx, `hub-busy`, `hub-stopping`,
  or counters that kept changing during one upload) makes it `retrying`, with a delay that starts at 5 seconds,
  doubles and is capped at 15 minutes, shortened by up to a quarter at random.
  After 5 failed attempts it is `failing`, and a failure that cannot be retried
  or a session whose files cannot be read is `failing` at once; in both the
  entry stays, with the last error, and is tried again at the capped interval
  and by the command. A session that another process is uploading is not a
  failed attempt: its entry is left as it is, and the sender looks at it again
  after 15 seconds (`BUSY_RETRY_MS` in `src/session/sync/sender.ts`).
- Blocked. A refusal a person has to resolve makes the session `blocked` and is
  not a stop: no token in the environment, a rejected token (`unauthorized`),
  a shared or agent token (`personal-identity-required`, read from `canOwn` in
  the project settings before any history is sent), a token or account that does
  not reach the project (`project-scope-denied`, `access-denied`), session sync
  disabled by the administrator for the Hub or for the project (told apart from
  the project settings; the neutral reason `sync-disabled` when that read does
  not say), `not-origin-installation`, `not-owner` and `binding-changed`. The
  entry stays, attempts are not counted, and it is tried again at the capped
  interval and by the command.
- Stopped. Two outcomes stop a session and are recorded in its sync state:
  `session-deleted` (the Hub copy was deleted, by its owner or by retention) and
  `sync-limit-exceeded`. A stopped session has no outbox entry, writes none and
  sends nothing. A deletion stop is never retried and the Hub session is never
  created again. A limit stop is retried only by `keryx sessions sync <id>`
  with an id; the stop record stays until that retry succeeds. `keryx sessions
  sync` without an id works only on queued sessions and so leaves a stopped one
  alone.
- Limits. The client checks every line and the totals against the limits the
  Hub's project settings state before it sends the history, and stops the session
  instead of shortening anything. Because the Hub session is created first, a
  never-synced session that breaks a limit leaves an empty Hub session
  (metadata, no history line); a limit refusal of the create request itself is
  reported as a failure, not a stop, because there is no Hub session to record
  the stop against. A line or a context window that fits no request is a stop
  (`request-bytes`). Limits are checked on the Hub before expectations, which is
  why the client re-reads the session when an `archive-lines` or `owner-bytes`
  refusal arrives (protocol.md, "Stale expectation").
- Metadata. The machine label is the host name. Metadata strings are clipped to
  the bounds in protocol.md; history lines are never clipped. A new Hub session
  is created without a `visibility`, so the Hub's default, `private`, applies.
- Uploaded lines. A line is built from an allowlist of known transcript fields,
  so a field a later version adds stays on the machine until it is added on
  purpose. A line marked as made from the slate is not uploaded at all. A path
  into a sessions directory is replaced by a marker, and a literal project key
  left in text is replaced as well, before the redaction pass; that pass is
  repeated until the text stops changing, with at most four passes.
- Which sessions. Only interactive sessions are recorded. The kind is read again
  from the session's summary at send time: a session of an unattended run or of
  an external agent is refused in every mode and its entry is dropped, and a
  summary that cannot be read sends nothing. The readline shell is interactive
  only when its input is a terminal and it was not given a one-shot prompt. The
  agent server signals a completed turn for its `shell` profile, the one the
  desktop app uses, and not for its `editor` profile.
- Process. The sender subscribes to the turn-completed signal, records the turn
  in the outbox and returns; the upload runs in the background, one session at a
  time, under a per-session lock. In `auto` mode it drains, shortly after start,
  the entries an earlier process left behind. When `keryx shell` or `keryx acp`
  exits it first records the last turn and then waits at most 3 seconds for one
  drain. `KERYX_SESSION_SYNC=off` turns the client off for one
  process: no subscription, no timer, no file read or written, whatever the
  mode. `keryx sessions sync` is not affected by it.
- Command. `keryx sessions sync [<id>]` prints one result per session and exits
  with 1 when sync is off, the checkout is not connected or its binding cannot
  be read, the session is unknown or any session was not sent; it exits with 0 when every session named was sent
  or was up to date, and also when nothing was waiting. The options and the JSON
  shape are in the CLI reference, sections `sessions` and `hub`.
- Section 7, what P2b delivers. Of the table in section 7 only
  `keryx sessions sync [<id>]` is delivered, together with the `SYNC` column and
  the `sync` field of `keryx sessions list --json`. `keryx sessions list --hub`,
  `pull`, `share`, `forget` and the "From Hub" picker group belong to phase P3,
  and the session library of the Hub web application to phase P4b; at the time
  of P2b none of them existed, so a Hub copy could not be restored, shared or
  deleted from a client. Section 7.2 records what P4b then delivered.
- Statement on stored history. `keryx hub session-sync manual` and `auto` print
  that synced history is private to its author by default, is stored without
  application-level encryption and can be read by the Hub operator. `keryx hub
  status` and the Hub web application did not state it at the time of P2b, so
  the part of section 6 and AC-26 that names them was not delivered by that
  phase. Section 7.2 records what P4b changed.
- Whose entries a process sends. The outbox stays one per installation
  (section 3.2), but a sender acts only on the entries of its own checkouts
  (the one the shell runs in, and each checkout a turn was signalled for) and of
  a checkout whose binding names the same Hub address and the same token
  variable. An entry of any other checkout is neither sent nor removed nor
  waited for by that process, so the token in one environment is not sent to
  the Hub of a checkout the process does not work in. For its own checkouts a
  process sends the value of the variable each binding names: two checkouts
  bound to different Hubs under the same variable name get the same value, and
  keeping them apart is left to the binding (`--token-env`).
- Sending by id. `keryx sessions sync <id>` uploads a session only with a
  record that it is interactive: an outbox entry or a sync state (or a summary
  that states an interactive run mode; nothing writes one yet). A session with
  none of them is refused as `unconfirmed`; it gets an outbox entry at its next
  interactive turn made in `manual` or `auto` mode.
- Binding. `keryx hub session-sync` reads and writes the binding of the
  checkout root wherever it is run, the one the sender reads. A submit and a
  pull re-read the stored binding before they write and change only their own
  field, and a reconnect keeps the stored mode, so a command that started
  earlier does not undo a mode change. The read and the write are not under a
  lock: two commands that write in the same instant can still lose one field.
- Outbox writes. Each change of an entry is made under a lock file beside it.
  When the lock is not free within 1.5 seconds an enqueue is written anyway,
  so that a turn is never lost, and a failure record or a removal is skipped.
- Exit. A process that is not interactive (`keryx shell --print`, the
  line-mode shell with input that is not a terminal, `keryx acp --profile
  editor`) runs no sender; a full-screen attempt that falls back to such a run
  stops the one it started, without a flush. When the
  3 seconds of the exit flush pass with an upload unanswered, that attempt is
  recorded once as a transport failure with the normal backoff.
- Stopping early. A bare `keryx sessions sync` stops at the first outcome that
  holds for the whole checkout (the token, the identity, the project scope, sync
  disabled on the Hub) and reports how many queued sessions it did not try;
  they keep their entries and their attempt counts. A transport failure is
  taken as the Hub's only at the second one in a row: one can be the session's
  own (an answer that cannot be read, a request that timed out), so the next
  session is still tried. The background sender applies the same rule per Hub
  within one pass. Both take the sessions with the fewest failed attempts
  first.

### 7.2 Delivery state, phase P4b

Delivery state: phase P4b implements the last row of the table in section 7, the
session library of the Hub web application. It is merged into the package
branch (pull request 1397, merge commit effb7f634) and not released. It changes nothing on the Hub: the page reads and writes through the
routes of [protocol.md](protocol.md), and the Hub tests of this phase only prove
through the browser path (session cookie, Hub origin) what the page relies on
(`src/hub/session-sync/web-library.http.test.ts`). The source is
`apps/hub-web/src/features/session-library/`; the texts are
`apps/hub-web/src/i18n/library.en.ts` and `library.ru.ts`. These notes describe
the code; they do not change a requirement or an acceptance criterion in
section 11.

What the page does.

- Place and address. A project tab `library` after `sessions`. An open session
  is addressed by `?project=<id>&view=library&synced=<hubSessionId>`; the
  separate parameter keeps a live `session` id from being read as a stored one.
  Every principal that can open the project sees the tab. A shared sign-in sees
  the sessions shared with the project and one sentence that its own sessions
  need a per-person sign-in.
- List. Pages of 50 through `limit` and `cursor`, in the Hub's order, "Show
  more" while `nextCursor` is present. A row shows the title (or a placeholder),
  owner label, visibility, origin machine label, synced time, and branch with
  short commit; the caller's own sessions are marked.
- Transcript. Archive pages of 200 lines from `fromSeq`, "Show more" while
  `hasMore`. Roles are labelled, a tool call shows its name with arguments
  folded, a tool result is folded, a line with withheld output says that the
  full output stayed on the origin machine, a compaction line is labelled as a
  summary, and a line of unknown shape is shown as folded text and not dropped.
  While `uploadComplete` is false a notice says the upload is still in progress.
  Nothing on the page continues or restores a session.
- Owner controls. Only the owner (`session.ownerId` equal to the principal id)
  sees them. Visibility has two choices; moving to `project` asks for
  confirmation in place and names who will be able to read, moving back to
  `private` is immediate. Delete asks for confirmation that says the Hub copy is
  removed, the local session stays, sync stops for it and this cannot be undone.
  A refusal the Hub still returns (`not-owner`, `not-found`, `session-deleted`)
  is shown as its own message; a lost reply is reported as an unknown result and
  the session is read again.
- Deleted sessions. The owner who opens a deleted session sees when and by whom
  (owner or retention) it was deleted; anyone else sees "not found or not shared
  with you".
- Nothing of a session is written to `localStorage`, `sessionStorage`, IndexedDB
  or the Cache API; the data lives in the in-memory query cache and is dropped
  with the client scope on sign-out.
- Statement on stored history (AC-26, web part). The page repeats above the
  list, and the data access panel states, that synced history is stored without
  application-level encryption, who can read a `private` and a `project`
  session (agents and shared tokens included for the latter), and that whoever
  runs the Hub can read all of it. The sentences are pinned against the Hub's
  behaviour in `src/hub/data-access-statement.test.ts`.

What P4b did not deliver.

- The `keryx hub status` sentence of section 6 and AC-26. P4b delivers the web
  part of AC-26 only; `keryx hub status` does not state it yet, and the sentence
  is assigned to P3 (the restore phase, which owns the client's Hub commands);
  section 7.3 records that P3 delivers it.
- A link from a live shell to its stored copy. The live-shell summary carried
  no session identifier, so the page could not know which stored session a live
  shell belongs to. AC-32 was NOT proven in P4b: the library reads a stored
  session independently of live shares, and the end-to-end case (a real shell
  live-sharing with sync on, then ending) was not run. P6b added the link and
  proves AC-32; see section 9.3.
- Restore, `keryx sessions list --hub`, `pull`, `share` and `forget`, and the
  "From Hub" picker group (phase P3), Web Push (P5), and the desktop live share
  and Telegram links (P6; the Telegram links are P6b, section 9.3).
- Not verified here: a real device, and a Hub with real data; the browser tests
  run against fixtures.

### 7.3 Delivery state, phase P3

Delivery state: phase P3 implements restore (sections 5.4 and 5.5), the commands
`list --hub`, `pull`, `share` and `forget` of section 7, the "From Hub" picker
group and the `keryx hub status` sentence of section 6 and AC-26. It is merged
into the package branch (pull request 1407, merge commit 9fbea44d6) and not
released. These notes describe the code; they do not
change a requirement or an acceptance criterion in section 11.

What is delivered, and where it lives.

- Commands (`src/commands/sessions-hub.ts`).
  - `keryx sessions list --hub [--json]` lists the sessions of the bound project
    that the caller may read: id, visibility, owner, machine label, synced time,
    branch and short commit, title. It pages to the end up to a bound of 50
    pages and says so when the list was cut.
  - `keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]`
    restores one as a new local session and prints the comparison of the
    recorded repository with the target's and the command that continues it
    (`keryx shell -r <id>`). The identifier may also be a synced local session
    of the checkout, as `share` and `forget` take it.
  - `keryx sessions share <id> --project | --private` changes visibility.
  - `keryx sessions forget <id> [--yes]` deletes the Hub copy; the local session
    stays and its sync state records the stop `session-deleted`. It refuses
    with the reason `upload-in-progress`, and deletes nothing, while an upload
    of the session holds its lock.
- Restore core. `src/session/sync/restore.ts` runs the sequence of section 5.4:
  both bindings are checked before anything is requested; the session record,
  the context and every archive page are read; the record is read again and must
  not have moved (`changed-during-download`); the digests of the downloaded lines
  are recomputed (`digest-mismatch`); every line is converted
  (`src/session/sync/restore-lines.ts`, by allowlist; a line that is not a valid
  uploaded line refuses the restore as `invalid-line` and is never skipped); the
  repositories are compared; only then the session is written through the
  store's normal write path, and removed again if a write fails. The Hub is only
  read. The helpers for listing, sharing, deleting, resolving an identifier and
  naming a failure are in `src/session/sync/hub-library.ts`.
- Origin note. `src/session/sync/restore-note.ts` builds the note of section
  5.4.4. The restore leaves `notePending` in the session's summary, and
  `runAgentTurn` (`src/commands/agent.ts`) adds the note to the history once, as
  two harness lines in the `user` role before the person's message: the Hub's
  record as quoted data, then a notice of the host's own sentences that refers
  back to it (`restoreOriginNoticeFacts`). The host's envelope goes around the
  notice only. The strings of the Hub's record (title, provider, model, machine
  label, paths, remote, branch, commit) are reduced to one line of printable
  text of a bounded length when the restore reads them
  (`src/session/sync/hub-text.ts`), and are escaped where they are printed.
- Provider cases and conversion. `src/harness/provider/restore-replay-cases.ts`
  holds the table of 5.5 per adapter. `src/session/restored-history.ts` converts
  the restored tool rounds into plain-text records on the request only, for a
  provider whose description states `requiresToolReplay`; the stored context and
  archive keep the structured lines.
- Chain of origin. A restored session that syncs is a new Hub session. The
  upload of its metadata carries `restoredFrom` with the Hub session identifier,
  the generation and the `seq` it was restored from, and nothing else of the
  origin record.
- Statement on stored history (AC-26, `keryx hub status` part). The JSON document
  that `keryx hub status` prints for a connected checkout has one more key,
  `syncedHistory`, holding the sentence. It is built in
  `src/hub/session-history-statement.ts` from the two clauses (private to its
  author by default; stored without application-level encryption) that the web
  statement of section 7.2 is pinned on. The other keys, and the output for a
  checkout that is not connected, are unchanged.
- Pickers. `src/session/sync/hub-picker.ts` holds what both shells share: it
  loads the group with a bounded wait of four seconds (a late answer is
  dropped), leaves out a Hub session written by this installation whose local
  session still exists, turns every failure into one reason line, and restores
  the chosen row through the restore core. A picker asks the Hub for one page
  (`HUB_PICKER_PAGE_ROWS`, 50 rows) and, when the Hub holds more, shows
  `HUB_PICKER_TRUNCATED_LINE`. The full-screen shell shows the group
  `From Hub` after the local sessions in the `/resume` and `/sessions` modal
  (`src/tui/hub-session-picker.ts`, `src/tui/hub-session-switch.ts`). The
  switcher opens at once with the local rows and a loading row under the
  heading, and takes the Hub's rows in when they arrive; the heading, the
  loading row, the reason line and the empty line are never the selected row
  and open nothing. The readline shell offers `/sessions` in
  agent mode as one numbered list of local sessions and the group, at most
  `READLINE_SESSIONS_HUB_LIMIT` (20) Hub rows with a line naming how many more
  there are and `keryx sessions list --hub`
  (`src/commands/shell-hub-sessions.ts`). A repository mismatch is asked before
  anything is created, in both. Every restore asks it on the session record
  alone, before the history is downloaded, so a no costs one small request.
- Agent server and desktop. Two requests of the shell profile only
  (`src/acp/hub-sessions.ts`): `_keryx/hub_sessions` `{ cwd }` answers
  `{ sessions }` or `{ unavailable: { reason, message } }`;
  `_keryx/hub_session_pull` `{ cwd, hubSessionId, confirmRepositoryMismatch? }`
  answers `{ sessionId }` (with `modelUnavailable: { provider, model, message }`
  when the session was recorded with a model the server cannot run and starts
  on the default one; the server answers that only when the recorded pair is
  neither its launch model nor in a model list holding more than the launch
  model, and keeps the recorded model when it has no list or the list fails or
  times out, `isRecordedModelAChoice` in `src/acp/models.ts`), `{ confirm: { recorded, current } }` with nothing
  created and only the session record read, or `{ refused: { reason, message } }`. The editor profile neither
  advertises nor serves them. Each request has one deadline for everything it
  asks the Hub (`HUB_SESSIONS_LIST_DEADLINE_MS`, 20 seconds;
  `HUB_SESSION_PULL_DEADLINE_MS`, 120 seconds), and the list reads at most
  `HUB_SESSIONS_LIST_MAX_PAGES` (2) pages. A request ends early, answered with
  the new reason `cancelled`, when the client cancels it with `$/cancel_request`
  (handled by the shell profile) or the connection ends; the deadline answers
  `hub-unreachable`. The desktop sidebar shows the group below the
  local groups when the server advertises both requests
  (`apps/desktop/src/session/hubSessions.ts`, `HubSessionsGroup.tsx`; desktop
  client specification 3.9.5e). The group's state belongs to the window, not to
  the sidebar group: a restore finishes and opens its session although the group
  is hidden meanwhile, and a row restored in the window opens the local session
  it became instead of restoring again.
- Origin note outside `runAgentTurn`. The agent server takes the note itself
  before the turn, for both profiles, with the session's root as the current
  project path; the chat mode of the readline shell, which builds its own
  request, takes it the same way. Each of the three places clears the pending
  flag, so the note is given once.

The provider case table of section 5.5, as fixed by the test.

| Adapter | Case |
|---|---|
| anthropic, openai, openai-codex, gemini, the compatible engine with replay `minimax` | tolerates missing replay data: the history is restored as is |
| ollama, the compatible engine without a replay setting | needs no replay data: the history is restored as is |
| the compatible engine with replay `deepseek` | requires replay data: restored tool rounds are sent as plain-text records, and the stored lines stay structured |

Decisions taken where the specification was silent.

1. A restore into a checkout that is not connected to a Hub is refused, like one
   connected to another project.
2. The recorded repository differs when the Hub record has a remote and the
   target checkout's normalized remote is another one or is absent. When the Hub
   record has no remote there is nothing to compare, no confirmation is asked,
   and the note says the recorded repository is unknown.
3. A session whose upload is still in progress is not restored.
4. The marker for spilled output (section 5.4.3) is a line flag
   (`outputWithheld`) and a count in the origin note, not text added to the
   line, so the text of a restored line is unchanged and the restored session
   serializes to the digests the Hub holds.
5. `share` and `forget` take a local session identifier first and a Hub session
   identifier second.
6. `forget` asks for confirmation on a terminal and needs `--yes` outside one.
7. `keryx hub status` carries the statement as a JSON key, not as a second line
   of output.
8. The readline shell gets the picker under the existing `/sessions` name; the
   startup picker of `keryx shell -r` is not changed.
9. The created and updated times of a restored session are the restore time; the
   Hub's times stay in the Hub record.
10. The provider case table lists what each adapter sends. It is fixed against a
    deterministic endpoint; no real provider endpoint is called.
11. A refusal of any of the four commands exits 1; under `--json` it is also one
    document on stdout.
12. `forget` reports `already deleted` when the local session's record already
    says the Hub copy was deleted.
13. `--into` must name an existing directory.
14. Outside a terminal a repository mismatch is confirmed with `--yes`; without
    it the restore ends as declined.
15. An identifier longer than the protocol bound is left out of `restoredFrom`
    instead of being cut, because a cut identifier would name another session.
16. The plain-text record bounds each result at 2000 characters, cuts a tool
    name at 80 and indents the lines of a result, so a result cannot pose as a
    record line.
17. Only a turn started by the person takes the origin note; a subagent or an
    unattended run does not.
18. The pending flag is cleared before the current git state is collected, so a
    crash loses the note and never repeats it.
19. Values that come from the Hub are quoted and bounded in the note (200
    characters, control characters removed) and escaped in terminal output. The
    same strings are cleaned and bounded once more where the restore reads the
    Hub's record.
20. The picker group waits at most four seconds for the Hub; after that it
    shows the reason `no-answer` and the local sessions stay usable. A picker
    reads one page, so a wait is not spent on pages nobody sees.
21. The readline shell offers `/sessions` in agent mode only, lists at most 20
    local and 20 Hub sessions, and takes a line that is not a number as a
    cancel.
22. The answer of `_keryx/hub_sessions` has no mark for a list cut at the page
    bound (two pages). A confirmed `_keryx/hub_session_pull` downloads the session a second
    time; nothing is kept between the two requests.
23. In the desktop group an archived local session counts as local, the sidebar
    search does not filter the group, and a refresh is not offered while a
    restore runs.

Not verified in P3.

- A live Hub and a second real machine: every proof runs against the in-process
  Hub with two data directories.
- A real provider endpoint. The case table rests on reading the adapters and on
  a deterministic endpoint. Two cases a real endpoint may add are unproven, both
  for adapters of the first row of the table: `anthropic` with reasoning
  enabled in the middle of a tool loop, and the newest model family served
  through `gemini`.
- Two assistant messages in a row after the conversion, against a real
  endpoint.
- The real terminal prompt of `pull` and `forget`.
- The Hub-side `session-deleted` answer to `forget`.
- The real 50-page bound of the listing.
- The native desktop window was not clicked through.
- Call sites no behaviour test reaches: in the full-screen shell everything
  around the modal (loading the group, restoring the chosen row, the
  confirmation through the composer choice, opening the restored session); in
  the readline agent loop the Hub-row path and its question (they are proven at
  the module the loop calls, against the in-process Hub); in the desktop
  application the hook that hands the group its access object and the prop that
  mounts it.

Known limits.

- A line the session store cannot round-trip (a line without a kind, a
  compaction line, `source` or `terminalContinuation` on a non-user line) hashes
  differently after a restore, so the first sync of such a restored session
  replaces the Hub copy instead of appending.
- Pruning a restored session drops the `restored` and `outputWithheld` flags of
  the lines it collapses.
- The request size is measured from the unconverted history while the converted
  one is sent.
- Fixed after review (D-19): the rewind point of the first turn is recorded
  behind the origin note, so `/rewind` to that turn keeps the note in the
  shells and in the agent server (`src/commands/rewindable-turn.ts`,
  `src/tui/tui-shell.ts`, `src/acp/restore-origin-note-rewind.server.test.ts`).
- A restore into a checkout that is not connected to the Hub is refused.
- A Hub session that was already restored into this checkout is not recognised
  as such in the shells: its row stays in the group and choosing it again makes
  another local copy. The desktop window opens the copy it restored itself, for
  as long as the window lives and the Hub copy is unchanged; once the listed
  synced time or line count differs, choosing the row restores again and the
  older local copy stays in the session list.
- The desktop window sends a pull without a request deadline and waits 180
  seconds itself. A pull that has not answered by then stays marked as still
  restoring until its answer, a refresh or a new connection; other rows can be
  restored meanwhile.
- A cancel that lands after the last answer of the Hub, but before the session
  is written locally, does not stop the write.
- A restore that finished before the switcher was aborted stays as a local
  session that was not opened.
- A repository question that arrives while the desktop group is hidden waits
  until the group is drawn again.
- The exclusion of `forget` and an upload was tested by forced interleaving in
  one process; two processes were not tried.
- The origin note of an earlier restore is recognised on replay only when the
  whole line is what this version writes. A note written with other wording is
  shown as a message of the person; so is a record line whose value sat at the
  length bound and grew when the upload masked part of it.
- The check bounds each note line, not how many such lines a restored history
  holds: many builder-shaped record lines are all kept out of the replay and all
  sent to the model, quoted as data.
- A line with the system role that came with a restore is kept as stored, so
  the digests still equal the Hub's, and is never sent to a provider as a system
  message. Where history is handed to a provider (the agent loop and chat mode)
  it goes as a line of the user role: one fixed header saying that another
  machine recorded it with the system role, then the text as a JSON string, cut
  at 2000 characters. The agent server shows that line on replay; the shells do
  not show it. Run with scripted providers only; the wrap-up request after a
  stall and the last request of a subagent share the same builder and were not
  driven with such a line.
- The JSON string of such a line escapes a line feed and the other C0 controls;
  U+2028, U+2029, U+0085, direction overrides and zero-width characters stay as
  they are inside the quotes. The desktop application joins the replayed line to
  the neighbouring message of the person with no separator.
- Lines of the other roles that came with a restore are sent as they are. The
  provenance a stored line carries is not sent to a provider.
- A title the store derives from the first line is cleaned of control and
  format characters. A Hub title the store would replace (`New session`,
  `Untitled session`, a delegate prefix) is not kept: the restored session is
  titled from its cleaned first line, or `Restored session`. The full-screen
  shell and the bus do not escape a title themselves and rely on this cleaning.
- The control nonce of a shell can still leave the machine inside uploaded
  lines. It is scrubbed when such a history comes back into the full-screen
  shell.
- The full-screen shell was not booted in a test: the order of the switcher and
  the restore is tested at the module that holds it.
- The chat mode of the readline shell sends restored tool rounds structured. It
  sends no tool definitions, so the rule of the one provider mode that requires
  replay data, as read from its adapter, does not apply; this was not tried
  against a real endpoint.

## 8. Shared metaproject kinds

Delivery state: phase P7 implements this section. It is merged into the package
branch (pull request 1384, merge commit f9ddc2c38) and not released. The source
paths below are where it lives.

### 8.1 Kinds and checkout roots

The document kind set is closed: `wiki | spec | memory | rule | skill |
decision` (`src/hub/document-kinds.ts`). The Hub import route, the client's
cache validation and the Hub MCP tool descriptions all read that one list.

Import reads these checkout-relative roots:

| Kind | Checkout root | File types | Source of the root |
|---|---|---|---|
| `spec` | `openspec/specs`, `openspec/changes` | `.md` | unchanged from the starting state (section 2) |
| `decision` | `.metaproject/wiki/decisions` | `.md` | `.metaproject/modules/gdwiki.md` (page type `decision`) |
| `wiki` | the rest of `.metaproject/wiki` | `.md` | `.metaproject/modules/gdwiki.md` |
| `memory` | `.metaproject/memory` | `.md` | `.metaproject/modules/memory.md` (canonical Markdown entries) |
| `rule` | `.metaproject/rules` | `.md`, `.mdc` | `.metaproject/metaproject.json` `paths.rules` |
| `rule` | `.metaproject/skills/project-rules` | `.md`, `.mdc` | `.metaproject/modules/gdskills.md` |
| `skill` | the rest of `.metaproject/skills` | `.md` | `.metaproject/metaproject.json` `paths.skills`, `.metaproject/modules/gdskills.md` |
| `skill` | `.metaproject/project-skills` | `.md` | `.metaproject/metaproject.json` `modules.gdskills.projectSkills` |

- Where roots nest, the longest root a file lies below decides its kind.
- Only Markdown is uploaded. A file below a root whose extension the kind does
  not accept is skipped without an error.
- The roots are fixed in code. They are not read from a checkout's
  `metaproject.json` at import time, so a project that moved one of these
  directories is not followed.

### 8.2 What is not uploaded

No import root covers the following, so none of it reaches the Hub:

- everything under `.metaproject/data`: code graph artifacts, context logs,
  the generated memory catalog and embeddings, the decision journal
  (`data/decisions/journal.jsonl`), review and security data;
- `.metaproject/runtime`, `.metaproject/core` (installed engine assets),
  `.metaproject/flows` (flow runtime state and packages),
  `.metaproject/reviews`, `.metaproject/jobs`,
  `.metaproject/context-operations`, `.metaproject/health`,
  `.metaproject/hooks`;
- the module configuration JSON files, `.metaproject/metaproject.json`, the
  module manifests under `.metaproject/modules`, the Markdown files directly
  in `.metaproject` (including `index.md`), and `.metaproject/hub.json`;
- non-Markdown files inside the roots: skill contract schemas, scripts and
  other assets.

A skill therefore arrives as its Markdown instructions only. A skill that
needs its scripts or schemas to work is not usable from the Hub copy alone.

### 8.3 Guarantees kept from the starting state

A symlink is never followed. A symlink whose path no kind would import (for
example a non-Markdown helper inside a skill folder) is skipped without an
error. A symlink at a path that would be imported, and any symlinked
directory, stops the import with an error naming the path. No path may escape
the checkout. Also kept: at most 1 MiB per document and
10,000 documents per import, batches of at most 500 documents and about 8 MiB
of encoded JSON, and a changed existing document becomes a proposal rather
than an overwrite (`src/hub/connector.ts` `importDocuments`).

### 8.4 Compatibility

- A document's kind is fixed at its first import. A later import of the same
  path under another kind is refused with `kind-conflict`
  (`src/hub/domain.ts`).
- One exception: a `decision` import for a document the Hub stores as `wiki`
  is accepted, leaving the stored document, kind and version unchanged, only
  for paths under `.metaproject/wiki/decisions/`. It is not reclassified. Every
  other kind change is `kind-conflict`. Only decision pages first imported
  after this change are stored as `decision`.
- A Hub that holds only `wiki` and `spec` documents needs no migration and
  behaves as before.
- Update order: the Hub first, then the clients. A client that sends the new
  kinds to a Hub on the previous build is refused with `invalid-kind`; nothing
  from that request is stored, and the client reports that the Hub must be
  updated first. There is no fallback to `wiki` and `spec` only.
- A client older than this change accepts only `wiki` and `spec` in the
  context it downloads and rejects a context that holds any other kind as
  `invalid-context`. Such a client re-importing a page already stored as
  `decision` gets `kind-conflict`. Import the new kinds into a project only
  after every client that syncs it is updated.

### 8.5 Secret scan

- The scan runs on the client, before any document is uploaded, for every
  kind including `wiki` and `spec`. All documents are scanned before the first
  import request is sent.
- A document with a finding of category secret is not uploaded. A document
  whose scan throws is not uploaded either.
- The command prints a JSON result with `imported` (documents uploaded),
  `proposals` and `withheld`. Each `withheld` entry carries the path, the
  kind, a reason (`secret-finding` or `scan-failed`) and the ids of the
  policies that matched. The matched value is never printed or sent. Each
  withheld document is also listed on standard error.
- The rest of the import proceeds and the exit code stays 0. A script that
  must stop on a withheld document has to read `withheld`.
- The secrets policy is forced on for this scan whatever the project's
  security configuration says, and a finding of category secret withholds the
  document whatever action the policy is set to. The entropy detector follows
  the project's configuration (`backends.entropy`): a project that turned it
  off keeps it off (`src/commands/hub-import-scan.ts`).
- The scan covers `keryx hub import`. Documents sent through the Hub web
  import form or directly to the Hub API are not scanned, because the scan
  runs on the client.
- The scan uses the detectors of the security module. Example credentials in
  a rule or a wiki page can be flagged; such a document is withheld until the
  text is changed. A secret in a form no detector recognises is not caught.
- The scan needs the full Keryx installation. The standalone Team Hub client
  package ships `src/hub` and the few modules it imports (listed in
  `scripts/package-team-hub.ts`), without the security module: there `import`
  is refused before any document is read, and it is absent from that client's
  help (`src/hub/client-command.ts`, `src/hub/client-main.ts`).

### 8.6 Sync and readers

- Context sync and watch deliver the new kinds into the same local cache
  through the unchanged incremental, revision-monotonic merge
  (`src/hub/context-sync.ts`).
- The Hub MCP document and context tools name the kinds in their descriptions
  (`src/hub/mcp-tools.ts`).
- The managed `keryx:hub` block that sync maintains in a checkout's
  `.metaproject/index.md` names the kinds the cache holds
  (`src/hub/connector.ts`). A block written before this change is replaced in
  place on the next sync.
- A hosted session's context read returns the full manifest while it fits the
  32 KiB reply limit. Above it the entries are returned compact (id, path,
  kind, version). If they still do not fit, the reply carries the entries that
  fit plus `manifestTruncated: true` and `manifestTotal`. A filter or paging
  parameter on that read is not part of this phase.
- The Hub web Documents view filters by kind with an "All" button plus one
  button per kind present among the loaded documents, in the fixed order spec,
  wiki, memory, rule, skill, decision. Each document shows its kind's label, in
  English and Russian. The web import form still offers `spec` and `wiki`
  only; the other kinds arrive through `keryx hub import`.

### 8.7 Limitation: synced rules and skills are not installed

Synced documents land in the local Hub cache only. Nothing writes them into a
checkout's `.metaproject`. A rule or skill received from the Hub is readable
from the cache and through the Hub MCP tools; it does not become an active
rule or an installed skill in the receiving checkout. Installing them is not
part of this package.

Decision: an imported `rule` or `skill` document at a new path is stored as
`unreviewed` and served in context like any other imported page. Nothing
installs or executes a cached rule or skill. Any future step that installs
them from the cache must require `approval` to be `accepted`.

## 9. Phone client

### 9.1 Installable web application

- The Hub serves a web manifest and a service worker for the existing web
  application. The service worker caches the application shell only. It does
  not cache API responses.
- Required at 375 px width: project and session list with state (running,
  waiting, idle, ended), transcript, composer, stop, approval card with the
  action summary and allow-once / deny, question answer.
- A session that was shared live and has session sync on stays readable from
  the session library after the live share ends.

### 9.2 Push notifications

- Web Push with application server keys generated and kept by the Hub. No
  third-party relay.
- A device subscribes after an explicit action by a signed-in operator.
  Subscriptions are stored per principal and device and can be listed and
  revoked.
- Triggers: a session the principal may control starts waiting for an approval
  or a question; a turn finishes; a live share is lost while a turn is running.
- The payload carries a notification type and opaque identifiers. Titles and
  content are fetched by the application after authentication.
- A notification is suppressed when the operator was active in that session,
  locally or in an open Hub page, within a short configured window.
- Answering an approval always happens inside the authenticated application,
  never from a notification action.

Delivery state: phase P5 implements this section. It is merged into the package
branch (pull request 1406, merge commit 05f6b6386) and not released. The wire contract is in
[protocol.md](protocol.md), section "Push notifications". The requirements above
and AC-21 to AC-23 are unchanged. The decisions below fill what the section left
open; they describe what P5 does.

- Recipients. A live shell has no owner in the Hub, so "a session the principal
  may control" is read as: every person who holds a subscription, whose role,
  read from the roles file each time a trigger fires, is operator, and who can
  open the project. A reviewer, a person removed from the roles file, a shared
  token and an agent receive nothing. The rows of a person who can no longer sign
  in are skipped at that moment and are not removed. Narrowing a push to the owner of the
  session needs the link between a live shell and its Hub session that P6b
  builds.
- Endpoint policy. The endpoint comes from the browser, so it is an address the
  Hub is asked to call. Only `https`, the default port, no user information, and
  an allowed host are accepted, at subscribe time and again at send time. A known
  push service host is allowed with every host under it. An entry the
  administrator added is allowed as that host only when it is a plain name, and
  as every host under the suffix, not the suffix itself, when it is written
  `*.suffix`. An endpoint is at most 2048 characters (`PUSH_ENDPOINT_MAX_LENGTH`);
  a longer one is refused like any other address outside the policy. The Hub
  stores the endpoint in its parsed form without a fragment, and `endpointDigest`
  is the SHA-256 of that form, so one address is one subscription. Redirects are
  not followed.
- Local activity. The live-share protocol carries no input time, so the Hub
  infers it. A turn is the terminal's turn id. A turn that starts with no
  Hub-delivered message waiting to start it, and an approval that disappears with
  no Hub-delivered answer, were done at the terminal. A queued turn that starts
  with no such message counts as started at the terminal; the turn it replaced
  ended first, so that turn's `turn-finished` is sent before the mark, unless its
  approval was answered at the terminal in the same update. A shell that is busy
  with no turn id (an open overlay, a queue that is not empty, a held lease) has
  no turn and is not activity at the terminal. Either kind of activity marks the
  shell as locally active at that moment and holds back pushes for that shell,
  for every recipient, until the window ends; the Hub cannot tell who sat at the
  terminal. The mark of a message sent through the Hub ends when the turn it
  starts is seen to start, when the shell is seen idle, and 15 seconds (one
  heartbeat interval) after the terminal took the message; a terminal may name
  the turn one update after it takes the message. Inside that time a turn typed
  at the terminal after an unseen Hub turn, in a shell that stayed busy, is taken
  for the Hub's. A stop sent through the
  Hub that ends a pending approval counts as a Hub-delivered answer, not as
  activity at the terminal. A session started from the Hub has no terminal.
- Hold-back and what follows it. An approval or a question that is still waiting
  when the hold-back at the terminal ends is announced then, once, on the shell's
  next update. A wait that directly follows a held one is a new wait with a
  hold-back of its own, and the held one is not announced. A `turn-finished` or
  `share-lost` held back at the terminal is dropped. A push held back because a person's own page shows the session is not
  announced to that person later.
- Presence in a Hub page. The page reports presence only while a session view is
  mounted and the document is visible: at once, then every 20 seconds, and again
  when the document becomes visible. The Hub keeps it in memory, at most 20 marks
  for each person (beyond that the person's oldest mark is dropped) and at most
  10,000 marks in all (beyond that the oldest mark of anyone is dropped). A presence
  project id and session id are strings of 1 to 200 characters, the Hub does not
  check that the session exists, and a reviewer may report presence.
- Window. The hold-back window is 60 seconds by default
  (`KERYX_HUB_PUSH_PRESENCE_SECONDS`). The accepted values are 0 and the integers
  from 30 to 3600: the page reports every 20 seconds, so a shorter window would
  lapse between two reports. 0 turns the hold-back off and every trigger
  notifies.
- One push per trigger means one per subscribed device of each recipient. An
  unchanged repeat of a machine update sends nothing. An approval is identified by
  its id; a shell whose first update already carries an approval counts as having
  started waiting. When one update starts both an approval and a question, the
  approval push is sent. An approval the Hub can answer sends `approval-waiting`
  and one the terminal did not share (`canAnswer` false) sends `question-waiting`,
  each once for each approval id. A plain question is one wait, from the moment
  the shell starts waiting for it until it stops. Each wait is announced once,
  also when it follows another wait with no other update between them (a question
  after an approval, an approval after a question, one approval after another).
- Question. A live shell reports one state for "waiting for the person at the
  machine": a question, or an approval the terminal did not share with the Hub.
  Both send `question-waiting`, and its text says the answer is needed at the
  machine, because the Hub cannot give it.
- Share lost. A live shell with a running turn (a turn id) that the Hub removes
  because its heartbeat expired. A shell that is busy with no turn id, and one
  the terminal removes itself, are not a loss. A shell's own returning poll does
  not retire it, however long it was silent. Shells held in memory when the Hub
  restarts are gone without a push.
- Sessions started from the Hub. An approval request that arrives with status
  waiting sends `approval-waiting`. A run that reaches `succeeded`, `failed` or
  `cancelled` through a machine event sends `turn-finished`. Replayed events and
  endings decided by the Hub send nothing.
- No retry. A failed delivery is counted and not repeated, and nothing is kept on
  disk; a push is a hint and the application shows the state. At most 256
  messages wait in memory, and beyond that the oldest is dropped. At most 10
  requests to push services are in flight at once. A subscription the push
  service reports gone (404 or 410) is removed. A Hub stop drops the messages that
  wait and aborts those in flight, and does not wait for a push service.
- Key storage. The Hub's key pair is a row in the Hub database, like the
  existing generated secret, so a Hub backup holds it. It is generated the first
  time it is needed. Restoring an older backup, or losing the database, makes
  every subscription useless and people enable notifications again.
- Notification text. Fixed for each type, in English or Russian by the locale the
  device recorded when it subscribed. That locale is the language of the web
  application when the person pressed Enable. It has no title taken from a
  session, no machine name and no project name. The service worker tags a
  notification `<type>:<kind>:<id>` and sets `renotify`, so a repeat of the same
  event for the same session alerts again instead of replacing the earlier
  notification silently.
- Sign-out. An explicit sign-out removes the subscription of the device first,
  as far as the request succeeds, and waits for that at most 2 seconds. An
  expired sign-in does not: the phone would stop notifying every 12 hours.
- Subscription rotation. There is no `pushsubscriptionchange` handler, and
  nothing is registered when the page opens. A browser subscription the Hub does
  not list for this person is not shown as off: the page says the browser already
  holds a subscription that is not registered for this account, and that
  notifications for another account, or for a registration removed elsewhere, may
  still arrive. It offers "Remove from this browser", which unsubscribes the
  browser and calls no Hub route. Enable in that state does not register the held
  subscription: the page unsubscribes it, subscribes anew and registers the new
  one, so an endpoint never moves between people from this page. A failed Enable
  releases only the subscription that press created. A device subscribes only
  after a press of Enable.
- Notifications page. A browser without the application's service worker gets a
  sentence saying so and no Enable, before any permission prompt. The worker is
  registered only after the page has loaded, so the page waits up to 3 seconds
  for it before it shows the sentence, and replaces the sentence with the form
  when a worker becomes active later. A per-person
  sign-in whose role the Hub does not notify (a reviewer) sees one sentence
  saying so and no Enable, and can still list and remove devices registered
  earlier; when the browser holds a subscription the Hub does not list for that
  person, the reviewer is told so and gets "Remove from this browser" as well.
  Disable on the device asks the Hub first and the browser second; a browser that
  keeps its subscription leaves the device off, and the page then shows it as a
  subscription the browser holds. When the device list cannot be loaded and the
  browser holds a subscription, the page says the state is not known and offers
  "Check this device again"; the outcome is announced. Revoke and Disable
  ask for no confirmation, and on this page a 404 on revoke is treated as done.

Not proven in P5: delivery to a real phone and through any real push service,
since the Hub tests call a local push endpoint and the browser run only
subscribed at a real one; a real click on a system notification; any browser
other than Chrome; and the
limits recorded for P4a, a proxy that rewrites assets blocks service worker
installation and the live deployment's edge has no WebSocket upgrade.

### 9.3 Desktop sessions and Telegram

- The shell-profile agent server gains the same opt-in live share to the Hub
  that the terminal has, so a desktop session appears in the Hub live list.
- Telegram messages produced by the local `keryx serve` for a session that has
  a Hub session identifier include a link to that session in the Hub web
  application. Telegram behaviour is otherwise unchanged.

Delivery state: phase P6b implements the second item. It is merged into the
package branch (pull request 1403, merge commit 8b59cdda0) and not released. It delivers AC-25 and proves
AC-32. What was built:

- Live share and stored session (AC-32). A live share reports the Hub session
  identifier of the stored copy of its session as `syncedSessionId`
  (`src/remote-control/live-shell.ts`, `src/lib/hub-machine/live-shell-share.ts`).
  It does so only to a Hub that announced the capability in a response header,
  and only for a copy on the same Hub address and the same project as the
  share's own registration (the two addresses are compared in normalised form,
  so letter case of the host, an explicit default port and a trailing slash do
  not matter); an identifier a Hub rejected with 400 is not sent again during
  that share, while a different identifier later is tried (after 64 refused
  identifiers in one share none is reported any more). The copy is read from the session directory by one
  helper (`src/session/sync/stored-copy.ts`), which returns nothing for a
  session without sync state or whose copy the Hub deleted.
- The Hub keeps the identifier on the live shell record and returns it on a
  read only to a reader who may read that stored session: the session exists in
  the shell's project, is not deleted, and the reader is its owner or the
  session is visible to the project (`summaryFor` in
  `src/hub/remote-v2/live-shells.ts`, which decides through the same
  `decideSessionAccess` read rule as the library routes). For any other reader the key is absent,
  so the live list does not reveal that a private stored session exists. The
  Hub does not persist live shares.
- The live shell view of the Hub web application shows "Open in session
  library" when the key is present; it opens the stored session in the session
  library, releasing control of the live shell first if this browser holds it.
- The Telegram link (AC-25) is the address
  `<hub base>/?project=<hubProjectId>&view=library&synced=<hubSessionId>`
  (`src/session/sync/hub-link.ts`). It carries no token or secret: reading the
  session still needs sign-in on the Hub and the Hub's visibility rules. A Hub
  served under a path prefix keeps its path. No link is built when the Hub
  address is not http(s), has user info, or already has a query or a fragment.
- The shell reports the link to `keryx serve` as `hubLink` with `register` and
  with every `heartbeat` (`src/remote/client.ts`). A string states the link,
  `null` states that there is none, and an absent key states nothing and leaves
  a stored link in place (an older shell). The serve does not trust the shell:
  it keeps only an address of exactly the library shape (http(s), no user info
  and no fragment, the query exactly `project`, `view=library` and `synced`,
  each once, at most 2048 characters, and a link the project's redactor leaves
  unchanged, a numeric host aside) and treats anything else as none
  (`parseHubLink` in `src/remote/protocol.ts`, applied again when the registry
  is loaded from disk). The link is kept on the session record, so a restarted
  serve does not announce it a second time.
- Messages that carry it (`src/remote/hub.ts`). When the link first appears or
  changes, the serve sends one note, "Session history on the Hub:" followed by
  the link, unless a status note written at the same moment (opening, attached,
  available again) already carries it; then that note is the only message. The status notes the serve writes to that session's topic end
  with the line `[Open on the Hub](<address>)`: remote control on, attached,
  available again, unavailable and archived. The other status note, the
  overflow of undelivered lines, does not carry it. Replies, approval cards,
  prompts and reminders never carry it. The link is a text link in the message,
  not a URL button, because every keyboard in this channel holds callback
  buttons only.
- When no link is sent: the session has no stored copy; sync never uploaded it
  (sync off, or nothing uploaded yet); the Hub deleted the copy; or the Hub
  address cannot be linked safely. A live share without a stored copy gets
  neither a link nor an identifier. When a copy later disappears, the shell
  reports `null`, the link is dropped from the record, and nothing is sent for
  it.
- Proof. AC-25 is proven by `src/remote/hub-link.http.test.ts`, which runs the
  serve against the in-process fake Bot API. AC-32 is proven by two tests.
  `src/hub/session-sync/live-share-library.http.test.ts` runs the Hub over HTTP
  with hand-built requests and covers the access cases.
  `src/session/sync/live-share.network.test.ts` joins the real clients: the
  sync upload client uploads a session, the live-share client shares it with
  the stored copy read from the session directory, the share ends, and the
  transcript is read through the library routes by an allowed reader while
  another member gets 404. Both run one Hub inside the test process. In the
  first every request is an in-process call. In the second the upload and the
  live-share polls cross loopback HTTP, and the reads of the web reader are
  in-process calls. Neither starts an interactive shell process, and the
  second calls the upload once by hand before the share: the chain from sync
  being on to an upload after a turn is not part of it, and the machine side
  of the Hub connection is driven by the test. The two wiring lines of the
  desktop server are run by `src/acp/hub-share-stored-copy.network.test.ts`
  and `src/acp/telegram-hub-link.network.test.ts`; the matching two lines of
  the terminal shell (`src/tui/tui-shell.ts`) are run by no behaviour test.

Decisions taken where the specification was silent (P6b).

- D-a: which messages carry the link: the opening and the other status notes of
  the topic and one note when the link appears or changes, not replies,
  approval cards, prompts or reminders. The reply text is the agent's answer and
  a link under every answer is noise on a phone. One function in
  `src/remote/hub.ts` decides which notes carry the line.
- D-b: a live share without a stored copy gets no link.
- D-c: a copy the Hub deleted gives no link and no identifier on the share.
- D-d: the identifier on a live shell is filtered per reader, as above.
- D-e: the link is a text link in the message, not a URL button.

Not verified in P6b: no run against real Telegram was made (the fake Bot API
only), no real device was used, the native desktop application was not driven,
the "Open in session library" control was not run in a browser, and the
end-to-end case with an interactive shell process against a deployed Hub was
not run (the joined test drives the same clients in the test process). The host
of a reported link is not restricted: the serve does not know the Hub address.
The topic therefore shows the host after the label (`[Open on the Hub](<address>)
(→ <host>)`, `hubLinkLine` in `src/remote/hub.ts`), so a reader sees where the
link leads. A holder of the shell token can already post any link in a reply. Known
limits of the Telegram link: a Hub addressed by an IPv6 literal gets none, and
so does a Hub whose host name embeds an address or a long run of digits (for
example a wildcard-DNS name built from an address), because the redactor would
change such a name.

## 10. Integration points

| Area | Change |
|---|---|
| Session store, shell, agent server | A turn-completed and session-finalized notification the sync client subscribes to. No change to file formats or writer. |
| Hub connector and binding | Session sync setting; session upload, list, download, visibility and delete requests. |
| Hub server | New tables, routes, ownership checks, retention job, push sender, manifest and service worker assets. |
| Hub web | Personal tokens, session library, visibility control, install prompt, push subscription, mobile layouts. |
| Shell and desktop | Session picker group, commands, sync status indicator. |
| Shell-profile agent server | Live share to the Hub. |
| Telegram transport | Link to the Hub session. |
| Security module | Redaction on upload. Secret scan on metaproject import: the full CLI builds the scanner from the security module (`src/commands/hub-import-scan.ts`) and passes it to the connector, so `src/hub` does not import the security module and the standalone Team Hub client has no scan and no `import` (section 8.5). |

## 11. Acceptance criteria

Session sync

- AC-1: With sync `off`, no session data is sent to the Hub. [verify: judged]
- AC-2: With sync `auto`, after a completed turn the Hub holds every archive
  line and the current context of that session. [verify: judged]
- AC-3: With the Hub unreachable, turns complete normally; after it returns,
  the missed history is delivered without duplicates. [verify: judged]
- AC-4: A repeated upload request does not create duplicate lines; a request
  with stale counters is rejected and the client converges. [verify: judged]
- AC-5: After a local rewind or rewrite, the Hub copy equals the local history
  under a new generation. [verify: judged]
- AC-6: An append from a different installation, or from a principal that is
  not the owner, is rejected. [verify: judged]
- AC-7: Stored Hub rows of a fixture session contain no fixture credential, no
  reasoning text, no reasoning replay data, no slate, no spilled-output path, no lease, no rewind
  data, no project key and no remote-control record. [verify: judged]
- AC-8: Restore on a second installation with a different checkout path
  creates a new local session whose context equals the synced context, with no
  slate and no rewind data, and leaves the Hub copy and the original local
  session unchanged. [verify: judged]
- AC-9: For every native provider adapter, a deterministic provider test shows
  which case of section 5.5 applies, and a further turn on a restored session
  succeeds — with tool rounds converted to text where the provider requires
  replay data, and the origin note saying so. [verify: judged]
- AC-10: The first turn after restore carries the origin note with both paths
  and the git comparison. [verify: judged]
- AC-11: Restore into a checkout bound to another Hub project is refused;
  restore with a different recorded repository requires confirmation.
  [verify: judged]
- AC-12: A private session is absent from another principal's list and its
  download is refused; after sharing it is listed and restorable; after
  un-sharing it is not. [verify: judged]
- AC-13: A shared or agent principal, as defined in section 6, cannot create
  a synced session. [verify: judged]
- AC-33: A person signed in under their own account can create, list and
  revoke personal tokens; the Hub stores only a digest; a revoked token is
  refused; a session signed in with a shared bootstrap token cannot create
  one. [verify: judged]
- AC-14: Delete and retention remove history rows and leave a tombstone; a
  later append is rejected and the client disables sync for that session.
  [verify: judged]
- AC-15: A session over a configured size limit stops syncing with a visible
  reason and is not truncated. [verify: judged]
- AC-27: In `manual` mode nothing is sent until the command runs; with sync
  disabled by the administrator for the Hub or the project, upload is refused
  with a visible reason. [verify: judged]
- AC-28: Unattended, scheduled and external-agent run sessions are never
  uploaded. [verify: judged]
- AC-29: No upload happens for a mid-turn checkpoint; an upload after turn
  completion contains the finished last line. [verify: judged]
- AC-30: A restored session in a checkout with sync on becomes a new synced
  session that references the one it was restored from. [verify: judged]

Shared metaproject

- AC-16: Import uploads documents of the new kinds; a changed existing
  document becomes a proposal. [verify: judged]
- AC-17: A document with a secret finding is not uploaded and is reported.
  [verify: judged]
- AC-18: Context sync delivers the new kinds to a second checkout
  incrementally. [verify: judged]

Phone client

- AC-19: The Hub web application passes a browser installability check and
  the service worker caches no API response. [verify: judged]
- AC-20: At 375 px width a browser test completes list, transcript, send,
  stop and approval answer. [verify: judged]
- AC-21: A push subscription can be created, listed and revoked; a revoked
  subscription receives nothing. [verify: judged]
- AC-22: Each trigger in section 9.2 produces one push whose payload contains
  no session title or content. [verify: judged]
- AC-23: No push is sent while the operator is active in the session.
  [verify: judged]
- AC-24: A desktop session shared with the Hub appears in the live list and
  accepts a message and an approval answer from the Hub web application.
  [verify: judged]
- AC-25: A Telegram message for a session with a Hub session identifier
  contains a working link to it. [verify: judged]
- AC-26: The product states who can read synced history, including the Hub
  operator. [verify: judged]
- AC-31: The Hub web session library lists the caller's visible synced
  sessions, shows a read-only transcript, and lets only the owner change
  visibility or delete. [verify: judged]
- AC-32: After a live-shared session with sync on ends, its transcript is
  still readable in the session library. [verify: judged]
