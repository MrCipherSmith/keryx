import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../../test/dom";
import { numberedDiffLines } from "../unifiedDiff";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let DiffLines: typeof import("./DiffLines").DiffLines;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ DiffLines } = await import("./DiffLines"));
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

const LINES = numberedDiffLines(["--- a/a.ts", "+++ b/a.ts", "@@ -10,3 +10,4 @@", " keep", "-old line", "+new line", "+extra"].join("\n"));

test("draws a row per line with both gutters and marks selected rows", async () => {
  await act(() => root.render(<DiffLines lines={LINES} ariaLabel="Diff" isSelected={(l) => l.newNo === 11} />));
  expect(host.querySelector('[aria-label="Diff"]')).not.toBeNull();
  expect(host.querySelectorAll(".changes-row-group").length).toBe(LINES.length);
  expect(host.querySelectorAll(".changes-line.is-selected").length).toBe(1);
  expect(host.querySelectorAll("button.changes-gutter").length).toBe(0);
});

test("line numbers pick a line when enabled and report the shift key", async () => {
  const picks: Array<[string, number, boolean]> = [];
  await act(() =>
    root.render(<DiffLines lines={LINES} ariaLabel="Diff" canPick onPickLine={(s, n, shift) => void picks.push([s, n, shift])} />),
  );
  const btn = host.querySelector('button[aria-label="Comment on new line 11"]') as HTMLButtonElement;
  await act(() => void btn.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
  expect(picks).toEqual([["new", 11, true]]);
});

test("renderAfter puts content under the chosen row", async () => {
  await act(() =>
    root.render(<DiffLines lines={LINES} ariaLabel="Diff" renderAfter={(i) => (i === 3 ? <p className="slot">here</p> : null)} />),
  );
  const groups = host.querySelectorAll(".changes-row-group");
  expect(groups[3]?.querySelector(".slot")).not.toBeNull();
  expect(host.querySelectorAll(".slot").length).toBe(1);
});

test("highlights code cells for a language and leaves headers plain", async () => {
  await act(() => root.render(<DiffLines lines={LINES} ariaLabel="Diff" language="typescript" />));
  expect(host.querySelectorAll(".changes-code.hljs").length).toBeGreaterThan(0);
  expect(host.querySelector(".changes-hunk .changes-code.hljs")).toBeNull();
});
