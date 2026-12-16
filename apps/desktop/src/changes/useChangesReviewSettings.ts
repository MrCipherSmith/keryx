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

  useEffect(() => {
    let alive = true;
    depsRef.current.load().then(
      (s) => {
        if (alive && s.changesReview) {
          current.current = s.changesReview;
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
    const next = { ...current.current, ...patch };
    current.current = next;
    setSettings(next);
    saveChangesReview(next, {}, depsRef.current.save).then(
      (stored) => {
        current.current = stored;
        setSettings(stored);
      },
      () => {},
    );
  }, []);

  return { settings, update };
}
