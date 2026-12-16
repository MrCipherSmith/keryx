// The detached review window (keryx-desktop-change-review R9, AC17): the review view alone in a window of its own,
// opened at the place the project window handed over (src-tauri/src/review_window.rs). "Reattach" reopens it in the
// project window at the same place and closes this window; closing the project closes this window too.

import { useEffect, useState } from "react";
import { errMessage } from "../lib/format";
import { watchAppearance } from "../lib/prefs";
import { reviewClose, reviewReattach } from "../platform/commands";
import { readDetachedPlace, type ReviewPlace } from "./reviewDetach";
import { ReviewMode, type ReviewApi } from "./ReviewMode";

export interface DetachedReviewProps {
  /** The place the host handed this window; read from the window's arguments when absent (tests pass it). */
  place?: ReviewPlace | null;
  /** Send the view back to its project window. The host's command when absent. */
  reattach?: (place: ReviewPlace) => Promise<void>;
  /** Close this window. The host's command when absent. */
  close?: () => Promise<void>;
  /** Follow the app's appearance (theme). The project views' shared preference when absent. */
  watchTheme?: () => () => void;
  api?: ReviewApi;
}

const FULL_WINDOW = { height: "100vh", display: "flex", flexDirection: "column" } as const;

export function DetachedReview({ place, reattach = reviewReattach, close = reviewClose, watchTheme = watchAppearance, api }: DetachedReviewProps) {
  const [initial] = useState(() => (place === undefined ? readDetachedPlace() : place));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => watchTheme(), [watchTheme]);

  if (!initial) {
    return (
      <div className="changes-note changes-error" role="alert">
        This window has no review to show. Close it and detach the review again from the project window.
      </div>
    );
  }
  const fail = (e: unknown) => {
    setBusy(false);
    setError(errMessage(e));
  };
  const back = (at: ReviewPlace) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    // On success the host closes this window, so the answer may never arrive.
    reattach(at).then(() => setBusy(false), fail);
  };
  return (
    <div className="detached-review" style={FULL_WINDOW}>
      {error !== null ? <div className="changes-note changes-error" role="alert">{error}</div> : null}
      <ReviewMode
        cwd={initial.cwd}
        initialPath={initial.path}
        initialBase={initial.baseKind}
        initialCursor={initial.hunkPosition}
        detached
        onDetach={back}
        onClose={() => void close().catch(fail)}
        api={api}
      />
    </div>
  );
}
