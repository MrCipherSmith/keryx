# Team Hub

The Team Hub is a team's shared server for Keryx. It keeps the project's documents, Flows, published pages and copies of sessions in one place, and it lets you follow and control Keryx sessions on your own machines from a browser or a phone. You need it when more than one person, or more than one of your machines, works on the same projects.

![Overview of a project on the Team Hub: active Flows, decisions waiting for a person, connected machines and project documents](../images/hub/index-overview.png)

The Hub never runs project code, a model or an agent. Each developer machine opens its own outbound connection to the Hub and does the work locally, inside its own policy.

## Where to go next

| You want to | Read |
|---|---|
| Install a Hub and sign in for the first time | [Install the Team Hub](install.md) |
| Find your way around the web application | [The web application](web-app.md) |
| Share a project's specs, wiki, memory and rules with the team and with agents | [Connect a project](project-context.md) |
| Publish an HTML page and choose who can open it | [Publish a folio](folios.md) |
| Let the Hub run Keryx sessions on your machine | [Connect a machine](machines.md), then [Remote sessions](remote-sessions.md) |
| Keep copies of your sessions and continue them elsewhere | [Session sync](session-sync.md) |
| See who can read what, and which key is for whom | [Access and security](access-and-security.md) |
| Upgrade, back up, restore, turn on notifications | [Operate the Hub](operations.md) |
| Answer approvals from a bot | [Answer a remote approval](../guides/answer-remote-approvals.md) |
| Look up a command or flag | [CLI reference](../cli-reference.md#hub) |

Remote sessions are a beta. See [Limitations](../limitations.md) for what is not yet verified.

## Try it in five minutes

You need Docker on a Linux server or a Mac. This installs a Hub that only this computer can reach:

```sh
base=https://github.com/MrCipherSmith/keryx/releases/download/v<version>
curl -fsSLO "$base/team-hub-install.sh"
sh team-hub-install.sh --version <version> --mode local
```

Open `http://127.0.0.1:8787`, sign in with the operator token the installer showed, and create a project. Then connect a checkout to it, as [Connect a project](project-context.md) describes. In `local` mode everybody shares one sign-in, so personal tokens, session sync and notifications are not available; [Install the Team Hub](install.md) compares the modes and shows how to verify the download.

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

## How the parts connect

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
of each mode: [Install the Team Hub](install.md).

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

Every flag is in the [CLI reference](../cli-reference.md).
