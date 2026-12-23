import { describe, expect, test } from "bun:test";
import { type RetryState, applyEscalations, emptyRetryState, needsContextQuestions, noEngineReason, planRetry, scopeFingerprint } from "./retry-plan";
import { type SliceManifest, buildSlices, sliceSourceFromDiff } from "./slice";
import { DEEP_ROLES } from "./slice-routing";
import { requiredSlices } from "./waves";

function gitFile(filePath: string, count: number): string {
  const lines = Array.from({ length: count }, (_, n) => `+const v${n} = ${n};`);
  return `diff --git a/${filePath} b/${filePath}\n--- a/${filePath}\n+++ b/${filePath}\n@@ -1,0 +1,${count} @@\n${lines.join("\n")}\n`;
}

const built = buildSlices(sliceSourceFromDiff(gitFile("src/admin/ExamplePage.tsx", 40)), { maxBytes: 20_000 });
const textOf = (id: string): string => built.slices.find((slice) => slice.id === id)!.text;

function ask(reviewer: string, state: RetryState, needs: unknown = ["browser measurements at 1280px"]) {
  return planRetry({
    manifest: built.manifest,
    reviewer,
    result: { reviewer, status: "NEEDS_CONTEXT", needs_context: needs },
    state,
    readSliceText: (entry) => textOf(entry.id),
  });
}

describe("NEEDS_CONTEXT is one refill", () => {
  test("the first NEEDS_CONTEXT re-dispatches the role with its questions", () => {
    const first = ask("review-layout", emptyRetryState());
    expect(first.decision).toBe("context");
    expect(first.needsContext).toEqual(["browser measurements at 1280px"]);
    expect(first.state.reviewers["review-layout"]?.status).toBe("NEEDS_CONTEXT");
  });

  test("a second NEEDS_CONTEXT for review-layout is Not run with the reason `layout: no engine`", () => {
    const first = ask("review-layout", emptyRetryState());
    const second = ask("review-layout", first.state);
    expect(second.decision).toBe("not-run");
    expect(second.reason).toBe("layout: no engine");
    expect(second.reportLine).toContain("**Not run:** review-layout");
    expect(second.reportLine).toContain("layout: no engine");
    expect(second.state.reviewers["review-layout"]?.notRun).toBe(true);
    expect(second.wave).toEqual([]);
  });

  test("any other role gets the generic reason `no engine`", () => {
    const first = ask("review-logic", emptyRetryState());
    const second = ask("review-logic", first.state);
    expect(second.decision).toBe("not-run");
    expect(second.reason).toBe("no engine");
    expect(noEngineReason("review-logic")).toBe("no engine");
    expect(noEngineReason("review-layout")).toBe("layout: no engine");
  });

  test("a second NEEDS_CONTEXT with nothing new and no browser ask is Not run for lack of progress, not for a missing engine", () => {
    const first = ask("review-logic", emptyRetryState(), ["which module owns the retry cap?"]);
    const second = ask("review-logic", first.state, ["Which module owns the retry cap?"]);
    expect(second.decision).toBe("not-run");
    expect(second.reason).toBe("no progress after one context refill");
    expect(second.reportLine).not.toContain("no engine");
  });

  test("a browser ask that names a route without a browser is not read as a missing engine", () => {
    const first = ask("review-layout", emptyRetryState(), ["measure at 1280px, or source-only is fine if no browser is available"]);
    const second = ask("review-layout", first.state, ["measure at 1280px, or source-only is fine if no browser is available"]);
    expect(second.reason).toBe("no progress after one context refill");
  });

  test("a second NEEDS_CONTEXT that asks something new still gets its refill", () => {
    const first = ask("review-logic", emptyRetryState(), ["which module owns the retry cap?"]);
    const second = ask("review-logic", first.state, ["which module owns the retry cap?", "what does the caller pass for timeoutMs?"]);
    expect(second.decision).toBe("context");
    expect(second.needsContext).toEqual(["which module owns the retry cap?", "what does the caller pass for timeoutMs?"]);
    expect(second.stalls).toBe(0);
    const third = ask("review-logic", second.state, ["what does the caller pass for timeoutMs?"]);
    expect(third.decision).toBe("not-run");
  });

  test("a second NEEDS_CONTEXT that covered a new slice still gets its refill", () => {
    const first = ask("review-layout", emptyRetryState());
    const id = built.manifest.slices[0]!.id;
    const second = planRetry({
      manifest: built.manifest,
      reviewer: "review-layout",
      result: { reviewer: "review-layout", status: "NEEDS_CONTEXT", needs_context: ["browser measurements at 1280px"], slices: [id] },
      state: first.state,
      readSliceText: (entry) => textOf(entry.id),
    });
    expect(second.decision).toBe("context");
    expect(second.progress).toBe(true);
  });

  test("the refill count is per role: a second role's first question is still a refill", () => {
    const layout = ask("review-layout", emptyRetryState());
    const other = ask("review-logic", layout.state);
    expect(other.decision).toBe("context");
  });

  test("a role that never asked for context is untouched by the rule: DONE is still accepted", () => {
    const done = planRetry({
      manifest: built.manifest,
      reviewer: "review-layout",
      result: { reviewer: "review-layout", status: "DONE" },
      state: emptyRetryState(),
      readSliceText: (entry) => textOf(entry.id),
    });
    expect(done.decision).toBe("accepted");
  });
});

describe("a major-or-worse finding on a light slice re-opens it deep", () => {
  const files = ["src/admin/a.ts", "src/data/b.ts"].map((file) => gitFile(file, 20)).join("");
  const routed = buildSlices(sliceSourceFromDiff(files), { maxBytes: 600 });
  const texts = new Map(routed.slices.map((slice) => [slice.id, slice.text]));
  const light: SliceManifest = { ...routed.manifest, slices: routed.manifest.slices.map((slice) => ({ ...slice, roles: ["review-logic"], depth: "light" as const })) };
  const target = light.slices.find((slice) => slice.files.includes("src/data/b.ts"))!;
  const run = (findings: unknown[], manifest: SliceManifest = light) => planRetry({
    manifest,
    reviewer: "review-logic",
    result: { reviewer: "review-logic", status: "DONE", slices: [target.id], findings },
    state: emptyRetryState(),
    readSliceText: (entry) => texts.get(entry.id)!,
  });

  test("a major finding on a file of a light slice escalates that slice; a minor one does not", () => {
    const plan = run([{ id: "F-1", severity: "major", file: "src/data/b.ts" }, { id: "F-2", severity: "minor", file: "src/admin/a.ts" }]);
    expect(plan.escalations).toEqual([{ slice: target.id, finding: "F-1", severity: "major", by: "review-logic" }]);
    expect(run([{ id: "F-2", severity: "minor", file: "src/data/b.ts" }]).escalations).toEqual([]);
  });

  test("a blocker located as file:line, or naming its slice, escalates too", () => {
    expect(run([{ id: "B", severity: "blocker", location: "src/data/b.ts:7" }]).escalations.map((e) => e.slice)).toEqual([target.id]);
    expect(run([{ id: "B", severity: "major", slice: target.id }]).escalations.map((e) => e.slice)).toEqual([target.id]);
  });

  test("applying it makes every core role own the slice, and the scope fingerprint does not move", () => {
    const plan = run([{ id: "F-1", severity: "major", file: "src/data/b.ts" }]);
    const after = applyEscalations(light, plan.escalations);
    const slice = after.slices.find((entry) => entry.id === target.id)!;
    expect(slice.depth).toBe("deep");
    expect(slice.escalated).toEqual({ by: "review-logic", finding: "F-1" });
    for (const role of DEEP_ROLES) expect(requiredSlices(after, role)).toContain(target.id);
    expect(requiredSlices(light, "review-security-code")).not.toContain(target.id);
    expect(scopeFingerprint(after)).toBe(scopeFingerprint(light));
  });

  test("a deep slice never escalates: it is read by the core set already", () => {
    const deep: SliceManifest = { ...light, slices: light.slices.map((slice) => ({ ...slice, depth: "deep" as const })) };
    expect(run([{ id: "F-1", severity: "major", file: "src/data/b.ts" }], deep).escalations).toEqual([]);
  });
});

describe("needs_context entries that are objects", () => {
  test("needs_context: the helper reads a string, a question object and a plain value, and drops blanks", () => {
    expect(needsContextQuestions(["a", "  b  ", "", "   ", null, undefined])).toEqual(["a", "b"]);
    expect(needsContextQuestions("one question")).toEqual(["one question"]);
    expect(needsContextQuestions([{ question: "which branch?" }, { text: "t" }, { message: "m" }, { id: "Q-1" }, { question: " ", text: "falls through" }])).toEqual(["which branch?", "t", "m", "Q-1", "falls through"]);
    expect(needsContextQuestions([{ other: 1 }, {}, 7, true])).toEqual(['{"other":1}', "7", "true"]);
    expect(needsContextQuestions(undefined)).toEqual([]);
    expect(needsContextQuestions([])).toEqual([]);
    expect(needsContextQuestions({})).toEqual([]);
  });

  test("needs_context: a reply whose questions are objects gives decision context, not accepted", () => {
    const plan = ask("review-security-code", emptyRetryState(), [{ question: "is the token rotated?", slice: "slice-01" }, { id: "Q-2" }]);
    expect(plan.decision).toBe("context");
    expect(plan.needsContext).toEqual(["is the token rotated?", "Q-2"]);
  });

  test("needs_context: objects that name nothing are not a question", () => {
    const plan = planRetry({
      manifest: built.manifest,
      reviewer: "review-logic",
      result: { reviewer: "review-logic", status: "DONE", slices: built.manifest.slices.map((slice) => slice.id), needs_context: [{}, null, ""] },
      state: emptyRetryState(),
      readSliceText: (entry) => textOf(entry.id),
    });
    expect(plan.decision).toBe("accepted");
  });
});

test("a reply that says COMPLETE is finished, and an unknown status is still not run", () => {
  const plan = (status: string) => planRetry({
    manifest: built.manifest, reviewer: "review-logic", state: emptyRetryState(), readSliceText: (entry) => textOf(entry.id),
    result: { reviewer: "review-logic", status, slices: built.manifest.slices.map((slice) => slice.id) },
  });
  expect(plan("COMPLETE").decision).toBe("accepted");
  expect(plan("COMPLETE").status).toBe("DONE");
  expect(plan("SHRUG").decision).toBe("not-run");
});
