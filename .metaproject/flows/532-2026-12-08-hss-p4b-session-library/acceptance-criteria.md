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

- AC1: A principal sees in the session library of a project exactly the synced sessions the Hub lists for them (own and `project`-visible), each with title, owner, visibility, origin machine and synced time, and can load further pages while the Hub reports more. [verify: exec `bun run --cwd apps/hub-web test -- tests/session-library.case.tsx`]
- AC2: Opening a listed session shows its transcript from the Hub archive, read-only: no composer and no control that changes history; tool calls, tool results, withheld output, compaction summaries and a line of unknown shape are each shown, and further archive pages load on request. [verify: exec `bun run --cwd apps/hub-web test -- tests/session-library-transcript.case.tsx`]
- AC3: Only the owner is offered the visibility control and delete; changing visibility and deleting call the Hub routes, show the new state in the open session and in the list, and a session the page shows to a non-owner has neither control. [verify: exec `bun run --cwd apps/hub-web test -- tests/session-library.case.tsx`]
- AC4: Failure scenarios of the library are visible and lose nothing already shown: first load failed with retry, next page failed with the loaded rows kept, a session that is missing or not shared (404), a deleted session opened by its owner (410 with the deletion time and cause), a refused visibility change or delete with the previous state kept, and a reply lost in transit followed by a re-read. [verify: exec `bun run --cwd apps/hub-web test -- tests/session-library.case.tsx tests/session-library-transcript.case.tsx` · sensitive: failure-scenario]
- AC5: Private by default is enforced by the Hub on the path the web client uses (session cookie, Hub origin, the client's request headers): another signed-in person cannot list, read, read the archive or context of, change the visibility of, or delete a private session, and gets the same answer as for a session that does not exist; after the owner shares it the other person can read it and still cannot change or delete it; after it is made private again they cannot read it. [verify: exec `bun test src/hub/session-sync/web-library.http.test.ts`]
- AC6: A synced session whose live share has ended, and whose live shell is no longer in the Hub's live list, is still listed and its archive is still readable through the library routes. [verify: exec `bun test src/hub/session-sync/web-library.http.test.ts`]
- AC7: The web application states who can read synced history: the data access panel and the library page say that it is stored without application-level encryption, that a private session is read only by its owner, that a project-visible one is read by everyone who can open the project including shared tokens and agents, and that whoever runs the Hub can read all of it; the Hub-side test pins each of these facts against the routes. [verify: exec `bun run --cwd apps/hub-web test -- tests/data-access.case.tsx && bun test src/hub/data-access-statement.test.ts`]
- AC8: The library writes nothing of a session to `localStorage`, `sessionStorage`, IndexedDB or the Cache API, and the service worker still answers no request under `/hub/`. [verify: exec `bun run --cwd apps/hub-web test -- tests/session-library-storage.case.tsx && bun test src/hub/web-pwa.test.ts`]
- AC9: At 375 px and 320 px width the library list, an open transcript, the visibility control and delete with its confirmation are usable: no horizontal scroll of the page, and every control of the library is at least the touch size P4a set. [verify: judged]
- AC10: English and Russian catalogs hold the same keys for every new text, and the generated web bundle in `src/hub/web-assets.generated.ts` matches the sources. [verify: exec `bun run --cwd apps/hub-web test -- tests/localization.case.ts && bun scripts/build-hub-web.ts --check`]
