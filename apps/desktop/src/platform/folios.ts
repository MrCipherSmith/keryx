// Typed wrappers over the host's folio commands (src-tauri/src/folio.rs).

import { invoke, listen, type Unlisten } from "./backend";

/** Who can open a published folio: its owner, people signed in to the Hub, or anyone with its link. */
export type FolioAccess = "private" | "hub" | "link";

/** What the app reads of a folio on the Team Hub (src/hub/folios/wire.ts of keryx). */
export interface HubFolio {
  id: string;
  name: string;
  access: FolioAccess;
  url: string;
  mine: boolean;
  /** The Hub has no personal sign-in: everyone who holds the same token counts as the owner. */
  sharedOwner: boolean;
}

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

type HubAction =
  | { type: "list" }
  | { type: "publish"; path: string; access?: FolioAccess }
  | { type: "access"; id: string; access: FolioAccess }
  | { type: "unpublish"; id: string };
const hub = <T>(cwd: string, action: HubAction) => invoke<T>("folio_hub", { cwd, action });

/** The project's folios on the Team Hub. Every call runs `keryx folio` and rejects with its one-line reason. */
export const folioHub = {
  /** The caller's published copy of the folio at `path`, if there is one. */
  find: async (cwd: string, path: string): Promise<HubFolio | null> => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    return (await hub<{ folios: HubFolio[] }>(cwd, { type: "list" })).folios.find((folio) => folio.mine && folio.name === name) ?? null;
  },
  publish: async (cwd: string, path: string, access?: FolioAccess) =>
    (await hub<{ folio: HubFolio }>(cwd, { type: "publish", path, ...(access ? { access } : {}) })).folio,
  setAccess: async (cwd: string, id: string, access: FolioAccess) => (await hub<{ folio: HubFolio }>(cwd, { type: "access", id, access })).folio,
  unpublish: async (cwd: string, id: string): Promise<void> => void (await hub(cwd, { type: "unpublish", id })),
};
