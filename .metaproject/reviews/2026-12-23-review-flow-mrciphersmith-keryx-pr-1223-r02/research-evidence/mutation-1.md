# Mutation pass

Command: `bun test --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` (baseline exit 0, 1658 ms). Run in a scratch copy; the worktree was not written.

Bail: applied (mutants ran with --bail; baseline in full).

Cost: provenance 76 ms, copy 15543 ms, mutants 28569 ms, load 0.4/0.9/1.0.

started 2026-12-23T10:14:54.209Z, head 841f07f4b391, treeHash e3b0c44298fc.

Killed 15, survived 4, timeout 0, invalid 0.

| Mutant | Where | Change | Result | Test command | Exit |
|---|---|---|---|---|---|
| A01 | src/commands/agent.ts:2912 | `coreResult.finishReason === "interrupted" \|\| options.signal?.aborted === true ?` → `coreResult.finishReason === "interrupted" ?` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A02 | src/commands/agent.ts:2912 | `coreResult.finishReason === "interrupted" \|\| options.signal?.aborted === true ?` → `options.signal?.aborted === true ?` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A03 | src/commands/agent.ts:2913 | `coreResult.providerError !== undefined ? "provider-error" : "completed"` → `"completed"` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A04 | src/commands/agent.ts:2931 | `    callDiagnostics.turnEnd(turnKey, turnOutcome); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A05 | src/commands/agent.ts:2907 | `let turnOutcome: TurnOutcome = "error";` → `let turnOutcome: TurnOutcome = "completed";` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A06 | src/commands/agent.ts:3593 | `const sessionId = options.reviewSessionId ?? (` → `const sessionId = (` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A07 | src/commands/agent.ts:2909 | `await callDiagnostics.inTurn(turnKey, () =>` → `await ((fn: () => Promise<RunAgentTurnResult>) => fn())(() =>` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A08 | src/commands/agent.ts:2915 | `    callDiagnostics.turnPhase(turnKey, "stop-hook"); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A09 | src/commands/agent.ts:3624 | `      turnPhase(before.phase, before.ids); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A10 | src/commands/agent.ts:3631 | `if (detachedOutputNoted \|\| options` → `if (options` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A11 | src/commands/agent.ts:3631 | ` \|\| liveSessionDir(options) !== undefined) return;     detached` → `) return;     detached` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A12 | src/commands/agent.ts:3635 | `      ...(turnKey !== undefined ? { turnId: turnKey } : {}),     });` → `    });` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A13 | src/commands/agent.ts:3774 | `await whileOperatorAnswers(() => approver("user_prompt"` → `await (<T>(f: () => Promise<T>) => f())(() => approver("user_prompt"` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A14 | src/commands/agent.ts:4094 | `await whileOperatorAnswers(() => offerRoundLimitReset(deps, roundState, system, currentPermissionMode()))` → `await offerRoundLimitReset(deps, roundState, system, currentPermissionMode())` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A15 | src/commands/agent.ts:4907 | `await whileOperatorAnswers(() => askOperator(assistantText))` → `await askOperator(assistantText)` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A16 | src/commands/agent.ts:4642 | `      // turn that parks here is a stall rather than a long model request.       turnPhase("model.done", { batchId: 'r${roundState.round}' }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |
| A17 | src/commands/agent.ts:5028 | `        turnPhase("tasks.wait", { batchId: 'r${roundState.round}' }); ` → `` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A18 | src/commands/agent.ts:5053 | `        if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);         turnPhase("model.done", { batchId: 'r${roundState.round}' }); ` → `        if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort); ` | survived | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 0 |
| A19 | src/commands/agent.ts:5281 | `    turnPhase("batch.start", { batchId }); ` → `` | killed | `bun test --bail --timeout 20000 src/commands/agent.test.ts src/commands/agent-lifecycle-hooks.test.ts src/acp/session-lease.test.ts` | 1 |

A survivor means no assertion pins that behaviour: the severity audit raises a finding to major only when no mutant in the same file was killed.
