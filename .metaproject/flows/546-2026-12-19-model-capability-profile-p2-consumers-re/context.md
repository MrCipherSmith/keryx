# Context

- ADR: `docs/decisions/model-profiles/ADR-0001-model-capability-profile.md` (sections 2, 4, Rollout P2, owner decisions).
- P1: `src/harness/routing/model-capability.ts`, `model-capability-curated.ts`, `model-capability-resolve.ts`; flow 544 `journal.md` (decisions 1, 3, 10 and follow-ups).
- Consumers: `src/session/rewrite-gate.ts` `cachedPriceRatio` (callers `src/session/working-memory.ts`, `src/commands/agent.ts`); `src/harness/routing/turn-cost.ts` (callers `src/commands/shell-events.ts`, `src/tui/tui-shell.ts`); `src/harness/provider/context-guard.ts` `needsCompaction` and `pruneThresholdsForWindow` (all reached through `agentContextWindow` in `src/commands/agent.ts`).
- Window producers: `src/commands/model-limits.ts` (`startSessionLimits`, `loadSessionLimits`) -> `src/commands/shell.ts`. ACP, trigger, subagent and review-agent hosts set no window today.
- Hosts that persist a compaction (`onContextCompaction`): `shell.ts`, `tui-shell.ts`, `acp/server.ts`, `session/native-runtime.ts`.
- `/status` window row: `src/tui/session-info.ts`, fed by `loadSessionLimits` at `shell.ts` (two sites), `tui-shell.ts`, `chat-shell.ts`.
- Tests redirect the user config dir (`src/lib/test-preload.ts`).
- Checked 2026-12-19: DeepSeek ids are `deepseek-flash` (legacy `deepseek-v4-flash` still accepted, billed as flash) and `deepseek-v4-pro`; xAI `grok-4.7` $2.00/$0.50/$6.00 under 200k prompt tokens, $4/$1/$12 at or above, 500k; Z.AI `GLM-5.3` $1.4/$0.26/$4.4.
