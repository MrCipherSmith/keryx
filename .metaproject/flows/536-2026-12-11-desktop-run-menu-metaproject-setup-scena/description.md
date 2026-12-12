# Desktop Run menu: Metaproject setup scenarios (Init, Refresh, Repair) and frequent setup commands

Status: formalized (flow-orchestrator Phase 1, 2026-12-11)
Source: operator request in a Claude Code desktop session (origin `human-request`)

## Problem

Keryx Desktop has a **Run** menu in the title bar (PR #1239,
`apps/desktop/src/project/ProjectMenu.tsx`). It starts `keryx init`,
`keryx update` and six wiki maintenance commands as their own terminal tab, plus
the Wiki enrich dialog. Preparing a Metaproject takes more than that: the setup
guide that `keryx setup` prints and the shell's `/setup` modal shows
(`src/commands/setup-guide.ts`, flow 468) lists three scenarios, each a
sequence of keryx commands:

- **Init**, from scratch: `init --yes`, `gdgraph build`, `standard validate`, `security policy validate`.
- **Refresh**, after a pull: `update --skip-runtime --yes`, `sync --apply`, wiki index, check-links and validate, `standard validate`.
- **Repair**, partial or stale: `standard doctor`, `status`, `modules status`, `update --skip-runtime --yes`, `sync --apply`, then the wiki, memory, flow, Standard and security gates.

None of these sequences can be started from Desktop, and neither can the single
commands an operator reaches for most (`gdgraph build`, `sync --apply`,
`doctor`, `standard doctor`, `status`). Today the operator types them into a
terminal one by one, or asks the agent to.

## Expected Outcome

- The Run menu gets a **Setup** section with **Init**, **Refresh** and
  **Repair**. Each entry runs the required steps of that scenario, in order, in
  one terminal tab. The steps come from the same source as `keryx setup` and
  `/setup`, so the three surfaces cannot drift.
- Each step prints a header line in the tab. A failing step stops the run, and
  the tab and toast say which step failed with which exit code. The exception is
  a diagnostic read (Repair's `standard doctor`, `status`, `modules status`):
  its non-zero exit reports findings, and the run goes on.
- Init does not run over an existing `.metaproject` (init rewrites the
  scaffold). It says to use Refresh or Repair instead.
- The menu also gets the frequent single commands: **Graph build** and **Sync**
  in the Project group, and a new **Check** group with **Status**, **Doctor** and
  **Standard doctor**.
- Added at the first-green gate (operator, 2026-12-12): the shell's `/setup` Run
  (`src/tui/setup-run.ts`) uses the same `diagnostic` flag, so a Repair run in
  keryx shell no longer stops at `keryx standard doctor` when doctor finds
  something (AC13).

## Outcome criteria

- not measured — Desktop records no usage of menu entries. The operator judges
  the result in a live Desktop session (AC12).

## Out of Scope

- Optional steps of a scenario, and any step with a `<placeholder>` (`keryx integrate <editor>`, `keryx modules enable <name>`).
- A Desktop dialog that mirrors `/setup` (step list, per-step Run, copy agent prompt). The operator picked the menu approach (2026-12-11).
- Changing what `keryx init`, `update`, `sync` or the gates do, or the text of `keryx setup` and the `/setup` agent prompt.
- Running a scenario through the agent instead of a terminal tab.
- Stopping a second menu command while one is still running. The existing menu has no lock either.
- SSH projects: the menu already passes the local keryx path to a remote tab. That limitation is unchanged here.
