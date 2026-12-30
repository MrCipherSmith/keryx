# Keryx Desktop

Keryx Desktop is a macOS app for working with the Keryx agent: you talk to it in a window, see what it changes, approve what it runs, and keep the pull requests, issues and flows of the project beside the chat. It is for people who want the same agent as `keryx shell` with a screen around it.

![Keryx Desktop with the session list on the left, a chat where the agent has just tested the order page, and the tested page in the browser panel on the right](../images/desktop/index-overview.png)

The app is a client. The agent, its policy, its sandbox and its session store stay in the `keryx` command, so a session you start in the app opens in `keryx shell` and the other way round.

Status: **preview.** The app is ad-hoc signed and not notarized by Apple. macOS 12 or newer is required, on Apple silicon or Intel.

## Start in five minutes

1. Install the command and the app:

    ```bash
    npm i -g @mrciphersmith/keryx@latest
    keryx app install --relaunch
    ```

2. Choose **Add Project…** (⌘O) and pick a folder.
3. If no model provider is connected, type `/connect` in the message box and sign in.
4. Ask for something: "Give me a short tour of this project".
5. When the agent wants to change a file or run a command, read the card and choose **Allow once** or **Reject**.

[Install and update](install.md) has the other ways to install, and [Work in a session](sessions.md) goes on from here.

## The window

| Part | What is there |
|---|---|
| Rail on the left | One tile per open project, **+** to add one, and **Schedules**, **Assistant** and **Settings** at the bottom |
| Tabs of the project | **Sessions** (⌘1), **Flows** (⌘2), **Reviews** (⌘3), **Metaproject** (⌘4) |
| Line under the tabs | What waits for you, such as "1 review waits for you · 1 flow is blocked". Click a part to go there. It is hidden when nothing waits |
| Middle | The chat, or the board of the tab you opened |
| Strip on the right | The [side panel](side-panel.md): Session, Code, Terminal, Browser, Folios, GitHub |
| Title bar | The project menu, sharing, the [Run menu](sessions.md#run-keryx-commands-from-the-title-bar) and **Commands** (⌘K) |

## What you can do

| I want to | Page |
|---|---|
| Install, update or remove the app, or choose which `keryx` it runs | [Install and update](install.md) |
| Open a local or SSH project, talk to the agent, manage sessions | [Work in a session](sessions.md) |
| Understand what the agent asks and why | [Approvals and questions](approvals.md) |
| See changes, terminals and the state of a session; comment on a diff | [Side panel and changes](side-panel.md) |
| Have the agent open, click through and test my web app | [Test in the built-in browser](browser.md) |
| Get a report or a plan as a page I can save or share | [Folios](../guides/desktop-folios.md) |
| Connect GitHub and work with pull requests | [Pull requests](pull-requests.md) |
| Review pull requests, by hand or on a schedule | [Reviews](reviews.md) |
| Follow planned work, or start it from an issue | [Flows and issues](flows-and-issues.md) |
| Explore the code graph, the wiki and the specs | [Metaproject explorer](../guides/desktop-metaproject.md) |
| Run a prompt on a timer and read its reports | [Schedules](schedules.md) |
| Run several projects from one chat, or answer from a phone | [Assistant and Telegram](assistant-and-telegram.md) |
| Dictate messages and hear replies | [Voice](voice.md) |
| Change the theme, models, accounts and defaults | [Settings](settings.md) |
| Fix a problem | [Troubleshooting](troubleshooting.md) |
| Build the app from source | [Develop the app](develop.md) |

## What needs what

| Feature | Needs |
|---|---|
| Chat, changes, terminal, metaproject | Only the app and a connected model provider |
| Pull requests, reviews, issues | GitHub CLI (`gh`) signed in, and a project with a GitHub.com remote |
| Full browser testing, video, **Save PDF** | Google Chrome installed |
| Flows | A project set up with `keryx init` |
| Sharing a session or a folio with a team | A [Team Hub](../team-hub.md) |
| Voice | Kesha Voice Kit, installed from Settings |
