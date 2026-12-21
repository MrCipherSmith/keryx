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

- AC1: `_keryx/assistant/address_book` returns the stored book and the live sessions by id, project and source (never a name) with the flag on, `{ enabled: false, projects: [], sessions: [] }` with it off, and is unknown in the shell profile; it is listed among the assistant profile's extensions. [verify: exec `bun test src/acp/assistant-address-book-method.server.test.ts src/acp/assistant-profile.test.ts`]
- AC2: The popup sections are built in order Projects, Waiting on you, Running; projects filter by handle or name; a session shows its project's handle; a malformed answer is read as nothing. [verify: exec `bun test apps/desktop/src/assistant/addressBook.test.ts`]
- AC3: In the assistant chat, `@` opens the listbox; Up/Down, Enter, Tab, Esc and a click work; a project or session inserts `@handle `; a request opens its detail and the `@query` leaves the text; the popup stays closed with the flag off, with an older keryx and with an empty result, and Enter then still sends. [verify: exec `bun test apps/desktop/src/assistant/AssistantChat.dom.test.tsx`]
- AC4: `bunx tsc --noEmit -p .` and `bunx tsc --noEmit` in apps/desktop are clean, and `bun run scenarios:assistant` passes. [verify: judged]
- AC5: ADR-0005 Verification lists slice 3's tests and what was not verified live, and CHANGELOG `[Unreleased]` has one line. [verify: judged]
