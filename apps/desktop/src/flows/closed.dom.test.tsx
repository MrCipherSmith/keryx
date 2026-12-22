import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowCard, FlowDetail } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { useFlows } from "./useFlows";

// Flow 565: a closed flow is read-only in the detail panel and on the board. A flow whose status cannot be read is too: the
// core refuses its every action. Every absence is checked against an open
// card rendered the same way, so an assertion cannot pass because the control was never there.

const open: FlowCard = {
  id: "1", idValid: true, dir: "001-open", commandRef: "001-open", title: "Open flow", status: "in-progress", previousStatus: null,
  blocked: false, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 1, acTotal: 1, acConfirmed: 0,
  updatedAt: "2026-12-22T10:00:00.000Z", completionExceptions: false, error: null,
};
const done: FlowCard = { ...open, id: "2", dir: "002-done", commandRef: "002-done", title: "Done flow", status: "done" };
const closed: FlowCard = {
  ...open, id: "3", dir: "003-closed", commandRef: "003-closed", title: "Closed flow", status: "closed",
  closureKind: "abandoned", closureReason: "no longer needed", closedAt: "2026-12-22T10:00:00.000Z",
};
/** What the core sends for a flow.json it could not read, and for one that names no status. */
const broken: FlowCard = {
  ...open, id: "4", dir: "004-broken", commandRef: "004-broken", title: "Broken flow", status: "unknown",
  error: "flow.json: expected value at line 1",
};
const statusless: FlowCard = { ...open, id: "5", dir: "005-statusless", commandRef: "005-statusless", title: "Statusless flow", status: "unknown" };
const cards = [open, done, closed];

const detailOf = (card: FlowCard): FlowDetail => ({
  card,
  criteria: [],
  tasks: [{ id: "T1", title: "Implement", kind: "implement", status: "todo", dependsOn: [], attempts: 0, lastAttempt: null, disposition: null, dispositionReason: null }],
  journal: [], docs: { description: null, plan: null, context: null }, signatures: [], completionAttempts: [],
});

// bun keeps a mocked module for the whole process: keep the real one to put back when this file ends.
const realBackend = { ...(await import("../platform/backend")) };
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    const card = [...cards, broken, statusless].find((c) => c.dir === args?.dir);
    if (command === "flows_get" && card) return detailOf(card);
    throw new Error(`Unexpected command ${command}`);
  },
  backend: async () => ({ kind: "none" }), isTauri: () => false, listen: async () => () => {},
}));

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let FlowsBoard: typeof import("./FlowsBoard").FlowsBoard;
let Panel: typeof import("./FlowDetail").FlowDetailPanel;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ({ FlowsBoard } = await import("./FlowsBoard"));
  ({ FlowDetailPanel: Panel } = await import("./FlowDetail"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
beforeEach(async () => {
  localStorage.removeItem("keryx.flows.view");
  await React.act(async () => root.render(null));
});
afterAll(async () => {
  localStorage.removeItem("keryx.flows.view");
  await React.act(async () => root.unmount());
  host.remove();
  await unregisterDom();
  mock.module("../platform/backend", () => realBackend);
});

const nameOf = (el: Element) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
const click = async (el: HTMLElement | undefined | null) => {
  if (!el) throw new Error("Missing click target");
  await React.act(async () => el.click());
};

describe("the detail panel", () => {
  const show = (card: FlowCard) => React.act(async () => root.render(
    <Panel key={card.dir} cwd="/p" card={card} version={1} linked={[]} onWorkOn={() => {}} onChanged={() => {}} />,
  ));
  const tab = (id: string) => click(host.querySelector<HTMLElement>(`#tab-${id}`));
  /** The buttons of the open tab's body. */
  const bodyButtons = () => [...host.querySelectorAll('[role="tabpanel"] button')].map(nameOf);
  const headerButtons = () => [...host.querySelectorAll(".sheet-actions > button")].map(nameOf);
  /** The Actions menu entries that can be pressed. */
  const enabledActions = async () => {
    await click([...host.querySelectorAll<HTMLElement>(".sheet-actions > button")].find((b) => nameOf(b) === "Actions"));
    return [...host.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Flow actions"] [role="menuitem"]')]
      .filter((item) => !item.disabled && item.getAttribute("aria-disabled") !== "true")
      .map((item) => item.querySelector(".menu-label")?.textContent?.trim());
  };

  test("an open flow offers its task, readiness, session and state actions", async () => {
    await show(open);
    expect(headerButtons()).toEqual(["Work on this flow", "Actions"]);
    await tab("tasks");
    expect(bodyButtons()).toEqual(["Add task", "Attempt…", "Done"]);
    await tab("gates");
    expect(bodyButtons()).toEqual(["Check readiness"]);
    expect(await enabledActions()).toEqual(["Block…", "Next task", "Terminal commands"]);
  });

  test("a closed flow offers none of them and reads its closure", async () => {
    await show(closed);
    expect(host.querySelector(".flow-next-step")?.textContent).toContain("Closed (abandoned): no longer needed");
    expect(headerButtons()).toEqual(["Actions"]);
    await tab("tasks");
    expect(host.querySelector(".task-row")?.textContent).toContain("Implement");
    expect(bodyButtons()).toEqual([]);
    await tab("gates");
    expect(host.querySelector(".gates")).not.toBeNull();
    expect(bodyButtons()).toEqual([]);
    expect(await enabledActions()).toEqual(["Terminal commands"]);
  });

  test("a done flow still takes no task or readiness action", async () => {
    await show(done);
    await tab("tasks");
    expect(host.querySelector(".task-row")).not.toBeNull();
    expect(bodyButtons()).toEqual([]);
    await tab("gates");
    expect(host.querySelector(".gates")).not.toBeNull();
    expect(bodyButtons()).toEqual([]);
  });

  for (const [card, why] of [[broken, "flow.json: expected value at line 1"], [statusless, "it names no status"]] as const) {
    test(`a flow whose status cannot be read offers no action and every tab says why: ${card.title}`, async () => {
      await show(card);
      expect(headerButtons()).toEqual(["Work on this flow", "Actions"]);
      for (const [id, body] of [["tasks", ".tasks"], ["gates", ".gates"]] as const) {
        await tab(id);
        expect(host.querySelector(body)).not.toBeNull();
        expect(bodyButtons()).toEqual([]);
        expect(host.querySelector('[role="tabpanel"]')?.textContent)
          .toContain(`flow.json could not be read, so this flow takes no action until the file is repaired: ${why}`);
      }
      expect(await enabledActions()).toEqual(["Terminal commands"]);
      const hints = [...host.querySelectorAll('[role="menu"] [role="menuitem"]')]
        .filter((item) => item.textContent?.includes("The flow's status could not be read. Repair its flow.json first."));
      expect(hints).toHaveLength(4);
    });
  }
});

describe("the board", () => {
  const flows: ReturnType<typeof useFlows> = {
    cards, loading: false, error: null, empty: false, refreshedAt: 1, version: 0, refresh: async () => {},
  };
  const show = () => React.act(async () => root.render(
    <FlowsBoard cwd="/p" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flows}
      linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />,
  ));
  const sessionButton = (within: Element | null | undefined, card: FlowCard) =>
    within?.querySelector(`button[aria-label="Open flow #${card.id} in Sessions"]`) ?? null;

  test("the count keeps closed apart from active and done", async () => {
    await show();
    expect(host.querySelector(".count-label")?.textContent?.trim()).toBe("1 active · 1 done · 1 closed");
  });

  test("a closed card sits in the Closed lane with its kind and no session button", async () => {
    await show();
    const lane = (label: string) => [...host.querySelectorAll<HTMLElement>(".lane")].find((el) => el.getAttribute("aria-label")?.startsWith(`${label},`));
    // Closed starts collapsed, like Done.
    await click(lane("Closed")?.querySelector<HTMLElement>(".lane-expand"));
    const closedCard = lane("Closed")?.querySelector(".flow-card");
    expect(closedCard?.textContent).toContain("Closed flow");
    expect(closedCard?.querySelector(".badge")?.textContent).toBe("Closed · abandoned");
    expect(sessionButton(closedCard, closed)).toBeNull();
    expect(sessionButton(lane("In progress")?.querySelector(".flow-card"), open)).not.toBeNull();
  });

  test("a closed row in the list has the closed pill and no session button", async () => {
    await show();
    await click(host.querySelector<HTMLElement>('[role="radio"][title="List"]'));
    const row = (card: FlowCard) => [...host.querySelectorAll("tbody tr")].find((tr) => tr.textContent?.includes(card.title));
    expect(row(closed)?.querySelector(".pill-closed")?.textContent).toBe("Closed · abandoned");
    expect(sessionButton(row(closed), closed)).toBeNull();
    expect(row(open)?.querySelector(".pill")?.textContent).toBe("In progress");
    expect(sessionButton(row(open), open)).not.toBeNull();
  });
});
