// What `/resume` and the session switcher of the full-screen shell do with the
// "From Hub" group, from the command to the session to open
// (hub-session-sync specification 5.4.2).
//
// Order is the point of this module. The switcher is opened at once, in the
// same turn of the event loop as the command, with the local rows; the Hub's
// list is asked for at the same moment and joins the open switcher when it
// arrives. Nothing is awaited before the switcher is on screen, so there is no
// moment in which the composer still takes a line while a switch is under way.
// The switcher is closed by the person only, never by the Hub's answer: keys
// typed while it is open would otherwise land in the composer mid-word.
//
// A chosen Hub row is restored as a new local session first. The restore runs
// under the shell's input guard, with a line that says what is happening, so a
// prompt cannot be sent into the session that is about to be left.
//
// The switch's signal ends the wait for the list and the restore. After it,
// nothing is printed and the composer is not touched: the shell may be gone.
// The list's wait also ends when the switcher closes, whatever closed it.
//
// The shell passes in everything that draws or reads a key.

import { loadHubPickerGroup, restoreFromPicker, type HubPickerCheckout, type HubPickerGroup, type RestoreFromPickerInput } from "../session/sync/hub-picker";
import type { RepositoryMismatchQuestion } from "../session/sync/restore";
import { emptySessionPickerNotice, pickedSession, restoreOutcomeNotice } from "./hub-session-picker";

/** Printed when a chosen Hub row starts to download. */
export const RESTORING_FROM_HUB_NOTICE = "Restoring the session from the Hub…\n";

export interface ChooseSessionWithHubInput {
  /** The checkout the shell runs in, and the way from it to its Hub. */
  checkout: HubPickerCheckout;
  /** Local sessions the switcher lists. */
  localCount: number;
  /** The switch's own stop: the shell is exiting, or the switch was taken over. */
  signal?: AbortSignal;
  /**
   * Opens the switcher now, with the local rows; `hub` fills the "From Hub" group when it settles. Answers with the
   * value of the chosen row, or nothing. Called before anything is awaited.
   */
  openSwitcher: (hub: Promise<HubPickerGroup>) => Promise<string | undefined>;
  /** Runs `run` with the composer's submit held back: the shell's overlay guard. */
  guard: <T>(run: () => Promise<T>) => Promise<T>;
  /** Asks whether to restore a session recorded in another repository. Anything but a yes is a no. */
  askRepositoryMismatch: (question: RepositoryMismatchQuestion) => Promise<boolean>;
  /** Whether this machine can run the model a restored session was recorded with (`hubRestoreModelCheck`). */
  isModelConfigured?: RestoreFromPickerInput["isModelConfigured"];
  focusComposer: () => void;
  /** Prints text into the transcript. The text ends its own lines. */
  notify: (text: string) => void;
  /**
   * The signal that ends the wait for the Hub's list; the picker's own timer when not given. A test passes one it
   * fires itself, or never fires. The bound of a restore's requests is `checkout.timeoutSignal`.
   */
  waitSignal?: (milliseconds: number) => AbortSignal;
}

/**
 * The local session the person chose to open: a local row's session, or the
 * session a chosen Hub row was just restored as. Nothing when the switcher was
 * cancelled, held no session, the restore did not complete, or the switch was
 * stopped.
 */
export async function chooseSessionWithHub(input: ChooseSessionWithHubInput): Promise<string | undefined> {
  const { signal } = input;
  // Read through a function each time: the signal changes while the switcher and the restore are awaited.
  const stopped = (): boolean => signal?.aborted === true;
  let group: HubPickerGroup | undefined;
  // The listing has its own stop, so it ends with the switcher and not only with the switch: nobody reads a group
  // that arrives after the switcher closed, and its answer would cost a scan of the local sessions.
  const listing = new AbortController();
  // Never rejects: a Hub that cannot be listed is a group with the reason.
  const loading = loadHubPickerGroup({
    ...input.checkout,
    signal: signal !== undefined ? AbortSignal.any([signal, listing.signal]) : listing.signal,
    ...(input.waitSignal !== undefined ? { waitSignal: input.waitSignal } : {}),
  }).then((loaded) => {
    group = loaded;
    return loaded;
  });

  let picked: ReturnType<typeof pickedSession>;
  // What had arrived while the switcher was open; read before the stop, which makes a late group a cancelled one.
  let arrived: HubPickerGroup | undefined;
  try {
    picked = pickedSession(await input.openSwitcher(loading));
    arrived = group;
  } finally {
    listing.abort();
  }
  if (stopped()) return undefined;
  input.focusComposer();
  if (picked.kind === "none") {
    // A switcher that held no session to choose showed why; the transcript keeps that once it is closed.
    const nothingToPick = arrived === undefined ? undefined : emptySessionPickerNotice(input.localCount, arrived);
    if (nothingToPick !== undefined) input.notify(nothingToPick);
    return undefined;
  }
  if (picked.kind === "local") return picked.sessionId;

  input.notify(RESTORING_FROM_HUB_NOTICE);
  const restored = await input.guard(() => restoreFromPicker({
    ...input.checkout,
    hubSessionId: picked.hubSessionId,
    ...(signal !== undefined ? { signal } : {}),
    confirmRepositoryMismatch: input.askRepositoryMismatch,
    ...(input.isModelConfigured !== undefined ? { isModelConfigured: input.isModelConfigured } : {}),
  }));
  if (stopped()) return undefined;
  input.focusComposer();
  input.notify(restoreOutcomeNotice(restored));
  return restored.kind === "opened" ? restored.sessionId : undefined;
}
