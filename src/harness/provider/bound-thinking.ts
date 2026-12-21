// Claude's prefix check: from the 5.5 generation on, the API ties a thinking block to
// everything that stood before it when the model wrote it (`system`, `tools`, every
// earlier message) and to the thinking block before it. A request that sends the block
// after any of that changed can be refused with a 400, and so is every later request of
// the session. keryx does change it: it prunes and compacts old rounds, reconnects tools,
// rebuilds the system instruction on a resume.
//
// So a block keeps a fingerprint of what it was written after (`boundTo`), and a request
// carries only the newest unbroken run of blocks whose fingerprint still holds. Leaving
// out the rest is what Anthropic's documentation asks of code that rewrites a
// conversation; the text and tool calls of those rounds stay.
//
// Which models need this is the profile's `quirks.thinkingBoundToPrefix`. Pure.
import { createHash } from "node:crypto";
import type { NormalizedMessage, ProviderReplayItem } from "./types";

export type ThinkingBinding = NonNullable<ProviderReplayItem["boundTo"]>;

/** One message of the request: its thinking items, which go first, and the rest of it as sent. */
export interface MessageWithThinking {
  readonly thinking: readonly ProviderReplayItem[];
  readonly rest: unknown;
}

export interface BoundThinking {
  /** The items the request may carry. */
  readonly sendable: ReadonlySet<ProviderReplayItem>;
  /** What the reply's first thinking block will be bound to, given a request that carries `sendable`. */
  readonly next: ThinkingBinding;
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** `binding` as it stands for a block written right after `item`, with nothing between them. */
export function bindingAfter(binding: ThinkingBinding, item: ProviderReplayItem): ThinkingBinding {
  return { prefix: binding.prefix, previous: digest(JSON.stringify(item.data)) };
}

/** An adapter puts an item's own `data` object on the wire, so a wire block leads back to its item. */
export function replayItemsByData(messages: readonly NormalizedMessage[]): ReadonlyMap<unknown, ProviderReplayItem> {
  return new Map(messages.flatMap((message) => (message.reasoning?.replay ?? []).map((item) => [item.data, item] as const)));
}

/** `head` is what stands before the first message: the system instruction and the tools. */
export function bindThinking(head: unknown, messages: readonly MessageWithThinking[]): BoundThinking {
  const hash = createHash("sha256").update(JSON.stringify(head));
  const blocks: { item: ProviderReplayItem; id: string; holds: boolean }[] = [];
  for (const { thinking, rest } of messages) {
    const prefix = thinking.length === 0 ? "" : hash.copy().digest("hex").slice(0, 32);
    for (const item of thinking) {
      blocks.push({ item, id: digest(JSON.stringify(item.data)), holds: item.boundTo?.prefix === prefix });
    }
    hash.update(`\n${JSON.stringify(rest)}`);
  }
  // Newest first: each block names the one it was written after, so the run ends at the
  // first block that is gone or no longer holds.
  const sendable = new Set<ProviderReplayItem>();
  let newest: string | undefined;
  let wanted: string | undefined;
  for (const { item, id, holds } of blocks.reverse()) {
    if (newest !== undefined && id !== wanted) continue;
    if (!holds) {
      if (newest === undefined) continue;
      break;
    }
    sendable.add(item);
    newest ??= id;
    wanted = item.boundTo?.previous;
    if (wanted === undefined) break;
  }
  return { sendable, next: { prefix: hash.digest("hex").slice(0, 32), ...(newest === undefined ? {} : { previous: newest }) } };
}
