// The daily limit's file and what it says of today's spend (ADR-0006 §3).

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assistantCommand } from "../commands/assistant";
import { checkKeryxQuery } from "./keryx-allowlist";
import { dailyLimitOn, limitStop, limitVerdict, limitWords, loadLimits, parseLimits, reachesWarning } from "./limits";
import { clearDailyLimit, raiseToday, setDailyLimit } from "./limits-write";
import { chatSpent, damageLedger, dec, limitOf, LIMITS_ON } from "./limits.test-helpers";
import { assistantLimitsPath, assistantLimitsStatePath, ensureAssistantDir } from "./paths";
import { localDay } from "./spend-ledger";
import { makeDir } from "./telegram.test-helpers";

let dir: string;
beforeEach(() => {
  dir = makeDir("limits");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (day: number, env: Record<string, string> = LIMITS_ON) => limitVerdict({ dir, dataDir: dir, env, now: () => dec(day) });
/** Write `text` as the file, with no write bit. */
function rawLimits(text: string, mode = 0o400): void {
  ensureAssistantDir(dir);
  writeFileSync(assistantLimitsPath(dir), text);
  chmodSync(assistantLimitsPath(dir), mode);
}

test("limits set says when Stop for today still holds, and what ends it", async () => {
  ensureAssistantDir(dir);
  const now = new Date();
  writeFileSync(assistantLimitsStatePath(dir), JSON.stringify({ version: 1, stopped: { day: localDay(now), limitUsd: 10 } }));
  const said = async (daily: string): Promise<string> => {
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    try {
      await assistantCommand(["limits", "set", "--daily", daily, "--dir", dir], { env: LIMITS_ON });
    } finally {
      log.mockRestore();
    }
    return lines.join("\n");
  };
  expect(await said("10")).toContain('The assistant stays stopped for today: you pressed "Stop for today" at $10.00. Press Resume on its card, or set a limit above that.');
  expect(await said("12")).not.toContain("stays stopped");
});

describe("limits.json", () => {
  test("set writes it with no write bit, and clear takes it away", () => {
    expect(setDailyLimit(1, dir)).toMatchObject({ ok: true, limits: { version: 1, dailyUsd: 1, warnAt: 0.8 } });
    expect(statSync(assistantLimitsPath(dir)).mode & 0o222).toBe(0);
    expect(loadLimits(dir)).toEqual({ kind: "ok", limits: { version: 1, dailyUsd: 1, warnAt: 0.8 } });
    expect(clearDailyLimit(dir)).toMatchObject({ ok: true });
    expect(existsSync(assistantLimitsPath(dir))).toBe(false);
    expect(loadLimits(dir)).toEqual({ kind: "none" });
  });

  test("set keeps the other settings and drops a raise of today; clear keeps an errand's limit", () => {
    rawLimits(JSON.stringify({ version: 1, dailyUsd: 1, perErrandUsd: 0.5, warnAt: 0.5, today: { day: "2026-12-22", usd: 4 } }));
    setDailyLimit(2, dir);
    expect(JSON.parse(readFileSync(assistantLimitsPath(dir), "utf8"))).toEqual({ version: 1, dailyUsd: 2, perErrandUsd: 0.5, warnAt: 0.5 });
    clearDailyLimit(dir);
    expect(JSON.parse(readFileSync(assistantLimitsPath(dir), "utf8"))).toEqual({ version: 1, perErrandUsd: 0.5, warnAt: 0.5 });
    expect(at(22)).toEqual({ kind: "off" });
  });

  test("a raise is for its day only, and never lowers a limit or brings a cleared one back", () => {
    expect(raiseToday("2026-12-22", 5, dir)).toMatchObject({ ok: true });
    expect(loadLimits(dir)).toEqual({ kind: "none" });
    limitOf(dir, 1);
    raiseToday("2026-12-22", 2, dir);
    raiseToday("2026-12-22", 1.5, dir);
    const loaded = loadLimits(dir);
    if (loaded.kind !== "ok") throw new Error("not loaded");
    expect([dailyLimitOn(loaded.limits, "2026-12-22"), dailyLimitOn(loaded.limits, "2026-12-23")]).toEqual([2, 1]);
  });

  test("a document with a typo or a value out of range is refused", () => {
    for (const bad of [
      [],
      {},
      { version: 2, dailyUsd: 1 },
      { version: 1, dailyUSD: 1 },
      { version: 1, dailyUsd: 0 },
      { version: 1, dailyUsd: "1" },
      { version: 1, dailyUsd: 1, warnAt: 0 },
      { version: 1, dailyUsd: 1, warnAt: 80 },
      { version: 1, dailyUsd: 1, today: { day: "2026-13-40", usd: 2 } },
      { version: 1, dailyUsd: 1, today: { day: "2026-12-22" } },
    ]) {
      expect({ bad, ok: parseLimits(bad).ok }).toEqual({ bad, ok: false });
    }
  });
});

describe("where today's spend stands", () => {
  test("with the switch off, or no file, nothing is checked, however damaged the ledger is", () => {
    damageLedger(dir, dec(22));
    expect(at(22)).toEqual({ kind: "off" });
    limitOf(dir, 1);
    expect(at(22, { KERYX_ASSISTANT_LIMITS: "0" })).toEqual({ kind: "off" });
    expect(limitStop({ dir, dataDir: dir, env: { KERYX_ASSISTANT_LIMITS: "0" }, now: () => dec(22) })).toBeUndefined();
  });

  test("the limit itself is over it, and yesterday's spend is not today's", () => {
    limitOf(dir, 1);
    chatSpent(dir, 5, dec(21));
    for (let i = 0; i < 7; i += 1) chatSpent(dir, 0.1, dec(22));
    const under = at(22);
    expect(under).toMatchObject({ kind: "under", limitUsd: 1, unpriced: 0 });
    expect(under.kind === "under" && reachesWarning(under)).toBe(false);
    chatSpent(dir, 0.1, dec(22));
    const warned = at(22);
    expect(warned.kind === "under" && reachesWarning(warned)).toBe(true);
    // 0.1 ten times is a little under 1 in binary.
    for (let i = 0; i < 2; i += 1) chatSpent(dir, 0.1, dec(22));
    expect(at(22).kind).toBe("over");
    expect(at(23).kind).toBe("under");
  });

  test("a spend that cannot be known is unknown, never under", () => {
    limitOf(dir, 1);
    expect(at(22, { KERYX_SPEND_LEDGER: "0" })).toMatchObject({ kind: "unknown", limitUsd: 1 });
    damageLedger(dir, dec(22));
    expect(at(22)).toMatchObject({ kind: "unknown", limitUsd: 1 });
    expect(limitStop({ dir, dataDir: dir, env: LIMITS_ON, now: () => dec(22) })).toContain("spend is unknown, so the daily limit of $1.00 cannot be checked");
    // Another day's file does not matter today.
    expect(at(23)).toMatchObject({ kind: "under" });
  });

  test("a limit file that cannot be used, or that anyone could write, is unknown too", () => {
    for (const [text, mode] of [["{", 0o400], ['{"version":1,"daily":1}', 0o400], ['{"version":1,"dailyUsd":1000}', 0o600]] as const) {
      rmSync(assistantLimitsPath(dir), { force: true });
      rawLimits(text, mode);
      expect({ text, kind: at(22).kind }).toEqual({ text, kind: "unknown" });
    }
  });

  test("a call without a price is counted apart", () => {
    limitOf(dir, 1);
    chatSpent(dir, undefined, dec(22));
    expect(at(22)).toMatchObject({ kind: "under", spentUsd: 0, unpriced: 1 });
    expect(limitWords(at(22))).toMatch(/^\$0\.00 of \$\d+\.\d\d spent today, plus 1 call unpriced \(.+\), not counted in dollars$/);
  });

  test("a stop holds under the limit too, until a higher limit or the next day", () => {
    limitOf(dir, 1);
    writeFileSync(assistantLimitsStatePath(dir), JSON.stringify({ version: 1, stopped: { day: "2026-12-22", limitUsd: 1 } }));
    const stop = (day: number) => limitStop({ dir, dataDir: dir, env: LIMITS_ON, now: () => dec(day) });
    expect(stop(22)).toContain("stopped the assistant's work for today");
    expect(stop(23)).toBeUndefined();
    limitOf(dir, 2);
    expect(stop(22)).toBeUndefined();
  });
});

test("only the operator's command and the guard load the writer", () => {
  const root = path.join(import.meta.dir, "..");
  const loads = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`][^"'`]*\blimits-write(?:\.[cm]?[jt]s)?["'`]/;
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\b|\.test-helpers\.|node_modules/.test(file));
  expect(files.length).toBeGreaterThan(200);
  const importers = files.filter((file) => loads.test(readFileSync(path.join(root, file), "utf8"))).map((file) => file.split(path.sep).join("/"));
  expect(importers.sort()).toEqual(["assistant/limit-guard.ts", "commands/assistant.ts"]);
});

test("`keryx_query`, the chat's own way to run keryx, shows no limit verb that writes", () => {
  for (const verb of [["limits", "set", "--daily", "5"], ["limits", "clear"]]) expect(checkKeryxQuery(["assistant", ...verb]).ok).toBe(false);
});

describe("keryx assistant limits", () => {
  const run = async (args: string[], env: Record<string, string> = LIMITS_ON) => {
    const out: string[] = [];
    const { log, error } = console;
    console.log = console.error = (...parts: unknown[]) => void out.push(parts.map(String).join(" "));
    process.exitCode = 0;
    try {
      await assistantCommand(["limits", ...args, "--dir", dir], { env });
      return { text: out.join("\n"), code: process.exitCode };
    } finally {
      Object.assign(console, { log, error });
      process.exitCode = 0;
    }
  };

  test("set, show and clear", async () => {
    expect((await run(["show"])).text).toContain("No daily limit is set.");
    expect((await run(["set", "--daily", "1"])).text).toBe("Daily limit: $1.00. Counted: the assistant chat and the project sessions it drives.");
    expect(loadLimits(dir)).toMatchObject({ kind: "ok", limits: { dailyUsd: 1 } });
    chatSpent(dir, 0.25);
    expect((await run(["show"])).text).toContain("Spent today: $0.25");
    expect(JSON.parse((await run(["show", "--json"])).text)).toMatchObject({ schemaVersion: 1, enabled: true, file: { kind: "ok" }, today: { kind: "under", spentUsd: 0.25 } });
    expect((await run(["show"], { KERYX_ASSISTANT_LIMITS: "0" })).text).toContain("note: limits are off in this shell");
    expect((await run(["clear"])).text).toBe("No daily limit is set.");
    expect(loadLimits(dir)).toEqual({ kind: "none" });
  });

  test("the limit an errand starts with is set and cleared apart from the day's", async () => {
    expect((await run(["set", "--per-errand", "2"])).text).toBe("Limit of an errand: $2.00, for errands started from now on.");
    expect(loadLimits(dir)).toMatchObject({ limits: { perErrandUsd: 2, warnAt: 0.8 } });
    limitOf(dir, 1);
    raiseToday("2026-12-22", 3, dir);
    await run(["set", "--per-errand", "2.5"]);
    expect(loadLimits(dir)).toMatchObject({ limits: { dailyUsd: 1, perErrandUsd: 2.5, today: { usd: 3 } } });
    expect((await run(["show"])).text).toContain("An errand starts with a limit of $2.50.");
    expect((await run(["set", "--per-errand", "2", "--daily", "4"])).code).toBe(1);
    expect((await run(["clear", "--per-errand"])).text).toBe("Errands started from now on have no limit of their own.");
    expect(loadLimits(dir)).toMatchObject({ limits: { dailyUsd: 1, today: { usd: 3 } } });
    await run(["clear"]);
    expect(loadLimits(dir)).toEqual({ kind: "none" });
    await run(["set", "--per-errand", "2"]);
    await run(["clear", "--per-errand"]);
    expect(loadLimits(dir)).toEqual({ kind: "none" });
  });

  test("a value that is no amount changes nothing", async () => {
    limitOf(dir, 1);
    for (const args of [["set"], ["set", "--daily", "0"], ["set", "--daily", "-1"], ["set", "--daily", "1e9"], ["set", "--daily", "ten"], ["set", "--per-errand", "0"], ["raise"]]) expect((await run(args)).code).toBe(1);
    expect(loadLimits(dir)).toMatchObject({ limits: { dailyUsd: 1 } });
  });
});
