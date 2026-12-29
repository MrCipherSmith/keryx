# Screen and keys

This page describes the full-screen interface of `keryx shell`: the parts of the
screen, the shortcuts, and what happens when you type while the agent works.

## The screen

![The full screen: header, transcript, message field and footer on the left, sidebar cards on the right](../images/shell/finished-turn.png)

| Part | What it shows |
|---|---|
| Header | Session title, short session id, model, tokens in (↑) and out (↓). |
| Transcript | Your messages, answers, tool calls and their output. Your latest message stays at the top while its answer scrolls. |
| Message field | Where you type. Menus and approval questions open right above it. |
| Footer | Tokens and time for the turn and the session, then the permission mode or the model. |
| Sidebar | Cards with the state of the session and the project. |

The sidebar cards:

| Card | Content |
|---|---|
| **Session** | Model, permission mode, tokens. |
| **Workspace** | Folder and git branch. |
| **Work** | Whether the agent is ready, busy or done, and its current plan. |
| **Reviews** | Managed reviews, and items that wait for a person. |
| **Ops** | The last governance report and triggers. |
| **Policy** | Routing, guards, rewind points and available tools. |
| **Remote** | Telegram and Team Hub connections of this session. |

Click a card for its details. `Ctrl+L` switches the sidebar between normal, wide
and a narrow rail with icons only.

## Keys

| Key | What it does |
|---|---|
| `Enter` | Send the message. |
| `Shift+Enter` or `Alt+Enter` | New line. |
| `/` | Open the command menu. `↑` and `↓` choose, `Enter` runs. |
| `Tab` or `→` | Accept the suggested next message. |
| `Esc` | Interrupt the running turn, or close the open menu or window. |
| `Ctrl+C` | Cancel the running turn. When nothing runs, press it twice within two seconds to leave. |
| `Ctrl+O` | Walk through the blocks of the transcript (see below). In an approval, scroll a long command. |
| `Ctrl+Q` | Go to the message queue. |
| `Ctrl+L` | Change the sidebar width. |
| `Ctrl+Shift+H` | Open the conversation history with search. |
| `F6` | Go to the decision that waits for you. |

### Folded blocks

Tool calls, their output, code and the model's reasoning are folded to one line.
Press `Ctrl+O`, move with `↑` and `↓`, then:

- `Enter` or `Space` opens or folds the block,
- `y` copies it,
- `Esc` goes back to the message field.

`/expand` opens the last output and `/copy` copies the newest block.

### Copying text

Select text with the mouse. The shell sends it to the clipboard through the
terminal (OSC 52), so it also works over SSH when your terminal allows it. In
`tmux`, turn on `set -g set-clipboard on`.

## Typing while the agent works

You do not have to wait. Write the next message and press `Enter`; the shell asks
where it goes:

![The menu "Main agent is busy" with the choices Main queue and Side-1](../images/shell/busy-choice.png)

| Choice | Result |
|---|---|
| **Main queue** | The message waits and runs after the current turn, in the same conversation. |
| **Side-1** | A read-only helper answers now, outside the main conversation. Good for a quick question. |

A queued message has three buttons:

![A queued message with the buttons Force, Edit and Delete](../images/shell/queue.png)

- **[Force]** interrupts the current turn and runs the message now.
- **[Edit]** moves it back to the message field.
- **[Delete]** removes it.

Click them, or press `Ctrl+Q` and use the arrow keys. `/queue` does the same as a
command. Slash commands typed during a turn are queued too, except `/new`,
`/clear` and `/resume`, which are refused until the turn ends.

## Questions from the agent

When a choice is yours, the agent asks and waits:

![A question with two options, one marked as recommended](../images/shell/question.png)

- `Enter` picks the highlighted option.
- `Tab` picks it and lets you add a reason.
- Or type your own answer.
- `Esc` cancels the question.

In the `auto` permission mode the agent takes the recommended option itself; see
[Who answers a question](../guides/permission-modes.md#who-answers-a-question).

## Background jobs

The agent can start long commands in the background: a dev server, a watch task.
`/tasks` lists them, `/tasks output <id>` shows the output and `/tasks kill <id>`
stops one. `/demote <id>` moves a running foreground command to the background, so
the turn can go on.

## Limits

- Themes and colours depend on your terminal. If symbols or keys look wrong, use
  `keryx shell --no-tui`.
- `Shift+Enter` needs a terminal that reports it. Where it sends the message
  instead, use `Alt+Enter`.
