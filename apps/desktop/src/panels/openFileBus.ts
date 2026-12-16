// A request to the side panel's Files tab from elsewhere in the window: show this file in a tab of its own.
import { openSideGroup } from "./sideGroups";

type Listener = (path: string) => void;
let listener: Listener | null = null;
let pending: string | null = null;

/** Opens the side panel on Files and shows `path`; a request made before the tab mounted is delivered when it does. */
export function openFileInSidePanel(path: string): void {
  openSideGroup("code", "files");
  if (listener) listener(path);
  else pending = path;
}

/** The Files tab takes open requests. Returns the unsubscribe. */
export function onOpenFileRequest(l: Listener): () => void {
  listener = l;
  if (pending !== null) {
    const path = pending;
    pending = null;
    l(path);
  }
  return () => { if (listener === l) listener = null; };
}
