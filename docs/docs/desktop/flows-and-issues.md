# Flows and issues

A flow is a planned piece of work with acceptance criteria, tasks and a journal, kept in the project under `.metaproject/flows/`. The **Flows** tab (⌘2) shows them all, and an issue on GitHub can become one. The project has to be set up with `keryx init`.

![Flows board: the Needs you list on top and the lanes Initializing, Ready, In progress, Implemented and Completing](../images/desktop/flows-board.png)

## Find what needs you

- **Needs you** above the lanes lists blocked flows first, then those whose next step is yours. The filter of the same name narrows the board to them.
- Each lane is one status. **Done** and **Closed** are folded. A blocked flow stays in its lane with a red badge; click the badge to see why and to unblock it.
- A card shows finished tasks, confirmed criteria, the owner and the pull request.
- ⌘F searches by title or number, and **List** shows the same as a table. The board follows changes on disk by itself.

## Work on a flow

![The panel of the flow "Free delivery from 100 euros": tasks and criteria counters, the description and the plan, with Work on this flow on top](../images/desktop/flows-flow.png)

Open a card to read its **Overview**, **Criteria**, **Tasks**, **Journal** and **Gates**.

- **Work on this flow** opens a session linked to the flow with a prompt that you send yourself. When the flow already has sessions, it asks whether to go on in one of them.
- **Actions** has **Freeze criteria**, **Start**, **Block** or **Unblock**, and **Next task**. The one step the flow waits for is also a filled button beside **Work on this flow**. An action that is not possible yet says why.
- **Tasks** is where you add a task, record an attempt and mark a task done.
- Commands with checks of their own, such as `complete` and `confirm`, are offered as text to copy into a terminal.

Each action runs `keryx flow …` in the project, so the result is the same as in a terminal. A closed flow is read-only, and `keryx flow reopen` opens it again. When a `flow.json` cannot be read, the panel says so and offers no actions until the file is repaired.

For the idea behind flows, see [Run a flow's tasks in lanes](../guides/flow-task-lanes.md) and the [CLI reference](../cli-reference.md).

## Discuss a new flow

![A discussion: the sessions on the left, the page of the draft with decisions and criteria in the centre with Create flow above it, and the chat on the right](../images/desktop/flows-draft.png)

**Discuss a new flow** opens a new chat with the first words of a prompt. Finish the sentence with your idea and send it.

- When the agent starts the draft, its page opens in the centre and the chat moves to the right. Drag the line between them to change the widths. In a narrow window the page opens over the chat, like any side panel.
- The page follows the talk and keeps your place in it. What the last answer changed is highlighted, and a choice the agent made for you is marked **assumption**.
- **Create flow** is available when nothing is missing. Until then the count of open questions stands beside it; hover over the button to see what is missing. The button creates the flow and freezes its criteria, and then becomes **Open flow**. The work does not start by itself.

If you close the page, open it again from **Folios** in the strip at the right edge. The steps of the discussion are in [Run a piece of work as a flow](../guides/run-a-flow.md#talk-an-idea-through-first).

## Start from a GitHub issue

![Issues board with an issue opened: its description and comments, and Create Flow and Open in session on each card](../images/desktop/flows-issue.png)

Open the board with **Open Issues board** in the **GitHub** group of the side panel, or **Open issues** in the command palette (⌘K). It starts with the open issues of the project's repository; other sources are the issues assigned to you, created by you or mentioning you, and a GitHub Project.

- **Open in session** starts a conversation about the issue.
- **Create Flow** has the agent prepare a flow with a plan and criteria. You check them, freeze the criteria and start the flow.
- In a GitHub Project, dragging a card changes its **Status** on GitHub, and **Undo** stays for 10 seconds.

[Work on a GitHub issue](../guides/desktop-issues.md) describes each step, GitHub Projects, and what to do when something fails.
