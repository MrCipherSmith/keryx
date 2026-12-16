# Verification Report — flow 541 round 2, verifier A

Worktree /Users/Goodea/goodea/keryx-wt/assistant-chat-agent at 77c422b46, bun 1.4.2. Repro files are in /private/tmp/claude-502/s/906515792823/scratchpad/r2-verifier-a/. They use temp dirs only. No worktree file was edited, nothing touched the network, and no live Telegram was used.

## Method mix
- execution: 5
- site-check: 0 (site lines were read only to back up the executed checks)
- reasoning (capped to unverifiable): 0
- not checked: 0

## Refuted
None.

## Confirmed
- [F-006] The assistant chat's next session ignores a Settings save. `f006.test.ts` runs an in-process assistant-profile server. After `setAssistantConfigValue chat.model=y`, a new `session/new` still starts on `test/x`. In the control, an in-chat pick (`test/z`) does carry over to the next session.
- [F-020] A row is posted and answered under a raised live deadline. In `f020.test.ts` the session falls back at 300 ms and the row stays pending. `escalatePending` with a live deadline of 600000 then posts it and records `deadlineMs` 600000. An Allow press marks it answered by the operator. In the control, with no raise, the row is dropped and nothing is posted.
- [F-021] A stuck check is never remembered. In `f021.test.ts`, 5 calls with 2 hung paths start 10 checks. `f021-pool.ts` tests the pool claim: with 10 abandoned blocking `fs.promises` ops (FIFO opens), an unrelated `fs.promises.stat` times out after 1.5 s; with 9 it does not (hw.ncpu = 10). The FIFO open stands in for a dead mount.
- [F-028] A paused queue is reported as "sent when that turn ends". In `f028.test.ts`, Desktop answers `queued: true` into a paused queue, and `pendingQueueSend` returns null after the turn ends. The keryx note still says "it is sent when that turn ends". In the control, an unpaused queue drains.
- [F-037] A chat model choice loses its endpoint across a restart. In `f037.test.ts` the assistant profile saves only provider and model, so the restart builds deepseek with no baseUrl. The chat also ignores the shell's saved baseUrl when it uses the same provider. In the control, the shell profile keeps the URL.

## Unverifiable
None.

## Successor questions (prose only)
- F-021: only an open(FIFO) stand-in measured the pool limit. A hard-mounted network volume that stops answering was not tried.
