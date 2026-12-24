// The errands on disk and what the assistant process does with them (AV-6.4, ADR-0006 S4): one report per errand across
// restarts, failed posts, rate limits and a disk that refuses the mark; one idle card per idle stretch; one bad file
// named and blocking nothing; the spend of an errand's own calls.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createAcpSpend } from "../acp/spend-tap";
import { FakeBotApi } from "../remote/fake-bot-api";
import { until } from "../remote/remote.test-helpers";
import { BotApiError } from "../remote/types";
import { redactSensitiveText } from "../security/service";
import { createCallbackHandler } from "./callbacks";
import { listIncoming } from "./chat-mailbox";
import { saveAssistantTelegramConfig } from "./config-write";
import { createErrandPublisher, ERRAND_IDLE_MS, type ErrandMarks } from "./errand-publisher";
import {
  checkErrand,
  type Errand,
  ERRAND_GOAL_MAX,
  ERRAND_NAME_MAX,
  ERRAND_SUMMARY_MAX,
  ERRAND_TAKES_MAX,
  errandOfCard,
  errandSpend,
  errandTakesWork,
  finishErrand,
  limitErrand,
  linkErrandSend,
  linkErrandTurn,
  markReportSent,
  markTries,
  noteErrand,
  pauseErrand,
  readErrand,
  readErrands,
  saveIdleMessage,
  settleErrandSend,
  startErrand,
  startLimit,
} from "./errands";
import { setErrandLimit } from "./limits-write";
import { assistantErrandsDir, assistantErrandsJournalPath, assistantLimitsPath } from "./paths";
import { runAssistant } from "./process";
import { fileRequestStore, RequestRegistry } from "./request-registry";
import { localDay, type SpendLine } from "./spend-ledger";
import { cardsSent, DEADLINE_MS, makeDir, press, stubProvider, T0, TELEGRAM } from "./telegram.test-helpers";

const ALPHA = "/work/alpha";
let dir: string;
let api: FakeBotApi;
let clock: number;

beforeEach(() => {
  dir = makeDir("errands");
  api = new FakeBotApi();
  clock = T0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const deps = () => ({ dir, dataDir: dir, env: { KERYX_ASSISTANT_LIMITS: "0", KERYX_SPEND_LEDGER: "0" } as Record<string, string>, now: () => new Date(clock) });

function started(name = "Release notes", goal = "Write the notes for 1.2", limitUsd?: number): Errand {
  const result = startErrand({ name, goal, limitUsd, createdFrom: { surface: "telegram", requestId: "req-1" } }, deps());
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
function get(id: string): Errand {
  const read = readErrand(id, dir);
  if (!read.ok) throw new Error(read.error);
  return read.value;
}
const link = (id: string, sessionId = "alpha-s1", requestId = "acp-agent-1") =>
  linkErrandSend(id, { sessionId, project: ALPHA, chatSession: "chat-1", at: new Date(clock).toISOString(), send: { requestId, task: "write the notes" } }, deps());
const finish = (id: string, summary = "The notes are written.") => finishErrand(id, { outcome: "done", summary, by: "assistant" }, deps());

/** What a process that starts now holds: a registry read from the journal and a publisher with no memory. */
function processNow(marks?: ErrandMarks) {
  const registry = RequestRegistry.load(fileRequestStore(dir), { now: () => new Date(clock) }).registry;
  const publisher = createErrandPublisher(marks);
  const events: string[] = [];
  return { registry, events, flush: () => publisher.flush({ bot: api, telegram: TELEGRAM, registry, errands: deps(), onEvent: (kind, detail) => void events.push(`${kind}: ${detail}`) }) };
}

describe("the record", () => {
  test("starting writes one owner-only file and a journal line, with the text as given", () => {
    const errand = started();
    expect(readErrands(dir)).toEqual({ errands: [errand], problems: [] });
    expect(errand).toMatchObject({ state: "active", name: "Release notes", goal: "Write the notes for 1.2", createdFrom: { surface: "telegram", requestId: "req-1" } });
    expect(statSync(path.join(assistantErrandsDir(dir), `${errand.id}.json`)).mode & 0o777).toBe(0o600);
    const lines = readFileSync(assistantErrandsJournalPath(dir), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toMatchObject([{ v: 1, id: errand.id, event: "started", goal: errand.goal }]);
    // The id is shown on cards and passed through the relay: no redactor may read it as a number to hide.
    for (let i = 0; i < 50; i += 1) {
      const { id } = started();
      expect(redactSensitiveText(id)).toBe(id);
    }
  });

  test("a text that a card could not show as it is stored is refused", () => {
    for (const goal of ["", "  ", "two\nlines", "hidden\u202Etext", "x".repeat(ERRAND_GOAL_MAX + 1), "use the key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh"]) {
      expect(checkErrand("Name", goal).ok).toBe(false);
    }
    expect(startErrand({ name: "Name", goal: "two  spaces", createdFrom: {} }, deps()).ok).toBe(false);
    expect(readErrands(dir).errands).toEqual([]);
  });

  test("a damaged errand is named, by file, and the others still load, finish and are reported", async () => {
    const good = started();
    const bad = started("Other", "Something else");
    writeFileSync(path.join(assistantErrandsDir(dir), `${bad.id}.json`), JSON.stringify({ ...bad, links: "gone" }));
    writeFileSync(path.join(assistantErrandsDir(dir), "e-20261214-aaaa.json"), "{ half");
    const { errands, problems } = readErrands(dir);
    expect(errands.map(({ id }) => id)).toEqual([good.id]);
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toContain(`errands/${bad.id}.json is damaged`);
    expect((await finish(good.id)).ok).toBe(true);
    const daemon = processNow();
    await daemon.flush();
    await daemon.flush();
    expect(api.sent).toHaveLength(1);
    expect(daemon.events.filter((event) => event.includes(bad.id))).toHaveLength(1);
    // It is refused, not overwritten.
    expect((await finish(bad.id)).ok).toBe(false);
  });

  test("an ended errand without its report is damaged, not silently finished", () => {
    const { id } = started();
    writeFileSync(path.join(assistantErrandsDir(dir), `${id}.json`), JSON.stringify({ ...get(id), state: "done" }));
    expect(readErrands(dir).problems).toHaveLength(1);
  });

  test("only an active errand takes work; a pause says why and a higher limit opens it again", async () => {
    const { id } = started();
    expect(errandTakesWork(id, dir).ok).toBe(true);
    expect(pauseErrand(id, "its limit is reached", deps()).ok).toBe(true);
    expect(errandTakesWork(id, dir)).toMatchObject({ ok: false, error: `errand ${id} is paused: its limit is reached` });
    expect(pauseErrand(id, "again", deps()).ok).toBe(false);
    expect(limitErrand(id, 5, deps()).ok).toBe(true);
    expect(errandTakesWork(id, dir).ok).toBe(true);
    await finish(id);
    expect(errandTakesWork(id, dir).ok).toBe(false);
    expect(limitErrand(id, 9, deps()).ok).toBe(false);
    expect(get(id).limitUsd).toBe(5);
  });

  test("a card's Raise is one write, never lowers a limit set since, gives none to an errand without one, and changes nothing twice", () => {
    const { id } = started(undefined, undefined, 2);
    const raise = (usd: number) => limitErrand(id, usd, deps(), { atLeast: true });
    pauseErrand(id, "its limit is reached", deps());
    clock += 60_000;
    expect(raise(4)).toMatchObject({ ok: true, value: { state: "active", limitUsd: 4, activityAt: new Date(clock).toISOString() } });
    expect(get(id).paused).toBeUndefined();
    const after = readFileSync(path.join(assistantErrandsDir(dir), `${id}.json`), "utf8");
    clock += 60_000;
    raise(4);
    raise(3);
    expect(readFileSync(path.join(assistantErrandsDir(dir), `${id}.json`), "utf8")).toBe(after);
    expect(readFileSync(assistantErrandsJournalPath(dir), "utf8").match(/"event":"limit"/g)).toHaveLength(1);
    limitErrand(id, undefined, deps());
    raise(8);
    expect(get(id).limitUsd).toBeUndefined();
    // The owner's own word may lower it.
    limitErrand(id, 1, deps());
    expect(get(id).limitUsd).toBe(1);
  });

  test("an errand starts with the owner's limit, only while limits are on; a limit file that cannot be used starts none", () => {
    const on = { ...deps(), env: { KERYX_ASSISTANT_LIMITS: "1" } };
    expect(startLimit(undefined, on)).toEqual({ ok: true, value: undefined });
    expect(setErrandLimit(2, dir).ok).toBe(true);
    expect([startLimit(undefined, on), startLimit(5, on), startLimit(undefined, deps())]).toEqual([{ ok: true, value: 2 }, { ok: true, value: 5 }, { ok: true, value: undefined }]);
    for (const bad of [0, -1, "5", Number.NaN, null]) expect(startLimit(bad, on).ok).toBe(false);
    expect(startLimit(5, deps())).toMatchObject({ ok: false, error: expect.stringContaining("KERYX_ASSISTANT_LIMITS") as string });
    chmodSync(assistantLimitsPath(dir), 0o600);
    expect(startLimit(undefined, on)).toMatchObject({ ok: false, error: expect.stringContaining("limits.json has a write bit set") as string });
  });

  test("a limit in the file that is no amount makes the errand damaged, not unlimited; a file without one has none", () => {
    const { id } = started(undefined, undefined, 2);
    const file = path.join(assistantErrandsDir(dir), `${id}.json`);
    for (const bad of [0, -2, "2", null]) {
      writeFileSync(file, JSON.stringify({ ...get(id), limitUsd: bad }));
      expect(readErrand(id, dir)).toMatchObject({ ok: false, error: expect.stringContaining("is damaged") as string });
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), limitUsd: 2 }));
    }
    const { limitUsd: _limit, ...old } = get(id);
    writeFileSync(file, JSON.stringify(old));
    expect(get(id).limitUsd).toBeUndefined();
  });

  test("a send links the session once; its turn's end clears the send and keeps how it ended", () => {
    const { id } = started();
    link(id);
    clock += 1_000;
    link(id, "alpha-s1", "acp-agent-2");
    expect(get(id).links.sessions).toMatchObject([{ sessionId: "alpha-s1", linkedAt: new Date(T0).toISOString(), chatSession: "chat-1", sends: [{ requestId: "acp-agent-1", task: "write the notes" }, { requestId: "acp-agent-2" }] }]);
    settleErrandSend(id, "acp-agent-1", "answered", deps());
    expect(get(id).links.sessions).toMatchObject([{ sends: [{ requestId: "acp-agent-2" }], last: { status: "answered" } }]);
  });

  test("once a session has replied, what the assistant writes about the errand is marked, whatever its own turn read", async () => {
    const { id } = started();
    link(id);
    noteErrand(id, { text: "sent", outside: false }, deps());
    settleErrandSend(id, "acp-agent-1", "answered", deps());
    noteErrand(id, { text: "it says all is well", outside: false }, deps());
    expect(get(id).notes.map((note) => note.outside)).toEqual([undefined, true]);
    await finish(id);
    expect(get(id).end?.outside).toBe(true);
    // The owner's own words are theirs.
    const own = started();
    link(own.id);
    settleErrandSend(own.id, "acp-agent-1", "answered", deps());
    await finishErrand(own.id, { outcome: "cancelled", summary: "not needed", by: "owner" }, deps());
    expect(get(own.id).end?.outside).toBeUndefined();
  });

  test("a second finish is refused, whoever asks, and changes nothing", async () => {
    const { id } = started();
    expect((await finish(id)).ok).toBe(true);
    const before = get(id);
    for (const by of ["assistant", "owner"] as const) {
      expect(await finishErrand(id, { outcome: "failed", summary: "no", by }, deps())).toEqual({ ok: false, error: `errand ${id} is already done` });
    }
    expect(noteErrand(id, { text: "late", outside: false }, deps()).ok).toBe(false);
    expect(get(id)).toEqual(before);
    // Another process ends it between this one's look and its write: the clock seam is read in between.
    const other = started();
    let raced = false;
    const now = () => {
      if (!raced) {
        raced = true;
        void finish(other.id, "first");
      }
      return new Date(clock);
    };
    expect(await finishErrand(other.id, { outcome: "failed", summary: "second", by: "owner" }, { ...deps(), now })).toMatchObject({ ok: false });
    expect(get(other.id).end).toMatchObject({ outcome: "done", summary: "first" });
  });
});

describe("the report", () => {
  test("one message with the outcome, the summary and the spend, however often and by however many processes it is looked for", async () => {
    const { id } = started();
    link(id);
    await finish(id, "Notes are in docs. <b>See</b> https://evil.example/x");
    const first = processNow();
    await first.flush();
    await first.flush();
    await processNow().flush();
    expect(api.sent).toHaveLength(1);
    const text = api.sent[0]?.text ?? "";
    for (const part of ["Errand done", "Release notes", "Notes are in docs.", "Goal: Write the notes for 1.2", "Sessions: 1 (alpha)", "Spend: not tracked"]) expect(text).toContain(part);
    expect(text).not.toContain("https://");
    expect(text).not.toContain("<b>See</b>");
    expect(text).not.toContain("after reading text from outside");
    expect(get(id).report).toEqual({ state: "sent", messageId: api.sent[0]!.messageId });
  });

  test("a report left pending by a crash is sent once by the next process", async () => {
    const { id } = started();
    await finish(id);
    api.failNext("sendMessage", new BotApiError("network", "sendMessage: unreachable", { notSent: true }), 1);
    await processNow().flush();
    expect(api.sent).toHaveLength(0);
    expect(get(id).report).toEqual({ state: "pending" });
    await processNow().flush();
    await processNow().flush();
    expect(api.sent).toHaveLength(1);
    // Telegram certainly never had the first one.
    expect(api.sent[0]?.text).not.toContain("may be a repeat");
  });

  /** Telegram takes the next message, and its answer is lost. */
  const loseAnswer = (error: Error = new BotApiError("network", "sendMessage: request failed (TimeoutError)")) => {
    const real = api.sendMessage.bind(api);
    api.sendMessage = async (params) => {
      api.sendMessage = real;
      await real(params);
      throw error;
    };
  };

  for (const [what, error] of [["was lost", undefined], ["was a 502", new BotApiError("server", "sendMessage: 502 Bad Gateway", { status: 502 })]] as const) {
    test(`a report whose answer ${what} is sent again and says it may be a repeat, also by the next process`, async () => {
      for (const restart of [false, true]) {
        api = new FakeBotApi();
        const { id } = started();
        await finish(id);
        loseAnswer(error);
        const daemon = processNow();
        await daemon.flush();
        expect(get(id).report?.state).toBe("pending");
        clock += 60_000;
        for (const next of [restart ? processNow() : daemon, processNow()]) await next.flush();
        expect(api.sent.map((message) => message.text.includes("may be a repeat"))).toEqual([false, true]);
        expect(get(id).report?.state).toBe("sent");
      }
    });
  }

  test("a process that dies between the send and the mark leaves word that the next report may be a repeat", async () => {
    const { id } = started();
    await finish(id);
    let onDisk: Errand["report"];
    const real = api.sendMessage.bind(api);
    api.sendMessage = async (params) => {
      onDisk = get(id).report;
      return real(params);
    };
    await processNow({ tries: markTries, sent: () => false, card: saveIdleMessage }).flush();
    expect(onDisk).toEqual({ state: "pending", tried: { times: 1, at: new Date(clock).toISOString() } });
    clock += 60_000;
    await processNow().flush();
    expect(api.sent.map((message) => message.text.includes("may be a repeat"))).toEqual([false, true]);
    // Without that word on disk nothing is sent, and the report stays pending.
    const other = started();
    await finish(other.id);
    const daemon = processNow({ tries: () => false, sent: markReportSent, card: saveIdleMessage });
    await daemon.flush();
    expect(api.sent).toHaveLength(2);
    expect(daemon.events).toEqual([`errand-message-failed: ${other.id}`]);
    expect(get(other.id).report).toEqual({ state: "pending" });
  });

  test("while every answer is lost the report comes a few times a day, not every few minutes, and is never given up", async () => {
    // A process that lives, and one that is started again for every look.
    for (const restarts of [false, true]) {
      api = new FakeBotApi();
      const { id } = started();
      await finish(id);
      const real = api.sendMessage.bind(api);
      api.sendMessage = async (params) => {
        await real(params);
        throw new BotApiError("network", "sendMessage: request failed (TimeoutError)");
      };
      let daemon = processNow();
      const day = async (): Promise<number> => {
        const before = api.sent.length;
        for (let minutes = 0; minutes < 24 * 60; minutes += 5) {
          if (restarts) daemon = processNow();
          await daemon.flush();
          clock += 5 * 60_000;
        }
        return api.sent.length - before;
      };
      expect(await day()).toBeLessThanOrEqual(5);
      for (const count of [await day(), await day()]) {
        expect(count).toBeGreaterThanOrEqual(1);
        expect(count).toBeLessThanOrEqual(2);
      }
      api.sendMessage = real;
      expect(await day()).toBe(1);
      expect(get(id).report?.state).toBe("sent");
      expect(await day()).toBe(0);
    }
  }, 30_000);

  test("a send that certainly failed is not counted as one Telegram may have, and a clock set back holds nothing", async () => {
    const { id } = started();
    await finish(id);
    loseAnswer();
    await processNow().flush();
    const { tried } = get(id).report ?? {};
    clock += 60_000;
    api.failNext("sendMessage", new BotApiError("network", "sendMessage: unreachable", { notSent: true }), 1);
    await processNow().flush();
    expect(get(id).report?.tried).toEqual(tried);
    clock = Date.parse(tried?.at ?? "") - 3_600_000;
    await processNow().flush();
    expect(api.sent).toHaveLength(2);
  });

  test("Telegram asks to wait: nothing is sent before the time it named, and one message after it", async () => {
    await finish(started().id);
    const daemon = processNow();
    api.rateLimitNext("sendMessage", 30);
    await daemon.flush();
    clock += 29_000;
    await daemon.flush();
    expect(api.sent).toHaveLength(0);
    clock += 2_000;
    await daemon.flush();
    await daemon.flush();
    expect(api.sent).toHaveLength(1);
  });

  test("a message Telegram refuses stays pending and holds no other report back", async () => {
    const first = started("First", "One");
    clock += 1;
    const second = started("Second", "Two");
    await finish(first.id);
    await finish(second.id);
    const daemon = processNow();
    api.failNext("sendMessage", new BotApiError("rejected", "sendMessage: 400 Bad Request", { status: 400 }), 1);
    await daemon.flush();
    expect(api.sent.map((message) => message.text.includes("Second"))).toEqual([true]);
    expect(get(first.id).report?.state).toBe("pending");
    clock += 60_000;
    await daemon.flush();
    await daemon.flush();
    expect(api.sent).toHaveLength(2);
  });

  test("a disk that refuses the mark does not send the report again", async () => {
    const { id } = started();
    await finish(id);
    let refuse = true;
    const daemon = processNow({ tries: markTries, sent: (...args) => (refuse ? false : markReportSent(...args)), card: saveIdleMessage });
    await daemon.flush();
    await daemon.flush();
    expect(api.sent).toHaveLength(1);
    expect(get(id).report?.state).toBe("pending");
    refuse = false;
    await daemon.flush();
    expect(api.sent).toHaveLength(1);
    expect(get(id).report?.state).toBe("sent");
  });

  test("the longest report and idle card still fit a Telegram message", async () => {
    const long = (max: number) => "<&> word ".repeat(max).slice(0, max - 1) + "x";
    const { id } = started(long(ERRAND_NAME_MAX), long(ERRAND_GOAL_MAX));
    for (let n = 0; n < 7; n += 1) linkErrandSend(id, { sessionId: `s${n}`, project: `/work/${"p".repeat(250)}${n}`, chatSession: "chat-1", at: new Date(clock).toISOString() }, deps());
    clock += ERRAND_IDLE_MS;
    await processNow().flush();
    expect((await finishErrand(id, { outcome: "failed", summary: long(ERRAND_SUMMARY_MAX), by: "assistant", outside: true }, deps())).ok).toBe(true);
    // A repeat is the longest: it also says it may be one.
    markTries(id, "report", { times: 1, at: new Date(clock - 24 * 60 * 60_000).toISOString() }, deps());
    await processNow().flush();
    expect(api.sent).toHaveLength(2);
    expect(api.sent[1]?.text).toContain("may be a repeat");
    // Telegram counts the text without its tags and entities.
    const shown = api.sent.map(({ text }) => text.replace(/<\/?[a-z]+>/g, "").replace(/&(lt|gt|amp);/g, "x").length);
    for (const length of shown) expect(length).toBeLessThan(4_096);
  });

  test("a summary written after outside text says so", async () => {
    const { id } = started();
    await finishErrand(id, { outcome: "failed", summary: "alpha says it is done", by: "assistant", outside: true }, deps());
    await processNow().flush();
    expect(api.sent[0]?.text).toContain("after reading text from outside");
    expect(api.sent[0]?.text).toContain("Errand failed");
  });

  test("a real assistant process sends a report left pending, once across two starts; with the flag off, none", async () => {
    expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, dir).ok).toBe(true);
    await finish(started().id);
    const reports = () => cardsSent(api).filter((message) => message.text.includes("Errand done"));
    const run = async (flag: string, done: (ticks: number) => boolean) => {
      const stop = new AbortController();
      let ticks = 0;
      const daemon = runAssistant({ dir, bot: api, provider: stubProvider(), pid: 4242, isAlive: () => true, pollMs: 5, telegramTimeoutSec: 1, signal: stop.signal, errands: { env: { KERYX_ASSISTANT_ERRANDS: flag } }, onTick: () => void ticks++ });
      await until(() => done(ticks), "the assistant process");
      stop.abort();
      await daemon.catch(() => undefined);
    };
    await run("0", (ticks) => ticks >= 5);
    expect(reports()).toHaveLength(0);
    await run("1", () => reports().length > 0);
    await run("1", (ticks) => ticks >= 5);
    expect(reports()).toHaveLength(1);
  });
});

describe("the idle card", () => {
  const idleCards = () => api.sent.filter((message) => message.text.includes("Still working on it?"));

  async function idle() {
    const { id } = started();
    link(id);
    clock += ERRAND_IDLE_MS;
    const daemon = processNow();
    await daemon.flush();
    const cardId = get(id).idle?.cardId ?? "";
    const pressed = async (verb: "continue" | "finish" | "cancel", options: { chat?: boolean; fromId?: number; now?: () => Date } = {}) => {
      const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, requests: daemon.registry, deadlineMs: DEADLINE_MS, now: () => clock, errands: { ...deps(), ...(options.now === undefined ? {} : { now: options.now }) }, ...(options.chat === false ? {} : { chatService: true }) });
      await handler.handle([press(api, verb, cardId, options.fromId === undefined ? {} : { fromId: options.fromId })]);
      return api.answeredCallbacks.at(-1)?.text;
    };
    return { id, cardId, daemon, pressed };
  }

  test("nothing before six hours without activity; then one card, across restarts", async () => {
    const { id } = started();
    clock += ERRAND_IDLE_MS - 1;
    await processNow().flush();
    expect(idleCards()).toHaveLength(0);
    clock += 1;
    const daemon = processNow();
    await daemon.flush();
    clock += ERRAND_IDLE_MS * 3;
    await daemon.flush();
    await processNow().flush();
    expect(idleCards()).toHaveLength(1);
    expect((idleCards()[0]?.inlineKeyboard ?? []).flat().map(({ text }) => text)).toEqual(["▶️ Continue", "🏁 Finish", "⏹️ Cancel"]);
    expect(errandOfCard(get(id).idle?.cardId ?? "")).toBe(id);
  });

  test("a card Telegram could not take is posted by a later look, once", async () => {
    const { id } = started();
    clock += ERRAND_IDLE_MS;
    api.failNext("sendMessage", new BotApiError("network", "sendMessage: unreachable", { notSent: true }), 1);
    await processNow().flush();
    expect(idleCards()).toHaveLength(0);
    await processNow().flush();
    await processNow().flush();
    expect(idleCards()).toHaveLength(1);
    // The same card, not a new one for each look.
    expect(get(id).idleCards).toBe(1);
  });

  test("activity after the card closes it, and the next idle stretch is asked about once more", async () => {
    const { id, daemon } = await idle();
    clock += 1;
    noteErrand(id, { text: "alpha answered", outside: false }, deps());
    await daemon.flush();
    expect(api.message(idleCards()[0]!.messageId)?.text).toContain("Closed: the errand went on");
    clock += ERRAND_IDLE_MS;
    await daemon.flush();
    await daemon.flush();
    expect(idleCards()).toHaveLength(2);
  });

  test("Continue keeps the errand, tells the chat in keryx's words, and a second press is refused", async () => {
    const { id, daemon, pressed } = await idle();
    clock += 1;
    expect(await pressed("continue")).toBe("Continuing.");
    expect(await pressed("cancel")).toMatch(/^Already continued in Telegram/);
    expect(get(id).state).toBe("active");
    expect(listIncoming(dir, clock)).toHaveLength(1);
    expect(listIncoming(dir, clock)[0]?.text).toContain(id);
    await daemon.flush();
    await daemon.flush();
    expect(api.message(idleCards()[0]!.messageId)?.inlineKeyboard ?? []).toEqual([]);
    expect(idleCards()).toHaveLength(1);
  });

  for (const [verb, outcome] of [["finish", "done"], ["cancel", "cancelled"]] as const) {
    test(`${verb} ends the errand as the owner's, with one report`, async () => {
      const { id, daemon, pressed } = await idle();
      await pressed(verb);
      expect(get(id)).toMatchObject({ state: outcome, end: { by: "owner", outcome } });
      await daemon.flush();
      await processNow().flush();
      expect(api.sent.filter((message) => message.text.includes(`Errand ${outcome}`))).toHaveLength(1);
    });
  }

  test("a press whose change cannot be written leaves the card open, and the next press works", async () => {
    for (const verb of ["finish", "cancel", "continue"] as const) {
      const { id, cardId, daemon, pressed } = await idle();
      const before = get(id);
      // Fails inside the write of the errand, as a full disk does.
      const now = () => {
        if (existsSync(path.join(assistantErrandsDir(dir), `${id}.json.lock`))) throw new Error("no space left");
        return new Date(clock);
      };
      expect(await pressed(verb, { now })).toMatch(/^Not (changed|continued): /);
      expect(get(id)).toEqual(before);
      expect(daemon.registry.get(cardId)?.state).toBe("open");
      clock += 1;
      await pressed(verb);
      expect(daemon.registry.get(cardId)).toMatchObject({ state: "answered" });
      expect(get(id).state).toBe(verb === "finish" ? "done" : verb === "cancel" ? "cancelled" : "active");
    }
  });

  test("Finish quotes the last note, and only a note from outside marks the end", async () => {
    for (const outside of [false, true]) {
      const { id } = started();
      noteErrand(id, { text: "half of it is written", outside }, deps());
      clock += ERRAND_IDLE_MS;
      const daemon = processNow();
      await daemon.flush();
      const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, requests: daemon.registry, deadlineMs: DEADLINE_MS, now: () => clock, errands: deps() });
      await handler.handle([press(api, "finish", get(id).idle?.cardId ?? "")]);
      expect(get(id).end?.summary).toContain("Last note: half of it is written");
      expect(get(id).end?.outside).toBe(outside ? true : undefined);
    }
  });

  test("the buttons of other cards do nothing on it, and its buttons nothing on the limit's card", async () => {
    const { id, cardId, daemon } = await idle();
    const other = daemon.registry.open({ source: { kind: "spend-limit", sessionId: "assistant" }, kind: "question", question: { text: "The daily limit is reached", options: [{ id: "once", label: "Allow one turn" }] } }).id;
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, requests: daemon.registry, deadlineMs: DEADLINE_MS, now: () => clock, errands: deps(), chatService: true });
    for (const verb of ["dismiss", "once", "raise", "stop", "resume", "allow", "deny", "ask"] as const) await handler.handle([press(api, verb, cardId)]);
    for (const verb of ["continue", "finish", "cancel"] as const) await handler.handle([press(api, verb, other)]);
    expect(get(id).state).toBe("active");
    expect([cardId, other].map((card) => daemon.registry.get(card)?.state)).toEqual(["open", "open"]);
    expect(listIncoming(dir, clock)).toEqual([]);
  });

  test("a press by somebody else, or on an errand that ended meanwhile, changes nothing", async () => {
    const { id, pressed } = await idle();
    await pressed("cancel", { fromId: 999 });
    expect(get(id).state).toBe("active");
    await finish(id);
    expect(await pressed("cancel")).toBe("This errand has already ended.");
    expect(get(id).state).toBe("done");
  });
});

describe("the spend", () => {
  const on = { KERYX_SPEND_LEDGER: "1" };
  const call = (sessionId: string, costUsd: number | null, over: Partial<SpendLine> = {}) => {
    const at = new Date(clock);
    const day = localDay(at);
    const line: SpendLine = { v: 1, at: at.toISOString(), day, sessionId, projectRoot: ALPHA, surface: "acp", provider: "p", model: "m", tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd, costBasis: costUsd === null ? "unknown" : "provider-reported", ...over };
    mkdirSync(path.join(dir, "spend"), { recursive: true });
    appendFileSync(path.join(dir, "spend", `${day}.jsonl`), `${JSON.stringify(line)}\n`);
  };

  test("counts its sessions from the send that linked them until its end, and the chat's turns they started", async () => {
    const { id } = started();
    call("alpha-s1", 100);
    clock += 1_000;
    link(id);
    linkErrandTurn(id, "turn-1", deps());
    clock += 1_000;
    call("alpha-s1", 1);
    call("alpha-s1", null);
    call("other-s1", 100);
    call("chat-1", 2, { turnId: "turn-1", surface: "assistant-chat" });
    call("chat-1", 100, { turnId: "turn-2", surface: "assistant-chat" });
    clock += 1_000;
    await finishErrand(id, { outcome: "done", summary: "ok", by: "assistant" }, { ...deps(), env: on });
    clock += 1_000;
    call("alpha-s1", 100);
    expect(get(id).end).toMatchObject({ spentUsd: 3, unpricedCalls: 1 });
    expect(errandSpend(get(id), { ...deps(), env: on }).usd).toBe(3);
  });

  test("a session a later errand took over counts for that one from then on", () => {
    const first = started();
    link(first.id);
    clock += 1_000;
    call("alpha-s1", 1);
    clock += 1_000;
    const second = started("Second", "Two");
    link(second.id, "alpha-s1", "acp-agent-9");
    clock += 1_000;
    call("alpha-s1", 5);
    expect(errandSpend(get(first.id), { ...deps(), env: on }).usd).toBe(1);
    expect(errandSpend(get(second.id), { ...deps(), env: on }).usd).toBe(5);
  });

  test("two errands that take turns with a session each pay for the turns after their own sends", () => {
    const first = started();
    const second = started("Second", "Two");
    for (const [id, cost] of [[first.id, 1], [second.id, 10], [first.id, 100]] as const) {
      link(id, "alpha-s1", `acp-agent-${cost}`);
      clock += 1_000;
      call("alpha-s1", cost);
      clock += 1_000;
    }
    expect(errandSpend(get(first.id), { ...deps(), env: on }).usd).toBe(101);
    expect(errandSpend(get(second.id), { ...deps(), env: on }).usd).toBe(10);
  });

  test("sends in a row leave one time on the errand, and turns with another errand a bounded number", () => {
    const first = started();
    const second = started("Second", "Two");
    const times = (id: string) => get(id).links.sessions[0]?.sentAt ?? [];
    for (let sends = 0; sends < 20; sends += 1) {
      link(first.id, "alpha-s1", `acp-agent-${sends}`);
      clock += 1_000;
    }
    expect(times(first.id)).toHaveLength(1);
    for (let turn = 0; turn < ERRAND_TAKES_MAX + 5; turn += 1) {
      for (const { id } of [second, first]) {
        link(id, "alpha-s1", `acp-agent-x${turn}`);
        clock += 1_000;
      }
    }
    expect(times(first.id)).toHaveLength(ERRAND_TAKES_MAX);
    // The newest are kept: what the session does next is the last sender's.
    call("alpha-s1", 7);
    expect(errandSpend(get(first.id), { ...deps(), env: on }).usd).toBe(7);
    expect(errandSpend(get(second.id), { ...deps(), env: on }).usd).toBe(0);
  });

  test("with no ledger it is not tracked, never $0", () => {
    mkdirSync(path.join(dir, "spend"), { recursive: true });
    expect(errandSpend(started(), deps())).toEqual({ usd: null, unpricedCalls: 0, unpricedText: "", words: "not tracked", problem: "the spend ledger is off (KERYX_SPEND_LEDGER=1 turns it on)" });
  });

  test("a line that cannot be read makes it unknown for a limit, with the repair; an appended call is seen at once", () => {
    const { id } = started();
    link(id);
    clock += 1_000;
    call("alpha-s1", 1);
    const now = () => errandSpend(get(id), { ...deps(), env: on });
    expect(now()).toMatchObject({ usd: 1, unpricedText: "" });
    call("alpha-s1", null);
    expect(now()).toMatchObject({ usd: 1, unpricedCalls: 1, unpricedText: expect.stringContaining("1 call unpriced") as string });
    expect(now().problem).toBeUndefined();
    const file = path.join(dir, "spend", `${localDay(new Date(clock))}.jsonl`);
    const good = readFileSync(file, "utf8");
    appendFileSync(file, "{ not json\n");
    expect(now().problem).toContain("1 line(s) could not be read and are missing here; to repair it, delete the lines of that file");
    writeFileSync(file, good);
    expect(now().problem).toBeUndefined();
    call("alpha-s1", 4);
    expect(now().usd).toBe(5);
  });

  test("the runs of external agents its session starts are its spend: with a price in dollars, without one as unpriced", () => {
    const { id } = started();
    link(id);
    clock += 1_000;
    const spend = createAcpSpend({ assistant: false, env: on, dataDir: dir, configDir: dir, now: () => new Date(clock) });
    const session = { sessionId: "alpha-s1", projectRoot: ALPHA };
    spend.external(session, { agent: "agent", model: "big", usage: { inputTokens: 1, outputTokens: 1, cost: { amount: 3, currency: "USD" } } } as never);
    spend.external(session, { agent: "agent", model: undefined, usage: undefined } as never);
    expect(errandSpend(get(id), { ...deps(), env: on })).toMatchObject({ usd: 3, unpricedCalls: 1 });
  });
});
