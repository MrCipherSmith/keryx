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

- AC1: Discovery lists only folders holding `.metaproject/index.md` from the registry, Desktop's stored list, the remote session registry and configured roots (two levels, no dot-folders or node_modules); one folder named two ways is one entry; a clash gives every member a parent-qualified handle; an alias in projects.json wins; a folder that does not answer keeps its last entry marked stale and is probed once. [verify: exec `bun test src/assistant/address-book.test.ts`]
- AC2: With `KERYX_ASSISTANT_ADDRESS_BOOK=1` the daemon writes the book and rebuilds it when a source file changes; with the flag off it writes none. [verify: exec `bun test src/assistant/process.test.ts src/assistant/address-book.test.ts`]
- AC3: `keryx assistant projects` builds a missing book, `--refresh` rebuilds it, `--json` prints it, a corrupt book exits 1 naming `--refresh`, and `projects` is in `GROUP_SUBCOMMANDS`. [verify: exec `bun test src/commands/assistant.test.ts`]
- AC4: With the flag on, the chat stores Desktop's list and `projects_list` shows each listed project's handle and filters by it; with the flag off neither happens. [verify: exec `bun test src/acp/assistant-tools.test.ts`]
- AC5: The `address-book` assistant scenario passes: Desktop's list reaches the daemon's book on its own and the chat lists `@alpha`, `@one/app`, `@two/app`. [verify: exec `bun test test/scenarios/assistant/address-book.scenario.test.ts`]
- AC6: `bunx tsc --noEmit -p .` is clean, `bun run scenarios:assistant` passes, and ADR-0005, the CLI reference and CHANGELOG `[Unreleased]` describe the slice. [verify: judged]
