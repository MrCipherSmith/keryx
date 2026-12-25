// The spend ledger's reader (assistant v2, AV-6.2; ADR-0006 §2). `keryx assistant spend` and the daily digest read
// through `readSpend`, so both show the same figures for the same window.
//
// `readSpend` reads files and writes nothing; `summariseSpend` is the pure half. Whose spend a call is:
//   assistant   the assistant chat's own calls, its subagents', and the assistant's decisions on a session's requests
//   driven      a project session's calls from the assistant's first send to it on (`driven.jsonl`, joined here)
//   own         every other session: shown, never the assistant's
//   external    `keryx agents external run`: its process does not know which session, if any, started it
// Unattended trigger runs keep their own ledger (`src/trigger/record.ts`): they are listed beside these and added to
// none of them, so nothing is counted twice.
//
// A price that is not known is never 0: `usd` is `null` when no call was priced, and `unpricedCalls` says how many were
// not. A day with no file is a real $0. A file that could not be read is named in `problems`.

import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { readTurnFileFrom } from "../lib/config-dir";
import { listProjects, sanitizeForDisplay } from "../lib/project-registry";
import { readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { assistantDrivenPath } from "./paths";
import { dayOfSpendFile, localDay, SPEND_SURFACES, SPEND_VERSION, spendDirPath, type DrivenSessionLine, type SpendLine } from "./spend-ledger";

/** `[since, until)`. */
export interface SpendWindow {
  readonly since: Date;
  readonly until: Date;
}

export const SPEND_GROUPS = ["assistant", "driven", "own", "external"] as const;
export type SpendGroup = (typeof SPEND_GROUPS)[number];

export interface SpendTotals {
  readonly calls: number;
  /** The sum over the priced calls; `null` when there were calls and none had a price. No calls: 0. */
  readonly usd: number | null;
  readonly unpricedCalls: number;
  readonly tokens: { readonly in: number; readonly out: number };
  /** The unpriced calls' share of `tokens`. */
  readonly unpricedTokens: { readonly in: number; readonly out: number };
  /** The unpriced calls whose token counts are not known either: they are in no token figure. */
  readonly unpricedWithoutTokens: number;
}

export interface SessionSpend extends SpendTotals {
  readonly sessionId: string | null;
  readonly projectRoot: string;
  readonly group: SpendGroup;
}
export interface ProjectSpend extends SpendTotals {
  readonly projectRoot: string;
}
export interface DaySpend extends SpendTotals {
  /** Local date. */
  readonly day: string;
}

/** Unattended trigger and schedule runs of one project that ended in the window (its own ledger). */
export interface UnattendedSpend {
  readonly projectRoot: string;
  readonly runs: number;
  /** The sum of the recorded costs; `null` when no run recorded one. */
  readonly usd: number | null;
  readonly runsWithoutCost: number;
}

export interface SpendReport {
  readonly since: string;
  readonly until: string;
  /** What the assistant spent: its chat and the sessions it drives. */
  readonly assistantTotal: SpendTotals;
  /** Every call in the ledger, whoever made it. Unattended runs are not in it. */
  readonly total: SpendTotals;
  readonly groups: Readonly<Record<SpendGroup, SpendTotals>>;
  /** Most expensive first. A session driven part of the time has a row in each group. */
  readonly sessions: readonly SessionSpend[];
  readonly projects: readonly ProjectSpend[];
  readonly days: readonly DaySpend[];
  readonly unattended: readonly UnattendedSpend[];
  /** Part of the call ledger could not be read, so the totals are a lower bound: 0 calls is then not a real $0. */
  readonly incomplete: boolean;
  /**
   * What `assistantTotal` may miss, by file. Besides the call ledger that is a damaged list of driven sessions, once a
   * session's call here could be one of theirs. Empty: the total is exact.
   */
  readonly assistantDamage: readonly SpendDamage[];
  /** What could not be read, by name: the figures above miss it. */
  readonly problems: readonly string[];
}

export interface SpendDamage {
  /** The file, as the report names it. */
  readonly where: string;
  readonly reason: string;
  /** Nothing in it could be read; else some lines are missing. */
  readonly whole: boolean;
}

export interface SpendInput {
  readonly calls: readonly SpendLine[];
  readonly driven: readonly DrivenSessionLine[];
  readonly triggerRuns?: readonly { readonly projectRoot: string; readonly records: readonly TriggerRunRecord[] }[];
  readonly problems?: readonly string[];
  /** What the call ledger could not give. */
  readonly callDamage?: readonly SpendDamage[];
  readonly drivenDamage?: SpendDamage | undefined;
}

export interface ReadSpendOptions {
  /** The keryx config folder's seam: the assistant's files and the project registry. */
  readonly dir?: string | undefined;
  /** The data folder's seam (`keryxDataDir`), where `spend/` is. */
  readonly dataDir?: string | undefined;
  /** `false` leaves the unattended runs out: they are read from every project's folder, and one on a dead disk would hang. */
  readonly unattended?: boolean | undefined;
}

interface Sum {
  calls: number;
  usd: number;
  unpricedCalls: number;
  tokens: { in: number; out: number };
  unpricedTokens: { in: number; out: number };
  unpricedWithoutTokens: number;
}

const emptySum = (): Sum => ({ calls: 0, usd: 0, unpricedCalls: 0, tokens: { in: 0, out: 0 }, unpricedTokens: { in: 0, out: 0 }, unpricedWithoutTokens: 0 });

function add(sum: Sum, call: SpendLine): void {
  sum.calls += 1;
  sum.tokens.in += call.tokens?.in ?? 0;
  sum.tokens.out += call.tokens?.out ?? 0;
  if (call.costUsd !== null) {
    sum.usd += call.costUsd;
    return;
  }
  sum.unpricedCalls += 1;
  if (call.tokens === null) sum.unpricedWithoutTokens += 1;
  sum.unpricedTokens.in += call.tokens?.in ?? 0;
  sum.unpricedTokens.out += call.tokens?.out ?? 0;
}

const totalsOf = (sum: Sum): SpendTotals => ({ ...sum, usd: sum.calls > 0 && sum.unpricedCalls === sum.calls ? null : sum.usd });

const costliestFirst = (a: SpendTotals, b: SpendTotals): number => (b.usd ?? 0) - (a.usd ?? 0) || b.tokens.in + b.tokens.out - (a.tokens.in + a.tokens.out);

/** Adds up what `input` holds for `window`. Pure. */
export function summariseSpend(input: SpendInput, window: SpendWindow): SpendReport {
  const since = window.since.getTime();
  const until = window.until.getTime();
  const inWindow = (at: string): boolean => {
    const time = Date.parse(at);
    return time >= since && time < until;
  };
  const firstSend = new Map<string, number>();
  for (const { sessionId, at } of input.driven) firstSend.set(sessionId, Math.min(firstSend.get(sessionId) ?? Infinity, Date.parse(at)));
  const groupOf = (call: SpendLine): SpendGroup => {
    if (call.surface === "assistant-chat" || call.surface === "assistant-decider" || call.parentSurface === "assistant-chat") return "assistant";
    if (call.surface === "external") return "external";
    const driven = call.sessionId === null ? undefined : firstSend.get(call.sessionId);
    return driven !== undefined && Date.parse(call.at) >= driven ? "driven" : "own";
  };

  const total = emptySum();
  const assistantTotal = emptySum();
  const groups: Record<SpendGroup, Sum> = { assistant: emptySum(), driven: emptySum(), own: emptySum(), external: emptySum() };
  const sessions = new Map<string, { sum: Sum; sessionId: string | null; projectRoot: string; group: SpendGroup }>();
  const projects = new Map<string, Sum>();
  const days = new Map<string, Sum>();
  const sumIn = (map: Map<string, Sum>, key: string): Sum => {
    const sum = map.get(key) ?? emptySum();
    map.set(key, sum);
    return sum;
  };
  for (const call of input.calls) {
    if (!inWindow(call.at)) continue;
    const group = groupOf(call);
    const key = JSON.stringify([call.sessionId, call.projectRoot, group]);
    const session = sessions.get(key) ?? { sum: emptySum(), sessionId: call.sessionId, projectRoot: call.projectRoot, group };
    sessions.set(key, session);
    for (const sum of [total, groups[group], session.sum, sumIn(projects, call.projectRoot), sumIn(days, localDay(new Date(call.at)))]) add(sum, call);
    if (group === "assistant" || group === "driven") add(assistantTotal, call);
  }

  const unattended: UnattendedSpend[] = [];
  for (const { projectRoot, records } of input.triggerRuns ?? []) {
    // A `reserved` line is the hold a run opens with, not a run: its closing line carries the cost.
    const runs = records.filter((record) => record.outcome !== "reserved" && inWindow(record.at));
    if (runs.length === 0) continue;
    const costs = runs.flatMap((record) => (record.cost.recorded ? [record.cost.usd] : []));
    unattended.push({ projectRoot, runs: runs.length, usd: costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0), runsWithoutCost: runs.length - costs.length });
  }

  const callDamage = input.callDamage ?? [];
  const maybeDriven = input.calls.some((call) => call.sessionId !== null && inWindow(call.at) && groupOf(call) === "own");
  return {
    since: window.since.toISOString(),
    until: window.until.toISOString(),
    assistantTotal: totalsOf(assistantTotal),
    total: totalsOf(total),
    groups: { assistant: totalsOf(groups.assistant), driven: totalsOf(groups.driven), own: totalsOf(groups.own), external: totalsOf(groups.external) },
    sessions: [...sessions.values()].map(({ sum, ...row }) => ({ ...row, ...totalsOf(sum) })).sort(costliestFirst),
    projects: [...projects].map(([projectRoot, sum]) => ({ projectRoot, ...totalsOf(sum) })).sort(costliestFirst),
    days: [...days].map(([day, sum]) => ({ day, ...totalsOf(sum) })).sort((a, b) => (a.day < b.day ? -1 : 1)),
    unattended,
    incomplete: callDamage.length > 0,
    assistantDamage: input.drivenDamage !== undefined && maybeDriven ? [...callDamage, input.drivenDamage] : callDamage,
    problems: input.problems ?? [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isTime = (value: unknown): boolean => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isAmount = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value >= 0;

function isSpendLine(value: unknown): value is SpendLine {
  if (!isRecord(value) || value["v"] !== SPEND_VERSION || !isTime(value["at"])) return false;
  const tokens = value["tokens"];
  return (
    (value["sessionId"] === null || typeof value["sessionId"] === "string") &&
    typeof value["projectRoot"] === "string" &&
    (SPEND_SURFACES as readonly unknown[]).includes(value["surface"]) &&
    typeof value["provider"] === "string" &&
    typeof value["model"] === "string" &&
    (tokens === null || (isRecord(tokens) && isAmount(tokens["in"]) && isAmount(tokens["out"]))) &&
    (value["costUsd"] === null || isAmount(value["costUsd"]))
  );
}

function isDrivenLine(value: unknown): value is DrivenSessionLine {
  return isRecord(value) && value["v"] === SPEND_VERSION && isTime(value["at"]) && typeof value["sessionId"] === "string" && typeof value["project"] === "string";
}

/** The usable lines of one append-only file; `damage` says what is missing. No file: no lines and no problem. */
function readLines<T>(file: string, name: string, usable: (value: unknown) => value is T): { lines: T[]; damage?: SpendDamage } {
  const read = readTurnFileFrom(file, 0);
  if (!read.ok) return read.reason === "absent" ? { lines: [] } : { lines: [], damage: { where: name, reason: `could not be read (${read.reason}); what it holds is missing here`, whole: true } };
  const lines: T[] = [];
  let skipped = 0;
  for (const line of read.text.split("\n")) {
    if (line.trim().length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      value = undefined;
    }
    if (usable(value)) lines.push(value);
    else skipped += 1;
  }
  // A line cut off at the end is one too: it is no complete line, so it is not among those above.
  if (read.unterminated) skipped += 1;
  return skipped === 0 ? { lines } : { lines, damage: { where: name, reason: `${skipped} line(s) could not be read and are missing here`, whole: false } };
}

/** The local date `days` days from `at`'s. */
const dayFrom = (at: Date, days: number): string => localDay(new Date(at.getFullYear(), at.getMonth(), at.getDate() + days));

/** Bytes of ledger text whose lines are kept in memory. */
const KEPT_BYTES = 16 * 1024 * 1024;
type DayLines = ReturnType<typeof readLines<SpendLine>>;
/** The ledger's files as last read. Lines are only ever appended, so a file of the same size and time holds the same ones. */
const keptDays = new Map<string, { readonly stamp: string; readonly bytes: number; readonly read: DayLines }>();

/** One day's calls. An errand's limit is checked before every model call and reaches back to the errand's start. */
function readDay(file: string, name: string): DayLines {
  let stamp: string;
  let bytes: number;
  try {
    const stats = statSync(file);
    bytes = stats.size;
    stamp = `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch {
    keptDays.delete(file);
    return readLines(file, name, isSpendLine);
  }
  const kept = keptDays.get(file);
  if (kept?.stamp === stamp) return kept.read;
  const read = readLines(file, name, isSpendLine);
  keptDays.delete(file);
  // A file that could not be read may be readable at the next look with nothing about it changed.
  if (read.damage?.whole !== true && bytes <= KEPT_BYTES) keptDays.set(file, { stamp, bytes, read });
  let total = [...keptDays.values()].reduce((sum, entry) => sum + entry.bytes, 0);
  for (const [oldest, entry] of keptDays) {
    if (total <= KEPT_BYTES) break;
    keptDays.delete(oldest);
    total -= entry.bytes;
  }
  return read;
}

function readCalls(window: SpendWindow, dataDir: string | undefined): { calls: SpendLine[]; damage: SpendDamage[] } {
  const dir = spendDirPath(dataDir);
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { calls: [], damage: code === "ENOENT" ? [] : [{ where: "the spend folder", reason: `could not be read (${code ?? "unknown error"}); every call is missing here`, whole: true }] };
  }
  const first = localDay(window.since);
  const last = localDay(new Date(window.until.getTime() - 1));
  // A file is named by the date where its writer was: a day either side covers a machine that changed time zone.
  const from = dayFrom(window.since, -1);
  const to = dayFrom(window.until, 1);
  const calls: SpendLine[] = [];
  const damage: SpendDamage[] = [];
  for (const name of names) {
    const day = dayOfSpendFile(name);
    if (day === undefined || day < from || day > to) continue;
    const { lines, damage: found } = readDay(path.join(dir, name), `spend/${name}`);
    // One at a time: spreading a busy day's lines into `push` can pass the engine's argument limit.
    for (const line of lines) calls.push(line);
    if (found !== undefined && day >= first && day <= last) damage.push(found);
  }
  return { calls, damage };
}

export const damageWords = ({ where, reason, whole }: SpendDamage): string => `${where}${whole ? " " : ": "}${reason}`;

/** How `SpendDamage.where` names the list of driven sessions. */
export const DRIVEN_LIST = "assistant/driven.jsonl";
const readDriven = (dir: string | undefined) => readLines(assistantDrivenPath(dir), DRIVEN_LIST, isDrivenLine);

/** What the assistant spent in `window`, read at once: the daily limit is checked with it between two steps. */
export function readAssistantSpend(window: SpendWindow, options: Pick<ReadSpendOptions, "dir" | "dataDir"> = {}): Pick<SpendReport, "assistantTotal" | "assistantDamage"> {
  const { calls, damage: callDamage } = readCalls(window, options.dataDir ?? options.dir);
  const driven = readDriven(options.dir);
  return summariseSpend({ calls, driven: driven.lines, callDamage, drivenDamage: driven.damage }, window);
}

/** What was spent in `window`. Reads only; a file that cannot be read is named in `problems`, never counted as $0. */
export async function readSpend(window: SpendWindow, options: ReadSpendOptions = {}): Promise<SpendReport> {
  const { calls, damage: callDamage } = readCalls(window, options.dataDir ?? options.dir);
  const problems = callDamage.map(damageWords);
  const driven = readDriven(options.dir);
  if (driven.damage !== undefined) problems.push(`${damageWords(driven.damage)}: a session the assistant drove may be shown as your own`);

  const triggerRuns: { projectRoot: string; records: readonly TriggerRunRecord[] }[] = [];
  const roots = options.unattended === false ? new Set<string>() : new Set([...listProjects(options.dir, (message) => problems.push(message)).map((project) => project.path), ...calls.map((call) => call.projectRoot)]);
  for (const projectRoot of [...roots].sort()) {
    const read = await readTriggerRuns(projectRoot);
    if (read.state === "present") triggerRuns.push({ projectRoot, records: read.records });
    else if (read.state === "unreadable") problems.push(`unattended runs of ${projectRoot} could not be read: ${read.reason}`);
  }
  return summariseSpend({ calls, driven: driven.lines, triggerRuns, problems, callDamage, drivenDamage: driven.damage }, window);
}

/** The total of the calls in `window` that `belongs` picks (an errand's spend). Reads only the ledger. */
export function spendOfCalls(window: SpendWindow, options: Pick<ReadSpendOptions, "dir" | "dataDir">, belongs: (call: SpendLine) => boolean): { readonly totals: SpendTotals; readonly damage: readonly SpendDamage[] } {
  const { calls, damage } = readCalls(window, options.dataDir ?? options.dir);
  const sum = emptySum();
  for (const call of calls) {
    const at = Date.parse(call.at);
    if (at >= window.since.getTime() && at < window.until.getTime() && belongs(call)) add(sum, call);
  }
  return { totals: totalsOf(sum), damage };
}

function dollars(usd: number): string {
  return `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

function count(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n);
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The calls keryx could not price, with their tokens. */
export function unpricedWords(totals: SpendTotals): string {
  return `${plural(totals.unpricedCalls, "call")} unpriced (${unpricedTokenWords(totals)})`;
}

function unpricedTokenWords({ unpricedCalls, unpricedTokens, unpricedWithoutTokens }: SpendTotals): string {
  const known = `${count(unpricedTokens.in)} in, ${count(unpricedTokens.out)} out tokens`;
  return unpricedWithoutTokens === unpricedCalls ? "tokens unknown" : unpricedWithoutTokens === 0 ? known : `${known}; tokens unknown for ${unpricedWithoutTokens}`;
}

/**
 * A total in words. Calls keryx could not price are said, with their tokens; they never read as $0, and neither does an
 * `incomplete` ledger (`SpendReport.incomplete`).
 */
export function spendWords(totals: SpendTotals, incomplete = false): string {
  if (incomplete) return totals.calls === 0 ? "unknown, the ledger could not be read in full" : `${spendWords(totals)}, incomplete`;
  const { usd, calls, unpricedCalls } = totals;
  if (calls === 0) return "$0.00 (no calls)";
  if (usd === null) return `price unknown: ${unpricedWords(totals)}`;
  // The count holds the unpriced calls, so they are said as part of it and never as added to it.
  const unpriced = unpricedCalls === 0 ? "" : `, ${unpricedCalls} of them unpriced: ${unpricedTokenWords(totals)}`;
  return `${dollars(usd)} (${plural(calls, "call")}${unpriced})`;
}

/** The assistant total, as `keryx assistant spend` and the digest say it. */
export const assistantSpendWords = (report: SpendReport): string => spendWords(report.assistantTotal, report.assistantDamage.length > 0);

/** The assistant total by where it was spent, costliest first: the chat itself, then each project whose sessions it drives. */
export function assistantSpendByProject(report: SpendReport): readonly { readonly name: string; readonly words: string }[] {
  const sums = new Map<string, { usd: number; unpriced: number }>();
  for (const { group, projectRoot, usd, unpricedCalls } of report.sessions) {
    if (group !== "assistant" && group !== "driven") continue;
    // Two projects may share a folder name; the digest shows no path, so they are one line there.
    const name = group === "assistant" ? GROUP_WORDS.assistant : path.basename(projectRoot) || projectRoot;
    const sum = sums.get(name) ?? { usd: 0, unpriced: 0 };
    sums.set(name, { usd: sum.usd + (usd ?? 0), unpriced: sum.unpriced + unpricedCalls });
  }
  return [...sums]
    .sort(([, a], [, b]) => b.usd - a.usd)
    .map(([name, { usd, unpriced }]) => ({ name, words: `${dollars(usd)}${unpriced === 0 ? "" : ` and ${plural(unpriced, "unpriced call")}`}` }));
}

export const SPEND_BY = ["project", "session", "day"] as const;
export type SpendBy = (typeof SPEND_BY)[number];

const GROUP_WORDS: Readonly<Record<SpendGroup, string>> = {
  assistant: "assistant chat",
  driven: "sessions it drives",
  own: "your own sessions",
  external: "external agent runs",
};

const localTime = (iso: string): string => {
  const at = new Date(iso);
  return `${localDay(at)} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

/** The text `keryx assistant spend` prints. */
export function renderSpendText(report: SpendReport, by: SpendBy): string {
  const lines = [`Spend from ${localTime(report.since)} to ${localTime(report.until)}`, `Assistant total: ${assistantSpendWords(report)}`];
  for (const group of SPEND_GROUPS) {
    if (group === "external" && report.groups.external.calls === 0) continue;
    lines.push(`  ${GROUP_WORDS[group]}: ${spendWords(report.groups[group], group === "driven" || group === "own" ? report.assistantDamage.length > 0 : report.incomplete)}`);
  }
  const words = (row: SpendTotals): string => spendWords(row, report.incomplete);
  const rows =
    by === "project"
      ? report.projects.map((row) => `  ${sanitizeForDisplay(row.projectRoot)}: ${words(row)}`)
      : by === "day"
        ? report.days.map((row) => `  ${row.day}: ${words(row)}`)
        : report.sessions.map((row) => `  ${sanitizeForDisplay(row.sessionId ?? "(no session)")} (${GROUP_WORDS[row.group]}, ${sanitizeForDisplay(row.projectRoot)}): ${words(row)}`);
  if (rows.length > 0) lines.push(`By ${by}, everything above:`, ...rows);
  if (report.unattended.length > 0) {
    lines.push("Unattended runs (their own ledger, in no total above):");
    for (const { projectRoot, runs, usd, runsWithoutCost } of report.unattended) {
      lines.push(`  ${sanitizeForDisplay(projectRoot)}: ${usd === null ? "" : `${dollars(usd)}, `}${plural(runs, "run")}${runsWithoutCost === 0 ? "" : `, ${runsWithoutCost} without a recorded cost`}`);
    }
  }
  for (const problem of report.problems) lines.push(`warning: ${sanitizeForDisplay(problem)}`);
  return `${lines.join("\n")}\n`;
}

/** The window of one local date (`YYYY-MM-DD`), or undefined when it is not one. */
export function dayWindow(day: string): SpendWindow | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (parts === null) return undefined;
  const [year, month, date] = [Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])];
  const since = new Date(year, month, date);
  return localDay(since) === day ? { since, until: new Date(year, month, date + 1) } : undefined;
}

/** The window of the last `days` local dates, today's included, up to `now`. */
export function lastDaysWindow(days: number, now: Date): SpendWindow {
  return { since: new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1), until: now };
}
