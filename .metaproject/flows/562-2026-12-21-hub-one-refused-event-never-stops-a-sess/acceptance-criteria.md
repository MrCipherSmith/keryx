# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: An owned, contiguous session or run event the Hub cannot apply is rolled back, stored, listed with its kind, code and message, and acknowledged; later events of the same stream are applied. A gap, a foreign event and a replay with changed content are still refused without an acknowledgement. [verify: exec `bun test src/hub/remote-v2/refused-event.network.test.ts`]
- AC2: A machine whose ledger already holds the events an older host recorded (a refused card answer; a closed source with a waiting command) becomes ready again against the updated Hub without a ledger edit, and a second session on it runs a turn. [verify: exec `bun test src/lib/hub-machine/bridge.refused-events.network.test.ts`]
- AC3: Through the real Hub, bridge and host, a refused card answer leaves the session usable, and `/new`, `/clear`, `/sessions resume`, a close, a lease release and a cancel with a card waiting end that command's run and free its slot. [verify: exec `bun test src/lib/hub-machine/bridge.refused-events.network.test.ts`]
- AC4: The other events a host or bridge can emit are checked for the same shape; each one that can really be refused for good has a test, and the PR lists all of them. [verify: judged]
- AC5: An operator can read why a session needs recovery: through the Hub's API and in the web client. [verify: judged]
- AC6: The existing Hub, bridge and host tests pass; a test whose expectation changed says why. [verify: judged]
