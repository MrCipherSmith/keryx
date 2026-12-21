import { expect, test } from "bun:test";
import type { Control, FrameOf } from "../remote-control/protocol";
import type { SessionHostReceipt } from "./host-types";
import { knownRefusal, refusalErrorCode } from "./refusal";

type SessionCommand = FrameOf<"session-command">["payload"];
const invoke = (commandName: string) => ({ kind: "invoke-command", body: { commandName } }) as unknown as SessionCommand;
const confirm = (decision: "allow-once" | "deny") => ({ kind: "confirm-command", body: { decision } }) as unknown as SessionCommand;
const configReceipt = (status: Control["ConfigReceipt"]["status"], reason: Control["ConfigReceipt"]["reason"]) => ({ status, reason, configVersion: null }) as unknown as SessionHostReceipt;
const outcome = (status: Control["CommandOutcome"]["status"], errorCode: Control["CommandOutcome"]["errorCode"], commandName: string) => ({ status, errorCode, commandName }) as unknown as SessionHostReceipt;

test("refusalErrorCode: busy, policy-changed (stale version and changed policy), forbidden for everything else", () => {
  expect(refusalErrorCode("busy")).toBe("busy");
  expect(refusalErrorCode("stale-version")).toBe("policy-changed");
  expect(refusalErrorCode("policy-changed")).toBe("policy-changed");
  expect(refusalErrorCode("candidate-unavailable")).toBe("forbidden");
  expect(refusalErrorCode("forbidden")).toBe("forbidden");
  expect(refusalErrorCode("workspace-conflict")).toBe("forbidden");
});

// Review r6 root G: a code other than recovery-required settles the Hub's pending operation, so it is given only where no effect can precede it.
test("knownRefusal: every rejected ConfigReceipt is a known non-application with a code of the protocol", () => {
  const change = invoke("sessions.fork");
  expect(knownRefusal(change, configReceipt("rejected", "busy"))).toBe("session-busy");
  expect(knownRefusal(change, configReceipt("rejected", "stale-version"))).toBe("stale-version");
  expect(knownRefusal(change, configReceipt("rejected", "policy-changed"))).toBe("scope-denied");
  expect(knownRefusal(change, configReceipt("rejected", "candidate-unavailable"))).toBe("invalid-arguments");
  expect(knownRefusal(change, configReceipt("rejected", "confirmation-required"))).toBe("confirmation-required");
  expect(knownRefusal(change, configReceipt("applied", "none"))).toBe("recovery-required");
  expect(knownRefusal(change, configReceipt("rejected", "none"))).toBe("recovery-required");
});

test("knownRefusal: a refused lowered config command or confirmation settles; other commands keep the fence except busy and owned controls", () => {
  for (const name of ["reasoning", "model", "connect.select", "route.set", "routing.configure"]) {
    expect(knownRefusal(invoke(name), outcome("rejected", "forbidden", name))).toBe("scope-denied");
    expect(knownRefusal(invoke(name), outcome("rejected", "policy-changed", name))).toBe("stale-version");
    expect(knownRefusal(invoke(name), outcome("rejected", "busy", name))).toBe("session-busy");
  }
  expect(knownRefusal(confirm("allow-once"), outcome("rejected", "policy-changed", "confirmation"))).toBe("stale-version");
  expect(knownRefusal(confirm("allow-once"), outcome("rejected", "forbidden", "confirmation"))).toBe("scope-denied");
  // A Deny answers with the original operation's refusal; nothing else is touched.
  expect(knownRefusal(confirm("deny"), outcome("rejected", "forbidden", "plan.set"))).toBe("scope-denied");
  // The host's own rejection of an owned control is authorized before its effect.
  expect(knownRefusal(invoke("tasks.kill"), outcome("rejected", "forbidden", "tasks.kill"))).toBe("scope-denied");
  expect(knownRefusal(invoke("sessions.fork"), outcome("rejected", "busy", "sessions.fork"))).toBe("session-busy");
});

test("knownRefusal: a refusal whose effect is not known keeps the fence (recovery-required)", () => {
  // A lifecycle or handler refusal may follow an effect; Allow once on a command that is neither lowered nor a confirmation guard.
  expect(knownRefusal(invoke("sessions.fork"), outcome("rejected", "forbidden", "sessions.fork"))).toBe("recovery-required");
  expect(knownRefusal(invoke("sessions.fork"), outcome("rejected", "policy-changed", "sessions.fork"))).toBe("recovery-required");
  expect(knownRefusal(confirm("allow-once"), outcome("rejected", "forbidden", "plan.set"))).toBe("recovery-required");
  // A receipt that is not a rejection, or carries no code, proves nothing.
  expect(knownRefusal(invoke("reasoning"), outcome("recovery-required", "forbidden", "reasoning"))).toBe("recovery-required");
  expect(knownRefusal(invoke("reasoning"), outcome("rejected", null, "reasoning"))).toBe("recovery-required");
  expect(knownRefusal(invoke("reasoning"), { status: "rejected", queueItemId: null } as unknown as SessionHostReceipt)).toBe("recovery-required");
});
