// Shared by the daily limit's tests (ADR-0006 §3): spend on the ledger, and a limit on a temp config folder.

import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { setDailyLimit } from "./limits-write";
import { localDay, recordSpend, spendDirPath } from "./spend-ledger";

export const LIMITS_ON = { KERYX_ASSISTANT_LIMITS: "1", KERYX_SPEND_LEDGER: "1" };

/** Noon of December `day`, 2026, local time: the ledger's days are local dates. */
export const dec = (day: number, hour = 12): Date => new Date(2026, 11, day, hour);

export function limitOf(dir: string, dailyUsd: number): void {
  const written = setDailyLimit(dailyUsd, dir);
  if (!written.ok) throw new Error(`test setup: ${written.detail}`);
}

/** One model call of the assistant chat that cost `amount` dollars; undefined: a call with no known price. */
export function chatSpent(dataDir: string, amount: number | undefined, at: Date = new Date()): void {
  recordSpend(
    { sessionId: "chat", projectRoot: "/work", surface: "assistant-chat", provider: "p", model: "m", usage: { inputTokens: 10, outputTokens: 10, ...(amount === undefined ? {} : { cost: { amount, currency: "USD" } }) } },
    {
      env: LIMITS_ON,
      dataDir,
      configDir: dataDir,
      now: () => at,
      onError: (message) => {
        throw new Error(message);
      },
    },
  );
}

/** A line of the day's ledger file that no reader can use. */
export function damageLedger(dataDir: string, at: Date = new Date()): void {
  mkdirSync(spendDirPath(dataDir), { recursive: true });
  appendFileSync(path.join(spendDirPath(dataDir), `${localDay(at)}.jsonl`), "{ not json\n");
}
