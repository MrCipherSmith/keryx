// ADR-0001 (docs/decisions/model-profiles) flow P2 — the cost estimate reads the
// resolved capability profile. Every expected figure is a literal worked out from
// the formula it replaced (cached input at 0.5 for OpenAI and Codex, 0.1 reads
// and 1.25 writes for Anthropic, full price elsewhere). Temp config dirs only.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProviderAccount } from "../../lib/provider-accounts";
import { setModelCapabilityField } from "./model-profile";
import { estimateTaskCostUsd, estimateTurnCostUsd, readTurnCostProfile } from "./turn-cost";

const MODEL = "cost-fixture";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keryx-turn-cost-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** $4 per million input tokens, $10 per million output tokens. */
async function price(providerId: string): Promise<void> {
  await setModelCapabilityField(providerId, MODEL, { path: "price.input", value: 4 }, dir);
  await setModelCapabilityField(providerId, MODEL, { path: "price.output", value: 10 }, dir);
}

/** 1M input and 200k output tokens, with the given cache counts inside the input. */
function bill(providerId: string, cacheRead?: number, cacheWrite?: number): number | undefined {
  return estimateTaskCostUsd(readTurnCostProfile(providerId, MODEL, dir), 1_000_000, 200_000, cacheRead, cacheWrite);
}

describe("cost is unchanged by the move to the capability profile", () => {
  test.each([
    // provider, read + write, read only, write only, no cache
    ["openai", 4.8, 4.8, 6, 6],
    ["openai-codex", 4.8, 4.8, 6, 6],
    ["anthropic", 4.14, 3.84, 6.3, 6],
    ["openrouter", 6, 6, 6, 6],
  ] as const)("%s", async (providerId, both, readOnly, writeOnly, none) => {
    await price(providerId);
    expect(bill(providerId, 600_000, 300_000)).toBeCloseTo(both, 10);
    expect(bill(providerId, 600_000)).toBeCloseTo(readOnly, 10);
    expect(bill(providerId, 0, 300_000)).toBeCloseTo(writeOnly, 10);
    expect(bill(providerId)).toBeCloseTo(none, 10);
  });

  test("an openai-codex-2 account bills like its type", async () => {
    const account = addProviderAccount("openai-codex", {}, dir);
    expect(account).toBe("openai-codex-2");
    await price(account);
    expect(bill(account, 600_000, 300_000)).toBeCloseTo(4.8, 10);
  });

  test("cache counts are clamped to the input tokens, reads first", async () => {
    await price("anthropic");
    expect(bill("anthropic", 2_000_000, 300_000)).toBeCloseTo(2.4, 10);
    expect(bill("anthropic", 600_000, 900_000)).toBeCloseTo(4.24, 10);
    expect(bill("anthropic", -1, -1)).toBeCloseTo(6, 10);
  });
});

describe("the ratios come from the resolved profile", () => {
  test.each([
    ["openai", 4.08],
    ["openrouter", 4.08],
  ] as const)("an operator cache.readRatio changes the bill: %s", async (providerId, expected) => {
    await price(providerId);
    await setModelCapabilityField(providerId, MODEL, { path: "cache.readRatio", value: 0.2 }, dir);
    expect(bill(providerId, 600_000, 300_000)).toBeCloseTo(expected, 10);
  });

  test("an operator cache.writeRatio changes the bill", async () => {
    await price("openai");
    await setModelCapabilityField("openai", MODEL, { path: "cache.writeRatio", value: 2 }, dir);
    expect(bill("openai", 600_000, 300_000)).toBeCloseTo(6, 10);
  });

  test("the turn footer's estimate reads the same profile", async () => {
    await price("anthropic");
    const usd = estimateTurnCostUsd({
      providerId: "anthropic",
      modelId: MODEL,
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 300_000,
      userConfigDir: dir,
    });
    expect(usd).toBeCloseTo(4.14, 10);
  });
});

describe("an unknown price gives no number", () => {
  test("no profile", () => {
    expect(estimateTaskCostUsd(undefined, 1_000_000, 200_000)).toBeUndefined();
  });

  test("a model with no stored or curated price, although its ratio is known", () => {
    expect(readTurnCostProfile("anthropic", MODEL, dir)?.cache.readRatio.value).toBe(0.1);
    expect(bill("anthropic", 600_000)).toBeUndefined();
  });

  test.each(["price.input", "price.output"] as const)("only %s is known", async (path) => {
    await setModelCapabilityField("openai", MODEL, { path, value: 4 }, dir);
    expect(bill("openai")).toBeUndefined();
  });
});
