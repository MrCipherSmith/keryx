// What Auto mode may accept in a review, and that what it accepted is said out loud (owner decision, 2026-12-22).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AUTO_MODE_MAX_UNREVIEWED_FILES, AUTO_MODE_MAX_UNRUN_MUTANTS, reviewConfirmSpecs } from "../commands/operator-confirm-review";
import { autoDecisionsNote, autoModeDecisions } from "./auto-decisions";
import { readPremiseDecisions, recordOperatorDecision, recordPremiseDecision, type PremiseQuestionDecision } from "./operator-decisions";
import { heldSection } from "./publish";
import { partialHeader } from "./readiness";
import type { ConfirmedVia } from "./types";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const packageDir = (): string => { const dir = mkdtempSync(path.join(tmpdir(), "keryx-auto-")); dirs.push(dir); return dir; };

const limit = (name: string, prepared: unknown): string | undefined => {
  const spec = reviewConfirmSpecs().find((entry) => entry.name === name);
  if (spec?.autoModeLimit === undefined) throw new Error(`${name} has no Auto mode limit`);
  return spec.autoModeLimit(prepared);
};
const names = (count: number): string[] => Array.from({ length: count }, (_, index) => `f${index}`);

describe("what Auto mode may accept itself", () => {
  test("a few unreviewed files of a large scope, not more files and not a large share of a small one", () => {
    const at = (files: number, inScope: number) => limit("review_waive_coverage", { dir: "", files: names(files), inScope });
    expect(at(AUTO_MODE_MAX_UNREVIEWED_FILES, 200)).toBeUndefined();
    expect(at(AUTO_MODE_MAX_UNREVIEWED_FILES + 1, 2000)).toContain("21 of 2000");
    expect(at(5, 10)).toContain("5 of 10");
    expect(limit("review_waive_coverage", undefined)).toBeDefined();
  });

  test("a few unrun mutants", () => {
    const at = (count: number) => limit("review_waive_mutation", { dir: "", reason: "", detail: "", subject: { items: names(count) } });
    expect(at(AUTO_MODE_MAX_UNRUN_MUTANTS)).toBeUndefined();
    expect(at(AUTO_MODE_MAX_UNRUN_MUTANTS + 1)).toContain("11 proposed mutants");
    expect(limit("review_waive_mutation", undefined)).toBeDefined();
  });

  test("keeping any held finding, dismissing only a minor one", () => {
    const at = (answer: string, severity: string) => limit("review_decide_premise", { answer, severity });
    for (const severity of ["blocker", "major", "minor"]) expect(at("uphold", severity)).toBeUndefined();
    expect(at("dismiss", "minor")).toBeUndefined();
    expect(at("dismiss", "major")).toContain("needs a person");
    expect(at("dismiss", "blocker")).toContain("needs a person");
  });
});

describe("what the review says about it", () => {
  const at = "2026-12-22T10:00:00.000Z";
  const subject = { severity: "minor", verdict: "challenged", problemSha256: "a".repeat(64) };

  test("an answer Auto mode gave is recorded as its own, a person's as the operator's", async () => {
    const dir = packageDir();
    const base = { answer: "dismiss" as const, reason: "by design", quote: "yes", at, subject };
    await recordPremiseDecision(dir, { ...base, finding: "pkg#F-001", confirmedVia: "auto-mode" });
    await recordPremiseDecision(dir, { ...base, finding: "pkg#F-002", confirmedVia: "desktop-card" });
    const [auto, person] = await readPremiseDecisions(dir);
    expect(auto?.actor).toBe("auto-mode");
    expect(person?.actor).toBe("operator");
  });

  test("the published body lists its answers apart from the operator's, also from an old record that names the operator", () => {
    const decision = (finding: string, confirmedVia: string) =>
      ({ kind: "premise-question", finding, answer: "dismiss", reason: "by design", quote: "yes", at, actor: "operator", confirmedVia, subject }) as PremiseQuestionDecision;
    expect(heldSection([], [decision("pkg#F-1", "auto-mode"), decision("pkg#F-2", "tui-card")])).toBe(
      "\n### Decided by the operator\n\n- **F-2**: dismissed (by design)\n\n### Decided by Auto mode, no person confirmed it\n\n- **F-1**: dismissed (by design)\n",
    );
    expect(heldSection([], [decision("pkg#F-1", "auto-mode")])).not.toContain("operator");
  });

  test("a waiver Auto mode gave does not head the report as the operator's", () => {
    const line = (confirmedVia?: ConfirmedVia) => partialHeader([{ item: "ledger", operator_quote: "q q q q q", time: at, ...(confirmedVia === undefined ? {} : { confirmedVia }) }])[0];
    expect(line("auto-mode")).toStartWith("Partial review: ledger waived by Auto mode");
    expect(line("tui-card")).toStartWith("Partial review: ledger waived by the operator");
    expect(line()).toStartWith("Partial review: ledger waived by the operator");
  });

  test("each gap Auto mode accepted is named, an upheld finding is not", async () => {
    const dir = packageDir();
    writeFileSync(path.join(dir, "research.json"), JSON.stringify({ dispatch: { coverageWaiver: { operatorQuote: "yes (Auto mode)", time: at, files: ["a.ts", "b.ts"], confirmedVia: "auto-mode" } } }));
    await recordOperatorDecision(dir, { kind: "mutation-waiver", quote: "yes (Auto mode)", reason: "no runner", confirmedVia: "auto-mode", at, subject: { items: ["m1", "m2", "m3"] } });
    await recordPremiseDecision(dir, { finding: "pkg#F-001", answer: "dismiss", reason: "by design", quote: "yes (Auto mode)", at, confirmedVia: "auto-mode", subject });
    await recordPremiseDecision(dir, { finding: "pkg#F-002", answer: "uphold", reason: "real", quote: "yes (Auto mode)", at, confirmedVia: "auto-mode", subject });
    const lines = await autoModeDecisions(dir, [{ item: "ledger", operator_quote: "yes (Auto mode)", time: at, confirmedVia: "auto-mode" }]);
    expect(lines).toEqual([
      "coverage: 2 in-scope file(s) not reviewed",
      "mutation pass: 3 proposed mutant(s) not run",
      "readiness: ledger did not pass",
      "dismissed findings: pkg#F-001",
    ]);
    expect(autoDecisionsNote(lines)).toContain("no person confirmed it");
  });

  test("a person's own decisions, and an empty package, add nothing", async () => {
    const dir = packageDir();
    expect(await autoModeDecisions(dir)).toEqual([]);
    writeFileSync(path.join(dir, "research.json"), JSON.stringify({ dispatch: { coverageWaiver: { operatorQuote: "yes, accept them", time: at, files: ["a.ts"], confirmedVia: "desktop-card" } } }));
    await recordOperatorDecision(dir, { kind: "mutation-waiver", quote: "yes, skip it", reason: "no runner", confirmedVia: "desktop-card", at, subject: { items: ["m1"] } });
    expect(await autoModeDecisions(dir, [{ item: "ledger", operator_quote: "yes, accept it", time: at, confirmedVia: "desktop-card" }])).toEqual([]);
    expect(autoDecisionsNote([])).toBe("");
  });
});
