# The web application

This page is a tour of the Hub in the browser: which page answers which question. It is for everyone who signs in to a Hub.

## Projects

After you sign in you see the projects you can open. The menu at the top switches between them, and **Create project** makes a new one.

![The list of projects with the Create project button](../images/hub/web-app-projects.png)

Without a project selected, **Flows** and **Machines** show all your projects together.

## Pages of a project

| Page | What it is for |
|---|---|
| **Overview** | Active Flows, what needs your decision, machines and documents at a glance. An operator can also delete the project here. |
| **Flows** | Work items: a pinned specification, acceptance criteria and a result that a person accepts. |
| **Documents** | The shared specifications, wiki, memory, rules, skills and decisions. |
| **Proposals** | Proposed changes to documents, to accept or reject. |
| **Code** | Code revisions: results of remote runs and uploaded snapshots. |
| **Delivery** | Publishing a selected snapshot to a managed Git branch. It is separate from merging and deploying. |
| **History** | Who did what in the project, and when. |
| **Machines** | Paired machines, their checkouts and whether they are ready. See [Connect a machine](machines.md). |
| **Sessions** | Sessions the Hub started on machines, and running shells shared with the project. See [Remote sessions](remote-sessions.md). |
| **Session library** | Synced copies of sessions, read-only. See [Session sync](session-sync.md). |
| **Folios** | Published HTML pages. See [Publish a folio](folios.md). |
| **Runs** | Every turn the Hub sent to a machine, with its log and approvals. |
| **Managed work** | Intents, attempts and evidence. Available when the server has `KERYX_HUB_WORK_ENABLED=true`; otherwise the page says that it is not available. |

"Live updates connected" at the top means that the page follows changes by itself. If it says that updates are disconnected, use the refresh button; work on machines goes on either way.

## Documents

![The Documents page listing a specification, wiki pages, a memory entry and a rule, each marked as unreviewed](../images/hub/web-app-documents.png)

Documents come from a checkout with `keryx hub import`, or one at a time with **Import document**. Imported documents are marked **Unreviewed** until a person approves them. Open one to read it; **Propose an edit** starts a change that somebody reviews under **Proposals**. The preview shows headings, lists and code; tables appear as plain text.

## Flows

![A Flow with its specification, acceptance criteria and the Run on a machine button](../images/hub/web-app-flow.png)

1. **Create Flow**: choose a specification from Documents and write acceptance criteria, one per line.
2. **Freeze criteria**: a person fixes the specification and the criteria. From here on nobody can edit them.
3. **Start work**. **Run on a machine** opens Sessions with this Flow selected.
4. **Submit for review**: choose the code revision that is the candidate. The server asks for successful evidence for exactly this revision.
5. **Accept exact revision & finish**: a person reads the result and accepts it. Evidence is self-reported by the machine, and the page asks you to acknowledge that.

Agents can start a ready Flow, attach evidence and submit it for review. Freezing and accepting are for people only.

## Your settings

The sliders button in the header holds the theme (system, light, dark), the language (Russian or English), **Personal tokens** and **Notifications**. The shield button beside it, **Who can read session data**, explains in plain words who can read which sessions on this Hub.

## On a phone

![The session library on a phone screen](../images/hub/web-app-phone.png)

Open the Hub's address in the phone's browser, sign in, and add the page to the home screen; it then opens like an application. It caches only the application itself, never your data. On the phone you can read the session library and folios, follow live sessions and, as a session's author, send messages, stop a turn and answer approvals. A synced session cannot be continued on the phone; restore it on a machine with Keryx.
