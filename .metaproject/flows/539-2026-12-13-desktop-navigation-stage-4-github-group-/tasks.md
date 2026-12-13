# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title |
|----|------|-------|
| T1 | context | Collect remaining context (done by the orchestrator; findings in context.md and plan.md) |
| T2 | implement | W1: kit overlay hook, ReviewBoard/ReviewDetail fixes, layer (`enabled = connected`, `ghLogin`), Icon, sideGroups, SideRail GitHub button and close guard, SidePanel `github` prop, `GitHubPanel.tsx` + `sections.ts`, `GitHubBoardModal.tsx`, with their tests (AC4–AC9, AC12) |
| T3 | test | Superseded: tests are written inside T2 and T5 (closed as skipped) |
| T4 | review | Review: one review-orchestrator round on the PR (logic, frontend, ui-ux, testing practices, regression), fix minor and above, narrow re-check |
| T5 | implement | W2: AppShell/App wiring (views, board modal, palette, Reviews gate, title button, issue logins), `reviewsGate.tsx`, `paletteNav.ts`, CHANGELOG, migration of the whole-app fixtures and ProjectNavigation test (AC1–AC3, AC10, AC11, AC13) |
| T6 | verify | CI green on the PR head: Desktop check (`bun test src`) and CI (`bun run build`) |
| T7 | verify | Before opening the PR into main: #1501 merged, `origin/main` merged in, conflicts resolved |
