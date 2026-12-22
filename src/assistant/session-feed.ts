// The machine's live sessions, merged from three read-only sources (flow 540, task T5, R4, plan
// decision 3).
//
//   remote-registry  <keryx dir>/remote/sessions.json, the sessions that have Telegram remote control
//   session-lease    per project, sessions whose `active.lease` heartbeat is live (src/session/lease.ts)
//   bus-presence     per project, bus presence records with a live heartbeat (src/bus)
//
// The per-project sources walk the registry's projects, the address book's and Keryx Desktop's local projects
// (`feedProjects`), the same projects `projects_list` offers. A project Desktop knows but keryx neither registered nor
// put in the book (a folder never set up with `keryx init`) is read by `session-lease` only: that source reads keryx's
// own session store, never the project folder, so a folder on a hung mount cannot stall the feed.
//
// "Hub sessions" (src/acp/hub-sessions.ts) are sessions stored on the Team Hub, not live ones, and
// are not used.
//
// Read-only on purpose. The remote registry is read as a file, never through
// `SessionRegistry.load()`, which resets every live record's heartbeat to "now" so a restarted serve
// gives sessions a grace period; a second reader doing that would make dead sessions look alive. The
// stored heartbeat only moves on structural changes, so freshness cannot be judged from the file:
// the feed trusts the record's `status` and says so in the source report.
//
// Each source can fail alone. A source that throws, or that has nothing to read, is reported as
// `unavailable` with a reason and the others still answer. A per-project source that fails on some
// projects only is `partial`. `sourcesCovered` lists what actually contributed, so `status` can say
// what it could and could not see.
//
// `pendingCount` is the assistant's own rows by session id (src/assistant/broker.ts). A session that
// never opted in has no rows and reads 0; the assistant cannot count requests it was never given.

import path from "node:path";
import { listPresence, classifyPresence } from "../bus/presence";
import { resolveBusRoot } from "../bus/paths";
import { isDefiniteAbsence, readConfigFile } from "../lib/config-dir";
import { listProjects } from "../lib/project-registry";
import { REGISTRY_FILE, remoteDirPath } from "../remote/paths";
import { addressBookEnabled, readAddressBook, readStoredDesktopProjects } from "./address-book";
import { listSessions } from "../session/store";
import { sessionLeaseState } from "../session/lease";
import { pendingCountsBySession } from "./broker";

export type FeedSource = "remote-registry" | "session-lease" | "bus-presence";

/** Preference when one session id is seen by several sources: the name and project come from the first. */
const PRIORITY: readonly FeedSource[] = ["remote-registry", "bus-presence", "session-lease"];
/** Order of the source report. */
const REPORT_ORDER: readonly FeedSource[] = ["remote-registry", "session-lease", "bus-presence"];

/** Newest sessions per project whose lease is inspected; older ones cannot be live in practice. */
const LEASE_SESSIONS_PER_PROJECT = 200;
/** Projects a per-project source reads at the same time. */
const PROJECTS_AT_ONCE = 8;
const NAME_MAX = 80;

export interface FeedCandidate {
  sessionId: string;
  name: string;
  project: string;
}

export interface FeedRow extends FeedCandidate {
  /** The preferred source that saw this session. */
  source: FeedSource;
  /** Every source that saw it, in preference order. */
  seenBy: FeedSource[];
  pendingCount: number;
}

export interface FeedSourceReport {
  source: FeedSource;
  status: "ok" | "partial" | "unavailable";
  /** Candidates this source returned, before dedup. */
  count: number;
  reason?: string;
}

export interface SessionFeed {
  sessions: FeedRow[];
  sources: FeedSourceReport[];
  /** Sources that contributed (`ok` or `partial`). */
  sourcesCovered: FeedSource[];
}

type Maybe<T> = T | Promise<T>;

/** A project the per-project sources walk. `leasesOnly`: only `session-lease` reads it (see the file header). */
export interface FeedProject {
  path: string;
  leasesOnly?: boolean;
}

/** Seams. Production passes none (or only `dir`); tests inject each source. */
export interface SessionFeedDeps {
  /** The user-global keryx directory seam. */
  dir?: string;
  /** The directory that holds the address book, when it is not `dir` (the chat server's broker folder). */
  bookDir?: string;
  /** The session data directory seam (sessions, bus data-dir fallback). */
  dataDir?: string;
  now?: () => number;
  /** Projects the per-project sources walk. Default: {@link feedProjects}. */
  projects?: () => readonly FeedProject[];
  /**
   * Keryx Desktop's local projects as the chat's client last stated them. Absent, or undefined because no client stated
   * them yet: the copy stored for the address book (`readStoredDesktopProjects`), which may be empty.
   */
  desktop?: () => readonly { path: string }[] | undefined;
  remote?: () => Maybe<readonly FeedCandidate[]>;
  leases?: (projectPath: string) => Maybe<readonly FeedCandidate[]>;
  presence?: (projectPath: string) => Maybe<readonly FeedCandidate[]>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(text: string): string {
  return text.length <= NAME_MAX ? text : `${text.slice(0, NAME_MAX - 1)}…`;
}

function defaultRemote(dir: string | undefined): readonly FeedCandidate[] {
  const read = readConfigFile(path.join(remoteDirPath(dir), REGISTRY_FILE));
  if (!read.ok) {
    throw new Error(isDefiniteAbsence(read.reason) ? "no remote registry file (remote control is not set up)" : `remote registry cannot be read (${read.reason})`);
  }
  const doc: unknown = JSON.parse(read.text);
  const records = (doc as { records?: unknown } | null)?.records;
  if (!Array.isArray(records)) throw new Error("remote registry has no records list");
  const out: FeedCandidate[] = [];
  for (const record of records as unknown[]) {
    if (typeof record !== "object" || record === null) continue;
    const entry = record as Record<string, unknown>;
    if (entry.status !== "live") continue;
    if (typeof entry.sessionId !== "string" || typeof entry.name !== "string" || typeof entry.project !== "string") continue;
    out.push({ sessionId: entry.sessionId, name: clip(entry.name), project: entry.project });
  }
  return out;
}

function defaultLeases(deps: SessionFeedDeps, projectPath: string): readonly FeedCandidate[] {
  const out: FeedCandidate[] = [];
  for (const summary of listSessions(projectPath, deps.dataDir).slice(0, LEASE_SESSIONS_PER_PROJECT)) {
    const lease = sessionLeaseState(projectPath, summary.id, deps.dataDir);
    if (lease.state !== "live" && lease.state !== "mine") continue;
    const holderName = lease.holder?.name;
    out.push({
      sessionId: summary.id,
      name: clip(typeof holderName === "string" && holderName.length > 0 ? holderName : summary.title),
      project: projectPath,
    });
  }
  return out;
}

async function defaultPresence(deps: SessionFeedDeps, projectPath: string): Promise<readonly FeedCandidate[]> {
  const root = await resolveBusRoot(projectPath, { dataDir: deps.dataDir });
  const now = (deps.now ?? Date.now)();
  const live = (await listPresence(root.root)).filter((record) => classifyPresence(record, { now }) === "live");
  return live.map((record) => ({ sessionId: record.sessionId, name: clip(record.name), project: projectPath }));
}

/**
 * The active projects of the registry; with the address book on (ADR-0005), the stored book's projects: a project
 * Desktop or a configured root put in the book need not be registered. A stale entry's folder did not answer the last
 * refresh and is left out, so a hung mount is not touched. No book, or one that cannot be read: the registry alone.
 * Then Keryx Desktop's local projects that neither list holds, marked `leasesOnly`: the book keeps only folders set up
 * with keryx, while `projects_list` offers every project Desktop knows, so without them the live sessions of such a
 * project would be invisible.
 */
function feedProjects(dir: string | undefined, bookDir: string | undefined, desktop: () => readonly { path: string }[] | undefined): readonly FeedProject[] {
  const projects: FeedProject[] = listProjects(dir).filter((entry) => entry.state === "active").map((entry) => ({ path: entry.path }));
  const seen = new Set(projects.map((entry) => path.resolve(entry.path)));
  if (addressBookEnabled()) {
    const book = readAddressBook(bookDir);
    if (book.ok) {
      for (const entry of book.book.projects) {
        if (entry.stale === true || seen.has(path.resolve(entry.path))) continue;
        seen.add(path.resolve(entry.path));
        projects.push({ path: entry.path });
      }
    }
  }
  for (const entry of desktop() ?? readStoredDesktopProjects(bookDir).projects) {
    if (seen.has(path.resolve(entry.path))) continue;
    seen.add(path.resolve(entry.path));
    projects.push({ path: entry.path, leasesOnly: true });
  }
  return projects;
}

interface SourceRun {
  report: FeedSourceReport;
  candidates: readonly FeedCandidate[];
}

async function runGlobal(source: FeedSource, read: () => Maybe<readonly FeedCandidate[]>): Promise<SourceRun> {
  try {
    const candidates = await read();
    return { report: { source, status: "ok", count: candidates.length }, candidates };
  } catch (error) {
    return { report: { source, status: "unavailable", count: 0, reason: message(error) }, candidates: [] };
  }
}

async function runPerProject(
  source: FeedSource,
  projects: readonly FeedProject[] | Error,
  read: (projectPath: string) => Maybe<readonly FeedCandidate[]>,
): Promise<SourceRun> {
  if (projects instanceof Error) {
    return { report: { source, status: "unavailable", count: 0, reason: `project list unavailable: ${projects.message}` }, candidates: [] };
  }
  const candidates: FeedCandidate[] = [];
  const failures: string[] = [];
  // A few at a time, results in project order: an address book with a configured root can hold many projects.
  for (let at = 0; at < projects.length; at += PROJECTS_AT_ONCE) {
    const batch = projects.slice(at, at + PROJECTS_AT_ONCE);
    const settled = await Promise.allSettled(batch.map(async (project) => read(project.path)));
    settled.forEach((result, i) => {
      if (result.status === "fulfilled") candidates.push(...result.value);
      else failures.push(`${batch[i]?.path}: ${message(result.reason)}`);
    });
  }
  if (failures.length === 0) return { report: { source, status: "ok", count: candidates.length }, candidates };
  const status = failures.length === projects.length ? "unavailable" : "partial";
  return { report: { source, status, count: candidates.length, reason: failures.join("; ") }, candidates };
}

/** The machine's live sessions. Never throws: a failing source is reported, not fatal. */
export async function listLiveSessions(deps: SessionFeedDeps = {}): Promise<SessionFeed> {
  let projects: readonly FeedProject[] | Error;
  try {
    projects = deps.projects?.() ?? feedProjects(deps.dir, deps.bookDir ?? deps.dir, deps.desktop ?? (() => undefined));
  } catch (error) {
    projects = error instanceof Error ? error : new Error(String(error));
  }
  const busProjects = projects instanceof Error ? projects : projects.filter((project) => project.leasesOnly !== true);

  const runs = new Map<FeedSource, SourceRun>();
  runs.set("remote-registry", await runGlobal("remote-registry", deps.remote ?? (() => defaultRemote(deps.dir))));
  runs.set("session-lease", await runPerProject("session-lease", projects, deps.leases ?? ((project) => defaultLeases(deps, project))));
  runs.set("bus-presence", await runPerProject("bus-presence", busProjects, deps.presence ?? ((project) => defaultPresence(deps, project))));

  const merged = new Map<string, { candidate: FeedCandidate; seenBy: FeedSource[] }>();
  for (const source of PRIORITY) {
    for (const candidate of runs.get(source)?.candidates ?? []) {
      const existing = merged.get(candidate.sessionId);
      if (existing === undefined) {
        merged.set(candidate.sessionId, { candidate, seenBy: [source] });
      } else if (!existing.seenBy.includes(source)) {
        existing.seenBy.push(source);
      }
    }
  }

  let counts: Map<string, number>;
  try {
    counts = pendingCountsBySession(deps.dir);
  } catch {
    counts = new Map();
  }

  const sessions: FeedRow[] = [...merged.values()].map(({ candidate, seenBy }) => ({
    ...candidate,
    source: seenBy[0] ?? "remote-registry",
    seenBy,
    pendingCount: counts.get(candidate.sessionId) ?? 0,
  }));
  sessions.sort((a, b) => a.project.localeCompare(b.project) || a.sessionId.localeCompare(b.sessionId));

  const sources = REPORT_ORDER.map((source) => runs.get(source)?.report).filter((report): report is FeedSourceReport => report !== undefined);
  return {
    sessions,
    sources,
    sourcesCovered: sources.filter((report) => report.status !== "unavailable").map((report) => report.source),
  };
}
