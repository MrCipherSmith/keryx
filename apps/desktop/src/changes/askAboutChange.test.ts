import { describe, expect, test } from "bun:test";
import { MAX_SIDE_QUESTION_LENGTH } from "../../../../src/acp/side-question-contract";
import { ASK_NEW_TURN_LABEL, buildChangeContext, planAsk, routeAsk, type AskDeps } from "./askAboutChange";

const context = buildChangeContext({
  path: "src/billing/invoice.ts",
  startLine: 40,
  endLine: 52,
  side: "new",
  base: { kind: "branch", fromRev: "1a2b3c4d5e6f", toRev: "WORKTREE" },
});

describe("buildChangeContext", () => {
  test("produces the section 5.4 block", () => {
    expect(context).toBe(
      [
        "Change context:",
        "- path: src/billing/invoice.ts",
        "- lines: 40-52 (new side)",
        "- base: branch (merge-base 1a2b3c4 → working tree)",
      ].join("\n"),
    );
  });

  test("formats local and pr bases and a single line", () => {
    const local = buildChangeContext({ path: "a.ts", startLine: 3, endLine: 3, side: "old", base: { kind: "local", fromRev: "HEAD", toRev: "WORKTREE" } });
    expect(local).toContain("- lines: 3 (old side)");
    expect(local).toContain("- base: local (HEAD → working tree)");
    const pr = buildChangeContext({ path: "a.ts", startLine: 1, endLine: 2, side: "new", base: { kind: "pr", fromRev: "aaaaaaaaaa", toRev: "bbbbbbbbbb", prNumber: 12 } });
    expect(pr).toContain("- base: pr #12 (merge-base aaaaaaa → head bbbbbbb)");
  });
});

describe("planAsk", () => {
  const question = "Why was this loop changed?";

  test("while a turn runs: side question with context block and excerpt, within the limit", () => {
    const plan = planAsk({ question, context, excerpt: "+const x = 1;", turnRunning: true });
    expect(plan.kind).toBe("side");
    if (plan.kind !== "side") return;
    expect(plan.text.startsWith(question)).toBe(true);
    expect(plan.text).toContain(context);
    expect(plan.text).toContain("```excerpt from diff\n+const x = 1;\n```");
    expect(plan.text.length).toBeLessThanOrEqual(MAX_SIDE_QUESTION_LENGTH);
  });

  test("a long excerpt is truncated first; the question stays whole; total <= 4000", () => {
    const plan = planAsk({ question, context, excerpt: "+line of code\n".repeat(2000), turnRunning: true });
    expect(plan.kind).toBe("side");
    if (plan.kind !== "side") return;
    expect(plan.text.length).toBeLessThanOrEqual(MAX_SIDE_QUESTION_LENGTH);
    expect(plan.text.length).toBeGreaterThan(MAX_SIDE_QUESTION_LENGTH - 80);
    expect(plan.text.startsWith(`${question}\n\n${context}`)).toBe(true);
    expect(plan.text).toContain("excerpt truncated");
  });

  test("a question that leaves no room drops the excerpt rather than the question", () => {
    const long = "q".repeat(MAX_SIDE_QUESTION_LENGTH - context.length - 2 - 10);
    const plan = planAsk({ question: long, context, excerpt: "+a\n".repeat(100), turnRunning: true });
    expect(plan.kind).toBe("side");
    if (plan.kind !== "side") return;
    expect(plan.text.startsWith(long)).toBe(true);
    expect(plan.text.length).toBeLessThanOrEqual(MAX_SIDE_QUESTION_LENGTH);
  });

  test("while idle: new-turn prompt with the context block and no excerpt", () => {
    const plan = planAsk({ question, context, excerpt: "+const x = 1;", turnRunning: false });
    expect(plan).toEqual({ kind: "prompt", text: `${question}\n\n${context}`, label: ASK_NEW_TURN_LABEL });
    expect(ASK_NEW_TURN_LABEL).toBe("Ask (new turn)");
    if (plan.kind === "prompt") expect(plan.text).not.toContain("excerpt from diff");
  });

  test("a question too long even without an excerpt disables Ask with a reason", () => {
    const plan = planAsk({ question: "q".repeat(MAX_SIDE_QUESTION_LENGTH), context, excerpt: "+a", turnRunning: true });
    expect(plan.kind).toBe("disabled");
    if (plan.kind === "disabled") expect(plan.reason.length).toBeGreaterThan(0);
  });
});

describe("routeAsk", () => {
  const calls: string[] = [];
  const deps: AskDeps = {
    sendSideQuestion: text => (calls.push(`side:${text}`), true),
    sendPrompt: text => (calls.push(`prompt:${text}`), true),
  };

  test("routes each plan kind to its sender; disabled sends nothing", async () => {
    calls.length = 0;
    expect(await routeAsk({ kind: "side", text: "s" }, deps)).toBe(true);
    expect(await routeAsk({ kind: "prompt", text: "p", label: ASK_NEW_TURN_LABEL }, deps)).toBe(true);
    expect(await routeAsk({ kind: "disabled", reason: "r" }, deps)).toBe(false);
    expect(calls).toEqual(["side:s", "prompt:p"]);
  });
});
