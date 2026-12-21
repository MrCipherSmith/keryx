# Context

- Hub: `src/hub/remote-v2/events.ts` (`ingestSessionEvent`, `ingestRunEvent`), `index.ts` (machine frame dispatch),
  `controller-recovery.ts`, `delivery.ts`, `read-model.ts`.
- Machine: `src/lib/hub-machine/bridge.ts` (`connect` waits for every stream to be acknowledged), `ledger.ts`, `pool.ts`.
- Host: `src/session/host.ts` (cards, `closeOwnedIdleSession`, `releaseSource`, `recoverExpiredIdle`, `applyController`).
- The bridge treats an `error` frame as a notice only, so the Hub may answer an error frame and an acknowledgement for one event,
  and an older machine understands it.
- `sessionEventSeq` and `localSeq` are contiguous per stream. On a replay every `run:` stream is sent before every `session:` stream.
- `repo.atomic` is a nested savepoint: a half-applied event can be rolled back inside the frame's transaction.
- Another branch (flow 550) changes the same files and merges main in later, so names it already has are reused
  (`endCard`, `withdrawExecutions`, `clearCards`) and existing blocks stay in place.
- Constraints: failing test first through the real Hub, bridge and host; no merge and no release.
