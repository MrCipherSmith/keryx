import { describe, expect, test } from "bun:test";
import type { FlowCard } from "../platform/commands";
import { flowNeed, needsYouFlows } from "./needsYouFlows";

function flow(over: Partial<FlowCard> = {}): FlowCard {
  return {
    id: "1", idValid: true, dir: "001-a", commandRef: "001-a", title: "A", status: "in-progress", previousStatus: null, blocked: false,
    owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
    completionExceptions: false, error: null, ...over,
  };
}

describe("flowNeed", () => {
  test("blocked by flag or by status", () => {
    expect(flowNeed(flow({ blocked: true }))).toBe("blocked");
    expect(flowNeed(flow({ status: "blocked" }))).toBe("blocked");
  });

  test("a flow whose start or freeze is primary waits for the user's next step", () => {
    expect(flowNeed(flow({ status: "ready" }))).toBe("next");
    expect(flowNeed(flow({ status: "initializing", acTotal: 1 }))).toBe("next");
  });

  test("nothing waits on a flow without a primary step, an unreadable one or a done one", () => {
    expect(flowNeed(flow({ status: "initializing", acTotal: 0 }))).toBeNull();
    expect(flowNeed(flow({ status: "in-progress" }))).toBeNull();
    expect(flowNeed(flow({ status: "ready", error: "x" }))).toBeNull();
    expect(flowNeed(flow({ status: "done", blocked: true }))).toBeNull();
  });
});

describe("needsYouFlows", () => {
  test("blocked flows first, then next steps, newest first within each", () => {
    const rows = needsYouFlows([
      flow({ id: "1", dir: "001", status: "ready", updatedAt: "2026-12-03T00:00:00Z" }),
      flow({ id: "2", dir: "002", blocked: true, updatedAt: "2026-12-01T00:00:00Z" }),
      flow({ id: "3", dir: "003", status: "ready", updatedAt: "2026-12-05T00:00:00Z" }),
      flow({ id: "4", dir: "004", blocked: true, updatedAt: "2026-12-02T00:00:00Z" }),
      flow({ id: "5", dir: "005", status: "in-progress" }),
    ]);
    expect(rows.map(r => r.card.dir)).toEqual(["004", "002", "003", "001"]);
    expect(rows.map(r => r.need)).toEqual(["blocked", "blocked", "next", "next"]);
  });

  test("each row says in plain words what is needed", () => {
    const [blocked, ready, frozen] = needsYouFlows([
      flow({ dir: "a", blocked: true }), flow({ dir: "b", status: "ready" }), flow({ dir: "c", status: "initializing", acTotal: 2 }),
    ]);
    expect(blocked?.reason).toContain("unblock");
    expect(ready?.reason).toContain("start");
    expect(frozen?.reason).toContain("freeze");
  });

  test("no flows need the user", () => {
    expect(needsYouFlows([])).toEqual([]);
    expect(needsYouFlows([flow({ status: "done" })])).toEqual([]);
  });
});
