import { describe, expect, test } from "bun:test";
import type { FlowCard } from "../platform/commands";
import { nextStep } from "./model";
import { flowNeedOfClause } from "../shell/whatWaits";

function flow(over: Partial<FlowCard> = {}): FlowCard {
  return {
    id: "1", idValid: true, dir: "001-a", commandRef: "001-a", title: "A", status: "in-progress", previousStatus: null, blocked: false,
    owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
    completionExceptions: false, error: null, ...over,
  };
}

describe("one nextStep rule", () => {
  test("initializing without criteria waits on the user but has no action of ours", () => {
    expect(nextStep(flow({ status: "initializing" }), 0)).toEqual({ id: null, hint: "Next: write the acceptance criteria, then freeze them." });
  });
});

test("a clause names the Flows filter it opens", () => {
  expect(flowNeedOfClause({ id: "flows-blocked" })).toBe("blocked");
  expect(flowNeedOfClause({ id: "flows-next" })).toBe("next");
  expect(flowNeedOfClause({ id: "reviews" })).toBe("");
});
