import type { QueueItem } from "./generated/types";

/**
 * The one rule for which queue items an operator may remove (review r8, architecture F-002): one still `queued`, and a `suspended`
 * configuration change, which is re-issued from the panel. A suspended message or command holds the operator's work: it is only
 * reauthorized.
 *
 * The session host, the terminal's `/queue`, the Hub's queue route and the Hub panel all decide it here. The Hub adds its own two
 * conditions around the call: an item a delivery has claimed, and a misfiled one.
 */
export function queueItemRemovable({ state, kind }: Pick<QueueItem, "state" | "kind">): boolean {
  return state === "queued" || (state === "suspended" && kind === "config");
}
