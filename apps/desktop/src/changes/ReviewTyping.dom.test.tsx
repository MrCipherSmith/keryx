// Typing in the comment form must not re-render the diff rows: the draft text lives in the form component.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { FileDiff } from "../platform/commands";
import { numberedDiffLines } from "../components/unifiedDiff";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let ReviewDiff: typeof import("./ReviewDiff").ReviewDiff;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ ReviewDiff } = await import("./ReviewDiff"));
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

const TEXT = ["@@ -1,2 +1,2 @@", " a", "-b", "+B"].join("\n");
const typeInto = (area: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
  area.dispatchEvent(new Event("input", { bubbles: true }));
});

test("a keystroke in the comment form does not re-render the diff rows", async () => {
  const lines = numberedDiffLines(TEXT);
  // Every render of a row reads its text: count the reads of one row's text.
  let reads = 0;
  const row = lines[1]!;
  const real = row.text;
  Object.defineProperty(row, "text", { get: () => (reads++, real), configurable: true });
  const diff: FileDiff = { path: "src/a.ts", status: "M", binary: false, tooLarge: false, text: TEXT };
  await act(() => root.render(React.createElement(ReviewDiff, {
    diff, lines, base: null, layout: "unified", wrap: false,
    blame: { on: false, old: {}, new: {} }, canComment: true, onComment: () => true, cursor: 1,
  })));
  await act(async () => void host.querySelector<HTMLButtonElement>("[aria-label=\"Comment on old line 2\"]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const area = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await typeInto(area, "x");
  const before = reads;
  await typeInto(area, "xy");
  await typeInto(area, "xyz");
  expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("xyz");
  expect(reads).toBe(before);
});
