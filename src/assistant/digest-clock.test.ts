// When the daily digest goes out (AV-5.3): once a local day, across restarts, failures and daylight-saving changes.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { MAX_CONFIG_FILE_BYTES } from "../lib/config-dir";
import { FakeBotApi } from "../remote/fake-bot-api";
import { BotApiError } from "../remote/types";
import { setAssistantConfigValue } from "./config-write";
import { createDigestClock, digestDue, digestStatePath, digestWindow, readDigestState, type DigestTick } from "./digest-clock";
import type { DigestWindow } from "./digest-sources";
import { chatSpent } from "./limits.test-helpers";
import { ensureAssistantDir } from "./paths";
import { spendDirPath } from "./spend-ledger";
import { makeDir, TELEGRAM } from "./telegram.test-helpers";

const NEW_YORK = "America/New_York";
const HOUR = 60 * 60_000;

let dir: string;
let api: FakeBotApi;
let now: Date;
let windows: DigestWindow[];
let quiet: boolean;
let problems: string[];
let reported: string[];
let events: string[];

beforeEach(() => {
  dir = makeDir("digest-clock");
  api = new FakeBotApi();
  windows = [];
  events = [];
  quiet = false;
  problems = [];
  reported = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A running assistant's digest step; a second one on the same folder is a restart. */
function start(timeZone = "UTC"): { at(iso: string): Promise<DigestTick> } {
  const clock = createDigestClock({
    dir,
    timeZone,
    now: () => now,
    onEvent: (kind) => events.push(kind),
    read: async (window, known) => {
      windows.push(window);
      reported = [...known];
      return { text: `digest ${window.until.toISOString()}`, quiet, problems };
    },
  });
  return {
    at: (iso) => {
      now = new Date(iso);
      return clock.tick({ bot: api, telegram: TELEGRAM });
    },
  };
}

const sent = (): string[] => api.sent.map((message) => message.text);

test("the errands it is given are in the digest it reads: those at their own limit", async () => {
  const before = process.env["KERYX_ASSISTANT_LIMITS"];
  process.env["KERYX_ASSISTANT_LIMITS"] = "1";
  try {
    const errands = { open: () => [{ id: "e-1", name: "Notes", state: "paused", limitUsd: 2 }], spend: () => ({ usd: 2.1, unpricedCalls: 0, unpricedText: "" }) };
    const clock = createDigestClock({ dir, timeZone: "UTC", now: () => now, errands });
    now = new Date("2026-12-21T20:00:00Z");
    await clock.tick({ bot: api, telegram: TELEGRAM });
    // Something to report, or no digest goes out.
    chatSpent(dir, 0.5, new Date("2026-12-22T08:00:00Z"));
    now = new Date("2026-12-22T09:00:00Z");
    expect(await clock.tick({ bot: api, telegram: TELEGRAM })).toBe("sent");
    expect(sent()[0]).toContain("errand limits: Notes $2.10 of $2.00, at its limit");
  } finally {
    if (before === undefined) delete process.env["KERYX_ASSISTANT_LIMITS"];
    else process.env["KERYX_ASSISTANT_LIMITS"] = before;
  }
});

describe("once a day at the set time", () => {
  test("nothing before 09:00, one digest at 09:00 into the assistant's topic, no second one that day, one the next", async () => {
    const clock = start();
    expect(await clock.at("2026-12-21T20:00:00Z")).toBe("idle");
    expect(await clock.at("2026-12-22T08:59:59Z")).toBe("idle");
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("sent");
    expect(await clock.at("2026-12-22T09:00:01Z")).toBe("idle");
    expect(await clock.at("2026-12-22T23:59:00Z")).toBe("idle");
    expect(await clock.at("2026-12-23T09:00:00Z")).toBe("sent");
    expect(sent()).toHaveLength(2);
    expect(api.sent[0]?.messageThreadId).toBe(api.topics()[0]?.messageThreadId as number);
    expect(api.topics()[0]?.name).toBe(TELEGRAM.topicName);
  });

  test("restarted at 09:05 after today's went out: not sent again", async () => {
    const first = start();
    await first.at("2026-12-21T20:00:00Z");
    await first.at("2026-12-22T09:00:00Z");
    expect(await start().at("2026-12-22T09:05:00Z")).toBe("idle");
    expect(sent()).toHaveLength(1);
  });

  test("off at 09:00 and restarted at 09:05: sent late, once", async () => {
    await start().at("2026-12-21T20:00:00Z");
    const again = start();
    expect(await again.at("2026-12-22T09:05:00Z")).toBe("sent");
    expect(await again.at("2026-12-22T09:06:00Z")).toBe("idle");
    expect(await start().at("2026-12-22T09:07:00Z")).toBe("idle");
    expect(sent()).toHaveLength(1);
  });

  test("installed at noon: this morning's is not caught up, tomorrow's comes", async () => {
    const clock = start();
    expect(await clock.at("2026-12-22T12:00:00Z")).toBe("idle");
    expect(await clock.at("2026-12-22T12:00:01Z")).toBe("idle");
    expect(await start().at("2026-12-22T13:00:00Z")).toBe("idle");
    expect(await clock.at("2026-12-23T09:00:00Z")).toBe("sent");
  });

  test("a quiet day sends nothing and is not looked at again that day", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    quiet = true;
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("quiet");
    quiet = false;
    expect(await clock.at("2026-12-22T10:00:00Z")).toBe("idle");
    expect(sent()).toEqual([]);
    expect(windows).toHaveLength(1);
  });
});

describe("settings, read again on every poll", () => {
  test("digest.time moves it, without a restart", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    expect(setAssistantConfigValue("digest.time", "07:30", dir).ok).toBe(true);
    expect(await clock.at("2026-12-22T07:29:00Z")).toBe("idle");
    expect(await clock.at("2026-12-22T07:30:00Z")).toBe("sent");
    // Moved later on a day it already went out: still once that day.
    setAssistantConfigValue("digest.time", "18:00", dir);
    expect(await clock.at("2026-12-22T18:00:00Z")).toBe("idle");
  });

  test("digest.enabled false sends none; turned on in the afternoon, it does not catch up the morning", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    setAssistantConfigValue("digest.enabled", "false", dir);
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("idle");
    setAssistantConfigValue("digest.enabled", "true", dir);
    expect(await start().at("2026-12-22T15:00:00Z")).toBe("idle");
    expect(await start().at("2026-12-22T15:00:01Z")).toBe("idle");
    expect(await start().at("2026-12-23T09:00:00Z")).toBe("sent");
  });
});

describe("a send that fails", () => {
  test("the network down at 09:00: tried again after a pause, sent once", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    api.setDown(true);
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("retry");
    api.setDown(false);
    expect(await clock.at("2026-12-22T09:00:30Z")).toBe("idle");
    expect(await clock.at("2026-12-22T09:01:00Z")).toBe("sent");
    expect(await clock.at("2026-12-22T09:05:00Z")).toBe("idle");
    expect(sent()).toHaveLength(1);
    expect(events).toEqual(["digest-failed"]);
  });

  test("a rate limit is waited out for as long as Telegram asks", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    api.rateLimitNext("sendMessage", 600);
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("retry");
    expect(await clock.at("2026-12-22T09:09:59Z")).toBe("idle");
    expect(await clock.at("2026-12-22T09:10:00Z")).toBe("sent");
  });

  test("a text Telegram refuses is given up for the day, and tomorrow's digest covers it", async () => {
    const clock = start();
    await clock.at("2026-12-21T09:30:00Z");
    api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request: refused", { status: 400 }));
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("refused");
    expect(await clock.at("2026-12-22T09:30:00Z")).toBe("idle");
    expect(await clock.at("2026-12-23T09:00:00Z")).toBe("sent");
    expect(events).toEqual(["digest-refused"]);
  });

  test("an assistant that dies in the middle of the send does not send it again after the restart", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    // The message reached Telegram and the process never heard back.
    let reached = false;
    const hanging = createDigestClock({ dir, timeZone: "UTC", now: () => now, read: async () => ({ text: "x", quiet: false, problems: [] }) });
    now = new Date("2026-12-22T09:00:00Z");
    const bot = Object.assign(Object.create(api) as FakeBotApi, {
      sendChatAction: async () => undefined,
      createForumTopic: async () => ({ message_thread_id: 7 }),
      sendMessage: () => {
        reached = true;
        return new Promise<never>(() => undefined);
      },
    });
    void hanging.tick({ bot, telegram: TELEGRAM });
    while (!reached) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(await start().at("2026-12-22T09:05:00Z")).toBe("idle");
    expect(sent()).toEqual([]);
  });

  test("a state that cannot be written sends nothing: without the mark it would repeat on every poll", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    const broken = createDigestClock({
      dir,
      timeZone: "UTC",
      now: () => now,
      read: async () => {
        // The folder is gone between the read and the mark; a file in its place keeps it from being made again.
        rmSync(ensureAssistantDir(dir), { recursive: true });
        writeFileSync(`${dir}/assistant`, "");
        return { text: "x", quiet: false, problems: [] };
      },
    });
    now = new Date("2026-12-22T09:00:00Z");
    expect(await broken.tick({ bot: api, telegram: TELEGRAM })).toBe("retry");
    expect(sent()).toEqual([]);
  });
});

describe("daylight saving (New York)", () => {
  test("in both directions it stays at 09:00 local, once a day, and leaves no hour uncovered", async () => {
    const clock = start(NEW_YORK);
    // Clocks go back on 2026-11-01: 09:00 is 13:00Z the day before and 14:00Z from that day on.
    await clock.at("2026-10-30T20:00:00Z");
    expect(await clock.at("2026-10-31T13:00:00Z")).toBe("sent");
    expect(await clock.at("2026-11-01T13:00:00Z")).toBe("idle");
    expect(await clock.at("2026-11-01T13:59:00Z")).toBe("idle");
    expect(await clock.at("2026-11-01T14:00:00Z")).toBe("sent");
    expect(windows.at(-1)).toEqual({ since: new Date("2026-10-31T13:00:00Z"), until: new Date("2026-11-01T14:00:00Z") });
    expect(windows.at(-1)!.until.getTime() - windows.at(-1)!.since.getTime()).toBe(25 * HOUR);

    // Clocks go forward on 2027-03-14: 09:00 is 14:00Z the day before and 13:00Z from that day on.
    expect(await clock.at("2027-03-13T14:00:00Z")).toBe("sent");
    expect(await clock.at("2027-03-14T12:59:00Z")).toBe("idle");
    expect(await clock.at("2027-03-14T13:00:00Z")).toBe("sent");
    expect(await clock.at("2027-03-14T14:00:00Z")).toBe("idle");
  });

  test("a time the change skips goes out right after the gap, and one it repeats goes out once", async () => {
    const clock = start(NEW_YORK);
    await clock.at("2026-10-31T20:00:00Z");
    setAssistantConfigValue("digest.time", "01:30", dir);
    expect(await clock.at("2026-11-01T05:30:00Z")).toBe("sent"); // 01:30 EDT
    expect(await clock.at("2026-11-01T06:30:00Z")).toBe("idle"); // 01:30 EST, the second one
    expect(await start(NEW_YORK).at("2026-11-01T06:31:00Z")).toBe("idle");

    setAssistantConfigValue("digest.time", "02:30", dir);
    await clock.at("2027-03-13T07:30:00Z");
    expect(await clock.at("2027-03-14T06:59:00Z")).toBe("idle"); // 01:59 EST
    expect(await clock.at("2027-03-14T07:00:00Z")).toBe("sent"); // 03:00 EDT: 02:30 did not exist
    expect(await clock.at("2027-03-14T07:30:00Z")).toBe("idle");
  });
});

describe("the window and the state", () => {
  test("starts where the last digest ended, 24 hours without one, a week at most", () => {
    const at = new Date("2026-12-22T09:00:00Z");
    const from = "2026-01-01T00:00:00Z";
    expect(digestWindow(undefined, at).since.toISOString()).toBe("2026-12-21T09:00:00.000Z");
    expect(digestWindow({ from, until: "2026-12-19T14:00:00Z" }, at).since.toISOString()).toBe("2026-12-19T14:00:00.000Z");
    expect(digestWindow({ from, until: "2026-06-01T09:00:00Z" }, at).since.toISOString()).toBe("2026-12-15T09:00:00.000Z");
    // A clock that was moved back.
    expect(digestWindow({ from, until: "2027-01-01T09:00:00Z" }, at).since.toISOString()).toBe("2026-12-21T09:00:00.000Z");
  });

  test("a day the traveller already had is not repeated further west", () => {
    expect(digestDue({ from: "2026-12-01T00:00:00Z", day: "2026-12-23" }, "09:00", new Date("2026-12-23T04:00:00Z"), NEW_YORK)).toBe(false);
  });

  test("what a digest named is remembered across restarts: damage for good, a missing source while it is missing", async () => {
    await start().at("2026-12-21T20:00:00Z");
    problems = ["damage:a", "missing:b"];
    expect(await start().at("2026-12-22T09:00:00Z")).toBe("sent");
    problems = [];
    quiet = true;
    expect(await start().at("2026-12-23T09:00:00Z")).toBe("quiet");
    expect(reported).toEqual(["damage:a", "missing:b"]);
    await start().at("2026-12-24T09:00:00Z");
    expect(reported).toEqual(["damage:a"]);
  });

  test("one cut line in the spend ledger makes one digest, not one on each quiet day", async () => {
    mkdirSync(spendDirPath(dir), { recursive: true, mode: 0o700 });
    writeFileSync(`${spendDirPath(dir)}/2026-12-22.jsonl`, '{"v":1,"at":"20', { mode: 0o600 });
    const clock = createDigestClock({ dir, timeZone: "UTC", now: () => now });
    const at = (iso: string): Promise<DigestTick> => {
      now = new Date(iso);
      return clock.tick({ bot: api, telegram: TELEGRAM });
    };
    await at("2026-12-21T20:00:00Z");
    expect(await at("2026-12-22T12:00:00Z")).toBe("sent");
    // The next window starts on the damaged day too.
    expect(await at("2026-12-23T12:00:00Z")).toBe("quiet");
    expect(sent()).toHaveLength(1);
  });

  test("a digest that did not go out has named nothing", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    problems = ["damage:a"];
    api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request: refused", { status: 400 }));
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("refused");
    expect(await clock.at("2026-12-23T09:00:00Z")).toBe("sent");
    expect(reported).toEqual([]);
  });

  test("a clock that ran ahead does not silence the digest until that date", async () => {
    await start().at("2026-12-21T20:00:00Z");
    expect(await start().at("2030-01-01T09:00:00Z")).toBe("sent");
    // Set right again: counting starts now, so today is not sent twice, and tomorrow's comes.
    expect(await start().at("2026-12-22T10:00:00Z")).toBe("idle");
    expect(events).toEqual(["digest-state-reset"]);
    expect(await start().at("2026-12-22T10:00:01Z")).toBe("idle");
    expect(await start().at("2026-12-23T09:00:00Z")).toBe("sent");
  });

  test("first started under a clock that ran ahead: counting starts when it is set right", async () => {
    await start().at("2030-01-01T12:00:00Z");
    expect(await start().at("2026-12-22T10:00:00Z")).toBe("idle");
    expect(await start().at("2026-12-23T09:00:00Z")).toBe("sent");
  });

  test("a retry is not held until the time a wrong clock once showed", async () => {
    const clock = start();
    await clock.at("2026-12-21T20:00:00Z");
    api.setDown(true);
    expect(await clock.at("2026-12-23T09:00:00Z")).toBe("retry");
    api.setDown(false);
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("sent");
  });

  test("a state file that cannot be read now is kept and tried again, not taken for a first start", async () => {
    await start().at("2026-12-21T20:00:00Z");
    const file = digestStatePath(dir);
    const text = readFileSync(file, "utf8");
    // Past the read bound: there, not readable, and a write would replace it.
    writeFileSync(file, " ".repeat(MAX_CONFIG_FILE_BYTES + 1), { mode: 0o600 });
    const clock = start();
    expect(await clock.at("2026-12-22T09:00:00Z")).toBe("retry");
    expect(events).toEqual(["digest-failed"]);
    expect(statSync(file).size).toBe(MAX_CONFIG_FILE_BYTES + 1);
    writeFileSync(file, text, { mode: 0o600 });
    expect(await clock.at("2026-12-22T09:01:00Z")).toBe("sent");
  });

  test("one step at a time, and a stop drops a read that hangs", async () => {
    await start().at("2026-12-21T20:00:00Z");
    now = new Date("2026-12-22T09:00:00Z");
    const stop = new AbortController();
    let reads = 0;
    const clock = createDigestClock({ dir, timeZone: "UTC", now: () => now, signal: stop.signal, read: () => { reads += 1; return new Promise(() => undefined); } });
    const first = clock.tick({ bot: api, telegram: TELEGRAM });
    expect(await clock.tick({ bot: api, telegram: TELEGRAM })).toBe("idle");
    expect(reads).toBe(1);
    stop.abort();
    await clock.settle(5_000);
    expect(await first).toBe("idle");
    // Nothing was marked, so the next run sends it.
    expect(await start().at("2026-12-22T09:05:00Z")).toBe("sent");
  });

  test("a damaged state file starts counting afresh instead of sending again", async () => {
    await start().at("2026-12-21T20:00:00Z");
    for (const text of ["{", "null", "[]", '{"day":"2026-12-22"}']) {
      writeFileSync(digestStatePath(dir), text, { mode: 0o600 });
      expect(readDigestState(dir)).toBeUndefined();
      events = [];
      expect(await start().at("2026-12-22T09:05:00Z")).toBe("idle");
      expect(events).toEqual(["digest-state-reset"]);
    }
    expect(existsSync(digestStatePath(dir))).toBe(true);
    expect(sent()).toEqual([]);
  });
});
