// A request to the side panel's Folios group from elsewhere in the window: show this folio.
import { openSideGroup } from "./sideGroups";

/** Where a project keeps its folios (the host's `folio::FOLDER`). */
export const FOLIO_FOLDER = ".keryx/folios";

type Listener = (path: string) => void;
let listener: Listener | null = null;
let pending: string | null = null;

/** Whether a project-relative path is a folio: an HTML file directly in the folio folder. */
export function isFolioPath(path: string): boolean {
  const name = path.startsWith(`${FOLIO_FOLDER}/`) ? path.slice(FOLIO_FOLDER.length + 1) : "";
  return /^[^./\\][^/\\]*\.html$/i.test(name);
}

/** Opens the side panel on Folios and shows `path`; a request made before the panel mounted is delivered when it does. */
export function openFolio(path: string): void {
  openSideGroup("folios");
  if (listener) listener(path);
  else pending = path;
}

/** The Folios group takes open requests. Returns the unsubscribe. */
export function onOpenFolioRequest(l: Listener): () => void {
  listener = l;
  if (pending !== null) {
    const path = pending;
    pending = null;
    l(path);
  }
  return () => { if (listener === l) listener = null; };
}
