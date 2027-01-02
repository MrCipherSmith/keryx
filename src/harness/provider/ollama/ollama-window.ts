// The context window an Ollama server really gives a model.
//
// Ollama loads a model with its own default window (4096 tokens unless `OLLAMA_CONTEXT_LENGTH` or
// the model's `num_ctx` says otherwise), whatever maximum the model supports. `/api/show` reports
// the maximum; only `/api/ps` reports the window of the loaded model. A longer prompt is refused
// by some models and silently cut to fit by others, so the figure has to be known before sending.

import { isLoopbackHost, isPrivateEgressHost } from "../../mutation/guard";
import type { ServedWindow } from "../types";

export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";

const PS_TIMEOUT_MS = 5_000;
/** Loading a large model from a slow disk takes minutes. */
const LOAD_TIMEOUT_MS = 10 * 60_000;

/** Whether keryx asks this host about its models: a public host or this computer, never another private address. */
export function ollamaHostAllowed(baseUrl: string, allowLoopback = true): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  return !isPrivateEgressHost(host) || (allowLoopback && isLoopbackHost(host));
}

/** A model Ollama runs on its own servers: it is never loaded here, and `/api/ps` does not list it. */
export function isOllamaCloudModel(modelId: string): boolean {
  return /[:-]cloud$/i.test(modelId.trim());
}

function canonicalName(name: string): string {
  const trimmed = name.trim().toLowerCase();
  const lastSegment = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return lastSegment.includes(":") ? trimmed : `${trimmed}:latest`;
}

/** The window `/api/ps` reports for `modelId`; `undefined` when the model is not loaded or the server does not say. */
export function loadedOllamaWindow(body: unknown, modelId: string): number | undefined {
  const models = (body as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return undefined;
  const wanted = canonicalName(modelId);
  for (const entry of models as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, model, context_length: window } = entry as Record<string, unknown>;
    if (![name, model].some((n) => typeof n === "string" && canonicalName(n) === wanted)) continue;
    if (typeof window === "number" && Number.isSafeInteger(window) && window > 0) return window;
  }
  return undefined;
}

/** {@link ServedWindow} over Ollama's own API. Every failure leaves the window unknown: the request itself then reports it. */
export class OllamaServedWindow implements ServedWindow {
  private readonly windows = new Map<string, number>();

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly baseUrl: string,
  ) {}

  current(modelId: string): number | undefined {
    return this.windows.get(canonicalName(modelId));
  }

  async refresh(modelId: string, options: { readonly signal?: AbortSignal | undefined; readonly onLoad?: () => void } = {}): Promise<void> {
    if (isOllamaCloudModel(modelId)) return;
    const key = canonicalName(modelId);
    let window = await this.loaded(modelId, options.signal);
    if (window === undefined) {
      this.windows.delete(key);
      if (options.signal?.aborted === true || !this.reachable) return;
      // The request would load the model anyway, so loading it here costs no extra time.
      options.onLoad?.();
      const response = await this.ask("/api/generate", LOAD_TIMEOUT_MS, options.signal, { model: modelId, stream: false });
      if (response === undefined) return;
      window = await this.loaded(modelId, options.signal);
    }
    if (window !== undefined) this.windows.set(key, window);
  }

  /** Whether the last `/api/ps` answered: a server without it is not asked to load anything. */
  private reachable = false;

  private async loaded(modelId: string, signal: AbortSignal | undefined): Promise<number | undefined> {
    const body = await this.ask("/api/ps", PS_TIMEOUT_MS, signal);
    this.reachable = Array.isArray((body as { models?: unknown } | undefined)?.models);
    return loadedOllamaWindow(body, modelId);
  }

  private async ask(path: string, timeoutMs: number, signal: AbortSignal | undefined, body?: object): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, "")}${path}`, {
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      return response.ok ? ((await response.json()) ?? undefined) : undefined;
    } catch {
      return undefined;
    }
  }
}
