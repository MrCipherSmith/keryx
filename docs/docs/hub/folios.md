# Publish a folio

A folio is one self-contained HTML page that an agent made for you: a report, a plan, a diagram. Publishing it to the Hub gives it an address, and you choose who can open it. How to make one is in [Make and share a page with folios](../guides/desktop-folios.md).

![The Folios page of a project: two published folios with their access level, and a private folio of another person](../images/hub/folios-list.png)

## Before you start

- The Hub and your Keryx are version 1.0.5 or later.
- The project is [connected to the Hub](project-context.md#connect).
- Your token is in the environment variable the connection names, `KERYX_HUB_TOKEN` by default. Use a personal token; an agent key is refused.

## Publish from Keryx Desktop

1. Open the folio in the side panel and choose **Share**.
2. Choose who can open it. **Only me** is preselected.
3. Choose **Publish to the Hub**. Nothing leaves your computer before that.
4. Copy the link from the dialog.

**Update the page** sends the current file and keeps the link and the level. **Remove from the Hub** deletes the copy there; your file stays.

## Publish from a terminal

```sh
keryx folio publish .keryx/folios/release-plan.html --access hub
```

```text
Published “Storefront: plan for the spring release”.
  id:    e7e5fc84-eb6f-4532-90ae-fd2f9e3b81e7
  link:  https://hub.example.com/?project=<project-id>&view=folios&folio=e7e5fc84-…
Everyone signed in to the Hub who can open the project can open it.
```

| Command | What it does |
|---|---|
| `keryx folio publish <file.html> [--access private\|hub\|link]` | Publishes the page. The same file name again replaces the content and keeps the id, level and link. |
| `keryx folio list` | Lists your folios and those open to you. |
| `keryx folio access <id> private\|hub\|link` | Changes who can open a folio of yours. |
| `keryx folio unpublish <id>` | Deletes the copy on the Hub. The file stays. |

All of them take `--json`. Full rules: [`keryx folio`](../cli-reference.md#folio).

## Who can open it

| In the web application | In the terminal | Who can open the page | Address |
|---|---|---|---|
| **Only me** (the default) | `private` | you, signed in | the **Folios** page of the project |
| **People on the Hub** | `hub` | everyone signed in who can open the project | the same |
| **Anyone with the link** | `link` | whoever has the link, without signing in | `/f/<random token>` |

![An open folio with the choice of who can open it and the question before it is opened to anyone with the link](../images/hub/folios-access.png)

- Only the owner changes the level, in Desktop, in the terminal or on the folio's page on the Hub.
- **Anyone with the link** is always confirmed. In a script pass `--yes`. New content for a page that already has this level is confirmed too, because it is public at once.
- Another level ends the public link for good. Choosing **Anyone with the link** again makes a new link.
- When an agent runs `keryx folio publish` or `keryx folio access`, Keryx asks you first, in every permission mode.
- With a shared token, everyone who holds it counts as the owner, so "Only me" means all of them. The dialog says so.

## Links behind Cloudflare Access

In `local` mode a public link works only where the Hub itself can be reached, and in `https` mode it works as it is. In `cloudflare` mode Cloudflare Access stops the visitor first, so the link asks for a sign-in until the Hub's administrator allows that one path:

1. In Cloudflare Zero Trust, open the Access application of the Hub.
2. Go to **Destinations → Public path overrides → Manage public paths**, add `/f/*` and save.
3. If your dashboard does not have that setting, create a second Access application for the path `/f/*` of the same hostname with a **Bypass** policy for everyone. Do not add a Bypass policy to the application of the Hub itself.

The tunnel and the edge that ship with the release already let exactly this shape of address through and refuse every other address without an Access assertion. To allow no public pages at all, leave the path closed in Access.

## What the Hub guarantees, and what it does not

- The page runs isolated. Its scripts reach no cookie, no storage and no Hub API, and it loads nothing from the network. This is not a guarantee against a page written to send its own content away: browsers let such a page open WebRTC connections, and Safari also connections from `preconnect` links.
- Agent keys can neither read nor publish folios.
- An operator can delete any folio. Of a private one they see the owner, the size and the date, not the title or the page. This exists because a project that holds a folio cannot be deleted, and its owner may have left.
- Whoever runs the Hub can read every folio, private ones included.
- A public address is the only key to its page, and the edge writes requested addresses to its log. Treat those logs as confidential.

## Limits

- A page may have at most 8 MiB and must be an `.html` file.
- One person can keep 200 folios, 512 MiB together.
