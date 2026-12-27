import { expect, test } from "bun:test";
import type { NormalizedMessage } from "../harness/provider/types";
import { HistoryReader, historySnapshot } from "./history-reader";

test("search counts millions of hits and locates the last one without retaining each hit", async () => {
  const content = "a ".repeat(2048);
  const messages: NormalizedMessage[] = Array.from({ length: 2048 }, () => ({ role: "assistant", content }));
  const signal = new AbortController().signal;
  const reader = await HistoryReader.open(historySnapshot(messages), signal);
  const cancelled = new AbortController();
  const interrupted = reader.search("a", cancelled.signal);
  setTimeout(() => cancelled.abort(), 5);
  await expect(interrupted).rejects.toThrow();

  const search = await reader.search("A", signal);
  expect(search.total).toBe(4_194_304);
  expect(await search.locate(search.total - 1, signal)).toEqual({ entry: 2047, fragment: 2047, start: 4094, end: 4095 });
  expect(await search.locate(1024, signal)).toEqual({ entry: 0, fragment: 0, start: 2048, end: 2049 });
}, 15_000);

test("uses the selected checkpoint and live tail", async () => {
  const archive: NormalizedMessage[] = [
    { role: "user", content: "Saved [literal]" },
    { role: "assistant", content: "Selected checkpoint" },
  ];
  const tail: NormalizedMessage = { role: "assistant", content: "Unflushed answer" };
  const signal = new AbortController().signal;
  const snapshot = historySnapshot(archive, [tail]);
  tail.content += " changed";
  const reader = await HistoryReader.open(snapshot, signal);
  expect((await reader.page(0, reader.length, signal)).map((row) => row.text)).toEqual([
    "Saved [literal]", "Selected checkpoint", "Unflushed answer",
  ]);
  expect((await reader.search("[literal]", signal)).total).toBe(1);
});

test("can page across a single large message and jump to a match spanning fragments", async () => {
  const content = "x".repeat(4095) + "Needle" + "🦊".repeat(3000);
  const signal = new AbortController().signal;
  const reader = await HistoryReader.open(historySnapshot([{ role: "assistant", content }]), signal);
  expect(reader.length).toBe(3);
  const page = await reader.page(0, reader.length, signal);
  expect(page.map((row) => row.text).join("")).toBe(content);
  expect(page.every((row) => row.text.length <= 4096)).toBe(true);
  const search = await reader.search("needle", signal);
  expect(await search.locate(0, signal)).toEqual({ entry: 0, fragment: 0, start: 4095, end: 4101 });
});

test("finds the final fragment of a multi-megabyte line without requiring a newline", async () => {
  const prefix = "x".repeat(8 * 1024 * 1024);
  const signal = new AbortController().signal;
  const reader = await HistoryReader.open(historySnapshot([{ role: "assistant", content: prefix + "Last hit" }]), signal);
  const last = reader.length - 1;
  const page = await reader.page(last - 1, reader.length, signal);
  expect(page.map(({ start, text }) => [start, text.length])).toEqual([
    [prefix.length - 4096, 4096], [prefix.length, "Last hit".length],
  ]);
  const search = await reader.search("Last hit", signal);
  expect(await search.locate(0, signal)).toEqual({
    entry: 0, fragment: last, start: prefix.length, end: prefix.length + "Last hit".length,
  });
});
