import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { BrowserFrame, BrowserInput } from "../platform/panels";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let ChromeView: typeof import("./ChromeView").ChromeView;

const sent: { tab: number; e: BrowserInput }[] = [];
const io = {
  frames: async (_on: (f: BrowserFrame) => void) => {},
  frame: async () => new ArrayBuffer(0),
  input: async (tab: number, e: BrowserInput) => void sent.push({ tab, e }),
};

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ChromeView = (await import("./ChromeView")).ChromeView;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
  await act(() => root.render(createElement(ChromeView, { tab: 5, io })));
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const keyDowns = () => sent.filter((s) => s.e.kind === "key" && s.e.type === "keyDown").map((s) => (s.e as { key: string }).key);

test("a press on the page takes the keyboard, and the keys typed then go to the page's tab", () => {
  const canvas = host.querySelector("canvas")!;
  const keys = host.querySelector("textarea")!;
  (document.activeElement as HTMLElement | null)?.blur?.();
  canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 }));
  expect(document.activeElement).toBe(keys);
  for (const key of ["k", "e", "y"]) {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true }));
  }
  expect(keyDowns()).toEqual(["k", "e", "y"]);
  expect(sent.every((s) => s.tab === 5)).toBe(true);
  expect(sent.some((s) => s.e.kind === "mouse" && s.e.type === "mousePressed")).toBe(true);
});

test("keys reach the page when the view itself holds the focus", () => {
  sent.length = 0;
  const view = host.querySelector<HTMLElement>(".chrome-view")!;
  view.focus();
  expect(document.activeElement).toBe(view);
  view.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true }));
  expect(keyDowns()).toEqual(["a"]);
});

test("a page of its own size is shown whole, in proportion and never enlarged", async () => {
  const { fitted } = await import("./ChromeView");
  // The panel's own page, with the rounding of a fractional panel width.
  expect(fitted({ width: 480, height: 700 }, 480, 700)).toBeNull();
  expect(fitted({ width: 481, height: 700 }, 480, 699)).toBeNull();
  expect(fitted({ width: 0, height: 0 }, 480, 700)).toBeNull();
  // A phone in a wide panel, a phone in a low one, a desktop page in a narrow panel.
  expect(fitted({ width: 390, height: 600 }, 480, 700)).toEqual({ width: 390, height: 600 });
  expect(fitted({ width: 390, height: 800 }, 480, 400)).toEqual({ width: 195, height: 400 });
  expect(fitted({ width: 1280, height: 800 }, 480, 700)).toEqual({ width: 480, height: 300 });
});

test("app shortcuts are left to the app", () => {
  sent.length = 0;
  host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", metaKey: true, bubbles: true, cancelable: true }));
  expect(sent).toEqual([]);
});

test("a native select-all consumed by WebKit reaches Chromium before paste", () => {
  sent.length = 0;
  const canvas = host.querySelector("canvas")!;
  const keys = host.querySelector("textarea")!;
  canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  keys.select();
  keys.dispatchEvent(new Event("select"));
  keys.dispatchEvent(new Event("select"));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { getData: () => "replacement" } });
  keys.dispatchEvent(paste);
  expect(sent.map(item => item.e).filter(event => event.kind !== "mouse")).toEqual([
    { kind: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: 4 },
    { kind: "key", type: "keyUp", key: "a", code: "KeyA", keyCode: 65, modifiers: 4 },
    { kind: "text", text: "replacement" },
  ]);
});

test("Cmd+C and Cmd+X go to the host as one copy each, never as plain keys", () => {
  sent.length = 0;
  const keys = host.querySelector("textarea")!;
  keys.dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC", metaKey: true, bubbles: true, cancelable: true }));
  // The Edit menu may turn the same chord into a copy event too: it is the same copy.
  keys.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true }));
  keys.dispatchEvent(new KeyboardEvent("keyup", { key: "c", code: "KeyC", metaKey: true, bubbles: true, cancelable: true }));
  expect(sent.map((s) => s.e)).toEqual([{ kind: "copy", cut: false }]);
});

test("a cut that reaches the view only as a cut event is still sent", async () => {
  await new Promise((r) => setTimeout(r, 320));
  sent.length = 0;
  host.querySelector("textarea")!.dispatchEvent(new Event("cut", { bubbles: true, cancelable: true }));
  expect(sent.map((s) => s.e)).toEqual([{ kind: "copy", cut: true }]);
});

test("the next choosable option skips disabled ones and wraps", async () => {
  const { nextEnabled } = await import("./ChromeView");
  const o = (label: string, disabled = false) => ({ label, disabled, group: "" });
  const options = [o("a"), o("b", true), o("c")];
  expect(nextEnabled(options, 0, 1)).toBe(2);
  expect(nextEnabled(options, 2, 1)).toBe(0);
  expect(nextEnabled(options, 0, -1)).toBe(2);
  expect(nextEnabled([o("x", true)], 0, 1)).toBe(0);
});

test("a page's select opens over the canvas: keys choose, a press beside it closes it unchanged", async () => {
  const picks: Array<number | null> = [];
  const menu = { options: [{ label: "alpha", disabled: false, group: "" }, { label: "beta", disabled: true, group: "" }, { label: "gamma", disabled: false, group: "" }], selected: 0 };
  const render = (open: boolean) => root.render(createElement(ChromeView, { tab: 5, io, menu: open ? menu : null, onMenuPick: (i: number | null) => void picks.push(i) }));
  await act(() => render(true));
  const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect([...list.querySelectorAll('[role="option"]')].map((x) => x.textContent)).toEqual(["alpha", "beta", "gamma"]);
  expect(list.querySelector('[aria-selected="true"]')!.textContent).toBe("alpha");
  // Down skips the disabled option; Enter chooses.
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
  expect(list.querySelector('[aria-selected="true"]')!.textContent).toBe("gamma");
  sent.length = 0;
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(picks).toEqual([2]);
  // The menu's keys never reach the page.
  expect(sent).toEqual([]);

  // A press on the page while the menu is open only closes it.
  await act(() => render(true));
  sent.length = 0;
  host.querySelector("canvas")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 }));
  expect(picks).toEqual([2, null]);
  expect(sent).toEqual([]);
  await act(() => render(false));
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

test("a date picker opens over the canvas with the page's value: Enter applies the new one, a press beside it closes it", async () => {
  const done: Array<string | null> = [];
  const picker = { input: "date" as const, value: "2026-12-13", min: "2026-01-01", max: "", step: "" };
  const render = (open: boolean) => root.render(createElement(ChromeView, { tab: 5, io, picker: open ? picker : null, onPickerDone: (v: string | null) => void done.push(v) }));
  await act(() => render(true));
  const field = host.querySelector<HTMLInputElement>('.chrome-picker input')!;
  expect([field.type, field.value, field.min]).toEqual(["date", "2026-12-13", "2026-01-01"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "2027-01-02");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  sent.length = 0;
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(done).toEqual(["2027-01-02"]);
  // The picker's keys never reach the page.
  expect(sent).toEqual([]);

  await act(() => render(true));
  host.querySelector("canvas")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 }));
  expect(done).toEqual(["2027-01-02", null]);
  expect(sent).toEqual([]);
  await act(() => render(false));
  expect(host.querySelector(".chrome-picker")).toBeNull();
});
