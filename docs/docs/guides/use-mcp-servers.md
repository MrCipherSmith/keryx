# Give the agent tools from MCP servers

MCP (Model Context Protocol) servers give an agent extra tools: an issue tracker, a database, a file system. This page is about connecting `keryx shell` and Keryx Desktop to servers that somebody else made.

The other direction, giving your editor access to keryx, is one command: `keryx integrate cursor|claude|opencode|vscode`. See [wiring the workspace into an editor](../onboarding.md#wiring-the-workspace-into-an-editoragent-mcp).

## Add a local server

Everything after `--` is the command that starts the server:

```bash
keryx mcp add files -- npx -y @modelcontextprotocol/server-filesystem ~/notes
keryx mcp doctor files      # connects, counts the tools, says what is wrong
```

Pass settings with `-e KEY=value`.

## Add a remote server

```bash
keryx mcp add linear --transport http https://mcp.linear.app/mcp \
  --header 'Authorization: Bearer ${LINEAR_TOKEN}'
```

Keep the single quotes. keryx then reads `LINEAR_TOKEN` from your environment each time and does not store the token. If the variable is not set, keryx does not connect and says so.

For a server with a browser sign-in, leave the header out and run:

```bash
keryx mcp auth linear
```

`keryx mcp logout linear` forgets the sign-in.

## Share servers with your team

`--scope project` writes the server to `.keryx/mcp-servers.json`, which you can commit. A server from a repository is a command that somebody else wrote, so keryx does not start it until each person approves it:

```bash
keryx mcp list              # shows what it would run
keryx mcp trust docs
```

If the command changes later, keryx asks for approval again.

## Use them in a session

Ask for what you need. The agent searches the connected tools and calls the right one. Every call asks for your approval first, with the server and tool named. In `trust` mode you can allow one exact tool for the rest of the session.

`/mcp` shows the connected servers, the number of tools and why a server failed.

## Servers keryx finds by itself

keryx also reads the MCP servers you set up in Cursor, Claude and Grok, and a project's `.mcp.json`. It never changes those files. A server you add with `keryx mcp add` wins when the names are the same.

Switch one off for yourself with `keryx mcp disable <name>`. This changes nothing for your team.

## When it does not connect

| `doctor` says | Do this |
|---|---|
| `needs_auth`, a variable is unset | Export the variable in the terminal that starts keryx |
| `needs_auth`, no stored credential | `keryx mcp auth <name>` |
| Needs approval | Read the command, then `keryx mcp trust <name>` |
| Redirect | Use the final address. keryx does not follow redirects, because your credential would go along |
| Credential in the URL | Move it to a header |

After a sign-in was revoked, run `keryx mcp logout <name>` and then `keryx mcp auth <name>`.

All options: [`keryx mcp`](../cli-reference.md#mcp).
