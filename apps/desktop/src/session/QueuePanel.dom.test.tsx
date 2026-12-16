import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { QueueEdit, QueuedPrompt } from "./reducer";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let QueuePanel: typeof import("./QueuePanel").QueuePanel;
let createElement: typeof import("react").createElement;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  QueuePanel = (await import("./QueuePanel")).QueuePanel;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const queue: QueuedPrompt[] = [
  { id: 1, text: "Check for pull requests on this task" },
  { id: 2, text: "Then run the tests" },
  { id: 3, text: "Start the issue", issueLaunchId: "launch-1" },
];
const calls: string[] = [];
const mount = (items: QueuedPrompt[], busy = true, withSide = false) =>
  act(() => root.render(createElement(QueuePanel, { queue: items, busy,
    ...(withSide ? { onSide: (i: number) => { calls.push("side " + i); } } : {}),
    onForce: (i: number) => calls.push("force " + i), onEdit: (id: number, edit: QueueEdit) => calls.push(`edit ${id} ${typeof edit === "string" ? edit : edit.draft}`), onRemove: (i: number) => calls.push("remove " + i) })));
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

test("an empty queue shows no panel", async () => {
  await mount([]);
  expect(host.querySelector(".queue-panel")).toBeNull();
});

test("a message the assistant queued is marked, one the operator typed is not", async () => {
  await mount([{ id: 1, text: "from chat", source: "assistant" }, { id: 2, text: "typed" }]);
  const rows = [...host.querySelectorAll(".queue-row")];
  expect(rows[0]!.querySelector(".queue-row-source")?.textContent).toBe("From the assistant");
  expect(rows[1]!.querySelector(".queue-row-source")).toBeNull();
});

test("each queued message is a row, in order, with Send now, Edit and Delete", async () => {
  calls.length = 0;
  await mount(queue);
  expect(host.querySelector(".queue-panel-title")?.textContent).toBe("Queued · 3");
  expect([...host.querySelectorAll(".queue-row-text")].map(el => el.textContent)).toEqual(queue.map(q => q.text));
  await act(() => button("Send queued message 2 now")!.click());
  await act(() => button("Edit queued message 1")!.click());
  await act(() => button("Delete queued message 3")!.click());
  expect(calls).toEqual(["force 1", "edit 1 begin", "remove 2"]);
});

test("a message the app queued itself cannot be edited", async () => {
  await mount(queue);
  expect(button("Edit queued message 3")).toBeNull();
  expect(button("Send queued message 3 now")).not.toBeNull();
});

test("while a turn runs the panel says Send now stops it", async () => {
  await mount(queue, true);
  expect(host.querySelector(".queue-panel-help")?.textContent).toContain("stops the turn");
  await mount(queue, false);
  expect(host.querySelector(".queue-panel-help")?.textContent).toBe("Sent in order.");
});

test("the edit field stays in the queue row, preserves the other rows and returns focus on cancel", async () => {
  const edited = (draft: string) => [{ ...queue[0]!, editDraft: draft }, ...queue.slice(1)];
  calls.length = 0;
  await mount(edited("a revised message"));
  const area = host.querySelector<HTMLTextAreaElement>('[aria-label="Queued message 1"]')!;
  expect(area.value).toBe("a revised message");
  expect(document.activeElement).toBe(area);
  expect(host.querySelector(".queue-panel-help")?.textContent).toContain("until you save or cancel");
  expect(button("Edit queued message 2")).not.toBeNull();
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "new text");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(calls).toContain("edit 1 new text");
  await act(() => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(calls).toContain("edit 1 save");
  await mount(edited("  "));
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  await act(() => { area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(calls).toContain("edit 1 cancel");
  await mount(queue);
  expect(document.activeElement).toBe(button("Edit queued message 1"));
});

test("Side is independent of Send now and only offered for ordinary queued messages while busy", async () => {
  calls.length = 0;
  await mount(queue, true, true);
  expect(button("Ask queued message 3 as Side")).toBeNull();
  button("Ask queued message 2 as Side")?.click();
  expect(calls).toEqual(["side 1"]);
  await mount(queue, false, true);
  expect(button("Ask queued message 2 as Side")).toBeNull();
});
