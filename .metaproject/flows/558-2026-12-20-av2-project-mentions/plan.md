# Implementation Plan

Status: accepted

## Approach

Resolution in code, in the chat server's prompt path, with the stored book the daemon writes (flow 557). The model
gets facts in keryx's words, never a guess; the decision to open a session stays with the operator through the
existing confirmation-card mechanism, which applies in every permission mode.

## Steps

1. `src/assistant/mentions.ts`: find, resolve, and phrase the note.
2. `src/acp/assistant-address-book.ts`: fold the book into the tools' project rows.
3. `src/acp/assistant-tools.ts`: `@handle` in `resolveProject`, `handle`/`addressBook` in `projects_list`, the
   new-session confirmation card on `project_session_send` (token pattern shared with `project_request_answer`).
4. `src/acp/server.ts`: wire the rows and the note (operator prompts only; an unknown handle rebuilds the book at most
   every 30 s).
5. Tests: unit, a server wire test, the `project-mention` scenario; ADR-0005, CHANGELOG, scenario README.

## Risks

- A handle in a forwarded or quoted text is resolved too: the note only informs, and any send still needs the
  existing approval or the card.
- A session name could carry instructions: the note names sessions by id and source only.
