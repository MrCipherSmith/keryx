# Hub session sync, shared metaproject and phone client — decisions and evidence
Version: 0.3.0

Status: decisions settled. Records the 2026-12-06/07 research round, owner decisions D-1 to D-18, and the four decisions of 2026-12-09.

## Owner decisions

| ID | Decision | Date |
|---|---|---|
| D-1 | The Hub stores and shares sessions and metaproject; it does not host or execute them. A session is copied periodically and can be opened with context from any client. | 2026-12-06 |
| D-2 | Phone client: the Hub web application as an installable PWA, with Telegram kept as a notification channel. Not a native application, not a terminal on the phone. | 2026-12-07 |
| D-3 | A synced session is visible only to its author by default; sharing with the project is explicit. | 2026-12-07 |
| D-4 | Opaque reasoning replay data is not uploaded. | 2026-12-07 |
| D-5 | Slate is not carried on restore; the existing fork rule stands. | 2026-12-07 |
| D-6 | Next step is this requirements package; no code yet. | 2026-12-07 |
| D-9 | A command-line client identifies a person with a personal, revocable token created in the Hub web application under a per-person sign-in. | 2026-12-07 |
| D-14 | Synced sessions upload full tool calls and tool results, reversing the remote-session rule for them. Visible reasoning text is not uploaded. | 2026-12-07 |
| D-15 | For a provider that rejects a tool-bearing history without replay data, restore converts earlier tool rounds to plain text. D-4 stands. | 2026-12-07 |
| D-7 | Spilled tool output is withheld in the first version; the line keeps its text and a marker. | 2026-12-07 |
| D-8 | Memory, rules, skills and decisions travel to the Hub. The earlier non-goal "no hosted shared memory" is reversed. | 2026-12-07 |
| D-10 | Synced history is kept until deleted; the administrator may set a retention period in days. | 2026-12-07 |
| D-11 | Restore into a checkout whose repository differs from the recorded one asks for confirmation and records the answer. | 2026-12-07 |
| D-12 | The uncommitted working-copy diff is not uploaded in the first version; only the git state is recorded. | 2026-12-07 |
| D-13 | Sync runs after every completed turn in `auto`, plus an explicit command. | 2026-12-07 |
| D-16 | Only interactive shell and desktop sessions sync; unattended, scheduled and external-agent runs never. | 2026-12-07 |
| D-17 | Implementation starts. Each phase lands as its own pull request into the package branch; the package pull request to the main line is reviewed as a whole at the end. | 2026-12-07 |
| D-18 | Imported `rule` and `skill` documents are served to every checkout of the project as soon as they are imported, marked `unreviewed`. Nothing installs or executes them; any future installer accepts only documents a person has approved. Serving only after approval, and human-only import, were considered and not taken. | 2026-12-07 |

## Owner decisions of 2026-12-09

Taken during the first review round of the package pull request.

| ID | Decision | Date |
|---|---|---|
| D-19 | `/rewind` to the first turn of a session restored from the Hub keeps the note that says where the session was restored from. | 2026-12-09 |
| D-20 | Only the author of a live-shared session may control it from the Hub: claim its lease, send it a message and answer its approval requests. Other operators of the project read only. | 2026-12-09 |
| D-21 | A session restored from the Hub whose recorded model or provider is not configured on this machine starts on this machine's default model and shows a line that says so. The model is dropped only when the provider catalog says so for certain: a provider that needs a key and is absent from the catalog, or a live, fetched model list without the model. A stopped local server (Ollama), a failed login, an unreachable, timed-out or empty list, a catalog that does not load, or a stopped restore keep the recorded model. The check waits at most the catalog fetch bound plus 2 s (`src/commands/hub-restore-model.ts`). | 2026-12-09 |
| D-22 | The author of a live shell that names no stored session is the person who paired the machine. A machine paired before this rule is read only from the Hub until it is paired again; never "any operator". | 2026-12-09 |

Two behaviours were also kept as they are: messages of a managed child agent in
the parent's history are uploaded with the parent session, and a Hub message to
a live shell resets the managed child's automatic wake counter as terminal input
does.

## Open decisions

None. Every decision listed in earlier versions of this file was settled by the
owner on 2026-12-07 and is recorded above.

## Evidence from the code

Read from the main line on 2026-12-06. Nothing was run live.

- The session store rewrites history files as a whole at turn boundaries and
  redacts content, tool-call arguments and reasoning text before writing;
  reasoning replay data is the stated exception.
- The project key is derived from the absolute checkout path.
- Fork copies context and archive, can target another checkout, never copies
  slate. Export produces Markdown only. There is no import.
- The Hub keeps a text projection of remote-session history, capped per
  message, with no tool calls or reasoning. A live shared terminal session is
  held in memory with a bounded recent window and dropped when the share ends.
- A Hub session record is pinned to one machine; fork resolves its target on
  the same machine.
- Import carries wiki and OpenSpec Markdown only, with proposal-on-conflict
  and no secret scan. Context sync pulls into a local cache with an
  incremental, revision-monotonic merge.
- Hub principals carry a role and an optional project list. There is no
  per-user visibility of sessions.
- The Hub web application has session list, transcript, composer and live
  shell control with approval answers, and a mobile breakpoint. It has no web
  manifest, service worker or push.
- The desktop application has a macOS bundle only, no mobile targets, and no
  Hub client code. Its remote feature is Telegram attach.
- On one developer machine with several hundred sessions, rewind data was
  about nine tenths of the session store's size; context and archive together
  were a small fraction. Measured on one machine only.

- The Hub retires run logs after a fixed period; it has no retention for
  session history.
- The shell writes a checkpoint on every history change, including streamed
  assistant text; lines without a timestamp are restamped on each write.
- No provider adapter sends stored reasoning text back; replay data is what a
  later request needs, and one provider mode rejects tool-bearing requests
  without it.

Not verified: where subagent transcripts are stored; which replay case each
native provider adapter falls into; whether the redaction pass is idempotent;
what the Telegram transport shows and when it archives a topic; whether the
rewind path can rewrite earlier archive lines in ways other than truncation.

## Patterns considered

Surveyed from public documentation of coding-agent products on 2026-12-06.
Products are not named here; the patterns are what matters.

**Session sync**

| Pattern | Summary | Why chosen or not |
|---|---|---|
| Append-only mirror of the local log | Local file is the source of truth; batches are forwarded best-effort; resume loads from the store. | Chosen as the base: cheap, outage-tolerant, keeps one writer. |
| Server-authoritative thread | The conversation lives on the server; every client is a view. | Rejected: contradicts D-1. |
| Explicit snapshot share | Push or export on command; import creates a copy. | Kept as the `manual` mode; not enough alone because it is easy to forget. |
| Handoff with repository state | The session moves together with a branch or commit into a working copy on the other host. | Partly adopted: the git state is recorded and compared; transfer of the working copy is deferred (D-12). |
| Live replicated workspace | Conversation and uncommitted files replicate both ways. | Rejected: highest exposure and complexity, and it needs two writers. |

Details adopted from that survey: restore is an identity-rewriting copy, never
a byte copy; uploads are deduplicated by position because retries re-deliver;
storage keyed by path breaks on another machine, so identity comes from the Hub
project binding; redaction happens before anything leaves the machine.

**Phone client**

| Approach | Summary | Why chosen or not |
|---|---|---|
| Chat-bot messenger client | Cheapest, push for free; streaming and message size are limited; the messenger provider sees the text; history is thin. | Kept as a notification channel (D-2). |
| Web application inside the messenger | The same web UI opened in the messenger's web view. | Possible later at low cost once the PWA exists. |
| Installable web application with Web Push | A URL, no store, no third-party push relay; on one major phone platform push needs a home-screen install. | Chosen (D-2). |
| Cross-platform native shell | Reuses a desktop frontend, but needs a vendor push relay and store distribution. | Rejected for now: cost and distribution. |
| Terminal on the phone | A native terminal attached to shells on a server. | Rejected: approvals would be typed into a terminal UI instead of answered on a card. |

Self-hosted products that need native push run a vendor-operated relay or send
identifier-only notifications and let the application fetch the content. This
package takes the second idea for Web Push payloads.

## First framing, set aside

The first research round proposed a detachable session host — a local daemon
with thin clients, or an always-on machine that executes sessions. The owner
redirected: the requirement is storage and restore through the Hub, not
sessions that keep executing while the client is away. That design is not part
of this package.
