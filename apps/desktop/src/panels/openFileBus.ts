// A request to the side panel's Files tab from elsewhere in the window: show this file in a tab of its own.
import { openSideGroup } from "./sideGroups";

type Listener = (path: string, line?: number) => void;
let listener: Listener | null = null;
let pending: { path: string; line?: number } | null = null;

/** Opens the side panel on Files and shows `path`, at `line` (from 1) when given; a request made before the tab mounted is delivered when it does. */
export function openFileInSidePanel(path: string, line?: number): void {
  openSideGroup("code", "files");
  if (listener) listener(path, line);
  else pending = { path, line };
}

/** The Files tab takes open requests. Returns the unsubscribe. */
export function onOpenFileRequest(l: Listener): () => void {
  listener = l;
  if (pending !== null) {
    const { path, line } = pending;
    pending = null;
    l(path, line);
  }
  return () => { if (listener === l) listener = null; };
}
