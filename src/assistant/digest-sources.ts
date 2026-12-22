// What the daily digest is built from (AV-5.3): the journals that already exist, read and never written.
//
//   scheduled runs     each project's `runs.jsonl` (trigger/record.ts), for the projects of the address book
//   waits, expired     the request registry's journal; a relayed request with no registry record from the broker's rows
//   driven sessions    the sessions with a topic of their own (session-topics.ts), dated by the session store
//   shell commands     the assistant chat's shell audit journal
//   project digests    each digest schedule's delivery state
//
// A source that cannot be read, or a project that does not answer in time, is a named problem in the digest.

import path from "node:path";
import { readDeliveryState, type DeliveryStatus } from "../scheduler/digest-delivery";
import { listSessions } from "../session/store";
import { readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { addressBookEnabled, discoverAddressBook, readAddressBook, type AddressBookEntry } from "./address-book";
import { listPending } from "./broker";
import { buildDigest, isProjectDigest, type Digest, type DigestInput, type DigestProblem, type DigestRun, type DigestSession, type DigestSpend, type DigestWaiting } from "./digest";
import { fileRequestStore, RequestRegistry, type RequestRecord } from "./request-registry";
import { listSessionTopics } from "./session-topics";
import { fileShellAuditStore, readShellAudit } from "./shell-audit";
import { processIsAlive } from "./telegram-runtime";

/** How long one project's run record may take to answer. */
const PROJECT_TIMEOUT_MS = 3_000;
/** How long all of them may take together; a project not read by then is named. */
const PROJECTS_TIMEOUT_MS = 10_000;
const PROJECTS_AT_ONCE = 8;

export interface DigestWindow {
  readonly since: Date;
  readonly until: Date;
}

/** The spend of a window (exclusive `since`, inclusive `until`). A throw is shown as "could not be read". */
export type DigestSpendReader = (window: DigestWindow) => DigestSpend | undefined | Promise<DigestSpend | undefined>;

export interface DigestSourceOptions extends DigestWindow {
  /** The user-global keryx directory seam. */
  readonly dir?: string;
  readonly timeZone?: string;
  /** The session data directory seam. */
  readonly dataDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isAlive?: (pid: number) => boolean;
  /** Absent: the digest says spend is not tracked yet. */
  readonly spend?: DigestSpendReader;
  readonly readRuns?: typeof readTriggerRuns;
  readonly projectTimeoutMs?: number;
}

type InWindow = (iso: string) => boolean;

async function projectsOf(options: DigestSourceOptions, problems: DigestProblem[]): Promise<readonly AddressBookEntry[]> {
  const { dir } = options;
  const stored = readAddressBook(dir);
  if (!stored.ok && stored.reason !== "absent") problems.push({ where: "address book", reason: stored.detail });
  if (stored.ok && addressBookEnabled(options.env ?? process.env, dir)) return stored.book.projects;
  // With the address book off nobody keeps the stored one fresh, so it is looked up here, without writing it.
  return (await discoverAddressBook(dir === undefined ? {} : { dir })).projects;
}

async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** What became of the message of digest run `record`, when the schedule's queue still names it. */
async function deliveryOf(project: string, record: TriggerRunRecord): Promise<DeliveryStatus | undefined> {
  const runId = record.agentTask?.runId;
  if (runId === undefined) return undefined;
  const state = await readDeliveryState(project, record.trigger);
  const last = state.last?.runId === runId ? state.last.status : undefined;
  return last ?? (state.pending.some((item) => item.runId === runId) ? "pending" : undefined);
}

/** One project's runs in the window, or why they are missing. */
async function runsOf(project: AddressBookEntry, options: DigestSourceOptions, inWindow: InWindow): Promise<DigestRun[] | string> {
  const read = await (options.readRuns ?? readTriggerRuns)(project.path);
  if (read.state === "absent") return [];
  // The reader's own reason is long and names files of this machine; the message needs only what is wrong.
  if (read.state === "unreadable") return "its record of scheduled runs is damaged or cannot be read, so its runs are missing here";
  const runs: DigestRun[] = [];
  const looked = new Set<string>();
  for (const record of read.records.filter((item) => inWindow(item.at)).reverse()) {
    // Only the newest run of a digest schedule is shown, so only its delivery is looked up.
    const look = isProjectDigest(record) && !looked.has(record.trigger);
    if (look) looked.add(record.trigger);
    const delivery = look ? await deliveryOf(project.path, record) : undefined;
    runs.push({ project: project.handle, record, ...(delivery === undefined ? {} : { delivery }) });
  }
  return runs;
}

async function collectRuns(options: DigestSourceOptions, problems: DigestProblem[], inWindow: InWindow): Promise<DigestRun[]> {
  const projects = await projectsOf(options, problems);
  const deadline = Date.now() + PROJECTS_TIMEOUT_MS;
  const results = projects.map((): DigestRun[] => []);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < projects.length; index = next++) {
      const project = projects[index] as AddressBookEntry;
      const left = Math.min(options.projectTimeoutMs ?? PROJECT_TIMEOUT_MS, deadline - Date.now());
      // A stale entry's folder did not answer the last refresh: it is named, not touched.
      const read = project.stale === true || left <= 0 ? undefined : await within(runsOf(project, options, inWindow).catch(() => "its record of scheduled runs cannot be read"), left);
      if (Array.isArray(read)) results[index] = read;
      else problems.push({ where: project.handle, reason: read ?? "its folder did not answer in time, so its runs are missing here" });
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROJECTS_AT_ONCE, projects.length) }, worker));
  // A run record a project tracks in git is in its worktrees too: the main checkout, listed first, keeps the run.
  const seen = new Set<string>();
  return results.flatMap((runs, index) =>
    runs.filter(({ record }) => {
      const key = `${record.at}\0${record.trigger}\0${record.agentTask?.runId ?? record.dispatch?.runId ?? ""}`;
      if (projects[index]?.worktree === true && seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  );
}

function collectRequests(options: DigestSourceOptions, problems: DigestProblem[], inWindow: InWindow): { waiting: DigestWaiting[]; expired: RequestRecord[] } {
  const { registry, problems: found } = RequestRegistry.load(fileRequestStore(options.dir));
  if (found.length > 0) problems.push({ where: "request journal", reason: "it is damaged or cannot be read, so requests may be missing here" });
  const isAlive = options.isAlive ?? processIsAlive;
  const waiting = registry.list({ state: "open" }).map(
    (record): DigestWaiting => ({
      what: record.question?.text ?? record.permission?.title ?? "",
      since: record.history[0]?.at ?? "",
      ...(record.source.project === undefined ? {} : { project: path.basename(record.source.project) }),
      ...(isAlive(Number(record.owner.split("/")[0])) ? {} : { askerEnded: true }),
    }),
  );
  // A terminal session relays its requests without a registry record; they wait on the owner just the same.
  for (const row of listPending(options.dir)) {
    if (row.registryId === undefined) waiting.push({ project: path.basename(row.project), what: `${row.tool}: ${row.reason}`, since: row.raisedAt });
  }
  return { waiting, expired: registry.list({ state: "expired" }).filter((record) => inWindow(record.history.at(-1)?.at ?? "")) };
}

function collectSessions(options: DigestSourceOptions, problems: DigestProblem[], inWindow: InWindow): DigestSession[] {
  const byProject = new Map<string, Set<string>>();
  for (const topic of listSessionTopics(options.dir)) {
    if (topic.closed === true) continue;
    byProject.set(topic.project, (byProject.get(topic.project) ?? new Set<string>()).add(topic.sessionId));
  }
  const sessions: DigestSession[] = [];
  for (const [folder, ids] of byProject) {
    const project = path.basename(folder);
    try {
      for (const summary of listSessions(folder, options.dataDir)) {
        if (ids.has(summary.id) && inWindow(summary.updatedAt)) sessions.push({ project, title: summary.title, updatedAt: summary.updatedAt });
      }
    } catch {
      problems.push({ where: project, reason: "its sessions cannot be read" });
    }
  }
  return sessions;
}

/** Read every source for the window. A source that cannot be read becomes a problem, never a throw. */
export async function collectDigest(options: DigestSourceOptions): Promise<DigestInput> {
  const { since, until } = options;
  const inWindow: InWindow = (iso) => {
    const at = Date.parse(iso);
    return at > since.getTime() && at <= until.getTime();
  };
  const problems: DigestProblem[] = [];
  const runs = await collectRuns(options, problems, inWindow);
  const { waiting, expired } = collectRequests(options, problems, inWindow);
  const sessions = collectSessions(options, problems, inWindow);
  const audit = readShellAudit(fileShellAuditStore(options.dir));
  if (audit.problems.length > 0) problems.push({ where: "shell audit journal", reason: "it is damaged or cannot be read, so shell commands may be missing here" });
  const commands = audit.records.filter((record) => inWindow(record.startedAt));
  let spend: DigestInput["spend"];
  try {
    spend = await options.spend?.({ since, until });
  } catch {
    spend = "unreadable";
  }
  return {
    since,
    until,
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    runs,
    waiting,
    expired,
    sessions,
    shell: { commands: commands.length, failed: commands.filter((record) => record.end?.isError === true).length },
    problems,
    ...(spend === undefined ? {} : { spend }),
  };
}

/** Read the sources and build the digest, scrubbed the way a scheduled run's notification is. */
export async function readDigest(options: DigestSourceOptions): Promise<Digest> {
  // Loaded only when a digest is built: it brings the whole agent-task runner with it.
  const { scrubGrantedOutput } = await import("../commands/trigger-agent-task");
  const env = { ...(options.env ?? process.env) };
  return buildDigest(await collectDigest(options), (raw) => scrubGrantedOutput(raw, env));
}
