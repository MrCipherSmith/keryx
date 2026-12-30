# Troubleshooting Keryx Desktop

What to check when something does not work, and where the app keeps its files.

| What you see | What to do |
|---|---|
| "Keryx is damaged" or "cannot be opened" | macOS quarantined a downloaded copy. Run the `xattr` command in [From a downloaded dmg](install.md#from-a-downloaded-dmg) |
| "This keryx is too old for the app", or the status **Incompatible** | Update with `npm i -g @mrciphersmith/keryx@latest`, or choose **Bundled keryx** in **Settings → Desktop**. For a project over SSH, update `keryx` on the host and connect again |
| The status **Stopped** | `keryx` ended. Choose **Restart keryx** in the command palette (⌘K), then read the log below |
| The model call fails with a sign-in error | Run `keryx auth login <provider>`, or reconnect the account under **Add or manage…** in the model window under the message box. If you use an API key from `~/.zshrc`, quit and open the app |
| A message shows **No reply** | Choose **Retry**. See [When the model does not answer](sessions.md#when-the-model-does-not-answer) |
| A session cannot be opened | Another `keryx shell` holds it. Close it there first |
| "needs the Chromium browser engine" | Install Google Chrome, and check that **Settings → Desktop → Engine** is not **WebKit**. Open the project again |
| The pull request board is missing or empty | Check the account in **Project Settings**: it needs access to the repository, and the project needs a GitHub.com remote |
| "The selected CLI does not support GitHub accounts" | Choose **Bundled keryx** in **Settings → Desktop** and try again |
| Issues do not load | See [Recover a session or a missing board](../guides/desktop-issues.md#recover-a-session-an-interrupted-request-or-a-missing-board) |
| The graph is missing or stale | Choose **Rebuild graph**. See [Recover from common problems](../guides/desktop-metaproject.md#recover-from-common-problems) |
| Telegram does not answer | See the tables for [a shared session](../guides/desktop-telegram.md#troubleshooting) and for [the assistant](../guides/assistant-chat.md#troubleshooting) |
| An update failed | The old app is kept. Read `app-update.log`, or run `keryx app update` in a terminal |

## Where things are

| What | Path |
|---|---|
| App settings | `~/Library/Application Support/dev.keryx.desktop/settings.json` |
| Output of `keryx`, one file per window | `~/Library/Logs/dev.keryx.desktop/keryx-acp-<window>.log` |
| Log of updates | `~/Library/Logs/dev.keryx.desktop/app-update.log` |
| Sessions | The keryx session store, shared with `keryx shell` |
| Screenshots and videos of browser tests | `.keryx/browser/` in the project |
| Folios | `.keryx/folios/` in the project |

When you report a problem, add the versions from **Settings → Desktop → About** and the lines of the log around the failure. Read them first: a log can hold paths and names from your project.

## Limits

- macOS only. The app is a preview and is not notarized.
- One `keryx` process can hold a session at a time.
- For a project over SSH: the browser cannot start its dev server by itself, **Check UI changes** is off, and the assistant chat does not see the project.
- Telegram, and work the assistant does in projects, need the Mac awake and the app open.
