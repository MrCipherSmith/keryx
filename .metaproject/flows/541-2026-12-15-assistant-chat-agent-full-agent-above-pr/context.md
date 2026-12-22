# Context

Collected deterministically by `keryx flow init` at 2026-12-15T19:37:52.358Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.73] keryx-gdctx-gdgraph-routing-index-cost-not-measured-before-shipping (known-mistake/accepted) - known-mistakes/keryx-gdctx-routing-index-cost-not-measured-before-shipping.md
   A mandatory context-injection rule's per-read cost multiplies by every subsequent turn and every subagent dispatch. Measure the re-billed cost across a realistic turn count and subagent fan-out before setting a rule's default scope, not just its one-time size.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:context, orchestration, keryx-cli, subagent-dispatch, entity:hard-gate rule, transcript re-sending, subagent-context-assembly, orient-runtime
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-5) and docs/requirements/keryx-context-measurement/context-loading.md author=unknown confirmedBy=Measured in context-loading.md: 41,556→42,133 tokens across 4 turns with full index re-billing
2. [1.63] gdctx-redaction-ignores-trust-tag (known-mistake/accepted) - known-mistakes/gdctx-redaction-ignores-trust-tag.md
   A `SecuritySource` tag (`trusted-project`) can be threaded all the way to a redaction call and still have zero effect on the policy outcome if the resolver only branches on `category`. Verify a trust axis actually changes a decision before shipping the tag, not just that the tag is present in the type.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:security, redaction, policy-resolution, entity:resolveDecision, buildFinding, SecuritySource, policyFor, image-url policy
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-2) author=unknown confirmedBy=Reproduced this session via `keryx ctx read README.md --mode full`
3. [1.583] Theme switch repaints already-rendered chrome via old-slot value matching (lesson/accepted) - lessons/theme-switch-repaint.md
   `/theme` in the OpenTUI shell applied and persisted correctly on 0.2.66, but `applyTheme` (src/tui/shell-chrome.ts) only recolored the chrome's OWN surfaces (renderer background, sidebar border, docks, composer, `/`-menu). Every renderable painted EARLIER with `getTheme()` — transcript frames (user echoes, code-segment boxes, block bodies, side-worker boxes), tone-colored block headers (`theme.error`/`theme.tool`), dock/queue-dock buttons, sidebar panels — kept the old palette's hex in its `borderColor`/`backgroundColor`/`fg` props, so a dark→dark switch (groknight↔tokyonight) looked like "the theme did not apply". Fix: on every `applyTheme`, walk the renderable trees (transcript, docks, sidebarTop, menu, composer, header, footer) and rewrite any prop whose color equals an OLD theme slot hex to the NEW slot hex.
   claimType: lesson | confidence: high | version: 0.2.0
   scope: module:src/tui, entity:shell-chrome.ts
   provenance: source=manual link=unknown author=unknown confirmedBy=unknown
4. [1.553] A fix round needs its own review: three consecutive rounds each introduced a blocker (lesson/accepted) - lessons/a-fix-round-needs-its-own-review-three-consecutive-rounds-each-introduced-a-blocker.md
   On PR #215 (flow 127, project registry) three consecutive review-fix rounds each introduced a new blocker while closing the previous one. The defect was not in any single fix; it was in treating a fix as finished once it addressed the reported symptom.
   claimType: lesson | confidence: high | version: 0.5.0
   scope: module:core, entity:project-registry
   provenance: source=review rounds on PR #215 (flow 127), PR #216 (flow 128), PR #220 (flow 133) link=https://github.com/MrCipherSmith/keryx/pull/215 author=unknown confirmedBy=unknown
5. [1.53] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`

## Code Graph

- `.metaproject/data/gdgraph/artifacts/summary.md`
- `.metaproject/data/gdgraph/artifacts/module-map.json`

Use `keryx gdgraph affected <file>` for blast radius.

## Enabled Metaproject Modules

- gdgraph
- gdctx
- gdskills
- memory
- tasks
- health
- testing
- gdwiki
- security
- mcp

## Agent Findings

Code map collected 2026-12-15 by an Explore subagent on main at 2fb767a16. Paths are relative to the worktree root.

### Desktop chat today
- ACP client: `apps/desktop/src/acp/client.ts:32`.
- Wiring: `apps/desktop/src/session/useAcpSession.ts:177`. `acpStart` is at 931-958, the `initialize` capabilities at 964-983, and the `--profile` usage error becomes a noShell fatal at 950-954.
- Platform: `platform/commands.ts:45` (`acp_start`), `:64` (`acp_stop`), `:97` (`acp_send`).
- Rust: `src-tauri/src/bridge.rs`.
  - `acp_start` (335-363) runs **one process per webview label**. `acp_send` takes no channel.
  - `launch` (366-432) roots the process at the git toplevel (`fs::project_root`) and passes `acp --profile shell`.
  - SSH path: `ssh.rs:71`. Dev mirror: `dev/bridge.ts:504`.
- Project views: `projects.rs:525-555` (`add_view` registers a project webview), `:569` (`open_in_new_window`), `:988` (`project_switch`).
- Rendering: `App.tsx` `ProjectWindow`.
  - `<SessionView>` at 1003 is project-bound.
  - `Transcript` (`SessionView.tsx:587`), `Composer` (622), and `PermissionDialog` and `AskUserDialog` (`session/Approvals.tsx:155`, `:404`, mounted at App.tsx:1151/1159) can be reused.

### Sidebar and Settings
- Rail: `shell/AppShell.tsx`. The `View` union includes `"assistant"` (20-24). The Assistant button is at 361-365 with `<Icon name="bell">`, and Settings at 366-370.
- Palette: `shell/paletteNav.ts:59` (`icon: "bell"`, asserted at `paletteNav.test.ts:77`).
- `<AssistantView/>` is mounted at App.tsx:1052.
- `shell/SettingsView.tsx`: `SETTINGS_TABS` 42-49, panels via props 83-92, `panel()` 219-226. Call sites: App.tsx:1055 (project) and App.tsx:156 (welcome). `RoutingSettings` needs a project rpc; the Assistant tab must not.
- The existing Telegram settings components (`project/TelegramServeSettings.tsx`, `TelegramBotSettings.tsx`) are for the `keryx serve` bot, not the assistant's.
- `BrandMark` (`components/BrandMark.tsx`) wraps `assets/keryx-mark.png`.
- Every Tauri command needs a `case` in `dev/bridge.ts` (README 93-102) and in the fixtures that fake `invoke`.

### Core assistant
- Data dir: `keryxConfigDir()/assistant` (macOS `~/.local/share/keryx/assistant`), layout in `paths.ts:10-17`.
- `config.ts` defaults are at 20-27, and unknown keys are rejected.
- `telegram-config.ts`: own bot; `isAllowedPress` fails closed; the token file must not be readable by others.
- CLI write paths today: `telegram set-token` (stdin) and `set-chat` only (`commands/assistant.ts:195-214`).
- `process.ts`: `runAssistant` 189, `assistantStatus` 324, `startAssistant` 368, `stopAssistant` 409.
- The read-only Desktop view calls Rust `assistant_status` (`src-tauri/src/assistant.rs:34-37`), which runs the bundled `keryx assistant status --json`.
- CLI registration: `cli-registry.ts:91, 206, 716`, `lib/group-subcommands.ts:278-279`. `bun run docs:check` requires `docs/docs/cli-reference.md` rows.

### Tools and seams
- Projects: `lib/project-registry.ts:298`. Live sessions machine-wide: `assistant/session-feed.ts`.
- The bus is per project and omitted from the ACP shell roster (`acp/shell-roster.ts:33`). No ACP path messages another live session.
- ACP profiles: `acp/profile.ts:15-17`, resolved in `commands/acp.ts:504-575`.
- Root: `session/new` calls `resolveProjectRoot(cwd)` (`acp/session.ts:121,165`; `session/paths.ts:19-34`, which walks up to `.git`).
- The server accepts an injectable `buildShellRoster` (`server.ts:335`, used at 1101). `shellProfile` (`server.ts:455`) is checked 51 times.
- Approvals: `raceProjectedApproval` (`server.ts:1462-1494`).
  - Telegram bindings are gated by `KERYX_DESKTOP_TELEGRAM_PREVIEW=1`.
  - The assistant leg is `createAssistantSeam` (`server.ts:469`, `acp/assistant-leg.ts`), opt-in via `KERYX_ASSISTANT=1`.

### Tests and checks
- Desktop: `cd apps/desktop && bun test src`, `bun run build` (tsc), `cargo test` in `src-tauri`.
- Core: `bun test src/assistant/`, `src/acp/` (`test:core`), `bun run check:static`, `bun run docs:check`, and `test:guards` (config-dir readers and writers).
- Native coverage (`scripts/verify-native-coverage.ts --write`) covers in-session slash commands only.

### Hard points found
1. One ACP process per webview: the assistant needs its own channel or webview.
2. The Assistant item exists only in a project window's rail; the welcome screen has none.
3. The `~/.keryx` workspace and the decider's data dir are different trees. If `~` is a git repo, the root would bind to `~` unless pinned.
4. No existing tool messages or starts a session in another project.
5. An older keryx rejects an unknown profile and Desktop shows the noShell fatal.
6. There are two bots; the operator chose the assistant's bot.
7. Settings writes need new CLI verbs, Rust commands, bridge mirrors and fixtures; the token goes via stdin.
