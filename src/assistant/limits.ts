// The assistant's daily spend limit (assistant v2, AV-6.3; ADR-0006 §3), the reading half.
//
// `<config>/assistant/limits.json` holds the owner's limit. Like `rights.json` it has no write bit, the assistant never
// writes it, and a file that cannot be used is refused rather than guessed at. Its writer is `limits-write.ts`.
// `limits-state.json` beside it holds what the assistant process (`limit-guard.ts`, its only writer) did about the limit
// today: the warning sent, the card on screen, the one turn allowed, the stop.
//
// On unless `KERYX_ASSISTANT_LIMITS=0`; with no limit file nothing is checked. What counts is the assistant total of
// the spend ledger (`spend.ts`): the assistant chat and the project sessions it drives.
//
// Spend that is not known never reads as under the limit: a damaged ledger, a ledger that is switched off and a limit file
// that cannot be used are all `unknown`, which holds the assistant's work as a reached limit does. Calls without a price
// are not in the dollars (owner decision Q6.4): they are said next to every total, and the guard warns of them once a day.

import { statSync } from "node:fs";
import { isDefiniteAbsence, readConfigFile } from "../lib/config-dir";
import { switchIsOnByDefault } from "../lib/switch-value";
import { assistantLimitsPath, assistantLimitsStatePath } from "./paths";
import { DRIVEN_LIST, dayWindow, readAssistantSpend, unpricedWords } from "./spend";
import { localDay, SPEND_LEDGER_ENV, spendLedgerOn } from "./spend-ledger";

export const LIMITS_ENV = "KERYX_ASSISTANT_LIMITS";
export const DEFAULT_WARN_AT = 0.8;
/** Sums of cents in binary: 0.1 ten times is a little under 1. */
const EPSILON = 1e-9;

type Env = Readonly<Record<string, string | undefined>>;

export function limitsOn(env: Env = process.env): boolean {
  return switchIsOnByDefault(env[LIMITS_ENV]);
}

/** `limits.json`, version 1. */
export interface AssistantLimits {
  readonly version: 1;
  readonly dailyUsd?: number;
  /** The limit an errand starts with (`errand-limit.ts`). Its own card may set another. */
  readonly perErrandUsd?: number;
  /** The share of the daily limit the owner is warned at. */
  readonly warnAt: number;
  /** A higher limit for one local date only: the card's "Raise today's limit". */
  readonly today?: { readonly day: string; readonly usd: number };
}

export type LoadLimitsResult =
  | { readonly kind: "none" }
  | { readonly kind: "ok"; readonly limits: AssistantLimits }
  | { readonly kind: "refused"; readonly why: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const isLimitUsd = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const KEYS = new Set(["version", "dailyUsd", "perErrandUsd", "warnAt", "today"]);

/** The document's own rules: an unknown key or a value out of range refuses the file, so a typo never lifts a limit. */
export function parseLimits(raw: unknown): { readonly ok: true; readonly limits: AssistantLimits } | { readonly ok: false; readonly why: string } {
  const no = (why: string) => ({ ok: false, why: `limits.json: ${why}` }) as const;
  if (!isRecord(raw)) return no("must be a JSON object");
  if (raw["version"] !== 1) return no("version must be 1");
  const unknown = Object.keys(raw).find((key) => !KEYS.has(key));
  if (unknown !== undefined) return no(`unknown key ${JSON.stringify(unknown).slice(0, 80)}`);
  const { dailyUsd, perErrandUsd, warnAt = DEFAULT_WARN_AT, today } = raw;
  if (dailyUsd !== undefined && !isLimitUsd(dailyUsd)) return no("dailyUsd must be a number above 0");
  if (perErrandUsd !== undefined && !isLimitUsd(perErrandUsd)) return no("perErrandUsd must be a number above 0");
  if (typeof warnAt !== "number" || !(warnAt > 0 && warnAt <= 1)) return no("warnAt must be above 0 and at most 1");
  let once: AssistantLimits["today"];
  if (today !== undefined) {
    if (!isRecord(today) || typeof today["day"] !== "string" || dayWindow(today["day"]) === undefined || !isLimitUsd(today["usd"])) {
      return no("today must be { day: YYYY-MM-DD, usd: a number above 0 }");
    }
    once = { day: today["day"], usd: today["usd"] };
  }
  return {
    ok: true,
    limits: { version: 1, ...(dailyUsd === undefined ? {} : { dailyUsd }), ...(perErrandUsd === undefined ? {} : { perErrandUsd }), warnAt, ...(once === undefined ? {} : { today: once }) },
  };
}

export function loadLimits(dir?: string): LoadLimitsResult {
  const file = assistantLimitsPath(dir);
  let mode: number;
  try {
    mode = statSync(file).mode;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? { kind: "none" } : { kind: "refused", why: `limits.json cannot be inspected (${code ?? "unknown error"})` };
  }
  if ((mode & 0o222) !== 0) return { kind: "refused", why: "limits.json has a write bit set; write it with keryx assistant limits set" };
  const read = readConfigFile(file);
  if (!read.ok) return isDefiniteAbsence(read.reason) ? { kind: "none" } : { kind: "refused", why: `limits.json cannot be read (${read.reason})` };
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return { kind: "refused", why: "limits.json is not valid JSON" };
  }
  const parsed = parseLimits(raw);
  return parsed.ok ? { kind: "ok", limits: parsed.limits } : { kind: "refused", why: parsed.why };
}

/** The daily limit that holds on `day`. */
export function dailyLimitOn(limits: AssistantLimits, day: string): number | undefined {
  if (limits.dailyUsd === undefined) return undefined;
  return limits.today?.day === day ? Math.max(limits.dailyUsd, limits.today.usd) : limits.dailyUsd;
}

export interface LimitDeps {
  /** The keryx config folder's seam. */
  readonly dir?: string | undefined;
  /** The data folder's seam, where the ledger is. */
  readonly dataDir?: string | undefined;
  readonly env?: Env | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface KnownSpend {
  readonly kind: "under" | "over";
  readonly day: string;
  readonly limitUsd: number;
  /** The limit without today's raise: a raise adds this much. */
  readonly dailyUsd: number;
  readonly spentUsd: number;
  readonly warnAt: number;
  /** Calls of today with no known price: they are not in `spentUsd`. */
  readonly unpriced: number;
  /** The same calls in words, with their tokens; empty with none. */
  readonly unpricedText: string;
}

export interface UnknownSpend {
  readonly kind: "unknown";
  readonly day: string;
  readonly limitUsd?: number;
  readonly why: string;
}

/** `off`: the flag is off, or no daily limit is set, and nothing is checked. */
export type LimitVerdict = { readonly kind: "off" } | KnownSpend | UnknownSpend;

/** Where today's spend stands against the limit. Reads files only. */
export function limitVerdict(deps: LimitDeps = {}): LimitVerdict {
  const env = deps.env ?? process.env;
  if (!limitsOn(env)) return { kind: "off" };
  const loaded = loadLimits(deps.dir);
  if (loaded.kind === "none") return { kind: "off" };
  const day = localDay((deps.now ?? (() => new Date()))());
  if (loaded.kind === "refused") return { kind: "unknown", day, why: loaded.why };
  const { dailyUsd, warnAt } = loaded.limits;
  const limitUsd = dailyLimitOn(loaded.limits, day);
  const window = dayWindow(day);
  if (dailyUsd === undefined || limitUsd === undefined || window === undefined) return { kind: "off" };
  // Nothing is recorded with the ledger off, so its $0 says nothing.
  if (!spendLedgerOn(env)) return { kind: "unknown", day, limitUsd, why: `the spend ledger is off (${SPEND_LEDGER_ENV}=1 turns it on)` };
  const { assistantTotal, assistantDamage } = readAssistantSpend(window, { dir: deps.dir, dataDir: deps.dataDir });
  const [damage] = assistantDamage;
  if (damage !== undefined) {
    // The one damage that does not pass with the day: every later day may miss a session until the list is repaired.
    const repair = damage.where === DRIVEN_LIST && !damage.whole ? "; to repair it, delete the lines of that file in the keryx config folder that are not complete JSON" : "";
    return { kind: "unknown", day, limitUsd, why: `${damage.where}${damage.whole ? " " : ": "}${damage.reason}${repair}` };
  }
  const spentUsd = assistantTotal.usd ?? 0;
  const unpriced = assistantTotal.unpricedCalls;
  return { kind: reached(spentUsd, limitUsd) ? "over" : "under", day, limitUsd, dailyUsd, spentUsd, warnAt, unpriced, unpricedText: unpriced === 0 ? "" : unpricedWords(assistantTotal) };
}

export const reached = (spentUsd: number, limitUsd: number): boolean => spentUsd >= limitUsd - EPSILON;
export const reachesWarning = ({ spentUsd, limitUsd, warnAt }: KnownSpend): boolean => reached(spentUsd, limitUsd * warnAt);

// ---- what the assistant process did today ----

/** `over`: the limit is reached. `unknown`: the spend cannot be known. `stopped`: the owner stopped the day, and may resume. */
export type LimitCardKind = "over" | "unknown" | "stopped";

export interface LimitCardMessage {
  readonly chatId: number;
  readonly messageId: number;
  /** What was posted, without its closing line. */
  readonly text: string;
}

export interface LimitCard {
  /** The registry record's id. */
  readonly id: string;
  readonly day: string;
  readonly kind: LimitCardKind;
  readonly text: string;
  /** The limit when the card was raised; 0 when it was not known. */
  readonly limitUsd: number;
  /** What "Raise today's limit" sets. */
  readonly raiseTo?: number;
  readonly message?: LimitCardMessage;
}

/** A line the owner is told once a day. `telegram: "sending"` is written before it goes out: a crash never sends it twice. */
export interface ToldOnce {
  readonly day: string;
  readonly app?: true;
  readonly telegram?: "sending" | "done";
}

/** The open card of an errand at its limit. */
export interface ErrandCard {
  /** The registry record's id. */
  readonly id: string;
  readonly text: string;
  /** The limit when the card was raised. */
  readonly limitUsd: number;
  /** What "Raise" sets. */
  readonly raiseTo: number;
  readonly message?: LimitCardMessage;
}

/** What was done about one errand's limit. Its lines are told once in its life; the pause itself is on the errand. */
export interface ErrandLimitState {
  readonly card?: ErrandCard;
  readonly warned?: ToldOnce;
  readonly unpriced?: ToldOnce;
  readonly unknown?: ToldOnce;
}

export interface LimitState {
  readonly version: 1;
  /** By errand id; an errand that ended is taken out. */
  readonly errands?: Readonly<Record<string, ErrandLimitState>>;
  readonly card?: LimitCard;
  /** Cards settled in the registry whose Telegram message still shows its buttons. */
  readonly closing?: readonly { readonly id: string; readonly message: LimitCardMessage }[];
  /** One turn may run although the limit is reached. Gone from here before that turn is sent. */
  readonly allow?: { readonly id: string; readonly day: string };
  readonly stopped?: { readonly day: string; readonly limitUsd: number };
  /** The warning at 80 %. */
  readonly warned?: ToldOnce;
  /** The warning about calls without a price. */
  readonly unpriced?: ToldOnce;
}

const EMPTY_STATE: LimitState = { version: 1 };

/** The state as last written. One that cannot be used reads as nothing done: no turn is allowed by it. */
export function readLimitState(dir?: string): LimitState {
  const read = readConfigFile(assistantLimitsStatePath(dir));
  if (!read.ok) return EMPTY_STATE;
  try {
    const value: unknown = JSON.parse(read.text);
    return isRecord(value) && value["version"] === 1 ? (value as unknown as LimitState) : EMPTY_STATE;
  } catch {
    return EMPTY_STATE;
  }
}

/** Whether "Stop for today" still holds: until the next day, or a limit above the one it was pressed at. */
export function stopHolds({ stopped }: LimitState, { day, limitUsd = 0 }: KnownSpend | UnknownSpend): boolean {
  return stopped !== undefined && stopped.day === day && limitUsd <= stopped.limitUsd + EPSILON;
}

// ---- words ----

export const usd = (amount: number): string => `$${amount > 0 && amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2)}`;

export const LIMIT_COUNTS = "Counted: the assistant chat and the project sessions it drives.";

/** Today's spend against the limit in one line, for the status and the digest; undefined when no limit is checked. */
export function limitWords(verdict: LimitVerdict): string | undefined {
  if (verdict.kind === "off") return undefined;
  if (verdict.kind === "unknown") return `${verdict.limitUsd === undefined ? "" : `${usd(verdict.limitUsd)}, `}today's spend is unknown: ${verdict.why}`;
  return `${usd(verdict.spentUsd)} of ${usd(verdict.limitUsd)} spent today${verdict.unpriced === 0 ? "" : `, plus ${verdict.unpricedText}, not counted in dollars`}`;
}

/** Why no more of the assistant's work may start now, or undefined when it may. Ends without a period. */
export function limitStop(deps: LimitDeps = {}): string | undefined {
  const verdict = limitVerdict(deps);
  if (verdict.kind === "off") return undefined;
  if (stopHolds(readLimitState(deps.dir), verdict)) return "the operator stopped the assistant's work for today";
  if (verdict.kind === "over") return `the daily limit of ${usd(verdict.limitUsd)} is reached (${usd(verdict.spentUsd)} spent today)`;
  if (verdict.kind === "unknown") return `today's spend is unknown, so the daily limit${verdict.limitUsd === undefined ? "" : ` of ${usd(verdict.limitUsd)}`} cannot be checked: ${verdict.why}`;
  return undefined;
}

/** What the chat says when a turn ends on the limit. */
export const turnStoppedText = (why: string): string =>
  `⏸ This turn stops here: ${why}. Its last step finished; no further model call is made. Change the limit with \`keryx assistant limits set --daily <usd>\`.`;

/** The same for a turn about an errand that is at its own limit. */
export const errandTurnStoppedText = (why: string): string => `⏸ This turn stops here: ${why}. Its last step finished; no further model call is made in it.`;

/** The result of a tool that would start model work. */
export const toolRefusedText = (tool: string, why: string): string => `${tool} refused: ${why}. Nothing was started. Tell the operator, and do not try another way`;
