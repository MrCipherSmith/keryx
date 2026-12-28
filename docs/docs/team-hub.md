# Team Hub: how it works

> Русская версия: [Team Hub: как он устроен](team-hub.ru.md).

The Team Hub is a team's shared server for Keryx. It holds projects, documents,
Flows, machines, copies of sessions and the decisions people make. It never runs
project code, a model or an agent session. Each developer machine opens its own
outbound connection to the Hub and does the work locally, inside its own policy.

This page is the map: what the parts are, how they talk, and where each task is
documented. The task guides hold the full detail:

| You want to | Read |
|---|---|
| Install, upgrade, back up or roll back a Hub | [Self-hosting the Team Hub](team-hub-deployment.md) |
| Pair a machine and run sessions on it from the Hub | [Run Keryx sessions on your machines from Team Hub](guides/team-hub-remote-sessions.md) |
| Keep copies of your sessions on the Hub and continue them elsewhere | [Session sync to the Team Hub](guides/team-hub-session-sync.md) |
| Answer approvals from a bot or another product | [Answer a remote approval](guides/answer-remote-approvals.md) |
| Drive `keryx serve` from a bot, or mirror a shell into Telegram | [Drive keryx from a bot](guides/drive-keryx-remotely.md) |
| Share a Desktop session with the Hub | [Keryx for macOS](desktop-app.md) |
| Look up a command or flag | [CLI reference](cli-reference.md) |

Remote sessions are a beta. See [Limitations](limitations.md) for what is not yet
verified.

## What the Hub is, and what it is not

**The Hub does:**

- store projects, documents (`spec`, `wiki`, `memory`, `rule`, `skill`, `decision`),
  Flows, evidence and code revisions;
- know which machines are paired, what they offer and whether they are ready, and
  send them typed commands;
- show remote runs and approval cards, and record what people decide;
- store synced copies of interactive sessions;
- send web push notifications, and serve the web application (an installable PWA)
  and an MCP endpoint.

**The Hub does not:**

- run project code, a model or an agent. A session always belongs to the machine it
  runs on;
- act as a remote shell or run third-party agents. The native Keryx agent is the
  only executor;
- commit, push, merge or accept a Flow by itself. An agent's result is a
  review-only code revision;
- offer high availability. It is one process, one SQLite file and one host, with no
  replica.

Remote sessions work on macOS and Linux; Windows is not supported. The Hub and the
CLI share a version: one `v<version>` tag publishes both the npm package and the
Hub image.

## Topology

```mermaid
flowchart LR
  subgraph People["People and clients"]
    B["Browser · web app"]
    P["Phone · PWA"]
    C["CLI · keryx hub<br/>personal token"]
    M["MCP client<br/>agent key"]
  end
  subgraph Ingress["Ingress (cloudflare mode)"]
    A["Cloudflare Access · SSO"] --> T["cloudflared<br/>checks the Access JWT"] --> E["edge · nginx :8080"]
  end
  subgraph Hub["Hub server (Bun)"]
    H["REST /hub/v1 · /hub/v2<br/>web app · /mcp · /healthz<br/>browser events socket<br/>machine socket"]
    D[("SQLite + git<br/>/data volume")]
    H --> D
  end
  subgraph Machine["Developer machine"]
    S["keryx serve<br/>127.0.0.1:7377"]
    K["keryx shell · Desktop"]
    W["checkout + agent<br/>provider keys stay here"]
    K --- S --- W
  end
  B & P & C & M -- HTTPS --> A
  E --> H
  S == "outbound WSS<br/>/hub/v2/machines/socket" ==> H
  K -. "session sync" .-> H
  H -- "Web Push" --> PS["Push service"] --> P
  S <-. "long poll, no Hub" .-> TG["Telegram"]
```

People reach the Hub over HTTPS through the ingress of the chosen install mode.
Machines connect by themselves, over an outbound WebSocket; no inbound port is
opened on a developer machine. Behind Cloudflare Access, machine and CLI traffic
passes Access with a service token. Push notifications go through the browser
vendors' push services. Telegram talks only to the machine; the Hub takes no part.

### Deployment parts

| Part | Role |
|---|---|
| `hub` | A Bun process on loopback port 8787: REST under `/hub/v1` and `/hub/v2`, the machine and browser sockets, `/mcp`, `/healthz` and the built web application. |
| `edge` (nginx :8080) | Rate limits, security headers, a separate WebSocket location with a one-hour timeout. In `cloudflare` mode it refuses requests without the Access header. |
| `proxy` (Caddy) | `https` mode only: Let's Encrypt TLS on ports 80 and 443. |
| `tunnel` (cloudflared) | `cloudflare` mode only: no inbound port; the Access JWT is checked before a request leaves the tunnel. |
| `hub-web` | The React web application (English and Russian), installable as a PWA, caching only the app shell. |
| image | `ghcr.io/mrciphersmith/keryx-team-hub` for `linux/amd64` and `linux/arm64`, pinned by digest; runs as uid 1000 with a read-only root and no capabilities. |
| `hubctl` | The operator script: status, logs, up, backup, restore, upgrade, rollback, agent keys. It has no `down`, because that would delete the data volume. |

### Install modes

| Mode | Reachable from | Who signs in |
|---|---|---|
| `local` | `127.0.0.1` only, over an SSH tunnel or VPN | the operator token |
| `https` | the internet through Caddy | the operator token, with no SSO or second factor |
| `cloudflare` | Cloudflare only, no inbound port | Cloudflare Access, then the Hub; the only mode with a sign-in per person |

In every mode the Hub also listens on `127.0.0.1:<port>` of its host: the recovery
path over SSH, and the path for a CLI on the same host. Details and the security
of each mode: [Self-hosting the Team Hub](team-hub-deployment.md).

## Access: one kind of key per kind of participant

There are four access classes, and they never overlap: a person in a browser, an
agent over MCP, a machine, and the local `keryx serve` token. A machine key opens no
human route, and a human or agent token is refused on the machine socket. The Hub
stores only SHA-256 digests and shows each raw value once.

| Credential | Holder | Issued by |
|---|---|---|
| Operator token | people who sign in | generated at install into `secrets/hub.env` |
| Reviewer token | an optional second, read-only person | `KERYX_HUB_REVIEWER_TOKEN` in `secrets/hub.env`, then `hubctl up` |
| Personal token | one person's CLI | the **Personal tokens** page; revocable |
| Enrollment code | a developer machine | **Machines → Create enrollment code**; one use, expires in 10 minutes |
| Agent key | one MCP or API client | `hubctl agent-key issue <id> --project <ids> [--read-only]` |

**Roles.** An `operator` creates enrollment codes, starts sessions, answers
approvals and cancels runs. A `reviewer` reads machines and runs, controls nothing
and gets no notifications. Freezing criteria, accepting a result, choosing the
integration line, authorising Git publication and final Flow acceptance are
human-only; the server never lets an agent do them.

**Per-person sign-in.** In `cloudflare` mode, `secrets/access/roles.json` maps an
email to a role. The Hub verifies the Access JWT itself and re-reads the file on
every request. Without it, everyone who holds the operator token is one person:
there are no personal tokens, no session sync and no notifications.

## Machines

A machine runs the `keryx serve` daemon from the full Keryx install. It holds an
outbound WebSocket to every Hub the machine is paired with. Pairing alone allows
nothing: which checkouts, profiles and models are available is decided only by the
machine's local policy, and the Hub cannot widen it.

```mermaid
sequenceDiagram
  autonumber
  actor O as Operator (web)
  participant H as Hub
  participant C as Machine CLI
  participant S as keryx serve
  O->>H: Create enrollment code
  H-->>O: code (one use, 10 min, one project)
  C->>H: hub machine pair --code-env VAR
  H-->>C: machine id + secret (Hub keeps a digest)
  Note over C: new control.sqlite ledger
  C->>C: hub machine allow → config.json (local)
  C->>C: hub machine configure → policy.json (local)
  S->>H: WSS hello · inventory
  H-->>S: welcome · heartbeats
  H-->>O: machine Online, profile Ready
```

**Local state** lives under the Keryx user directory
(`~/.local/share/keryx/hub-machines/<hub-id>/`, where `<hub-id>` is the SHA-256 of
the Hub origin). Nothing is written into the repository.

- `config.json` — the enrollment: Hub URL, machine id, checkout mappings.
- `policy.json` — the local policy written by `configure`: profiles, models,
  ad-hoc runs, run limit.
- `control.sqlite` — the ledger of commands, runs and outgoing events. Pairing again
  keeps the old one as `control.<ledger-id>.sqlite`.
- The machine secret is a separate owner-only file.

**Profiles.**

| | `remote-restricted` | `remote-read-only` |
|---|---|---|
| Reads | allowed | allowed |
| Writes | ask first | refused |
| Shell | ask first | refused |
| Network | off | off |
| OS sandbox | required (Linux needs `bwrap`) | not required |

Without a sandbox, `remote-restricted` reports `containment-missing` and does not
run; there is no silent downgrade.

**States.** The **Machines** card shows Online, Offline, Revoked or waiting for
recovery, with the checkout, HEAD, the dirty state and each profile's readiness. A
profile that is not ready names why: `provider-setup`, `local-policy`,
`containment-missing`, `adapter-unsupported` or `checkout-unavailable`.

**Revoke, unpair, pair again.**

- **Revoke machine** in the Hub closes the machine's connections within about
  20 seconds, sends it no new work, and pauses local work at its next safe point. A
  tool that is already running is not interrupted.
- `keryx hub machine unpair` removes the local enrollment and secret and keeps the
  ledger. It does not revoke the machine in the Hub.
- Pairing again is: stop `keryx serve`, `unpair`, a new code, `pair`, then `allow`
  for each checkout. The Hub sees a new machine; revoke the old record.
  `unpair` keeps `policy.json` but drops the checkout mappings.
- `pair`, `allow`, `configure` and `unpair` take the machine lock and fail with
  `machine-busy` while `keryx serve` runs.

## Remote sessions

An operator picks a machine, a checkout and a profile, and writes a message. The Hub
sends a typed command over the machine's socket. `keryx serve` checks it against the
local policy and runs the Keryx agent headless in the checkout; hooks, command guards
and the sandbox still apply.

```mermaid
sequenceDiagram
  autonumber
  actor O as Operator
  participant H as Hub
  participant S as keryx serve
  participant A as Agent in checkout
  O->>H: Claim control · Send message
  H->>S: command start-turn (60 s to start)
  S->>H: authorize → grant of at most 5 s
  S->>S: check policy, checkout, lease
  S->>A: run headless, sandboxed
  A->>S: needs a write or a shell command
  S->>H: run-event: approval question
  H-->>O: Tool approval card
  O->>H: Allow once / Deny (within 120 s)
  H->>S: command answer-approval
  S->>A: apply once, to this call only
  S->>H: run-events: progress, redacted
  S->>H: result: review-only code revision
  H-->>O: a person reviews and decides
```

- **Work modes.** *Managed Flow* pins the message to a Flow's specification and
  criteria. *Ad-hoc* is tied to no Flow and needs `--ad-hoc allow` on the machine, the
  consent box and a matching consent version. A busy machine either rejects or queues
  the message.
- **Control.** Only the tab that chose **Claim control** sends commands; other tabs
  observe. Only the session's author can control it: the owner of the synced copy,
  or else the person who created the machine's enrollment code.
- **Approvals.** Allow once covers one exact call; nothing becomes a standing grant.
  An unanswered approval expires after 120 seconds and counts as Deny.
- **Cancel and crashes.** A cancellation shows Cancelled only once the machine
  verified its processes stopped; otherwise it shows Unknown. Files already changed
  stay changed. After a crash nothing is restarted by itself; recovery steps are
  explicit (`keryx hub machine recover`).
- **Join a running shell.** `/remote-control hub on` in `keryx shell`, or the
  **Share session to Team Hub** switch in Desktop, lists the session under **Running
  shells**. Messages from the Hub are plain text, never slash commands, and always
  require approvals. Reasoning is never sent.

| Limit | Value |
|---|---|
| Frame / prompt / log chunk | 64 KiB / 32 KiB / 8 KiB |
| Log per run | 10 MiB, kept 7 days after the run ends |
| One turn in the production profile | 30 minutes, 64 tool calls, 16 model rounds |
| Concurrent runs per machine | `--max-runs 1` or `2` |

Full walk-through: [Run Keryx sessions on your machines from Team Hub](guides/team-hub-remote-sessions.md).

## Session sync

After every completed turn the sync client sends a session's new entries to the Hub
with a personal token. A copy is private to its owner by default. Only the
installation where the session was created writes to it. `keryx sessions pull`
turns a copy into a new local session on another machine.

```mermaid
sequenceDiagram
  autonumber
  participant K as keryx shell
  participant Y as Sync client
  participant H as Hub
  participant N as Another machine
  K->>Y: turn completed
  Y->>Y: redact secrets, drop reasoning
  Y->>H: POST entries · Bearer personal token
  H->>H: check person, project, limits, single writer
  H-->>Y: ack → state synced
  N->>H: keryx sessions list --hub
  N->>H: keryx sessions pull hub-session-id
  H-->>N: copy → a new local session
```

**What goes to the Hub:** the history lines and the model's context window, after the
same redaction used before writing to disk; the session summary (title, times,
provider, model, counts, parent id); and the checkout's remote (reduced to host and
path), branch, HEAD, dirty flag, project path and host name.

**What never leaves the machine:** reasoning and its replay data, slate, rewind
snapshots, spilled tool output, delegate logs, the project key, the Telegram record
and uncommitted file changes. Sessions of unattended, scheduled, external-agent and
non-interactive runs are not synced at all.

**Modes:** `off` (the default), `manual` (sent on `keryx sessions sync`) and `auto`
(sent in the background after each turn and when the shell exits). The `SYNC` column
of `keryx sessions list` shows `pending`, `synced`, `retrying`, `failing`, `blocked`
or `stopped`, with a reason.

!!! warning "Stored without application-level encryption"
    Whoever runs the Hub and holds its backups can read every synced session,
    private ones included. Redaction removes only the credentials Keryx recognises.

Full walk-through: [Session sync to the Team Hub](guides/team-hub-session-sync.md).

## Folios

A [folio](guides/desktop-folios.md) is one self-contained HTML page. A person publishes it from Keryx Desktop (**Share**) or with `keryx folio publish`, and chooses who can open it:

| Level | Who can open the page | Address |
|---|---|---|
| `private` (the default) | its owner | the **Folios** page of the project |
| `hub` | everyone signed in who can open the project | the same |
| `link` | anyone who has the link, without signing in | `/f/<random token>` |

Only the owner changes the level. Taking the `link` level away ends that link for good. An operator can delete any folio. Of a private one they see only the owner, the size and the date, not the title or the page: a project that holds a folio cannot be deleted, and its owner may have left. Agent keys can neither read nor publish folios.

The Hub serves a folio isolated: its scripts reach no cookie, no storage and no Hub API, and the page loads nothing from the network. Whoever runs the Hub can read every folio, private ones included.

`private` is personal only with a sign-in per person. With a shared token, everyone who holds it counts as the owner. In `cloudflare` mode the `link` level needs one more setting: [Folios open by link](team-hub-deployment.md#folios-open-by-link).

## Shared context, MCP and Flows

- **Shared metaproject.** `keryx hub import` uploads Markdown documents of six kinds
  (`spec`, `decision`, `wiki`, `memory`, `rule`, `skill`). Each file is
  secret-scanned locally first, and a file with a finding is not uploaded. Rules and
  skills are stored as unreviewed and are never installed. `keryx hub sync
  [--watch]` pulls the shared context into a local cache and a managed `keryx:hub`
  block in `.metaproject/index.md`.
- **MCP endpoint.** `/mcp` accepts agent keys only. Its tools read projects, Flows,
  documents, revisions and evidence, and write only a fixed set: start a ready Flow,
  create a revision, attach evidence, submit for review. An agent cannot accept a
  result, freeze criteria or run a command. The local bridge is `keryx hub mcp`.
- **Flows.** A person freezes criteria pinned to the specification's digest; an agent
  submits evidence and revisions for review; a person accepts the exact revision,
  knowing the evidence is self-reported by the machine. Managed work (Flow, Intent,
  Attempt, Evidence, Decision) is turned on with `KERYX_HUB_WORK_ENABLED`.

## From a phone

Open the Hub URL in the phone's browser, sign in through Cloudflare Access, and add
the page to the home screen to install the PWA. On the phone you can read the session
library, follow live sessions and, as a session's author, send messages, stop and
approve. A synced session cannot be continued on a phone; restore it on a machine
with Keryx.

**Notifications** (the **Notifications** page): an approval or a question is waiting,
a turn finished, or a live share was lost. Approvals and questions go only to the
session's author. The text is a fixed sentence with no session, machine or project
name, and opening it leads to the Hub sign-in; an approval is never answered from the
notification itself. Up to 20 devices per person.

**Telegram** is a separate, machine-local path: `keryx serve` polls Telegram, and
`/remote-control <name>` mirrors a shell into a group topic. When the session has a
Hub copy, the topic gets an **Open on the Hub** link with no token in it.

## Operations

The install lives in `~/keryx-team-hub/`: `hubctl`, a `current` link to the active
release, `secrets/` (mode 0600) and `backups/`. Data sits in the Docker volume
`<project>_hub-data`: the SQLite database and `/data/git`.

An upgrade (`hubctl upgrade <version>`, or `keryx hub update <version>` on the Hub
host) runs in this order:

1. Download the release, verify checksums, pull every image.
2. Stop the Hub gracefully (about a minute of downtime).
3. Take a full volume backup and verify it.
4. Trial-start the new image on a copy of the data, with no network.
5. Switch `current` atomically.
6. Start and verify. A failure after the switch keeps the newest data.

`--dry-run` performs the checks without changing anything. `hubctl rollback` returns
to the previous release and keeps current data; `--restore-data` also restores the
pre-upgrade data. Backups run nightly and stay on the same host; copy them elsewhere
yourself. Update the Hub before its clients.

## Security model

| Direction | What travels |
|---|---|
| Machine → Hub | the enrollment code (once), the machine secret in a header, an inventory of allowed checkouts, redacted run events, approval questions and outcomes, results, synced history |
| Hub → machine | a closed command set — `start-turn`, `cancel-run`, `answer-approval` — and context-changed notices, each with an expiry and an exact binding |
| Never | provider keys, the checkout's files, model reasoning, the full environment, raw terminal escape sequences |

- **Local policy is the ceiling.** The Hub cannot add a checkout, widen a profile,
  weaken a limit or grant a standing approval; only `keryx hub machine allow` and
  `configure` on the machine can.
- **Secrets stay out of arguments.** Codes and tokens are read from environment
  variables (`--code-env`, `--token-env`).
- **The browser socket only listens.** It needs the session cookie and the exact
  Origin and carries change signals, never commands.
- **Hidden characters are refused.** An approval card whose text holds bidi,
  zero-width or C1 characters is not offered, and the call is denied.
- **Grants are short.** A Hub approval gives the machine a grant of at most five
  seconds; a grant revoked inside that window can still apply.

## Common tasks

The examples use `hub.example.com`; project and checkout ids are placeholders.

### Pair a machine

You need the full Keryx install (macOS or Linux, `git`, `bun` 1.3.14 or later) and a
provider saved with `/connect` in `keryx shell`. In the Hub, open **Machines**, name
the machine and choose **Create enrollment code**.

```bash
keryx serve config init
keryx serve token issue

read -rs KERYX_HUB_PAIR_CODE; export KERYX_HUB_PAIR_CODE
keryx hub machine pair --url https://hub.example.com --code-env KERYX_HUB_PAIR_CODE
unset KERYX_HUB_PAIR_CODE

keryx hub machine allow --project <project-id> --checkout app-main \
  --path /home/me/app --profile remote-restricted
keryx hub machine configure --candidate current --ad-hoc allow --max-runs 1

keryx serve   # prints "machine bridges started: 1"
```

Behind Cloudflare Access, set `KERYX_CF_ACCESS_CLIENT_ID` and
`KERYX_CF_ACCESS_CLIENT_SECRET` both in the shell that runs `pair` and in the
environment of `keryx serve`; the Access policy for that service token is
**Service Auth**.

### Turn on session sync

Create a token on the **Personal tokens** page, then at the Git top level:

```bash
read -rs KERYX_HUB_TOKEN; export KERYX_HUB_TOKEN
keryx hub connect --url https://hub.example.com --project <project-id>
keryx hub session-sync auto
keryx shell            # chat, then exit
keryx sessions list    # the SYNC column shows "synced"
```

### Continue a session on another machine

```bash
keryx sessions list --hub
keryx sessions pull <hub-session-id>
```

The restored session is a new local one. File changes, rewind data, withheld output
and reasoning do not carry over, and a different repository asks for confirmation.

### Run work on a machine from the web or a phone

1. **Sessions → New session**: choose the machine, checkout, profile and a title.
2. Open the session and choose **Claim control**.
3. Write the message, pick *Managed Flow* or *Ad-hoc* and what to do when busy, then
   send it.
4. Follow it under **Runs**. On an approval card choose **Allow once** or **Deny**
   within 120 seconds.
5. Review the code revision and decide whether to accept it.

### Pair a machine again

```bash
# stop keryx serve first (systemd, launchd or Ctrl-C), then:
keryx hub machine unpair --hub <hub-id>
read -rs KERYX_HUB_PAIR_CODE; export KERYX_HUB_PAIR_CODE
keryx hub machine pair --url https://hub.example.com --code-env KERYX_HUB_PAIR_CODE
unset KERYX_HUB_PAIR_CODE
keryx hub machine allow --project <project-id> --checkout app-main \
  --path /home/me/app --profile remote-restricted
# start keryx serve again, then revoke the old record under Machines
```

### Upgrade the Hub

```bash
cd ~/keryx-team-hub
./hubctl upgrade v<version> --dry-run
./hubctl upgrade v<version> --yes
./hubctl status
./hubctl rollback   # only if something is wrong
```

## Command map

| Command | Purpose |
|---|---|
| `keryx hub connect --url <hub> --project <id>` | bind a checkout to a Hub project |
| `keryx hub status` | print the local binding (no network) |
| `keryx hub session-sync off\|manual\|auto` | set the session sync mode |
| `keryx hub import` | upload metaproject documents, secret-scanned |
| `keryx hub sync [--watch]` | pull shared context into a local cache |
| `keryx hub mcp --url <hub>/mcp` | local stdio bridge to the Hub's MCP endpoint |
| `keryx hub machine pair --url <hub> --code-env VAR` | pair this machine |
| `keryx hub machine allow …` | map a checkout (local) |
| `keryx hub machine configure …` | write the local policy |
| `keryx hub machine unpair [--hub <id>]` | remove the local enrollment |
| `keryx hub machine recover [--action …]` | explicit crash recovery |
| `keryx hub machine readiness` | check that the machine is ready |
| `keryx serve` | the daemon: Hub bridges and Telegram |
| `keryx sessions list [--hub]` | sessions and their sync state |
| `keryx sessions sync [<id>]` | send now (manual mode) |
| `keryx sessions pull <hub-id>` | restore a copy as a new session |
| `keryx sessions share <id> --project\|--private` | share with the project, or make private |
| `keryx sessions forget <id>` | delete the Hub copy |
| `/remote-control hub on\|off\|status` | share a running shell with the Hub |
| `keryx hub update <version> [--check\|--dry-run]` | upgrade a Hub (on its host) |
| `hubctl status · logs · up · restage` | day-to-day operation |
| `hubctl upgrade <version> · rollback [--restore-data]` | upgrade and roll back |
| `hubctl backup [--offline] · restore <file>` | backups |
| `hubctl agent-key issue <id> --project <ids> [--read-only]` | issue an agent key |

Every flag is in the [CLI reference](cli-reference.md).
