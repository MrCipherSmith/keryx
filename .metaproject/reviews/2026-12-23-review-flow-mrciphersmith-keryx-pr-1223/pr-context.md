# Pull request context: MrCipherSmith/keryx#1223

Head 023b59009b1a70abf8a03848355cd87f4487bd40, collection round 1, collected 2026-12-23T08:16:49.281Z.

## Intent (round 1)

**fix(diagnostics): journal the agent turn path and make lost saves visible**

## What & Why

Incident: a parent turn ran five concurrent `spawn_subagent` calls. All five ended with `call.end outcome=ok`, yet no tool answer reached history or `archive.jsonl`, no `tool-output/` file was written, and operator input typed afterwards was not kept. The continuous journal looked healthy (`calls=[]`, started == settled, no loop lag), because:

- the stall watcher judged only calls in flight, so a turn parked *between* calls was invisible;
- the steps between "tool returned" and the next model request lived only in the in-memory ring, which the journal excludes;
- lease loss, refused saves and spill/Trail writes skipped for a detached slate ref were all silent.

A source read rules out `executeWaves`, `runWithCallWatchdog` and `withFileLock` as an unbounded wait. The leading hypothesis is that the session lease was lost during the batch, which explains every symptom, but it is not proven. This PR does not change that behaviour. It makes the next occurrence diagnosable and stops the shell from dropping input without telling the operator. Checked against `main` at 06eb360: the incident path (subagent concurrency 10, the silent `saveSession` return after lease loss, the silent spill skip) is unchanged there, and none of this exists on `main`.

### Turn trace (`src/lib/call-diagnostics.ts`, `src/commands/agent.ts`)

- `turnBegin` / `turnPhase` / `turnEnd`. `runAgentTurn` opens and closes a trace for every turn (TUI, readline Shell, Desktop, triggers, `/goal`).
- **The journal keeps the coarse path only:** `turn.begin`, `turn.phase` for `batch.spawn.wait`, `batch.spawn.settled` and `batch.end` (turn and batch `r<round>` ids; ids only, no content), `turn.end` with `lastPhase`, and `turn.stall`. Per-call phases (`call.exec`, `call.result`, `call.persist`, `call.accepted`, `model.request`, `model.done`, …) stay in the in-memory ring and appear in stall dumps, so the journal does not grow with every tool call.
- **Stall rules.** A turn is reported as `turn.stall` (with a dump) when it sits ≥ the stall window (10 min) in a bookkeeping phase, or in a tool-wait phase (`batch.spawn.wait`, `call.exec`) when none of **its own** calls is in flight. Calls are matched by provider id, with the registry's `~n` collision suffix stripped; another turn's calls never hide a stall. A long `model.request` is not flagged; `model.done` marks the end of a stream, so parking after it is.
- **Operator waits.** The round-limit question and a `UserPromptSubmit` hook's approval card run in an `operator.wait` phase with the human limit (3 × the stall window, as for a call's `approval` stage). The phase before it is restored afterwards.
- **Bounded reports.** At most 3 `turn.stall` reports per turn phase, so a turn whose owner was abandoned and never ends cannot dump forever; a new phase starts the count over.
- A detached slate ref journals `session.detached.output_skipped` once per turn.

### Lost lease (`src/session/lease.ts`, `src/tui/*`, `src/commands/shell.ts`)

- `watchLeaseLoss` journals `session.lease_lost`, and `noteSaveRefused()` journals the first refused save once per lost lease. Both the full-screen and the readline Shell use it, so both leave the same trace.
- An operator message sent after the lease was lost gets a "Not saved" notice (`LOST_LEASE_INPUT_NOTICE`). Shell commands such as `/new` (the way out) do not. The rule is `needsLostLeaseNotice` in `src/tui/tui-session-lease.ts`.

### Keryx Desktop (`src/commands/acp.ts`, `src/acp/*`)

- `keryx acp` now runs the diagnostics watcher, so turns served to Desktop (or an editor over ACP) reach a journal and `turn.stall` can fire. One journal per process, `diagnostics/acp-<id>.events.ndjson`; its path is printed on stderr, since stdout carries the protocol.
- A Desktop session that loses its lease journals `session.lease_lost`, and each turn refused for it journals `session.save_refused`. The client was already told about the refusal.

### Docs

`docs/docs/guides/shell-startup.md`, CHANGELOG (Unreleased → Fixed), and the regenerated native-coverage inventory.

### Known limits

- This PR adds diagnostics and a visible notice. It does not fix the hang itself, whose cause is still unproven.

## Checklist

- [x] PR title follows Conventional Commits (`type(scope): summary`)
- [ ] `bun run check` passes (typecheck + tests). Typecheck and lint pass. On 06eb360 every CI test and lint job passed; the two macOS jobs were cancelled twice without a runner picking them up (no log). CI for the later Desktop commit is reported by the checks below. Locally, `src/acp/` with the diagnostics and lease tests: 1429 pass, 1 fail (`assistant-keryx.test.ts` process-group stop, which also fails on unmodified `main` there). Locally, `src/lib/ src/session/ src/tui/ src/commands/agent src/commands/shell`: 8851 pass, 8 fail; the same tests fail on unmodified `main` in that container (root user, no network) or are timing-sensitive.
- [x] Tests added or updated: five parallel spawns → five contiguous tool answers → a second model request, with the trace closed; a detached ref answers every call and journals the skip once, a live ref journals none; the coarse journal rows and `turn.stall`; stall rules (own calls only, `~n` keys, operator wait limit, report cap, `model.done`); `operator.wait` at the round-limit question and at the hook approval card; `watchLeaseLoss` journaling; the lost-lease notice rule; the Desktop journal and its lease events.
- [x] Docs updated (`docs/docs/guides/shell-startup.md`)
- [x] Keeps zero runtime dependencies and the offline-first, deterministic core intact


---
_Generated by [Claude Code](https://claude.ai/code)_

## CI: unknown

_No checks reported._

## Backend pins

_The pull request names none._

## Review comments (0, full text)

