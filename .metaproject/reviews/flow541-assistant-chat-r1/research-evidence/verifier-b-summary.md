# Verification Report: flow541-assistant-chat-r1, batch B (Desktop)

Verifier: `review-verifier`. Head `170188e42`, base `2fb767a16`. Mode: annotate. None of the 13 findings was raised by this verifier.
The worktree was not edited, staged or stashed. Its `git status --short` line count was 9 before and after, and HEAD is unchanged.
All scratch files are under `/private/tmp/claude-502/s/906515792823/scratchpad/verifier-b/`.

## Method mix
- execution: 12 (F-003, F-006, F-007, F-008, F-009, F-010, F-011, F-012, F-018, F-019, F-020, F-021)
- site-check: 1 (F-005)
- reasoning (capped to unverifiable): 0
- not checked: 0

Verdicts: 12 confirmed, 0 refuted, 1 unverifiable.

## Harnesses and commands

1. **Baseline:** `cd apps/desktop && bun test src/assistant/AssistantChat.dom.test.tsx` gave 13 pass, 0 fail, 54 expect() calls.
2. **TS takeover harness:** `verifier-b/ts/verify.dom.test.tsx`. It is lines 1-264 of `AssistantChat.dom.test.tsx` (the `FakeAssistant` host/keryx fake, with imports rewritten to absolute worktree paths) plus 5 scratch tests. `node_modules` is symlinked to `apps/desktop/node_modules`. The tests assert the defect state, so a pass means the finding reproduced.
   - Command: `cd verifier-b/ts && bun test ./verify.dom.test.tsx` gave 5 pass, 0 fail.
   - Output lines:
     - `VERIFY-REPLAY forwards after takeover: [{"label":"project-1","project":"/dev/beta","text":"run the tests"},{"label":"project-2","project":"/dev/beta","text":"run the tests"}]`
     - `VERIFY-REPLAY answers keryx got: [{"jsonrpc":"2.0","id":"100","result":{"opened":true,"sessionId":"p-9"}}]`
     - `VERIFY-ATTACH-WINDOW forwards: [{"label":"project-2",...,"text":"once"},{"label":"project-2",...,"text":"once"}]`
     - `VERIFY-F012 answers: [{"jsonrpc":"2.0","id":"100","result":{"outcome":{"outcome":"cancelled"}}}] pending left: 0 overlay: true` (line between attach and snapshot)
     - `VERIFY-F012b answers: [...cancelled...] pending left: 0 overlay: false` (line after the snapshot, before the initialize reply)
     - Control: the same permission request sent after ready raised a card and produced 0 answers.
3. **Rust harness:** an APFS clone (`cp -c -R`) of `apps/desktop/src-tauri` (with its `target`), plus `dist` and the bundle resources (`src/gdskills/{contracts,bundled}`, five `src/gdgraph/*.ts` files and `node_modules/web-tree-sitter/tree-sitter.wasm`), placed in `verifier-b/rs/`. A `#[cfg(test)] mod verify_b` was appended to the scratch copies of `assistant_chat.rs` and `projects.rs` only.
   - Command: `cargo test --offline --lib verify_b -- --nocapture` gave 5 passed, 0 failed, 409 filtered out (build 27.67 s).
   - Output lines:
     - `VERIFY-REPLAY snapshot handed to new owner = ["{...\"method\":\"_keryx/assistant/send_to_project\"...\"text\":\"run the tests\"}}"]`
     - `VERIFY-REPLAY delivery ids = 1, 2` / `second take = DeliveryRequest { id: 2, text: "run the tests", new_session: false }`
     - `VERIFY-ATTACH owner at emit = Some("project-2"), snapshot = [<the line>]`
     - `VERIFY-F018 outcome to keryx = {"opened":false,"reason":"timeout: the project's session did not take the text within 45 s; nothing was sent"}` / `late report accepted = false` / `closed-after-take outcome = {"opened":false,"reason":"closed: ... nothing was sent"}`
     - `VERIFY-F020 pending after cancel = []; delivery still takeable = Some(DeliveryRequest { id: 1, text: "stopped prompt", new_session: false })`
     - `VERIFY-F019 label_of(/dev/alpha, except owner project-1) = None`
4. **Settings harness:** `verifier-b/ts/verify-settings.dom.test.tsx`. It is lines 1-155 of `AssistantSettings.dom.test.tsx` (`fakeCli`) plus 4 scratch tests.
   - Command: `bun test ./verify-settings.dom.test.tsx` gave 4 pass, 0 fail.
   - Output lines:
     - `VERIFY-F010 {"saveDisabledTopicOnly":true,"calls":[["setChat",-100222,[11,12]]],"stored":{...,"topicName":"Ops"},"topicValue":"","placeholder":"Default","helpNearTopic":"The forum topic the assistant writes in. Blank: the default, <hostname> assistant."}`
     - `VERIFY-F010-deadline {...,"help":"How long a session waits for the assistant. Default: 120, at most 3600.","value":"","saved":600}`
     - `VERIFY-F011-rights {"sent":{"version":1,"breaker":{"consecutive":3,"flood":20},...,"classes":{"project-write":"never","project-shell":"never"},...},"after":{... no publish ..., "breaker":{"consecutive":3,"flood":20},"revision":6}}`
     - `VERIFY-F011-telegram {"calls":[["setChat",-100222,[11,12]]],"stored":[11,12]}`
5. **F-003 script:** `bun run verifier-b/ts/f003.ts` runs the real `rightsDraft.ts` and `src/assistant/rights.ts`:
   - `/Users/me/work/api/` gave key `/Users/me/work/api/` and effective right `suggest-only`.
   - `~/work/api` gave `suggest-only`.
   - The control, `/Users/me/work/api`, gave `never`.
6. **F-011 real writer:** `VERIFY_TMP=verifier-b/ts/tmp bun run verifier-b/ts/f011-writer.ts` calls `replaceRightsFile` on a temp directory. The stale write was accepted at revision 3: the final file has `project-shell: never` and has lost `publish: never`.
7. **F-021 fixture:** `verifier-b/ts/f021.fixture.tsx` is lines 1-224 of `test/terminal-run-delivery.fixture.tsx` (the real `useAcpSession` over Tauri IPC mocks) plus a scratch main.
   - Command: `bun ./f021.fixture.tsx refusals` exited 0.
   - Output lines:
     - `VERIFY-F021 report to host: {"sessionId":"s1"} | session/prompt sent while /compact unanswered: 1 | /compact still unanswered: true`
     - `VERIFY-F021 project shows: "This session is already running a turn. Edit your message to retry once it finishes."`
8. **Site searches** (`keryx ctx rg`): `lib.rs` assistant command list (154-159, no withdraw); `dev/bridge.ts` pending/leaveLine/nextDelivery/withdraw sites (613, 700, 727, 730, 737; no withdraw); `src/acp/server.ts:1047-1058`; `AssistantChat.tsx:70`; `App.tsx:1064-1065`; `AppShell.tsx:300, 362-366`; `rights-write.ts` has no normalization.

## Refuted
None.

## Confirmed
- **F-003**: A typed key is stored verbatim and matched exactly (harness 5). A trailing slash or `~` leaves the request at the all-projects level.
- **F-006, F-007, F-008, F-009**: One takeover/replay path, tested once (harnesses 2 and 3).
  - The in-flight `send_to_project` is forwarded a second time by the attaching view, and keryx gets a single answer.
  - The host queues a second delivery with the same text.
  - F-006's attach-window path also reproduces: the line is handled live and again from the snapshot.
- **F-010**: A cleared topic is never sent, while the field reads as the default. A cleared deadline shows the default help while 600 is saved (harness 4).
- **F-011**: Neither the rights save nor `setChat` is conditional. The stale document and stale user list overwrite the other editor's change. This holds in the fake and in the real `rights-write.ts` (harnesses 4 and 6).
- **F-012**: A permission request arriving after attach and before `l.sessionId` is set is answered `cancelled`, and keryx accepts that answer (harness 2).
- **F-018**: A delivery the view has already taken is answered to keryx as "nothing was sent" on timeout or close, and the view's late report is refused (harness 3). The view side was site-read in `useAssistantDeliveries.ts:57-66`.
- **F-019**: `label_of` excludes the owner, so for the owner's own project it returns None, and `switch_project_view` takes the `add_view` branch (harness 3 plus a site read).
- **F-020**: `$/cancel_request` clears the pending line but leaves the queued delivery takeable. There is no withdraw command in `lib.rs` or the bridge (harness 3 plus site).
- **F-021**: The delivery reports success while `/compact` holds the session, and the prompt then fails as a busy bubble (harness 7).

## Unverifiable
- **F-005**: Every named site exists: the owner window switch, `bring_to_front` hiding the previous view, cards gated on React `visible`, and no attention state on the rail Assistant button. Showing that the chat webview is really hidden with the card stranded needs a native Tauri run with two webviews. Execution was unavailable, so this is a site-check only.

## Successor questions (prose, not claims)
1. **F-012, attach-before-snapshot ordering.** The request is answered `cancelled`, and the same line also sits in the start snapshot. After the load, the replay raises a card for a request keryx has already had answered. Answering that card would send a second response for the same id.
   - Is that orphan-card path pinned or wanted?
   - Does any test build a request arriving in the attach-to-initialize window, in either ordering? The existing AC9 handoff test covers only a request present before the takeover.
2. **F-021.** keryx's session-busy refusal of `session/prompt` while `_keryx/command /compact` holds the slot is the fixture's scripted answer here (the existing FE-W1-003 scenario assumes the same). It is not a live keryx. Does any keryx-side test (`src/acp/server.ts`) pin that `session/prompt` is refused while a `/compact` command runs?
3. **F-005.** This needs a native two-webview run (or a Tauri e2e) to observe the hidden owner view and a stranded card. Neither the browser dev bridge (which returns open-failed) nor these unit harnesses can show it.
4. **Takeover tests.** No existing test hands over an in-flight `send_to_project`, nor a delivery that was taken and then timed out (F-006..F-009, F-018). The scratch tests above show the shapes such tests would need.
