// `keryx agents external run --summary`: the compact report an agent can read whole.

import { describe, expect, test } from "bun:test";
import type { ExternalChildOutcome } from "../harness/external/runtime";
import type { ExternalWriteRunRecord } from "../harness/external/write-run";
import { SUMMARY_FILES_CAP, SUMMARY_TEXT_CAP, renderRunSummary, structuredAnswer } from "./agents-external";

function outcome(patch: Partial<ExternalChildOutcome> = {}): ExternalChildOutcome {
  return { status: "Completed", output: "The answer is 42.", isError: false, ...patch };
}

describe("renderRunSummary", () => {
  test("a completed run is status, the answer and the saved path, nothing else", () => {
    expect(renderRunSummary(outcome(), { fullResultPath: "/data/external-runs/a.json" })).toEqual([
      "status: Completed",
      "summary:",
      "The answer is 42.",
      "full result (JSON): /data/external-runs/a.json",
    ]);
  });

  test("a failed run labels the text as an error and keeps partial output", () => {
    const lines = renderRunSummary(outcome({ status: "Timeout", output: "timed out after 60s", partial: "half" }));
    expect(lines).toContain("status: Timeout");
    expect(lines).toContain("error:");
    expect(lines).toContain("timed out after 60s");
    expect(lines).toContain("half");
  });

  test("a long answer is cut at the cap and says how much was left out", () => {
    const text = renderRunSummary(outcome({ output: "x".repeat(SUMMARY_TEXT_CAP + 50) })).join("\n");
    expect(text).toContain("50 more characters");
    expect(text.length).toBeLessThan(SUMMARY_TEXT_CAP + 400);
  });

  test("changed files are listed with the review command and capped", () => {
    const files = Array.from({ length: SUMMARY_FILES_CAP + 3 }, (_, i) => ({ path: `src/f${i}.ts`, status: "modified" as const }));
    const run = { runId: "run-1", files } as unknown as ExternalWriteRunRecord;
    const lines = renderRunSummary(outcome(), { run });
    expect(lines.some((l) => l.includes("keryx agents external review run-1"))).toBe(true);
    expect(lines).toContain("- modified: src/f0.ts");
    expect(lines).toContain("- ... 3 more");
  });

  test("empty output is stated, not left blank", () => {
    expect(renderRunSummary(outcome({ output: "  " }))).toContain("(no output)");
  });

  test("an answer in the subagent-result shape is reduced to its summary, questions and errors", () => {
    const answer = JSON.stringify({ contract_version: "1.0.0", status: "DONE", summary: "Three lines.", questions: [{ id: "q", question: "Which app?", why: "x" }], errors: [], metrics: { retries: 0 } });
    const lines = renderRunSummary(outcome({ output: "```json\n" + answer + "\n```" }), { fullResultPath: "/r.json" });
    expect(lines).toEqual(["status: Completed", "agent status: DONE", "summary:", "Three lines.", "questions:", "- Which app?", "full result (JSON): /r.json"]);
    expect(lines.join("\n")).not.toContain("contract_version");
  });

  test("JSON without a string summary, or broken JSON, stays a plain answer", () => {
    expect(structuredAnswer('{"a":1}')).toBeUndefined();
    expect(structuredAnswer("{not json")).toBeUndefined();
    expect(structuredAnswer("plain")).toBeUndefined();
  });
});
