# Sessions

A session is one conversation with its history, notes and undo points. keryx saves
it while you work. This page shows how to come back to a session, branch it, keep
it small and take it to another machine.

## Come back

```bash
keryx shell -c                 # the latest session of this project
keryx shell -r                 # choose from a list
keryx shell -r "tag search"    # by title, or by id
```

Inside the shell, `/sessions` opens the list. Type to filter by title, id or date.

![The session switcher with four sessions, their short ids, dates and message counts](../images/shell/sessions.png)

Sessions belong to a project: the git repository, or the folder when there is no
repository. A session of another project is not listed.

`/new` starts an empty session and keeps the old one. The title comes from your
first message.

## A session that is open elsewhere

One shell holds a session at a time, so two terminals cannot write the same
history. When you open one that another shell has, keryx offers:

| Choice | Result |
|---|---|
| Fork | Continue in a copy. |
| View | Read it only. |
| Take over | Only when the other shell stopped responding. |

The same from the command line: `keryx shell -r <id> --fork` and
`keryx shell -r <id> --take-over`.

## Branch a conversation

```bash
keryx sessions fork <id> --title "Try SQLite instead"
```

The fork starts with the same history. Writing to it never changes the original.
There is no merge.

## Keep the context small

A model reads the whole conversation on every request, up to its context window.
`/status` shows how full the window is.

- Old tool output leaves the request by itself. The full text stays on disk, and
  the agent can read it back.
- When the window is 85% full, keryx compacts the conversation: it replaces older
  messages with a summary. This needs a model whose window size is known.
- `/compact` does it now. `/compact keep the database decisions` tells the summary
  what matters.

Compaction shortens what the model sees, not the record. The complete history
stays in the session and `/history` shows it.

For a new task, `/new` is better than `/compact`: it is cheaper and nothing old gets
in the way.

## Undo

`/rewind` goes back to the start of an earlier turn: files, conversation, or both.
See [Undo a turn](../guides/rewind.md).

## List, export, find the files

```bash
keryx sessions list            # id, time, messages, whether it is open, model, title
keryx sessions export <id> > session.md
keryx sessions path            # the folder with the files
```

`export` writes the conversation as Markdown. Read it before you share it: it holds
everything you and the tools wrote.

Sessions are stored in the [keryx data folder](../cli/configuration.md#user-files),
outside the project, so they never get into a commit.

## Another machine

A checkout connected to a Team Hub can send its sessions there and restore them
elsewhere:

```bash
keryx hub session-sync auto           # off (default), manual or auto
keryx sessions list --hub
keryx sessions pull <hub-session-id>
```

A synced session is private to you until you run
`keryx sessions share <id> --project`. See
[Sync sessions through the Team Hub](../guides/team-hub-session-sync.md).

## When you leave

On exit keryx stops new work, saves the session, and keeps the notes and plan as
local evidence. If a save fails, it says so. See
[Shell exit preservation](../shell-preservation.md).
