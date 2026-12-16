// Child spawn + disposition->evidence mapping (flow 015, W12 / CA-02).
//
// `spawnChild` composes the fail-closed `inheritBudget` + `inheritPolicy` guards
// from `./isolation`: EITHER denial refuses to spawn at all (no partial
// extension/session-entry is produced). Only when BOTH are granted does it build
// the child's `ChildContractExtension` (via `./contract`'s
// `buildChildDispatchExtension`, `canonicalContract: "subagent-dispatch"`), plus
// a `SessionEntryPayload`/`AppendOptions` pair the PARENT appends into its OWN
// `AppendOnlySession` — there is no separate child store; isolation is via
// `attemptId`/`branchId` linkage — and a `derived` child `Provenance`.
//
// `childResultToEvidence` maps any canonical child disposition
// (`DONE`/`DONE_WITH_CONCERNS`/`NEEDS_CONTEXT`/`BLOCKED`/`FAILED`) into a parent
// `EvidenceRecord`; the disposition survives onto `artifact.kind`
// (`child-result:${status}`) and, for the `NEEDS_CONTEXT` case, the missing
// bounded artifact is named on `artifact.path`.
//
// D-02: neither function accepts a `FlowService`/`ManagedFlowPort`/fs handle.
// Structurally nothing here can reach a flow.json write — the PARENT owns status
// and completion, advancing the flow from the evidence the child returned. Pure
// aside from the injected `deps.idSeq`/`deps.clock` and, when the caller passes
// no `providerClass`, the default classifier, which reads the user config dir's
// auth.json for further accounts; callers that route from another config dir
// (orchestrate.ts) pass `providerClassIn(<that dir>)`. Optional fields are set
// via conditional spread to respect `exactOptionalPropertyTypes`.
import type {
  EvidenceArtifactRef,
  EvidenceCausalIds,
  EvidenceProvenance,
  EvidenceRecord,
} from "../evidence/types";
import type { PolicyProfile } from "../policy/types";
import type { AppendOptions } from "../session/session";
import type { ArtifactRef, Provenance, SessionEntryPayload } from "../session/types";
import { buildChildDispatchExtension } from "./contract";
import type { CanonicalSubagentResult, ChildContractExtension } from "./contract";
import { childProvenance, inheritBudget, inheritPolicy } from "./isolation";
import type { BudgetReservation, ParentRemainingBudget } from "./isolation";
import { providerClass, resolveChildModel, type ProviderClass } from "./model";
import type { ChildModelRequest, ModelSelection, ParentModelContext } from "./model";

/** A parent's request to spawn one bounded child attempt. */
export interface SpawnChildRequest {
  attempt: { attemptId: string; number: number };
  branchId: string;
  budgetRequest: BudgetReservation;
  policyRequest: PolicyProfile;
  durableResultArtifact: ChildContractExtension["durableResultArtifact"];
  /**
   * Optional model/provider request for this child (flow 089). Omitted =>
   * inherit the parent's selection. Only consulted when the parent supplies
   * `SpawnChildInput.parentModel`; see {@link resolveChildModel}.
   */
  modelRequest?: ChildModelRequest;
}

/** Everything {@link spawnChild} needs from the parent to derive a bounded child. */
export interface SpawnChildInput {
  parentRunId: string;
  parentSessionId: string;
  parentProvenance: Provenance;
  contextManifestHash: string;
  canonicalContractVersion: string;
  parentRemainingBudget: ParentRemainingBudget;
  parentPolicy: PolicyProfile;
  parentLeafEntryId?: string;
  childRequest: SpawnChildRequest;
  /**
   * The parent orchestrator's active model/provider (flow 089). When present,
   * `spawnChild` resolves the child model (budget -> policy -> model) and stamps
   * `modelSelection` on the extension. When ABSENT the model step is skipped
   * entirely and no `modelSelection` is produced — byte-for-byte the pre-Phase-2
   * legacy behavior (backward-compatible).
   */
  parentModel?: ParentModelContext;
  /** Providers the child may resolve to (the parent's credentialed allowlist). */
  allowedProviders?: ReadonlySet<string>;
  /** Deterministic tier -> selection map for `{kind:"tier"}` requests. */
  modelTiers?: Record<string, ModelSelection>;
  /** Parsed `KERYX_SUBAGENT_MODEL` override (undefined when unset / `inherit`). */
  modelEnvOverride?: ModelSelection;
  /**
   * Classifies a provider id for the model gate. Default {@link providerClass}
   * (accounts of the user data dir); a host with its own config dir binds
   * `providerClassIn(dir)` so an account id is resolved there (flow 542).
   */
  providerClass?: (id: string) => ProviderClass;
  /**
   * Fail-closed structural caps (flow 090). When absent the pre-Phase-3 behavior
   * is unchanged. Depth is read from `parentProvenance.taintIds.length` (the
   * would-be child sits one level deeper); `currentChildCount`/`maxChildren` bound
   * the total fan-out (typically fed from a {@link RemainingBudgetLedger}).
   */
  caps?: { maxTreeDepth?: number; maxChildren?: number; currentChildCount?: number };
}

/** Injected non-determinism for the spawn/evidence path: id source + fixed clock. */
export interface SpawnChildDeps {
  idSeq: () => string;
  clock: () => string;
}

/**
 * Result of {@link spawnChild}: on success the schema-valid child extension, the
 * `dispatchEntryPayload`/`appendOptions` the PARENT appends into its own session,
 * and the derived child provenance; on any fail-closed denial just a reason (no
 * partial extension is ever produced).
 */
export type ChildSpawnResult =
  | {
      ok: true;
      extension: ChildContractExtension;
      dispatchEntryPayload: SessionEntryPayload;
      appendOptions: AppendOptions;
      provenance: Provenance;
    }
  | { ok: false; reason: string };

/**
 * Spawn a bounded child. Fail-closed with a fixed guard order — budget -> policy
 * -> model — enforced before anything is built; ANY denial refuses to spawn (no
 * partial extension, session entry, or provenance escapes). The model step runs
 * only when `input.parentModel` is supplied; otherwise it is skipped and the
 * result is byte-for-byte the pre-Phase-2 behavior. Deterministic: only
 * `deps.idSeq` (via {@link childProvenance}) is consulted; the same input twice
 * yields deep-equal output.
 */
export function spawnChild(input: SpawnChildInput, deps: SpawnChildDeps): ChildSpawnResult {
  // Structural caps first (cheapest, fail-closed). Skipped entirely when no caps
  // are supplied — legacy callers are unchanged.
  if (input.caps !== undefined) {
    const parentDepth = input.parentProvenance.taintIds?.length ?? 0;
    if (input.caps.maxTreeDepth !== undefined && parentDepth >= input.caps.maxTreeDepth) {
      return {
        ok: false,
        reason: `subagent depth cap ${input.caps.maxTreeDepth} reached (parent depth ${parentDepth})`,
      };
    }
    if (
      input.caps.maxChildren !== undefined &&
      (input.caps.currentChildCount ?? 0) >= input.caps.maxChildren
    ) {
      return {
        ok: false,
        reason: `subagent child count cap ${input.caps.maxChildren} reached`,
      };
    }
  }

  const budget = inheritBudget(input.parentRemainingBudget, input.childRequest.budgetRequest);
  if (!budget.ok) {
    return { ok: false, reason: `budget inheritance denied: ${budget.reason}` };
  }

  const policy = inheritPolicy(input.parentPolicy, input.childRequest.policyRequest);
  if (!policy.ok) {
    return { ok: false, reason: `policy inheritance denied: ${policy.reason}` };
  }

  // Model resolution (guard order budget -> policy -> model). Skipped when the
  // parent supplies no model context — legacy path, no `modelSelection` stamped.
  let modelSelection: ChildContractExtension["modelSelection"];
  if (input.parentModel !== undefined) {
    const model = resolveChildModel(input.parentModel, input.childRequest.modelRequest, {
      allowedProviders: input.allowedProviders ?? new Set<string>(),
      policy: policy.policy,
      providerClass: input.providerClass ?? providerClass,
      ...(input.modelTiers !== undefined ? { tiers: input.modelTiers } : {}),
      ...(input.modelEnvOverride !== undefined ? { envOverride: input.modelEnvOverride } : {}),
    });
    if (!model.ok) {
      return { ok: false, reason: `model resolution denied: ${model.reason}` };
    }
    modelSelection = {
      providerId: model.selection.providerId,
      modelId: model.selection.modelId,
      source: model.source,
    };
  }

  const extension = buildChildDispatchExtension({
    canonicalContract: "subagent-dispatch",
    canonicalContractVersion: input.canonicalContractVersion,
    parentRunId: input.parentRunId,
    sessionId: input.parentSessionId,
    attempt: { attemptId: input.childRequest.attempt.attemptId, number: input.childRequest.attempt.number },
    branchId: input.childRequest.branchId,
    contextManifestHash: input.contextManifestHash,
    policyFingerprint: policy.policy.fingerprint,
    budgetReservation: budget.reservation,
    durableResultArtifact: input.childRequest.durableResultArtifact,
    ...(modelSelection !== undefined ? { modelSelection } : {}),
  });

  const dispatchArtifactRef: ArtifactRef = {
    artifactId: extension.durableResultArtifact.artifactId,
    kind: "child-dispatch",
    hash: extension.durableResultArtifact.hash,
    ...(extension.durableResultArtifact.path !== undefined
      ? { path: extension.durableResultArtifact.path }
      : {}),
  };
  const dispatchEntryPayload: SessionEntryPayload = {
    type: "branch_metadata",
    artifactRef: dispatchArtifactRef,
  };

  const appendOptions: AppendOptions = {
    attemptId: extension.attempt.attemptId,
    branchId: extension.branchId,
    ...(input.parentLeafEntryId !== undefined ? { parentEntryId: input.parentLeafEntryId } : {}),
  };

  const provenance = childProvenance(input.parentProvenance, { idSeq: deps.idSeq });

  return { ok: true, extension, dispatchEntryPayload, appendOptions, provenance };
}

/**
 * Map a child extension's resolved `modelSelection` onto the `provider`/`model`
 * pair a child `runOffline` consumes (flow 090 / AC4). Returns `undefined` when
 * the extension carries no selection (legacy path), in which case the child run
 * falls back to the harness default provider/model. Pure.
 */
export function childRunModel(
  extension: Pick<ChildContractExtension, "modelSelection">,
): { provider: string; model: string } | undefined {
  const sel = extension.modelSelection;
  return sel === undefined ? undefined : { provider: sel.providerId, model: sel.modelId };
}

/** Input to {@link childResultToEvidence}: a canonical child result + its extension. */
export interface ChildResultToEvidenceInput {
  canonical: CanonicalSubagentResult;
  extension: ChildContractExtension;
  missingArtifact?: string;
}

/**
 * Map a canonical child result (any disposition) into a parent
 * {@link EvidenceRecord}. The child's causal linkage
 * (`parentRunId`/`sessionId`/`attemptId`/`branchId`) is carried onto the record,
 * the disposition survives onto `artifact.kind` (`child-result:${status}`), and
 * — when `missingArtifact` is supplied (the `NEEDS_CONTEXT` case) — the missing
 * bounded artifact is named on `artifact.path`. The record's provenance is
 * `derived`/`child-agent-result`. Pure aside from `deps.idSeq()`/`deps.clock()`.
 */
export function childResultToEvidence(
  input: ChildResultToEvidenceInput,
  deps: SpawnChildDeps,
): EvidenceRecord {
  const { canonical, extension, missingArtifact } = input;

  const causal: EvidenceCausalIds = {
    runId: extension.parentRunId,
    sessionId: extension.sessionId,
    correlationId: deps.idSeq(),
    attemptId: extension.attempt.attemptId,
    branchId: extension.branchId,
  };

  const artifact: EvidenceArtifactRef = {
    artifactId: extension.durableResultArtifact.artifactId,
    kind: `child-result:${canonical.status}`,
    hash: extension.durableResultArtifact.hash,
    ...(missingArtifact !== undefined ? { path: missingArtifact } : {}),
  };

  const provenance: EvidenceProvenance = {
    provenanceId: deps.idSeq(),
    trustLevel: "derived",
    sourceKind: "child-agent-result",
  };

  return {
    schemaVersion: 1,
    evidenceId: deps.idSeq(),
    causal,
    kind: "custom",
    artifact,
    provenance,
    recordedAt: deps.clock(),
  };
}
