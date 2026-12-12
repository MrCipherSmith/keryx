# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title |
|----|------|-------|
| T1 | context | Collect remaining context (done by the orchestrator; findings in context.md) |
| T2 | implement | Implement the GitHub data layer and rewire App, ReviewBoard, ReviewWatcher, IssuesBoard per plan.md, with the layer tests (`src/github/workspace.test.ts`, `src/github/workspace.dom.test.tsx`) |
| T3 | test | Superseded: the layer tests are part of T2 (closed as skipped) |
| T4 | review | Review: review-orchestrator on the PR, fix rounds until clean |
| T5 | verify | CI green on the PR head: Desktop check (`bun test src`) and CI (`bun run build`) |
| T6 | verify | Before merge: update from the feature branch (stage 0 lane) and resolve conflicts |
