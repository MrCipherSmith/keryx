import { expect, test } from "bun:test";
import { canShowExactApproval, liveShellLimits } from "../../remote-control/live-shell";
import { hubApprovalAnswerable, hubApprovalKindEligible } from "./approval-policy";
import * as transport from "./live-shell-share";

test("approval eligibility accepts one exact plain summary and refuses every other shape", () => {
  expect(hubApprovalAnswerable("echo one\nsecond line\tTabbed")).toBe(true);
  expect(hubApprovalAnswerable("echo one", { alwaysAsk: false, untrustedOrigin: false })).toBe(true);
  expect(hubApprovalAnswerable("")).toBe(false);
  expect(hubApprovalAnswerable("  \n ")).toBe(false);
  expect(hubApprovalAnswerable("x".repeat(liveShellLimits.approvalSummaryBytes + 1))).toBe(false);
  expect(hubApprovalAnswerable("x".repeat(liveShellLimits.approvalSummaryBytes))).toBe(true);
  expect(hubApprovalAnswerable("echo \u0007bell")).toBe(false);
  expect(hubApprovalAnswerable("echo \u202eflipped")).toBe(false);
  expect(hubApprovalAnswerable("-----BEGIN PRIVATE KEY-----")).toBe(false);
  expect(hubApprovalAnswerable("curl -H 'Authorization: Bearer " + "ghp_" + "a1B".repeat(12) + "'")).toBe(false);
  expect(hubApprovalAnswerable("echo one", { alwaysAsk: true })).toBe(false);
  expect(hubApprovalAnswerable("echo one", { untrustedOrigin: true })).toBe(false);
});

test("approval kinds: a floor refuses both, the shell-only floors refuse a shell command and not a patch", () => {
  expect(hubApprovalKindEligible("patch", {})).toBe(true);
  expect(hubApprovalKindEligible("shell", {})).toBe(true);
  const none = { destructive: false, credentials: false, publishLease: false, humanConfirmation: false, hcLaunch: false, foreignRoot: false };
  expect(hubApprovalKindEligible("patch", none)).toBe(true);
  expect(hubApprovalKindEligible("shell", none)).toBe(true);
  for (const floor of ["destructive", "credentials", "publishLease"] as const) {
    expect({ floor, patch: hubApprovalKindEligible("patch", { ...none, [floor]: true }) }).toEqual({ floor, patch: false });
    expect({ floor, shell: hubApprovalKindEligible("shell", { ...none, [floor]: true }) }).toEqual({ floor, shell: false });
  }
  for (const floor of ["humanConfirmation", "hcLaunch", "foreignRoot"] as const) {
    expect({ floor, patch: hubApprovalKindEligible("patch", { ...none, [floor]: true }) }).toEqual({ floor, patch: true });
    expect({ floor, shell: hubApprovalKindEligible("shell", { ...none, [floor]: true }) }).toEqual({ floor, shell: false });
  }
});

test("a carriage return is not plain text: the machine and the Hub's own rule agree on it", () => {
  const crlf = "echo one\r\necho two";
  expect(hubApprovalAnswerable(crlf)).toBe(false);
  expect(hubApprovalAnswerable("echo one\rrm -rf x")).toBe(false);
  expect(hubApprovalAnswerable("echo one\ntwo")).toBe(true);
  for (const summary of [crlf, "echo one\rrm -rf x", "echo one\ntwo\tx", "echo \u202eflipped"]) {
    expect({ summary, answerable: hubApprovalAnswerable(summary) }).toEqual({ summary, answerable: canShowExactApproval(summary) });
  }
});

test("the transport module still exports the policy for its importers", () => {
  expect(transport.hubApprovalAnswerable).toBe(hubApprovalAnswerable);
  expect(transport.hubApprovalKindEligible).toBe(hubApprovalKindEligible);
});
