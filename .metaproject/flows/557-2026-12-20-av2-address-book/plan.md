# Implementation Plan

Status: done

## Approach

One module, `src/assistant/address-book.ts`, with no ACP code: discovery, handles, the stored files and a refresher.
The daemon starts the refresher behind the flag; the chat server stores Desktop's list and reads the stored handles; the
CLI reads or rebuilds the stored book. `projects_list` gains `handle`, so no new tool touches PR #1672's capability
inventory. Owner settings live in their own `projects.json`, because `config.json` refuses unknown keys in older keryx.

## Steps

1. ADR-0005 with the design questions answered as proposals (reported to the parent session).
2. `address-book.ts` and its unit tests.
3. Daemon hook (`runAssistant`), server hook (store Desktop's list, handles to the tools), `projects_list` handle.
4. `keryx assistant projects`, `GROUP_SUBCOMMANDS`, help, CLI reference, CHANGELOG.
5. Assistant scenario `address-book`.

## Risks

- The owner may answer the design questions differently; slice 1 changes before it merges.
- Conflicts with PR #1672 in `src/commands/assistant.ts`, `group-subcommands.ts`, `cli-reference.md` and CHANGELOG: one-line, resolved on rebase.
