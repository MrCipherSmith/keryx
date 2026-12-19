import { expect, test } from "bun:test";
import { estimateRequestTokens } from "../harness/provider/context-guard";
import type { NormalizedMessage } from "../harness/provider/types";
import { projectPlanNotes, recordPlanNote, withPlanNotes, type PendingPlanNote } from "./plan-notes";

const note = (snapshot: string): PendingPlanNote => ({ snapshot, text: `[note] ${snapshot}` });

const toolTurn = (): NormalizedMessage[] => [
  { role: "user", content: "go", ts: "t1" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "file text", toolCallId: "c1", ts: "t2" },
];

test("without a plan the request is the history array itself", () => {
  const history = toolTurn();
  recordPlanNote(history, undefined);
  expect(withPlanNotes(history)).toBe(history);
  expect(projectPlanNotes(history)).toBe(history);
});

test("a new revision is appended at the tail and the earlier notes stay where they were sent", () => {
  const history = toolTurn();
  recordPlanNote(history, note("rev1"));
  const first = withPlanNotes(history);
  expect(first.slice(0, 3)).toEqual(history);
  expect(first[3]).toEqual({ role: "user", content: "[note] rev1", provenance: "harness", requestNote: true, ts: "t2" });

  history.push({ role: "assistant", content: "next" });
  recordPlanNote(history, note("rev2"));
  const second = withPlanNotes(history);
  expect(second.map((m) => m.content)).toEqual(["go", "", "file text", "[note] rev1", "next", "[note] rev2"]);
  first.forEach((message, i) => expect(second[i]).toBe(message));
});

test("an unchanged plan is not noted again, and an undefined one keeps the notes sent", () => {
  const history = toolTurn();
  recordPlanNote(history, note("rev1"));
  const first = withPlanNotes(history);
  history.push({ role: "assistant", content: "next" });
  recordPlanNote(history, note("rev1"));
  recordPlanNote(history, undefined);
  const second = withPlanNotes(history);
  expect(second).toHaveLength(first.length + 1);
  first.forEach((message, i) => expect(second[i]).toBe(message));
});

test("a user anchor carries the note itself and history is not changed", () => {
  const history: NormalizedMessage[] = [{ role: "user", content: "hello", provenance: "project" }];
  const anchor = history[0]!;
  recordPlanNote(history, note("rev1"));
  const sent = withPlanNotes(history);
  expect(sent).toEqual([{ role: "user", content: "hello\n\n[note] rev1", provenance: "project" }]);
  expect(withPlanNotes(history)[0]).toBe(sent[0]!);
  expect(history).toEqual([anchor]);
  expect(anchor.content).toBe("hello");
});

test("when the anchor leaves the history, the plan is noted again at the tail", () => {
  const history = toolTurn();
  recordPlanNote(history, note("rev1"));
  // A prune replaces the entry; a compaction removes it.
  history[2] = { ...history[2]!, content: "(cleared)" };
  expect(withPlanNotes(history)).toBe(history);
  recordPlanNote(history, note("rev1"));
  expect(withPlanNotes(history).at(-1)?.content).toBe("[note] rev1");

  history.splice(0, history.length, { role: "user", content: "summary" });
  expect(withPlanNotes(history)).toBe(history);
  recordPlanNote(history, note("rev1"));
  expect(withPlanNotes(history).map((m) => m.content)).toEqual(["summary\n\n[note] rev1"]);
});

test("a pending note is counted by the estimate, on a candidate cut too, without being recorded", () => {
  const history = toolTurn();
  const pending = note("x".repeat(400));
  const bare = estimateRequestTokens(history, "", []);
  expect(estimateRequestTokens(projectPlanNotes(history, history, pending), "", [])).toBeGreaterThanOrEqual(bare + 100);
  expect(projectPlanNotes(history, history.slice(0, 1), pending)[0]?.content).toContain(pending.text);
  expect(withPlanNotes(history)).toBe(history);

  // A candidate cut that lost the anchor of a recorded note counts it at its tail.
  recordPlanNote(history, pending);
  expect(projectPlanNotes(history, history.slice(0, 2), pending).at(-1)?.content).toBe(pending.text);
});

test("two histories do not share notes", () => {
  const first = toolTurn();
  const second = [...first];
  recordPlanNote(first, note("rev1"));
  expect(withPlanNotes(second)).toBe(second);
});
