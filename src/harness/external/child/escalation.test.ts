// The escalation rules of specification §6.2.
// AC31: a valid IN_PROGRESS report with no rule fired is continued by keryx.
// AC34: each rule alone escalates with exactly its reason and the child waits.
// AC35: after maxAutoTurns continued turns the next is escalated with
//       auto_turn_cap, auto_continued_turns and the totals.
// AC36 (rule half): a queued message replaces keryx's continue; every_turn
//       escalates every turn; a brief cannot switch a rule off.
// AC38 (rule half): a refused turn commit escalates with commit_refused.
// AC41: a turn ended by a denied action is continued by keryx naming the
//       action; the blockedTurns-th such turn in a row escalates as blocked.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MANAGED_CHILDREN_DEFAULTS, parseManagedChildrenConfig } from "../../../capability/external-agents";
import { validateBrief } from "./brief";
import type { ChildEnvelope, ChildReport, EnvelopeEscalation, EscalationReason } from "./contract";
import { checkChildContract, ESCALATION_REASONS } from "./contract";
import { finalizeEnvelope, type EnvelopeDraft } from "./envelope";
import { decideEscalation, effectiveMaxAutoTurns, type EscalationInput } from "./escalation";
import { validateChildMessage } from "./message";

const validateChildMessageAsKeryx = (message: unknown) => validateChildMessage(message, { origin: "keryx" });

const FIXTURES = path.join(import.meta.dir, "..", "..", "..", "gdskills", "contracts", "fixtures");
const report = (file: string): ChildReport => JSON.parse(readFileSync(path.join(FIXTURES, "child-report", file), "utf8")) as ChildReport;
const THRESHOLDS = MANAGED_CHILDREN_DEFAULTS.escalation;

/** A healthy turn: valid IN_PROGRESS report, work done, nothing odd. */
function draft(over: Partial<EnvelopeDraft> = {}, turn = 1): EnvelopeDraft {
  return {
    contract_version: "1.0.0",
    child: { name: "codex-1", run_id: "r", agent: "codex-cli", tier: "gated", branch: "keryx/child/s/codex-1" },
    turn,
    kind: "turn",
    report_valid: true,
    report: report("valid-in-progress.json"),
    measured: {
      duration_ms: 1000,
      tool_calls: 3,
      new_commits: 1,
      commit: "abc1234",
      commits_ahead: turn,
      files_changed: 2,
      dirty: false,
      permission_requests: 0,
      permission_denials: 0,
      cost_usd: 0.5,
    },
    signals: { no_change: false, consecutive_no_change: 0, repeated_report: false, acceptance_regressed: [], claims_mismatch: [], out_of_scope_paths: [] },
    timestamp_utc: "2026-12-07T10:00:00.000Z",
    ...over,
  };
}

const continued = (turn: number, over: Partial<EnvelopeDraft> = {}): ChildEnvelope =>
  finalizeEnvelope(draft(over, turn), { escalated: false, reasons: [], auto_continued_turns: turn - 1 });
const escalatedAt = (turn: number): ChildEnvelope =>
  finalizeEnvelope(draft({}, turn), { escalated: true, reasons: ["needs_context"], auto_continued_turns: 0 });

function decide(over: Partial<EscalationInput> = {}): ReturnType<typeof decideEscalation> {
  return decideEscalation({ envelope: draft(), previous: [], thresholds: THRESHOLDS, queued: false, commitRefused: false, ...over });
}

const invalidTurn = (): Partial<EnvelopeDraft> => ({ report_valid: false, report: null, report_errors: ["$.status: Missing required property"], raw_text: "done" });

describe("AC31: a healthy turn is continued by keryx", () => {
  test("valid IN_PROGRESS, no rule fired: not escalated, keryx's continue of origin keryx", () => {
    const decision = decide();
    expect(decision.escalation).toEqual({ escalated: false, reasons: [], auto_continued_turns: 0 });
    expect(decision.next).toEqual({
      action: "continue",
      message: { contract_version: "1.0.0", kind: "continue", body: "Your last report was received. Continue with your plan.", in_reply_to_turn: 1, origin: "keryx" },
    });
  });

  test("there is no turn limit: turn 500 of a healthy child is continued while the parent keeps hearing from it", () => {
    const previous = [escalatedAt(498), continued(499)];
    const decision = decide({ envelope: draft({}, 500), previous });
    expect(decision.escalation.escalated).toBe(false);
    expect(decision.next.action).toBe("continue");
  });
});

/** Each case is one rule firing alone on an otherwise healthy turn. */
const SINGLE_RULE_CASES: { reason: EscalationReason; input: () => Partial<EscalationInput> }[] = [
  { reason: "final", input: () => ({ envelope: draft({ report: report("valid-done.json") }) }) },
  { reason: "needs_context", input: () => ({ envelope: draft({ report: report("valid-needs-context.json") }) }) },
  { reason: "blocked", input: () => ({ envelope: draft({ report: report("valid-blocked.json") }) }) },
  {
    reason: "turn_failed",
    input: () => ({ envelope: draft({ kind: "failed", report_valid: false, report: null, report_errors: ["the turn ended without an answer (crash)"] }) }),
  },
  {
    reason: "turn_timeout",
    input: () => ({ envelope: draft({ kind: "timeout", report_valid: false, report: null, report_errors: ["the turn was killed at its time limit"] }) }),
  },
  {
    reason: "invalid_report",
    input: () => ({ envelope: draft(invalidTurn(), 2), previous: [continued(1, invalidTurn())] }),
  },
  {
    reason: "no_change",
    input: () => ({ envelope: draft({ signals: { ...draft().signals, no_change: true, consecutive_no_change: THRESHOLDS.noChangeTurns } }) }),
  },
  { reason: "repeated_report", input: () => ({ envelope: draft({ signals: { ...draft().signals, repeated_report: true } }) }) },
  { reason: "acceptance_regressed", input: () => ({ envelope: draft({ signals: { ...draft().signals, acceptance_regressed: ["AC1"] } }) }) },
  { reason: "claims_mismatch", input: () => ({ envelope: draft({ signals: { ...draft().signals, claims_mismatch: ["changed but not reported: a"] } }) }) },
  {
    reason: "commit_refused",
    input: () => ({
      commitRefused: true,
      envelope: draft({ measured: { ...draft().measured, new_commits: 0, commit: null, dirty: true } }),
    }),
  },
  { reason: "out_of_scope", input: () => ({ envelope: draft({ signals: { ...draft().signals, out_of_scope_paths: ["package.json"] } }) }) },
  {
    reason: "permission_denials",
    input: () => ({ envelope: draft({ measured: { ...draft().measured, permission_requests: 5, permission_denials: THRESHOLDS.permissionDenials } }) }),
  },
  {
    reason: "auto_turn_cap",
    input: () => ({
      envelope: draft({}, THRESHOLDS.maxAutoTurns + 1),
      previous: Array.from({ length: THRESHOLDS.maxAutoTurns }, (_, i) => continued(i + 1)),
    }),
  },
  { reason: "every_turn", input: () => ({ overrides: { every_turn: true } }) },
  {
    reason: "undelivered",
    input: () => ({
      envelope: draft({
        kind: "undelivered",
        report_valid: false,
        report: null,
        report_errors: ["the child ended with 2 queued message(s) not delivered"],
        measured: { ...draft().measured, undelivered: 2 },
      }),
    }),
  },
];

describe("AC34: each rule alone escalates with exactly its reason, and the child waits", () => {
  test("every reason of the envelope schema has a case", () => {
    expect(SINGLE_RULE_CASES.map((c) => c.reason).sort()).toEqual([...ESCALATION_REASONS].sort());
  });

  for (const c of SINGLE_RULE_CASES) {
    test(c.reason, async () => {
      const input = c.input();
      const decision = decide(input);
      expect(decision.escalation.escalated).toBe(true);
      expect(decision.escalation.reasons).toEqual([c.reason]);
      expect(decision.next).toEqual({ action: "wait" });
      const envelope = finalizeEnvelope(input.envelope ?? draft(), decision.escalation);
      const valid = await checkChildContract("child-envelope", envelope);
      expect(valid.ok ? [] : valid.errors).toEqual([]);
    });
  }

  test("just under a threshold nothing fires", () => {
    expect(decide({ envelope: draft({ signals: { ...draft().signals, no_change: true, consecutive_no_change: THRESHOLDS.noChangeTurns - 1 } }) }).escalation.escalated).toBe(false);
    expect(decide({ envelope: draft({ measured: { ...draft().measured, permission_denials: THRESHOLDS.permissionDenials - 1 } }) }).escalation.escalated).toBe(false);
  });

  test("several rules at once give every reason, in the order of the table", () => {
    const decision = decide({
      envelope: draft({ report: report("valid-done.json"), signals: { ...draft().signals, out_of_scope_paths: ["x"], repeated_report: true } }),
      overrides: { every_turn: true },
    });
    expect(decision.escalation.reasons).toEqual(["final", "repeated_report", "out_of_scope", "every_turn"]);
  });
});

describe("AC41: a turn ended by a denied action", () => {
  const blockedDraft = (turn: number): EnvelopeDraft =>
    draft(
      { kind: "blocked", report_valid: false, report: null, report_errors: ["the turn ended because an action was denied: Bash(rm -rf build)"] },
      turn,
    );
  const blockedContinued = (turn: number): ChildEnvelope =>
    finalizeEnvelope(blockedDraft(turn), { escalated: false, reasons: [], auto_continued_turns: turn - 1 });

  test("the first is continued by keryx, with a continue of origin keryx that names the action", async () => {
    const decision = decide({ envelope: blockedDraft(1), deniedAction: "Bash(rm -rf build)" });
    expect(decision.escalation).toEqual({ escalated: false, reasons: [], auto_continued_turns: 0 });
    expect(decision.next.action).toBe("continue");
    if (decision.next.action === "continue") {
      expect(decision.next.message).toMatchObject({ kind: "continue", origin: "keryx", in_reply_to_turn: 1 });
      expect(decision.next.message.body).toContain("this action was denied: Bash(rm -rf build)");
      expect((await validateChildMessageAsKeryx(decision.next.message)).ok).toBe(true);
    }
  });

  test("the blockedTurns-th in a row is escalated with blocked, and the child waits", () => {
    const decision = decide({ envelope: blockedDraft(2), previous: [blockedContinued(1)], deniedAction: "Bash(rm -rf build)" });
    expect(decision.escalation.reasons).toEqual(["blocked"]);
    expect(decision.next).toEqual({ action: "wait" });
  });

  test("a turn in between that was not blocked, or an escalation, starts the count again", () => {
    expect(decide({ envelope: blockedDraft(3), previous: [blockedContinued(1), continued(2)] }).escalation.escalated).toBe(false);
    const escalatedBlocked = finalizeEnvelope(blockedDraft(2), { escalated: true, reasons: ["blocked"], auto_continued_turns: 1 });
    expect(decide({ envelope: blockedDraft(3), previous: [blockedContinued(1), escalatedBlocked] }).escalation.escalated).toBe(false);
  });

  test("blockedTurns: 1 escalates the first; 3 continues two", () => {
    expect(decide({ envelope: blockedDraft(1), thresholds: { ...THRESHOLDS, blockedTurns: 1 } }).escalation.reasons).toEqual(["blocked"]);
    const three = { ...THRESHOLDS, blockedTurns: 3 };
    expect(decide({ envelope: blockedDraft(2), previous: [blockedContinued(1)], thresholds: three }).escalation.escalated).toBe(false);
    expect(decide({ envelope: blockedDraft(3), previous: [blockedContinued(1), blockedContinued(2)], thresholds: three }).escalation.reasons).toEqual(["blocked"]);
  });

  test("a queued message replaces keryx's continue after a denial too", () => {
    expect(decide({ envelope: blockedDraft(1), queued: true }).next).toEqual({ action: "send_queued" });
  });

  test("a report with status BLOCKED escalates at once, whatever the count", () => {
    expect(decide({ envelope: draft({ report: report("valid-blocked.json") }) }).escalation.reasons).toEqual(["blocked"]);
  });
});

describe("an invalid report is repaired first (§5.7)", () => {
  test("with repairs left and nothing else fired, keryx sends repair with the errors and does not escalate", () => {
    const decision = decide({ envelope: draft(invalidTurn(), 3) });
    expect(decision.escalation.escalated).toBe(false);
    expect(decision.next.action).toBe("repair");
    if (decision.next.action === "repair") {
      expect(decision.next.message).toMatchObject({ kind: "repair", origin: "keryx", in_reply_to_turn: 3 });
      expect(decision.next.message.body).toContain("$.status: Missing required property");
    }
  });

  test("repairAttempts bounds the repairs; 0 escalates at once", () => {
    const three = { ...THRESHOLDS, repairAttempts: 3 };
    const prev = [continued(1, invalidTurn()), continued(2, invalidTurn())];
    expect(decide({ envelope: draft(invalidTurn(), 3), previous: prev, thresholds: three }).next.action).toBe("repair");
    const after = [...prev, continued(3, invalidTurn())];
    expect(decide({ envelope: draft(invalidTurn(), 4), previous: after, thresholds: three }).escalation.reasons).toEqual(["invalid_report"]);
    expect(decide({ envelope: draft(invalidTurn()), thresholds: { ...THRESHOLDS, repairAttempts: 0 } }).escalation.reasons).toEqual(["invalid_report"]);
  });

  test("an escalation in between starts the repair count again", () => {
    const prev = [continued(1, invalidTurn()), finalizeEnvelope(draft(invalidTurn(), 2), { escalated: true, reasons: ["invalid_report"], auto_continued_turns: 1 })];
    expect(decide({ envelope: draft(invalidTurn(), 3), previous: prev }).next.action).toBe("repair");
  });

  test("another rule on an invalid turn escalates at once, without spending a repair", () => {
    const decision = decide({ envelope: draft({ ...invalidTurn(), signals: { ...draft().signals, out_of_scope_paths: ["x"] } }) });
    expect(decision.escalation.reasons).toEqual(["out_of_scope"]);
    expect(decision.next).toEqual({ action: "wait" });
  });

  test("every_turn waits for the repaired report", () => {
    expect(decide({ envelope: draft(invalidTurn()), overrides: { every_turn: true } }).next.action).toBe("repair");
  });
});

describe("AC35: the progress check after maxAutoTurns", () => {
  test("after maxAutoTurns continued turns the next is escalated with auto_turn_cap, the count and the totals", () => {
    const previous = [escalatedAt(1), ...Array.from({ length: 10 }, (_, i) => continued(i + 2, { measured: { ...draft().measured, new_commits: 1, files_changed: 2, duration_ms: 100, cost_usd: 0.25 } }))];
    const decision = decide({ envelope: draft({}, 12), previous });
    const expected: EnvelopeEscalation = {
      escalated: true,
      reasons: ["auto_turn_cap"],
      auto_continued_turns: 10,
      since_last_escalation: { new_commits: 10, files_changed: 20, duration_ms: 1000, cost_usd: 2.5 },
    };
    expect(decision.escalation).toEqual(expected);
  });

  test("one turn fewer is still continued, and says how many came before it", () => {
    const previous = Array.from({ length: 9 }, (_, i) => continued(i + 1));
    expect(decide({ envelope: draft({}, 10), previous }).escalation).toEqual({ escalated: false, reasons: [], auto_continued_turns: 9 });
  });

  test("the totals' cost is null when any continued turn had no cost", () => {
    const previous = [continued(1), continued(2, { measured: { ...draft().measured, cost_usd: null } })];
    const decision = decide({ envelope: draft({ report: report("valid-done.json") }, 3), previous });
    expect(decision.escalation.since_last_escalation?.cost_usd).toBeNull();
  });

  test("an escalation with nothing continued before it has zero totals", () => {
    expect(decide({ envelope: draft({ report: report("valid-done.json") }) }).escalation.since_last_escalation).toEqual({
      new_commits: 0,
      files_changed: 0,
      duration_ms: 0,
      cost_usd: 0,
    });
  });

  test("the brief can lower maxAutoTurns", () => {
    const previous = [continued(1), continued(2)];
    expect(decide({ envelope: draft({}, 3), previous, overrides: { max_auto_turns: 2 } }).escalation.reasons).toEqual(["auto_turn_cap"]);
  });
});

describe("AC36, rule half", () => {
  test("a queued parent or operator message is sent instead of keryx's continue", () => {
    const decision = decide({ queued: true });
    expect(decision.escalation.escalated).toBe(false);
    expect(decision.next).toEqual({ action: "send_queued" });
  });

  test("a queued message still runs after an escalation (§5.3 order of the queue)", () => {
    expect(decide({ queued: true, envelope: draft({ report: report("valid-done.json") }) }).next).toEqual({ action: "send_queued" });
  });

  test("a brief with every_turn escalates every turn, healthy or not", () => {
    for (let turn = 1; turn <= 3; turn += 1) {
      expect(decide({ envelope: draft({}, turn), overrides: { every_turn: true } }).escalation.reasons).toEqual(["every_turn"]);
    }
  });

  test("a brief cannot raise maxAutoTurns above the configured one", () => {
    const previous = Array.from({ length: 10 }, (_, i) => continued(i + 1));
    expect(decide({ envelope: draft({}, 11), previous, overrides: { max_auto_turns: 100 } }).escalation.reasons).toEqual(["auto_turn_cap"]);
    expect(effectiveMaxAutoTurns(THRESHOLDS, { max_auto_turns: 100 })).toBe(10);
    expect(effectiveMaxAutoTurns(THRESHOLDS, { max_auto_turns: 4 })).toBe(4);
  });

  test("every_turn: false does not suppress any rule", () => {
    expect(decide({ envelope: draft({ report: report("valid-done.json") }), overrides: { every_turn: false } }).escalation.reasons).toEqual(["final"]);
  });

  test("a brief that tries to switch a rule off does not validate", async () => {
    const brief = JSON.parse(readFileSync(path.join(FIXTURES, "child-task", "valid-minimal.json"), "utf8")) as Record<string, unknown>;
    const reporting = brief.reporting as Record<string, unknown>;
    for (const escalation of [{ max_auto_turns: 0 }, { max_auto_turns: 101 }, { no_change: false }, { rules: { final: false } }]) {
      const result = await validateBrief({ ...brief, reporting: { ...reporting, escalation } });
      expect(result.ok).toBe(false);
    }
  });

  test("the config cannot switch a rule off either: a zero threshold falls back to the default", () => {
    const parsed = parseManagedChildrenConfig({ escalation: { maxAutoTurns: 0, noChangeTurns: 0, permissionDenials: 0 } });
    expect(parsed.escalation).toEqual(THRESHOLDS);
  });
});
