// Flow 550 (ADR-0001 P3): `ProviderPort.reasoningEffortSent` is optional, so a wrapper
// that builds a fresh `{ describe, stream }` object silently drops it, and `/reasoning`
// then reports nothing for a provider that can say. Every wrapper on a path to a host
// forwards it through here. Two wrappers do not, because no host reads effort through
// them: the turn-local provider `runAgentTurn` builds for its `beforeAction` boundary
// (`commands/agent.ts`) and the one-shot classifier provider (`session/native-classifier.ts`);
// both spread the inner provider, so they keep an own-property method and drop a prototype one.
// In `src/lib` because review (`review/request-budget.ts`) wraps a provider too and may not import the harness at run time.
import type { ReasoningEffortLevel } from "./reasoning-effort";
import type { ProviderPort } from "../harness/provider/types";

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
