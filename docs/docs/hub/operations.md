# Operate the Hub

Daily work for the person who runs the server: status, upgrades, backups, notifications and limits. Everything goes through `hubctl` in the install directory, `~/keryx-team-hub` unless you chose another.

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

An installation made from a source build before the release installer existed needs a one-time move first: [Adopt a source-build installation](../team-hub-deployment.md#adopt-a-source-build-installation).

## Rollback

```sh
hubctl rollback                    # back to the previous release; the data stays as it is
hubctl rollback --restore-data     # also restore the backup taken at the last upgrade (only straight after it)
```

A plain rollback confirms first, preserves current data and tests the previous image against a consistent online database copy when the Hub is stably running. A stopped, missing or restarting Hub uses a quiescent full-volume copy without requiring `docker exec` into the broken service. It then takes a final full quiescent backup and repeats the trial before switching, closing the race with intervening writes. Allow downtime for the full copy and compatibility trial, and free disk for the retained backup plus the disposable trial volume (at least twice the live volume in addition to existing data/backups). The online snapshot refuses a main database plus WAL above 150 MiB before allocation; use the offline path for larger installations. An incompatible old reader is refused, not assumed safe because tables were additive. In particular, the first managed-work write activates minimum writer 3; the original 0.4.x readers accepting only writer 2 cannot be used afterwards.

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

## Notifications

The Hub can send a notification to the phone or browser of a person who signs in under their own account, when a session waits for an approval or a question, when a turn finishes, or when a live share is lost. It is the Web Push standard: the Hub encrypts a small message and posts it to the push service of the person's browser, and the browser wakes the web application's service worker.

What it needs:

- An `https` public origin. `KERYX_HUB_PUBLIC_ORIGIN` must be an `https:` origin, which the `https` and `cloudflare` modes set. In `local` mode the origin is empty and the only sign-in is the operator token, so the notifications page of the web application says that a per-person sign-in is needed. A per-person sign-in on a Hub without an `https` public origin sees that notifications are not available because no public HTTPS address is configured.
- A per-person sign-in. A person enables notifications on the notifications page of the web application after signing in under their own account, which is the [Cloudflare SSO overlay](install.md#cloudflare-sso-optional-cloudflare-mode-only). A sign-in with the operator token or the reviewer token is shared and cannot enable them. Only people whose role in the roles file is operator, and who can open the project, are notified; the role is read from the roles file again each time a notification is sent. A person whose role is reviewer sees a notifications page that says the role receives no notifications and offers no Enable, but can still list and remove devices registered earlier.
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
(see [Pairing and re-pairing](machines.md#who-may-control-shared-sessions)). "Turn
finished" and "live share lost" go to every operator who can open the project.

**Limits.** Delivery to a real phone through a push service has not been verified by the project's tests, which use a local push endpoint. Only Chrome is covered. A proxy that rewrites assets prevents the service worker from installing, so a browser behind one gets no notifications. Separately, the edge of some deployments does not pass WebSocket upgrades, which affects the live views of the web application.

## Session sync settings

Keryx clients can keep a copy of their interactive sessions on the Hub, and
restore them on another machine. The Hub only stores the copies; it never runs
a session. The user side is in the
[session sync guide](session-sync.md).

**Who can use it.** A person needs a per-person sign-in (the
[Cloudflare SSO overlay](install.md#cloudflare-sso-optional-cloudflare-mode-only)) to create a personal token on the web application's **Personal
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
