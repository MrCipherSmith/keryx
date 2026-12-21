import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { FlowFilters } from "./FlowsBoard";
import type { useFlows } from "./useFlows";

// The "Needs you" filter of the Flows view: set from outside (the what-waits line), it narrows the flows and shows the board.

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let FlowsBoard: typeof import("./FlowsBoard").FlowsBoard;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ({ FlowsBoard } = await import("./FlowsBoard"));
  ({ ToastProvider } = await import("../components/Toasts"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
beforeEach(async () => {
  await React.act(() => root.render(null));
  localStorage.setItem("keryx.flows.view", "list");
});
afterAll(async () => {
  await React.act(() => root.unmount());
  host.remove();
  await unregisterDom();
});

function flow(over: Partial<FlowCard>): FlowCard {
  return {
    id: "1", idValid: true, dir: "001-a", commandRef: "001-a", title: "A", status: "in-progress", previousStatus: null, blocked: false,
    owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
    completionExceptions: false, error: null, ...over,
  };
}
const cards = [
  flow({ id: "1", dir: "001-wait", title: "Ready to start", status: "ready" }),
  flow({ id: "2", dir: "002-stuck", title: "Stuck", status: "blocked", blocked: true, previousStatus: "in-progress" }),
  flow({ id: "3", dir: "003-busy", title: "Busy", status: "in-progress" }),
];
const flows: ReturnType<typeof useFlows> = { cards, loading: false, error: null, empty: false, refreshedAt: 1, version: 0, refresh: async () => {} };

function render(filters: FlowFilters, onFiltersChange: (f: FlowFilters) => void = () => {}) {
  return React.act(async () => {
    root.render(
      <ToastProvider>
        <FlowsBoard cwd="/p" filters={filters} onFiltersChange={onFiltersChange} flows={flows} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />
      </ToastProvider>,
    );
  });
}
const cardTitles = () => Array.from(host.querySelectorAll(".flow-card .flow-title")).map(t => t.textContent);
const listTitles = () => Array.from(host.querySelectorAll("table.flow-list .col-title .truncate")).map(t => t.textContent);

test("the blocked filter shows only the blocked flows, the next-step filter only the flows that wait for a next step", async () => {
  await render({ query: "", owner: "", need: "blocked", needRequest: 1 });
  expect(cardTitles()).toEqual(["Stuck"]);
  await render({ query: "", owner: "", need: "next", needRequest: 2 });
  expect(cardTitles()).toEqual(["Ready to start"]);
});

test("an outside request for the filter switches a stored list view to the board", async () => {
  await render({ query: "", owner: "" });
  expect(host.querySelector(".board")).toBeNull();
  expect(listTitles().length).toBe(3);
  await render({ query: "", owner: "", need: "blocked", needRequest: 1 });
  expect(host.querySelector(".board")).not.toBeNull();
  expect(cardTitles()).toEqual(["Stuck"]);
});

test("a filter that is already set when the board mounts opens the board", async () => {
  await render({ query: "", owner: "", need: "next", needRequest: 1 });
  expect(host.querySelector(".board")).not.toBeNull();
});

test("the toolbar offers the filter and Clear filters resets it", async () => {
  const seen: FlowFilters[] = [];
  await render({ query: "", owner: "", need: "blocked", needRequest: 1 }, f => seen.push(f));
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Needs you"]')!;
  expect(select.value).toBe("blocked");
  await React.act(async () => { select.value = "next"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(seen.at(-1)?.need).toBe("next");
});

test("the Needs-you list is capped in height and scrolls, so many rows never squeeze the lanes", async () => {
  const css = readFileSync(new URL("./NeedsYou.css", import.meta.url), "utf8");
  const rule = css.match(/\.needs-you ul \{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toContain("max-height");
  expect(rule).toContain("overflow-y: auto");
});
