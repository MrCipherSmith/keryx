// Model prices read from the operator's model profiles. Numeric fields only: an
// "unknown" price is passed on as absent, never as zero.
import { loadModelProfiles, type ModelProfile } from "./model-profile";

/** One model's price per million tokens. An unpriced axis is absent (never `0`, never a guess). */
export interface ModelPrice {
  readonly inputPerMillion?: number | undefined;
  readonly outputPerMillion?: number | undefined;
}

/** Prices keyed by model id, for one provider's catalogue. */
export type ModelPrices = Readonly<Record<string, ModelPrice>>;

/**
 * Prices for one provider's models out of the operator's profiles, numeric fields
 * only. A model with no known price on either axis is left out entirely.
 */
export function modelPricesFromProfiles(
  providerId: string,
  profiles: Readonly<Record<string, ModelProfile>>,
): ModelPrices {
  const prices: Record<string, { inputPerMillion?: number; outputPerMillion?: number }> = {};
  for (const profile of Object.values(profiles)) {
    if (profile.providerId !== providerId) continue;
    const input = profile.priceInputPerMillion.value;
    const output = profile.priceOutputPerMillion.value;
    const price: { inputPerMillion?: number; outputPerMillion?: number } = {};
    if (typeof input === "number") price.inputPerMillion = input;
    if (typeof output === "number") price.outputPerMillion = output;
    if (price.inputPerMillion !== undefined || price.outputPerMillion !== undefined) prices[profile.modelId] = price;
  }
  return prices;
}

/** The session provider's prices as the operator's profiles (plus the curated seed) hold them. Never throws. */
export function loadModelPrices(providerId: string, dir?: string): ModelPrices {
  try {
    return modelPricesFromProfiles(providerId, loadModelProfiles(dir));
  } catch {
    return {};
  }
}
