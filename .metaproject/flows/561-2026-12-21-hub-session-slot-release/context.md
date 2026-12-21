# Context

- Branch is cut from `feat-/model-profile-p3-effort` (flow 550), not from main: it holds the refusal causes and settlement rules.
- Hub: `src/hub/remote-v2/{delivery,events,closure,queue-retry,index,storage,recovery,controller-recovery}.ts`.
- Machine: `src/lib/hub-machine/{bridge,ledger,local-control}.ts`; host: `src/session/host.ts`; causes: `src/session/refusal.ts`.
- Operator text: `docs/requirements/hub-remote-sessions/recovery-runbook.md` and the Hub guides.
- Harness: `src/lib/hub-machine/bridge.test-support.ts` (real Hub, bridge, host).
- Facts the fixes rest on: the machine claims a command in its ledger before anything else, checks `expiresAt` before any effect,
  needs a fresh Hub authorization before the start marker, and its pump handles one command at a time.
