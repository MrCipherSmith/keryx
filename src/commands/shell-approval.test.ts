import { expect, test } from "bun:test";
import type { ApprovalMeta } from "./agent";
import { evaluateShellApproval, formatShellApprovalHints, rememberExactShellGrant } from "./shell-approval";

const cleanIo = {
  loadAudit: () => ({ permissions: { allow: ["git status"] }, rejected: [] as const }),
  fingerprint: () => "start",
};

test("evaluateShellApproval auto-approves a matching allowlist entry", () => {
  const sessionAllow = new Set<string>();
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "git status" }),
    sessionAllow,
    fingerprintAtStart: "start",
    io: cleanIo,
  });
  expect(ev.autoApprove).toBe(true);
  expect(ev.command).toBe("git status");
  expect(sessionAllow.has("git status")).toBe(true);
  expect(ev.publishLease).toBe(false);
});

// Each flag is its own operand of `autoApprove`; `cleanIo` allowlists "git status", which would otherwise auto-approve.
test.each<[string, Partial<ApprovalMeta>, Record<string, unknown>, RegExp]>([
  ["destructive commands", { destructive: true }, { destructive: true }, /destructive/],
  ["credential-touching commands", { destructive: false, credentials: true }, { credentials: true }, /credentials/],
  ["a command a git-publish lease applies to", { destructive: false, publishLease: true }, { publishLease: true }, /publish/],
  ["a command of untrusted origin", { destructive: false, untrustedOrigin: true }, { untrustedOrigin: true }, /untrusted external content/],
  ["a subagent's command in a linked project", { destructive: false, foreignRoot: "/work/backend", subagent: true }, { foreignRoot: "/work/backend" }, /in \/work\/backend \(a linked project\)/],
])("no saved or session rule auto-approves %s", (_label, meta, echoed, hint) => {
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "git status" }),
    meta: { fingerprint: "fp", destructive: false, ...meta },
    sessionAllow: new Set(["git status"]),
    fingerprintAtStart: "start",
    io: cleanIo,
  });
  expect(ev.autoApprove).toBe(false);
  expect(ev).toMatchObject(echoed);
  expect(formatShellApprovalHints(ev).join(" ")).toMatch(hint);
});

// Flow 275 F1 (specification §4.4): "The prompt names the lease, its holder
// and its reason." `ApprovalMeta.publishLeaseDetail` must reach the readline
// hint line, not just `ShellApprovalEval.publishLease`'s boolean.
test("evaluateShellApproval carries publishLeaseDetail through, and the readline hint names the holder and reason", () => {
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "git push origin main" }),
    meta: {
      fingerprint: "fp",
      destructive: false,
      publishLease: true,
      publishLeaseDetail: 'held by @alice — "cutting the release"',
    },
    sessionAllow: new Set(),
    fingerprintAtStart: "start",
    io: cleanIo,
  });
  expect(ev.publishLeaseDetail).toBe('held by @alice — "cutting the release"');
  const hints = formatShellApprovalHints(ev).join(" ");
  expect(hints).toContain("@alice");
  expect(hints).toContain("cutting the release");
});

test("evaluateShellApproval falls back to the generic hint when publishLeaseDetail is absent", () => {
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "git push origin main" }),
    meta: { fingerprint: "fp", destructive: false, publishLease: true },
    sessionAllow: new Set(),
    fingerprintAtStart: "start",
    io: cleanIo,
  });
  expect(ev.publishLeaseDetail).toBeUndefined();
  expect(formatShellApprovalHints(ev).join(" ")).toMatch(/a peer's git-publish lease applies/);
});

test("rememberExactShellGrant refuses to remember anything while publishLease is set", () => {
  const sessionAllow = new Set<string>();
  const stored = rememberExactShellGrant("git push origin main", sessionAllow, { publishLease: true });
  expect(stored).toBe("");
  expect(sessionAllow.size).toBe(0);
});

test("evaluateShellApproval reports tamper but still auto-approves a matching grant", () => {
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "git status" }),
    sessionAllow: new Set(),
    fingerprintAtStart: "old",
    io: { ...cleanIo, fingerprint: () => "new" },
  });
  expect(ev.tampered).toBe(true);
  expect(ev.autoApprove).toBe(true);
});

// --- security review of PR #661: `flow confirm` shares SAC's never-remember floor ---

test("review #661: a `keryx flow *` session pattern auto-approves `flow status` but never `flow confirm`", () => {
  const io = { loadAudit: () => ({ permissions: { allow: [] as string[] }, rejected: [] as const }), fingerprint: () => "start" };
  const control = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "keryx flow status 299" }),
    sessionAllow: new Set(["keryx flow *"]),
    fingerprintAtStart: "start",
    io,
  });
  expect(control.autoApprove).toBe(true);
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "keryx flow confirm 299" }),
    sessionAllow: new Set(["keryx flow *"]),
    fingerprintAtStart: "start",
    io,
  });
  expect(ev.sacReviewConfirmation).toBe(true);
  expect(ev.autoApprove).toBe(false);
  expect(formatShellApprovalHints(ev).join(" ")).toContain("will not be remembered");
});

test("review #661: an exact remembered grant for `keryx flow confirm 299` does not auto-approve it", () => {
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "keryx flow confirm 299" }),
    sessionAllow: new Set(),
    fingerprintAtStart: "start",
    io: { loadAudit: () => ({ permissions: { allow: ["keryx flow confirm 299"] }, rejected: [] as const }), fingerprint: () => "start" },
  });
  expect(ev.autoApprove).toBe(false);
});

test("review #661: `flow confirm` is never offered or stored as an 'always' grant", async () => {
  const { suggestShellPatterns, validateShellPattern } = await import("../lib/shell-permissions");
  const offer = suggestShellPatterns("keryx flow confirm 299");
  expect(offer.offerExact).toBe(false);
  expect(offer.offerPrefix).toBe(false);
  expect(validateShellPattern("keryx flow confirm *").ok).toBe(false);
  expect(validateShellPattern("keryx flow confirm 299").ok).toBe(false);
});

// --- hcLaunch (flow 486 AC4) ------------------------------------------------

test("evaluateShellApproval: a saved rule cannot answer an hc agent launch the session has not granted", () => {
  const io = { loadAudit: () => ({ permissions: { allow: ["hc run claude"] }, rejected: [] as const }), fingerprint: () => "start" };
  const asked = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "hc run claude" }),
    meta: { fingerprint: "fp", destructive: false, hcLaunch: "claude" },
    sessionAllow: new Set(),
    fingerprintAtStart: "start",
    io,
  });
  expect(asked.autoApprove).toBe(false);
  expect(asked.hcLaunch).toBe("claude");
  expect(formatShellApprovalHints(asked).join(" ")).toMatch(/claude.*another agent/);
  // Granted for the session: the agent loop sends no hcLaunch, and the normal rules apply again.
  const granted = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "hc run claude" }),
    meta: { fingerprint: "fp", destructive: false },
    sessionAllow: new Set(),
    fingerprintAtStart: "start",
    io,
  });
  expect(granted.autoApprove).toBe(true);
});

test("evaluateShellApproval: hc send --force is a human-confirmation command, not auto-approved by a rule", () => {
  const io = { loadAudit: () => ({ permissions: { allow: ["hc send t7 ok --force"] }, rejected: [] as const }), fingerprint: () => "start" };
  const ev = evaluateShellApproval({
    inputJson: JSON.stringify({ command: "hc send t7 ok --force" }),
    sessionAllow: new Set(),
    fingerprintAtStart: "start",
    io,
  });
  expect(ev.sacReviewConfirmation).toBe(true);
  expect(ev.autoApprove).toBe(false);
});

test("rememberExactShellGrant refuses an hc agent launch", () => {
  const sessionAllow = new Set<string>();
  expect(rememberExactShellGrant("hc run --bg claude", sessionAllow)).toBe("");
  expect(sessionAllow.size).toBe(0);
});
