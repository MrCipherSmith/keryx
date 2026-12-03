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

- AC1: Settings → Projects and the Manage Projects command in the title-bar project menu open the same project list, including when there is no project open. [verify: judged]
- AC2: The list shows a local project and SSH projects at the same path as separate entries with their host and open status. Each entry opens the intended project or its settings. [verify: judged]
- AC3: Renaming a project updates the management list, sidebar and project menu after reopening Desktop. The project address remains the same. [verify: judged]
- AC4: Removing a closed project removes its entry from the management list, sidebar and recents after restart. Re-adding the folder makes existing session history available again. [verify: judged]
- AC5: Cancelling the close confirmation for a project with active work leaves the project listed and running. A confirmed removal affects only the selected project. [verify: judged]
- AC6: A disconnected SSH project can be renamed and removed from the saved list. An unsuccessful open keeps the entry and offers retry. [verify: judged]
