# ADR-0001: One request registry for owner-facing questions and approvals

- **Status:** Accepted for slices 1 (2026-12-19) and 2 (2026-12-20); behind `KERYX_REQUEST_REGISTRY=1`
- **Scope:** `src/assistant/request-registry.ts`, `src/acp/request-registry.ts`, `src/acp/server.ts` (`askClientOnce`,
  `askVettedQuestion`, `askPermissionFor`, `cancelTurn`, `closeClientRequest`), `src/acp/telegram-approval.ts`,
  `apps/desktop/src/assistant/useAssistantChat.ts`, `apps/desktop/src/session/useAcpSession.ts`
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
  history: { to: RequestState; by: string; where: string; at: string; reason?: string }[];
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

So the broker adapter (a later slice) will **mirror**: the session that `submitRequest`s also `open`s a registry
record with `source.kind:"project-session"` and the broker id as a reference; whoever wins `resolveRequest`'s O_EXCL
writes the `answered` transition; a lost race gets the registry's refusal text. The decision journal
(`decisions.jsonl`) stays as the audit of the decider and is not replaced.

### Restart

`AcpClientRequests` is per process: an `ask_user` whose process ended cannot be answered by anyone. At start the
adapter therefore expires open `assistant-chat` and `project-session` records whose owner pid is no longer alive (`expired`, by `keryx`,
where `restart`). Requests whose source survives (broker rows, a service-hosted chat in P3) stay open across a
restart and remain answerable.

## Migration

`KERYX_REQUEST_REGISTRY=1` (read from the assistant options' env, else `process.env`) turns the registry on for the
`assistant` profile (slice 1) and every other profile (slice 2). With it off nothing is constructed and every existing path is byte-identical. Both paths live
side by side until all P1 scenarios pass with the flag on; AV-2.6 then removes the v1 close paths.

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

### Next slices

1. ~~Project-session `ask_user` and `session/request_permission`~~ (slice 2, above).
2. Broker adapter: `submitRequest` / `resolveRequest` mirrored as above; Telegram escalations and relayed answers
   (`project_request_answer`) as `relay` records.
3. Telegram renderer: a card edits itself from `settled` events ("answered in Desktop at …").
4. Desktop project view (`useAcpSession.ts`) and card queue render from `_keryx/request`; reconnect catch-up from
   the journal (AV-2.3: `list({state:"open"})` plus events since the last seen line).
5. Cross-process event delivery (daemon ↔ ACP) when P3 makes the assistant one service.
6. Remove `_keryx/telegram/decision {closed}`, per-surface close handling and the five close sites (AV-2.6).

## Open questions (conservative choice taken)

- **Desktop decline.** Desktop answers a declined card and a card dropped by its own teardown with the same
  `{outcome:"cancelled"}`; the slice records both as `withdrawn` (by `owner`, where `desktop`), not as an answer.
  Should an explicit decline be `answered` with a declined value? Needs a distinct Desktop reply.
- **Timeout state.** The permission wait running out is recorded as `withdrawn` (keryx withdrew the card), keeping
  `expired` for records whose source is gone (restart). The PRD allows either reading.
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
- **A Desktop answer the race could not use.** In `askVettedQuestion` a Desktop answer is recorded `answered` before the
  projected decision claims it; if the decision is no longer current (turn gone), the tool gets a decline while the
  record says answered. Rare; recording after the claim would need the race to report back.
- **Many processes, one journal.** Desktop runs several `shell` connections and one assistant connection, all
  appending to the same journal; each process holds only the records it loaded at start plus its own. That is enough
  for exactly-once per request (only the owning process settles it), not for AV-2.3's cross-process catch-up (next
  slice 4/5).
