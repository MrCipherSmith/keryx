// What the daily digest is built from (AV-5.3): the journals that already exist, read and never written.
//
//   scheduled runs     each project's `runs.jsonl` (trigger/record.ts), for the projects of the address book
//   waits, expired     the request registry's journal; a relayed request with no registry record from the broker's rows
//   driven sessions    the sessions with a topic of their own (session-topics.ts), dated by the session store
//   shell commands     the assistant chat's shell audit journal
//   project digests    each digest schedule's delivery state
//
// A source that cannot be read, or a project that does not answer in time, is a named problem in the digest. Damage in
// an append-only journal never goes away, so each problem has a key and the caller says which ones were told before:
// known damage is left out (what still parses is listed all the same), and a source that is missing as a whole stays
// named but is no reason to send a digest.
//
// Requests of project sessions: the registry holds every one of them, whether or not it may leave this machine
// (`relayDesktopSessions`, `KERYX_ASSISTANT=0` in the app). The inbox row the relay writes for each request it hands to
// the operator is the proof that it may: with that row and the setting on, the digest shows the text; without either,
// only a count.

import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { deliveryStateDamage, readDeliveryState, type DeliveryStatus } from "../scheduler/digest-delivery";
import { listSessions } from "../session/store";
import { readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { addressBookEnabled, discoverAddressBook, readAddressBook, type AddressBookEntry } from "./address-book";
import { recoverPending } from "./broker";
import { loadAssistantConfig } from "./config";
import { buildDigest, isProjectDigest, type Digest, type DigestExpired, type DigestInput, type DigestProblem, type DigestRun, type DigestSession, type DigestSpend, type DigestWaiting, type DigestWithheld } from "./digest";
import { isDoneRecord } from "./done-card";
import { fileRequestStore, RequestRegistry, type RequestRecord } from "./request-registry";
import { readSessionTopics } from "./session-topics";
import { fileShellAuditStore, readShellAudit } from "./shell-audit";
import { type ErrandBook, errandLimitRows } from "./errand-limit";
import { isLimitRecord } from "./limit-card";
import { limitsOn, limitVerdict, limitWords } from "./limits";
import { assistantSpendByProject, assistantSpendWords, readSpend } from "./spend";
import { spendLedgerOn } from "./spend-ledger";
import { listRequestIds, readRequest } from "./store";
import { processIsAlive } from "./telegram-runtime";
import { isAssistantChatRequest } from "./types";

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

/** What `keryx assistant spend` calls the assistant total; not tracked when nothing is recorded here and nothing was. */
function ledgerSpend(options: DigestSourceOptions, problems: Problems): DigestSpendReader {
  return async ({ since, until }) => {
    // `readSpend` takes `[since, until)`, the digest `(since, until]`: a call on the edge of two digests is in one of them.
    const window = { since: new Date(since.getTime() + 1), until: new Date(until.getTime() + 1) };
    const report = await readSpend(window, { dir: options.dir, dataDir: options.dataDir, unattended: false });
    const damage = report.assistantDamage;
    for (const { where, reason, whole } of damage) problems[whole ? "missing" : "damage"](`spend:${where}`, reason, where.replace(".jsonl", ""), reason);
    const quiet = report.assistantTotal.calls === 0;
    return quiet && damage.length === 0 && !spendLedgerOn(options.env ?? process.env) ? undefined : { words: assistantSpendWords(report), byProject: assistantSpendByProject(report), quiet };
  };
}

export interface DigestSourceOptions extends DigestWindow {
  /** The user-global keryx directory seam. */
  readonly dir?: string;
  readonly timeZone?: string;
  /** The session data directory seam. */
  readonly dataDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isAlive?: (pid: number) => boolean;
  /** Default: the spend ledger. `undefined` from it: the digest says spend is not tracked yet. */
  readonly spend?: DigestSpendReader;
  /** The errands with their limits; absent with errands off. */
  readonly errands?: Pick<ErrandBook, "open" | "spend"> | undefined;
  /** The keys of the problems earlier digests named (`Digest.problems`). Absent: every problem is news. */
  readonly reported?: ReadonlySet<string>;
  /** The home folder, written "~" in the text. Default: this account's. */
  readonly home?: string;
  readonly readRuns?: typeof readTriggerRuns;
  readonly projectTimeoutMs?: number;
}

type InWindow = (iso: string) => boolean;

/** Collects what could not be read. `what` identifies it, and only its hash is kept. */
class Problems {
  readonly list: DigestProblem[] = [];
  constructor(private readonly reported: ReadonlySet<string>) {}

  /** Part of a file is damaged: news once, then left out, since the rest of it is in the digest. */
  damage(source: string, what: string, where: string, reason: string): void {
    this.add("damage", source, what, where, reason);
  }

  /** A whole file gave nothing: named in every digest while it lasts, news once, and news again if it comes back. */
  missing(source: string, what: string, where: string, reason: string): void {
    this.add("missing", source, what, where, reason);
  }

  private add(kind: "damage" | "missing", source: string, what: string, where: string, reason: string): void {
    const key = `${kind}:${createHash("sha256").update(`${source}\0${what}`).digest("hex").slice(0, 32)}`;
    const known = this.reported.has(key);
    if (known && kind === "damage") return;
    this.list.push({ where, reason, key, ...(known ? { known: true as const } : {}) });
  }
}

async function projectsOf(options: DigestSourceOptions, problems: Problems): Promise<readonly AddressBookEntry[]> {
  const { dir } = options;
  const stored = readAddressBook(dir);
  if (!stored.ok && stored.reason !== "absent") problems.missing("address-book", stored.reason, "address book", "it cannot be read, so projects may be missing here");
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

type DeliveryDamage = NonNullable<Awaited<ReturnType<typeof deliveryStateDamage>>>;

/** What became of the message of digest run `record`, when the schedule's queue still names it. */
async function deliveryOf(project: string, record: TriggerRunRecord): Promise<{ readonly status?: DeliveryStatus | "unreadable"; readonly damage?: DeliveryDamage }> {
  const damage = await deliveryStateDamage(project, record.trigger);
  const runId = record.agentTask?.runId;
  const state = await readDeliveryState(project, record.trigger);
  const last = runId !== undefined && state.last?.runId === runId ? state.last.status : undefined;
  const status = last ?? (state.pending.some((item) => item.runId === runId) ? "pending" : damage === undefined ? undefined : "unreadable");
  return { ...(status === undefined ? {} : { status }), ...(damage === undefined ? {} : { damage }) };
}

interface ProjectRuns {
  readonly runs: DigestRun[];
  /** Lines of the run record that do not parse; the runs are the ones that do. */
  readonly damagedLines?: readonly string[];
  readonly deliveries: readonly { readonly trigger: string; readonly damage: DeliveryDamage }[];
}

/** One project's runs in the window; undefined when its record cannot be read at all. */
async function runsOf(project: AddressBookEntry, options: DigestSourceOptions, inWindow: InWindow): Promise<ProjectRuns | undefined> {
  const read = await (options.readRuns ?? readTriggerRuns)(project.path);
  if (read.state === "absent") return { runs: [], deliveries: [] };
  const { records, damagedLines } = read.state === "present" ? { records: read.records, damagedLines: undefined } : (read.remainder ?? {});
  if (records === undefined) return undefined;
  const runs: DigestRun[] = [];
  const deliveries: { trigger: string; damage: DeliveryDamage }[] = [];
  const looked = new Set<string>();
  for (const record of records.filter((item) => inWindow(item.at)).reverse()) {
    // Only the newest run of a digest schedule is shown, so only its delivery is looked up.
    const look = isProjectDigest(record) && !looked.has(record.trigger);
    if (look) looked.add(record.trigger);
    const { status, damage } = look ? await deliveryOf(project.path, record) : {};
    if (damage !== undefined) deliveries.push({ trigger: record.trigger, damage });
    runs.push({ project: project.handle, record, ...(status === undefined ? {} : { delivery: status }) });
  }
  return { runs, deliveries, ...(damagedLines === undefined ? {} : { damagedLines }) };
}

async function collectRuns(options: DigestSourceOptions, projects: readonly AddressBookEntry[], problems: Problems, inWindow: InWindow): Promise<DigestRun[]> {
  const deadline = Date.now() + PROJECTS_TIMEOUT_MS;
  const results = projects.map((): DigestRun[] => []);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < projects.length; index = next++) {
      const project = projects[index] as AddressBookEntry;
      const left = Math.min(options.projectTimeoutMs ?? PROJECT_TIMEOUT_MS, deadline - Date.now());
      // A stale entry's folder did not answer the last refresh: it is named, not touched.
      const read = project.stale === true || left <= 0 ? undefined : await within(runsOf(project, options, inWindow).then((found) => found ?? "unreadable", () => "unreadable" as const), left);
      const source = `runs:${project.path}`;
      if (read === undefined) problems.missing(source, "no answer", project.handle, "its folder did not answer in time, so its runs are missing here");
      else if (read === "unreadable") problems.missing(source, "unreadable", project.handle, "its record of scheduled runs cannot be read, so its runs are missing here");
      else {
        results[index] = read.runs;
        const lines = read.damagedLines ?? [];
        if (lines.length > 0) problems.damage(source, lines.join("\n"), project.handle, `its record of scheduled runs is damaged (${lines.length} unreadable line${lines.length === 1 ? "" : "s"}), so runs may be missing here`);
        for (const { trigger, damage } of read.deliveries) {
          const from = `delivery:${project.path}:${trigger}`;
          if (damage.unusable) problems.missing(from, damage.what, project.handle, `the delivery record of its digest ${trigger} cannot be read`);
          else problems.damage(from, damage.what, project.handle, `the delivery record of its digest ${trigger} is damaged`);
        }
      }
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

/** `items` as a count and one time, or nothing when there are none. */
function withhold(times: readonly string[], pick: "oldest" | "newest"): DigestWithheld | undefined {
  const at = [...times].sort().at(pick === "oldest" ? 0 : -1);
  return at === undefined ? undefined : { count: times.length, at };
}

interface Requests {
  readonly waiting: DigestWaiting[];
  readonly expired: DigestExpired[];
  readonly withheldWaiting?: DigestWithheld;
  readonly withheldExpired?: DigestWithheld;
}

function collectRequests(options: DigestSourceOptions, relayOn: boolean, problems: Problems, inWindow: InWindow): Requests {
  const { registry, problems: found } = RequestRegistry.load(fileRequestStore(options.dir));
  const lines = found.filter((problem) => problem.startsWith("line "));
  const whole = found.filter((problem) => !problem.startsWith("line "));
  if (whole.length > 0) problems.missing("request-journal", whole.join("\n"), "request journal", "it cannot be read, so requests may be missing here");
  if (lines.length > 0) problems.damage("request-journal", lines.join("\n"), "request journal", "it is damaged, so requests may be missing here");

  const { rows, malformed } = recoverPending(options.dir);
  if (malformed.length > 0) problems.missing("request-inbox", [...malformed].sort().join("\n"), "request inbox", `${malformed.length} waiting request${malformed.length === 1 ? "" : "s"} cannot be read`);

  const isAlive = options.isAlive ?? processIsAlive;
  // A done card (done-card.ts) offers a choice about work that ended: nothing waits on it, and it is in Telegram already.
  // An errand's "Still working on it?" (errand-publisher.ts) has the same source and the same reason: it holds nothing up.
  // The daily limit's card is keryx's own question, not a session's request: the limit has its own line.
  const counts = (record: RequestRecord): boolean => !isDoneRecord(record) && !isLimitRecord(record);
  const open = registry.list({ state: "open" }).filter(counts);
  const lapsed = registry.list({ state: "expired" }).filter((record) => counts(record) && inWindow(record.history.at(-1)?.at ?? ""));
  // The inbox keeps every row, answered ones too, so it is read only when there is something to look up in it.
  const relayed = new Set<string>();
  if (relayOn && [...open, ...lapsed].some((record) => record.source.kind !== "assistant-chat")) {
    for (const id of listRequestIds(options.dir)) {
      const row = readRequest(id, options.dir);
      if (row.ok && row.request.registryId !== undefined) relayed.add(row.request.registryId);
    }
  }
  const mayShow = (record: RequestRecord): boolean => record.source.kind === "assistant-chat" || relayed.has(record.id);

  const projectOf = (record: RequestRecord): { project?: string } => (record.source.project === undefined ? {} : { project: path.basename(record.source.project) });
  const waiting = open.filter(mayShow).map(
    (record): DigestWaiting => ({
      ...projectOf(record),
      what: record.question?.text ?? record.permission?.title ?? "",
      since: record.history[0]?.at ?? "",
      ...(isAlive(Number(record.owner.split("/")[0])) ? {} : { askerEnded: true }),
    }),
  );
  const hidden = open.filter((record) => !mayShow(record)).map((record) => record.history[0]?.at ?? "");
  // A terminal session relays its requests without a registry record; they wait on the owner just the same.
  for (const row of rows) {
    if (row.registryId !== undefined) continue;
    if (relayOn || isAssistantChatRequest(row)) waiting.push({ project: path.basename(row.project), what: `${row.tool}: ${row.reason}`, since: row.raisedAt });
    else hidden.push(row.raisedAt);
  }
  const expired = lapsed.filter(mayShow).map((record): DigestExpired => {
    const what = record.question?.text ?? record.permission?.title;
    return { ...projectOf(record), ...(what === undefined ? {} : { what }), at: record.history.at(-1)?.at ?? "" };
  });
  const withheldWaiting = withhold(hidden, "oldest");
  const withheldExpired = withhold(lapsed.filter((record) => !mayShow(record)).map((record) => record.history.at(-1)?.at ?? ""), "newest");
  return { waiting, expired, ...(withheldWaiting === undefined ? {} : { withheldWaiting }), ...(withheldExpired === undefined ? {} : { withheldExpired }) };
}

function collectSessions(options: DigestSourceOptions, relayOn: boolean, problems: Problems, inWindow: InWindow): DigestSession[] {
  const topics = readSessionTopics(options.dir);
  if (topics.unusable !== undefined) problems.missing("session-topics", topics.unusable, "driven sessions", "their list cannot be read, so sessions may be missing here");
  if (topics.damage !== undefined) problems.damage("session-topics", topics.damage, "driven sessions", "their list is damaged, so sessions may be missing here");
  const byProject = new Map<string, Set<string>>();
  for (const topic of topics.records) {
    if (topic.closed === true) continue;
    byProject.set(topic.project, (byProject.get(topic.project) ?? new Set<string>()).add(topic.sessionId));
  }
  const sessions: DigestSession[] = [];
  for (const [folder, ids] of byProject) {
    const project = path.basename(folder);
    const where = relayOn ? project : "driven sessions";
    const unreadable: string[] = [];
    try {
      for (const summary of listSessions(folder, options.dataDir, (id) => { if (ids.has(id)) unreadable.push(id); })) {
        if (ids.has(summary.id) && inWindow(summary.updatedAt)) sessions.push({ project, title: summary.title, updatedAt: summary.updatedAt });
      }
    } catch {
      problems.missing(`sessions:${folder}`, "unreadable", where, "its sessions cannot be read");
    }
    if (unreadable.length > 0) problems.missing(`sessions:${folder}`, unreadable.sort().join("\n"), where, `${unreadable.length} session${unreadable.length === 1 ? "" : "s"} the assistant drives cannot be read`);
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
  const problems = new Problems(options.reported ?? new Set());
  // A config that cannot be used lets nothing out, as for the relay itself.
  const config = loadAssistantConfig(options.dir);
  const relayOn = config.ok && config.config.relayDesktopSessions;
  const projects = await projectsOf(options, problems);
  const runs = await collectRuns(options, projects, problems, inWindow);
  const { waiting, expired, withheldWaiting, withheldExpired } = collectRequests(options, relayOn, problems, inWindow);
  const driven = collectSessions(options, relayOn, problems, inWindow);
  const withheldSessions = relayOn ? undefined : withhold(driven.map((session) => session.updatedAt), "newest");
  const home = options.home ?? os.homedir();
  const store = fileShellAuditStore(options.dir);
  const journal = store.load();
  const audit = readShellAudit({ ...store, load: () => journal });
  if (journal.problem !== undefined) problems.missing("shell-audit", journal.problem, "shell audit journal", "it cannot be read, so shell commands may be missing here");
  else if (audit.problems.length > 0) problems.damage("shell-audit", audit.problems.join("\n"), "shell audit journal", "it is damaged, so shell commands may be missing here");
  const commands = audit.records.filter((record) => inWindow(record.startedAt));
  const limit = limitWords(limitVerdict({ dir: options.dir, dataDir: options.dataDir, env: options.env, now: () => until }));
  const errandLimits = options.errands === undefined || !limitsOn(options.env ?? process.env) ? [] : errandLimitRows(options.errands);
  let spend: DigestInput["spend"];
  try {
    spend = await (options.spend ?? ledgerSpend(options, problems))({ since, until });
  } catch {
    spend = "unreadable";
    problems.missing("spend", "unreadable", "spend ledger", "it cannot be read");
  }
  return {
    since,
    until,
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    runs,
    waiting,
    expired,
    sessions: relayOn ? driven : [],
    withheld: {
      ...(withheldWaiting === undefined ? {} : { waiting: withheldWaiting }),
      ...(withheldExpired === undefined ? {} : { expired: withheldExpired }),
      ...(withheldSessions === undefined ? {} : { sessions: withheldSessions }),
    },
    // As the address book spells them; asking the disk for a real path here could hang on a folder that does not answer.
    folders: { projects: projects.map((project) => project.path), home },
    shell: { commands: commands.length, failed: commands.filter((record) => record.end?.isError === true).length },
    problems: problems.list,
    ...(spend === undefined ? {} : { spend }),
    ...(limit === undefined ? {} : { limit }),
    ...(errandLimits.length === 0 ? {} : { errandLimits }),
  };
}

/** Read the sources and build the digest, scrubbed the way a scheduled run's notification is. */
export async function readDigest(options: DigestSourceOptions): Promise<Digest> {
  // Loaded only when a digest is built: it brings the whole agent-task runner with it.
  const { scrubGrantedOutput } = await import("../commands/trigger-agent-task");
  const env = { ...(options.env ?? process.env) };
  return buildDigest(await collectDigest(options), (raw) => scrubGrantedOutput(raw, env));
}
