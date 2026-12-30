// When a task runs: the form's fields to cron and back. What the form cannot say stays a cron expression, so opening and
// saving a task never changes its times.
import { nextCronRuns, parseCron } from "../../../../src/trigger/cron";
import { formatOnceValue, parseOnceValue } from "../../../../src/trigger/once";

export type TimingMode = "daily" | "days" | "once" | "cron";

export interface Timing {
  mode: TimingMode;
  /** 0 = Sunday … 6 = Saturday; used by `days`. */
  days: number[];
  /** Several runs a day, each `every` minutes from the hour `from` until the hour `to`. */
  repeat: boolean;
  time: string;
  every: number;
  /** 0–23. */
  from: number;
  /** 1–24, not included; at or before `from`, the window ends on the next day. */
  to: number;
  cron: string;
  /** The local time of a single run, `2027-01-05T10:00`; used by `once`. */
  at: string;
}

export const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dayName = (day: number): string => DAY_NAMES[day] ?? "";
/** Steps that divide an hour or a day, so the runs keep their distance over midnight. */
export const STEPS = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720] as const;
export const stepLabel = (minutes: number): string => (minutes < 60 ? `${minutes} min` : minutes === 60 ? "1 hour" : `${minutes / 60} hours`);
export const hourLabel = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

export const DEFAULT_TIMING: Timing = { mode: "daily", days: [1, 2, 3, 4, 5], repeat: false, time: "09:00", every: 60, from: 9, to: 18, cron: "0 9 * * *", at: "" };

/** The hours a run starts in: from `from`, one each `every` minutes (or each hour), before `to`. */
function hoursOf({ every, from, to }: Timing): number[] {
  const length = to > from ? to - from : to + 24 - from;
  const step = Math.max(1, every / 60);
  return Array.from({ length: Math.ceil(length / step) }, (_, i) => (from + i * step) % 24);
}

/** Sorted numbers as a cron list, with runs of three or more as ranges. */
function cronList(values: readonly number[]): string {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let end = i;
    while (sorted[end + 1] === sorted[end]! + 1) end++;
    if (end - i >= 2) parts.push(`${sorted[i]}-${sorted[end]}`);
    else for (let k = i; k <= end; k++) parts.push(String(sorted[k]));
    i = end + 1;
  }
  return parts.join(",");
}

/** What keryx is asked for, a cron expression or the time of the one run, or what is missing. */
export function timingToCadence(timing: Timing, now = new Date()): { cadence: string } | { problem: string } {
  if (timing.mode === "cron") {
    const cron = timing.cron.trim().replace(/\s+/g, " ");
    const parsed = parseCron(cron);
    return parsed.ok ? { cadence: cron } : { problem: "Enter five fields: minute, hour, day, month, weekday." };
  }
  if (timing.mode === "once") {
    const at = parseOnceValue(timing.at);
    if (!at) return { problem: "Enter a date and a time." };
    return at.getTime() > now.getTime() ? { cadence: timing.at } : { problem: "This time has passed. Choose a new one." };
  }
  if (timing.mode === "days" && timing.days.length === 0) return { problem: "Choose at least one day." };
  const days = timing.mode === "daily" || timing.days.length === 7 ? "*" : cronList(timing.days);
  if (!timing.repeat) {
    const at = /^(\d{1,2}):(\d{2})/.exec(timing.time);
    if (!at) return { problem: "Enter a time." };
    return { cadence: `${Number(at[2])} ${Number(at[1])} * * ${days}` };
  }
  const hours = hoursOf(timing);
  const hourField = hours.length === 24 ? "*" : cronList(hours);
  return { cadence: `${timing.every < 60 ? `*/${timing.every}` : "0"} ${hourField} * * ${days}` };
}

/** The even step between numbers on a circle of `size`, when there is one; `start` is the first after the largest gap. */
function evenRun(values: readonly number[], size: number): { start: number; step: number; full: boolean } | undefined {
  const gaps = values.map((value, i) => ((values[(i + 1) % values.length]! - value + size) % size) || size);
  const longest = gaps.indexOf(Math.max(...gaps));
  const inner = gaps.filter((_, i) => i !== longest);
  const step = inner[0];
  if (step === undefined || inner.some((gap) => gap !== step)) return undefined;
  const full = gaps[longest] === step;
  return { start: full ? values[0]! : values[(longest + 1) % values.length]!, step, full };
}

/** The form's fields for a cadence. The hours it cannot show exactly open as cron. */
export function timingOf(cron: string): Timing {
  if (parseOnceValue(cron)) return { ...DEFAULT_TIMING, mode: "once", at: cron };
  const asCron: Timing = { ...DEFAULT_TIMING, mode: "cron", cron };
  const parsed = parseCron(cron);
  if (!parsed.ok || parsed.fields.dayRestricted || parsed.fields.months.length !== 12) return asCron;
  const { minutes, hours, weekdays } = parsed.fields;
  const base: Timing = { ...DEFAULT_TIMING, cron, ...(weekdays.length === 7 ? { mode: "daily" as const } : { mode: "days" as const, days: [...weekdays] }) };
  const pad = (n: number) => String(n).padStart(2, "0");
  if (minutes.length === 1 && hours.length === 1) return { ...base, time: `${pad(hours[0]!)}:${pad(minutes[0]!)}` };

  let shown: Timing | undefined;
  if (minutes.length > 1) {
    const every = 60 / minutes.length;
    const window = hours.length === 1 ? { start: hours[0]!, step: 1, full: false } : evenRun(hours, 24);
    if (window?.step === 1) shown = { ...base, repeat: true, every, from: window.start, to: window.full ? 24 : (window.start + hours.length) % 24 || 24 };
  } else {
    const window = evenRun(hours, 24);
    if (window) {
      const end = window.start + hours.length * window.step;
      shown = { ...base, repeat: true, every: window.step * 60, from: window.start, to: window.full && window.start === 0 ? 24 : end % 24 || 24 };
    }
  }
  if (!shown || !(STEPS as readonly number[]).includes(shown.every)) return asCron;
  // Shown only when saving it again gives the same times.
  const back = timingToCadence(shown);
  return "cadence" in back && sameTimes(back.cadence, cron) ? shown : asCron;
}

function sameTimes(a: string, b: string): boolean {
  const [x, y] = [parseCron(a), parseCron(b)];
  if (!x.ok || !y.ok) return false;
  const key = ({ fields: f }: typeof x) => JSON.stringify([f.minutes, f.hours, f.days, f.months, f.weekdays]);
  return key(x) === key(y);
}

function daysPhrase(timing: Timing): string {
  const days = WEEK.filter((day) => timing.days.includes(day));
  if (timing.mode === "daily" || days.length === 7) return "every day";
  if (days.join() === "1,2,3,4,5") return "weekdays";
  if (days.join() === "6,0") return "weekends";
  return days.map(dayName).join(", ");
}

/** "Weekdays at 09:00", "Every 10 min, 09:00–21:00, weekdays"; a pattern the form cannot show is its cron expression. */
export function timingPhrase(cron: string, now = new Date()): string {
  const timing = timingOf(cron);
  if (timing.mode === "cron") return cron;
  if (timing.mode === "once") return `Once: ${momentText(parseOnceValue(timing.at)!, now)}`;
  const days = daysPhrase(timing);
  if (!timing.repeat) return `${days[0]!.toUpperCase()}${days.slice(1)} at ${timing.time}`;
  const allDay = timing.to === timing.from || (timing.from === 0 && timing.to === 24);
  return `Every ${timing.every === 60 ? "hour" : stepLabel(timing.every)}${allDay ? "" : `, ${hourLabel(timing.from)}–${hourLabel(timing.to)}`}, ${days}`;
}

export interface TimingPreview {
  /** Runs on a day the task runs. */
  perDay: number;
  next: Date[];
  /** Minutes between the two closest coming runs. */
  closest: number | undefined;
}

export function timingPreview(cron: string, now: Date): TimingPreview {
  const once = parseOnceValue(cron);
  if (once) return { perDay: 1, next: once.getTime() > now.getTime() ? [once] : [], closest: undefined };
  const parsed = parseCron(cron);
  if (!parsed.ok) return { perDay: 0, next: [], closest: undefined };
  const runs = nextCronRuns(cron, now, 25);
  const gaps = runs.slice(1).map((run, i) => (run.getTime() - runs[i]!.getTime()) / 60_000);
  return { perDay: parsed.fields.minutes.length * parsed.fields.hours.length, next: runs.slice(0, 3), closest: gaps.length ? Math.min(...gaps) : undefined };
}

/** The window passes midnight, so its last hours belong to the next day of the week. */
export function crossesMidnight(timing: Timing): boolean {
  return timing.mode === "days" && timing.repeat && timing.days.length < 7 && timing.to <= timing.from;
}

/** Tomorrow at nine: where a new one-time run starts from. */
export function tomorrowMorning(now = new Date()): string {
  return formatOnceValue(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9));
}

/** Several moments with each day said once: "today, 09:00, 10:00; tomorrow, 09:00". */
export function momentsText(values: readonly Date[], now = new Date()): string {
  let day = "";
  return values.map((value, i) => {
    const [on, time] = momentText(value, now).split(", ") as [string, string];
    const text = on === day ? `, ${time}` : `${i > 0 ? "; " : ""}${on}, ${time}`;
    day = on;
    return text;
  }).join("");
}

/** "today, 09:02", "tomorrow, 09:00", "28 Dec, 10:00". */
export function momentText(value: Date | string, now = new Date()): string {
  const at = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(at.getTime())) return "";
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday"
    : at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(at.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
  return `${day}, ${time}`;
}
