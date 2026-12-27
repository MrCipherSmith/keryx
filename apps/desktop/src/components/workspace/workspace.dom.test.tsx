import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let WorkspaceLayout: typeof import("./WorkspaceLayout").WorkspaceLayout;
let Dialog: typeof import("../ui").Dialog;
let resize: (width: number) => void;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  act = React.act as unknown as typeof act;
  const client = await import("react-dom/client");
  ({ WorkspaceLayout } = await import("./WorkspaceLayout"));
  ({ Dialog } = await import("../ui"));
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { resize = width => this.callback([{ target, contentRect: { width } } as ResizeObserverEntry], this); resize(1200); }
    unobserve() {}
    disconnect() {}
  };
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});
beforeEach(async () => { localStorage.clear(); await act(() => root.render(null)); });
afterAll(async () => { await act(() => root.unmount()); host.remove(); await unregisterDom(); });

function Detail({ title, children }: { title: string; children: import("react").ReactNode }) {
  return <div><h2 tabIndex={-1} data-workspace-heading>{title}</h2><div className="detail-body">{children}</div></div>;
}

function view(selectionKey: string | null, close: () => void = () => {}) {
  return React.createElement(WorkspaceLayout, { module: "flows", selectionKey, onClose: close,
    main: React.createElement("button", null, "Row"),
    detail: React.createElement(Detail, { title: "Details", children: React.createElement("button", null, "Action") }) });
}

test("opens inline, focuses heading and preserves main across selection changes", async () => {
  await act(() => root.render(view(null)));
  const row = host.querySelector("button"); row?.focus();
  await act(() => root.render(view("a")));
  expect(document.activeElement?.textContent).toBe("Details");
  expect(host.querySelector("button")).toBe(row);
  (host.querySelector(".detail-body button") as HTMLElement).focus();
  await act(() => root.render(view("b")));
  expect(document.activeElement?.textContent).toBe("Action");
  await act(() => root.render(view(null)));
  expect(document.activeElement).toBe(row);
});

test("focus moves to the new heading when a focused keyed detail is replaced", async () => {
  const keyed = (key: string) => <WorkspaceLayout module="flows" selectionKey={key} onClose={() => {}} main={<button>Row</button>}
    detail={<Detail key={key} title={`Detail ${key}`}><button>Action {key}</button></Detail>} />;
  await act(() => root.render(keyed("a")));
  host.querySelector<HTMLElement>(".detail-body button")?.focus();
  await act(() => root.render(keyed("b")));
  expect(document.activeElement?.textContent).toBe("Detail b");
});

test("resizes with keys, persists manual preference but not automatic compression", async () => {
  await act(() => root.render(view("a")));
  const separator = host.querySelector('[role="separator"]') as HTMLElement;
  expect(separator.getAttribute("aria-valuenow")).toBe("560");
  await act(() => { separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })); });
  expect(localStorage.getItem("desktop.workspace.v1.flows.width")).toBe("576");
  await act(() => resize(800));
  expect(separator.getAttribute("aria-valuenow")).toBe("400");
  expect(localStorage.getItem("desktop.workspace.v1.flows.width")).toBe("576");
  await act(() => resize(1200));
  expect(separator.getAttribute("aria-valuenow")).toBe("576");
});

for (const moves of [[], [500], [550, 500], [450]] as number[][]) {
  test(`a drag with no visible width change preserves the preferred width (${moves.join(",")})`, async () => {
    localStorage.setItem("desktop.workspace.v1.flows.width", "700");
    await act(() => root.render(view("a")));
    await act(() => resize(800));
    const separator = host.querySelector<HTMLElement>('[role="separator"]');
    if (!separator) throw new Error("Missing resize separator");
    separator.setPointerCapture = () => {};
    await act(() => {
      separator.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 500, bubbles: true }));
      for (const clientX of moves) separator.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX, bubbles: true }));
      separator.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 500, bubbles: true }));
    });
    expect(localStorage.getItem("desktop.workspace.v1.flows.width")).toBe("700");
    await act(() => resize(1200));
    expect(separator.getAttribute("aria-valuenow")).toBe("700");
  });
}

test("a drag that changes the visible width persists its new preference", async () => {
  localStorage.setItem("desktop.workspace.v1.flows.width", "700");
  await act(() => root.render(view("a")));
  await act(() => resize(800));
  const separator = host.querySelector<HTMLElement>('[role="separator"]');
  if (!separator) throw new Error("Missing resize separator");
  separator.setPointerCapture = () => {};
  await act(() => {
    separator.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 500, bubbles: true }));
    separator.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 520, bubbles: true }));
    separator.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 520, bubbles: true }));
  });
  expect(localStorage.getItem("desktop.workspace.v1.flows.width")).toBe("380");
});

test("responsive changes do not restore focus after an explicit blur", async () => {
  await act(() => root.render(view("a")));
  const separator = host.querySelector<HTMLElement>('[role="separator"]');
  if (!separator) throw new Error("Missing resize separator");
  separator.focus();
  separator.blur();
  await act(() => resize(700));
  expect(document.activeElement).toBe(document.body);
});

for (const target of ["separator", "maximize", "back"] as const) {
  test(`focus returns to detail heading when responsive change removes ${target}`, async () => {
    await act(() => root.render(view("a")));
    if (target === "back") await act(() => resize(700));
    const selector = target === "separator" ? '[role="separator"]' : target === "maximize" ? '[aria-label="Maximize details"]' : ".workspace-controls button";
    const control = host.querySelector<HTMLElement>(selector);
    if (!control) throw new Error(`Missing ${target}`);
    control.focus();
    await act(() => resize(target === "back" ? 1200 : 700));
    expect(document.activeElement?.textContent).toBe("Details");
  });
}

test("responsive changes do not steal focus outside the workspace", async () => {
  await act(() => root.render(view("a")));
  const outside = document.createElement("button");
  document.body.append(outside);
  host.querySelector<HTMLElement>('[role="separator"]')?.focus();
  outside.focus();
  await act(() => resize(700));
  expect(document.activeElement).toBe(outside);
  outside.remove();
});

for (const reason of ["narrow", "close", "maximize"] as const) {
  test(`rolls back an unfinished drag when the handle disappears on ${reason}`, async () => {
    await act(() => root.render(view("a")));
    const separator = host.querySelector('[role="separator"]') as HTMLElement;
    await act(() => { separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    separator.setPointerCapture = () => {};
    const pointer = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
      Object.defineProperty(event, "pointerId", { value: 1 });
      separator.dispatchEvent(event);
    };
    await act(() => { pointer("pointerdown", 500); pointer("pointermove", 420); });
    expect(separator.getAttribute("aria-valuenow")).toBe("656");
    if (reason === "narrow") await act(() => resize(700));
    if (reason === "close") await act(() => root.render(view(null)));
    if (reason === "maximize") await act(() => (host.querySelector('[aria-label="Maximize details"]') as HTMLElement).click());
    expect(host.querySelector('[role="separator"]')).toBeNull();
    if (reason === "narrow") await act(() => resize(1200));
    if (reason === "close") await act(() => root.render(view("a")));
    if (reason === "maximize") await act(() => (host.querySelector('[aria-label="Restore details"]') as HTMLElement).click());
    expect(host.querySelector('[role="separator"]')?.getAttribute("aria-valuenow")).toBe("576");
    expect(localStorage.getItem("desktop.workspace.v1.flows.width")).toBe("576");
  });
}

test("discard pending drag when narrowing removes the separator", async () => {
  await act(() => root.render(view("a")));
  const separator = host.querySelector<HTMLElement>('[role="separator"]');
  if (!separator) throw new Error("Missing resize separator");
  separator.setPointerCapture = () => {};
  await act(() => {
    separator.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 600, bubbles: true }));
    separator.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 550, bubbles: true }));
  });
  expect(separator.getAttribute("aria-valuenow")).toBe("610");
  await act(() => resize(759));
  await act(() => resize(1200));
  expect(host.querySelector('[role="separator"]')?.getAttribute("aria-valuenow")).toBe("560");
  expect(localStorage.getItem("desktop.workspace.v1.flows.width")).toBeNull();
});

test("narrow and maximize hide main, restore split and Escape respects composing", async () => {
  let closed = 0;
  await act(() => root.render(view("a", () => { closed++; })));
  await act(() => (host.querySelector('[aria-label="Maximize details"]') as HTMLElement).click());
  expect(host.querySelector(".workspace-main")?.hasAttribute("hidden")).toBe(true);
  await act(() => resize(700));
  expect(host.textContent).toContain("Back");
  await act(() => resize(1200));
  expect(host.querySelector('[aria-label="Restore details"]')).not.toBeNull();
  const action = host.querySelector(".workspace-detail button") as HTMLElement;
  await act(() => { action.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true })); });
  expect(closed).toBe(0);
  await act(() => { action.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(closed).toBe(1);
});


test("Escape in a workspace inside a dialog yields to nested menus and higher dialogs", async () => {
  let closed = 0;
  let upperClosed = 0;
  const render = (upper: boolean) => <Dialog title="Board" onClose={() => {}}>
    <WorkspaceLayout module="flows" selectionKey="a" onClose={() => { closed++; }} main={<button>Row</button>}
      detail={<div role="menu"><button>Menu item</button></div>} />
    {upper && <Dialog title="Above" onClose={() => { upperClosed++; }}><button>Above action</button></Dialog>}
  </Dialog>;
  const escape = (element: Element, composing = false) => act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: composing }));
  });
  await act(() => root.render(render(false)));
  const menuItem = host.querySelector('[role="menu"] button');
  const close = host.querySelector('[aria-label="Close details"]');
  if (!menuItem || !close) throw new Error("Missing workspace controls");
  // A menu consumes Escape after the workspace handler has had a chance to yield to it.
  const menuEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  const consumeMenuEscape = (event: Event) => event.stopPropagation();
  document.addEventListener("keydown", consumeMenuEscape, { once: true });
  await act(() => { menuItem.dispatchEvent(menuEscape); });
  expect(menuEscape.defaultPrevented).toBe(false);
  await escape(close, true);
  expect(closed).toBe(0);
  await act(() => root.render(render(true)));
  await escape(close);
  expect(closed).toBe(0);
  expect(upperClosed).toBe(1);
  await act(() => root.render(render(false)));
  await escape(close);
  expect(closed).toBe(1);
  const separator = host.querySelector('[role="separator"]');
  if (!separator) throw new Error("Missing workspace separator");
  await escape(separator);
  expect(closed).toBe(2);
});
