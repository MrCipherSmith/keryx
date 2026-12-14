import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let Board: typeof import("./FlowsBoard").FlowsBoard;
beforeAll(async () => {
  registerDom(); React = await import("react");
  ({ FlowsBoard: Board } = await import("./FlowsBoard"));
  ({ ToastProvider } = await import("../components/Toasts"));
  host = document.createElement("div"); document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => { await React.act(() => root.unmount()); host.remove(); await unregisterDom(); });
test("selecting a flow opens inline while the board remains available", async () => {
  const card: FlowCard = { id: "1", idValid: true, dir: "001-test", commandRef: "001-test", title: "Example flow", status: "ready", previousStatus: null, blocked: false, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null };
  const flows = { cards: [card], loading: false, error: null, empty: false, refreshedAt: 1, version: 1, refresh: async () => {} };
  await React.act(() => root.render(<ToastProvider><Board cwd="/project" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flows} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} /></ToastProvider>));
  const button = host.querySelector<HTMLButtonElement>(".flow-card-main");
  expect(button).not.toBeNull();
  await React.act(() => button?.click());
  expect(host.querySelector('[role="region"][aria-label="Flow details"]')).not.toBeNull();
  expect(host.querySelector(".flow-card-main")).toBe(button);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("navigation requests are consumed repeatedly and missing flows are explained only after a successful read", async () => {
  const card: FlowCard = { id: "1", idValid: true, dir: "001-test", commandRef: "001-test", title: "Example flow", status: "ready", previousStatus: null, blocked: false, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null };
  const base = { cards: [card], loading: false, error: null, empty: false, refreshedAt: 1, version: 1, refresh: async () => {} };
  const handled: number[] = [];
  const view = (navigation: { dir: string; token: number } | null, flows = base) => <ToastProvider><Board cwd="/project" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flows} navigation={navigation} onNavigationHandled={token => handled.push(token)} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} /></ToastProvider>;
  await React.act(() => root.render(view({ dir: card.dir, token: 1 })));
  expect(handled).toEqual([1]);
  expect(host.querySelector('[aria-label="Flow details"]')).not.toBeNull();
  await React.act(() => root.render(view({ dir: card.dir, token: 2 })));
  expect(handled).toEqual([1, 2]);
  await React.act(() => root.render(view({ dir: "missing", token: 3 }, { ...base, loading: true })));
  expect(handled).toEqual([1, 2]);
  expect(host.querySelector('[aria-label="Flow details"]')).not.toBeNull();
  await React.act(() => root.render(view({ dir: "missing", token: 3 })));
  expect(handled).toEqual([1, 2, 3]);
  expect(host.textContent).toContain("Flow missing was not found");
});
