/**
 * Hub folio wire contract: types, limits and route builders. A folio is one self-contained HTML page a person
 * published from a checkout. This module imports nothing, so the Hub, the CLI and the browser bundle all take it.
 */

/**
 * Who can open a published folio: only its owner, everyone signed in to the Hub who can open the project, or anyone
 * who has the link, with no sign-in.
 */
export const FOLIO_ACCESS = ["private", "hub", "link"] as const;
export type FolioAccess = (typeof FOLIO_ACCESS)[number];
export const isFolioAccess = (value: unknown): value is FolioAccess => (FOLIO_ACCESS as readonly unknown[]).includes(value);

/** The largest page, the same as Keryx Desktop opens. */
export const FOLIO_MAX_BYTES = 8 * 1024 * 1024;
export const FOLIO_NAME_MAX = 200;
export const FOLIO_TITLE_MAX = 120;
/** Folios one owner may hold on this Hub, all projects together, and their bytes. */
export const OWNER_FOLIOS_MAX = 200;
export const OWNER_FOLIO_BYTES_MAX = 512 * 1024 * 1024;

export type HubFolio = {
  id: string;
  projectId: string;
  /** The file name it was published from; one owner holds one folio of a name in a project. */
  name: string;
  title: string;
  ownerId: string;
  ownerLabel: string;
  /** The owner is a shared access token: everyone who holds that token counts as the owner. */
  sharedOwner: boolean;
  access: FolioAccess;
  bytes: number;
  /** Goes up with every new content. */
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Where to open it. With `link` access the address works without a sign-in, and changes when that access is given again. */
  url: string;
  /** The caller may replace, share and delete it. */
  mine: boolean;
};

/** Publishes a page, or replaces the content of the caller's folio of the same name; without `access` a new one is private and an old one keeps its access. */
export type PublishFolioRequest = { name: string; title: string; html: string; access?: FolioAccess };
export type PublishFolioResponse = { folio: HubFolio; created: boolean };
export type FolioResponse = { folio: HubFolio };
export type ListFoliosResponse = { folios: HubFolio[] };
export type SetFolioAccessRequest = { access: FolioAccess };
export type DeleteFolioResponse = { deletedFolioId: string };

const segment = encodeURIComponent;
export const foliosPath = (projectId: string): string => `/hub/v1/projects/${segment(projectId)}/folios`;
export const folioPath = (projectId: string, folioId: string): string => `${foliosPath(projectId)}/${segment(folioId)}`;
export const folioAccessPath = (projectId: string, folioId: string): string => `${folioPath(projectId, folioId)}/access`;
/** The page itself, for a signed-in reader. */
export const folioPagePath = (projectId: string, folioId: string): string => `${folioPath(projectId, folioId)}/page`;
/** The page for anyone who has the link. */
export const FOLIO_LINK_PREFIX = "/f/";
