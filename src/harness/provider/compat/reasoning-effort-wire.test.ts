// Flow 550 (ADR-0001 P3): the one compat effort rule, read from resolved profiles of
// real curated rows and from fixture rows. `openai-compat-effort.test.ts` checks that
// the engine's payload and its `reasoningEffortSent` both follow it.
import { describe, expect, test } from "bun:test";
import type { PartialCapabilities } from "../../routing/model-capability";
import type { CuratedCapabilityRow } from "../../routing/model-capability-curated";
import { resolveModelCapability } from "../../routing/model-capability-resolve";
import { compatReasoningEffortOnWire, isWritableCompatPayloadKey, RESERVED_COMPAT_PAYLOAD_KEYS } from "./reasoning-effort-wire";

const curated = (providerId: string, modelId: string) => resolveModelCapability({ providerId, modelId });

function fixture(values: PartialCapabilities) {
  const rows: CuratedCapabilityRow[] = [{ provider: "fixture", model: "*", values, mirrors: "test fixture" }];
  return resolveModelCapability({ providerId: "fixture", modelId: "m", rows });
}

const FIELD: PartialCapabilities = {
  "reasoning.levels": ["low", "high", "max"],
  "reasoning.clamp": { medium: "high" },
  "reasoning.wire": { kind: "field", path: "reasoning_effort" },
};

describe("curated rows", () => {
  test("a level the model accepts is written as asked", () => {
    expect(compatReasoningEffortOnWire(curated("deepseek", "deepseek-v4-pro"), "high")).toEqual({
      kind: "write",
      path: ["reasoning_effort"],
      support: { kind: "sent", level: "high", accepted: ["low", "high", "max"] },
    });
  });

  test("a level it does not accept is clamped, and says so", () => {
    expect(compatReasoningEffortOnWire(curated("deepseek", "deepseek-v4-pro"), "medium").support).toEqual({
      kind: "sent",
      level: "high",
      clampedFrom: "medium",
      accepted: ["low", "high", "max"],
    });
  });

  test("an OpenRouter family with known levels goes through the gateway's nested field", () => {
    const decision = compatReasoningEffortOnWire(curated("openrouter", "deepseek/deepseek-v4-pro"), "xhigh");
    expect(decision).toMatchObject({ kind: "write", support: { kind: "sent", level: "high", clampedFrom: "xhigh" } });
  });

  test("an unknown OpenRouter family has a wire but no levels", () => {
    expect(compatReasoningEffortOnWire(curated("openrouter", "acme/unknown-x"), "high")).toEqual({
      kind: "skip",
      support: { kind: "not-sent", reason: "no-levels" },
    });
  });

  test("a model with no declared wire, or no profile at all, writes nothing", () => {
    expect(compatReasoningEffortOnWire(curated("grok", "grok-4.6"), "high").support).toEqual({ kind: "not-sent", reason: "no-wire" });
    expect(compatReasoningEffortOnWire(undefined, "high").support).toEqual({ kind: "not-sent", reason: "no-wire" });
  });

  test("a level that resolves to off is never written", () => {
    // `off` among the accepted levels is what a request below the model's lowest real level falls to.
    const profile = fixture({ "reasoning.levels": ["off", "high"], "reasoning.clamp": {}, "reasoning.wire": { kind: "field", path: "reasoning_effort" } });
    expect(compatReasoningEffortOnWire(profile, "low")).toEqual({ kind: "skip", support: { kind: "not-sent", reason: "no-levels" } });
  });

  test("off writes nothing", () => {
    expect(compatReasoningEffortOnWire(curated("deepseek", "deepseek-v4-pro"), "off").support).toEqual({ kind: "not-sent", reason: "off" });
    expect(compatReasoningEffortOnWire(undefined, "off").support).toEqual({ kind: "not-sent", reason: "off" });
  });
});

describe("a wire path is refused at a reserved or prototype key", () => {
  for (const path of ["model", "messages", "messages.0", "stream", "tools.0.function", "__proto__.polluted", "constructor.x", "reasoning.prototype", "reasoning..effort"]) {
    test(path, () => {
      expect(compatReasoningEffortOnWire(fixture({ ...FIELD, "reasoning.wire": { kind: "field", path } }), "high")).toEqual({
        kind: "skip",
        support: { kind: "not-sent", reason: "reserved-path" },
      });
    });
  }

  test("the reserved set is the one the requestParams merge refuses", () => {
    expect([...RESERVED_COMPAT_PAYLOAD_KEYS].sort()).toEqual(["messages", "model", "stream", "tools"]);
    for (const key of [...RESERVED_COMPAT_PAYLOAD_KEYS, "__proto__", "constructor", "prototype"]) expect(isWritableCompatPayloadKey(key)).toBe(false);
    for (const key of ["max_tokens", "reasoning_effort", "reasoning_split"]) expect(isWritableCompatPayloadKey(key)).toBe(true);
  });
});

describe("a requestParams key at the wire's head overrides the level", () => {
  test("top-level key", () => {
    expect(compatReasoningEffortOnWire(fixture(FIELD), "low", { reasoning_effort: "max" })).toEqual({
      kind: "skip",
      support: { kind: "overridden", key: "reasoning_effort" },
    });
  });

  test("the head of a nested path, even for off and unknown levels", () => {
    const nested = fixture({ "reasoning.wire": { kind: "field", path: "reasoning.effort" } });
    expect(compatReasoningEffortOnWire(nested, "high", { reasoning: { effort: "low" } }).support).toEqual({ kind: "overridden", key: "reasoning" });
    expect(compatReasoningEffortOnWire(nested, "off", { reasoning: {} }).support).toEqual({ kind: "overridden", key: "reasoning" });
  });

  test("a model with no wire still reports an effort the provider's requestParams sets", () => {
    const params = { reasoning_effort: "max" };
    expect(compatReasoningEffortOnWire(fixture({}), "low", params)).toEqual({ kind: "skip", support: { kind: "overridden", key: "reasoning_effort" } });
    expect(compatReasoningEffortOnWire(fixture({}), "off", params).support).toEqual({ kind: "overridden", key: "reasoning_effort" });
    expect(compatReasoningEffortOnWire(undefined, "high", { reasoning: { effort: "low" } }).support).toEqual({ kind: "overridden", key: "reasoning" });
    // A reasoning object without its own effort sets no level: nothing is reported as sent.
    expect(compatReasoningEffortOnWire(undefined, "high", { reasoning: { enabled: true } }).support).toEqual({ kind: "not-sent", reason: "no-wire" });
    expect(compatReasoningEffortOnWire(curated("grok", "grok-4.6"), "high", params).support).toEqual({ kind: "overridden", key: "reasoning_effort" });
  });

  test("a refused or non-field wire still reports it", () => {
    const refused = fixture({ ...FIELD, "reasoning.wire": { kind: "field", path: "messages.0" } });
    expect(compatReasoningEffortOnWire(refused, "high", { reasoning_effort: "max" }).support).toEqual({ kind: "overridden", key: "reasoning_effort" });
    expect(compatReasoningEffortOnWire(fixture({ ...FIELD, "reasoning.wire": { kind: "adaptive" } }), "high", { reasoning_effort: "max" }).support).toEqual({
      kind: "overridden",
      key: "reasoning_effort",
    });
  });

  test("a key that is no effort field changes nothing when there is no wire", () => {
    expect(compatReasoningEffortOnWire(fixture({}), "high", { reasoning_split: true, max_tokens: 7 }).support).toEqual({ kind: "not-sent", reason: "no-wire" });
    expect(compatReasoningEffortOnWire(undefined, "high", {}).support).toEqual({ kind: "not-sent", reason: "no-wire" });
  });

  test("an unrelated key changes nothing", () => {
    expect(compatReasoningEffortOnWire(fixture(FIELD), "high", { reasoning_split: true }).kind).toBe("write");
  });
});
