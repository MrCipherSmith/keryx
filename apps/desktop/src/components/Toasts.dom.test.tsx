import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Toasts: typeof import("./Toasts");
let push: ReturnType<typeof import("./Toasts").useToast>;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  Toasts = await import("./Toasts");
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
  const Grab = () => { push = Toasts.useToast(); return null; };
  await act(() => root.render(createElement(Toasts.ToastProvider, null, createElement(Grab))));
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const titles = () => [...host.querySelectorAll(".toast-title")].map((e) => e.textContent);
const undoButtons = () => [...host.querySelectorAll<HTMLButtonElement>("button.toast-action")];

test("an action toast renders a named button that runs the action and closes the toast", async () => {
  let ran = 0;
  await act(async () => push({ level: "info", title: "Moved", action: { label: "Undo", run: () => { ran++; } } }));
  expect(undoButtons().map((b) => b.textContent)).toEqual(["Undo"]);
  await act(async () => undoButtons()[0]!.click());
  expect(ran).toBe(1);
  expect(titles()).toEqual([]);
});

test("a new undo toast replaces the earlier one without running its action", async () => {
  let first = 0;
  let second = 0;
  await act(async () => push({ level: "info", title: "One", action: { label: "Undo", run: () => { first++; } } }));
  await act(async () => push({ level: "ok", title: "Plain" }));
  await act(async () => push({ level: "info", title: "Two", action: { label: "Undo", run: () => { second++; } } }));
  expect(titles()).toEqual(["Plain", "Two"]);
  expect(undoButtons()).toHaveLength(1);
  await act(async () => undoButtons()[0]!.click());
  expect([first, second]).toEqual([0, 1]);
});

test("an undo toast lasts 10 s, a plain one 4 s, an error until dismissed", async () => {
  const realSet = window.setTimeout;
  const delays: number[] = [];
  (window as unknown as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms: number) => { delays.push(ms); return realSet(fn, 1_000_000); }) as typeof window.setTimeout;
  try {
    await act(async () => push({ level: "info", title: "U", action: { label: "Undo", run: () => {} } }));
    await act(async () => push({ level: "ok", title: "P" }));
    await act(async () => push({ level: "error", title: "E" }));
    await act(async () => push({ level: "info", title: "Own", ms: 2500 }));
  } finally {
    (window as unknown as { setTimeout: unknown }).setTimeout = realSet;
  }
  expect(delays).toEqual([10_000, 4000, 2500]);
});
