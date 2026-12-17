import { useCallback, useEffect, useRef, useState } from "react";
import { settingsGet, settingsSetChangesReview, type ChangesReviewSettings, type Settings } from "../platform/commands";
import { DEFAULT_CHANGES_REVIEW, saveChangesReview } from "./layout";

export interface ChangesReviewSettingsDeps {
  load: () => Promise<Settings>;
  save: (next: ChangesReviewSettings) => Promise<Settings>;
}

const HOST: ChangesReviewSettingsDeps = { load: settingsGet, save: settingsSetChangesReview };

/** The change review's saved view options; `update` saves through `settingsSetChangesReview`, never the full setter. */
export function useChangesReviewSettings(deps: ChangesReviewSettingsDeps = HOST): {
  settings: ChangesReviewSettings;
  update: (patch: Partial<ChangesReviewSettings>) => void;
} {
  const [settings, setSettings] = useState<ChangesReviewSettings>(DEFAULT_CHANGES_REVIEW);
  const current = useRef(settings);
  const depsRef = useRef(deps);
  depsRef.current = deps;
  /** The user changed an option: a late load must not overwrite it. */
  const touched = useRef(false);
  /** The last value the host answered with; a failed save puts the screen back to it. */
  const confirmed = useRef(settings);
  /** Saves are answered in any order; only the newest one's answer is applied. */
  const saveSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    depsRef.current.load().then(
      (s) => {
        if (alive && !touched.current && s.changesReview) {
          current.current = s.changesReview;
          confirmed.current = s.changesReview;
          setSettings(s.changesReview);
        }
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);

  const update = useCallback((patch: Partial<ChangesReviewSettings>) => {
    const base = current.current;
    const next = { ...base, ...patch };
    current.current = next;
    touched.current = true;
    const mine = ++saveSeq.current;
    setSettings(next);
    // Only the changed fields go on top of the host's current value, so another window's change is kept.
    saveChangesReview(base, patch, depsRef.current.save, depsRef.current.load).then(
      (stored) => {
        confirmed.current = stored;
        if (saveSeq.current !== mine) return;
        current.current = stored;
        setSettings(stored);
      },
      () => {
        // The newest save failed: drop the optimistic value instead of showing a setting that was not saved.
        if (saveSeq.current !== mine) return;
        current.current = confirmed.current;
        setSettings(confirmed.current);
      },
    );
  }, []);

  return { settings, update };
}
