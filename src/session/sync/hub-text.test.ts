import { expect, test } from "bun:test";
import { oneLineText, printableLine, printableTitleLine } from "./hub-text";

test("control and format characters and line separators are taken out, and white space runs become one space", () => {
  const value = `  first\u001b[2J\u0007 second\r\n\tthird\u2028fourth\u202efifth\u200b  `;
  const text = oneLineText(value, 200);
  expect(text).toBe("first [2J second third fourth fifth");
  expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
});

test("a Hub value keeps no joiner, wherever it stands: only a title a person's own line names keeps one", () => {
  expect(oneLineText("a‍b \u{1f468}‍\u{1f469} c‌d", 200)).toBe("a b \u{1f468} \u{1f469} c d");
  expect(printableLine("a‍b")).toBe("a b");
});

test("a title line keeps a joiner between two visible characters and nothing else the plain cleaning takes out", () => {
  expect(printableTitleLine("  a‍b \u{1f468}‍\u{1f469}\n c‌d  ")).toBe("a‍b \u{1f468}‍\u{1f469} c‌d");
  expect(printableTitleLine("‍a‍‍b‌ ‍")).toBe("a b");
  expect(printableTitleLine("a\u001b‍b‮‌c﻿ d")).toBe("a b c d");
  // Without a joiner in it, a line is cleaned as any other value is.
  const dirty = "  first\u001b[2J\u0007 second\r\n\tthird fourth‮fifth​  ";
  expect(printableTitleLine(dirty)).toBe(printableLine(dirty));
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
