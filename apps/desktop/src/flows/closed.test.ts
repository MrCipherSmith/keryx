import { describe, expect, test } from "bun:test";
import type { FlowCard } from "../platform/commands";
import { closureLine, laneOf, nextStepHint, stateActions, terminalCommands } from "./model";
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
  test("a closed card sits in the Closed lane, never Done", () => {
    expect(laneOf(closed())).toBe("closed");
    expect(laneOf(closed({ blocked: true, previousStatus: "in-progress" }))).toBe("closed");
  });

  test("the closure reads as kind and reason; other cards read nothing", () => {
    expect(closureLine(closed())).toBe("Closed (abandoned): no longer needed");
    expect(closureLine(closed({ closureReason: null }))).toBe("Closed (abandoned)");
    expect(closureLine({ status: "done", closureKind: null, closureReason: null })).toBeNull();
  });

  test("no state action is enabled and none is primary", () => {
    const actions = stateActions(closed(), 3);
    expect(actions.every((a) => !a.enabled && !a.primary)).toBe(true);
    expect(nextStepHint(closed(), 3)).toBeNull();
  });

  test("a closed flow needs nothing from the user", () => {
    expect(flowNeed(closed())).toBeNull();
    expect(needsYouFlows([closed()])).toEqual([]);
  });

  test("the only terminal command offered is a reopen", () => {
    expect(terminalCommands(closed())).toEqual([{ label: "Reopen", command: "keryx flow reopen 565-x --reason <why>" }]);
    expect(terminalCommands(closed({ commandRef: null }))).toEqual([]);
  });
});
