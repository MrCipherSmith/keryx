# Hub session sync, shared metaproject and phone client — product requirements
Version: 0.2.1

Status: every phase is merged into the package branch `docs/hub-session-sync`;
nothing is released. See [README.md](README.md) for the pull requests.

## Problem

A Keryx session lives on one machine, in one directory. The session store keys
a project by the absolute path of its checkout, so the same repository on
another machine, or in another directory, does not see the session. There is no
import: `keryx sessions export` writes Markdown, and `keryx sessions fork`
copies inside one data directory.

The Hub already runs permanently on a server, but what it keeps about a session
is a display projection: role and text, capped per message, without tool calls
or reasoning. Model context cannot be rebuilt from it. A terminal session shared
with `/remote-control hub on` is held in Hub memory only and disappears when the
shell exits.

Of the metaproject, only wiki pages and OpenSpec documents travel to the Hub.
Memory, rules, skills and decisions stay in each checkout.

From a phone the operator can reach a running session through Telegram, which
shows final answers only and archives the topic when the shell exits, or through
the Hub web pages, which are not installable and cannot notify.

## Goal

1. A session started in `keryx shell` or the desktop app is copied to the Hub
   without the operator doing anything per turn, and can be opened with its
   context from any client bound to the same Hub project.
2. A team shares more of the metaproject through the Hub than wiki and specs.
3. The operator has an installable phone client that lists sessions, shows a
   transcript, sends a message, answers an approval and notifies when a session
   needs attention.

The Hub stays a store. Execution, credentials and working copies stay on the
machines.

## Users

- **Operator with several machines** — starts work on a laptop, continues on a
  desktop or a server checkout.
- **Teammate** — opens a session a colleague shared with the project and
  continues from it in their own checkout.
- **Operator on a phone** — watches a running session, answers an approval,
  sends a follow-up.
- **Hub administrator** — decides whether session sync is allowed, how long
  history is kept, and can state truthfully who is able to read it.

## Requirements

- R1: A client bound to a Hub project uploads an interactive session's context
  and archive to the Hub after each completed turn, when session sync is
  enabled for that checkout. Sync is off by default. Unattended and
  external-agent runs are not uploaded. Verification: judged.
- R2: Upload never blocks, delays or fails a turn. A Hub outage leaves the
  local session fully usable and the missed uploads are delivered later.
  Verification: judged.
- R3: The local session store remains the only writer of a session. The Hub
  accepts history for a synced session only from the installation that created
  it. Verification: judged.
- R4: Any client bound to the same Hub project can list the synced sessions it
  is allowed to see and restore one. Restore creates a new local session with a
  new identity in the target checkout; it never writes to the original.
  Verification: judged.
- R5: A restored session resumes with the model context of the original at the
  synced point, on every natively supported provider, without reasoning. Where
  a provider cannot accept earlier tool rounds without its replay data, those
  rounds are given to it as plain-text records. Verification: judged.
- R6: Restore tells the operator and the model where the session came from and
  how the target checkout differs: recorded repository, branch, commit and
  uncommitted-changes flag against the current ones, and the original project
  path against the current one. Verification: judged.
- R7: A synced session is visible only to its author until the author shares
  it with the project. Sharing and un-sharing are explicit actions. A client
  proves the author's identity with a personal, revocable token the author
  creates in the Hub web application; a client without one cannot upload.
  Verification: judged.
- R8: History is redacted before it leaves the machine through the same
  redaction used before it reaches disk, and reasoning text, opaque reasoning
  replay data, slate,
  rewind snapshots, leases and spilled tool-output files are never uploaded.
  Verification: judged.
- R9: The author can delete a synced session from the Hub, and the
  administrator can set a retention period. Deletion removes stored history,
  not only the listing. Verification: judged.
- R10: `keryx hub import` and Hub context sync carry project memory, rules,
  skills and decisions in addition to wiki and specs, with the existing
  proposal-on-conflict behaviour and a secret scan before upload.
  Verification: judged.
- R11: The Hub web application is installable to a phone home screen, works at
  375 px width for the session list, transcript, composer, stop and approval
  answer, and keeps the transcript of a shared terminal or desktop session
  available after that session ends when session sync is on.
  Verification: judged.
- R12: The Hub sends a push notification to the operator's subscribed devices
  when a session they may control waits for an approval or a question,
  finishes a turn, or loses its live share while a turn is running. The notification carries no session content. It is not sent
  while the operator is active in that session. Verification: judged.
- R13: A session running in the desktop app can be shared with the Hub for
  live viewing and control in the same way as a terminal session.
  Verification: judged.
- R14: Telegram messages about a session that is also on the Hub carry a link
  that opens that session in the Hub web application. Verification: judged.
- R15: The Hub administrator and every operator can read, in the product, who
  is able to read a synced session, including that the server operator can.
  Verification: judged.

## Success criteria

### Release criteria

- Every acceptance criterion in the [specification](specification.md) is
  evidenced for the exact implementation candidate.
- An automated test starts two independent client installations with separate
  data directories and different checkout paths against one real Hub process,
  syncs a multi-turn session with tool calls from the first, restores it on the
  second and completes a further turn with a deterministic provider.
- An automated test proves that a second installation cannot append to the
  first installation's synced session, and that a principal without access
  cannot list or download a private session.
- A fixture session containing a credential in a tool result and in tool-call
  arguments is synced; the stored Hub rows contain neither the credential nor
  any reasoning replay data.
- The Hub web application passes an installability check and a 375 px browser
  test of list, transcript, composer, stop and approval answer.
- Web Push is exercised end to end against a test push endpoint. Delivery to a
  real phone is recorded as executed or as pending, never assumed.

### Outcome criteria

- The owner starts a session on one machine and continues it on another
  without copying files by hand. Observation: an owner trial on two physical
  machines, recorded in the package journal with the session identifiers on
  both sides.
- The owner answers an approval from a phone after a push notification, with
  no Telegram message involved. Observation: owner trial on an installed PWA,
  recorded with device and browser.
- Share of sessions that are restored at least once, and time saved by
  restoring instead of re-explaining: not measured — no telemetry is collected
  in this product.

## Risks

- **Sensitive history on a server.** Redaction is pattern-based and best
  effort. A secret it misses is stored on the Hub and visible to whoever the
  session is shared with. Private-by-default, explicit sharing and deletion
  limit the exposure; they do not remove it.
- **Context that does not match the code.** A restored conversation refers to
  files as they were on another machine at another commit. The origin note and
  the git comparison make the gap visible; they do not close it.
- **Provider continuity.** Reasoning is not uploaded. At least one provider
  mode rejects a tool-bearing history that lacks replay data, so for such a
  provider earlier tool rounds are restored as plain text. The model then
  works from a simplified history. Which providers are affected is settled by
  test.
- **Identity.** The Hub today authorizes by role and project. The shared
  operator token resolves to one fixed principal, and a per-person identity
  exists only for browser sign-in. Personal tokens are new work and come
  first. A Hub whose people sign in with a shared bootstrap token cannot use
  session sync at all.
- **Storage growth.** History is small next to rewind data, which is excluded,
  but the Hub has no retention for session history today.
- **Phone push on iOS** works only for a web application installed to the home
  screen, and regional platform policy has changed before.
- **Earlier written positions.** Three are touched, and two are reversed:
  - Remote sessions send the Hub only operator-facing text and tool summaries
    and state "No hidden reasoning". The owner confirmed on 2026-12-07 that
    synced sessions upload full tool calls and tool results; reasoning stays
    off the Hub, so that part of the earlier position holds.
  - "No hosted shared memory" (context operations) is reversed by R10; the
    owner confirmed this on 2026-12-07.
  - "No second session store" (Keryx Remote Entry) is respected: the Hub copy
    is a replica with one writer.
- **Verification wording.** Every requirement is marked `judged` because the
  test commands do not exist yet. The judged evidence for R2, R3, R4, R7 and R8
  is the automated tests named in the release criteria; the fields become
  `exec` when those commands exist.

## Recommendation

Build session sync first, as a one-way replica with restore-as-fork: it is the
foundation for cross-client restore and for a phone transcript that outlives
the session. Add the phone client on the existing Hub web pages rather than a
new application. Treat the metaproject document kinds as a separate phase.
The owner took that decision on 2026-12-07 (D-8 and D-18 in
[brainstorm.md](brainstorm.md)); phase P7 delivers it.
