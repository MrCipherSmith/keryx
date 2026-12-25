// Errands (assistant v2 P6, AV-6.4, ADR-0006 Decision 4): small goals the assistant pursues for the owner, kept on disk
// so they outlive a turn and a restart.
//
// One file per errand, `<config dir>/assistant/errands/<id>.json`, replaced whole under its own lock, and one event
// journal for all of them, `journal/errands.jsonl`. A file that cannot be used is named by `readErrands` and never keeps
// the others from being read.
//
// Who may write what:
//   start    the owner only: their yes on the `errand_start` card, or `keryx assistant errands start` at a terminal;
//   notes, finish, links   the assistant itself: they change its own records and nothing else (owner, Q6.8);
//   cancel   the owner, at any time.
//
// An errand is text and links. It grants nothing: every send, answer and stop made for it asks as it would without it.
//
// Text the assistant wrote in a turn that had read somebody else's (`outside`) is kept with that mark, so whoever is
// shown it, the model included, is told.
//
// The end of an errand and its report are one write: `end` and `report: pending` together. The assistant process sends
// the report and marks it `sent` (errand-publisher.ts).
//
// Its own spend limit, `limitUsd`, is on the record from the start and changes only by the owner (`limitErrand`). At the
// limit the assistant process pauses the errand (`pauseErrand`; errand-limit.ts, errand-book.ts). `errandTakesWork` is the
// one check a send for an errand passes, before its approval and again before it leaves.

import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendOwnerOnlyLine, createOwnerOnlyFileExclusive, isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { switchIsOnByDefault } from "../lib/switch-value";
import { redactSensitiveLines } from "../security/service";
import { sanitiseNotifyText } from "../trigger/run-report";
import { shortenFolders } from "./digest";
import { hasHiddenChars, plainSpaces } from "./escalation";
import { assistantErrandsDir, assistantErrandsJournalPath, ensureAssistantDir, ERRANDS_DIRNAME, JOURNAL_DIRNAME } from "./paths";
import { isLimitUsd, limitsOn, loadLimits } from "./limits";
import { damageWords, spendOfCalls, spendWords, unpricedWords } from "./spend";
import { localDay, SPEND_LEDGER_ENV, spendLedgerOn } from "./spend-ledger";

/** The slice's flag (ADR-0006 S4), on by default: with it off (`=0`) there is no errand tool, no file and no recovery. */
export const ERRANDS_ENV = "KERYX_ASSISTANT_ERRANDS";

type Env = Readonly<Record<string, string | undefined>>;

export function errandsEnabled(env: Env = process.env): boolean {
  return switchIsOnByDefault(env[ERRANDS_ENV]);
}

/** Short enough that a Telegram card shows the name and the goal whole, so Allow is offered there. */
export const ERRAND_NAME_MAX = 80;
export const ERRAND_GOAL_MAX = 900;
export const ERRAND_NOTE_MAX = 500;
export const ERRAND_SUMMARY_MAX = 1_500;
/** The notes kept on the errand itself; the journal keeps every one. */
export const ERRAND_NOTES_KEPT = 100;
const REASON_MAX = 200;
/** Past this many turns of two errands with one session, the spend of the oldest of them may count for the other one. */
export const ERRAND_TAKES_MAX = 100;

const ERRAND_ID = /^e-\d{8}-[a-p]{4}$/;
const LOCK_OPTIONS = { timeoutMs: 5_000, breakDeadHolder: true } as const;

export type ErrandState = "active" | "paused" | "done" | "failed" | "cancelled";
export type ErrandOutcome = "done" | "failed" | "cancelled";
export const ERRAND_OUTCOMES: readonly ErrandOutcome[] = ["done", "failed", "cancelled"];
const ERRAND_STATES: readonly ErrandState[] = ["active", "paused", ...ERRAND_OUTCOMES];

/** A text this errand sent to a session whose turn has not ended yet: what a restarted chat needs to hear of its end. */
export interface ErrandSend {
  /** The client request id the reply will name. */
  readonly requestId: string;
  /** The task the session's requests carry (`sessionTaskField`), which tells them from the owner's own turns. */
  readonly task?: string;
  readonly at: string;
  /** Where the work of the send began (`work-origin.ts`). Absent on a record written before it: not known, so it asks. */
  readonly origin?: string;
}

export interface ErrandSessionLink {
  readonly sessionId: string;
  readonly project: string;
  /** The first send of this errand to the session. */
  readonly linkedAt: string;
  /**
   * When this errand took the session: its first send, and each one after another errand's send to the same session. Of
   * two errands that share a session, the later entry has it. The last `ERRAND_TAKES_MAX` are kept.
   */
  readonly sentAt: readonly string[];
  /** The assistant chat's session that drives it. */
  readonly chatSession: string;
  readonly sends: readonly ErrandSend[];
  /** How its last ended turn ended. */
  readonly last?: { readonly status: string; readonly at: string };
}

/** Sends that were begun and are not known to have failed: Telegram may have the message already. */
export interface ErrandTries {
  readonly times: number;
  /** The last one. */
  readonly at: string;
}

export interface ErrandNote {
  readonly at: string;
  readonly text: string;
  /** Written in a turn that had read text from outside. */
  readonly outside?: true;
}

export interface ErrandEnd {
  readonly at: string;
  readonly outcome: ErrandOutcome;
  readonly summary: string;
  readonly by: "assistant" | "owner";
  readonly outside?: true;
  /** `null`: not known (nothing priced, or not tracked). */
  readonly spentUsd: number | null;
  readonly unpricedCalls: number;
  /** The spend in words, as the report says it. */
  readonly spend: string;
}

/** The "still working on it?" card of one idle stretch (errand-publisher.ts). */
export interface ErrandIdleCard {
  readonly cardId: string;
  readonly at: string;
  readonly tried?: ErrandTries;
  readonly message?: { readonly chatId: number; readonly messageId: number; readonly threadId: number; readonly text: string };
}

export interface Errand {
  readonly v: 1;
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly createdAt: string;
  /** The surface of the owner's yes, and the card's request id. */
  readonly createdFrom: { readonly surface: string; readonly requestId: string };
  readonly state: ErrandState;
  /** What it may cost in dollars; absent, it has no limit of its own. */
  readonly limitUsd?: number;
  /** Why it is paused, in keryx's words. `by`: its spend limit paused it, so the pause holds only while limits are on. */
  readonly paused?: { readonly at: string; readonly reason: string; readonly by?: "limit" };
  readonly links: {
    readonly sessions: readonly ErrandSessionLink[];
    readonly flows: readonly { readonly project: string; readonly flowId: string }[];
    /** The chat's own turns that sent for this errand, or that its sessions started: their calls are its spend too. */
    readonly turns: readonly string[];
  };
  readonly notes: readonly ErrandNote[];
  /** The last thing that happened for it. */
  readonly activityAt: string;
  readonly idleCards: number;
  readonly idle?: ErrandIdleCard;
  readonly end?: ErrandEnd;
  readonly report?: { readonly state: "pending" | "sent"; readonly tried?: ErrandTries; readonly messageId?: number };
}

export interface ErrandDeps {
  /** Test seam: the keryx config dir. */
  readonly dir?: string | undefined;
  /** The data folder's seam, where the spend ledger is. */
  readonly dataDir?: string | undefined;
  readonly env?: Env | undefined;
  readonly now?: (() => Date) | undefined;
}

export type ErrandResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

function no(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

export const isErrandId = (id: unknown): id is string => typeof id === "string" && ERRAND_ID.test(id);
export const isEnded = (errand: Pick<Errand, "state">): boolean => errand.state !== "active" && errand.state !== "paused";
const timeOf = (deps: ErrandDeps): Date => deps.now?.() ?? new Date();
const fileOf = (dir: string | undefined, id: string): string => path.join(assistantErrandsDir(dir), `${id}.json`);

// ---------------------------------------------------------------------------------------------
// Text

/** One line exactly as the card shows it and the file stores it, or why it cannot be. */
function oneLine(raw: unknown, what: string, max: number): ErrandResult<string> {
  if (typeof raw !== "string" || raw.trim().length === 0) return no(`\`${what}\` is empty`);
  if (hasHiddenChars(plainSpaces(raw))) return no(`\`${what}\` holds invisible or direction-changing characters`);
  if (/[\r\n\u2028\u2029]/u.test(raw.trim())) return no(`\`${what}\` must be one line`);
  const text = raw.replace(/\s+/gu, " ").trim();
  if (text.length > max) return no(`\`${what}\` is ${text.length} characters; the most is ${max}`);
  if (redactSensitiveLines(text) !== text) return no(`\`${what}\` holds something that looks like a secret; an errand never stores one`);
  return { ok: true, value: text };
}

/** The name and the goal as they will be shown and stored. */
export function checkErrand(name: unknown, goal: unknown): ErrandResult<{ name: string; goal: string }> {
  const checkedName = oneLine(name, "name", ERRAND_NAME_MAX);
  if (!checkedName.ok) return checkedName;
  const checkedGoal = oneLine(goal, "goal", ERRAND_GOAL_MAX);
  return checkedGoal.ok ? { ok: true, value: { name: checkedName.value, goal: checkedGoal.value } } : checkedGoal;
}

/**
 * A note or a summary as it is stored: it may quote a session and it goes to Telegram, so it follows the run report's
 * rules (controls out, secrets scrubbed, links defanged), with the linked projects' and the home folder shortened.
 */
function reportText(raw: unknown, what: string, max: number, errand: Errand): ErrandResult<string> {
  if (typeof raw !== "string") return no(`\`${what}\` is empty`);
  const short = shortenFolders(raw, { projects: errand.links.sessions.map((link) => link.project), home: os.homedir() });
  const text = sanitiseNotifyText(short, max, redactSensitiveLines);
  return text === "" ? no(`\`${what}\` is empty`) : { ok: true, value: text };
}

/** A surface or request id for the record: keryx's own words only. */
function provenance(value: string | undefined): string {
  return value !== undefined && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value) ? value : "unknown";
}

// ---------------------------------------------------------------------------------------------
// Files

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTime = (value: unknown): value is string => isText(value) && !Number.isNaN(Date.parse(value));
const isOptional = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || check(value);
const isListOf = (value: unknown, check: (value: unknown) => boolean): boolean => Array.isArray(value) && value.every(check);

const isSend = (value: unknown): boolean => isRecord(value) && isText(value["requestId"]) && isTime(value["at"]) && isOptional(value["task"], isText);
const isLink = (value: unknown): boolean =>
  isRecord(value) && isText(value["sessionId"]) && isText(value["project"]) && isTime(value["linkedAt"]) && isListOf(value["sentAt"], isTime) && isText(value["chatSession"]) && isListOf(value["sends"], isSend) &&
  isOptional(value["last"], (last) => isRecord(last) && isText(last["status"]) && isTime(last["at"]));
const isNote = (value: unknown): boolean => isRecord(value) && isTime(value["at"]) && isText(value["text"]);
const isEnd = (value: unknown): boolean =>
  isRecord(value) && isTime(value["at"]) && (ERRAND_OUTCOMES as readonly unknown[]).includes(value["outcome"]) && isText(value["summary"]) && isText(value["spend"]) &&
  (value["spentUsd"] === null || typeof value["spentUsd"] === "number") && typeof value["unpricedCalls"] === "number";
const isMessage = (value: unknown): boolean =>
  isRecord(value) && typeof value["chatId"] === "number" && typeof value["messageId"] === "number" && typeof value["threadId"] === "number" && isText(value["text"]);
const isTries = (value: unknown): boolean => isRecord(value) && typeof value["times"] === "number" && isTime(value["at"]);
const isIdleCard = (value: unknown): boolean => isRecord(value) && isText(value["cardId"]) && isTime(value["at"]) && isOptional(value["tried"], isTries) && isOptional(value["message"], isMessage);

function isErrand(value: unknown, id: string): value is Errand {
  if (!isRecord(value) || value["v"] !== 1 || value["id"] !== id) return false;
  const { createdFrom, links, state, report } = value;
  const shape =
    isText(value["name"]) && isText(value["goal"]) && isTime(value["createdAt"]) && isTime(value["activityAt"]) && typeof value["idleCards"] === "number" &&
    isRecord(createdFrom) && isText(createdFrom["surface"]) && isText(createdFrom["requestId"]) && (ERRAND_STATES as readonly unknown[]).includes(state) &&
    isRecord(links) && isListOf(links["sessions"], isLink) && isListOf(links["turns"], isText) &&
    isListOf(links["flows"], (flow) => isRecord(flow) && isText(flow["project"]) && isText(flow["flowId"])) &&
    isListOf(value["notes"], isNote) && isOptional(value["idle"], isIdleCard) && isOptional(value["end"], isEnd) &&
    isOptional(value["limitUsd"], isLimitUsd) &&
    isOptional(value["paused"], (paused) => isRecord(paused) && isTime(paused["at"]) && isText(paused["reason"]) && isOptional(paused["by"], isText)) &&
    isOptional(report, (value) => isRecord(value) && (value["state"] === "pending" || value["state"] === "sent") && isOptional(value["tried"], isTries));
  // An ended errand without its end or its report could never be reported: it is damaged, not finished.
  return shape && isEnded(value as { state: ErrandState }) === (value["end"] !== undefined && report !== undefined);
}

function readFile(dir: string | undefined, id: string): ErrandResult<Errand> & { readonly absent?: true } {
  const read = readConfigFile(fileOf(dir, id));
  if (!read.ok) return isDefiniteAbsence(read.reason) ? { ...no(`there is no errand ${id}`), absent: true } : no(`errands/${id}.json cannot be read (${read.reason})`);
  try {
    const value: unknown = JSON.parse(read.text);
    if (isErrand(value, id)) return { ok: true, value };
  } catch {
    // Said below, with a file of the wrong shape.
  }
  return no(`errands/${id}.json is damaged: it is not an errand keryx can read`);
}

export interface ErrandsRead {
  /** Oldest first. */
  readonly errands: readonly Errand[];
  /** The errand files that could not be used, by name, and why. */
  readonly problems: readonly string[];
}

/** Every errand that can be read; one bad file is named and costs only itself. `skip`: ids the caller needs no more. */
export function readErrands(dir?: string, skip?: ReadonlySet<string>): ErrandsRead {
  let names: string[];
  try {
    names = readdirSync(assistantErrandsDir(dir)).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { errands: [], problems: code === "ENOENT" ? [] : [`the errands folder cannot be read (${code ?? "unknown error"})`] };
  }
  const errands: Errand[] = [];
  const problems: string[] = [];
  for (const name of names) {
    const id = name.slice(0, -".json".length);
    if (!isErrandId(id)) {
      problems.push(`errands/${sanitiseNotifyText(name, 80, redactSensitiveLines)} is not an errand's file`);
      continue;
    }
    if (skip?.has(id) === true) continue;
    const read = readFile(dir, id);
    if (read.ok) errands.push(read.value);
    else if (read.absent !== true) problems.push(read.error);
  }
  return { errands: errands.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)), problems };
}

export function readErrand(id: string, dir?: string): ErrandResult<Errand> {
  return isErrandId(id) ? readFile(dir, id) : no("that is not an errand id");
}

/** The journal line of one step. The errand's file is what counts, so a line that cannot be written is only said. */
function journal(deps: ErrandDeps, id: string, event: string, details: Record<string, unknown> = {}): string | undefined {
  try {
    ensureAssistantDir(deps.dir, JOURNAL_DIRNAME);
    appendOwnerOnlyLine(assistantErrandsJournalPath(deps.dir), JSON.stringify({ v: 1, at: timeOf(deps).toISOString(), id, event, ...details }));
    return undefined;
  } catch (error) {
    return `the errand journal was not written (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** Read-modify-write of one errand under its lock. `next` returns the errand as it should be, or why it is refused. */
function change(id: string, deps: ErrandDeps, next: (errand: Errand, at: string) => ErrandResult<Errand>): ErrandResult<Errand> {
  if (!isErrandId(id)) return no("that is not an errand id");
  const file = fileOf(deps.dir, id);
  // Before the lock, so an unknown id creates nothing.
  const known = readFile(deps.dir, id);
  if (!known.ok) return known;
  try {
    const done = withFileLock(`${file}.lock`, (): ErrandResult<Errand> => {
      const read = readFile(deps.dir, id);
      if (!read.ok) return read;
      const changed = next(read.value, timeOf(deps).toISOString());
      if (changed.ok && changed.value !== read.value) writeOwnerOnlyFileAtomic(file, `${JSON.stringify(changed.value, null, 2)}\n`);
      return changed;
    }, LOCK_OPTIONS);
    return done ?? no(`another change of errand ${id} is in progress; try again`);
  } catch (error) {
    return no(`errand ${id} could not be written (${error instanceof Error ? error.message : String(error)})`);
  }
}

// ---------------------------------------------------------------------------------------------
// The owner's steps

export interface StartErrandInput {
  readonly name: string;
  readonly goal: string;
  /** The limit the owner was shown; absent: none. */
  readonly limitUsd?: number | undefined;
  readonly createdFrom: { readonly surface?: string | undefined; readonly requestId?: string | undefined };
}

/**
 * The limit an errand started now begins with: `asked`, else the owner's `perErrandUsd`. None while limits are off. A limit
 * file that cannot be used is refused: an errand would start without the limit the owner set.
 */
export function startLimit(asked: unknown, deps: ErrandDeps = {}): ErrandResult<number | undefined> {
  if (!limitsOn(deps.env)) return asked === undefined ? { ok: true, value: undefined } : no("spend limits are off here (KERYX_ASSISTANT_LIMITS), so an errand cannot have one");
  if (asked !== undefined) return isLimitUsd(asked) ? { ok: true, value: asked } : no("an errand's limit must be a number of dollars above 0");
  const loaded = loadLimits(deps.dir);
  if (loaded.kind === "refused") return no(`the limit an errand starts with cannot be read: ${loaded.why}`);
  return { ok: true, value: loaded.kind === "ok" ? loaded.limits.perErrandUsd : undefined };
}

/** Start an errand the owner just confirmed. The caller has redeemed the card's one-time token, or is the owner's CLI. */
export function startErrand(input: StartErrandInput, deps: ErrandDeps = {}): ErrandResult<Errand> {
  const checked = checkErrand(input.name, input.goal);
  if (!checked.ok) return checked;
  // What the card showed is stored as it is: a text the check would still change was not the one on the card.
  if (checked.value.name !== input.name || checked.value.goal !== input.goal) return no("the name or the goal is not the one that was shown");
  if (input.limitUsd !== undefined && !isLimitUsd(input.limitUsd)) return no("an errand's limit must be a number of dollars above 0");
  const limit = input.limitUsd === undefined ? {} : { limitUsd: input.limitUsd };
  const now = timeOf(deps);
  const at = now.toISOString();
  try {
    ensureAssistantDir(deps.dir, ERRANDS_DIRNAME);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const suffix = Array.from(randomBytes(2), (byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join("");
      const id = `e-${localDay(now).replace(/-/g, "")}-${suffix}`;
      const errand: Errand = {
        v: 1,
        id,
        name: input.name,
        goal: input.goal,
        createdAt: at,
        createdFrom: { surface: provenance(input.createdFrom.surface), requestId: provenance(input.createdFrom.requestId) },
        state: "active",
        ...limit,
        links: { sessions: [], flows: [], turns: [] },
        notes: [],
        activityAt: at,
        idleCards: 0,
      };
      if (!createOwnerOnlyFileExclusive(fileOf(deps.dir, id), `${JSON.stringify(errand, null, 2)}\n`)) continue;
      journal(deps, id, "started", { name: errand.name, goal: errand.goal, ...limit, ...errand.createdFrom });
      return { ok: true, value: errand };
    }
    return no("no free errand id was found; try again");
  } catch (error) {
    return no(`the errand could not be written (${error instanceof Error ? error.message : String(error)})`);
  }
}

// ---------------------------------------------------------------------------------------------
// Work

const STATE_WORDS: Readonly<Record<ErrandState, string>> = { active: "is active", paused: "is paused", done: "is already done", failed: "has already failed", cancelled: "was already cancelled" };

/** Why `errand` is closed to a change of its end or its notes, or undefined while it is open. */
const endedReason = (errand: Errand): string | undefined => (isEnded(errand) ? `errand ${errand.id} ${STATE_WORDS[errand.state]}` : undefined);

/** Whether work may be sent for errand `id` now: only an active one takes any. */
export function errandTakesWork(id: string, dir?: string): ErrandResult<Errand> {
  const read = readErrand(id, dir);
  if (!read.ok || read.value.state === "active") return read;
  const why = read.value.paused === undefined ? "" : `: ${read.value.paused.reason}`;
  return no(`errand ${id} ${STATE_WORDS[read.value.state]}${why}`);
}

/** Pause an active errand: no work is sent for it until `limitErrand`. `by`: what paused it. */
export function pauseErrand(id: string, reason: string, deps: ErrandDeps = {}, by?: "limit"): ErrandResult<Errand> {
  const why = sanitiseNotifyText(reason, REASON_MAX, redactSensitiveLines);
  const paused = change(id, deps, (errand, at) => (errand.state === "active" ? { ok: true, value: { ...errand, state: "paused", paused: { at, reason: why, ...(by === undefined ? {} : { by }) } } } : no(`errand ${id} ${STATE_WORDS[errand.state]}`)));
  if (paused.ok) journal(deps, id, "paused", { reason: why });
  return paused;
}

/**
 * Nobody checks limits any more: every errand its limit had paused is active again. One paused for another reason stays paused. False when
 * one could not be written, so that the caller tries again.
 */
export function releaseLimitPauses(deps: ErrandDeps = {}): boolean {
  let all = true;
  for (const { id, paused } of readErrands(deps.dir).errands) {
    if (paused?.by !== "limit") continue;
    let resumed = false;
    const released = change(id, deps, (errand, at) => {
      if (errand.paused?.by !== "limit") return { ok: true, value: errand };
      const { paused: _paused, ...rest } = errand;
      resumed = true;
      return { ok: true, value: { ...rest, state: "active", activityAt: at } };
    });
    if (!released.ok) all = false;
    else if (resumed) journal(deps, id, "resumed", { reason: "its limit is not checked now" });
  }
  return all;
}

/**
 * The owner gives an open errand another limit, or none with `undefined`, and a paused one goes on: one write. With the
 * limit still under its spend it is paused again at the next look, and nothing is sent for it until then. `atLeast`: a
 * card's Raise, which never lowers a limit set since, and changes nothing the second time.
 */
export function limitErrand(id: string, limitUsd: number | undefined, deps: ErrandDeps = {}, how: { readonly atLeast?: boolean } = {}): ErrandResult<Errand> {
  if (limitUsd !== undefined && !isLimitUsd(limitUsd)) return no("an errand's limit must be a number of dollars above 0");
  let changed = false;
  const limited = change(id, deps, (errand, at) => {
    const ended = endedReason(errand);
    if (ended !== undefined) return no(ended);
    const { paused: _paused, limitUsd: before, ...rest } = errand;
    const next = how.atLeast === true && limitUsd !== undefined ? (before === undefined ? undefined : Math.max(before, limitUsd)) : limitUsd;
    if (errand.state === "active" && next === before) return { ok: true, value: errand };
    changed = true;
    return { ok: true, value: { ...rest, ...(next === undefined ? {} : { limitUsd: next }), state: "active", ...(errand.state === "paused" ? { activityAt: at } : {}) } };
  });
  if (limited.ok && changed) journal(deps, id, "limit", { limitUsd: limited.value.limitUsd ?? null });
  return limited;
}

export interface LinkSendInput {
  readonly sessionId: string;
  readonly project: string;
  readonly chatSession: string;
  /** When the send was made. */
  readonly at: string;
  /** The send whose reply is still to come; absent when none will. */
  readonly send?: { readonly requestId: string; readonly task?: string | undefined; readonly origin?: string };
}

/** A send for errand `id` reached a session: link it, and keep the send until its turn ends. */
export function linkErrandSend(id: string, input: LinkSendInput, deps: ErrandDeps = {}): ErrandResult<Errand> {
  const last = (link: ErrandSessionLink | undefined): number => Date.parse(link?.sentAt.at(-1) ?? "");
  const others = readErrands(deps.dir).errands.filter((errand) => errand.id !== id).flatMap((errand) => errand.links.sessions.filter((link) => link.sessionId === input.sessionId));
  const linked = change(id, deps, (errand, at) => {
    const ended = endedReason(errand);
    if (ended !== undefined) return no(ended);
    const known = errand.links.sessions.find((link) => link.sessionId === input.sessionId);
    const send: ErrandSend[] = input.send === undefined ? [] : [{ requestId: input.send.requestId, at: input.at, ...(input.send.task === undefined ? {} : { task: input.send.task }), ...(input.send.origin === undefined ? {} : { origin: input.send.origin }) }];
    const stillHasIt = known !== undefined && !others.some((other) => last(other) >= last(known));
    const link: ErrandSessionLink = {
      ...(known ?? { sessionId: input.sessionId, linkedAt: input.at }),
      project: input.project,
      chatSession: input.chatSession,
      sentAt: stillHasIt ? known.sentAt : [...(known?.sentAt ?? []), input.at].slice(-ERRAND_TAKES_MAX),
      sends: [...(known?.sends ?? []), ...send],
    };
    const sessions = [...errand.links.sessions.filter((entry) => entry !== known), link];
    return { ok: true, value: { ...errand, links: { ...errand.links, sessions }, activityAt: at } };
  });
  if (linked.ok) journal(deps, id, "sent", { sessionId: input.sessionId, project: input.project });
  return linked;
}

/** The turn a send started ended. The errand's links are updated in any state, so an ended one is not left "working". */
export function settleErrandSend(id: string, requestId: string, status: string, deps: ErrandDeps = {}): ErrandResult<Errand> {
  const settled = change(id, deps, (errand, at) => ({
    ok: true,
    value: {
      ...errand,
      activityAt: at,
      links: {
        ...errand.links,
        sessions: errand.links.sessions.map((link) =>
          link.sends.some((send) => send.requestId === requestId) ? { ...link, sends: link.sends.filter((send) => send.requestId !== requestId), last: { status, at } } : link),
      },
    },
  }));
  if (settled.ok) journal(deps, id, "session-ended-turn", { status });
  return settled;
}

/**
 * Chat session `chatSession` takes the errand's sessions whose own chat is not `held`. Asked again under the lock, so of
 * two chats that both saw the old one gone, one gets them.
 */
export function adoptErrandSessions(id: string, held: (chatSession: string) => boolean, chatSession: string, deps: ErrandDeps = {}): ErrandResult<Errand> {
  return change(id, deps, (errand) => ({
    ok: true,
    value: { ...errand, links: { ...errand.links, sessions: errand.links.sessions.map((link) => (link.chatSession === chatSession || held(link.chatSession) ? link : { ...link, chatSession })) } },
  }));
}

/** A turn of the chat that sent for the errand, or that one of its sessions started: what it costs is the errand's spend. */
export function linkErrandTurn(id: string, turnId: string, deps: ErrandDeps = {}): ErrandResult<Errand> {
  return change(id, deps, (errand) => (isEnded(errand) ? { ok: true, value: errand } : { ok: true, value: { ...errand, links: { ...errand.links, turns: [...errand.links.turns, turnId] } } }));
}

/**
 * Whether what the assistant writes about `errand` counts as outside text: this turn read some, or one of its sessions
 * has replied. The reply stays in the chat's history, so a later turn of the owner's may repeat it.
 */
const fromOutside = (errand: Errand, turnReadOutside: boolean): boolean => turnReadOutside || errand.links.sessions.some((link) => link.last !== undefined);

export interface ErrandNoteInput {
  readonly text: string;
  /** The turn that writes it had read text from outside. */
  readonly outside: boolean;
  readonly flow?: { readonly project: string; readonly flowId: string };
}

export function noteErrand(id: string, input: ErrandNoteInput, deps: ErrandDeps = {}): ErrandResult<Errand> {
  let stored = "";
  let outside = false;
  const noted = change(id, deps, (errand, at) => {
    const ended = endedReason(errand);
    if (ended !== undefined) return no(ended);
    const text = reportText(input.text, "text", ERRAND_NOTE_MAX, errand);
    if (!text.ok) return text;
    stored = text.value;
    outside = fromOutside(errand, input.outside);
    const note: ErrandNote = { at, text: text.value, ...(outside ? { outside: true as const } : {}) };
    const { flow } = input;
    const known = flow === undefined || errand.links.flows.some((entry) => entry.project === flow.project && entry.flowId === flow.flowId);
    return {
      ok: true,
      value: {
        ...errand,
        notes: [...errand.notes, note].slice(-ERRAND_NOTES_KEPT),
        links: { ...errand.links, flows: known ? errand.links.flows : [...errand.links.flows, flow] },
        activityAt: at,
      },
    };
  });
  if (noted.ok) journal(deps, id, "note", { text: stored, ...(outside ? { outside: true } : {}), ...(input.flow === undefined ? {} : { flow: input.flow }) });
  return noted;
}

/** The owner said the errand goes on: its idle clock starts again. */
export function continueErrand(id: string, deps: ErrandDeps = {}): ErrandResult<Errand> {
  const continued = change(id, deps, (errand, at) => {
    const ended = endedReason(errand);
    return ended === undefined ? { ok: true, value: { ...errand, activityAt: at } } : no(ended);
  });
  if (continued.ok) journal(deps, id, "continued");
  return continued;
}

// ---------------------------------------------------------------------------------------------
// The end

export interface FinishErrandInput {
  readonly outcome: ErrandOutcome;
  readonly summary: string;
  readonly by: "assistant" | "owner";
  /** The assistant's: its turn had read text from outside. The owner's: the summary quotes such a note. */
  readonly outside?: boolean;
}

/**
 * End an errand: the end and its pending report in one write, so there is exactly one report to send. An errand that has
 * ended is refused, whoever asks.
 */
export async function finishErrand(id: string, input: FinishErrandInput, deps: ErrandDeps = {}): Promise<ErrandResult<Errand>> {
  const read = readErrand(id, deps.dir);
  if (!read.ok) return read;
  const already = endedReason(read.value);
  if (already !== undefined) return no(already);
  // Read before the lock is taken: the ledger's files can be long.
  const spent = errandSpend(read.value, deps);
  let outside = false;
  const finished = change(id, deps, (errand, at) => {
    const ended = endedReason(errand);
    if (ended !== undefined) return no(ended);
    const summary = reportText(input.summary, "summary", ERRAND_SUMMARY_MAX, errand);
    if (!summary.ok) return summary;
    outside = input.by === "assistant" ? fromOutside(errand, input.outside === true) : input.outside === true;
    const { paused: _paused, ...rest } = errand;
    const end: ErrandEnd = {
      at,
      outcome: input.outcome,
      summary: summary.value,
      by: input.by,
      ...(outside ? { outside: true as const } : {}),
      spentUsd: spent.usd,
      unpricedCalls: spent.unpricedCalls,
      spend: spent.words,
    };
    return { ok: true, value: { ...rest, state: input.outcome, activityAt: at, end, report: { state: "pending" } } };
  });
  if (finished.ok) journal(deps, id, "finished", { outcome: input.outcome, by: input.by, ...(outside ? { outside: true } : {}) });
  return finished;
}

/**
 * Written before the report or the idle card is sent, and put back when that send certainly failed: after a crash or an
 * answer that was lost, the next try knows it may not be the first. False when it could not be written.
 */
export function markTries(id: string, what: "report" | "idle", tried: ErrandTries | undefined, deps: ErrandDeps = {}): boolean {
  return change(id, deps, (errand) => {
    const mark = <T extends { readonly tried?: ErrandTries }>(entry: T): T => {
      const { tried: _tried, ...rest } = entry;
      return (tried === undefined ? rest : { ...rest, tried }) as T;
    };
    if (what === "report") return { ok: true, value: errand.report?.state === "pending" ? { ...errand, report: mark(errand.report) } : errand };
    return { ok: true, value: errand.idle === undefined ? errand : { ...errand, idle: mark(errand.idle) } };
  }).ok;
}

/** Telegram took the report. False when the mark could not be written. */
export function markReportSent(id: string, messageId: number, deps: ErrandDeps = {}): boolean {
  const marked = change(id, deps, (errand) => (errand.report?.state === "pending" ? { ok: true, value: { ...errand, report: { state: "sent", messageId } } } : { ok: true, value: errand }));
  if (marked.ok) journal(deps, id, "reported", { messageId });
  return marked.ok;
}

// ---------------------------------------------------------------------------------------------
// The idle card's place on the errand (errand-publisher.ts posts it)

/** Whether an active errand has had no linked activity for `idleMs`, and was not asked about since. */
export function isIdle(errand: Errand, now: number, idleMs: number): boolean {
  const since = Date.parse(errand.activityAt);
  return errand.state === "active" && now - since >= idleMs && (errand.idle === undefined || Date.parse(errand.idle.at) < since);
}

/** Take the errand's idle card for this idle stretch; refused when something happened meanwhile. */
export function claimIdleCard(id: string, idleMs: number, deps: ErrandDeps = {}): ErrandResult<Errand> {
  const claimed = change(id, deps, (errand, at) => {
    if (!isIdle(errand, Date.parse(at), idleMs)) return no(`errand ${id} is not idle`);
    const idleCards = errand.idleCards + 1;
    return { ok: true, value: { ...errand, idleCards, idle: { cardId: `idle-${id}-${idleCards}`, at } } };
  });
  if (claimed.ok) journal(deps, id, "idle");
  return claimed;
}

/** Write what became of idle card `cardId`: its Telegram message, or `undefined` once the message is final. */
export function saveIdleMessage(id: string, cardId: string, message: ErrandIdleCard["message"], deps: ErrandDeps = {}): boolean {
  return change(id, deps, (errand) => {
    if (errand.idle?.cardId !== cardId) return { ok: true, value: errand };
    const { message: _message, tried: _tried, ...idle } = errand.idle;
    return { ok: true, value: { ...errand, idle: message === undefined ? idle : { ...idle, message } } };
  }).ok;
}

/** The errand an idle card's id names. */
export function errandOfCard(cardId: string): string | undefined {
  return /^idle-(e-\d{8}-[a-p]{4})-\d{1,9}$/.exec(cardId)?.[1];
}

// ---------------------------------------------------------------------------------------------
// Spend

export const SPEND_NOT_TRACKED = "not tracked";

export interface ErrandSpend {
  readonly usd: number | null;
  readonly unpricedCalls: number;
  /** The unpriced calls in words; empty with none. */
  readonly unpricedText: string;
  readonly words: string;
  /** Why a limit cannot be checked against `usd`, with the repair: some of the spend may be missing. */
  readonly problem?: string;
}

/**
 * What the errand cost so far, from the spend ledger: its sessions' calls until it ended, each counted for the errand that
 * sent to the session last before it, and the chat's turns that sent for it or that those sessions started. "not tracked" when nothing is
 * recorded here and nothing was.
 */
export function errandSpend(errand: Errand, deps: ErrandDeps = {}): ErrandSpend {
  const end = errand.end === undefined ? timeOf(deps).getTime() + 1 : Date.parse(errand.end.at);
  const others = errand.links.sessions.length === 0 ? [] : readErrands(deps.dir).errands.filter((other) => other.id !== errand.id);
  /** Per session, every errand's sends to it, in order. */
  const sent = new Map<string, { readonly at: number; readonly id: string }[]>();
  for (const { sessionId } of errand.links.sessions) {
    const sends = [errand, ...others].flatMap(({ id, links }) => links.sessions.filter((link) => link.sessionId === sessionId).flatMap((link) => link.sentAt.map((at) => ({ at: Date.parse(at), id }))));
    sent.set(sessionId, sends.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)));
  }
  const turns = new Set(errand.links.turns);
  const { totals, damage } = spendOfCalls({ since: new Date(errand.createdAt), until: new Date(end) }, { dir: deps.dir, dataDir: deps.dataDir }, (call) => {
    if (call.turnId !== undefined && turns.has(call.turnId)) return true;
    const at = Date.parse(call.at);
    return call.sessionId !== null && at < end && sent.get(call.sessionId)?.filter((send) => send.at <= at).at(-1)?.id === errand.id;
  });
  const [first] = damage;
  const incomplete = first !== undefined;
  const on = spendLedgerOn(deps.env ?? process.env);
  const problem =
    first !== undefined
      ? `${damageWords(first)}${first.whole ? "" : "; to repair it, delete the lines of that file in the keryx data folder that are not complete JSON"}`
      : on ? undefined : `the spend ledger is off (${SPEND_LEDGER_ENV}=1 turns it on)`;
  const known = { unpricedCalls: totals.unpricedCalls, unpricedText: totals.unpricedCalls === 0 ? "" : unpricedWords(totals), ...(problem === undefined ? {} : { problem }) };
  if (totals.calls === 0 && !incomplete && !on) return { ...known, usd: null, words: SPEND_NOT_TRACKED };
  return { ...known, usd: incomplete && totals.calls === 0 ? null : totals.usd, words: spendWords(totals, incomplete) };
}
