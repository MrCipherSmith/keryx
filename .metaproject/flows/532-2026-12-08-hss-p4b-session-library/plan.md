# Implementation Plan

Status: fixed for freeze

## Approach

A new project tab "Session library" in the Hub web application reads the P1 routes directly. No Hub
route, storage or authorization code changes. Three lanes with disjoint files run in parallel:

- Lane A (Hub test, `src/hub/session-sync/`): prove through the browser path (session cookie, Hub
  origin, the headers the web client sends) what the page relies on: private by default, 404 for
  another person, owner-only visibility and delete, and storage that outlives a live share.
- Lane B (web feature, `apps/hub-web`): the library list, the read-only transcript, the owner's
  visibility control and delete, navigation, texts, styles.
- Lane C (data access statement, `apps/hub-web/src/app/data-access.tsx`, `common.*.ts`, one Hub
  pin test): who can read synced history.

Rejected alternatives:

- A section inside the existing "Sessions" tab. That tab is the live remote-session workspace with
  its own collapsed rail and composer; a stored, read-only list inside it would inherit controls
  that do not apply and make the 375 px layout carry two lists.
- A Hub route that returns a rendered transcript. The archive route already returns the stored
  lines in pages; a second representation would be a second place to get visibility wrong.
- A link from a live shell to its stored copy. The live-shell summary has no session identifier.

## Decisions where the specification is silent

1. Place and address: tab `library` after `sessions`; the open session is `?project=<id>&view=library&synced=<hubSessionId>`. A separate parameter, so a live `session` id is never read as a stored one.
2. Who sees the tab: every principal that can open the project. A shared sign-in sees the `project` sessions and one sentence that own sessions need a personal sign-in.
3. List: pages of 50 through `limit` and `cursor`, "Show more" while `nextCursor` is present. A row shows title (or a placeholder when empty), owner label, visibility, origin machine label, synced time, and branch with short commit. Own sessions are marked "yours". Order is the Hub's.
4. Transcript: archive pages of 200 lines from `fromSeq`, "Show more" while `hasMore`. Roles are labelled; a tool call shows its name with arguments folded; a tool result is folded; `outputWithheld` shows a fixed sentence that the full output stayed on the origin machine; a compaction line is labelled as a summary. A line that is not in the known shape is shown as folded JSON text, never dropped silently. While `uploadComplete` is false a notice says the upload is still in progress.
5. Visibility control (owner only): two choices, "Only me" and "Project". Moving to "Project" asks for confirmation in place and names who will be able to read; moving back to "Only me" is immediate.
6. Delete (owner only): confirmation in place that says the Hub copy is removed, the local session stays, sync stops for it and this cannot be undone. After success the page returns to the list.
7. The owner is `session.ownerId === principal.id`. A non-owner sees no control. A refusal the Hub still returns (`not-owner`, `not-found`, `session-deleted`) is shown as its own message.
8. A deleted session opened by its owner (410 with tombstone) shows when and by whom (owner or retention) it was deleted. Anyone else gets "not found or not shared with you".
9. Nothing of a session is written to `localStorage`, `sessionStorage`, IndexedDB or the Cache API; data lives in the in-memory query cache and is dropped on sign-out with the client scope.
10. Statement of AC-26 (web part): four sentences are appended to the data access panel (what is stored and that it is not encrypted by the application; who reads `private` and `project` sessions, agents and shared tokens included; that whoever runs the Hub reads all of it). The library page repeats the short form above the list.

## State × event matrix

List

| state \ event | project change | retry | show more | unmount |
|---|---|---|---|---|
| loading | request of the old project is dropped (query key holds the project) | — | — | no write after unmount |
| loaded | list of the new project; no row of the old one | — | next page appended; the control is busy; rows keep their place | — |
| empty | empty text; for a shared sign-in the sentence of decision 2 | — | — | — |
| first load failed | error of the old project does not follow | re-fetch; error stays until success | — | — |
| next page failed | — | loaded rows stay; error beside the control; retry asks the same cursor | same | — |

Open session

| state \ event | other session chosen / back | visibility change | delete | retry | show more |
|---|---|---|---|---|---|
| loading | stale reply dropped | controls absent | controls absent | — | — |
| loaded, owner | — | control busy; on success the new value shows here and in the list; on refusal the old value stays and the error is beside the control | confirm → busy → list without the row; on refusal stay with the error | — | next archive page appended |
| loaded, not owner | — | no control | no control | — | same |
| missing (404) | — | — | — | re-fetch | — |
| deleted (410, owner) | — | no control | no control | — | — |
| first load failed | error does not follow | — | — | re-fetch | — |
| archive page failed | — | unaffected | unaffected | lines already shown stay; retry asks the same `fromSeq` | same |
| reply lost (network) on visibility or delete | — | the control is released, the error says the result is unknown, the session is re-read | same; the list is re-read | — | — |

## Steps

1. Lane A, B, C tests first (red), then implementation (green); one worker per lane.
2. Rebuild `src/hub/web-assets.generated.ts`; run the web client's lint, tests and the build check.
3. Extend the mobile browser test with the library at 375 and 320 px and run it.
4. Documentation of the web application (`apps/hub-web/README.md`, `CONTRACTS.md`, user docs that list the Hub web pages) and the delivery state in the requirements package.
5. Review of the full diff, fix round, independent delta review.

## Risks

- `src/hub/web-assets.generated.ts` conflicts with any other phase that touches `apps/hub-web`; resolved by rebuilding.
- The archive of a long session is large; the page loads it page by page and never all at once.
- A line can hold very long text; folded blocks and wrapping keep 320 px usable.
- The data access panel has a Hub-side pin test that fails on purpose when its sentences and the Hub's behaviour diverge.
