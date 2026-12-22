---
Title: Module src/harness/external/codec
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/external/codec` maps each shipped external agent (`codex-cli`, `claude-cli`, `antigravity-cli`) to its codec and fails closed on unknown ids; it exposes `EXTERNAL_CODECS`, `getExternalCodec`, and `externalCodecIds` and depends on `src/harness/external`."
---
```markdown
---
Title: Module src/harness/external/codec
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/external/codec` maps each shipped external agent (`codex-cli`, `claude-cli`, `antigravity-cli`) to its codec and fails closed on unknown ids; it exposes `EXTERNAL_CODECS`, `getExternalCodec`, and `externalCodecIds` and depends on `src/harness/external`."
---

# Module src/harness/external/codec

## Summary

`src/harness/external/codec` is the code half of the external agent runtime: it holds the argv builders, stream parsers and failure classifiers for `codex-cli`, `claude-cli` and `antigravity-cli`, and a fail-closed lookup over them. Agent metadata lives elsewhere, in `src/harness/external/registry.ts`.

## Overview

`src/harness/external/codec` holds the per-CLI half of the external agent runtime: for each shipped CLI (`codex-cli`, `claude-cli`, `antigravity-cli`, `grok-build`) it builds the argv, parses the output stream and classifies failures. Its lookup `getExternalCodec` returns `undefined` for any id it does not know, so callers refuse the dispatch instead of falling back to another agent's codec. Agent metadata lives in `src/harness/external/registry.ts`.

## How it works

`index.ts` is the entry point and does no work on import. `EXTERNAL_CODECS` is the array `[codexCliCodec, claudeCliCodec, antigravityCliCodec, grokBuildCodec]`, in registry order. `getExternalCodec(agentId)` finds the codec whose `id` matches, and `externalCodecIds()` maps the array to ids.

Each per-CLI file exports one `ExternalAgentCodec` object (typed in `src/harness/external/types.ts`) with an `id`, a `buildArgv`, a line or event parser and a `classifyFailure`. The argv and parser functions are pure: they spawn nothing and read no file. `claude-cli.ts` and `codex-cli.ts` are tested offline against recorded transcripts under `fixtures/external/`.

- `claude-cli.ts` builds `claude -p` argv. The tool roster is an allow-list: `CLAUDE_ALLOWED_TOOLS` is `Read`, `Grep` and `Glob`, and `CLAUDE_WRITE_TOOLS` adds `Edit` and `Write` for `worktree-write`. The argv order matters, because variadic flags such as `--tools` would absorb a prompt placed after them. `buildClaudeArgv` sends a positional prompt, `buildClaudeStreamingArgv` sends none and takes input as JSON lines from `encodeClaudeStdinMessage`, and `buildClaudeResumeArgv` uses `--resume`. The file omits `--permission-mode plan`.
- `codex-cli.ts` builds `codex exec` argv. `CODEX_SANDBOX_MODES` maps `worktree-write` to `workspace-write`, and write runs add `CODEX_WRITE_CONFINEMENT_FLAGS`. `buildCodexResumeArgv` resumes a thread. The codec treats a top-level `error` event as a non-terminal `retry`.
- `antigravity-cli.ts` builds `agy -p` argv with `--output-format stream-json` and folds `step_update` events onto the canonical `ExternalEvent` stream. It never emits `--dangerously-skip-permissions`.
- `grok-build.ts` builds `grok -p` argv with `--output-format stream-json`. A `worktree-write` run adds `--allow Edit --allow Write`. The file states that no flag that skips or auto-approves permissions is emitted on any path.

Callers in this repository are `src/harness/external/runtime.ts` (for non-ACP entries), `src/tui/external-delivery.ts`, and `src/acp/child-channel-adapters.ts`. The registry tests and `supervise.test.ts` also import the lookup.

## Key concepts

### External codec

One object per external CLI, with an `id` and the three functions above. It is typed as `ExternalAgentCodec` in `src/harness/external/types.ts`.

### Codec registry

`EXTERNAL_CODECS` is the exported, enumerable table of shipped codecs. Callers list agents from it rather than guessing.

### Codec identifier

Lookup uses `codec.id`, which matches the agent id in the registry. `externalCodecIds()` lists the ids, and `getExternalCodec` resolves one from an id.

### Fail-closed lookup

An id with no codec returns `undefined`, and there is no default. The caller treats that as a fact, that keryx cannot drive this agent, and refuses the dispatch with that reason.

### Canonical event stream

Each vendor stream is mapped onto the shared `ExternalEvent` set, so downstream reducers need no vendor-specific code.

## Main flows

1. **Resolve a codec for a dispatch.** A caller holding an agent id calls `getExternalCodec(id)`. If the result is `undefined`, the dispatch is refused. Otherwise the caller uses the codec's argv builder, parser and classifier.
2. **Translate a sandbox mode for codex.** For a `worktree-write` codex run, `codex-cli.ts` maps the keryx term through `CODEX_SANDBOX_MODES` to `workspace-write` before argv is built. The codex CLI rejects the keryx term, so the translation is required.
3. **Enumerate codecs.** A caller that needs the list of agents calls `externalCodecIds()`, which maps `EXTERNAL_CODECS` to ids in registry order.

## Reference

### Public API

- `EXTERNAL_CODECS` - collection of available external codec definitions
- `getExternalCodec(identifier)` - retrieves a codec by identifier
- `externalCodecIds()` - returns the list of available codec identifiers

### Key files

| File | Description |
|------|-------------|
| `src/harness/external/codec/index.ts` | Entry point; imports 3, imported by 3 |
| `src/harness/external/codec/claude-cli.ts` | Claude CLI codec implementation; imports 1, imported by 5 |
| `src/harness/external/codec/codex-cli.ts` | Codex CLI codec implementation; imports 1, imported by 4 |
| `src/harness/external/codec/claude-cli.test.ts` | Tests for Claude CLI codec; imports 2 |
| `src/harness/external/codec/codex-cli.test.ts` | Tests for Codex CLI codec; imports 2 |

### Dependencies

- `src/harness/external` (5 imports)

### Consumers

- `src/harness/external` (6 imports)
- `src/tui` (2 imports)

## Related pages

- [Wiki Index](../index.md)
- [Module src/harness/external](src-harness-external.md)
- [Module src/tui](src-tui.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
```
