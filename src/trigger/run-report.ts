// Flow 562 (AC10): the run report an `agent-task` turn ends with, and the rules for the one
// notification it may ask for.
//
// The turn is asked to finish with a small JSON object. Everything in it is MODEL-CHOSEN TEXT,
// and `notify` leaves the machine (a Telegram message), so this file is the boundary:
//
//   - the report is FOUND leniently (the whole message, a fenced block, or the last `{ … }`) and
//     parsed strictly: exactly the schema's keys and the right types. Anything else (an unknown key,
//     a wrong type) is no report at all, so the run records `report: absent`; a missing or malformed
//     report is never an error, a run is not failed for it. A text field past its length bound is
//     kept and cut to the bound (in code points, as the schema counts) AFTER it is scrubbed, so a
//     blocked report one character too long still tells the operator.
//   - the notification text is stripped of control and bidirectional characters, redacted by the
//     caller's scrubber, link-defanged (`scheme://`, `mailto:`/`tel:`, `//host`, every dot that could
//     start a top-level domain, IP addresses) so nothing in it is auto-linked or previewed, whatever
//     wraps it, and hard-capped before it is queued.
//   - a notification goes out once per distinct block (a sha256 key) and at most once per interval;
//     a later report that is not blocked and asks for nothing clears the key, so a block that comes
//     back after it cleared is told again.
//
// Pure: no I/O, no clock. The adapter (`../commands/trigger-agent-task.ts`) supplies the scrubber
// and the schedule's last notification (`./schedule-state.ts`); delivery is queued, never sent from here.

import { createHash } from "node:crypto";

/** Longest summary / block reason / notify text a notification carries, in code points; longer text is cut. */
export const RUN_REPORT_SUMMARY_MAX = 500;
export const RUN_REPORT_BLOCK_REASON_MAX = 200;
export const RUN_REPORT_NOTIFY_MAX = 400;

/** At most one notification per schedule per this many minutes, unless the host passes another. */
export const DEFAULT_NOTIFY_INTERVAL_MINUTES = 60;

/** Only this much of the final message is searched for the report. */
const SEARCH_TAIL_CHARS = 64 * 1024;
const MAX_PARSE_ATTEMPTS = 50;

/**
 * The shape the turn is asked to meet: closed (`additionalProperties: false`) and bounded. The
 * in-process parse ({@link parseRunReport}) enforces exactly this shape itself; a text past its
 * `maxLength` is not refused but cut to it after scrubbing ({@link sanitiseNotifyText}).
 * The document is also exported for a CLI runner whose `--json-schema` flag can take it inline;
 * no current caller passes it (the agent-task turn runs on a provider port and gets only
 * {@link RUN_REPORT_PROMPT}).
 */
export const RUN_REPORT_SCHEMA = {
  type: "object",
  properties: {
    did_work: { type: "boolean" },
    summary: { type: "string", maxLength: RUN_REPORT_SUMMARY_MAX },
    blocked: { type: "boolean" },
    block_reason: { type: "string", maxLength: RUN_REPORT_BLOCK_REASON_MAX },
    notify: { type: "string", maxLength: RUN_REPORT_NOTIFY_MAX },
  },
  required: ["did_work", "summary", "blocked"],
  additionalProperties: false,
} as const;

/** The same schema as one JSON document, ready for `ExternalRunInput.resultSchema`. */
export const RUN_REPORT_SCHEMA_JSON: string = JSON.stringify(RUN_REPORT_SCHEMA);

/** The closing instruction appended to the turn's prompt. */
export const RUN_REPORT_PROMPT = [
  "After that summary, end your FINAL message with one JSON object on its own, and nothing after it, with exactly these keys and no others:",
  '{"did_work": boolean, "summary": string (at most 500 characters), "blocked": boolean, "block_reason": string (only when blocked, at most 200 characters), "notify": string (only when the operator must be told something now, at most 400 characters)}',
  "did_work is true only if you changed or produced something. blocked is true when you could not proceed without the operator. Use notify sparingly: it is sent to the operator as a message, so never put secrets, credentials or links in it.",
].join("\n");

export interface RunReport {
  readonly didWork: boolean;
  readonly summary: string;
  readonly blocked: boolean;
  readonly blockReason?: string;
  readonly notify?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const REPORT_KEYS: ReadonlySet<string> = new Set(Object.keys(RUN_REPORT_SCHEMA.properties));

/**
 * Strict: exactly the schema's keys and its types, or no report. Text length is NOT a refusal: an
 * over-long field is kept whole here (the search window bounds it) and cut by
 * {@link sanitiseReport} after the scrubber has seen all of it. Refusing it instead would drop the
 * block notification of a report that is merely verbose.
 */
function fromObject(value: unknown): RunReport | undefined {
  if (!isRecord(value)) return undefined;
  if (Object.keys(value).some((key) => !REPORT_KEYS.has(key))) return undefined;
  const didWork = value["did_work"];
  const blocked = value["blocked"];
  const summary = value["summary"];
  if (typeof didWork !== "boolean" || typeof blocked !== "boolean" || typeof summary !== "string") return undefined;
  const reason = value["block_reason"];
  const notify = value["notify"];
  if (reason !== undefined && typeof reason !== "string") return undefined;
  if (notify !== undefined && typeof notify !== "string") return undefined;
  return {
    didWork,
    summary,
    blocked,
    ...(reason !== undefined && reason.trim().length > 0 ? { blockReason: reason } : {}),
    ...(notify !== undefined && notify.trim().length > 0 ? { notify } : {}),
  };
}

function tryParse(text: string): RunReport | undefined {
  try {
    return fromObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** A run report and the prose of the final message around it (the matched JSON removed). */
export interface FoundRunReport {
  readonly report: RunReport;
  /** The final message without the report object, and without a code fence left empty by removing it. */
  readonly prose: string;
}

function proseWithout(message: string, start: number, end: number): string {
  const before = message.slice(0, start).replace(/```[A-Za-z]*\s*$/, "").trimEnd();
  const after = message.slice(end).replace(/^\s*```/, "").trim();
  return `${before}${after.length > 0 ? `\n${after}` : ""}`.trim();
}

/**
 * Find the run report in a final message: the whole message, a fenced block, or the last
 * `{ … }` that parses as one. `undefined` when there is none. Bounded: only the last
 * {@link SEARCH_TAIL_CHARS} characters are searched and at most {@link MAX_PARSE_ATTEMPTS}
 * candidates are parsed.
 */
export function findRunReport(finalMessage: string): FoundRunReport | undefined {
  const offset = Math.max(0, finalMessage.length - SEARCH_TAIL_CHARS);
  const text = finalMessage.slice(offset);
  const whole = tryParse(text.trim());
  if (whole !== undefined) return { report: whole, prose: finalMessage.slice(0, offset).trim() };
  const end = text.lastIndexOf("}");
  if (end === -1) return undefined;
  let start = text.lastIndexOf("{", end);
  for (let attempt = 0; start !== -1 && attempt < MAX_PARSE_ATTEMPTS; attempt += 1) {
    const found = tryParse(text.slice(start, end + 1));
    if (found !== undefined) return { report: found, prose: proseWithout(finalMessage, offset + start, offset + end + 1) };
    start = text.lastIndexOf("{", start - 1);
  }
  return undefined;
}

/** {@link findRunReport}, the report only. */
export function parseRunReport(finalMessage: string): RunReport | undefined {
  return findRunReport(finalMessage)?.report;
}

// Control characters, plus the invisible and direction-changing characters that can hide or
// reorder text in a message.
export const CONTROL_AND_INVISIBLE = /[\p{Cc}\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;
const URL_SCHEME = /\b([A-Za-z][A-Za-z0-9+.-]*):\/\//g;
/** Link schemes that need no `//`: each would be auto-linked by a messenger. */
const BARE_SCHEME = /\b(mailto|tel|sms|callto|xmpp|skype|javascript|data|magnet|geo):/gi;
/** A protocol-relative `//host`, not the `[:]//` written for a scheme just above. */
const PROTOCOL_RELATIVE = /(?<!\[:\])\/\//g;
/**
 * A dot that could separate a host from its top-level domain: right after a label character and
 * right before two more, the first a letter (every TLD starts with one and has at least two
 * characters). Nothing around the host matters: `_evil.example_`, `-evil.example-` and
 * `xevil.example` are all caught, because a messenger's linkifier (or a Markdown renderer that
 * strips `_…_`) can start a link there. "e.g." and "1.5" are left alone; a file name such as
 * `README.md` is not (`.md` is a real TLD), which is the price of having no bypass.
 */
const HOST_DOT = /(?<=[\p{L}\p{N}\p{M}_-])\.(?=\p{L}[\p{L}\p{N}\p{M}-])/gu;
/** Four or more dot-separated digit runs, glued to anything: an IPv4 address (`x_203.0.113.5`). */
const IPV4 = /\d+(?:\.\d+){3,}/g;
/** Characters a messenger may read as the dot of a host name. */
const DOT_LOOKALIKES = /[\u3002\uff0e\uff61]/g;

/**
 * Defang everything a messenger could turn into a link, and so into a link preview: `scheme://`
 * becomes `scheme[:]//`, a `mailto:`-like scheme `mailto[:]`, a protocol-relative `//` `[//]`, and
 * every dot before a possible top-level domain, and every dot of an IPv4 address, `[.]`
 * (`evil.example/c` → `evil[.]example/c`, `_evil.example_` → `_evil[.]example_`). With no host
 * left in the text, the messenger has nothing to auto-link or fetch a preview for.
 */
export function defangLinks(text: string): string {
  return text
    .replace(DOT_LOOKALIKES, ".")
    .replace(URL_SCHEME, "$1[:]//")
    .replace(BARE_SCHEME, "$1[:]")
    .replace(PROTOCOL_RELATIVE, "[//]")
    .replace(HOST_DOT, "[.]")
    .replace(IPV4, (ip) => ip.replace(/\./g, "[.]"));
}

/**
 * Turn model-chosen text into text that is safe to hand to a delivery sink: control and
 * invisible characters become spaces, whitespace collapses, the scrubber runs on the WHOLE text
 * before any cut (a cut first could split a secret and hide it from the scrubber), every link is
 * defanged ({@link defangLinks}), and only then is the result capped at `max` code points (never
 * splitting a surrogate pair). `redact` is the caller's scrubber. Callers bound the input (a report
 * field comes from the last 64 KiB of the final message). `defang` replaces {@link defangLinks} for a sink that shows part of
 * the text where a messenger makes no link.
 */
export function sanitiseNotifyText(raw: string, max: number, redact: (text: string) => string, defang: (text: string) => string = defangLinks): string {
  const clean = raw.replace(CONTROL_AND_INVISIBLE, " ").replace(/\s+/g, " ").trim();
  const scrubbed = defang(redact(clean).replace(CONTROL_AND_INVISIBLE, " ").replace(/\s+/g, " ").trim());
  const points = Array.from(scrubbed);
  return points.length <= max ? scrubbed : `${points.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** Block reason and notify text as the notification will carry them. */
export interface SanitisedReport {
  readonly summary: string;
  readonly blockReason?: string;
  readonly notify?: string;
}

export function sanitiseReport(report: RunReport, redact: (text: string) => string): SanitisedReport {
  return {
    summary: sanitiseNotifyText(report.summary, RUN_REPORT_SUMMARY_MAX, redact),
    ...(report.blockReason !== undefined ? { blockReason: sanitiseNotifyText(report.blockReason, RUN_REPORT_BLOCK_REASON_MAX, redact) } : {}),
    ...(report.notify !== undefined ? { notify: sanitiseNotifyText(report.notify, RUN_REPORT_NOTIFY_MAX, redact) } : {}),
  };
}

/**
 * True when this report clears the schedule's last block key: it is not blocked and asks for
 * nothing. A block that comes back after such a run is a new episode and is notified again.
 */
export function clearsBlock(report: RunReport, clean: SanitisedReport): boolean {
  return !report.blocked && notificationBody(report, clean) === undefined;
}

/** What the operator is told, or `undefined` when the report asks for nothing. */
export function notificationBody(report: RunReport, clean: SanitisedReport): string | undefined {
  if (clean.notify !== undefined && clean.notify.length > 0) return clean.notify;
  if (report.blocked) return clean.blockReason !== undefined && clean.blockReason.length > 0 ? `blocked: ${clean.blockReason}` : "blocked";
  return undefined;
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The key one block is deduplicated on: sha256 of the schedule name and the normalised block
 * reason (for a blocked report) or notify text. The same reason, however the model spaces or
 * cases it, is the same block.
 */
export function blockKeyOf(schedule: string, report: RunReport, clean: SanitisedReport): string {
  const basis =
    report.blocked && clean.blockReason !== undefined && clean.blockReason.length > 0
      ? `block:${normalise(clean.blockReason)}`
      : clean.notify !== undefined && clean.notify.length > 0
        ? `notify:${normalise(clean.notify)}`
        : "block:";
  return createHash("sha256").update(`${schedule}\n${basis}`).digest("hex");
}

export type NotifyDecision =
  | { readonly send: true }
  | { readonly send: false; readonly reason: "duplicate" }
  | { readonly send: false; readonly reason: "rate-limited"; readonly nextAllowedAt: Date };

/**
 * Send only a block that differs from the last one sent for this schedule, and only when the
 * last notification is at least `intervalMinutes` old. `last.blockKey` is absent once a later
 * report cleared it ({@link clearsBlock}); the rate limit still counts from `last.at`. A last time
 * in the future (a clock moved back, or a planted state) counts as "just now".
 */
export function decideNotification(
  last: { readonly blockKey?: string; readonly at: Date } | undefined,
  blockKey: string,
  now: Date,
  intervalMinutes: number,
): NotifyDecision {
  if (last === undefined) return { send: true };
  if (last.blockKey !== undefined && last.blockKey === blockKey) return { send: false, reason: "duplicate" };
  const since = now.getTime() - last.at.getTime();
  const intervalMs = intervalMinutes * 60_000;
  if (since >= intervalMs) return { send: true };
  const base = since < 0 ? now.getTime() : last.at.getTime();
  return { send: false, reason: "rate-limited", nextAllowedAt: new Date(base + intervalMs) };
}
