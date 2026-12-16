import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let CommandPalette: typeof import("./CommandPalette").CommandPalette;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  CommandPalette = (await import("./CommandPalette")).CommandPalette;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

test("an item with the keryx icon shows the Keryx mark; other items keep their icon", async () => {
  await React.act(() => root.render(
    <CommandPalette onClose={() => {}} items={[
      { id: "v-settings", group: "Go to", label: "Settings", icon: "settings", run: () => {} },
      { id: "v-assistant", group: "Go to", label: "Assistant", icon: "keryx", run: () => {} },
    ]} />,
  ));
  const row = (label: string) => Array.from(host.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes(label))!;
  expect(row("Assistant").querySelector("img.inline-mark")).not.toBeNull();
  expect(row("Assistant").querySelector("svg")).toBeNull();
  expect(row("Settings").querySelector("img")).toBeNull();
  expect(row("Settings").querySelector("svg")).not.toBeNull();
});
