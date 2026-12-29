// A request to the side panel's Folios group from elsewhere in the window: show this folio.
import { useSyncExternalStore } from "react";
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

/** The draft a flow's discussion page is made from (`flow-<draft>.html`, keryx's `draftFolioPath`), or undefined for any other folio. */
export function flowDraftOf(path: string | null): string | undefined {
  return path === null || !isFolioPath(path) ? undefined : /^flow-([a-z0-9][a-z0-9-]{0,39})\.html$/.exec(path.slice(FOLIO_FOLDER.length + 1))?.[1];
}

let shown: string | null = null;
const watchers = new Set<() => void>();

/** The Folios group says which folio it shows; null is its list, or nothing at all. */
export function setShownFolio(path: string | null): void {
  if (shown === path) return;
  shown = path;
  for (const notify of watchers) notify();
}

/** The folio the Folios group shows, or would show when it is opened. */
export function useShownFolio(): string | null {
  return useSyncExternalStore((notify) => { watchers.add(notify); return () => { watchers.delete(notify); }; }, () => shown);
}

/**
 * The agent changed the page at `path`. The first change of a discussion opens it; later ones only bring the page on
 * screen up to date, so a page the user closed stays closed.
 */
export function folioChanged(path: string, first: boolean): void {
  if (first) openFolio(path);
  else if (shown === path) listener?.(path);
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
