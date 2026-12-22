// A reviewer's own stem-prefixed id is not prefixed twice, and a verifier or premise claim finds its finding by the id
// it was shown (2026-12-22: 5 of 5 verifier claims rejected "unknown-finding" against `stem:stem:id` keys).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { claimHint, claimTargetsById, rawFindingKey } from "./finding-key";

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

  test("an exact id or global id names its finding", () => {
    expect(claimTargetsById(findings, "review-logic-w2:F-001")).toEqual([findings[2]!]);
    expect(claimTargetsById(findings, "pkg#review-logic-w2:F-001")).toEqual([findings[2]!]);
  });
  test("a wave-qualified id names a finding stored with the doubled stem", () => {
    expect(claimTargetsById(findings, "review-logic-w1:F-001")).toEqual([findings[1]!]);
  });
  test("a bare id names nothing even when one finding ends with it: that one may be another wave's", () => {
    expect(claimTargetsById(findings, "VDS-001")).toEqual([]);
    expect(claimHint(findings, "VDS-001")).toContain("pkg#review-vantage-design-system-w1:VDS-001");
    expect(claimTargetsById(findings, "F-001")).toEqual([]);
  });
  test("another wave's id, another package's global id and a '#' in place of ':' name nothing", () => {
    expect(claimTargetsById(findings, "review-logic-w3:F-001")).toEqual([]);
    expect(claimTargetsById(findings, "other#review-logic-w2:F-001")).toEqual([]);
    expect(claimTargetsById(findings, "review-logic-w2#F-001")).toEqual([]);
  });
  test("an invented or empty id names nothing and gets no hint", () => {
    for (const id of ["logic-w2-F-001", "", 7]) {
      expect(claimTargetsById(findings, id)).toEqual([]);
      expect(claimHint(findings, id)).toBe("");
    }
  });
});

// Wave C starts before the round is consolidated, so no `global_id` exists yet: the skills must name the id the finding
// will get, or the verifier makes one up and its verdict is refused.
test("the skills give an early verifier the id consolidation will assign", () => {
  const review = path.join(import.meta.dir, "..", "gdskills", "bundled", "skills", "review");
  const id = rawFindingKey("review-logic-w2", "F-001");
  for (const file of ["review-orchestrator/SKILL.md", "review-verifier/SKILL.md", "review-orchestrator/verification-claim.schema.json"]) {
    const text = readFileSync(path.join(review, file), "utf8");
    expect(text).toContain("<raw stem>:<id>");
    expect(text).toContain(id);
  }
});
