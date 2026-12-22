/**
 * The external-agent capability gates, for client surfaces (the ACP shell's
 * delegate tool and its external child channel) that sit outside the commands
 * layer. One named seam, so those surfaces do not import `capability/`
 * internals themselves.
 */
export {
  agentConfig,
  checkExternalAgentVendorGates,
  EXTERNAL_AGENTS_DEFAULTS,
  loadExternalAgentsConfig,
  MANAGED_CHILDREN_DEFAULTS,
  managedChildrenConfig,
  resolveExternalAgentsCapability,
} from "../capability/external-agents";
export type { ExternalAgentsConfig, ManagedChildrenConfig } from "../capability/external-agents";
