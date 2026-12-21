// Flow 550 (ADR-0001 P3): the shape every provider answers `reasoningEffortSent` with.
// The decisions themselves are tested where they are made: the compat rule in
// `provider/compat/reasoning-effort-wire.test.ts`, each adapter against its own
// request body in `provider/reasoning-effort-sent.test.ts`.
import { expect, test } from "bun:test";
import { sentReasoningEffort } from "./reasoning-effort-support";

test("a level sent as asked carries no clampedFrom", () => {
  expect(sentReasoningEffort("high", "high", ["low", "high"])).toEqual({ kind: "sent", level: "high", accepted: ["low", "high"] });
});

test("a clamped level names what was asked", () => {
  expect(sentReasoningEffort("medium", "high", ["low", "high"])).toEqual({ kind: "sent", level: "high", clampedFrom: "medium", accepted: ["low", "high"] });
});

test("unknown or empty accepted levels are left out", () => {
  expect(sentReasoningEffort("low", "low")).toEqual({ kind: "sent", level: "low" });
  expect(sentReasoningEffort("low", "low", [])).toEqual({ kind: "sent", level: "low" });
});
