import { describe, expect, test } from "bun:test";
import { appendDictation, speakableChunks, speakableLines, wantsRecap } from "./speech";

describe("speakableLines", () => {
  test("drops code blocks, tables and rules", () => {
    const md = ["Here is the fix:", "```ts", "const a = 1;", "```", "| a | b |", "|---|---|", "---", "Done."].join("\n");
    expect(speakableLines(md)).toEqual(["Here is the fix:", "Done."]);
  });

  test("an unterminated code block is dropped to the end", () => {
    expect(speakableLines("Before.\n```\nhalf a block")).toEqual(["Before."]);
  });

  test("keeps the words of markup and drops the markup", () => {
    expect(speakableLines("## Result")).toEqual(["Result"]);
    expect(speakableLines("- **Bold** and *soft* and `code`")).toEqual(["Bold and soft and code"]);
    expect(speakableLines("1. [x] See [the docs](https://example.test/a) now")).toEqual(["See the docs now"]);
    expect(speakableLines("> quoted ~~old~~ text")).toEqual(["quoted old text"]);
    expect(speakableLines("Open https://example.test/x?y=1 please")).toEqual(["Open please"]);
    expect(speakableLines("![diagram](a.png)")).toEqual([]);
  });

  test("leaves identifiers with underscores alone", () => {
    expect(speakableLines("Rename snake_case_name and a * b")).toEqual(["Rename snake_case_name and a * b"]);
  });
});

describe("speakableChunks", () => {
  test("the first chunk is the first sentence, the rest are packed", () => {
    expect(speakableChunks("One. Two! Three? Four.")).toEqual(["One.", "Two! Three? Four."]);
  });

  test("a line without closing punctuation still ends a sentence", () => {
    expect(speakableChunks("# Summary\nIt works")).toEqual(["Summary.", "It works."]);
  });

  test("packs up to the limit and never exceeds it", () => {
    const md = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const chunks = speakableChunks(md, 60);
    expect(chunks[0]).toBe("Sentence number 0 is here.");
    expect(chunks.every((c) => c.length <= 60)).toBe(true);
    expect(chunks.join(" ")).toBe(md);
  });

  test("a sentence longer than the limit is cut at spaces", () => {
    const long = Array.from({ length: 40 }, () => "word").join(" ");
    const chunks = speakableChunks(long, 50);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 50)).toBe(true);
  });

  test("Russian prose is split the same way", () => {
    expect(speakableChunks("Готово. Тесты проходят… Что дальше?")).toEqual(["Готово.", "Тесты проходят… Что дальше?"]);
  });

  test("nothing speakable gives no chunks", () => {
    expect(speakableChunks("```\ncode only\n```")).toEqual([]);
    expect(speakableChunks("")).toEqual([]);
  });
});

describe("wantsRecap", () => {
  test("counts prose only: a long diff with one sentence is read as it is", () => {
    const code = ["```ts", ...Array.from({ length: 40 }, (_, i) => `const value${i} = compute(${i});`), "```"].join("\n");
    expect(wantsRecap(`Fixed it.\n${code}`)).toBe(false);
    expect(wantsRecap("Short answer.")).toBe(false);
    expect(wantsRecap(Array.from({ length: 12 }, () => "This sentence explains one more thing.").join(" "))).toBe(true);
  });
});

describe("appendDictation", () => {
  test("joins with one space, and only when one is needed", () => {
    expect(appendDictation("", " open the settings ")).toBe("open the settings");
    expect(appendDictation("Please", "open it")).toBe("Please open it");
    expect(appendDictation("Please ", "open it")).toBe("Please open it");
    expect(appendDictation("First line\n", "second")).toBe("First line\nsecond");
    expect(appendDictation("kept", "   ")).toBe("kept");
  });
});
