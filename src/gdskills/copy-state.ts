import { readFile } from "node:fs/promises";
import path from "node:path";
import { importedBody } from "./import-skills";
import { PROJECT_RULES_DIR } from "./project-rules";
import {
  hashOriginContent,
  installedHashOf,
  PROJECT_SKILLS_DIR,
  projectSkillPackagePath,
  resolveOriginPath,
  stripImportHeader,
} from "./project-skills";

/** Whether a project skill's installed copy still is what was installed. `local`: no recorded origin. */
export type CopyState = "local" | "unmodified" | "modified";

/** Project-relative path of the record of the installed overlay. */
export const OVERLAY_RECORD_PATH = `${PROJECT_SKILLS_DIR}/overlay.json`;

export type OverlayPackageRecord = {
  module: string;
  name: string;
  /** Package-relative posix path to the {@link overlayFileHash} of the file as written. */
  files: Record<string, string>;
};

export type OverlayRuleRecord = {
  /** Project-relative posix path the rule was written to. */
  path: string;
  hash: string;
};

export type OverlayRecord = {
  schemaVersion: 1;
  source: string;
  ref?: string;
  commit?: string;
  /** The `--path` inside the source. */
  path?: string;
  packages: OverlayPackageRecord[];
  rules: OverlayRuleRecord[];
};

/** `keryx skills verify` writes it, so an overlay that ships one does not make its package edited. */
const GENERATED_PACKAGE_FILE = "verification.md";

/** The hash the record keeps for one file. A SKILL.md is hashed without its header, which `skills verify` rewrites. */
export function overlayFileHash(file: string, content: string): string {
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

/** Whether any recorded file of the package was edited or removed. A file the record does not list is not looked at. */
export async function overlayPackageModified(projectRoot: string, record: OverlayPackageRecord): Promise<boolean> {
  const root = path.join(projectRoot, projectSkillPackagePath(record.module, record.name));
  for (const [file, hash] of Object.entries(record.files)) {
    if (file === GENERATED_PACKAGE_FILE) continue;
    const content = await readIfPresent(path.join(root, file));
    if (content === undefined || overlayFileHash(file, content) !== hash) return true;
  }
  return false;
}

export type CopyStateInput = {
  module: string;
  name: string;
  /** The installed SKILL.md. */
  content: string;
  origin?: string | undefined;
  originHash?: string | undefined;
  /** {@link readOverlayRecord}'s answer; a package it lists is judged by it alone. */
  record?: OverlayRecord | undefined;
};

export async function projectSkillCopyState(projectRoot: string, skill: CopyStateInput): Promise<CopyState> {
  const listed = skill.record?.packages.find((entry) => entry.module === skill.module && entry.name === skill.name);
  if (listed !== undefined) {
    return (await overlayPackageModified(projectRoot, listed)) ? "modified" : "unmodified";
  }
  const { origin, originHash, content } = skill;
  if (!origin || !originHash) return "local";

  const body = stripImportHeader(content);
  const installed = installedHashOf(content);
  if (installed !== undefined) return hashOriginContent(body) === installed ? "unmodified" : "modified";
  // Installed before the header recorded it: the source's hash is all there is.
  if (hashOriginContent(body) === originHash) return "unmodified";
  // A source with header-like lines of its own lost them on import, so its hash
  // cannot be rebuilt from the copy. The source itself settles it, while it can
  // be read and is still the one imported. A URL is never fetched here.
  if (/^(https:\/\/|git\+)/i.test(origin)) return "modified";
  // Unreadable for any reason: the copy cannot be shown to be what was imported.
  const source = await readFile(resolveOriginPath(origin, projectRoot), "utf8").catch(() => undefined);
  return source !== undefined && hashOriginContent(source) === originHash && importedBody(source) === body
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

function isPackageRecord(value: unknown): boolean {
  return (
    isObject(value) &&
    isDirectoryName(value.module) &&
    isDirectoryName(value.name) &&
    isObject(value.files) &&
    Object.entries(value.files).every(([file, hash]) => isContainedPath(file) && isHash(hash))
  );
}

function isOverlayRecord(value: unknown): value is OverlayRecord {
  return (
    isObject(value) &&
    value.schemaVersion === 1 &&
    typeof value.source === "string" &&
    value.source !== "" &&
    [value.ref, value.commit, value.path].every((field) => field === undefined || typeof field === "string") &&
    Array.isArray(value.packages) &&
    value.packages.every(isPackageRecord) &&
    Array.isArray(value.rules) &&
    // An update deletes by these paths: one outside the project's own rules makes the record invalid.
    value.rules.every(
      (rule) => isObject(rule) && isContainedPath(rule.path) && rule.path.startsWith(`${PROJECT_RULES_DIR}/`) && isHash(rule.hash),
    )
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
  if (!isOverlayRecord(parsed)) {
    throw new OverlayRecordError(`${OVERLAY_RECORD_PATH} is not an overlay record; fix or delete it`);
  }
  return parsed;
}

/**
 * {@link loadOverlayRecord} for a caller that only reads and reports: a file
 * that is not a record reads as none.
 */
export async function readOverlayRecord(projectRoot: string): Promise<OverlayRecord | undefined> {
  try {
    return await loadOverlayRecord(projectRoot);
  } catch (error) {
    if (error instanceof OverlayRecordError) return undefined;
    throw error;
  }
}
