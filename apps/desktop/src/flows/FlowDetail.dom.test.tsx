import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";

const card: FlowCard = { id: "1", idValid: true, dir: "001-test", commandRef: "001-test", title: "Example flow", status: "ready", previousStatus: null, blocked: false, owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null, hasIssue: true };
const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "flows_get") return { card, criteria: [], tasks: [], journal: [], docs: { description: null, plan: null, context: null }, signatures: [], completionAttempts: [] };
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
afterAll(async () => { await React.act(() => root.unmount()); host.remove(); await unregisterDom(); });

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll("button")).find((el) => el.querySelector(".menu-label")?.textContent?.trim() === text || el.textContent?.trim() === text);
}

test("secondary actions live in a text menu and retain their behavior", async () => {
  await React.act(async () => root.render(<Panel cwd="/project" card={card} version={1} linked={[]} onWorkOn={() => {}} onOpenIssue={(dir) => opened.push(dir)} onChanged={() => {}} />));
  const trigger = button("Actions");
  expect(trigger).not.toBeUndefined();
  expect(button("Start")).toBeUndefined();
  await React.act(async () => trigger?.click());
  expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector('[role="menu"][aria-label="Flow actions"]')).not.toBeNull();
  expect(button("Criteria frozen")?.disabled).toBe(true);
  expect(host.textContent).toContain("The acceptance criteria are already frozen.");
  await React.act(async () => button("Start")?.click());
  expect(calls.some((c) => c.command === "flows_action" && c.args?.dir === card.dir && (c.args.action as { type: string }).type === "start")).toBe(true);
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await React.act(async () => trigger?.click());
  await React.act(async () => button("Open source issue")?.click());
  expect(opened).toEqual([card.dir]);
  await React.act(async () => trigger?.click());
  await React.act(async () => button("Terminal commands")?.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Mark implemented");
});
