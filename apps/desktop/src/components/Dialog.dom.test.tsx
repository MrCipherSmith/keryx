import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { TabItem, TabsProps } from "./Tabs";

// Dialog sizes: what each size puts in the markup (`data-size` on the overlay, an inline width only for the
// default), what stays the same for all of them (the dialog role and its labels, the focus trap, the Esc layer,
// a backdrop that never dismisses), and the look of `wide` and `full`, read from the stylesheet source because
// happy-dom lays nothing out.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Fragment: typeof import("react").Fragment;
let Dialog: typeof import("./ui").Dialog;
let Tabs: (props: TabsProps) => import("react").ReactElement;
type DialogProps = Parameters<typeof import("./ui").Dialog>[0];

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  Fragment = React.Fragment;
  Dialog = (await import("./ui")).Dialog;
  Tabs = (await import("./Tabs")).Tabs;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

/** Every way to ask for a size: left out, spelled out, and the two that change the box. */
const ALL: Array<DialogProps["size"]> = [undefined, "default", "wide", "full"];
const SIZED = ["wide", "full"] as const;
const label = (size: DialogProps["size"]): string => (size === undefined ? "no size" : `size="${size}"`);

/** What a test may ask for: size and width apart from each other. The real type refuses a width with a sized dialog; the runtime must still drop it. */
type MountProps = Partial<Omit<DialogProps, "size" | "width">> & { size?: "default" | "wide" | "full"; width?: number };

/** A dialog with one field in the body and one button in the footer: the first and the last control of the focus trap. */
const mount = (over: MountProps = {}) =>
  act(() =>
    root.render(
      createElement(Dialog, {
        title: "Rename session",
        onClose: () => {},
        children: createElement("input", { "aria-label": "Name" }),
        footer: createElement("button", { type: "button" }, "Save"),
        ...over,
      } as DialogProps),
    ),
  );

function overlayEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>(".overlay");
  if (!el) throw new Error("no .overlay is rendered");
  return el;
}
function dialogEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!el) throw new Error('no [role="dialog"] is rendered');
  return el;
}
function inDialog<T extends HTMLElement>(selector: string): T {
  const el = dialogEl().querySelector<T>(selector);
  if (!el) throw new Error(`nothing in the dialog matches ${selector}`);
  return el;
}

async function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}
const pressEscape = () => press(window, "Escape");

// ---- AC6: the markup ----

test("AC6: the default dialog is today's dialog: no data-size, an inline width of 460px, or the width prop", async () => {
  for (const size of [undefined, "default"] as const) {
    await mount({ size });
    expect(overlayEl().getAttributeNames()).toEqual(["class"]);
    expect(overlayEl().className).toBe("overlay");
    expect(dialogEl().style.width).toBe("460px");
    expect(dialogEl().getAttributeNames().sort()).toEqual(["aria-labelledby", "aria-modal", "class", "role", "style", "tabindex"]);
    expect(dialogEl().className).toBe("dialog tone-default");
  }
  await mount({ width: 520 });
  expect(dialogEl().style.width).toBe("520px");
  await mount({ size: "default", width: 380 });
  expect(dialogEl().style.width).toBe("380px");
});

for (const size of SIZED) {
  test(`AC6: ${label(size)} puts data-size on the overlay only, sets no inline width and ignores the width prop`, async () => {
    await mount({ size, width: 700 });
    expect(overlayEl().getAttributeNames().sort()).toEqual(["class", "data-size"]);
    expect(overlayEl().getAttribute("data-size")).toBe(size);
    expect(overlayEl().className).toBe("overlay");
    expect(dialogEl().hasAttribute("data-size")).toBe(false);
    expect(dialogEl().hasAttribute("style")).toBe(false);
    expect(dialogEl().style.width).toBe("");
    expect(dialogEl().className).toBe("dialog tone-default");
  });
}

test("AC6: a width is a type error with a wide or full dialog, and fine with the default size", () => {
  // @ts-expect-error `width` is only for the default size: tsc fails here if a sized dialog ever accepts it again
  const wide: DialogProps = { title: "Review", onClose: null, children: null, size: "wide", width: 700 };
  // @ts-expect-error likewise for full
  const full: DialogProps = { title: "Board", onClose: null, children: null, size: "full", width: 700 };
  const narrow: DialogProps = { title: "Rename", onClose: null, children: null, width: 380 };
  const stated: DialogProps = { title: "Rename", onClose: null, children: null, size: "default", width: 380 };
  expect([wide.size, full.size, narrow.width, stated.width]).toEqual(["wide", "full", 380, 380]);
});

test("AC6: overlayClassName and tone still apply to a sized dialog", async () => {
  await mount({ size: "wide", tone: "danger", overlayClassName: "permission-overlay" });
  expect(overlayEl().className).toBe("overlay permission-overlay");
  expect(overlayEl().getAttribute("data-size")).toBe("wide");
  expect(dialogEl().className).toBe("dialog tone-danger");
});

for (const size of ALL) {
  test(`AC6: ${label(size)}: the dialog is a modal dialog named by its title`, async () => {
    await mount({ size });
    const dialog = dialogEl();
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.tabIndex).toBe(-1);
    const labelledBy = dialog.getAttribute("aria-labelledby") ?? "";
    expect(labelledBy).not.toBe("");
    const heading = document.getElementById(labelledBy);
    expect(heading?.tagName).toBe("H2");
    expect(heading?.textContent).toBe("Rename session");
    expect(heading && dialog.contains(heading)).toBe(true);
  });
}

test("AC6: a sized dialog's scrolling body is still a named, focusable region when bodyLabel is given", async () => {
  await mount({ size: "wide", bodyLabel: "Changed files" });
  const body = inDialog<HTMLElement>(".dialog-body");
  expect(body.getAttribute("role")).toBe("region");
  expect(body.getAttribute("aria-label")).toBe("Changed files");
  expect(body.tabIndex).toBe(0);
});

// ---- AC6: focus ----

for (const size of ALL) {
  test(`AC6: ${label(size)}: focus moves to the first control inside and goes back to the opener when the dialog closes`, async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);
    await mount({ size });
    expect(document.activeElement).toBe(inDialog("input"));
    await act(() => root.render(null));
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
}

test("AC6: focusRoot puts the focus on the dialog itself, whatever its size", async () => {
  await mount({ size: "full", focusRoot: true });
  expect(document.activeElement).toBe(dialogEl());
});

// The wrap tests below lean on happy-dom 21 having no `offsetParent`: useFocusTrap keeps only the controls with
// `el.offsetParent !== null`, and `undefined !== null` keeps them all. A happy-dom that answered null for an element
// it never laid out would empty that list, the trap would move nothing, and these tests (and the ReviewsView one that
// shares the assumption) would go red with no defect in Dialog.
for (const size of ALL) {
  test(`AC6: ${label(size)}: Tab on the last control wraps to the first, Shift+Tab on the first wraps to the last`, async () => {
    await mount({ size });
    const first = inDialog<HTMLElement>("input");
    const last = inDialog<HTMLElement>("button");
    last.focus();
    const forward = await press(last, "Tab");
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    const backward = await press(first, "Tab", { shiftKey: true });
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });
}

const SECTIONS: TabItem[] = [
  { id: "a", label: "Overview" },
  { id: "b", label: "Tasks" },
  { id: "c", label: "Journal" },
];

for (const size of ALL) {
  test(`AC6: ${label(size)}: a Tabs row first in the dialog: focus opens on the chosen tab, Shift+Tab on it wraps to the last control, Tab on the last control wraps back to it`, async () => {
    await mount({
      size,
      children: createElement(Tabs, { label: "Sections", tabs: SECTIONS, value: "b", onChange: () => {} }),
      footer: createElement("button", { type: "button" }, "Done"),
    });
    const tabs = Array.from(dialogEl().querySelectorAll<HTMLElement>('[role="tab"]'));
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
    const chosen = tabs[1];
    if (!chosen) throw new Error("the Tabs row did not render three tabs");
    const last = inDialog<HTMLElement>("footer button");
    expect(document.activeElement).toBe(chosen);
    const backward = await press(chosen, "Tab", { shiftKey: true });
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    const forward = await press(last, "Tab");
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(chosen);
  });
}

/** A control of each kind the focus trap looks for, taken out of the Tab order with tabindex -1. */
const SKIPPED_BY_TAB: Array<[string, () => import("react").ReactElement]> = [
  ["button", () => createElement("button", { type: "button", tabIndex: -1 }, "Retry")],
  ["input", () => createElement("input", { tabIndex: -1, "aria-label": "Skipped" })],
  ["select", () => createElement("select", { tabIndex: -1, "aria-label": "Skipped" })],
  ["textarea", () => createElement("textarea", { tabIndex: -1, "aria-label": "Skipped" })],
  ["link", () => createElement("a", { href: "#skipped", tabIndex: -1 }, "Link")],
  ["summary", () => createElement("details", null, createElement("summary", { tabIndex: -1 }, "More"))],
];

for (const [kind, skipped] of SKIPPED_BY_TAB) {
  test(`AC6: a ${kind} with tabindex -1 is not where focus opens, and not the first control of the trap`, async () => {
    await mount({ children: createElement(Fragment, null, skipped(), createElement("input", { "aria-label": "Name" })) });
    const name = inDialog<HTMLElement>('input[aria-label="Name"]');
    const last = inDialog<HTMLElement>("footer button");
    expect(document.activeElement).toBe(name);
    const backward = await press(name, "Tab", { shiftKey: true });
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });
}

// ---- AC6: the Esc layer ----

for (const size of ALL) {
  test(`AC6: ${label(size)}: Esc calls onClose once; ownEscape or a null onClose leaves the dialog open`, async () => {
    const calls: string[] = [];
    await mount({ size, onClose: () => calls.push("close") });
    const event = await pressEscape();
    expect(event.defaultPrevented).toBe(true);
    expect(calls).toEqual(["close"]);

    await mount({ size, ownEscape: true, onClose: () => calls.push("own") });
    await pressEscape();
    await mount({ size, onClose: null });
    await pressEscape();
    expect(calls).toEqual(["close"]);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
}

test("AC6: Esc closes only the topmost dialog, whatever the sizes stacked", async () => {
  const calls: string[] = [];
  const stack = (withTop: boolean) =>
    act(() =>
      root.render(
        createElement(
          Fragment,
          null,
          createElement(Dialog, { title: "Below", onClose: () => calls.push("below"), children: "a" }),
          withTop ? createElement(Dialog, { title: "Top", size: "full", onClose: () => calls.push("top"), children: "b" }) : null,
        ),
      ),
    );
  await stack(true);
  expect(document.querySelectorAll('[role="dialog"]').length).toBe(2);
  await pressEscape();
  expect(calls).toEqual(["top"]);
  await stack(false);
  await pressEscape();
  expect(calls).toEqual(["top", "below"]);
});

// ---- AC6: the backdrop ----

// happy-dom never moves focus on a mouse press, so what can be asserted is the mechanism that keeps it: the
// press on the backdrop is default-prevented (a browser then leaves focus where it is), and nothing closes.
test("AC6: a mouse press on the backdrop is default-prevented and a click on it closes nothing; a press inside the dialog is not prevented", async () => {
  const closed: string[] = [];
  for (const size of ALL) {
    await mount({ size, onClose: () => closed.push(label(size)) });
    const onBackdrop = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => {
      overlayEl().dispatchEvent(onBackdrop);
    });
    expect(onBackdrop.defaultPrevented).toBe(true);
    await act(async () => {
      overlayEl().click();
    });
    const inside = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => {
      dialogEl().dispatchEvent(inside);
    });
    expect(inside.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  }
  expect(closed).toEqual([]);
});

// ---- AC7: the look of the sizes, read from the stylesheet source ----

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

const WIDE = '.overlay[data-size="wide"]';
const FULL = '.overlay[data-size="full"]';
// The dialog and its body are children of the sized overlay, never descendants (see the last test of this block).
const WIDE_DIALOG = `${WIDE} > .dialog`;
const FULL_DIALOG = `${FULL} > .dialog`;
const FULL_BODY = `${FULL_DIALOG} > .dialog-body`;

test("AC7: wide pads the overlay var(--sp-6); its dialog is min(1120px, 100%) wide and at most as tall as the overlay's content", () => {
  const rules = parseRules(componentsCss());
  expect(declarationsOf(rules, WIDE).get("padding")).toBe("var(--sp-6)");
  const dialog = declarationsOf(rules, WIDE_DIALOG);
  expect(dialog.get("width")).toBe("min(1120px, 100%)");
  expect(dialog.get("max-height")).toBe("100%");
});

test("AC7: full pads the overlay var(--sp-5); its dialog is 100% wide, 100% tall and capped at 100% by the overlay's content, not by the viewport, and its body takes what the header and footer leave", () => {
  const rules = parseRules(componentsCss());
  expect(declarationsOf(rules, FULL).get("padding")).toBe("var(--sp-5)");
  const dialog = declarationsOf(rules, FULL_DIALOG);
  expect(dialog.get("width")).toBe("100%");
  expect(dialog.get("height")).toBe("100%");
  expect(dialog.get("max-height")).toBe("100%");
  const body = declarationsOf(rules, FULL_BODY);
  expect(body.get("flex")).toBe("1");
  expect(body.get("min-height")).toBe("0");
});

test("AC7: the dialog and its body are matched as children of the sized overlay, so a default Dialog rendered inside a sized one keeps the default look", () => {
  const selectors = parseRules(componentsCss()).flatMap((rule) => rule.selectors).filter((s) => s.includes("[data-size="));
  expect(selectors).toContain(WIDE_DIALOG);
  expect(selectors).toContain(FULL_DIALOG);
  expect(selectors).toContain(FULL_BODY);
  // A descendant combinator (`.overlay[data-size="wide"] .dialog`) would also match the dialog of a nested, default-size overlay.
  expect(selectors.filter((s) => /^\.overlay\[data-size="\w+"\] (?!>)/.test(s))).toEqual([]);
});

test("AC7: both sizes give the overlay one grid row of minmax(0, 1fr), so a percentage on the dialog resolves against the overlay's content box", () => {
  const rules = parseRules(componentsCss());
  expect(declarationsOf(rules, WIDE).get("grid-template-rows")).toBe("minmax(0, 1fr)");
  expect(declarationsOf(rules, FULL).get("grid-template-rows")).toBe("minmax(0, 1fr)");
});

test("AC7: on a real nested DOM the size selectors reach the sized dialog and not the default Dialog rendered inside it", async () => {
  await mount({
    size: "wide",
    children: createElement(Dialog, { title: "Nested", onClose: null, children: "form", footer: createElement("button", { type: "button" }, "Save") }),
  });
  expect(Array.from(document.querySelectorAll<HTMLElement>(".overlay")).map((overlay) => overlay.getAttribute("data-size"))).toEqual(["wide", null]);
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
  expect(dialogs.length).toBe(2);
  expect(dialogs.map((dialog) => dialog.matches(WIDE_DIALOG))).toEqual([true, false]);
  // What a descendant combinator would have done: the nested dialog is below a sized overlay too.
  expect(dialogs.map((dialog) => dialog.matches(`${WIDE} .dialog`))).toEqual([true, true]);
});

/** The element of a dialog that carries the body class: the first one inside it, which is its own (a nested dialog's comes later). */
function bodyOf(dialog: HTMLElement): HTMLElement {
  const body = dialog.querySelector<HTMLElement>(".dialog-body");
  if (!body) throw new Error("a dialog without a .dialog-body");
  return body;
}

test("AC7: on a real full dialog the size selectors reach its dialog and its body, and not the dialog and body of a default Dialog nested in it", async () => {
  await mount({
    size: "full",
    children: createElement(Dialog, { title: "Nested", onClose: null, children: "form", footer: createElement("button", { type: "button" }, "Save") }),
  });
  expect(Array.from(document.querySelectorAll<HTMLElement>(".overlay")).map((overlay) => overlay.getAttribute("data-size"))).toEqual(["full", null]);
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
  const [outer, nested] = dialogs;
  if (dialogs.length !== 2 || !outer || !nested) throw new Error(`expected an outer and a nested dialog, found ${dialogs.length}`);
  // The outer dialog is a child of its overlay and its body a child of the dialog: a wrapper added around either turns these red.
  expect(outer.matches(FULL_DIALOG)).toBe(true);
  expect(bodyOf(outer).matches(FULL_BODY)).toBe(true);
  // The nested default Dialog keeps the default look: its overlay has no data-size, so no size rule starts there.
  expect(nested.matches(FULL_DIALOG)).toBe(false);
  expect(bodyOf(nested).matches(FULL_BODY)).toBe(false);
  // What the descendant forms would have done: the nested dialog and its body are below a full overlay too.
  expect(nested.matches(`${FULL} .dialog`)).toBe(true);
  expect(bodyOf(nested).matches(`${FULL} .dialog-body`)).toBe(true);
});

test("AC7: a wide dialog and its body are reached by the wide selector and never by the full ones", async () => {
  await mount({ size: "wide" });
  const dialog = dialogEl();
  expect(dialog.matches(WIDE_DIALOG)).toBe(true);
  expect(dialog.matches(FULL_DIALOG)).toBe(false);
  expect(bodyOf(dialog).matches(FULL_BODY)).toBe(false);
  // and the body of a default dialog is reached by neither
  await mount({});
  expect(dialogEl().matches(WIDE_DIALOG)).toBe(false);
  expect(dialogEl().matches(FULL_DIALOG)).toBe(false);
  expect(bodyOf(dialogEl()).matches(FULL_BODY)).toBe(false);
});

test("AC7: the rules of the default dialog are untouched by the sizes", () => {
  const rules = parseRules(componentsCss());
  const overlay = declarationsOf(rules, ".overlay");
  expect(overlay.get("padding")).toBe("var(--sp-5)");
  expect(overlay.has("grid-template-rows")).toBe(false);
  const dialog = declarationsOf(rules, ".dialog");
  expect(dialog.get("max-height")).toBe("calc(100vh - 48px)");
  expect(dialog.has("width")).toBe(false);
  expect(dialog.has("height")).toBe(false);
});

test("AC7: the size rules use tokens, with 1120px the one pixel size they name (DESIGN.md rule 3)", () => {
  const sized = parseRules(componentsCss()).filter((rule) => rule.selectors.some((s) => s.includes("[data-size=")));
  expect(sized.length).toBeGreaterThan(3);
  for (const rule of sized) {
    for (const [prop, value] of rule.declarations) {
      expect(`${prop}: ${/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(value)}`).toBe(`${prop}: false`);
      expect(`${prop}: ${/\d+px/.test(value.replace("1120px", ""))}`).toBe(`${prop}: false`);
    }
  }
});

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

test("AC7: the size rules sit in styles/components.css and in no other stylesheet", () => {
  const srcDir = fileURLToPath(new URL("..", import.meta.url));
  const sheets = Array.from(walk(srcDir))
    .map((file) => ({ file, rel: relative(srcDir, file).split(sep).join("/") }))
    .filter(({ rel }) => rel.endsWith(".css") && rel !== "styles/components.css");
  expect(sheets.some(({ rel }) => rel === "styles/flows.css")).toBe(true);
  const offenders = sheets.filter(({ file }) => readFileSync(file, "utf8").includes(".overlay[data-size")).map(({ rel }) => rel);
  expect(offenders).toEqual([]);
});
