# Remote sessions

From the Hub you can start a Keryx session on a connected machine, or join a `keryx shell` or Desktop session that is already running there, also from a phone. The checkout, the provider keys and every tool call stay on the machine; the Hub shows progress and asks you for approvals.

!!! warning "Beta"
    The feature has automated tests over real local connections. Live checks across several machines, through a public Cloudflare Access Hub, and with real providers are pending. Read [Known limitations](#known-limitations) before you rely on it.

It is not a remote shell and not a runner for Codex, Claude or OpenCode: the native Keryx agent is the only executor. It does not commit, push, merge or accept a Flow for you.

[Connect a machine](machines.md) first. Its card has to show **Online**, and the checkout's profile **Ready**.

## Start a session from the web

1. Open **Sessions** and click **New session**.
2. Choose the **Machine**, **Checkout** and **Agent profile**, give it a **Title**
   and click **Create session**. Machines that are offline, revoked or waiting
   for recovery, checkouts that are busy, and profiles that are not
   ready cannot be selected. For a checkout that cannot be used, the form shows
   the [reason](machines.md#2-allow-a-checkout-and-a-profile). The Hub never picks the first online machine for you.
3. Open the session and click **Claim control**. Only the tab that holds control
   can send commands; every other tab is an observer. The tab renews control while
   it stays open, and **Release control** gives it up.
   ![The New session form with machine, checkout, agent profile and title filled in](../images/hub/remote-sessions-new.png)

4. Write the **Message** and choose the **Work mode**:
    - **Managed Flow**: pick an in-progress Flow. The message is pinned to that
      Flow's specification and criteria. On a Flow's detail page, **Run on a
      machine** opens Sessions with that Flow preselected.
    - **Ad-hoc work**: work that is not tied to a Flow. It needs `--ad-hoc allow`
      on the machine, and you tick **Send messages in this session without a
      Flow**. After the next `configure` on the machine you tick it again.
5. Click **Send message**. Under **Message options** you choose what happens when
   the session is busy: reject the message, or queue it.
6. Follow the work in the session: the history, the approvals and the **Changes**,
   **Checks** and **Queue** tabs. **Open run** shows one turn with its state, its
   redacted log and the cancel control.

How the machine treats the checkout:

- A new session starts at the HEAD shown in Hub and uses the files already on
  the machine, including staged, unstaged and untracked changes. The machine
  checks the checkout before opening the session. Starting a session preserves
  the working files and the Git index.
- If the checkout already had changes, the session's file and check results stay
  on the machine. This also applies when resuming the session.
- Later turns carry on from the session's own uncommitted changes. If someone
  else edits the checkout during a run, the run is marked for reconciliation and
  its result is not published automatically.
- Keryx does not stash, reset, pull or create worktrees.
- The agent has the tools the profile allows: reading and searching files,
  patching files, and shell commands. A turn is bounded; the specification sets
  30 minutes, and the production profile caps tool calls at 64 and model rounds
  at 16.

A session also has a history, an editable message queue, model and routing
settings that apply at the next idle point, a native command catalogue, and
**Resume session**, **Close when idle** and **Fork session**.

The result of a run is a review-only code revision with the machine's own check
reports, marked as self-reported. A person reviews it in the Hub. The agent
cannot accept its own work, and Git selection and delivery stay blocked for it.

**The queue.** A message sent while the session is busy can wait in the queue. A
model or routing change waits there too, when it is sent as a settings change;
the `model`, `reasoning` and routing commands cannot wait and are refused while
the session is busy.

- When the machine refuses to start a queued item, the item is sent again once
  the cause passes, ends with its cause, or waits for you and says so.
- Remove a waiting item, a suspended settings change included, with **Remove**
  in the queue panel or `/queue remove`. Editing a refused message sends it
  again. Suspended items count towards the queue limit.

**When the Hub cannot record something.** The session page then says that part of
its history or state may be missing. The machine stays online and its other
sessions go on. If the session itself is blocked, close it and start a new one.

## Approvals

With `remote-restricted`, every write, shell command and delegation asks first.

![A session waiting for a decision: the Tool approval card shows the exact patch, with Allow once and Deny](../images/hub/remote-sessions-approval.png)

The ask appears in the session, and on the run, as a **Tool approval** card: the tool, its risk class
and the exact arguments, the approval deadline, and a status line.

- Click **Allow once** or **Deny**. You need to hold control in that tab, and the
  machine must be online.
- **Allow once** covers that one call. Nothing becomes a standing grant. If the
  arguments, the policy or the run changed, the answer is refused.
- Read the status line, not only the button. **Recorded** means the Hub stored
  your answer, **delivered** means the machine received it, and **applied**
  means the machine used it. **Not applied** means it did not. An answer can be
  recorded and still not applied.
- An approval nobody answers expires after 120 seconds and counts as a Deny.
- Some confirmations can only be answered at the machine's own terminal. On those
  cards the buttons stay disabled.
- A card whose action text hides characters (bidirectional controls, zero-width or
  C1 characters) is not offered at all; the call is denied.

## Stop or cancel a run

**Stop response** in the session stops the current turn. To cancel a run with a
reason, open the run, fill in the reason and click **Request cancellation**. You need
control in that tab.

Cancellation is a request, not a switch:

1. **Requested**: the Hub recorded it.
2. **Cancelling**: the machine's live executor acknowledged it.
3. **Cancelled**: only after the machine verified that the run's own supervised
   processes stopped. If it cannot establish that, the run shows **Unknown**,
   with partial effects, and not Cancelled.

Pending approvals are denied. Files the agent already changed stay changed:
cancelling does not roll back or reset anything. If the run finished first, the
finish wins.

## Connect to a running shell

Keep `keryx serve` running with the machine enrolled and the checkout allowed.
In the interactive `keryx shell` terminal UI, at the root of that checkout, run:

```text
/remote-control hub on
```

Sharing requires exactly one matching enrolled checkout. The terminal reports
when it connects. In the Hub, select the mapped project, open **Sessions**,
select the shell under **Running shells**, and choose **Claim control** to write.
Only the shell's author can claim control (see
[Who may control a shared session](#who-may-control-a-shared-session)).
New messages go into that same shell and use its conversation history. The chat
toolbar offers `/` for `/help`, `/status`, `/usage`, and `/models`, a model
picker for the active provider, and measured turn and session usage. Changing
the model in Hub applies to that shell session. Select **Stop response** to stop
the current turn.

Eligible shell commands and small, fully visible patches requested by a
Hub-started turn can be allowed once or denied above the message field. The
terminal and Hub resolve the same question. When a question requires the
terminal, the chat tells you where to answer.

The browser receives up to the last 100 completed text messages, within a 256 KiB
history limit. With streaming support on both Hub and shell, visible reply text
appears as the agent writes it. The preview is replaced by the completed reply,
or cleared if the turn is stopped. Sharing makes this conversation visible to
people with read access to the mapped project. Disconnecting from the browser
leaves the shell running. Use `/remote-control hub status` to check sharing and
`/remote-control hub off` to remove the shell and its shared history from the
Hub. Exiting the shell or switching its conversation also ends sharing.

## Share a Desktop session

A session in Keryx Desktop can be shared with the Hub the same way. Sharing is
off by default and is per session. Use the **Share session to Team Hub** switch in the session
header, or type `/remote-control hub on` in the session. `/remote-control hub
off` stops it and `/remote-control hub status` reports it. Sharing also ends
when the session is released or the app's agent process stops. The Hub can end
a share too: the machine is unenrolled, access is removed, or another process
takes the lease. The switch then returns to Off, with no reason shown, and you
must turn it on again.

The requirements are the same as for the terminal: `keryx serve` set up, the
machine enrolled, and the session's folder allowed as exactly one enrolled
checkout with valid machine credentials.

Desktop shows one of four states: off, connecting, shared or connection lost. A
lost connection never blocks or fails a turn, and the share reconnects by
itself. That holds only for a lost connection: when the Hub ends the share
(see above), it does not come back until you turn the switch on again. While a
switch command waits for keryx, the label reads Connecting or Stopping. If keryx
does not answer in 15 seconds the switch stays pending and takes no second
command until keryx reports the state, or for up to a minute.

In the Hub web UI everyone who can open the project can read the transcript as
it streams. The session's author (see
[Who may control a shared session](#who-may-control-a-shared-session)) can also:

- send a message. It is plain text and never a slash command. The turn always
  runs with approvals required, whatever permission mode the Desktop session is
  in. While the turn is live, Desktop marks the message **Via Team Hub**; the
  mark is not kept when the session is reloaded;
- stop the running turn;
- answer an approval with **Allow once** or **Deny**.

Only two kinds of approval can be answered from the Hub, as in the terminal: a
shell command and a patch. The whole unchanged action must fit on the card and
contain no secret, and the call must not be destructive or touch credentials.
Every other approval, and every question, is answered in Desktop, and the Hub
shows that the session is waiting. Whichever side answers first wins; the other
card closes.

Model selection and command invocation from the Hub are available only for
terminal shares, not for Desktop sessions.

Privacy is the same as for the terminal share: reasoning text is never sent,
shared text passes the same redaction and size limits, and the Hub keeps a
bounded temporary copy and never runs the agent.

### Who may control a shared session

Only the session's **author** can control it from the Hub: claim control, send a
message, stop a turn and answer an approval. Everyone else with access to the
project reads only, and a notification that asks for an action goes to the author
alone. Who counts as the author, and what each refusal means:
[Who may control shared sessions](machines.md#who-may-control-shared-sessions).

## Recover after a crash

Offline is not stopped. If the machine loses its connection, a running tool may
finish and the run then pauses at its next safe point; pending approvals expire
as denials. When the connection returns, the machine reconciles with the Hub and
the same run can go on. A duplicate start never resumes it.

If `keryx serve` itself dies mid-run (`kill -9`, power loss, out of memory), the
run stays non-terminal in the Hub and Keryx never restarts it by itself. Recover
in explicit steps. Replace `<hub-id>` as described in
[Connect a machine](machines.md#1-enroll-a-machine); you can leave `--hub` out when the
machine has one Hub.

**Step 1. Read what is unresolved.** This only reads.

```sh
keryx hub machine recover --hub <hub-id>
```

**Step 2. Start `keryx serve` again.** It removes the dead daemon's lock and
socket by itself, but only if the daemon that wrote them is proven gone. If it
reports `daemon-lock-unproven` instead, make sure no other `keryx serve` runs and
ask for the reason:

```sh
keryx hub machine recover --hub <hub-id> --action release-stale-daemon
```

**Step 3. Prove the run's processes are gone.** Use a new request id and keep it.

```sh
keryx hub machine recover --hub <hub-id> --action confirm-run-absence \
  --run <run-id> --request-id <new-request-id>
```

**Step 4. Resolve the run in the Hub.** Open the run, choose the reconciliation
report under **Resolve run after local reconciliation**, enter a reason, tick the
confirmation and click **Mark confirmed stopped work as lost**. Do this within 30
seconds of the report. If that lapses, repeat step 3 with a new request id.

**Step 5. Release the local fences for that run.**

```sh
keryx hub machine recover --hub <hub-id> --action release-resolved-run \
  --run <run-id> --reconciliation <reconciliation-id> --request-id <new-request-id>
```

**Step 6. Only if step 1 listed an unresolved command with `"runId": null`**
(a queued message, a control claim or a settings change that the crash cut off),
settle it. The same step settles a command whose effect a running `serve` could
not establish:

```sh
keryx hub machine recover --hub <hub-id> --action settle-crashed-command \
  --command <command-id> --request-id <new-request-id>
```

Its answer says whether to send the command again (`resubmit`: `no`, `yes` or
`if-absent`), and the Hub takes changes of the session again. Then, in the Hub,
claim control of the session again and click **Resume session**.

A step refused with `owned-process-live` means a process of the crashed run is
still running. Stop it yourself; the command will not guess. Never delete the
ledger, lock or socket files, invent a receipt id or attach to a process by its
PID to get past a refusal.

An expired, idle session can also be released locally with
`--action release-expired-idle`, followed by **Take over released control** in
the Hub. It refuses, and stops nothing, while the Hub still waits for an answer
from the machine or shows work of the session without a known end.

A session can also stay busy without a crash, when the connection drops while the
Hub waits for an answer. Bring the machine back online: the Hub asks it about that
command again, and shows it as refused (nothing was applied) or as applied. It is
never run a second time. Only when the machine cannot tell either, `recover` lists
the command and step 6 settles it. Do not unpair the machine for this.

Every action, its pins and every refusal code are in the
[recovery runbook](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/recovery-runbook.md).

## Known limitations

- **It is a beta.** Live multi-machine runs, a public Cloudflare Access route and
  real provider trials are pending owner verification.
- **macOS and Linux, one Hub process.** Windows is not supported. There is no
  multi-instance or multi-tenant Hub.
- **Only the native Keryx agent runs.** There is no Codex, Claude or OpenCode
  adapter or arbitrary terminal. Live sharing requires the Keryx terminal UI.
- **No provider secrets, permission-floor or trust changes from the web.** A
  profile cannot be widened remotely. A confirmation that needs the machine's own
  terminal cannot be answered in the web.
- **Headless checkout limits.** Starting a new headless session requires a
  workspace snapshot within 50,000 files and 2 GiB; ignored files do not
  count. A headless session
  cannot take over another serve checkout lease. The same Hub also prevents
  its interactive and headless sessions from claiming the same mapped checkout.
  Forking requires a separate clean checkout.
- **Results are review-only.** There is no Git delivery, and nothing is accepted
  without a person.
- **Stopping is not instant.** A revoked approval grant can still apply for up to
  5 seconds, a running tool is not interrupted by revocation, and cancelling does
  not undo file changes.
- **Crash recovery is manual.** It takes explicit steps on the machine, and there
  is no web action that replaces them.
- **There is no command to remove one allowance.** `keryx hub machine` can add a
  checkout, but to drop one you unpair and pair again.
- **Logs are bounded.** Under quota pressure the progress log shows a gap, and
  log content is kept for seven days after a run ends.
- **The HTTP `/v1/turns` route of `keryx serve` still runs no tools.** Tools run in
  Hub sessions on an enrolled machine, not there.

## Where to read more

All of these are in `docs/requirements/hub-remote-sessions/` on GitHub:

- [Overview and scope](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/README.md)
- [Specification and acceptance criteria](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/specification.md)
- [Operator runbook](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/runbook.md)
- [Recovery runbook](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/recovery-runbook.md)
- [Security and authority](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/security.md)
- [Packaging and what the Hub archive does not contain](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/packaging.md)

The commands are listed in the [CLI reference](../cli-reference.md#hub-machine).
