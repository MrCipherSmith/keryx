# Skill overlays P1: runtime gaps and whole-overlay install

Source: docs/decisions/skill-overlays/ADR-0001-project-skill-overlays.md, phase P1 (D3, D9, D10).

## Problem

A project can add its own reviewers and rules (an overlay), but the runtime does not fully support them:

- `skills_catalog` and `skill_load` in `keryx shell` see only `.metaproject/skills/gdskills/`; project skills are invisible to the agent there.
- `keryx update` replaces a hand-edited bundled skill without a word, while an edited stack rule is backed up and reported.
- `keryx review reviewers` compares the origin file with the hash recorded at import, but does not say whether the installed copy itself was edited.
- A whole overlay cannot be installed or updated with one command. `keryx skills import` takes skills and `--rules` separately, needs `--only` for reviewers, does not copy files outside `templates/`, never removes anything, and cannot read a git repository.

## Expected Outcome

- The shell lists and loads a project skill.
- An edited bundled skill survives `keryx update` as a backup with a warning.
- `keryx review reviewers` reports the origin and the state of the installed copy of every project reviewer.
- A project without a Hub gets a whole overlay with one command and updates it with another; local edits are never overwritten silently.

## Outcome criteria

- Phase P4 of the ADR replaces the setup script of the one real overlay with these two commands; that is where the benefit is judged.

## Out of Scope

- Everything that needs the Hub: overlay revisions, update requests, acceptance, sync delivery (P2, P3).
- The lowest-Keryx-version requirement and per-package reference declarations (P3).
- Migrating the existing external overlay (P4), Desktop (P5), removal of per-agent copies (P6).
- Any way for an overlay to replace a bundled skill (ADR D1).
