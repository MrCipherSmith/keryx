# Pull requests

Connect a GitHub account to the project, and the app shows its pull requests with their checks, discussion and the Keryx work on each. This page covers the boards and cards; [Reviews](reviews.md) covers reviewing.

## Connect GitHub

1. Open **Settings → Integrations** and choose **Connect account** under **GitHub**. Follow the sign-in prompt. Repeat for each account you want to use. **Refresh accounts** reads the list from GitHub CLI again.
2. Open a project with a GitHub.com remote. When asked **Choose a GitHub account**, pick one with access to the repository. **Later** asks again another time; **Continue without GitHub** does not.
3. The line under the message box shows the account as **GitHub · @login**. Select it, or **Project Settings** in the project menu, to change or disconnect the account.

The choice belongs to the project and is shared by its Git worktrees, so different projects can use different accounts without switching GitHub CLI. Reviews and the PR watcher use it too. A GitHub account does not change the model provider or the author of your commits.

## See what waits for you

![GitHub group of the side panel: pull requests grouped as Waiting on you, Yours and Others, with their checks and review state](../images/desktop/review-github-panel.png){ width="480" }

The **GitHub** group of the side panel has short lists of pull requests and issues. What belongs to the session you are in is pinned on top. **Open PR board** opens the full board:

![Pull request board with the columns Draft, Waiting for review, Changes requested and Approved](../images/desktop/review-pull-requests.png)

- The columns follow the state on GitHub only. **Board** and **List** show the same pull requests.
- **Requested from me**, **Mine**, **CI failed** and **Needs attention** are one-click filters. **Filters** combines author, assignee, requested reviewer (a person or a team), review decision, state and CI. The state filter also brings merged and closed ones.
- Search takes a title or a `#number`.
- The board starts with all open pull requests, with drafts and those from forks. When the project has several GitHub.com remotes, choose the base repository.
- **Refresh** reads GitHub again. The board says when it last did, and when a list is partial.

## Read a pull request

![A pull request opened from the board: description, conversation and a code thread, with View review result on top](../images/desktop/review-pull-request.png)

Open a card to read the description, the conversation, the submitted reviews and the code threads under **Discussion**, and the CI runs of its latest commit under **Checks**. **Mark N as read** clears the unread marks. To reply, follow a link to GitHub. **Automation** sets [scheduled reviews](reviews.md#review-automatically).

A pull request linked from a session opens in the same way, in a window over the chat. There, **Mention in chat** puts its link into your message, **Copy link** copies it, and the arrow buttons go to the next item of the list it came from. Esc closes the window.

## Start work from a card

The work row of each card connects the pull request with Keryx:

| Slot | What it does |
|---|---|
| **Run review**, or **Review · …** | Starts a [review](reviews.md), or opens the one there is with its state |
| **Create Flow**, or **Flow #N** | Opens the session of the pull request with a prompt, not sent yet, to create a [flow](flows-and-issues.md) for it, or opens the linked flow |
| **Open in session**, or **Session** | Starts a session bound to the pull request, or opens the one there is |

When a new flow appears within 15 minutes of **Create Flow**, the row asks **Link Flow #N** or **Dismiss**. Only **Link** connects them. When several flows are linked, an open one is shown first. A closed flow is never picked for work.

**Subscribe** follows the activity of one pull request through the [PR watcher](reviews.md#watch-pull-requests-while-the-app-is-closed). **Follow review** [keeps your review current](reviews.md#keep-your-review-current).
