import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Toasts: typeof import("./Toasts");
let push: ReturnType<typeof import("./Toasts").useToast>;

let mount: () => Promise<void>;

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
  mount = async () => { await act(() => root.render(createElement(Toasts.ToastProvider, null, createElement(Grab)))); };
  await mount();
});

// Each test starts with no toast left over from the one before.
beforeEach(async () => { await act(() => root.render(null)); await mount(); });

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

test("an action that is not accepted keeps its toast for another press", async () => {
  let accept = false;
  await act(async () => push({ level: "info", title: "Held", action: { label: "Undo", run: () => accept } }));
  await act(async () => undoButtons()[0]!.click());
  expect(titles()).toEqual(["Held"]);
  accept = true;
  await act(async () => undoButtons()[0]!.click());
  expect(titles()).toEqual([]);
});

/** Replaces the timer functions with a manual clock: fire(ms) advances time and runs what is due. */
function manualClock() {
  const realSet = window.setTimeout;
  const realClear = window.clearTimeout;
  const realNow = Date.now;
  let now = 1_000;
  let nextHandle = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  (window as unknown as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms: number) => { const h = nextHandle++; pending.set(h, { at: now + ms, fn }); return h; }) as typeof window.setTimeout;
  (window as unknown as { clearTimeout: unknown }).clearTimeout = ((h: number) => { pending.delete(h); }) as typeof window.clearTimeout;
  Date.now = () => now;
  return {
    async advance(ms: number) {
      now += ms;
      for (const [h, t] of [...pending]) if (t.at <= now) { pending.delete(h); await act(async () => t.fn()); }
    },
    restore() { (window as unknown as { setTimeout: unknown }).setTimeout = realSet; (window as unknown as { clearTimeout: unknown }).clearTimeout = realClear; Date.now = realNow; },
  };
}

test("an undo toast keeps its remaining time while hovered or focused and resumes afterwards", async () => {
  const clock = manualClock();
  try {
    await act(async () => push({ level: "info", title: "Held", action: { label: "Undo", run: () => {} } }));
    const toastEl = () => host.querySelector<HTMLElement>(".toast")!;
    await clock.advance(6_000);
    await act(async () => { toastEl().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    await clock.advance(30_000);
    expect(titles()).toEqual(["Held"]);
    await act(async () => { toastEl().dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    await clock.advance(3_000);
    expect(titles()).toEqual(["Held"]);
    // Focus holds it too.
    await act(async () => { undoButtons()[0]!.focus(); });
    await clock.advance(30_000);
    expect(titles()).toEqual(["Held"]);
    await act(async () => { undoButtons()[0]!.blur(); });
    await clock.advance(1_100);
    expect(titles()).toEqual([]);
  } finally {
    clock.restore();
  }
});

test("hover and focus hold the clock separately: leaving with the mouse while focus is inside keeps it paused", async () => {
  const clock = manualClock();
  try {
    await act(async () => push({ level: "info", title: "Held", action: { label: "Undo", run: () => {} } }));
    const toastEl = () => host.querySelector<HTMLElement>(".toast")!;
    await act(async () => { undoButtons()[0]!.focus(); });
    await act(async () => { toastEl().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    await act(async () => { toastEl().dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    await clock.advance(30_000);
    expect(titles()).toEqual(["Held"]);
    // Blur while still hovered keeps it paused too.
    await act(async () => { toastEl().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    await act(async () => { undoButtons()[0]!.blur(); });
    await clock.advance(30_000);
    expect(titles()).toEqual(["Held"]);
    await act(async () => { toastEl().dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    await clock.advance(11_000);
    expect(titles()).toEqual([]);
  } finally {
    clock.restore();
  }
});

test("Alt+Shift+T moves focus to the newest toast's action", async () => {
  await act(async () => push({ level: "info", title: "Moved", action: { label: "Undo", run: () => {} } }));
  await act(async () => push({ level: "ok", title: "Plain" }));
  expect(document.activeElement).not.toBe(undoButtons()[0]);
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyT", altKey: true, shiftKey: true, bubbles: true })); });
  // The newest toast has no action: its first button (Dismiss) takes the focus.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Dismiss");
  expect(document.activeElement?.closest(".toast")?.textContent).toContain("Plain");
  await act(async () => push({ level: "info", title: "Two", action: { label: "Undo", run: () => {} } }));
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyT", altKey: true, shiftKey: true, bubbles: true })); });
  expect(document.activeElement).toBe(undoButtons()[0]!);
  expect(host.querySelector(".toasts")?.getAttribute("aria-label")).toContain("Alt+Shift+T");
});
