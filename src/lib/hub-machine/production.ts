import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolveRemoteProfile } from '../../harness/policy/profiles';
import { detectSandboxLauncher } from '../../harness/process/sandbox/detect';
import { loadShellConfig } from '../shell-config';
import { canonicalDigest, type Control } from '../../remote-control/protocol';
import { createHostCommandCatalogue } from '../../session/commands/catalogue';
import type { NativeCommandContribution } from '../../session/commands/handlers';
import { wireModelIdentity } from '../../session/model-identity';
import { assembleNativeSessionRuntime } from '../../session/native-runtime-production';
import type { NativeSessionRuntime } from '../../session/native-runtime';
import type { CheckoutMapping } from './config';
import { decodeLocalModelCandidate } from './model-candidates';
import { MachineError, type MachineResult } from './errors';
export interface MachineProfile {
    profileId: string;
    policyDigest: string;
    capabilityDigest: string;
    catalogue: Control['CommandCatalogue'];
    routing: Control['RoutingAvailability'];
    createRuntime(sessionId: string): Promise<MachineResult<NativeSessionRuntime>>;
}
/** The readiness gate: any shipped command whose required owner is not implemented keeps every production profile `adapter-unsupported`. */
export function catalogueImplementationGaps(catalogue: Control['CommandCatalogue']): string[] {
    return catalogue.entries.filter(entry => entry.availability === 'implementation-gap').map(entry => entry.commandName);
}
/**
 * This local composition never accepts provider/executable/env arguments from wire data. The model saved on this machine is always
 * the profile's main candidate: its owner chose it here, and nothing on the wire can change it. `allowedCandidateIds` adds the other
 * models of the same provider that a Hub operator may select.
 */
export async function resolveProductionMachineProfile(mapping: CheckoutMapping, options: {
    configDir: string;
    allowedCandidateIds: readonly string[];
}): Promise<MachineResult<MachineProfile>> {
    const fail = (code: string): MachineResult<never> => ({ ok: false, error: new MachineError(code) });
    if (!existsSync(path.join(mapping.cwd, '.metaproject', 'index.md')))
        return fail('local-policy');
    const policy = resolveRemoteProfile(mapping.profileId);
    if (!policy)
        return fail('local-policy');
    if (policy.requiredControls.isolation === 'required-fail-closed' && !detectSandboxLauncher().available)
        return fail('containment-missing');
    const saved = loadShellConfig(options.configDir);
    if (!saved.provider || saved.provider === 'fake' || !saved.model)
        return fail('provider-setup');
    const candidateId = canonicalDigest([saved.provider, saved.model]);
    const providerId = saved.provider, modelId = saved.model;
    const additional = [...new Set(options.allowedCandidateIds)].flatMap(id => {
        const model = decodeLocalModelCandidate(providerId, id);
        return model && model !== modelId ? [{ id, model }] : [];
    });
    const policyDigest = canonicalDigest(policy);
    const capabilityDigest = canonicalDigest({ adapter: 'keryx-native-v1', profileId: mapping.profileId, candidateId,
        ...(additional.length ? { additional: additional.map(candidate => candidate.id).sort() } : {}), tools: ['read_file', 'search_code', 'list_dir', 'hub_context', 'hub_flows', 'hub_flow', 'apply_patch', 'shell_exec'], maxToolCalls: 64, maxRounds: 16 });
    // Hub validates every CommandInvoke against this catalogue and the host against its own, so they must be one catalogue: the production
    // assembly always spawns owned Git (native-runtime-production.ts) and the bridge always gives its hosts the owned rewind workspace (bridge.ts).
    const catalogue = createMachineCommandCatalogue(capabilityDigest, [], { ownedRewind: true });
    // A partial registry must remain visible as a release/setup gap, never silently executable.
    if (catalogueImplementationGaps(catalogue).length > 0)
        return fail('adapter-unsupported');
    const routing = createLocalMachineRouting(providerId, modelId, policyDigest, capabilityDigest);
    const baseline = routing.candidates[0]!;
    routing.candidates.push(...additional.map(({ id, model }) => ({
        ...baseline, candidateId: id, ...wireModelIdentity(providerId, model),
    })));
    return { ok: true, value: { profileId: mapping.profileId, policyDigest, capabilityDigest, catalogue, routing,
            async createRuntime(sessionId) {
                const result = await assembleNativeSessionRuntime({ cwd: mapping.cwd, configDir: options.configDir, sessionId, profile: policy, providerId, modelId,
                    allowedTools: ['read_file', 'search_code', 'list_dir', 'hub_context', 'hub_flows', 'hub_flow', 'apply_patch', 'shell_exec', 'shell_task_output', 'shell_task_wait', 'shell_task_kill'], maxToolCalls: 64, maxRounds: 16, availability: routing,
                    modelBindings: additional.map(({ model }) => ({ ...wireModelIdentity(providerId, model), actualProviderId: providerId, actualModelId: model })) });
                return result.ok ? result : { ok: false, error: new MachineError(result.error.code) };
            }
        } };
}
export function createLocalMachineRouting(providerId: string, modelId: string, policyDigest: string, capabilityDigest: string): Control['RoutingAvailability'] {
    const wire = wireModelIdentity(providerId, modelId);
    return { version: 1, policyDigest, capabilityDigest, profileIds: ['local'], candidates: [{ candidateId: canonicalDigest([providerId, modelId]), ...wire, reasoningEfforts: ['none', 'low', 'medium', 'high'], available: true, reason: 'none', privacyClass: 'approved-egress', costClass: 'metered' }] };
}
/**
 * The catalogue a bridge-hosted native session enforces (host.ts): the runtime's contributions with the default native drivers its
 * services attach, the bridge's lifecycle port, and the owned rewind port when the runtime spawns owned Git. Published to Hub as is.
 */
export function createMachineCommandCatalogue(capabilityDigest: string, contributions: readonly NativeCommandContribution[] = [], options: { ownedRewind?: boolean } = {}): Control['CommandCatalogue'] {
    return createHostCommandCatalogue(capabilityDigest, { contributions, lifecycle: true, rewind: options.ownedRewind === true });
}
