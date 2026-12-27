// Flow 338 — the routing classifier's shared time budget and per-turn outcome shape.

import type { TaskClassifierResult, TaskClassifierSource } from "./classifier";

/** PRD §12/the task spec's "bounded latency (e.g. 3s)" — never the caller's whole turn budget. */
export const CLASSIFY_TURN_TIMEOUT_MS = 3_000;

/** One classification attempt's full outcome, including which stage decided it — for the per-turn tag/sidebar (AC8) and the classifier's own usage (AC9). */
export interface ClassifyTurnResult {
  readonly result: TaskClassifierResult;
  /** Every stage that was actually TRIED, in order, with its own outcome — for `/route` detail visibility. */
  readonly trace: ReadonlyArray<{ readonly source: TaskClassifierSource; readonly result: TaskClassifierResult }>;
}
