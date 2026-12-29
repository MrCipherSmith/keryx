import { expect, test } from "bun:test";
import {
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  PERMISSION_MODES,
  resolveApprovalDecision,
  resolveQuestionAnswerer,
  type ApprovalGateDecision,
  type ApprovalGateInput,
  type GatedToolRisk,
} from "./permission-mode";

/** Every flag off unless a case sets it; `publishLease` and `hcAgentLaunch` stay omitted. */
function decide(over: Partial<ApprovalGateInput> & Pick<ApprovalGateInput, "mode" | "risk">): ApprovalGateDecision {
  return resolveApprovalDecision({ destructive: false, credentials: false, sacReviewConfirmation: false, readOnly: false, ...over });
}

test("default mode is ask, unchanged current behavior for anyone who never opts in", () => {
  expect(DEFAULT_PERMISSION_MODE).toBe("ask");
});

test("isPermissionMode accepts only the three closed names", () => {
  for (const m of PERMISSION_MODES) {
    expect(isPermissionMode(m)).toBe(true);
  }
  expect(isPermissionMode("yolo")).toBe(false);
  expect(isPermissionMode("")).toBe(false);
});

test("read always auto-approves regardless of mode", () => {
  for (const mode of PERMISSION_MODES) {
    expect(decide({ mode, risk: "read" })).toBe("auto");
    expect(decide({ mode, risk: "read", destructive: true, credentials: true, sacReviewConfirmation: true })).toBe("auto");
  }
});

test("credentials is a hard floor no mode lifts, including auto", () => {
  for (const mode of PERMISSION_MODES) {
    for (const risk of ["shell", "destructive", "delegate", "write"] as const) {
      expect(decide({ mode, risk, credentials: true })).toBe("ask");
    }
  }
});

test("sacReviewConfirmation is a hard floor no mode lifts, including auto", () => {
  for (const mode of PERMISSION_MODES) {
    for (const risk of ["shell", "destructive", "delegate", "write"] as const) {
      expect(decide({ mode, risk, sacReviewConfirmation: true })).toBe("ask");
    }
  }
});

test("ask mode always asks for non-read actions, even benign ones", () => {
  expect(decide({ mode: "ask", risk: "shell" })).toBe("ask");
  expect(decide({ mode: "ask", risk: "delegate" })).toBe("ask");
});

test("trust mode auto-approves a benign shell command", () => {
  expect(decide({ mode: "trust", risk: "shell" })).toBe("auto");
});

test("trust mode still asks for a destructive command", () => {
  expect(decide({ mode: "trust", risk: "shell", destructive: true })).toBe("ask");
});

test("a command that loses work asks in trust and runs in auto", () => {
  expect(decide({ mode: "trust", risk: "shell", losesWork: true })).toBe("ask");
  expect(decide({ mode: "auto", risk: "shell", losesWork: true })).toBe("auto");
});

test("trust mode still asks when the tool's own static risk is destructive", () => {
  expect(decide({ mode: "trust", risk: "destructive" })).toBe("ask");
});

test("trust mode auto-approves a general delegate spawn that isn't flagged destructive", () => {
  expect(decide({ mode: "trust", risk: "delegate" })).toBe("auto");
});

test("auto mode bypasses the prompt even for a destructive command", () => {
  expect(decide({ mode: "auto", risk: "shell", destructive: true })).toBe("auto");
  expect(decide({ mode: "auto", risk: "destructive" })).toBe("auto");
});

test("ADR-0010: write behaves exactly like shell under every mode — ask/trust/auto, benign and destructive", () => {
  expect(decide({ mode: "ask", risk: "write" })).toBe("ask");
  expect(decide({ mode: "trust", risk: "write" })).toBe("auto");
  expect(decide({ mode: "trust", risk: "write", destructive: true })).toBe("ask");
  expect(decide({ mode: "auto", risk: "write", destructive: true })).toBe("auto");
  expect(decide({ mode: "auto", risk: "write", credentials: true })).toBe("ask");
});

// --- readOnly ("/plan") — orthogonal axis, gate-level hard floor ----------

const NON_READ_RISKS: readonly GatedToolRisk[] = ["shell", "destructive", "delegate", "write"];

test("readOnly denies every non-read risk under every mode, including previously-auto-approving trust/auto combos", () => {
  for (const mode of PERMISSION_MODES) {
    for (const risk of NON_READ_RISKS) {
      const decision = decide({ mode, risk, readOnly: true });
      expect(decision).toBe("deny");
    }
  }
});

test("readOnly denies even a destructive/credentials-flagged action (deny wins over ask/auto either way)", () => {
  for (const mode of PERMISSION_MODES) {
    for (const risk of NON_READ_RISKS) {
      expect(decide({ mode, risk, destructive: true, credentials: true, sacReviewConfirmation: true, readOnly: true })).toBe("deny");
    }
  }
});

test("readOnly still auto-approves read risk", () => {
  for (const mode of PERMISSION_MODES) {
    expect(decide({ mode, risk: "read", readOnly: true })).toBe("auto");
  }
});

// --- publishLease (specification §4.4, flow 275 T5) — a third hard floor,
// alongside credentials/sacReviewConfirmation, that never denies on its own.

test("publishLease is a hard floor no mode lifts, including auto — never denies on its own", () => {
  for (const mode of PERMISSION_MODES) {
    for (const risk of ["shell", "destructive", "delegate", "write"] as const) {
      expect(decide({ mode, risk, publishLease: true })).toBe("ask");
    }
  }
});

test("publishLease: false (or omitted) does not change anything — trust/auto still auto-approve a benign action", () => {
  expect(decide({ mode: "trust", risk: "shell", publishLease: false })).toBe("auto");
  expect(decide({ mode: "auto", risk: "shell" })).toBe("auto");
});

test("readOnly still denies even when publishLease is also set (deny wins)", () => {
  expect(decide({ mode: "auto", risk: "shell", readOnly: true, publishLease: true })).toBe("deny");
});

test("resolveQuestionAnswerer: only auto hands a question to the model; trust is about actions, not judgement", () => {
  expect(PERMISSION_MODES.map((mode) => [mode, resolveQuestionAnswerer(mode)])).toEqual([
    ["ask", "human"],
    ["trust", "human"],
    ["auto", "model"],
  ]);
});

// --- hcAgentLaunch (flow 486 AC4): an escalating floor like publishLease.

test("hcAgentLaunch is a hard floor no mode lifts, including auto and trust, and never denies on its own", () => {
  for (const mode of PERMISSION_MODES) {
    for (const risk of ["shell", "destructive"] as const) {
      expect(decide({ mode, risk, hcAgentLaunch: true })).toBe("ask");
    }
  }
});

test("hcAgentLaunch false or omitted changes nothing; readOnly still denies", () => {
  expect(decide({ mode: "auto", risk: "shell", hcAgentLaunch: false })).toBe("auto");
  expect(decide({ mode: "trust", risk: "shell" })).toBe("auto");
  expect(decide({ mode: "auto", risk: "shell", readOnly: true, hcAgentLaunch: true })).toBe("deny");
});
