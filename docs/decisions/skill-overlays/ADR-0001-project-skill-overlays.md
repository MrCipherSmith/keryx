# ADR-0001: Project Skill Overlays — Add-Only, Hub-Managed, One Set in the Metaproject

**Status**: Proposed 2026-12-23

**Scope**: project skills under `.metaproject/project-skills/`, project rules under `.metaproject/rules/project/`, the Hub document store and its proposals (`src/hub/`), Hub context sync into a checkout, the skill tools of `keryx shell`, `keryx update`, and every path that installs skills for a specific agent.

Facts below were read on `main` at `b449fcb58`.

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

### D3. The Hub is the source of truth; the manual path stays

A team runs its own Hub instance inside its own perimeter. When a project is bound to a Hub, the accepted version there is the team's overlay. A project without a Hub keeps working from files alone. Moving a hand-made overlay into the Hub is one import of the existing folder: no conversion step.

### D4. Local wins; changes go up as update requests

Sync never overwrites an overlay file that was changed locally. The difference becomes an update request in the Hub. Until a person decides, that machine keeps running its local version and every other machine keeps the accepted one. A person in the Hub sees the version and the diff and accepts or rejects, as with a pull request.

### D5. The Hub keeps history and shows diffs

Every accepted version of a document is kept, with who accepted it and from which request. A request records the digest of its base, so the diff shown is against what the author started from. The Hub shows the history of a skill.

### D6. Accepted versions are installed, not only cached

Sync installs the accepted overlay into `project-skills` and `rules/project` through the import path of D2, in every bound checkout, whether or not git tracks `.metaproject/` there. Where git tracks it, the install is an ordinary diff that a person commits. A version that has not been accepted is never installed and never dispatched. A package travels as a unit, including files that are not Markdown (report templates, schemas).

### D7. Building an overlay

Two ways, both ending in an update request (D4):

- **By hand**, in the Hub, from a template for the role. The author fills in scope (paths, flags) and the project's decisions; the output contract comes from Keryx and is not editable.
- **By an agent**: a person picks the project sources (rules, agent instruction files, docs) and the Hub creates managed work that a machine executes.

Rules for a built skill, checked before it can be accepted:

- It points at anchors in project docs and adds a short check; it does not copy them.
- It records the hash of each source it was built from. A changed source marks the skill stale.
- A reviewer declares a path gate. A reviewer without one is dispatched on every slice of every round.
- It does not restate general engineering knowledge.
- A reviewer built by an agent is run first on the 10 most recent merged changes that match its path gate, and the request shows what it found and how much of it was noise. Without that run the request cannot be accepted. For a reviewer written by hand the same run is available on demand and does not block acceptance. Project context for workers has no such run.

### D8. One set in the metaproject

Agents reach skills through `AGENTS.md` / `CLAUDE.md` → `.metaproject/index.md`. The per-agent copies of skills are retired: the global sync into other agents' home folders, the `claude` install target, and per-runtime skill exports.

One explicit command may write thin entry stubs for the orchestrators into an agent's own skills folder. A stub is a pointer into `.metaproject` and carries no content. Nothing writes stubs by default.

### D9. The shell sees project skills

`skills_catalog` and `skill_load` cover `.metaproject/project-skills/` as well as the bundled tree, with the same containment checks.

### D10. `keryx update` does not silently discard an edited bundled skill

A bundled skill that differs from every version Keryx installed is backed up and reported before it is replaced, the way an edited stack rule is. The message says where project additions belong.

## Out of scope

- Extracting bundled workers into separately released packs.
- Storing shared skills outside the project (a user-level store or cache).
- Any way for an overlay to replace a bundled worker.
- The catalog of agent definitions (`src/gdskills/bundled/agents/`, project definitions in `.metaproject/agents/`) and its export into an agent's own folder. That export is opt-in (`keryx agents export`, or the `agents` surface of `keryx integrations install`), its source already lives in the metaproject, each written file is marked as managed and hash-checked, and no definition shares a name with a bundled skill. It stays as it is. Unlike a skill overlay, a project agent definition replaces a bundled one of the same name.

## Phases

| Phase | Change | Done when |
|---|---|---|
| P1 | Runtime gaps: D9 and D10; `keryx review reviewers` reports each project reviewer's origin and whether it is accepted | The shell lists and loads a project skill; an edited bundled skill survives `update` as a backup with a warning |
| P2 | Hub history (D5): stored versions, base digest on a request, a history and diff view for `skill` and `rule` documents | Any accepted version can be opened and compared with the one before it |
| P3 | Overlay as a unit (D2, D6): packages grouped in the Hub, non-Markdown files carried, import of an existing local overlay | A hand-made overlay with a template and a schema reaches the Hub complete in one import |
| P4 | Delivery (D3, D4, D6): sync installs accepted versions; local changes are kept and raised as update requests; unaccepted versions are never installed | A second machine gets an accepted reviewer with no manual step and `review-orchestrator` dispatches it; a local edit shows up in the Hub as a request and is not overwritten |
| P5 | Builder (D7): role templates and editor in the Hub; agent-built overlays as managed work; the acceptance checks; staleness by source hash; the trial run on past changes | An overlay built from a project's rules arrives as a request with its trial results, and cannot be accepted while a check fails |
| P6 | One set (D8): remove the global sync, the `claude` target and runtime exports; `doctor` reports and removes earlier installs | No Keryx command writes skill content outside `.metaproject`, and stubs appear only when asked for; a project upgraded from an older release has no leftover copies |
| P7 | Migrate the existing external overlay onto P1–P5 and retire its setup and drift scripts | That project's reviewers come from its Hub, with no per-clone setup |

P1 is independent and can ship first. P2 and P3 are Hub-only. P4 depends on P2 and P3. P5 depends on P4. P6 is independent of P2–P5 but should follow P4, so that a team has a working delivery path before the per-agent copies go.

## Consequences

- A team authors and reviews its overlay in one place, and a new clone gets it by syncing.
- A skill delivered by a Hub is still untrusted input: it passes the import security gate, and nothing unaccepted is installed. Acceptance is a role inside the team's own Hub.
- Proposals stop being the only record of a change; the Hub's store grows by one version per accepted change.
- With D8, an agent that discovers skills only from its own folders no longer lists Keryx's skills by itself or offers them as commands, unless the stubs of D8 were installed; everything else goes through the route from `index.md`. `keryx init` already installs into `.metaproject` only, so a project that never ran the per-agent install sees no change. The shadowing of a project skill by a global copy of the same name goes away.
- The bundled set is untouched, so no review or implementation content changes and no bench gate applies to P1–P6. P7 changes which reviewers a real project runs and is measured on that project.

## Rejected alternatives

- **Extract bundled workers into packs first.** No user benefit until a second source of packs exists, and the cost is high: routing tables, contract registrations and tests name bundled skills.
- **Let an overlay replace a bundled worker.** Keryx could no longer vouch for the contract or the mandatory reviewer set.
- **Hub overwrites local changes on sync.** Loses work in progress and hides who changed what; the owner chose local-wins with a reviewed request.
- **Keep per-agent sync and add the overlay to it.** Multiplies copies of content that changes often, which is the drift this ADR removes.
- **Hub as the only path.** A project without a Hub, and a team moving to one, both need the file-based path.
