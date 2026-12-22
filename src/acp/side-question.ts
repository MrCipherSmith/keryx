import { meterModelCalls, type ModelCallListener } from "../harness/provider/model-call-meter";
import type { NormalizedMessage, ProviderPort } from "../harness/provider/types";
import { buildSideWorkerPrompt, buildSideWorkerSystemInstruction, type MainSnapshot } from "../tui/side-worker";
import { capResultText } from "./delegate-turn-hook";

const SIDE_TIMEOUT_MS = 60_000;
const SIDE_OUTPUT_TOKENS = 2_048;
const MAX_PENDING_SIDE = 4;

/** One worker per session, independent of the main turn and its cancellation. */
export class SideQuestions {
  private readonly queues = new Map<string, { tail: Promise<void>; count: number }>();
  private readonly lifetime = new AbortController();

  enqueue(sessionId: string, run: (signal: AbortSignal) => Promise<string>): Promise<string> {
    const queue = this.queues.get(sessionId) ?? { tail: Promise.resolve(), count: 0 };
    if (queue.count >= MAX_PENDING_SIDE) return Promise.reject(new Error("The Side queue is full."));
    ++queue.count;
    this.queues.set(sessionId, queue);
    const answer = queue.tail.then(() => {
      this.lifetime.signal.throwIfAborted();
      return run(AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(SIDE_TIMEOUT_MS)]));
    });
    const release = () => { if (--queue.count === 0) this.queues.delete(sessionId); };
    queue.tail = answer.then(release, release);
    return answer;
  }

  close(): void { this.lifetime.abort(); }
}

/** A single model call, no tools, hooks, or session writes. */
export async function answerSideQuestion(input: {
  provider: ProviderPort; providerId: string; modelId: string; requestId: string;
  question: string; snapshot: MainSnapshot; recentHistory: readonly NormalizedMessage[]; signal: AbortSignal;
  /** Hears the model call when it ends, with or without usage (the spend ledger). */
  onModelCall?: ModelCallListener;
}): Promise<string> {
  const { providerId, modelId, requestId, signal } = input;
  const provider = input.onModelCall === undefined ? input.provider : meterModelCalls(input.provider, input.onModelCall);
  const content = buildSideWorkerPrompt(input);
  let text = "";
  for await (const event of provider.stream({
    providerId, modelId, requestId, parentRunId: requestId, signal, stream: true,
    systemInstruction: buildSideWorkerSystemInstruction(providerId, modelId),
    messages: [{ role: "user", provenance: "project", content }],
    budget: { maxOutputTokens: SIDE_OUTPUT_TOKENS, runReservation: SIDE_OUTPUT_TOKENS },
  }, { attemptId: requestId, signal })) {
    signal.throwIfAborted();
    if (event.kind === "provider_error") throw new Error(`Side model failed: ${event.error?.kind ?? "unknown"}`);
    if (event.kind === "text_delta") text = capResultText(text + (event.text ?? ""));
  }
  signal.throwIfAborted();
  if (!text.trim()) throw new Error("The Side model returned no answer.");
  return text.trim();
}
