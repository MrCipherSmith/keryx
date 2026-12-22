// Reports every model call of a provider once, with its usage or without it. A caller that listens to `usage_update`
// alone never hears of a call that ended without one: a gateway that reports none, a cancelled stream, an error half
// way. The spend ledger (`src/assistant/spend-ledger.ts`) needs those too: a call it does not hold would read as $0.

import { wrapProvider } from "../../lib/wrap-provider";
import type { NormalizedError, NormalizedUsage, ProviderPort } from "./types";

/** One model call that reached the provider. */
export interface ModelCall {
  /** As the request named them: a turn can move to another model half way. */
  readonly provider: string;
  readonly model: string;
  /** Undefined: the call ended and its usage is not known. The provider may still have charged for it. */
  readonly usage: NormalizedUsage | undefined;
}

export type ModelCallListener = (call: ModelCall) => void;

/**
 * Whether an attempt whose first and only event is `error` may have been charged. A refusal (bad key, rate limit,
 * overload) and a connection that never opened were not; one that was cut, timed out or ended unfinished after it was sent may have been.
 */
function mayHaveRun(error: NormalizedError | undefined, abortedBefore: boolean): boolean {
  if (error?.kind === "cancelled") return !abortedBefore;
  return error?.kind === "malformed" || error?.detail?.incompleteStream === true || error?.detail?.maybeBilled === true;
}

/**
 * `inner`, telling `onCall` once per attempt that reached the provider, when the attempt ends: also when the reader
 * stops half way. Reports of one attempt are running totals, so the last value of each count stands.
 */
export function meterModelCalls(inner: ProviderPort, onCall: ModelCallListener): ProviderPort {
  return wrapProvider(inner, {
    stream: (request, options) => (async function* () {
      const signal = options.signal ?? request.signal;
      const isAborted = (): boolean => signal?.aborted === true;
      const abortedBefore = isAborted();
      let usage: NormalizedUsage | undefined;
      let reached = false;
      let failed = false;
      try {
        for await (const event of inner.stream(request, options)) {
          if (event.kind === "usage_update" && event.usage !== undefined) usage = { ...usage, ...event.usage };
          reached ||= event.kind !== "provider_error" || mayHaveRun(event.error, abortedBefore);
          failed ||= event.kind === "provider_error";
          yield event;
        }
        // An answer with nothing in it is one too.
        reached ||= !failed;
      } finally {
        // An adapter that throws on the abort instead of reporting it: the request was already out.
        reached ||= !failed && !abortedBefore && isAborted();
        if (reached) onCall({ provider: request.providerId, model: request.modelId, usage });
      }
    })(),
  });
}
