import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { TelegramAttachment } from "./telegramSession";

let root: Root;
let host: HTMLElement;
let act: typeof import("react").act;
let createElement: typeof import("react").createElement;
let useState: typeof import("react").useState;
let TelegramSessionDialog: typeof import("./TelegramSessionDialog").TelegramSessionDialog;

beforeAll(async () => {
  registerDom();
  ({ act, createElement, useState } = await import("react"));
  ({ TelegramSessionDialog } = await import("./TelegramSessionDialog"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const shared: TelegramAttachment = { state: "active", topicUrl: "https://t.me/fixture/1" };

function button(label: string): HTMLButtonElement {
  const result = [...document.querySelectorAll("button")].find(element => element.textContent === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}

async function open(initial: TelegramAttachment, operations: string[]) {
  function Session() {
    const [attachment, setAttachment] = useState(initial);
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>Telegram session</button>
      {open && <TelegramSessionDialog supported attachment={attachment}
        onClose={() => setOpen(false)} onSettings={() => {}}
        onControl={async operation => {
          if (operation === "status") return true;
          operations.push(operation);
          setAttachment(operation === "attach" ? shared : { state: "detached" });
          return true;
        }} />}
    </>;
  }
  await act(() => root.render(createElement(Session)));
  const trigger = button("Telegram session");
  trigger.focus();
  await act(() => trigger.click());
  return trigger;
}

test("the modal overlay is mounted outside the session pane", async () => {
  await open(shared, []);
  const layer = document.querySelector('[role="dialog"]')?.parentElement;
  expect(layer?.parentElement === document.body).toBe(true);
  expect(layer?.classList.contains("telegram-session-overlay")).toBe(true);
});

for (const [name, attachment] of [["before", { state: "detached" }], ["while", shared]] as const) {
  test(`the dialog says ${name} sharing that commands reach the group and who can answer`, async () => {
    await open(attachment as typeof shared, []);
    const text = document.querySelector('[role="dialog"]')?.textContent ?? "";
    expect(text).toContain("A request shows the full command or change, and everyone in the group can read it.");
    expect(text).toContain("Only the paired account can answer.");
  });
}

test("with no bot the dialog says to connect one in Settings, and names no version", async () => {
  let settings = 0;
  const asked: string[] = [];
  function Session() {
    const [attachment, setAttachment] = useState<TelegramAttachment>({ state: "detached" });
    return <TelegramSessionDialog supported attachment={attachment} onClose={() => {}} onSettings={() => { settings += 1; }}
      onControl={async operation => { asked.push(operation); setAttachment({ state: "unavailable", reason: "pairing-required" }); return true; }} />;
  }
  await act(async () => root.render(createElement(Session)));
  // Asked when it opens, so what it says is not from when the session was opened.
  expect(asked).toEqual(["status"]);
  const text = document.querySelector('[role="dialog"]')?.textContent ?? "";
  expect(text).toContain("No Telegram bot is connected. Connect one in Settings → Integrations");
  expect(text).not.toMatch(/version|update/i);
  expect(document.querySelector("form")).toBeNull();
  await act(() => button("Open Integrations").click());
  expect(settings).toBe(1);
});

test("Close and Open Integrations dismiss the unsupported Desktop-sessions dialog", async () => {
  let settings = 0;
  let closed = 0;
  function Host() {
    const [show, setShow] = useState(true);
    if (!show) return null;
    return createElement(TelegramSessionDialog, {
      supported: false,
      attachment: null,
      onClose: () => { closed += 1; setShow(false); },
      onSettings: () => { settings += 1; },
      onControl: async () => false,
    });
  }
  await act(() => root.render(createElement(Host)));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector(".telegram-session-overlay")?.parentElement === document.body).toBe(true);
  expect(button("Close").type).toBe("button");
  expect(button("Open Integrations").type).toBe("button");

  await act(() => button("Open Integrations").click());
  // Open Integrations dismisses first, then navigates — never leave a portaled overlay over Settings.
  expect(closed).toBe(1);
  expect(settings).toBe(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  closed = 0;
  settings = 0;
  await act(() => root.render(createElement(Host, { key: "close-pass" })));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(() => button("Close").click());
  expect(closed).toBe(1);
  expect(settings).toBe(0);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("a parent that only navigates on Open Integrations still loses the portaled dialog", async () => {
  let open = true;
  let settings = 0;
  function Session() {
    return open ? createElement(TelegramSessionDialog, {
      supported: false,
      attachment: null,
      // Parent forgets to clear — the dialog must dismiss itself before navigating.
      onClose: () => { open = false; },
      onSettings: () => { settings += 1; },
      onControl: async () => false,
    }) : null;
  }
  await act(() => root.render(createElement(Session)));
  await act(() => button("Open Integrations").click());
  expect(settings).toBe(1);
  await act(() => root.render(createElement(Session)));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("sharing keeps keyboard focus inside the dialog when the topic form disappears", async () => {
  const operations: string[] = [];
  const trigger = await open({ state: "detached" }, operations);
  const input = document.querySelector("input")!;
  expect(document.activeElement).toBe(input);

  await act(async () => {
    input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  expect(operations).toEqual(["attach"]);
  expect(document.querySelector('[role="status"]')?.textContent).toBe("This session is shared in Telegram.");
  expect(document.activeElement === button("Close")).toBe(true);
  await act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  await act(() => trigger.click());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelector('[role="status"]')?.textContent).toBe("This session is shared in Telegram.");
  await act(() => button("Close").click());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  expect(operations).toEqual(["attach"]);
});

test("detaching keeps focus when the Detach button gives way to the topic form", async () => {
  const operations: string[] = [];
  const trigger = await open(shared, operations);
  const detach = button("Detach");
  detach.focus();

  await act(async () => detach.click());

  expect(operations).toEqual(["detach"]);
  expect(document.querySelector("form")?.contains(button("Share in Telegram"))).toBe(true);
  expect(document.activeElement === button("Close")).toBe(true);
  await act(() => button("Close").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(operations).toEqual(["detach"]);
});
