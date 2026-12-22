import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../../test/dom";
import type { AssistantSettingsApi } from "./api";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AutostartSection: typeof import("./AutostartSection").AutostartSection;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AutostartSection = (await import("./AutostartSection")).AutostartSection;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await React.act(() => root.render(null));
});

function fakeApi(initial: boolean, saveFails = false) {
  let stored = initial;
  const saved: boolean[] = [];
  let started = 0;
  const api = {
    autostart: async () => stored,
    setAutostart: async (on: boolean) => {
      if (saveFails) throw new Error("disk full");
      saved.push(on);
      stored = on;
      return stored;
    },
    // The toggle never starts the assistant itself: the host does, at launch.
    start: async () => { started += 1; return { ok: true, exitCode: 0, stdout: "", stderr: "" }; },
  } as unknown as AssistantSettingsApi;
  return { api, saved, started: () => started };
}

const box = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const flush = () => React.act(async () => { await Promise.resolve(); });

test("the launch switch shows off by default and saves a change through the settings setter", async () => {
  const fake = fakeApi(false);
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  expect(host.textContent).toContain("Start the assistant when Keryx Desktop opens");
  expect(box().checked).toBe(false);
  await React.act(async () => { box().click(); });
  await flush();
  expect(fake.saved).toEqual([true]);
  expect(box().checked).toBe(true);
  expect(fake.started()).toBe(0);
});

test("a stored on shows on, and turning it off saves false", async () => {
  const fake = fakeApi(true);
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  expect(box().checked).toBe(true);
  await React.act(async () => { box().click(); });
  await flush();
  expect(fake.saved).toEqual([false]);
  expect(box().checked).toBe(false);
});

test("a failed save keeps the old value and says so", async () => {
  const fake = fakeApi(false, true);
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  await React.act(async () => { box().click(); });
  await flush();
  expect(box().checked).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("disk full");
});
