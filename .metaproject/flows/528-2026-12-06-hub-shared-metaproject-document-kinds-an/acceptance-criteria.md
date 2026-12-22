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

- AC1: `keryx hub import` uploads Markdown under the fixed roots as kinds `memory`, `rule`, `skill` and `decision` in addition to `wiki` and `spec`, and a changed existing document of a new kind becomes a pending proposal while the stored document keeps its content and version (package AC-16). [verify: exec `bun test src/hub/connector.test.ts`]
- AC2: Import keeps its guarantees for every kind: a symlink, a path escaping the checkout, a document over 1 MiB and more than 10000 documents are refused, uploads go in batches of at most 500 documents, and nothing under `.metaproject/data`, `.metaproject/flows`, `.metaproject/reviews`, `.metaproject/core` or `.metaproject/runtime` is uploaded. [verify: exec `bun test src/hub/connector.test.ts`]
- AC3: A document of any kind, `wiki` and `spec` included, with a secret finding is not sent to the Hub and is reported by path without the matched value; the remaining documents of the same import are uploaded (package AC-17). [verify: exec `bun test src/hub/connector.test.ts src/commands/hub-import-scan.test.ts`]
- AC4: Import without a secret scanner, and a scanner that throws for a document, upload nothing unscanned: the first refuses before any network request, the second withholds that document with reason `scan-failed`. [verify: exec `bun test src/hub/connector.test.ts`]
- AC5: Context sync and the watch mode deliver documents of the new kinds to a second checkout's cache, and a later change arrives as an incremental response with a higher revision that merges without a full snapshot (package AC-18). [verify: exec `bun test src/hub/connector.test.ts src/hub/context-watch.test.ts`]
- AC6: A Hub state that holds only `wiki` and `spec` documents loads, serves context and accepts a re-import unchanged, and a decision page already stored as `wiki` keeps that kind on re-import instead of failing with `kind-conflict`. [verify: exec `bun test src/hub/server.test.ts`]
- AC7: The Hub rejects an unknown document kind on import and the client cache rejects one in a context response. [verify: exec `bun test src/hub/server.test.ts src/hub/context-watch.test.ts`]
- AC8: The Hub MCP document tools, the `.metaproject/index.md` Hub pointer, `keryx hub --help` and the Hub web context view name and label all six kinds; the web bundle is current. [verify: exec `bun scripts/build-hub-web.ts --check`]
- AC9: Specification section 8 of `docs/requirements/hub-session-sync/` records the kind-to-root mapping and the exclusions, with the `Version` line bumped in every changed package file. [verify: judged]
- AC10: `bun run typecheck` passes. [verify: exec `bun run typecheck`]
