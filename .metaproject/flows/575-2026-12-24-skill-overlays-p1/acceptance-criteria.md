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

- AC1: `skills_catalog` lists a project skill from `.metaproject/project-skills/<module>/<name>/` with its module as category and `source: "project"`, and `skill_load` returns its SKILL.md by name and by path; a name that also exists in the bundled tree loads the bundled one; a symlink or path that leaves `project-skills` is not read [verify: exec `bun test src/harness/tool/metaproject-adapter.test.ts src/harness/tool/metaproject-adapter-containment.test.ts src/harness/tool/metaproject-operations.test.ts`]
- AC2: After a hand edit of a bundled skill, `installGdskills` replaces the file, saves the edited version under `.metaproject/data/gdskills/skill-backups/` without overwriting an earlier backup, and warns with the backup path and where project additions belong; an unedited skill of an earlier recorded version is replaced with no backup and no warning · sensitive: revert [verify: exec `bun test src/gdskills/install-skill-backups.test.ts`]
- AC3: On the first run without a record, differing skill files are backed up and reported in one line that does not call them edited; when a backup cannot be written the warning says so · sensitive: failure-scenario [verify: exec `bun test src/gdskills/install-skill-backups.test.ts`]
- AC4: `keryx review reviewers`, text and `--json`, reports for every project reviewer its origin, `copyState` (`local`, `unmodified`, `modified`) and `accepted: null`; an edit of an imported reviewer turns it `modified`, and `keryx skills verify` updating the header does not [verify: exec `bun test src/review/reviewers.test.ts src/gdskills/copy-state.test.ts`]
- AC5: `keryx skills overlay install --from <dir>` installs every reviewer, other skill, non-Markdown text file and project rule of an overlay in either supported layout with one command and no `--only`, and writes `.metaproject/project-skills/overlay.json`; a second run changes nothing [verify: exec `bun test src/gdskills/overlay.test.ts`]
- AC6: `keryx skills overlay update` replaces unmodified packages and rules, removes those the source dropped, keeps every locally edited or local one and reports it as `modified`, `orphaned` or `local`; `--force` replaces modified and local ones · sensitive: mutation [verify: exec `bun test src/gdskills/overlay.test.ts`]
- AC7: An overlay package named like a bundled skill is refused with and without `--force` [verify: exec `bun test src/gdskills/overlay.test.ts`]
- AC8: Install and update work from a git repository with `--ref` and `--path`, record the commit and leave no temporary clone; a clone that fails, a missing ref, or a URL with embedded credentials exits non-zero, changes no project file and prints no credential · sensitive: failure-scenario [verify: exec `bun test src/gdskills/overlay-source.test.ts`]
- AC9: A package with a prompt-injection finding is withheld whole, the others are installed, and the command exits 1; a destination that leaves the project through a symlink refuses the run with nothing written · sensitive: failure-scenario [verify: exec `bun test src/gdskills/overlay.test.ts`]
- AC10: The CLI help and `docs/docs/cli-reference.md` describe `skills overlay install` and `update`, the kept-local rules and the new reviewer fields [verify: judged]
- AC11: On a temporary project the built working tree runs the whole path through the CLI: install an overlay, list its reviewer in `review reviewers`, edit it, update, see it kept and reported [verify: judged]
- AC12: Type check and lint pass [verify: exec `bun run typecheck && bun run lint`]
