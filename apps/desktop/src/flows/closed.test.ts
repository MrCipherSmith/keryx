import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateAgainstSchemaObject } from "../../../../src/contracts/validator";
import { flowStateSchema } from "../../../../src/flow/schema";
import type { FlowCard } from "../platform/commands";
import { closureLine, isTerminal, laneOf, nextStepHint, stateActions, terminalCommands } from "./model";
import { flowNeed, needsYouFlows } from "./needsYouFlows";

// Flow 565: a closed flow is its own lane, reads its closure, waits for nothing and takes no action.
const closed = (over: Partial<FlowCard> = {}): FlowCard => ({
  id: "565",
  idValid: true,
  dir: "565-x",
  commandRef: "565-x",
  title: "Closed flow",
  status: "closed",
  previousStatus: null,
  blocked: false,
  owner: null,
  prUrl: null,
  baseBranch: null,
  tasksDone: 1,
  tasksTotal: 2,
  acTotal: 3,
  acConfirmed: 1,
  updatedAt: "2026-12-22T10:00:00.000Z",
  completionExceptions: false,
  closureKind: "abandoned",
  closureReason: "no longer needed",
  closedAt: "2026-12-22T10:00:00.000Z",
  error: null,
  ...over,
});

describe("closed flows (flow 565)", () => {
  test("done and closed are the terminal statuses", () => {
    const terminal = ["initializing", "ready", "in-progress", "implemented", "completing", "blocked", "unknown", "done", "closed"]
      .filter((status) => isTerminal({ status }));
    expect(terminal).toEqual(["done", "closed"]);
  });

  // A flow closed from blocked reads the same: closing moves `previousStatus` into the closure, and the core sets
  // `blocked` only for the status "blocked".
  test("a closed card sits in the Closed lane, never Done", () => {
    expect(laneOf(closed())).toBe("closed");
    expect(laneOf(closed({ status: "done", closureKind: null, closureReason: null, closedAt: null }))).toBe("done");
  });

  test("the closure reads as kind and reason; other cards read nothing", () => {
    expect(closureLine(closed())).toBe("Closed (abandoned): no longer needed");
    expect(closureLine(closed({ closureReason: null }))).toBe("Closed (abandoned)");
    expect(closureLine({ status: "done", closureKind: null, closureReason: null })).toBeNull();
  });

  test("no state action is enabled and none is primary", () => {
    const actions = stateActions(closed(), 3);
    expect(actions.map((a) => a.id)).toEqual(["freeze", "start", "block", "next"]);
    expect(actions.filter((a) => a.enabled || a.primary)).toEqual([]);
    expect(nextStepHint(closed(), 3)).toBeNull();
    // The same card, open: it has a step, so the closed status is what removes it.
    expect(stateActions(closed({ status: "ready" }), 3).find((a) => a.primary)?.id).toBe("start");
    expect(nextStepHint(closed({ status: "ready" }), 3)).toBe("Next: start the flow.");
  });

  test("a flow whose status cannot be read takes no state action either, and is not counted as finished", () => {
    for (const card of [{ status: "unknown", blocked: false }, { status: "unknown", blocked: false, error: "flow.json: bad" }]) {
      const actions = stateActions(card, 3);
      expect(actions.map((a) => a.id)).toEqual(["freeze", "start", "block", "next"]);
      expect(actions.filter((a) => a.enabled || a.primary)).toEqual([]);
      expect(isTerminal(card)).toBe(false);
    }
  });

  test("a closed flow needs nothing from the user", () => {
    expect(flowNeed(closed())).toBeNull();
    const ready = closed({ id: "566", dir: "566-ready", status: "ready" });
    const blocked = closed({ id: "567", dir: "567-blocked", status: "blocked", blocked: true, previousStatus: "ready" });
    expect(needsYouFlows([closed(), ready, blocked]).map((f) => f.card.dir)).toEqual(["567-blocked", "566-ready"]);
  });

  // The Rust reader's tests use this package: it must be a record `flow close` can write.
  test("the closed fixture carries the gate snapshot of a real close", () => {
    const file = new URL("../../src-tauri/tests/fixtures/flows/project/.metaproject/flows/104-2026-01-05-closed-flow/flow.json", import.meta.url);
    const flow = JSON.parse(readFileSync(fileURLToPath(file), "utf8"));
    expect(validateAgainstSchemaObject(flowStateSchema(), flow)).toMatchObject({ valid: true });
    const failed = flow.closure.gates.filter((gate: { status: string }) => gate.status === "fail").map((gate: { name: string }) => gate.name);
    expect(failed).toEqual(["acceptance-criteria", "pull-request", "tasks"]);
  });

  test("the only terminal command offered is a reopen", () => {
    expect(terminalCommands(closed())).toEqual([{ label: "Reopen", command: "keryx flow reopen 565-x --reason <why>" }]);
    expect(terminalCommands(closed({ commandRef: null }))).toEqual([]);
  });
});
