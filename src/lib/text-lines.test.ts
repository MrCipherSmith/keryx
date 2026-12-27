// Flow 313 (W4) review R2-F5 / R3-F7 / R3-F8, choke point d.
import { describe, expect, test } from "bun:test";
import { splitLogicalLines, withPlainLineEndingBytes, withPlainLineEndings } from "./text-lines";

describe("splitLogicalLines", () => {
  test.each([
    ["LF", "\n"],
    ["CRLF without leaving a trailing CR on the line", "\r\n"],
    ["a lone CR", "\r"],
    ["U+2028 LINE SEPARATOR", "\u2028"],
    ["U+2029 PARAGRAPH SEPARATOR", "\u2029"],
    ["U+0085 NEXT LINE (R3-F7/R3-F8: missing from the pre-fix lists)", "\u0085"],
  ])("splits on %s", (_name, separator) => {
    expect(splitLogicalLines(["a", "b", "c"].join(separator))).toEqual(["a", "b", "c"]);
  });

  test("a mixed document splits consistently", () => {
    const doc =
      "one\r\ntwo\nthree\rfour" + " " + "five" + " " + "six" + "\u0085" + "seven";
    expect(splitLogicalLines(doc)).toEqual([
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
    ]);
  });

  test("does not split on vertical tab or form feed (intra-line whitespace, not a line break)", () => {
    const line = "a" + "\u000b" + "b" + "\u000c" + "c";
    expect(splitLogicalLines(line)).toEqual([line]);
  });

  test("does not split on Unicode space separators", () => {
    const line = "a" + " " + "b" + "　" + "c";
    expect(splitLogicalLines(line)).toEqual([line]);
  });

  test("empty input yields a single empty line", () => {
    expect(splitLogicalLines("")).toEqual([""]);
  });
});

describe("plain line endings", () => {
  test.each([
    ["a\nb\n", "a\nb\n"],
    ["a\r\nb\r\n", "a\nb\n"],
    ["\ufeffa\r\n", "a\n"],
    ["a\ufeff\rb\n", "a\ufeff\rb\n"],
    ["ключ 😀\r\n", "ключ 😀\n"],
    ["", ""],
  ])("%j is %j, as text and as bytes", (given, plain) => {
    expect(withPlainLineEndings(given)).toBe(plain);
    expect(withPlainLineEndingBytes(Buffer.from(given)).toString("utf8")).toBe(plain);
  });

  test("bytes that are not UTF-8 stay as they are", () => {
    expect([...withPlainLineEndingBytes(new Uint8Array([0xff, 0x0d, 0x0a, 0x81]))]).toEqual([0xff, 0x0a, 0x81]);
  });
});
