# Self-hosting the Team Hub

The Team Hub is the shared server a team's Keryx installations connect to: projects, specifications, Flows, evidence and the remote-session control plane. It is one process with one SQLite file, shipped as a container image. This page installs it, upgrades it, backs it up and rolls it back with two scripts: `install.sh` (once) and `hubctl` (every day after that).

For how the Hub, machines, sessions and keys fit together once it runs, see [Team Hub: how it works](team-hub.md).

The Hub is released with the CLI. The `v<version>` tag that publishes the CLI also publishes the Hub, and the same `<version>` is the Hub's version.

## Choose a mode

| Mode | Reachable from | TLS | Who signs in | Choose it when |
|---|---|---|---|---|
| `local` | `127.0.0.1` of the server only | none (loopback) | operator token | you try the Hub, or already run SSH tunnels or a VPN |
| `https` | the internet, ports 80 and 443 | Caddy, Let's Encrypt | operator token | you have a DNS name and want no third party in front |
| `cloudflare` | Cloudflare only; no inbound port | Cloudflare | Cloudflare Access, then the operator token (optionally SSO) | the server sits behind NAT, or your team already uses Cloudflare Access |

```text
local        browser/CLI --SSH tunnel--> 127.0.0.1:8787 --> hub

https        internet --> caddy :80/:443 --> edge (nginx :8080) --> hub
                          (TLS, certificates)  (rate limits, headers, sockets)

cloudflare   Cloudflare Access --> tunnel (cloudflared) --> edge (nginx :8080) --> hub
                                   (validates the Access JWT)
```

In every mode the Hub also listens on `127.0.0.1:<port>` of the host (8787 by default). That is the recovery path over SSH, and the path for the CLI and agents that run on the same host. Only the `https` mode publishes anything on a public interface.

## What you need

- A Linux server (amd64 or arm64) with Docker Engine and Docker Compose v2 (`docker compose version`). macOS with Docker Desktop or OrbStack works for the `local` mode.
- On Linux, install as **uid 1000 or as root**. The container runs as uid 1000 and the Hub refuses a credentials file it cannot read; root hands the files over to uid 1000 itself. Other uids are refused on Linux. In a root install that hand-over has a consequence: **any account or process on the host that runs as uid 1000 has the Hub's own access** to `secrets/agents/` (it can issue or revoke agent keys) and, in `cloudflare` mode, to `secrets/tunnel.json`. Do not give uid 1000 to a user you would not give those to.
- `curl`, `tar`, `openssl`, and `sha256sum` or `shasum`.
- `https` mode: a DNS name pointing at the server and ports 80 and 443 free.
- `cloudflare` mode: a tunnel and an Access application you created in Cloudflare Zero Trust (the installer does not create them): the tunnel UUID and its credentials JSON, the team name, and the application's audience tag.

## Install

Download the installer and the release checksums, check them, then run it. Replace `<version>` with a release that contains the Hub.

```sh
base=https://github.com/MrCipherSmith/keryx/releases/download/v<version>
curl -fsSLO "$base/team-hub-install.sh"
curl -fsSLO "$base/SHA256SUMS"
sha256sum -c --ignore-missing SHA256SUMS      # macOS: shasum -a 256 -c --ignore-missing SHA256SUMS
```

**Local:**

```sh
sh team-hub-install.sh --version <version> --mode local
```

**HTTPS with Caddy:**

```sh
sh team-hub-install.sh --version <version> --mode https \
  --domain hub.example.com --acme-email ops@example.com
```

**Cloudflare Tunnel:**

```sh
sh team-hub-install.sh --version <version> --mode cloudflare \
  --domain hub.example.com \
  --tunnel-id 00000000-0000-4000-8000-000000000000 \
  --tunnel-credentials ./tunnel-credentials.json \
  --access-team example-team \
  --access-aud <64-character audience tag of the Access application>
```

Other options: `--dir` (default `~/keryx-team-hub`), `--port` (the loopback port, default 8787), `--no-backup` (do not install the nightly backup cron entry) and `--version latest` (the default).

The installer checks Docker and Compose first and **refuses to run over an existing install or over an existing `<project>_hub-data` volume**. It then:

1. downloads the release bundle and the image reference and verifies both against the release's `SHA256SUMS`;
2. generates two independent tokens with `openssl rand -hex 32` into `secrets/hub.env` (mode 0600), and an empty `secrets/agents/agents.json`;
3. writes the compose files and configs for the mode into `releases/v<version>/` and points `current` at it;
4. pulls every image of the release (the Hub's **by digest**: an install refuses a release that names its image any other way), starts the stack, and waits until Docker reports it healthy;
5. installs `hubctl` and the nightly backup cron entry;
6. shows the **operator token once, on the terminal (`/dev/tty`)**, and never in a log. When there is no terminal it says so instead of printing it. The token is also in `secrets/hub.env`, which is owner-only; that file is what the Hub reads.

If it fails before starting anything it removes what it created. If it fails after the start it removes nothing and tells you how to look (`hubctl ps`, `hubctl logs`) and how to stop (`hubctl stop`).

### What is on disk

```text
~/keryx-team-hub/
  hubctl                       the operator tool (a copy of the current release's)
  current -> releases/v<x.y.z> the release that runs
  releases/v<x.y.z>/           compose files, rendered edge/Caddy/tunnel configs, image.ref
  secrets/hub.env              tokens and this install's settings          (0600)
  secrets/agents/agents.json   named agent keys, digests only              (0600, owner uid 1000)
  secrets/tunnel.json          cloudflare mode: the tunnel credential      (0400)
  backups/daily|weekly|upgrade-*|pre-restore-*
  state/ log/ tmp/
```

The data itself lives in the Docker volume `<project>_hub-data`: the SQLite database, and the Git state the Hub keeps under `/data/git` for delivery: bare caches of the remotes it delivered to, which grow with use and are rebuilt by fetching, and a small receipt per delivery operation (if one is missing, the Hub recovers the outcome from the operation marker on the remote). All of it is part of the volume, so of the full-volume backups; none of it is in the nightly online backups, which hold only the database. The project is `keryx-team-hub` unless the installer was run with `KERYX_HUB_PROJECT` set; it is recorded in `secrets/hub.env` and read **only from there**, so a variable left in your shell can never point `hubctl` at another install's volume. Every destructive prompt names the project and the volume it will act on.

## After the install

1. Open the URL the installer printed and sign in with the operator token.
2. Create a project.
3. **Machines → New pairing** gives a one-use, expiring code. On the developer's machine, with the full Keryx installed:

   ```sh
   KERYX_PAIR_CODE=<code> keryx hub machine pair --url https://hub.example.com --code-env KERYX_PAIR_CODE
   ```

   In `local` mode the URL is `http://127.0.0.1:8787` through an SSH tunnel (`ssh -N -L 8787:127.0.0.1:8787 <server>`). The Hub accepts remote-control traffic over plain HTTP only when it is reached as `localhost`.
4. Agents that talk to the Hub over the API or MCP get their own key, see below.
5. `~/keryx-team-hub/hubctl status` shows the release, the service health and the last backup.

## Security model per mode

What every mode shares: the Hub container runs as uid 1000 with a read-only root filesystem, no capabilities, `no-new-privileges`, memory and process limits, and rotating logs. Secrets are files with mode 0600 under a 0700 directory, never in argv and never in a log. Everything except the Hub image is pinned by digest. The Hub still enforces its own rules in every mode: human-only freeze and acceptance, project-scoped agent keys, idempotency, and TLS for remote control.

**`local`.** Nothing but the host can reach the Hub, so the server's own users and its SSH configuration are the perimeter. There is no TLS, which is why only loopback access works: use an SSH tunnel, or a VPN that you then terminate TLS for yourself. The operator token is only as safe as the account that owns `secrets/hub.env` and root on that host.

**`https`.** The Hub is on the internet behind two layers you can see. Caddy terminates TLS and renews the certificate. The nginx edge adds rate limits (20 requests/s per client, 5 sign-in attempts/minute per client with a burst of 10), `nosniff`, `no-referrer`, HSTS and `X-Frame-Options: DENY`, and a separate location for the machine and browser WebSockets with a one-hour timeout. The edge trusts `X-Forwarded-For` and `X-Forwarded-Proto` only from the private address ranges of the compose network, where its only client is Caddy, and Caddy overwrites whatever a client sent. The only sign-in is the operator token (with a second reviewer token if you set one), so treat it like a root password and keep it long and out of chat. There is **no SSO** in this mode and no second factor.

**`cloudflare`.** No inbound port is open. Cloudflare Access decides who reaches the Hub at all; `cloudflared` validates the Access JWT's signature, issuer and audience before the request leaves the tunnel; the edge refuses a request without the assertion header (except the address of a [folio open by link](#folios-open-by-link)), applies the same rate limits and headers, and the Hub then asks for the operator token (or, with the optional overlay below, recognises the Access identity). The rate limit is keyed on the visitor's address (`CF-Connecting-IP`, believed only from the compose network, where `cloudflared` is the edge's one client). One limit to know: the CLI and machines cannot present a browser Access cookie, so connect them through the loopback port (SSH tunnel) or give them a Service Auth policy that you configure and verify yourself. The Hub does not configure Cloudflare for you.

## Keys and credentials

| Credential | Who holds it | How it is issued |
|---|---|---|
| Operator token | the people who sign in to the web UI | generated at install; the Hub reads it from `secrets/hub.env` |
| Machine enrolment | a developer's machine running the full Keryx | Machines → New pairing in the UI: a one-use, expiring code, then `keryx hub machine pair` |
| Agent key | one MCP or API client | `hubctl agent-key issue` |
| Bootstrap agent token | nobody | generated at install and kept only in `secrets/hub.env`; it is unscoped, so do not hand it out |
| Reviewer token | a second human reviewer | optional; add `KERYX_HUB_REVIEWER_TOKEN` (32+ characters, different from the others) to `secrets/hub.env` and run `hubctl up` |

### Agent keys

```sh
hubctl agent-key issue laptop-codex --project <project-id>[,<project-id>]   # add --read-only for a reader
hubctl agent-key list
hubctl agent-key issue laptop-codex --rotate      # a new key, same id, projects and access
hubctl agent-key revoke laptop-codex
```

`issue` prints the new key **once, on the terminal**, and refuses to run where there is none. Only its SHA-256 digest is stored. Give the key to that client as `KERYX_HUB_TOKEN` (see [Connecting clients to Hub MCP](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-mcp/clients.md)). The change is made inside a throwaway container of the Hub image, so the file is written by the Hub's own uid and checked by the Hub's own validator before it replaces the old one; the old file is kept as `agents.json.bak`. The Hub reads the file on every request: a new key works and a revoked one stops without a restart. The MCP surface offers no token administration; this is the only way keys are issued.

### Rotating the operator token

Replace the value of `KERYX_HUB_OPERATOR_TOKEN` in `secrets/hub.env` with a new `openssl rand -hex 32`, run `hubctl up`, and sign in again.

## Day to day

```sh
hubctl status                       # release, mode, service health, last backup
hubctl ps | logs [args] | stop | restart | up [service...]
hubctl config                       # validate the compose files (prints no secret)
hubctl schedule on|off|status       # the nightly backup entry in this user's crontab
```

`hubctl` has no `down`: removing the stack's volumes would delete the data. One operation at a time: `up`, `stop`, `restart`, `restage`, `backup`, `restore`, `upgrade`, `rollback` and `agent-key issue|revoke` take a lock, so none of them can start or stop the stack underneath another. A nightly backup that meets the lock skips its run and logs a warning.

Change the domain or the mode by editing `secrets/hub.env` and running `hubctl restage`. It re-renders the configs, checks that the compose files validate before changing anything, and applies the result: the Hub is updated if its settings changed, and the edge, proxy and tunnel containers are **recreated** (a config file that is replaced is not seen by a container that already has the old one mounted). `hubctl up` removes services that the current mode no longer defines, so leaving `https` for `local` takes Caddy off ports 80 and 443. To add your own compose settings, put them in `compose.override.yaml` beside `hubctl`; it is added to every call when it exists.

## Upgrade

Run on the Hub host; a project URL or agent token does not grant update authority. The CLI delegates to the installation-owned tool, using a ready release image rather than rebuilding a checkout:

```sh
keryx hub update --check
keryx hub update <version> --dry-run
keryx hub update <version>
# Equivalent low-level operation:
~/keryx-team-hub/hubctl upgrade <version>        # or: latest
```

`--install-dir` selects a non-default installation. Check/dry-run verify the version, bundle checksums, required files and pinned image digest in a private temporary directory outside the installation; they do not stop containers, acquire an install lock, change the current release or write its data. A legacy source-build layout requires an explicit one-time migration, not running the fresh installer over its existing volume.

`upgrade` confirms (`--yes` skips the question), then:

1. downloads the release and verifies it against its `SHA256SUMS`, stages it under `releases/`, validates its compose files and **pulls every image it runs** (the edge, proxy and tunnel images as well as the Hub's), so a registry problem costs nothing;
2. stops the Hub gracefully (`docker compose stop`; a clean exit checkpoints the write-ahead log; notifications still waiting for a push service are dropped, not sent) — browser sessions and machine connections drop from here until the Hub is back, about a minute;
3. takes a **full backup of the data volume**, extracts it and runs `PRAGMA integrity_check` on the copy;
4. starts the **new image on a copy of the data** in a container with no network, a read-only root and throwaway tokens, and waits for Docker's `healthy` and a `200` from `/healthz`;
5. switches `current` with an atomic rename, starts the new release and verifies it the same way;
6. on success installs that release's `hubctl`.

A failure before the switch restarts the old Hub on untouched data. After the switch, the new service might already have accepted writes: recovery stops it and saves the **latest** data as `failed-candidate-data.tar`. It trial-starts the old image against that copy and returns to it only if compatible, keeping the latest live volume rather than rewinding the database. If the old image cannot read it, the new release stays selected and stopped for a forward repair; both latest and pre-upgrade backups are retained. It never silently restores pre-upgrade data after public startup. The original backup is `backups/upgrade-<time>-<from>-to-<to>/hub-data.tar`; the pointer used by explicit `rollback --restore-data` changes only after a completed upgrade. Run upgrades when nobody is mid-task.

Managed-work settings (`KERYX_HUB_WORK_ENABLED`, default `false`, and `KERYX_HUB_WORK_REPOSITORIES`, default `[]`) come from `secrets/hub.env`. Keep install-owned Access configuration in stable `compose.override.yaml`. Legacy per-release `compose.access.yaml` is copied forward on staging; rollback refuses a target missing that overlay, so migrate it to the stable file or explicitly stage a target with equivalent settings first. The isolated trial carries the configured Work/Cloudflare Access settings and read-only role mapping, with independent throwaway operator/agent tokens.

Compatible legacy source-build installations need adoption before the release update command can operate. The generic `migrate-legacy.py` helper ships inside the verified install bundle, defaults to rehearsal only, and requires an explicit non-secret deployment profile. It has no private hostname, project, overlay or image-repository default.

Create a profile owned by the installation owner (or root), with no group/world write permission. It accepts exactly these four fields:

```json
{
  "composeProject": "example-team-hub",
  "publicOrigin": "https://hub.example.test",
  "imageRepository": "ghcr.io/mrciphersmith/keryx-team-hub",
  "legacyOverlay": "compose.legacy.yaml"
}
```

Replace the example project, origin and overlay with the existing installation's identities; the image repository must match the verified release's digest-pinned image. Review the file before selecting it. The helper checks it against running container labels, the existing origin, source paths and the original `<composeProject>_hub-data` volume. Unknown/duplicate fields, userinfo or paths in the HTTPS origin, unpinned images, overlay paths and unsafe profile file permissions are rejected before deployment work.

```sh
python3 verified-install/migrate-legacy.py \
  --root "$HOME/example-team-hub" \
  --deployment-profile "$PWD/deployment-profile.json" \
  --artifacts "$PWD" --version "$release" --check
# Only after successful rehearsal and a maintenance window:
python3 verified-install/migrate-legacy.py \
  --root "$HOME/example-team-hub" \
  --deployment-profile "$PWD/deployment-profile.json" \
  --artifacts "$PWD" --version "$release" --apply --yes
```

The [adoption handoff](https://github.com/MrCipherSmith/keryx/blob/main/docs/handoffs/hub-legacy-adoption.md) supplies a profile template and complete download/backup procedure. Each installation fills its own profile with the same safety checks. `keryx hub update` continues to refuse legacy wrappers until adoption succeeds.

## Rollback

```sh
hubctl rollback                    # back to the previous release; the data stays as it is
hubctl rollback --restore-data     # also restore the backup taken at the last upgrade (only straight after it)
```

A plain rollback confirms first, preserves current data and tests the previous image against a consistent online database copy when the Hub is stably running. A stopped, missing or restarting Hub uses a quiescent full-volume copy without requiring `docker exec` into the broken service. It then takes a final full quiescent backup and repeats the trial before switching, closing the race with intervening writes. Allow downtime for the full copy and compatibility trial, and free disk for the retained backup plus the disposable trial volume (at least twice the live volume in addition to existing data/backups). The online snapshot refuses a main database plus WAL above 150 MiB before allocation; use the offline path for larger installations. An incompatible old reader is refused, not assumed safe because tables were additive. In particular, the first managed-work write activates minimum writer3; original0.4.x readers accepting only writer2 cannot be used afterwards.

`--restore-data` deliberately replaces current work with the pre-upgrade snapshot. It follows only the backup taken when leaving the selected previous release, verifies it, names the destructive effect in its confirmation and first saves current data under `backups/pre-rollback-<time>/`. Both data copies remain available. Once a rollback has run, its automatic pre-upgrade restore pointer is cleared; backups remain usable through explicit `hubctl restore`. Prefer a compatible release or a forward fix when new work already exists.

## Backup and restore

The installer schedules `hubctl backup --quiet` at 03:17 server time (skip it with `--no-backup`; add it later with `hubctl schedule on`). Each run takes an online backup **without stopping the Hub**: SQLite serialises a consistent image, `hubctl` checks it (`PRAGMA integrity_check` and the `hub_state` row), compresses it, writes its SHA-256, renames it into place atomically, and rotates.

- **Kept on the server:** the 14 newest daily backups in `backups/daily/` and the 8 newest weekly ones in `backups/weekly/` (one per ISO week, the last of that week). Change the counts with `KERYX_HUB_BACKUP_DAILY` and `KERYX_HUB_BACKUP_WEEKLY` in `secrets/hub.env`.
- **They are on the same machine as the data.** A lost disk loses both. Copy `backups/` somewhere else on a schedule you own.
- They hold every project's content, the Hub's session records, synced session history and, when notifications are enabled, the Hub's notification key pair and its device subscriptions, though not the tokens. Files are mode 0600. The safety backups an upgrade, restore or rollback takes (`upgrade-*`, `pre-restore-*`, `pre-rollback-*`, full copies of the volume) are kept: the three newest, the explicitly referenced pre-upgrade backup needed by `rollback --restore-data`, and **any younger than 14 days however many there are**, because the newest can be the only copy of the newest data. They are the big ones; remove older ones yourself when disk gets tight. `manual-*` backups are never pruned.
- An online backup holds the database in the Hub container's memory (limit 512 MB). Above about 150 MB `hubctl backup` refuses; use `hubctl backup --offline`, which stops the Hub and saves the whole volume as `backups/manual-<time>/hub-data.tar`.

Restore:

```sh
hubctl restore ~/keryx-team-hub/backups/daily/hub-20261030T031700Z.sqlite.gz
```

`restore` accepts a `.sqlite.gz` or `.sqlite` backup or the `.tar` of a full-volume backup. It verifies the checksum next to the file, decompresses it once and checks **that file** before touching anything, asks you to confirm (the question names the project and volume), stops the Hub and confirms it is stopped, saves the current data to `backups/pre-restore-<time>/hub-data.tar`, replaces the volume's contents from the checked file, recreates the Hub and verifies it. If any step fails, or the restored Hub does not become healthy, it stops the Hub again, puts the data it replaced back and starts the Hub.

You can restore over a damaged database, which is the case a restore is for: the copy of the current data is taken whatever state it is in. If that copy fails its integrity check, `hubctl` says so loudly, keeps it unchanged, and asks for one more confirmation (`--yes` gives it).

## Cloudflare SSO (optional, `cloudflare` mode only)

With the overlay the Hub recognises the Cloudflare Access identity, so an authorised person opens it without typing the operator token. Roles are an explicit email-to-role file on the server; an email that is not listed gets no session. See the [SSO requirements](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-cloudflare-sso/specification.md) for the full rules.

```sh
cd ~/keryx-team-hub
mkdir -m 700 secrets/access
printf '[{"email":"owner@example.com","role":"operator"}]\n' > secrets/access/roles.json
chmod 600 secrets/access/roles.json
# as root, hand them to the Hub's uid:  chown -R 1000:1000 secrets/access
cp current/compose.access.example.yaml compose.override.yaml
./hubctl up
```

The issuer and audience come from `CF_ACCESS_TEAM` and `CF_ACCESS_AUD` in `secrets/hub.env` (the values you gave the installer). To turn SSO off again, delete `compose.override.yaml` and run `hubctl up`; sign-in by operator token keeps working in both states.

## Folios open by link

A person can open a published [folio](team-hub.md#folios) to anyone with its link. Such a page has the address `/f/<43 random characters>` and needs no sign-in. In `local` mode the link works only where the Hub itself can be reached, and in `https` mode it works as it is.

In `cloudflare` mode Cloudflare Access stops the visitor first, so the link asks for a sign-in until you allow that one path. In Cloudflare Zero Trust, open the Access application of the Hub, go to **Destinations → Public path overrides → Manage public paths**, add `/f/*` and save. If your dashboard does not have that setting, create a second Access application for the path `/f/*` of the same hostname with a **Bypass** policy for everyone. Do not add a Bypass policy to the application of the Hub itself.

The tunnel and the edge that ship with the release already let exactly this shape of address through without an Access assertion, and refuse every other address without one. After a folio stops being open by link, its old address answers 404. To allow no public pages at all, leave the path closed in Access.

The address is the only key to the page, and the edge writes requested addresses to its log, so treat the logs of the edge as confidential.

## Notifications

The Hub can send a notification to the phone or browser of a person who signs in under their own account, when a session waits for an approval or a question, when a turn finishes, or when a live share is lost. It is the Web Push standard: the Hub encrypts a small message and posts it to the push service of the person's browser, and the browser wakes the web application's service worker.

What it needs:

- An `https` public origin. `KERYX_HUB_PUBLIC_ORIGIN` must be an `https:` origin, which the `https` and `cloudflare` modes set. In `local` mode the origin is empty and the only sign-in is the operator token, so the notifications page of the web application says that a per-person sign-in is needed. A per-person sign-in on a Hub without an `https` public origin sees that notifications are not available because no public HTTPS address is configured.
- A per-person sign-in. A person enables notifications on the notifications page of the web application after signing in under their own account, which is the Cloudflare SSO overlay above. A sign-in with the operator token or the reviewer token is shared and cannot enable them. Only people whose role in the roles file is operator, and who can open the project, are notified; the role is read from the roles file again each time a notification is sent. A person whose role is reviewer sees a notifications page that says the role receives no notifications and offers no Enable, but can still list and remove devices registered earlier.
- Settings in `secrets/hub.env`, applied with `hubctl up`:

| Variable | Default | Accepted values |
|---|---|---|
| `KERYX_HUB_PUSH_ENABLED` | `true` | `true` or `false`. With `false` the Hub sends nothing and accepts no new subscription. |
| `KERYX_HUB_PUSH_PRESENCE_SECONDS` | `60` | 0, or an integer from 30 to 3600 (the web application reports what a person is looking at every 20 seconds, so a shorter window would lapse between two reports). A notification is held back for a person whose web application showed that session, and for everyone while the session's shell was used at its terminal, within this many seconds. 0 turns the hold-back off. |
| `KERYX_HUB_PUSH_ENDPOINT_HOSTS` | empty | Comma-separated host names or `*.suffix` entries, added to the built-in list below. A plain name matches that host only; `*.suffix` matches the hosts under the suffix, not the suffix itself. Entries are lower-cased. |

A value the Hub cannot read stops it at start with a message naming the variable.

**Outbound access.** The Hub calls the push service of each subscribed browser over `https` on port 443. A subscription is accepted only when its host is, or is under, one of these:

- `fcm.googleapis.com`
- `updates.push.services.mozilla.com`
- `notify.windows.com`
- `push.apple.com`

Add a host with `KERYX_HUB_PUSH_ENDPOINT_HOSTS` when a browser uses another push service. A server behind an egress firewall must allow these hosts, or its notifications fail without any other sign: a failed delivery is counted and not retried, and the application still shows the state. The Hub does not follow redirects and does not read the push service's reply body.

**The key pair and backups.** The Hub generates its own key pair the first time the notifications page asks for it, when push is available, and keeps it, with every subscription, in its database. A backup of the database therefore holds the private key and the endpoints; handle it like the other contents of `backups/`. Restoring an older backup, or losing the database, gives the Hub a different key pair or an older list, and the subscriptions on people's devices stop working: each person enables notifications again on the notifications page. A person can also remove a device there at any time, and a push service that reports a subscription gone makes the Hub remove it.

**What a notification contains.** A fixed sentence for its kind (approval waiting, question waiting, turn finished, live share lost) in English or Russian, by the language of the web application when the person enabled notifications on that device. It carries no session title, no machine name, no project name and no conversation text; the message itself holds only the kind, the project id and the session id. Opening it leads into the web application, which asks for the person's sign-in; an approval is answered there and never from the notification.

**Counters.** The Hub counts what happens to notifications, among them `shed`
(not sent because the push service it was for had just stopped answering) and
`throttled` (a live-shell event nobody was told about, because its machine
reported more of them than one machine may). The counters are kept in memory
only; no page, route or status output shows them yet.

**Who is notified.** A notification that asks for an action (an approval or a
question is waiting in a shared session) goes only to that session's author
(see [Pairing and re-pairing](#pairing-and-re-pairing-machines)). "Turn
finished" and "live share lost" go to every operator who can open the project.

**Limits.** Delivery to a real phone through a push service has not been verified by the project's tests, which use a local push endpoint. Only Chrome is covered. A proxy that rewrites assets prevents the service worker from installing, so a browser behind one gets no notifications. Separately, the edge of some deployments does not pass WebSocket upgrades, which affects the live views of the web application.

## Session sync

Keryx clients can keep a copy of their interactive sessions on the Hub, and
restore them on another machine. The Hub only stores the copies; it never runs
a session. The user side is in the
[session sync guide](guides/team-hub-session-sync.md).

**Who can use it.** A person needs a per-person sign-in (the Cloudflare SSO
overlay above) to create a personal token on the web application's **Personal
tokens** page. The command-line client sends history only with a personal
token. A sign-in with the operator or reviewer token is shared: it cannot create
personal tokens, and in the session library it sees only sessions shared with
the project.

**Who can read it.** A synced session is private to its author by default. Its
author can share it with the project. The history is stored without
application-level encryption, so whoever runs the Hub (and whoever holds its
backups) can read all of it.

**Size limits.** Set them in `secrets/hub.env` and run `hubctl up`. Leave a
line out to keep the default; an empty value stops the Hub at start.

| Variable | Default | What it bounds |
|---|---|---|
| `KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES` | 8 MiB (8388608) | one upload request; at most 32 MiB |
| `KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES` | 1 MiB (1048576) | one history line |
| `KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES` | 100000 | history lines in one session |
| `KERYX_HUB_SESSION_SYNC_MAX_OWNER_BYTES` | 2 GiB (2147483648) | stored lines and context of one person, all projects |

A value that is not a positive integer stops the Hub at start with
"Invalid <variable>; expected a positive integer". A request limit above 32 MiB
stops it too. A session over a limit is refused with `413`
`sync-limit-exceeded`; the client stops syncing that session and tells its
author which limit it broke. Nothing is cut.

**Session count.** One person may hold at most 100,000 synced sessions on the
Hub, over all projects. Deleted sessions count, because the Hub keeps a
tombstone for each. This bound has no setting. Past it, the Hub refuses a new
session with `413` `quota-exceeded` ("This person already holds as many synced
sessions as one person may hold on this Hub").

**Turning it off, and retention.** Sync is on by default and history is kept
until its author deletes it. An operator changes that over the Hub API with an
operator sign-in (not the read-only reviewer, and not a principal limited to a
list of projects):

```text
POST /hub/v1/session-sync/settings            {"enabled": false}
POST /hub/v1/session-sync/settings            {"retentionDays": 90}
POST /hub/v1/session-sync/settings            {"retentionDays": null}
POST /hub/v1/projects/<project-id>/session-sync/settings   {"enabled": false}
```

- `enabled` for the Hub, and for one project. Sync works in a project only
  when both are on. When it is off, clients get `403` `session-sync-disabled`,
  keep their history queued, and show the session as `blocked`.
- `retentionDays` is an integer from 1 to 3650, or `null` to keep history
  until it is deleted. The Hub deletes every session that has not been synced
  for that many days. It checks at start and then every hour, 200 sessions at a
  time, and purges their lines in bounded batches. The client of a deleted
  session stops syncing it, and the session library says it was deleted by the
  retention rule.

The web application and the CLI only read these settings; no page changes them.

## Pairing and re-pairing machines

A live shell or a Desktop session shared with the Hub can be controlled from the
Hub (claim control, send a message, answer an approval) only by its **author**.
For a shared session that names a stored session, the author is that session's
owner. For any shared session, the Hub takes the author to be **the person who
created the pairing code** of the machine. If a shared session names a stored
session that belongs to someone else, nobody can control it from the Hub.
Everyone else with access to the project can read the shared session, but not
control it.

So create a machine's pairing code while signed in as the person who will
control that machine's sessions. A sign-in with the operator token is one shared
person: every holder of that token counts as the same author.

A machine paired before this release has no recorded pairing person. Its shared
sessions can still be read, but every control action is refused with
`machine-pairing-required` ("This machine was paired before the Hub recorded who
paired it. Pair the machine again to control its sessions from the Hub").
To pair it again:

1. In the Hub, open **Machines** and revoke the old machine.
2. On the machine, stop `keryx serve` and run `keryx hub machine unpair`.
3. Signed in as the person who will control it, create a new pairing code and
   run `keryx hub machine pair` with it, as in
   [Enroll a machine](guides/team-hub-remote-sessions.md#1-enroll-a-machine).
4. If the machine's card does not show the checkout as **Ready**, run
   `keryx hub machine allow` and `keryx hub machine configure` again, then
   start `keryx serve`.

Other refusals of a control action name their cause: `session-author-required`
(you are not the author), `session-author-unknown` (the Hub does not hold the
stored session the shell names) and `session-author-mismatch` (that stored
session belongs to someone other than the person who paired the machine).

## Upgrade notes for the session sync release

- **Pair machines again.** Every machine paired before this release must be
  paired again before anyone can control its shared sessions from the Hub. See
  above.
- **Only the author controls a shared session.** Before this release any
  operator could claim control. Now other operators read only.
- **Notifications follow the same rule.** A notification that asks for an
  action (an approval or a question is waiting) goes only to the author of the
  shared session. "Turn finished" and "live share lost" go to every operator who
  can open the project.
- **New settings, all optional.** The four `KERYX_HUB_SESSION_SYNC_MAX_*`
  variables above. The release files already list them, commented out.
- **More in backups.** The database now also holds synced session history and
  personal-token digests. Treat backups as holding everyone's conversations.
- **Provider and model on the Hub.** A synced session records the provider and
  model it ran on. A value that does not look like a model name, or that holds
  something Keryx recognises as a credential, is stored as `[withheld]`. A
  restore treats it as no recorded model and uses the machine's default.

## What is not offered

- **SSO without Cloudflare.** The `https` and `local` modes have the operator token and nothing else: no OIDC, SAML, passwords, user accounts or per-person roles. If you need single sign-on, use the `cloudflare` mode, or put your own authenticating proxy in front and accept that the Hub does not know it is there.
- **High availability.** One process, one SQLite file, one host. There is no replica and no clustering.
- **Off-site backups and monitoring.** Backups stay on the server; alerting is yours.
- **Automatic upgrades.** An upgrade happens when you run it.
- **Creating the Cloudflare tunnel or Access application.** The installer takes their identifiers.
- **Hosts other than Linux or macOS with Docker, and Linux users other than uid 1000 or root.** Rootless Docker is not tested.

## Releasing (maintainers)

Pushing a `v*` tag runs the existing release job first (the whole suite and gates, npm publish, the GitHub Release). The Hub job then runs after it, using the same version:

- packages the source archive and the Linux x64 binaries (`scripts/package-team-hub.ts`) and builds the image **from the extracted archive**, not the checkout;
- runs the image smoke, `docker compose config` for every mode, the rendered-config checks and the install/upgrade/rollback end-to-end script before publishing;
- pushes `ghcr.io/mrciphersmith/keryx-team-hub:<version>` (and `latest`, for non-prerelease versions) for `linux/amd64` and `linux/arm64`, with BuildKit provenance and SBOM attestations, then pulls the pushed digest anonymously and starts it;
- uploads `team-hub-prototype-source.tar.gz`, the two binaries, `team-hub-install.tar.gz`, `team-hub-install.sh`, `team-hub-image.txt` (the image reference pinned by digest) and `SHA256SUMS` to the Release.

`SHA256SUMS` guards against a corrupt or mismatched download. It does not prove who published the release, because it comes from the same place as the files; the image digest it covers is what the install then pins, and the attestations are visible with `docker buildx imagetools inspect ghcr.io/mrciphersmith/keryx-team-hub:<version>`.

The first time the package is published to GitHub Container Registry it may be private. The job fails at its anonymous-pull step in that case; make the package public once in its settings and re-run the job.

CI (`team-hub-distribution` in `ci.yml`) builds the image from the packaged archive on every pull request and runs the same checks, so a change that breaks the image fails before a tag does.


The ordinary packaging tests use no registry network and no host Bun cache. The extracted-runtime integration proof is opt-in and runs in CI's `team-hub-distribution` job. To run it locally, prepare an empty private cache explicitly, then run the test offline against that cache:

```sh
bun scripts/prepare-team-hub-runtime-cache.ts --allow-network --cache /absolute/path/to/new-private-cache
KERYX_HUB_RUNTIME_CACHE=/absolute/path/to/new-private-cache bun test scripts/package-team-hub.test.ts
```

The preparation command downloads only the frozen Hub runtime dependency set. The test copies that cache into a temporary isolated installation, preserves the registry identity used during preparation, uses `bun install --offline`, and starts the actual extracted Hub/MCP runtime. The install child receives a rejecting loopback proxy with both proxy-bypass variants cleared; any attempted connection fails the zero-connection assertion. CI additionally runs the proof in a matching Bun container with `--network none --pull=never`, after explicitly pulling that image during preparation. Changing `--registry` for the proof is intentionally avoided: Bun 1.4 scopes offline metadata to that registry and otherwise rejects a complete cache prepared from the default registry. Without the cache environment variable, this network integration proof is skipped; archive closure, build boundaries and empty-cache offline refusal still run in the ordinary suite.
