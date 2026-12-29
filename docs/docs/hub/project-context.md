# Connect a project

Connecting a checkout to a Hub project lets the team and its agents share one set of specifications, wiki pages, memory, rules and skills. It is also the first step for [folios](folios.md) and [session sync](session-sync.md). You do it once per checkout.

## Before you start

- A Hub project. Its id is in the address of the project's page, after `project=`.
- A token in an environment variable, `KERYX_HUB_TOKEN` unless you name another one. Use a personal token (sliders button → **Personal tokens**) when the Hub has a sign-in per person, otherwise the operator token. The token is never saved in the checkout.

```sh
read -rs KERYX_HUB_TOKEN; export KERYX_HUB_TOKEN
```

## Connect

At the top level of the Git checkout:

```sh
keryx hub connect --url https://hub.example.com --project <project-id>
keryx hub status
```

`status` prints the connection without using the network. Remote addresses need `https`; plain `http` works only for this computer (`127.0.0.1`, `localhost`).

`connect` writes `.metaproject/hub.json`. It describes your own checkout and holds local paths, so keep it out of Git:

```text
.metaproject/hub.json
.metaproject/*.pre-hub-*
```

## Upload the project's documents

```sh
keryx hub import
```

| Kind | Where it is read from |
|---|---|
| `spec` | `openspec/specs`, `openspec/changes` |
| `decision` | `.metaproject/wiki/decisions` |
| `wiki` | the rest of `.metaproject/wiki` |
| `memory` | `.metaproject/memory` |
| `rule` | `.metaproject/rules`, `.metaproject/skills/project-rules` (`.md` and `.mdc`) |
| `skill` | the rest of `.metaproject/skills`, `.metaproject/project-skills` |

The answer counts what was uploaded:

```json
{
  "imported": 5,
  "proposals": 0,
  "withheld": []
}
```

- Every file is checked for secrets on your machine first. A file with a finding is not uploaded and is listed under `withheld`.
- Imported documents are unreviewed until a person approves them on the Hub. Rules and skills are stored for reading; the Hub installs them nowhere.

## Get the team's documents

```sh
keryx hub sync
keryx hub sync --watch
```

`sync` downloads the shared documents into a cache in your user directory and adds a block to `.metaproject/index.md` that tells agents where the cache is. Before the first change it keeps a copy of the index as `.metaproject/index.md.pre-hub-<time>`. `--watch` stays in the foreground and checks every 15 seconds; `--interval` takes 5 to 3600 seconds.

## Share code for review

```sh
keryx hub submit --message "Health endpoint"
keryx hub pull
keryx hub pull --apply
```

`submit` uploads the tracked files as a code revision, which appears under **Code**. `pull` shows what the revision selected on the Hub would change here; `--apply` writes it, refuses when it would overwrite local work, and leaves `HEAD` and the index as they are. Details and refusals are in the [CLI reference](../cli-reference.md#hub).

## Give an agent access over MCP

The Hub has an MCP endpoint at `/mcp`. It accepts agent keys only, never a person's token. The Hub's operator issues a key for each client:

```sh
~/keryx-team-hub/hubctl agent-key issue laptop-codex --project <project-id>
```

Add `--read-only` for a client that should only read. The key is shown once. In the MCP client, start the local bridge with the key in `KERYX_HUB_TOKEN`:

```json
{
  "mcpServers": {
    "keryx-hub": {
      "command": "keryx",
      "args": ["hub", "mcp", "--url", "https://hub.example.com/mcp"]
    }
  }
}
```

An agent can read projects, Flows, documents, revisions and evidence. It can start a ready Flow, create a revision, attach evidence and submit for review. It cannot accept a result, freeze criteria or run a command. Behind Cloudflare Access the client also needs a [service token](machines.md#connect-through-cloudflare-access). Settings for particular clients are in [Connecting clients to Hub MCP](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/hub-mcp/clients.md).

## Limits

- `keryx hub import` needs the full Keryx installation, because the secret check is part of it.
- A connection made in a subdirectory is not used by session sync. Connect at the top level.
