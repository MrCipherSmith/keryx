# Implementation Plan

Status: accepted

## Approach

One new chat extension method returns the book and the sessions; the Desktop composer reads it when the popup opens and
filters it locally while the owner types. Requests come from the pending list Desktop already reads for its status
panel; picking one asks that panel to open its existing detail dialog.

## Steps

1. `src/acp/profile.ts`, `src/acp/server.ts`: `_keryx/assistant/address_book` in the assistant profile only; the flag off
   answers `{ enabled: false, projects: [], sessions: [] }`; sessions by id, project and source, never a name.
2. `apps/desktop/src/assistant/addressBook.ts`: parse the answer and build the three sections.
3. `useAssistantChat.loadAddressBook`, `Composer` (`mentionSource` prop: the popup, keyboard, click, listbox roles),
   `AssistantChat`, `AssistantView` and `AssistantStatus` (`focusRequest` opens a request's detail).
4. Tests: server wire test, pure module test, DOM tests in `AssistantChat.dom.test.tsx`; ADR-0005 Verification, CHANGELOG.

## Risks

- A request's summary and a session's name are other processes' text: they are drawn as React text only, and a session's
  name is never sent over the new method.
- The popup must not hold keys when it shows nothing: the matches list is empty then, so Enter still sends.
