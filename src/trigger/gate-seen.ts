// What an `onlyNew` gate remembers, decided without I/O.
//
// A gate that watches a condition prints the same line for as long as the condition holds: a red
// build stays red for hours, and a schedule that fires every ten minutes would start a model turn
// for it each time. With `onlyNew`, keryx keeps the sha256 of the items the gate printed last time
// and passes on only the ones no run has finished with.
//
//   - An item is finished when the turn that carried it ended normally. A turn that failed (provider
//     error, timeout, crash) leaves it pending, so it is offered again, at most
//     {@link GATE_ITEM_MAX_ATTEMPTS} times: a turn that always times out must not run for ever.
//   - An item the gate no longer prints is forgotten. When the condition clears and comes back, it
//     is new again.
//   - The memory belongs to one confirmed schedule (`owner`, its confirmed hash). A schedule
//     created again under the same name starts empty.
//
// The attempt is written BEFORE the turn, under the per-schedule lock, like the fallback marker.

import { createHash } from "node:crypto";
import { GATE_MAX_ITEMS } from "./gate-guard";

/** Turns that may carry one item before keryx stops offering it. */
export const GATE_ITEM_MAX_ATTEMPTS = 3;

export interface GateSeen {
  /** The confirmed hash of the schedule this memory belongs to. */
  readonly owner: string;
  /** sha256 (hex) of an item → 0 when finished, otherwise the turns started for it so far. */
  readonly items: Readonly<Record<string, number>>;
}

export interface NewItems {
  /** The items to hand to this turn: at most {@link GATE_MAX_ITEMS}; the rest wait for the next run. */
  readonly items: readonly string[];
  /** Printed again although a run already finished with them, or gave up on them. */
  readonly known: number;
  /** To store before the turn. */
  readonly started: GateSeen;
  /** To store once the turn ended normally. */
  readonly finished: GateSeen;
}

const keyOf = (item: string): string => createHash("sha256").update(item).digest("hex");

export function selectNewItems(printed: readonly string[], previous: GateSeen | undefined, owner: string): NewItems {
  const before = previous?.owner === owner ? previous.items : {};
  const items: string[] = [];
  let known = 0;
  const started: Record<string, number> = {};
  const finished: Record<string, number> = {};
  for (const item of new Set(printed)) {
    const key = keyOf(item);
    const attempts = before[key];
    if (attempts === 0 || (attempts !== undefined && attempts >= GATE_ITEM_MAX_ATTEMPTS)) {
      known += 1;
      started[key] = finished[key] = attempts;
    } else if (items.length < GATE_MAX_ITEMS) {
      items.push(item);
      started[key] = (attempts ?? 0) + 1;
      finished[key] = 0;
    } else if (attempts !== undefined) {
      started[key] = finished[key] = attempts;
    }
  }
  return { items, known, started: { owner, items: started }, finished: { owner, items: finished } };
}

/** The stored shape, or `undefined` when it is malformed. */
export function parseGateSeen(value: unknown): GateSeen | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { owner, items } = value as Record<string, unknown>;
  if (typeof owner !== "string" || typeof items !== "object" || items === null || Array.isArray(items)) return undefined;
  for (const [key, attempts] of Object.entries(items)) {
    if (!/^[0-9a-f]{64}$/.test(key) || !Number.isSafeInteger(attempts) || (attempts as number) < 0) return undefined;
  }
  return { owner, items: items as Record<string, number> };
}
