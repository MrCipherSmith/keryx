# Install the Team Hub

This page takes you from an empty server to a Hub you can sign in to. It is for the person who runs the server. The Hub is one process with one SQLite file, shipped as a container image, and two scripts look after it: `team-hub-install.sh` (once) and `hubctl` (every day after that).

The Hub is released with the CLI: the `v<version>` tag that publishes the CLI also publishes the Hub, and both have the same version. Update the Hub before its clients.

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

Session sync, personal tokens, notifications and folios that are private to one person need a sign-in per person. Only the `cloudflare` mode with the [SSO overlay](#cloudflare-sso-optional-cloudflare-mode-only) has one.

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

## Sign in and create a project

Open the address the installer printed.

![The sign-in page of the Team Hub with one field for the human access token](../images/hub/install-sign-in.png)

1. Paste the operator token and choose **Sign in**. In `local` mode on a remote server, open a tunnel first: `ssh -N -L 8787:127.0.0.1:8787 <server>`, then `http://127.0.0.1:8787`.
2. Choose **Create project** and give it a name your team recognises.
3. Connect a checkout: [Connect a project](project-context.md). The project id is in the address of the project's page, after `project=`.
4. If people should run sessions on their machines from the Hub, [connect a machine](machines.md). The installer's closing text says "Machines -> New pairing"; the control is called **Create enrollment code**.
5. Run `~/keryx-team-hub/hubctl status`. It shows the release, the service health and the last backup.

```text
$ ~/keryx-team-hub/hubctl status
hubctl: install dir : /home/ops/keryx-team-hub
hubctl: project     : keryx-team-hub
hubctl: mode        : local
hubctl: release     : v<version>   (previous: )
hubctl: image       : ghcr.io/mrciphersmith/keryx-team-hub@sha256:<digest>
hubctl: hub : healthy
hubctl: last backup : hub-20261229T031700Z.sqlite.gz
```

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

Folios that are open to anyone with their link need one more setting in Cloudflare: [Links behind Cloudflare Access](folios.md#links-behind-cloudflare-access).

## What is not offered

- **SSO without Cloudflare.** The `https` and `local` modes have the operator token and nothing else: no OIDC, SAML, passwords, user accounts or per-person roles. If you need single sign-on, use the `cloudflare` mode, or put your own authenticating proxy in front and accept that the Hub does not know it is there.
- **High availability.** One process, one SQLite file, one host. There is no replica and no clustering.
- **Off-site backups and monitoring.** Backups stay on the server; alerting is yours.
- **Automatic upgrades.** An upgrade happens when you run it.
- **Creating the Cloudflare tunnel or Access application.** The installer takes their identifiers.
- **Hosts other than Linux or macOS with Docker, and Linux users other than uid 1000 or root.** Rootless Docker is not tested.
