import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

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
type DialogProps = Parameters<typeof import("./ui").Dialog>[0];

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  Fragment = React.Fragment;
  Dialog = (await import("./ui")).Dialog;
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

/** A dialog with one field in the body and one button in the footer: the first and the last control of the focus trap. */
const mount = (over: Partial<DialogProps> = {}) =>
  act(() =>
    root.render(
      createElement(Dialog, {
        title: "Rename session",
        onClose: () => {},
        children: createElement("input", { "aria-label": "Name" }),
        footer: createElement("button", { type: "button" }, "Save"),
        ...over,
      }),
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

test("AC6: a mouse press on the backdrop never closes the dialog and does not move focus; a press inside is left alone", async () => {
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

test("AC7: wide pads the overlay var(--sp-6); its dialog is min(1120px, 100%) wide and at most as tall as the overlay's content", () => {
  const rules = parseRules(componentsCss());
  expect(declarationsOf(rules, WIDE).get("padding")).toBe("var(--sp-6)");
  const dialog = declarationsOf(rules, `${WIDE} .dialog`);
  expect(dialog.get("width")).toBe("min(1120px, 100%)");
  expect(dialog.get("max-height")).toBe("100%");
});

test("AC7: full pads the overlay var(--sp-5); its dialog is 100% wide and 100% tall, and its body takes what the header and footer leave", () => {
  const rules = parseRules(componentsCss());
  expect(declarationsOf(rules, FULL).get("padding")).toBe("var(--sp-5)");
  const dialog = declarationsOf(rules, `${FULL} .dialog`);
  expect(dialog.get("width")).toBe("100%");
  expect(dialog.get("height")).toBe("100%");
  const body = declarationsOf(rules, `${FULL} .dialog-body`);
  expect(body.get("flex")).toBe("1");
  expect(body.get("min-height")).toBe("0");
});

test("AC7: both sizes give the overlay one grid row of minmax(0, 1fr), so a percentage on the dialog resolves against the overlay's content box", () => {
  const rules = parseRules(componentsCss());
  expect(declarationsOf(rules, WIDE).get("grid-template-rows")).toBe("minmax(0, 1fr)");
  expect(declarationsOf(rules, FULL).get("grid-template-rows")).toBe("minmax(0, 1fr)");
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
