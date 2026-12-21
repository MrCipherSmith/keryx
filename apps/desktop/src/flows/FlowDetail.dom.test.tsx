import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";

const card: FlowCard = { id: "1", idValid: true, dir: "001-test", commandRef: "001-test", title: "Example flow", status: "ready", previousStatus: null, blocked: false, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null, hasIssue: true };
let deferredAction: Promise<unknown> | null = null;
let detailCard = card;
let deferredRead: Promise<unknown> | null = null;
const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
// bun keeps a mocked module for the whole process: keep the real one to put back when this file ends.
const realBackend = { ...(await import("../platform/backend")) };
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "flows_action" && deferredAction) return deferredAction;
    if (command === "flows_get" && args?.dir === card.dir && deferredRead) return deferredRead;
    if (command === "flows_get") return { card: detailCard, criteria: detailCard.status === "initializing" ? [{ id: "AC1", text: "Test", kind: null }] : [], tasks: [], journal: [], docs: { description: null, plan: null, context: null }, signatures: [], completionAttempts: [] };
    return { ok: true, exitCode: 0, stdout: "", stderr: "" };
  },
  backend: async () => ({ kind: "none" }), isTauri: () => false, listen: async () => () => {},
}));
let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let Panel: typeof import("./FlowDetail").FlowDetailPanel;
const opened: string[] = [];

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ({ FlowDetailPanel: Panel } = await import("./FlowDetail"));
  host = document.createElement("div"); document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => { await React.act(() => root.unmount()); host.remove(); await unregisterDom(); mock.module("../platform/backend", () => realBackend); });

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll("button")).find((el) => el.querySelector(".menu-label")?.textContent?.trim() === text || el.textContent?.trim() === text);
}

test("secondary actions live in a text menu and retain their behavior", async () => {
  await React.act(async () => root.render(<Panel cwd="/project" card={card} version={1} linked={[]} onWorkOn={() => {}} onOpenIssue={(dir) => opened.push(dir)} onChanged={() => {}} />));
  const trigger = button("Actions");
  expect(trigger).not.toBeUndefined();
  // Only the one primary step sits outside the menu, filled; the rest wait in the menu.
  expect(button("Start")?.className).toContain("btn-primary");
  expect(host.querySelectorAll(".btn-primary").length).toBe(1);
  await React.act(async () => trigger?.click());
  expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector('[role="menu"][aria-label="Flow actions"]')).not.toBeNull();
  expect(button("Criteria frozen")?.disabled).toBe(true);
  expect(host.textContent).toContain("The acceptance criteria are already frozen.");
  await React.act(async () => Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent?.includes("Start"))?.click());
  expect(calls.some((c) => c.command === "flows_action" && c.args?.dir === card.dir && (c.args.action as { type: string }).type === "start")).toBe(true);
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await React.act(async () => trigger?.click());
  await React.act(async () => button("Open source issue")?.click());
  expect(opened).toEqual([card.dir]);
  await React.act(async () => trigger?.click());
  await React.act(async () => button("Terminal commands")?.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Mark implemented");
});


test("a late mutation does not close a newly opened form", async () => {
  let resolveAction: (value: unknown) => void = () => {};
  deferredAction = new Promise(resolve => { resolveAction = resolve; });
  // The criteria count is the card's own (`acTotal`), the same one the Needs-you list reads.
  detailCard = { ...card, status: "initializing", acTotal: 1 };
  await React.act(async () => root.render(<Panel key="pending" cwd="/project" card={detailCard} version={1} linked={[]} onWorkOn={() => {}} onChanged={() => {}} />));
  await React.act(async () => button("Actions")?.click());
  await React.act(async () => button("Freeze criteria…")?.click());
  // The primary step outside the menu carries the same words now: confirm inside the dialog, not on the first match.
  const confirm = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((el) => el.textContent?.trim() === "Freeze criteria");
  await React.act(async () => confirm?.click());
  expect(calls.some(c => c.command === "flows_action" && (c.args?.action as { type: string }).type === "freeze")).toBe(true);
  await React.act(async () => button("Cancel")?.click());
  await React.act(async () => button("Actions")?.click());
  await React.act(async () => button("Terminal commands")?.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Mark implemented");
  await React.act(async () => resolveAction({ ok: true, exitCode: 0, stdout: "", stderr: "" }));
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Mark implemented");
  deferredAction = null;
  detailCard = card;
});


test("late detail response cannot replace the selected Flow", async () => {
  const { FlowsBoard } = await import("./FlowsBoard");
  const second = { ...card, id: "2", dir: "002-test", title: "Flow B" };
  let resolveRead: (value: unknown) => void = () => {};
  deferredRead = new Promise(resolve => { resolveRead = resolve; });
  detailCard = second;
  const flows = { cards: [card, second], loading: false, error: null, empty: false, refreshedAt: 1, version: 1, refresh: async () => {} };
  const view = (dir: string, token: number) => <FlowsBoard filters={{ query: "", owner: "" }} onFiltersChange={() => {}} key="late" cwd="/project" flows={flows} navigation={{ dir, token }} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />;
  try {
    await React.act(async () => root.render(view(card.dir, 1)));
    expect(host.querySelector(".workspace-detail")?.textContent).toContain(card.title);
    await React.act(async () => root.render(view(second.dir, 2)));
    await React.act(async () => resolveRead({ card: { ...card, title: "Stale result A" }, criteria: [], tasks: [], journal: [], docs: {} }));
    expect(host.querySelector(".workspace-detail")?.textContent).toContain("Flow B");
    expect(host.querySelector(".workspace-detail")?.textContent).not.toContain("Stale result A");
  } finally { deferredRead = null; detailCard = card; }
});

test("a late command failure reports its originating flow without changing the new panel", async () => {
  const { FlowsBoard } = await import("./FlowsBoard");
  const { ToastProvider } = await import("../components/Toasts");
  const second = { ...card, id: "2", dir: "002-test", title: "Flow B" };
  let resolveAction: (value: unknown) => void = () => {};
  deferredAction = new Promise(resolve => { resolveAction = resolve; });
  detailCard = card;
  const flows = { cards: [card, second], loading: false, error: null, empty: false, refreshedAt: 1, version: 1, refresh: async () => {} };
  const view = (dir: string, token: number) => <ToastProvider><FlowsBoard filters={{ query: "", owner: "" }} onFiltersChange={() => {}} key="late-action" cwd="/project" flows={flows} navigation={{ dir, token }} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} /></ToastProvider>;
  try {
    await React.act(async () => root.render(view(card.dir, 1)));
    await React.act(async () => button("Actions")?.click());
    await React.act(async () => button("Start")?.click());
    detailCard = second;
    await React.act(async () => root.render(view(second.dir, 2)));
    await React.act(async () => resolveAction({ ok: false, exitCode: 3, stdout: "", stderr: "command refused" }));
    expect(host.querySelector('.toast-error')?.textContent).toContain("#1");
    expect(host.querySelector('.toast-error')?.textContent).toContain("command refused");
    expect(host.querySelector('.workspace-detail')?.textContent).toContain("Flow B");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  } finally { deferredAction = null; detailCard = card; }
});

test("nested Escape does not close inline Flow details", async () => {
  const { FlowsBoard } = await import("./FlowsBoard");
  const flows = { cards: [card], loading: false, error: null, empty: false, refreshedAt: 1, version: 1, refresh: async () => {} };
  await React.act(async () => root.render(<FlowsBoard filters={{ query: "", owner: "" }} onFiltersChange={() => {}} key="escape" cwd="/project" flows={flows} navigation={{ dir: card.dir, token: 1 }} linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />));
  const escape = async (target: Element | null | undefined) => {
    if (!target) throw new Error("Missing Escape target");
    await React.act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  };
  await React.act(() => button("Actions")?.click());
  await escape(host.querySelector('[role="menuitem"]'));
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(host.querySelector(".workspace-detail")).not.toBeNull();
  await React.act(() => button("Actions")?.click());
  await React.act(() => button("Terminal commands")?.click());
  await escape(host.querySelector('[role="dialog"]'));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector(".workspace-detail")).not.toBeNull();
  await escape(button("Actions"));
  expect(host.querySelector(".workspace-detail")).toBeNull();
});
