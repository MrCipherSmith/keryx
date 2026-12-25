import { describe, expect, test } from "bun:test";
import { parseReviewResult } from "./ledger";
import { describeUnusableResult, lenientReviewResult, mergeResults } from "./result-parse";

// Flow 458 AC12: the tolerant reader behind parseReviewResult. The strict rules (labels, markers, ambiguity) stay in ledger.test.ts.

const one = (extra: Record<string, unknown> = {}) => ({ status: "DONE", reviewer: "review-logic", slices: ["s1"], findings: [], ...extra });

describe("a status on the STATUS: line instead of in the object", () => {
  const bare = { reviewer: "review-logic", findings: [{ id: "F-1", severity: "minor" }] };

  test("a ```REVIEW_RESULT block without status takes the reply's STATUS: line", () => {
    const result = parseReviewResult(`STATUS: DONE_WITH_CONCERNS\n\n\`\`\`REVIEW_RESULT\n${JSON.stringify(bare)}\n\`\`\`\nSummary.`);
    expect(result?.status).toBe("DONE_WITH_CONCERNS");
    expect(result?.findings?.map((f) => f.id)).toEqual(["F-1"]);
  });

  test("so does a ```json block, a bare marker, and a bold **STATUS:** line", () => {
    expect(parseReviewResult(`STATUS: DONE\n\`\`\`json\n${JSON.stringify(bare)}\n\`\`\``)?.status).toBe("DONE");
    expect(parseReviewResult(`STATUS: BLOCKED\nREVIEW_RESULT ${JSON.stringify(bare)}`)?.status).toBe("BLOCKED");
    expect(parseReviewResult(`**STATUS:** DONE\n\`\`\`json\n${JSON.stringify(bare)}\n\`\`\``)?.status).toBe("DONE");
  });

  test("the object's own status wins over the line", () => {
    expect(parseReviewResult(`STATUS: DONE_WITH_CONCERNS\n\`\`\`REVIEW_RESULT\n${JSON.stringify({ ...bare, status: "DONE" })}\n\`\`\``)?.status).toBe("DONE");
  });

  test("no result for an unknown status, two different STATUS: lines, or an object that is not reviewer-shaped", () => {
    expect(parseReviewResult(`STATUS: FINE\n\`\`\`REVIEW_RESULT\n${JSON.stringify(bare)}\n\`\`\``)).toBeUndefined();
    expect(parseReviewResult(`STATUS: DONE\nSTATUS: BLOCKED\n\`\`\`REVIEW_RESULT\n${JSON.stringify(bare)}\n\`\`\``)).toBeUndefined();
    expect(parseReviewResult(`STATUS: DONE\n\`\`\`REVIEW_RESULT\n${JSON.stringify({ summary: "x" })}\n\`\`\``)).toBeUndefined();
  });
});

describe("lenient reviewer results", () => {
  test("a fenced ```json block holding a wrapped result is read", () => {
    const reply = `Here is my review.\n\`\`\`json\n${JSON.stringify({ result: one() })}\n\`\`\`\nDone.`;
    expect(parseReviewResult(reply)?.reviewer).toBe("review-logic");
  });

  test("a bare object with leading and trailing prose is read", () => {
    expect(parseReviewResult(`I reviewed it.\n${JSON.stringify(one())}\nThanks!`)?.status).toBe("DONE");
  });

  test("common wrapper keys are unwrapped", () => {
    for (const key of ["result", "review_result", "reviewResult", "REVIEW_RESULT", "output", "response", "data"]) {
      expect(parseReviewResult(JSON.stringify({ [key]: one() }))?.reviewer).toBe("review-logic");
    }
  });

  test("a labelled fence holding a wrapper is unwrapped too", () => {
    expect(parseReviewResult(`\`\`\`REVIEW_RESULT\n${JSON.stringify({ review_result: one() })}\n\`\`\``)?.reviewer).toBe("review-logic");
  });

  test("a JSON array of one reviewer's results (one per wave) is merged: slices and findings are the union, the status the least finished", () => {
    const finding = (id: string) => ({ id, severity: "minor" });
    const waves = [
      one({ slices: ["s1", "s2"], findings: [finding("F-1")], model: "sonnet" }),
      one({ status: "INCOMPLETE", slices: ["s2", "s3"], findings: [finding("F-2")], needs_context: ["which branch?"] }),
    ];
    const merged = parseReviewResult(JSON.stringify(waves));
    expect(merged?.status).toBe("INCOMPLETE");
    expect(merged?.slices).toEqual(["s1", "s2", "s3"]);
    expect(merged?.findings?.map((f) => f.id)).toEqual(["F-1", "F-2"]);
    expect(merged?.needs_context).toEqual(["which branch?"]);
    expect(merged?.model).toBe("sonnet");
  });

  test("waves with the same status are merged too: the strict reader would keep only the last object", () => {
    const merged = parseReviewResult(JSON.stringify([one({ slices: ["s1"] }), one({ slices: ["s2"] })]));
    expect(merged?.slices).toEqual(["s1", "s2"]);
  });

  test("a results list under a wrapper key is the same as an array", () => {
    const merged = parseReviewResult(JSON.stringify({ results: [one({ slices: ["a"] }), one({ slices: ["b"] })] }));
    expect(merged?.slices).toEqual(["a", "b"]);
  });

  test("slice entries written as objects are kept as written and deduplicated by id", () => {
    const merged = lenientReviewResult(JSON.stringify([one({ slices: [{ id: "s1" }] }), one({ slices: [{ id: "s1" }, "s2"] })]));
    expect(merged?.slices).toEqual([{ id: "s1" }, "s2"]);
  });

  test("results of two different reviewers in one reply give nothing: a raw file is one reviewer's", () => {
    expect(lenientReviewResult(JSON.stringify([one(), one({ reviewer: "review-style" })]))).toBeUndefined();
    expect(mergeResults([one(), one({ reviewer: "review-style" })])).toBeUndefined();
  });

  test("a word that means finished never hides an unfinished result, in either order", () => {
    for (const done of ["COMPLETE", "FINISHED", "completed", "DONE"]) {
      for (const open of ["BLOCKED", "INCOMPLETE", "NEEDS_CONTEXT"]) {
        for (const pair of [[done, open], [open, done]]) {
          expect(parseReviewResult(JSON.stringify(pair.map((status) => one({ status }))))?.status).toBe(open);
        }
      }
    }
  });

  test("an unknown word still ranks worst", () => {
    for (const other of ["DONE", "COMPLETE", "BLOCKED"]) {
      expect(parseReviewResult(JSON.stringify([one({ status: other }), one({ status: "SUCCESS" })]))?.status).toBe("SUCCESS");
    }
  });

  test("two results outside one list agree when their words mean the same, and are ambiguous when they do not", () => {
    const two = (a: string, b: string) => parseReviewResult(`${JSON.stringify(one({ status: a }))}\n${JSON.stringify(one({ status: b }))}`);
    expect(two("DONE", "COMPLETE")).toBeDefined();
    expect(two("COMPLETE", "BLOCKED")).toBeUndefined();
  });

  test("separate lists with different statuses are ambiguous and give nothing", () => {
    expect(parseReviewResult(`${JSON.stringify([one()])}\n${JSON.stringify([one({ status: "BLOCKED" })])}`)).toBeUndefined();
  });

  test("a cut-off reply gives nothing, whatever complete value stands inside it", () => {
    const cut = `${JSON.stringify([one()]).slice(0, -3)}`;
    expect(parseReviewResult(cut)).toBeUndefined();
    expect(parseReviewResult(`{"result": {"status":"DONE","reviewer":"r","findings":[{"a":1}`)).toBeUndefined();
  });

  test("a status-only wrapper is not a result without a reviewer or findings, and a bare reviewer object stays the strict reader's", () => {
    expect(parseReviewResult('{"result":{"verdict":"ok"}}')).toBeUndefined();
    expect(lenientReviewResult(`${JSON.stringify(one())}\n${JSON.stringify([one({ status: "BLOCKED" })])}`)).toBeUndefined();
  });
});

describe("the message for an unusable reply names what is missing", () => {
  test("an object without reviewer, slices or findings", () => {
    const message = describeUnusableResult('Done: {"status":"DONE"}');
    expect(message).toContain("missing reviewer, slices, findings");
  });

  test("an object with a wrongly typed field", () => {
    expect(describeUnusableResult('{"status":"DONE","reviewer":"r","findings":"none"}')).toContain("findings is not an array");
  });

  test("a status that is not a string is named", () => {
    const message = describeUnusableResult('{"reviewer":"r","slices":[],"findings":[],"status":3}');
    expect(message).toContain("status is not a string");
  });

  test("no JSON at all, and an empty reply", () => {
    expect(describeUnusableResult("I looked and it was fine.")).toContain("no JSON object or array was found");
    expect(describeUnusableResult("   ")).toContain("empty");
  });

  test("results of several reviewers are named", () => {
    expect(describeUnusableResult(JSON.stringify([one(), one({ reviewer: "review-style" })]))).toContain("2 different reviewers (review-logic, review-style)");
  });
});
