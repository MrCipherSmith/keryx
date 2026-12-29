import { describe, expect, test } from "bun:test";
import { applyChanges, checkDraft, newDraft, parseDraft, renderDraft, type DraftChange, type FlowDraft } from "./model";

const AT = "2026-12-29T10:00:00.000Z";
const LATER = "2026-12-29T10:05:00.000Z";

const READY: DraftChange[] = [
  { op: "request", text: "Run it every 10 minutes,\n\n> only at work", source: "Desktop chat, 2026-12-29" },
  { op: "text", section: "problem", text: "A window is only possible with `cron`.\n\n- weekdays fail on macOS" },
  { op: "text", section: "outcome", text: "The form takes a window." },
  { op: "text", section: "observe", text: "The check runs 9 to 21." },
  { op: "decide", text: "The form takes a window", why: "cron is hard to read", rejected: ["cron only: hard", "nothing: fails today"], by: "user" },
  { op: "fact", text: "Schedules live in the trigger store" },
  { op: "criterion", text: "A window is saved", verify: "exec `bun test src/scheduler` · sensitive: revert" },
];

const draftWith = (...changes: DraftChange[]): FlowDraft => applyChanges(newDraft("Scheduled runs", AT), changes, LATER).draft;

describe("changes", () => {
  test("a decision settles the question it names", () => {
    const { draft, changed } = applyChanges(draftWith({ op: "ask", text: "Skip or queue?", recommend: "skip" }), [
      { op: "decide", text: "Skip the next run", why: "it is only a check", by: "user", question: "q1" },
    ], LATER);
    expect(changed).toEqual(["D1", "Q1"]);
    expect(draft.questions).toEqual([{ id: "Q1", text: "Skip or queue?", recommend: "skip", answer: "D1: Skip the next run" }]);
  });

  test("one refused change leaves the draft as it was and names its place", () => {
    const before = draftWith({ op: "risk", text: "slow" });
    const copy = structuredClone(before);
    expect(() => applyChanges(before, [{ op: "risk", text: "new" }, { op: "remove", id: "R9" }], LATER)).toThrow("change 2: there is no R9");
    expect(before).toEqual(copy);
  });

  test("an id changes one item and keeps what the change does not mention", () => {
    const draft = draftWith(...READY, { op: "decide", id: "D1", text: "The form takes a window and a step" });
    expect(draft.decisions).toEqual([{
      id: "D1", text: "The form takes a window and a step", why: "cron is hard to read",
      rejected: ["cron only: hard", "nothing: fails today"], by: "user",
    }]);
  });

  test("values that would break the document are refused or put on one line", () => {
    const refused: [DraftChange, string][] = [
      [{ op: "text", section: "problem", text: "a\n## Decisions\n- D1: x" }, "level 1 or 2 heading"],
      [{ op: "text", section: "title", text: "a" }, "section must be one of"],
      [{ op: "decide", text: "x", by: "agent" }, "by must be one of"],
      [{ op: "criterion", text: "x", verify: "run the tests" }, "unknown verification kind"],
      [{ op: "criterion", text: "x [verify: judged]" }, "give the check in `verify`"],
      [{ op: "task", text: "x", kind: "deploy" }, "kind must be one of"],
      [{ op: "fact", text: "  " }, "text is empty"],
      [{ op: "merge" }, "op must be one of"],
    ];
    for (const [change, why] of refused) expect(() => draftWith(change)).toThrow(why);
    expect(draftWith({ op: "exclude", text: "a\n- N2: b" }).excluded).toEqual([{ id: "N1", text: "a - N2: b" }]);
  });

  test("a draft that became a flow takes no more changes", () => {
    expect(() => applyChanges({ ...draftWith(), flow: "001-x" }, [{ op: "risk", text: "x" }], LATER)).toThrow("became flow 001-x");
  });
});

describe("the Markdown file", () => {
  test("holds everything the draft holds", () => {
    const draft = draftWith(
      ...READY,
      { op: "text", section: "approach", text: "Translate to cron.\n\n### Detail\n\n1. parse" },
      { op: "decide", text: "Keep reports", why: "as now", by: "assumption" },
      { op: "ask", text: "And missed runs?", recommend: "one run after wake-up" },
      { op: "ask", text: "Who?" },
      { op: "answer", id: "Q2", text: "Everyone" },
      { op: "exclude", text: "Tasks that change code" },
      { op: "fact", text: "The limit is 256", ref: "src/a.ts:12" },
      { op: "task", text: "Form", kind: "implement" },
      { op: "task", text: "Translate", after: ["t1"] },
      { op: "risk", text: "launchd limits" },
    );
    expect(parseDraft(renderDraft(draft))).toEqual(draft);
    const flow = { ...draft, flow: "012-2026-12-29-scheduled-runs" };
    expect(parseDraft(renderDraft(flow))).toEqual(flow);
    expect(parseDraft(renderDraft(newDraft("Empty", AT)))).toEqual(newDraft("Empty", AT));
  });

  test("a line it cannot place is an error with its number, not lost text", () => {
    const text = renderDraft(draftWith(...READY));
    const at = text.split("\n").findIndex((row) => row.startsWith("  - Why")) + 1;
    expect(() => parseDraft(text.replace("  - Why:", "  because"))).toThrow(`line ${at}: expected`);
    expect(() => parseDraft(text.replace("## Decisions", "## Choices"))).toThrow('unknown section "Choices"');
    expect(() => parseDraft(text.replace("- AC1:", "- D7:"))).toThrow("start with AC");
    expect(() => parseDraft("hello")).toThrow("line 1: expected `# <title>`");
  });
});

describe("readiness", () => {
  test("a complete draft is ready", () => {
    const readiness = checkDraft(draftWith(...READY));
    expect(readiness.problems).toEqual([]);
    expect(readiness.ready).toBe(true);
  });

  test("an empty draft names every required part", () => {
    expect(checkDraft(newDraft("x", AT)).problems).toEqual([
      "the person's request is not recorded word for word",
      "Problem is empty",
      "Expected result is empty",
      "How we will see it is empty: what to look at afterwards to know this helped",
      "no fact about the project is recorded: what its wiki, code graph, memory or past flows say about this, or that they say nothing",
      "no decision is recorded",
      "there is no acceptance criterion",
    ]);
  });

  test("each gap in a filled draft stops it", () => {
    const gaps: [DraftChange[], string][] = [
      [[{ op: "ask", text: "Skip or queue?" }], "Q1 is open: Skip or queue?"],
      [[{ op: "decide", text: "x", by: "user" }], "D2 has no reason"],
      [[{ op: "decide", text: "x", why: "y" }], "D2 does not say who decided: user or assumption"],
      [[{ op: "criterion", text: "x" }], "AC2 does not say how it is checked"],
      [[{ op: "task", text: "x", after: ["T9"] }], "T1 waits for T9, which is not in the draft"],
      [[{ op: "task", text: "a", after: ["T2"] }, { op: "task", text: "b", after: ["T1"] }], "tasks wait for each other in a circle: T1, T2"],
      [[{ op: "request", text: "x" }], "the request has no source (the chat and date it came from)"],
    ];
    for (const [changes, problem] of gaps) expect(checkDraft(draftWith(...READY, ...changes)).problems).toEqual([problem]);
  });
});
