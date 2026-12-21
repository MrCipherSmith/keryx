// Flow 550 (ADR-0001 P3): the compat engine writes a requested reasoning effort at
// the model profile's `field` wire path. The profile comes from the grant's
// `reasoningProfile` resolver; nothing is sent where the profile gives no wire or
// no levels, and an explicit `reasoning.requestParams` still wins.
import { describe, expect, test } from "bun:test";
import type { ReasoningEffortLevel } from "../../../lib/reasoning-effort";
import { resolveModelCapability } from "../../routing/model-capability-resolve";
import type { CuratedCapabilityRow } from "../../routing/model-capability-curated";
import type { ModelCapabilityProfile, PartialCapabilities } from "../../routing/model-capability";
import type { NormalizedRequest } from "../types";
import { OpenAiCompatEngine, type OpenAiCompatCapabilityGrant, type OpenAiCompatIdentity } from "./openai-compat-provider";

const identity: OpenAiCompatIdentity = {
  providerId: "compat-effort-fixture",
  providerRevision: "test",
  defaultBaseUrl: "http://localhost:43126",
  defaultModel: { modelId: "fixture-model", revision: "test" },
  providerLabel: "Compat effort fixture",
};

const baseGrant: OpenAiCompatCapabilityGrant = { network: true, baseUrl: identity.defaultBaseUrl, allowLoopback: true };

const SSE = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

/** A profile resolved from one fixture row, so the tests own every value. */
function profileOf(values: PartialCapabilities): (modelId: string) => ModelCapabilityProfile {
  const rows: CuratedCapabilityRow[] = [{ provider: "fixture", model: "*", values, mirrors: "test fixture" }];
  return (modelId) => resolveModelCapability({ providerId: "fixture", modelId, rows });
}

async function sentBody(
  grant: OpenAiCompatCapabilityGrant,
  reasoning: ReasoningEffortLevel | undefined,
): Promise<Record<string, unknown>> {
  const bodies: string[] = [];
  const fetchMock = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    bodies.push(String(init?.body));
    return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  const engine = new OpenAiCompatEngine({ fetch: fetchMock, grant }, identity);
  const request: NormalizedRequest = {
    providerId: identity.providerId,
    modelId: identity.defaultModel.modelId,
    systemInstruction: "fixture",
    messages: [{ role: "user", content: "hello" }],
    budget: { maxOutputTokens: 32, runReservation: 32 },
    stream: true,
    requestId: "effort",
    parentRunId: "effort",
    ...(reasoning === undefined ? {} : { options: { reasoning } }),
  };
  for await (const _event of engine.stream(request, { attemptId: "att-effort" })) {
    // drain
  }
  return JSON.parse(bodies[0] ?? "{}") as Record<string, unknown>;
}

const TOP_LEVEL: PartialCapabilities = {
  "reasoning.levels": ["low", "high", "max"],
  "reasoning.clamp": { minimal: "low", medium: "high", xhigh: "high" },
  "reasoning.wire": { kind: "field", path: "reasoning_effort" },
};

describe("the effort is written at the wire's path", () => {
  test("top-level reasoning_effort", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL) }, "high");
    expect(body.reasoning_effort).toBe("high");
    expect(body.reasoning).toBeUndefined();
  });

  test("nested reasoning.effort", async () => {
    const body = await sentBody(
      { ...baseGrant, reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.wire": { kind: "field", path: "reasoning.effort" } }) },
      "max",
    );
    expect(body.reasoning).toEqual({ effort: "max" });
    expect(body.reasoning_effort).toBeUndefined();
  });

  test("the clamp applies: medium on low/high/max is sent as high", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL) }, "medium");
    expect(body.reasoning_effort).toBe("high");
  });

  test("a level above the model's top falls to the nearest accepted one", async () => {
    const profile = profileOf({ ...TOP_LEVEL, "reasoning.levels": ["low", "medium", "high"], "reasoning.clamp": {} });
    const body = await sentBody({ ...baseGrant, reasoningProfile: profile }, "max");
    expect(body.reasoning_effort).toBe("high");
  });

  test("an unrelated payload field is left alone", async () => {
    const withEffort = await sentBody({ ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL) }, "low");
    const without = await sentBody(baseGrant, undefined);
    const { reasoning_effort: _sent, ...rest } = withEffort;
    expect(rest).toEqual(without);
  });
});

describe("nothing is sent", () => {
  const profile = profileOf(TOP_LEVEL);

  test("for no request", async () => {
    expect(await sentBody({ ...baseGrant, reasoningProfile: profile }, undefined)).toEqual(await sentBody(baseGrant, undefined));
  });

  test("for off", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profile }, "off");
    expect(body.reasoning_effort).toBeUndefined();
    expect(body).toEqual(await sentBody(baseGrant, undefined));
  });

  test("for a model whose levels are unknown", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf({ "reasoning.wire": { kind: "field", path: "reasoning_effort" } }) }, "high");
    expect(body.reasoning_effort).toBeUndefined();
  });

  test("for a model whose levels are empty", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.levels": [] }) }, "high");
    expect(body.reasoning_effort).toBeUndefined();
  });

  test("for an unknown wire", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf({ "reasoning.levels": ["low", "high"] }) }, "high");
    expect(body).toEqual(await sentBody(baseGrant, undefined));
  });

  test("for a wire that is not a field", async () => {
    const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.wire": { kind: "adaptive" } }) }, "high");
    expect(body).toEqual(await sentBody(baseGrant, undefined));
  });

  test("without a resolver", async () => {
    expect(await sentBody(baseGrant, "high")).toEqual(await sentBody(baseGrant, undefined));
  });

  test("when the resolver has no profile", async () => {
    expect(await sentBody({ ...baseGrant, reasoningProfile: () => undefined }, "high")).toEqual(await sentBody(baseGrant, undefined));
  });
});

describe("a wire at a reserved or prototype key writes nothing (review F-002 / F-005)", () => {
  test("a prototype path pollutes nothing and sends no effort", async () => {
    for (const path of ["__proto__.polluted", "constructor.polluted", "__proto__"]) {
      const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.wire": { kind: "field", path } }) }, "high");
      expect(body).toEqual(await sentBody(baseGrant, undefined));
      expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty("polluted");
    }
  });

  test("a reserved key keeps the request's own field", async () => {
    for (const path of ["model", "messages", "stream", "tools"]) {
      const body = await sentBody({ ...baseGrant, reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.wire": { kind: "field", path } }) }, "high");
      expect(body).toEqual(await sentBody(baseGrant, undefined));
      expect(body.model).toBe(identity.defaultModel.modelId);
    }
  });

  test("requestParams refuses the same keys", async () => {
    const body = await sentBody({ ...baseGrant, reasoning: { requestParams: JSON.parse('{"model":"x","stream":false,"__proto__":{"polluted":1},"max_tokens":7}') } }, undefined);
    expect(body.model).toBe(identity.defaultModel.modelId);
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(7);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

describe("reasoningEffortSent reports what the payload carries", () => {
  const nested = { ...TOP_LEVEL, "reasoning.wire": { kind: "field" as const, path: "reasoning.effort" } };
  const cases: { name: string; grant: OpenAiCompatCapabilityGrant; level: ReasoningEffortLevel; field: (body: Record<string, unknown>) => unknown }[] = [
    { name: "accepted level", grant: { ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL) }, level: "high", field: (b) => b.reasoning_effort },
    { name: "clamped level", grant: { ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL) }, level: "medium", field: (b) => b.reasoning_effort },
    { name: "nested path", grant: { ...baseGrant, reasoningProfile: profileOf(nested) }, level: "max", field: (b) => (b.reasoning as Record<string, unknown> | undefined)?.effort },
    { name: "off", grant: { ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL) }, level: "off", field: (b) => b.reasoning_effort },
    { name: "no levels", grant: { ...baseGrant, reasoningProfile: profileOf({ "reasoning.wire": { kind: "field", path: "reasoning_effort" } }) }, level: "high", field: (b) => b.reasoning_effort },
    { name: "no resolver", grant: baseGrant, level: "high", field: (b) => b.reasoning_effort },
    {
      name: "requestParams effort, no resolver",
      grant: { ...baseGrant, reasoning: { requestParams: { reasoning_effort: "max" } } },
      level: "low",
      field: (b) => b.reasoning_effort,
    },
    {
      name: "requestParams effort, resolver without a profile",
      grant: { ...baseGrant, reasoningProfile: () => undefined, reasoning: { requestParams: { reasoning_effort: "max" } } },
      level: "off",
      field: (b) => b.reasoning_effort,
    },
    {
      name: "requestParams effort, refused wire path",
      grant: { ...baseGrant, reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.wire": { kind: "field", path: "messages.0" } }), reasoning: { requestParams: { reasoning_effort: "max" } } },
      level: "high",
      field: (b) => b.reasoning_effort,
    },
    {
      name: "requestParams nested effort, no wire",
      grant: { ...baseGrant, reasoningProfile: profileOf({ "reasoning.levels": ["low", "high"] }), reasoning: { requestParams: { reasoning: { effort: "low" } } } },
      level: "high",
      field: (b) => b.reasoning,
    },
    {
      name: "requestParams override",
      grant: { ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL), reasoning: { requestParams: { reasoning_effort: "max" } } },
      level: "low",
      field: (b) => b.reasoning_effort,
    },
  ];
  for (const { name, grant, level, field } of cases) {
    test(name, async () => {
      const engine = new OpenAiCompatEngine({ fetch: (async () => new Response(SSE)) as unknown as typeof fetch, grant }, identity);
      const support = engine.reasoningEffortSent(identity.defaultModel.modelId, level);
      const onWire = field(await sentBody(grant, level));
      if (support.kind === "sent") expect(onWire).toBe(support.level);
      else if (support.kind === "overridden") expect(onWire).toEqual(grant.reasoning?.requestParams?.[support.key]);
      else expect(onWire).toBeUndefined();
    });
  }
});

describe("an explicit requestParams value wins", () => {
  test("same top-level key", async () => {
    const body = await sentBody(
      { ...baseGrant, reasoningProfile: profileOf(TOP_LEVEL), reasoning: { requestParams: { reasoning_effort: "max" } } },
      "low",
    );
    expect(body.reasoning_effort).toBe("max");
  });

  test("nested key: the operator's object replaces the written one", async () => {
    const body = await sentBody(
      {
        ...baseGrant,
        reasoningProfile: profileOf({ ...TOP_LEVEL, "reasoning.wire": { kind: "field", path: "reasoning.effort" } }),
        reasoning: { requestParams: { reasoning: { effort: "low" } } },
      },
      "max",
    );
    expect(body.reasoning).toEqual({ effort: "low" });
  });
});
