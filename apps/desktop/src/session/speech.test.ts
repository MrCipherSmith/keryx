import { describe, expect, test } from "bun:test";
import type { Item } from "./reducer";
import { appendDictation, lastReply, speakableChunks, speakableLines, wantsRecap } from "./speech";

const agent = (id: number, text: string): Item => ({ kind: "agent", id, text });
const user = (id: number, text: string): Item => ({ kind: "user", id, text });
const thought = (id: number, text: string): Item => ({ kind: "thought", id, text });
const tool = (id: number): Item => ({
  kind: "tool", id, toolCallId: `t${id}`, title: "Read", toolKind: "read", status: "completed", content: [], autoApproved: true, startedAt: 0, endedAt: 1,
});

describe("lastReply", () => {
  test("is the agent text after the turn's last tool call", () => {
    const items = [user(1, "fix it"), agent(2, "Looking."), tool(3), agent(4, "Fixed the bug."), agent(5, "Tests pass.")];
    expect(lastReply(items)).toBe("Fixed the bug.\n\nTests pass.");
  });

  test("skips a trailing thought or note, but not one between two messages", () => {
    expect(lastReply([user(1, "hi"), agent(2, "Hello."), thought(3, "done")])).toBe("Hello.");
    expect(lastReply([agent(1, "Earlier."), thought(2, "hmm"), agent(3, "Final.")])).toBe("Final.");
  });

  test("skips a Run card that trails the message", () => {
    const run = { kind: "terminalRun", id: 9 } as unknown as Item;
    expect(lastReply([user(1, "hi"), agent(2, "Run this."), run])).toBe("Run this.");
  });

  test("is nothing when the turn ended on a tool call or said nothing", () => {
    expect(lastReply([user(1, "run"), agent(2, "Running."), tool(3)])).toBeNull();
    expect(lastReply([user(1, "hi")])).toBeNull();
    expect(lastReply([user(1, "hi"), agent(2, "  ")])).toBeNull();
    expect(lastReply([])).toBeNull();
  });
});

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
