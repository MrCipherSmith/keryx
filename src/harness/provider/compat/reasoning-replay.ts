// Flow 563 (ADR-0001 P4): reasoning replay on the Chat Completions compat engine. One
// rule (`resolveCompatReasoning`) says how a model's reasoning is read and sent back;
// `stream` builds the request with it, collects the round's replay item with it, and
// `describe` reports from it. Pure.
import type { ModelCapabilityProfile } from "../../routing/model-capability";
import { bindThinking, replayItemsByData, type ThinkingBinding } from "../bound-thinking";
import type { NormalizedMessage, ProviderReplayItem } from "../types";

/** The operator's own `reasoning` config of a custom provider (`CustomCompatProvider.reasoning`, `src/lib/provider-config.ts`). */
export interface CompatReasoningConfig {
  /**
   * `"field"` (default when absent): reasoning read from the
   * `reasoning`/`reasoning_content` delta field.
   * `"inline-tags"`: `delta.content` is routed through `ThinkTagParser`
   * (MiniMax's default `<think>…</think>` shape).
   * `"split"`: content passes through unchanged; reasoning is expected
   * out-of-band (typically paired with a `requestParams` opt-in, e.g.
   * MiniMax's `reasoning_split: true`).
   */
  readonly format?: "field" | "inline-tags" | "split";
  /**
   * Shallow-merged into the compat request payload AFTER the base fields.
   * `model`, `messages`, `stream`, and `tools` are never overridable —
   * those keys are ignored when merging.
   */
  readonly requestParams?: Readonly<Record<string, unknown>>;
  /** The names custom providers are configured with; `resolveCompatReasoning` maps them to `reasoning-content` and `split`. */
  readonly replay?: "none" | "deepseek" | "minimax";
}

/** The replay modes this engine can build; a profile's other modes belong to a native adapter. */
export type CompatReplayMode = "none" | "reasoning-content" | "split" | "reasoning" | "reasoning-details";

export interface CompatReasoning {
  readonly format?: CompatReasoningConfig["format"];
  readonly requestParams?: CompatReasoningConfig["requestParams"];
  readonly replay: CompatReplayMode;
  /** The remote API refuses a tool-bearing request whose earlier turn lacks its reasoning. */
  readonly requiresToolReplay: boolean;
}

/** The model a replay item came from. */
export type ReplayProducer = NonNullable<ProviderReplayItem["producer"]>;

/**
 * Stable providerId stamped on every `reasoning_replay` item this engine
 * emits (flow 268 T12 / AC7), and the ONLY providerId this engine reads back
 * off `NormalizedMessage.reasoning.replay` when building a later request — an
 * item stamped by a different adapter (Anthropic's `thinking_signature`,
 * Gemini's `thought_signature`, …) is ignored rather than guessed at. Shared
 * across every OpenAI-compat gateway, because the replay SHAPE is a property of
 * the wire protocol; the model an item belongs to is its `producer`.
 */
export const COMPAT_REPLAY_PROVIDER_ID = "openai-compat";

const NO_REPLAY: CompatReasoning = { replay: "none", requiresToolReplay: false };

/**
 * How requests to a model with `profile` handle reasoning. An `explicit` config on the
 * provider wins as a whole, verbatim, including one that turns replay off.
 *
 * `split` is MiniMax's out-of-band mode. Its un-configured default duplicates every
 * reasoning phrase (inline in `delta.content` and again in `delta.reasoning`) and the
 * `reasoning` field bleeds answer text at the boundary (live run against MiniMax-M3,
 * 2026-09-17), so the request asks for `reasoning_split: true`.
 */
export function resolveCompatReasoning(explicit: CompatReasoningConfig | undefined, profile: ModelCapabilityProfile | undefined): CompatReasoning {
  if (explicit !== undefined) {
    const { format, requestParams, replay } = explicit;
    return {
      ...(format === undefined ? {} : { format }),
      ...(requestParams === undefined ? {} : { requestParams }),
      replay: replay === "deepseek" ? "reasoning-content" : replay === "minimax" ? "split" : "none",
      requiresToolReplay: replay === "deepseek",
    };
  }
  if (profile === undefined) return NO_REPLAY;
  const quirks = profile.quirks.value;
  const requiresToolReplay = quirks !== "unknown" && quirks.requiresToolReplay === true;
  const replay = profile.reasoning.replay.value;
  switch (replay) {
    case "split":
      return { format: "split", requestParams: { reasoning_split: true }, replay, requiresToolReplay };
    case "reasoning-content":
    case "reasoning":
    case "reasoning-details":
      return { replay, requiresToolReplay };
    default:
      return { replay: "none", requiresToolReplay };
  }
}

/** The assistant-message field each mode that echoes one field writes; also the kind of its replay item. */
const ECHO_FIELD = { "reasoning-content": "reasoning_content", reasoning: "reasoning", "reasoning-details": "reasoning_details" } as const;

/**
 * True for the mode that takes plain reasoning text from any model: the API refuses a
 * tool request without it, so text of another model is better than none.
 */
const acceptsAnyProducer = (reasoning: CompatReasoning): boolean => reasoning.replay === "reasoning-content" && reasoning.requiresToolReplay;

const isNonEmpty = (data: unknown): boolean => (typeof data === "string" || Array.isArray(data)) && data.length > 0;

/**
 * What an assistant {@link NormalizedMessage} sends on a LATER request:
 *
 * - `reasoning-content` on a model that refuses a tool request without it (DeepSeek):
 *   `reasoning_content`, only when the request carries tools (DeepSeek ignores it
 *   otherwise), whichever compat model wrote it.
 * - `reasoning-content`, `reasoning` and `reasoning-details` otherwise: that field, on
 *   every request, only when `producer` is the model that wrote the item. Signatures
 *   and encrypted blocks are refused by another model, and a session can switch models.
 * - `split` (MiniMax): a `raw_content` item REPLACES `content` verbatim (the original
 *   `<think>…</think>` text must round-trip unedited); a `reasoning_details` item is
 *   attached as is. Items of the modes above name their producer and are left out.
 * - `none`, or a message with no item to send: `content` alone.
 */
export function resolveAssistantReplay(
  message: NormalizedMessage,
  reasoning: CompatReasoning,
  requestHasTools: boolean,
  producer: ReplayProducer,
): { content: string; extra: Record<string, unknown> } {
  const plain = { content: message.content, extra: {} };
  const { replay } = reasoning;
  if (replay === "none") return plain;
  const owned = (message.reasoning?.replay ?? []).filter((item) => item.providerId === COMPAT_REPLAY_PROVIDER_ID);
  if (replay === "split") {
    const own = owned.filter((item) => item.producer === undefined);
    const rawContent = own.find((item) => item.kind === "raw_content");
    const details = own.find((item) => item.kind === "reasoning_details");
    return {
      content: typeof rawContent?.data === "string" ? rawContent.data : message.content,
      extra: details === undefined ? {} : { reasoning_details: details.data },
    };
  }
  const field = ECHO_FIELD[replay];
  const anyProducer = acceptsAnyProducer(reasoning);
  if (anyProducer && !requestHasTools) return plain;
  const item = owned.find(
    ({ kind, producer: from }) => kind === field && (anyProducer || (from?.provider === producer.provider && from.model === producer.model)),
  );
  return item !== undefined && isNonEmpty(item.data) ? { content: message.content, extra: { [field]: item.data } } : plain;
}

/**
 * For a model whose thinking is bound to what stood before it: `wire` without the
 * `reasoning_details` that no longer fit, and what the reply's own will be bound to.
 */
export function boundReasoningDetails(
  wire: readonly Record<string, unknown>[],
  source: readonly NormalizedMessage[],
  tools: readonly unknown[] | undefined,
): { messages: Record<string, unknown>[]; next: ThinkingBinding } {
  const items = replayItemsByData(source);
  const parts = wire.map((message) => {
    const { reasoning_details: details, ...rest } = message;
    const item = details === undefined ? undefined : items.get(details);
    return { message, item, rest };
  });
  const { sendable, next } = bindThinking(
    { tools },
    parts.map(({ item, rest }) => ({ thinking: item === undefined ? [] : [item], rest })),
  );
  return { messages: parts.map(({ message, item, rest }) => (item === undefined || sendable.has(item) ? message : rest)), next };
}

// --- Merging streamed `reasoning_details` ---------------------------------------

type DetailBlock = Record<string, unknown>;

/** Fields a block may receive in pieces; every other field is a single value. */
const FRAGMENTED_FIELDS: ReadonlySet<string> = new Set(["text", "summary", "data", "signature"]);

const isPresent = (value: unknown): boolean => value !== undefined && value !== null;
const conflicts = (a: unknown, b: unknown): boolean => isPresent(a) && isPresent(b) && a !== b;

/**
 * The block `item` continues, or `undefined` when it starts a new one. `index` names a
 * block, but a summary and the encrypted item that follows it can share one, so a
 * different `type` or `id` is a new block, and only the latest block of an index is
 * continued: the order never changes. Text after a signature is a new block, since the
 * signature closes one (unless the text repeats that signature). Without an index or a shared id, two items with `data` are two blocks;
 * with one, the second continues the first, as a long encrypted value may arrive in pieces.
 */
function continuedBlock(blocks: readonly DetailBlock[], item: DetailBlock): DetailBlock | undefined {
  const { index, id } = item;
  const latestFirst = [...blocks].reverse();
  const byId = isPresent(id) ? latestFirst.find((block) => block.id === id) : undefined;
  const candidate = isPresent(index) ? latestFirst.find((block) => block.index === index) : (byId ?? latestFirst[0]);
  if (candidate === undefined || conflicts(candidate.type, item.type) || conflicts(candidate.id, id)) return undefined;
  if (isNonEmpty(candidate.signature) && isNonEmpty(item.text) && item.signature !== candidate.signature) return undefined;
  if (isPresent(index) || byId !== undefined) return candidate;
  return isPresent(candidate.data) && isPresent(item.data) ? undefined : candidate;
}

/** Adds one streamed `reasoning_details` item to `blocks`, losing no field of any fragment. */
export function mergeReasoningDetail(blocks: DetailBlock[], item: DetailBlock): void {
  const block = continuedBlock(blocks, item);
  if (block === undefined) {
    blocks.push({ ...item });
    return;
  }
  for (const [key, value] of Object.entries(item)) {
    const held = block[key];
    if (!isPresent(held)) {
      block[key] = value;
    } else if (FRAGMENTED_FIELDS.has(key) && typeof held === "string" && typeof value === "string") {
      // A gateway may repeat a complete signature on a later fragment.
      if (key !== "signature" || held !== value) block[key] = held + value;
    }
  }
}

/** One MiniMax `reasoning_details` item: the fields of the FIRST fragment, and every fragment's `text`. */
interface SplitDetailSlot {
  readonly fields: Record<string, unknown>;
  text: string;
}

/**
 * Collects one round's replay item from its deltas, byte for byte. A round has at most one item; it is
 * read only when the round ends normally, never after an abort, a timeout or an error.
 */
export class CompatReplayCollector {
  private reasoningText = "";
  private rawContent = "";
  private readonly blocks: DetailBlock[] = [];
  /** Keyed by `index` (stable across fragments), then `id`, else one slot shared by items with neither. */
  private readonly splitSlots = new Map<string, SplitDetailSlot>();

  constructor(
    private readonly reasoning: CompatReasoning,
    private readonly producer: ReplayProducer,
    /** What the round's reasoning is written after, for a model that checks it. */
    private readonly boundTo?: ThinkingBinding,
  ) {}

  /** `delta.reasoning` / `delta.reasoning_content`, before any tag stripping. */
  addReasoningText(text: string): void {
    this.reasoningText += text;
  }

  /** `delta.content`, before any think-tag parsing. */
  addContent(content: string): void {
    this.rawContent += content;
  }

  /**
   * `delta.reasoning_details`. OpenRouter sends the same text in `delta.reasoning` too, so its mode takes the
   * details either way; `split` takes them only when the delta has no reasoning text of its own.
   */
  addDetails(items: readonly Record<string, unknown>[], besideReasoningText: boolean): void {
    if (this.reasoning.replay === "reasoning-details") {
      for (const item of items) if (Object.keys(item).length > 0) mergeReasoningDetail(this.blocks, item);
    } else if (this.reasoning.replay === "split" && !besideReasoningText) {
      for (const item of items) this.addSplitDetail(item);
    }
  }

  private addSplitDetail(item: Record<string, unknown>): void {
    const { index, id } = item;
    const key =
      typeof index === "number" && Number.isFinite(index) ? `idx:${index}` : typeof id === "string" && id.length > 0 ? `id:${id}` : "none";
    let slot = this.splitSlots.get(key);
    if (slot === undefined) {
      const { text: _text, ...fields } = item;
      slot = { fields, text: "" };
      this.splitSlots.set(key, slot);
    }
    if (typeof item.text === "string") slot.text += item.text;
  }

  /** The round's item, or `undefined` when it has nothing to replay. */
  item(): ProviderReplayItem | undefined {
    const { replay } = this.reasoning;
    if (replay === "none") return undefined;
    if (replay === "split") return this.splitItem();
    const data = replay === "reasoning-details" ? this.blocks : this.reasoningText;
    if (data.length === 0) return undefined;
    return {
      providerId: COMPAT_REPLAY_PROVIDER_ID,
      kind: ECHO_FIELD[replay],
      data,
      ...(acceptsAnyProducer(this.reasoning) ? {} : { producer: this.producer }),
      ...(this.boundTo === undefined ? {} : { boundTo: this.boundTo }),
    };
  }

  /** Merged `reasoning_details` when there are any, else the raw content when it carries inline reasoning. */
  private splitItem(): ProviderReplayItem | undefined {
    if (this.splitSlots.size > 0) {
      const data = [...this.splitSlots.values()].map((slot) => ({ ...slot.fields, text: slot.text }));
      return { providerId: COMPAT_REPLAY_PROVIDER_ID, kind: "reasoning_details", data };
    }
    if (this.rawContent.length > 0 && (this.reasoning.format === "inline-tags" || this.rawContent.includes("<think>"))) {
      return { providerId: COMPAT_REPLAY_PROVIDER_ID, kind: "raw_content", data: this.rawContent };
    }
    return undefined;
  }
}
