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

- AC1: Against a fake OpenAI-compatible server, `keryx model probe <provider>/<model>` stores the measured effort levels and wire, cache mode, unknown-field quirk (source `measured`) and the `/models` window (source `reported`) in `model-profiles.json`, reports Chat Completions and Responses availability with cache reads for each, and stores no `api` value. [verify: exec `bun test src/commands/model-probe.test.ts src/commands/model.test.ts`]
- AC2: The probe stores no effort levels or wire when the server accepts a bogus effort value, refuses a provider without an OpenAI-compatible endpoint by name, refuses a private or metadata host unless the provider opts in, and writes nothing when the first chat request fails. [verify: exec `bun test src/commands/model-probe.test.ts src/commands/model.test.ts`]
- AC3: `keryx routing profile set` accepts the new profile fields (api, max output, compaction point, effort default and levels, cache mode, cache read and write ratios, quirks, and any field by path as JSON), stores them with source `operator`, and refuses a value the profile schema rejects without writing. [verify: exec `bun test src/commands/routing.test.ts`]
- AC4: `/status` in the readline shell and the TUI shows a `Model profile` row and, only when a probe-measurable field is unknown for an OpenAI-compatible provider, the `keryx model probe` suggestion; building the row makes no network call. [verify: exec `bun test src/tui/session-info.test.ts src/commands/model-probe-hint.test.ts`]
- AC5: The probe runs only from the explicit command: no shell, TUI, refresh or startup path imports or calls it. [verify: invariant `keryx ctx rg "runModelProbe" src --files-with-matches`]
- AC6: `bun run check:static` passes and the native command inventory is current. [verify: exec `bun run check:static && bun scripts/verify-native-coverage.ts --check`]
- AC7: One live probe on grok and one on another OpenAI-compatible provider are recorded in the flow journal with their results, or the journal says which could not run and why. [verify: judged]
