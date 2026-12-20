// Flow 550 (ADR-0001 P3): `ProviderPort.reasoningEffortSent` is optional, so a wrapper
// that builds a fresh `{ describe, stream }` object silently drops it, and `/reasoning`
// then reports nothing for a provider that can say. Every wrapper around a ProviderPort
// forwards it through here.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ProviderPort } from "./types";

/**
 * `wrapper` with `inner`'s `reasoningEffortSent`, when `inner` has one. A wrapper
 * changes nothing about the request's effort, so the answer is the inner provider's.
 * `options.modelId` is for a wrapper that sends every request to one model whatever
 * the request names (a fixed-target routing wrapper): the inner provider is asked
 * about that model, the one the request reaches it with.
 */
export function withReasoningEffortSentOf<T extends ProviderPort>(
  inner: ProviderPort,
  wrapper: T,
  options: { readonly modelId?: string } = {},
): T {
  const report = inner.reasoningEffortSent;
  if (report === undefined) return wrapper;
  const target = options.modelId;
  return Object.assign(wrapper, {
    reasoningEffortSent: (modelId: string, requested: ReasoningEffortLevel) => report.call(inner, target ?? modelId, requested),
  });
}
