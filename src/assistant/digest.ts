// The assistant's daily digest (assistant v2 P5, AV-5.3): what ran, what waits on the owner, what failed, and spend.
//
// Pure: plain records in, one plain-text Telegram message out. No I/O and no clock; `digest-sources.ts` reads the
// journals and `digest-clock.ts` decides when a digest goes out and sends it.
//
// Every string a project or a session wrote (names, run summaries, block reasons, questions) is untrusted text that
// leaves this machine, and `runs.jsonl` is trackable, so a commit can plant a record: each one goes through
// `sanitiseNotifyText`, the rule of a schedule's own notification (control characters out, secrets scrubbed, links
// defanged, cut by code points), and a field of the wrong type is dropped rather than trusted.
//
// The per-project digest of a schedule (scheduler/digest-run.ts) already told the owner about its pull requests and CI:
// it gets one line with its outcome here, never its content.

import type { DeliveryStatus } from "../scheduler/digest-delivery";
import type { TriggerRunRecord } from "../trigger/record";
import { sanitiseNotifyText } from "../trigger/run-report";

/** The longest digest, in UTF-16 units as Telegram counts them (its limit is 4 096). */
export const DIGEST_TEXT_MAX = 3_800;
const ITEMS_MAX = 10;
const NAME_MAX = 60;
const DETAIL_MAX = 140;

export interface DigestRun {
  /** How the owner knows the project (its address-book handle). */
  readonly project: string;
  readonly record: TriggerRunRecord;
  /** A per-project digest's delivery, when its queue still knows this run; `unreadable` when the queue is damaged. */
  readonly delivery?: DeliveryStatus | "unreadable";
}

export interface DigestWaiting {
  readonly project?: string;
  readonly what: string;
  readonly since: string;
  /** The process that asked has ended, so an answer may reach nobody. */
  readonly askerEnded?: boolean;
}

export interface DigestExpired {
  readonly project?: string;
  readonly what?: string;
  /** When it expired. */
  readonly at: string;
}

/** Things whose text stays on this machine: only how many there are, and the oldest (waiting) or newest one's time. */
export interface DigestWithheld {
  readonly count: number;
  readonly at: string;
}

export interface DigestSession {
  readonly project: string;
  readonly title: string;
  readonly updatedAt: string;
}

/** Something the digest could not read. `where` names the project or journal; it is never left out silently. */
export interface DigestProblem {
  readonly where: string;
  readonly reason: string;
  /** What identifies this damage across digests, so it is news once (`digest-clock.ts` remembers it). No text in it. */
  readonly key: string;
  /** An earlier digest named it already: it is still said, and no reason to send another. */
  readonly known?: true;
}

/** The assistant's spend in the digest's window. */
export interface DigestSpend {
  /** The total in the words of `keryx assistant spend` (`spendWords`): unpriced calls and an incomplete ledger are said in it. */
  readonly words: string;
  /** The same total by project. Absent, or one entry: it would only repeat the total. */
  readonly byProject?: readonly { readonly name: string; readonly words: string }[];
  /** No call: no reason to send a digest. What is missing is in `problems`, which are news once. */
  readonly quiet: boolean;
}

export interface DigestInput {
  readonly since: Date;
  readonly until: Date;
  /** IANA zone the times are shown in. Default: this machine's. */
  readonly timeZone?: string;
  /** Scheduled runs recorded in the window, any order. */
  readonly runs: readonly DigestRun[];
  /** Everything that waits on the owner now, whenever it was asked. */
  readonly waiting: readonly DigestWaiting[];
  /** Requests that expired in the window. */
  readonly expired: readonly DigestExpired[];
  /** Sessions the assistant drives that were active in the window. */
  readonly sessions: readonly DigestSession[];
  /** What is counted and not named, because its text may not leave this machine (`digest-sources.ts`). */
  readonly withheld?: { readonly waiting?: DigestWithheld; readonly expired?: DigestWithheld; readonly sessions?: DigestWithheld };
  /** Absolute folders written shorter wherever a text names them: a project's folder as "", the home folder as "~". */
  readonly folders?: { readonly projects: readonly string[]; readonly home?: string };
  /** The assistant chat's own shell commands in the window. */
  readonly shell: { readonly commands: number; readonly failed: number };
  readonly problems: readonly DigestProblem[];
  /** Absent: spend is not tracked. `unreadable`: it is, and could not be read. */
  readonly spend?: DigestSpend | "unreadable";
  /** Today's spend against the daily limit (`limitWords`). Absent: no limit is checked. */
  readonly limit?: string;
  /** The open errands at their own limit, or whose spend it cannot see in full (`errandLimitRows`). */
  readonly errandLimits?: readonly { readonly name: string; readonly words: string }[];
}

export interface Digest {
  readonly text: string;
  /** Nothing to report: the timer sends nothing. */
  readonly quiet: boolean;
  /** The keys of the problems it was built with. */
  readonly problems: readonly string[];
}

/** A local wall-clock instant: `2026-12-22` and `09:05`. */
export function localStamp(at: Date, timeZone?: string): { readonly day: string; readonly time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).formatToParts(at);
  const of = (type: string): string => parts.find((part) => part.type === type)?.value ?? "";
  return { day: `${of("year")}-${of("month")}-${of("day")}`, time: `${of("hour")}:${of("minute")}` };
}

/** Outcomes of a run that found nothing to do: counted, never listed, and no reason to send a digest. */
const IDLE = new Set<string>(["no-op", "skipped-no-work", "lock-refused"]);
/** Bookkeeping lines of a run that has, or will have, a record of its own. */
const BOOKKEEPING = new Set<string>(["reserved", "reservation-resolved"]);

// Maps, not objects: the key comes from a file, and "constructor" must not find anything.
const FAILED_WORDS = new Map<string, string>([
  ["failed", "failed"],
  ["blocked", "could not do the task without you"],
  ["budget-refused", "stopped by its spend limit"],
  ["dispatch-refused", "not started"],
  ["gate-unreachable", "not started, its check could not reach the service"],
  ["gate-failed", "not started, its check failed"],
]);

const DELIVERY_WORDS = new Map<string, string>([
  ["sent", "sent"],
  ["queued", "queued for Telegram"],
  ["pending", "waiting to be sent"],
  ["failed", "not delivered yet, it is tried again"],
  ["gave-up", "could not be delivered"],
  ["unreadable", "ran, delivery unknown"],
]);

/**
 * `text` with this machine's folders shortened: an absolute path names the owner's account. A folder matches only as a
 * whole path segment, in any letter case (macOS paths ignore it), the longest first. A project folder matches only where a
 * path starts: with the project `/app`, `src/app/a.ts` is another file.
 */
export function shortenFolders(text: string, folders: DigestInput["folders"]): string {
  if (folders === undefined) return text;
  const all = [...folders.projects.map((folder) => ({ folder, home: false })), ...(folders.home === undefined ? [] : [{ folder: folders.home, home: true }])]
    .filter(({ folder }) => folder.length > 1)
    .sort((a, b) => b.folder.length - a.folder.length);
  let short = text;
  for (const { folder, home } of all) {
    const escaped = folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (home) short = short.replace(new RegExp(`${escaped}(?![\\p{L}\\p{N}_-])`, "giu"), "~");
    else {
      const start = `(?<![\\p{L}\\p{N}_.~-])${escaped}`;
      short = short.replace(new RegExp(`${start}/`, "giu"), "").replace(new RegExp(`${start}(?![\\p{L}\\p{N}_-])`, "giu"), "the project folder");
    }
  }
  return short;
}

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value.trim().length > 0 ? value : undefined);

/** A record's `action` as far as it can be trusted: true for the read-only digest a project schedules itself. */
export function isProjectDigest(record: TriggerRunRecord): boolean {
  const action = record.action as TriggerRunRecord["action"] | undefined | null;
  return action?.kind === "agent-task" && action.digest !== undefined;
}

type RunClass =
  | { readonly kind: "idle" | "bookkeeping" }
  | { readonly kind: "ran"; readonly detail: string | undefined }
  | { readonly kind: "failed"; readonly word: string; readonly detail: string | undefined };

function classify(record: TriggerRunRecord): RunClass {
  const outcome: string = record.outcome;
  if (BOOKKEEPING.has(outcome)) return { kind: "bookkeeping" };
  if (IDLE.has(outcome) || record.dispatch?.refusal === "nothing-ready") return { kind: "idle" };
  const report = record.agentTask?.runReport;
  const detail = textOf(record.detail);
  if (outcome !== "ok") return { kind: "failed", word: FAILED_WORDS.get(outcome) ?? `ended as ${outcome}`, detail };
  const summary = textOf(report?.summary) ?? detail;
  return report?.blocked === true ? { kind: "failed", word: "blocked", detail: textOf(report.blockReason) ?? summary } : { kind: "ran", detail: summary };
}

interface Section {
  readonly title: string;
  readonly items: readonly string[];
  /** Said after the items, never cut. */
  readonly tails?: readonly string[];
  /** What the title counts, when that is more than the items. */
  readonly count?: number;
}

function renderSection(section: Section, limit: number): string[] {
  const tails = section.tails ?? [];
  if (section.items.length === 0 && tails.length === 0) return [];
  const count = section.count ?? section.items.length;
  const left = section.items.length - limit;
  return [
    "",
    count > 0 ? `${section.title} (${count})` : section.title,
    ...section.items.slice(0, limit).map((item) => `- ${item}`),
    ...(left > 0 ? [`- and ${left} more`] : []),
    ...tails.map((tail) => `- ${tail}`),
  ];
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

function spendLine(spend: DigestInput["spend"]): string {
  if (spend === undefined) return "spend: not tracked yet";
  if (spend === "unreadable") return "spend: could not be read";
  return `spend: ${spend.words}`;
}

/** `title: a $1.00; b $0.50; and 2 more`, on one line; none without entries. */
function listLine(title: string, entries: readonly { readonly name: string; readonly words: string }[], limit: number, clean: (text: string) => string): string[] {
  if (entries.length === 0) return [];
  const left = entries.length - limit;
  return [`${title}: ${entries.slice(0, limit).map(({ name, words }) => `${clean(name)} ${words}`).join("; ")}${left > 0 ? `; and ${left} more` : ""}`];
}

/** The runs of one schedule in one section: the newest, and how many there were. */
interface RunGroup {
  readonly run: DigestRun;
  readonly word: string;
  readonly detail: string | undefined;
  count: number;
}

function addTo(groups: Map<string, RunGroup>, run: DigestRun, word: string, detail: string | undefined): void {
  const key = `${run.project}\0${run.record.trigger}`;
  const seen = groups.get(key);
  if (seen === undefined) groups.set(key, { run, word, detail, count: 1 });
  else seen.count += 1;
}

/** The digest of `input`. `redact` is the scrubber every project-written string goes through whole, before it is cut. */
export function buildDigest(input: DigestInput, redact: (text: string) => string): Digest {
  const clean = (raw: string, max: number): string => sanitiseNotifyText(shortenFolders(raw, input.folders), max, redact);
  const name = (raw: string): string => clean(raw, NAME_MAX) || "unnamed";
  const suffix = (detail: string | undefined): string => {
    const cut = detail === undefined ? "" : clean(detail, DETAIL_MAX);
    return cut === "" ? "" : `: ${cut}`;
  };
  const today = localStamp(input.until, input.timeZone).day;
  const when = (iso: string): string => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return "an unknown time";
    const stamp = localStamp(at, input.timeZone);
    return stamp.day === today ? stamp.time : `${stamp.day} ${stamp.time}`;
  };

  // Newest first, and one line per schedule: a schedule that runs every hour is one fact, not twenty-four.
  const ran = new Map<string, RunGroup>();
  const failed = new Map<string, RunGroup>();
  const digests = new Map<string, RunGroup>();
  let idle = 0;
  for (const run of [...input.runs].sort((a, b) => Date.parse(b.record.at) - Date.parse(a.record.at))) {
    const verdict = classify(run.record);
    if (verdict.kind === "idle") idle += 1;
    else if (verdict.kind === "failed") addTo(failed, run, verdict.word, verdict.detail);
    else if (verdict.kind === "ran") addTo(isProjectDigest(run.record) ? digests : ran, run, "", verdict.detail);
  }

  const label = ({ run }: RunGroup): string => `${name(run.project)} · ${name(run.record.trigger)}`;
  const times = ({ run, count }: RunGroup): string => (count === 1 ? when(run.record.at) : `${count} times, last ${when(run.record.at)}`);

  const waiting = [...input.waiting]
    .sort((a, b) => a.since.localeCompare(b.since))
    .map((item) => {
      const project = item.project === undefined ? "" : `${name(item.project)}: `;
      return `${project}${clean(item.what, DETAIL_MAX) || "a request"}, since ${when(item.since)}${item.askerEnded === true ? " (the session that asked has ended)" : ""}`;
    });

  const failures = [
    ...[...failed].map(([key, group]) => {
      const later = ran.get(key) ?? digests.get(key);
      const recovered = later !== undefined && Date.parse(later.run.record.at) > Date.parse(group.run.record.at) ? " (a later run was fine)" : "";
      return `${label(group)} ${clean(group.word, NAME_MAX)}, ${times(group)}${recovered}${suffix(group.detail)}`;
    }),
    ...input.expired.map((item) => `${item.project === undefined ? "" : `${name(item.project)}: `}request expired unanswered, ${when(item.at)}${suffix(item.what)}`),
  ];
  const { waiting: hiddenWaiting, expired: hiddenExpired, sessions: hiddenSessions } = input.withheld ?? {};
  const waitingCount = waiting.length + (hiddenWaiting?.count ?? 0);
  const failureCount = failures.length + (hiddenExpired?.count ?? 0);

  const { commands, failed: failedCommands } = input.shell;
  const work = [
    ...[...ran.values()].map((group) => `${label(group)}, ${times(group)}${suffix(group.detail)}`),
    ...[...input.sessions]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((session) => `${name(session.project)} session, active ${when(session.updatedAt)}${suffix(session.title)}`),
    ...(commands > 0 ? [`assistant chat: ${plural(commands, "shell command")}${failedCommands > 0 ? `, ${failedCommands} with an error` : ""}`] : []),
  ];

  const digestLines = [...digests.values()].map((group) => `${label(group)} digest ${DELIVERY_WORDS.get(group.run.delivery ?? "") ?? "ran"}, ${times(group)}`);
  const problems = input.problems.map((problem) => `${name(problem.where)}${suffix(problem.reason)}`);

  const sections: Section[] = [
    {
      title: "Waiting on you",
      items: waiting,
      count: waitingCount,
      ...(hiddenWaiting === undefined ? {} : { tails: [`${plural(hiddenWaiting.count, "request")} from app or terminal sessions, since ${when(hiddenWaiting.at)}; the text stays on the computer`] }),
    },
    {
      title: "Failed",
      items: failures,
      count: failureCount,
      ...(hiddenExpired === undefined ? {} : { tails: [`${plural(hiddenExpired.count, "request")} from app or terminal sessions expired unanswered, last ${when(hiddenExpired.at)}; the text stays on the computer`] }),
    },
    { title: "Could not be read", items: problems },
    {
      title: "Ran",
      items: work,
      tails: [
        ...(hiddenSessions === undefined ? [] : [`${plural(hiddenSessions.count, "session")} the assistant drives, last active ${when(hiddenSessions.at)}`]),
        ...(idle > 0 ? [`${plural(idle, "scheduled run")} found nothing to do`] : []),
      ],
    },
    { title: "Project digests", items: digestLines },
  ];
  // A digest a project already sent, or a check that found nothing, is no news of its own.
  const undelivered = [...digests.values()].some(({ run }) => run.delivery === "failed" || run.delivery === "gave-up");
  const spent = input.spend !== "unreadable" && input.spend?.quiet === false;
  const news = input.problems.some((problem) => problem.known !== true);
  const quiet = waitingCount + failureCount + work.length + (hiddenSessions?.count ?? 0) === 0 && !news && !undelivered && !spent;

  const byProject = typeof input.spend === "object" ? (input.spend.byProject ?? []) : [];
  const since = localStamp(input.since, input.timeZone);
  const render = (limit: number): string =>
    [
      `Daily digest ${today}, since ${since.day} ${since.time}`,
      ...(quiet ? ["", "Nothing to report: nothing ran, nothing failed and nothing waits on you."] : []),
      ...sections.flatMap((section) => renderSection(section, limit)),
      "",
      spendLine(input.spend),
      ...listLine("by project", byProject.length > 1 ? byProject : [], limit, name),
      ...(input.limit === undefined ? [] : [`daily limit: ${input.limit}`]),
      ...listLine("errand limits", input.errandLimits ?? [], limit, name),
    ].join("\n");
  // Whole lines are left out, and counted, until it fits: a cut in the middle could end a line on half a fact.
  let limit = ITEMS_MAX;
  while (limit > 1 && render(limit).length > DIGEST_TEXT_MAX) limit -= 1;
  return { text: render(limit), quiet, problems: input.problems.map((problem) => problem.key) };
}
