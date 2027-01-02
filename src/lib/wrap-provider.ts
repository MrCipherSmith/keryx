// A provider wrapper changes how a request is streamed and nothing else. Written by hand as a fresh
// `{ describe, stream }` object it can forget the optional `reasoningEffortSent` (flow 550) or
// `describe`'s model id (flow 563): `/reasoning` then reports nothing, or a restored session's tool
// rounds go to a model in a shape its API refuses. So a wrapper gives its `stream` only.
// In `src/lib` because review (`review/request-budget.ts`) wraps a provider too and may not import the harness at run time.
import type { ReasoningEffortLevel } from "./reasoning-effort";
import type { ProviderPort, ServedWindow } from "../harness/provider/types";

/**
 * `inner` streamed through `stream`, answering `describe` and (when `inner` has one)
 * `reasoningEffortSent` and `servedWindow` as `inner` does. `options.modelId` is for a wrapper that sends every
 * request to one model whatever the request names (a fixed-target routing wrapper): `inner` is
 * asked about that model.
 */
export function wrapProvider(
  inner: ProviderPort,
  { stream }: Pick<ProviderPort, "stream">,
  options: { readonly modelId?: string } = {},
): ProviderPort {
  const target = options.modelId;
  const report = inner.reasoningEffortSent;
  const served = inner.servedWindow;
  return {
    describe: (modelId) => inner.describe(target ?? modelId),
    stream,
    ...(report === undefined ? {} : {
      reasoningEffortSent: (modelId: string, requested: ReasoningEffortLevel) => report.call(inner, target ?? modelId, requested),
    }),
    ...(served === undefined ? {} : {
      servedWindow: target === undefined ? served : {
        current: () => served.current(target),
        parameters: () => served.parameters?.(target),
        refresh: (_modelId, refreshOptions) => served.refresh(target, refreshOptions),
      } satisfies ServedWindow,
    }),
  };
}
