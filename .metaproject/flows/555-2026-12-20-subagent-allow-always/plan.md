# Implementation Plan

Status: planned

## Approach

`childApprove` (spawn-subagent-tool.ts) returns the parent's `ApprovalResponse` unchanged when it is an approval and
the child is still live, instead of collapsing it to `answer === true`; anything else, and any answer after the child
was abandoned or aborted, is `false` as before. The child's `executeCall` then judges it with `isApprovalFor` against
the child's own fingerprint, exactly as the chat's call is judged. The audit tap (from #1669) records a subagent's
answer with the same `approvedOf` rule as the chat's own.

Stacked on #1669 (the audit tap lives there).

## Steps

1. `childApprove` passes an approval through.
2. The tap: one approval rule for chat and subagent.
3. Tests: unit (child runs on `{approved, fingerprint}`, refuses a mismatched fingerprint, refuses after abandon) and
   ACP wire (allow_always on a subagent's card runs and is recorded allowed).
4. CHANGELOG, ADR-0003 note.

## Risks

- A security-relevant wrapper: the abandoned/aborted guard and the fingerprint check must stay; tests pin both.
