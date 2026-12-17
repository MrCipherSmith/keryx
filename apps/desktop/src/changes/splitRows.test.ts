import { describe, expect, test } from "bun:test";
import { numberedDiffLines } from "../components/unifiedDiff";
import { DEFAULT_CHANGES_REVIEW, effectiveLayout, saveChangesReview } from "./layout";
import { splitRows } from "./splitRows";

const PATCH = ["@@ -8,3 +11,3 @@", " keep", "-old nine", "+new twelve", " tail"].join("\n");

describe("splitRows", () => {
  const rows = splitRows(numberedDiffLines(PATCH));

  test("a hunk header spans both columns", () => {
    expect(rows[0]?.type).toBe("span");
  });

  test("an added line 12 and a deleted line 9 sit in one row pair", () => {
    expect(rows[2]).toMatchObject({ type: "pair", left: { side: "old", kind: "del", no: 9 }, right: { side: "new", kind: "add", no: 12 } });
  });

  test("context lines appear on both sides with their own numbers", () => {
    expect(rows[1]).toMatchObject({ type: "pair", left: { side: "old", no: 8 }, right: { side: "new", no: 11 } });
    expect(rows).toHaveLength(4);
  });

  test("a comment picked on the deleted line carries side old and startLine 9", () => {
    const pair = rows[2];
    if (pair?.type !== "pair" || !pair.left) throw new Error("expected a pair with a left cell");
    expect({ side: pair.left.side, startLine: pair.left.no }).toEqual({ side: "old", startLine: 9 });
  });

  test("surplus deletions and additions face an empty cell", () => {
    const r = splitRows(numberedDiffLines(["@@ -1,3 +1,1 @@", "-a", "-b", "-c", "+x"].join("\n")));
    expect(r).toHaveLength(4);
    expect(r[1]).toMatchObject({ left: { no: 1 }, right: { no: 1 } });
    expect(r[3]).toMatchObject({ left: { no: 3 }, right: null });
    const r2 = splitRows(numberedDiffLines(["@@ -1,1 +1,2 @@", "-a", "+x", "+y"].join("\n")));
    expect(r2[2]).toMatchObject({ left: null, right: { no: 2 } });
  });
});

describe("effectiveLayout", () => {
  test("split shows as split from 960 px", () => {
    expect(effectiveLayout("split", 960)).toEqual({ layout: "split", temporarilyUnified: false });
  });

  test("below 960 px the split layout shows as unified and says so", () => {
    expect(effectiveLayout("split", 959)).toEqual({ layout: "unified", temporarilyUnified: true });
  });

  test("unified is never flagged", () => {
    expect(effectiveLayout("unified", 400)).toEqual({ layout: "unified", temporarilyUnified: false });
  });
});

describe("saveChangesReview", () => {
  test("layout and wrap persist in changesReview settings through the injected setter", async () => {
    const saved: unknown[] = [];
    const stored = await saveChangesReview(DEFAULT_CHANGES_REVIEW, { layout: "split", wrap: true }, async (next) => {
      saved.push(next);
      return { changesReview: next };
    });
    expect(saved).toEqual([{ layout: "split", wrap: true, blame: false }]);
    expect(stored).toEqual({ layout: "split", wrap: true, blame: false });
  });

  test("a field another window changed since the copy was read is kept", async () => {
    const hostValue = { layout: "split" as const, wrap: false, blame: false };
    const saved: unknown[] = [];
    // This window still holds layout=unified; another window has saved split meanwhile.
    const stored = await saveChangesReview(
      DEFAULT_CHANGES_REVIEW,
      { wrap: true },
      async (next) => {
        saved.push(next);
        return { changesReview: next };
      },
      async () => ({ changesReview: hostValue }),
    );
    expect(saved).toEqual([{ layout: "split", wrap: true, blame: false }]);
    expect(stored).toEqual({ layout: "split", wrap: true, blame: false });
  });

  test("a failed re-read falls back to the local copy", async () => {
    const stored = await saveChangesReview(
      DEFAULT_CHANGES_REVIEW,
      { wrap: true },
      async (next) => ({ changesReview: next }),
      async () => {
        throw new Error("offline");
      },
    );
    expect(stored).toEqual({ layout: "unified", wrap: true, blame: false });
  });
});
