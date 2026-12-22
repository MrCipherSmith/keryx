// A reviewer's own stem-prefixed id is not prefixed twice, and a verifier or premise claim finds its finding by the id
// it was shown (2026-12-22: 5 of 5 verifier claims rejected "unknown-finding" against `stem:stem:id` keys).
import { describe, expect, test } from "bun:test";
import { claimTargetsById, rawFindingKey } from "./finding-key";

describe("rawFindingKey", () => {
  test("adds the stem to a bare reviewer id", () => {
    expect(rawFindingKey("review-logic-w1", "F-001")).toBe("review-logic-w1:F-001");
  });
  test("keeps an id the reviewer already prefixed with its stem", () => {
    expect(rawFindingKey("review-logic-w1", "review-logic-w1:F-001")).toBe("review-logic-w1:F-001");
    expect(rawFindingKey("code-boss-reviewer-w1", "code-boss-reviewer-w1:BOSS-001")).toBe("code-boss-reviewer-w1:BOSS-001");
  });
  test("still prefixes an id that only starts like the stem", () => {
    expect(rawFindingKey("review-logic-w1", "review-logic-w10:F-001")).toBe("review-logic-w1:review-logic-w10:F-001");
  });
});

describe("claimTargetsById", () => {
  const findings = [
    { id: "review-vantage-design-system-w1:VDS-001", global_id: "pkg#review-vantage-design-system-w1:VDS-001" },
    { id: "review-logic-w1:review-logic-w1:F-001", global_id: "pkg#review-logic-w1:review-logic-w1:F-001" },
    { id: "review-logic-w2:F-001", global_id: "pkg#review-logic-w2:F-001" },
  ];

  test("an exact id or global id wins", () => {
    expect(claimTargetsById(findings, "review-logic-w2:F-001")).toEqual([findings[2]!]);
    expect(claimTargetsById(findings, "pkg#review-logic-w2:F-001")).toEqual([findings[2]!]);
  });
  test("a package-prefixed id from another package still names the local finding", () => {
    expect(claimTargetsById(findings, "other#review-logic-w2:F-001")).toEqual([findings[2]!]);
  });
  test("a reviewer's short id names the one finding that ends with it", () => {
    expect(claimTargetsById(findings, "VDS-001")).toEqual([findings[0]!]);
  });
  test("a stem-prefixed id names a finding stored with the doubled stem", () => {
    expect(claimTargetsById(findings, "review-logic-w1:F-001")).toEqual([findings[1]!]);
  });
  test("a short id two findings end with is returned as both, for an ambiguous rejection", () => {
    expect(claimTargetsById(findings, "F-001")).toHaveLength(2);
  });
  test("an id no finding carries names nothing: a claim never introduces a finding", () => {
    expect(claimTargetsById(findings, "logic-w2-F-001")).toEqual([]);
    expect(claimTargetsById(findings, "")).toEqual([]);
    expect(claimTargetsById(findings, 7)).toEqual([]);
  });
});
