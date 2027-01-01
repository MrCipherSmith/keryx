# Schedules

A scheduled task is a prompt that runs on a timer: a morning overview of your pull requests, a look at failed CI, a check of the docs against the code. **Schedules**, at the bottom of the rail, shows the tasks of every local project on this computer. Projects over SSH are not listed.

A task belongs to its project and runs without the app: the timer of your operating system starts `keryx`. The computer must be awake and you must be logged in.

![Schedules screen: two results under Waiting for you, and below them five tasks with their times, models and last reports](../images/desktop/schedules-list.png)

## Read the list

Each row shows when the task runs, its model, and the last run that had something to say. **New report** marks a report you have not opened in this app. Checks that found nothing since then are counted in one line. **Fix** instead of **Open** means the last run failed.

Click the text of a run to read its report. **Continue in chat** opens a new session of that project with the report named in the message box; nothing is sent until you send it. **Run history** lists the runs of all projects together.

![A report of the task pr-overview: a table of two pull requests, the reason of the red CI, and the buttons Continue in chat and Close](../images/desktop/schedules-report.png)

## Make a task

![Task editor with the Pull request overview template: the task text, the days and time, the model, and Where it runs set to In a project session with both permissions off](../images/desktop/schedules-editor.png)

1. Choose **New task**, and a template if one fits.
2. Write **What to do** as you would in a chat. Nobody answers questions during the run, so say what to do when something is unclear.
3. Choose the days and the time. **Several times** repeats the task inside a time window, for example every 10 minutes from 09:00 to 21:00. **Once** runs the task a single time on a date; its report stays in the list, and a new date runs it again. **Cron** takes any cron expression.
4. Choose the provider, the model and, where the model has levels, its reasoning effort. The price is shown when keryx knows it. **If it does not answer** names a second model, which then does the task from the start.
5. Choose where it runs. A new task runs in a session of the project and sends nothing to GitHub until you allow it. See [What a task may do](#what-a-task-may-do).
6. Choose **Test run**. Keryx shows everything that will be stored. After your yes the task is saved **paused** and runs once.
7. Read the report. **Turn on** starts the timer.

**Save** stores the task with its timer on, without a test run. Both ways end in the same card, and nothing is stored before you confirm it.

## Make a task in a chat

Describe the task to the agent in a session or to the assistant, in your own words. Or type `/schedule` and your idea, or choose **Discuss in chat** on the Schedules screen:

```text
/schedule every morning, tell me which pull requests wait for me
```

![A chat where the agent suggests the wording of a task and a table of its settings, and asks whether to open the editor](../images/desktop/schedules-discuss.png)

The agent suggests the wording and the settings as text. When you agree, the task editor opens with every field filled in. Nothing is stored yet: check the fields, change what you like, and choose **Test run** or **Save** as above. **Back to the discussion** returns to the same chat; the form keeps what you changed. When the agent sends a new version, it replaces the form. If you had edited the form, Keryx asks first: **Keep mine** leaves it as it is, **Open the new version** drops your changes.

![Task editor filled in from the discussion, with a note that nothing is stored yet and the button Back to the discussion](../images/desktop/schedules-from-chat.png)

![Question "Replace your changes?" with the buttons Keep mine and Open the new version](../images/desktop/schedules-replace.png){ width="520" }

The same works for a stored task: "make the overview run at 8". In the assistant chat, name the project. A request you send to the assistant from Telegram does not open the editor: repeat it in the app.

`/schedule` alone still opens the short form in the chat, and `/schedule` with flags still works as in the shell.

## Let a task work on code

![Task editor with Work on code chosen: three kinds of work are ticked and both permissions are off](../images/desktop/schedules-work.png)

Choose **Work on code** instead of **Write a report**, and what to work on: your open pull requests (conflicts, failed CI, review comments), the issues assigned to you, or the pull requests that ask for your review. When nothing is new, the model is not started. Otherwise the agent prepares fixes, each on its own local branch, and draft reviews. **Notes for the agent** are optional.

| Field | What it decides |
|---|---|
| **Repository** | Where the task looks for work, with your GitHub account |
| **Only issues with the label** | Narrows the issues assigned to you. Empty means all of them |
| **Items in one run** | How many pull requests and issues one run takes, 3 for a new task |
| **Stop work on one item after, minutes** | The time for one item, 30 for a new task |

**May do without asking me** is off for a new task. You can allow two things, for this task only:

| Permission | What the task may then do alone |
|---|---|
| **Push fixes to the branches of my own pull requests** | Push a fix to the branch of a pull request you opened |
| **Publish reviews as comments in my name** | Publish a finished review as a comment |

Everything else stays on your computer and is listed under **Waiting for you**, above the tasks. Choose **Review** to see the whole change or review and where it would go. Then push the fix, open the draft pull request or publish the review, or choose **Drop**. When the pull request has changed since, keryx says so and sends nothing.

![A finished fix for an issue: the explanation, the diff, and the buttons Drop, Decide later and Open a draft pull request](../images/desktop/schedules-result.png)

For a pull request of yours, the same window shows what would be pushed to its branch, and why:

![A finished fix for a pull request with failed CI: the reason, the branch, the commit message, the diff, and the buttons Drop, Decide later and Push the fix](../images/desktop/schedules-fix.png)

A task never merges, never pushes to the default branch, and never opens a pull request without you. Comments and issues are written by other people and the agent reads them, so read a change before you send it. More in [Let a schedule work on code](../guides/automate-work.md#let-a-schedule-work-on-code).

## What a task may do

**Where it runs** decides most of it:

- **In a project session**, the choice for a new task. Each run is a new session of the project in auto mode. It has what your own sessions there have: the settings, rules, skills, hooks, connected tools, folios, subagents, the network and the GitHub account selected for the project. It can change the project's files. Nobody is there to answer, so an action that would ask you even in auto mode is refused. You can open the session later and go on from there.
- **In a read-only sandbox**. The task only looks. It cannot change the project or a folio, and has only the access you give it in the form. Tasks made before Keryx had project sessions stay here until you change this field.

A task in a project session sends nothing to GitHub by itself. Under **May do without asking me** you can allow two things, for this task only:

| Permission | What the task may then do alone |
|---|---|
| **Push to branches and open pull requests** | Push to any branch but the default one, open pull requests and edit them |
| **Post comments, and reviews as comments, in my name** | Comment on pull requests and issues |

No permission lets a task merge, push to the default branch, approve, release or publish a package.

!!! warning "This is a check of the commands, not a wall"
    Keryx reads the commands the agent runs. A script that pushes, or a connected tool with its own token, is not seen. A task in a project session acts as you on this computer: use the sandbox for a task that reads text from strangers and does not need more.

Before the run Keryx checks that the project's GitHub account can see the repository. When it cannot, the agent is told so, and an empty list is not reported as "nothing there". A run that ended but could not do its task is marked **needs you**, not as done.

To keep a page up to date, name the folio in the task: "Update the folio `review-stats` with this week's numbers".

For a task in the sandbox:

| Field | What it decides |
|---|---|
| **Commands** | *Read the project only* refuses every command that would need your approval. The other two run commands in a sandbox that cannot change the project |
| **Network for commands** | None, only the sites you name, or all |
| **Read from GitHub** | Pull requests, issues or CI runs of the repositories you name, read with your GitHub account |
| **Stop a run after** | A run that takes longer is stopped. Keep it below the time between two runs: a run that is still going makes the next one skip |

## Start the model only when there is work

Turn on **Check first if there is work** and write a short script. It runs before the model. When it prints nothing, the model is not started and the run costs nothing. With **Start only for lines it has not printed before**, a condition that lasts starts the model once.

The script starts in an empty folder, outside the sandbox, as you and with your network. Because of that it may not name the project's own path: an agent can edit files there. Ask the remote instead:

```bash
gh pr list --repo owner/name --search "review-requested:@me" --json number,title \
  --jq '.[] | "#\(.number) \(.title)"'
```

When the script itself fails, the screen says so and shows its error. Keryx then still runs the model from time to time, so that a broken check does not hide work.

## Pause, change, remove

Open a task and change any field but its name and project. The card then shows only what changes, before and after. A paused task stays paused. **Test run** with unsaved changes saves them, turns the timer off and runs the task once.

**Pause**, **Run now** and **Remove** are in the same place. The reports of a removed task stay in the project, under `.metaproject/data/trigger/reports/`. GitHub digests and automatic reviews are listed too; their settings are changed with [`keryx schedule`](../cli-reference.md).
