# Assistant project address book in the daemon (slice 1)

Status: formalized
Source: owner request 2026-12-20, relayed by the assistant v2 parent session: when the assistant starts it finds the projects where keryx is initialized, does not study them, only fills its address book and keeps it in memory; projects are addressed from the chat as `@project`.

## Problem

The assistant can send to a project only by path, name or projectId, names are not unique, and the project list it knows
(the registry plus Desktop's list) lives in the chat process only while Desktop is connected. The daemon that hosts the
chat (ADR-0002) knows no projects of its own, and there is no short name to type after `@`.

## Expected Outcome

With `KERYX_ASSISTANT_ADDRESS_BOOK=1`, the assistant daemon keeps an address book of the keryx projects on the machine
(folders holding `.metaproject/index.md`, from the project registry, Desktop's stored list, the remote session registry
and optional configured roots), each with a unique `@handle`, in memory and in `<config>/assistant/address-book.json`.
It refreshes at start, when a source file changes and every 5 minutes. `keryx assistant projects [--refresh] [--json]`
prints it, and the chat's `projects_list` shows each project's handle. With the flag off nothing changes. Design and
decisions: `docs/decisions/assistant-v2/ADR-0005-project-address-book.md`.

## Outcome criteria

- not measured: slices 2 (`@project` in the chat) and 3 (the Desktop `@` popup) are what the owner uses; this slice is their source.

## Out of Scope

- Resolving `@project` in a prompt and routing to a session (slice 2).
- The Desktop `@` popup (slice 3).
- Starting the daemon when Desktop starts (proposed as a separate PR, ADR-0005 "Not decided here").
- Sending to a project only the session registry or a root names (slice 2 widens `projects_list` and the send together).
