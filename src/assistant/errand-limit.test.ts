// The limit of one errand (errand-limit.ts) as the assistant process keeps it: paused at the limit, one card, one warning
// in its life, and one card when the day's limit is reached too. A restart is a new guard over the same folder; the
// errands are a small book in memory, which outlives it as their files do.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBotApi } from "../remote/fake-bot-api";
import { type ErrandAtWork, type ErrandBook, type ErrandSpendNow, errandStop, type LimitedErrand, stoppedByErrand } from "./errand-limit";
import { callbackData, type CardVerb, parseCallbackData } from "./escalation";
import { ERRAND_NAME_MAX } from "./errands";
import { answerLimitCard, type LimitChoice, nextLimit, RAISED_ALONE, REPORT_WAITS } from "./limit-card";
import { createLimitGuard, type LimitGuard } from "./limit-guard";
import { readLimitState } from "./limits";
import { chatSpent, dec, limitOf, LIMITS_ON } from "./limits.test-helpers";
import { assistantLimitsStatePath } from "./paths";
import { fileRequestStore, type RequestRecord, RequestRegistry } from "./request-registry";
import { makeDir, TELEGRAM } from "./telegram.test-helpers";

const A = "e-20261222-aaaa";
const B = "e-20261222-bbbb";

interface Row extends LimitedErrand {
  state: string;
  limitUsd?: number | undefined;
  paused?: { reason: string } | undefined;
  spend: ErrandSpendNow;
}

let dir: string;
let clock: Date;
let api: FakeBotApi;
let rows: Map<string, Row>;
let changes: string[];
let writable: boolean;
let chatOpen: boolean;
const guards: LimitGuard[] = [];

beforeEach(() => {
  dir = makeDir("errand-limit");
  clock = dec(22);
  api = new FakeBotApi();
  rows = new Map();
  changes = [];
  writable = true;
  chatOpen = true;
});
afterEach(() => {
  for (const guard of guards.splice(0)) guard.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const spent = (usd: number, over: Partial<ErrandSpendNow> = {}): ErrandSpendNow => ({ usd, unpricedCalls: 0, unpricedText: "", ...over });
function errand(id: string, name: string, limitUsd: number | undefined, spend: ErrandSpendNow): Row {
  const row: Row = { id, name, state: "active", limitUsd, spend };
  rows.set(id, row);
  return row;
}
const book: ErrandBook = {
  open: () => [...rows.values()].filter((row) => row.limitUsd !== undefined && (row.state === "active" || row.state === "paused")).map((row) => ({ ...row })),
  spend: (id) => rows.get(id)?.spend ?? spent(0),
  pause(id, reason) {
    const row = rows.get(id);
    if (row === undefined || !writable) return false;
    Object.assign(row, { state: "paused", paused: { reason } });
    changes.push(`pause ${id}`);
    return true;
  },
  raise(id, limitUsd) {
    const row = rows.get(id);
    if (row === undefined || !writable) return "failed";
    Object.assign(row, { state: "active", limitUsd: Math.max(row.limitUsd ?? 0, limitUsd), paused: undefined });
    changes.push(`raise ${id} ${limitUsd}`);
    return chatOpen ? "chat-told" : "chat-not-told";
  },
  release() {
    changes.push("release");
    return writable;
  },
  async end(id, how) {
    const row = rows.get(id);
    if (row === undefined || !writable) return false;
    row.state = how === "finish" ? "done" : "cancelled";
    changes.push(`${how} ${id}`);
    return true;
  },
};

const registry = (): RequestRegistry => RequestRegistry.load(fileRequestStore(dir)).registry;

/** The assistant process, started now. */
function start(env: Record<string, string> = LIMITS_ON) {
  const guard = createLimitGuard({ dir, dataDir: dir, env, now: () => clock, registry: registry(), errands: book });
  guards.push(guard);
  return {
    guard,
    tick: async (notice?: (text: string) => boolean) => {
      clock = new Date(clock.getTime() + 20_000);
      await guard.tick({ telegram: { bot: api, telegram: TELEGRAM, dir }, notice });
    },
  };
}

const openCards = (): RequestRecord[] => registry().list({ state: "open" }).filter((record) => record.source.kind === "spend-limit");
const theCard = (): RequestRecord => {
  const [card, ...more] = openCards();
  if (card === undefined || more.length > 0) throw new Error(`expected one open card, there are ${openCards().length}`);
  return card;
};
const answer = (choice: LimitChoice, where: "telegram" | "desktop" = "telegram") => answerLimitCard({ registry: registry(), id: theCard().id, choice, where });
const sent = (part: string) => api.sent.filter((message) => message.text.includes(part));
const labels = (record: RequestRecord): string[] => record.question?.options.map((option) => option.label) ?? [];

test("an errand without a limit, or limits switched off: nothing is paused, written or sent", async () => {
  errand(A, "Notes", undefined, spent(500));
  await start().tick(() => true);
  errand(B, "Docs", 1, spent(500));
  await start({ KERYX_ASSISTANT_LIMITS: "0" }).tick(() => true);
  expect(changes).toEqual(["release"]);
  expect(api.sent).toEqual([]);
  expect(openCards()).toEqual([]);
  expect(existsSync(assistantLimitsStatePath(dir))).toBe(false);
});

describe("switched off after a pause", () => {
  test("limits off: a card is closed, one not sent yet is never sent, an answer from before counts, and the pauses are taken back once", async () => {
    errand(A, "Notes", 2, spent(2.1));
    errand(B, "Docs", 2, spent(2.1));
    await start().tick();
    const [notes, docs] = [A, B].map((id) => openCards().find((card) => card.source.sessionId === id)?.id ?? "");
    answerLimitCard({ registry: registry(), id: docs ?? "", choice: "cancel", where: "telegram" });
    errand("e-20261222-cccc", "Late", 2, spent(2.1));
    // Asked with Telegram away: the card is in the state and the journal, and in no message.
    const late = start();
    clock = new Date(clock.getTime() + 20_000);
    await late.guard.tick({});
    expect(openCards()).toHaveLength(2);
    changes = [];
    writable = false;
    const { tick } = start({ KERYX_ASSISTANT_LIMITS: "0" });
    await tick();
    expect(openCards()).toEqual([]);
    expect(answerLimitCard({ registry: registry(), id: notes ?? "", choice: "raise", where: "telegram" }).ok).toBe(false);
    expect(sent('"Late"')).toEqual([]);
    expect(api.message(sent('"Notes"')[0]?.messageId ?? 0)?.text).toContain("spend limits are off now");
    writable = true;
    await tick();
    await tick();
    // Tried again until it was written, and not after.
    expect(changes).toEqual(["release", "release"]);
    expect(readLimitState(dir).errands).toBeUndefined();
  });

  test("errands off: an answer given before the restart still counts, the other card is closed, and nothing else is touched", async () => {
    errand(A, "Notes", 2, spent(2.1));
    errand(B, "Docs", 2, spent(2.1));
    await start().tick();
    const docs = openCards().find((card) => card.source.sessionId === B)?.id ?? "";
    expect(answerLimitCard({ registry: registry(), id: docs, choice: "cancel", where: "telegram" }).ok).toBe(true);
    errand("e-20261222-cccc", "Late", 2, spent(2.1));
    changes = [];
    const guard = createLimitGuard({ dir, dataDir: dir, env: LIMITS_ON, now: () => clock, registry: registry(), errands: book, errandsOn: false });
    guards.push(guard);
    await guard.tick({ telegram: { bot: api, telegram: TELEGRAM, dir } });
    expect(changes).toEqual([`cancel ${B}`, "release"]);
    expect(api.message(sent('"Docs" is paused')[0]?.messageId ?? 0)?.text).toContain(REPORT_WAITS);
    expect(openCards()).toEqual([]);
    expect(api.message(sent('"Notes" is paused')[0]?.messageId ?? 0)?.text).toContain("errands are off now");
  });
});

describe("at its limit", () => {
  test("the errand is paused with one card, across restarts; another errand and the owner's messages go on", async () => {
    errand(A, "Notes", 2, spent(2.1));
    errand(B, "Docs", 2, spent(0.5));
    const first = start();
    await first.tick();
    await first.tick();
    await start().tick();
    expect(changes).toEqual([`pause ${A}`]);
    expect(rows.get(A)?.paused?.reason).toBe("its limit of $2.00 is reached ($2.10 spent)");
    const card = theCard();
    expect(card.source).toEqual({ kind: "spend-limit", sessionId: A });
    expect(card.question?.text).toContain('The errand "Notes" is paused: its limit of $2.00 is reached ($2.10 spent).');
    expect(labels(card)).toEqual(["Raise its limit to $4.00", "Finish", "Cancel"]);
    expect(sent("is paused")).toHaveLength(1);
    const verbs = sent("is paused")[0]?.inlineKeyboard?.flat().map((button) => ("callback_data" in button ? parseCallbackData(button.callback_data) : undefined));
    expect(verbs).toEqual(["raise", "finish", "cancel"].map((verb) => ({ verb, requestId: card.id })) as never);
    expect(first.guard.check(1)).toEqual({ go: true, how: "unlimited" });
  });

  test("Raise writes the number on the button, resumes the errand once, and closes the card", async () => {
    errand(A, "Notes", 2, spent(2.1));
    const { tick } = start();
    await tick();
    expect(answer("raise")).toEqual({ ok: true, message: "The errand's limit goes up, and it goes on." });
    await tick();
    await start().tick();
    expect(rows.get(A)).toMatchObject({ state: "active", limitUsd: 4 });
    expect(changes).toEqual([`pause ${A}`, `raise ${A} 4`]);
    expect(openCards()).toEqual([]);
    const message = api.message(sent("is paused")[0]?.messageId ?? 0);
    expect(message?.text).toContain("Raised in Telegram");
    expect(message?.inlineKeyboard ?? []).toEqual([]);
    // At the higher limit the owner is asked again.
    rows.get(A)!.spend = spent(4);
    await tick();
    expect(labels(theCard())[0]).toBe("Raise its limit to $8.00");
  });

  test("an answer given while the process was down is taken by the next one, once", async () => {
    errand(A, "Notes", 2, spent(2.1));
    await start().tick();
    answer("raise", "desktop");
    await start().tick();
    await start().tick();
    expect(changes).toEqual([`pause ${A}`, `raise ${A} 4`]);
  });

  test("with no chat to tell, the press and the card say that it does not go on by itself", async () => {
    errand(A, "Notes", 2, spent(2.1));
    const { tick } = start();
    await tick();
    chatOpen = false;
    const pressed = answerLimitCard({ registry: registry(), id: theCard().id, choice: "raise", where: "telegram", chatTakesMessages: () => chatOpen });
    expect(pressed).toEqual({ ok: true, message: `The errand's limit goes up. ${RAISED_ALONE}` });
    await tick();
    const text = api.message(sent("is paused")[0]?.messageId ?? 0)?.text;
    expect(text).toContain(RAISED_ALONE);
    expect(text).toContain("Raised in Telegram");
  });

  test("a state that cannot be written after an answer does not act on it again at each poll", async () => {
    errand(A, "Notes", 2, spent(2.1));
    const { tick } = start();
    await tick();
    answer("raise");
    const state = assistantLimitsStatePath(dir);
    const kept = readFileSync(state, "utf8");
    rmSync(state);
    mkdirSync(path.join(state, "in-the-way"), { recursive: true });
    await tick();
    await tick();
    expect(changes).toEqual([`pause ${A}`, `raise ${A} 4`]);
    rmSync(state, { recursive: true });
    writeFileSync(state, kept, { mode: 0o600 });
    await tick();
    expect(readLimitState(dir).errands?.[A]?.card).toBeUndefined();
    expect(changes).toHaveLength(2);
  });

  test("Finish and Cancel end it; two surfaces at once: the first stands", async () => {
    for (const [choice, state] of [["finish", "done"], ["cancel", "cancelled"]] as const) {
      errand(A, "Notes", 2, spent(2.1));
      const { tick } = start();
      await tick();
      const { id } = theCard();
      expect(answer(choice).ok).toBe(true);
      expect(answerLimitCard({ registry: registry(), id, choice: "raise", where: "desktop" }).ok).toBe(false);
      await tick();
      await tick();
      expect(rows.get(A)?.state).toBe(state);
      expect(openCards()).toEqual([]);
      expect(readLimitState(dir).errands).toBeUndefined();
    }
  });

  test("the day's own answers are not offered on it, and its answers not on the day's card", async () => {
    errand(A, "Notes", 2, spent(2.1));
    await start().tick();
    for (const choice of ["once", "stop", "resume"] as const) expect(answer(choice).ok).toBe(false);
    answer("cancel");
    limitOf(dir, 1);
    chatSpent(dir, 1.2, clock);
    start().guard.check(1);
    for (const choice of ["finish", "cancel"] as const) expect(answer(choice).ok).toBe(false);
  });

  test("a Raise that cannot be written leaves the errand paused, and a new card says so", async () => {
    errand(A, "Notes", 2, spent(2.1));
    const { tick } = start();
    await tick();
    answer("raise");
    writable = false;
    await tick();
    expect(rows.get(A)?.state).toBe("paused");
    expect(theCard().question?.text).toContain("The last Raise could not be written.");
  });

  test("a card is closed when the errand ends or goes on another way", async () => {
    const row = errand(A, "Notes", 2, spent(2.1));
    const { tick } = start();
    await tick();
    const first = theCard().id;
    Object.assign(row, { state: "active", limitUsd: 10, paused: undefined });
    await tick();
    expect(registry().get(first)?.state).toBe("withdrawn");
    row.spend = spent(10);
    await tick();
    row.state = "cancelled";
    await tick();
    await tick();
    expect(openCards()).toEqual([]);
    expect(readLimitState(dir).errands).toBeUndefined();
  });
});

test("a limit the owner set that is reached too gets a card with its own figures", async () => {
  const row = errand(A, "Notes", 2, spent(2.1));
  const { tick } = start();
  await tick();
  const first = theCard().id;
  // `errands limit` makes it active, and the next look pauses it again.
  Object.assign(row, { state: "active", limitUsd: 1, paused: undefined });
  await tick();
  expect(registry().get(first)?.state).toBe("withdrawn");
  expect(theCard().question?.text).toContain("its limit of $1.00 is reached");
  expect(labels(theCard())[0]).toBe("Raise its limit to $3.00");
});

describe("the day's limit reached too", () => {
  const dayOver = (): void => {
    limitOf(dir, 1);
    chatSpent(dir, 1.2, clock);
  };

  test("both at once are one card, which names the errand, whoever looks first", async () => {
    for (const queueFirst of [true, false]) {
      errand(A, "Notes", 2, spent(2.1));
      dayOver();
      const { guard, tick } = start();
      if (queueFirst) guard.check(1);
      await tick();
      guard.check(1);
      await tick();
      const card = theCard();
      expect(card.question?.text).toContain("The assistant's daily limit of $1.00 is reached");
      expect(card.question?.text).toContain('An errand also reached its own limit and is paused: "Notes".');
      expect(rows.get(A)?.state).toBe("paused");
      expect(api.sent.filter((message) => message.inlineKeyboard !== undefined)).toHaveLength(1);
      for (const open of guards.splice(0)) open.dispose();
      rmSync(dir, { recursive: true, force: true });
      dir = makeDir("errand-limit");
      api = new FakeBotApi();
    }
  });

  test("many errands with long names: the day's card names ten, counts the rest, and stays one Telegram message", async () => {
    for (let i = 0; i < 50; i += 1) errand(`e-20261222-${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)).padStart(4, "a")}`, `${String(i).padStart(2, "0")}${"n".repeat(ERRAND_NAME_MAX - 2)}`, 2, spent(2.1));
    dayOver();
    await start().tick();
    const text = theCard().question?.text ?? "";
    expect(text).toContain("50 errands also reached their own limit");
    expect(text.match(/"\d\dn+"/g)).toHaveLength(10);
    expect(text).toContain('" and 40 more. You are asked about them');
    expect(sent("50 errands")[0]?.text.length).toBeLessThan(4096);
  });

  test("once the day goes on, the errand's own card follows", async () => {
    errand(A, "Notes", 2, spent(2.1));
    dayOver();
    const { tick } = start();
    await tick();
    expect(answer("raise").ok).toBe(true);
    await tick();
    expect(theCard().source.sessionId).toBe(A);
  });

  test("an errand's card gives way to the day's, and comes back after it", async () => {
    errand(A, "Notes", 2, spent(2.1));
    const { guard, tick } = start();
    await tick();
    const first = theCard().id;
    dayOver();
    guard.check(1);
    await tick();
    expect(registry().get(first)?.state).toBe("withdrawn");
    expect(theCard().question?.text).toContain('"Notes"');
    limitOf(dir, 50);
    await tick();
    expect(theCard().source.sessionId).toBe(A);
  });

  test("after Stop for today an errand at its limit is paused without a word until the next day", async () => {
    dayOver();
    const { guard, tick } = start();
    guard.check(1);
    answer("stop");
    errand(A, "Notes", 2, spent(2.1));
    await tick();
    expect(rows.get(A)?.state).toBe("paused");
    expect(openCards()).toEqual([]);
    clock = dec(23);
    await tick();
    expect(theCard().source.sessionId).toBe(A);
  });
});

describe("the lines", () => {
  test("80 % warns once in the errand's life, across restarts, days and a raise; at the limit the card alone speaks", async () => {
    const row = errand(A, "Notes", 2, spent(1.59));
    const notices: string[] = [];
    const show = (text: string) => notices.push(text) > 0;
    const first = start();
    await first.tick(show);
    expect(api.sent).toEqual([]);
    row.spend = spent(1.6);
    await first.tick(show);
    await start().tick(show);
    clock = dec(23);
    row.limitUsd = 1.9;
    await start().tick(show);
    expect(sent("has spent $1.60 of its $2.00 (80 %)")).toHaveLength(1);
    expect(api.sent).toHaveLength(1);
    expect(notices).toHaveLength(1);
    // What it was told goes with the errand.
    row.state = "done";
    await start().tick();
    expect(readLimitState(dir).errands).toBeUndefined();
    errand(B, "Docs", 1, spent(1));
    await start().tick();
    expect(sent('"Docs" has spent')).toEqual([]);
    expect(sent('"Docs" is paused')).toHaveLength(1);
  });

  test("calls without a price warn once and hold nothing", async () => {
    errand(A, "Notes", 2, spent(0.1, { unpricedCalls: 3, unpricedText: "3 calls unpriced" }));
    await start().tick();
    await start().tick();
    expect(sent("3 calls unpriced")).toHaveLength(1);
    expect(sent("3 calls unpriced")[0]?.text).toContain("does not see them");
    expect(changes).toEqual([]);
  });

  test("a spend that is not known is said once, stops its sends, and asks for no higher limit", async () => {
    const row = errand(A, "Notes", 2, spent(0, { problem: "2026-12-22.jsonl: 1 line(s) could not be read" }));
    await start().tick();
    await start().tick();
    expect(sent("is unknown")).toHaveLength(1);
    expect([changes, openCards()]).toEqual([[], []]);
    expect(errandStop(row, () => row.spend)).toContain("its spend is unknown, so its limit of $2.00 cannot be checked");
    // How to go on is said to the owner, and in every refused call: with Keryx Desktop alone nobody else says it.
    for (const text of [sent("is unknown")[0]?.text ?? "", errandStop(row, () => row.spend) ?? ""]) {
      expect(text).toContain("It goes on by itself once that is repaired. Or finish it");
      expect(text).toContain(`keryx assistant errands limit ${A} none`);
    }
    row.spend = spent(0.5);
    expect(errandStop(row, () => row.spend)).toBeUndefined();
  });
});

test("every button's callback is read back", () => {
  const id = `errand-limit-${"9".repeat(15)}-ffffffff`;
  for (const verb of ["raise", "finish", "cancel"] as const satisfies readonly CardVerb[]) expect(parseCallbackData(callbackData(verb, id))).toEqual({ verb, requestId: id } as never);
});

test("the next limit is whole steps, in cents, with room above the spend", () => {
  expect([nextLimit(2, 2, 2), nextLimit(2, 3.9, 2), nextLimit(0.333, 0.4, 0.333)]).toEqual([4, 6, 0.67]);
});

describe("which calls it stops", () => {
  const at = (minute: number): string => new Date(Date.UTC(2026, 11, 22, 10, minute)).toISOString();
  const work = (id: string, state: string, sessions: [string, string, number][]): ErrandAtWork => ({
    id,
    name: id,
    state,
    limitUsd: 2,
    ...(state === "paused" ? { paused: { reason: "its limit of $2.00 is reached ($2.10 spent)" } } : {}),
    links: { sessions: sessions.map(([sessionId, project, minute]) => ({ sessionId, project, sentAt: [at(minute)] })) },
  });
  const under = (candidate: ErrandAtWork): string | undefined => errandStop(candidate, () => spent(0.1));
  const paused = work(A, "paused", [["s1", "/alpha", 1], ["shared", "/alpha", 1]]);
  const active = work(B, "active", [["s2", "/beta", 2], ["shared", "/alpha", 2]]);
  const ended = work("e-20261222-cccc", "done", [["s3", "/beta", 9]]);
  const all = [active, paused, ended];

  test("its own sends and turns, and plain sends to its session; other errands and the owner's other work go on", () => {
    const why = `errand ${A} "${A}" is paused: its limit of $2.00 is reached ($2.10 spent). The operator raises its limit on its card, or with \`keryx assistant errands limit ${A} <usd>\``;
    for (const call of [{ named: A }, { turnErrand: A }, { turnErrand: A, sessionId: "s2" }]) expect(stoppedByErrand(call, all, under)).toBe(why);
    // Another errand's name on the call does not open the session of the stopped one.
    for (const call of [{ sessionId: "s1" }, { turnErrand: B, sessionId: "s1" }, { named: B, sessionId: "s1" }]) expect(stoppedByErrand(call, all, under)).toStartWith(`${why}. This session is that errand's: send other work to another session`);
    for (const call of [{ project: "/alpha" }, { named: B, project: "/alpha" }]) expect(stoppedByErrand(call, all, under)).toStartWith(`${why}. The session this project shows may be`);
    for (const call of [{}, { named: B }, { named: B, sessionId: "s2" }, { named: B, sessionId: "shared" }, { named: B, project: "/beta" }, { named: B, turnErrand: A }, { turnErrand: B }, { sessionId: "shared" }, { sessionId: "s3" }, { sessionId: "new" }, { project: "/beta" }]) {
      expect(stoppedByErrand(call, all, under)).toBeUndefined();
    }
  });

  test("an active errand over its limit is stopped before the process has paused it", () => {
    expect(stoppedByErrand({ named: B }, all, (candidate) => errandStop(candidate, () => spent(2)))).toStartWith(`errand ${B} "${B}": its limit of $2.00 is reached ($2.00 spent). The operator raises its limit`);
  });
});
