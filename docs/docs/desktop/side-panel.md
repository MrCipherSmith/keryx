# Side panel and changes

The strip at the right edge of the window opens a panel beside the chat: the state of the session, the changed files, terminals, a browser, folios and GitHub. This page covers the panel and the full-width view for reviewing changes.

| Group | What it shows |
|---|---|
| **Session** | Overview, subagents, tasks and schedules of the session. The badge counts what is running |
| **Code** | **Changes** and **Files** of the project. The badge counts changed files |
| **Terminal** (Ctrl+\`) | Terminal tabs of this session and of the project |
| **Browser** (⌘⇧B) | A browser you and the agent share: see [Test in the built-in browser](browser.md) |
| **Folios** | Pages the agent made: see [Folios](../guides/desktop-folios.md) |
| **GitHub** | Pull requests and issues, while the project has a [GitHub account](pull-requests.md#connect-github) |

Select the open group again to close the panel. It remembers the group and its tab. In a narrow window the panel opens over the chat.

## See the state of a session

![Session group, Overview tab: project, branch, commit, versions, provider, model, permission mode, token use and plan](../images/desktop/side-panel-session.png){ width="480" }

**Overview** shows the project and branch, the model and permission mode, how full the context is, and the tokens of the session, the last turn and the last model call. **Agents** lists subagents, **Tasks** background commands, and **Schedules** the scheduled tasks of this project, where the session supports them. The tasks of all projects are on the [Schedules screen](schedules.md).

## See what changed

![Code group, Changes tab: two changed files, the folded group Keryx service files, and the diff of src/lib/price.ts](../images/desktop/side-panel-changes.png){ width="480" }

**Changes** lists the files that differ from the last commit; click one to see its diff. Files under `.metaproject/` are folded into **Keryx service files**. **Files** browses the whole project.

## Use a terminal

**New terminal** opens a shell in the project. Terminals the agent starts and the output of its tasks are tabs there too. The agent can read the tabs of its own session and the project-wide ones, such as a **Run** command, and it types only into tabs of its own session.

## Review changes in full width

![Review changes: the file tree on the left, a unified diff of src/lib/price.ts in the middle, and the Affected column with the file that imports it](../images/desktop/review-changes.png)

Press **⌘⇧D**, or choose **Review changes** in the **Changes** tab or the command palette. The view takes the place of the chat; Esc closes it, and your draft stays as it was.

Choose what to compare:

- **Local**: the working copy against the last commit.
- **Branch**: your branch against the point where it left its upstream, or the remote's default branch when there is no upstream.
- **PR**: the linked open pull request against its base branch. When its head commit is not in your clone, **Fetch PR head** gets it. **differs from local HEAD** means that another commit is checked out here.

A base that cannot be used is disabled, and its tooltip says why.

- **F7** and **⇧F7** (or **⌥⌘↓** and **⌥⌘↑**) go to the next and previous change, in the order of the file tree.
- **Unified** and **Split** choose one column or two. **Split** needs at least 960 px for the diff; in less space the view says **Temporarily unified**.
- **Wrap** wraps long lines. **Authors** shows who last changed each line.
- **+?** beside an untracked file means that its lines were not counted, for example because it is very large. Its diff still opens.
- **Detach** moves the view into a window of its own, and **Reattach** brings it back. Comments you write there go to the project's message box.

### Comment or ask about lines

Select lines and write a comment. ⌘Return adds it to your next message, with the file and the lines. Or choose **Ask**: while a turn runs it is a side question, and in an idle session it starts a new turn.

### See what a change affects

The **Affected** column lists the files that import the shown file. With the [symbol layer](../guides/desktop-metaproject.md#enable-symbol-and-call-relationships) of the code graph on, it also lists the file's functions and who calls them. When the graph is old or missing, the column says so; **Rebuild graph** builds it.
