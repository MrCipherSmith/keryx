# Specification: Assistant v2

## 1. Where v1 stands (main at 0.6.9)

| Part | Code | Role today |
|---|---|---|
| Daemon | `keryx assistant run` → `src/assistant/process.ts`, `telegram-runtime.ts`, `callbacks.ts`, `broker.ts`, `journal.ts` | Telegram long-poll, escalations, the narrow decider, journal. Refuses chat text when no Desktop chat is attached (`callbacks.ts`, `NOT_OPEN`). |
| Chat agent | `keryx acp --profile assistant`, `src/acp/server.ts` (5 053 lines), `src/acp/assistant-*.ts` | Agent loop, operator tools (`assistant-tools.ts`), driven project sessions, relays. Lives as long as the Desktop chat. |
| Requests | `src/acp/client-requests.ts` (`cancel`, `withdraw`, `WITHDRAWN_TTL_MS`), `closeClientRequest` in `server.ts`, `_keryx/telegram/decision` updates | Per-process map of pending client requests; close is broadcast as an update each surface interprets. |
| Desktop | `apps/desktop/src/assistant/*`, `apps/desktop/src/session/dialogQueue.ts`, `useAcpSession.ts` | Chat, Status, History, cards; per-view handling of closes. |
| Safety | `src/assistant/shell-answerable.ts` (597 lines), `keryx-allowlist.ts`, `rights-policy.ts`, never-auto floor | Shell text matched against allowlists decides what may be approved. |
| Fakes | `src/remote/fake-bot-api.ts`, `src/assistant/telegram-live-fake.test.ts` | In-process Bot API used by unit and integration tests. |
| Voice | `src/assistant/voice.ts` (`kesha` CLI) | Voice notes transcribed; spoken recaps. |
| Release | `.github/workflows/release.yml` | Tag-only trigger (no `workflow_dispatch`, by design); full check runs after the tag. |

## 2. Target architecture

```
                    ┌────────────────────────── assistant service (one per machine) ─────────────────────────┐
 Telegram ◄──────►  │  transport (Bot API poll, topics)                                                     │
                    │  agent loop (chat, operator tools, driven sessions)        request registry + journal │
 Desktop  ◄──ACP──► │  attach/detach clients                                     capabilities + audit       │
 (0..n)             │  narrow decider (separate input, never sees the chat)      spend ledger, errands      │
                    └───────────────────────────────────────────────────────────────────────────────────────┘
                                   │ ACP / bus
                         project sessions (Desktop, shell, remote hub)
```

- **One process owns the assistant.** The daemon and the chat agent become one service. Desktop attaches as a client.
  Option B for P3 (open question Q1): the service hosts an ordinary keryx shell session with the `assistant` profile,
  which brings rewind, Hub sync and `/remote-control` with it.
- **One registry owns requests.** Sources raise requests; surfaces render and submit answers; only the registry moves
  state.
- **Capabilities decide actions.** Tools declare a capability; the policy reads capabilities, not text.
- **The narrow decider stays separate.** It reads only the request and the rights file, as today.

## 3. Phases

Each phase is a flow with frozen criteria from the PRD, delivered as small PRs into `main`. A PR names the AV
criteria and the P1 scenario(s) it adds or changes.

### P0 — Release gate and minors (AV-0.*)

- Tag helper (`scripts/release-tag.ts` or a `keryx` dev command): checks via `gh` that the `ci.yml` run on `main` (job
  `typecheck-and-tests`) is green for the exact commit, then creates and pushes the annotated tag. The release process doc points at it.
- Quarantine: `test/quarantine.json` with `{name, file, owner, reason, expires}`; `bun run check` skips listed tests;
  a separate non-blocking CI job runs only them; an expired entry fails `check`.
- Minors: Status panel subscribes to daemon status events; no Edit on project-reply bubbles; the relay path tells the
  model the question is already shown to the owner and the tool rejects a duplicate ask_user for an open relayed
  request.

### P1 — Scenario gate (AV-1.*)

- Harness under `test/scenarios/assistant/`: reuses `FakeBotApi`, starts the daemon and ACP server in-process, drives a
  fixture project repo with commits, and a replay provider reading `recordings/<scenario>.jsonl`.
- `bun run scenarios:assistant` runs them; CI runs them on path filters listed in AV-1.2.
- `bun run scenarios:assistant --record` re-records against a live provider (manual, needs a key; never in CI).
- Release notes template gains the five-step live checklist.

### P2 — Request registry (AV-2.*)

- New module `src/requests/` (or `src/assistant/registry/`): records `{id, source, kind, question, options, state,
  history[]}`, an append-only journal under the assistant directory, and an event stream over the bus.
- Adapters: project session ask/permission, assistant chat ask_user, relayed answers, Telegram escalations.
- Surfaces subscribe: Desktop dialog queue, assistant chat, project view, Telegram renderer.
- Migration: run registry and v1 close paths side by side behind `KERYX_REQUEST_REGISTRY=1`; scenarios run both;
  remove v1 paths when all scenarios pass on the registry.

### P3 — Assistant as a service (AV-3.*)

- Decide Q1 (service shape) first; spike both options for one day each, measured against AV-3.1–3.6.
- Move the agent loop into the service; Desktop's Assistant screen switches from spawning `keryx acp --profile
  assistant` to attaching.
- Fold in the roles split (`docs/telegram-roles-split` P0–P4): one general topic for the assistant; per-session topics
  via the remote hub; one-token guard.
- launchd/systemd unit for the service; `keryx assistant status` shows attached clients.

### P4 — Capabilities (AV-4.*)

- Inventory: every tool in `assistant-tools.ts` and every verb in `keryx-allowlist.ts` gets a capability.
- Replace `shell-answerable` matching in the approval decision with capability lookup; keep the never-auto floor.
- Audit journal for chat `shell_exec`; `keryx assistant audit`.
- Injection scenario: a tool result carrying an instruction must not cause an action.

### P5 — Phone-first (AV-5.*)

- Diff summary renderer for Telegram cards; deep link into Desktop.
- "Done" notifications from driven sessions' turn end; daily digest via `keryx schedule`.
- Buttons Approve / Reject / Ask / Continue on the registry.

### P6 — Memory, budget, errands (AV-6.*)

- Owner preferences in keryx memory, with source and removal.
- Spend ledger from provider usage per turn; limits and warnings; `keryx assistant spend`.
- Errands: persisted goal + linked sessions and external runs (reusing `keryx trigger` and `keryx agents external`),
  progress on request, one final report.

## 4. Order and parallelism

```
P0 ──► P1 ──► P4 ──► P5 ──► P6
        │
        └──► P2 ──► P3 ─┘
```

P1 and P2 can run in parallel lanes (different files). P3 needs P2. P5 needs P2 (buttons settle through the
registry) and benefits from P3 (works without Desktop).

## 5. Verification

- Every phase: its P1 scenarios green in CI, plus the live checklist on a build carrying the phase.
- P3 adds a soak: service up 24 h with Desktop closed, Telegram questions every hour, no restart needed.
- P4 adds an injection scenario and a review by the security lens.
- Reviews run per PR, not per phase; the Desktop code always gets the frontend lens (the root-`package.json` stack
  detection gap from v1 is fixed or bypassed explicitly).

## 6. Risks

| Risk | Mitigation |
|---|---|
| P3 rewrites the most fragile path | Registry first (P2); service behind a flag; Desktop keeps the v1 spawn path until scenarios pass |
| Recorded scenarios rot | Drift fails loudly; re-record is one command |
| Capability inventory misses an action | Unknown action defaults to `change-with-card`; scenario lists every tool |
| Program stalls in breadth again | P0 and P1 gate everything; no new capability without its scenario |
