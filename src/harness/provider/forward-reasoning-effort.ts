// Flow 550 (ADR-0001 P3): `ProviderPort.reasoningEffortSent` is optional, so a wrapper
// that builds a fresh `{ describe, stream }` object silently drops it, and `/reasoning`
// then reports nothing for a provider that can say. Every wrapper around a ProviderPort
// forwards it through here.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ProviderPort } from "./types";

/**
 * `wrapper` with `inner`'s `reasoningEffortSent`, when `inner` has one. A wrapper
 * changes nothing about the request's effort, so the answer is the inner provider's.
 */
export function withReasoningEffortSentOf<T extends ProviderPort>(inner: ProviderPort, wrapper: T): T {
  const report = inner.reasoningEffortSent;
  if (report === undefined) return wrapper;
  return Object.assign(wrapper, {
    reasoningEffortSent: (modelId: string, requested: ReasoningEffortLevel) => report.call(inner, modelId, requested),
  });
}
