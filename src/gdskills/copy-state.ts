import { readFile } from "node:fs/promises";
import path from "node:path";
import { changedFiles } from "./overlay-decide";
import { PROJECT_RULES_DIR } from "./project-rules";
import {
  hashInstalledText,
  hashOriginContent,
  importedBody,
  installedHashOf,
  isRemoteOrigin,
  PROJECT_SKILLS_DIR,
  projectSkillPackagePath,
  resolveOriginPath,
  stripImportHeader,
} from "./project-skills";

/** Whether a project skill's installed copy still is what was installed. `local`: no recorded origin. */
export type CopyState = "local" | "unmodified" | "modified";

/** Project-relative path of the record of the installed overlay. */
export const OVERLAY_RECORD_PATH = `${PROJECT_SKILLS_DIR}/overlay.json`;

/** The layouts a source may have, in the order they are tried, named by the directory that holds their skills. */
export const OVERLAY_LAYOUTS = ["project-skills", ".metaproject/project-skills", "skills"] as const;
export type OverlayLayout = (typeof OVERLAY_LAYOUTS)[number];

export type OverlayPackageRecord = {
  module: string;
  name: string;
  /** Package-relative posix path to the {@link overlayFileHash} of the file as written. */
  files: Record<string, string>;
  /** The {@link sourceTextHash} of each file the source has with a BOM or CRLF line ends. */
  sourceHashes?: Record<string, string>;
};

export type OverlayRuleRecord = {
  /** Project-relative posix path the rule was written to. */
  path: string;
  hash: string;
  /** The {@link sourceTextHash}, when the source has the rule with a BOM or CRLF line ends. */
  sourceHash?: string;
};

export type OverlayRecord = {
  schemaVersion: 1;
  source: string;
  ref?: string;
  commit?: string;
  /** The `--path` inside the source. */
  path?: string;
  /** The layout of the source that was read; without it the documented order decides. */
  layout?: OverlayLayout;
  packages: OverlayPackageRecord[];
  rules: OverlayRuleRecord[];
};

/** The hash the record keeps for one file. A SKILL.md is hashed without its header, which `skills verify` rewrites. */
export function overlayFileHash(file: string, content: string): string {
  return hashInstalledText(file === "SKILL.md" ? stripImportHeader(content) : content);
}

/** The hash of the same text exactly as it is, line ends and BOM included; {@link overlayFileHash} when it has neither. */
export function sourceTextHash(file: string, content: string): string {
  return hashOriginContent(file === "SKILL.md" ? stripImportHeader(content) : content);
}

/** The file's text, or nothing when it is not there. */
async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`cannot read ${file}`, { cause: error });
  }
}

export type CopyVerdict = {
  state: CopyState;
  /** Why the copy could not be compared; it then counts as `modified`. */
  reason?: string;
};

const cannotRead = (file: string, error: unknown): string =>
  `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`;

/**
 * Whether any recorded file of the package was edited or removed. A file the
 * record does not list is not looked at. One that cannot be read counts as
 * edited: it cannot be shown to be what was installed.
 */
export async function overlayPackageState(projectRoot: string, record: OverlayPackageRecord): Promise<CopyVerdict> {
  const root = path.join(projectRoot, projectSkillPackagePath(record.module, record.name));
  const disk = new Map<string, string>();
  const unreadable: string[] = [];
  for (const file of Object.keys(record.files)) {
    try {
      disk.set(file, overlayFileHash(file, await readFile(path.join(root, file), "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable.push(cannotRead(file, error));
    }
  }
  if (changedFiles(new Map(Object.entries(record.files)), disk).length === 0) return { state: "unmodified" };
  return { state: "modified", ...(unreadable.length === 0 ? {} : { reason: unreadable.join("; ") }) };
}

export type CopyStateInput = {
  module: string;
  name: string;
  /** The installed SKILL.md. */
  content: string;
  origin?: string | undefined;
  originHash?: string | undefined;
  /** {@link readOverlayRecordState}'s answer; a package the record lists is judged by it alone. */
  overlay?: OverlayRecordState | undefined;
};

export async function projectSkillCopyState(projectRoot: string, skill: CopyStateInput): Promise<CopyVerdict> {
  const { record, unreadable } = skill.overlay ?? {};
  const listed = record?.packages.find((entry) => entry.module === skill.module && entry.name === skill.name);
  if (listed !== undefined) return overlayPackageState(projectRoot, listed);
  if (!skill.origin || !skill.originHash) return { state: "local" };
  // The record may list the package, with files its header says nothing about.
  if (unreadable !== undefined) return { state: "modified", reason: unreadable };
  return { state: await headerCopyState(projectRoot, { content: skill.content, origin: skill.origin, originHash: skill.originHash }) };
}

async function headerCopyState(
  projectRoot: string,
  { content, origin, originHash }: { content: string; origin: string; originHash: string },
): Promise<CopyState> {
  const body = stripImportHeader(content);
  const installed = installedHashOf(content);
  if (installed !== undefined) return hashInstalledText(body) === installed ? "unmodified" : "modified";
  // Installed before the header recorded it: the hash of the source's raw bytes is all there is.
  if (hashOriginContent(body) === originHash || hashInstalledText(body) === originHash) return "unmodified";
  // A source with header-like lines of its own lost them on import, so its hash
  // cannot be rebuilt from the copy. The source itself settles it, while it can
  // be read and is still the one imported. A URL is never fetched here.
  if (isRemoteOrigin(origin)) return "modified";
  // Unreadable for any reason: the copy cannot be shown to be what was imported.
  const source = await readFile(resolveOriginPath(origin, projectRoot), "utf8").catch(() => undefined);
  return source !== undefined && hashOriginContent(source) === originHash && hashInstalledText(importedBody(source)) === hashInstalledText(body)
    ? "unmodified"
    : "modified";
}

const HASH = /^sha256:[0-9a-f]{64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A relative posix path that cannot leave the directory it is joined to. */
function isContainedPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.includes("\\") &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function isDirectoryName(value: unknown): boolean {
  return isContainedPath(value) && !value.includes("/");
}

function isHash(value: unknown): boolean {
  return typeof value === "string" && HASH.test(value);
}

function isHashedFiles(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.entries(value).every(([file, hash]) => isContainedPath(file) && isHash(hash));
}

function isRuleRecord(value: unknown): boolean {
  return (
    isObject(value) &&
    // An update deletes by this path: one outside the project's own rules makes the record invalid.
    isContainedPath(value.path) &&
    value.path.startsWith(`${PROJECT_RULES_DIR}/`) &&
    isHash(value.hash) &&
    (value.sourceHash === undefined || isHash(value.sourceHash))
  );
}

function isPackageRecord(value: unknown): boolean {
  return (
    isObject(value) &&
    isDirectoryName(value.module) &&
    isDirectoryName(value.name) &&
    isHashedFiles(value.files) &&
    (value.sourceHashes === undefined || isHashedFiles(value.sourceHashes))
  );
}

function isOverlayRecord(value: unknown): value is OverlayRecord {
  return (
    isObject(value) &&
    value.schemaVersion === 1 &&
    typeof value.source === "string" &&
    value.source !== "" &&
    [value.ref, value.commit, value.path].every((field) => field === undefined || typeof field === "string") &&
    (value.layout === undefined || OVERLAY_LAYOUTS.some((layout) => layout === value.layout)) &&
    Array.isArray(value.packages) &&
    value.packages.every(isPackageRecord) &&
    Array.isArray(value.rules) &&
    value.rules.every(isRuleRecord)
  );
}

/** The record file is there and is not an overlay record. */
export class OverlayRecordError extends Error {
  override readonly name = "OverlayRecordError";
}

/**
 * The record of the installed overlay, or nothing when no overlay is installed.
 * A file that is there and is not a record throws: a caller that writes or
 * deletes must not read it as "no overlay".
 */
export async function loadOverlayRecord(projectRoot: string): Promise<OverlayRecord | undefined> {
  const text = await readIfPresent(path.join(projectRoot, OVERLAY_RECORD_PATH));
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new OverlayRecordError(`${OVERLAY_RECORD_PATH} is not JSON; fix or delete it`, { cause: error });
  }
  if (isObject(parsed) && typeof parsed.schemaVersion === "number" && parsed.schemaVersion > 1) {
    throw new OverlayRecordError(`${OVERLAY_RECORD_PATH} was written by a newer keryx; update keryx`);
  }
  if (!isOverlayRecord(parsed)) {
    throw new OverlayRecordError(`${OVERLAY_RECORD_PATH} is not an overlay record; fix or delete it`);
  }
  return parsed;
}

export type OverlayRecordState = {
  record?: OverlayRecord;
  /** Why the file that is there could not be used. */
  unreadable?: string;
};

/**
 * {@link loadOverlayRecord} for a caller that only reads and reports, so it
 * never throws: a file that is there and cannot be read as a record says why.
 */
export async function readOverlayRecordState(projectRoot: string): Promise<OverlayRecordState> {
  try {
    const record = await loadOverlayRecord(projectRoot);
    return record === undefined ? {} : { record };
  } catch (error) {
    if (error instanceof OverlayRecordError) return { unreadable: error.message };
    return { unreadable: cannotRead(OVERLAY_RECORD_PATH, error instanceof Error ? (error.cause ?? error) : error) };
  }
}
