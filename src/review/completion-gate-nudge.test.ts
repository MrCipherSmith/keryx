// What a nudge says and when it stops: the next step is computed from the package, refusals are grouped, and a gate
// that makes no progress escalates once and then stops instead of repeating itself.

import { expect, test } from "bun:test";
import {
  decideReviewGate,
  lastWriteRefusal,
  MAX_REVIEW_GATE_STALLS,
  nextStepCommand,
  reviewGateBackoffMs,
  reviewGateRefusalKey,
  summarizeBlockers,
  unconfirmedReviewCard,
  type OpenManagedReview,
} from "./completion-gate";

const reconcileRefusals = (): string[] => [
  "research scope census is incomplete",
  "raw observations are not reconciled",
  ...Array.from({ length: 22 }, (_, i) => `review-r${i}-w1:F-001: unresolved research (open)`),
  ...Array.from({ length: 22 }, (_, i) => `review-r${i}-w1:F-001: closure needs evidence and reason`),
];

const open = (over: Partial<OpenManagedReview> = {}): OpenManagedReview => ({
  reviewId: "pkg-r05",
  packageDir: ".metaproject/reviews/pkg-r05",
  blockers: reconcileRefusals(),
  signature: "s1",
  rawResults: 22,
  plannedDispatches: 22,
  ...over,
});

const idle = { runSeen: true, continues: 0, stalls: 0, lastSignature: undefined as string | undefined };

test("many refusals are one summary by cause, not one line each", () => {
  const lines = summarizeBlockers(reconcileRefusals());
  expect(lines[0]).toBe("- 46 refusals in 4 group(s):");
  expect(lines.join("\n")).toContain("22 × unresolved research (open) — 22 reviewer(s)");
  expect(lines.length).toBeLessThanOrEqual(6);
  expect(summarizeBlockers(["a", "b"])).toEqual(["- a", "- b"]);
});

test("when every reviewer result is saved and only reconciliation is refused, the next step is consolidation with a command", () => {
  expect(nextStepCommand(open())?.step).toBe("consolidation");
  const decision = decideReviewGate({ ...idle, open: open() });
  expect(decision.action).toBe("continue");
  if (decision.action === "continue") {
    expect(decision.message).toContain("keryx review consolidate --package .metaproject/reviews/pkg-r05");
    expect(decision.message).toContain("ledger build --package .metaproject/reviews/pkg-r05 --findings");
    expect(decision.message).toContain("check the ledger for any remaining gaps");
    expect(decision.message).not.toContain("dispatch the reviewers per slice");
  }
});

test("with no saved reviewer result the next step is still to dispatch", () => {
  const decision = decideReviewGate({ ...idle, open: open({ rawResults: 0 }) });
  if (decision.action === "continue") expect(decision.message).toContain("dispatch the reviewers per slice");
  expect(nextStepCommand(open({ rawResults: 0 }))).toBeUndefined();
});

test("a round with no package never points at a package of the project", () => {
  const decision = decideReviewGate({ ...idle, open: open({ packageDir: "", blockers: ["round 2 of review x has no package bound"], binding: { stateId: "x", round: 2 } }) });
  expect(decision.action).toBe("continue");
  if (decision.action === "continue") {
    expect(decision.message).toContain("keryx review state round --review x --package <dir>");
    expect(decision.message).toContain("a package of another session is never used");
  }
});

test("no progress: the nudges back off, the last one is the escalation, then the gate stops with the command", () => {
  let stalls = 0;
  let last: string | undefined;
  const seen: Array<{ action: string; wait?: number; escalated?: boolean }> = [];
  for (let continues = 0; continues < 4; continues += 1) {
    const d = decideReviewGate({ open: open(), runSeen: true, continues, stalls, lastSignature: last });
    if (d.action === "continue") {
      seen.push({ action: d.action, wait: d.waitMs, escalated: d.escalated });
      stalls = d.stalls;
      last = d.signature;
    } else if (d.action === "stop") {
      seen.push({ action: d.action });
      expect(d.report).toContain("keryx review consolidate --package");
      expect(d.report).toContain("46 refusals");
    }
  }
  expect(seen).toEqual([
    { action: "continue", wait: 0, escalated: false },
    { action: "continue", wait: 5_000, escalated: false },
    { action: "continue", wait: 10_000, escalated: true },
    { action: "stop" },
  ]);
  expect(MAX_REVIEW_GATE_STALLS).toBe(3);
});

test("the escalated nudge names one step and says what ends the reminders", () => {
  const pkg = open();
  const d = decideReviewGate({ ...idle, open: pkg, stalls: 1, lastSignature: reviewGateRefusalKey(pkg) });
  expect(d.action).toBe("continue");
  if (d.action === "continue") {
    expect(d.escalated).toBe(true);
    expect(d.message).toContain("this is the last one");
    expect(d.message).toContain("keryx review consolidate --package");
  }
});

test("a tool call alone is not progress when completion refusals are unchanged", () => {
  const pkg = open();
  const d = decideReviewGate({
    ...idle,
    open: pkg,
    stalls: 2,
    lastSignature: reviewGateRefusalKey(pkg),
    progress: true,
  });
  // stalls was 2 and refusals match → soft-stop (MAX_REVIEW_GATE_STALLS), not a reset.
  expect(d.action).toBe("stop");
  if (d.action === "stop") expect(d.report).toContain("keryx review release");
});

test("every release the gate suggests carries its argument", () => {
  const first = decideReviewGate({ ...idle, open: open() });
  if (first.action === "continue") expect(first.message).toContain("`keryx review release .metaproject/reviews/pkg-r05`");
  const unbound = decideReviewGate({ ...idle, open: open({ packageDir: "", blockers: ["round 2 of review x has no package bound"], binding: { stateId: "x-9409-me", round: 2 } }) });
  if (unbound.action === "continue") expect(unbound.message).toContain("`keryx review release x-9409-me`");
  expect(first.action === "continue" ? first.message : "").not.toMatch(/`keryx review release`/);
});

test("an ownership refusal stops the gate with the refusal line, not a retry reminder", () => {
  const line = "refused: session s is not authorized to mutate /p/.metaproject/reviews/pkg-r05. This session holds no open review binding.";
  const d = decideReviewGate({ ...idle, open: open(), writeRefusal: line });
  expect(d.action).toBe("stop");
  if (d.action === "stop") {
    expect(d.report).toContain(line);
    expect(d.report).toContain("not a flag error");
    expect(d.report).toContain("keryx review release .metaproject/reviews/pkg-r05");
  }
  // Without the refusal, the usual reminder no longer says that every refused command is worth a retry.
  const plain = decideReviewGate({ ...idle, open: open() });
  if (plain.action === "continue") {
    expect(plain.message).toContain("refused for its usage or flags");
    expect(plain.message).toContain("not authorized to mutate the package is different");
  }
});

test("lastWriteRefusal finds the newest refusal of this package in a tool result, and only of this package", () => {
  const pkg = "/p/.metaproject/reviews/pkg-r05";
  const refusal = (dir: string) => `review x: reviewing\nrefused: session s is not authorized to mutate ${dir}. Only the session that opened this review may write.`;
  const history = [
    { role: "tool" as const, toolCallId: "1", content: refusal("/p/.metaproject/reviews/other") },
    { role: "assistant" as const, content: `I saw: ${refusal(pkg)}` },
    { role: "tool" as const, toolCallId: "2", content: refusal(pkg) },
  ];
  expect(lastWriteRefusal(history, pkg)).toBe(`refused: session s is not authorized to mutate ${pkg}. Only the session that opened this review may write.`);
  expect(lastWriteRefusal(history.slice(0, 2), pkg)).toBeUndefined();
  expect(lastWriteRefusal(history, "")).toBeUndefined();
});

test("the backoff doubles from five seconds to a one-minute ceiling", () => {
  expect([0, 1, 2, 3, 4, 5, 6, 9].map(reviewGateBackoffMs)).toEqual([0, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
});

test("consolidation waits until every planned dispatch has its result", () => {
  expect(nextStepCommand(open({ rawResults: 3, plannedDispatches: 8 }))).toBeUndefined();
  expect(nextStepCommand(open({ rawResults: 8, plannedDispatches: 8 }))?.step).toBe("consolidation");
  expect(nextStepCommand(open({ rawResults: 3, plannedDispatches: 0 }))).toBeUndefined();
});

test("the suggested command quotes a package path that holds a space or a shell metacharacter", () => {
  const command = nextStepCommand(open({ packageDir: "/Users/J Doe/proj/.metaproject/reviews/a;b" }))?.command ?? "";
  expect(command).toContain("--package '/Users/J Doe/proj/.metaproject/reviews/a;b'");
});

test("recorded dispatch gaps take precedence over raw files present on disk", () => {
  const state = open({ blockers: ["raw observations are not reconciled", "review-logic: reviewer scope is incomplete"] });
  expect(nextStepCommand(state)).toEqual({ step: "dispatch", command: `keryx review next --package ${state.packageDir}` });
  expect(decideReviewGate({ ...idle, open: state })).toMatchObject({ action: "continue", message: expect.stringContaining("before consolidation") });
});

test("a card of the review that a person did not confirm stops the gate with what is missing, on the first stop", () => {
  const refused = decideReviewGate({ ...idle, open: open(), unconfirmedCard: { tool: "review_waive_readiness", package: "pkg-r05" } });
  expect(refused.action).toBe("stop");
  if (refused.action === "stop") {
    expect(refused.report).toContain("Review pkg-r05 stays open: the review_waive_readiness card was not confirmed.");
    expect(refused.report).toContain("22 × unresolved research (open)");
  }
  const silent = decideReviewGate({ ...idle, open: open(), unconfirmedCard: { tool: "review_waive_readiness", package: "pkg-r05", unanswered: "30 min" } });
  expect(silent.action === "stop" && silent.report).toContain("nobody answered the review_waive_readiness card within 30 min");
});

test("only a card this review's completion waits on counts: by id or directory, never another package or a declined publication", () => {
  const of = (tool: string, ref: string) => unconfirmedReviewCard(open(), [{ tool, package: ref }])?.tool;
  expect(of("review_waive_coverage", "pkg-r05")).toBe("review_waive_coverage");
  expect(of("review_waive_coverage", "/p/.metaproject/reviews/pkg-r05/")).toBe("review_waive_coverage");
  expect(of("review_waive_coverage", "pkg-r04")).toBeUndefined();
  expect(of("review_publish", "pkg-r05")).toBeUndefined();
  expect(unconfirmedReviewCard(open(), [])).toBeUndefined();
});
