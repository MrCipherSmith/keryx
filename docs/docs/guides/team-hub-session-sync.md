# Session sync to the Team Hub

Session sync copies the history of your interactive Keryx sessions to a Team
Hub, so that a copy of each conversation exists off your machine. It is off
until you turn it on for a checkout, and it never slows a turn: the history is
sent in the background, or when you ask.

## What it does, and what it does not

It does:

- copy the history of a session to the Hub after each completed turn (`auto`),
  or when you run a command (`manual`);
- keep the Hub copy in step with the local session: new lines are appended, and
  if the local history is rewound or rewritten the Hub copy is replaced;
- show you the state of every session in `keryx sessions list`;
- let you read the Hub copies, share them with your project and delete them in
  the **Session library** of the Hub web application
  ([below](#the-session-library-in-the-hub-web-application)).

It does not:

- run anything. The Hub stores copies. It never runs a session, and it does not
  become the owner of one: your local session store stays the only place a
  session is written.
- let you open a session from the Hub on another machine. Restoring a Hub copy
  as a new local session is a later phase and is **not available yet**.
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
  output; such a line is marked as having withheld output;
- from the session summary only: the title, the created and updated times, the
  provider, the model, the message counts, the compaction count and the parent
  session id;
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

## The states you will see

`keryx sessions list` has a `SYNC` column when at least one listed session has
a sync state, and in `--json` every row has a `sync` field. A session that is `failing`, `blocked` or `stopped` also has a
`! sync <state>: <reason>: <last error>` line under its row. The shell where a
session is open also prints one line, starting `Session sync:`, when that
session turns `failing`, `blocked` or `stopped`, with the reason, the last error
and what to do, and one line when it is sent again after such a problem; it says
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
delete a copy of yours in the session library (see above); a command to do it
from the terminal is a later phase. Deleting removes the Hub copy only: the
local session stays. When a copy is deleted, Keryx stops syncing that session
(`stopped`) and does not create it again.

## Sessions that never sync

In every mode, a session of an unattended run, of a scheduled run, or of an
external agent is not synced, and neither is a `keryx shell` run that is not
interactive (input that is not a terminal, or a one-shot prompt). A checkout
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
- There is no restore yet: a Hub copy cannot be opened as a local session on
  this or another machine. The session library only reads a copy, and there is
  no terminal command to list, share or delete the copies; you do those in the
  Hub web application.
- `keryx hub status` does not yet state who can read synced history; the
  Hub web application does, on the session library and in its data access panel.
- The **Open in session library** button on a live shell exists only for a
  session whose copy is on the same Hub and project as its live share. The
  Telegram link needs only a stored copy. For any other session, open the
  library and find the session in the list.
- The desktop app shows the sync state of a session but has no control for it;
  set the mode with `keryx hub session-sync`.
- A Hub copy is written only by the installation that created it, and it is
  private to you until you share it.

The design and the wire protocol are in
[`docs/requirements/hub-session-sync/`](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-session-sync/README.md)
on GitHub. The commands are listed in the [CLI reference](../cli-reference.md#sessions)
and [`hub`](../cli-reference.md#hub).
