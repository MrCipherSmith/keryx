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
  const search = host.querySelector<HTMLInputElement>('input[type="search"]');
  expect(search?.closest("[hidden]")).not.toBeNull();
  const find = () => new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true });
  const hidden = find();
  window.dispatchEvent(hidden);
  expect(hidden.defaultPrevented).toBe(false);
  await React.act(() => host.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click());
  const visible = find();
  window.dispatchEvent(visible);
  expect(visible.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(search);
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
  expect(handled).toEqual([1, 2]);
  await React.act(() => root.render(view({ dir: "missing", token: 3 }, { ...base, version: 2 })));
  expect(handled).toEqual([1, 2, 3]);
  expect(host.textContent).toContain("Flow missing was not found");
});


test("a deep link absent from the cached list refreshes before reporting a miss", async () => {
  const card: FlowCard = { id: "9", idValid: true, dir: "009-new", commandRef: "009-new", title: "New flow", status: "ready", previousStatus: null, blocked: false, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null };
  let refreshes = 0;
  const base = { cards: [] as FlowCard[], loading: false, error: null, empty: true, refreshedAt: 1, version: 1, refresh: async () => { refreshes++; } };
  const handled: number[] = [];
  const view = (flows: typeof base) => <ToastProvider><Board key="cached-miss" cwd="/project" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flows} navigation={{ dir: card.dir, token: 10 }} onNavigationHandled={token => handled.push(token)} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} /></ToastProvider>;
  await React.act(() => root.render(view(base)));
  expect(refreshes).toBe(1);
  expect(handled).toEqual([]);
  expect(host.textContent).not.toContain("was not found");
  await React.act(() => root.render(view({ ...base, cards: [card], empty: false, version: 2 })));
  expect(handled).toEqual([10]);
  expect(host.querySelector('[aria-label="Flow details"]')?.textContent).toContain("New flow");
});
