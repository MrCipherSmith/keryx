import { describe, expect, test } from "bun:test";
import { DEFAULT_TIMING, crossesMidnight, momentText, momentsText, timingOf, timingPhrase, timingPreview, timingToCadence, tomorrowMorning, type Timing } from "./timing";

const cronOf = (part: Partial<Timing>) => timingToCadence({ ...DEFAULT_TIMING, ...part });

describe("the form to cron", () => {
  test("one time, chosen days, windows and steps", () => {
    expect(cronOf({ time: "09:05" })).toEqual({ cadence: "5 9 * * *" });
    expect(cronOf({ mode: "days", time: "10:00", days: [1] })).toEqual({ cadence: "0 10 * * 1" });
    expect(cronOf({ mode: "days", repeat: true, every: 10, from: 9, to: 21 })).toEqual({ cadence: "*/10 9-20 * * 1-5" });
    expect(cronOf({ repeat: true, every: 120, from: 9, to: 18 })).toEqual({ cadence: "0 9,11,13,15,17 * * *" });
    expect(cronOf({ repeat: true, every: 30, from: 0, to: 24 })).toEqual({ cadence: "*/30 * * * *" });
    expect(cronOf({ repeat: true, every: 60, from: 22, to: 3 })).toEqual({ cadence: "0 0-2,22,23 * * *" });
  });

  test("says what is missing", () => {
    expect(cronOf({ mode: "days", days: [] })).toEqual({ problem: "Choose at least one day." });
    expect(cronOf({ time: "" })).toEqual({ problem: "Enter a time." });
    expect("problem" in cronOf({ mode: "cron", cron: "every day" })).toBe(true);
  });
});

describe("cron to the form", () => {
  // Opening a task and saving it must not move its runs, whatever wrote the expression.
  for (const cron of [
    "0 9 * * *", "5 9 * * 1-5", "*/10 9-20 * * 1-5", "*/30 * * * *", "0 * * * *", "0 */4 * * *", "0 22-23,0-5 * * *", "*/15 23 * * 6,0",
    "0 9,11,13,15,17 * * *", "0 1,7,13,19 * * *", "7 */2 * * *", "0 9 1 * *", "0 9,10,14 * * *", "*/7 * * * *", "0 9 * 1 *", "*/10 8,12 * * *", "0,30 9 * * *", "0 0,12 * * *",
  ]) test(`${cron} keeps its times`, () => {
    const back = timingToCadence(timingOf(cron));
    if (!("cadence" in back)) throw new Error(back.problem);
    const from = new Date(2026, 0, 1);
    expect(timingPreview(back.cadence, from)).toEqual(timingPreview(cron, from));
  });

  test("a pattern the form cannot show opens as cron", () => {
    for (const cron of ["0 9 1 * *", "7 */2 * * *", "0 9,10,14 * * *", "*/7 * * * *", "not cron"]) expect(timingOf(cron)).toMatchObject({ mode: "cron", cron });
  });

  test("phrases", () => {
    expect(timingPhrase("0 9 * * 1-5")).toBe("Weekdays at 09:00");
    expect(timingPhrase("0 10 * * 1")).toBe("Mon at 10:00");
    expect(timingPhrase("0 2 * * *")).toBe("Every day at 02:00");
    expect(timingPhrase("*/10 9-20 * * *")).toBe("Every 10 min, 09:00–21:00, every day");
    expect(timingPhrase("0 */4 * * *")).toBe("Every 4 hours, every day");
    expect(timingPhrase("0 9 1 * *")).toBe("0 9 1 * *");
  });
});

test("one run on a date", () => {
  const now = new Date(2026, 11, 30, 12, 0);
  const at = "2027-01-05T10:00";
  expect(timingOf(at)).toMatchObject({ mode: "once", at });
  expect(timingToCadence(timingOf(at), now)).toEqual({ cadence: at });
  expect(timingToCadence(timingOf(at), new Date(2027, 0, 6))).toEqual({ problem: "This time has passed. Choose a new one." });
  expect("problem" in timingToCadence({ ...DEFAULT_TIMING, mode: "once" }, now)).toBe(true);
  expect(timingPhrase(at, now)).toBe("Once: 5 Jan 2027, 10:00");
  expect(timingPreview(at, now)).toEqual({ perDay: 1, next: [new Date(2027, 0, 5, 10)], closest: undefined });
  expect(tomorrowMorning(now)).toBe("2026-12-31T09:00");
});

test("the preview counts a day's runs and finds the closest two", () => {
  const preview = timingPreview("*/10 9-20 * * *", new Date(2026, 11, 30, 20, 45));
  expect(preview.perDay).toBe(72);
  expect(preview.next[0]).toEqual(new Date(2026, 11, 30, 20, 50));
  expect(preview.next[1]).toEqual(new Date(2026, 11, 31, 9, 0));
  expect(preview.closest).toBe(10);
});

test("only a window over midnight on chosen days needs the note", () => {
  expect(crossesMidnight({ ...DEFAULT_TIMING, mode: "days", repeat: true, from: 22, to: 6 })).toBe(true);
  expect(crossesMidnight({ ...DEFAULT_TIMING, mode: "daily", repeat: true, from: 22, to: 6 })).toBe(false);
});

test("a list of moments says each day once", () => {
  const now = new Date(2026, 11, 30, 12, 0);
  expect(momentsText([new Date(2026, 11, 30, 20, 40), new Date(2026, 11, 30, 20, 50), new Date(2026, 11, 31, 9, 0)], now)).toBe("today, 20:40, 20:50; tomorrow, 09:00");
});

test("moments are said by the day", () => {
  const now = new Date(2026, 11, 30, 12, 0);
  expect(momentText(new Date(2026, 11, 30, 9, 2), now)).toBe("today, 09:02");
  expect(momentText(new Date(2026, 11, 31, 9, 0), now)).toBe("tomorrow, 09:00");
  expect(momentText(new Date(2026, 11, 27, 2, 11), now)).toBe("27 Dec, 02:11");
  expect(momentText(new Date(2027, 0, 4, 10, 0), now)).toBe("4 Jan 2027, 10:00");
});
