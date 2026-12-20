// Flow 550 (ADR-0001 P3, AC6): what a requested effort does for a model, read from
// resolved profiles of real curated rows, plus the one line the hosts print.
import { describe, expect, test } from "bun:test";
import { resolveModelCapability } from "./model-capability-resolve";
import { describeReasoningEffortSupport, formatReasoningEffortSupport, reasoningEffortSupport } from "./reasoning-effort-support";

const profile = (providerId: string, modelId: string) => resolveModelCapability({ providerId, modelId });

describe("reasoningEffortSupport", () => {
  test("a level the compat model accepts is sent as asked", () => {
    expect(reasoningEffortSupport(profile("deepseek", "deepseek-v4-pro"), "high")).toEqual({
      kind: "sent",
      level: "high",
      accepted: ["low", "high", "max"],
    });
  });

  test("a level the compat model does not accept is clamped, and says so", () => {
    expect(reasoningEffortSupport(profile("deepseek", "deepseek-v4-pro"), "medium")).toEqual({
      kind: "sent",
      level: "high",
      clampedFrom: "medium",
      accepted: ["low", "high", "max"],
    });
  });

  test("an OpenRouter family with known levels is sent through the gateway's field", () => {
    expect(reasoningEffortSupport(profile("openrouter", "deepseek/deepseek-v4-pro"), "xhigh")).toMatchObject({
      kind: "sent",
      level: "high",
      clampedFrom: "xhigh",
    });
  });

  test("an unknown OpenRouter family has a wire but no levels, so nothing is sent", () => {
    expect(reasoningEffortSupport(profile("openrouter", "acme/unknown-x"), "high")).toEqual({ kind: "not-sent", reason: "no-levels" });
  });

  test("a compat model with no declared wire sends nothing", () => {
    expect(reasoningEffortSupport(profile("grok", "grok-4.7"), "high")).toEqual({ kind: "not-sent", reason: "no-wire" });
    expect(reasoningEffortSupport(profile("ollama", "llama3"), "high")).toEqual({ kind: "not-sent", reason: "no-wire" });
  });

  test("off sends nothing, on every api", () => {
    for (const p of [profile("deepseek", "deepseek-v4-pro"), profile("anthropic", "claude-opus-4-5"), profile("openai", "gpt-5.2")]) {
      expect(reasoningEffortSupport(p, "off")).toEqual({ kind: "not-sent", reason: "off" });
    }
  });

  test("a native adapter always sends a level, clamped to the model's levels", () => {
    expect(reasoningEffortSupport(profile("anthropic", "claude-opus-4-5"), "minimal")).toMatchObject({
      kind: "sent",
      level: "low",
      clampedFrom: "minimal",
    });
    expect(reasoningEffortSupport(profile("openai", "gpt-5.2"), "max")).toMatchObject({ kind: "sent", level: "high", clampedFrom: "max" });
    expect(reasoningEffortSupport(profile("anthropic", "claude-opus-4-5"), "high")).toEqual({
      kind: "sent",
      level: "high",
      accepted: ["low", "medium", "high", "xhigh", "max"],
    });
  });

  test("a native model with unknown levels still sends the level asked", () => {
    const unknownLevels = resolveModelCapability({ providerId: "acme", modelId: "native-9", reported: { api: "anthropic-messages" } });
    expect(reasoningEffortSupport(unknownLevels, "medium")).toEqual({ kind: "sent", level: "medium" });
  });

  test("a model whose api is unknown sends nothing it can vouch for", () => {
    expect(reasoningEffortSupport(resolveModelCapability({ providerId: "acme", modelId: "mystery" }), "high")).toEqual({
      kind: "not-sent",
      reason: "unknown-api",
    });
  });
});

describe("formatReasoningEffortSupport", () => {
  test("a clamped level names the ask and the accepted levels", () => {
    expect(describeReasoningEffortSupport(profile("deepseek", "deepseek-v4-pro"), "medium")).toBe(
      "deepseek/deepseek-v4-pro gets high (asked medium; accepts low, high, max)",
    );
  });

  test("an accepted level is just reported", () => {
    expect(describeReasoningEffortSupport(profile("deepseek", "deepseek-v4-pro"), "max")).toBe("deepseek/deepseek-v4-pro gets max");
    expect(describeReasoningEffortSupport(profile("anthropic", "claude-opus-4-5"), "high")).toBe("anthropic/claude-opus-4-5 gets high");
  });

  test("each reason a level is not sent reads on its own", () => {
    expect(describeReasoningEffortSupport(profile("grok", "grok-4.7"), "high")).toBe(
      "grok/grok-4.7: no effort is sent — keryx knows no effort field for this model on its API",
    );
    expect(describeReasoningEffortSupport(profile("openrouter", "acme/unknown-x"), "high")).toBe(
      "openrouter/acme/unknown-x: no effort is sent — keryx knows no effort levels for this model",
    );
    expect(describeReasoningEffortSupport(profile("anthropic", "claude-opus-4-5"), "off")).toBe(
      "anthropic/claude-opus-4-5: no effort is sent — reasoning effort is off",
    );
    expect(formatReasoningEffortSupport("acme/mystery", "high", { kind: "not-sent", reason: "unknown-api" })).toBe(
      "acme/mystery: no effort is sent — keryx does not know which API this model uses",
    );
  });
});
