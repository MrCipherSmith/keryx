// ADR-0001 P4: the profile resolver `makeProvider` hands every adapter, so an
// operator's `reasoning.levels` (written by `keryx routing profile set`) reaches the
// request it builds. The adapter asks on every round, and `/reasoning` asks through the
// same adapter, so one answer is kept per model id until `model-profiles.json` changes
// (its mtime and size, as `resolveSessionCapability` keys it): `keryx routing profile
// set` or `keryx model probe` may write it mid-session. A throw reads as no profile and
// is never kept, so the next round tries again.
import type { ModelCapabilityProfile } from "../routing/model-capability";
import { loadModelCapabilityProfile } from "../routing/model-capability-resolve";
import { modelProfilesStoreStamp } from "../routing/session-capability";
import type { NativeReasoningProfileResolver } from "./native-reasoning";

/**
 * The resolver for the provider (or account) `providerId`, over the profile store in
 * `configDir` (default: the real one). Reads the store only when a model is asked about
 * and the store's stamp has moved. `baseUrl` lets a row keyed by host match.
 */
export function storeProfileResolver(providerId: string, configDir?: string, baseUrl?: string): NativeReasoningProfileResolver {
  const kept = new Map<string, { readonly stamp: string; readonly profile: ModelCapabilityProfile }>();
  return (modelId) => {
    const stamp = JSON.stringify(modelProfilesStoreStamp(configDir));
    const cached = kept.get(modelId);
    if (cached?.stamp === stamp) return cached.profile;
    kept.delete(modelId);
    try {
      const profile = loadModelCapabilityProfile(providerId, modelId, {
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(configDir === undefined ? {} : { dir: configDir }),
      });
      kept.set(modelId, { stamp, profile });
      return profile;
    } catch {
      return undefined;
    }
  };
}
