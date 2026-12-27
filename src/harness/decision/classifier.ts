// Flow 338 — the routing classifier's result shape: which `RoutingCategory` a
// `keryx shell` request belongs to, never a guessed category.

import type { RoutingCategory } from "../routing/table";

/** Which stage of the fallback chain produced a classification (or would have, had it succeeded). */
export type TaskClassifierSource = "deterministic" | "jev" | "main-model";

/**
 * AC9 — cost/usage visibility. Present whenever the classifying stage
 * actually reached a real client (Jev's own `usage`, or the main-model
 * classifier's provider usage) — a deterministic-shortcut result (AC2) or an
 * early refusal before any request went out (no credential, empty
 * vocabulary) carries none.
 */
export interface TaskClassifierUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cost?: number;
  readonly latencyMs?: number;
}

export type TaskClassifierResult =
  | { readonly ok: true; readonly category: RoutingCategory; readonly confidence: number; readonly source: TaskClassifierSource; readonly usage?: TaskClassifierUsage }
  | { readonly ok: false; readonly reason: string; readonly usage?: TaskClassifierUsage };
