// ADR-0001 model profiles, flow P5 — `keryx model probe`: measure on the wire
// what an OpenAI-compatible provider accepts for one model, and decide which of
// those measurements are conclusive enough to store with source `measured`.
//
// Runs only from the explicit command (owner decision 3): it spends real
// tokens. Nothing else may import `runModelProbe`; `/status` reads
// `./model-probe-hint.ts`, which never touches the network.
//
// Raw HTTP, not the compat engine: the engine sends no effort today (flow P3)
// and turns status codes into normalized errors, and a 400 against a 200 is the
// whole measurement here. `fetch` is injected; the caller has already resolved
// the endpoint, the key and the egress rule.
import { CAPABILITY_EFFORT_LEVELS, type CacheMode, type ModelQuirks, type PartialCapabilities } from "../harness/routing/model-capability";
import { redactSensitiveText } from "../security/service";
import type { ReasoningEffortLevel } from "./agent";
import { extractContextWindow, findModelEntry } from "./model-limits";

/** Every level the profile vocabulary has except `off`, which is not a wire value. */
export const PROBE_EFFORT_LEVELS: readonly ReasoningEffortLevel[] = CAPABILITY_EFFORT_LEVELS.filter((level) => level !== "off");

/** A value no provider accepts as an effort: a server that takes it does not validate the field. */
export const PROBE_BOGUS_EFFORT = "keryx-probe-invalid";
/** A body field no provider defines. */
export const PROBE_UNKNOWN_FIELD = "keryx_probe_unknown_field";
/** The body field OpenAI and xAI document for routing a prompt to a warm cache. */
export const PROBE_CACHE_KEY_FIELD = "prompt_cache_key";

const DEFAULT_TIMEOUT_MS = 60_000;
const SHORT_REPLY_TOKENS = 32;
// Room for a reasoning model to think before it answers, so effort calls
// return reasoning token counts that can differ between levels.
const EFFORT_REPLY_TOKENS = 256;

export interface ProbeTarget {
  readonly modelId: string;
  /** Resolved base URL, before the chat or models path. */
  readonly baseUrl: string;
  /** Chat Completions path appended to `baseUrl`. */
  readonly chatPath: string;
  /** Model-list path appended to `baseUrl`. */
  readonly modelsPath: string;
  readonly apiKey?: string;
}

export interface ProbeDeps {
  readonly fetch: typeof fetch;
  /** Per request. */
  readonly timeoutMs?: number;
  /** A fresh value per cache pair, so a pair never reads a prefix an earlier run cached. */
  readonly nonce?: () => string;
  /** One line per request, for progress output. */
  readonly onStep?: (line: string) => void;
}

/** Usage figures the probe reads; each absent when the server did not report it. */
export interface ProbeUsage {
  readonly cachedTokens?: number;
  readonly reasoningTokens?: number;
}

/**
 * - `ok`: 2xx.
 * - `refused`: 400 or 422, the server read the request and rejected it.
 * - `missing`: 404 or 405, no such endpoint.
 * - `failed`: anything else (auth, rate limit, server error, network, timeout),
 *   which says nothing about the request's content.
 */
export type CallOutcome =
  | { readonly kind: "ok"; readonly status: number; readonly usage: ProbeUsage }
  | { readonly kind: "refused" | "missing"; readonly status: number; readonly message: string }
  | { readonly kind: "failed"; readonly status?: number; readonly message: string };

export interface CachePairResult {
  /** Whether the pair sent `prompt_cache_key`. */
  readonly withKey: boolean;
  readonly first: CallOutcome;
  readonly second?: CallOutcome;
  /** Cached input tokens the second request reported; `undefined` when it reported none or failed. */
  readonly secondCached?: number;
  /** The second request read from the cache. */
  readonly hit: boolean;
}

export type Verdict = "rejected" | "accepted" | "inconclusive";

export interface EffortProbeResult {
  readonly field: "reasoning_effort";
  readonly bogus: Verdict;
  readonly levels: Readonly<Partial<Record<ReasoningEffortLevel, Verdict>>>;
  readonly reasoningTokens: Readonly<Partial<Record<ReasoningEffortLevel, number>>>;
}

export interface ModelProbeReport {
  readonly modelId: string;
  /** A window the provider's `/models` reported for this model. */
  readonly modelsWindow?: number;
  readonly chat: {
    readonly available: boolean;
    readonly detail?: string;
    readonly maxTokensField?: "max_tokens" | "max_completion_tokens";
    readonly cache?: CachePairResult;
    readonly cacheWithKey?: CachePairResult;
    readonly unknownField?: Verdict;
    readonly effort?: EffortProbeResult;
  };
  readonly responses: {
    /** `null`: the request failed for a reason that says nothing about the endpoint (auth, credits, rate limit). */
    readonly available: boolean | null;
    readonly detail?: string;
    readonly cache?: CachePairResult;
  };
  /** Conclusive measurements, to store with source `measured`. Never `api`: P6 decides that. */
  readonly measured: PartialCapabilities;
  /** Values the provider reported rather than the probe measured, to store with source `reported`. */
  readonly reported: PartialCapabilities;
  /** Why a measurement was not stored. */
  readonly notes: readonly string[];
}

/** The first chat request failed for a reason that says nothing about the model (auth, rate limit, network). */
export class ModelProbeError extends Error {}

// --- Requests -------------------------------------------------------------------

function joinUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

/** The Responses path next to the chat path: `/v1/chat/completions` -> `/v1/responses`. */
export function responsesPathFor(chatPath: string): string {
  const suffix = "/chat/completions";
  return chatPath.endsWith(suffix) ? `${chatPath.slice(0, -suffix.length)}/responses` : "/v1/responses";
}

// About 1.6k tokens: above the 1024-token minimum OpenAI-style caches need
// before they store a prefix. The nonce leads, so every pair starts cold.
function cachePrefix(nonce: string): string {
  const lines = [`Probe run ${nonce}. The lines below only make this prompt long enough to be cached.`];
  for (let i = 1; i <= 80; i += 1) {
    lines.push(`Reference line ${i}: keryx model probe filler text, repeated so the provider can cache this prefix.`);
  }
  return lines.join("\n");
}

const SHORT_QUESTION = "Reply with the single word: ok";
const EFFORT_QUESTION = "What is 17 multiplied by 23? Answer with the number only.";

function asCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * Cached and reasoning tokens from a Chat Completions or Responses usage block.
 * Reads OpenAI / xAI / Z.AI (`prompt_tokens_details.cached_tokens`), DeepSeek
 * (`prompt_cache_hit_tokens`), Moonshot (`cached_tokens`) and the Responses
 * shape (`input_tokens_details.cached_tokens`).
 */
export function parseProbeUsage(body: unknown): ProbeUsage {
  const usage = record(record(body)?.usage);
  if (usage === undefined) return {};
  const cachedTokens =
    asCount(record(usage.prompt_tokens_details)?.cached_tokens) ??
    asCount(record(usage.input_tokens_details)?.cached_tokens) ??
    asCount(usage.prompt_cache_hit_tokens) ??
    asCount(usage.cached_tokens);
  const reasoningTokens =
    asCount(record(usage.completion_tokens_details)?.reasoning_tokens) ?? asCount(record(usage.output_tokens_details)?.reasoning_tokens);
  return {
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

function errorMessage(text: string): string {
  let message = text;
  try {
    const parsed = record(JSON.parse(text));
    const error = parsed?.error;
    if (typeof error === "string") message = error;
    else if (typeof record(error)?.message === "string") message = record(error)!.message as string;
    else if (typeof parsed?.message === "string") message = parsed.message;
  } catch {
    // Not JSON: the text itself.
  }
  return redactSensitiveText(message.replace(/\s+/g, " ").trim()).slice(0, 240);
}

async function call(target: ProbeTarget, deps: ProbeDeps, path: string, body: Record<string, unknown>): Promise<CallOutcome> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.apiKey !== undefined && target.apiKey.length > 0) headers.authorization = `Bearer ${target.apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await deps.fetch(joinUrl(target.baseUrl, path), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (res.ok) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { kind: "failed", status: res.status, message: "the response was not JSON" };
      }
      return { kind: "ok", status: res.status, usage: parseProbeUsage(parsed) };
    }
    const message = errorMessage(text);
    if (res.status === 400 || res.status === 422) return { kind: "refused", status: res.status, message };
    if (res.status === 404 || res.status === 405) return { kind: "missing", status: res.status, message };
    return { kind: "failed", status: res.status, message };
  } catch (error) {
    return { kind: "failed", message: controller.signal.aborted ? "timed out" : redactSensitiveText(String(error)).slice(0, 240) };
  } finally {
    clearTimeout(timer);
  }
}

function describe(outcome: CallOutcome): string {
  if (outcome.kind === "ok") return `${outcome.status}`;
  return `${outcome.status ?? "no response"}${outcome.message.length > 0 ? ` ${outcome.message}` : ""}`;
}

function verdictOf(outcome: CallOutcome): Verdict {
  if (outcome.kind === "ok") return "accepted";
  if (outcome.kind === "refused") return "rejected";
  return "inconclusive";
}

async function modelsWindow(target: ProbeTarget, deps: ProbeDeps): Promise<number | undefined> {
  const headers: Record<string, string> = {};
  if (target.apiKey !== undefined && target.apiKey.length > 0) headers.authorization = `Bearer ${target.apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await deps.fetch(joinUrl(target.baseUrl, target.modelsPath), { headers, signal: controller.signal });
    if (!res.ok) return undefined;
    const body = (await res.json()) as unknown;
    const data = record(body)?.data;
    const entries = Array.isArray(data) ? data : Array.isArray(body) ? body : [];
    return extractContextWindow(findModelEntry(entries, target.modelId));
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

// --- The probe ------------------------------------------------------------------

function defaultNonce(): string {
  return crypto.randomUUID();
}

/**
 * Measure one model. Sends, in order: a `/models` read; a Chat Completions
 * cache pair (and a second pair with `prompt_cache_key` when the first did not
 * hit); one request with an unknown body field; one bogus and one per level
 * effort request; a Responses cache pair with `prompt_cache_key`. About a dozen
 * short requests. Throws {@link ModelProbeError} when the first chat request
 * fails for a reason that is not the request's content.
 */
export async function runModelProbe(target: ProbeTarget, deps: ProbeDeps): Promise<ModelProbeReport> {
  const nonce = deps.nonce ?? defaultNonce;
  const step = deps.onStep ?? (() => {});
  const notes: string[] = [];
  const measured: Record<string, unknown> = {};
  const reported: Record<string, unknown> = {};

  const window = await modelsWindow(target, deps);
  step(`GET ${target.modelsPath}: ${window === undefined ? "no window reported" : `window ${window}`}`);
  if (window !== undefined) reported["context.window"] = window;

  // --- Chat Completions: availability, the max-tokens field, cache without a key.
  let tokensField: "max_tokens" | "max_completion_tokens" = "max_tokens";
  const chatBody = (prefix: string, question: string, tokens: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    model: target.modelId,
    stream: false,
    [tokensField]: tokens,
    messages: [
      ...(prefix.length > 0 ? [{ role: "system", content: prefix }] : []),
      { role: "user", content: question },
    ],
    ...extra,
  });
  const chat = (body: Record<string, unknown>): Promise<CallOutcome> => call(target, deps, target.chatPath, body);

  const pairPrefix = cachePrefix(nonce());
  let first = await chat(chatBody(pairPrefix, SHORT_QUESTION, SHORT_REPLY_TOKENS));
  if (first.kind === "refused" && /max_completion_tokens/.test(first.message)) {
    tokensField = "max_completion_tokens";
    first = await chat(chatBody(pairPrefix, SHORT_QUESTION, SHORT_REPLY_TOKENS));
  }
  step(`POST ${target.chatPath} (cache pair, 1/2): ${describe(first)}`);
  if (first.kind === "failed") {
    throw new ModelProbeError(`the first chat request failed (${describe(first)}); nothing was measured`);
  }

  let chatReport: ModelProbeReport["chat"];
  if (first.kind !== "ok") {
    chatReport = { available: false, detail: describe(first) };
    notes.push("Chat Completions did not accept the request, so no effort, cache or quirk was measured on it.");
  } else {
    const quirks: { -readonly [K in keyof ModelQuirks]: ModelQuirks[K] } = { maxTokensField: tokensField };

    const pair = async (withKey: boolean): Promise<CachePairResult> => {
      const prefix = withKey ? cachePrefix(nonce()) : pairPrefix;
      const key = withKey ? { [PROBE_CACHE_KEY_FIELD]: `keryx-probe-${nonce()}` } : {};
      const opening = withKey ? await chat(chatBody(prefix, SHORT_QUESTION, SHORT_REPLY_TOKENS, key)) : first;
      if (withKey) step(`POST ${target.chatPath} (cache pair with ${PROBE_CACHE_KEY_FIELD}, 1/2): ${describe(opening)}`);
      if (opening.kind !== "ok") return { withKey, first: opening, hit: false };
      const second = await chat(chatBody(prefix, SHORT_QUESTION, SHORT_REPLY_TOKENS, key));
      step(`POST ${target.chatPath} (cache pair${withKey ? ` with ${PROBE_CACHE_KEY_FIELD}` : ""}, 2/2): ${describe(second)}`);
      const secondCached = second.kind === "ok" ? second.usage.cachedTokens : undefined;
      return { withKey, first: opening, second, ...(secondCached !== undefined ? { secondCached } : {}), hit: (secondCached ?? 0) > 0 };
    };

    const cache = await pair(false);

    const unknown = await chat(chatBody("", SHORT_QUESTION, SHORT_REPLY_TOKENS, { [PROBE_UNKNOWN_FIELD]: true }));
    step(`POST ${target.chatPath} (unknown body field): ${describe(unknown)}`);
    const unknownField = verdictOf(unknown);
    if (unknownField !== "inconclusive") quirks.rejectsUnknownFields = unknownField === "rejected";
    else notes.push(`The unknown-field request failed (${describe(unknown)}); rejectsUnknownFields was not measured.`);

    const cacheWithKey = cache.hit ? undefined : await pair(true);
    let cacheMode: CacheMode | undefined;
    if (cache.hit) cacheMode = "auto-prefix";
    else if (cacheWithKey?.hit === true) {
      cacheMode = "key";
      measured["cache.keyTransport"] = { body: PROBE_CACHE_KEY_FIELD };
    } else {
      notes.push("No cache read was reported on a repeated request, with or without a cache key; cache.mode was not stored.");
    }
    if (cacheMode !== undefined) measured["cache.mode"] = cacheMode;

    const effort = await probeEffort(chat, (extra) => chatBody("", EFFORT_QUESTION, EFFORT_REPLY_TOKENS, extra), step, target.chatPath);
    const accepted = PROBE_EFFORT_LEVELS.filter((level) => effort.levels[level] === "accepted");
    const conclusive = PROBE_EFFORT_LEVELS.every((level) => effort.levels[level] !== "inconclusive");
    if (effort.bogus === "rejected" && conclusive && accepted.length > 0) {
      measured["reasoning.levels"] = accepted;
      measured["reasoning.wire"] = { kind: "field", path: effort.field };
    } else if (effort.bogus === "accepted") {
      notes.push(`The server accepted a bogus ${effort.field}, so it does not validate the field; effort levels were not stored.`);
    } else if (!conclusive || effort.bogus === "inconclusive") {
      notes.push("Some effort requests failed for reasons unrelated to the value; effort levels were not stored.");
    } else {
      notes.push(`No ${effort.field} value was accepted; effort levels were not stored.`);
    }

    measured.quirks = quirks;
    chatReport = {
      available: true,
      maxTokensField: tokensField,
      cache,
      ...(cacheWithKey !== undefined ? { cacheWithKey } : {}),
      unknownField,
      effort,
    };
  }

  // --- Responses API: availability and a cache pair with a key. Reported, never stored.
  const responsesPath = responsesPathFor(target.chatPath);
  const responsesPrefix = cachePrefix(nonce());
  const responsesKey = `keryx-probe-${nonce()}`;
  const responsesBody = {
    model: target.modelId,
    input: [
      { role: "system", content: responsesPrefix },
      { role: "user", content: SHORT_QUESTION },
    ],
    max_output_tokens: SHORT_REPLY_TOKENS,
    [PROBE_CACHE_KEY_FIELD]: responsesKey,
  };
  const r1 = await call(target, deps, responsesPath, responsesBody);
  step(`POST ${responsesPath} (cache pair with ${PROBE_CACHE_KEY_FIELD}, 1/2): ${describe(r1)}`);
  let responsesReport: ModelProbeReport["responses"];
  if (r1.kind !== "ok") {
    responsesReport = { available: r1.kind === "failed" ? null : false, detail: describe(r1) };
  } else {
    const r2 = await call(target, deps, responsesPath, responsesBody);
    step(`POST ${responsesPath} (cache pair with ${PROBE_CACHE_KEY_FIELD}, 2/2): ${describe(r2)}`);
    const secondCached = r2.kind === "ok" ? r2.usage.cachedTokens : undefined;
    responsesReport = {
      available: true,
      cache: { withKey: true, first: r1, second: r2, ...(secondCached !== undefined ? { secondCached } : {}), hit: (secondCached ?? 0) > 0 },
    };
  }

  return {
    modelId: target.modelId,
    ...(window !== undefined ? { modelsWindow: window } : {}),
    chat: chatReport,
    responses: responsesReport,
    measured: measured as PartialCapabilities,
    reported: reported as PartialCapabilities,
    notes,
  };
}

async function probeEffort(
  chat: (body: Record<string, unknown>) => Promise<CallOutcome>,
  body: (extra: Record<string, unknown>) => Record<string, unknown>,
  step: (line: string) => void,
  chatPath: string,
): Promise<EffortProbeResult> {
  const field = "reasoning_effort" as const;
  const bogusOutcome = await chat(body({ [field]: PROBE_BOGUS_EFFORT }));
  step(`POST ${chatPath} (${field}=${PROBE_BOGUS_EFFORT}): ${describe(bogusOutcome)}`);
  const levels: Partial<Record<ReasoningEffortLevel, Verdict>> = {};
  const reasoningTokens: Partial<Record<ReasoningEffortLevel, number>> = {};
  for (const level of PROBE_EFFORT_LEVELS) {
    const outcome = await chat(body({ [field]: level }));
    step(`POST ${chatPath} (${field}=${level}): ${describe(outcome)}`);
    levels[level] = verdictOf(outcome);
    if (outcome.kind === "ok" && outcome.usage.reasoningTokens !== undefined) reasoningTokens[level] = outcome.usage.reasoningTokens;
  }
  return { field, bogus: verdictOf(bogusOutcome), levels, reasoningTokens };
}

// --- Report text ------------------------------------------------------------------

function pairLine(label: string, pair: CachePairResult | undefined): string | undefined {
  if (pair === undefined) return undefined;
  if (pair.second === undefined || pair.second.kind !== "ok") {
    return `${label}: request ${pair.second === undefined ? describe(pair.first) : describe(pair.second)}`;
  }
  if (pair.secondCached === undefined) return `${label}: no cached-token count in the usage`;
  return `${label}: second request read ${pair.secondCached} cached tokens${pair.hit ? "" : " (no cache read)"}`;
}

/** Human-readable report lines. */
export function formatModelProbeReport(report: ModelProbeReport): string[] {
  const lines: string[] = [];
  lines.push(`window from /models: ${report.modelsWindow ?? "not reported"}`);
  const { chat, responses } = report;
  lines.push(`Chat Completions: ${chat.available ? "available" : `not available (${chat.detail ?? "unknown"})`}`);
  if (chat.available) {
    lines.push(`  max tokens field: ${chat.maxTokensField}`);
    const plain = pairLine("  cache, no key", chat.cache);
    if (plain !== undefined) lines.push(plain);
    const keyed = pairLine(`  cache, ${PROBE_CACHE_KEY_FIELD}`, chat.cacheWithKey);
    if (keyed !== undefined) lines.push(keyed);
    lines.push(`  unknown body field: ${chat.unknownField}`);
    if (chat.effort !== undefined) {
      const { effort } = chat;
      lines.push(`  ${effort.field}: bogus value ${effort.bogus}`);
      for (const level of PROBE_EFFORT_LEVELS) {
        const tokens = effort.reasoningTokens[level];
        lines.push(`    ${level}: ${effort.levels[level] ?? "not sent"}${tokens !== undefined ? `, ${tokens} reasoning tokens` : ""}`);
      }
    }
  }
  const responsesState =
    responses.available === true ? "available" : responses.available === false ? "not available" : "could not tell";
  lines.push(`Responses API: ${responsesState}${responses.detail !== undefined ? ` (${responses.detail})` : ""}`);
  const responsesCache = pairLine(`  cache, ${PROBE_CACHE_KEY_FIELD}`, responses.cache);
  if (responsesCache !== undefined) lines.push(responsesCache);
  for (const note of report.notes) lines.push(`note: ${note}`);
  return lines;
}
