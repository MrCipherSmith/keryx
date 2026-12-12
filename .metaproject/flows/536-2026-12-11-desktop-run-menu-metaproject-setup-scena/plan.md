# Implementation Plan

Status: ready for freeze (2026-12-11)

## Approach

1. **One source for the scenarios.** Move the pure part of `src/commands/setup-guide.ts`
   into a new `src/commands/setup-scenarios.ts` with no Node imports: the types,
   `SETUP_SCENARIO_IDS`, the scenario definitions, `buildSetupAgentPrompt`,
   `SETUP_SCENARIOS` and `setupScenario`. `setup-guide.ts` re-exports all of it and
   keeps the Node-only `detectSetupScenario` and the renderers, so none of its
   importers change. Add an optional `diagnostic: true` to `SetupStep`, set on
   Repair's `keryx standard doctor`, `keryx status` and `keryx modules status`. It
   means a read whose non-zero exit reports findings rather than a failure. The
   generated agent prompt and the rendered guide do not change (AC9).
2. **A pure Desktop module, `apps/desktop/src/project/setupRun.ts`**, built from
   `src/commands/setup-scenarios.ts`:
   - `setupRunSteps(scenario)`: the required steps in order, each as
     `{ args, line, diagnostic }`. `args` is the `cli` with the leading `keryx`
     dropped and split on spaces. A step whose `cli` has a `<placeholder>`, quotes
     or shell syntax throws, and a test proves no required step does.
   - `setupScript(scenario)`: a POSIX `sh` script. It reads the keryx program from
     `$1` and never has it in its text. Before each step it prints
     `▶ [i/n] keryx …`, then runs `"$k" <args>`. A failing non-diagnostic step
     prints `✗ <Tab> stopped at step i/n: keryx … (exit c)` and exits with `c`. A
     failing diagnostic step prints `exit c (diagnostic, continuing)` and the run
     goes on. The run ends with `✓ <Tab>: n steps done`, adding how many diagnostics
     reported findings when any did. The Init script starts with a guard: if
     `.metaproject/index.md` exists, it prints that Init rewrites the scaffold and
     to use Refresh or Repair, and exits 2 before any keryx step. Words in the
     script are single-quoted with the same escaping as `commandLine`.
   - `setupRunArgv(scenario, keryxPath)`:
     `["/bin/sh", "-c", setupScript(scenario), "keryx-setup", keryxPath]`.
3. **Runner.** Extend `useProjectRunner` with a way to run a full argv under the
   same toasts, tab handling and guards as `run(args, …)`: no Tauri, no keryx
   path, could not start. The Setup entries use it with the title
   `Setup · <Tab>`.
4. **Menu.** `ProjectMenu` gets:
   - a **Setup** section first, with Init, Refresh and Repair, each with its title
     and required-step count;
   - **Graph build** (`gdgraph build`) and **Sync** (`sync --apply`) in Project;
   - a new **Check** group with Status (`status`), Doctor (`doctor`) and Standard
     doctor (`standard doctor`);
   - Wiki and Wiki enrich… unchanged.

   `PROJECT_COMMANDS.group` widens to `"Project" | "Check" | "Wiki"`. The button
   title names the new contents.
5. **CI and docs.** Add `src/commands/setup-scenarios.ts` to both `paths` lists in
   `.github/workflows/desktop-check.yml`, so a change to the scenarios runs the
   Desktop tests that pin them. Add a short Run menu section to
   `docs/docs/desktop-app.md`.

### Rejected alternatives

- **One terminal tab per step, chained in TypeScript on each exit.** Leaves 4–11
  tabs per run, and no single tab holds the run's outcome.
- **The user's login shell (`ptyOpenCommand`, `<shell> -l -i -c`).** Its syntax
  depends on the user's shell (fish, for one) and it loads interactive rc files.
  `/bin/sh -c` with argv is predictable on macOS, the only Desktop target.
- **A new `keryx setup run <scenario>` that executes the steps.** It would change
  the documented contract of `keryx setup` ("does not run init, update, or sync")
  and the TUI as well. It is a larger decision than this menu needs.
- **Strict stop-on-first-failure for every step**, as the agent prompt says.
  `standard doctor` exits 1 exactly when Repair is needed (context.md), so Repair
  would always end at step 1.
- **A `/setup`-style dialog.** The operator chose menu entries (2026-12-11).

6. **Shell `/setup` Run (AC13, added at the first-green gate on 2026-12-12).**
   `runSetupSteps` in `src/tui/setup-run.ts` treats a step with
   `diagnostic: true` that exits non-zero (job `failed`) the way it treats a
   failed optional step: it prints `✗ <cli> (…)` and the run goes on. The
   finished line adds `diagnostics that reported findings: <cli, …>`. Three
   cases are unchanged:
   - a diagnostic step that cannot start still stops the run;
   - a killed diagnostic step still cancels it;
   - every non-diagnostic required step still stops it.

   New tests go in a new file, `src/tui/setup-run.test.ts`, so that
   `src/tui/setup-modal.test.ts` stays unedited (AC9). The stale header comment
   of `src/commands/setup-guide.ts` ("never runs a command", "hands the prompt to
   an external agent") is corrected in the same task.

## Steps

1. Red tests (T5): `setupRun.test.ts` covers steps, argv, script text and a run of
   the generated script under `/bin/sh` with a fake keryx in a temp dir:
   - all pass;
   - a non-diagnostic step fails;
   - a diagnostic step fails;
   - Init with an existing `.metaproject/index.md`.

   Also `ProjectMenu.dom.test.tsx` for sections, entries and what a click starts,
   and the `projectCommands.test.ts` update.
2. Implementation (T6): steps 1–5 of the approach.
3. Quick checks (T7): `bunx tsc --noEmit` in `apps/desktop`. No local test suites
   (operator rule).
4. CI (T8): push and read Desktop Check and CI on the PR.
5. Review (T9): `review-orchestrator` rounds until clean.
6. Operator check in Keryx Desktop (T10), judged AC12.

## State × event matrix

The surface is the Run menu, its runner and the terminal tab a Setup entry opens.

| state \ event | choose a Setup entry | a non-diagnostic step fails | a diagnostic step fails | every step passes | choose another entry while one runs |
|---|---|---|---|---|---|
| browser dev mode (no Tauri) | error toast "Needs the Keryx app" with the command line; no tab (AC7) | — | — | — | — |
| window's keryx not started | error toast "keryx has not started"; no tab (AC7) | — | — | — | — |
| idle | one new tab `Setup · <Tab>` opens and is shown (AC3) | — | — | — | — |
| Init chosen, `.metaproject/index.md` exists | tab prints the refusal, runs no keryx step, exits 2; toast `Setup · Init failed` (AC6) | — | — | — | — |
| running | — | later steps do not run; tab prints the step and its exit code; toast `Setup · <Tab> failed` with that code (AC4) | tab prints the exit; the next step runs (AC5) | tab prints `✓ <Tab>: n steps done`; toast `Setup · <Tab> finished` (AC3, AC5) | a second tab starts; no lock, as today (no change, out of scope) |

Leaving the window while a run is going is not reached by this change: the tab's
process and exit handling are the existing ones.

## Risks

- **Splitting `setup-guide.ts`.** Every importer has to keep compiling, and
  `keryx setup` output has to stay identical. AC9 pins it with the existing
  tests, unedited.
- **Fake-keryx script test.** It runs `/bin/sh` in CI on macOS (Desktop Check)
  and needs a temp dir. Bun's test runner can spawn it. If it cannot,
  `setupScript` is still covered by text assertions, and the run behaviour moves
  to the operator check.
- **Longer menu.** About 20 entries. The menu scrolls (`max-height` 420px), and
  the Setup section goes first so the main entries are visible without scrolling.
