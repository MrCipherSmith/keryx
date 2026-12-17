import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantStatusView } from "../platform/assistant";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AssistantTelegramPointer: typeof import("./AssistantTelegramPointer").AssistantTelegramPointer;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AssistantTelegramPointer = (await import("./AssistantTelegramPointer")).AssistantTelegramPointer;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

const status: AssistantStatusView = { running: true, pid: 1, telegram: "configured", chatId: -100123, sourcesCovered: [], sessions: [], pending: [] };

test("shows the assistant bot's state and opens its settings", async () => {
  let opened = 0;
  await React.act(async () => { root.render(<AssistantTelegramPointer onOpen={() => { opened += 1; }} load={async () => status} />); });
  expect(host.textContent).toContain("set up in Settings → Assistant");
  expect(host.textContent).toContain("The assistant is running, chat -100123.");
  expect(host.textContent).toContain("configured");
  await React.act(async () => { host.querySelector("button")!.click(); });
  expect(opened).toBe(1);
});
