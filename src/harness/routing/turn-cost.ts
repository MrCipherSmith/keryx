import type { ModelCapabilityProfile } from "./model-capability";
import { loadModelCapabilityProfile } from "./model-capability-resolve";

/**
 * Cost of one request from the resolved capability profile (ADR-0001 model
 * profiles). `undefined` when either price is `"unknown"` or `profile` itself
 * is — never a fabricated number, mirroring `NumericProfileField`'s own
 * "unknown, never 0" contract. `cacheReadTokens` (flow 354, L-11) and
 * `cacheWriteTokens` (flow 387 T16) are disjoint SUBSETS of `inputTokens`
 * (never additional to it — see `NormalizedUsage.cacheReadTokens`'s own doc),
 * billed at the input price times `cache.readRatio` / `cache.writeRatio`. An
 * unknown ratio bills those tokens at the FULL input price, never a guessed
 * discount. Absent/`0` cache counts are all full price.
 *
 * Pure: an account (`openai-codex-2`) is billed like its type because the
 * resolver matched the profile's curated rows by provider type (review finding
 * ARC-W3-F-011).
 */
export function estimateTaskCostUsd(
  profile: ModelCapabilityProfile | undefined,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens?: number,
  cacheWriteTokens?: number,
): number | undefined {
  if (profile === undefined) return undefined;
  const priceIn = profile.price.input.value;
  const priceOut = profile.price.output.value;
  if (priceIn === "unknown" || priceOut === "unknown") return undefined;
  const { readRatio, writeRatio } = profile.cache;
  const cacheReadMultiplier = readRatio.value === "unknown" ? 1 : readRatio.value;
  const cacheWriteMultiplier = writeRatio.value === "unknown" ? 1 : writeRatio.value;
  const cacheRead = cacheReadTokens !== undefined && cacheReadTokens > 0 ? Math.min(cacheReadTokens, inputTokens) : 0;
  // Reads and writes are disjoint subsets: clamp the write count to what the
  // reads left over so the pair can never exceed `inputTokens` (no double counting).
  const cacheWrite = cacheWriteTokens !== undefined && cacheWriteTokens > 0 ? Math.min(cacheWriteTokens, inputTokens - cacheRead) : 0;
  const fullPriceInputTokens = inputTokens - cacheRead - cacheWrite;
  const inputCost =
    (fullPriceInputTokens / 1_000_000) * priceIn +
    (cacheRead / 1_000_000) * priceIn * cacheReadMultiplier +
    (cacheWrite / 1_000_000) * priceIn * cacheWriteMultiplier;
  return inputCost + (outputTokens / 1_000_000) * priceOut;
}

/**
 * Flow 468 (AC20) — the running cost of a turn for the busy footer: the same
 * estimate `recordTurnTaskCostBestEffort` records, from the model's resolved
 * capability profile. `undefined` when the price is not known (so the footer
 * shows no cost rather than a guess) or the profile store cannot be read.
 */
export function estimateTurnCostUsd(input: {
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly userConfigDir?: string;
}): number | undefined {
  return estimateTaskCostUsd(
    readTurnCostProfile(input.providerId, input.modelId, input.userConfigDir),
    input.inputTokens,
    input.outputTokens,
    input.cacheReadTokens,
    input.cacheWriteTokens,
  );
}

/** The profile a turn is priced from; an account id resolves to its type's curated rows. */
export function readTurnCostProfile(providerId: string, modelId: string, userConfigDir?: string): ModelCapabilityProfile | undefined {
  try {
    return loadModelCapabilityProfile(providerId, modelId, userConfigDir === undefined ? {} : { dir: userConfigDir });
  } catch {
    // An unreadable profile store means "price unknown", never an error in the turn.
    return undefined;
  }
}
