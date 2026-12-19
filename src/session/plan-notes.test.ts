import { expect, test } from "bun:test";
import { estimateRequestTokens } from "../harness/provider/context-guard";
import type { NormalizedMessage } from "../harness/provider/types";
import { duePlanNotes, hasPlanNote, withPlanNotes } from "./plan-notes";

const wrap = (body: string): string => `[note] ${body}`;

const toolTurn = (): NormalizedMessage[] => [
  { role: "user", content: "go", ts: "t1" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "file text", toolCallId: "c1", ts: "t2" },
];

const append = (history: NormalizedMessage[], snapshot: string | undefined, reminder?: string): void => {
  history.push(...duePlanNotes(history, snapshot, reminder, "t9"));
};

const contents = (messages: readonly NormalizedMessage[]): string[] => messages.map((m) => m.content);

test("without a plan nothing is appended and the request is the history array itself", () => {
  const history = toolTurn();
  append(history, undefined);
  expect(history).toEqual(toolTurn());
  expect(hasPlanNote(history)).toBe(false);
  expect(withPlanNotes(history, wrap)).toBe(history);
});

test("a note is a hidden harness message, stored without the marker and sent with it", () => {
  const history = toolTurn();
  append(history, "rev1");
  expect(history[3]).toEqual({ role: "user", content: "rev1", provenance: "harness", injected: true, planNote: "plan", ts: "t9" });
  expect(withPlanNotes(history, wrap)[3]).toEqual({
    role: "user",
    content: "[note] rev1",
    provenance: "harness",
    requestNote: true,
    ts: "t9",
  });
});

test("a new revision is appended at the tail and every message sent before stays as it was", () => {
  const history = toolTurn();
  append(history, "rev1");
  const first = withPlanNotes(history, wrap);
  history.push({ role: "assistant", content: "next" });
  append(history, "rev2");
  const second = withPlanNotes(history, wrap);
  expect(contents(second)).toEqual(["go", "", "file text", "[note] rev1", "next", "[note] rev2"]);
  // The same objects, so a usage anchor recorded on the first request still matches.
  first.forEach((message, i) => expect(second[i]).toBe(message));
});

test("an unchanged plan is not appended again, and an undefined one keeps the notes sent", () => {
  const history = toolTurn();
  append(history, "rev1");
  append(history, "rev1");
  append(history, undefined);
  expect(history).toHaveLength(4);
});

test("the reminder is appended when the caller says it is due, with the plan or alone", () => {
  const history = toolTurn();
  append(history, "rev1", "catch up");
  expect(history.slice(3).map((m) => [m.planNote, m.content])).toEqual([
    ["plan", "rev1"],
    ["reminder", "catch up"],
  ]);
  append(history, "rev1", "catch up");
  expect(history.slice(5).map((m) => m.planNote)).toEqual(["reminder"]);
  // A reminder does not stand for the plan.
  history.splice(3, 1);
  append(history, "rev1");
  expect(history.at(-1)?.planNote).toBe("plan");
});

test("a note after a user message is merged into it, and history is not changed", () => {
  const history: NormalizedMessage[] = [{ role: "user", content: "hello", provenance: "project" }];
  append(history, "rev1", "catch up");
  const before = structuredClone(history);
  const sent = withPlanNotes(history, wrap);
  expect(sent).toEqual([{ role: "user", content: "hello\n\n[note] rev1\n\n[note] catch up", provenance: "project" }]);
  expect(withPlanNotes(history, wrap)[0]).toBe(sent[0]!);
  expect(history).toEqual(before);
});

test("a copied, saved and reloaded history sends the same request", () => {
  const history = toolTurn();
  append(history, "rev1");
  const sent = withPlanNotes(history, wrap);
  // A /compact with nothing to compact hands back a copy of the array.
  expect(withPlanNotes([...history], wrap)).toEqual(sent);
  // /resume and a restart read the session from disk: new objects, same saved fields.
  const reloaded = JSON.parse(JSON.stringify(history)) as NormalizedMessage[];
  expect(withPlanNotes(reloaded, wrap)).toEqual(sent);
  append(reloaded, "rev1");
  expect(reloaded).toHaveLength(history.length);
});

test("once the note is cut from the history, the plan is appended again", () => {
  const history = toolTurn();
  append(history, "rev1");
  history.splice(0, history.length, { role: "user", content: "summary" });
  append(history, "rev1");
  expect(contents(withPlanNotes(history, wrap))).toEqual(["summary\n\n[note] rev1"]);
});

test("a note still to be appended is counted by the estimate", () => {
  const history = toolTurn();
  const due = duePlanNotes(history, "x".repeat(400), undefined, "t9");
  const bare = estimateRequestTokens(history, "", []);
  expect(estimateRequestTokens(withPlanNotes([...history, ...due], wrap), "", [])).toBeGreaterThanOrEqual(bare + 100);
});
