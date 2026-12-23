import { describe, expect, test } from "bun:test";
import { CLAUDE_MODEL_ALIAS } from "./claude-model-alias";
import { MODEL_TIERS, pinHintsFor, resolveTierModel, TIER_RANK_HINTS, type DiscoveredProvider, type ModelTier } from "./model-tier";
import { resolveTaskTierModel, type TaskTierModel, type TaskTierModelInput } from "./task-tier-model";

// Made-up models of a made-up provider: only the size words and versions matter.
const catalogOf = (...models: string[]): DiscoveredProvider[] => [{ name: "acme", models }];
const THREE = catalogOf("acme-mini-2", "acme-medium-3", "acme-large-4", "acme-large-5", "acme-mini-3");

function resolve(tier: string | undefined, catalog: DiscoveredProvider[], over: Partial<TaskTierModelInput> = {}): TaskTierModel {
  return resolveTaskTierModel({ tier, catalog, host: "keryx-shell", session: { providerId: "acme", modelId: "acme-medium-3" }, ...over });
}
const models = (catalog: DiscoveredProvider[], over: Partial<TaskTierModelInput> = {}): Record<ModelTier, string | null> =>
  Object.fromEntries(MODEL_TIERS.map((tier) => [tier, resolve(tier, catalog, over).model])) as Record<ModelTier, string | null>;

/** Every fallback keeps the session's model and says why. */
function expectKept(record: TaskTierModel, reasonId: string, session = { providerId: "acme", modelId: "acme-medium-3" }): void {
  expect(record).toMatchObject({
    source: "session-fallback",
    inherit: true,
    provider: session.providerId === "" ? null : session.providerId,
    model: session.modelId === "" ? null : session.modelId,
    reason_id: reasonId,
  });
  expect(record.reason).toContain("keeps the session's model");
}

describe("AC3: a tier names a size class of the provider, not a step from the session", () => {
  test("three classes: one per tier, newest generation first, whatever the session runs on", () => {
    const expected = { deep: "acme-large-5", standard: "acme-medium-3", light: "acme-mini-3" };
    for (const modelId of ["acme-large-5", "acme-large-4", "acme-medium-3", "acme-mini-2"]) {
      expect(models(THREE, { session: { providerId: "acme", modelId } })).toEqual(expected);
    }
  });

  test("the reviewer's rule stays relative on the same input", () => {
    const onMini = { providerId: "acme", modelId: "acme-mini-3" };
    expect(resolveTierModel(onMini, "standard", THREE).modelId).toBe("acme-mini-3");
    expect(resolve("standard", THREE, { session: onMini }).model).toBe("acme-medium-3");
  });

  test("the record names provider, model, source and placement, and survives JSON", () => {
    const record = resolve("deep", THREE);
    expect(record).toMatchObject({
      tier: "deep",
      host: "keryx-shell",
      provider: "acme",
      model: "acme-large-5",
      inherit: false,
      source: "discovered",
      reason_id: "size-class",
    });
    expect(record.placement?.classes).toEqual([["acme-large-5", "acme-large-4"], ["acme-medium-3"], ["acme-mini-3", "acme-mini-2"]]);
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
  });

  test("two classes: standard takes the larger, and the record says so", () => {
    const two = catalogOf("acme-mini-3", "acme-large-5");
    const session = { providerId: "acme", modelId: "acme-mini-3" };
    expect(models(two, { session })).toEqual({ deep: "acme-large-5", standard: "acme-large-5", light: "acme-mini-3" });
    expect(resolve("standard", two, { session }).reason).toContain("two size classes: deep and standard take the larger");
  });

  test("one class: all tiers share it, and the record says so", () => {
    const one = catalogOf("acme-large-4", "acme-large-5");
    const session = { providerId: "acme", modelId: "acme-large-4" };
    expect(models(one, { session })).toEqual({ deep: "acme-large-5", standard: "acme-large-5", light: "acme-large-5" });
    expect(resolve("light", one, { session }).reason).toContain("one size class");
  });

  test("more than three classes: the ends and the middle, the larger of two middles", () => {
    const four = catalogOf("acme-ultra-1", "acme-large-1", "acme-medium-1", "acme-mini-1");
    expect(models(four, { session: { providerId: "acme", modelId: "acme-mini-1" } })).toEqual({
      deep: "acme-ultra-1",
      standard: "acme-large-1",
      light: "acme-mini-1",
    });
  });

  test("the session's own model counts when a stale list leaves it out", () => {
    const session = { providerId: "acme", modelId: "acme-large-6" };
    const record = resolve("deep", THREE, { session });
    expect(record.model).toBe("acme-large-6");
    expect(record.reason).toContain('the session\'s own "acme-large-6", which provider "acme" did not report');
    expect(resolve("deep", THREE).reason).toContain('from the models provider "acme" reported');
  });

  test("an operator's tier pin places a model whose name carries no size", () => {
    const hints = [...TIER_RANK_HINTS, ...pinHintsFor([{ modelId: "acme-nova", tier: "deep" }])];
    const catalog = catalogOf("acme-nova", "acme-medium-3", "acme-mini-3");
    expect(resolve("deep", catalog, { hints }).model).toBe("acme-nova");
  });

  test("Claude Code: each tier is the host's alias, with or without a catalogue or a session", () => {
    for (const tier of MODEL_TIERS) {
      for (const over of [{}, { session: { providerId: "", modelId: "" } }]) {
        for (const catalog of [[], THREE]) {
          expect(resolve(tier, catalog, { host: "claude-code", ...over })).toMatchObject({
            provider: "anthropic",
            model: CLAUDE_MODEL_ALIAS[tier],
            source: "host-alias",
            inherit: false,
          });
        }
      }
    }
    expect(CLAUDE_MODEL_ALIAS).toEqual({ deep: "opus", standard: "sonnet", light: "haiku" });
  });
});

describe("AC3: models without a size word limit what may be claimed", () => {
  test("a bare flagship beside its small variants: deep and standard never move down onto a small one", () => {
    const catalog = catalogOf("acme-5", "acme-5-mini", "acme-5-nano");
    const session = { providerId: "acme", modelId: "acme-5" };
    expectKept(resolve("deep", catalog, { session }), "class-unknown", session);
    expectKept(resolve("standard", catalog, { session }), "class-unknown", session);
    expect(resolve("light", catalog, { session }).model).toBe("acme-5-nano");
  });

  test("the same holds when only the session's model carries no size word", () => {
    const session = { providerId: "acme", modelId: "acme-5" };
    expectKept(resolve("deep", catalogOf("acme-5-mini", "acme-5-nano"), { session }), "class-unknown", session);
  });

  test("a bare model beside its large variant: light never moves up onto the large one", () => {
    const session = { providerId: "acme", modelId: "acme-5" };
    const catalog = catalogOf("acme-5", "acme-5-pro");
    expectKept(resolve("light", catalog, { session }), "class-unknown", session);
    expectKept(resolve("standard", catalog, { session }), "class-unknown", session);
    expect(resolve("deep", catalog, { session }).model).toBe("acme-5-pro");
  });

  test("a bare model between its variants: standard is neither the small nor the large one, and the record says why", () => {
    const session = { providerId: "acme", modelId: "acme-5" };
    for (const catalog of [catalogOf("acme-5", "acme-5-pro", "acme-5-mini", "acme-5-nano"), catalogOf("acme-5", "acme-5-pro", "acme-5-nano")]) {
      expect(resolve("deep", catalog, { session }).model).toBe("acme-5-pro");
      expect(resolve("light", catalog, { session }).model).toBe("acme-5-nano");
      const standard = resolve("standard", catalog, { session });
      expectKept(standard, "class-unknown", session);
      expect(standard.placement?.unranked).toEqual(["acme-5"]);
      expect(resolve("deep", catalog, { session }).reason).toContain("1 model(s) without a size word");
    }
  });

  test("a class named middle is standard and nothing else, whatever is unplaced", () => {
    const session = { providerId: "acme", modelId: "acme-5" };
    const onlyMiddle = catalogOf("acme-5", "acme-medium-3");
    expect(resolve("standard", onlyMiddle, { session }).model).toBe("acme-medium-3");
    expectKept(resolve("deep", onlyMiddle, { session }), "class-unknown", session);
    expectKept(resolve("light", onlyMiddle, { session }), "class-unknown", session);
    expect(models(catalogOf("acme-5", ...THREE[0]!.models), { session })).toEqual({
      deep: "acme-large-5", standard: "acme-medium-3", light: "acme-mini-3",
    });
  });
});

describe("AC3: only eligible models take a tier", () => {
  const eligible = (id: string): boolean => !id.endsWith(":free");

  test("an ineligible model takes no tier and does not count as unplaced", () => {
    const catalog = catalogOf("acme-ultra-9:free", "acme-nova:free", ...THREE[0]!.models);
    expect(models(catalog, { eligible })).toEqual({ deep: "acme-large-5", standard: "acme-medium-3", light: "acme-mini-3" });
    const { placement, excluded, reason } = resolve("deep", catalog, { eligible });
    expect(placement?.unranked).toEqual([]);
    expect(excluded).toEqual(["acme-ultra-9:free", "acme-nova:free"]);
    expect(reason).toContain("2 reported model(s) set aside");
    expect(resolve("deep", THREE).excluded).toEqual([]);
  });

  test("a list with nothing eligible is not called empty", () => {
    const record = resolve("deep", catalogOf("acme-ultra-9:free"), { eligible });
    expectKept(record, "no-eligible-models");
    expect(record.reason).toContain('none of the 1 model(s) provider "acme" reported may be picked');
    expect(record.excluded).toEqual(["acme-ultra-9:free"]);
  });

  test("a sized model that is set aside does not make the unsized rest rankable", () => {
    const session = { providerId: "acme", modelId: "acme-vega" };
    const record = resolve("deep", catalogOf("acme-ultra-9:free", "acme-nova"), { session, eligible });
    expect(record).toMatchObject({ model: "acme-vega", inherit: true, reason_id: "unrankable", excluded: ["acme-ultra-9:free"] });
    expect(record.reason).toContain("1 reported model(s) set aside");
  });

  test("a fallback for an unknown class and an unreported session model name what was set aside too", () => {
    const small = { providerId: "acme", modelId: "acme-mini-3" };
    const unknown = resolve("standard", catalogOf("acme-ultra-9:free", "acme-large-5", "acme-nova", "acme-mini-3"), { session: small, eligible });
    expect(unknown).toMatchObject({ reason_id: "class-unknown", excluded: ["acme-ultra-9:free"] });
    expect(unknown.reason).toContain("1 reported model(s) set aside");

    const session = { providerId: "acme", modelId: "acme-large-7" };
    const own = resolve("deep", catalogOf("acme-ultra-9:free", "acme-mini-3"), { session, eligible });
    expect(own).toMatchObject({ model: "acme-large-7", excluded: ["acme-ultra-9:free"] });
    expect(own.reason).toContain("did not report");
    expect(own.reason).toContain("1 reported model(s) set aside");
  });

  test("the session's own model stays available, and the record does not deny it was reported", () => {
    const session = { providerId: "acme", modelId: "acme-ultra-9:free" };
    for (const listed of [["acme-ultra-9:free", "acme-large-5"], ["acme-ultra-9:free"]]) {
      const record = resolve("deep", catalogOf(...listed), { session, eligible });
      expect(record).toMatchObject({ model: "acme-ultra-9:free", reason_id: "size-class", excluded: [] });
      expect(record.reason).toContain('from the models provider "acme" reported');
      expect(record.reason).not.toContain("set aside");
    }
  });

  test("a session spelled in another case is the reported model, in the provider's spelling", () => {
    const session = { providerId: " Acme", modelId: "ACME-Ultra-9:free " };
    const record = resolve("deep", catalogOf("acme-ultra-9:free", "acme-large-5"), { session, eligible });
    expect(record).toMatchObject({ provider: "acme", model: "acme-ultra-9:free", excluded: [] });
    expect(record.reason).toContain('from the models provider "acme" reported');
  });

  test("an entry that is not a string is skipped", () => {
    const catalog = [{ name: "acme", models: [null, 7, "acme-large-5", "acme-mini-3"] as unknown as string[] }];
    expect(resolve("deep", catalog, { eligible }).model).toBe("acme-large-5");
  });
});

describe("AC4: nothing resolved keeps the session's model and names the reason", () => {
  test("no provider detected, no models reported, an unrankable catalogue", () => {
    for (const tier of MODEL_TIERS) {
      expectKept(resolve(tier, []), "no-models");
      expectKept(resolve(tier, [{ name: "other", models: ["other-large-1"] }]), "no-models");
      expectKept(resolve(tier, catalogOf()), "no-models");
      expectKept(resolve(tier, catalogOf("acme-nova", "acme-vega")), "unrankable");
    }
    expect(resolve("deep", []).reason).toContain('no discovered provider matches the session provider "acme"');
    expect(resolve("deep", catalogOf()).reason).toContain("reported no models");
  });

  test("an unknown host, even with a full catalogue", () => {
    for (const host of ["other", "some-new-host"]) {
      const record = resolve("deep", THREE, { host });
      expectKept(record, "host-unknown");
      expect(record.host).toBe("other");
    }
  });

  test("a session that names nothing, a failed discovery, an unknown tier, aliases turned off", () => {
    const nobody = { providerId: "", modelId: "" };
    expectKept(resolve("deep", THREE, { session: nobody }), "no-session", nobody);
    const failed = resolve("deep", [], { discoveryError: "socket closed" });
    expectKept(failed, "discovery-failed");
    expect(failed.reason).toContain("socket closed");
    for (const tier of ["enormous", "constructor", "", undefined]) {
      expectKept(resolve(tier, THREE), "tier-unrecognised");
      expect(resolve(tier, THREE).tier).toBe("standard");
    }
    expectKept(resolve("deep", [], { host: "claude-code", claudeSubagentAliases: false }), "host-aliases-off");
  });
});
