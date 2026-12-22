# Plan

1. `src/harness/provider/bound-thinking.ts`: a fingerprint of what a block was written after, and the newest unbroken run of blocks whose fingerprint holds.
2. The Anthropic adapter and the compat engine (Claude's `reasoning_details`) stamp new blocks and filter the ones they send.
3. The profile quirk `thinkingBoundToPrefix`; the session store keeps `boundTo`.
4. Tests against an endpoint that runs the check, on histories changed by the session's own pruning.
