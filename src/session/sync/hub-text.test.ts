import { expect, test } from "bun:test";
import { oneLineText } from "./hub-text";

test("control and format characters and line separators are taken out, and white space runs become one space", () => {
  const value = `  first\u001b[2J\u0007 second\r\n\tthird\u2028fourth\u202efifth\u200b  `;
  const text = oneLineText(value, 200);
  expect(text).toBe("first [2J second third fourth fifth");
  expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
});

test("a longer value is cut to the bound, counted in characters, and ends in an ellipsis", () => {
  const text = oneLineText("😀".repeat(50), 10);
  expect(Array.from(text)).toHaveLength(10);
  expect(text.endsWith("…")).toBe(true);
  expect(text.startsWith("😀".repeat(9))).toBe(true);
});

test("ordinary text within the bound is unchanged, and a value of nothing printable is empty", () => {
  expect(oneLineText("Deploy log review — día 2 🚀", 200)).toBe("Deploy log review — día 2 🚀");
  expect(oneLineText("\u001b\u200b\n", 200)).toBe("");
});
