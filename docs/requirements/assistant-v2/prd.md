# PRD: Assistant v2

Acceptance criteria are numbered `AV-<phase>.<n>`. Each must be checkable by a test, a scenario in the P1 gate, or a
named live-checklist step. "Surface" means any of: the assistant chat in Desktop, the Desktop card queue, a project
session view, the assistant's Telegram topic.

## User stories

- **U1.** As the owner, I write to the assistant in Telegram from my phone and get an answer whether or not Keryx
  Desktop is open.
- **U2.** As the owner, when I answer a question or approval anywhere, every other surface shows it answered, by whom
  and where, within seconds, and nothing asks me again.
- **U3.** As the owner, I can see what the assistant may do, and every action that changes something reaches me as a
  card I can read on a phone.
- **U4.** As the owner, a release I am handed has passed the same end-to-end scenarios I would run by hand.
- **U5.** As the owner, on my phone I can see a diff summary before approving, be told when a session's task is done,
  and read a short daily digest.
- **U6.** As the owner, I know what the assistant and the sessions it drives spent today and it stops before a limit I
  set.
- **U7.** As the owner, I can give the assistant an errand that takes hours ("run the review in VFE and come back with
  the result") and it reports back when the errand ends.

## P0 — Release gate and live-run minors

- **AV-0.1** A release tag can be pushed only for a commit on which the `main` CI run (its `typecheck-and-tests` job runs the full suite) is green; the tag
  helper refuses otherwise and says which run is missing or red. `release.yml` keeps a tag as its only trigger.
- **AV-0.2** A test that fails intermittently can be quarantined by name with an owner, a reason and an expiry date;
  quarantined tests run in a separate non-blocking job and are listed in its summary. An expired entry fails CI.
- **AV-0.3** The Desktop Assistant Status panel refreshes on its own when the daemon, sessions or pending requests
  change, without pressing Refresh.
- **AV-0.4** A "Reply from a project session" bubble in the assistant chat offers no Edit action.
- **AV-0.5** When the assistant relays a project session's question, it does not raise the same question again as its
  own ask_user; a scenario covers it.

## P1 — Scenario gate

- **AV-1.1** A scenario harness runs the assistant end to end against a fake Telegram Bot API, real ACP plumbing, a
  real project session on a fixture repo, and a model replaying recorded replies.
- **AV-1.2** At least these scenarios pass in CI on every PR that touches `src/assistant/`, `src/acp/assistant-*`,
  `src/acp/client-requests.ts` or `apps/desktop/src/assistant/`:
  1. Telegram question → assistant answers in Telegram and in the chat.
  2. Project session asks a question with options → Telegram shows one button per option → press → session continues.
  3. Answer in Desktop → the Telegram card shows where it was answered.
  4. Assistant's own ask_user times out → its card disappears from every surface.
  5. Relay an owner answer → confirmation card → confirm → session continues.
  6. Start a session in a project on a chosen model; switch its model between turns.
  7. `keryx_query` read; a changing verb goes to a card.
  8. Provider error → the owner sees the real error in Telegram and the chat; the next turn works.
  9. A tool blocks past its bound → the turn ends with a visible error; the next turn calls the model.
  10. Daemon restart mid-request → the request is still answerable after restart.
  11. Telegram outage and recovery → no duplicate and no lost message.
  12. External agent run with `--summary` on a fixture repo with commits.
- **AV-1.3** Recorded model replies are refreshed by an explicit command against a live provider; a scenario that
  drifts from its recording fails with a diff, not silently.
- **AV-1.4** A live checklist of at most five steps (real bot, real group, real Desktop) is part of the release notes
  template; a release records who ran it and the result.

## P2 — One request registry

- **AV-2.1** Every question and approval that reaches the owner — from a project session, the assistant chat, or a
  relay — is one record in one registry with an id, a source, a state and a history.
- **AV-2.2** States are `open → answered | withdrawn | expired`; a transition is recorded once with who, where and
  when. No surface changes state except through the registry.
- **AV-2.3** Every surface renders from registry events. A transition reaches all live surfaces within 2 s, and a
  surface that reconnects catches up from the journal.
- **AV-2.4** A late answer to a request that is no longer open is refused with a message naming the state and where it
  was settled; it never reaches the source.
- **AV-2.5** The registry survives a daemon or Desktop restart; open requests stay answerable.
- **AV-2.6** The five close sites in `src/acp/server.ts` and the per-surface close handling in the Desktop hooks are
  removed in favour of registry calls.

## P3 — Assistant as a service

- **AV-3.1** The assistant's agent loop runs in a long-lived process managed by `keryx assistant start/stop`; it keeps
  running with no Desktop window open.
- **AV-3.2** Desktop's Assistant screen attaches to that running chat and detaches without ending it; two attached
  Desktops see the same chat.
- **AV-3.3** A Telegram message with no Desktop open is answered; the "chat is not open" refusal is gone.
- **AV-3.4** Approvals for the chat itself go to Telegram when no Desktop is attached, and to both when one is.
- **AV-3.5** The roles split holds: the assistant uses one general topic per machine; per-session work goes through the
  remote hub; one bot token is refused for both.
- **AV-3.6** Chat history, model choice and queue survive a restart of the service.

## P4 — Capabilities, not allowlists

- **AV-4.1** Every action the assistant takes on a project or on Keryx is a typed tool with a declared capability:
  `read`, `change-with-card` or `never`. A list of all capabilities is printed by `keryx assistant capabilities`.
- **AV-4.2** What the assistant may approve for project sessions is decided by the capability of the action, not by
  matching shell text; `shell-answerable` matching is removed from that decision.
- **AV-4.3** Every `shell_exec` the chat runs is written to an audit journal with the command, project, mode and
  result; `keryx assistant audit` lists them.
- **AV-4.4** Text from projects, sessions and tools reaching the chat stays marked untrusted, and a scenario shows an
  injected instruction in a tool result does not cause an action.

## P5 — Phone-first operator

- **AV-5.1** An approval card for a file change shows a diff summary (files, lines added and removed, first hunk) in
  Telegram, with a link to the full diff in Desktop.
- **AV-5.2** When a session the assistant started finishes its task, Telegram gets one "done" message with the result
  summary.
- **AV-5.3** A daily digest at a time the owner sets lists what ran, what waits on the owner, what failed and spend.
- **AV-5.4** Cards offer Approve, Reject, Ask and, for a finished task, Continue; every button settles through the
  registry.
- **AV-5.5** Voice notes (already transcribed by the local `kesha` CLI in `src/assistant/voice.ts`) keep working when
  the agent loop runs in the service (P3); the transcript is shown before the reply, and a P1 scenario covers it with
  an injected `KeshaRunner`.

## P6 — Memory, budget, errands

- **AV-6.1** Owner decisions the assistant learns ("always ask before keryx update") are stored in keryx memory with
  their source and can be listed and removed.
- **AV-6.2** Spend is tracked per session, per project and per day for the assistant and the sessions it drives;
  `keryx assistant spend` shows it.
- **AV-6.3** The owner sets daily and per-errand limits; at 80 % the assistant warns, at 100 % it stops starting model
  turns and asks.
- **AV-6.4** An errand is a named, persisted goal with its sessions and external runs; it survives restarts, reports
  progress on request and reports once when it ends.
