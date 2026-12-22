// The projects the assistant tools offer, and their bounded check (flow 541, review r1 F-027).
//
// Two sources: the CLI project registry (`lib/project-registry.ts`, projects someone ran `keryx init` in) and Keryx
// Desktop's own project list (its recent and saved local projects), which Desktop states to keryx with
// `_keryx/assistant/desktop_projects` (`assistant-projects.ts`). Desktop never writes the registry, so without its list
// the assistant would not know a project shown in Desktop's rail. The two are merged by path; a project need not be
// keryx-initialized to be offered.
//
// The registry keeps entries whose folder is gone (an unmounted disk is not an instruction to forget a project, and
// temporary test projects pile up there). The assistant does not offer those: each path is checked, and a row whose
// folder no longer exists is marked `gone` for the tools to leave out. Nothing is removed from the registry.
//
// `listProjects` of the registry checks each entry with a synchronous `statSync`. A registered project on a
// hard-mounted network volume that stopped answering blocks that call until the mount gives up, and on the ACP
// connection's single event loop that stalls every frame of the assistant session. So the assistant's own tools read
// the registry file, then check the paths asynchronously under one shared deadline. A path whose check has not
// answered by then is kept and marked `stale`, so the tool still answers and says what it did not confirm. An
// abandoned check cannot be cancelled: it holds one thread of the runtime's file-system worker pool until the mount
// answers. So a check still in flight is remembered per path (review r2 F-021, F-035): a later call races that same
// check against its own deadline instead of starting another, and the entry is dropped once the check settles.
// However many calls arrive, a path that does not answer holds at most one worker per check.
//
// One folder can be named two ways: `/tmp/x` and `/private/tmp/x`, a symlink, or another case on a case-insensitive
// disk. The registry records a project by its real path (`projectIdentity`); Desktop states the path it opened. So the
// check also reads each folder's real path, and rows that name the same folder are one row, named as the registry
// names it. The real paths learned are remembered, so the synchronous read (`lastKnownAssistantProjects`) merges them
// the same way without touching the file system.

import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInitializedProjectAsync, loadProjectRegistry, type ProjectEntry } from "../lib/project-registry";
import type { DesktopProject } from "./assistant-projects";

/** How long the assistant tools wait, in all, for the project paths to answer. */
export const PROJECT_REFRESH_TIMEOUT_MS = 2_000;

/** One project the assistant may address: a registry entry, a project Keryx Desktop knows, or both. */
export interface AssistantProject {
  /** The folder; what a send names. A registry entry's recorded path when the project is registered. */
  readonly path: string;
  readonly displayName: string;
  /** The registry's id; only a registered project has one. */
  readonly projectId?: string;
  /** In the CLI project registry. */
  readonly registered: boolean;
  /** In Keryx Desktop's project list. */
  readonly desktop: boolean;
  /** The folder holds a `.metaproject/` directory. Absent when it was not checked (the synchronous read, or `stale`). */
  readonly initialized?: boolean;
  readonly registeredAt?: string;
  readonly lastSeenAt?: string;
  /** The folder did not answer within the deadline: whether it exists is unknown. */
  readonly stale?: true;
  /** The folder no longer exists. The tools do not offer such a project. */
  readonly gone?: true;
  /** What the owner types after `@` for it (ADR-0005): set from the address book when `KERYX_ASSISTANT_ADDRESS_BOOK=1`. */
  readonly handle?: string;
  /** Only the address book holds it (found through the session registry or a configured root). */
  readonly addressBook?: true;
}

export interface ProjectRefreshSeams {
  /** True when `<projectPath>/.metaproject` is a directory. The registry's `isInitializedProjectAsync` otherwise. */
  readonly initialized?: (projectPath: string) => Promise<boolean>;
  /** True when `projectPath` is a directory. A `stat` otherwise. */
  readonly exists?: (projectPath: string) => Promise<boolean>;
  /** The folder's real path (symlinks and case resolved); undefined when it cannot be read. A `realpath` otherwise. */
  readonly identity?: (projectPath: string) => Promise<string | undefined>;
  /** `PROJECT_REFRESH_TIMEOUT_MS` otherwise. */
  readonly timeoutMs?: number;
}

type PathCheck<T> = (projectPath: string) => Promise<T>;

/** Checks still in flight, per checker and path. A checker's map lives as long as the checker does. */
const checksInFlight = new WeakMap<PathCheck<unknown>, Map<string, Promise<unknown>>>();

/**
 * The check of `projectPath`: the one still in flight for it, or a new one that is remembered until it settles. A
 * check that throws answers `failed` (for a boolean check: a path that is not there, the same as the shared helper).
 */
function checkOnce<T>(check: PathCheck<T>, projectPath: string, failed: T): Promise<T> {
  let inFlight = checksInFlight.get(check as PathCheck<unknown>);
  if (inFlight === undefined) {
    inFlight = new Map();
    checksInFlight.set(check as PathCheck<unknown>, inFlight);
  }
  const running = inFlight.get(projectPath);
  if (running !== undefined) return running as Promise<T>;
  const pending = inFlight;
  const started: Promise<T> = check(projectPath)
    .catch(() => failed)
    .finally(() => {
      if (pending.get(projectPath) === started) pending.delete(projectPath);
    });
  pending.set(projectPath, started);
  return started;
}

async function realPathOf(projectPath: string): Promise<string | undefined> {
  try {
    return await realpath(projectPath);
  } catch {
    return undefined;
  }
}

/** The real paths the checks learned, by resolved path; bounded, so a long session does not collect one per path forever. */
const knownIdentities = new Map<string, string>();
const KNOWN_IDENTITIES_MAX = 2_000;

function learnIdentity(projectPath: string, identity: string): void {
  if (knownIdentities.size >= KNOWN_IDENTITIES_MAX) knownIdentities.clear();
  knownIdentities.set(path.resolve(projectPath), identity);
}

async function isFolder(projectPath: string): Promise<boolean> {
  try {
    return (await stat(projectPath)).isDirectory();
  } catch {
    return false;
  }
}

/** A path as compared across the two sources: its real path when a check learned it, else resolved. */
function samePathKey(projectPath: string): string {
  const resolved = path.resolve(projectPath);
  return knownIdentities.get(resolved) ?? resolved;
}

/**
 * Rows that name one folder (`keyOf`) as one row: the registered row stays, named and addressed as the registry has it,
 * and takes `desktop` from the others. Two registered rows are never merged (each keeps its projectId).
 */
function collapse(rows: readonly AssistantProject[], keyOf: (row: AssistantProject) => string): AssistantProject[] {
  const out: AssistantProject[] = [];
  const byKey = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row);
    const at = byKey.get(key);
    const kept = at === undefined ? undefined : out[at];
    if (at === undefined || kept === undefined || (kept.registered && row.registered)) {
      if (at === undefined) byKey.set(key, out.length);
      out.push(row);
      continue;
    }
    const base = row.registered ? row : kept;
    out[at] = { ...base, registered: kept.registered || row.registered, desktop: kept.desktop || row.desktop };
  }
  return out;
}

function fromRegistry(entry: ProjectEntry): AssistantProject {
  return {
    path: entry.path,
    displayName: entry.displayName,
    projectId: entry.projectId,
    registered: true,
    desktop: false,
    registeredAt: entry.registeredAt,
    ...(entry.lastSeenAt !== undefined ? { lastSeenAt: entry.lastSeenAt } : {}),
  };
}

/**
 * The registry's entries and Desktop's projects as one list, merged by path: a project in both is one row, named as
 * the registry names it. Desktop's projects that are not registered follow, in Desktop's order.
 */
export function mergeAssistantProjects(registry: readonly ProjectEntry[], desktop: readonly DesktopProject[] | undefined): AssistantProject[] {
  const rows: AssistantProject[] = [
    ...registry.map(fromRegistry),
    ...(desktop ?? []).map((project): AssistantProject => {
      const resolved = path.resolve(project.path);
      return { path: project.path, displayName: project.name ?? (path.basename(resolved) || resolved), registered: false, desktop: true };
    }),
  ];
  return collapse(rows, (row) => samePathKey(row.path));
}

/** The projects exactly as recorded: one small file read, no check of any project path. */
export function lastKnownAssistantProjects(
  dir: string | undefined,
  desktop: readonly DesktopProject[] | undefined,
  onWarn: (message: string) => void,
): readonly AssistantProject[] {
  return mergeAssistantProjects(loadProjectRegistry(dir, onWarn).projects, desktop);
}

/** The projects with each folder checked, bounded: see the file header. A folder that is gone is marked, not dropped. */
export async function listAssistantProjects(
  dir: string | undefined,
  desktop: readonly DesktopProject[] | undefined,
  onWarn: (message: string) => void,
  seams: ProjectRefreshSeams = {},
): Promise<readonly AssistantProject[]> {
  const rows = lastKnownAssistantProjects(dir, desktop, onWarn);
  const initialized = seams.initialized ?? isInitializedProjectAsync;
  const exists = seams.exists ?? isFolder;
  const identity = seams.identity ?? realPathOf;
  const waitMs = seams.timeoutMs ?? PROJECT_REFRESH_TIMEOUT_MS;
  const TIMED_OUT = Symbol("timed-out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), waitMs);
  });
  const probe = async (projectPath: string): Promise<{ state: "initialized" | "folder" | "gone"; real?: string }> => {
    // The real path is read beside the folder checks, not before them: it adds no wait of its own.
    const [real, state] = await Promise.all([
      checkOnce(identity, projectPath, undefined),
      (async (): Promise<"initialized" | "folder" | "gone"> => {
        if (await checkOnce(initialized, projectPath, false)) return "initialized";
        return (await checkOnce(exists, projectPath, false)) ? "folder" : "gone";
      })(),
    ]);
    if (real === undefined) return { state };
    learnIdentity(projectPath, real);
    return { state, real };
  };
  try {
    const keys = new Map<AssistantProject, string>();
    const probed = await Promise.all(
      rows.map(async (row): Promise<AssistantProject> => {
        const answer = await Promise.race([probe(row.path), deadline]);
        if (answer === TIMED_OUT) return { ...row, stale: true };
        const checkedRow: AssistantProject = answer.state === "gone" ? { ...row, gone: true } : { ...row, initialized: answer.state === "initialized" };
        if (answer.real !== undefined) keys.set(checkedRow, answer.real);
        return checkedRow;
      }),
    );
    const checked = collapse(probed, (row) => keys.get(row) ?? samePathKey(row.path));
    const stale = checked.filter((row) => row.stale === true).length;
    if (stale > 0) {
      onWarn(
        `projects: ${stale} project path${stale === 1 ? "" : "s"} did not answer within ${Math.round(waitMs / 100) / 10} s; ` +
          "whether their folders exist is unknown, and they are marked stale",
      );
    }
    return checked;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
