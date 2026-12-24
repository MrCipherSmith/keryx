# ADR-0001: Project Skill Overlays — Add-Only, Hub-Managed, One Set in the Metaproject

**Status**: Proposed 2026-12-23

**Scope**: project skills under `.metaproject/project-skills/`, project rules under `.metaproject/rules/project/`, the Hub document store and its proposals (`src/hub/`), Hub context sync into a checkout, the skill tools of `keryx shell`, `keryx update`, and every path that installs skills for a specific agent.

Facts below were read on `main` at `b449fcb58` and checked again at `2dae1450e`.

---

## Context

Keryx bundles 72 skills (`src/gdskills/bundled/skills/`: core 1, orchestration 7, planning 13, platform 4, quality 18, review 29) and copies them into each project on `keryx init` and `keryx update`. Project-specific knowledge reaches agents through two separate mechanisms:

| Mechanism | What it carries | Who consumes it |
|---|---|---|
| Project reviewers: a project skill in module `review` (`src/gdskills/project-reviewers.ts`) | A reviewer with `metadata.paths`, `metadata.flags`, `metadata.stack_requires` | `review-orchestrator`, through `keryx review reviewers --json`, dispatched by absolute `skill_path` |
| Project context: `rules/project/` and `references.json` | Rules a worker must read | `flow-orchestrator`, through `keryx skills resolve-context --for test\|implement`; the worker's reply is checked for citing them |

Together they form an **overlay**: content a project adds on top of the bundled set. One real overlay is maintained outside this repository today, and it shows the cost of the missing tooling:

- It is installed by hand into every clone and worktree, because `.metaproject/` is not committed there.
- Drift runs three ways — overlay against the project's own docs, overlay against the Keryx release, installed copy against the overlay — and is tracked by an 1,800-line script and manual baselines.
- Its entry skills are 150–250 lines of contract and routing; its reviewers are 140–190 lines, about half of them pointers into project docs.

Measurements on the rules-ab bench point the same way: restating general engineering knowledge in a skill adds noise without recall, while project decisions in table form move the numbers. The value is in the project-specific part, so that is the part to make easy to author, review and distribute.

What already exists:

- The Hub stores documents of kind `skill` and `rule`, imported from `.metaproject/skills`, `.metaproject/project-skills` and `.metaproject/rules` (`src/hub/document-kinds.ts`). Only `.md` (and `.mdc` for rules) is imported.
- A changed document on import becomes a `Proposal` with status `pending`, a base version and a reason; a human accepts or rejects it (`src/hub/domain.ts`). Accepting overwrites the document's content and bumps its version, so earlier content is not kept.
- Hub sync writes documents to a per-project cache and maintains a pointer block in `.metaproject/index.md`. It does not install anything into `project-skills`, which is the only place `keryx review reviewers` looks.
- `keryx skills import` records an origin and a hash for a project skill and refuses a name that collides with a bundled skill unless forced.
- The Hub can create managed work that a machine executes; the Hub itself runs no agent.

Gaps found:

- The skill tools of `keryx shell` (`skills_catalog`, `skill_load`) are confined to `.metaproject/skills/gdskills/`; project skills are invisible to them.
- `keryx update` overwrites a bundled skill unconditionally. A hand-edited stack rule is backed up with a warning; a hand-edited skill is not.
- Skills are also written per agent: a `claude` install target (`.claude/skills`, `.claude/rules`), a global sync into the home folders of four other agents (`src/gdskills/sync.ts`), and per-runtime exports. Each is a second copy that can diverge, and a globally installed definition can shadow a project one of the same name.

## Decision

### D1. Overlays add; they never replace

An overlay may add project reviewers and project context for bundled workers. It may not replace a bundled skill. The contract a worker returns, the base reviewer set and the mandatory reviewers (`CORE_MANDATORY_REVIEWER_IDS`) stay Keryx's. A Hub-delivered overlay cannot use the forced import that overrides a bundled name.

### D2. One overlay format, whatever its origin

An overlay is a set of project skill packages (`.metaproject/project-skills/<module>/<name>/`) and project rules (`.metaproject/rules/project/`). A package written by hand, imported from a folder, or delivered by the Hub has the same layout and goes through the same import code, with its origin and hash recorded.

### D3. One owner per project: the Hub or git

A team runs its own Hub instance inside its own perimeter. A project without a Hub keeps working from files alone: an overlay kept in a folder or in a repository of its own is installed and updated as a whole with one command, on top of the existing import of a single skill by path or URL. When a project is bound to a Hub, the binding records who owns the overlay:

- **Hub-owned.** The accepted revision in the Hub is the team's overlay, and sync installs it (D6). Packages that came from the Hub are kept out of git; skills that exist only locally may stay tracked.
- **Git-owned.** The repository is the source. The Hub shows the overlay of the default branch and its history, read-only: no update requests, no install. Today a Hub import sends whatever the importing checkout has at `HEAD` and records that commit; for a git-owned project the import of overlay files is accepted only from a commit on the default branch.

There is no mixed mode. Moving a hand-made overlay into a Hub is one import of the existing folder, with no conversion step.

D4–D6 describe a Hub-owned project.

### D4. Local wins; an update request is an explicit act

An overlay skill on a machine is in one of these states:

| State | Meaning |
|---|---|
| accepted | Installed from the Hub and unchanged |
| modified | Installed from the Hub and changed locally |
| rejected | Modified, and the request for that change was rejected |
| orphaned | Modified, and the package no longer exists in the Hub |
| local | Never came from the Hub |

Sync never overwrites a modified skill and never touches a local one. It reports how many skills differ; it does not raise anything by itself. A person sends an update request with an explicit command, the way a push is explicit, and the Hub import no longer creates requests for overlay files on its own.

A modified skill runs on its own machine, and the review report and `keryx review reviewers` mark it as not accepted. Work that the Hub creates for the team uses the accepted revision, never a machine's local changes.

A rejected skill stays as it is on that machine and keeps being reported until the person sends a new request or resets it; one command restores the accepted version. A request whose base is no longer the current revision cannot be accepted and has to be sent again from the current one.

### D5. The Hub keeps overlay revisions and shows diffs

The overlay has a revision number. An update request is a set of file changes against one revision, across as many packages and rules as the change needs, and it is accepted whole or not at all. The existing single-document proposal stays for wiki, spec, memory and decision documents.

A request is accepted by a principal with the `reviewer` or `operator` role, and never by its own author. Every accepted revision is kept, with who accepted it and from which request. The diff shown is against the revision the author started from. The Hub shows the history of the overlay and of each skill in it.

### D6. Sync installs the accepted revision

Sync installs the accepted revision into `project-skills` and `rules/project` through the import path of D2. It never installs anything that was not accepted. Before the first install from a Hub a machine asks its user once; after that sync installs without asking and reports which skills changed. A package travels as a unit, including files that are not Markdown (report templates, schemas).

- **What came from the Hub.** Each checkout keeps a list of the packages sync installed: name, revision, hash. This is what tells a Hub package from a local one and an unchanged one from a modified one.
- **Removal.** A package absent from the accepted revision is removed when it is unchanged locally, and becomes orphaned when it is not. A rename is a removal and an addition.
- **Compatibility.** A package states the lowest Keryx version it works with. A machine below it does not install that package and says so. After a Keryx update a machine checks the installed overlay against the current contracts and reports the result to the Hub, so a revision that a release broke is visible there.
- **References.** A package carries its own declarations of the documents its rules cite. `resolve-context` reads `references.json` together with these per-package files, so installing or removing a package never edits the project's own file. Every reader of the declarations goes through one loader (`loadReferences`), which is where the per-package files are added.

### D7. Building an overlay

Two ways, both ending in an update request (D4, D5):

- **By hand**, in the Hub, from a template for the role. The author fills in scope (paths, flags) and the project's decisions; the output contract comes from Keryx and is not editable.
- **By an agent**: a person picks the project sources (rules, agent instruction files, docs) and the Hub creates managed work that a machine executes.

Checks that block acceptance are the ones a machine can decide:

- A reviewer declares a path gate. A reviewer without one is dispatched on every slice of every round.
- The skill records the hash of each source it was built from. A changed source marks the skill stale.
- A reviewer's `SKILL.md` is at most 250 lines.
- A reviewer built by an agent has been run on the 10 most recent merged changes that match its path gate, or on all of them when there are fewer. The request lists what it found; the person accepting judges how much of that is noise. For a reviewer written by hand the same run is available on demand and does not block. Project context for workers has no such run.

Guidance that the templates carry and that nothing enforces: point at anchors in project docs and add a short check instead of copying them; do not restate general engineering knowledge.

The agent-built path is not scheduled by this ADR. It is decided separately, after P4, on what the migration shows.

### D8. One set in the metaproject

Agents reach skills through `AGENTS.md` / `CLAUDE.md` → `.metaproject/index.md`. The per-agent copies of skills are retired: the global sync into other agents' home folders, the `claude` install target, and per-runtime skill exports.

Before the copies are removed, a measurement on the local skill stand has to show that an agent without them reaches the right skill through `index.md` no less often than with them. The removal takes two releases: the first warns, the second removes.

One explicit command may write thin entry stubs for the orchestrators into an agent's own skills folder. A stub is a pointer into `.metaproject` and carries no content. Nothing writes stubs by default.

### D9. The shell sees project skills

`skills_catalog` and `skill_load` cover `.metaproject/project-skills/` as well as the bundled tree, with the same containment checks.

### D10. `keryx update` does not silently discard an edited bundled skill

A bundled skill that differs from every version Keryx installed is backed up and reported before it is replaced, the way an edited stack rule is. The message says where project additions belong.

### D11. Desktop shows overlay state

Keryx Desktop shows each overlay skill's state (D4) and its diff against the accepted version, and offers the two actions a machine has: send an update request, reset to accepted. Writing a skill, accepting a request and reading history stay in the Hub's web interface.

## Out of scope

- Extracting bundled workers into separately released packs.
- Storing shared skills outside the project (a user-level store or cache).
- Any way for an overlay to replace a bundled worker.
- The catalog of agent definitions (`src/gdskills/bundled/agents/`, project definitions in `.metaproject/agents/`) and its export into an agent's own folder. That export is opt-in (`keryx agents export`, or the `agents` surface of `keryx integrations install`), its source already lives in the metaproject, each written file is marked as managed and hash-checked, and no definition shares a name with a bundled skill. It stays as it is. Unlike a skill overlay, a project agent definition replaces a bundled one of the same name.

## Phases

| Phase | Change | Done when |
|---|---|---|
| P1 | Runtime gaps: D9 and D10; `keryx review reviewers` reports each project reviewer's origin and whether it is accepted; install and update of a whole overlay from a folder or repository (D3) | The shell lists and loads a project skill; an edited bundled skill survives `update` as a backup with a warning; a project without a Hub gets a whole overlay with one command and updates it with another |
| P2 | Overlay in the Hub (D2, D5): packages as a unit with non-Markdown files, overlay revisions, the multi-file update request, history and diff views, import of an existing local overlay | A hand-made overlay with a template and a schema reaches the Hub complete in one import; any accepted revision can be opened and compared with the one before it |
| P3 | Delivery (D3, D4, D6): ownership mode on the binding; sync installs the accepted revision and keeps the installed list; states, explicit request and reset; removal; the Keryx version requirement and the post-update check; per-package references | A second machine gets an accepted reviewer with no manual step and `review-orchestrator` dispatches it; a local edit is kept, reported, and reaches the Hub only when sent; a git-owned project is shown in the Hub and nothing is installed into it |
| P4 | Migrate the existing external overlay onto P1–P3 and retire its setup and drift scripts | See "Success and stop" |
| P5 | Desktop (D11) | A modified skill is visible in Desktop with its diff and can be sent or reset from there |
| P6 | One set (D8): the measurement, a release that warns, then removal of the global sync, the `claude` target and runtime exports; `doctor` reports and removes earlier installs | No Keryx command writes skill content outside `.metaproject`, and stubs appear only when asked for; a project upgraded from an older release has no leftover copies |

Not scheduled: the by-hand templates and editor and the agent-built path of D7. They get their own decision after P4.

P1 is independent and can ship first. P2 is Hub-only. P3 depends on P2. P4 depends on P3. P5 follows P4 and is built only if P4 succeeds. P6 is independent of P2–P5 but should follow P3, so that a team has a working delivery path before the per-agent copies go.

## Success and stop

The direction is judged on the one project that runs a real overlay today, at the end of P4.

It works when all three hold:

- A new clone of that project gets its reviewers with no manual step.
- The project's own setup and drift scripts are deleted.
- Review is unchanged: the same reviewers with the same file hashes are installed, and on 10 past changes the orchestrator assigns the same reviewers to the same files as before the migration. Reviewer content does not change in the migration, so this is checked exactly, without model runs.

It stops when, after the migration, a clone needs as many manual steps as before or the reviewer assignment differs. Then P5 and the D7 builder are not built, and what P1–P3 delivered is kept or reverted on its own merits.

## Consequences

- A team authors and reviews its overlay in one place, and a new clone gets it by syncing. A team that prefers its repository as that place chooses git ownership and uses the Hub as a viewer.
- The Hub gains a second kind of request beside the single-document proposal, and a revision store for overlays.
- A skill delivered by a Hub is still untrusted input: it passes the import security gate, and nothing unaccepted is installed. Acceptance is a role inside the team's own Hub.
- With D8, an agent that discovers skills only from its own folders no longer lists Keryx's skills by itself or offers them as commands, unless the stubs of D8 were installed; everything else goes through the route from `index.md`. `keryx init` and `keryx update` already install into `.metaproject` only (`installGdskills`); the agent's own folder is written only by `keryx skills install --target`, so a project that never ran the per-agent install sees no change. The shadowing of a project skill by a global copy of the same name goes away.
- The bundled set is untouched, so no review or implementation content changes and no bench gate applies to P1–P5. P6 has its own measurement (D8). P4 changes how a real project gets its reviewers and is measured on that project.

## Rejected alternatives

- **Extract bundled workers into packs first.** No user benefit until a second source of packs exists, and the cost is high: routing tables, contract registrations and tests name bundled skills.
- **Let an overlay replace a bundled worker.** Keryx could no longer vouch for the contract or the mandatory reviewer set.
- **Raise an update request automatically for every local difference.** An experiment on one machine would become noise for the whole team.
- **Hub and git both owning one project's overlay.** Two histories and two review paths for the same files, and a tree that sync keeps dirtying.
- **Hub overwrites local changes on sync.** Loses work in progress and hides who changed what; the owner chose local-wins with a reviewed request.
- **Keep per-agent sync and add the overlay to it.** Multiplies copies of content that changes often, which is the drift this ADR removes.
- **Hub as the only path.** A project without a Hub, and a team moving to one, both need the file-based path.
