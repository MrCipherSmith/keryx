# Approvals and questions

The agent asks before it does something that needs your decision. This page explains the cards it shows, how to answer them, and how to make it ask less or more.

## Allow or reject a request

A card appears above the message box and shows exactly what will run. A file change is a coloured diff with the name of each file:

![Approval card "Allow keryx to change 2 files?" with the diff of two files and the buttons Reject and Allow once](../images/desktop/approvals-edit.png)

A command is shown as it will run:

![Approval card "Allow keryx to run a command?" with the command bun test, a description and the buttons Reject and Allow once](../images/desktop/approvals-command.png)

- **Allow once** lets this one call run. **Reject** refuses it, and the agent is told.
- **Always allow** and **Always reject**, when offered, decide the same kind of request for the rest of this session.
- When part of the call is below the fold, the card says so. Read every box to its end, or show all, before Return approves.
- When a command deletes files or exchanges data with another host, the card says it in words, such as "Deletes build with everything inside.", and has no **Always allow**. These words come from reading the command: a script can do more than its command line shows.
- When there is a special reason to ask, the card names it: content from an untrusted source, credentials, a destructive call, publishing, the start of another agent, a hook, or a rule that always asks.

The card never takes the focus by itself, so keys you type in the message box do not answer it. Click its buttons, or move the focus into it: then Return allows once and Esc rejects.

You can use the browser, other views and other sessions while a card waits. The card stays in its own session; the marks in the session list, the line under the tabs and the menu bar icon say that something waits, and ⌘J goes there.

A request nobody answers within 30 minutes is denied, and the chat says why. Set `KERYX_ACP_PERMISSION_TIMEOUT_MS` in the app's environment to change the limit: milliseconds, or a time such as `90s`, `30m` or `2h`.

Some decisions are only yours, such as closing a review round or waiving a gate. They are a card with **No** and **Yes** in every permission mode.

## Answer a question

![Question card "What should a sold-out tree look like on the home page?" with three options, one marked Recommended, a field for an own answer and the buttons Decline and Answer](../images/desktop/approvals-question.png)

Pick an option, or write under **Or answer in your own words** when the question takes that, and choose **Answer**. **Decline** gives no answer, and the agent goes on without one. The option the agent recommends is marked. A question about something that cannot be undone opens in a dialog of its own, with nothing selected.

## Permission modes

The first chip under the message box sets how much the agent asks in this session. It is not saved as the project's default.

| Mode | What it does |
|---|---|
| **Ask** | Asks before every command, file write and other gated call |
| **Trust** | Runs gated calls without asking, except destructive ones, those that touch credentials, and other escalated ones |
| **Auto** | Runs every gated call without asking, except those that touch credentials. Questions for you are answered by the model, and the transcript says so |

The modes are the same as in `keryx shell`: see [Choose an approval mode](../guides/permission-modes.md). To limit what a command can reach whatever the mode, see [Run an agent without giving it your machine](../guides/contain-an-agent.md).

## Answer from somewhere else

- **From a phone:** share the session in Telegram, or let the assistant relay requests. See [Assistant and Telegram](assistant-and-telegram.md).
- **From the Team Hub:** [share the session](sessions.md#share-a-session-with-the-team-hub).

The first answer counts, wherever it was given, and the other copies of the request close.
