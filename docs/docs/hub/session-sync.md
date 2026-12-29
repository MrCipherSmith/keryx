# Session sync

Session sync copies the history of your interactive Keryx sessions to the Hub. You can then read a session in the browser, share it with the project, or continue it on another machine. It is off until you turn it on for a checkout, and a turn never waits for it.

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
  sync. [Install the Team Hub](install.md) describes which
  install modes have per-person sign-in.
- **A personal token.** Sign in to the Hub web application with your own
  account, open **Personal tokens** (the sliders button in the header), type a name (for example the machine it is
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

Then work as usual and look at the `SYNC` column:

```sh
keryx shell            # chat, then exit
keryx sessions list    # the SYNC column shows "synced"
```

With `manual`, or to retry at once, run `keryx sessions sync`. What the other states mean is in the [reference](session-sync-reference.md#the-states-you-will-see).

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

![The session library: a private session of the reader and a session another person shared with the project](../images/hub/session-sync-library.png)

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

![An open synced session with the owner controls Only me, Project and Delete from the Hub above the transcript](../images/hub/session-sync-session.png)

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
   certainly cannot run them ([details](session-sync-reference.md#when-the-recorded-model-is-not-on-this-machine)).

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

### More about restoring

What comes with a restored session and what does not, what happens when the recorded model is missing, how `/resume` lists Hub sessions, and what each refusal means: [Session sync reference](session-sync-reference.md#restoring-a-session).

## Live sharing

Sync stores a copy; it does not make a session live. To let people follow or control a running session, [share it](remote-sessions.md#connect-to-a-running-shell). A shared session that has a copy shows **Open in session library**, and its copy stays readable after the share ends. [Who may control a shared session](machines.md#who-may-control-shared-sessions) depends on the owner of the copy.

## Turn it off for one process

Setting `KERYX_SESSION_SYNC=off` in the environment of a `keryx shell` or
`keryx acp` process turns the background client off for that process, whatever
the checkout's mode: nothing is recorded and nothing is sent. `keryx sessions
sync` is a command you run yourself and is not affected.
