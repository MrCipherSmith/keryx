# Settings

`/settings` shows every setting of the shell in one window with its current value.
This page explains the window, the themes, and where each value is kept.

![The settings window with the groups Safety, Routing and Display and buttons for each value](../images/shell/settings.png)

`↑` and `↓` choose a setting, `←` and `→` a value, `Enter` applies it at once. The
mouse works too. In line mode `/settings` prints the same table with the command for
each row.

## Scope

The tag next to a value says how long it lasts:

| Tag | Meaning |
|---|---|
| `[session]` | Until this session ends. |
| `[saved]` | Kept for new sessions. |

## The settings

| Group | Setting | Command |
|---|---|---|
| Safety | Permission mode | `/mode` |
| Safety | Plan (read-only) | `/plan` |
| Safety | Turn guard | `/guard` |
| Safety | Edit guard (this project) | `/editguard` |
| Safety | Project rules check (this project) | `/projectctx` |
| Routing | Classifier routing | `/route` |
| Routing | Reasoning effort | `/reasoning` |
| Display | Reasoning display | `/think` |
| Display | Theme | `/theme` |
| External | External providers | `/external` |
| External | External agents | `/external-agents` |
| External | Telegram rendering | `/rendering` |
| External | Jev review profile | `/jevprofile` |
| Telegram | Mode, run limit, approval wait | `/remote-policy` |
| Telegram | Saved shell rules | `/permissions` |

The permission mode in this window is for the session. To make it the default of the
project, use `/mode trust save`.

## Themes

`/theme` opens a list with a live preview. Nothing changes until you press `Enter`.

![The theme list on the left and a preview of a conversation in the chosen colours on the right](../images/shell/theme-picker.png)

- Dark: `groknight` (default), `tokyonight`, `keryx`, `midnight`, `nord`, `ember`,
  `violet`.
- Light, marked with a sun: `grokday`, `paper`, `frost`, `sand`, `mint`.
- `auto` follows the background of the terminal.

`/theme nord` switches without the list. `NO_COLOR=1` turns colours off in line mode.

## Where values are saved

| Setting | Place |
|---|---|
| Provider, model, theme, guard, route, reasoning | your keryx configuration folder |
| Default permission mode | `permission-mode.json` there, one entry per project |
| Allowed commands | `permissions.json` there |
| Edit guard, project rules check | `.metaproject/tasks.config.json` in the project |

The folder, all files and the environment variables that override them:
[Configuration](../cli/configuration.md).
