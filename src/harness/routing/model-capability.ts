// ADR-0001 (docs/decisions/model-profiles) flow P1 — the capability profile:
// every fact an adapter, the context guard, the rewrite gate or the cost
// estimate needs about a model. This module holds the TYPES and the validation
// of stored values. Curated rows are in `./model-capability-curated.ts`, the
// layered resolver in `./model-capability-resolve.ts`, persistence in
// `./model-profile.ts` (`model-profiles.json`).
//
// The rewrite gate, the cost estimate, the context window and `/status` read
// the resolved profile (flow P2). The Chat Completions engine builds requests from
// it: the effort (flow P3), reasoning replay, the cache key and the quirks (flow P4).
//
// No runtime import of `./model-profile.ts` here (type-only), so that module can
// import the sanitizer without a cycle.
import { REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ProfileSource } from "./model-profile";

export type ModelApi = "chat-completions" | "responses" | "anthropic-messages" | "gemini" | "ollama";

/** How a reasoning level reaches the request. The adapter owns how the shape is built. */
export type ReasoningWire =
  | { readonly kind: "none" }
  | { readonly kind: "field"; readonly path: string }
  | { readonly kind: "budget"; readonly path: string; readonly tokens: Readonly<Record<string, number>> }
  | { readonly kind: "adaptive" };

/**
 * How a model gets its earlier reasoning back. `encrypted-item` belongs to the native
 * adapters. On Chat Completions the assistant message carries: `reasoning-content` a
 * `reasoning_content` string; `reasoning` a `reasoning` string; `reasoning-details` the
 * `reasoning_details` array as received; `split` MiniMax's out-of-band mode, which also
 * asks for it with `reasoning_split: true`.
 */
export type ReasoningReplayMode = "none" | "encrypted-item" | "reasoning-content" | "split" | "reasoning" | "reasoning-details";

export type CacheMode = "auto-prefix" | "key" | "breakpoints" | "none";

export interface CacheKeyTransport {
  readonly body?: string;
  readonly headers?: readonly string[];
}

export interface ModelQuirks {
  readonly maxTokensField?: "max_tokens" | "max_completion_tokens";
  /** `false`: the model fixes its own temperature, so a request leaves the field out. */
  readonly temperature?: boolean;
  /** `true`: the gateway refuses a body field it does not know. A field the profile names is known to it. */
  readonly rejectsUnknownFields?: boolean;
  /**
   * `true`: the API refuses a request with tools when an earlier assistant tool-call turn
   * comes without its reasoning, so a restored session's tool rounds go to it as text.
   */
  readonly requiresToolReplay?: boolean;
  /**
   * `true`: the API refuses a thinking block when anything before it changed since the model
   * wrote it, so a request leaves such blocks out (`provider/bound-thinking.ts`).
   */
  readonly thinkingBoundToPrefix?: boolean;
}

/**
 * Every capability field, addressed by its dotted path in
 * {@link ModelCapabilityProfile}. Curated rows, session overrides and stored
 * values are all sparse maps over these paths.
 */
export interface CapabilityValues {
  readonly api: ModelApi;
  /** Input window in tokens. Stored as `ModelProfile.contextLength` — one window source. */
  readonly "context.window": number;
  readonly "context.maxOutput": number;
  /** Share of the window at which compaction starts, (0, 1]. */
  readonly "context.compactAt": number;
  /** What the model accepts; `[]` = no effort control. */
  readonly "reasoning.levels": readonly ReasoningEffortLevel[];
  readonly "reasoning.defaultEffort": ReasoningEffortLevel;
  /**
   * Beyond the ADR schema: requested level -> level sent, for the levels not in
   * `reasoning.levels`. Today's clamps are not all "nearest lower" (Gemini 3
   * raises `medium` to `high`), so the levels alone cannot reproduce them.
   */
  readonly "reasoning.clamp": Readonly<Partial<Record<ReasoningEffortLevel, ReasoningEffortLevel>>>;
  readonly "reasoning.wire": ReasoningWire;
  readonly "reasoning.replay": ReasoningReplayMode;
  readonly "cache.mode": CacheMode;
  readonly "cache.keyTransport": CacheKeyTransport;
  /** Cached / uncached input price, (0, 1]. The billing figure the cost estimate uses. */
  readonly "cache.readRatio": number;
  /** Cache write price multiple, Anthropic-style. */
  readonly "cache.writeRatio": number;
  /**
   * Beyond the ADR schema: the ratio the rewrite gate assumes, which differs
   * from the billing ratio (0.25 against 0.5 for OpenAI). Kept apart so both
   * reproduce exactly; read it through `rewriteGateReadRatio`.
   */
  readonly "cache.rewriteReadRatio": number;
  /** Per million tokens. Stored as `ModelProfile.priceInputPerMillion` / `priceOutputPerMillion`. */
  readonly "price.input": number;
  readonly "price.output": number;
  readonly quirks: ModelQuirks;
}

export type CapabilityFieldPath = keyof CapabilityValues;

export type PartialCapabilities = { readonly [K in CapabilityFieldPath]?: CapabilityValues[K] };

/** The sources a stored capability value can have; only these persist. */
export type StoredCapabilitySource = "operator" | "measured" | "reported";

export interface StoredCapability<T> {
  readonly value: T;
  readonly source: StoredCapabilitySource;
  /** ISO time of the write — a measured value is only as good as its date. */
  readonly at: string;
}

/**
 * `ModelProfile.capabilities`. `context.window` and `price.*` appear here only as
 * `measured` or `reported`: an operator's figure goes in the profile's own
 * column. A keryx that predates this map drops the map and keeps the profile,
 * where an unknown column source would make it drop the whole entry.
 */
export type StoredCapabilities = { readonly [K in CapabilityFieldPath]?: StoredCapability<CapabilityValues[K]> };

/** A resolved value's source: a profile source, or `session` for this session's own override. */
export type ResolvedSource = ProfileSource | "session";

export type CapabilityField<T> =
  | {
      readonly value: T;
      readonly source: Exclude<ResolvedSource, "unknown">;
      /** The curated row that supplied a `curated` value, as `provider/model` (plus `@host`). */
      readonly pattern?: string;
    }
  | { readonly value: "unknown"; readonly source: "unknown" };

export interface ModelCapabilityProfile {
  readonly providerId: string;
  readonly modelId: string;
  readonly api: CapabilityField<ModelApi>;
  readonly context: {
    readonly window: CapabilityField<number>;
    readonly maxOutput: CapabilityField<number>;
    readonly compactAt: CapabilityField<number>;
  };
  readonly reasoning: {
    readonly levels: CapabilityField<readonly ReasoningEffortLevel[]>;
    readonly defaultEffort: CapabilityField<ReasoningEffortLevel>;
    readonly clamp: CapabilityField<CapabilityValues["reasoning.clamp"]>;
    readonly wire: CapabilityField<ReasoningWire>;
    readonly replay: CapabilityField<ReasoningReplayMode>;
  };
  readonly cache: {
    readonly mode: CapabilityField<CacheMode>;
    readonly keyTransport: CapabilityField<CacheKeyTransport>;
    readonly readRatio: CapabilityField<number>;
    readonly writeRatio: CapabilityField<number>;
    readonly rewriteReadRatio: CapabilityField<number>;
  };
  readonly price: {
    readonly input: CapabilityField<number>;
    readonly output: CapabilityField<number>;
  };
  readonly quirks: CapabilityField<ModelQuirks>;
}

// ---------------------------------------------------------------------------
// Validation — a hand-edited or stale-shaped stored value is dropped, never
// trusted (same posture as `sanitizeStoredProfile`).
// ---------------------------------------------------------------------------

const MODEL_APIS: ReadonlySet<string> = new Set(["chat-completions", "responses", "anthropic-messages", "gemini", "ollama"]);
// The effort vocabulary, from the leaf `src/lib/reasoning-effort.ts`.
export const CAPABILITY_EFFORT_LEVELS: readonly ReasoningEffortLevel[] = REASONING_EFFORT_LEVELS;
const REPLAY_MODES: ReadonlySet<string> = new Set(["none", "encrypted-item", "reasoning-content", "split", "reasoning", "reasoning-details"]);
const CACHE_MODES: ReadonlySet<string> = new Set(["auto-prefix", "key", "breakpoints", "none"]);
const STORED_SOURCES: ReadonlySet<string> = new Set(["operator", "measured", "reported"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEffortLevel(value: unknown): value is ReasoningEffortLevel {
  return typeof value === "string" && (CAPABILITY_EFFORT_LEVELS as readonly string[]).includes(value);
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isShare(value: unknown): value is number {
  return isPositive(value) && value <= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isWire(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === "none" || value.kind === "adaptive") return true;
  if (value.kind === "field") return isNonEmptyString(value.path);
  if (value.kind === "budget") {
    return isNonEmptyString(value.path) && isRecord(value.tokens) && Object.values(value.tokens).every((n) => typeof n === "number" && Number.isFinite(n));
  }
  return false;
}

function isKeyTransport(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.body !== undefined && !isNonEmptyString(value.body)) return false;
  return value.headers === undefined || (Array.isArray(value.headers) && value.headers.every(isNonEmptyString));
}

const QUIRK_FLAGS = ["temperature", "rejectsUnknownFields", "requiresToolReplay", "thinkingBoundToPrefix"] as const satisfies readonly (keyof ModelQuirks)[];

function isQuirks(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { maxTokensField, ...flags } = value;
  if (maxTokensField !== undefined && maxTokensField !== "max_tokens" && maxTokensField !== "max_completion_tokens") return false;
  return QUIRK_FLAGS.every((flag) => flags[flag] === undefined || typeof flags[flag] === "boolean");
}

const isPrice = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const VALIDATORS: Readonly<Record<CapabilityFieldPath, (value: unknown) => boolean>> = {
  api: (v) => typeof v === "string" && MODEL_APIS.has(v),
  "context.window": isPositive,
  "price.input": isPrice,
  "price.output": isPrice,
  "context.maxOutput": isPositive,
  "context.compactAt": isShare,
  "reasoning.levels": (v) => Array.isArray(v) && v.every(isEffortLevel),
  "reasoning.defaultEffort": isEffortLevel,
  "reasoning.clamp": (v) => isRecord(v) && Object.entries(v).every(([from, to]) => isEffortLevel(from) && isEffortLevel(to)),
  "reasoning.wire": isWire,
  "reasoning.replay": (v) => typeof v === "string" && REPLAY_MODES.has(v),
  "cache.mode": (v) => typeof v === "string" && CACHE_MODES.has(v),
  "cache.keyTransport": isKeyTransport,
  "cache.readRatio": isShare,
  "cache.writeRatio": isPositive,
  "cache.rewriteReadRatio": isShare,
  quirks: isQuirks,
};

export function isCapabilityFieldPath(path: string): path is CapabilityFieldPath {
  return Object.hasOwn(VALIDATORS, path);
}

/** True when `value` is well-formed for `path`. */
export function isValidCapabilityValue(path: CapabilityFieldPath, value: unknown): boolean {
  return VALIDATORS[path](value);
}

const COLUMN_PATHS: ReadonlySet<string> = new Set<CapabilityFieldPath>(["context.window", "price.input", "price.output"]);

/** The well-formed entries of a stored `capabilities` map, or `undefined` when none survive. Never throws. */
export function sanitizeStoredCapabilities(value: unknown): StoredCapabilities | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, StoredCapability<unknown>> = {};
  for (const [path, entry] of Object.entries(value)) {
    if (!isCapabilityFieldPath(path) || !isRecord(entry)) continue;
    if (typeof entry.source !== "string" || !STORED_SOURCES.has(entry.source)) continue;
    // An operator's window or price is the profile's column; a map entry would shadow it.
    if (entry.source === "operator" && COLUMN_PATHS.has(path)) continue;
    if (typeof entry.at !== "string" || !isValidCapabilityValue(path, entry.value)) continue;
    out[path] = { value: entry.value, source: entry.source as StoredCapabilitySource, at: entry.at };
  }
  return Object.keys(out).length === 0 ? undefined : (out as StoredCapabilities);
}
