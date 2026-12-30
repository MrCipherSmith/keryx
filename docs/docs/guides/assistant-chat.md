# Use the assistant chat in Desktop

The assistant chat is one conversation that sits above your projects. You ask it what is running, and you ask it to pass a message to a project's session. It runs in Keryx Desktop, and Telegram is optional: approvals it needs can also reach you there through the assistant's own bot.

The chat needs a bundled keryx new enough to know the `assistant` profile. If yours is older, the chat shows **Update keryx** and a **Check again** action.

## Start without Telegram

You need Keryx Desktop and a connected model provider. No bot and no background process are needed.

1. Open **Assistant** at the bottom of the sidebar.
2. Pick a provider and a model under the message field, if none is chosen yet.
3. Ask something, for example "Which projects do you see?"
4. Type `@` to name a project, then say what to do there: "@billing rerun the tests". The chat shows a card before it opens a new session in a project.

Questions and approvals appear as cards in the chat. To get them on your phone as well, set up [the assistant's own bot](#telegram-the-assistants-own-bot).

![Assistant chat: an answer about open sessions, then a card "Open a new session in orchard and send this?" with No and Yes, and the Status panel on the right](../images/desktop/assistant-request.png)

## What the assistant chat is

- One chat per app, not per project. It is never listed as a project.
- It runs `keryx acp --profile assistant` in its own process, apart from your project sessions.
- Its workspace is `~/.keryx/assistant`. Keryx creates it when it is missing. The chat's shell and file tools start there.
- It has its own model setting, kept apart from the model `keryx shell` uses (see [Choose the chat's model](#choose-the-chats-model)).

To open it, use any of these:

- the **Assistant** item at the bottom of the sidebar (it shows the Keryx mark);
- **Assistant** under **Go to** in the command palette;
- the **Assistant** button in the footer of the welcome screen.

Switching projects keeps the same chat, the same transcript, a running turn and a waiting approval card.

## What it can do

The chat can see your projects and your live sessions, and it can send text to a project session. It also has the full shell tool roster, including shell commands and file edits, under the session's permission mode.

| Tool | What it does | Asks you first |
| --- | --- | --- |
| `projects_list` | Lists the projects keryx and Keryx Desktop know (see [Which projects it sees](#which-projects-it-sees)). | No |
| `sessions_list` | Lists live sessions, with the sources it covers. | No |
| `project_session_send` | Sends text to a session of one project. | Yes, under the session's permission mode |
| `project_session_set_model` | Switches the model of a project session the chat sent work to, between turns. | Yes, under the session's permission mode |
| `project_session_ask` | Asks a project's open session a question on its Side path and returns the answer with the session's state (busy, how long its turn has run, its last tool, its queue, waiting cards). Never starts, stops or queues anything. | No |
| `project_session_stop` | Stops the running turn of a project's open session, as Stop does (its queue is paused), or with `thenSend` as Send now does (the text goes next; a paused queue stays paused). | Yes, a card in every mode |
| `project_requests_list` | Lists the pending requests of the project sessions the chat sent work to, with each question's options and whether the chat may answer it. | No |
| `project_request_answer` | Answers one of those requests. | See [Sessions the assistant drives](#sessions-the-assistant-drives) |
| `keryx_query` | Runs one read-only keryx command in a project's folder and returns its output (see [Reading a project](#reading-a-project)). | No |
| `project_flow_start` | Starts a new flow in a project (`keryx flow init --title <title>`). | Yes, a card in every mode |
| `project_flow_block` | Marks a project's flow blocked with a reason (`keryx flow block <id> --reason <why>`). | Yes, a card in every mode |
| `project_gdgraph_build` | Rebuilds a project's code graph (`keryx gdgraph build`). | Yes, a card in every mode |
| `schedule_pause`, `schedule_resume`, `schedule_run` | Pause, resume or run now a schedule of a project. | Yes, a card in every mode |

The shell tools follow the permission mode of the chat session:

- **ask** asks for each action outside the workspace and each change to project files.
- **trust** lifts approval for non-destructive actions.
- **auto** lifts approval for all of them.

The chat starts in **trust** in Keryx Desktop. A mode you pick is remembered for the next time. A turn that holds untrusted content, such as one after `sessions_list` or after a command the chat ran, still asks.

The chat can act outside its workspace, so choose the mode with that in mind. See [Permission modes](../desktop/approvals.md#permission-modes).

Session names come from other processes, so `sessions_list` results are treated as untrusted. After the chat calls `sessions_list` in a turn, every tool that is not read-only asks you again for the rest of that turn, even in **trust** and **auto**. This includes `project_session_send`.

The same holds for all other text that neither you nor keryx wrote: what a command printed, what a file says, the output and errors of a project's commands, a session's reply or side answer, a web page, a subagent's report. If an instruction is hidden in that text and the model follows it, the send, stop or answer it asks for waits for your card. The limits:

- After the chat's own commands and files, a read-only shell command still runs without asking. So does a routine one that **trust** always allows.
- Your own project list (`projects_list`) is not treated as untrusted.
- When a project's request starts the turn, the chat may take a quick look (a file, a folder, a read-only command) and then answer that request itself, if it is one the assistant may answer. Text it read in that look can steer the answer, and no card is shown. Dangerous requests always wait for you.
- A message you forward to the assistant in Telegram counts as somebody else's text for the turn it starts. What you write yourself is a separate message and a separate turn.
- The rule covers the turn in which the text was read, not later turns.
- In **auto**, some review cards are still answered for you.

### Reading a project

The chat's own folder is its workspace (`~/.keryx/assistant`), not a project. To read a project's keryx state it calls `keryx_query` with the project and the words after `keryx`. Only these commands run, and only with the options listed for each:

- `flow list`, `flow status [<id>]`, `flow next <id>`, `review status <id>`
- `gdgraph affected <file>`, `gdgraph context`, `gdgraph find`, `gdgraph symbol`, `gdgraph path`, `gdgraph query cycles|orphans --json`
- `wiki ask <question>` (local search, no model), `wiki status`, `memory search <query>`
- `test related <file>`, `health status|gate|sources|trend`, `governance show`
- `schedule list`, `schedule show <name>`, `assistant pending`, `assistant spend` (what was spent on this machine, whichever project is named), `commands`, `openspec list|show|search`, `--version`

Anything else is refused before it runs: other commands (`update`, `governance report`, `health run`, `gdgraph build`, any `ctx` command), other options, words with shell syntax or control characters, and paths outside the project, including a path that leaves it through a link. The words given after the options are reordered so the question or path comes first (`wiki ask --k 5 "…"` asks the question, not "5"). Each listed command was checked to write nothing in the project and to call no network and no model. The command runs without a shell, in the project's real folder, with only a short list of environment variables passed on (`PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TMPDIR`, `TERM`, `SHELL`, `XDG_*`, and `KERYX_*` settings not named like a token, key, secret or password), for at most 60 seconds. When it runs over time or the turn is stopped, everything it started is stopped with it. The output is cut at about 16 KB with a note saying how much was left out and that the rest cannot be fetched, so the model narrows the query instead of re-running it. It is the project's own text, so it is treated as untrusted: after it, every tool call that is not read-only asks you for the rest of the turn.

Changes go through cards. `project_flow_start`, `project_flow_block`, `project_gdgraph_build` and the schedule cards show you the exact command and the project, and run only after your yes, in every permission mode. The `project_gdgraph_build` card also tells you that the build may run the project's own graph runner (`.metaproject/core/gdgraph/cli.ts`), which is the project's code. `schedule_run` starts an agent turn that spends model money, so Auto mode never answers its card either.

The other tools the shell roster binds to a folder take a `project` in this chat and act on that project: every operator card (`review_*`, `flow_confirm`, `flow_complete_exceptions`, `flow_close`, `flow_reopen`, `external_apply`, `learn_*`, `schedule_*`), `schedule_create`, `schedule_edit` and `schedule_list`. A call that names no project, or one keryx and Keryx Desktop do not know, is refused before you are asked. If the project resolves to a different folder between the approval you were shown and the run, the run is refused. `search_code` is not offered in this chat: it writes search logs into the folder it searches; use `keryx_query` instead.

### Output budget of a turn

Everything `keryx_query`, `projects_list`, `sessions_list` and `project_requests_list` return in one turn counts against a budget of 120 KB. Output past it is cut, and once the budget is spent these tools return "budget spent — answer with what you have" without running, so one turn cannot grow into millions of tokens. Set it with `KERYX_ASSISTANT_TURN_OUTPUT_KB` (16 to 1024) in the environment of the app.

Each list returns at most 25 rows and 16 KB, with `total`, `shown` and `truncated`. `projects_list` and `sessions_list` take a `filter`. `project_requests_list` clips each request's detail to 300 characters (`detailTruncated`); call it with a `requestId` to get that request whole.

### Which projects it sees

`projects_list` and `project_session_send` work on two lists, merged by folder:

- the projects keryx registered on this machine (`keryx projects`);
- the local projects Keryx Desktop knows: the ones you opened lately and the ones saved with a configuration, minus those you removed. Desktop tells the chat this list when the chat starts and again each time it changes. A project does not need to be set up with keryx to be listed or sent to.

Each project in the list says where it comes from (`registered`, `desktop`) and whether its folder is set up with keryx (`initialized`). A project whose folder no longer exists is left out, and the list says how many were left out (`missingFolders`). The registry file is not changed: `keryx projects` still shows those entries.

Projects Desktop opens over SSH are not listed. Their keryx runs on the remote host, which a send from the chat cannot reach.

`sessions_list` looks for live sessions in the same projects: the registered ones, the address book's and Desktop's. For a project Desktop knows that is not set up with keryx, it reads only the session leases keryx keeps in its own data folder (source `session-lease`), not bus presence, so it never opens that project's folder. Before Desktop states its list in a chat, the copy kept for the address book is used.

### Name a project with `@`

Type `@` in the message field. The list shows your projects, the requests that wait for you and the running sessions; keep typing to filter by handle or name. Up and Down move, Enter, Tab or a click picks, Esc closes.

- A project or a session inserts its `@handle`. A request opens its details.
- A handle is the project's name in lowercase, or `parent/name` when two projects share a name.
- The list comes from the project address book: every keryx project on this machine, meaning a folder that holds `.metaproject/index.md` and that keryx or Desktop knows. `keryx assistant projects` prints it, and `keryx assistant projects --refresh` builds it again.
- A new session in a project opens after you confirm a card. The exception is work you ask for in Telegram yourself with the chat in **trust** or **auto**: your message is the instruction, and the session opens without one. Once the chat has read outside text in that turn, the card is back.

The address book is on by default. Turn it off under [Features](#features).

### Replies from project sessions

When the chat sends text to a project session with `project_session_send`, Desktop follows the turn that text starts. At its end, the session's final reply comes back to the assistant as a follow-up turn, and the assistant passes it on to you in the chat (and in Telegram, when it is mirrored there). A turn that failed, was stopped or was closed comes back as a short note instead of silence. The reply is handled as untrusted data, so the follow-up turn is subject to the rule above. This needs Keryx Desktop to be running.

#### One card when a session finishes

With **One Telegram card when a session finishes** on ([Features](#features), on by default), the end of such a turn is a card in the assistant's topic, with a link to the session's own topic when the session is shared in Telegram. For work you started in Desktop it stands in for the chat's own words in Telegram. For work you asked for in Telegram the assistant also answers you, in the assistant's topic where you asked.

- **What it says.** How the turn ended (Done, Failed, Stopped, Closed before it answered), the project and what the session was asked to do, and the first 500 characters of the session's final message, with its formatting and line breaks. Links in it are made unclickable, file names are shown as code, and secrets are masked, as in schedule notifications, and the project and home folders are written short. The chat in Keryx Desktop still gets the reply and comments on it there.
- **Continue** puts a fixed line into the assistant chat, which then sends "Continue." to that session. Nothing of the session's message goes into it. If the chat is not open, the card says so and stays open. The text can reach only that session: when the project shows another one in Keryx Desktop, nothing is sent, and the card changes from "Continued" to "Not continued" with the name of the session that is open. A Keryx Desktop that cannot check this is sent nothing either.
- **Dismiss** closes the card and does nothing else.
- **Where to answer.** For a session that answered, the card is in Telegram only: the chat in Keryx Desktop already shows the reply and asks nothing. For a turn that failed, was stopped or was closed, the same card shows in the chat too; the first answer wins, and the Telegram message then says what was chosen and where. A second press is refused with that text. In Desktop, **Decline** only hides the card there.
- **When it closes by itself.** After a day, or when the same session finishes again: only its newest result can be continued.

A card written while the background assistant is off is posted when it starts, up to a day later. If the assistant is killed in the instant between Telegram taking the message and the assistant noting it, the card can be posted twice. If the assistant chat's own process restarts while the session is still working, the chat reads the result from the session's own files once the turn is over: you get the card and the chat tells you. A turn whose session was closed before it finished is reported as closed.

### Sessions the assistant drives

- **Mode.** A new session the chat opens with `project_session_send` starts in the chat's own mode: **trust** by default, **ask** when you switched the chat to ask. Work you ask for in Telegram gets **trust** at most, also from a chat in auto. The chat that runs in the background keeps the mode you chose last over a restart. A session that is already open keeps its own mode; the chat never changes it.
- **Model.** A new session runs on a model the chat names in the call (`model`, for example `openai-codex/gpt-6.1-terra`). Without one it runs on the saved default model, the provider and model a project session's model menu (or `keryx shell`'s `/model`) last saved, so a project you keep on a local model stays on it. Only when no default is saved does it run on the chat's own model. keryx has no per-project model setting: that saved default is one for all projects. This switch is for that session only: the default for the sessions you open yourself does not change. If the project cannot run that model (its provider is not connected there, for example), the session runs on the project's default model, the text is still sent, and the chat is told which model the session runs on and why. A session that is already open keeps its own model.
- **Asking a busy session.** To learn what a project session is doing, the chat calls `project_session_ask` instead of sending a text that would only wait in the session's queue. The session's Side path answers it at once, from that session's recent conversation, with no tools; the session's turn goes on, nothing is queued, and an idle session answers too. The result also carries the session's state: whether a turn runs and for how long, the last tool it called, how many messages wait in its queue and whether the queue is paused, and whether it waits on a card. Only a project already open in Keryx Desktop can be asked: Desktop does not open or bring forward a project for it. The answer is the session's model's text, so the chat treats it as data. A send that ends up queued says so and points the chat at this tool and the next.
- **Stopping a session.** `project_session_stop` stops a project session's running turn. Without a text it is Desktop's Stop: the turn ends and the session's queue is paused until you resume it. With `thenSend` it is Send now: the turn ends and the text goes next, before anything already queued; a queue you paused stays paused, so only that text goes and the rest keeps waiting for your resume. The card always names the session: the one the assistant gives, or, when it gives none, the only session of that project it sent work to (with none or several it must name one). Every stop shows you a card first, in every permission mode and in Telegram too; nothing is stopped until you confirm it, and only the project, session and text on the card are acted on. A session with no turn running is not stopped (its text, if any, is sent as a send would be). The result says whether a turn was stopped and how the queue is left. Like an ask, it reaches only a project open in Desktop.
- **Changing a session's model.** Ask the chat to put a session it sent work to on another model, and it calls `project_session_set_model` with a `provider/model` value (and the session's id when it sent work to more than one session of that project). Desktop switches that session only; the saved default model does not change, and the session's transcript shows "Model set to <model> by the assistant." It needs a Keryx Desktop that supports it; an older one is told it is too old, and nothing is sent. It works only between turns: while the session runs a turn or a command, has a queued prompt, or waits on a question or permission card, nothing changes and the chat is told why. If the project cannot run that model, the session keeps its model. The change asks for approval as a send does.
- **One new session.** When Desktop opens a project for a send that asks for a new session, the empty session the project window opened on start is the one that takes the text, so a send leaves one new session, not an empty one beside it. Desktop takes it only while it is untouched: nothing said, typed or queued in it, and no mode or model you picked for it. While the send prepares it, its composer waits ("The assistant is starting a task in this session…"). If something starts in it meanwhile, the text goes to a new session of its own; it never lands in a conversation you are having.
- **Their requests come to the assistant.** While the chat waits for the reply of a task it sent, a permission request or question that session raises comes to the chat as a turn of its own, marked "<project> asks for permission" or "<project> asks a question". The request text is untrusted data.
- **You can answer them in the chat.** A request that only you may answer shows as a card above the chat's message box, the same card as under Pending requests in the Status panel: **Allow once** and **Reject** for a permission, and a click opens the full text and a question's options. A request the assistant may answer itself shows there only when its turn is over and the request still waits.
- **The assistant answers what it may.** It answers with `project_request_answer`: `allow` or `deny` a permission; a question with `option` (the option's id, its exact label or its number) or, only when the question takes your own words, `text`; `deny` cancels a question. The result names the option it chose. In such a turn this tool, `project_requests_list` and read-only shell commands (`ls`, `git status`, `git log`, `keryx flow status` and the like, by the same fail-closed rule) run without asking you again in **trust** and **auto**; in **ask** mode the answer asks you first. It asks you as well once the same turn read other untrusted content (for example `sessions_list`), and its approval card names the request it answers. The assistant is told to answer from the options it was given, or to ask you, rather than investigate. The first answer wins: you can answer the same request earlier in Desktop's Status panel or in Telegram.
- **A question you already see is not asked twice.** A question handed to the chat is already shown to you with its options, so the chat is told not to raise it again with its own `ask_user`. If it does anyway (the same question, whitespace and case aside, or the same option labels), keryx opens no second card: the chat's `ask_user` returns that the question is already in front of you, naming the project session and request id, and the chat waits for your answer. Other `ask_user` questions are unaffected.
- **See what waits.** `project_requests_list` lists the pending requests of every session the chat sent work to, queued texts included: request id, project, session, kind, the question and its numbered options (id, label, recommended), whether it takes own words, and `mayAnswer` (with the reason when it is `false`).
- **Your answer, relayed.** When you tell the chat the answer to a request it may not answer itself, it calls `project_request_answer` with it and Desktop shows you a card: "Answer <id: label> to <request>?", with the option's description and the request's full text below. A request too long to show whole can only be denied this way; answer it in Desktop's Status panel instead. Telegram shows the same card text. The card always asks, in **trust** and **auto** too, and cannot be allowed for good. Allowed, the answer is recorded as yours ("confirmed in the assistant chat"); denied, nothing is answered.
- **A send behind a card.** `project_session_send` to a project whose session it would go to (the one the chat last sent to there) waits on a question or permission card sends nothing: the result is `sent: false, queued: false` with the pending requests, and the chat is told to answer the card. With `force: true` the text goes into the session's queue anyway. A send that opens a new session is not held back, and neither is a send held by another session's card.
- **What stays yours.** The assistant may allow a shell command only when keryx reads it as ordinary project work: an explicit list of `keryx` commands that only read or rebuild local indexes (`status`, `doctor`, `version`, `gdgraph build|context|query|affected`, `wiki status|index`, `health run|status`, `ctx rg|read|diff`, `flow status|list`, `test context`; `keryx update`, `orient install-hook`, `test analyze` and any other verb are yours), `bun test`, `bun install`/`npm ci` without package names, `git status`, `diff`, `log`, `add`, `commit`, `fetch`, `pull`, and read-only file tools; reads of GitHub and GitLab (`gh pr list`, `gh pr view`, `gh run list`, `gh search`, a `gh api` GET), build and test tools (`go test`, `make build`, `pytest`, `swift test`, `gradle test`, `ruff check` and the like), `docker ps` and `logs`, and programs that only print (`echo`, `date`). Comments, merges and anything else that changes GitHub are yours. So are CI variables, another host, extensions and aliases of `gh`. The rule is fail-closed, and it checks options as well as commands: each allowed program has a short list of options, and any other option makes the command yours (for example `rg --pre`, `git fetch --upload-pack`, `git log --output`, `sort -o`, `tsc --outFile`).
- **Package scripts.** `bun run <name>`, `npm test` and the like are allowed only when `<name>` is a script in the project's `package.json` whose own command (and its `pre`/`post` scripts) passes the same rule. `run` of a file, `install <package>` and a script after a `cd` are yours. `cd` is allowed only into one folder inside the project. `git fetch`/`pull` only from no remote or a remote the repository already has.
- **Edits that decide what runs.** The assistant may allow ordinary source and test edits, but an edit to `.git/`, a hook folder (`.husky`), any `package.json`, `build.rs`, `.cargo/config*`, `.npmrc`, `bunfig.toml` or similar is yours, because the next test or build it allows would run it. So is an edit to agent and editor configuration: anything under `.claude/`, `.codex/` or `.cursor/`, `.vscode/tasks.json`, `settings.json` and `launch.json`, `.envrc`, `.mcp.json`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, and keryx's own `.metaproject/*.json` and `.metaproject/hooks/`, because they steer or run later sessions. Running the tests still runs the project's own code; that is the price of letting the assistant run tests. Everything else is yours to answer: deleting or overwriting files (`rm`, `mv`, `cp`, `truncate`, `dd`, `>` redirection), any `git push`, history rewrites and `git checkout`/`restore`/`stash drop`, anything forced (`-f`, `--force`), commands wrapped in `sh -c`, `eval`, `env`, `xargs` or an interpreter's inline code, quoted, escaped or `$`-built command words, network tools, and paths outside the project (absolute, `~`, `..`, or a path that leaves it through a link: every path is placed on disk, and one keryx cannot place is yours). Reads outside the project, calls keryx cannot place and the assistant's own requests are yours too. The tool refuses such a request and names why, and the assistant tells you to answer it. A rights file that sets a class to `never` also keeps it yours.
- **Cut requests.** A request whose text was cut before the assistant saw all of it (very long arguments or questions) may only be denied by the assistant, never allowed.
- **The session checks again.** The project session judges an answer the assistant wrote by the same rule. If it refuses the answer, it raises the request again for you only: your card and the Telegram buttons come back, and the assistant cannot answer it a second time.
- **Only the task's own requests.** A request is the chat's only when it comes from the project the chat sent to and its task is the chat's text, matched whole and at least 20 characters long (or, when the row's task was cut, its first 40 characters or more). A request raised by a turn you typed into that session yourself is not handed to the assistant as a turn, and a short send such as "run the tests" leaves its requests with you. `project_requests_list` shows it with `mayAnswer: false`; it stays yours unless you confirm the chat's relay.
- **A wait that runs out.** In a turn keryx starts by itself (a project's request or reply) or one a Telegram message started, an approval or question nobody answers is denied after 5 minutes, so one unanswered card does not hold the chat for hours. The chat shows a note ("Permission for … was not answered within 5 min, so it was denied."), the session's topic in Telegram gets it too, and keryx's stderr logs it. A question is declined the same way ("The question … was not answered within …"). In a turn you typed in the app a question waits for you without a limit. A permission request that nobody answers there, or in a turn of a project session open in Keryx Desktop, is denied after 30 minutes. Set the wait with `KERYX_ASSISTANT_PERMISSION_WAIT_SEC` (seconds, held to 1 s … 24 h) in the environment of the app; a wait under a minute is shown in seconds ("within 30 s"). Only the card that waited is closed: other open cards of the same turn stay.
- **What it needs.** A session hands its requests on only while the background assistant runs with Telegram set up and **Send requests from app sessions to Telegram** is on. Otherwise the session asks you on its own card, as before. A text that went into a busy session's queue is remembered: the requests of the turn it starts are the chat's, told apart from the turn it waited behind by the turn's task.

## Send a message to a project

1. Ask the chat to tell a project something, for example "Tell the billing project to rerun its tests."
2. Desktop shows an approval card worded as a send to a project ("send a message to a project?"). Read the text and the project, then allow or deny.
3. After you allow, Desktop opens that project's window, or brings it forward if it is open, and submits the text to the project's session.
4. The text appears on that session's user row with the mark **From the assistant**. It stays marked after a reload. It never sets the session's title.

If you deny the approval, or the project cannot be opened, nothing is sent and the chat gets an error that names the cause.

### What the chat reports back

| Outcome | What it means |
| --- | --- |
| Sent | The session took the text as a prompt at once. |
| Queued | The session was busy (a turn, a command such as `/compact`, or a load). The text waits in that session's queue and goes out when the session is free. |
| Queued into a paused queue | The queue of that project is paused. The text is sent only when you resume that project's queue. The chat is told so. |
| Not sent, with a reason | The reason starts with one of `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`, `cancelled`, `closed` or `timeout`. Each one means nothing was sent. |
| Unknown | The text may or may not have reached a session. The chat is told to check `sessions_list` before it sends again. |

### How long it waits

- Desktop gives a project 30 seconds to open or come forward. If it does not, the send fails with `open-failed` and nothing is queued.
- Desktop then waits 45 seconds for the project's session to take the text, and answers `timeout` if it does not.
- A client states this 75 second bound to keryx when the chat starts. Keryx waits that long plus 5 seconds. If no bound is stated, keryx waits 60 seconds.
- Up to 16 sends can wait for one project window. More than that is answered `queue-full`.

### A late answer

Sometimes Desktop answers after keryx stopped waiting, or after you stopped the turn. The result is not dropped. The chat shows a system note: the session the text reached after all, why nothing was sent, or that the outcome stays unknown. The note is for you. The model does not see it. It is also written to keryx's stderr.

## Start a new chat

Use **New chat** in the chat header.

- If the chat has messages, Desktop asks "Start a new chat?" Choose **Start new chat** to go on.
- If the chat is empty, it starts without asking.
- While the chat [runs in the background](#run-the-chat-in-the-background) there is one chat, shared with Telegram. **New chat** then keeps it on screen and says so.
- Messages still waiting in the composer queue move to the new chat, paused. Choose **Resume** on the queue to send them in order, **Send now** to send one first, or delete them.

## Use the chat from one window at a time

The chat is a singleton. The window that opens it takes it over. Another window that shows the chat says it is open elsewhere and offers **Use here**.

- **Use here** takes the chat back on the same session. It starts no new process.
- The window that lost the chat keeps its composer queue and sends none of it.
- When a window gets the chat back (**Use here**, Restart, or opening the view again), the queue comes back paused. Resume it, or send one item now.

If the agent process exits, the view shows the error and a **Restart** action that starts one new process.

## Answer approvals

An approval from the assistant chat appears as a card above the chat's message box. It does not take focus: click a button, or move focus into the card, where Esc denies and Enter allows once. When the background assistant process is running and its Telegram loop is active, the same approval is also posted to the assistant's topic in Telegram. You can answer in either place. The first answer wins, and Telegram then shows the answered state.

A request from a project session reaches Telegram later than Desktop, because the model writes its suggested answer first. In the 0.7.0 release check this took 17 to 19 seconds. The chat's own questions and approvals are posted without that wait.

- There is no deadline by default (`deadlineSeconds` 0): the request stays answerable in Telegram until you answer it there or in the chat, or the session settles it (a cancel, the end of the turn). If the session process dies, the assistant closes the request and takes the buttons away.
- You can set a deadline with `keryx assistant config set deadlineSeconds <seconds>` (at most 3600; 0 removes it). When it runs out, the Telegram message shows "Expired" without buttons, and the chat card stays the only place to answer. The deadline never allows or denies anything.
- A closed request is cut to one line in Telegram: project, request and outcome, with no buttons. This also happens when a session settles it on its own card or cancels it.
- If the assistant process is stopped, or its Telegram bot is not set up, only the chat card is used.
- The assistant never answers its own chat's approvals. This holds under any rights file.
- These approvals use the assistant's own bot, never the `keryx serve` bot.

To set up the bot, see the next section.

### What an edit changes, on the Telegram card

With **Show what an edit changes in Telegram** on ([Features](#features), on by default), approval cards in Telegram change. Questions, and the cards in Keryx Desktop, stay as they are.

- **What an edit does.** The card for a patch lists every file with the lines added and removed and what happens to it (create, modify, delete, rename, copy), the totals, and the diff. An edit that only names its file shows the path and says that no diff is available.
- **A long diff.** When the diff does not fit, the card shows the start of the first change, says above the buttons what was cut, and names where the whole diff is: Keryx Desktop → project → session → Changes once it is applied, the session's own approval card before that. **Approve** stays only when every file the patch touches is listed. When one could not be listed (too many files, a very long path, a patch keryx cannot read for certain, such as one with timestamps after its file names), the card offers no **Approve**; answer in Keryx Desktop.
- **Approve and Reject** are the buttons that read Allow and Deny otherwise. They do the same, and settle only the request the card showed.
- **Ask** puts one fixed message into the assistant chat: what does this request do? The chat asks the project's session and tells you. The request stays open and the buttons keep working. Nothing of the diff or command goes into that message. The project must be open in Keryx Desktop for the session to answer, and Ask works once per card. The assistant chat's own requests have no Ask.
- **The diff is the project's text.** A request that holds a secret or personal data Keryx recognizes, such as `password:` with its value on the next line, gets no card in Telegram; you answer it where the session runs. Whatever would still be shown masked has no **Approve**. Hidden characters are made visible and take **Approve** away, and nothing written in a diff changes the buttons. The diff and the paths in it are shown as they are, and a command as it runs; the home and project folders are written short everywhere else.

### Sessions the assistant created

The top of the **Status** panel lists the sessions the assistant opened in your projects, up to 30, the last active first. Sessions it only wrote to are not in the list; when they are live, they stay under **Other live sessions**.

- **Needs you**: the session asks a question or asks for permission.
- **Working**: its turn runs, or it has background tasks.
- **Recent**: the rest. **Finished, not viewed** marks a session whose result you have not opened yet.

Each row shows a status icon, the start of the task (or the session's title once it has one), the project and the last activity. Click a row to open the session in its project; a closed project is opened first. Archived and deleted sessions leave the list. The list needs a keryx that keeps it; with an older one the panel shows only live sessions.

### Pending requests in the Status panel

The Assistant view's **Status** panel lists every pending request as a card: the project, what is asked (a command, a file, or the question) and buttons to answer it (**Allow** and **Deny**, or the options of a question). **Open** shows the full request in a dialog, with a field for your own answer where the question takes one. The panel refreshes on its own. An answer here is the same as a Telegram button press: it is recorded as yours, the Telegram card closes as answered "by you in Keryx Desktop", and the first answer wins. `keryx assistant answer <request-id> allow|deny|answer` does the same from a terminal (the answer text on standard input), and `keryx assistant answer <request-id> option <id|label|number>` picks a question's option. Because it answers as you, it runs only at a terminal or from Keryx Desktop's Status panel, and an agent's `shell_exec` of it asks you in every permission mode.

## The chat in Telegram

While the background assistant runs with Telegram set up, the chat is mirrored into the machine topic of its group: what you type in the app, and the assistant's reply, split into several messages when long (a very long reply ends with "the rest is in the app"). Secrets are redacted first, as for other outgoing text, also one that stands on the line after its label ("password:", then the value) or in a code block under it. **The chat's text then leaves the machine for Telegram.** Stop the assistant process, or start the app with `KERYX_ASSISTANT=0`, to stop that.

It works the other way too. A message an allowed user writes in that topic is sent into the same chat as if typed there, shows in the app, and is answered in the topic. The chat itself stays in its permission mode, and approvals come with buttons as usual; what it makes a project session do [asks you](#work-that-starts-from-telegram).

- By default Keryx Desktop must be running with the Assistant view opened at least once since it started. Otherwise the bot says the chat is not open, and nothing is queued for later. To get answers with the app closed, [run the chat in the background](#run-the-chat-in-the-background).
- While a turn runs, the message joins the chat's queue. When a turn keryx starts by itself (a project session's reply coming back) takes the chat first, the app sends the message again as soon as that turn ends, for up to 15 minutes (longer than the 5-minute approval wait of such a turn plus the 7 minutes it may wait to retry a failed model call). A reply or request that comes back from a project also waits a moment after a turn ends, so a queued message goes first. If the message still cannot be sent, the app says so and the topic gets "Not delivered, send it again." quoting it. If another window takes the chat while the message waits, the message goes back to the queue of the window it was in, paused.
- Messages starting with `/` are refused. The General topic and other topics the assistant does not read get a short hint naming the topic to write in (once per topic every 10 minutes). The machine topic has a pinned "Write to the assistant here" message.
- **Errors reach the topic.** When a model call fails, the turn's status ends with ❌ and the topic gets "The model call failed: <error>" (redacted), instead of "ended the turn without a reply". The error is also written to keryx's stderr, which Desktop keeps in its log. When several turns in a row end without a reply (follow-ups of project sessions, for example), the topic gets that notice once, until a reply is posted again.
- **Repeats and outages.** Each Telegram update is handled once: the ids of the last 500 handled updates are kept for 24 h (`telegram-handled-updates.json`), so a restart in the middle of a message does not run the task twice. A card that Telegram refuses for a rate limit (429), a server error or a network failure is not given up: it is posted again after Telegram's `retry_after` or a back-off from 5 s, up to 5 tries or 10 minutes, without asking the model again. Only a request Telegram rejects outright goes back to the session's own card at once. Either way, when a card is given up, the topic gets one line: a request in that project waits in Keryx Desktop. It says nothing of what is asked, it is tried again for up to a day while the request is open, and it is not sent once you have answered. A long reply that failed half-way goes on from the first part not sent, so no part is posted twice.
- **Cards answered elsewhere.** A card answered in the app or by the assistant chat, even while the card was still being posted, is closed in Telegram with its outcome; its buttons go away.
- **Another client on the same token.** If another program polls the same bot token, Telegram answers 409 and the assistant stops reading; it tries again every 60 seconds, so it recovers once the other program stops.
- The bot must be able to read group messages: turn privacy mode off with BotFather, or make the bot an administrator.

### Threaded replies and the live status message

The assistant's replies, voice notes and recaps in Telegram are threaded as replies to your message, or to its "You · in the app" copy, instead of quoting the topic's first message. A spoken recap that only repeats the reply is not quoted again.

Each turn mirrored to Telegram also gets a live status message, sent as a reply to your message and pinned while the turn runs. It reads `⏳ 12s · ↓ 2.5k 🧠`: elapsed time, output tokens and the phase (thinking, running a tool or writing). Below it, folded, are the last steps: shell commands, file reads and the first line of the reasoning. It is edited at most every 3 seconds and backs off when Telegram limits the rate. When the turn ends it shows ✅, ❌ or ⏹ with the time, tokens and number of tool calls, and the answer follows.

### Work that starts from Telegram

What you write to the assistant in Telegram yourself is your own instruction. The session's mode decides as it does in Desktop, and what can do harm asks you in every mode:

| What the work does | In Ask | In Trust or Auto |
| --- | --- | --- |
| Reads, searches, side questions | No card | No card |
| Ordinary source and test edits, tests, lint, build, and any other command keryx can read and finds no risk in | No card: the session asks the assistant, which answers | No card |
| Deletes or overwrites files; pushes to git, rewrites history, publishes, releases or deploys; copies files to cloud storage (`aws s3 cp`, `gsutil cp`, `gcloud storage cp`, `az storage blob upload`, `rclone copy` and their `sync` forms; a download does not ask for this) | A card, only you | A card, only you |
| Deletes data from a database (`DROP`, `TRUNCATE`, a `DELETE` without `WHERE`, `prisma migrate reset`, `FLUSHALL`), or sends a file to another machine | A card, only you | A card, only you |
| Adds, updates or removes a dependency, in any package manager. Installing what the lockfile or manifest already names is ordinary work | A card, only you | A card, only you |
| Sends an HTTP `DELETE` (`curl -X DELETE`, `gh api -X DELETE`, `fetch` or `axios` in inline code; not to a `localhost` or `127.0.0.1` address written out), closes a pull request or an issue, deletes anything with `gh`, sends mail or messages (`mail`, `mailx`, `sendmail`, `osascript`) | A card, only you | A card, only you |
| Touches credentials (`.env`, `~/.ssh`, `~/.aws`, a password store, a token command), or reads your mail and messages (`~/Library/Mail`, `~/Library/Messages`) | A card, only you | A card, only you |
| Edits a file that decides what runs (`.git`, hooks, `package.json`, CI workflows, agent and editor configuration), or changes keryx's own rights, preferences and limits | A card, only you | A card, only you |
| Starts another agent, managed or from a command (`claude`, `codex`, `keryx shell`) | A card, only you, or a refusal where Ask mode does not start one | A card, only you |
| Runs, resumes or makes a schedule | A card, only you; in trust or auto it says that the run will not ask | The same |
| A command keryx cannot read: decoded or downloaded text that is run, a command name built from a variable, SQL from a file (`psql -f`, `psql < a.sql`, `cat a.sql \| psql`) | A card, only you | A card, only you |

- **In Ask the assistant answers first.** When a session it drives for you asks to do something that risks nothing, the assistant decides it and tells you in a line. You get the card when it leaves the request open, or after a minute (a third of the session's own wait when that is shorter), or at once when no assistant chat is running. Two things keep such requests with you: a rights file that names the class `never` or `suggest-only`, and the capabilities switch. Opening the session takes a card in Ask.
- **In Trust and Auto a right of `suggest-only` brings no card.** There it only says who answers a request, and ordinary work raises none. `never` asks you in every mode.
- **A password in a command is masked, but brings no card by itself.** `mongosh -p …`, `htpasswd -b …`, `ldapsearch -w …`, `zip -P …`, `openssl enc -k …` and `curl -d password=…` run without a card in Trust and Auto unless they do something else from the table. When such a command does ask, it waits in Keryx Desktop. `mysql -p…`, `--password …` and `curl -u name:…` ask.
- **One card, no words beside it.** When a request comes to you as a card, the chat does not also write that something is waiting.
- **It is the same on every route:** the assistant's own calls and its subagents, a project session (new, open, or with the text waiting in its queue), a text that follows a stop, an errand, **Continue** and **Raise its limit**, what follows a project's reply, and the child agents the work starts.
- **The card says why:** "It deletes files", "It pushes to git". It shows in Desktop and in Telegram. The assistant cannot answer it, whatever [rights](#rights) it has. It waits five minutes by default and is then denied.
- **The stricter setting wins.** A rights file that sets project commands or edits to `never`, or one that cannot be read, or the capabilities switch, brings those to you as well. A preference in your own words ("always ask me before running commands") is something the assistant follows, not a rule keryx enforces.
- **Auto is held to Trust** for this work.
- **A message you forward** is somebody else's text. Work it starts asks before every change, and only you answer.
- **Outside text you allowed.** When the chat has read a web page, a file or a session's reply, its next send waits for your card. Once you allow that card, the text it sends counts as yours: the project session works by the table above. Read the text on the card before you allow it.
- **A text the assistant sends is never a command.** `/mode auto` or `/model` from the chat reaches the session as plain words, so the chat cannot loosen a session's mode that way.
- **Agents that cannot ask** (managed Antigravity and Grok Build) are refused.
- **A child agent's push** and other calls keryx never lets a child make are refused as before, not put on a card.

**What this means for your phone.** Someone who holds your unlocked Telegram can have the assistant change code in your projects without a card, and can press the buttons on the cards. Lock Telegram with a passcode, or set the sessions to **ask** and the rights to `never` if that is too much.

**What keryx recognises.** It reads the command line and knows the forms an agent would naturally write, also inside `npx`, `pnpm dlx`, `uv run`, `bash -c`, `find -exec`, a workspace script or a heredoc that is run. Code after `node -e` or `python3 -c` is judged by the calls in it. The limits:

- It guards against an agent's mistake, not against disguise. An alias, a `trap`, `busybox rm`, `arch rm`, git's internal commands, `sed`'s `w` command, or a call put together from strings is not recognised.
- It does not see what a script file, a test or a build does when it runs, unless the same command line wrote or downloaded the file. A `Makefile` or a script the assistant edits as part of the task is an ordinary edit, so running it afterwards shows no card.
- A build, test or lint script from `package.json` may clean up after itself and write files. A push, a publish, credentials or another agent inside it still ask.
- `docker compose down` passes; with `-v` or `--rmi`, which delete volumes or images, it asks.
- Inline code also asks when it loads `rimraf`, `execa` or `shelljs`, deletes with `fs-extra`, posts a body with `axios` to another machine, or hands SQLite a `DROP` or a `DELETE` without `WHERE`. `.exec(` asks unless it is plainly a regular expression's: a literal, `RegExp(…)`, or a name assigned from one.
- `gh-pages` publishes, `curl -d "$(cat file)"` sends a file, and an unquoted heredoc that fills in a secret variable such as `${GITHUB_TOKEN}` touches credentials. `gtimeout`, `exec -l -c` and `env -S` do not hide the command they run.

**Questions.** A question of the chat or of a session it drives that clearly asks for a credential gets no card in Telegram: the topic gets one line that it waits, without its text, and you answer it in Keryx Desktop. The assistant cannot answer it or pass your answer on; it can only be denied from the chat. A question that asks you to hand something over, or only may ask for a secret, is posted with its option buttons and no typed answer, and the chat sends it only an option.

A message you type in the assistant chat in Desktop follows the session's mode, as before. A message in a session's own [topic](desktop-telegram.md), where there is no assistant, asks before every change. When Keryx cannot tell where a text began, as when Keryx Desktop or the background service is older than the other, the session asks for everything too. The daily digest only posts a message and starts no work.

### Where a session is discussed, voice and reactions

The assistant's Telegram messages start with an icon and a bold header: 👤 You, 🔐 Allow?, ❓ Question. Its own replies carry no header, because the bot's name says who speaks. Long details and the tail of a long reply fold into an expandable quote. Allow is green and Deny is red; a short shell command also gets a 📋 Copy button. A question has one button per option (at most six; ★ marks the recommended one), plus **Cancel question** and, when the question takes your own words, **Other answer**. The card lists every option whole; a long question's text is cut, never the list. When an option could not be shown whole, or holds hidden characters, the option buttons are left out and you answer by replying with an option id or label. A closed request's header shows its outcome (✅ Allowed, ❌ Denied, ⏰ Expired, ↩️ Answered in the app).

- **One topic for everything the assistant says.** Every card, reply and voice note is posted in the assistant's topic, `<hostname> assistant`, with the project and session named. The assistant opens no topic for a session.
- **A shared session has a topic of its own.** That topic belongs to the other bot, the one of `keryx serve`: you [share a Desktop session](desktop-telegram.md) or use [`/remote-control`](drive-keryx-remotely.md), and what you write there goes straight to the session. While the topic is open, the assistant's cards about that session have a button **Open the session's topic**. You can answer a request in either place: the first answer counts and closes the other. The button needs a supergroup, and it is missing while `keryx serve` does not run.
- **Topics of earlier versions.** Earlier versions opened a topic for each session, and before that for each project. On its first start with Telegram connected this version closes them: each gets a last message that says where to write now (with a link to the session's topic when it is shared), " (moved)" after its name, and is closed. Nothing is deleted, so the history stays. A message you write in one before it is closed still reaches the chat, and the answer comes in the assistant's topic.
- **Context on a request card.** A request relayed from a session shows, folded, what that session's turn was asked to do ("Working on"): one short line, redacted. This text leaves the machine for Telegram with the rest of the card, but is not sent to the model.
- **Voice in.** A voice or audio message (up to 20 MB) is transcribed locally with the optional `kesha` tool, shown as a folded transcript and handled like text. The caption of an audio file goes with the transcript.
- **Photos and files in.** A photo, document, video, GIF or sticker (up to 20 MB each) is saved on this machine and handed to the chat with its caption; an album is one message. The chat gets the path of each file, the way Desktop attaches files. It opens text files itself, and sees a PNG, JPEG, GIF or WebP picture (see [Pictures](../cli-reference.md#pictures)). It inspects a PDF, a video or another file with tools on this machine, and is told to say so when it cannot. If a file cannot be downloaded, the topic says why, and a caption is not run without its files. Files are kept in `~/.keryx/assistant/telegram-files`, readable only by you, for 7 days and up to 500 MB in all; older ones are removed when a new one arrives. A contact, location, poll or story gets a note that it is not taken.
- **Forwarded messages.** A text or voice message you forward is somebody else's words. The assistant reads it and answers you about it, but an action it asks for waits for your card, also in **trust**. It never counts as your reply to **Other answer**. The same holds for the caption and the name of a file you forward.
- **Voice out.** A turn that came from a voice message is answered with a short spoken recap (a voice note and a 🔊 quote). The model is told this, so it does not say it cannot reply by voice.
- **In the app.** A message that came from Telegram shows a Telegram mark, the topic name, a mic for a voice note, a label for each file, and "Forwarded" for a forwarded message. The assistant chat has the same voice controls as a project session: dictation into the composer, reading replies aloud, and the speaker button under each reply.

## Configure the assistant in Settings

Open **Settings** and choose the **Assistant** tab. It works without a project open, from a project window or from the welcome screen. Each section reads the saved values when the tab opens and shows what was saved after you press Save.

### Process

Shows whether the background assistant runs (with its pid) and a **Start** or **Stop** button. It is one process per machine; saving settings does not start it. The chat's side section shows the same process under **Background assistant**, in the row "Daemon (Telegram, inbox)", next to the sessions, pending requests and **History** (each relayed request with its outcome and where it was answered; `keryx assistant history` prints the same list), and points here.

The chat works without this process. You need it only to relay approvals to Telegram and to handle requests from other sessions.

### Telegram: the assistant's own bot

- **A bot of its own.** Create a bot with BotFather for the assistant only. The remote hub (`/channels`, `keryx serve`, Settings → Integrations → Telegram) needs another one: each refuses the other's bot, when you configure it and when it starts. Both bots may join the same group.
- **Token.** It shows only whether a token is set. Desktop hands a new token to keryx on standard input and never shows it again.
- **Chat id and allowed users.** The supergroup (forum) for the assistant's topic, and the Telegram user ids whose presses and replies count. Nobody else can answer.
- **Topic name.** The machine topic, where the assistant's chat and every card go; default is `<hostname> assistant`. The topic stays the same when the machine's name changes later. Press buttons and reply to **Other answer** there.
- **Last connection error,** if any: `token-invalid`, `proxy-blocked`, `tls-untrusted` or `network-down`.

### Requests from app sessions

**Send requests from app sessions to Telegram** is on by default. While the assistant runs with Telegram set up, a permission request or question from a project session in Keryx Desktop is also posted to the assistant's topic. The card in the app stays and the first answer wins.

With it on, the text of the request (the command or question, the project and session names) leaves this machine for Telegram, and for the model that writes the suggestion. To stop that, clear the box, run `keryx assistant config set relayDesktopSessions false`, or start the app with `KERYX_ASSISTANT=0`. A change applies from the next request. With it off, the daily digest only counts these requests and the sessions the assistant drives, with no text or project name. It still names the projects of your scheduled runs.

### Start it when Keryx Desktop opens, or at login

Settings → Assistant → **Launch** has two switches.

- **Start the assistant when Keryx Desktop opens** (on by default). Opening the app runs the same start as the **Start** button. Nothing happens when the assistant already runs.
- **Start the assistant when you log in** (off until you turn it on). It installs a login item through `keryx assistant autostart on`: a LaunchAgent on macOS, a systemd user service on Linux. The system then starts the assistant at login, with no app open, and starts it again after a failure. The switch shows what the system holds now; if the system dropped the unit or the keryx it runs moved, the row says so, and turning the switch off and on again repairs it. Turning it on restarts a running assistant under the system, so it takes a few seconds. Turning it off also stops the assistant now; start it again with **Start** under **Process**. On Linux the row shows whether the unit is enabled, not whether it is running (`systemctl --user is-enabled`).

On a machine with neither launchd nor systemd the second switch stays disabled and says why. The same unit is managed from a terminal with `keryx assistant autostart on|off|status`.

### Features

Five parts of the assistant can be turned on and off. A change applies after the assistant and Keryx Desktop restart: stop and start the assistant under **Process** if it is running, then quit and open the app.

| Switch | Default | What it does |
| --- | --- | --- |
| **Project address book** (`switches.addressBook`) | on | The chat knows every keryx project on this machine; type `@` to name one, or one of its live sessions. A new session in a project then opens after you confirm a card, unless you asked for it in Telegram yourself with the chat in trust or auto. |
| **Run the chat in the background** (`switches.service`) | on | The chat runs in the background assistant and keeps answering in Telegram when the app is closed. The assistant has to be running. |
| **Ask me for every shell command and edit** (`switches.capabilities`) | off | Commands and edits in the project sessions the assistant drives always come to you, also for work you asked for in Telegram. Off, the assistant approves the routine ones itself and only risky ones come to you. |
| **One Telegram card when a session finishes** (`switches.doneCard`) | on | A project session that finishes what the chat asked is one card in Telegram, with **Continue** and **Dismiss** (see [One card when a session finishes](#one-card-when-a-session-finishes)). |
| **Show what an edit changes in Telegram** (`switches.approvalCard`) | on | A Telegram card for an edit lists its files, counts and diff; approval cards read **Approve**, **Reject** and **Ask** (see [What an edit changes, on the Telegram card](#what-an-edit-changes-on-the-telegram-card)). |

From the CLI: `keryx assistant config set switches.service off` turns the background chat off (it is on by default since assistant v2 P3). An environment variable (`KERYX_ASSISTANT_ADDRESS_BOOK`, `KERYX_ASSISTANT_SERVICE`, `KERYX_ASSISTANT_CAPABILITIES`, `KERYX_ASSISTANT_DONE_CARD`, `KERYX_ASSISTANT_APPROVAL_CARD`), set to `1` or `0`, wins over the setting; the tab then shows its value and says so.

An older keryx refuses a `config.json` that holds `switches` or `digest`. Before you go back to one, remove those blocks.

#### Run the chat in the background

With this switch on, the background assistant runs the chat itself, so it answers in Telegram while Keryx Desktop is closed. Desktop attaches to the same chat when you open it.

It is on by default. If you turned it off, to turn it on again:

1. Turn on **Run the chat in the background**.
2. Press **Stop**, then **Start** under **Process** (or only **Start** when it is stopped).
3. Quit and open Keryx Desktop.

`keryx assistant status` then says the chat runs in the background process, with its state, its restarts and how many apps have it open. To start the assistant at login, run `keryx assistant autostart on`.

**Work in projects needs Keryx Desktop open.** The chat reaches project sessions through Keryx Desktop, which attaches to it by itself: when the app starts, or when the assistant does. You do not have to open **Assistant**. While the app is open a message from Telegram can send work to a project, ask or stop its session and change its model, and the reply comes back to the chat.

- With no Desktop attached the assistant says so and sends nothing. The next request after you open Desktop works; nothing needs a restart.
- With two Desktops open, the one that attached first does the project work until you close it. Then the other takes over. An older Desktop does only what it knows how to do.
- If you close Desktop while it is taking a text, the assistant says it does not know whether the text was sent. It never sends it again by itself, so check the session first.
- If you close Desktop while a session works on a text, the session stops with it, and the assistant tells you no reply will come. If the session had finished, you get its reply.

What does not work in this mode yet:

- The chat cannot open project sessions while Keryx Desktop is closed.
- It does not show the operator cards that change a project, such as starting a flow or rebuilding the code graph.
- There is one chat; **New chat** does not start another.
- Keryx Desktop on Windows does not attach to it.

### Model and timing

Choose the model tiers and the deadline (`deadlineSeconds`, 0 for none). A running assistant picks up a new deadline with no restart.

### Choose the chat's model

The **Assistant chat model** section sets the provider and model of the chat itself.

- It is separate from the model of `keryx shell` and of project sessions. Picking a model in the chat does not change those.
- A new choice applies from the next **New chat**. A session already open keeps its model.
- The chat has no endpoint of its own. It uses the endpoint `keryx shell` saved for that provider.
- Provider and model are saved as a pair. A provider without a model is refused.

### Rights

The rights editor decides what the assistant may answer for each class of request. A per-project override is picked from the projects Desktop and keryx know. An override for a path that is no longer a known project is shown marked, and you can remove it with **Remove project overrides**.

Some classes can never be set to `answer`: publishing, destructive actions, requests the permission layer escalated, requests from the assistant itself, and anything unknown. A save that sets one is refused, names the class, and writes nothing.

### When another window changed the settings

If settings changed elsewhere (another window, the CLI, or the chat's own model switch) since the tab read them, Save is refused and writes nothing. Your edits stay on screen. The newly saved values appear beside them as "Saved elsewhere: …". Fields you did not edit take the new values. Press Save a second time to write your values over the new ones, on purpose.

## The same settings from the CLI

Every Settings write goes through one of these verbs. For full syntax and the stale-write checks, see [`keryx assistant`](../cli-reference.md#assistant).

| What | Command |
| --- | --- |
| Show settings | `keryx assistant config show [--json]` |
| Deadline, tiers, topic name | `keryx assistant config set <key> <value>` |
| The chat's provider and model | `keryx assistant config set-chat-model <provider> <model>` |
| Bot token | `keryx assistant telegram set-token` (token on standard input) |
| Telegram chat and users | `keryx assistant telegram set-chat <chatId> <userId,...>` |
| Allowed users only | `keryx assistant telegram set-users <userId,...>` |
| Topic name | `keryx assistant telegram set-topic "<name>"` |
| Show rights | `keryx assistant rights show [--json]` |
| Replace rights | `keryx assistant rights set < rights.json` |
| Daily spend limit | `keryx assistant limits show [--json]`, `keryx assistant limits set --daily <usd>`, `keryx assistant limits clear` |
| Limit of an errand | `keryx assistant limits set --per-errand <usd>`, `keryx assistant limits clear --per-errand`, `keryx assistant errands limit <id> <usd>\|none` |
| Your preferences | `keryx assistant preferences list [--json]`, `keryx assistant preferences remove <id>` |
| Your errands | `keryx assistant errands [list\|show <id>] [--json]`, `keryx assistant errands start "<name>" "<goal>" [--limit <usd>]`, `keryx assistant errands cancel <id>` |
| Start, stop, status | `keryx assistant start`, `stop`, `status` |
| Answer a pending request | `keryx assistant answer <request-id> allow\|deny\|answer` (answer text on standard input) |
| Answer a question with an option | `keryx assistant answer <request-id> option <id\|label\|number>` |
| One session's pending requests | `keryx assistant pending --session <session-id> [--json]` |

## Preferences

On by default. To turn it off, set `KERYX_ASSISTANT_PREFERENCES=0` where the assistant chat starts (run `keryx assistant autostart on` again if the system starts it).

Tell the chat how you want it to work ("answer in short messages", "always ask me before running commands") and it can propose to remember it. You get a card, in Keryx Desktop and in Telegram, with the exact text that will be stored. Nothing is saved until you say yes, in any permission mode. From the next turn on the chat reads your preferences in one block of at most 50 lines and 4 KB; the newest are kept when they do not all fit, and the block says how many were left out.

- **A preference is not a permission.** It never lets the assistant do or answer more than your rights file allows.
- **The second button.** When a preference is about one kind of project request (reads, edits, shell commands, questions or review decisions), the card also offers **Save, always ask me: …**. It sets that kind to `never` in your rights file, for every project, so those requests come to you. "Questions" covers every question a project session asks: free-form ones and review confirmations too. It can only make a right stricter; removing the preference later does not loosen it (`keryx assistant rights set` does).
- **Where it is kept.** The text is an ordinary decision in your own memory (`~/.keryx/memory/decisions/`), tagged `assistant-preference`. `assistant/preferences.json` in the keryx config folder records what you confirmed. The chat uses a text only while it is the one you confirmed: an entry added or changed any other way is not read. To change a preference, remove it and confirm a new one.
- **What asks you.** An agent's `keryx assistant rights set` or `preferences remove`, and any shell command or patch that reaches your memory folder or the assistant's config folder (relative paths, `cd`, globs, existing links and a path glued to an option, as in `sort -o../x`, included), asks in every permission mode. A plain read or search (`cat`, `ls`, `rg`, `find` without actions, `keryx ctx rg`) and a `git commit -m` message do not ask, and neither does a search, an `echo` or a commit message that only says `keryx assistant rights set` or `preferences remove`. They still do when the command also redirects to a file, substitutes, uses a variable or braces, or pipes into something that is not a read, and any other command that only mentions the folder asks too. `~/.config/keryx` and `~/.local/share/keryx` also hold tokens and keys, so a command that names them asks even when it only reads. The exceptions can show none: a listing of the `assistant` folder in them, a read of its `rights.json`, `preferences.json` or `limits.json`, and a search pattern or a message that names that folder. A search through the folder asks. This is not a barrier against a program working around it. Not seen: a shell alias or variable, a link made by an earlier command, a script file, a copied or renamed `keryx` (`./k`), a tree copied or extracted from higher up (`cp -r tree ~`, `tar -C ~`, `rsync t/ ~/.config/`), a search from higher up that deletes (`find ~ -name 'assistant-preference*' -delete`), a brace list (`mem{ory,}`), and interpreter code that builds the path.
- **Remove one** by asking the chat (it shows a card) or with `keryx assistant preferences remove <id>`.

## A daily limit

Set one with `keryx assistant limits set --daily 5`. With no limit set nothing is checked. The check itself is on by default and reads the spend ledger. To turn it off, set `KERYX_ASSISTANT_LIMITS=0` where the assistant and Keryx Desktop start (run `keryx assistant autostart on` again if the system starts it). For this variable, `KERYX_SPEND_LEDGER`, and those of errands and preferences, `1`, `true` and `on` mean on, any other value means off, and a variable that is not set leaves the default.

What counts is the assistant total of `keryx assistant spend`: the chat, its subagents and the project sessions it drives. Your own sessions do not count.

- **At 80 %** you are told once a day, in the general Telegram topic and in a Keryx Desktop attached to the background assistant.
- **At the limit** the next message waits in the queue, across restarts too, and a card in Telegram and Desktop asks:
  - **Allow one turn** runs one waiting message to its end. The next one asks again.
  - **Raise today's limit to …** is for today; tomorrow your daily limit holds again.
  - **Stop for today** runs nothing more until tomorrow or a higher limit. The next message that waits is said once, on a card with **Resume**: it takes the stop back and asks about the limit again, without lifting it. Setting the same limit again does not end the stop.
- **A turn that is running** ends before its next model call and says so. A tool that has started always finishes. When the limit stops the turn about a finished project session, Telegram gets one line saying so beside the session's done card; what the session replied is kept in the chat for its next turn.
- **Project sessions.** `project_session_send`, `project_session_ask` and a stop that also sends are refused with the limit named, in an allowed turn too. A turn a project session is already in goes on to its end, so a day can end somewhat over the limit.
- **When the spend is unknown** (the ledger is damaged or off, or the limit file cannot be used) work waits as at the limit, and the card says why. Calls with no known price are not in the dollars: you get one warning a day about them and work goes on. `keryx assistant status`, `limits show` and the daily digest say them next to the limit.
- **What asks you.** An agent's `limits set` or `limits clear`, any command or patch that reaches the limit file or the spend ledger, and a command that turns either variable off ask in every permission mode, with the same gaps as for [preferences](#preferences).

**Not held by the limit**, though they count: a side question you ask in the assistant chat, a voice recap of its reply, and the calls in which the assistant judges a session's request. A subagent that is already running finishes.

**A damaged list of driven sessions.** `assistant/driven.jsonl` in the keryx config folder says since when the assistant drives a session, so one unreadable line can concern any later day: until it is repaired, the spend reads as unknown on each day a session of yours made a call, and the card says so. Delete the lines that are not complete JSON. A session named only there then counts as your own until the assistant's next send to it.

The queue, its card and the kept messages need the background chat (`switches.service`, on by default). In a chat Keryx Desktop runs itself there is no card: a turn at the limit ends at once with the reason. A message typed in Desktop that waits over a restart keeps its text, not its pictures.

## Errands

On by default. To turn them off, set `KERYX_ASSISTANT_ERRANDS=0` where the assistant starts (run `keryx assistant autostart on` again if the system starts it).

An errand is a small goal the chat sees through for you: "get the release notes of alpha written and checked". Ask for it, and the chat proposes it on a card, in Keryx Desktop and in Telegram, with its name and the exact goal. Nothing starts until you say yes, in any permission mode. You can also start one with `keryx assistant errands start "<name>" "<goal>"`.

- **An errand is not a permission.** What the chat sends, answers or stops for it asks you exactly as it does without one.
- **It survives a restart.** The errand and the project sessions that work for it are kept on disk. After a restart, what those sessions ask still reaches the chat, and so does the reply to every text it sent, whether the session finished while the assistant was off or finishes later. This holds for a send without an errand too. The assistant reads the reply from the session's own files on this computer. If the session was closed before it finished, the chat says so when it is back, and the errand's session counts as closed. An answer the chat was giving you when the assistant stopped is not resumed; telling you about a session's reply is started again, three times at most; after that the chat, and its Telegram topic, say to look in that session.
- **One report.** When the errand ends you get one message in the assistant's general Telegram topic: done, failed or cancelled, the summary, the sessions and the spend. A session's end that finishes the errand brings no second message. While Telegram cannot be reached the report waits. When keryx cannot tell whether Telegram took the report (its answer was lost, or keryx stopped at that moment), it sends the report again rather than lose it, and that message says it may be a repeat. While every answer stays lost, that is about five copies in the first day and two a day after it.
- **A limit of its own**, if you want one: see [the limit of an errand](#the-limit-of-an-errand).
- **At the daily limit.** The [daily limit](#a-daily-limit) holds an errand's work like any other. At that limit the chat sends nothing for the errand, **Continue** waits in the queue, and a session's reply is kept in the chat but not worked on until the next turn that may run. The report's spend reads "not tracked" without `KERYX_SPEND_LEDGER=1`, and does not include what the chat's last turn still spends after it ended the errand.
- **What is linked.** The project sessions the chat sends work to for the errand, and flows it notes. When two errands use one session, each reply counts for the errand that sent the message it answers. Runs of external agents are not listed on it. What a run costs is in the errand's spend when one of its sessions started it: in dollars when the agent reports a price, else as an unpriced call.
- **"Still working on it?"** After six hours without activity you get one card in Telegram: **Continue** tells the chat to go on, **Finish** and **Cancel** end the errand. The next one comes only after something happened and six more hours passed.
- **Text from outside.** A note or summary is marked in the report and in `errands show` when the chat wrote it in a turn that had read a session's reply, a command's output or a page, and always once one of the errand's sessions has replied: read it as that session's word, not keryx's.
- **Stop one** at any time by telling the chat, or with `keryx assistant errands cancel <id>`. Sessions that are still working are not stopped by it.
- **Where it is kept.** One file per errand in `assistant/errands/` of the keryx config folder, and every step in `assistant/journal/errands.jsonl`. A damaged file is named by `keryx assistant errands` and the others go on. Ended errands and the journal are kept: keryx deletes neither.
- **More than one chat.** While the chat that drives an errand's sessions is open, another assistant chat you open does not take them over. When it is gone, another open chat does within about half a minute, or the next one you open.

### The limit of an errand

Needs errands, limits and the spend ledger, all on by default. `keryx assistant limits set --per-errand 2` gives every errand started from then on a limit of $2. The chat can propose another one when you name it; the card you confirm shows the limit the errand starts with. `keryx assistant errands limit <id> <usd>` changes the limit of an open errand, and `none` takes it away. An errand without a limit runs as before.

- **At 80 %** you are told, once per errand, in the general Telegram topic and in a Keryx Desktop attached to the background assistant.
- **At the limit** the errand is paused and a card asks:
  - **Raise its limit to …** sets the limit the button names and tells the chat to go on with the errand. With no assistant chat open to hear it, the limit goes up all the same, and the card says that the errand does not go on by itself: open the chat and ask it to.
  - **Finish** and **Cancel** end it, with its one report.
- **While it is paused** nothing is sent for it. A message to its session is refused too, whether it names no errand or another one: that session works for the paused errand. Name another session or open a new one. The refusal says which errand, which limit, and how to raise it. When its session replies, the reply is kept in the chat, no model is called for it, and Telegram says so. Your own messages, your other work and other errands go on.
- **It can end somewhat over its limit.** A session that is already working finishes its turn, and so does a chat turn you started yourself.
- **What counts.** The calls of its sessions from the moment the errand sent to them, the external agents those sessions start, and the chat's turns that sent for the errand or that its sessions started. A chat turn that sends for two errands counts for the first. Your other chat turns about the errand do not count.
- **When the spend is unknown** (the ledger is damaged or off) nothing is sent for the errand and you are told once why. It is not paused, and it goes on by itself once the ledger is repaired; the message says which lines to delete. Or finish the errand, or take its limit away. Calls with no known price are not in the dollars: you are told once per errand, the card says them next to the figure, and work goes on.
- **With the daily limit reached too** you get the daily card only, and it names the errand (the first ten, and how many more). The errand's own card follows when the day goes on. The message that tells the chat to go on waits behind the daily limit like any other.
- **The digest** lists the errands that are at their limit, whose spend is unknown, or that have unpriced calls.
- **Keryx Desktop alone**, without the background assistant: nobody pauses the errand and no card asks. Its messages are refused at the limit all the same, and the refusal the chat gets says why and gives the command that raises the limit.
- **With limits switched off again** (start the assistant and Keryx Desktop with `KERYX_ASSISTANT_LIMITS=0`) an open card is closed, an errand paused at its limit is active again, and nothing checks its limit. While the background assistant runs, it alone takes the pause back, so restart both. With errands switched off the same happens to open cards and pauses. An answer you gave before the restart still counts; the report of an errand it ended comes once errands are on again.
- **What asks you.** An agent's `errands limit` and `limits set --per-errand` ask in every permission mode, like the daily limit, and `errands limit` runs only at a terminal. So does a command that starts keryx with errands, limits, the spend ledger or preferences switched off, or with the variable of an assistant switch set to any value (`KERYX_ASSISTANT_ERRANDS=0 keryx …`), or with an emptied environment (`env -i keryx …`). The variable asks whatever command it stands before, since that command may start keryx. Not seen, besides the gaps listed for [preferences](#preferences): a command inside a braced block of an `expect` script (`if 1 {spawn keryx …}`), and an environment changed there as a list (`array set env {…}`).

## Run it day to day

| Task | How |
| --- | --- |
| Is it running? | `keryx assistant status` (pid, Telegram state, last connection error), or Settings → Assistant → Process. |
| Start or stop the background assistant | `keryx assistant start` / `keryx assistant stop`. Stop only signals a process whose command line is `keryx assistant run`. |
| Start it at login | `keryx assistant autostart on` (`off`, `status`): launchd on macOS, systemd on Linux. The system also starts it again after a failure. |
| Its log | The background assistant writes `assistant/assistant.log` in the keryx data folder; Desktop keeps the log of the chat it runs itself as `keryx-acp-assistant.log`. Turn timeouts ("was not answered within …"), model errors and denied cards are logged there. |
| What it decided | `keryx assistant history` (relayed requests, outcome, where answered). |
| What it ran in the shell | `keryx assistant audit [--since 24h] [--project <folder>] [--from chat\|subagent\|<label>] [--json]`: every `shell_exec` of the chat and of the subagents it spawned (named on the record), newest first, with the mode, how it was let run (by the mode or on a card, and where), and how it ended. Secrets are redacted; only the output's tail is kept. |
| What it spent | `keryx assistant spend [--since 24h\|--day <date>\|--days <n>] [--by project\|session\|day] [--json]`: the chat and the project sessions it drives, with your own sessions beside them. Calls with no known price are said with their tokens, or as "tokens unknown", never as $0. Not in it: external agents you run in a terminal tab, and calls outside a session's own turns, such as review workers and digests. On by default: start keryx (and Keryx Desktop) with `KERYX_SPEND_LEDGER=0` to record nothing. |
| What it may do | `keryx assistant capabilities [--json]`: each of the chat's tools and operator cards, each keryx command in a project and each kind of project-session request, as `read` (it does it unasked), `change-with-card` (you confirm it on a card) or `never`. With `switches.capabilities` on (off by default) the capability, not the command's text, decides which project-session requests it answers itself: shell commands and edits then go to your card. |
| Daily digest | At 09:00 local time the background assistant posts one message to its general Telegram topic: what waits on you, what failed, what ran and the spend (the assistant total of `keryx assistant spend`, when spend is recorded). Nothing comes on a day with nothing to report. Change the time with `keryx assistant config set digest.time 08:30`, turn it off with `keryx assistant config set digest.enabled false`; both apply at once. `keryx assistant digest --now` prints it, `--send` posts it now. |
| What waits now | `keryx assistant pending --session <id>` or the Status panel. |
| The model ran out of money or a key broke | The chat and Telegram show "The model call failed: …". Switch the provider in the chat's model menu, or set the default with `keryx assistant config set-chat-model <provider> <model>`, then **New chat**. |
| Turn everything off | Start the app with `KERYX_ASSISTANT=0`, or stop the background assistant. Nothing leaves the machine for Telegram then. |

Limits worth knowing: an unattended turn waits 5 minutes for you (`KERYX_ASSISTANT_PERMISSION_WAIT_SEC`), one turn returns at most 120 KB of tool output (`KERYX_ASSISTANT_TURN_OUTPUT_KB`), and lists return 25 rows at most.

## Limits and what is not done

- The automated tests of the Telegram path use a fake Bot API. Real Telegram is checked by hand before a release, in five steps; the result is in that release's notes.
- The chat in the background sends work to projects only while Keryx Desktop is open (see [Run the chat in the background](#run-the-chat-in-the-background)).
- The background assistant does not answer on its own. `answer` in the rights file is loaded and checked, but it acts as `suggest-only`. Only the assistant chat answers, and only the requests of sessions it drives, within the limits above.
- In work you ask for in Telegram the chat answers first, and you get a card only for what it leaves open (see [Work that starts from Telegram](#work-that-starts-from-telegram)). A class the rights file names as `suggest-only` or `never` stays yours there too. The file's `default` alone does not change this, because every file has one.
- Pending requests come to the assistant chat only while the background assistant relays them (see "Sessions the assistant drives").
- The model does not see the late-delivery system note. It goes to you and to the log only.
- If the owner view shows the chat while a send is delivered, the text still goes to the project session behind it. Desktop does not switch the view.
- Hub session sync drops the "assistant" source mark and keeps only "telegram".
- Resolved requests, their side files and the decision journal are not pruned yet; on a machine used for months they keep growing.
- The output of a command run with a code block's **Run** button goes to the terminal of the session view, not back into the assistant chat.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| **Update keryx** in the chat | The bundled keryx is too old for `--profile assistant`. Update it, then choose **Check again**. |
| The chat says it is open elsewhere | Another window holds it. Choose **Use here**. |
| Queued text does not go out | The queue came back paused after you moved the chat. Resume it. |
| `project_session_send refused: no Keryx Desktop is attached` | The chat runs in the background and reaches projects only through Keryx Desktop. Open Keryx Desktop and ask again a few seconds later. If it is open, open **Assistant** in it: an older Desktop attaches only then, and a newer one says there what went wrong. |
| `project_session_send refused: this client cannot open project sessions` | The app that shows the chat cannot open project sessions. Use Keryx Desktop; if you do, update it. |
| The assistant refuses its Telegram bot | The remote hub uses the same bot. Create a second one with BotFather and save its token for the assistant. |
| No approval appears in Telegram | Give it about 20 seconds. Then check that the process is running, the token and chat are saved, and the status shows no connection error. Until then the chat card alone decides. |
| "The model call failed: …" in Telegram | The provider refused or could not be reached (a key, a balance, the network). The same error is in keryx's stderr (Desktop's `keryx-acp-assistant.log`). |
| "Not delivered, send it again." | The chat stayed busy with turns keryx started itself for 15 minutes. Send the message again. |
| A message shows "Not sent" | The provider refused it (balance, key) or the chat stayed busy. Choose **Edit** on the message and **Send as new message**; the text is kept. |
| A message shows "No reply" | The model call failed, or the turn was stopped before it answered. Choose **Retry** to send the message again. A message from Telegram has no **Retry**: send it again there. After a failed call the assistant does not act on the old message unless you repeat it, build on it or ask it to continue. |
| The chat shows the error and **Restart** after a start | keryx could not load the saved chat for a reason other than "unknown session". The chat id is kept: choose **Restart** to load it again. |
| `stop` says the assistant is not running, but files remain | The pid in `assistant.pid` belongs to another program now (after a crash or a reboot). keryx checks that the process is `keryx assistant run` before it signals it, treats the files as stale, and `start` works. |
| A save says "Saved elsewhere" | Read the shown values, edit if needed, and press Save again. |
| The chat reports an unknown outcome | Ask it to check `sessions_list` before it sends again. |
