import type { AgentCatalog } from "../../agents/catalog";
import type { AgentDefinition, AgentExecutionKind } from "../../agents/types";
import type { ReviewAgentEntityPolicy, ReviewAgentEntityPolicyResolver, ReviewAgentRole } from "./types";

const SOURCE_MUTATION_TOOLS = new Set(["apply_patch", "shell_exec"]);

function exactDefinition(catalog: AgentCatalog, name: string): AgentDefinition | undefined {
  return catalog.agents.find((agent) => agent.definition.name === name)?.definition;
}

function normalizedKind(definition: AgentDefinition): AgentExecutionKind {
  return definition.execution_kind ?? "worker";
}

function delegationOf(definition: AgentDefinition): NonNullable<AgentDefinition["delegation"]> {
  return definition.delegation ?? { allowed_entities: [], max_depth: 0, max_children: 0 };
}

function derivedRole(definition: AgentDefinition): ReviewAgentRole {
  if (normalizedKind(definition) === "orchestrator") return "coordinator";
  if (definition.name === "review-scout") return "scout";
  if (definition.name === "review-validator") return "validator";
  return "worker";
}

/**
 * Whether a definition may serve as a review agent: read-only, without source-mutation tools, and either a leaf that
 * cannot delegate or a coordinator with a complete delegation contract.
 */
function isReviewAgentContract(definition: AgentDefinition): boolean {
  if (definition.policy_profile !== "read-only") return false;
  if (definition.tools.some((tool) => SOURCE_MUTATION_TOOLS.has(tool))) return false;

  const scope = definition.tool_scope ?? "static";
  const delegation = delegationOf(definition);
  const delegates = delegation.allowed_entities.length > 0 || delegation.max_depth > 0 || delegation.max_children > 0;
  const spawns = definition.tools.includes("spawn_subagent");
  if (normalizedKind(definition) === "orchestrator") {
    return definition.schema_version === 2 && delegates && scope === "parent" && spawns;
  }
  return scope === "static" && !delegates && !spawns;
}

/** Adapter for the controller's existing entity-policy port. Run allowlists remain controller-owned. */
export function createReviewAgentEntityPolicyResolver(catalog: AgentCatalog): ReviewAgentEntityPolicyResolver {
  return {
    resolve(entity: string): ReviewAgentEntityPolicy | undefined {
      const definition = exactDefinition(catalog, entity);
      if (definition === undefined || !isReviewAgentContract(definition)) return undefined;
      return {
        name: definition.name,
        role: derivedRole(definition),
        allowedSkills: [...definition.skills],
        allowedChildren: [...delegationOf(definition).allowed_entities],
      };
    },
  };
}

