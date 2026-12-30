# ADR-0002: The assistant daemon hosts the assistant chat (the assistant service)

- **Status:** Accepted for slices 1 and 2 (2026-12-20), behind `KERYX_ASSISTANT_SERVICE=1`, off by default at first; on by default since P3 (`switches.service` true, `KERYX_ASSISTANT_SERVICE=0` or the switch turns it off). Decisions
  1–4 and 5–12 are provisional: they hold for these slices and are reviewed before the flag turns on by default.
- **Scope:** `src/acp/assistant-service.ts`, `src/assistant/service-state.ts`, `src/assistant/process.ts` (`chatHost`),
  `src/assistant/callbacks.ts` (`chatService`), `src/acp/server.ts` (service turns are unwatched),
  `src/commands/assistant.ts` (`assistantServiceHost`, `keryx assistant attach`), `src/commands/acp.ts` (the Desktop
  guard), `apps/desktop/src-tauri/src/assistant_chat.rs` (the spawn switch)
- **Relates to:** assistant v2 PRD P3 (AV-3.1–3.6), Q1 (B′ picked by the owner, 2026-12-20),
  `docs/requirements/assistant-v2/spike-b-daemon-session.md`

## Context

The assistant chat is `keryx acp --profile assistant`, and only Keryx Desktop starts it. With Desktop closed, a
Telegram message is refused ("is not open in Keryx Desktop"), and nothing can ask the owner a question or an approval
on the chat's behalf. Spike B showed the daemon can host the chat; Q1 picked B′, where the daemon runs the
**unchanged** ACP server as a child process instead of in its own process, so a crash in a turn cannot take Telegram
polling down with it.

## Decision

### Shape

- With `KERYX_ASSISTANT_SERVICE=1`, `keryx assistant` (the daemon) starts `keryx acp --profile assistant` as a child
  and is its only ACP client over the child's stdio. The daemon module stays free of ACP code: it gets an injected
  `chatHost` (`RunAssistantOptions.chatHost`), which `keryx assistant run` fills in from `assistantServiceHost`.
- The service handshakes each child with `initialize` (client capabilities `assistantIncoming`, `askUser` and
  `assistantService`), then `session/load` of the kept session id, falling back to `session/new`.
- State on disk, in `<config>/assistant/`:
  - `service.json`: the service pid and its child (pid, state, restarts, last exit). Written on every change,
    removed on a clean stop.
  - `service-chat.json`: the session id, the turn queue and the turn running now.
- Telegram messages reach the child through the existing chat inbox and the chat bridge (`_keryx/assistant/incoming`).
  The service accepts each one into its queue and runs one `session/prompt` at a time.
- While the child is down, Telegram polling keeps running. `callbacks.ts` queues a message into the inbox instead of
  refusing it (`chatService`), and the restarted child drains it (the inbox's 10-minute TTL applies).
- A crash restarts the child after a backoff of 1 s, 2 s, 5 s, 10 s, then 30 s. A child that ran for 60 s or longer
  restarts after 1 s again.
- The chat's questions and approvals use the existing relay leg (`assistant-leg.ts`). With no Desktop attached, the
  service leaves them open, so the Telegram card is the one that answers them.
- A crashed child leaves its session lease behind, and the lease reads as held until its last heartbeat is 15 s old.
  The next child retries the load every second for up to 30 s. A session still held after that, or one that cannot be
  loaded, is replaced by a new one and the owner is told in Telegram that the chat starts over.
- History and model survive a restart because `session/load` replays the stored session and restores its recorded
  model.

### Provisional decisions

1. **A turn interrupted by a restart is dropped, and the owner is told in Telegram.** The service records the running
   turn before sending it (at most once). A child crash, or a daemon that stopped mid-turn, leaves that record. The
   next start posts "The assistant restarted while it was working on …; send it again if you still need it" and does
   not run the turn again. Re-running could repeat side effects (a confirmed tool call), so that needs the owner.
2. **An unanswered card in a turn the service started expires at the existing permission/question wait.** A prompt
   from a client that declares the `assistantService` capability may carry `_meta.keryx.unwatched`. The server then
   treats that turn as unwatched, like a project reply: `KERYX_ASSISTANT_PERMISSION_WAIT_SEC` (default 5 min)
   declines it, and the Telegram card closes as expired. Without the capability, the mark is ignored.
3. **The chat Desktop spawns does not run while the service is on.** A `keryx acp --profile assistant` whose parent is
   not the live service named in `service.json` refuses to open a session, and stays out of the chat
   inbox. The service child is recognized by its parent pid, or by `KERYX_ASSISTANT_SERVICE_PARENT`, which survives
   the CLI's own re-exec. In the other direction, the service does not start its child while a live Desktop chat
   listener holds `chat-listener.json`; it waits in the `waiting-for-desktop-chat` state.
4. **Project work while Desktop is closed is out of scope for slice 1.** The chat answers what its own tools answer.
   A project session still needs Desktop (or the Hub machine). Slice 5 below keeps that need and lets an attached
   Desktop do the work.

### Slice 2: Desktop attach

- The service listens on a Unix socket, `<config>/assistant/service.sock` (mode 0600, in the owner-only assistant
  folder). Each connection is one app speaking ACP, newline-delimited, as it would to `keryx acp`. The service
  removes a stale socket file when it starts and removes its own when it stops.
- `keryx assistant attach` pipes its stdin and stdout to that socket and does nothing else. It exits 1 with a message
  when no service listens, and 0 when either side closes.
- Keryx Desktop's assistant chat starts `keryx assistant attach` (the bundled keryx) instead of
  `keryx acp --profile assistant` when its login environment has `KERYX_ASSISTANT_SERVICE=1` and the socket exists.
  Otherwise it starts the chat as before.
- The service multiplexes the apps onto its one connection to the child:
  - `initialize` is answered from the child's own answer, so an app sees the chat's real capabilities and profile.
  - `session/new` opens the hosted session. A `session/load` of the hosted id does the same; a load of any other id
    gets `-32002` (unknown session), which is what Desktop treats as "gone" before it asks for a new session. The
    service reloads the hosted session in the child for that app, and the replay goes to that app only. Loads run
    one at a time.
  - An app's `session/prompt` joins the service's turn queue behind Telegram's. Its answer goes to that app; the other
    apps are shown its user line and see the turn's updates live.
  - Other requests are forwarded with the app's id rewritten, and answered to that app.
  - The chat's questions and approvals (`session/request_permission`, `_keryx/ask_user`) go to every app that has
    opened the chat, and to an app that opens it later while they are still open.
- **Attach during a turn.** A client that declares `assistantService` may reload the held session while a turn runs.
  The server then replays the history up to that turn and the turn's updates so far (the user line included), marked
  `_meta.keryx.replay`, instead of refusing the load as busy. Without the capability the load is refused as before.
  The server keeps a running turn's updates only for that client, up to 5 000 updates per turn; past that the replay
  says how many were left out.
- `service.json` gains `attached`, the number of apps connected now.

### Provisional decisions for slice 2

5. **There is one chat.** `session/new` from an attached app only names the hosted session, with
   `_meta.keryx.hostedChat`, and replays nothing; the app then opens it with `session/load`. Desktop's "New chat" does
   not start another session while the service is on: it leaves the chat on screen and says why.
6. **The service offers the chat its own capability set,** as in slice 1. Desktop's own capabilities (file reads,
   operator cards, send to project) are not passed to the child, so a project send from the attached Desktop is not
   available yet. It comes with project work (decision 4). Slice 5 changes this for project sends only.
7. **Desktop decides from its login environment and the socket,** not from `service.json`. Windows is not supported:
   Desktop on Windows always starts the chat itself.
8. **The socket is protected by its file mode only** (0600 in an owner-only folder). There is no peer credential
   check.
9. **An app's turn is watched.** It is not marked unwatched, so its questions wait for an answer like a Desktop turn
   always did. If the app detaches, Telegram is still able to answer them.
10. **When an app detaches,** its queued prompts are dropped, a running one finishes, and its reply is discarded.
    Attach and detach never stop the child or end the session.
11. **A child restart** withdraws the open questions from the apps and fails their requests in flight. The apps stay
    attached and their next prompt runs on the new child. Only a Telegram turn gets the decision 1 note.
12. **The first answer wins.** When two apps hold the same question, the first answer is sent to the chat and the
    other apps get `$/cancel_request`; a late answer is dropped. Between an app and Telegram, the request registry
    decides, as it does for a Desktop chat today: the Telegram card closes when the app answers, and the app's card is
    withdrawn when Telegram answers.

## Consequences

- With the flag off, nothing changes. `chatHost` is not passed, no state files are written, and `serviceOwnsChat` is
  false because there is no `service.json`.
- With the flag on in the daemon but not in Desktop's login environment, Desktop starts its own chat, which refuses to
  open a session (decision 3) and tells the owner to start Desktop with the flag.
- `keryx assistant status` and Desktop's Status panel show the hosted chat: its state, restarts and attached apps
  (`chatService`, read from `service.json`; null when the pid in it is gone).
- `keryx assistant run --dir <dir>` works with the service only when the folder is named `keryx`: the child finds its
  configuration through `XDG_DATA_HOME`, which is set to the folder's parent. Any other `--dir` logs why and keeps
  the chat in Desktop.
- A turn the service started that cannot be sent (`session-busy`, for example during a project reply) is put back at
  the head of the queue and retried after a second.

## Verification

- Unit tests: `src/acp/assistant-service.test.ts` (in-process chats: queue, crash, restart with model, stop mid-turn,
  open questions, busy retry, backoff, waiting for Desktop, expiry at the wait), `src/assistant/service-state.test.ts`,
  `src/acp/server-service-turn.test.ts`, `src/commands/assistant-service-host.test.ts`, and
  `src/acp/assistant-service-guard.process.test.ts` (a real `keryx acp` refusing while a service runs).
- Scenarios: `test/scenarios/assistant/service.scenario.test.ts` runs the daemon against the fake Bot API with a real
  child process and a replayed model. It covers a message answered with no Desktop, a question answered from
  Telegram, a question expiring at the wait, a child crash mid-question, and a daemon restart that keeps the session.
- Slice 2 unit tests: `src/acp/assistant-service-attach.test.ts` (initialize, open and replay to one app, an app's
  prompt, attach during a turn with its open question, two apps answering one question, a child restart under an
  app, and `attachToService` over the real socket), and `src/acp/server-service-turn.test.ts` (a client without the
  capability is still refused a load during a turn, and its replays are not marked). Desktop:
  `assistant_chat_attaches_to_the_service_only_with_the_flag_and_a_listening_service` and
  `assistant_launch_attaches_through_the_bundled_keryx_while_the_service_listens` in `assistant_chat.rs`.
- Slice 2 scenarios, in the same file, attach over the socket through `attachToService` to a real child: attach during
  a Telegram turn's question and answer it from the app (the Telegram card closes), answer from Telegram while the app
  shows the same card (the app's card is withdrawn), and attach and detach between Telegram turns.
- Live, 2026-12-21, on macOS with real Telegram and a real model: with Desktop closed a message was answered in 9 s, a
  question was answered from its Telegram buttons, a daemon restart kept the session, and a chat process killed with
  SIGKILL came back in 12 s on the same session. Keryx Desktop attached and showed the Telegram conversation. Three
  defects found and fixed: a crash lost the session (the lease, above), an attached Desktop showed an empty chat
  and "New chat" repeated its replies (decision 5), and the crash scenario had killed only an outer process, so it missed the first one.
- Not verified: an installed daemon under systemd, voice messages through the service, and a 24-hour run.

## Slice 4: start at login

- `keryx assistant autostart on` installs one unit per user: the LaunchAgent `com.keryx.assistant` on macOS, the user
  service `keryx-assistant.service` on Linux. The system runs `keryx assistant run` directly, so it is the process it
  watches, and starts it again after a failure (about 10 s apart).
- `stop` ends the process with exit code 0, which both systems take as "leave it stopped" until the next login. `start`
  goes through the system while autostart is on for the same data folder, so a restart after a failure still works.
- The unit keeps the assistant's switches, `PATH` and the data folders from the shell that ran `on`. Keys and tokens are
  never written; `on` names those it left out.
- An agent's `shell_exec` of `autostart on|off` asks the operator in every mode, like the other scheduler commands.
- The assistant's standard error goes to `assistant/assistant.log`, also when it is started by hand; it was discarded
  before. The log is cut to its end when the assistant starts, not while it runs.
- Live, 2026-12-21, on macOS: `on` started the service under launchd with the switches from the plist; after a SIGKILL of
  the assistant launchd had it back in 8 s on the same chat session, with no chat process left behind; `stop` kept it
  stopped, `start` brought it back through launchd, and `off` removed the job and the file. Not verified: a real login,
  and systemd.
- Desktop's "Start the assistant when Keryx Desktop opens" stays as it is: it runs `assistant start`, which finds the running
  assistant.

## Slice 5: project work through an attached Desktop

- **Status:** Implemented (2026-12-23), not checked live. The owner decided that the background chat hands project work to
  an open Desktop, and that with none attached it says so and sends nothing. Opening sessions with Desktop closed stays
  out of scope. Decisions 13–22 say how, and are provisional.

### Problem

The service initializes the child without the project-send capabilities (decision 6), and the child reads them once, at
`initialize`. So `project_session_send`, `_ask`, `_stop` and `_set_model` refuse even with Desktop attached. The service
also treats a request that is not a card in three ways that would be wrong for a send: it shows it to every app, shows it
again to an app that attaches later, and forgets it once it is withdrawn, so a late answer is lost.

### Shape

```
app: initialize { assistantSendToProject, … } ─► service: picks one project app
service ─► child: _keryx/assistant/project_client { capabilities | null }      (each time it changes)
child: project_session_send, after its card ─► _keryx/assistant/send_to_project ─► service ─► the project app only
project app: answer, later _keryx/assistant/project_reply ─► service (only from the app that took it) ─► child
```

### Provisional decisions for slice 5

13. **One app at a time does project work: the project app.** It is the first attached app that declared
    `assistantSendToProject` and has opened the chat. It stays the project app until it leaves; then the next such app
    takes over, in the order they attached. The sessions it opened are its own, so an ask, a stop or a model switch
    reaches the app that has them, and no table of sessions is needed. The child is told this app's capabilities, never a
    union, so an older Desktop works within what it declares. An app that opens the chat again (a view switch) keeps its
    place.
    - Rejected: the app that attached last, or the one the message was typed in. Either moves the role while the first
      app still has the running sessions, and a stop would then answer "not open in this window".
    - Cost: with two Desktops open, work asked for in the second opens in the first. A newer Desktop opened beside an
      older one does not lift the older one's limits until that one closes.
14. **The child is told by a notification,** `_keryx/assistant/project_client`. It carries the five project-send flags and
    the answer bound, or null. The same value goes into the child's `initialize`, so a restarted child knows an app that
    stayed attached before it loads the session. The child takes the notification only from a client with the
    `assistantService` capability, and the service never forwards one from an app. File reads and operator cards stay out
    (decision 6).
15. **The tools ask at each call.** They are already offered in every assistant session and refuse when they cannot work,
    so the tool list does not change. The part of `AcpAssistantToolsInput` that depends on the client becomes one
    function, read before the card and again in `invoke`. A Desktop that attaches in the middle of a turn serves the next
    call of that turn. One that leaves while the card is open makes the confirmed call refuse, with nothing sent. The wait
    is worked out per call too, since it comes from the app's stated bound.
16. **A request goes to the project app only, once.** The service keeps `send_to_project` requests apart from the cards
    and does not show them to an app that attaches later. An answer counts only from the app that got the request. With no
    project app when the request arrives, the service answers
    `{ opened: false, reason: "closed: Keryx Desktop was closed before it got the request" }`.
17. **An app that leaves before it answers leaves the outcome unknown.** The service answers with the error Desktop
    already uses for this, code `-32000`, and the child treats it as a request that ended without an answer. The tool says it
    is unknown whether the text was sent, no reply is awaited, and a done card is not marked "not continued". Nothing is
    sent again, even when the same Desktop is back a second later.
18. **A withdrawn request stays with its app until it is answered.** The withdrawal goes to that app only, and a late
    answer still reaches the child, which reports it in the chat. When the child ends with a send open, the app is told
    to withdraw it. If the app then answers that something was done, the owner gets a note in Telegram that says what: the
    text arrived, the turn stopped, or the model changed. When the service itself stops with a request open, the note
    says that the outcome is unknown.
19. **A reply is taken only from the app that took the text.** When that app leaves first, the service sends the child a
    `project_reply` with `status: "closed"` and the reason that Desktop left. The service keeps this record across a child
    restart. When the service itself stops it says nothing about these sessions: they work on.

    The chat's process keeps each awaited reply in `assistant/awaited-replies.json` (changed 2026-12-23) until its turn
    about the reply is over. After a restart, and when Desktop says `closed`, it looks for the reply in the project
    session's files: the mark of a running turn, the lease of the process that holds the session, and the history, which
    has a text marked `source: "assistant"` once its turn is over. The turn is known by its whole text; only a text that
    was cut when it was kept is known by its beginning. A turn that answered one send is written down for the others of the
    same text, whoever brought its reply, so no later process gives it to them. A running turn is waited for. A session whose process
    is gone ends the wait as `closed`, as does a text that a living session has not shown within a day. Desktop's own
    report counts too; the first of the two is taken. A turn about a reply that this process's end cut short is started
    again, at most three times, and its done card is not written twice. After that the chat and its topic say to look
    in that session.
20. **Requests of project sessions do not need the app.** They go through the broker's files, so `project_requests_list`
    and `project_request_answer` keep working while Desktop is briefly away.
21. **The project list follows the project app.** The service keeps each app's last `_keryx/assistant/desktop_projects`
    and passes on the project app's, or any app's when there is none. It sends the list again after a child restart, which
    loses it today. When the app leaves, the last list stays, so `projects_list` still answers.

22. **Desktop attaches by itself.** While the service listens and no window has the chat, one window mounts the Assistant
    view hidden, and it attaches: when Desktop starts, when the service starts later, and again after the service
    restarted. Every window looks every 5 s; an attempt that fails is repeated ever more rarely, at most once a minute.
    - The host takes such a start only when a service listens on the socket, and only while no other window has the chat.
      It runs `keryx assistant attach` and never `keryx acp`, so it starts no chat, and a chat Desktop runs itself is left
      alone. With the background chat off nothing is mounted.
    - Attaching opens the hosted session and starts no turn. The view is not shown and takes no focus. The chat's
      permission mode is left as it is; Desktop's saved mode is applied when the owner opens the view, as before. The
      hosted chat keeps the mode the owner chose last in the assistant folder, so a restart does not put it back in Ask.
    - When the window that has the chat closes, another one attaches.

23. **The task editor opens in the app the turn was typed in** (2026-12-30). The service declares `prepareSchedule` to
    the child in every session, so the chat is always offered `schedule_editor` and `schedule_list`, the two schedule
    tools that change nothing. A `_keryx/prepare_schedule` request goes only to the app that typed the running turn, not
    to the project app: the operator is in front of the window they wrote in. If that turn came from Telegram, or the app
    has no editor or left, the answer is `{ prepared: false }` and the tool says that nothing was stored. Operator cards
    stay out (decision 6), so the tools that store a schedule are still not offered behind the service.

### What the assistant says without Desktop

> project_session_send refused: no Keryx Desktop is attached, and this chat reaches project sessions only through it;
> nothing was sent. Tell the operator to open Keryx Desktop and ask again

The other tools say the same in their own words, before any card is shown, and a done card's **Continue** gives the same
reason.

### What does not change

- Every card asks as before. The service passes `send_to_project` on unchanged, with the permission mode and the
  `workOrigin` the child set. Work the owner asked for in Telegram follows the session's mode, never past Trust, and what
  can do harm asks only the owner; work from a forwarded message, or whose origin is unknown, asks before every change.
- Desktop's side of a send: it already declares the flags at `initialize`, runs each request id once, and sends the
  answers and replies above.
- A chat Desktop runs itself (`switches.service` off) reads its client's capabilities as before.

### Tests

- `src/acp/assistant-project-app.test.ts`, service with a scripted child: attach, detach, a second app, an app without the flag, a view switch. A request reaches
  one app and is not repeated to a later one, and an answer from another app is ignored. The app leaves before the
  answer, before the reply and after a withdrawal. The child restarts with an app attached. An app cannot send
  `project_client`.
- The same file, service with the real server in the same process: a Telegram turn sends and gets the reply. The app
  attaches or leaves in the middle of a turn, and while the card is open. Ask, stop and model choice. The origin is kept
  from the Telegram message to the request.
- An errand's reply after a restart is in `assistant-errands.test.ts`, a Continue without Desktop in
  `assistant-tools.test.ts` and `done-card.test.ts`.
- Desktop attaching by itself: `AssistantChat.dom.test.tsx` (hidden attach, a second window, a service restart, failing
  attempts, the background chat off) and the `assistant_background_…` and `assistant_service_listens_…` tests in
  `assistant_chat.rs`.
- Not covered by them: a real Desktop with real Telegram. That is checked by hand.
