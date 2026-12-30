// One-time schedules: the phrase, the cron it becomes, and where it stands before and after its time.

import { describe, expect, test } from "bun:test";
import type { TriggerFire } from "./config";
import { localTime, nextFireRuns, onceCron, onceIsDue, oncePassedReason, onceState, parseOnce, parseOnceValue } from "./once";

// A Wednesday.
const NOW = new Date(2026, 11, 30, 9, 0, 20);

function once(text: string, now = NOW): string {
  const parsed = parseOnce(text, now);
  if (parsed === undefined) return "not one time";
  return parsed.ok ? parsed.once : `refused: ${parsed.reason}`;
}

describe("parseOnce", () => {
  const cases: [string, string][] = [
    ["tomorrow at 10:00", "2026-12-31T10:00"],
    ["Tomorrow 7", "2026-12-31T07:00"],
    ["today at 18:30", "2026-12-30T18:30"],
    ["once at 08:00", "2026-12-31T08:00"],
    ["once at 11:00", "2026-12-30T11:00"],
    ["next friday at 10:00", "2027-01-01T10:00"],
    ["next wednesday at 23:00", "2027-01-06T23:00"],
    ["once on friday at 10:00", "2027-01-01T10:00"],
    ["2027-01-05 10:00", "2027-01-05T10:00"],
    ["2027-01-05T10:00", "2027-01-05T10:00"],
    ["in 3 days", "2027-01-02T09:01"],
    // Rounded up to the minute: never earlier than asked.
    ["in 5 minutes", "2026-12-30T09:06"],
    ["in an hour", "2026-12-30T10:01"],
  ];
  for (const [text, value] of cases) test(`"${text}" is ${value}`, () => expect(once(text)).toBe(value));

  for (const text of ["friday at 10:00", "every 4 hours", "daily at 10:00", "weekdays at 10:00", "0 10 * * *", "10:00"]) {
    test(`"${text}" stays a repeating cadence`, () => expect(once(text)).toBe("not one time"));
  }

  test("a time that passed, does not exist or is over a year ahead is refused with the reason", () => {
    expect(once("today at 08:00")).toContain("has already passed");
    expect(once("2026-12-30 09:00")).toContain("has already passed");
    expect(once("2027-02-30 10:00")).toContain("not a time on this machine's clock");
    expect(once("tomorrow at 25:00")).toContain("00:00-23:59");
    expect(once("2028-01-05 10:00")).toContain("more than a year ahead");
    expect(once("in 0 minutes")).toContain("at least 1");
    expect(once("once in a while")).toContain("does not name one time");
  });

  test("the cron names the one minute", () => {
    expect(onceCron("2027-01-05T10:00")).toBe("0 10 5 1 *");
    expect(onceCron("5 Jan")).toBeUndefined();
    expect(parseOnceValue("2027-13-01T10:00")).toBeUndefined();
  });
});

describe("a one-time schedule through its life", () => {
  const fire: Extract<TriggerFire, { kind: "schedule" }> = { kind: "schedule", cron: "0 10 5 1 *", once: "2027-01-05T10:00" };
  const at = (day: number, hour: number): Date => new Date(2027, 0, day, hour, 0, 5);

  test("the time of a run is written on this machine's clock", () => {
    expect(localTime(new Date(2027, 0, 5, 9, 0))).toBe("2027-01-05 09:00");
  });

  test("it has one next run, and none a year later", () => {
    expect(nextFireRuns(fire, NOW, 3)).toEqual([new Date(2027, 0, 5, 10, 0)]);
    expect(nextFireRuns(fire, at(5, 10), 3)).toEqual([]);
    expect(nextFireRuns({ kind: "schedule", cron: "0 10 5 1 *" }, at(5, 10), 1)).toEqual([new Date(2028, 0, 5, 10, 0)]);
  });

  test("it may start up to seven days late, and never later", () => {
    expect(onceIsDue(fire, at(5, 9))).toBe(false);
    expect(onceIsDue(fire, at(5, 10))).toBe(true);
    expect(oncePassedReason(fire, at(11, 10))).toBeUndefined();
    expect(oncePassedReason(fire, at(13, 10))).toContain("2027-01-05 10:00");
    expect(oncePassedReason({ kind: "schedule", cron: "0 10 5 1 *" }, at(13, 10))).toBeUndefined();
  });

  test("waiting, due, done, missed", () => {
    const value = fire.once!;
    expect(onceState(value, undefined, NOW)).toBe("waiting");
    expect(onceState(value, undefined, at(6, 10))).toBe("due");
    // A trial run before the time does not count.
    expect(onceState(value, at(4, 10).toISOString(), at(6, 10))).toBe("due");
    expect(onceState(value, at(5, 11).toISOString(), at(20, 10))).toBe("done");
    expect(onceState(value, undefined, at(20, 10))).toBe("missed");
  });
});
