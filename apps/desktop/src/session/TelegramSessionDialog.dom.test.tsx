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
