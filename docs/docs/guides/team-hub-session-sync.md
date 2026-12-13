# Session sync to the Team Hub

Session sync copies the history of your interactive Keryx sessions to a Team
Hub, so that a copy of each conversation exists off your machine. It is off
until you turn it on for a checkout, and it never slows a turn: the history is
sent in the background, or when you ask.

For how the Hub, machines, sessions and keys fit together, see
[Team Hub: how it works](../team-hub.md).

## What it does, and what it does not

It does:

- copy the history of a session to the Hub after each completed turn (`auto`),
  or when you run a command (`manual`);
- keep the Hub copy in step with the local session: new lines are appended, and
  if the local history is rewound or rewritten the Hub copy is replaced;
- show you the state of every session in `keryx sessions list`;
- let you read the Hub copies, share them with your project and delete them in
  the **Session library** of the Hub web application
  ([below](#the-session-library-in-the-hub-web-application));
- let you list, restore, share and delete the Hub copies from the terminal, and
  continue a session on another machine
  ([below](#continue-a-session-on-another-machine)).

It does not:

- run anything. The Hub stores copies. It never runs a session, and it does not
  become the owner of one: your local session store stays the only place a
  session is written.
- send your uncommitted file changes, your rewind snapshots, or any reasoning.
- upload a session of an unattended run, a scheduled run or an external agent.

## Before you start

- **A Hub that has per-person sign-in and a release with session sync.** A
  Hub where everyone signs in with the shared operator token has no individual
  accounts, so it cannot issue personal tokens and cannot be used for session
  sync. [Self-hosting the Team Hub](../team-hub-deployment.md) describes which
  install modes have per-person sign-in.
- **A personal token.** Sign in to the Hub web application with your own
  account, open **Personal tokens**, type a name (for example the machine it is
  for) and create the token. The value is shown once; copy it then. It carries no
  more access than you have, and it works until you revoke it on the same page.
- **The token in an environment variable, not in a file.** The Hub binding of a
  checkout names the variable (`KERYX_HUB_TOKEN` unless `keryx hub connect` was
  given another name). Export it in the shell that runs Keryx:

  ```sh
  export KERYX_HUB_TOKEN='<your personal token>'
  ```

  Keryx reads the variable when it sends and never stores or prints the value.
  Do not paste the token into a file in your repository.
- **A connected checkout.** From the top level of the checkout run
  `keryx hub connect --url https://hub.example.com --project <id>`. Run it at the
  git top level: session sync uses the binding of that directory. A connection
  made only from a subdirectory is not used, and `keryx hub session-sync` then
  names the top level and asks you to connect there.

## Turn it on

```sh
keryx hub session-sync manual
keryx hub session-sync auto
keryx hub session-sync off
```

- `off` is the default. Nothing is recorded or sent.
- `manual` records which sessions have unsent history and sends only when you run
  `keryx sessions sync`.
- `auto` records the same and also sends in the background after each completed
  turn and when the shell or the agent server exits.

`keryx hub session-sync` with no argument prints the current mode. The mode is
stored in the checkout's Hub binding, and connecting the checkout again to the
same Hub and project keeps it. The command acts on the top level of the checkout
wherever in the checkout you run it. It needs no network and no token, and it
refuses a checkout that is not connected. When you choose `manual` or `auto` it
repeats the privacy statement in the next section.

## What is uploaded, and what never is

Uploaded:

- every line of the session's history, and the context window the model works
  from, after the same redaction that is applied before history is written to
  disk. The reasoning of each line is removed, and so is the path of a spilled tool
  output; such a line is marked as having withheld output. A path that points
  into the local sessions directory is replaced by `[session file withheld]`,
  and a literal project key by `[project key withheld]`. Working-memory (slate)
  frame lines are not uploaded at all;
- from the session summary only: the title, the created and updated times, the
  provider, the model, the message counts, the compaction count, the parent
  session id and, for a restored session, the Hub session it was restored from.
  A provider or model name that does not look like a name, or that holds
  something Keryx recognises as a credential, is sent as `[withheld]`. A
  restore reads `[withheld]` in either field as no recorded model: the
  session starts on this machine's default model, with no note;
- from the checkout: the repository remote reduced to host and path (no scheme,
  no credentials, no `.git`), the branch, the `HEAD` commit and whether the
  working copy has uncommitted changes;
- the absolute path of the project, as text to display, and the name of the
  machine (its host name).

Never uploaded: reasoning text, the provider's reasoning replay data, the slate
and its archive, the rewind snapshots, preservation data, the session lease,
spilled tool-output files, the delegate and remote-turn logs, the project key
and the Telegram remote-control record.

Redaction removes credentials Keryx recognises. A secret in a form it does not
recognise would not be removed, so keep secrets out of conversations.

## Who can read it

- A synced session is **private to you** by default: other people on the
  project, a shared access token and an agent credential cannot list or read it.
- You can **share** it with the project in the Hub web application. A session
  shared with the project can be read by everyone who can open the project, and
  that includes a shared access token and an agent credential. Only you, as its
  owner, can change who reads it or delete it. You can take the sharing back at
  any time and the session is private again.
- Synced history is stored on the Hub **without application-level encryption**,
  and **whoever runs the Hub can read all of it**, private sessions too. Sync
  only to a Hub whose operator you trust with that history.

## The session library in the Hub web application

Open a project in the Hub web application and choose **Session library** in the
project's navigation. It lists the synced sessions of that project that you are
allowed to read, in the order the Hub gives them, fifty at a time (**Show
more** loads the next fifty). A row shows the title (or "Untitled session"),
who owns the session, whether it is private or shared with the project, the
machine it was synced from, when it was synced, and the branch and commit it
was synced at. Your own sessions are marked "Yours". Above the list the page
repeats who can read synced history.

- **What you see.** Your own sessions, private or shared, and the sessions that
  other people shared with the project. A private session of someone else is not
  in the list. If you sign in with a shared token instead of your own account,
  you see only the sessions shared with the project, and the page says that your
  own sessions need a personal sign-in.
- **Reading a session.** Choose a row to open it. The transcript is read-only:
  roles are labelled, a tool call shows its name with the arguments folded away,
  a tool result is folded, and a line whose output was withheld says that the
  full output stayed on the machine it came from. Long sessions load 200 lines
  at a time with **Show more lines**. While the upload of a session is still in
  progress the page says that the end of the history may be missing. You cannot
  continue a session here; this page only reads the copy.
- **Sharing and taking back.** On a session of yours, **Who can read this
  session** offers "Only me" and "Project". Choosing "Project" asks you to
  confirm first, naming who will be able to read it. Choosing "Only me" takes
  effect at once. Only the owner sees this control.
- **Deleting.** **Delete from the Hub** asks you to confirm. It removes the Hub
  copy and cannot be undone. The session on your machine is not touched, and
  Keryx stops syncing it (`stopped`, reason `session-deleted`). If you open a
  session you deleted, the page tells you when it was deleted and whether by you
  or by the retention rule.
- **Nothing is kept on the device.** The page holds the sessions it shows in the
  memory of the open tab only. It writes nothing of a session to the browser's
  local storage, session storage, IndexedDB or cache, and the application's
  service worker never caches Hub data. Signing out drops what the tab holds.

The address of an open session is `?project=<id>&view=library&synced=<session id>`,
so you can bookmark or pass on the link to a session; whoever opens it still
needs to be allowed to read that session.

A live shell that you share with the Hub shows **Open in session
library** when its session has a copy on the same Hub and project and you may
read that copy. The button opens the stored session in the library. Someone who
may see the live shell but not read the stored session does not see the button.

If you also use remote control through Telegram, the topic of a session that
has a copy on the Hub carries a link to it: one note when the link appears or
changes, and a line **Open on the Hub** at the end of the topic's status notes.
Replies from the agent, approval questions and prompts have no link. The link
holds no token; opening it needs sign-in on the Hub, and the library applies the
same visibility rules as above. A session without a copy gets no link.

## On your phone

The Hub web application works on a phone. Open the Hub's address in the phone's
browser and sign in with your own account. You can also add it to the home
screen; it then opens like an application. It caches only the application
itself, never your sessions or other Hub data.

On the phone you can:

- read your synced sessions, and the ones shared with the project, in the
  **Session library**; share them, take the sharing back, or delete them;
- follow a live shell or Desktop session that is shared with the Hub, and, if it
  is yours, send it a message, stop its turn and answer its approvals
  ([below](#live-sharing-and-who-may-control-a-session));
- get notifications ([below](#notifications)).

You cannot continue a synced session on the phone: the library only reads it.
To continue, restore it on a machine with Keryx
([below](#continue-a-session-on-another-machine)).

## Live sharing and who may control a session

You can share a running `keryx shell` or Desktop session with the Hub
([how](team-hub-remote-sessions.md#connect-to-a-running-shell)). Everyone who can
open the project can then read it. Only its **author** can control it from the
Hub: claim control, send a message, stop a turn and answer an approval.

- If the shared session has a stored copy on the Hub, its author is the owner of
  that copy.
- Otherwise its author is the person who created the pairing code of the
  machine it runs on.
- If the stored copy belongs to someone other than the person who paired the
  machine, nobody can control the session from the Hub.
- A machine paired before this release has no recorded pairing person. Its
  shared sessions can be read, but not controlled, until it is paired again
  ([Pairing and re-pairing](../team-hub-deployment.md#pairing-and-re-pairing-machines)).
- If you sign in with the shared operator token instead of your own account,
  the Hub sees every holder of that token as one person. Anyone with the token
  is then the author of a machine paired under it.

The Hub says why it refuses control: `session-author-required` (you are not the
author), `machine-pairing-required` (pair the machine again),
`session-author-unknown` or `session-author-mismatch`.

When a shared session that has sync on ends, its stored copy stays readable in
the Session library.

## Notifications

The Hub can notify your phone or browser when a session waits for your approval
or your answer, when a turn finishes, and when a shared session is lost. Open
**Notifications** in the Hub web application, signed in with your own account,
and choose **Enable notifications on this device**. The browser asks for
permission only then. On some phones notifications work only after the
application is added to the home screen.

- A notification that asks you to act (an approval or a question is waiting)
  goes only to the author of the shared session. "Turn finished" and "live share
  lost" go to every operator who can open the project. A reviewer gets none.
- A notification holds no session text, title, machine or project name. Opening
  it takes you to the Hub, which asks you to sign in. You answer an approval
  there, never from the notification.
- No notification is sent for a session you are looking at in the Hub, or while
  its shell is used at its terminal, within a short window that the Hub
  administrator sets (60 seconds unless changed).
- You can have up to 20 devices. The same page lists them; disable or revoke one
  there.
- A sign-in with a shared token cannot enable notifications. The Hub also needs
  a public HTTPS address; the page says so when it has none.

## Continue a session on another machine

You restore a Hub copy as a new local session on the machine you are on, and
continue it there. The Hub does not run anything: the restored session is a
normal local session that happens to start from the copy.

You need the same things as for sync: a checkout connected to the Hub project
with `keryx hub connect`, and your personal token in the environment variable
the connection names. Run the commands at the top level of the checkout.

1. **See what the Hub holds for you.**

   ```sh
   keryx sessions list --hub
   ```

   The list shows the sessions of the project that you may read: the Hub session
   id, whether it is private or shared, the owner, the machine it was written
   on, when it was synced, the branch and commit, and the title. A `*` marks a
   session written by this installation, and a `+` after the commit marks
   uncommitted changes when it was synced. Add `--json` for a machine-readable
   document. If the Hub holds more sessions than the list reads, the last line
   says the list was cut.

2. **Pull one.**

   ```sh
   keryx sessions pull <hub-session-id>
   ```

   Instead of a Hub session id you can give a local session of this checkout that
   was synced: its id, the short form the listing prints, or a unique prefix. An
   identifier that fits several local sessions is refused, and the message names
   them; give the full identifier of one.

   Keryx downloads the history, checks that it arrived whole, and creates a new
   local session with a new identifier. It prints how many lines came, how many
   tool outputs were withheld, and a comparison of the repository the session
   was recorded in with the one you are in: repository, branch, commit and
   whether there were uncommitted changes. Nothing is created unless the whole
   download succeeded. Add `--into <path>` to restore into another checkout of
   the same Hub project; the path must be an existing directory.

3. **Continue it.** `pull` ends with the command to run, for example:

   ```sh
   keryx shell -r <id>
   ```

   Run it in the checkout the session was restored into. The restored session
   uses the provider and model it was recorded with, unless this machine
   certainly cannot run them (see below).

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

### A different repository

If the session was recorded in a repository and the checkout you restore into is
another one, or has no known repository, `pull` asks you to confirm. The answer
and the time are recorded in the session. If the Hub record names no repository,
nothing is asked. When you do not run `pull` in a terminal, it cannot ask and
refuses; pass `--yes` to confirm:

```sh
keryx sessions pull <hub-session-id> --yes
```

### Share and take back

```sh
keryx sessions share <id> --project
keryx sessions share <id> --private
```

`<id>` is a local session id, the short form or a unique prefix of it, or else a
Hub session id. Only the owner can change who reads a session. `--project` makes
it readable by everyone who can open the project, shared tokens and agent
credentials included; `--private` takes it back. The command prints who can read
it now.

### Delete the Hub copy from the terminal

```sh
keryx sessions forget <id>
```

It asks first, and says the Hub copy is removed, your local session stays, sync
stops for it and this cannot be undone. Outside a terminal it needs `--yes`.
When the local record already says the Hub copy was deleted, the command reports
`already deleted`. While the session is being uploaded, the command refuses with
`upload-in-progress` and deletes nothing; try again in a moment.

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
delete a copy of yours in the session library (see above) or in the terminal
with `keryx sessions forget`
([above](#delete-the-hub-copy-from-the-terminal)). Deleting removes the Hub copy only: the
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

## Turn it off for one process

Setting `KERYX_SESSION_SYNC=off` in the environment of a `keryx shell` or
`keryx acp` process turns the background client off for that process, whatever
the checkout's mode: nothing is recorded and nothing is sent. `keryx sessions
sync` is a command you run yourself and is not affected.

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
