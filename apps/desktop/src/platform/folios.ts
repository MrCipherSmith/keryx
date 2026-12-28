// Typed wrappers over the host's folio commands (src-tauri/src/folio.rs).

import { invoke, listen, type Unlisten } from "./backend";

/** A folio: one self-contained HTML page in the project's folio folder. */
export interface Folio {
  path: string;
  title: string;
  /** Milliseconds since the epoch; null for a project over SSH. */
  modified: number | null;
}

/** The address the frame loads: private to this window and valid until the content changes. */
export interface OpenFolio {
  url: string;
  title: string;
}

export type FolioFormat = "html" | "pdf";

export const folioList = (cwd: string) => invoke<Folio[]>("folio_list", { cwd });
export const folioOpen = (cwd: string, path: string) => invoke<OpenFolio>("folio_open", { cwd, path });
/** Asks where to save; resolves to the saved path, or null when the user cancels. */
export const folioSave = (cwd: string, path: string, format: FolioFormat) => invoke<string | null>("folio_save", { cwd, path, format });

/** The agent asked to show a folio (`folio_show`). */
export const onAgentFolio = (handler: (folio: { sessionId: string | null; path: string }) => void): Promise<Unlisten> =>
  listen<{ sessionId: string | null; path: string }>("panel://folio", handler);
