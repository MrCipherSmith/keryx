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
