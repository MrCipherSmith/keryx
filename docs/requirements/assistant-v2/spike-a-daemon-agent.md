# Spike A: the assistant's agent loop inside the daemon

Assistant v2, open question Q1 (service shape). Spike date: 2026-12-20. Branch:
`fix-/av2-spike-a-daemon-agent-b79462` (draft, not pushed, no PR), cut from PR #1663 (registry on by default).
Compare with spike B (a keryx session with the `assistant` profile hosted in the daemon), which has the same sections.

## Summary

Shape A works with very little code. The daemon (`runAssistant`) starts the same ACP server Desktop spawns today
(`runAcpServer`, profile `assistant`) in its own process. A small headless client, `src/acp/assistant-host.ts`, does
what Desktop does today:

- it takes each Telegram line (`_keryx/assistant/incoming`) and sends it as the next prompt, one turn at a time;
- it leaves the chat's permission asks open, so the existing assistant leg (`src/acp/assistant-leg.ts`) puts them on
  Telegram as cards;
- it keeps the chat's session id and reopens the chat with `session/load` after a restart.

**`src/acp/server.ts` needed no change.** The relay, the mirror, the cards, the registry and the turn status all
worked unchanged, because the server already treats the chat client as one more surface.

What the spike proves, with Desktop absent and the owner acting only in a fake Telegram:

- a Telegram line is answered in Telegram;
- the chat's approval reaches Telegram, and the owner's press there lets the tool run;
- after a daemon restart the chat comes back with its history, and a line sent while the daemon was down is answered.

An in-process `attach` seam also shows how Desktop would join the running chat:

- two attached clients see the same chat;
- detaching does not end the chat;
- a client that attaches late gets the chat so far;
- an approval goes to both the app and Telegram, and the first answer settles both.

What it does not prove:

- **The attach transport is missing.** There is no socket and no `keryx assistant attach` command, and Desktop still
  spawns its own chat. This is the real cost of A.
- **Model choice after a restart** holds by design but was not tested.
- **AV-3.5 (roles split)** was out of scope.

Code: 3 new files and 2 changed files, 659 lines in total, of which the spike test file is 270:

| File | Lines | What it is |
|---|---:|---|
| `src/acp/assistant-host.ts` | 312 (new) | The headless client |
| `src/assistant/process.ts` | +21 | `hostChat` option: started after the lock, stopped first |
| `src/commands/assistant-hosted-chat.ts` | 49 (new) | CLI wiring behind `KERYX_ASSISTANT_HOSTED_CHAT=1` |
| `src/commands/assistant.ts` | +7 / −1 | Passes `hostChat` when the flag is on |
| `test/scenarios/assistant/daemon-hosted-chat.scenario.test.ts` | 270 (new) | 6 scenarios |

Run output:

```
$ GIT_TEMPLATE_DIR=$(mktemp -d) bun test test/scenarios/assistant/daemon-hosted-chat.scenario.test.ts
[spike-a] card text: "✅ <b>Allowed</b> · <b>Assistant chat</b> · touch …/assistant-cwd/approved.txt"; buttons: ["✅ Allow","❌ Deny","📋 Copy"]
[spike-a] telegram card after the app answered: "↩️ <b>Answered in the assistant chat</b> · <b>Assistant chat</b> · touch …/both.txt\n<i>answered in the assistant chat</i>"
 6 pass
 0 fail
 18 expect() calls
Ran 6 tests across 1 file. [705.00ms]
```

No regression:

- `src/assistant/process.test.ts`, `src/commands/assistant.test.ts` and all of `test/scenarios/assistant/` pass (108
  tests in 13 files, 0 failures).
- `tsc --noEmit` is clean.
- `eslint` on the changed files is clean.
- With the flag off, the daemon behaves as before. Test 4 is the v1 control: it still answers "chat is not open".

## AV-3.x table

Tests are named by their number in `daemon-hosted-chat.scenario.test.ts`:

1. A Telegram line is answered by the chat the daemon hosts (`:115`).
2. A chat approval goes to Telegram, and the owner's press there lets the tool run (`:132`).
3. After a daemon restart the chat is reloaded with its history, and a line sent while down is answered (`:160`).
4. Control (v1): without the hosted chat, the daemon refuses a Telegram line as "chat is not open" (`:188`).
5. Two attached clients see one chat; detaching ends nothing; a late client catches up (`:212`).
6. With a client attached, a chat approval goes to both, and the app's answer settles the Telegram card (`:248`).

| Criterion | Status | Evidence |
|---|---|---|
| **AV-3.1** The agent loop runs in a long-lived process managed by `keryx assistant start/stop`, with no Desktop open | **Met** | The chat starts once the daemon holds its lock, and stops first on the way out (`src/assistant/process.ts:245-251`, `:439-440`). The CLI `run` verb passes it in when `KERYX_ASSISTANT_HOSTED_CHAT=1` (`src/commands/assistant.ts:714-719`, `src/commands/assistant-hosted-chat.ts`), building the provider the way `keryx acp --profile assistant` does. Tests 1–3 and 5–6 run with no Desktop stand-in. Not run against the real global daemon or a live provider, by the spike's rules. |
| **AV-3.2** Desktop attaches and detaches without ending the chat; two Desktops see the same chat | **Partly** | The seam is proven in-process by test 5, using `AssistantHost.attach` (`src/acp/assistant-host.ts:283`): fan-out of every server frame, catch-up replay of the session's updates and of still-open asks, and an echo of every prompt as `user_message_chunk` (`:174`), because the server echoes a client's own prompt to nobody. **Not built:** a socket per Desktop, a `keryx assistant attach` stdio bridge, and Desktop's `useAssistantChat` switching from spawning `keryx acp --profile assistant` to attaching. The host would also have to answer Desktop's own `initialize` / `session/load` locally, and forward `session/cancel` and `session/set_config_option` with remapped ids. |
| **AV-3.3** A Telegram message with no Desktop open is answered; the "chat is not open" refusal is gone | **Met** | Test 1. The host advertises `assistantIncoming`, so the server's chat bridge writes `chat-listener.json` with the daemon's own pid (`src/acp/assistant-chat-bridge.ts:276-281`). `chatListening` is then true whenever the daemon lives, and `NOT_OPEN` (`src/assistant/callbacks.ts:687`) is never reached. Test 4 is the control: without the host the refusal still appears. The `NOT_OPEN` text and branch can be deleted once A ships. |
| **AV-3.4** Chat approvals go to Telegram with no Desktop attached, and to both when one is | **Met** (no Desktop); **met in-process** (both) | **No Desktop:** test 2. The host leaves `session/request_permission` open (`assistant-host.ts:200-204`). The assistant leg with asker `assistant-chat` writes the broker row, the daemon's escalation posts it with ✅ Allow / ❌ Deny buttons, the owner's press runs the command, and the card reads "✅ Allowed". **Both:** test 6. The attached app and Telegram both get the ask. The app answers first, a second answer is dropped by the host, the command runs, and the Telegram card loses its buttons with the text "↩️ Answered in the assistant chat". A turn started from Telegram keeps the server's 5-minute permission wait (`server.ts:3967-3976`), so a Telegram turn nobody answers ends on its own. |
| **AV-3.5** Roles split: one general topic per machine, per-session work through the remote hub, one bot token refused for both | **Not addressed** | Shape-neutral. The daemon already keeps one machine topic plus per-driven-session topics (`src/assistant/session-topics.ts`, `flushDrivenSessions` in `process.ts`). Moving those to the remote hub, and a one-token guard (none exists in `src/`; only the comment at `src/assistant/telegram-config.ts:3`), is the `origin/docs/telegram-roles-split` work, the same under A or B. Under A the assistant stays a separate session kind, so `/remote-control` from the shell does **not** come with it. That is B's claimed advantage, not tested here. |
| **AV-3.6** Chat history, model choice and queue survive a service restart | **Partly** | **History: met.** Test 3. `hosted-chat.json` keeps the session id (`assistant-host.ts:103-106`), the new daemon reloads it with `session/load` (`:252-262`, `reloaded === true`, same id), and the model after the restart is sent the turn from before it. **Model: by design, not tested.** An explicit switch in the assistant profile is saved as the chat's own `chat.provider` / `chat.model` (`acpProfileServeOptions` → `rememberModel`, `src/commands/acp.ts:589-601`). The CLI wiring reads it again at start (`readAssistantChatSelection` in `assistant-hosted-chat.ts`). **Queue: partly.** Lines not yet polled stay with Telegram, so test 3's line sent while down is answered. Lines polled but not yet handed to the chat stay in `chat-inbox/` (10-minute TTL). Lines the host has taken but not started are in memory and are lost on restart; see Risks. |

## Cost

### Files a production A touches

Estimates: about 12–15 files and 1.5–2.5k changed lines, tests included.

- `src/acp/assistant-host.ts`, productionized (about 400 lines):
  - a durable prompt queue;
  - forwarding of `session/cancel` and `session/set_config_option` from attached clients, with remapped ids;
  - local answers to an attaching client's `initialize` and `session/load`;
  - a cap on the frame log used for catch-up. Today it is unbounded.
- The attach transport, new (about 300 lines): a Unix socket in the assistant directory, owner-only.
- A `keryx assistant attach` stdio bridge (about 100 lines), so Desktop's ACP client stays a stdio client and only
  the spawned command changes.
- `apps/desktop/src/assistant/useAssistantChat.ts` and the host bridge that spawns the chat: attach instead of spawn,
  keeping the v1 spawn path behind a flag. This is the riskiest Desktop code. The spec already requires the flag (§6).
- `src/assistant/process.ts`, `src/commands/assistant.ts`, `src/commands/assistant-hosted-chat.ts`:
  - wrap the host in the Hub session-sync sender (`serveWithSessionSync`, which `acpCommand` uses and the spike
    skips);
  - add attached clients to `keryx assistant status`.
- Delete `NOT_OPEN` and its branches (`src/assistant/callbacks.ts:169`, `:687`, `:710-713`).
- A launchd/systemd unit (spec P3).
- The scenario harness (`test/scenarios/assistant/harness.ts`): a variant where the World is the daemon plus attached
  clients, so all AV-1.2 scenarios run under A.

### What `src/acp/server.ts` needs

Nothing, for the core.

- One server still speaks to one client. Multi-client support lives in the host, outside the 5 185-line server.
- The only behaviour a server change could make cleaner: the server never echoes a prompt to its own client, so the
  host synthesizes `user_message_chunk` for attached clients (`assistant-host.ts:174`).

### Risky seams

- **One process for everything.** The daemon's Telegram poller shares a process with the agent loop: MCP servers,
  `shell_exec` tasks, subagents and provider streams. A hang or crash in the chat takes Telegram down with it.

  The host speaks newline JSON-RPC, so the same code can drive a supervised child (`keryx acp --profile assistant`
  over stdio) instead of an in-process server. That variant, A′, keeps crash isolation and a restart-on-crash policy,
  at the cost of one more process. Switching costs about 30 lines: a spawn in place of `runAcpServer`.
- **Shared globals.** The in-process server inherits the daemon's `process.env`, cwd and signal handlers. `shell_exec`
  from the chat runs with the daemon's environment.
- **Two hosts of one session.** While the daemon hosts the chat, Desktop's v1 spawn path must not open the same
  session. The server's lease refuses a second `session/load` as busy, which Desktop already retries forever
  (`useAssistantChat.ts:257-262`).
- **The approval route.** Leg → broker file → daemon tick → Telegram, and back through a resolution file. It works
  unchanged, but it is a file round trip inside one process. It is paced by `pollMs` (1 s by default) and adds latency
  to the AV-2.3 bound of 2 s.

### What the request registry gives for cross-process events, and what it lacks

The modules: `src/assistant/request-registry.ts` and `src/acp/request-registry.ts`.

Gives:

- one record and state machine per ask;
- an append-only journal (`requests.jsonl`) that every process `load`s at start. The first `settle` line wins, which
  is the cross-process tie-break;
- in-process `subscribe` (`request-registry.ts:259`);
- `ClientRequestBridge`, which turns each settle into one `_keryx/request` update on the ACP wire.

Under A this works in A's favour:

- the chat's registry instance lives in the daemon, so the Telegram side could render straight from `subscribe`
  instead of the broker-file round trip;
- attached Desktops get `_keryx/request` through the host's fan-out. Every surface of the chat's own asks is then fed
  from one process and one registry instance.

Lacks:

- **No cross-process event stream.** Nothing tails or watches the journal. A second process sees another's
  transitions only when it `load`s at start, or through its own wire. Project sessions in Desktop's processes still
  reach the daemon only through broker files. A does not change that.
- **Orphan expiry at start.** At start each bridge runs `expireOrphans` for `assistant-chat` and `project-session`
  records whose owner pid is dead (`src/acp/request-registry.ts:197-199`). After a service restart, the chat's open asks
  are therefore expired, not answerable. That is right, because the turn that raised them died with the process. It
  means AV-2.5 ("open requests stay answerable") holds for relayed and escalated asks but not for the chat's own asks
  across a restart, under A or B. The spike did not exercise this: both daemons in test 3 ran under one test pid.

## Risks

- **Prompt queue is not durable.** The host answers `accepted: true` as soon as it takes a line, so the bridge removes
  it from `chat-inbox/` and 👍s it, then keeps it in memory until its turn. A restart in between loses the line
  silently. Fix: accept when the turn starts, which needs the bridge's 30 s deliver timeout raised or made per-client,
  or a host-owned queue file. Needed for AV-3.6.
- **Crash coupling.** See the risky seams above. The in-process shape makes one bad tool call a Telegram outage. The
  spec's P3 soak (24 h, Desktop closed) would catch it late. A′ (the supervised child) avoids it.
- **Attach protocol is new surface.** It needs a socket, an owner-only permission check, id remapping, and catch-up
  replay bounded in size. Desktop's `initialize` / `session/load` must be answered by the host. None of this is built.
  It is where most of A's cost and bugs will be.
- **No `_keryx/ask_user` in the headless chat.** The host does not advertise `askUser`, so the model has no question
  tool while no Desktop is attached. Advertising it needs the host to leave the ask open, as it does for permissions,
  relying on the Telegram leg of the ask race. Not tested.
- **Untested against a live provider and real Telegram.** By the spike's rules: a fake Bot API and a scripted model
  only. The global daemon was never started.
- **Owner question (not asked; recorded here):** should the hosted chat run in-process, as in this spike, or as a
  child the daemon supervises (A′)? It trades one process and simpler debugging against crash isolation. This spike
  recommends A′. The owner decides.
- **Owner question:** should one machine allow both the hosted chat and Desktop's v1 spawn path at once during
  migration? The spec says Desktop keeps v1 until the scenarios pass under A. That needs an explicit rule for which one
  owns the session, or the session lease decides by whoever opens it first.

## Verdict

**Verdict: A meets AV-3.1, AV-3.3 and AV-3.4 today, with about 390 lines of non-test code and no change to
`server.ts`; AV-3.2 and AV-3.6 are partly met; AV-3.5 is shape-neutral and was not addressed.** The core risk is not
the agent loop, which ran unchanged, but two pieces of new code: the attach transport plus the Desktop switch, and a
durable prompt queue. I recommend A in its supervised-child form (A′). Because the host only speaks JSON-RPC lines,
the same code can drive a child process instead of running the server in-process, so a bad tool call or provider hang
cannot take Telegram down with the chat.

When comparing with B, weigh two things:

- B is expected to bring `/remote-control` and Hub sync with it, which A does not.
- A is expected to leave the 5 185-line `server.ts` and the shell session untouched, which B may not.
