# Session sync reference

The states, refusals, limits and edge cases of [session sync](session-sync.md). Read it when `keryx sessions list` shows a problem, or when you want to know exactly what a restored session contains.

## The states you will see

`keryx sessions list` has a `SYNC` column when at least one listed session has
a sync state, and in `--json` every row has a `sync` field. A session that is `failing`, `blocked` or `stopped` also has a
`! sync <state>: <reason>: <last error>` line under its row. The shell where a
session is open also prints one line, starting `Session sync:`, when that
session turns `failing`, `blocked` or `stopped`, with the reason and the last
error; for `failing` and `blocked` it also says what to do. It prints one line when it is sent again after such a problem; it says
nothing for `pending` and `retrying`. A problem that was recorded while the
session was not open in that shell is printed when the session is opened. The
desktop app shows the state of a session as a label that starts with `Hub sync`
(`Hub sync pending`, `Hub synced`, `Hub sync blocked` and so on); a problem label
carries the reason and what to do as its tooltip.

| State | Meaning | What to do |
|---|---|---|
| blank | The session has never been synced: sync was off, or no turn has completed since you turned it on. | Nothing. |
| `pending` | History is waiting to be sent. | With `auto` it is sent shortly after the turn; with `manual`, run `keryx sessions sync`. |
| `synced` | The Hub holds everything the last completed turn produced. | Nothing. |
| `retrying` | A send failed in a way that may pass (the Hub was unreachable or busy, a server error). | Nothing: it is tried again, after 5 seconds at first, then after longer delays up to 15 minutes. |
| `failing` | Five send attempts failed, or the failure is one that retrying cannot fix. | Read the last error on the line under the row, fix the cause, then run `keryx sessions sync`. In `auto` mode it is still tried about every 15 minutes. |
| `blocked` | Nothing can be sent until you or the Hub administrator change something. The session itself is intact and the history stays queued. | See the reasons below. |
| `stopped` | Sync of this session has ended. | See the reasons below. |

A blocked session is tried again by `keryx sessions sync` and, in `auto` mode,
by the background client at the longest retry delay.

### Reasons a session is blocked

| Reason | What it means and what to do |
|---|---|
| `token-missing` | The environment variable is not set. Set it to your personal token. |
| `token-rejected` | The Hub does not know the token or it was revoked. Create a new personal token and set the variable. |
| `personal-identity-required` | The token is a shared or agent credential. Create a personal token while signed in under your own account. |
| `project-scope-denied` | The token does not cover this Hub project. Use a personal token that does. |
| `access-denied` | Your account has no role on this Hub. Ask the Hub operator. |
| `sync-disabled-hub`, `sync-disabled-project`, `sync-disabled` | The Hub administrator has disabled session sync for the whole Hub, for this project, or for one of the two (the Hub did not say which). Nothing was sent. Ask the administrator. |
| `not-origin-installation` | The Hub copy was created from another Keryx installation, and only that installation writes it. |
| `not-owner` | The Hub copy belongs to another person. |
| `binding-changed` | The session was synced to another Hub or Hub project than the one this checkout is bound to now. It is never sent to a Hub it was not created on. |

### Reasons a session is stopped

| Reason | What it means and what to do |
|---|---|
| `session-deleted` | The Hub copy was deleted, by its owner or by the Hub's retention. The session is never synced again and the Hub copy is never created again. |
| `sync-limit-exceeded` | The session is over a Hub size limit (see below). Nothing was shortened and nothing of the refused upload was sent. Ask the Hub administrator about the limits, then run `keryx sessions sync <id>`: that is the only thing that tries a stopped-by-limit session again. |

## Send now: `keryx sessions sync`

```sh
keryx sessions sync
keryx sessions sync <id>
```

Without an id it sends every session of this project that has unsent history,
without waiting for a retry delay. With an id it sends that session whether or
not anything is queued for it, and it tries again a session that stopped at a size
limit. A session is sent by id only when Keryx has a record that it is an
interactive one: it has been synced before or it has history queued. A session
whose every turn ran while sync was off has no such record until one more turn
completes in it with sync on; until then the command refuses it and says so. It prints one result per session (lines appended, history replaced, up to
date, blocked, stopped or failed, with the reason and what to do) and exits with
a non-zero code when sync is off for the checkout, the session is unknown, or any
session was not sent. When one session meets something that holds for the whole
checkout (a missing or rejected token, sync disabled on the Hub), or the Hub
gives no usable answer for two sessions in a row, the command stops there, says
how many more sessions were not tried, and leaves them queued. Sessions that
have failed least are tried first. A session sent by id that fails with nothing
queued for it is not retried by itself; the line says to run the command again. The options and the JSON output are in the
[CLI reference](../cli-reference.md#sessions).

## Restoring a session

### When the recorded model is not on this machine

Before anything is written, the restore checks the recorded provider and model
against the provider list this machine knows (the same list `/model` shows).
The model is dropped only when that list says for certain it is not here:

- the provider is not in the list, and it is one that needs a key; or
- the provider's model list was fetched just now and does not hold the model.

Then the session starts on this machine's default model, and you see one line
that names the recorded model and says so.

In every other case Keryx cannot tell, and the session keeps its recorded
model:

- a local server such as Ollama is not running;
- a login failed;
- the model list could not be fetched, timed out or came back empty;
- the provider list could not be loaded;
- you stopped the restore.

The check waits at most 10 seconds (the 8-second fetch bound and 2 seconds
more). In the desktop app and other editors, the agent server checks instead
whether the model is its launch model or one of the models it lists. When it
has no list, or the list fails, times out or names only the launch model, the
session keeps its recorded model.

### What comes with it, and what does not

- **Comes:** the conversation the model works from (the context) and the whole
  history (the archive), as the Hub holds them, with their redactions.
- **Does not come:** your file changes, the rewind data that lets you undo
  turns, the full text of tool outputs that were saved to files on the other
  machine (the line keeps its text and is marked as withheld), the slate, and
  any reasoning of earlier turns. The earlier turns show no reasoning.
- A provider that refuses a history with earlier tool calls when their reasoning
  data is missing is sent those earlier rounds as plain-text records of what was
  called and what came back. The stored history keeps the structured lines, so
  switching to another provider uses them again. Other providers get the history
  as it is.

### The note the model gets

The first turn you start in a restored session carries one note for the model,
once. It names the machine the session was written on, the original project path
and the current one, and the recorded repository, branch, commit and
uncommitted-changes flag beside the current ones. It says that file paths and
tool outputs of the earlier conversation describe the other machine, that
withheld outputs and reasoning did not come along, and, when it applies, that
earlier tool rounds are given as text. The note is two lines of the history: first
the Hub's record, with its values quoted and marked as recorded data, then a
notice written by Keryx that refers back to it. Every text taken from the Hub
(title, machine label, paths, remote, branch, commit) is reduced to one line of
printable text of a bounded length when the session is restored, and escaped
where Keryx prints it. In the desktop application and other agent-server
clients the note is not replayed as a message of yours. Only a turn that you start takes the note;
if Keryx stops between taking the note and sending the turn, the note is lost
and is not repeated.

### A restored session syncs as a new session

If sync is on in the checkout, a restored session becomes a new Hub session. It
is sent with the identifier, generation and line count of the Hub session it
came from, so the Hub records where it started. The original Hub copy is
not changed. If an identifier is too long for the protocol it is left out, not
shortened.

### The picker

In the full-screen shell, `/resume` and `/sessions` show a group **From Hub**
after your local sessions. The line-mode shell shows the same group under
`/sessions` in agent mode, as one numbered list: type the number of a row. The
desktop application shows the group below its local groups. Choose a row to
restore it and continue in the new session. If the repository differs, you are
asked before anything is created.

A shell picker asks the Hub for one page of 50 sessions. The desktop
application asks for up to two pages of 100. When the Hub holds more, a line
under the rows says so and names `keryx sessions list --hub`, which reads up to
50 pages of 100. The line-mode shell lists at most 20 Hub rows and ends with a
line that says how many more there are. The full-screen switcher opens at once
with your local sessions and a loading line under **From Hub**; the Hub's rows
join the open switcher when they arrive. The heading and the lines under it are
never chosen, and the arrow keys pass over them while there is a session row.
With no session row the highlight rests on the first line, and Enter does
nothing.

A session you wrote on this machine that is still here is listed as your local
session, not under **From Hub**. The shell waits at most four seconds for the
Hub. If the checkout is not connected, the token is missing or the Hub does not
answer, the group shows one line with the reason and your local sessions stay
usable. In the shells a session you already restored is not recognised:
choosing its row again makes another local copy. The desktop application opens
the local copy of a row it restored in the same window, until the Hub copy
changes; then the row restores again.

With no local session and nothing to choose from the Hub, the full-screen
switcher stays open and shows "No saved sessions in this project." with the
reason under **From Hub**; close it with Esc. A typed filter keeps the loading
line and the line that says the Hub holds more.

A restored session keeps the Hub's title unless that title is a placeholder
(`New session`, `Untitled session`) or was taken from an injected note, such as
a `/delegate` result; then it is titled from its first line, or
`Restored session`.

### When a command refuses

Every refusal exits with code 1 and prints one line saying what to do. With
`--json` the same refusal is also printed as one JSON document on stdout, with a
`reason` and a `message`. Nothing is created or deleted after a refusal.

| What you see | What to do |
|---|---|
| The checkout is not connected, or its connection cannot be read | Run `keryx hub connect` in the checkout, or fix the connection. |
| No token in the environment variable, or the Hub rejected it | Set the variable to your personal token, or create a new one. |
| The target checkout is connected to another Hub project | Restore into a checkout of the same project. |
| The upload of the session is still in progress | Wait until the machine that wrote it has finished sending, then pull again. |
| The session changed while it was downloaded | Pull again. |
| The downloaded history does not match its digest | Pull again. |
| `forget`: the session is being uploaded (`upload-in-progress`) | Try again in a moment. Nothing was deleted. |
| Session not found or not shared with you | Check the id with `keryx sessions list --hub`. A private session of someone else is not visible to you. |
| Another repository and the question was declined or could not be asked | Confirm it in a terminal, or pass `--yes`. |

Commands that change the checkout's Hub connection (`keryx hub connect`,
`keryx hub session-sync`) wait up to 45 seconds while another Keryx process
changes it. If it is still busy they stop with "The Hub connection binding is
being changed by another keryx process; try again." If another process took the
change over while this one was paused, the command says that nothing was written
and asks you to try again. Nothing is lost in either case.

## Limits

The Hub administrator sets size limits. Unless the administrator changed them,
a request may be at most 8 MiB, a single history line at most 1 MiB, a session
at most 100,000 history lines, and everything one person has stored on the Hub
at most 2 GiB. Keryx checks your session against the limits before it sends the
history. A session over a limit stops with a message that names the limit, the
maximum and the actual value, and it is never truncated or partly sent. A
session that has never been synced and breaks a limit can leave an empty copy
on the Hub: its metadata, no history.

## Deleting a Hub copy

The Hub deletes a copy when its owner deletes it or when the administrator has
set a retention period and the copy has not been synced for that many days. You
delete a copy of yours in the session library (see [Session sync](session-sync.md#the-session-library-in-the-hub-web-application)) or in the terminal
with `keryx sessions forget`
([how](session-sync.md#delete-the-hub-copy-from-the-terminal)). Deleting removes the Hub copy only: the
local session stays. When a copy is deleted, Keryx stops syncing that session
(`stopped`) and does not create it again.

## Sessions that never sync

In every mode, a session of an unattended run, of a scheduled run, or of an
external agent is not synced, and neither is a `keryx shell` run that is not
interactive (input that is not a terminal, or a one-shot prompt). Chat mode
(`keryx shell --chat`) is synced like agent mode, in the full-screen and the
line-mode shell. A checkout
that is not connected to a Hub, or whose mode is `off`, syncs nothing. Only the
Keryx installation that created a Hub copy writes to it.

## Several checkouts and several Hubs

The queue of unsent history belongs to the Keryx installation, not to one
checkout, so a running shell also sends what another checkout left queued. It
does that only for a checkout whose binding names the same Hub address and the
same token variable as the checkout the shell runs in. History queued for a
different Hub, or for a binding that names another variable, waits for a shell
or a `keryx sessions sync` run in its own checkout, so the token in your
environment is not sent to a Hub of a checkout you are not working in. A token
is sent to the Hub of the checkout you work in under the variable its binding
names: if two checkouts bound to different Hubs name the same variable, give one
of them another name with `keryx hub connect --token-env`.

## When the Hub is offline

A turn never waits for the upload. If the Hub cannot be reached, the history
stays on disk and the session is `retrying`, then `failing` after repeated
failures; it is tried again at growing delays, and when the Hub is reachable
again the missed history is sent. An exiting shell waits at most 3 seconds for
the Hub; if the Hub has not answered by then the session shows `retrying` with
"The process ended before the Hub answered." and is sent by the next shell. A repeated request does not create duplicate
lines on the Hub.

## Known limits

- The binding is looked up at the checkout root. A connection made only from a
  subdirectory is not used.
- `keryx sessions sync <id>` refuses a session that has no record of an
  interactive turn made with sync on; complete one more turn in it first.
- The session library only reads a copy. To continue a session you restore it
  with `keryx sessions pull`.
- `keryx hub status` states who can read synced history in the `syncedHistory`
  key of its JSON output; the Hub web application states it on the session
  library and in its data access panel.
- A line that the session store cannot write back exactly as the Hub holds it (a
  line without a kind, a compaction line, or a line with a source or a terminal
  continuation mark that is not a message of yours) hashes differently after a
  restore. The first sync of such a restored session replaces the Hub copy
  instead of appending to it.
- Pruning a restored session drops the marks of the lines it collapses that say
  they were restored or that their output was withheld.
- The size of a request to the model is measured on the stored history, while a
  provider that needs tool rounds as text is sent the converted one.
- `/rewind` to the first turn of a restored session keeps the origin note, in
  the shells and in the desktop application.
- You cannot restore into a checkout that is not connected to the Hub.
- The **Open in session library** button on a live shell exists only for a
  session whose copy is on the same Hub and project as its live share. The
  Telegram link needs only a stored copy. For any other session, open the
  library and find the session in the list.
- The desktop app shows the sync state of a session but has no control for it;
  set the mode with `keryx hub session-sync`.
- A Hub copy is written only by the installation that created it, and it is
  private to you until you share it.
- A restored session keeps its recorded model whenever Keryx cannot tell
  whether this machine can run it, for example while a local Ollama server is
  stopped. You can choose another model with `/model`.
- The chat mode of the line-mode shell sends the earlier tool rounds of a
  restored session as they are stored, also to a provider that needs them as
  plain text. Agent mode converts them. This was not tried against a real
  provider.
- One person may hold at most 100,000 sessions on a Hub, deleted ones included.
  At that limit `keryx sessions sync` reports `session-quota-reached`. It
  still syncs the sessions already on the Hub. Deleting a session with
  `keryx sessions forget` does not free room, because the Hub keeps a record of
  each deleted session so that it is never created again. New sessions stay
  queued and are not sent; ask the Hub operator, or sync to another Hub. The
  limit is not configurable.

The design and the wire protocol are in
[`docs/requirements/hub-session-sync/`](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-session-sync/README.md)
on GitHub. The commands are listed in the [CLI reference](../cli-reference.md#sessions)
and [`hub`](../cli-reference.md#hub).
