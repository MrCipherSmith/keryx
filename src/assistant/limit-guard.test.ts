// What the assistant process does about the daily limit (limit-guard.ts): one card, one allowed turn, one warning a day,
// across restarts and with two surfaces answering at once. A restart is a new guard over the same folder.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { FakeBotApi } from "../remote/fake-bot-api";
import { BotApiError } from "../remote/types";
import { type CallbackVerb, callbackData, type CardVerb, parseCallbackData, readEscalation } from "./escalation";
import { answerLimitCard, LIMIT_CHOICES, type LimitChoice, newLimitCard } from "./limit-card";
import { createLimitGuard, type LimitGuard, type LimitPass } from "./limit-guard";
import { limitVerdict, readLimitState } from "./limits";
import { chatSpent, damageLedger, dec, limitOf, LIMITS_ON } from "./limits.test-helpers";
import { assistantDrivenPath, assistantLimitsStatePath, assistantRequestsJournalPath, ensureAssistantDir } from "./paths";
import { fileRequestStore, type RequestRecord, RequestRegistry } from "./request-registry";
import { recordSpend } from "./spend-ledger";
import { makeDir, TELEGRAM } from "./telegram.test-helpers";

let dir: string;
let clock: Date;
let api: FakeBotApi;
const guards: LimitGuard[] = [];

beforeEach(() => {
  dir = makeDir("limit-guard");
  clock = dec(22);
  api = new FakeBotApi();
});
afterEach(() => {
  for (const guard of guards.splice(0)) guard.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const registry = (): RequestRegistry => RequestRegistry.load(fileRequestStore(dir)).registry;

/** The assistant process, started now. */
function start(env: Record<string, string> = LIMITS_ON) {
  const requests = registry();
  const events: string[] = [];
  const guard = createLimitGuard({ dir, dataDir: dir, env, now: () => clock, registry: requests, onEvent: (kind) => events.push(kind) });
  guards.push(guard);
  return {
    guard,
    requests,
    events,
    /** A poll with Telegram up, some time after the last one. */
    tick: async (notice?: (text: string) => boolean) => {
      clock = new Date(clock.getTime() + 20_000);
      await guard.tick({ telegram: { bot: api, telegram: TELEGRAM, dir }, notice });
    },
  };
}

const how = (pass: LimitPass): string => (pass.go ? pass.how : "hold");
const cards = (state?: "open"): RequestRecord[] => registry().list(state === undefined ? {} : { state }).filter((record) => record.source.kind === "spend-limit");
const openCard = (): RequestRecord => {
  const [card, ...more] = cards("open");
  if (card === undefined || more.length > 0) throw new Error(`expected one open card, there are ${more.length + (card === undefined ? 0 : 1)}`);
  return card;
};
/** The owner answers the open card on another process's registry, as Desktop's chat process does. */
const answer = (choice: LimitChoice, where: "telegram" | "desktop" = "desktop") => answerLimitCard({ registry: registry(), id: openCard().id, choice, where });
const sent = (part: string) => api.sent.filter((message) => message.text.includes(part));
const buttons = (record: RequestRecord): string[] => record.question?.options.map((option) => option.id) ?? [];

function overLimit(): void {
  limitOf(dir, 1);
  chatSpent(dir, 1.2, clock);
}

test("no limit file, or the switch off: every turn passes, and nothing is written or sent", async () => {
  chatSpent(dir, 500, clock);
  damageLedger(dir, clock);
  const without = start();
  expect(how(without.guard.check(1))).toBe("unlimited");
  await without.tick(() => true);
  limitOf(dir, 1);
  const off = start({ KERYX_ASSISTANT_LIMITS: "0" });
  expect(how(off.guard.check(1))).toBe("unlimited");
  await off.tick(() => true);
  expect(api.sent).toEqual([]);
  expect(cards()).toEqual([]);
  expect(existsSync(assistantLimitsStatePath(dir))).toBe(false);
});

describe("at the limit", () => {
  test("the turn is held and one card asks, in Telegram too, however often the queue looks", async () => {
    overLimit();
    const { guard, tick } = start();
    for (let i = 0; i < 3; i += 1) expect(how(guard.check(2))).toBe("hold");
    await tick();
    await tick();
    const card = openCard();
    expect(card.question?.text).toContain("The assistant's daily limit of $1.00 is reached: $1.20 spent today. 2 messages wait for your choice.");
    expect(buttons(card)).toEqual(["once", "raise", "stop"]);
    expect(sent("daily limit of $1.00 is reached")).toHaveLength(1);
    expect(sent("is reached")[0]?.inlineKeyboard?.flat().map((button) => button.text)).toEqual(["Allow one turn", "Raise today's limit to $2.00", "Stop for today"]);
    // It is no permission request: only its own answers, and no "Ask".
    expect(sent("is reached")[0]?.inlineKeyboard?.flat().map((button) => ("callback_data" in button ? parseCallbackData(button.callback_data)?.verb : undefined))).toEqual(["once", "raise", "stop"]);
    expect(readEscalation(card.id, dir)).toBeUndefined();
    // A restart finds its card and raises no second one.
    expect(how(start().guard.check(2))).toBe("hold");
    expect(cards()).toHaveLength(1);
  });

  test("allow one turn: exactly one, then a new card", async () => {
    overLimit();
    const { guard, tick } = start();
    guard.check(1);
    await tick();
    expect(answer("once")).toEqual({ ok: true, message: "One turn may run." });
    expect(how(guard.check(1))).toBe("allowed");
    expect(how(guard.check(1))).toBe("hold");
    expect(cards()).toHaveLength(2);
    // The answered card loses its buttons and says what was chosen.
    await tick();
    const first = sent("is reached")[0];
    expect(api.message(first?.messageId ?? 0)?.text).toContain("Allowed for one turn in Keryx Desktop");
    expect(api.message(first?.messageId ?? 0)?.inlineKeyboard ?? []).toEqual([]);
  });

  test("allow one turn across restarts: the allowance is gone from the file before the turn runs", () => {
    overLimit();
    start().guard.check(1);
    answer("once");
    // The process was down when the owner pressed; the next one takes the answer, once.
    const second = start();
    const pass = second.guard.check(1);
    expect(how(pass)).toBe("allowed");
    expect(readLimitState(dir).allow).toBeUndefined();
    expect(how(start().guard.check(1))).toBe("hold");
  });

  test("an answer already taken by a poll is one turn too, across a restart", async () => {
    overLimit();
    const first = start();
    first.guard.check(1);
    answer("once");
    await first.tick();
    expect(readLimitState(dir).allow?.day).toBe("2026-12-22");
    const second = start();
    expect([how(second.guard.check(1)), how(second.guard.check(1))]).toEqual(["allowed", "hold"]);
  });

  test("a turn the chat did not take gives the allowance back, once", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("once");
    const pass = guard.check(1);
    if (!pass.go || pass.how !== "allowed") throw new Error("not allowed");
    pass.undo();
    expect([how(guard.check(1)), how(guard.check(1))]).toEqual(["allowed", "hold"]);
  });

  test("two surfaces press at once: the first answer stands, and one turn runs", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    const id = openCard().id;
    // Both read the card open before either answered.
    const [telegram, desktop] = [registry(), registry()];
    const answers = [answerLimitCard({ registry: telegram, id, choice: "once", where: "telegram" }), answerLimitCard({ registry: desktop, id, choice: "once", where: "desktop" })];
    expect(answers.map((result) => result.ok)).toEqual([true, false]);
    expect([how(guard.check(1)), how(guard.check(1))]).toEqual(["allowed", "hold"]);
  });

  test("two surfaces choose differently at once: only the first choice has an effect", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    const id = openCard().id;
    const [telegram, desktop] = [registry(), registry()];
    answerLimitCard({ registry: telegram, id, choice: "stop", where: "telegram" });
    expect(answerLimitCard({ registry: desktop, id, choice: "raise", where: "desktop" }).ok).toBe(false);
    expect(how(guard.check(1))).toBe("hold");
    expect(limitVerdict({ dir, dataDir: dir, env: LIMITS_ON, now: () => clock })).toMatchObject({ limitUsd: 1 });
  });

  test("raise: the file says so for today, turns run, and tomorrow the daily limit holds again", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("raise");
    expect(how(guard.check(1))).toBe("under");
    expect(how(guard.check(1))).toBe("under");
    expect(limitVerdict({ dir, dataDir: dir, env: LIMITS_ON, now: () => clock })).toMatchObject({ limitUsd: 2 });
    clock = dec(23);
    chatSpent(dir, 1, clock);
    expect(how(guard.check(1))).toBe("hold");
  });

  test("stop for today: held until the next day, across a restart, and said once with a way back", async () => {
    overLimit();
    const first = start();
    first.guard.check(1);
    answer("stop");
    expect(how(first.guard.check(1))).toBe("hold");
    await first.tick();
    const second = start();
    expect(how(second.guard.check(3))).toBe("hold");
    await second.tick();
    expect(cards()).toHaveLength(2);
    expect(openCard().question?.text).toContain("You stopped the assistant for today. 1 message waits until tomorrow.");
    expect(sent("You stopped the assistant")[0]?.inlineKeyboard?.flat().map((button) => button.text)).toEqual(["Resume"]);
    expect(sent("You stopped the assistant")).toHaveLength(1);
    clock = dec(23);
    expect(how(second.guard.check(1))).toBe("under");
    expect(cards("open")).toEqual([]);
  });

  test("resume takes the stop back and asks about the limit again; it lets no turn through", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("stop");
    guard.check(1);
    expect(answer("resume")).toEqual({ ok: true, message: "Resumed. The daily limit still holds." });
    expect(how(start().guard.check(1))).toBe("hold");
    expect(buttons(openCard())).toEqual(["once", "raise", "stop"]);
    expect(limitVerdict({ dir, dataDir: dir, env: LIMITS_ON, now: () => clock })).toMatchObject({ kind: "over", limitUsd: 1 });
  });

  test("a stop pressed while the spend was unknown keeps its one card once the ledger reads again", () => {
    limitOf(dir, 1);
    const damaged = { ...LIMITS_ON, KERYX_SPEND_LEDGER: "0" };
    start(damaged).guard.check(1);
    answer("stop");
    start(damaged).guard.check(1);
    const { guard } = start();
    for (let i = 0; i < 3; i += 1) expect(how(guard.check(1))).toBe("hold");
    expect(cards()).toHaveLength(2);
    answer("resume");
    expect(how(guard.check(1))).toBe("under");
  });

  test("the raise on the button is the one written, in whole cents", () => {
    limitOf(dir, 1.234);
    chatSpent(dir, 1.3, clock);
    start().guard.check(1);
    expect(openCard().question?.options[1]?.label).toBe("Raise today's limit to $2.47");
    answer("raise");
    start().guard.check(1);
    expect(limitVerdict({ dir, dataDir: dir, env: LIMITS_ON, now: () => clock })).toMatchObject({ limitUsd: 2.47 });
  });

  test("a higher limit set by the operator ends the stop, and closes an open card", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("stop");
    guard.check(1);
    limitOf(dir, 5);
    expect(how(guard.check(1))).toBe("under");
    limitOf(dir, 1);
    guard.check(1);
    limitOf(dir, 5);
    guard.check(1);
    expect(cards("open")).toEqual([]);
  });

  test("a card of yesterday allows nothing today: it is closed, and an answer read late gives no turn", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("once");
    clock = dec(23);
    chatSpent(dir, 2, clock);
    expect(how(guard.check(1))).toBe("hold");
    const today = openCard();
    clock = dec(24);
    expect(how(guard.check(1))).toBe("under");
    expect(registry().get(today.id)?.state).toBe("withdrawn");
  });

  test("an allowance nobody needed is gone: it lets no turn through later", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("once");
    limitOf(dir, 5);
    expect(how(guard.check(1))).toBe("under");
    limitOf(dir, 1);
    expect(how(guard.check(1))).toBe("hold");
  });

  test("a card left open overnight is replaced by the new day's", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    const yesterday = openCard();
    clock = dec(23);
    chatSpent(dir, 3, clock);
    guard.check(1);
    expect(openCard().question?.text).toContain("$3.00 spent today");
    expect(registry().get(yesterday.id)?.state).toBe("withdrawn");
  });

  test("a card that cannot be written down is not shown: its answer would be lost", () => {
    overLimit();
    mkdirSync(assistantLimitsStatePath(dir));
    expect(how(start().guard.check(1))).toBe("hold");
    expect(cards()).toEqual([]);
  });

  test("a state that cannot be written holds the turn, answered or not", () => {
    overLimit();
    const { guard } = start();
    guard.check(1);
    answer("once");
    rmSync(assistantLimitsStatePath(dir), { force: true });
    mkdirSync(assistantLimitsStatePath(dir));
    expect(how(guard.check(1))).toBe("hold");
    rmSync(assistantLimitsStatePath(dir), { recursive: true, force: true });
    expect([how(guard.check(1)), how(guard.check(1))]).toEqual(["allowed", "hold"]);
  });

  test("an answer wakes the queue", () => {
    overLimit();
    const { guard, requests } = start();
    let woken = 0;
    const stop = guard.onAnswer(() => (woken += 1));
    guard.check(1);
    answerLimitCard({ registry: requests, id: openCard().id, choice: "once", where: "telegram" });
    expect(woken).toBe(1);
    stop();
  });
});

test("every button in Telegram has a callback the poll reads back, and the longest card fits one message", () => {
  const verbs: readonly (CallbackVerb | CardVerb)[] = ["allow", "deny", "ask", "other", "alt", "continue", "dismiss", ...LIMIT_CHOICES];
  const known = { kind: "over", day: "2026-12-22", limitUsd: 1_000_000, dailyUsd: 1_000_000, spentUsd: 9_999_999.99, warnAt: 0.8, unpriced: 999_999, unpricedText: "999999 calls unpriced (999,999,999,999 in, 999,999,999,999 out tokens; tokens unknown for 999998)" } as const;
  const unknown = { kind: "unknown", day: "2026-12-22", limitUsd: 1_000_000, why: "w".repeat(600) } as const;
  const options = { waiting: 999_999, now: Date.now(), note: "n".repeat(600) };
  for (const card of [newLimitCard("over", known, options), newLimitCard("stopped", known, options), newLimitCard("unknown", unknown, options)]) {
    expect(card.text.length).toBeLessThan(4_096);
    for (const verb of verbs) expect(parseCallbackData(callbackData(verb, card.id))).toEqual({ verb, requestId: card.id });
  }
});

describe("a spend that is not known", () => {
  test("for a damaged list of driven sessions the card says how to repair it, and the repair works", () => {
    limitOf(dir, 1);
    recordSpend(
      { sessionId: "s1", projectRoot: "/work/alpha", surface: "acp", provider: "p", model: "m", usage: { inputTokens: 1, outputTokens: 1, cost: { amount: 0.1, currency: "USD" } } },
      { env: LIMITS_ON, dataDir: dir, configDir: dir, now: () => clock },
    );
    const list = assistantDrivenPath(dir);
    ensureAssistantDir(dir);
    writeFileSync(list, '{"v":1,"at":"2026-\n');
    const { guard } = start();
    expect(how(guard.check(1))).toBe("hold");
    expect(openCard().question?.text).toContain("assistant/driven.jsonl: 1 line(s) could not be read and are missing here; to repair it, delete the lines of that file in the keryx config folder that are not complete JSON.");
    writeFileSync(list, "");
    expect(how(guard.check(1))).toBe("under");
  });

  test("a damaged ledger holds the turn with a card that says why and offers no higher limit", () => {
    limitOf(dir, 1);
    damageLedger(dir, clock);
    const { guard } = start();
    expect(how(guard.check(1))).toBe("hold");
    const card = openCard();
    expect(card.question?.text).toContain("Today's assistant spend is unknown, so your limit of $1.00 cannot be checked. 1 message waits for your choice.");
    expect(buttons(card)).toEqual(["once", "stop"]);
    answer("once");
    expect([how(guard.check(1)), how(guard.check(1))]).toEqual(["allowed", "hold"]);
  });

  test("so does a ledger that is switched off", () => {
    limitOf(dir, 1);
    expect(how(start({ KERYX_SPEND_LEDGER: "0" }).guard.check(1))).toBe("hold");
    expect(openCard().question?.text).toContain("the spend ledger is off");
  });

  test("calls without a price are warned of once a day, across restarts, with no card and nothing held", async () => {
    limitOf(dir, 1);
    chatSpent(dir, undefined, clock);
    const shown: string[] = [];
    const notice = (text: string): boolean => shown.push(text) > 0;
    const first = start();
    await first.tick(notice);
    expect(how(first.guard.check(1))).toBe("under");
    chatSpent(dir, undefined, clock);
    await first.tick(notice);
    await start().tick(notice);
    expect(api.sent.map((message) => message.text)).toEqual([expect.stringMatching(/1 call unpriced .*not counted in dollars.*\$1\.00.*Work goes on\./)]);
    expect(api.sent[0]?.inlineKeyboard).toBeUndefined();
    expect(shown).toHaveLength(1);
    expect(cards()).toEqual([]);

    clock = dec(23);
    chatSpent(dir, undefined, clock);
    await first.tick(notice);
    expect(sent("no known price")).toHaveLength(2);
  });

  test("the price warning and the one at 80 % are told apart: each goes out once", async () => {
    limitOf(dir, 1);
    chatSpent(dir, undefined, clock);
    const { tick } = start();
    await tick();
    chatSpent(dir, 0.9, clock);
    await tick();
    await tick();
    expect(api.sent.map((message) => message.text.includes("(90 %)"))).toEqual([false, true]);
  });
});

describe("the warning at 80 %", () => {
  const WARNING = "The assistant has spent $0.80 of today's $1.00 (80 %)";
  beforeEach(() => {
    limitOf(dir, 1);
    chatSpent(dir, 0.79, clock);
  });

  test("goes out once a day, in Telegram and in Keryx Desktop, across restarts", async () => {
    const shown: string[] = [];
    const notice = (text: string): boolean => shown.push(text) > 0;
    const first = start();
    await first.tick(notice);
    expect(api.sent).toEqual([]);
    chatSpent(dir, 0.01, clock);
    await first.tick(notice);
    chatSpent(dir, 0.05, clock);
    await first.tick(notice);
    await start().tick(notice);
    expect(sent(WARNING)).toHaveLength(1);
    expect(sent("⚠️")).toHaveLength(1);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("Counted: the assistant chat and the project sessions it drives.");

    clock = dec(23);
    chatSpent(dir, 0.9, clock);
    await start().tick(notice);
    expect(sent("⚠️")).toHaveLength(2);
    expect(shown).toHaveLength(2);
  });

  test("with no Telegram, Keryx Desktop is told once too", async () => {
    chatSpent(dir, 0.01, clock);
    let shown = 0;
    for (let process = 0; process < 2; process += 1) {
      const { guard } = start();
      for (let i = 0; i < 2; i += 1) {
        clock = new Date(clock.getTime() + 20_000);
        await guard.tick({ notice: () => (shown += 1) > 0 });
      }
    }
    expect(shown).toBe(1);
  });

  test("a crash while it was on its way does not send it again", async () => {
    chatSpent(dir, 0.01, clock);
    const send = api.sendMessage.bind(api);
    let arrived = 0;
    // Telegram has it, and the process never hears back.
    api.sendMessage = (message) => {
      if (!message.text.includes("⚠️")) return send(message);
      arrived += 1;
      return new Promise(() => undefined);
    };
    void start().tick();
    for (let i = 0; i < 50 && arrived === 0; i += 1) await Bun.sleep(5);
    api.sendMessage = send;
    await start().tick();
    expect(arrived).toBe(1);
    expect(sent("⚠️")).toEqual([]);
  });

  test("one Telegram did not take is sent later, and with no surface at all it waits", async () => {
    chatSpent(dir, 0.01, clock);
    const { guard, tick } = start();
    await guard.tick({});
    const send = api.sendMessage.bind(api);
    api.sendMessage = () => Promise.reject(new BotApiError("network", "down"));
    await tick();
    api.sendMessage = send;
    await tick();
    await tick();
    expect(sent("⚠️")).toHaveLength(1);
  });
});

test("the journal is the shared one: the card is in it as a request of its own kind", () => {
  overLimit();
  start().guard.check(1);
  expect(existsSync(assistantRequestsJournalPath(dir))).toBe(true);
  expect(openCard()).toMatchObject({ source: { kind: "spend-limit", sessionId: "assistant" }, kind: "question" });
});
