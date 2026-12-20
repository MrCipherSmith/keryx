import { describe, expect, test } from "bun:test";
import { resolveModelCapability } from "./model-capability-resolve";
import type { ModelCapabilityProfile } from "./model-capability";
import { resolveTurnReasoningEffort } from "./reasoning-effort-turn";
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";

/** A profile whose own default is `defaultEffort` (a reported value), or none when absent. */
function profileWithDefault(modelId: string, defaultEffort?: ReasoningEffortLevel): ModelCapabilityProfile {
  return resolveModelCapability({
    providerId: "acme",
    modelId,
    ...(defaultEffort !== undefined ? { reported: { "reasoning.defaultEffort": defaultEffort } } : {}),
  });
}

describe("resolveTurnReasoningEffort", () => {
  const withDefault = profileWithDefault("m-high", "high");
  const noDefault = profileWithDefault("m-none");

  test("a session /reasoning level wins over the model's default, even off", () => {
    expect(resolveTurnReasoningEffort({ effort: "low", source: "session", profile: withDefault })).toBe("low");
    expect(resolveTurnReasoningEffort({ effort: "off", source: "session", profile: withDefault })).toBe("off");
  });

  test("the model's own default wins over an env effort", () => {
    expect(resolveTurnReasoningEffort({ effort: "low", source: "env", profile: withDefault })).toBe("high");
  });

  test("the model's own default wins over the saved global effort", () => {
    expect(resolveTurnReasoningEffort({ effort: "medium", source: "global", profile: withDefault })).toBe("high");
  });

  test("the model's own default wins over the off default", () => {
    expect(resolveTurnReasoningEffort({ effort: "off", source: "default", profile: withDefault })).toBe("high");
  });

  test("a host that names no source is treated as not session", () => {
    expect(resolveTurnReasoningEffort({ effort: "low", source: undefined, profile: withDefault })).toBe("high");
  });

  test("a model with no default of its own leaves env, global and off as they are", () => {
    expect(resolveTurnReasoningEffort({ effort: "low", source: "env", profile: noDefault })).toBe("low");
    expect(resolveTurnReasoningEffort({ effort: "medium", source: "global", profile: noDefault })).toBe("medium");
    expect(resolveTurnReasoningEffort({ effort: "off", source: "default", profile: noDefault })).toBe("off");
  });

  test("an unknown profile (none resolved) keeps the host's value, absent included", () => {
    expect(resolveTurnReasoningEffort({ effort: "medium", source: "global", profile: undefined })).toBe("medium");
    expect(resolveTurnReasoningEffort({ effort: undefined, source: undefined, profile: undefined })).toBeUndefined();
    expect(resolveTurnReasoningEffort({ effort: undefined, source: undefined, profile: noDefault })).toBeUndefined();
  });

  test("a model switch applies the new model's default, and a model without one falls back", () => {
    const first = profileWithDefault("m-a", "low");
    const second = profileWithDefault("m-b", "xhigh");
    const input = { effort: "medium", source: "global" as const };
    expect(resolveTurnReasoningEffort({ ...input, profile: first })).toBe("low");
    expect(resolveTurnReasoningEffort({ ...input, profile: second })).toBe("xhigh");
    expect(resolveTurnReasoningEffort({ ...input, profile: noDefault })).toBe("medium");
  });

  test("a model switch keeps a session level on every model", () => {
    for (const profile of [profileWithDefault("m-a", "low"), profileWithDefault("m-b", "xhigh"), noDefault]) {
      expect(resolveTurnReasoningEffort({ effort: "minimal", source: "session", profile })).toBe("minimal");
    }
  });

  test("a default stored by the operator counts like any other non-global layer", () => {
    const operator = resolveModelCapability({
      providerId: "acme",
      modelId: "m-op",
      stored: {
        capabilities: { "reasoning.defaultEffort": { value: "max", source: "operator", at: "2026-12-20T00:00:00.000Z" } },
      } as never,
    });
    expect(operator.reasoning.defaultEffort.source).toBe("operator");
    expect(resolveTurnReasoningEffort({ effort: "low", source: "env", profile: operator })).toBe("max");
  });

  test("a global effort handed to the resolver is not a model default: loading without it leaves the default unknown", () => {
    // The loop loads the profile without `globalEffort`; a profile built WITH it must not be mistaken for the model's own.
    const unknown = resolveModelCapability({ providerId: "acme", modelId: "m-global" });
    expect(unknown.reasoning.defaultEffort.source).toBe("unknown");
    expect(resolveTurnReasoningEffort({ effort: "high", source: "global", profile: unknown })).toBe("high");
  });
});
