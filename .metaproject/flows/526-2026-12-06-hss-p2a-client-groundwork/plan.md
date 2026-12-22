# Implementation Plan

Status: final

## Approach

New folder `src/session/sync/`, one module per concern, plus minimal emit points.

- `signal.ts` — process-local publisher. `emitSessionSyncSignal` calls subscribers synchronously
  inside try/catch and never awaits what they return (a rejected promise is swallowed). Synchronous
  dispatch is deliberate: a subscriber that records an outbox entry must have run before a shell
  exits; a deferred dispatch could be lost at process exit. The event carries `runKind`
  (`interactive` | `unattended` | `external-agent`), resolved fail-closed: a surface must state it is
  interactive, and a summary with an external-run provider or `runMode: "unattended"` overrides it.
- Emit points: readline shell after each settled turn (operator line and task-notification wake) and
  in the finalizer; full-screen shell after the settled-turn checkpoint and in the finalizer;
  agent server (shell profile only) after the turn's `persistHistory` and in `teardownSession`.
- `canonical.ts` — canonical JSON of a stored line with `ts` removed and keys sorted; rolling digest
  `d[i] = sha256(d[i-1] || sha256(canonical line i))`; a compare helper returning append or replace.
- `upload-serializer.ts` — reads `context.jsonl`, `archive.jsonl`, `summary.json` through the bounded
  readers and the pending-checkpoint reader the store uses; field allowlist per line; redaction pass
  again; `reasoning` dropped; `spillPath` dropped with `outputWithheld: true`; session-directory
  paths scrubbed from text; summary reduced to the allowed fields.
- `git-state.ts` — pure remote normalization plus a collector that runs git in the checkout.
- `state.ts` — sync state file in the session directory, installation identifier under the data dir.
- `fixture.test-support.ts` — fixture session builder.

## State × event matrix

Not applicable — no UI and no store; the emit points add no state the surfaces render.

## Steps

1. T2 signal module, emit points, tests (including the throwing and hanging subscriber).
2. T5 canonical form, digest, serializer, git state, fixture builder, tests.
3. T6 sync state and installation identifier, tests.
4. T7 typecheck, targeted tests, shell source audit, native coverage inventory.
5. T4 review, fix round, pull request against `docs/hub-session-sync`.

## Risks

- `tui-shell.ts` and `shell.ts` are pinned by the native coverage inventory and audited by
  `src/shell-source-audits.test.ts`; both must be re-run after the edit.
- Tool-result text names the spill file, and the session directory path contains the project key, so
  dropping the `spillPath` field alone would leak both.
