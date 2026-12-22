import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { useFlows } from "./useFlows";

// The "Needs you" list above the lanes: blocked flows and flows whose next step is the user's; each row opens the flow.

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

function flowsOf(cards: FlowCard[]): ReturnType<typeof useFlows> {
  return { cards, loading: false, error: null, empty: cards.length === 0, refreshedAt: 1, version: 0, refresh: async () => {} };
}

function render(cards: FlowCard[]) {
  return React.act(async () => {
    root.render(
      <ToastProvider>
        <FlowsBoard cwd="/p" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flowsOf(cards)}
          linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />
      </ToastProvider>,
    );
  });
}

const list = () => host.querySelector('section[aria-label="Needs you"]');
const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".needs-you-row"));

test("lists blocked flows and flows with a next step of the user's, above the lanes", async () => {
  await render([
    flow({ id: "1", dir: "001-wait", title: "Ready to start", status: "ready" }),
    flow({ id: "2", dir: "002-stuck", title: "Stuck", status: "blocked", blocked: true, previousStatus: "in-progress" }),
    flow({ id: "3", dir: "003-busy", title: "Busy", status: "in-progress" }),
  ]);
  expect(list()?.querySelector("h2")?.textContent).toBe("Needs you");
  expect(rows().map(r => r.querySelector(".needs-you-title")?.textContent)).toEqual(["Stuck", "Ready to start"]);
  expect(list()?.compareDocumentPosition(host.querySelector(".board")!) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("a row opens its flow in the detail panel", async () => {
  await render([flow({ id: "2", dir: "002-stuck", title: "Stuck", status: "blocked", blocked: true, previousStatus: "in-progress" })]);
  expect(host.querySelector(".flow-card.is-selected")).toBeNull();
  await React.act(async () => rows()[0]!.click());
  expect(host.querySelector(".flow-card.is-selected .flow-title")?.textContent).toBe("Stuck");
});

test("nothing is drawn when no flow needs the user", async () => {
  await render([flow({ id: "3", dir: "003-busy", title: "Busy", status: "in-progress" }), flow({ id: "4", dir: "004-done", status: "done" })]);
  expect(list()).toBeNull();
});
