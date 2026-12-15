---
Title: Module src/ctx
Version: 1.1.3
Type: component
Status: accepted
Summary: "The `src/ctx` module provides the gdctx routing guard: a pre-execution hook layer that intercepts shell commands from AI coding harnesses and redirects token-heavy operations through `keryx ctx`. It also generates orientation context for agent awareness."
---

# Module src/ctx

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:c9039ae87d8a3712d0545322645bbc7d4ee9630452c55d7bd68ebcdedf6f6681

## Summary

`src/ctx` groups 11 file(s). Depends on `src/lib`. Exposes 20 public symbol(s).

## Overview

`src/ctx` owns the gdctx routing guard and the orientation block that agent harnesses receive at turn start. The guard is a pre-execution hook: `classifyCommand` refuses raw `rg`/`grep`, `cat`/`head`/`tail`, `find`, recursive `ls`, `sed`/`awk` that print file content, and routine `git diff`/`log`/`show`, and names the `keryx ctx` form to use instead. The orientation half injects a bounded Metaproject excerpt, a graph summary and the wiki index, so the agent sees the routing before it starts broad search.

## How it works

The guard path has three layers, and orientation is a separate path beside them.

1. **Classifier** (`hook-classify.ts`). `classifyCommand(command)` is harness-agnostic. It returns early when an escape marker is present. Otherwise it walks each pipeline stage, skips env assignments and the wrappers in `LEADING_SKIP` (`sudo`, `env`, `time` and others), and matches the first token against `ROUTES` and `GIT_ROUTABLE`. Git subcommands that `isGitReadonlyAllowed` accepts, such as `git status` and `git diff --stat`, pass unrouted. `buildBlockMessage` writes the refusal text. The escape marker `# keryx:raw <reason>` allows a raw command only when the `#` sits outside quotes (`escapeReasonOf`).

2. **Runtime registry** (`runtimes.ts`). `CTX_RUNTIMES` maps `HARNESS_ADAPTERS` from `src/integrations` over their `ctx-guard` surfaces. The per-harness facts (install path, payload codec, native search tools, confidence) stay on the surfaces in `src/integrations/surfaces.ts`, not in this module. Each `CtxRuntime` parses the payload with `parseCommand`, builds block and allow actions through the adapter's decision codec, and carries either `merge`/`strip`/`validate` for a JSON settings file or `customInstall`/`customUninstall` for a non-JSON artifact. Managed JSON groups carry the `ctx-agent-hooks` sentinel, so uninstall removes only the keryx entry. Harnesses with no scriptable pre-exec gate are listed in `UNSUPPORTED_RUNTIMES`.

3. **Entry points**. `hook.ts` (`runCtxHook`) is the process a harness runs for `keryx ctx hook <runtime>`. It reads stdin under a 2-second deadline (`STDIN_DEADLINE_MS`) and allows anything it cannot classify. The one exception is a payload that names the runtime's own native search tool, which is refused with `nativeSearchMessage`. `hook-install.ts` (`installRuntimeHook`, `uninstallRuntimeHook`) reads the existing settings of a JSON runtime before writing, so `describeExistingGuard` can report an upgraded matcher, and then delegates to `installIntegration` and `uninstallIntegration` on the `ctx-guard` surface.

Orientation has its own path. `orient.ts` (`buildOrientation`) returns an empty string unless `offersIndexTools` reports that the project has indexes. Otherwise it gathers `metaprojectIndexContext`, `graphContext`, `wikiContext` and `worktreeAgentLines` in parallel. `orient-runtimes.ts` registers the injection per harness (`ORIENT_RUNTIMES`, with `CLAUDE_ORIENT`, `CODEX_ORIENT` and `CURSOR_ORIENT`). `assembly.ts` is a separate helper that this path does not call: `assembleContext` selects candidates within item and token caps, and `assembleAndRecordContext` writes a metadata-only trace under `.metaproject/context-operations/traces`. Its callers are in `src/sac`.

## Key concepts

### CtxRuntime

The interface each harness adapter fills in: `id`, `label`, `confidence`, `groupShape`, `groupKey`, `nativeSearchTools`, `parseCommand`, `block`, `allow` and `locate`, plus optional `merge`/`strip`/`validate` for a JSON settings file or `customInstall`/`customUninstall` for a non-JSON artifact.

### HookClassification

The classifier result: `block` (whether to refuse), `matched` (the command family, such as `rg`), `suggestion` (the `keryx ctx` form), and `escapeReason`, which is set when an escape marker allowed a raw command.

### Confidence

`verified` when the harness contract comes from first-party docs, `experimental` when it comes from community docs. An experimental install prints a warning.

### Escape marker

`# keryx:raw <reason>` appended to a Bash command, outside quotes. `classifyCommand` returns `block: false` with the reason in `escapeReason`. For exit-code harnesses the allow action echoes the reason on stderr; harnesses that answer through stdout JSON get no note.

### Sentinel

`CTX_HOOK_SENTINEL` (also exported as `MANAGED_KEY`) marks the managed group in a JSON settings file. Install replaces only that group and uninstall removes only that group.

### Orientation block

The Markdown that `buildOrientation` returns: the linked-worktree lines when the checkout is a linked worktree, the project-root Metaproject excerpt, the graph summary and the wiki index. The excerpt is orientation, not an enforced gate. The full `.metaproject/index.md` stays the routing source.

## Main flows

### Hook intercept

When an agent runs `rg pattern src/` under Claude Code:

1. The harness runs `keryx ctx hook claude` (`CTX_HOOK_COMMAND`) before the Bash tool.
2. `runCtxHook` resolves the runtime with `getRuntime`, defaulting to `claude`, and reads the payload from stdin.
3. `runtime.parseCommand`, the payload codec of the Claude surface, extracts the command string. If the payload is not a shell call, `runCtxHook` checks it against the runtime's native search tools and otherwise returns without output.
4. `classifyCommand` matches `rg` in `ROUTES` and returns `block: true`, `matched: "rg"` and `suggestion: 'keryx ctx rg "<pattern>" [path]'`.
5. `runtime.block` builds the refusal with `buildBlockMessage` and the adapter's decision codec. `emit` writes the action to stdout or stderr and sets `process.exitCode`. The harness then refuses the tool call and shows the message.

### Hook install

`installRuntimeHook(projectRoot, runtime)` reads the existing settings file, for JSON runtimes only, and records any stale matcher through `describeExistingGuard`. It then calls `installIntegration` with the `ctx-guard` surface. The write touches only the managed group, so re-running install is safe. `uninstallRuntimeHook` removes the same group, throws when the settings owner refuses the change, and returns whether anything was removed.

### Orientation at turn start

`buildOrientation(cwd)` gathers four parts in parallel:

1. `metaprojectIndexContext` reads `.metaproject/index.md` from `cwd` only. It does not search parent directories. `boundedIndexExcerpt` keeps the sections Purpose, Intent Router, Enabled Modules and Agent Operating Model, up to 60 lines and 3,200 characters, and appends a note that points to the full file.
2. `graphContext` reads the graph summary at `data/gdgraph/artifacts/summary.md` and keeps the Top Modules table, up to 12 rows. Its freshness line counts uncommitted code files from `gitStatusPorcelain` (`git status --porcelain=v1`). A failed git call is reported as unknown, never as a clean tree. `checkGraphStaleness` from `src/gdgraph` adds a note when the recorded build is stale or cannot be checked.
3. `wikiContext` reads the wiki index, keeps the lines between the `keryx:wiki-index` markers, drops empty type sections, and stops after 40 lines.
4. `worktreeAgentLines` adds the worktree root and the index to read first, when the checkout is a linked worktree.

The parts are joined into one Markdown block. The function returns an empty string unless `offersIndexTools` reports indexes for the project, so no index advice reaches a session that cannot use it.

---

<!-- keryx:reference:begin v=1 hash=a9980b76da569479347f1da3ff46b8b09365243704b18b0d5849b5d22485738d -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `Settings`
- `Confidence`
- `GroupShape`
- `CtxRuntime` (interface)
- `preToolUseMatcher` (function)
- `describeExistingGuard` (function)
- `nativeSearchMessage` (function)
- `CTX_RUNTIMES`
- `CLAUDE_RUNTIME`
- `CODEX_RUNTIME`
- `CURSOR_RUNTIME`
- `WINDSURF_RUNTIME`
- `ANTIGRAVITY_RUNTIME`
- `OPENCODE_RUNTIME`
- `UNSUPPORTED_RUNTIMES`
- `runtimeIds` (function)
- `getRuntime` (function)
- `resolveRuntimes` (function)
- `CTX_HOOK_SENTINEL`
- `MANAGED_KEY`

### Key files

- `src/ctx/runtimes.ts` - imported by 15, imports 2
- `src/ctx/orient.ts` - imported by 6, imports 4
- `src/ctx/hook-install.ts` - imported by 6, imports 3
- `src/ctx/orient-runtimes.ts` - imported by 6, imports 1
- `src/ctx/hook-classify.ts` - imported by 6, imports 0
- `src/ctx/assembly.ts` - imported by 5, imports 0

### Depends on

- `src/integrations` - 4 import(s)
- `src/lib` - 3 import(s)
- `src/gdgraph` - 1 import(s)

### Depended on by

- `src/commands` - 14 import(s)
- `src/sac` - 2 import(s)
- `src/gdgraph` - 1 import(s)
- `src/session` - 1 import(s)
- `src/wiki` - 1 import(s)

### Dependency basis

- Production imports only: 16 import(s) from test file(s) (e.g. `src/commands/routing-entrypoint-lifecycle.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 27
- Cross-module imports: 8
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)

## Changelog

- 1.1.3 - Reference refreshed from the code graph (1675e433).
- 1.1.2 - Reference refreshed from the code graph (4e80355f).
- **1.1.1** - Reference refreshed from the code graph (5886c474).
- **1.1.0** - Documented bounded project-root Metaproject bootstrap orientation, root-only discovery, truncation, and the no-index compatibility path.
- **1.0.0** - Prose sections enriched by gdwiki agent: Overview, How it works, Key concepts, Main flows written from key-file reads.
- **0.1.0** - Generated by `keryx wiki collect`. Prose sections are drafts for the gdwiki enrich workflow.
