import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { TabItem, TabsProps } from "./Tabs";

// Tabs: roles and ids, the keyboard model, the look in components.css, the scroll that keeps the chosen tab
// in view, and the failure scenarios. happy-dom lays nothing out, so the scroll tests stub
// getBoundingClientRect with a small model of the row (`layout`) and count the writes to scrollLeft.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Tabs: (props: TabsProps) => import("react").ReactElement;
let tabPanelProps: typeof import("./Tabs").tabPanelProps;

const g = globalThis as { ResizeObserver?: unknown };
let nativeResizeObserver: unknown;
let nativeRect: typeof Element.prototype.getBoundingClientRect;
let nativeScrollIntoView: typeof Element.prototype.scrollIntoView;
let nativeFocus: typeof HTMLElement.prototype.focus;
let scrollIntoViewCalls = 0;
/** Every focus() call, with the options it was given: happy-dom ignores them, so this is the only way to see `preventScroll`. */
const focusCalls: Array<{ el: HTMLElement; options: FocusOptions | undefined }> = [];

/** The browser's ResizeObserver, replaced by one the test can fire and inspect. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element): void {
    this.observed.push(target);
  }
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  /** The browser telling the callback that the row changed size. */
  fire(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

/**
 * The geometry the stubbed getBoundingClientRect answers with: the row is `rowWidth` wide at `rowLeft`,
 * every tab is `tabWidth` wide unless `widths` says otherwise, and a tab's left edge moves with the row's scrollLeft.
 */
const layout = { rowLeft: 100, rowWidth: 300, tabWidth: 100, widths: [] as number[] };
const widthAt = (index: number): number => layout.widths[index] ?? layout.tabWidth;
const box = (left: number, width: number): DOMRect =>
  ({ left, right: left + width, top: 0, bottom: 32, width, height: 32, x: left, y: 0, toJSON() {} }) as DOMRect;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  const mod = await import("./Tabs");
  Tabs = mod.Tabs;
  tabPanelProps = mod.tabPanelProps;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);

  nativeResizeObserver = g.ResizeObserver;
  nativeRect = Element.prototype.getBoundingClientRect;
  nativeScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const row = this.parentElement;
    if (this.getAttribute("role") === "tablist") return box(layout.rowLeft, layout.rowWidth);
    if (this.getAttribute("role") === "tab" && row) {
      const index = Array.from(row.children).indexOf(this);
      let start = 0;
      for (let i = 0; i < index; i++) start += widthAt(i);
      return box(layout.rowLeft + start - row.scrollLeft, widthAt(index));
    }
    return nativeRect.call(this);
  };
  Element.prototype.scrollIntoView = function (): void {
    scrollIntoViewCalls += 1;
  };
  nativeFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions): void {
    focusCalls.push({ el: this, options });
    nativeFocus.call(this, options);
  };
});

beforeEach(async () => {
  await act(() => root.render(null));
  layout.rowLeft = 100;
  layout.rowWidth = 300;
  layout.tabWidth = 100;
  layout.widths = [];
  scrollIntoViewCalls = 0;
  focusCalls.length = 0;
  FakeResizeObserver.instances = [];
  g.ResizeObserver = FakeResizeObserver;
});

afterAll(async () => {
  await act(() => root.unmount());
  Element.prototype.getBoundingClientRect = nativeRect;
  Element.prototype.scrollIntoView = nativeScrollIntoView;
  HTMLElement.prototype.focus = nativeFocus;
  g.ResizeObserver = nativeResizeObserver;
  await unregisterDom();
});

const item = (id: string, extra: Partial<TabItem> = {}): TabItem => ({ id, label: id.toUpperCase(), ...extra });
const ABC: TabItem[] = [item("a"), item("b"), item("c")];
const many = (n: number): TabItem[] => Array.from({ length: n }, (_, i) => item(`t${i}`));

const props = (over: Partial<TabsProps> = {}): TabsProps => ({ label: "Sections", tabs: ABC, value: "a", onChange: () => {}, ...over });
const mount = (over: Partial<TabsProps> = {}) => act(() => root.render(createElement(Tabs, props(over))));

/** A parent that keeps `value` itself: the tab chosen by onChange is the one drawn as chosen on the next render. */
function controlled(tabs: TabItem[], initial: string | null, over: Partial<TabsProps> = {}) {
  const calls: string[] = [];
  let value = initial;
  const show = (): void =>
    root.render(
      createElement(
        Tabs,
        props({
          ...over,
          tabs,
          value,
          onChange: (id) => {
            calls.push(id);
            value = id;
            show();
          },
        }),
      ),
    );
  return { calls, show: () => act(() => show()) };
}

const tabEls = (): HTMLButtonElement[] => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
function tabAt(index: number): HTMLButtonElement {
  const el = tabEls()[index];
  if (!el) throw new Error(`no tab at index ${index}; ${tabEls().length} tabs are rendered`);
  return el;
}
function rowEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[role="tablist"]');
  if (!el) throw new Error("no tablist is rendered");
  return el;
}
function focusTab(index: number): void {
  tabAt(index).focus();
  expect(document.activeElement).toBe(tabAt(index));
}
/** The focus() calls made since focusCalls was last cleared, as [index of the tab, options]. */
const focusedTabs = () => focusCalls.map((call) => [tabEls().indexOf(call.el as HTMLButtonElement), call.options]);
async function pressOn(target: Element, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}
const press = (key: string, init?: KeyboardEventInit) => pressOn(document.activeElement ?? host, key, init);

/** Replaces scrollLeft on one element with an accessor that records every value written to it. */
function watchScroll(el: HTMLElement): number[] {
  let left = el.scrollLeft;
  const writes: number[] = [];
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    get: () => left,
    set: (next: number) => {
      left = next;
      writes.push(next);
    },
  });
  return writes;
}

// ---- AC1: roles, selection, click, ids ----

test("AC1: one tablist named by its label holds one button[role=tab] per item, in order", async () => {
  await mount({ value: "b" });
  const lists = document.querySelectorAll('[role="tablist"]');
  expect(lists.length).toBe(1);
  expect(rowEl().getAttribute("aria-label")).toBe("Sections");
  expect(rowEl().getAttribute("aria-orientation")).toBe("horizontal");
  expect(tabEls().map((t) => `${t.tagName}:${t.getAttribute("type")}`)).toEqual(["BUTTON:button", "BUTTON:button", "BUTTON:button"]);
  expect(tabEls().map((t) => t.textContent)).toEqual(["A", "B", "C"]);
  expect(tabEls().every((t) => t.parentElement === rowEl())).toBe(true);
});

test("AC1: the className prop is added to the row after tabstrip and nowhere else; without it the row's class is exactly tabstrip", async () => {
  await mount({ className: "place-me" });
  expect(rowEl().className).toBe("tabstrip place-me");
  expect(tabEls().map((t) => t.className)).toEqual(["tabstrip-tab", "tabstrip-tab", "tabstrip-tab"]);
  await mount();
  expect(rowEl().className).toBe("tabstrip");
});

test("AC1: exactly the item whose id equals value is aria-selected, and no other class or attribute marks it", async () => {
  await mount({ value: "b" });
  expect(tabEls().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
  expect(tabEls().map((t) => t.className)).toEqual(["tabstrip-tab", "tabstrip-tab", "tabstrip-tab"]);
  const chosen = tabAt(1);
  const other = tabAt(0);
  expect(chosen.getAttributeNames().sort()).toEqual(other.getAttributeNames().sort());
  const differing = chosen.getAttributeNames().filter((name) => chosen.getAttribute(name) !== other.getAttribute(name));
  expect(differing.sort()).toEqual(["aria-selected", "tabindex"]);
});

test("AC1: onChange fires with the clicked id and not for the tab that is already chosen", async () => {
  const calls: string[] = [];
  await mount({ value: "b", onChange: (id) => calls.push(id) });
  await act(async () => {
    tabAt(1).click();
  });
  expect(calls).toEqual([]);
  await act(async () => {
    tabAt(2).click();
  });
  await act(async () => {
    tabAt(0).click();
  });
  expect(calls).toEqual(["c", "a"]);
});

test("AC1: with idBase every tab gets a derived id and the chosen tab points at the panel tabPanelProps describes", async () => {
  await act(() =>
    root.render(
      createElement("div", null, createElement(Tabs, props({ value: "b", idBase: "nav" })), createElement("div", tabPanelProps("nav", "b"), "panel B")),
    ),
  );
  expect(tabEls().map((t) => t.id)).toEqual(["nav-tab-a", "nav-tab-b", "nav-tab-c"]);
  expect(tabEls().map((t) => t.getAttribute("aria-controls"))).toEqual([null, tabPanelProps("nav", "b").id, null]);
  const panel = document.getElementById(tabPanelProps("nav", "b").id);
  expect(panel?.getAttribute("role")).toBe("tabpanel");
  expect(panel?.getAttribute("aria-labelledby")).toBe("nav-tab-b");
  expect(document.getElementById(panel?.getAttribute("aria-labelledby") ?? "")).toBe(tabAt(1));
  expect(tabPanelProps("nav", "c")).toEqual({ id: "nav-panel-c", role: "tabpanel", "aria-labelledby": "nav-tab-c" });
});

test("AC1: without idBase the tabs carry no id and no aria-controls", async () => {
  await mount({ value: "b" });
  expect(tabEls().every((t) => !t.hasAttribute("id") && !t.hasAttribute("aria-controls"))).toBe(true);
});

test("a tab shows an icon before its label and a neutral count after it; a count of 0 is shown", async () => {
  await mount({ tabs: [item("a", { icon: "chat", count: 3 }), item("b", { count: 0 }), item("c")], value: "a" });
  expect(tabAt(0).textContent).toBe("A3");
  expect(Array.from(tabAt(0).children).map((c) => c.localName)).toEqual(["svg", "span"]);
  expect(tabAt(0).querySelector("svg")?.getAttribute("width")).toBe("14");
  expect(tabAt(0).querySelector(".badge-neutral")?.textContent).toBe("3");
  expect(tabAt(1).querySelector(".badge-neutral")?.textContent).toBe("0");
  expect(tabAt(2).children.length).toBe(0);
});

test("a countLabel is read after the count and hides the visible badge; without a count it shows nothing", async () => {
  await mount({ tabs: [item("a", { count: 3, countLabel: "running" }), item("b", { countLabel: "running" }), item("c", { count: 2 })], value: "a" });
  expect(tabAt(0).querySelector(".badge")?.getAttribute("aria-hidden")).toBe("true");
  expect(tabAt(0).querySelector(".sr-only")?.textContent).toBe("3 running");
  expect(tabAt(1).children.length).toBe(0);
  expect(tabAt(2).querySelector(".badge")?.hasAttribute("aria-hidden")).toBe(false);
  expect(tabAt(2).querySelector(".sr-only")).toBeNull();
});

// ---- AC2: keyboard ----

test("AC2: the chosen tab is the only tab stop; the first enabled tab when value matches none", async () => {
  await mount({ value: "b" });
  expect(tabEls().map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
  await mount({ value: null });
  expect(tabEls().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  await mount({ value: "nope" });
  expect(tabEls().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  await mount({ tabs: [item("a", { disabled: true }), item("b"), item("c")], value: null });
  expect(tabEls().map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
});

test("AC2: ArrowRight and ArrowLeft move focus to the neighbouring tab, wrap around, and call onChange with it", async () => {
  const parent = controlled(ABC, "b");
  await parent.show();
  focusTab(1);
  const right = await press("ArrowRight");
  expect(right.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(tabAt(2));
  expect(tabEls().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
  expect(tabEls().map((t) => t.tabIndex)).toEqual([-1, -1, 0]);
  await press("ArrowRight");
  expect(document.activeElement).toBe(tabAt(0));
  await press("ArrowLeft");
  expect(document.activeElement).toBe(tabAt(2));
  expect(parent.calls).toEqual(["c", "a", "c"]);
});

test("AC2: moving focus by key asks the browser not to scroll the page: focus({ preventScroll: true }) on the tab at the target index", async () => {
  const parent = controlled(ABC, "b");
  await parent.show();
  focusTab(1);
  focusCalls.length = 0;
  await press("ArrowRight");
  await press("Home");
  expect(focusedTabs()).toEqual([
    [2, { preventScroll: true }],
    [0, { preventScroll: true }],
  ]);
});

test("AC2: clicking a tab focuses it without scrolling the page, so the arrow keys work after a click (WebKit does not focus a button on click)", async () => {
  const parent = controlled(ABC, "a");
  await parent.show();
  focusCalls.length = 0;
  await act(async () => {
    tabAt(2).click();
  });
  expect(document.activeElement).toBe(tabAt(2));
  expect(focusedTabs()).toEqual([[2, { preventScroll: true }]]);
  expect(parent.calls).toEqual(["c"]);
  await press("ArrowLeft");
  expect(document.activeElement).toBe(tabAt(1));
  expect(parent.calls).toEqual(["c", "b"]);
});

test("AC2: clicking the chosen tab focuses it and does not call onChange; clicking a disabled tab does nothing at all", async () => {
  const calls: string[] = [];
  await mount({ tabs: [item("a"), item("b", { disabled: true }), item("c")], value: "a", onChange: (id) => calls.push(id) });
  focusTab(2);
  focusCalls.length = 0;
  await act(async () => {
    tabAt(0).click();
  });
  expect(document.activeElement).toBe(tabAt(0));
  expect(focusedTabs()).toEqual([[0, { preventScroll: true }]]);
  focusCalls.length = 0;
  await act(async () => {
    tabAt(1).click();
  });
  expect(document.activeElement).toBe(tabAt(0));
  expect(focusCalls).toEqual([]);
  expect(calls).toEqual([]);
});

test("AC2: a disabled tab is skipped by the arrow keys, never focused and never chosen by key", async () => {
  const parent = controlled([item("a"), item("b", { disabled: true }), item("c")], "a");
  await parent.show();
  focusTab(0);
  await press("ArrowRight");
  expect(document.activeElement).toBe(tabAt(2));
  await press("ArrowRight");
  expect(document.activeElement).toBe(tabAt(0));
  await press("ArrowLeft");
  expect(document.activeElement).toBe(tabAt(2));
  expect(parent.calls).toEqual(["c", "a", "c"]);
});

test("AC2: Home and End go to the first and last tab of a row where every tab is enabled, and call onChange with them", async () => {
  const parent = controlled(ABC, "b");
  await parent.show();
  focusTab(1);
  await press("Home");
  expect(document.activeElement).toBe(tabAt(0));
  expect(tabEls().map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  await press("End");
  expect(document.activeElement).toBe(tabAt(2));
  expect(tabEls().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
  expect(parent.calls).toEqual(["a", "c"]);
});

test("AC2: Home and End go to the first and last enabled tab", async () => {
  const parent = controlled([item("a", { disabled: true }), item("b"), item("c"), item("d", { disabled: true })], "c");
  await parent.show();
  focusTab(2);
  await press("Home");
  expect(document.activeElement).toBe(tabAt(1));
  await press("End");
  expect(document.activeElement).toBe(tabAt(2));
  expect(parent.calls).toEqual(["b", "c"]);
});

test("AC2: a disabled tab cannot be clicked", async () => {
  const calls: string[] = [];
  await mount({ tabs: [item("a"), item("b", { disabled: true }), item("c")], value: "a", onChange: (id) => calls.push(id) });
  expect(tabAt(1).disabled).toBe(true);
  await act(async () => {
    tabAt(1).click();
  });
  expect(calls).toEqual([]);
});

test("AC2: a chosen tab that is disabled stays chosen, is not the tab stop, and the arrow keys leave it", async () => {
  const parent = controlled([item("a", { disabled: true }), item("b"), item("c")], "a");
  await parent.show();
  expect(tabAt(0).getAttribute("aria-selected")).toBe("true");
  expect(tabEls().map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
  focusTab(1);
  await press("ArrowLeft");
  expect(document.activeElement).toBe(tabAt(2));
  expect(tabAt(0).getAttribute("aria-selected")).toBe("false");
  expect(parent.calls).toEqual(["c"]);
});

test("AC2: arrow keys with nowhere else to go keep focus and do not call onChange", async () => {
  const parent = controlled([item("a", { disabled: true }), item("b"), item("c", { disabled: true })], "b");
  await parent.show();
  focusTab(1);
  await press("ArrowRight");
  await press("Home");
  expect(document.activeElement).toBe(tabAt(1));
  expect(parent.calls).toEqual([]);
});

test("AC2: keys with a modifier and keys that are not navigation are left alone", async () => {
  const parent = controlled(ABC, "b");
  await parent.show();
  focusTab(1);
  for (const [key, init] of [
    ["ArrowRight", { ctrlKey: true }],
    ["ArrowLeft", { altKey: true }],
    ["ArrowRight", { metaKey: true }],
    ["End", { shiftKey: true }],
    ["ArrowDown", {}],
    ["x", {}],
  ] as const) {
    const event = await press(key, init);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(document.activeElement).toBe(tabAt(1));
  expect(parent.calls).toEqual([]);
});

// ---- AC3: the look, read from the stylesheet source ----

interface Rule {
  selectors: string[];
  declarations: Map<string, string>;
}

function parseRules(css: string): Rule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return Array.from(source.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => {
    const declarations = new Map<string, string>();
    for (const part of (match[2] ?? "").split(";")) {
      const colon = part.indexOf(":");
      if (colon > 0) declarations.set(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).replace(/\s+/g, " ").trim());
    }
    return { selectors: (match[1] ?? "").split(",").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean), declarations };
  });
}

/** Every declaration of the rules whose selector list holds `selector` exactly. */
function declarationsOf(rules: Rule[], selector: string): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of rules) if (rule.selectors.includes(selector)) for (const [prop, value] of rule.declarations) merged.set(prop, value);
  return merged;
}

const componentsCss = () => readFileSync(new URL("../styles/components.css", import.meta.url), "utf8");

test("AC3: the row never wraps and scrolls sideways, and a tab is one unbreakable item", () => {
  const rules = parseRules(componentsCss());
  const row = declarationsOf(rules, ".tabstrip");
  expect(row.get("flex-wrap")).toBe("nowrap");
  expect(row.get("overflow-x")).toBe("auto");
  const tab = declarationsOf(rules, ".tabstrip-tab");
  expect(tab.get("flex")).toBe("none");
  expect(tab.get("white-space")).toBe("nowrap");
});

test("AC3: the chosen look is set by aria-selected and is restated under :hover (DESIGN.md rules 4 and 5)", () => {
  const rules = parseRules(componentsCss());
  const chosen = declarationsOf(rules, '.tabstrip-tab[aria-selected="true"]');
  expect(chosen.get("color")).toBe("var(--fg)");
  expect(chosen.get("border-bottom-color")).toBe("var(--accent)");
  const underHover = new Map<string, string>();
  for (const rule of rules) {
    if (rule.selectors.some((s) => s.startsWith('.tabstrip-tab[aria-selected="true"]') && s.includes(":hover"))) {
      for (const [prop, value] of rule.declarations) underHover.set(prop, value);
    }
  }
  expect(underHover.size).toBeGreaterThan(0);
  for (const [prop, value] of chosen) expect(`${prop}: ${underHover.get(prop)}`).toBe(`${prop}: ${value}`);
});

/** The pixel sizes the tabstrip block may spell out, all of them the kit box's own (DESIGN.md rule 3): the tab's 32px height, the row's 33px floor (32 and the 1px hairline), the 1px and 2px lines, the -2px inset ring. */
const KIT_BOX_PX = ["1px", "2px", "-2px", "32px", "33px"];

test("AC3: the rules for tabstrip hold no colour literal and no pixel size but the kit box's own, select state by attribute, and keep the focus ring inside the row", () => {
  const rules = parseRules(componentsCss()).filter((rule) => rule.selectors.some((s) => s.includes("tabstrip")));
  expect(rules.length).toBeGreaterThan(0);
  for (const rule of rules) {
    for (const [prop, value] of rule.declarations) {
      expect(`${prop}: ${/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(value)}`).toBe(`${prop}: false`);
      const pixels = value.match(/-?\d+(?:\.\d+)?px/g) ?? [];
      expect(`${prop}: ${pixels.filter((px) => !KIT_BOX_PX.includes(px))}`).toBe(`${prop}: `);
    }
  }
  expect(declarationsOf(parseRules(componentsCss()), ".tabstrip").get("min-height")).toBe("33px");
  const selectors = rules.flatMap((rule) => rule.selectors);
  expect(selectors.filter((s) => /\.(is-[\w-]+|selected|active|on)\b/.test(s))).toEqual([]);
  const all = parseRules(componentsCss());
  expect(declarationsOf(all, ".tabstrip-tab:disabled").get("cursor")).toBe("not-allowed");
  expect(declarationsOf(all, ".tabstrip-tab:disabled").get("opacity")).toBe("0.4");
  expect(declarationsOf(all, ".tabstrip-tab:focus-visible").get("outline-offset")?.startsWith("-")).toBe(true);
});

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

test("AC3: no stylesheet other than components.css, and no code outside src/components, names a tabstrip class", () => {
  const srcDir = fileURLToPath(new URL("..", import.meta.url));
  const scanned = Array.from(walk(srcDir))
    .map((file) => ({ file, rel: relative(srcDir, file).split(sep).join("/") }))
    .filter(({ rel }) => /\.(css|ts|tsx)$/.test(rel) && rel !== "styles/components.css" && !rel.startsWith("components/"));
  expect(scanned.some(({ rel }) => rel === "styles/flows.css")).toBe(true);
  const offenders = scanned.filter(({ file }) => readFileSync(file, "utf8").includes("tabstrip")).map(({ rel }) => rel);
  expect(offenders).toEqual([]);
});

// ---- AC4: the chosen tab stays visible ----

test("AC4: when value changes the row scrolls by exactly the clipped amount, and nothing else scrolls", async () => {
  const tabs = many(10);
  await mount({ tabs, value: "t0" });
  const hostWrites = watchScroll(host);
  const writes = watchScroll(rowEl());
  expect(rowEl().scrollLeft).toBe(0);
  await mount({ tabs, value: "t5" }); // 500..600 of a row showing 0..300: clipped on the right by 300
  expect(rowEl().scrollLeft).toBe(300);
  await mount({ tabs, value: "t1" }); // 100..200 of a row showing 300..600: clipped on the left by 200
  expect(rowEl().scrollLeft).toBe(100);
  await mount({ tabs, value: "t2" }); // 200..300 of a row showing 100..400: in view
  expect(writes).toEqual([300, 100]);
  expect(hostWrites).toEqual([]);
  expect(scrollIntoViewCalls).toBe(0);
});

test("AC4: a chosen tab clipped when the row first appears is brought into view", async () => {
  await mount({ tabs: many(10), value: "t5" });
  expect(rowEl().scrollLeft).toBe(300);
  expect(scrollIntoViewCalls).toBe(0);
});

test("AC4: when tabs are added the chosen tab is kept in view, and a tab already in view causes no write", async () => {
  await mount({ tabs: many(10), value: "t5" });
  const writes = watchScroll(rowEl());
  await mount({ tabs: [item("x0"), item("x1"), ...many(10)], value: "t5" }); // t5 moves from 500..600 to 700..800
  expect(rowEl().scrollLeft).toBe(500);
  expect(writes).toEqual([500]);
  await mount({ tabs: [item("x0"), item("x1"), ...many(10)], value: "t5" });
  expect(writes).toEqual([500]);
  expect(scrollIntoViewCalls).toBe(0);
});

/** A change of what the row shows, each applied to the tab at the start of `many(10)`; the chosen tab stays t5. */
const CONTENT_CHANGES: Array<[string, () => TabItem[]]> = [
  ["a count", () => many(10).map((t, i) => (i === 0 ? { ...t, count: 3 } : t))],
  ["a count going to 0", () => many(10).map((t, i) => (i === 0 ? { ...t, count: 0 } : t))],
  ["a label", () => many(10).map((t, i) => (i === 0 ? { ...t, label: "Zero" } : t))],
  ["an id", () => many(10).map((t, i) => (i === 0 ? { ...t, id: "z0" } : t))],
  ["a disabled tab", () => many(10).map((t, i) => (i === 0 ? { ...t, disabled: true } : t))],
  ["an icon", () => many(10).map((t, i) => (i === 0 ? { ...t, icon: "chat" as const } : t))],
  ["a tab added", () => [item("x"), ...many(10)]],
  ["a tab removed", () => many(10).slice(1)],
  ["tabs reordered", () => [...many(10).slice(1), item("t0")]],
];

test("AC4: a new array with the same content does not pull a row the user scrolled away back to the chosen tab", async () => {
  await mount({ tabs: many(10), value: "t5" });
  expect(rowEl().scrollLeft).toBe(300);
  rowEl().scrollLeft = 0; // the user scrolls away from t5 (500..600): clipped on the right
  const writes = watchScroll(rowEl());
  await mount({ tabs: many(10), value: "t5" });
  await mount({ tabs: many(10), value: "t5" });
  expect(writes).toEqual([]);
  expect(rowEl().scrollLeft).toBe(0);
  expect(scrollIntoViewCalls).toBe(0);
});

for (const [what, change] of CONTENT_CHANGES) {
  test(`AC4: ${what} in the tabs brings the chosen tab back into view`, async () => {
    await mount({ tabs: many(10), value: "t5" });
    rowEl().scrollLeft = 0;
    const writes = watchScroll(rowEl());
    await mount({ tabs: many(10), value: "t5" });
    expect(writes).toEqual([]);
    await mount({ tabs: change(), value: "t5" });
    expect(writes.length).toBe(1);
    expect(rowEl().scrollLeft).toBeGreaterThan(0);
  });
}

test("AC4: a label that is not a string adds nothing to what the row compares", async () => {
  const withLabel = (label: TabItem["label"]) => [item("a", { label }), ...many(9)];
  await mount({ tabs: withLabel(createElement("b", null, "One")), value: "t5" });
  rowEl().scrollLeft = 0;
  const writes = watchScroll(rowEl());
  await mount({ tabs: withLabel(createElement("i", null, "Other")), value: "t5" });
  expect(writes).toEqual([]);
  expect(rowEl().scrollLeft).toBe(0);
});

test("AC4: when the row is resized the chosen tab is kept in view, on the right and on the left", async () => {
  await mount({ tabs: many(10), value: "t2" });
  const writes = watchScroll(rowEl());
  const observer = FakeResizeObserver.instances[0];
  if (!observer) throw new Error("the row did not create a ResizeObserver");
  expect(observer.observed.length).toBe(1);
  expect(observer.observed[0]).toBe(rowEl());

  layout.rowWidth = 250; // 200..300 of a row now showing 0..250: clipped on the right by 50
  observer.fire();
  expect(writes).toEqual([50]);
  layout.rowWidth = 600; // a wider row shows it entirely: no write
  observer.fire();
  expect(writes).toEqual([50]);

  layout.tabWidth = 20; // narrower tabs put the chosen one at 40..60 of a row now showing 50..350: clipped on the left by 10
  layout.rowWidth = 300;
  observer.fire();
  expect(writes).toEqual([50, 40]);
  observer.fire(); // now flush with the left edge: nothing more to do
  expect(writes).toEqual([50, 40]);
  expect(scrollIntoViewCalls).toBe(0);
});

test("AC4: a tab wider than the row is aligned to the left edge and then stays put", async () => {
  layout.widths = [100, 500];
  await mount({ tabs: [item("a"), item("b")], value: "b" });
  const writes = watchScroll(rowEl());
  expect(rowEl().scrollLeft).toBe(100);
  const observer = FakeResizeObserver.instances[0];
  if (!observer) throw new Error("the row did not create a ResizeObserver");
  observer.fire();
  observer.fire();
  expect(writes).toEqual([]);
  expect(rowEl().scrollLeft).toBe(100);
});

test("AC4: the tab an arrow key focuses is scrolled into view even when the parent ignores onChange, and nothing else scrolls", async () => {
  const calls: string[] = [];
  const tabs = many(10);
  await mount({ tabs, value: "t0", onChange: (id) => calls.push(id) }); // a parent that never applies the change: value stays t0
  const writes = watchScroll(rowEl());
  focusTab(2); // 200..300 of a row showing 0..300: in view
  await press("ArrowRight"); // t3 is 300..400: clipped on the right by 100
  expect(document.activeElement).toBe(tabAt(3));
  expect(rowEl().scrollLeft).toBe(100);
  expect(writes).toEqual([100]);
  await press("End"); // t9 is 900..1000 of a row showing 100..400: clipped on the right by 600
  expect(document.activeElement).toBe(tabAt(9));
  expect(rowEl().scrollLeft).toBe(700);
  await press("Home"); // t0 is 0..100 of a row showing 700..1000: clipped on the left by 700; it is the value, so no onChange
  expect(document.activeElement).toBe(tabAt(0));
  expect(rowEl().scrollLeft).toBe(0);
  expect(writes).toEqual([100, 700, 0]);
  expect(calls).toEqual(["t3", "t9"]);
  expect(tabAt(0).getAttribute("aria-selected")).toBe("true");
  expect(scrollIntoViewCalls).toBe(0);
});

// ---- AC5: failure scenarios ----

test("AC5: value null renders, marks nothing chosen, makes the first enabled tab the tab stop and scrolls nothing", async () => {
  await mount({ value: null });
  const writes = watchScroll(rowEl());
  expect(tabEls().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false", "false"]);
  expect(tabEls().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  FakeResizeObserver.instances[0]?.fire();
  expect(writes).toEqual([]);
});

test("AC5: an empty tabs renders an empty tablist and survives a resize", async () => {
  await mount({ tabs: [], value: null });
  expect(rowEl().getAttribute("aria-label")).toBe("Sections");
  expect(tabEls().length).toBe(0);
  FakeResizeObserver.instances[0]?.fire();
  await mount({ tabs: [], value: "a" });
  expect(tabEls().length).toBe(0);
});

test("AC5: with every tab disabled no tab is a tab stop and the arrow keys do nothing", async () => {
  const calls: string[] = [];
  await mount({ tabs: ABC.map((t) => ({ ...t, disabled: true })), value: "b", onChange: (id) => calls.push(id) });
  expect(tabEls().map((t) => t.tabIndex)).toEqual([-1, -1, -1]);
  expect(tabEls().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
  for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) await pressOn(tabAt(1), key);
  expect(calls).toEqual([]);
  expect(tabEls().some((t) => t === document.activeElement)).toBe(false);
});

test("AC5: without ResizeObserver the tabs still render and a changed value still brings the chosen tab into view", async () => {
  g.ResizeObserver = undefined;
  const tabs = many(10);
  await mount({ tabs, value: "t0" });
  expect(tabEls().length).toBe(10);
  expect(FakeResizeObserver.instances.length).toBe(0);
  await mount({ tabs, value: "t5" });
  expect(rowEl().scrollLeft).toBe(300);
});

test("AC5: one observer watches the row for as long as it is mounted and is disconnected on unmount; a late resize writes nothing", async () => {
  const tabs = many(10);
  await mount({ tabs, value: "t0" });
  await mount({ tabs, value: "t1" });
  expect(FakeResizeObserver.instances.length).toBe(1);
  const observer = FakeResizeObserver.instances[0];
  if (!observer) throw new Error("the row did not create a ResizeObserver");
  expect(observer.disconnected).toBe(false);

  const row = rowEl();
  const writes = watchScroll(row);
  await act(() => root.render(null));
  expect(observer.disconnected).toBe(true);
  layout.rowWidth = 50; // t1 (100..200) would now be clipped by 150 if anything still listened
  observer.fire();
  expect(writes).toEqual([]);
  expect(row.scrollLeft).toBe(0);
});
