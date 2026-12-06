# Hub session sync, shared metaproject and phone client — specification
Version: 0.2.0

Status: spec ready; implementation started 2026-12-07. Every surface below is
planned until the phase that delivers it is merged. Statements about
current behaviour cite the source path they were read from.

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
| Import uploads `openspec/specs`, `openspec/changes` and `.metaproject/wiki` Markdown as kind `wiki` or `spec`; a changed existing document becomes a proposal. | `src/hub/connector.ts` `importDocuments`, `src/hub/contracts.ts` |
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
message counts, compaction count and parent session identifier. The project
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

### 5.5 Reasoning without replay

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

## 8. Shared metaproject kinds

- The document kind set grows from `wiki | spec` to include `memory`, `rule`,
  `skill` and `decision`. The checkout roots for each kind are fixed in the
  implementation phase from the module manifests under `.metaproject/modules`,
  not guessed here.
- Import keeps its current guarantees: no symlinks, no path escaping the
  checkout, size and count limits, batches, and a changed existing document
  becomes a proposal rather than an overwrite.
- Import adds a secret scan through the existing security module. A document
  with a finding is not uploaded and is reported by path.
- Context sync delivers the new kinds into the same local cache and through
  the same incremental, revision-monotonic merge.
- Machine-local or generated metaproject data — code graph artifacts, context
  logs, session-scoped workspaces, flow runtime state — is out of scope.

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

### 9.3 Desktop sessions and Telegram

- The shell-profile agent server gains the same opt-in live share to the Hub
  that the terminal has, so a desktop session appears in the Hub live list.
- Telegram messages produced by the local `keryx serve` for a session that has
  a Hub session identifier include a link to that session in the Hub web
  application. Telegram behaviour is otherwise unchanged.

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
| Security module | Redaction on upload; secret scan on metaproject import. |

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
