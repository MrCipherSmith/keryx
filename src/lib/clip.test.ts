import { describe, expect, test } from "bun:test";
import { clip } from "./clip";

describe("clip", () => {
  test("a text within the bound is returned as it is", () => {
    expect(clip("abc", 3)).toBe("abc");
    expect(clip("", 0)).toBe("");
  });

  test("a longer text is cut to the bound", () => {
    expect(clip("abcdef", 4)).toBe("abcd");
  });

  test("a surrogate pair is never cut in half", () => {
    const pair = "\u{1F600}";
    expect(pair.length).toBe(2);
    expect(clip(`ab${pair}cd`, 3)).toBe("ab");
    expect(clip(`ab${pair}cd`, 4)).toBe(`ab${pair}`);
  });
});
