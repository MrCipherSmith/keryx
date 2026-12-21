# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title | Depends |
|----|------|-------|---------|
| T1 | context | Collect remaining context (done by the orchestrator: context.md) | |
| T2 | implement | Implement per plan — skipped, superseded by T5–T7 | |
| T3 | test | Add/adjust tests — skipped, each implement task carries its tests | |
| T5 | implement | Vocabulary leaf `src/lib/reasoning-effort.ts`; `AgentDeps.reasoningEffortSource`; `resolveTurnReasoningEffort` used at the three `buildRequestOptions` sites; `/reasoning` setters mark `session`; `describeReasoningEffortSource` model tier (AC1, AC2) | |
| T6 | implement | Compat engine writes effort at the profile's `field` wire; `make-provider.ts` resolver per model id; curated effort rows with URLs (AC3, AC4, AC5) | |
| T7 | implement | `reasoningEffortSupport`; `/reasoning` reporting in shell, TUI, ACP; remove the stale llm-providers note (AC6, AC7) | T5, T6 |
| T8 | docs | ADR "Rollout status", provider research file under `docs/decisions/model-profiles/`, CHANGELOG (AC8) | |
| T9 | verify | `check:static`, native inventory `--check`, related tests (AC9) | T5–T8 |
| T4 | review | Review, PR | T9 |
