import { describe, expect, test } from "bun:test";
import type { FlowCard } from "../platform/commands";
import { whatWaitsClauses, whatWaitsText, type WaitSources } from "./whatWaits";

function flow(over: Partial<FlowCard> = {}): FlowCard {
  return {
    id: "1", idValid: true, dir: "001-a", commandRef: "001-a", title: "A", status: "in-progress", previousStatus: null, blocked: false,
    owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
    completionExceptions: false, error: null, ...over,
  };
}

type ReviewRow = NonNullable<WaitSources["reviews"]>[number];
// Only the fields `reviewNeedsViewer` reads; the card is present, its contents do not matter here.
const CARD = { number: 1 } as unknown as ReviewRow["card"];
function review(over: Partial<ReviewRow> = {}): ReviewRow {
  return { state: "running", publication: null, card: CARD, archived: false, ...over } as ReviewRow;
}

const none: WaitSources = { flows: null, reviews: null, sessions: null };

describe("what waits for you", () => {
  test("counts reviews, blocked flows, flows with a next step and waiting sessions", () => {
    const clauses = whatWaitsClauses({
      reviews: [review({ state: "needs_answer" }), review({ state: "stopped" }), review({ state: "running" }), review({ state: "published" })],
      flows: [
        flow({ id: "1", dir: "001", blocked: true }),
        flow({ id: "2", dir: "002", status: "ready" }),
        flow({ id: "3", dir: "003", status: "initializing", acTotal: 2 }),
        flow({ id: "4", dir: "004", status: "in-progress" }),
        flow({ id: "5", dir: "005", status: "done" }),
      ],
      sessions: 1,
    });
    expect(clauses.map(c => [c.id, c.target, c.count])).toEqual([
      ["reviews", "reviews", 2],
      ["flows-blocked", "flows", 1],
      ["flows-next", "flows", 2],
      ["sessions", "sessions", 1],
    ]);
    expect(whatWaitsText(clauses)).toBe("2 reviews wait for you · 1 flow is blocked · 2 flows wait for your next step · 1 session asks you");
  });

  test("a flow still initializing with no criteria, an unreadable one and a done one wait for nothing", () => {
    const clauses = whatWaitsClauses({
      ...none,
      flows: [flow({ status: "initializing", acTotal: 0 }), flow({ status: "ready", error: "bad json" }), flow({ status: "done" })],
    });
    expect(clauses).toEqual([]);
  });

  test("an archived review and one whose PR card could not be read do not wait on the viewer", () => {
    const clauses = whatWaitsClauses({
      ...none,
      reviews: [review({ state: "stopped", archived: true }), review({ state: "interrupted", card: null }), review({ state: "ready", publication: "pending" })],
    });
    expect(clauses.map(c => c.count)).toEqual([1]);
  });

  test("a source that is not loaded or failed is left out, never shown as 0", () => {
    const sources: WaitSources = { reviews: [review({ state: "needs_answer" })], flows: null, sessions: null };
    const clauses = whatWaitsClauses(sources);
    expect(clauses.map(c => c.id)).toEqual(["reviews"]);
    expect(whatWaitsText(clauses)).toBe("1 review waits for you");
    expect(whatWaitsText(clauses)).not.toContain("0");
  });

  test("a loaded source with nothing waiting adds no clause, and when nothing waits the line is empty", () => {
    const clauses = whatWaitsClauses({ reviews: [review()], flows: [flow()], sessions: 0 });
    expect(clauses).toEqual([]);
    expect(whatWaitsText(clauses)).toBe("");
    expect(whatWaitsClauses(none)).toEqual([]);
  });

  test("singular and plural wording", () => {
    const text = (sources: WaitSources) => whatWaitsText(whatWaitsClauses(sources));
    expect(text({ ...none, sessions: 1 })).toBe("1 session asks you");
    expect(text({ ...none, sessions: 3 })).toBe("3 sessions ask you");
    expect(text({ ...none, flows: [flow({ blocked: true }), flow({ dir: "b", blocked: true })] })).toBe("2 flows are blocked");
  });
});
