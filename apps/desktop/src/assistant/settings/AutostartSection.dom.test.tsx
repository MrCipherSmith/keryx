import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../../test/dom";
import type { AssistantLoginView } from "../../platform/assistant";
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

const unit = (over: Partial<AssistantLoginView> = {}): AssistantLoginView => ({ backend: "launchd", file: "/L/com.keryx.assistant.plist", installed: false, loaded: false, programFound: false, ...over });

function fakeApi(initial: boolean, saveFails = false, login: AssistantLoginView | Error = unit(), opts: { changeFails?: boolean; readFailsAfterChange?: boolean } = {}) {
  let stored = initial;
  let view: AssistantLoginView | Error = login;
  let changed = false;
  const saved: boolean[] = [];
  const logins: boolean[] = [];
  let started = 0;
  const api = {
    autostart: async () => stored,
    setAutostart: async (on: boolean) => {
      if (saveFails) throw new Error("disk full");
      saved.push(on);
      stored = on;
      return stored;
    },
    loginStatus: async () => {
      if (changed && opts.readFailsAfterChange) throw new Error("status unreadable");
      if (view instanceof Error) throw view;
      return view;
    },
    setLogin: async (on: boolean) => {
      if (view instanceof Error) throw view;
      logins.push(on);
      if (opts.changeFails) throw new Error("launchd refused");
      changed = true;
      view = on ? unit({ installed: true, loaded: true, programFound: true }) : unit();
      return { ok: true, exitCode: 0, stdout: "", stderr: "" };
    },
    // The toggle never starts the assistant itself: the host does, at launch.
    start: async () => { started += 1; return { ok: true, exitCode: 0, stdout: "", stderr: "" }; },
  } as unknown as AssistantSettingsApi;
  return { api, saved, logins, started: () => started };
}

const box = () => host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]!;
const loginBox = () => host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!;
const flush = () => React.act(async () => { await Promise.resolve(); });

test("the launch switch shows the stored value and saves a change through the settings setter", async () => {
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

test("the login switch shows the system's state and installs the unit when turned on", async () => {
  const fake = fakeApi(true);
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  expect(host.textContent).toContain("Start the assistant when you log in");
  expect(loginBox().checked).toBe(false);
  await React.act(async () => { loginBox().click(); });
  await flush();
  expect(fake.logins).toEqual([true]);
  expect(loginBox().checked).toBe(true);
  expect(host.textContent).toContain("LaunchAgent");
  expect(fake.saved).toEqual([]);
});

test("an installed unit shows on, turning it off removes it, and a unit the system dropped warns", async () => {
  const fake = fakeApi(true, false, unit({ installed: true, loaded: true, programFound: true }));
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  expect(loginBox().checked).toBe(true);
  await React.act(async () => { loginBox().click(); });
  await flush();
  expect(fake.logins).toEqual([false]);
  expect(loginBox().checked).toBe(false);
  const dropped = fakeApi(true, false, unit({ backend: "systemd", installed: true, loaded: false, programFound: true }));
  await React.act(() => root.render(<AutostartSection api={dropped.api} />));
  await flush();
  expect(host.textContent).toContain("systemd user service");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("not loaded");
});

test("a machine without launchd or systemd says why and leaves the switch disabled", async () => {
  const fake = fakeApi(true, false, new Error("Starting the assistant at login needs macOS launchd or Linux systemd."));
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  expect(loginBox().disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("needs macOS launchd or Linux systemd");
});

test("a change that worked but whose state cannot be read is not reported as failed", async () => {
  const fake = fakeApi(true, false, unit(), { readFailsAfterChange: true });
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  await React.act(async () => { loginBox().click(); });
  await flush();
  const text = host.querySelector('[role="alert"]')?.textContent ?? "";
  expect(text).toContain("was turned on, but its state could not be read");
  expect(text).not.toContain("could not be turned on");
});

test("a failed change names its error and the row shows the state read back", async () => {
  const fake = fakeApi(true, false, unit(), { changeFails: true });
  await React.act(() => root.render(<AutostartSection api={fake.api} />));
  await flush();
  await React.act(async () => { loginBox().click(); });
  await flush();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be turned on: launchd refused");
  expect(loginBox().checked).toBe(false);
});
