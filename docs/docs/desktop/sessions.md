# Work in a session

A session is one conversation with the agent in one project. This page covers opening a project, writing to the agent, choosing the model, and keeping several sessions in order.

![A session: the session list on the left, the request, the agent's steps and its answer in the middle, and the message box with the permission mode and model](../images/desktop/sessions-chat.png)

## Open a project

Choose **+** in the rail or **Add Project…** (⌘O). Paste the folder's absolute path or use **Choose project folder…**, then **Open Project**. Open projects stay in the rail on the left, and switching between them keeps their sessions running.

The app starts `keryx` in that folder, so the project's `.metaproject/`, policy and session history apply exactly as in `keryx shell`. A project does not have to be set up with keryx first; **Run → Setup → Init** does it later.

**Reference folders (read-only)** in the same dialog gives the agent up to 16 more folders to read.

### Open a project over SSH

1. In **Add Project**, turn on **Connect via SSH** and enter a host alias from your SSH config. Choose **Connect**.
2. Browse to the checkout on the host and choose **Open Project**.

The sessions, terminals, flows, reviews and files are then those of the host, and GitHub uses the account configured there. The host needs `keryx` on its login shell's `PATH`, Python 3, Node.js and, for GitHub, Git and a signed-in `gh`. The connection needs a known host key. If the key has a passphrase, choose **Unlock SSH key…**; your SSH agent can then keep it unlocked for up to one hour.

## Write to the agent

- Press Return to send and Shift+Return for a new line. **Settings → Sessions** switches sending to ⌘Return.
- `/` lists the commands the session offers. `@` mentions a file.
- **+** adds files or images, a folder, or a slash command. You can also attach an [element picked in the browser](browser.md#show-the-agent-an-element) or [comments on a diff](side-panel.md#comment-or-ask-about-lines).
- Esc, or the **Stop** button, ends the running turn.
- A message you send while a turn runs waits in a queue. **Send now** stops the turn and sends it at once. **Side** asks a separate worker without tools, so the turn goes on; its answers show above the message box and are not part of the conversation.

The answer streams in. Reasoning is folded, and several tool calls in a row are one line, such as "Read 3 files, ran 2 commands"; click it to see each call with its arguments and output. The agent's plan is one line above the message box; click it for all steps.

Under a finished turn, **Copy reply** copies the closing message and the speaker button reads a [spoken recap](voice.md). The row also shows what the turn spent, such as `12.4k in · 1.2k out · 10.1k cache`. The cache count is part of the input.

### When the model does not answer

When the provider fails for a moment, the session retries inside the same turn for about five minutes. You do not need to send "continue"; **Stop** ends the wait. See [Interactive shell recovery](../shell-recovery.md).

When the call still fails, or you stop the turn before the agent replied or ran a tool, your message shows **No reply** with a **Retry** button. Retry sends the same message again, with its attachments, at the end of the chat. The agent does not act on an unanswered message when you send something else, unless you repeat it or ask it to go on.

There is no **Retry** while a turn runs, on a message whose attachments were not kept, and on a review request, which you start again instead. A message from Telegram, the Team Hub or the assistant is sent again from where it was written.

Your message is saved when its turn starts. If the app or `keryx` is closed during the turn, the message is still in the session.

## Choose the model

The first chip under the message box sets this session's [permission mode](approvals.md#permission-modes). The second one shows the model and its reasoning effort, and opens one window for the provider, the model and the effort.

![Model window: providers on the left, models on the right, and Reasoning effort with Off, Low, High and Max at the bottom](../images/desktop/sessions-model.png){ width="600" }

- **Provider.** The column on the left, with a filter above it. Choosing a provider shows its models; the session changes only when you choose a model. **Add or manage…** opens the list of connected providers, where you can add one, or a second account of the same type.
- **Model.** The search looks through the models of every provider, and **Free only** keeps the free ones. `/model` opens the same window, and `/model <name>` switches at once.
- **Reasoning effort.** The row at the bottom lists **Off** and the levels the selected model accepts. The choice applies from the next turn and is remembered for new sessions.

The window stays open after a choice, so you can set the model and then its effort. Press Esc or click outside to close it.

To let each kind of work use a model of its own, see [model tiers in Settings](settings.md#routing).

## Keep several sessions

The list holds this project's keryx sessions, the same ones `keryx shell` shows, grouped by the day they were last active. ⌘N starts a new one, or shows the empty one you already have.

- **Sessions keep running** when you open another one: turns, dev servers and MCP servers go on. A mark in the list says that a session works or waits for you.
- **⌘J** goes to the next session that waits for you, then to the oldest one that finished while you were not looking (**Not viewed**).
- **⋯** pins a session, archives it, moves it to the macOS Trash, or opens the archive of its subagents. Sessions with no messages for four days are archived by themselves; pinned and running ones stay. **Settings → Sessions** changes the time or turns this off.
- **Active / Archived** above the list switches between the two.
- keryx holds up to 8 sessions at once. Past that it releases the least recently used idle one; its transcript stays readable, with a button to reopen it.
- A session that another `keryx shell` holds cannot be opened here at the same time. The app says so.

### Sessions in the menu bar

The Keryx icon in the macOS menu bar shows how many sessions are active. A `?` beside the number means that a session has a question for you, and an `!` that one needs permission to go on. Click the icon and choose a session to open it.

Sessions of `keryx shell` in a terminal and of a local `keryx serve` are listed too when they need a decision. A **Shell** row goes to its terminal pane in Herdr, iTerm2 and Orca; for other terminals and for **Serve** rows, the app opens the request in a window of its own, where you choose an answer and press **Send answer**. The CLI and the app must run under the same macOS account.

**Quit Keryx** is in the same menu.

### Sessions from the Team Hub

When the project is connected to a [Team Hub](../team-hub.md), the list has a group **From Hub** with the sessions stored there that you may read. Click one to restore it as a new local session. If it was recorded in another repository, a dialog asks first. The app lists at most 200 of them; `keryx sessions list --hub` lists all. See [Continue a session on another machine](../guides/team-hub-session-sync.md#continue-a-session-on-another-machine).

## Share a session with the Team Hub

The **Share session to Team Hub** switch in the title bar shares this session live with your Hub. It is off by default. Messages become visible on the Hub and can be answered from there; reasoning is never shared.

The switch shows **off**, **connecting**, **shared** or **connection lost**. A lost connection never blocks a turn, and sharing resumes by itself. A message from the Hub is marked **Via Team Hub** and always asks for approvals, whatever mode the session is in. The switch is not there for a project over SSH. See [Share a Desktop session](../guides/team-hub-remote-sessions.md#share-a-desktop-session).

To work with a session from a phone instead, see [Assistant and Telegram](assistant-and-telegram.md).

## Run keryx commands from the title bar

![The Run menu with the Setup scenarios Init, Refresh and Repair, and the Project commands Init, Update, Graph build and Sync](../images/desktop/sessions-run-menu.png){ width="380" }

**Run** starts a `keryx` command in the project, each in its own terminal tab, and a message says how it ended.

| Group | Entries |
|---|---|
| **Setup** | **Init** (from scratch), **Refresh** (after a pull), **Repair** (partial or stale). Each runs the steps of one `keryx setup` scenario in order |
| **Project** | Init, Update, Graph build, Sync |
| **Check** | Status, Doctor, Standard doctor, Review doctor |
| **Wiki** | Status, collect, index, validate, freshness, refresh, and **Wiki enrich…**, which asks for its settings first |

A failing step stops a Setup run, and the tab names the step and its exit code. The first three steps of Repair only look, so the run goes on after them. Init refuses to run when the project already has `.metaproject/index.md`; use Refresh or Repair there. `keryx setup <scenario>` lists the steps, with the optional ones the menu never runs.

## Commands and shortcuts

![The command palette, with places to go to, side panel groups and GitHub commands, and their shortcuts](../images/desktop/sessions-command-palette.png){ width="600" }

⌘K finds commands, sessions, projects and slash commands by name.

| Keys | Action |
|---|---|
| ⌘K | Command palette |
| ⌘1 / ⌘2 / ⌘3 / ⌘4 | Sessions / Flows / Reviews / Metaproject |
| ⌘N | New session |
| ⌘J | Next session that waits for you or was not viewed |
| ⌘O | Add a project |
| ⌘, | Settings |
| Ctrl+\` | Terminal |
| ⌘⇧B | Browser |
| ⌘⇧C | Pick an element in the browser |
| ⌘⇧D | Review changes |
| F7 / ⇧F7 | Next or previous change in Review changes |
| ⌘F | Search flows, on the Flows board |
| Esc | Stop the running turn, or close what is open |

While a dialog is open the shortcuts are off. An approval card is not a dialog, so they keep working.
