# ADR-0001: One request registry for owner-facing questions and approvals

- **Status:** Accepted for slices 1 (2026-12-19), 2, 3 and 5 (2026-12-20); on by default since slice 4 (2026-12-20); slice 6
  (2026-12-22) follows the journal across processes; slice 7 (2026-12-22, AV-2.6) removes the v1 close paths and the
  `KERYX_REQUEST_REGISTRY` switch
- **Scope:** `src/assistant/request-registry.ts`, `src/acp/request-registry.ts`, `src/acp/server.ts` (`askClientOnce`,
  `askVettedQuestion`, `askPermissionFor`, `cancelTurn`, `closeClientRequest`), `src/acp/telegram-approval.ts`,
  `apps/desktop/src/assistant/useAssistantChat.ts`, `apps/desktop/src/session/useAcpSession.ts`; slice 3: `src/acp/assistant-leg.ts`,
  `src/assistant/answer-provider.ts`, `src/assistant/broker.ts`, `src/assistant/callbacks.ts`, `src/assistant/registry-closure.ts`;
  slice 5: `src/acp/telegram-approval.ts`, `apps/desktop/src/acp/requestRegistry.ts`, `apps/desktop/src/session/dialogQueue.ts`
- **Relates to:** assistant v2 PRD P2 (AV-2.1–2.6), retrospective L3, PR #1644 (`closeClientRequest`)

## Context

One question or approval the owner sees lives in up to four places: the project session, the assistant chat, the
Desktop card queue (`apps/desktop/src/session/dialogQueue.ts`) and Telegram (`src/assistant/broker.ts`, escalations,
`src/assistant/journal.ts`). Each place settles it its own way:

| Place | How a close travels today |
|---|---|
| ACP server | `closeClientRequest` → `AcpClientRequests.withdraw` (`$/cancel_request`, `WITHDRAWN_TTL_MS` late-answer window) + `_keryx/telegram/decision {phase:"closed"}` |
| Desktop project view | `useAcpSession.ts` drops the card on the decision update or the cancel |
| Assistant chat | `useAssistantChat.ts` does the same, separately |
| Daemon / Telegram | broker inbox rows (`submitRequest`, `resolveRequest` O_EXCL, `requestStatus`) + `decisions.jsonl` |

Nothing records *that* a request was settled, by whom, where and when, in one place; a late answer is dropped
silently; and a process restart forgets every in-process request.

## Decision

### The record

```ts
interface RequestRecord {
  id: string;                       // registry id (UUID), never the per-process ACP request id
  source: { kind: "assistant-chat" | "project-session" | "relay" | "telegram-escalation";
            sessionId: string; project?: string; clientRequestId?: string };
  kind: "question" | "permission";
  question?: { text: string; options: { id: string; label: string }[] };
  permission?: { title: string };
  owner: string;                    // "<pid>/<instance>" of the process that opened it
  state: "open" | "answered" | "withdrawn" | "expired";
  history: { to: RequestState; by: string; where: string; at: string; reason?: string;
             decision?: "allow" | "deny" /* an answered permission, slice 5 */ }[];
}
```

Text is redacted (`redactSensitiveText`) and clipped before it is stored, as `journal.ts` does.

### One transition

`open → answered | withdrawn | expired`, exactly once. `settle(id, to, {by, where, reason})` on an open record
appends one journal line, updates memory and emits one event. On a settled record it changes nothing and returns
a refusal that names the state, where and when it was settled (AV-2.4), flagged `duplicate` when it repeats the
recorded transition (same state and place), so a caller that hears the same close twice treats it as a no-op.
`open` with an existing id returns the existing record (idempotent).

### The journal

`<keryx config dir>/assistant/journal/requests.jsonl`, beside the decision journal, append-only through
`appendOwnerOnlyLine` (owner-only, one JSON document per line, so a torn write damages one record). Two line kinds:
`{v:1,type:"open",record,entry}` and `{v:1,type:"settle",id,entry}`. `RequestRegistry.load` replays it: unreadable
lines are counted and skipped; a second `settle` for the same id is ignored, so the first line wins across processes
(AV-2.5). Open records stay open after a reload. Read through `readTurnFile` (64 MiB bound).

A journal write that fails is reported through `onJournalError` and the transition still applies in memory: the live
surfaces stay correct and only durability is lost. Refusing the owner's answer because a disk write failed would be
worse than a gap in the record.

### Events to surfaces

`subscribe(listener)` hears `opened` and `settled`. The ACP adapter turns a `settled` event of a record it opened
into one session update, `_keryx/request` (`KERYX_REQUEST_UPDATE`):

```json
{ "sessionUpdate": "_keryx/request", "requestId": "acp-agent-7",
  "request": { "id": "…", "kind": "question", "state": "withdrawn",
               "settled": { "to": "withdrawn", "by": "keryx", "where": "keryx", "at": "…", "reason": "…" } } }
```

This reuses the existing ACP session-update channel; no new bus. `requestId` is the client request id the card was
raised with, so a surface finds its card without knowing registry ids. JSON-RPC's own `$/cancel_request` still goes
out (it is the protocol-level withdrawal and keeps the late-answer window in `AcpClientRequests`); the
surface-specific `_keryx/telegram/decision {closed}` is not sent for a registry-tracked request.

### Broker reuse

The broker inbox stays the arbiter for its own rows and is **not** the registry's store:

- Its rows are project-session approvals for the narrow decider: a secret gate at the door, `class` and `project`
  required, one file per request plus an O_EXCL resolution. A chat `ask_user` has neither class nor project and must
  not pass through the secret gate's refusal path.
- It has no `withdrawn`/`expired` history, only `pending → resolved`.
- Its exactly-once resolution is already correct and durable. Duplicating it would give two arbiters.

So the broker adapter (slice 3) **mirrors**: a broker row is one projection of the session's own record, linked by
`registryId` on the row; the broker's O_EXCL winner decides the answer and the session records where it was given (see
slice 3 below). The decision journal (`decisions.jsonl`) stays as the audit of the decider and is not replaced.

### Restart

`AcpClientRequests` is per process: an `ask_user` whose process ended cannot be answered by anyone. At start the
adapter therefore expires open `assistant-chat` and `project-session` records whose owner pid is no longer alive (`expired`, by `keryx`,
where `restart`). Requests whose source survives (broker rows, a service-hosted chat in P3) stay open across a
restart and remain answerable.

## Migration

Historical since slice 7, which removed the switch. `KERYX_REQUEST_REGISTRY` (read from the assistant options' env, else `process.env`) switched the registry for the
`assistant` profile (slice 1) and every other profile (slice 2). Slices 1–3 shipped it off unless the value was `1`.
Since slice 4 it is **on by default**: only the exact value `0` turns it off, and with it off nothing is constructed and
every v1 path is byte-identical. `0` is the way back while both paths live side by side; AV-2.6 removes the v1 close
paths once a release has shipped with the registry on.

### Slice 4: on by default

`requestRegistryEnabled` returns true unless the value is `0`. With the registry on, a closed client request reaches the
client as the registry's `_keryx/request` update and ACP's `$/cancel_request`; the v1 `_keryx/telegram/decision`
`closed` update is no longer sent, so a standard ACP client still closes its dialog. Tests that assert v1 wiring pass
`KERYX_REQUEST_REGISTRY=0` (the scenario harness: `requestRegistry: false`); tests that assert product behavior (the
card closes once, recorded where it was answered) assert the `_keryx/request` update. A Team Hub answer to a permission
is one transition, `answered` by the owner where `hub`; a Desktop answer that wins the race is `answered` where
`desktop`, and the late Hub answer adds no transition.

### Slice 1 (this ADR's PR)

The assistant chat's own `ask_user`: opened when its `_keryx/ask_user` id is minted, `answered` (owner, desktop) when
Desktop answers, `withdrawn` when the permission wait runs out, the turn is cancelled, the client declines or errors,
or the assistant leg answers it (`answered`, where `assistant`). A late Desktop answer after the close is refused with
the registry's text as a chat note and log line; it never reaches the tool. Desktop's assistant chat drops the card on
a `_keryx/request` update whose state is not `open`.

### Slice 2

The flag now turns the registry on in **every** profile. The bridge (`src/acp/request-registry.ts`,
`ClientRequestBridge`) records the assistant chat's requests as `assistant-chat` and every other profile's (a project
session in Desktop's `shell` profile) as `project-session`, with the session's project root. Wired:

| Site | Transition |
|---|---|
| `askClientOnce` (`_keryx/ask_user`), Desktop answer / decline / client error / closed | `answered` (owner, desktop) / `withdrawn` (owner, desktop) / `withdrawn` (desktop) / `withdrawn` (keryx) |
| `askClientOnce`, answered through the assistant leg | `answered` (assistant, assistant) |
| `askClientFor`, the question wait timed out | `withdrawn` (keryx, "the question wait timed out") |
| `askVettedQuestion` (the Telegram-projected format question) | `answered` (owner, telegram) or (owner, desktop); `withdrawn` on cancel or its 5 min deadline |
| `askPermissionFor`, plain `session/request_permission` | `answered` for any selected option (a reject is an answer), `withdrawn` for `cancelled` |
| `askPermissionFor` raced with Telegram / Hub / the assistant leg (`raceProjectedApproval`) | `answered` (owner, telegram \| hub) or (assistant, assistant); `withdrawn` when the turn was cancelled or the decision wait ran out |
| `askPermissionFor`, the permission wait timed out | `withdrawn` (keryx, "the permission wait timed out") |
| `cancelTurn` (`session/cancel`, a Telegram stop) | `withdrawn` (keryx, "the turn was cancelled") |
| `/delegate` child gate and external runs (`session/request_permission` naming a child), the child stopped | `withdrawn` (keryx, the gate's reason) |

`raceProjectedApproval`'s `cancelDesktop` now says who settled the decision instead (`settledBy`, `kind`), so the
registry records the real place. Restart: the bridge expires the open `assistant-chat` **and** `project-session`
records whose owner process is gone, whichever profile starts first. Desktop's project view (`useAcpSession.ts`) drops
a card on a settled `_keryx/request` the way the assistant chat does; the helper moved to
`apps/desktop/src/acp/requestRegistry.ts` so both views share it. The v1 `_keryx/telegram/decision {closed}` handling
stays in both views for the flag-off path.

Nothing the owner sees regresses with the flag on: the only consumers of the v1 `closed` update are the two Desktop
views, and both now act on `_keryx/request`. Telegram topics and the Hub are closed by their own projection signals,
which this slice does not touch; the broker and its rows are untouched (slice 3). So the v1 update is not sent for a
tracked request, and no surface needed both.

### Slice 3: the broker adapter and the Telegram card

**Record linking (decision).** A broker row is *not* a second record. Every row reaches the broker through an assistant
leg of a request the session already tracks (`askPermissionFor`'s race, `askClientOnce`'s `raceWithAssistant`), so the
leg stamps the row with the session record's id (`AssistantRequest.registryId`; validated as `[A-Za-z0-9-]{1,64}`, left
out of the broker's secret gate because keryx minted it). A row raised again under a new id (`operatorOnly`) keeps the
same `registryId`. Escalations (the daemon posting a row to Telegram) and relayed answers (`project_request_answer`,
`keryx assistant answer`) are projections of that one record and open none; the `relay` / `telegram-escalation` source
kinds stay unused. Two records for one owner question would need a cross-record rule for which one the card follows,
which is exactly the disagreement the registry exists to remove.

**Who writes the transition (decision).** The record lives in the memory of the session's process, and only the
owning process settles a record (the "many processes" note below), so the *session* records the transition, from the
broker's verdict: the broker's O_EXCL winner decides which answer stands, the session's leg reads the resolution's
`reason` and the record names its place. The daemon, the CLI and the assistant chat never write the record.

| Broker resolution (winner of `resolveRequest`) | Transition the session records |
|---|---|
| `answered`, operator, `telegram` (a press or an Other reply) | `answered` (owner, telegram) |
| `answered`, operator, `desktop` (`keryx assistant answer`, Desktop's Status panel) | `answered` (owner, desktop) |
| `answered`, operator, `assistant-chat-confirmed` | `answered` (owner, assistant-chat) |
| `answered`, assistant, `assistant-chat` (`project_request_answer`) | `answered` (assistant, assistant-chat) |
| session settled first (Desktop card, session topic, Hub, cancel); its `dropped` close of the row wins | whatever the session recorded; a crossing press then finds the row closed |
| row `dropped` by the daemon (deadline, undelivered, orphaned) | none: the session falls back to its other legs and the record stays open |

Wired: `brokerAnswerActor` (`assistant-leg.ts`) maps the resolution; `askViaAssistant` returns its `reason` as `via`
only for a linked row (flag off: the result is byte-identical); the server's `registryLink` gives the leg the record id
and hears the actor, and `registrySettledAs` / `askClientOnce`'s close use it instead of the old (assistant, assistant).

**Deadlines are `expired` (decision, closes the slice-1 "Timeout state" question).** The projected decision's deadline
(`raceProjectedApproval` `kind:"expired"`, the vetted question's 5 min) and the waits of a turn nobody watches (the
permission and question waits) are recorded `expired` (keryx, where `deadline`), so Desktop, the chat and Telegram all
say the same word. `withdrawn` is left for closes with no deadline (cancel, decline, a child stopped).

**The Telegram card from the record.** `registry-closure.ts` reads the linked record from the journal (read-only; the
daemon never writes it) and gives the card's words: "Answered in Telegram / Keryx Desktop / the assistant chat / the
Hub", "Closed without an answer", "Expired". Today's detail line is kept where it names the same place ("allowed by you
in Keryx Desktop"). The assistant chat's own question answered on its Desktop card reads "Answered in the assistant
chat", as before. Used by the sweep's close of a row its session closed, by `closeExpired`, and by a press. A row whose
record still reads `open` just after the row closed is retried for `REGISTRY_SETTLE_GRACE_MS` (10 s): the session writes
the row's close and the record's transition one after the other. An unlinked row (flag off) keeps today's text.

**A late press (AV-2.4).** A press or an Other reply on a row whose linked record is settled is refused before anything
is written: "Already answered in Keryx Desktop (10:01 UTC). Your answer was not delivered." This covers the window
where the session settled the record and has not yet closed the row; nothing is written, and the session's own close
follows.

**The vetted question race (fixed; the path was removed later: every question of a shared session now goes to its topic through `askInTopic`, which records the answer the same way).** `askVettedQuestion` now records after the claim: a Desktop answer the projected
decision could not use (settled elsewhere, past its deadline, turn gone) is `withdrawn` (keryx, session, "the Desktop
answer came after the question was settled; it was not used"), via `settleFromOutcome(..., unused)`; the tool's decline
and the record agree.

### Slice 5: Desktop catch-up and the decision on the card

**Where a card can outlive its record.** Desktop's project view drops every card when its connection goes
(`dialogs.dropAll`, and keryx stops with it), and the registry sends ACP's `$/cancel_request` with every close, which
the assistant chat's host (`assistant_chat.rs`) also uses to forget a pending request. What is left is the hand-over of
the assistant chat between views: the host snapshots its pending requests at `start`, the new view replays them after
`initialize` and `session/load`, and a request settled in between (a Telegram press, a deadline) has its
`_keryx/request` update and its cancel delivered before the card exists. The view then raises a card for a closed
request. A view that reloads a session it holds cards for is the same case.

**Wire (decision): the client asks; keryx does not replay.** keryx serves `_keryx/requests` (any profile, registry on):

```json
→ { "method": "_keryx/requests", "params": { "sessionId": "chat-1", "requestIds": ["acp-agent-7", "acp-agent-9"] } }
← { "requests": [ { "requestId": "acp-agent-7",
                    "request": { "id": "…", "kind": "permission", "state": "answered",
                                 "settled": { "to": "answered", "by": "owner", "where": "telegram", "at": "…", "decision": "allow" } } },
                  { "requestId": "acp-agent-9", "request": { "id": "…", "kind": "question", "state": "open" } } ] }
```

Each entry has the `_keryx/request` update's shape, so Desktop reads it with the same `settledRegistryRequest` and drops
the card with the same `dropRequest` as on a live update. The assistant chat asks right after it replays the start
answer's pending requests (and after a deferred reload); a project view asks after each successful `session/load`. A
view with no card sends nothing. Rejected: keryx replaying the settled records' updates on `session/load`. keryx does
not know which cards the view holds (it would replay every settled request of the session), and the chat replays its
pending requests *after* the load, so a replay would arrive before the card it should close: the same race again.

Only records this process opened answer (`owner` is the registry's own): a client request id (`acp-agent-7`) is per
process, so the same id in an earlier process's record is another request. Unknown ids are left out, and an open record
is answered as `open`, so the view can tell the two apart. The ids are capped at 200 per call. With the registry off (until
slice 7 removed the switch) the method was not served (-32601), and the view keeps its cards and goes by live updates, as before; it is not advertised in
`initialize._meta.keryx.extensions` because it depends on the switch, and Desktop treats -32601 as "no catch-up".

**The decision on the record (decision).** An `answered` permission's history entry carries `decision: "allow" | "deny"`,
from the kind of the option picked (`allow_*` / `reject_*`): the bridge keeps each open permission's options in memory
(`openedPermission(..., options)`), Desktop's answer names its option, and a remote win (Telegram, the Hub, the assistant)
hands `cancelDesktop` the option it claimed. The Telegram card says it: "Allowed in Keryx Desktop", "Denied in Telegram",
and a late press "Already denied in Keryx Desktop (10:01 UTC)". A question never takes a decision word; a record from
before slice 5 (no decision) keeps the slice-3 words. The row's own detail ("allowed by you in Keryx Desktop") stands
only where it agrees with the record's decision.

**A press that wins the row after the session settled the record (fixed).** The press reads the record (open), wins the
broker's O_EXCL, and the session, which heard a Desktop deny first, never uses it. The daemon now judges the press
against the linked record right after its win and on every sweep until the record settles or the row's deadline (plus
the 10 s grace) passes: a record settled some other way (another place, another decision, withdrawn, expired) puts its
own words on the card ("Denied in Keryx Desktop") and the press is told the late-answer notice. The watch list is in
memory: a daemon restarted in that window leaves the card as the press wrote it.

**`raceProjectedApproval` records after the claim (fixed).** The race now reports the Desktop outcome through
`desktopSettled(outcome, used)` after its claim, and the server records it there: a Desktop answer the decision could not
use (the turn ended between the answer and the claim) is `withdrawn` (keryx, session, "the Desktop answer came after the
decision was settled; it was not used"), as `askVettedQuestion` does since slice 3.

### Slice 6: one journal, followed by every process

**Events across processes (decision): the journal is the bus.** Every process that keeps a registry (each Desktop
`shell` connection, the assistant chat, the daemon, the P3 service) already appends to the same `requests.jsonl`, so the
journal carries the events too; no second channel can disagree with it. `RequestRegistry.follow()` tails it: the store's
`watch` (an `fs.watch` on the journal folder, plus a size check every `FOLLOW_CHECK_MS` = 1 s for file systems that drop
events) calls `refresh()`, which reads the whole lines appended since the last read (`readSince`, byte cursor, a line
still being written is left for the next read, a shorter file is read again from the top) and applies them. A record it
did not hold is announced `opened`, an open one another process settled is announced `settled`: the same events a
process's own writes give, so a subscriber cannot tell where the transition happened except from the record. A process
reading its own lines back changes nothing (memory is updated before the write). Rejected: the agent bus. It is not
running in every process that holds a record (the daemon, a headless chat), and a second channel next to the journal
would need its own rule for which one is right after a restart.

**A settle reads the journal first (decision).** `settle` calls `refresh()` before it looks at the record, so a copy
that went stale in memory (a process that loaded the journal while the record was open and has not followed since)
refuses a transition another process already wrote, with that record's state and place (AV-2.4), and writes nothing.
The read is incremental (only the bytes after the cursor), so it costs one `fstat` and a short read per press. Two
processes expiring the same dead owner's records at start (`expireOrphans`) now record one `expired`, not two.

**Two processes settling at once: the first line wins (decision, review r1).** A read and an append are not one step, so
two processes can both read a record open and both append a settle. A settle line carries a nonce (`n`); after its
append the writer reads the journal again, and the transition is its own only when the first settle line for the record
carries its nonce. Otherwise it returns the winner's refusal (`not-open`, with the winner's state and place) and
announces nothing of its own; every reader replays the same first line, so all processes agree. Rejected: a lock file,
which needs stale-lock recovery across a crashed owner for no gain over the journal's own order. The ACP bridge returns
the settle result: `settleFromOutcome` turns a refused allow into a `closed` outcome, so a permission another process
denied is denied here too, and the refusal reaches the surface that answered.

**A raced ask records an answer before it uses it (decision, review r2).** Where a Desktop card races the Hub,
Telegram or the assistant leg (`raceProjectedApproval`, the vetted question), the decision's claim first asks the
record (`ProjectedDecision`'s `admit`, the bridge's `answer`): only an answer the record took settles the decision. A
remote answer withdraws the Desktop request first, as its close did; an answer the record refuses (another process
settled it first, the journal could not be read) is rejected where it was given and told to the session, and the call
is denied. Rejected: recording after the claim, as slice 5 did, which let a refused allow run the tool. The plain
(unraced) ask and a question answered through the assistant leg go through the same `answer` (review r3): a refused
answer is declined, and a record the journal could not take is withdrawn here, so no view keeps its card.

**Settling with a journal that cannot be read (review r2).** Only `answered` is refused (code `unreadable`, naming the
journal file, since every answer is refused until it is fixed); `withdrawn` and `expired` grant nothing, so they are
written and applied here anyway and a timeout still closes its card. If the journal cannot be read back after the settle
line was written, an `answered` is refused too (another process's deny may be first); the line stays in the journal, so
a later reader may see it answered, but nothing ran on it. A settle line that ran into a crashed writer's unfinished last
line is written once more on a line of its own.

**A journal that cannot be read does not grant (decision, review r1).** A settle that cannot read the journal (any
failure but "no file yet": `EACCES`, `EMFILE`) refuses with code `unreadable` and writes nothing, instead of deciding
from memory. A load that fails keeps cursor 0, so `refresh()` reads the journal once it can be read, without a restart.
The cursor counts bytes of the file, not of decoded text, so a byte that is not UTF-8 cannot shift it. `follow()` never
throws: a journal folder that cannot be created or watched is reported (`onJournalError`) and the 1 s check follows
alone, so `keryx acp` starts on a read-only data folder.

Wired:

| Process | What follows the journal | What an event from another process does |
|---|---|---|
| ACP (`startClientRequestBridge`, every profile) | the bridge's registry, stopped on connection end | a record of this process settled elsewhere withdraws the client request it raised (`$/cancel_request`, a crossing answer refused with the record's words) and sends its `_keryx/request` update |
| Daemon (`runAssistant`) | one read-only registry | a `settled` event ends the pause between polls (`createWakeableSleep`), so the sweep closes the card at once instead of on the next poll; `linkedRecord` reads from this registry after a `refresh()` instead of loading the whole journal on each press and closing pass |

The grace (`REGISTRY_SETTLE_GRACE_MS`) and the press watch stay: they now end on the wake that follows the settle line,
not on the next poll, and still bound the case where the record never settles.

### Slice 7: the v1 close paths removed (AV-2.6)

The registry shipped on by default in 0.6.10 and has stayed on through 0.7.0, so the way back is removed with the paths
it led to:

- **No switch.** `KERYX_REQUEST_REGISTRY` and `requestRegistryEnabled` are gone; every ACP connection starts the bridge.
  The variable is ignored if set, and `keryx assistant autostart on` no longer copies it into the service file.
- **One close in the server.** `closeClientRequest` and its v1 branch (`clientRequests.withdraw` plus
  `_keryx/telegram/decision {phase:"closed"}`) are replaced by `closeRequest(requestId, reason, settled)`, which only
  calls `ClientRequestBridge.close`: the client request is withdrawn (ACP's `$/cancel_request`, the late-answer listener
  armed) and the record takes its one transition, whose `_keryx/request` update is the one word to the client. The five
  close sites (the vetted question settled elsewhere, the question wait, the assistant-leg answer, the projected
  decision, the permission wait) and the two closes of a turn or a child (`cancelTurn`, `withdrawChildPermission`) all
  go through it. `_keryx/requests` is always served.
- **One close in Desktop.** The project view (`useAcpSession.ts`) and the assistant chat (`useAssistantChat.ts`) no
  longer read `_keryx/telegram/decision`; both call `dropSettledCard` (`apps/desktop/src/acp/requestRegistry.ts`) for
  every session update. ACP's `$/cancel_request` still drops the dialog a withdrawn request raised; that covers the
  agent → client requests that are not records (the send to the project, the model switch).
- **Protocol.** The `_keryx/telegram/decision` variant is removed from `AcpSessionUpdate`; keryx no longer sends it.

Compatibility: a Desktop from this release with a keryx older than 0.6.10 (or one run with `KERYX_REQUEST_REGISTRY=0`)
no longer drops a card on the v1 update; ACP's `$/cancel_request`, which that keryx sends with every close, still drops
it. Desktop ships its own keryx, but two cases still pair it with another one: a custom keryx path, and a remote
session (`useAcpSession` with `sshHost`), which runs whatever keryx the SSH host has installed. Both keep working on
`$/cancel_request`; neither gets the `_keryx/request` catch-up (-32601, read as "no catch-up").

Tests that pinned v1 are gone (the flag-off suites, the `desktop-answer` and `question-timeout` scenarios, which
`request-registry` covers with the registry); tests that asserted the v1 update now assert the `_keryx/request` one.

### The done card: a record the daemon opens (P5 slice A, AV-5.2)

The card a driven session's end posts (`src/assistant/done-card.ts`) is a `telegram-escalation` record, the first one
the daemon opens. Whether a process that did not open a record may settle it was the open point: it may. `settle` has
never looked at `owner`, and since slice 6 every process follows the journal and the first settle line wins, so Desktop's
answer (settled in the chat's process) and a Telegram press (settled in the daemon) are arbitrated like any other two.
No change to the registry was needed. What the record needs elsewhere:

- **Rendering.** The ACP bridge shows only its own records. `src/acp/assistant-done-cards.ts` shows this kind: it hears
  `opened` from the journal and asks the client `_keryx/ask_user` with `_meta.keryx.standing: true`. No turn waits on the
  question, so Desktop keeps it when a turn ends and puts it after the questions a turn does wait on. An older Desktop
  drops it with the next turn's end; the card then lives in Telegram, and loading the chat shows it again.
- **Desktop's decline** still cannot be told from a dropped view, so here it settles nothing (open question 1).
- **Restart.** `expireOrphans` names the in-process kinds only, so the record outlives the daemon that opened it. The
  daemon expires it after a day.
- **Words.** The record's `reason` is `continued` or `dismissed`, and `registry-closure.ts` closes the card with it:
  "Continued in Telegram". No field was added.
- **Only the winner acts.** Continue queues its chat message after its own settle returned `ok`. A crash between the two
  loses the Continue; the reverse order could send it twice.
- **Only the card's session is continued.** The settle comes before the send, so the send can still be refused: the
  project may show another session by then. The turn a Continue starts is held to the card's session
  (`continueTargetOf`), Desktop refuses the text when it shows another one (`assistantSendTargetSession`), and the chat's
  process leaves the correction beside the card, which the daemon keeps for an hour after a Continue. The record stays
  `continued`: it says what the owner chose, the card says what became of it.
- **A restart of the chat's process keeps the card of a turn still running** (changed 2026-12-23; it was a documented
  limit). Desktop drops the replies meant for a keryx process that was replaced, so the wait is kept on disk and the next
  process reads the reply from the project session's own files (ADR-0002, decision 19).

### Next slices

1. ~~Project-session `ask_user` and `session/request_permission`~~ (slice 2).
2. ~~Broker adapter and the Telegram card from the record~~ (slice 3).
3. Desktop card queue (`dialogQueue.ts`) renders from `_keryx/request`. ~~Reconnect catch-up~~ (slice 5, by query; a
   cross-process catch-up from the journal waits for P3).
4. ~~Cross-process events (daemon ↔ ACP ↔ Desktop)~~ (slice 6, by following the journal).
5. ~~Remove the v1 paths (AV-2.6)~~ (slice 7): `_keryx/telegram/decision {closed}`, per-surface close handling and the
   five close sites. Still open: the row-only closing words in `escalation.ts` (a row with no linked record, raised by a
   keryx older than 0.6.10, still closes in them).

## Open questions (conservative choice taken)

- **Desktop decline.** Desktop answers a declined card and a card dropped by its own teardown with the same
  `{outcome:"cancelled"}`; the slice records both as `withdrawn` (by `owner`, where `desktop`), not as an answer.
  Should an explicit decline be `answered` with a declined value? Needs a distinct Desktop reply.
- **Timeout state (settled in slice 3).** Every wait that runs out is `expired` at `deadline`; `expired` at `restart`
  stays for records whose source is gone.
- **Journal growth.** No compaction yet; past the 64 MiB read bound a reload starts empty and reports it. Rotation
  with open records carried forward is a follow-up.
- **Journal failure policy.** A failed append keeps the in-memory transition (see above). The opposite policy
  (fail the transition) is safer for audit and worse for the owner.
- **Turn cancel withdraws (slice 2).** With the flag on, `cancelTurn` *withdraws* a tracked request (ACP's
  `$/cancel_request` goes out, a crossing answer is refused and reported) where v1 only settles it locally. Desktop
  already drops the turn's cards on the cancel; the extra notice closes a card the view still holds. Untracked requests
  keep the v1 local settle.
- **Agent → client requests that are not owner questions (slice 2).** `_keryx/assistant/send_to_project` (its
  withdrawal "the send to the project was withdrawn"), the model switch ("the model switch was withdrawn"), the
  incoming hand-off and `prepare_review` are not registry records: the record kinds are `question | permission` and
  these carry no decision of the owner. They keep their own late-answer listeners. Should they become a third kind?
- **Who opened a project request.** A project-session record is opened `by: keryx, where: project-session`; the
  session's own model raised it. A finer `by` (the model, a child, a hook) needs the caller to say so.
- **A Desktop answer the race could not use.** Fixed for `askVettedQuestion` (slice 3) and `raceProjectedApproval`
  (slice 5).
- **A press that wins the broker after the session settled (slice 3).** The card is corrected to the record's words
  (slice 5), but for a moment it reads "Allowed", the decision journal still holds the operator's press, and a daemon
  restart in that window leaves it uncorrected. Settling the record and the row together (P3, one service) removes it.
- **Catch-up scope (slice 5, provisional).** The query answers only this process's records, from memory. A view that
  holds a card across a keryx restart cannot happen today (the card goes with the connection); when P3 makes the
  assistant a service that outlives a view's process, the query should read the journal (or the service) instead.
- **Telegram's decision detail for questions.** An answered question records no `decision`; the card says "Answered in
  …" as before. Naming the option picked on the card would need the record to keep the answer text, which the journal
  deliberately does not (it keeps the question only, redacted).
- **The daemon reads the journal per press and per closed row.** Since slice 6 it reads only the lines appended since
  its last read (its registry follows the journal); the whole journal is loaded once, at start.
- **Daemon-side flag.** The daemon follows the row: a row carries `registryId` only when its session ran with the flag,
  so the daemon needs no flag of its own. Should a daemon with the flag off ignore links? Kept simple: no.
- **Many processes, one journal.** Desktop runs several `shell` connections and one assistant connection, all
  appending to the same journal. Since slice 6 each follows it and holds every process's records. The catch-up query
  still answers only this process's records: a client request id is per process. Two processes settling the same
  record at the same instant both append; the first line wins on every other reader and on reload, while the second
  process keeps its own transition in memory until it restarts (it announced a transition the journal does not keep). Only the owning process settles a
  record today, so this needs a second writer (P3) to happen.
