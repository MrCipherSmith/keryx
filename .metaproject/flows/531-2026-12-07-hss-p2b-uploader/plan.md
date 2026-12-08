# Implementation Plan

Status: ready for freeze

Sources of truth: `docs/requirements/hub-session-sync/specification.md` (sections 3.2, 4, 5.1–5.3, 6, 7, 10, 11),
`protocol.md` (0.3.1), `src/hub/session-sync/contract.ts`. Where this plan and those differ, they win.

## Approach

One client, three layers, all under `src/session/sync/` (zone `session`), plus a thin command and a Hub-side setting.

1. **Digest alignment (defect found while planning).** `canonical.ts` seeds the prefix digest with `sha256("")` and uses the
   same seed for the context; the Hub seeds the archive with `sha256("keryx-synced-session-archive-v1")` and the context with
   `sha256("keryx-synced-session-context-v1")`, leaves out `undefined` properties and keeps an own `__proto__` key. The client
   is changed to the Hub's definition (protocol.md "Digests" is normative). Both implementations stay separate and are proven
   equal by one fixture file read by a test on each side.
2. **Sync mode on the binding.** `HubBinding.sessionSync?: "off" | "manual" | "auto"`; anything else reads as `off`
   (fail closed). `HubConnector.connect` keeps the stored value on re-connect. `keryx hub session-sync [off|manual|auto]`
   prints or sets it. The value is read from the trusted binding copy only.
3. **Personal token.** Read at send time from the environment variable the binding names (`tokenEnv`). Never written to the
   outbox, the state file, a log or command output. Absent, rejected (401), shared (`personal-identity-required`) and
   under-scoped (`project-scope-denied`, `access-denied`) each map to a visible reason; the outbox entry stays.
4. **Outbox.** One small owner-only JSON file per session under `<dataDir>/sync/outbox/`, written atomically through
   `lib/config-dir.ts` helpers. It holds identifiers, counters, attempt bookkeeping and the last error — never a line body.
   One file per session, so concurrent shells never rewrite each other's entries.
5. **Uploader (one session).** Reads project settings (enabled, limits, `canOwn`) → creates or re-finds the Hub session
   (upsert) when there is no local state → serializes with the P2a serializer → `decideArchiveUpload` → append or replace in
   chunks bounded by the Hub's request limit (`more: true` on all but the last) → context when its digest changed → writes
   the sync state after every receipt. `stale-expectation` adopts `error.current`: append the suffix when the Hub holds a
   prefix of the local archive, replace otherwise. The same request object is resent on a transport failure, so a repeated
   request returns the original receipt.
6. **Sender (process).** `subscribeSessionSync` listener: for an `interactive` signal in a checkout whose mode is `auto` or
   `manual` it writes the outbox entry and returns; in `auto` it also schedules a background drain. Backoff with a cap;
   after a bounded number of attempts the entry is marked `failing` with the last error and stays. At start the sender
   drains entries left by an earlier process. A bounded best-effort flush runs when the shell or the agent server exits.
7. **Surface.** `keryx sessions sync [<id>]`; a `SYNC` column and a `sync` JSON field in `keryx sessions list`; a one-line
   notice in the shells when a session's sync state changes to a state the person must know about; a
   `_keryx/session_sync` session update from the shell-profile agent server and a status label in the desktop app.

### Alternatives not taken

- Importing the Hub contract's digest functions into the client instead of aligning `canonical.ts`: one implementation
  could not disagree with itself, so the required cross-check would prove nothing; the client also keeps a string-based API
  (`canonical` texts) the serializer already produces.
- One shared `outbox.json`: needs a cross-process lock for every turn of every shell.
- Persisting the operation id of an in-flight request across restarts: a retry after a restart can carry newer metadata and
  would be answered `idempotency-conflict`; convergence through `stale-expectation` needs no extra state and is the path
  the protocol documents.
- A slash command in the shells for sync: section 7 lists CLI commands only; the picker and in-shell commands are P3.

## Design decisions made here (not owner decisions; reported in the PR)

- D-a: `manual` mode still records turns in the outbox (identifiers only) and sends nothing; `keryx sessions sync` sends
  what is recorded for the current project. `off` records nothing.
- D-b: a limit stop and a deletion stop are recorded in `sync-state.json` (`stopped`). A deletion stop is permanent. A limit
  stop is retried only by an explicit `keryx sessions sync <id>`.
- D-c: administrator-disabled sync and token problems are `blocked`: the entry stays and is retried on the capped backoff
  and by the command; they are not permanent stops.
- D-d: the machine label sent to the Hub is the host name.
- D-e: metadata strings are clipped to the protocol's bounds (title 2000 and so on); history lines never are.
- D-f: the mode is set with `keryx hub session-sync`, next to `keryx hub connect`, because the binding is Hub-owned code.

## Per-session state × event matrix

States as shown in `sessions list` / notices. "entry" = outbox file.

| state \ event | turn completed (auto) | turn completed (manual) | `sessions sync` | Hub unreachable / 5xx | `stale-expectation` | limit exceeded | `session-deleted` | sync disabled / token problem | process restart |
|---|---|---|---|---|---|---|---|---|---|
| none (never synced) | entry written, drain scheduled → `pending` | entry written → `pending`, nothing sent | bare: nothing pending; with id: uploads → `synced` | — | — | — | — | — | — |
| `pending` | entry refreshed | entry refreshed | uploads → `synced` | attempt counted, backoff → `retrying` | adopt Hub counters, recompute, continue | → `stopped: limit`, entry removed, reason shown | → `stopped: deleted`, entry removed | → `blocked: <reason>`, entry stays | entry found, drain resumes from acknowledged seq |
| `retrying` | entry refreshed, next attempt not brought forward past the backoff | entry refreshed | attempts now, ignoring backoff | after N attempts → `failing` with last error, entry stays | as above | as above | as above | as above | as above |
| `failing` | entry refreshed; still retried at the capped interval | entry refreshed | attempts now | stays `failing`, last error updated | as above | as above | as above | as above | as above |
| `blocked` | entry refreshed | entry refreshed | attempts now; reason printed if it still holds | stays, reason kept | — | — | — | stays | as above |
| `synced` | entry written → `pending` | entry written → `pending` | "up to date" | — | — | — | — | — | no entry, nothing to do |
| `stopped: limit` | no entry written, nothing sent | same | bare: not listed (a stopped session has no entry); with id: one retry | — | — | stays | → `stopped: deleted` | — | stays |
| `stopped: deleted` | no entry written, nothing sent, never recreated | same | reports the deletion, sends nothing | — | — | — | stays | — | stays |

Mode `off`, an unbound checkout and a non-interactive run kind: no entry, no request, in every state.

## Steps (tasks)

1. T5 digest alignment and shared vectors.
2. T6 binding sync mode and `keryx hub session-sync`.
3. T7 outbox and stop marker in the sync state.
4. T8 Hub client and single-session uploader, tested against a real in-process Hub.
5. T9 sender runtime, install points, `keryx sessions sync`, `sessions list` column, CLI reference.
6. T10 status indicator in the shells, the agent server and the desktop app.
7. T11 two-installation integration test and the acceptance-criterion matrix.
8. T12 verification: typecheck, targeted tests, import policy, config-dir guards, CLI reference coverage, Team Hub
   packaging, native coverage inventory.
9. T13 documentation: requirements package state, user-facing page.
10. T4 review rounds and pull request against `docs/hub-session-sync`.

T5, T6 and T7 touch disjoint files and run in parallel; the rest are sequential.

## Risks

- `src/hub` may not import `src/session` (import policy rule 1, and the Team Hub archive closure test): everything the
  client needs from the Hub side is in `contract.ts` and `connector.ts`; the dependency goes session → hub only.
- Config-dir source guards: outbox and state code use the sanctioned helpers only.
- Editing `src/tui/tui-shell.ts` makes the native coverage inventory stale; it is regenerated in T12.
- A flush at exit must be bounded and must never keep the process alive: timers are unreferenced and the flush has a deadline.
- The exit flush and the background sender race with a second process draining the same session: uploads of one session
  are serialized with a lock file, and the protocol's expectations make a lost race converge instead of duplicating.
