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

- AC1: The Run menu opens with a Setup section listing Init, Refresh and Repair, in that order. Each entry shows its scenario title (from scratch, after a pull, partial or stale) and its number of required steps. [verify: exec `cd apps/desktop && bun test src/project/ProjectMenu.dom.test.tsx`]
- AC2: A Setup entry runs exactly the required steps of the same scenario in `src/commands/setup-scenarios.ts`, in order, each as an argv with no shell syntax. `keryx setup` and the `/setup` modal read the same module. A step whose command holds a `<placeholder>`, a quote or a shell operator is refused, never run. [verify: exec `cd apps/desktop && bun test src/project/setupRun.test.ts`]
- AC3: Choosing a Setup entry opens one terminal tab titled `Setup · Init`, `Setup · Refresh` or `Setup · Repair`. Its process is `/bin/sh -c <script> keryx-setup <the window's keryx path>`. The keryx path reaches the script only as `$1`, never inside the script text. Each step prints a `▶ [i/n] keryx …` header before it runs, and a run whose steps all pass ends with `✓ <Tab>: n steps done` and exit 0. [verify: exec `cd apps/desktop && bun test src/project/setupRun.test.ts src/project/ProjectMenu.dom.test.tsx`]
- AC4: When a non-diagnostic step exits non-zero, no later step runs. The tab prints that step's command line and exit code, and the run exits with the same code, so the toast reports `Setup · <Tab> failed`. [verify: exec `cd apps/desktop && bun test src/project/setupRun.test.ts` · sensitive: failure-scenario]
- AC5: When one of Repair's diagnostic steps (`keryx standard doctor`, `keryx status`, `keryx modules status`) exits non-zero, the tab prints its exit and the run goes on to the next step. A finished run says how many diagnostics reported findings. [verify: exec `cd apps/desktop && bun test src/project/setupRun.test.ts` · sensitive: failure-scenario]
- AC6: When `.metaproject/index.md` exists in the project, the Init entry runs no keryx step. It prints that Init rewrites the scaffold and that Refresh or Repair is the one to use, and exits non-zero. [verify: exec `cd apps/desktop && bun test src/project/setupRun.test.ts` · sensitive: failure-scenario]
- AC7: In browser dev mode, or before the window's keryx has started, a Setup entry opens no tab and shows the same error toast as the existing project commands. [verify: exec `cd apps/desktop && bun test src/project/ProjectMenu.dom.test.tsx`]
- AC8: Graph build (`keryx gdgraph build`) and Sync (`keryx sync --apply`) are added to the Project group. A new Check group holds Status (`keryx status`), Doctor (`keryx doctor`) and Standard doctor (`keryx standard doctor`). Init, Update, the six Wiki entries and Wiki enrich… stay as they were. Every command id is unique. [verify: exec `cd apps/desktop && bun test src/project/projectCommands.test.ts src/project/ProjectMenu.dom.test.tsx`]
- AC9: `keryx setup` output, the `/setup` modal and the generated agent prompt are unchanged, and the existing tests that import `setup-guide` pass without edits. [verify: exec `bun test src/commands/setup-guide.test.ts src/tui/setup-modal.test.ts src/session/commands/project-inspection.test.ts`]
- AC10: The Desktop web view type-checks. [verify: exec `cd apps/desktop && bunx tsc --noEmit`]
- AC11: Desktop Check runs on a pull request that changes only `src/commands/setup-scenarios.ts`: the file is in both `paths` lists of the workflow. [verify: invariant `test "$(grep -c 'src/commands/setup-scenarios.ts' .github/workflows/desktop-check.yml)" -eq 2`]
- AC12: In Keryx Desktop on a project that has a Metaproject, Run → Refresh runs every step in one tab to the end and a toast reports the result, and Run → Init refuses without touching the project. [verify: judged]
- AC13: In keryx shell, `/setup` Run treats a diagnostic step that exits non-zero like a failed optional step: when Repair's `keryx standard doctor`, `keryx status` or `keryx modules status` exits non-zero, the transcript prints `✗ <step> (exit c…)` and the run goes on to the next step, and the finished line names the diagnostics that reported findings. A diagnostic step that cannot start, or whose job is killed, still stops or cancels the run as before. [verify: exec `bun test src/tui/setup-run.test.ts` · sensitive: failure-scenario]
- AC14: A Run menu or Setup command whose process exits before the terminal tab-open reply reaches the web view still gets its exit toast (`<title> finished` or `<title> failed`), and the tab entry is released. [verify: exec `cd apps/desktop && bun test src/project/ProjectMenu.dom.test.tsx` · sensitive: failure-scenario]
- AC15: A diagnostic step whose process cannot be started or run (exit 126 or 127) stops the run in both the Desktop script and the shell /setup Run, like any other failed required step; a diagnostic step that exits 1 to 125 still reports findings and the run goes on. [verify: exec `cd apps/desktop && bun test src/project/setupRun.test.ts && cd .. && bun test src/tui/setup-run.test.ts` · sensitive: failure-scenario]
