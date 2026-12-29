import { describe, expect, test } from "bun:test";
import { GATE_MAX_ITEMS } from "./gate-guard";
import { GATE_ITEM_MAX_ATTEMPTS, parseGateSeen, selectNewItems } from "./gate-seen";

describe("selectNewItems", () => {
  test("a finished item is left out while it is printed, and is new again after it was gone", () => {
    const first = selectNewItems(["a", "b", "a"], undefined, "h");
    expect(first.items).toEqual(["a", "b"]);
    const second = selectNewItems(["a", "c"], first.finished, "h");
    expect(second).toMatchObject({ items: ["c"], known: 1 });
    // "b" was not printed the second time, so it is forgotten.
    expect(selectNewItems(["b"], second.finished, "h").items).toEqual(["b"]);
  });

  test("an item whose turns never finish is offered a bounded number of times", () => {
    let seen = undefined as Parameters<typeof selectNewItems>[1];
    const offered: number[] = [];
    for (let i = 0; i < GATE_ITEM_MAX_ATTEMPTS + 2; i += 1) {
      const next = selectNewItems(["a"], seen, "h");
      offered.push(next.items.length);
      seen = next.started;
    }
    expect(offered).toEqual([1, 1, 1, 0, 0]);
  });

  test("items past the prompt's cap wait for the next run instead of being marked", () => {
    const all = Array.from({ length: GATE_MAX_ITEMS + 5 }, (_, i) => `item ${i}`);
    const first = selectNewItems(all, undefined, "h");
    expect(first.items.length).toBe(GATE_MAX_ITEMS);
    expect(selectNewItems(all, first.finished, "h").items).toEqual(all.slice(GATE_MAX_ITEMS));
  });

  test("the memory of another confirmed schedule is ignored", () => {
    const seen = selectNewItems(["a"], undefined, "old").finished;
    expect(selectNewItems(["a"], seen, "new").items).toEqual(["a"]);
  });

  test("a malformed memory does not parse", () => {
    expect(parseGateSeen({ owner: "h", items: { nothex: 0 } })).toBeUndefined();
    expect(parseGateSeen({ owner: "h", items: { ["a".repeat(64)]: -1 } })).toBeUndefined();
    expect(parseGateSeen({ owner: "h", items: { ["a".repeat(64)]: 2 } })).toBeDefined();
  });
});
