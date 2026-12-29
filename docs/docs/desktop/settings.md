# Settings

Open **Settings** at the bottom of the rail or press ⌘,. It has seven tabs. Close it with the button at the top right or Esc, and you are back where you were.

## Appearance

![Settings, Appearance tab: theme, light palette, font, code font, text size and conversation width](../images/desktop/settings-appearance.png)

| Setting | Choices |
|---|---|
| **Theme** | System, Light, Dark. **System** follows macOS |
| **Light palette** and **Dark palette** | One for each, kept separately. The dark ones include black palettes |
| **Font** | System, Rounded, Serif, Mono |
| **Code font** | SF Mono, Menlo, Monaco, Courier |
| **Text size** | Small, Default, Large, Larger |
| **Conversation width** | Narrow, Wide, Full |

![The same app in the dark theme](../images/desktop/settings-dark.png)

## Projects

The projects the app knows, local and over SSH. **Add Project…** opens a new one, **Project Settings** opens the settings of one project with its GitHub account, and you can rename a project in the list. **Remove from Keryx** takes it off the list and closes it; the folder and its sessions stay, and you can add it again.

## Sessions

- **Send a message with** Return (Shift+Return adds a line) or ⌘Return.
- **Archive idle sessions after** never, 2, 4, 7, 14 or 30 days. Four days is the default. Pinned and running sessions stay.

## Routing

![Settings, Routing tab: the switch Route each request by category, and the model tiers Strong, Middle and Light](../images/desktop/settings-routing.png)

- **Route each request by category** lets keryx pick the model for each request by what it is about. It is the same switch as `/route` in a session.
- **Model tiers** hold the models for heavy, normal and light work: **Strong**, **Middle** and **Light**. **Add model** picks a connected provider and a model; a tier can have several, in order of preference. An empty tier uses the session's model.
- **Use model tiers for tasks without an explicit routing rule** puts them to use. Turned off, the lists are kept for later.

**Save routing** makes them your defaults in every project. The approved routing settings of a project come first. Subagents use the tier they ask for, and **Middle** when they ask for none. `/routing` in a session opens the same settings, and `/routing status` shows what applies in the project.

The tab needs an open project.

### Several accounts of one provider

You can connect, for example, two ChatGPT subscriptions or two DeepSeek keys. Choose **Add or manage providers…** in the provider menu under the message box, then **Add another account**, and give it a name. Each account can be renamed, reconnected and disconnected. From a terminal, use `keryx providers add`, `keryx providers rename` and `keryx auth login --new`; see the [CLI reference](../cli-reference.md).

## Integrations

- **GitHub accounts**: **Connect account** and **Refresh accounts**. See [Connect GitHub](pull-requests.md#connect-github).
- **Assistant's Telegram bot**: its state, with a way to the **Assistant** tab.
- **Telegram**: the local service and the bot for [sharing sessions](assistant-and-telegram.md#share-one-session-in-telegram).
- **Voice**: what is installed for [dictation and reading aloud](voice.md).

## Assistant

The background process, its own Telegram bot, what starts it, its features, its models and what it may answer. See [Assistant and Telegram](assistant-and-telegram.md).

## Desktop

![Settings, Desktop tab: browser engine, sign-ins, which keryx to run, and the versions of the app and keryx](../images/desktop/settings-desktop.png)

| Setting | Choices |
|---|---|
| **Engine** of the browser panel | **Auto** uses Chromium when Google Chrome is installed; **Chromium**; **WebKit**, the built-in fallback. Applies to projects opened after the change |
| **Sign-ins** of the browser panel | **Shared** by all local projects, or **Per project** |
| **Which keryx to run** | See [Install and update](install.md#which-keryx-the-app-runs) |

**About** shows the versions of the app and of the `keryx` in this window.
