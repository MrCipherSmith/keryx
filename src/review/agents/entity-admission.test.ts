import { describe, expect, test } from "bun:test";
import { loadAgentCatalog, type AgentCatalog } from "../../agents/catalog";
import type { AgentDefinition, LoadedAgent } from "../../agents/types";
import { createReviewAgentEntityPolicyResolver } from "./entity-admission";

const catalog = loadAgentCatalog(process.cwd());
const LEAF: AgentDefinition = {
  name: "legacy-reader",
  description: "legacy reader",
  role: "worker",
  tools: ["read_file"],
  model_tier: "standard",
  policy_profile: "read-only",
  skills: [],
  stacks: [],
  output_contract: "subagent-result",
  isolation: "none",
  body: "read",
};

function fixtureCatalog(definition: AgentDefinition): AgentCatalog {
  const loaded: LoadedAgent = {
    definition,
    source: { kind: "project", path: `/fixture/${definition.name}.md` },
    raw: "fixture",
  };
  return { agents: [loaded], errors: [] };
}

const resolveFixture = (definition: AgentDefinition) =>
  createReviewAgentEntityPolicyResolver(fixtureCatalog(definition)).resolve(definition.name);

describe("createReviewAgentEntityPolicyResolver", () => {
  test("derives the role and delegation of the shipped entities, matched by exact name", async () => {
    const resolver = createReviewAgentEntityPolicyResolver(catalog);
    expect(await resolver.resolve("review-coordinator")).toMatchObject({
      role: "coordinator",
      allowedChildren: expect.arrayContaining(["review-worker"]),
    });
    expect(await resolver.resolve("review-worker")).toMatchObject({ role: "worker", allowedChildren: [] });
    expect(await resolver.resolve("review-scout")).toMatchObject({ role: "scout" });
    expect(await resolver.resolve("review-validator")).toMatchObject({ role: "validator" });
    expect(await resolver.resolve("Review-Worker")).toBeUndefined();
  });

  test("resolves a legacy read-only leaf", async () => {
    expect(await resolveFixture(LEAF)).toEqual({
      name: "legacy-reader",
      role: "worker",
      allowedSkills: [],
      allowedChildren: [],
    });
  });

  test("refuses writable and contradictory definitions instead of narrowing them", async () => {
    expect(await resolveFixture({ ...LEAF, policy_profile: "workspace-write" })).toBeUndefined();
    expect(await resolveFixture({ ...LEAF, tools: ["read_file", "apply_patch"] })).toBeUndefined();
    expect(await resolveFixture({ ...LEAF, tools: ["read_file", "spawn_subagent"] })).toBeUndefined();
    expect(await resolveFixture({ ...LEAF, execution_kind: "orchestrator" })).toBeUndefined();
  });
});
