// AC30: `measured` and `signals` are computed by keryx from injected facts —
// a turn with no changed file has `no_change` and raises
// `consecutive_no_change`; an identical report sets `repeated_report`; a
// changed path under `scope.paths_out` is in `out_of_scope_paths`; a file the
// report names that does not exist is in `claims_mismatch`.
// D-17: keryx makes the turn commit; `measured.commit` and `new_commits` come
// from it, and the report names no commits.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ChildEnvelope, ChildIdentity, ChildReport } from "./contract";
import {
  buildEnvelope,
  commitRefused,
  finalizeEnvelope,
  normalizePath,
  outOfScope,
  type BuildEnvelopeInput,
  type TurnFactsPort,
} from "./envelope";
import { checkChildContract } from "./contract";
import type { ReportResult } from "./report";

const FIXTURES = path.join(import.meta.dir, "..", "..", "..", "gdskills", "contracts", "fixtures", "child-report");
const load = (file: string): ChildReport => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8")) as ChildReport;
const CHILD: ChildIdentity = { name: "claude-1", run_id: "run-1", agent: "claude-cli", tier: "gated", branch: "keryx/child/ab12/claude-1" };

const SHA = "abc1234def5678abc1234def5678abc1234def56";

/** The in-progress fixture names src/cli.ts; these facts agree with it, and keryx committed the turn. */
function facts(over: Partial<TurnFactsPort["worktree"]> = {}, events: Partial<TurnFactsPort["events"]> = {}, existing = ["src/cli.ts"]): TurnFactsPort {
  return {
    worktree: { commit: { status: "made", sha: SHA }, commitsAhead: 1, changedPaths: ["src/cli.ts"], dirty: false, ...over },
    events: { durationMs: 1200, toolCalls: 4, permissionRequests: 1, permissionDenials: 0, costUsd: 0.05, ...events },
    pathExists: (p) => existing.includes(p),
  };
}
const IDLE: Partial<TurnFactsPort["worktree"]> = { commit: { status: "none" }, changedPaths: [] };

const valid = (report: ChildReport): ReportResult => ({ valid: true, report });
const NONE = { escalated: false, reasons: [], auto_continued_turns: 0 } as const;

function input(over: Partial<BuildEnvelopeInput> = {}): BuildEnvelopeInput {
  return {
    child: CHILD,
    turn: 1,
    outcome: { kind: "turn", report: valid(load("valid-in-progress.json")) },
    facts: facts(),
    previous: [],
    brief: {},
    startedBy: "brief",
    timestampUtc: "2026-12-07T10:00:00.000Z",
    ...over,
  };
}

/** Build, then record as continued, so it can be a `previous` of the next turn. */
function recorded(over: Partial<BuildEnvelopeInput> = {}): ChildEnvelope {
  return finalizeEnvelope(buildEnvelope(input(over)), NONE);
}

describe("measured", () => {
  test("comes from the facts, not from the report", () => {
    const draft = buildEnvelope(input({ facts: facts({ commitsAhead: 5, changedPaths: ["x", "./x", "y/"] }, { durationMs: 99.7, permissionDenials: 2 }) }));
    expect(draft.measured).toEqual({
      duration_ms: 99,
      tool_calls: 4,
      new_commits: 1,
      commit: SHA,
      commits_ahead: 5,
      files_changed: 2,
      dirty: false,
      permission_requests: 1,
      permission_denials: 2,
      cost_usd: 0.05,
    });
  });

  test("the turn commit (D-17): made gives its sha and one new commit; none, refused and skipped give null and 0", () => {
    for (const commit of [{ status: "none" }, { status: "refused", reason: "secret check: 1 finding" }, { status: "skipped" }] as const) {
      const dirty = commit.status !== "none";
      const draft = buildEnvelope(input({ facts: facts({ commit, dirty, ...(commit.status === "none" ? { changedPaths: [] } : {}) }) }));
      expect(draft.measured).toMatchObject({ new_commits: 0, commit: null, dirty });
    }
    expect(buildEnvelope(input({ facts: facts({ commit: { status: "made", sha: "ABC1234" } }) })).measured.commit).toBe("abc1234");
  });

  test("commitRefused is true only for a refused turn commit", () => {
    expect(commitRefused(facts({ commit: { status: "refused", reason: "git: index.lock exists" } }))).toBe(true);
    for (const commit of [{ status: "made", sha: SHA }, { status: "none" }, { status: "skipped" }] as const) expect(commitRefused(facts({ commit }))).toBe(false);
  });

  test("an unknown cost is null, never 0", () => {
    expect(buildEnvelope(input({ facts: facts({}, { costUsd: null }) })).measured.cost_usd).toBeNull();
    expect(buildEnvelope(input({ facts: facts({}, { costUsd: Number.NaN }) })).measured.cost_usd).toBeNull();
  });
});

describe("signals (AC30)", () => {
  test("a turn with no changed file has no_change and raises consecutive_no_change", () => {
    const idle = facts(IDLE);
    const report = valid({ ...load("valid-in-progress.json"), changed_files: [] });
    const first = recorded({ facts: idle, outcome: { kind: "turn", report } });
    expect(first.signals.no_change).toBe(true);
    expect(first.signals.consecutive_no_change).toBe(1);
    const second = buildEnvelope(input({ turn: 2, facts: idle, previous: [first], outcome: { kind: "turn", report } }));
    expect(second.signals.consecutive_no_change).toBe(2);
    const worked = buildEnvelope(input({ turn: 3, previous: [first, finalizeEnvelope(second, NONE)] }));
    expect(worked.signals).toMatchObject({ no_change: false, consecutive_no_change: 0 });
  });

  test("a changed file is a change even when its commit was refused", () => {
    const refused = facts({ commit: { status: "refused", reason: "secret" }, dirty: true });
    expect(buildEnvelope(input({ facts: refused })).signals.no_change).toBe(false);
  });

  test("a turn answering repair neither raises nor resets the no-change count", () => {
    const idle = facts(IDLE);
    const first = recorded({ facts: idle, outcome: { kind: "turn", report: { valid: false, errors: ["x"], rawText: "x" } } });
    const repaired = buildEnvelope(input({ turn: 2, facts: idle, previous: [first], startedBy: "repair" }));
    expect(repaired.signals).toMatchObject({ no_change: true, consecutive_no_change: 1 });
  });

  test("an identical report sets repeated_report; a changed summary, done or next does not", () => {
    const first = recorded();
    expect(first.signals.repeated_report).toBe(false);
    expect(buildEnvelope(input({ turn: 2, previous: [first] })).signals.repeated_report).toBe(true);
    const base = load("valid-in-progress.json");
    for (const changed of [{ summary: "Other" }, { done: ["Other"] }, { next: [] }]) {
      const draft = buildEnvelope(input({ turn: 2, previous: [first], outcome: { kind: "turn", report: valid({ ...base, ...changed }) } }));
      expect(draft.signals.repeated_report).toBe(false);
    }
  });

  test("repeated_report compares with the last valid report, across an invalid turn", () => {
    const first = recorded();
    const broken = recorded({ turn: 2, previous: [first], outcome: { kind: "turn", report: { valid: false, errors: ["x"], rawText: "x" } } });
    expect(buildEnvelope(input({ turn: 3, previous: [first, broken] })).signals.repeated_report).toBe(true);
  });

  test("a changed path listed in scope.paths_out appears in out_of_scope_paths; a directory covers what is under it", () => {
    const draft = buildEnvelope(
      input({
        brief: { scope: { paths_out: ["package.json", "src/secret/", "./docs"] } },
        facts: facts({ changedPaths: ["src/cli.ts", "package.json", "src/secret/key.ts", "docs/a/b.md", "src/secretive.ts", "package.json.bak"] }),
      }),
    );
    expect(draft.signals.out_of_scope_paths).toEqual(["package.json", "src/secret/key.ts", "docs/a/b.md"]);
  });

  test("a file the report names that does not exist appears in claims_mismatch", () => {
    const report = { ...load("valid-in-progress.json"), changed_files: [{ path: "src/cli.ts", change: "modified" as const }, { path: "src/ghost.ts", change: "added" as const }] };
    const draft = buildEnvelope(input({ outcome: { kind: "turn", report: valid(report) } }));
    expect(draft.signals.claims_mismatch).toEqual(["reported added but does not exist: src/ghost.ts"]);
  });

  test("claims_mismatch also names a deleted file still there and changes the report leaves out, and nothing about commits", () => {
    const report: ChildReport = { ...load("valid-in-progress.json"), changed_files: [{ path: "src/cli.ts", change: "deleted" }] };
    const draft = buildEnvelope(
      input({ outcome: { kind: "turn", report: valid(report) }, facts: facts({ changedPaths: ["src/cli.ts", "src/other.ts"] }) }),
    );
    expect(draft.signals.claims_mismatch).toEqual(["reported deleted but still exists: src/cli.ts", "changed but not reported: src/other.ts"]);
  });

  test("a report that agrees with the worktree has no mismatch", () => {
    expect(buildEnvelope(input()).signals.claims_mismatch).toEqual([]);
  });

  test("criteria worse than in the previous report are acceptance_regressed; not_applicable is no rank", () => {
    const base = load("valid-in-progress.json");
    const withAcceptance = (acceptance: ChildReport["acceptance"]): ReportResult => valid({ ...base, acceptance });
    const first = recorded({
      outcome: {
        kind: "turn",
        report: withAcceptance([
          { id: "AC1", status: "met" },
          { id: "AC2", status: "partial" },
          { id: "AC3", status: "not_started" },
          { id: "AC4", status: "not_applicable" },
          { id: "AC5", status: "met" },
        ]),
      },
    });
    const draft = buildEnvelope(
      input({
        turn: 2,
        previous: [first],
        outcome: {
          kind: "turn",
          report: withAcceptance([
            { id: "AC1", status: "partial" },
            { id: "AC2", status: "not_met" },
            { id: "AC3", status: "not_met" },
            { id: "AC4", status: "not_met" },
            { id: "AC5", status: "not_applicable" },
          ]),
        },
      }),
    );
    expect(draft.signals.acceptance_regressed).toEqual(["AC1", "AC2"]);
  });

  test("report-based signals are empty when the turn has no valid report", () => {
    const first = recorded();
    const draft = buildEnvelope(input({ turn: 2, previous: [first], outcome: { kind: "failed", failureClass: "crash" } }));
    expect(draft.signals).toMatchObject({ repeated_report: false, acceptance_regressed: [], claims_mismatch: [] });
  });
});

describe("report fields of the envelope", () => {
  test("a valid report is carried with report_valid true and no errors", () => {
    const draft = buildEnvelope(input());
    expect(draft).toMatchObject({ report_valid: true, report: load("valid-in-progress.json") });
    expect("report_errors" in draft).toBe(false);
    expect("raw_text" in draft).toBe(false);
  });

  test("an invalid report: report null, the errors, the raw text", () => {
    const draft = buildEnvelope(input({ outcome: { kind: "turn", report: { valid: false, errors: ["$.status: Missing required property"], rawText: "done!" } } }));
    expect(draft).toMatchObject({ report_valid: false, report: null, report_errors: ["$.status: Missing required property"], raw_text: "done!" });
  });

  test("each other kind says why there is no report", () => {
    expect(buildEnvelope(input({ outcome: { kind: "failed", failureClass: "auth", partialText: "half" } }))).toMatchObject({
      kind: "failed",
      report_errors: ["the turn ended without an answer (auth)"],
      raw_text: "half",
    });
    expect(buildEnvelope(input({ outcome: { kind: "timeout" } }))).toMatchObject({ kind: "timeout", report_errors: ["the turn was killed at its time limit"] });
    expect(buildEnvelope(input({ outcome: { kind: "blocked", detail: "Bash(bun test)" } }))).toMatchObject({
      kind: "blocked",
      report_errors: ["the turn ended because an action was denied: Bash(bun test)"],
    });
    const undelivered = buildEnvelope(input({ outcome: { kind: "undelivered", count: 2 } }));
    expect(undelivered).toMatchObject({ kind: "undelivered", measured: { undelivered: 2 } });
  });

  test("a blocked turn that still reported carries its report", () => {
    const report = load("valid-blocked.json");
    expect(buildEnvelope(input({ outcome: { kind: "blocked", detail: "x", report: valid(report) } }))).toMatchObject({ kind: "blocked", report_valid: true, report });
  });

  test("sanitize reaches free text and leaves enums, ids and shas alone", () => {
    const draft = buildEnvelope(input({ sanitize: (t) => t.toUpperCase() }));
    expect(draft.report?.summary).toBe("PARSED THE FLAG; THE WRITER IS NEXT.");
    expect(draft.report?.done).toEqual(["ADDED --DRY-RUN TO THE PARSER"]);
    expect(draft.report?.status).toBe("IN_PROGRESS");
    expect(draft.report?.acceptance[0]).toEqual({ id: "AC1", status: "partial", evidence: "SRC/CLI.TS:42" });
    expect(draft.report?.changed_files[0]?.change).toBe("modified");
    // Signals are computed from the original, so the uppercased path is not a mismatch.
    expect(draft.signals.claims_mismatch).toEqual([]);
  });
});

describe("every envelope the builder makes validates against the schema", () => {
  const outcomes: BuildEnvelopeInput["outcome"][] = [
    { kind: "turn", report: valid(load("valid-in-progress.json")) },
    { kind: "turn", report: valid(load("valid-done.json")) },
    { kind: "turn", report: { valid: false, errors: Array.from({ length: 40 }, (_, i) => `e${i} ${"x".repeat(500)}`), rawText: "y".repeat(9000) } },
    { kind: "failed", failureClass: "crash", partialText: "z".repeat(20_000) },
    { kind: "failed", failureClass: "crash" },
    { kind: "timeout", partialText: "" },
    { kind: "blocked", detail: "Bash" },
    { kind: "undelivered", count: 3 },
  ];
  for (const [i, outcome] of outcomes.entries()) {
    test(`${outcome.kind} #${i}`, async () => {
      const many = Array.from({ length: 80 }, (_, n) => `p${n}`);
      const draft = buildEnvelope(input({ outcome, brief: { scope: { paths_out: [""] } }, facts: facts({ changedPaths: many }) }));
      const envelope = finalizeEnvelope(draft, { escalated: true, reasons: ["final"], auto_continued_turns: 0 });
      const result = await checkChildContract("child-envelope", envelope);
      expect(result.ok ? [] : result.errors).toEqual([]);
    });
  }
});

describe("paths", () => {
  test("normalizePath gives one spelling", () => {
    expect(normalizePath("./a//b/")).toBe("a/b");
    expect(normalizePath("a\\b")).toBe("a/b");
    expect(normalizePath(".")).toBe("");
  });

  test("outOfScope with no paths_out is empty", () => {
    expect(outOfScope(["a", "b"], [])).toEqual([]);
  });
});
