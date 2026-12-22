import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadQuarantine, parseQuarantine, quarantinedTest, validateQuarantine } from "./test-quarantine";

function fixtureRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "quarantine-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src/a.test.ts"), 'test("flaky one", () => {});\n');
  return root;
}

const valid = { name: "flaky one", file: "src/a.test.ts", owner: "alice", reason: "races the worker exit", expires: "2026-12-30" };

describe("test quarantine", () => {
  test("the committed list parses and has no expired entry", () => {
    const entries = loadQuarantine();
    expect(validateQuarantine(entries, new Date().toISOString().slice(0, 10))).toEqual([]);
  });

  test("a complete entry is valid", () => {
    expect(validateQuarantine([valid], "2026-12-19", fixtureRoot())).toEqual([]);
  });

  test("an expired entry fails", () => {
    const problems = validateQuarantine([{ ...valid, expires: "2026-12-18" }], "2026-12-19", fixtureRoot());
    expect(problems.join("\n")).toContain("expired on 2026-12-18");
  });

  test("an entry expiring today is still valid", () => {
    expect(validateQuarantine([{ ...valid, expires: "2026-12-19" }], "2026-12-19", fixtureRoot())).toEqual([]);
  });

  test("an expiry too far away fails", () => {
    expect(validateQuarantine([{ ...valid, expires: "2027-06-01" }], "2026-12-19", fixtureRoot()).join()).toContain("days away");
  });

  test("missing fields, bad dates, unknown files and names fail", () => {
    const root = fixtureRoot();
    expect(validateQuarantine([{ ...valid, owner: " " }], "2026-12-19", root).join()).toContain('"owner"');
    expect(validateQuarantine([{ ...valid, expires: "soon" }], "2026-12-19", root).join()).toContain("YYYY-MM-DD");
    expect(validateQuarantine([{ ...valid, file: "src/missing.test.ts" }], "2026-12-19", root).join()).toContain("does not exist");
    expect(validateQuarantine([{ ...valid, name: "other" }], "2026-12-19", root).join()).toContain('no test named "other"');
    expect(validateQuarantine(["x"], "2026-12-19", root).join()).toContain("not an object");
  });

  test("a duplicate entry fails", () => {
    expect(validateQuarantine([valid, valid], "2026-12-19", fixtureRoot()).join()).toContain("duplicate");
  });

  test("a wrong file shape is rejected", () => {
    expect(() => parseQuarantine({ entries: [] })).toThrow();
  });

  test("quarantinedTest refuses a name that is not listed", () => {
    expect(() => quarantinedTest("not listed anywhere", () => {})).toThrow("not listed");
  });
});
