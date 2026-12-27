import { describe, expect, test } from "bun:test";
import { modelPricesFromProfiles } from "./model-prices";
import type { ModelProfile } from "./model-profile";

describe("prices from profiles", () => {
  const profile = (modelId: string, input: number | "unknown", output: number | "unknown", providerId = "acme"): ModelProfile =>
    ({
      providerId,
      modelId,
      priceInputPerMillion: input === "unknown" ? { value: "unknown", source: "unknown" } : { value: input, source: "operator" },
      priceOutputPerMillion: output === "unknown" ? { value: "unknown", source: "unknown" } : { value: output, source: "operator" },
    }) as unknown as ModelProfile;

  test("numeric prices only, this provider only, unknown is absent and never zero", () => {
    const prices = modelPricesFromProfiles("acme", {
      "acme/a": profile("a", 3, 15),
      "acme/b": profile("b", "unknown", 9),
      "acme/c": profile("c", "unknown", "unknown"),
      "other/d": profile("d", 1, 1, "other"),
    });
    expect(prices).toEqual({ a: { inputPerMillion: 3, outputPerMillion: 15 }, b: { outputPerMillion: 9 } });
  });
});
