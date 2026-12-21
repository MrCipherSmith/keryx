import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadModelCapabilityProfile, resolveModelCapability } from "./model-capability-resolve";
import { setModelCapabilityField } from "./model-profile";
import { resolveSessionCapability } from "./session-capability";
import { saveShellConfig } from "../../lib/shell-config";
import type { ModelCapabilityProfile } from "./model-capability";
import { decideTurnReasoningEffort, loadModelOwnDefaultEffort, modelOwnDefaultEffort, nearestPublishedLevel, resolveTurnReasoningEffort } from "./reasoning-effort-turn";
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

  describe("a saved global level never poses as, or outranks, the model's own default (review F-006)", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });
    /** A config dir whose saved global effort is `low`: what `ShellConfig.reasoningEffort` holds for the session. */
    const storeWithSavedLow = (): string => {
      const dir = mkdtempSync(path.join(tmpdir(), "keryx-turn-effort-"));
      dirs.push(dir);
      saveShellConfig({ reasoningEffort: "low" }, dir);
      return dir;
    };
    /** The profile the loop reads (`resolveSessionCapability`, as `agentCapability` calls it), with every load's options kept. */
    const loopProfile = (modelId: string, dir: string) => {
      const loads: object[] = [];
      const { profile } = resolveSessionCapability({}, { providerId: "acme", modelId, dir }, (providerId, id, options) => {
        loads.push(options ?? {});
        return loadModelCapabilityProfile(providerId, id, options);
      });
      return { profile, loads };
    };

    test("handed to the resolver, a global level is tagged `operator`, the tag of a model's own default", () => {
      // Why the loop must never pass it: the profile could no longer tell the two apart.
      expect(resolveModelCapability({ providerId: "acme", modelId: "m-global", globalEffort: "low" }).reasoning.defaultEffort).toMatchObject({
        value: "low",
        source: "operator",
      });
    });

    test("the loop's profile load never passes the global level, so a model with no default keeps the global level at its own tier", () => {
      const { profile, loads } = loopProfile("m-global", storeWithSavedLow());
      expect(loads).toHaveLength(1);
      expect(loads[0]).not.toHaveProperty("globalEffort");
      expect(profile?.reasoning.defaultEffort.source).toBe("unknown");
      expect(resolveTurnReasoningEffort({ effort: "low", source: "global", profile })).toBe("low");
    });

    test("over a model's own default the saved global level loses, and the default is the model's, not the global level", async () => {
      const dir = storeWithSavedLow();
      await setModelCapabilityField("acme", "m-own", { path: "reasoning.defaultEffort", value: "high" }, dir);
      const { profile } = loopProfile("m-own", dir);
      expect(profile?.reasoning.defaultEffort).toMatchObject({ value: "high", source: "operator" });
      expect(resolveTurnReasoningEffort({ effort: "low", source: "global", profile })).toBe("high");
    });
  });
});

describe("decideTurnReasoningEffort (the one rule: a level and its tier)", () => {
  test("a session level wins and keeps its tier, even off and even with a model default", () => {
    expect(decideTurnReasoningEffort({ effort: "off", source: "session", modelDefault: "high" })).toEqual({ effort: "off", tier: "session" });
  });

  test("the model's own default outranks every host tier below the session, the native `config` tier included", () => {
    for (const source of ["env", "global", "config", "default", undefined] as const) {
      expect(decideTurnReasoningEffort({ effort: "low", source, modelDefault: "high" })).toEqual({ effort: "high", tier: "model" });
    }
  });

  test("with no model default the host's own level and tier stand, untouched", () => {
    expect(decideTurnReasoningEffort({ effort: "low", source: "config", modelDefault: undefined })).toEqual({ effort: "low", tier: "config" });
    expect(decideTurnReasoningEffort({ effort: undefined, source: undefined, modelDefault: undefined })).toEqual({ effort: undefined, tier: undefined });
  });

  test("the model's default is clamped to the levels the candidate publishes (owner: «Ограничить уровнями»); a session level is not", () => {
    const published = ["none", "low", "medium", "high"];
    expect(decideTurnReasoningEffort({ effort: "off", source: "config", modelDefault: "xhigh", allowed: published })).toEqual({ effort: "high", tier: "model" });
    expect(decideTurnReasoningEffort({ effort: "max", source: "session", modelDefault: "xhigh", allowed: published })).toEqual({ effort: "max", tier: "session" });
    // «Вверх до low»: a `minimal` default on a candidate without `minimal` reasons at `low`; it never turns reasoning off.
    expect(decideTurnReasoningEffort({ effort: "off", source: "config", modelDefault: "minimal", allowed: published })).toEqual({ effort: "low", tier: "model" });
  });

  test("resolveTurnReasoningEffort is the decision's level", () => {
    const profile = resolveModelCapability({ providerId: "acme", modelId: "m-high", reported: { "reasoning.defaultEffort": "high" } });
    for (const source of ["session", "env", "global", "config", "default"] as const) {
      expect(resolveTurnReasoningEffort({ effort: "low", source, profile })).toBe(decideTurnReasoningEffort({ effort: "low", source, modelDefault: "high" }).effort);
    }
  });
});

describe("nearestPublishedLevel", () => {
  test("a published level is kept, an unpublished one goes to the nearest published one", () => {
    expect(nearestPublishedLevel("medium", ["none", "low", "medium", "high"])).toBe("medium");
    expect(nearestPublishedLevel("xhigh", ["none", "low", "medium", "high"])).toBe("high");
    expect(nearestPublishedLevel("max", ["none", "low", "medium", "high"])).toBe("high");
    expect(nearestPublishedLevel("minimal", ["low", "high"])).toBe("low");
  });

  test("`none` is off, and a tie goes to the lower, cheaper level, whatever order the levels are published in", () => {
    expect(nearestPublishedLevel("high", ["none"])).toBe("off");
    expect(nearestPublishedLevel("medium", ["low", "high"])).toBe("low");
    expect(nearestPublishedLevel("medium", ["high", "low"])).toBe("low");
  });

  test("a level that reasons never clamps to off while the candidate publishes one that reasons (owner: «Вверх до low»)", () => {
    expect(nearestPublishedLevel("minimal", ["none", "low", "medium", "high"])).toBe("low");
    expect(nearestPublishedLevel("minimal", ["high", "medium", "low", "none"])).toBe("low");
    expect(nearestPublishedLevel("low", ["none", "high"])).toBe("high");
    expect(nearestPublishedLevel("off", ["none", "low"])).toBe("off");
    expect(nearestPublishedLevel("off", ["low", "high"])).toBe("low");
  });

  test("no published levels (or none keryx knows) leaves the level as it is", () => {
    expect(nearestPublishedLevel("xhigh", undefined)).toBe("xhigh");
    expect(nearestPublishedLevel("xhigh", [])).toBe("xhigh");
    expect(nearestPublishedLevel("xhigh", ["turbo"])).toBe("xhigh");
  });
});

describe("modelOwnDefaultEffort / loadModelOwnDefaultEffort", () => {
  test("an unknown default is no default", () => {
    expect(modelOwnDefaultEffort(profileWithDefault("m-none"))).toBeUndefined();
    expect(modelOwnDefaultEffort(undefined)).toBeUndefined();
    expect(modelOwnDefaultEffort(profileWithDefault("m-low", "low"))).toBe("low");
  });

  test("a profile that cannot be loaded has no default; a loaded one gives its own", () => {
    expect(loadModelOwnDefaultEffort({ providerId: "acme", modelId: "m" }, () => { throw new Error("unreadable store"); })).toBeUndefined();
    expect(loadModelOwnDefaultEffort({ providerId: "acme", modelId: "m-high" }, (providerId, modelId) => profileWithDefault(modelId, "high"))).toBe("high");
  });
});
