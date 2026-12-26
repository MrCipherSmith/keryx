# Run Keryx sessions on your machines from Team Hub

Team Hub can start a full, headless Keryx session on a developer machine. An
operator picks a machine, a checkout and a profile in the Hub web UI, writes a
message, and the machine's own `keryx serve` runs the session in that checkout
under that machine's local policy. Progress streams back to the Hub, tool calls
that need approval wait for an Allow once or Deny in the web UI, and the result
comes back as a review-only code revision.

The checkout, the provider credentials and every tool call stay on the machine.
The Hub coordinates; it never runs project code or a model.

For how the Hub, machines, sessions and keys fit together, see
[Team Hub: how it works](../team-hub.md).

!!! warning "Beta"
    The feature is built and has automated tests that use real local HTTP and
    WebSocket connections. Live checks across several machines, through a Hub
    behind public Cloudflare Access, and with real providers are still pending
    owner verification. Treat it as a beta and read
    [Known limitations](#known-limitations) before you rely on it.

## What it is, and what it is not

It is:

- a way to run a Keryx session on a machine you enrolled, from the Hub web UI,
  including from a phone;
- a way to connect to a running Keryx terminal session that the person at the
  machine explicitly shared;
- the native Keryx agent, with the machine's own hooks, command guards and
  containment, run without a terminal UI;
- limited to checkouts and profiles you allow **on the machine**. The Hub cannot
  widen them.

It is not:

- a remote shell or a browser terminal;
- a runner for Codex, Claude or OpenCode. The native Keryx agent is the only
  executor;
- a Git publisher. It does not commit, push, merge or accept a Flow for you.

## Before you start

- **A Hub that runs a release with remote sessions.** Deploying the Hub is not
  covered here; see the [operator runbook](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-remote-sessions/runbook.md).
- **A human operator login on the Hub.** Creating pairing codes, starting
  sessions, answering approvals and cancelling are operator actions. A reviewer
  can read machines and runs but not control them.
- **The full Keryx install on each machine** (macOS or Linux, `git` and `bun`
  1.3.14 or newer). The smaller Hub client package is not enough:
  `keryx hub machine` there stops with "Machine commands require the full Keryx
  executor installation".
- **A provider and model saved by `keryx shell`.** Run `keryx shell` once, connect
  a provider with `/connect` and pick a model. The `fake` provider is refused.
- **A checkout that is a Keryx project.** It must be a Git working copy with a
  `.metaproject/index.md` (`keryx init` creates it).
- **An OS sandbox for the `remote-restricted` profile.** macOS has one built in.
  Linux needs `bwrap` (bubblewrap) on `PATH`. See [Platform support](../limitations.md#platform-support).
- **`keryx serve` set up once**, because it hosts the connection to the Hub. The
  commands are below the list.

```sh
keryx serve config init
keryx serve token issue
```

[Drive keryx from a bot or another product](drive-keryx-remotely.md) explains
what these two commands do.

To check that this build can serve remote sessions, run `keryx hub machine readiness`.
It needs no pairing or network, prints a JSON line and exits non-zero unless
`releaseReady` is `true`.

## 1. Enroll a machine

In the Hub web UI:

1. Select the project the machine may work on.
2. Open **Machines**, type a **Machine display name** and click **Create
   enrollment code**.
3. Copy the code. It is shown once, works once and expires after 10 minutes. It
   enrolls the machine for the selected project only.

On the machine, put the code in a short-lived environment variable. The command
reads it from there, so it never appears in an argument or in shell history:

```sh
export KERYX_HUB_PAIR_CODE='<code from the Hub>'
keryx hub machine pair --url https://hub.example.com --code-env KERYX_HUB_PAIR_CODE
unset KERYX_HUB_PAIR_CODE
```

On success it prints `Machine paired. Add an explicit local checkout allowance
before execution.`

- `--url` is the Hub origin only: `https://host[:port]`. Plain `http` is accepted
  only for `localhost`, `127.0.0.1` and `[::1]`. A path, query string or
  credentials in the URL are refused (`invalid-hub-url`).
- A machine can be enrolled once per Hub URL; a second `pair` for the same URL
  stops with `already-paired`.
- The machine secret and the enrollment live in `hub-machines/<hub-id>/` under
  the Keryx user directory (`~/.local/share/keryx`, or `$XDG_DATA_HOME/keryx`),
  in owner-only files. Nothing is written to your repository.
- `<hub-id>` is the SHA-256 of the Hub origin, which is also the name of the
  directory above. You only need it when the machine is enrolled with more than
  one Hub: then every later command needs `--hub <hub-id>`, or it stops with
  `hub-selection-required`.

```sh
printf '%s' https://hub.example.com | shasum -a 256    # sha256sum on Linux
```

Pairing alone lets the Hub run nothing. The machine now appears on the Machines
screen with its **Project scope**; that is the `<project-id>` you need next.

## 2. Allow a checkout and a profile

Allowing is a local action. The Hub cannot create or change it.

```sh
keryx hub machine allow \
  --project <project-id> \
  --checkout my-api \
  --path /Users/dev/code/my-api \
  --profile remote-restricted

keryx hub machine configure --candidate current --ad-hoc allow --max-runs 1
```

`allow` maps one Hub checkout id to one local checkout:

| Flag | Meaning |
|---|---|
| `--project` | The Hub project id (the machine card's Project scope). |
| `--checkout` | Your name for this checkout. Letters, digits, `.`, `_`, `:` and `-`, starting with a letter or digit, up to 200 characters. The Hub shows it as the checkout label. Each id and each path can be allowed once (`mapping-conflict`). |
| `--path` | The absolute path of the top of a Git working copy. A subdirectory is refused (`invalid-checkout`). |
| `--profile` | The remote policy profile for sessions in this checkout: `remote-restricted` or `remote-read-only`. |

The two profiles:

| Profile | Reads | Writes | Shell | Network | Needs an OS sandbox |
|---|---|---|---|---|---|
| `remote-restricted` | allowed | asks first | asks first | off | yes |
| `remote-read-only` | allowed | refused | refused | off | no |

`configure` writes the machine's local policy:

| Flag | Meaning |
|---|---|
| `--candidate current` | Allow the provider and model that `keryx shell` last saved. This is the only accepted value. |
| `--models model-a,model-b` | Optionally allow up to 15 more models from the same saved provider. Hub operators can select these models in chat. |
| `--ad-hoc allow\|deny` | Whether a session may do work that is not tied to a Flow. |
| `--max-runs 1\|2` | How many runs this machine may have active at once. |

Run `allow` before `configure`, because `configure` builds the policy from the
allowances that exist at that moment. Run `configure` again after you add an
allowance or change the saved provider or model. Each run of `configure` raises
the profile's ad-hoc consent version by one (see
[Start a session](#3-start-a-session-from-the-web)).

`pair`, `allow`, `configure` and `unpair` take the same lock as a running
`keryx serve` and stop with `machine-busy` while it is up. Stop `keryx serve`,
make the change, then start it again.

Then start the listener, which connects to every Hub the machine is enrolled with:

```sh
keryx serve
```

It prints its listening line first and `machine bridges started: 1` when the Hub
connection is up. `Hub machine: machine-policy-required` means `configure` has
not been run for that Hub. `Hub machine: machine-busy` means another running
process holds the machine. `Hub machine: daemon-lock-unproven` means a lock was
left and nothing proves its owner is gone; see
[Recover after a crash](#recover-after-a-crash).

Back in the Hub, the machine's card should show **Online**, the checkout label,
its Git HEAD, whether it has uncommitted changes, and the profile as **Ready**.
A profile that is not ready says why:

| Reason | What to do |
|---|---|
| `provider-setup` | Save a real provider and model in `keryx shell`, then run `configure`. |
| `local-policy` | The checkout has no `.metaproject/index.md`, the profile name is unknown, or the saved provider and model are not in the policy. Fix it and run `configure`. |
| `containment-missing` | `remote-restricted` needs an OS sandbox; install `bwrap` on Linux. |
| `adapter-unsupported` | The native session runtime could not be set up on this build, for example because a command in its catalogue has no implementation. Run `keryx hub machine readiness`. |
| `checkout-unavailable` | The checkout path cannot be read as a Git working copy, or it is over 10,000 entries or 20 MiB, too large for a session started from the Hub. The `keryx serve` output names the cause (`quota-exceeded` for size). A large checkout can still be shared from a running shell. |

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

Only the **author** of a shared shell or Desktop session can control it from the
Hub: claim control, send a message, stop a turn and answer an approval. Other
people with access to the project read only.

- When the shared session has a stored copy on the Hub
  ([session sync](team-hub-session-sync.md)), its author is the owner of that
  copy.
- Otherwise the author is the person who created the machine's pairing code.
  Create it while signed in as the person who will control the machine.
- When the stored copy belongs to someone other than the person who paired the
  machine, nobody can control the session from the Hub
  (`session-author-mismatch`).
- A machine paired before the session sync release has no recorded pairing
  person; control is refused with `machine-pairing-required` until it is
  [paired again](../team-hub-deployment.md#pairing-and-re-pairing-machines).
- A sign-in with the shared operator token counts as one person: every holder
  of the token is the same author.

A notification that asks for an action goes to the author only.

## 3. Start a session from the web

1. Open **Sessions** and click **New session**.
2. Choose the **Machine**, **Checkout** and **Agent profile**, give it a **Title**
   and click **Create session**. Machines that are offline, revoked or waiting
   for recovery, checkouts that are busy, and profiles that are not
   ready cannot be selected. The Hub never picks the first online machine for you.
3. Open the session and click **Claim control**. Only the tab that holds control
   can send commands; every other tab is an observer. The tab renews control while
   it stays open, and **Release control** gives it up.
4. Write the **Message** and choose the **Work mode**:
    - **Managed Flow**: pick an in-progress Flow. The message is pinned to that
      Flow's specification and criteria. On a Flow's detail page, **Run on a
      machine** opens Sessions with that Flow preselected.
    - **Ad-hoc work**: work that is not tied to a Flow. It needs `--ad-hoc allow`
      on the machine, the consent checkbox, and the **Local profile consent
      version** field set to the machine's current version (1 after the first
      `configure`, then one more for each later `configure`).
5. Choose what happens **When busy**: Reject, or Queue the message. Click **Send
   message**.
6. Follow the work under **Runs**: the actual state, a redacted progress log, and
   the approvals and cancel controls below.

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

## 4. Approvals

With `remote-restricted`, every write, shell command and delegation asks first.
The ask appears on the run as a **Tool approval** card: the tool, its risk class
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

## 5. Cancel a run

Open the run and fill in a reason, then click **Request cancellation**. You need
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

## Recover after a crash

Offline is not stopped. If the machine loses its connection, a running tool may
finish and the run then pauses at its next safe point; pending approvals expire
as denials. When the connection returns, the machine reconciles with the Hub and
the same run can go on. A duplicate start never resumes it.

If `keryx serve` itself dies mid-run (`kill -9`, power loss, out of memory), the
run stays non-terminal in the Hub and Keryx never restarts it by itself. Recover
in explicit steps. Replace `<hub-id>` as described in
[Enroll a machine](#1-enroll-a-machine); you can leave `--hub` out when the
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

## Connect through Cloudflare Access

A machine cannot complete a browser login, so Cloudflare Access admits it with a
service token. The Hub client (pairing, the machine connection and the Hub reads)
sends the token as the headers `CF-Access-Client-Id` and `CF-Access-Client-Secret`
when both of these variables are set:

- `KERYX_CF_ACCESS_CLIENT_ID`
- `KERYX_CF_ACCESS_CLIENT_SECRET`

In Cloudflare, create a service token with a clear name and an expiry you will
track. In the Access application that protects the Hub, add a policy with action
**Service Auth** that includes only that token. Keep your human policies, add no
Bypass policy, and make sure the application covers `/hub/v2/` and `/hub/v1/`.
Hand the two values to the person running the machine through your secrets
manager, not through chat.

On the machine, export them in the shell that runs `pair` and in the environment
of the process that runs `keryx serve` (for example the launchd or systemd unit):

```sh
export KERYX_CF_ACCESS_CLIENT_ID='<client-id>'
export KERYX_CF_ACCESS_CLIENT_SECRET='<client-secret>'
keryx hub machine pair --url https://hub.example.com --code-env KERYX_HUB_PAIR_CODE
```

- Set both or neither. One alone, or an empty, over-long or non-printable value,
  stops the command before any request, with `cloudflare-access-incomplete` or
  `cloudflare-access-invalid`.
- The headers go only to a Hub URL Keryx already trusts (`https`, or loopback
  `http`). Redirects, such as to the Access login page, are never followed and
  show up as a failed request.
- The token is never written to the machine's state or any file, is never put in
  a URL, and is never shown in an error.
- To rotate it, create a new token, change the Access policy, update the
  environment and restart `keryx serve`.
- The token only gets the request past Access. The pairing code, the machine
  secret and the Hub's own checks still apply, and the token grants no Hub role.

Whether Access admits a machine through your public Hub URL is proven only by a
real pairing through that URL. The tests prove the headers are sent.

## Revoke a machine

In the Hub, open **Machines**, tick **I confirm revocation of this machine** on
its card and click **Revoke machine**. Within about 20 seconds the machine's open
connections close, no new work is dispatched, and local work pauses at its next
safe point. A tool that is already running is not undone, and data the machine
already downloaded is not erased.

Then, on the machine, stop `keryx serve` and remove the local enrollment:

```sh
keryx hub machine unpair
```

`unpair` removes the local enrollment and secret and keeps the ledger. It does
not revoke the machine in the Hub; do that in the web UI. It refuses with
`recovery-required` while a launch is unresolved, so finish
[recovery](#recover-after-a-crash) first.

## Pair a machine again

Stop `keryx serve`, run `unpair`, create a new pairing code in the Hub, then run
`pair`, `allow` and `configure` as for a new machine. The Hub treats it as a new
machine: sessions of the earlier enrollment do not move to it, and you can revoke
the old entry in the web UI.

`pair` starts a new ledger. It keeps the earlier one in the same directory as
`control.<ledger-id>.sqlite` and prints its path.

Keryx 0.5.0 reused the old ledger, so a machine paired again with the same Hub
never connected and `keryx serve` kept printing `machine-disconnected`. After you
upgrade, repeat the steps above once, with a new pairing code.

When the Hub refuses a connection, `keryx serve` prints its reason as
`Hub machine: hub-refused-<code>`, for example `hub-refused-scope-denied` (the
machine claims something it does not own) or `hub-refused-recovery-required` (the
ledger is not the one this machine was paired with).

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
- **The web UI is basic.** There is a message box, history, queue and command
  forms, not a polished chat.
- **Headless checkout limits.** Starting a new headless session requires a
  workspace snapshot within 10,000 entries and 20 MiB. A headless session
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
