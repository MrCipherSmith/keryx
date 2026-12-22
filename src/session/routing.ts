import { randomUUID } from "node:crypto";
import { canonicalDigest, type Control } from "../remote-control/protocol";
import { admitsConfiguration, candidateReady, candidatesPublish } from "../remote-control/level-admission";

export interface SessionRoutingOptions {
  config: Control["SessionConfig"];
  availability: Control["RoutingAvailability"];
  classify?: (text: string, config: Control["SessionConfig"], signal?: AbortSignal) => Promise<string | { readonly candidateId?: string; readonly selectionReceiptId?: string; readonly classifierFallback?: true } | undefined>;
  /** Active routing failures that must refuse the turn instead of becoming a legacy baseline fallback. */
  fatalClassificationError?: (cause: unknown) => boolean;
}
export function createSessionRouting(options: SessionRoutingOptions) {
  // The admission rule lives in src/remote-control/level-admission.ts, shared with the Hub and the Hub panel.
  const available = (id: string, config: Control["SessionConfig"]) => candidateReady(options.availability.candidates, id)
    && candidatesPublish(options.availability.candidates, [id], config.reasoningEffort);
  return {
    availability: () => structuredClone(options.availability),
    validate(config: Control["SessionConfig"]): boolean {
      return admitsConfiguration(options.availability, config);
    },
    async select(text: string, config: Control["SessionConfig"], signal?: AbortSignal): Promise<Control["ConfigSnapshot"]> {
      const pinned = structuredClone(config);
      let effectiveCandidateId = pinned.baselineCandidateId;
      let selectionReceiptId: string | undefined;
      let routingDecision: Control["ConfigSnapshot"]["routingDecision"] = "baseline";
      let fallbackReason: Control["ConfigSnapshot"]["fallbackReason"] = "none";
      if (pinned.routing.enabled) {
        try {
          const classified = await options.classify?.(text, pinned, signal);
          const selected = typeof classified === "string" ? classified : classified?.candidateId;
          if (selected !== undefined && (selected === pinned.baselineCandidateId || pinned.routing.candidateIds.includes(selected)) && available(selected, pinned)) {
            effectiveCandidateId = selected;
            // A receipt for the configured onFailure assignment still reports that the classifier failed.
            if (typeof classified === "object" && classified.classifierFallback === true) { routingDecision = "classifier-fallback"; fallbackReason = "classifier-failed"; }
            else routingDecision = "classified";
            selectionReceiptId = typeof classified === "object" ? classified.selectionReceiptId : undefined;
          } else { routingDecision = "classifier-fallback"; fallbackReason = selected === undefined ? "classifier-failed" : "candidate-unavailable"; }
        } catch (cause) {
          if (options.fatalClassificationError?.(cause) === true) throw cause;
          routingDecision = "classifier-fallback"; fallbackReason = "classifier-failed";
        }
      }
      return { config: pinned, configDigest: canonicalDigest(pinned), effectiveCandidateId, routingDecision, fallbackReason, selectionReceiptId: selectionReceiptId ?? randomUUID() };
    },
  };
}
