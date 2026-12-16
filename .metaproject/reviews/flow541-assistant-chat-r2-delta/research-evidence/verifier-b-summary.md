# Verification Report (verifier b, flow 541 r2)

Worktree `/Users/Goodea/goodea/keryx-wt/assistant-chat-agent` at 77c422b46. All repros ran under
`/private/tmp/claude-502/s/906515792823/scratchpad/r2-verifier-b`. The worktree had the same `git status` entry count (13) before and after; the only files written in it are this summary and `verifications-b.json`.

## Method mix
- execution: 3
- site-check: 0 as a verdict method (the dev bridge half of F-015 was site-checked as supporting evidence)
- reasoning (capped to unverifiable): 0
- not checked: 0

## Confirmed
- F-001: `bun test ./f001.dom.test.ts` mounts the real Settings tab against keryx's real config writers on a temp dir. The chat switches the model to ollama/qwen after the tab loaded, then Settings changes only the model to sonnet. Settings sends one `configSet chat.model sonnet`, and the stored pair becomes ollama/sonnet while the tab shows anthropic. Without the switch (the control), the stored pair is anthropic/sonnet.
- F-015: A minimal crate built from `ChatInner` exactly as it is at HEAD (assistant_chat.rs lines 1-527) ran 3 tests, all passing. After `ended()`, and after `launched()`, the project view still takes the queued text, its waiter gets no answer, and `finish_send` returns None. In the control, `$/cancel_request` withdraws the text and answers `cancelled`. In the dev bridge, the stop, exit and launch paths never withdraw deliveries (site-check).
- F-027: Using the AssistantChat DOM harness with `session/new` held, the composer stays enabled during New chat. A message sent then goes to chat-1 and vanishes once chat-2 is stored. A follow-up in the new chat is queued behind the hidden turn. In the control, the message goes to chat-2 and stays visible.

## Notes
- The first F-015 attempt (a full `cargo test` on a copy of src-tauri) failed with ENOSPC because the disk was full. No verdict rests on it, and its build output was deleted. The minimal-crate build (53 MB) finished before the orchestrator's no-cargo notice arrived, and its build output was also deleted afterwards.
- Not executed: the F-001 claim that the next prompt fails on the mixed pair, which needs live providers, and the F-027 claim that an approval is answered `cancelled`, because no permission request was raised in the repro.
