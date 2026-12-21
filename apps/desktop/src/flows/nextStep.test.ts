import { describe, expect, test } from "bun:test";
import type { FlowCard } from "../platform/commands";
import { criteriaCountOf, nextStep, nextStepHint, stateActions } from "./model";
import { flowNeed } from "./needsYouFlows";
import { flowNeedOfClause } from "../shell/whatWaits";

function flow(over: Partial<FlowCard> = {}): FlowCard {
  return {
    id: "1", idValid: true, dir: "001-a", commandRef: "001-a", title: "A", status: "in-progress", previousStatus: null, blocked: false,
    owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
    completionExceptions: false, error: null, ...over,
  };
}

describe("one nextStep rule", () => {
  const cases: Array<[string, FlowCard]> = [
    ["blocked", flow({ status: "blocked", blocked: true })],
    ["initializing without criteria", flow({ status: "initializing" })],
    ["initializing with criteria", flow({ status: "initializing", acTotal: 2 })],
    ["ready", flow({ status: "ready" })],
    ["in progress", flow({ status: "in-progress" })],
    ["done", flow({ status: "done" })],
  ];
  for (const [name, card] of cases) {
    test(`${name}: the primary button and the hint both come from nextStep`, () => {
      const step = nextStep(card, criteriaCountOf(card));
      expect(nextStepHint(card, criteriaCountOf(card))).toBe(step?.hint ?? null);
      const primary = stateActions(card, criteriaCountOf(card)).find(action => action.primary);
      expect(primary?.id ?? null).toBe(step?.id ?? null);
    });
  }

  test("initializing without criteria waits on the user but has no action of ours", () => {
    expect(nextStep(flow({ status: "initializing" }), 0)).toEqual({ id: null, hint: "Next: write the acceptance criteria, then freeze them." });
  });

  test("the criteria count is the card's own count, for the list and the detail alike", () => {
    const card = flow({ status: "initializing", acTotal: 3 });
    expect(criteriaCountOf(card)).toBe(3);
    expect(flowNeed(card)).toBe("next");
    expect(stateActions(card, criteriaCountOf(card)).find(action => action.primary)?.id).toBe("freeze");
  });
});

test("a clause names the Flows filter it opens", () => {
  expect(flowNeedOfClause({ id: "flows-blocked" })).toBe("blocked");
  expect(flowNeedOfClause({ id: "flows-next" })).toBe("next");
  expect(flowNeedOfClause({ id: "reviews" })).toBe("");
});
