import type { HubDocumentScanner } from "../hub/connector";
import { loadSecurityConfig } from "../security/config";
import { scanContent } from "../security/service";
import type { SecurityConfig } from "../security/types";

/**
 * Secret scan `keryx hub import` runs on every document before upload. It lives outside `src/hub` because the Team Hub
 * package ships that directory alone, without the security module.
 */
export async function createHubImportScanner(cwd: string): Promise<HubDocumentScanner> {
  const loaded = await loadSecurityConfig(cwd);
  // Forced on for this copy: the secrets policy and the rules backend, so a project that switched either off still cannot
  // upload unscanned and the deterministic rule detectors always run for an import. `backends.entropy` stays as the project
  // configured it: a project may have turned the entropy detector off because of false positives, and that choice is respected.
  const config: SecurityConfig = {
    ...loaded,
    policies: { ...loaded.policies, secrets: { ...loaded.policies.secrets, enabled: true } },
    backends: { ...loaded.backends, rules: { ...loaded.backends.rules, enabled: true } },
  };
  return async ({ path, content }) => {
    const { decision } = await scanContent(cwd, { content, source: "trusted-project", target: "external", path }, { config });
    // Decided on the finding's category, whatever action the policy resolved to: neither the trust source nor a policy
    // set to `allow` or `warn` makes a credential safe to send. Only policy ids leave this function.
    const policies = new Set(decision.findings.filter((finding) => finding.category === "secret").map((finding) => finding.policyId));
    return { policies: [...policies].sort() };
  };
}
