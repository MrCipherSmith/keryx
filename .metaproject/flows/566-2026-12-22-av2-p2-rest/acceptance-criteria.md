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

- AC1: A record opened or settled by one process's registry over the shared journal is heard as an `opened`/`settled` event by another process's registry following the same journal, within 2 s and without that process polling the broker [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/assistant/request-registry.test.ts`]
- AC2: `settle` reads the journal's new lines first, so a registry whose in-memory record is stale refuses to settle a record another process already settled, naming that state and place (AV-2.4) [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/assistant/request-registry.test.ts`]
- AC3: The assistant daemon follows the request journal and wakes its loop on a `settled` event, so a Telegram card closes on the record's transition without waiting for the next poll [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test src/assistant/process.test.ts src/assistant/registry-closure.test.ts`]
- AC4: `src/acp/server.ts` no longer sends `_keryx/telegram/decision` and has no `KERYX_REQUEST_REGISTRY` switch; every close of a question or permission goes through the request bridge (AV-2.6) [verify: invariant `! rg -n "_keryx/telegram/decision|requestRegistryEnabled" src/acp/server.ts src/acp/protocol.ts`]
- AC5: The Desktop project view and assistant chat no longer handle `_keryx/telegram/decision`; cards close on `_keryx/request` and `$/cancel_request` only (AV-2.6) [verify: invariant `! rg -n "telegram/decision" apps/desktop/src --glob '!*.test.*' --glob '!**/test/**'`]
- AC6: ADR-0001 records the follower, the fresh settle and the v1 removal [verify: judged]
- AC7: The PR(s) into `feat/assistant-v2-rest` are open with CI green [verify: judged]
