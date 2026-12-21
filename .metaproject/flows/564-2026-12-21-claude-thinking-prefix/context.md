# Context

- Rules: https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks and the pages `change-tools-or-instructions`, `fix-bound-to-a-different-conversation`, read 2026-12-21.
- Within one turn `system` and `tools` are fixed (`src/commands/agent.ts`); they change on a model switch, a bus join, the opening of a slate and the wrap-up without tools. Earlier messages change in `src/session/prune.ts`, `src/session/working-memory.ts`, `src/session/observation-pack.ts` and compaction.
- Why in the adapter: it is the one place that sees the request as sent, so one check covers every cause, also a later one.
