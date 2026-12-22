/**
 * Opens the hint a `spawn_subagent` refusal carries when the turn's shared runtime pool is spent: too little is left
 * for a useful child and no running child will give time back. The spawn tool writes it; the managed-review gate
 * reads it to stop nudging a turn that can no longer dispatch. It lives in `lib` so the review gate does not import
 * the harness.
 */
export const SUBAGENT_POOL_SPENT_MARKER = "the subagent runtime pool of this operator turn is spent";
