// The assistant's project address book (ADR-0005, on unless the `addressBook` switch is off, switches.ts).
//
// Which keryx projects exist on this machine and the short handle the owner types for each (`@keryx`). The book does
// not study a project: the only thing it reads in a project folder is whether `.metaproject/index.md` is a file, whether
// `.git` is a file (a git worktree), and the folder's real path.
//
// Sources (ADR-0005 decision 1), none of which crawls the home folder:
//   registry   the CLI project registry (`keryx init`, `keryx projects register`)
//   desktop    Keryx Desktop's local projects, as the assistant chat last stored them (`desktop-projects.json`)
//   sessions   the project folders in the remote session registry (`<keryx>/remote/sessions.json`)
//   root       folders under `roots` in `<config>/assistant/projects.json`, two levels deep; none by default
//
// The book is written to `<config>/assistant/address-book.json`. The daemon refreshes it (`startAddressBookRefresher`);
// the CLI and the chat read the file. A folder that does not answer within the deadline keeps the entry the last book
// had for it, marked `stale`; a check still in flight is not started again (a hung network mount holds one worker).
//
// Owner settings live in their own file, `projects.json` (`{ roots, aliases }`), not in `config.json`: an older keryx
// refuses any key it does not know in `config.json`, so adding one there would break a downgrade.

import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { parseDesktopProjects, type DesktopProject } from "../acp/assistant-projects";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { loadProjectRegistry, projectRegistryPath, sanitizeForDisplay } from "../lib/project-registry";
import { REGISTRY_FILE, remoteDirPath } from "../remote/paths";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { assistantSwitchOn, SWITCH_ENV } from "./switches";

export const ADDRESS_BOOK_ENV = SWITCH_ENV.addressBook;
export const ADDRESS_BOOK_FILE = "address-book.json";
export const DESKTOP_PROJECTS_FILE = "desktop-projects.json";
export const ADDRESS_BOOK_SETTINGS_FILE = "projects.json";

/** A full refresh at least this often, so a removed project drops out (ADR-0005 decision 2). */
export const ADDRESS_BOOK_REFRESH_MS = 5 * 60_000;
/** How often the daemon looks at the source files' modification times. */
export const ADDRESS_BOOK_CHECK_MS = 2_000;
/** How long a refresh waits, in all, for the project folders to answer. */
export const ADDRESS_BOOK_PROBE_TIMEOUT_MS = 2_000;
/** How long the search of the configured roots may take, in all. */
export const ADDRESS_BOOK_ROOTS_TIMEOUT_MS = 5_000;
/** The most folders the search visits under one root. */
export const ROOT_VISIT_MAX = 2_000;
/** How deep under a root the search looks: the root itself, its children and their children. */
export const ROOT_DEPTH = 2;
/** How long the chat waits for a due rebuild when it already has a book to show. */
export const ADDRESS_BOOK_CHAT_WAIT_MS = 1_000;
/** The most projects a book holds. */
export const ADDRESS_BOOK_MAX = 2_000;

const HANDLE_MAX = 64;
const ALIASES_MAX = 200;
const ROOTS_MAX = 20;
const SKIPPED_FOLDERS = new Set(["node_modules"]);

export type AddressBookSource = "registry" | "desktop" | "sessions" | "root";
const SOURCE_ORDER: readonly AddressBookSource[] = ["registry", "desktop", "sessions", "root"];

export interface AddressBookEntry {
  /** What the owner types after `@`. Unique in the book. */
  readonly handle: string;
  readonly name: string;
  /** The folder, as its first source names it. */
  readonly path: string;
  /** Every source that named it, in {@link SOURCE_ORDER}. */
  readonly sources: readonly AddressBookSource[];
  /** The handle comes from `aliases` in `projects.json`. */
  readonly alias?: true;
  /** A git worktree (`.git` is a file). Listed after the main checkouts. */
  readonly worktree?: true;
  /** The folder did not answer in this refresh: this is the entry the last book had. */
  readonly stale?: true;
}

export interface AddressBook {
  readonly schemaVersion: 1;
  readonly refreshedAt: string;
  readonly projects: readonly AddressBookEntry[];
  /** Candidates left out: no `.metaproject/index.md` (folder gone, or never initialized), or over the bound. */
  readonly skipped: number;
  readonly warnings: readonly string[];
}

export interface AddressBookSettings {
  readonly roots: readonly string[];
  /** Handle → folder. An alias wins over a derived handle. */
  readonly aliases: Readonly<Record<string, string>>;
}

/** The flag (ADR-0005 decision 6). Off unless exactly `1`. */
export function addressBookEnabled(env: Readonly<Record<string, string | undefined>> = process.env, dir?: string): boolean {
  return assistantSwitchOn("addressBook", env, dir);
}

export function addressBookPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ADDRESS_BOOK_FILE);
}

export function desktopProjectsPath(dir?: string): string {
  return path.join(assistantDirPath(dir), DESKTOP_PROJECTS_FILE);
}

export function addressBookSettingsPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ADDRESS_BOOK_SETTINGS_FILE);
}

/**
 * A name as a handle: lowercase, whitespace as `-`, only `[a-z0-9._-]`, no leading or trailing `-` or `.`, at most
 * {@link HANDLE_MAX} characters. A name with nothing left is `project`.
 */
export function slugHandle(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\s+/gu, "-")
    .replace(/[^a-z0-9._-]/gu, "")
    .replace(/-{2,}/gu, "-")
    .replace(/^[-.]+|[-.]+$/gu, "")
    .slice(0, HANDLE_MAX)
    .replace(/[-.]+$/gu, "");
  return slug.length > 0 ? slug : "project";
}

/** A handle as typed after `@`: segments of {@link slugHandle} joined by `/`. */
export function isHandle(value: string): boolean {
  return value.split("/").every((segment) => segment.length > 0 && slugHandle(segment) === segment);
}

// ---------------------------------------------------------------------------------------------------------------------
// Stored files

/** The settings in `projects.json`. Absent: no roots and no aliases. A bad file or entry is a warning, never a throw. */
export function loadAddressBookSettings(dir?: string): { readonly settings: AddressBookSettings; readonly warnings: readonly string[] } {
  const empty: AddressBookSettings = { roots: [], aliases: {} };
  const read = readConfigFile(addressBookSettingsPath(dir));
  if (!read.ok) {
    return isDefiniteAbsence(read.reason) ? { settings: empty, warnings: [] } : { settings: empty, warnings: [`projects.json cannot be read (${read.reason})`] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return { settings: empty, warnings: ["projects.json is not valid JSON; no roots or aliases are used"] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { settings: empty, warnings: ["projects.json must be a JSON object; no roots or aliases are used"] };
  }
  const doc = raw as Record<string, unknown>;
  const warnings: string[] = [];
  const roots: string[] = [];
  if (doc["roots"] !== undefined) {
    if (!Array.isArray(doc["roots"])) warnings.push("projects.json: roots must be a list of absolute folders");
    else {
      for (const root of doc["roots"] as unknown[]) {
        if (typeof root !== "string" || !path.isAbsolute(root) || sanitizeForDisplay(root) !== root) {
          warnings.push(`projects.json: root ${JSON.stringify(root)} is not an absolute folder and is ignored`);
          continue;
        }
        if (roots.length >= ROOTS_MAX) {
          warnings.push(`projects.json: only the first ${ROOTS_MAX} roots are searched`);
          break;
        }
        roots.push(root);
      }
    }
  }
  const aliases: Record<string, string> = {};
  if (doc["aliases"] !== undefined) {
    const list = doc["aliases"];
    if (typeof list !== "object" || list === null || Array.isArray(list)) warnings.push("projects.json: aliases must map a handle to an absolute folder");
    else {
      for (const [handle, folder] of Object.entries(list as Record<string, unknown>).slice(0, ALIASES_MAX)) {
        if (!isHandle(handle)) {
          warnings.push(`projects.json: alias ${JSON.stringify(handle)} is not a handle (lowercase a-z, 0-9, ".", "_", "-", parts joined by "/") and is ignored`);
          continue;
        }
        if (typeof folder !== "string" || !path.isAbsolute(folder) || sanitizeForDisplay(folder) !== folder) {
          warnings.push(`projects.json: alias ${handle} does not name an absolute folder and is ignored`);
          continue;
        }
        aliases[handle] = folder;
      }
    }
  }
  const extra = Object.keys(doc).filter((key) => key !== "roots" && key !== "aliases");
  if (extra.length > 0) warnings.push(`projects.json: unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")} ignored`);
  return { settings: { roots, aliases }, warnings };
}

/** Keep Desktop's project list (the chat server calls it when Desktop states the list). */
export function storeDesktopProjects(dir: string | undefined, projects: readonly DesktopProject[]): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(desktopProjectsPath(dir), `${JSON.stringify({ schemaVersion: 1, storedAt: new Date().toISOString(), projects }, null, 2)}\n`);
}

/** Desktop's project list as last stored; empty when none was stored or the file is refused (with a warning). */
export function readStoredDesktopProjects(dir?: string): { readonly projects: readonly DesktopProject[]; readonly warning?: string } {
  const read = readConfigFile(desktopProjectsPath(dir));
  if (!read.ok) return isDefiniteAbsence(read.reason) ? { projects: [] } : { projects: [], warning: `Desktop's stored project list cannot be read (${read.reason})` };
  try {
    const parsed = parseDesktopProjects(JSON.parse(read.text));
    return "invalid" in parsed ? { projects: [], warning: `Desktop's stored project list is refused: ${parsed.invalid}` } : { projects: parsed.projects };
  } catch {
    return { projects: [], warning: "Desktop's stored project list is not valid JSON" };
  }
}

function isEntry(value: unknown): value is AddressBookEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry["handle"] === "string" &&
    typeof entry["name"] === "string" &&
    typeof entry["path"] === "string" &&
    Array.isArray(entry["sources"]) &&
    (entry["sources"] as unknown[]).every((source) => SOURCE_ORDER.includes(source as AddressBookSource))
  );
}

export type ReadAddressBookResult =
  | { readonly ok: true; readonly book: AddressBook }
  | { readonly ok: false; readonly reason: "absent" | "unreadable" | "invalid"; readonly detail: string };

/** The stored book. */
export function readAddressBook(dir?: string): ReadAddressBookResult {
  const read = readConfigFile(addressBookPath(dir));
  if (!read.ok) {
    return isDefiniteAbsence(read.reason)
      ? { ok: false, reason: "absent", detail: "no address book has been written yet" }
      : { ok: false, reason: "unreadable", detail: `the address book cannot be read (${read.reason})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return { ok: false, reason: "invalid", detail: "the address book is not valid JSON" };
  }
  const doc = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  if (doc["schemaVersion"] !== 1 || typeof doc["refreshedAt"] !== "string" || !Array.isArray(doc["projects"])) {
    return { ok: false, reason: "invalid", detail: "the address book is not a schema 1 book" };
  }
  const projects = (doc["projects"] as unknown[]).filter(isEntry);
  const warnings = Array.isArray(doc["warnings"]) ? (doc["warnings"] as unknown[]).filter((item): item is string => typeof item === "string") : [];
  const skipped = typeof doc["skipped"] === "number" && Number.isSafeInteger(doc["skipped"]) ? doc["skipped"] : 0;
  return { ok: true, book: { schemaVersion: 1, refreshedAt: doc["refreshedAt"], projects, skipped, warnings } };
}

export function writeAddressBook(dir: string | undefined, book: AddressBook): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(addressBookPath(dir), `${JSON.stringify(book, null, 2)}\n`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Handles

export interface HandleCandidate {
  readonly name: string;
  readonly path: string;
  readonly worktree?: boolean;
}

/**
 * One handle per candidate (ADR-0005 decision 3), by index. An alias naming a candidate's folder (or its real path in
 * `identity`) gives it that handle. The others take the slug of their name; when several share a slug, none keeps the
 * bare slug: each is qualified with its parent folders (`goodea/keryx`) until the group is unique. A derived handle
 * never takes an alias's handle.
 */
export function assignHandles(
  candidates: readonly HandleCandidate[],
  aliases: Readonly<Record<string, string>> = {},
  identity: (folder: string) => string = (folder) => path.resolve(folder),
): { readonly handles: readonly string[]; readonly aliased: ReadonlySet<number> } {
  const handles: (string | undefined)[] = candidates.map(() => undefined);
  const aliased = new Set<number>();
  const reserved = new Set<string>();
  const byFolder = new Map<string, number>();
  candidates.forEach((candidate, index) => byFolder.set(identity(candidate.path), index));
  for (const [handle, folder] of Object.entries(aliases)) {
    reserved.add(handle);
    const index = byFolder.get(identity(folder));
    if (index === undefined || handles[index] !== undefined) continue;
    handles[index] = handle;
    aliased.add(index);
  }
  const groups = new Map<string, number[]>();
  candidates.forEach((candidate, index) => {
    if (handles[index] !== undefined) return;
    const slug = slugHandle(candidate.name);
    groups.set(slug, [...(groups.get(slug) ?? []), index]);
  });
  for (const [slug, members] of groups) {
    if (members.length === 1 && !reserved.has(slug)) {
      handles[members[0] as number] = slug;
      continue;
    }
    const parents = members.map((index) => path.resolve(candidates[index]?.path ?? "").split(path.sep).filter((part) => part.length > 0).slice(0, -1).reverse());
    const deepest = Math.max(0, ...parents.map((list) => list.length));
    let placed = false;
    for (let depth = 1; depth <= deepest && !placed; depth += 1) {
      const qualified = parents.map((list) => [...list.slice(0, depth).reverse().map(slugHandle), slug].join("/"));
      if (new Set(qualified).size === qualified.length && qualified.every((handle) => !reserved.has(handle))) {
        members.forEach((index, at) => {
          handles[index] = qualified[at];
        });
        placed = true;
      }
    }
    if (!placed) {
      members.forEach((index, at) => {
        handles[index] = `${slug}~${at + 1}`;
      });
    }
  }
  return { handles: handles.map((handle) => handle ?? "project"), aliased };
}

// ---------------------------------------------------------------------------------------------------------------------
// Discovery

interface Candidate {
  path: string;
  name: string;
  sources: Set<AddressBookSource>;
}

export interface FolderProbe {
  /** `<folder>/.metaproject/index.md` is a file. */
  readonly indexed: boolean;
  /** `<folder>/.git` is a file: a git worktree. */
  readonly worktree: boolean;
  /** The folder's real path; undefined when it cannot be read. */
  readonly real?: string;
}

export interface AddressBookSeams {
  /** The probe of one folder. Reads the three facts {@link FolderProbe} names otherwise. */
  readonly probe?: (folder: string) => Promise<FolderProbe>;
  /** The subfolders of a folder (names only). A `readdir` otherwise. */
  readonly listFolders?: (folder: string) => Promise<readonly string[]>;
  readonly probeTimeoutMs?: number;
  readonly rootsTimeoutMs?: number;
  readonly now?: () => Date;
  /** The remote session registry's project folders. Read from `<keryx>/remote/sessions.json` otherwise. */
  readonly sessionProjects?: (dir: string | undefined) => readonly string[];
}

async function isFile(file: string, read: (file: string) => Promise<{ isFile(): boolean }>): Promise<boolean> {
  try {
    return (await read(file)).isFile();
  } catch {
    return false;
  }
}

async function defaultProbe(folder: string): Promise<FolderProbe> {
  const [indexed, worktree, real] = await Promise.all([
    isFile(path.join(folder, ".metaproject", "index.md"), stat),
    isFile(path.join(folder, ".git"), lstat),
    realpath(folder).catch(() => undefined),
  ]);
  return { indexed, worktree, ...(real === undefined ? {} : { real }) };
}

async function defaultListFolders(folder: string): Promise<readonly string[]> {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Probes still in flight, per probe function and folder: a folder that hangs holds one check, however many refreshes ask. */
const probesInFlight = new WeakMap<(folder: string) => Promise<FolderProbe>, Map<string, Promise<FolderProbe>>>();

function probeOnce(probe: (folder: string) => Promise<FolderProbe>, folder: string): Promise<FolderProbe> {
  let inFlight = probesInFlight.get(probe);
  if (inFlight === undefined) {
    inFlight = new Map();
    probesInFlight.set(probe, inFlight);
  }
  const running = inFlight.get(folder);
  if (running !== undefined) return running;
  const pending = inFlight;
  const started: Promise<FolderProbe> = probe(folder)
    .catch((): FolderProbe => ({ indexed: false, worktree: false }))
    .finally(() => {
      if (pending.get(folder) === started) pending.delete(folder);
    });
  pending.set(folder, started);
  return started;
}

function defaultSessionProjects(dir: string | undefined): readonly string[] {
  const read = readConfigFile(path.join(remoteDirPath(dir), REGISTRY_FILE));
  if (!read.ok) return [];
  try {
    const records = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    if (!Array.isArray(records)) return [];
    return records
      .map((record) => (typeof record === "object" && record !== null ? (record as Record<string, unknown>)["project"] : undefined))
      .filter((project): project is string => typeof project === "string" && path.isAbsolute(project) && sanitizeForDisplay(project) === project);
  } catch {
    return [];
  }
}

/** Folders under `root`, `ROOT_DEPTH` levels deep, that hold `.metaproject/index.md` candidates (checked later). */
async function searchRoot(
  root: string,
  listFolders: (folder: string) => Promise<readonly string[]>,
  stopped: () => boolean,
): Promise<{ readonly folders: readonly string[]; readonly cut: boolean }> {
  const found: string[] = [root];
  let level: string[] = [root];
  let visited = 1;
  for (let depth = 1; depth <= ROOT_DEPTH; depth += 1) {
    const next: string[] = [];
    for (const folder of level) {
      if (stopped()) return { folders: found, cut: true };
      for (const name of await listFolders(folder)) {
        if (name.startsWith(".") || SKIPPED_FOLDERS.has(name)) continue;
        if (visited >= ROOT_VISIT_MAX) return { folders: found, cut: true };
        visited += 1;
        const child = path.join(folder, name);
        next.push(child);
        found.push(child);
      }
    }
    level = next;
  }
  return { folders: found, cut: false };
}

function displayName(folder: string): string {
  const resolved = path.resolve(folder);
  return path.basename(resolved) || resolved;
}

/**
 * Build the book from its sources (see the file header). `previous` gives the entries kept for folders that do not
 * answer. Never throws: a source that cannot be read is a warning.
 */
export async function discoverAddressBook(options: { readonly dir?: string; readonly previous?: AddressBook; readonly seams?: AddressBookSeams } = {}): Promise<AddressBook> {
  const { dir, seams = {} } = options;
  const warnings: string[] = [];
  const settings = loadAddressBookSettings(dir);
  warnings.push(...settings.warnings);
  const candidates = new Map<string, Candidate>();
  const add = (folder: string, name: string | undefined, source: AddressBookSource): void => {
    const key = path.resolve(folder);
    const known = candidates.get(key);
    if (known !== undefined) {
      known.sources.add(source);
      return;
    }
    candidates.set(key, { path: folder, name: name ?? displayName(folder), sources: new Set([source]) });
  };

  for (const entry of loadProjectRegistry(dir, (message) => warnings.push(`project registry: ${message}`)).projects) add(entry.path, entry.displayName, "registry");
  const desktop = readStoredDesktopProjects(dir);
  if (desktop.warning !== undefined) warnings.push(desktop.warning);
  for (const project of desktop.projects) add(project.path, project.name, "desktop");
  for (const folder of (seams.sessionProjects ?? defaultSessionProjects)(dir)) add(folder, undefined, "sessions");

  const listFolders = seams.listFolders ?? defaultListFolders;
  if (settings.settings.roots.length > 0) {
    const rootsDeadline = Date.now() + (seams.rootsTimeoutMs ?? ADDRESS_BOOK_ROOTS_TIMEOUT_MS);
    for (const root of settings.settings.roots) {
      const searched = await searchRoot(root, listFolders, () => Date.now() >= rootsDeadline);
      if (searched.cut) warnings.push(`roots: the search of ${root} stopped early (at most ${ROOT_VISIT_MAX} folders and ${(seams.rootsTimeoutMs ?? ADDRESS_BOOK_ROOTS_TIMEOUT_MS) / 1000} s)`);
      for (const folder of searched.folders) add(folder, undefined, "root");
    }
  }

  const probe = seams.probe ?? defaultProbe;
  const waitMs = seams.probeTimeoutMs ?? ADDRESS_BOOK_PROBE_TIMEOUT_MS;
  const TIMED_OUT = Symbol("timed-out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), waitMs);
  });
  const previousByPath = new Map((options.previous?.projects ?? []).map((entry) => [path.resolve(entry.path), entry]));
  let probed: { candidate: Candidate; answer: FolderProbe | typeof TIMED_OUT }[];
  try {
    probed = await Promise.all(
      [...candidates.values()].map(async (candidate) => ({ candidate, answer: await Promise.race([probeOnce(probe, candidate.path), deadline]) })),
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  let skipped = 0;
  let staleCount = 0;
  // One row per folder: two candidates whose real paths agree are merged into the first.
  const rows: { name: string; path: string; sources: Set<AddressBookSource>; worktree: boolean; stale: boolean; identity: string }[] = [];
  const byIdentity = new Map<string, number>();
  for (const { candidate, answer } of probed) {
    if (answer === TIMED_OUT) {
      const kept = previousByPath.get(path.resolve(candidate.path));
      if (kept === undefined) {
        skipped += 1;
        continue;
      }
      staleCount += 1;
      rows.push({ name: kept.name, path: kept.path, sources: candidate.sources, worktree: kept.worktree === true, stale: true, identity: path.resolve(kept.path) });
      continue;
    }
    if (!answer.indexed) {
      skipped += 1;
      continue;
    }
    const identity = answer.real ?? path.resolve(candidate.path);
    const at = byIdentity.get(identity);
    if (at !== undefined) {
      for (const source of candidate.sources) rows[at]?.sources.add(source);
      continue;
    }
    byIdentity.set(identity, rows.length);
    rows.push({ name: candidate.name, path: candidate.path, sources: candidate.sources, worktree: answer.worktree, stale: false, identity });
  }
  if (staleCount > 0) warnings.push(`${staleCount} project folder${staleCount === 1 ? "" : "s"} did not answer within ${waitMs / 1000} s; their last entries are kept and marked stale`);
  if (rows.length > ADDRESS_BOOK_MAX) {
    skipped += rows.length - ADDRESS_BOOK_MAX;
    warnings.push(`only the first ${ADDRESS_BOOK_MAX} projects are kept`);
    rows.length = ADDRESS_BOOK_MAX;
  }

  const identities = new Map(rows.map((row) => [path.resolve(row.path), row.identity]));
  const { handles, aliased } = assignHandles(rows, settings.settings.aliases, (folder) => identities.get(path.resolve(folder)) ?? path.resolve(folder));
  for (const [handle, folder] of Object.entries(settings.settings.aliases)) {
    const target = identities.get(path.resolve(folder)) ?? path.resolve(folder);
    if (!rows.some((row) => row.identity === target)) warnings.push(`projects.json: alias ${handle} names ${folder}, which is not a keryx project in the book`);
  }
  const projects: AddressBookEntry[] = rows.map((row, index) => ({
    handle: handles[index] as string,
    name: sanitizeForDisplay(row.name),
    path: row.path,
    sources: SOURCE_ORDER.filter((source) => row.sources.has(source)),
    ...(aliased.has(index) ? { alias: true as const } : {}),
    ...(row.worktree ? { worktree: true as const } : {}),
    ...(row.stale ? { stale: true as const } : {}),
  }));
  projects.sort((a, b) => Number(a.worktree === true) - Number(b.worktree === true) || a.handle.localeCompare(b.handle));
  return { schemaVersion: 1, refreshedAt: (seams.now ?? (() => new Date()))().toISOString(), projects, skipped, warnings };
}

/** Discover and write the book. Returns the book written. */
export async function refreshAddressBook(options: { readonly dir?: string; readonly seams?: AddressBookSeams } = {}): Promise<AddressBook> {
  const stored = readAddressBook(options.dir);
  const book = await discoverAddressBook({ ...options, ...(stored.ok ? { previous: stored.book } : {}) });
  writeAddressBook(options.dir, book);
  return book;
}

/**
 * True when nobody keeps `book` fresh: a source file changed after it was written, or it missed two of the daemon's
 * refreshes (the daemon is not running). A running daemon catches a changed file within {@link ADDRESS_BOOK_CHECK_MS}.
 */
export async function addressBookDue(book: AddressBook, dir?: string, now: number = Date.now()): Promise<boolean> {
  const written = Date.parse(book.refreshedAt);
  if (!Number.isFinite(written) || now - written >= 2 * ADDRESS_BOOK_REFRESH_MS) return true;
  const changed = await Promise.all(watchedFiles(dir).map((file) => stat(file).then((info) => info.mtimeMs, () => 0)));
  return changed.some((at) => at > written);
}

// ---------------------------------------------------------------------------------------------------------------------
// The daemon's refresher

export interface AddressBookRefresher {
  /** The book in memory: the last one this refresher wrote, or undefined before its first refresh ends. */
  current(): AddressBook | undefined;
  /** Refresh now; a refresh already running is joined, not started again. */
  refresh(): Promise<AddressBook | undefined>;
  stop(): Promise<void>;
}

export interface AddressBookRefresherOptions {
  readonly dir?: string;
  readonly seams?: AddressBookSeams;
  readonly intervalMs?: number;
  readonly checkMs?: number;
  readonly onEvent?: (kind: "refreshed" | "refresh-failed", detail: string) => void;
}

/** The files whose change starts a refresh: the registry, Desktop's stored list, the settings, the session registry. */
function watchedFiles(dir: string | undefined): readonly string[] {
  return [projectRegistryPath(dir), desktopProjectsPath(dir), addressBookSettingsPath(dir), path.join(remoteDirPath(dir), REGISTRY_FILE)];
}

async function fingerprint(files: readonly string[]): Promise<string> {
  const times = await Promise.all(files.map((file) => stat(file).then((info) => `${info.mtimeMs}:${info.size}`, () => "-")));
  return times.join("|");
}

/**
 * Keep the book fresh while the daemon runs (ADR-0005 decision 2): a refresh at start, one whenever a source file
 * changes (checked every `checkMs`), and one at least every `intervalMs`. Never throws; a failed refresh is reported
 * through `onEvent` and tried again at the next check.
 */
export function startAddressBookRefresher(options: AddressBookRefresherOptions = {}): AddressBookRefresher {
  const intervalMs = options.intervalMs ?? ADDRESS_BOOK_REFRESH_MS;
  const checkMs = options.checkMs ?? ADDRESS_BOOK_CHECK_MS;
  const files = watchedFiles(options.dir);
  let book: AddressBook | undefined;
  let running: Promise<AddressBook | undefined> | undefined;
  let lastPrint: string | undefined;
  let lastRefreshAt = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const refresh = (): Promise<AddressBook | undefined> => {
    if (running !== undefined) return running;
    running = (async () => {
      try {
        const before = await fingerprint(files);
        const next = await refreshAddressBook({ ...(options.dir === undefined ? {} : { dir: options.dir }), ...(options.seams === undefined ? {} : { seams: options.seams }) });
        book = next;
        lastPrint = before;
        lastRefreshAt = Date.now();
        options.onEvent?.("refreshed", `${next.projects.length} projects`);
        return next;
      } catch (error) {
        options.onEvent?.("refresh-failed", error instanceof Error ? error.message : String(error));
        return book;
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const check = async (): Promise<void> => {
    if (stopped) return;
    const due = Date.now() - lastRefreshAt >= intervalMs;
    if (due || (await fingerprint(files)) !== lastPrint) await refresh();
  };

  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void check().finally(schedule);
    }, checkMs);
  };

  void refresh().finally(schedule);
  return {
    current: () => book,
    refresh,
    stop: async () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      await running;
    },
  };
}
