# Flow Journal

- 2026-12-19T20:15:16.935Z - flow created
- 2026-12-19T20:16:16.450Z - task-added: T5: Cost estimate reads the resolved profile
- 2026-12-19T20:16:16.820Z - task-added: T6: Context window, compaction, prune, rewrite gate and /status read the resolved profile
- 2026-12-19T20:16:17.151Z - task-added: T7: Curated rows for grok-4.7, DeepSeek and GLM-5.3; pin parity
- 2026-12-19T20:16:17.473Z - task-done: T1: Collect remaining context
- 2026-12-19T20:16:17.801Z - task-done: T2: Implement per plan
- 2026-12-19T20:16:18.113Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-19T20:16:18.737Z - frozen: 9 criteria; checksum recorded
- 2026-12-19T20:16:19.048Z - started
- Dispatched run (started by a coordinating session): no execution-metrics question, no first-green question (standard review), completion = open a PR against main, never merge, no Auto-fix.
- Decision: the profile is resolved inside the agent loop, so hosts that never had a window (ACP, trigger, subagent, review agents) use it too.
- Brief correction from the pricing pages (checked 2026-12-19): DeepSeek's model ids are `deepseek-flash` (legacy `deepseek-v4-flash` accepted, billed as flash) and `deepseek-v4-pro`; rows use those ids.
