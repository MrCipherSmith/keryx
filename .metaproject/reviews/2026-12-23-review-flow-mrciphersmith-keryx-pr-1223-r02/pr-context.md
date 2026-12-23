# Pull request context: MrCipherSmith/keryx#1223

Head 841f07f4b39157e987784cdb1d83c5e8687f7cef, collection round 1, collected 2026-12-23T09:52:15.285Z.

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
- **The journal keeps the coarse path only:** `turn.begin`, `turn.phase` for `batch.spawn.wait`, `batch.spawn.settled` and `batch.end` (turn and batch `r<round>` ids; ids only, no content), `turn.end` with its outcome (`completed`, `interrupted`, `provider-error`, `error`) and the phase the work ended in, and `turn.stall`. Rows name the saved session. Per-call phases (`call.exec`, `call.result`, `call.persist`, `call.accepted`, `model.request`, `model.done`, …) stay in memory and appear in stall dumps, with each open turn's own last 20 steps, so the turn trace adds no journal row per tool call. All phases and their limits are one typed table, `TURN_PHASES`.
- **Stall rules.** A turn is reported as `turn.stall` (with a dump) when it sits ≥ the stall window (10 min) in a bookkeeping phase, or in a tool-wait phase (`batch.spawn.wait`, `call.exec`) when none of **its own** calls is in flight. A call belongs to the turn it is made in (`inTurn`, async context), so another turn's call never hides a stall, even with the same provider id. A long `model.request` is not flagged; `model.done` marks the end of a stream, so parking after it is.
- **Operator waits.** The round-limit question, a `UserPromptSubmit` hook's approval card and a reviewer's question run in an `operator.wait` phase with the human limit (3 × the stall window, as for a call's `approval` stage). The phase before it is restored afterwards. The hold on background tasks is its own phase, bounded by `KERYX_SHELL_HOLD_MS`.
- **Bounded reports.** At most 3 `turn.stall` reports per turn phase, so a turn whose owner was abandoned and never ends cannot dump forever; a new phase starts the count over.
- A detached slate ref journals `session.detached.output_skipped` once per turn, also when the lost lease cancels the turn during a parallel batch.

### Lost lease (`src/session/lease.ts`, `src/tui/*`, `src/commands/shell.ts`)

- The lease journals `session.lease_lost` once, where the loss is found, whichever surface holds it. `noteSaveRefused()` journals the first refused save once per lost lease, in the full-screen and the readline Shell.
- An operator message sent after the lease was lost gets a "Not saved" notice (`LOST_LEASE_INPUT_NOTICE`) in the full-screen Shell and both readline loops. Shell commands such as `/new` (the way out) do not. Neither do agent messages, or a queued line when it runs. The rule is `needsLostLeaseNotice` in `src/session/lease.ts`.

### Keryx Desktop (`src/commands/acp.ts`, `src/acp/*`)

- `keryx acp` now runs the diagnostics watcher, so turns served to Desktop (or an editor over ACP) reach a journal and `turn.stall` can fire. One journal per process, `diagnostics/acp-<id>.events.ndjson`; its rows name the session. The path is not printed: Desktop shows the end of stderr as the reason a process stopped.
- A Desktop session that loses its lease journals `session.lease_lost`, and each turn refused for it journals `session.save_refused`. The client was already told about the refusal.

### Docs

`docs/docs/guides/shell-startup.md`, CHANGELOG (Unreleased → Fixed), and the regenerated native-coverage inventory.

### Known limits

- This PR adds diagnostics and a visible notice. It does not fix the hang itself, whose cause is still unproven.
- `keryx acp` leaves one journal file per process start, and nothing removes old ones yet.
- The full-screen Shell's call to the notice rule has no behaviour test: that shell cannot be launched without a terminal. The rule itself, and both readline loops, are tested.

## Checklist

- [x] PR title follows Conventional Commits (`type(scope): summary`)
- [ ] `bun run check` passes (typecheck + tests). Not run as one command. Typecheck, lint, doc links and the native-coverage check pass on 841f07f. Locally, `src/commands`, `src/acp`, `src/lib`, `src/session`, `src/tui` and `src/harness/tool` were run; the remaining failures were also seen without this commit in that container (root user, process-group stop), apart from two that failed only under parallel load: a CLI test that timed out at 5 s and passes on its own, and the `background-job-registry` flake fixed in #1768. CI is reported by the checks below.
- [x] Tests added or updated: five parallel spawns → five contiguous tool answers → a second model request, with the trace closed; a detached ref answers every call and journals the skip once, a live ref journals none; the coarse journal rows and `turn.stall`; stall rules (own calls only, `~n` keys, operator wait limit, report cap, `model.done`); `operator.wait` at the round-limit question and at the hook approval card; `watchLeaseLoss` journaling; the lost-lease notice rule; the Desktop journal and its lease events; lease loss during a parallel batch; turn outcomes; call ownership across turns; the notice in both readline loops.
- [x] Docs updated (`docs/docs/guides/shell-startup.md`)
- [x] Keeps zero runtime dependencies and the offline-first, deterministic core intact


---
_Generated by [Claude Code](https://claude.ai/code)_

## CI: unknown

_No checks reported._

## Backend pins

_The pull request names none._

## Review comments (0, full text)

