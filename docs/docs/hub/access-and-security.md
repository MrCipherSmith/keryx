# Access and security

Who can sign in, which key belongs to whom, and what travels between a machine and the Hub. Read it before you put a Hub on the internet or give an agent a key.

## One kind of key per kind of participant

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

A person makes and revokes their own tokens on the **Personal tokens** page:

![The Personal tokens page with the form for a new token and the list of active tokens](../images/hub/access-personal-tokens.png)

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

The installer also writes a bootstrap agent token to `secrets/hub.env`. It is not limited to a project, so do not hand it out.

## Security of each install mode

What every mode shares: the Hub container runs as uid 1000 with a read-only root filesystem, no capabilities, `no-new-privileges`, memory and process limits, and rotating logs. Secrets are files with mode 0600 under a 0700 directory, never in argv and never in a log. Everything except the Hub image is pinned by digest. The Hub still enforces its own rules in every mode: human-only freeze and acceptance, project-scoped agent keys, idempotency, and TLS for remote control.

**`local`.** Nothing but the host can reach the Hub, so the server's own users and its SSH configuration are the perimeter. There is no TLS, which is why only loopback access works: use an SSH tunnel, or a VPN that you then terminate TLS for yourself. The operator token is only as safe as the account that owns `secrets/hub.env` and root on that host.

**`https`.** The Hub is on the internet behind two layers you can see. Caddy terminates TLS and renews the certificate. The nginx edge adds rate limits (20 requests/s per client, 5 sign-in attempts/minute per client with a burst of 10), `nosniff`, `no-referrer`, HSTS and `X-Frame-Options: DENY`, and a separate location for the machine and browser WebSockets with a one-hour timeout. The edge trusts `X-Forwarded-For` and `X-Forwarded-Proto` only from the private address ranges of the compose network, where its only client is Caddy, and Caddy overwrites whatever a client sent. The only sign-in is the operator token (with a second reviewer token if you set one), so treat it like a root password and keep it long and out of chat. There is **no SSO** in this mode and no second factor.

**`cloudflare`.** No inbound port is open. Cloudflare Access decides who reaches the Hub at all; `cloudflared` validates the Access JWT's signature, issuer and audience before the request leaves the tunnel; the edge refuses a request without the assertion header (except the address of a [folio open by link](folios.md#links-behind-cloudflare-access)), applies the same rate limits and headers, and the Hub then asks for the operator token (or, with the [optional SSO overlay](install.md#cloudflare-sso-optional-cloudflare-mode-only), recognises the Access identity). The rate limit is keyed on the visitor's address (`CF-Connecting-IP`, believed only from the compose network, where `cloudflared` is the edge's one client). One limit to know: the CLI and machines cannot present a browser Access cookie, so connect them through the loopback port (SSH tunnel) or give them a Service Auth policy that you configure and verify yourself. The Hub does not configure Cloudflare for you.

## Between a machine and the Hub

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

## Who can read stored data

| Data | Who can read it |
|---|---|
| Documents, Flows, code revisions | everyone who can open the project, and agent keys issued for it |
| Sessions started from the Hub, and live shares | every person who can open the project; not agent keys |
| A private synced session | its owner |
| A synced session shared with the project | everyone who can open the project, shared tokens and agent keys included |
| A private folio | its owner |

Whoever runs the Hub server or holds its backups can read everything it stores, private sessions and folios included: there is no encryption at the application level. The web application says the same under **Who can read session data**.
