import { expect, test } from "bun:test";
import { matchesAdmission } from "./autoReviewAdmission";

const expected = { sessionId: "s", repo: "org/repo", viewer: "me", repositoryId: "R", number: 1,
  baseSha: "a".repeat(40), headSha: "b".repeat(40), reviewId: "review", round: 1 };
const binding = { ...expected, generation: "new-generation" };
const update = { sessionUpdate: "_keryx/auto_review_ack", requestId: "request", action: "start", binding };

test("admission requires a correlated acknowledgement and complete matching identity", () => {
  expect(matchesAdmission("s", update, "request", "start", expected)).toBe(true);
  for (const key of Object.keys(expected)) {
    expect(matchesAdmission("s", { ...update, binding: { ...binding, [key]: "wrong" } }, "request", "start", expected)).toBe(false);
  }
  expect(matchesAdmission("other", update, "request", "start", expected)).toBe(false);
  expect(matchesAdmission("s", update, "other", "start", expected)).toBe(false);
  expect(matchesAdmission("s", update, "request", "continue", expected)).toBe(false);
  expect(matchesAdmission("s", { ...update, binding: { ...binding, generation: "" } }, "request", "start", expected)).toBe(false);
});

test("continue matches the prior attempt while requiring a new generation", () => {
  const previous = { ...binding, generation: "old-generation", attemptId: "attempt" };
  const continued = { ...binding, attemptId: "attempt" };
  expect(matchesAdmission("s", { ...update, action: "continue", binding: continued }, "request", "continue", previous)).toBe(true);
  expect(matchesAdmission("s", { ...update, action: "continue", binding: { ...continued, round: 2 } }, "request", "continue", previous)).toBe(false);
  expect(matchesAdmission("s", { ...update, action: "continue", binding: previous }, "request", "continue", previous)).toBe(false);
  expect(matchesAdmission("s", { ...update, action: "continue", binding: { ...binding, attemptId: "other" } }, "request", "continue", previous)).toBe(false);
});

test("first start accepts a host-chosen valid round when none was independently known", () => {
  const { round: _round, ...firstStart } = expected;
  expect(matchesAdmission("s", { ...update, binding: { ...binding, round: 7 } }, "request", "start", firstStart)).toBe(true);
  expect(matchesAdmission("s", { ...update, binding: { ...binding, round: 0 } }, "request", "start", firstStart)).toBe(false);
});
