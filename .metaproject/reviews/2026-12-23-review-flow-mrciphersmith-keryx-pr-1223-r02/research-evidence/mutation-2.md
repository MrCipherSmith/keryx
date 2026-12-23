# Mutation pass

Command: `bun test --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` (baseline exit 0, 1627 ms). Run in a scratch copy; the worktree was not written.

Bail: applied (mutants ran with --bail; baseline in full).

Cost: provenance 64 ms, copy 8945 ms, mutants 32036 ms, load 0.5/1.0/1.0.

started 2026-12-23T10:15:01.079Z, head 841f07f4b391, treeHash e3b0c44298fc.

Killed 9, survived 10, timeout 0, invalid 0.

| Mutant | Where | Change | Result | Test command | Exit |
|---|---|---|---|---|---|
| A20 | src/commands/agent.ts:5284 | `    if (runsSpawnBatch) turnPhase("batch.spawn.wait", { batchId, callIds: spawnConcurrencyCandidates.map((c) => c.id) }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A21 | src/commands/agent.ts:5284 | `turnPhase("batch.spawn.wait", { batchId, callIds: spawnConcurrencyCandidates.map((c) => c.id) })` → `turnPhase("batch.spawn.wait", { batchId })` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A22 | src/commands/agent.ts:5298 | `    if (runsSpawnBatch) turnPhase("batch.spawn.settled", { batchId }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A23 | src/commands/agent.ts:5284 | `if (runsSpawnBatch) turnPhase("batch.spawn.wait"` → `turnPhase("batch.spawn.wait"` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A24 | src/commands/agent.ts:5331 | `        turnPhase("batch.aborted", { batchId, callId: call.id }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A25 | src/commands/agent.ts:5334 | `if (concurrentSpawnResults !== undefined) noteDetachedOutput(batchId, call.id);` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A26 | src/commands/agent.ts:5334 | `if (concurrentSpawnResults !== undefined) noteDetachedOutput(batchId, call.id);` → `noteDetachedOutput(batchId, call.id);` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A27 | src/commands/agent.ts:5493 | `        turnPhase("call.exec", { batchId, callId: call.id }); ` → `` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A28 | src/commands/agent.ts:5544 | `      turnPhase("call.result", { batchId, callId: call.id }); ` → `` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A29 | src/commands/agent.ts:5560 | `      turnPhase("call.persist", { batchId, callId: call.id }); ` → `` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A30 | src/commands/agent.ts:5562 | `      // once instead of letting the outputs vanish without a trace.       noteDetachedOutput(batchId, call.id); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A31 | src/commands/agent.ts:5623 | `      turnPhase("call.accepted", { batchId, callId: call.id }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A32 | src/commands/agent.ts:5689 | `    turnPhase("batch.end", { batchId }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A33 | src/commands/agent.ts:4153 | `    turnPhase("model.request", { batchId: 'r${roundState.round}' });     const outcome` → `    const outcome` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A34 | src/commands/agent.ts:4532 | `        turnPhase("model.request", { batchId: 'r${roundState.round}' });         tracePhase` → `        tracePhase` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A35 | src/commands/agent.ts:5792 | `        turnPhase("model.request", { batchId: 'r${roundState.round}' });         const wrapUp` → `        const wrapUp` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A36 | src/commands/agent.ts:5283 | `!untrustedGateBlocksSpawns && maxToolCalls === undefined;` → `!untrustedGateBlocksSpawns;` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A37 | src/commands/agent.ts:5283 | `spawnConcurrencyCandidates.length >= 2 && !untrustedGateBlocksSpawns && maxToolCalls` → `spawnConcurrencyCandidates.length >= 2 && maxToolCalls` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A38 | src/commands/agent.ts:3620 | `before.ids?.batchId !== undefined ? { batchId: before.ids.batchId } : undefined` → `undefined` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |

A survivor means no assertion pins that behaviour: the severity audit raises a finding to major only when no mutant in the same file was killed.
