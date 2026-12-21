import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { useFlows } from "./useFlows";

// The Blocked badge on a flow card is a button: it opens a popover with the block reason and one Unblock action.

const card: FlowCard = { id: "7", idValid: true, dir: "007-stuck", commandRef: "007-stuck", title: "Stuck flow", status: "blocked", previousStatus: "in-progress", blocked: true, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null };
const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
const realBackend = { ...(await import("../platform/backend")) };
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "flows_get") return { card, criteria: [], tasks: [], journal: [{ at: "1", event: "blocked", detail: "waiting on the vendor key" }], docs: { description: null, plan: null, context: null }, signatures: [], completionAttempts: [] };
    return { ok: true, exitCode: 0, stdout: "", stderr: "" };
  },
  backend: async () => ({ kind: "none" }), isTauri: () => false, listen: async () => () => {},
}));

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let FlowsBoard: typeof import("./FlowsBoard").FlowsBoard;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let refreshed = 0;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ({ FlowsBoard } = await import("./FlowsBoard"));
  ({ ToastProvider } = await import("../components/Toasts"));
  host = document.createElement("div"); document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => { await React.act(() => root.unmount()); host.remove(); await unregisterDom(); mock.module("../platform/backend", () => realBackend); });

const flows: ReturnType<typeof useFlows> = {
  cards: [card], loading: false, error: null, empty: false, refreshedAt: 1, version: 0, refresh: async () => { refreshed++; },
};
const badge = () => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Blocked");

async function render() {
  await React.act(async () => root.render(
    <ToastProvider>
      <FlowsBoard cwd="/p" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flows}
        linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />
    </ToastProvider>,
  ));
}

test("the badge opens a popover with the reason and one Unblock action that runs the unblock command", async () => {
  await render();
  expect(badge()).not.toBeUndefined();
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await React.act(async () => badge()?.click());
  const menu = host.querySelector('[role="menu"]')!;
  expect(menu.textContent).toContain("waiting on the vendor key");
  const items = menu.querySelectorAll('[role="menuitem"]');
  expect(items.length).toBe(1);
  await React.act(async () => (items[0] as HTMLElement).click());
  expect(calls.some((c) => c.command === "flows_action" && c.args?.dir === card.dir && (c.args.action as { type: string }).type === "unblock")).toBe(true);
  expect(refreshed).toBeGreaterThan(0);
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

test("Escape and an outside click close the popover; the badge is keyboard reachable", async () => {
  await render();
  expect(badge()?.tabIndex).toBe(0);
  await React.act(async () => badge()?.click());
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  await React.act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await React.act(async () => badge()?.click());
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  await React.act(async () => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  expect(host.querySelector('[role="menu"]')).toBeNull();
});
