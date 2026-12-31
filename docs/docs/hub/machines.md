# Connect a machine

Connecting a developer machine lets people start Keryx sessions on it from the Hub, or follow and control a session that is already running there. This page is for the person at that machine. Pairing alone allows nothing: which checkouts and models may be used is decided on the machine, and the Hub cannot widen it.

Remote sessions are a beta and work on macOS and Linux.

![The Machines page: the form for an enrollment code and the card of an online machine with its checkout](../images/hub/machines-card.png)

## Before you start

- **A Hub.** [Install the Team Hub](install.md) shows how to get one.
- **A human operator login on the Hub.** Creating enrollment codes, starting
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

[Drive keryx from a bot or another product](../guides/drive-keryx-remotely.md) explains
what these two commands do.

To check that this build can serve remote sessions, run `keryx hub machine readiness`.
It needs no pairing or network, prints a JSON line and exits non-zero unless
`releaseReady` is `true`.

## 1. Enroll a machine

In the Hub web UI:

1. Select the project the machine may work on.
2. Open **Machines**, unfold **Create enrollment code**, type a **Machine
   display name** and click the button. Do this signed in as the person who will
   control the machine: see [Who may control shared sessions](#who-may-control-shared-sessions).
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
| `--candidate current` | Keep the model last chosen in `keryx shell` or Keryx Desktop selectable in the Hub, also after you save another one. This is the only accepted value. |
| `--models model-a,model-b` | Optionally allow up to 15 more models from the same saved provider. Hub operators can select these models in chat. |
| `--ad-hoc allow\|deny` | Whether a session may do work that is not tied to a Flow. |
| `--max-runs 1\|2` | How many runs this machine may have active at once. |

The provider and model saved on the machine are always allowed. When you choose
another one in `keryx shell` or in a Keryx Desktop session, sessions started from the Hub use it without a
separate permission: a running `keryx serve` picks it up within about a minute.
A checkout with an open Hub session keeps its model until that session is
closed. A closed session belongs to its model: to resume it, save that model
again. The Hub cannot change the saved model. It can only select that model or
one from the list, and only while the listed model's provider is the saved one.

Run `allow` before `configure`, because `configure` builds the policy from the
allowances that exist at that moment. Run `configure` again after you add an
allowance or to change the list of other models. Each run of `configure` raises
the profile's ad-hoc consent version by one (the Hub
asks for consent again).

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
[Recover after a crash](remote-sessions.md#recover-after-a-crash).

Back in the Hub, the machine's card should show **Online**, the checkout label,
its Git HEAD, whether it has uncommitted changes, and the profile as **Ready**.
A profile that is not ready says why:

| Reason | What to do |
|---|---|
| `provider-setup` | Save a real provider and model in `keryx shell`, then run `configure`. |
| `local-policy` | The checkout has no `.metaproject/index.md`, the profile name is unknown, or the checkout is not in the policy. Fix it and run `configure`. |
| `containment-missing` | `remote-restricted` needs an OS sandbox; install `bwrap` on Linux. |
| `adapter-unsupported` | The native session runtime could not be set up on this build, for example because a command in its catalogue has no implementation. Run `keryx hub machine readiness`. |
| `checkout-too-large` | The checkout is over 50,000 files or 2 GiB; ignored files do not count. Exclude large files from Git, for example in `.gitignore`. A large checkout can still be shared from a running shell. |
| `checkout-git-operation` | A merge, rebase or another Git operation is not finished in the checkout. Finish or abort it. |
| `checkout-unsupported-files` | The checkout has a file a session cannot use, for example a link to a place outside the folder or a special file. |
| `checkout-unavailable` | The checkout path cannot be read as a Git working copy. The `keryx serve` output names the cause. A Hub or a machine without the three reasons above shows this one instead; there `quota-exceeded` in the output means that the checkout is too large. |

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

## Who may control shared sessions

A live shell or a Desktop session shared with the Hub can be controlled (claim control, send a message, stop a turn, answer an approval) only by its **author**. Everyone else who can open the project reads.

- When the session has a stored copy on the Hub ([session sync](session-sync.md)), its author is the owner of that copy.
- Otherwise the author is the person who created the machine's enrollment code.
- A sign-in with the operator token is one shared person: every holder of that token counts as the same author.

| Refusal | What it means |
|---|---|
| `session-author-required` | You are not the author. |
| `session-author-unknown` | The Hub does not hold the stored session the shell names. |
| `session-author-mismatch` | The stored session belongs to someone other than the person who paired the machine, so nobody can control it from the Hub. |
| `machine-pairing-required` | The machine was paired by a release before session sync, so no person is recorded. [Pair it again](#pair-a-machine-again). |

## Revoke a machine

In the Hub, open **Machines**, unfold **Access management**, tick **I confirm revocation of this machine** on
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
[recovery](remote-sessions.md#recover-after-a-crash) first.

## Pair a machine again

Stop `keryx serve`, run `unpair`, create a new enrollment code in the Hub, then run
`pair`, `allow` and `configure` as for a new machine. The Hub treats it as a new
machine: sessions of the earlier enrollment do not move to it, and you can revoke
the old entry in the web UI.

`pair` starts a new ledger. It keeps the earlier one in the same directory as
`control.<ledger-id>.sqlite` and prints its path.

Keryx 0.5.0 reused the old ledger, so a machine paired again with the same Hub
never connected and `keryx serve` kept printing `machine-disconnected`. After you
upgrade, repeat the steps above once, with a new enrollment code.

When the Hub refuses a connection, `keryx serve` prints its reason as
`Hub machine: hub-refused-<code>`, for example `hub-refused-scope-denied` (the
machine claims something it does not own) or `hub-refused-recovery-required` (the
ledger is not the one this machine was paired with).

## What is stored on the machine

Local state is in `~/.local/share/keryx/hub-machines/<hub-id>/`. Nothing is written into the repository.

| File | Content |
|---|---|
| `config.json` | The enrollment: Hub address, machine id, allowed checkouts. |
| `policy.json` | The local policy written by `configure`: profiles, models, ad-hoc work, run limit. |
| `control.sqlite` | The record of commands, runs and outgoing events. |

The machine secret is a separate file that only you can read.
