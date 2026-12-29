// Flow 426 AC5: every approval prompt carries one cause line from a closed set.

import { expect, test } from "bun:test";
import {
  APPROVAL_CAUSES,
  approvalCauseLine,
  causeOfMeta,
  classifyApprovalCause,
  type ApprovalCause,
} from "./approval-cause";
import { resolveApprovalDecision } from "./permission-mode";
import { describeApprovalForTopic } from "../remote/shell-bridge";

test.each<[string, Parameters<typeof classifyApprovalCause>[0], ApprovalCause]>([
  ["destructive", { destructive: true }, "destructive"],
  ["destructive ahead of every other flag", { destructive: true, credentials: true, untrusted: true, shell: true }, "destructive"],
  ["destructive over hc launch", { destructive: true, hcLaunch: true }, "destructive"],
  ["credentials", { credentials: true }, "credentials"],
  ["human confirmation", { confirmation: true }, "credentials"],
  ["credentials over publish lease and hook", { credentials: true, publishLease: true, hookAsk: true }, "credentials"],
  ["credentials over hc launch", { credentials: true, hcLaunch: true }, "credentials"],
  ["confirmation over hc launch", { confirmation: true, hcLaunch: true }, "credentials"],
  ["publish lease", { publishLease: true }, "publish"],
  ["publish over hook and untrusted", { publishLease: true, hookAsk: true, untrusted: true }, "publish"],
  ["publish over hc launch", { publishLease: true, hcLaunch: true }, "publish"],
  ["hc launch (flow 486)", { hcLaunch: true }, "hc-launch"],
  ["hc launch over hook", { hcLaunch: true, hookAsk: true }, "hc-launch"],
  ["hook asked", { hookAsk: true }, "hook-ask"],
  ["hook over untrusted shell", { hookAsk: true, untrusted: true, shell: true }, "hook-ask"],
  ["untrusted, shell unset", { untrusted: true }, "untrusted-content"],
  ["untrusted, not a shell call", { untrusted: true, shell: false }, "untrusted-content"],
  ["untrusted shell command outside the table", { untrusted: true, shell: true }, "not-in-routine-list"],
  ["loses work", { losesWork: true, shell: true }, "loses-work"],
  ["untrusted over loses work", { losesWork: true, untrusted: true, shell: true }, "not-in-routine-list"],
  ["no flags", {}, "mode-ask"],
  ["plain shell call", { shell: true }, "mode-ask"],
])("AC5 classify: %s", (_case, flags, cause) => {
  expect(classifyApprovalCause(flags)).toBe(cause);
});


test("AC5: each cause has one short line starting with why:", () => {
  const lines = APPROVAL_CAUSES.map((cause) => approvalCauseLine(cause));
  expect(new Set(lines).size).toBe(APPROVAL_CAUSES.length);
  for (const line of lines) {
    expect(line.startsWith("why: ")).toBe(true);
    expect(line.includes("\n")).toBe(false);
    expect(line.length).toBeLessThan(110);
  }
});

test("the destructive line does not claim more than auto mode keeps", () => {
  expect(resolveApprovalDecision({ mode: "auto", risk: "shell", destructive: true, credentials: false, sacReviewConfirmation: false, readOnly: false })).toBe("auto");
  expect(approvalCauseLine("destructive")).toBe("why: destructive command — only auto mode runs it without asking");
});

test("AC5: causeOfMeta prefers the cause the agent set and falls back to the flags", () => {
  const base = { fingerprint: "f", destructive: false };
  expect(causeOfMeta("shell_exec", { ...base, cause: "publish" })).toBe("publish");
  expect(causeOfMeta("shell_exec", { ...base, destructive: true })).toBe("destructive");
  expect(causeOfMeta("shell_exec", { ...base, untrustedOrigin: true })).toBe("not-in-routine-list");
  expect(causeOfMeta("web_fetch", { ...base, untrustedOrigin: true })).toBe("untrusted-content");
  expect(causeOfMeta("apply_patch", { ...base, alwaysAsk: true })).toBe("credentials");
  expect(causeOfMeta("shell_exec", { ...base, losesWork: true })).toBe("loses-work");
  expect(causeOfMeta("shell_exec", undefined)).toBe("mode-ask");
});

test("AC5: the Telegram relay of the prompt carries the same cause line", () => {
  for (const cause of APPROVAL_CAUSES as readonly ApprovalCause[]) {
    const text = describeApprovalForTopic("shell_exec", JSON.stringify({ command: "keryx flow status" }), {
      destructive: cause === "destructive",
      credentials: cause === "credentials",
      untrustedOrigin: cause === "untrusted-content" || cause === "not-in-routine-list",
      cause,
    });
    expect(text).toContain(approvalCauseLine(cause));
  }
});

test("flow 486 hc-launch: causeOfMeta and the line name the launched agent", () => {
  const meta = { fingerprint: "fp", destructive: false, hcLaunch: "claude" };
  expect(causeOfMeta("shell_exec", meta)).toBe("hc-launch");
  expect(approvalCauseLine("hc-launch", "claude")).toContain("claude");
  expect(approvalCauseLine("hc-launch", "claude")).toContain("outside keryx's limits");
  expect(approvalCauseLine("hc-launch")).toContain("another agent outside keryx's limits");
});

test("the Telegram relay names the agent an hc run starts", () => {
  const text = describeApprovalForTopic("shell_exec", JSON.stringify({ command: "hc run --bg claude x" }), {
    cause: "hc-launch",
    hcLaunch: "claude",
  });
  expect(text).toContain(approvalCauseLine("hc-launch", "claude"));
  expect(text).toContain("starts claude as another agent");
});
