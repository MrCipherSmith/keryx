// The change review's layout choice and its saving (spec §4, decision D4). No host import, so it is unit-tested alone.

import type { ChangesReviewSettings } from "../platform/commands";

/** Narrower than this the split layout shows as unified. */
export const SPLIT_MIN_WIDTH_PX = 960;

export const DEFAULT_CHANGES_REVIEW: ChangesReviewSettings = { layout: "unified", wrap: false, blame: false };

export interface EffectiveLayout {
  /** The layout actually drawn. */
  layout: "unified" | "split";
  /** The setting is `split` but the area is too narrow: the toggle says so. */
  temporarilyUnified: boolean;
}

export function effectiveLayout(setting: ChangesReviewSettings["layout"], widthPx: number): EffectiveLayout {
  if (setting !== "split") return { layout: "unified", temporarilyUnified: false };
  return widthPx >= SPLIT_MIN_WIDTH_PX ? { layout: "split", temporarilyUnified: false } : { layout: "unified", temporarilyUnified: true };
}

/** The stored settings with `patch` applied; the other fields are kept. */
export function patchChangesReview(current: ChangesReviewSettings, patch: Partial<ChangesReviewSettings>): ChangesReviewSettings {
  return { ...current, ...patch };
}

/** Every save of this window waits for the one before it, so a save's re-read sees the previous write. */
let saveQueue: Promise<unknown> = Promise.resolve();

/**
 * Apply `patch` and save it through the narrow setter; resolves with what the host stored.
 * With `load`, the stored settings are re-read first and `patch` is applied to those, so a field another
 * window changed since `current` was read is kept; `current` is the base only when the re-read fails.
 * Saves run one at a time, in call order: two quick toggles of different fields both persist.
 */
export function saveChangesReview(
  current: ChangesReviewSettings,
  patch: Partial<ChangesReviewSettings>,
  save: (next: ChangesReviewSettings) => Promise<{ changesReview?: ChangesReviewSettings }>,
  load?: () => Promise<{ changesReview?: ChangesReviewSettings }>,
): Promise<ChangesReviewSettings> {
  const run = saveQueue.then(async () => {
    let base = current;
    if (load) {
      try {
        base = (await load()).changesReview ?? current;
      } catch {
        base = current;
      }
    }
    const next = patchChangesReview(base, patch);
    const stored = await save(next);
    return stored.changesReview ?? next;
  });
  // A failed save must not block the ones behind it.
  saveQueue = run.catch(() => undefined);
  return run;
}
