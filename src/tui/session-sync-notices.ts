// The full-screen shell's notices about session sync (hub-session-sync 7.1).
//
// The shell prints one line when the session it has open turns failing, blocked
// or stopped, and one when it syncs again. The wiring lives here, apart from the
// shell's launch function, so it can be driven without a renderer.

import { subscribeSessionSyncNotices, type SessionSyncNoticesSlot } from "../session/sync/status";

export interface FullScreenSyncNoticesInput {
  /** The shell's slot: its session switches call `sessionChanged()` on it, its exit calls `detach()`. */
  slot: SessionSyncNoticesSlot;
  /** The directory of the session the shell shows now. */
  sessionDir: () => string | undefined;
  /** Where a system line of the shell goes; the line ends itself. */
  print: ((text: string) => void) | undefined;
  /** True once the shell's screen is gone: nothing is printed after that. */
  destroyed: () => boolean;
  dataDir?: string;
}

/** Starts the notices of the open session and puts them into the shell's slot. */
export function attachFullScreenSyncNotices(input: FullScreenSyncNoticesInput): void {
  input.slot.attach(
    subscribeSessionSyncNotices(
      input.sessionDir,
      (line) => {
        if (!input.destroyed()) input.print?.(`${line}\n`);
      },
      input.dataDir !== undefined ? { dataDir: input.dataDir } : {},
    ),
  );
}
