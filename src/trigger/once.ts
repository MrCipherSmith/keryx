// One-time schedules: "tomorrow at 10:00", "in 2 hours", "2027-01-05 10:00".
//
// The OS schedulers keryx installs into know only repeating calendars. A one-time schedule is
// therefore stored as the cron expression of its one minute (`0 10 5 1 *`) plus `once`, the local
// wall time it stands for (`2027-01-05T10:00`). The cron makes the timer; `once` carries the year
// that a cron expression cannot, so:
//
//   - every reader of "when does it run next" goes through {@link nextFireRuns}, which answers the
//     one time and then nothing, never the same date next year;
//   - the timer is removed after the run (`finishOneTimeSchedule`, `./schedules.ts`), and a run that
//     starts more than {@link ONCE_LATE_LIMIT_DAYS} days late is refused ({@link oncePassedReason}),
//     so a timer that could not be removed never repeats the task a year later.
//
// `once` is wall time without a zone, exactly like the cron beside it: both are read in the
// machine's own time zone.
//
// Pure: no I/O, no clock unless one is passed.

import type { TriggerFire } from "./config";
import { nextCronRuns } from "./cron";

/** A one-time run may start this late (the machine was off or asleep), and no later. */
export const ONCE_LATE_LIMIT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const SHAPE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export const ONCE_HINT = '"tomorrow at HH:MM", "today at HH:MM", "in N minutes|hours|days", "next friday at HH:MM" or "YYYY-MM-DD HH:MM"';

const pad = (n: number): string => String(n).padStart(2, "0");

/** `2027-01-05T10:00` as a local time, or `undefined` when it is not a real date and time. */
export function parseOnceValue(value: string): Date | undefined {
  const m = SHAPE.exec(value);
  if (m === null) return undefined;
  const [year, month, day, hour, minute] = m.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(year, month - 1, day, hour, minute);
  // A rolled-over date (31 February) and a wall time a clock change skips both read back differently.
  return formatOnceValue(at) === value ? at : undefined;
}

export function formatOnceValue(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The cron expression of the one minute `value` names, or `undefined` for a malformed value. Needs no time zone. */
export function onceCron(value: string): string | undefined {
  const m = SHAPE.exec(value);
  return m === null ? undefined : `${Number(m[5])} ${Number(m[4])} ${Number(m[3])} ${Number(m[2])} *`;
}

/** `2027-01-05 10:00`: how a one-time run is written everywhere. */
export function describeOnce(value: string): string {
  return value.replace("T", " ");
}

/** `2027-01-05 10:00`, on this machine's clock: how a run's time is written for a person. */
export function localTime(at: Date): string {
  return describeOnce(formatOnceValue(at));
}

export type OnceParse =
  | { readonly ok: true; readonly once: string; readonly cron: string; readonly phrase: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Read a one-time phrase, or `undefined` when the text does not name one time (the caller then reads
 * it as a repeating cadence). "friday at 10:00" stays a weekly cadence: one Friday is "next friday at
 * 10:00", or any phrase with "once" in front.
 */
export function parseOnce(text: string, now: Date): OnceParse | undefined {
  const phrase = text.trim();
  const lower = phrase.toLowerCase().replace(/\s+/g, " ");
  const explicit = /^once(?:,| at| on)? /.exec(lower);
  const body = explicit === null ? lower : lower.replace(/^once,? /, "");

  const relative = /^in (\d{1,4}|an?|one) ?(m|min|mins|minutes?|h|hr|hrs|hours?|days?)$/.exec(body);
  if (relative !== null) {
    const n = /^\d/.test(relative[1]!) ? Number(relative[1]) : 1;
    const unit = relative[2]!;
    if (n < 1) return { ok: false, reason: `"${phrase}": the wait must be at least 1` };
    let at: Date;
    if (unit.startsWith("d")) {
      at = new Date(now.getTime());
      at.setDate(at.getDate() + n);
    } else {
      at = new Date(now.getTime() + n * (unit.startsWith("m") ? 60_000 : 60 * 60_000));
    }
    // Timers have minute precision: round up, so "in 5 minutes" is never less than five.
    if (at.getSeconds() > 0 || at.getMilliseconds() > 0) at.setMinutes(at.getMinutes() + 1, 0, 0);
    return check(formatOnceValue(at), phrase, now);
  }

  const iso = /^(?:on )?(\d{4}-\d{2}-\d{2})(?:t| at | )(\d{1,2}):(\d{2})$/.exec(body);
  if (iso !== null) return check(`${iso[1]}T${pad(Number(iso[2]))}:${iso[3]}`, phrase, now);

  const named = /^(?:on )?(today|tomorrow|(?:next )?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday))(?: at)? (\d{1,2})(?::(\d{2}))?$/.exec(body);
  const bare = /^(?:at )?(\d{1,2}):(\d{2})$/.exec(body);
  if (named === null && (bare === null || explicit === null)) {
    if (explicit !== null) return { ok: false, reason: `"${phrase}" does not name one time: use ${ONCE_HINT}` };
    return undefined;
  }
  const word = named?.[1];
  const weekday = word === undefined ? -1 : WEEKDAYS.indexOf(word.replace("next ", ""));
  if (weekday >= 0 && explicit === null && !word!.startsWith("next ")) return undefined;
  const hour = Number(named?.[2] ?? bare?.[1]);
  const minute = Number((named === null ? bare?.[2] : named[3]) ?? 0);
  if (hour > 23 || minute > 59) return { ok: false, reason: `"${phrase}": the time must be HH:MM, 00:00-23:59` };
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (word === "tomorrow") day.setDate(day.getDate() + 1);
  // The coming one, never today: "next friday" said on a Friday is a week away.
  else if (weekday >= 0) day.setDate(day.getDate() + (((weekday - day.getDay() + 6) % 7) + 1));
  const value = `${formatOnceValue(day).slice(0, 10)}T${pad(hour)}:${pad(minute)}`;
  // "once at 08:00" said at 09:00 means tomorrow's 08:00; "today at 08:00" is a mistake and is refused.
  if (word === undefined && (parseOnceValue(value)?.getTime() ?? 0) <= now.getTime()) {
    day.setDate(day.getDate() + 1);
    return check(`${formatOnceValue(day).slice(0, 10)}T${pad(hour)}:${pad(minute)}`, phrase, now);
  }
  return check(value, phrase, now);
}

function check(once: string, phrase: string, now: Date): OnceParse {
  const at = parseOnceValue(once);
  const cron = onceCron(once);
  if (at === undefined || cron === undefined) return { ok: false, reason: `"${phrase}": ${describeOnce(once)} is not a time on this machine's clock` };
  if (at.getTime() <= now.getTime()) return { ok: false, reason: `"${phrase}": ${describeOnce(once)} has already passed` };
  // The timer's calendar has no year, so a later date would fire a year early.
  if (at.getTime() - now.getTime() > 364 * DAY_MS) return { ok: false, reason: `"${phrase}": ${describeOnce(once)} is more than a year ahead` };
  return { ok: true, once, cron, phrase };
}

type ScheduleFire = Extract<TriggerFire, { kind: "schedule" }>;

/** The next run times of what fires an entry: a repeating cron's, or a one-time schedule's one time until it passes. */
export function nextFireRuns(fire: TriggerFire, now: Date, count: number): Date[] {
  if (fire.kind !== "schedule") return [];
  if (fire.once === undefined) return nextCronRuns(fire.cron, now, count);
  const at = parseOnceValue(fire.once);
  return at !== undefined && at.getTime() > now.getTime() && count > 0 ? [at] : [];
}

/** Is this a one-time schedule whose time has come (so a run started now is the one it was made for)? */
export function onceIsDue(fire: ScheduleFire, now: Date): boolean {
  const at = fire.once === undefined ? undefined : parseOnceValue(fire.once);
  return at !== undefined && at.getTime() <= now.getTime();
}

/** Why a one-time schedule may not run any more, or `undefined` when it may. */
export function oncePassedReason(fire: ScheduleFire, now: Date): string | undefined {
  if (fire.once === undefined || !onceIsDue(fire, now)) return undefined;
  const at = parseOnceValue(fire.once)!;
  if (now.getTime() - at.getTime() <= ONCE_LATE_LIMIT_DAYS * DAY_MS) return undefined;
  return `it was a one-time run for ${describeOnce(fire.once)}, more than ${ONCE_LATE_LIMIT_DAYS} days ago`;
}

export type OnceState = "waiting" | "due" | "done" | "missed";

/** Where a one-time schedule stands. `lastRunAt` is its newest run record's time, when it has one. */
export function onceState(once: string, lastRunAt: string | undefined, now: Date): OnceState {
  const at = parseOnceValue(once);
  if (at === undefined || at.getTime() > now.getTime()) return "waiting";
  if (lastRunAt !== undefined && Date.parse(lastRunAt) >= at.getTime()) return "done";
  return now.getTime() - at.getTime() <= ONCE_LATE_LIMIT_DAYS * DAY_MS ? "due" : "missed";
}
