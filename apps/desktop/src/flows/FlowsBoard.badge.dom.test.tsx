import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { useFlows } from "./useFlows";

// The Blocked badge on a flow card is a button: it opens a popover with the block reason and one Unblock action.

const card: FlowCard = { id: "7", idValid: true, dir: "007-stuck", commandRef: "007-stuck", title: "Stuck flow", status: "blocked", previousStatus: "in-progress", blocked: true, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null };
let getImpl: (() => Promise<unknown>) | null = null;
let actionImpl: (() => Promise<unknown>) | null = null;
const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
const realBackend = { ...(await import("../platform/backend")) };
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "flows_get" && getImpl) return getImpl();
    if (command === "flows_action" && actionImpl) return actionImpl();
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

const detailOf = (detail: string) => ({ card, criteria: [], tasks: [], journal: [{ at: "1", event: "blocked", detail }], docs: { description: null, plan: null, context: null }, signatures: [], completionAttempts: [] });
const flush = () => React.act(async () => { await new Promise(r => setTimeout(r, 0)); });
const close = () => React.act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

test("the badge is a styled button with a 24px target and hover and focus styles", async () => {
  await render();
  const b = badge()!;
  expect(b.classList.contains("badge-button")).toBe(true);
  expect(b.querySelector(".badge.badge-danger")?.textContent).toBe("Blocked");
  const css = readFileSync(new URL("../styles/components.css", import.meta.url), "utf8");
  const rule = css.match(/\.badge-button \{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toContain("border: 0");
  expect(rule).toContain("min-height: 24px");
  expect(css).toContain(".badge-button:hover");
  expect(css).toContain(".badge-button:focus-visible");
});

test("the menu's name carries the reason, so a screen reader announces it", async () => {
  getImpl = null;
  await render();
  await React.act(async () => badge()?.click());
  await flush();
  expect(host.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe("Flow #7 is blocked. waiting on the vendor key");
  await close();
});

test("a failed reason read says so, not 'No reason recorded.'", async () => {
  getImpl = async () => { throw new Error("boom"); };
  await render();
  await React.act(async () => badge()?.click());
  await flush();
  const text = host.querySelector('[role="menu"]')?.textContent ?? "";
  expect(text).toContain("Could not read the reason");
  expect(text).not.toContain("No reason recorded.");
  await close();
  getImpl = null;
});

test("a late reason of an earlier opening never overwrites a newer one", async () => {
  const pending: Array<(v: unknown) => void> = [];
  getImpl = () => new Promise(resolve => { pending.push(resolve); });
  await render();
  await React.act(async () => badge()?.click());
  await close();
  await React.act(async () => badge()?.click());
  expect(pending.length).toBe(2);
  await React.act(async () => { pending[1]!(detailOf("newer reason")); });
  await React.act(async () => { pending[0]!(detailOf("older reason")); });
  expect(host.querySelector('[role="menu"]')?.textContent).toContain("newer reason");
  expect(host.querySelector('[role="menu"]')?.textContent).not.toContain("older reason");
  await close();
  getImpl = null;
});

test("Unblock while an unblock runs is refused: one command, however often it is pressed", async () => {
  let release: (v: unknown) => void = () => {};
  actionImpl = () => new Promise(resolve => { release = resolve; });
  calls.length = 0;
  await render();
  for (let i = 0; i < 2; i++) {
    await React.act(async () => badge()?.click());
    await flush();
    const item = host.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    await React.act(async () => item.click());
  }
  expect(calls.filter(c => c.command === "flows_action").length).toBe(1);
  await React.act(async () => { release({ ok: true, exitCode: 0, stdout: "", stderr: "" }); });
  actionImpl = null;
});

test("while another caller runs an action on the flow, the menu's Unblock is disabled", async () => {
  let release: (v: unknown) => void = () => {};
  actionImpl = () => new Promise(resolve => { release = resolve; });
  const { useFlowAction } = await import("./useFlowAction");
  let other: ReturnType<typeof useFlowAction> | null = null;
  function Other() { other = useFlowAction("/p", card.dir, card.id, () => {}); return null; }
  // The Other component stands for the detail panel: a second caller of the same flow.
  await React.act(async () => root.render(
    <ToastProvider>
      <FlowsBoard cwd="/p" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={flows}
        linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />
      <Other />
    </ToastProvider>,
  ));
  await close();
  await React.act(async () => badge()?.click());
  await flush();
  expect(host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.disabled).toBe(false);
  await React.act(async () => { void other!.run({ type: "freeze" } as never, "Freeze"); });
  expect(host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.disabled).toBe(true);
  await React.act(async () => { release({ ok: true, exitCode: 0, stdout: "", stderr: "" }); });
  actionImpl = null;
  await close();
});

test("the focused Unblock item points at the reason text, so a screen reader reads it", async () => {
  getImpl = null;
  await render();
  await React.act(async () => badge()?.click());
  await flush();
  const item = host.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  const describedBy = item.getAttribute("aria-describedby");
  if (!describedBy) throw new Error("the menu item has no aria-describedby");
  const reason = document.getElementById(describedBy);
  expect(reason?.textContent).toContain("waiting on the vendor key");
  await close();
});
