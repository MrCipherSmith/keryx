import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DeskRun } from "./desk-run-types";
import { buildFindingsLedger, ledgerAttempts, readFindingsLedger, type LedgerRoundInput } from "./findings-ledger";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), BASE = "f".repeat(40);
const finding = (id: string, severity: string, extra: Record<string, unknown> = {}) =>
  ({ id, reviewer: "review-logic", severity, problem: `problem of ${id}`, file: "src/a.ts", line: 7, ...extra });
const round = (number: number, headSha: string, findings: unknown, extra: Partial<LedgerRoundInput> = {}): LedgerRoundInput =>
  ({ round: number, attemptId: `run-${number}`, headSha, findings, research: undefined, roundRecord: undefined, ...extra });
const dispositions = (given: Record<string, string>) => ({ dispatch: { priorDispositions: given } });
const fixHunks = (...ids: string[]) => ({ fixHunks: [{ file: "src/a.ts", startLine: 1, endLine: 2, findingIds: ids }] });
const statuses = (ledger: ReturnType<typeof buildFindingsLedger>) => Object.fromEntries(ledger!.findings.map((f) => [`${f.round}:${f.id}`, `${f.status}/${f.check}@${f.statusRound}`]));

describe("buildFindingsLedger", () => {
  test("one round: its findings as the verdict classifies them, still-open ones first by severity", () => {
    const ledger = buildFindingsLedger([round(1, A, [
      finding("F-3", "minor"),
      finding("F-1", "major"),
      finding("F-2", "minor", { verification: { verdict: "refuted" } }),
      finding("F-4", "info", { disposition: { state: "fixed" } }),
      finding("F-5", "minor", { disposition: { state: "dismissed-incorrect" } }),
    ])])!;
    expect(ledger.findings.map((f) => `${f.id}:${f.status}`)).toEqual(["F-1:open", "F-3:open", "F-4:closed", "F-2:refuted", "F-5:dismissed"]);
    expect(ledger).toMatchObject({ headSha: A, open: { blocker: 0, major: 1, minor: 1, info: 0 }, fixed: 1, dropped: 2 });
    expect(ledger.rounds).toEqual([{ number: 1, attemptId: "run-1", headSha: A, found: 5, rechecked: 0, unmatched: 0 }]);
    expect(ledger.findings[0]).toMatchObject({ key: "r1:1:F-1", round: 1, statusRound: 1, check: "found", location: "src/a.ts:7", problem: "problem of F-1" });
  });

  test("an update round closes what it re-checked, carries the rest and adds its own findings", () => {
    const ledger = buildFindingsLedger([
      round(2, B, [finding("N-1", "major")], { research: dispositions({ "F-1": "closed", "F-2": "open", "F-3": "open", "F-4": "partial" }), roundRecord: fixHunks("F-1", "F-2") }),
      round(1, A, [finding("F-1", "major"), finding("F-2", "minor"), finding("F-3", "minor"), finding("F-4", "minor"), finding("F-5", "info")]),
    ])!;
    expect(statuses(ledger)).toEqual({
      "2:N-1": "open/found@2",
      "1:F-2": "open/rechecked@2",   // on a fix hunk, and still there
      "1:F-3": "open/carried@1",     // named as open, never re-read
      "1:F-4": "partial/rechecked@2", // no fix hunk recorded, but a verdict only a re-check gives
      "1:F-5": "open/carried@1",     // not mentioned at all
      "1:F-1": "closed/rechecked@2",
    });
    expect(ledger).toMatchObject({ headSha: B, open: { blocker: 0, major: 1, minor: 3, info: 1 }, fixed: 1, dropped: 0 });
    expect(ledger.rounds.map((r) => [r.number, r.found, r.rechecked, r.unmatched])).toEqual([[1, 5, 0, 0], [2, 1, 3, 0]]);
  });

  test("a carried `open` never reopens a finding that was dismissed or closed in between", () => {
    const ledger = buildFindingsLedger([
      round(1, A, [finding("F-1", "minor", { disposition: { state: "dismissed-incorrect" } }), finding("F-2", "minor", { disposition: { state: "fixed" } })]),
      round(2, B, [], { research: dispositions({ "F-1": "open", "F-2": "open" }) }),
    ])!;
    expect(statuses(ledger)).toEqual({ "1:F-2": "closed/carried@1", "1:F-1": "dismissed/carried@1" });
  });

  test("three rounds: a status set in round 2 holds through round 3, a regression is said, ids that repeat stay apart", () => {
    const ledger = buildFindingsLedger([
      round(1, A, [finding("F-1", "major"), finding("F-2", "minor")]),
      round(2, B, [finding("F-1", "minor")], { research: dispositions({ "F-1": "closed", "F-2": "closed" }), roundRecord: fixHunks("F-1", "F-2") }),
      round(3, C, [], { research: dispositions({ "F-1": "closed", "F-2": "regressed", "X-9": "closed" }), roundRecord: fixHunks("F-1") }),
    ])!;
    expect(statuses(ledger)).toEqual({
      "1:F-2": "regressed/rechecked@3",
      "1:F-1": "closed/carried@2",   // round 3 answered the newest F-1, which is round 2's
      "2:F-1": "closed/rechecked@3",
    });
    expect(ledger.rounds[2]).toMatchObject({ number: 3, rechecked: 2, unmatched: 1 });
    expect(new Set(ledger.findings.map((f) => f.key)).size).toBe(3);
  });

  test("a round with no readable findings list is left out; none at all gives no ledger", () => {
    expect(buildFindingsLedger([])).toBeUndefined();
    expect(buildFindingsLedger([round(1, A, undefined), round(2, B, { not: "a list" })])).toBeUndefined();
    const ledger = buildFindingsLedger([round(1, A, undefined), round(2, B, [finding("N-1", "minor"), "not a finding", null])])!;
    expect(ledger.rounds.map((r) => r.number)).toEqual([2]);
    expect(ledger.findings.map((f) => f.id)).toEqual(["N-1"]);
  });

  test("a long problem statement is cut, and a finding without one says so", () => {
    const ledger = buildFindingsLedger([round(1, A, [finding("F-1", "minor", { problem: `first line\n${"x".repeat(600)}` }), { id: "F-2", severity: "weird" }])])!;
    const [long, bare] = [ledger.findings.find((f) => f.id === "F-1")!, ledger.findings.find((f) => f.id === "F-2")!];
    expect(long.problem.length).toBe(400);
    expect(long.problem.startsWith("first line x")).toBe(true);
    expect(bare).toMatchObject({ severity: "info", problem: "(no problem statement)", reviewer: "review-orchestrator" });
    expect(bare.location).toBeUndefined();
  });
});

const run = (id: string, over: Partial<DeskRun> = {}): DeskRun => ({
  id, source: "session", scope: "pr", baseSha: BASE, headSha: A, state: "completed", phase: "Done", reason: "",
  createdAt: "2026-12-09T00:00:00Z", startedAt: null, finishedAt: null,
  result: { reviewed: { baseSha: BASE, headSha: A }, verdict: null, coverage: "complete", findings: { blocker: 0, major: 0, minor: 0, info: 0 }, report: "r" },
  ...over,
} as DeskRun);

describe("ledgerAttempts", () => {
  test("one attempt per round: completed before partial, never an import, an archived or deleted one, or one with no result", () => {
    const runs = [
      run("r2-partial", { round: 2, headSha: B, state: "partial" }),
      run("r2-done", { round: 2, headSha: B }),
      run("r2-older", { round: 2, headSha: B }),
      run("imported", { round: 2, source: "existing" }),
      run("r1-archived", { round: 1, decision: { action: "archive", reason: "x", at: "t" } as NonNullable<DeskRun["decision"]> }),
      run("r1-failed", { round: 1, state: "failed", result: null }),
      run("r1-partial", { round: 1, state: "partial" }),
    ];
    expect(ledgerAttempts(runs).map(({ round, run: r }) => [round, r.id])).toEqual([[1, "r1-partial"], [2, "r2-done"]]);
  });

  test("attempts the store has not placed in a round are rounds by range, in the order the ranges were reviewed", () => {
    const runs = [run("new", { headSha: B }), run("old-retry"), run("old", { state: "partial" })];
    expect(ledgerAttempts(runs).map(({ round, run: r }) => [round, r.id])).toEqual([[1, "old-retry"], [2, "new"]]);
  });
});

describe("readFindingsLedger", () => {
  let root = "";
  beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "keryx-ledger-")); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });
  const pkg = (id: string, files: Record<string, unknown>): void => {
    mkdirSync(path.join(root, id, "package"), { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(root, id, "package", name), typeof content === "string" ? content : JSON.stringify(content));
  };

  test("reads each round from its attempt's stored package; an unreadable round is left out", async () => {
    pkg("one", { "findings.json": [finding("F-1", "major"), finding("F-2", "minor")] });
    pkg("two", { "findings.json": [finding("N-1", "minor")], "research.json": dispositions({ "F-1": "closed" }), "round.json": fixHunks("F-1") });
    pkg("three", { "findings.json": "{ not json" });
    const runs = [run("three", { round: 3, headSha: C }), run("two", { round: 2, headSha: B, result: { ...run("x").result!, reviewed: { baseSha: A, headSha: B } } }), run("one", { round: 1 })];
    const ledger = (await readFindingsLedger(runs, (id) => path.join(root, id)))!;
    expect(ledger.headSha).toBe(B);
    expect(ledger.rounds.map((r) => [r.number, r.attemptId])).toEqual([[1, "one"], [2, "two"]]);
    expect(statuses(ledger)).toEqual({ "2:N-1": "open/found@2", "1:F-2": "open/carried@1", "1:F-1": "closed/rechecked@2" });
    expect(await readFindingsLedger([run("missing", { round: 1 })], (id) => path.join(root, id))).toBeUndefined();
  });
});
