import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { BrowserRunReport } from "./browserRun";
import type { RunStep } from "./playwrightTest";

const calls: unknown[][] = [];
let answer = "";
let playwright = true;
mock.module("../platform/browserTests", () => ({
  browserProject: async () => ({ selfCheck: false }),
  browserSetSelfCheck: async (selfCheck: boolean) => ({ selfCheck }),
  browserRunAgain: async (...args: unknown[]) => (calls.push(["again", ...args]), answer),
  browserSaveTest: async (name: string, code: string) => (calls.push(["save", name, code]), { path: "e2e/a.spec.ts", playwright }),
}));

let root: Root | undefined;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let show: (props: { report: BrowserRunReport; steps?: RunStep[]; record?: boolean }) => Promise<void>;

beforeAll(() => registerDom());
beforeEach(async () => {
  await act?.(() => root?.unmount());
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  const { BrowserRunCard } = await import("./BrowserRunCard");
  calls.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  show = (props) => act(() => root!.render(React.createElement(BrowserRunCard, props)));
});
afterAll(async () => {
  await act(() => root?.unmount());
  await unregisterDom();
});

const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const report: BrowserRunReport = { outcome: "passed", steps: 1, ms: 5, end: null, pageErrors: false, video: null, screenshot: null, from: null };
const steps: RunStep[] = [{ action: "navigate", url: "http://localhost:3000/pay" }, { action: "click", target: { role: "button", name: "Pay" } }];

test("Repeat does the same steps again and the card tells how that went", async () => {
  answer = 'FAILED at step 2 of 2 after 30 ms\n1 ok navigate (1 ms)\n2 FAILED click button "Pay" (9 ms): it is disabled';
  await show({ report, steps, record: true });
  await act(async () => button("Repeat")!.click());
  expect(calls).toEqual([["again", steps, true, null]]);
  expect(host.textContent).toContain("Browser test failed");
  expect(host.textContent).toContain("it is disabled");
  expect(host.textContent).toContain("repeated by you");
  // A failed test is not kept.
  expect(button("Save as test")).toBeUndefined();

  answer = "This project's browser closed";
  await act(async () => button("Repeat")!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("This project's browser closed");
});

test("a passed test is saved for Playwright, and what is missing to run it is said", async () => {
  playwright = false;
  await show({ report, steps });
  await act(async () => button("Save as test")!.click());
  expect(calls[0]?.slice(0, 2)).toEqual(["save", "pay"]);
  expect(String(calls[0]?.[2])).toContain('getByRole("button", { name: "Pay" }).click()');
  expect(host.textContent).toContain("Saved as e2e/a.spec.ts");
  expect(host.textContent).toContain("npm init playwright");
  expect(button("Save as test")).toBeUndefined();
});

test("a test by refs can be neither repeated nor saved, and says why; one without its steps offers neither", async () => {
  await show({ report, steps: [{ action: "click", target: { ref: "e1" } }] });
  for (const label of ["Repeat", "Save as test"]) {
    expect(button(label)?.disabled).toBe(true);
    expect(button(label)?.title).toContain("refs");
  }
  await show({ report });
  expect(button("Repeat")).toBeUndefined();
  expect(button("Save as test")).toBeUndefined();
});
