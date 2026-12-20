# Spike B: a keryx session with the `assistant` profile hosted by the assistant daemon

Assistant v2, open question Q1 (service shape), option B. One-day spike, 2026-12-20. Draft branch
`fix-/av2-spike-b-daemon-session-7ce5c3`, not pushed, no PR. Measured against AV-3.1–3.6 of
`docs/requirements/assistant-v2/prd.md` (branch `origin/docs/assistant-v2`).

## Summary

The daemon (`runAssistant`) starts the same ACP server the Desktop assistant chat runs today (`runAcpServer`,
`assistant` profile) in its own process. The server is not changed. Because one `runAcpServer` serves exactly one
connection, the daemon becomes that connection's client: a **host** (`src/acp/assistant-host.ts`, new).

- The host takes `_keryx/assistant/incoming` (a Telegram message) itself and puts it in its queue. It runs the queue
  one `session/prompt` at a time. The queue is persisted next to the session id (`<assistant dir>/hosted-chat.json`).
- Desktops attach to the host, not to the server. The host answers `initialize` from its own. It turns `session/new`
  into a `session/load` of the one hosted session, and the server replays the transcript. It puts `session/prompt`
  in its queue and forwards everything else with the id rewritten. It also replays server requests that are still open.
  The first answer to a card wins.
- When no Desktop is attached, the host leaves a permission or question open. The chat's existing relay leg
  (`src/acp/assistant-leg.ts`, header lines 27–35) posts it to Telegram, and a press there settles it. No server change
  was needed for this.
- A Unix-socket listener (`listenAssistantHost`) lets a client in another process attach with plain newline-delimited
  ACP, as on `keryx acp`'s stdio. Desktop would spawn a stdio↔socket pipe (`keryx assistant attach`, not built)
  instead of `keryx acp --profile assistant`. Its ACP client code stays as it is.

Proof: 7 scenarios in `test/scenarios/assistant/spike-b-daemon-session.scenario.test.ts`, all passing (run three times
in a row, no flakes). They use FakeBotApi and a scripted model, with no live Telegram and no real daemon. Existing
assistant scenarios and daemon tests still pass (`bun test test/scenarios/assistant/ src/assistant/process`: 42 pass,
0 fail). `tsc --noEmit` is clean, and eslint is clean on the changed source files.

```
bun test test/scenarios/assistant/spike-b-daemon-session.scenario.test.ts
 7 pass
 0 fail
Ran 7 tests across 1 file. [619.00ms]
```

## AV-3.x table

| AV | Verdict | Evidence |
|---|---|---|
| **AV-3.1** agent loop in a long-lived process run by `keryx assistant start/stop`; runs with no Desktop | **Met in-process; CLI not wired** | `runAssistant({ chatHost })` starts the hosted chat once the lock is held and stops it in `finally` (`src/assistant/process.ts:197`, `:241`). Test `AV-3.1/3.3 …` (spike test `:159`) runs a turn with `attachedCount() === 0`. Not built: `keryx assistant run` does not pass `chatHost` yet. It needs the provider/models/turn-settings composition that `keryx acp` does (`src/commands/acp.ts:339–340`, `:595–596`) and the Hub-sync wrapper (`serveWithSessionSync`, `:657`). |
| **AV-3.2** Desktop attaches and detaches without ending the chat; two attached see the same chat | **Partly** | Met on the ACP wire. Test `AV-3.2/3.4 …` (`:192`): two clients attach and get the hosted session id and the replayed transcript. Both see the next turn and the same card. One detaches, and the chat goes on for the other. Test `AV-3.2 (process boundary) …` (`:236`) does the same over the Unix socket, then a turn runs after the client disconnects. **Gap, shown by test** `GAP (AV-3.2) …` (`:273`): a client attaching **while a turn runs** is refused. The server rejects `session/load` of a busy session (`src/acp/server.ts:4692`, "a turn is already running"). Also not done: the Desktop app itself (`apps/desktop/src-tauri/src/assistant_chat.rs:1020` still spawns `acp --profile assistant`). |
| **AV-3.3** a Telegram message with no Desktop open is answered; the "chat is not open" refusal is gone | **Met for chat turns; partly for project work** | Test `:159`: the answer is posted in the topic and the `NOT_OPEN` text is never posted. The chat's listener file now names the daemon's pid, so `chatListening` is true while the daemon runs (`src/assistant/chat-mailbox.ts:566–590`, `src/acp/assistant-chat-bridge.ts:276–281`). The refusal code is still there but cannot be reached (`src/assistant/callbacks.ts:169`, `:687`, `:711`). Production deletes it. **Not covered**: anything that drives a project session. `send_to_project`, project replies and Desktop's project list are requests that **Keryx Desktop** fulfils (`src/acp/assistant-tools.ts:45`, `src/acp/profile.ts` `assistantSendToProject` / `assistantProjectReply` / `assistantDesktopProjects`). With Desktop closed, the host has nobody to forward them to. |
| **AV-3.4** chat approvals go to Telegram with no Desktop, to both with one | **Met for questions; permission cards not run** | Test `AV-3.4 …` (`:174`): no Desktop. The chat's `ask_user` card appears in Telegram, a button press answers it, the model's second round receives "short", and the card loses its buttons. Test `:192`: with two Desktops attached, the card reaches both **and** Telegram. One Desktop answers, and the Telegram card reads "Answered in the assistant chat" (from the request registry). `session/request_permission` (operator cards) uses the same relay leg (`raceProjectedApproval`) but was not run through the host. Gap: the server treats a turn the host starts as typed in the app, so the 5-minute "nobody watches" wait does not apply (`src/acp/server.ts:3964–3980`). A card that nobody answers in Telegram holds the queue indefinitely. |
| **AV-3.5** roles split: one general topic per machine; per-session work via the remote hub; one bot token refused for both | **Not met (unchanged by shape B)** | Shape B neither helps nor hurts. The daemon keeps its machine topic. It still opens per-driven-session topics from the assistant bot (`flushDrivenSessions`, `src/assistant/chat-mailbox.ts:322`), and there is no one-token guard: `src/assistant/telegram-config.ts:3` is a comment only. The split is designed on `origin/docs/telegram-roles-split` and is not implemented. B-specific: the hosted session is a shell-profile session that carries the `/remote-control` Telegram bindings (`src/acp/server.ts:581`). They are closed by default (`telegramSessionEnabled` unset), and the host must keep them closed. |
| **AV-3.6** history, model choice and queue survive a restart | **History and queue met; model partly (by code, not run)** | History: test `AV-3.6 …` (`:305`). After a daemon stop and start, `restored === true` with the same session id. A newly attached client gets the old transcript, and the next Telegram turn's model request carries the first turn. Queue: test `AV-3.6 (queue) …` (`:332`). The daemon is stopped mid-turn with a second text waiting. `hosted-chat.json` holds `["second, still waiting"]`, and after the restart that text runs and is mirrored to Telegram. The interrupted turn itself is **not** re-run (at-most-once, `src/acp/assistant-host.ts:194`). Model: not run through the host. `session/load` calls `restoreRecordedModel` (`src/acp/server.ts:2634`, called in `handleSessionLoad`). It is covered for a reload by `src/acp/shell-session-switch.test.ts:613` ("a reload after a release restores mode, model and usage"). A new session reads `chat.provider/model` (`newSessionModel`, `src/commands/acp.ts:596`). Caveat: a chat question still open at restart is expired, not kept (see Risks). |

## Cost

### What the spike touched

| File | Lines | What |
|---|---|---|
| `src/acp/assistant-host.ts` | 399 (new) | the host (handshake, queue + persistence, client multiplexing, open-request replay) and the Unix-socket listener (~45) |
| `src/assistant/process.ts` | +10 | the `chatHost` seam: started after the lock, stopped first in `finally`; no ACP import in `src/assistant` |
| `test/scenarios/assistant/spike-b-daemon-session.scenario.test.ts` | 363 (new) | the 7 scenarios |

There was no change to `src/acp/server.ts`, `assistant-chat-bridge.ts`, `chat-mailbox.ts`, `callbacks.ts` or the request
registry: the bridge and relay leg worked untouched inside the daemon.

### Files a production B touches (estimate)

1. `src/acp/assistant-host.ts`: harden it (~+250). It needs a transcript buffer or a server replay for an attach during a
   turn. It must pass a losing duplicate answer through to the registry, which refuses it with a message (the spike drops
   it silently). It also needs peer checks on the socket, back-pressure, a log, and an attached-clients count for status.
2. `src/commands/assistant.ts`: compose the host. Extract the server composition from `src/commands/acp.ts:339–657`
   (provider, models, turn settings, `rememberModel`, `newSessionModel`, `serveWithSessionSync`) into a shared builder.
   Add `keryx assistant attach` (a stdio↔socket pipe). Show the attached clients in `keryx assistant status`.
3. `src/acp/server.ts` (5,053 lines; three small, risky changes):
   - mark a prompt as unwatched (for example in `_meta`) so host-started turns get the permission wait (`:3964`);
   - allow a replay-only `session/load` of a held session while it is busy (`:4692`), or leave the replay to the host;
   - make a host prompt that arrives during a turn the server started itself (a project's reply, `followUpStarted`) wait
     instead of being refused as busy.
4. `src/assistant/callbacks.ts`: remove the `NOT_OPEN` branch (`:169`, `:687`, `:711`).
5. `apps/desktop/src-tauri/src/assistant_chat.rs:1020`: change the argv from `acp --profile assistant` to
   `assistant attach`, with the v1 spawn kept behind a flag (spec §6 risk table). In `apps/desktop/src/assistant/*`:
   accept a session id it did not create, retire its `_keryx/assistant/incoming` handler (the host never forwards it),
   and reconcile its own prompt queue with the host's.
6. **Project work without Desktop.** This is the largest item, and **shape A needs it equally**. Today
   `send_to_project`, project replies and the project list are fulfilled by Desktop (`apps/desktop/src/assistant/*`).
   The daemon must either open project ACP sessions itself or route per-session work through the remote hub (AV-3.5).
7. A launchd/systemd unit (spec P3).

Rough size: items 1–5 are about 2–3 days with tests. Item 6 is a phase of its own.

### Risky seams

- **Capabilities are fixed at `initialize`.** The server reads `clientCapabilities` once (askUser, operatorCards,
  project sends). The host must advertise one fixed set for every Desktop it will ever have. A request that needs a
  Desktop feature must then be refused by the host when none is attached, or it hangs.
- **Two queues.** Desktop queues prompts while the chat is busy. The host queues too, and the server starts turns of
  its own (project follow-ups). Today the server refuses a host prompt during such a turn, and with at-most-once the text
  is lost.
- **One process.** A crash or hang in a chat turn (a tool, an MCP server, memory growth over the spec's 24 h soak) now
  takes Telegram polling down with it. Before, they were separate processes. Variant B′ keeps the same host but runs the
  server as a child `keryx acp --profile assistant` on the host's stdio, which restores isolation. The host code does not
  change, because it only speaks ACP to a byte stream.
- **Exclusive ownership.** The daemon holds the session lease and `chat-listener.json`. A Desktop still on the v1 spawn
  path at the same time gets `SessionLeasedError` for that session, and both processes compete for the inbox. The switch
  must be exclusive.
- **Hooks in-process.** `resolveKeryxArgv` resolves the keryx entry from `process.argv[1]`. That is correct in the real
  daemon, but in-process tests must set `KERYX_HOOKS=off` (as the spike does).

### What the request registry gives for cross-process events, and what it lacks

Gives:
- One durable record per chat question or permission, with who settled it, where and when. The daemon's Telegram card
  and the attached Desktops agree on it. In test `:192`, the Telegram card says "Answered in the assistant chat" after a
  Desktop answered, read from the record (`src/assistant/registry-closure.ts`).
- Refusal of a late answer that names the state and the place (AV-2.4), and journal replay on load (AV-2.5) for records
  whose source outlives the restart.

Lacks:
- **No cross-process push.** Subscribers are in-process. The daemon learns about a transition by reloading the whole
  journal per lookup (`RequestRegistry.load(...)` in `src/assistant/registry-closure.ts:27`) on its poll, which is
  O(journal) per card per poll. In B the daemon and the chat share one process, so one in-memory `RequestRegistry`
  could serve both and push instead of poll. The spike did not wire this: each side still loads the file on its own.
- **The chat's own requests do not survive a service restart.** `assistant-chat` and `project-session` are in-process
  source kinds (`src/acp/request-registry.ts:43`). At bridge start, `expireOrphans` expires the records of owner pids
  that are gone (`:199`). After a daemon restart, a chat question that was open is expired. That is correct, because the
  turn waiting on it is gone, but AV-2.5's "open requests stay answerable" does not hold for chat requests in either
  shape.
- **No notion of attached surfaces.** Fanning out to attached Desktops, and catching up a client that attaches late, is
  the host's job (its `openServerRequests` list). The registry journal is not used for it.

## Risks

Owner questions (only the owner can answer; not asked during the spike):

1. **A turn interrupted by a restart: at-most-once or at-least-once?** The spike drops it: the text leaves the queue when
   its turn starts, so a turn with side effects is never run twice, and the owner is not told. At-least-once would re-run
   it, which risks a repeated shell command or project send.
2. **Project work with Desktop closed: daemon-owned project sessions, or the remote hub?** AV-3.3 for anything beyond
   chat turns depends on this. AV-3.5 says per-session work goes through the remote hub. Desktop does this work today.
3. **One process or supervised child (B′)?** In-process is simpler and is what the spike measured. A child server keeps a
   chat crash from stopping Telegram polling, at a small cost.
4. **Keep the v1 spawn path as a fallback** when the daemon is not running? The spec's risk table says yes until the
   scenarios pass. The two paths must then be mutually exclusive (lease, listener file).

Technical risks found:

- An attach during a running turn is refused today (test `:273`). This is user-visible: opening Assistant in Desktop
  while a Telegram turn runs would fail.
- A card that nobody answers, from a host-started turn, holds the queue with no deadline. The permission wait applies
  only to turns the server knows are unwatched.
- A second Desktop's late answer is dropped by the host without the registry's refusal text.
- The registry poll cost grows with the journal (whole-file reload per lookup).
- Not verified at all: a real Desktop attaching (no Desktop code changed); voice notes through the host (the bridge's
  voice path is unchanged and should work, but it was not run); permission cards (only `ask_user` was run); a 24 h soak;
  live Telegram.

Note for comparison: the spike A pointer note (shared notes folder) reports that spike A also ended with
`runAcpServer` in the daemon behind a headless client. If so, the two shapes have converged mechanically. What B
commits to is that the hosted thing stays the generic server, unchanged. Rewind, Hub sync (`serveWithSessionSync`),
model switching and the session store come with it, and Desktop keeps its ACP client unchanged.

## Verdict

**Verdict: B meets AV-3.1 (in-process), AV-3.3 (chat turns), AV-3.4 (questions) and AV-3.6 (history and queue) with about
400 lines of new non-test code, a 10-line daemon seam and no change to `src/acp/server.ts`. AV-3.2 is met on the wire but
an attach during a running turn is refused today. AV-3.5 is untouched.** The assistant stays an ordinary
`assistant`-profile session of the unchanged ACP server, so rewind, the session store, model switching and Hub sync
carry over, and Desktop attaches with its existing ACP client by changing one argv. The relay leg already sends chat
approvals to Telegram when no Desktop answers. The remaining work is in three places. The host needs hardening
(replay during a turn, late-answer pass-through, socket checks). `server.ts` needs three small changes (an unwatched
prompt mark, a replay-only load while busy, follow-up versus queue). The largest piece is shared with A and is not a
reason to prefer either shape: project work with Desktop closed, which Desktop does today. I recommend B, or B′ (the
same host with the server as a supervised child) if the owner wants a chat crash isolated from Telegram polling. Before
P3 starts, the owner should settle question 2 above (where project work runs without Desktop).
