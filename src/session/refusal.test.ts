import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Control, FrameOf } from "../remote-control/protocol";
import type { SessionHostReceipt } from "./host-types";
import { ensureHostStateDir, hostStatePath } from "./host-state";
import { isRefusalCode, knownRefusal, provenRefusal, readSavedRefusal, refusalErrorCode, refusedBeforeEffect, savedRefusal } from "./refusal";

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

// Review r7: the place that refuses gives the code, beside the receipt. It wins over what a receipt alone could prove.
test("a refusal proven where it was made keeps its code; the receipt itself is unchanged, and an unproven one still says recovery-required", () => {
  const refused = () => ({ kind: "remove-queue", status: "rejected", reason: "stale-version" }) as unknown as SessionHostReceipt;
  const remove = { kind: "remove-queue", body: {} } as unknown as SessionCommand;
  const proven = refusedBeforeEffect(refused(), "stale-version");
  expect(proven).toEqual(refused()); expect([provenRefusal(proven), knownRefusal(remove, proven)]).toEqual(["stale-version", "stale-version"]);
  expect([provenRefusal(refused()), knownRefusal(remove, refused())]).toEqual([undefined, "recovery-required"]);
});
test("savedRefusal reads only a refusal saved for exactly this operation and payload, with a code that proves non-application", () => {
  const entry = { id: "op", digest: "d", receipt: { status: "rejected" }, refusal: "session-busy" }; const saved = (over: object, id = "op", digest = "d") => savedRefusal({ receipts: [{ ...entry, ...over }] }, id, digest);
  expect(saved({})).toBe("session-busy");
  expect([saved({}, "other"), saved({}, "op", "other"), saved({ refusal: undefined }), saved({ refusal: "recovery-required" }), saved({ refusal: "made-up" }), saved({ receipt: { status: "applied" } }), saved({ receipt: null })]).toEqual(Array(7).fill(undefined));
  for (const state of [undefined, null, "", {}, { receipts: {} }, { receipts: [null, 1] }]) expect(savedRefusal(state, "op", "d")).toBeUndefined();
  expect([isRefusalCode("recovery-required"), isRefusalCode("toString"), isRefusalCode(null), isRefusalCode("scope-denied")]).toEqual([false, false, false, true]);
});
test("readSavedRefusal reads the session's own state file, and proves nothing from one that is absent, not a file or not JSON", () => {
  const root = mkdtempSync(join(tmpdir(), "keryx-saved-refusal-")); const read = (session = "s", digest = "d") => readSavedRefusal(root, session, "op", digest); const file = hostStatePath(root, "s");
  try {
    expect(read()).toBeUndefined(); ensureHostStateDir(root); expect(read()).toBeUndefined();
    const saved = JSON.stringify({ receipts: [{ id: "op", digest: "d", receipt: { status: "rejected" }, refusal: "stale-version" }] });
    writeFileSync(file, saved); expect([read(), read("other"), read("s", "other")]).toEqual(["stale-version", undefined, undefined]);
    writeFileSync(file, saved.slice(1)); expect(read()).toBeUndefined();
    rmSync(file); mkdirSync(file); expect(read()).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
