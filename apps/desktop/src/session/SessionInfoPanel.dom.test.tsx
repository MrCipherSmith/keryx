import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

const ID = "cc97ac39-1fe3-4afb-af64-fe19043dd176";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let SessionInfoPanel: typeof import("./SessionInfoPanel").SessionInfoPanel;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let reducer: typeof import("./reducer");
let written: string[];
let failCopy: boolean;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  SessionInfoPanel = (await import("./SessionInfoPanel")).SessionInfoPanel;
  ToastProvider = (await import("../components/Toasts")).ToastProvider;
  reducer = await import("./reducer");
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});
beforeEach(async () => {
  written = [];
  failCopy = false;
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: (t: string) => (failCopy ? Promise.reject(new Error("denied")) : (written.push(t), Promise.resolve())) },
    configurable: true,
  });
  await act(() => root.render(null));
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const MODEL = {
  id: "model", name: "Model", category: "model", type: "select", currentValue: "claude-opus-5-5",
  options: [{ value: "claude-opus-5-5", name: "Opus 5.5" }],
};

async function mount(sessionId: string | null = ID, sshHost?: string, usage?: import("./reducer").Usage) {
  const state = { ...reducer.shownView(reducer.initialState), sessionId, held: true, configOptions: [MODEL], usage: usage ?? null } as unknown as import("./reducer").SessionState;
  await act(async () =>
    root.render(React.createElement(ToastProvider, null, React.createElement(SessionInfoPanel, { git: null, state, permissions: [], asks: [], onShowSubagent: () => {}, cwd: "/Users/me/work/app", projectName: "app", host: sshHost }))),
  );
}
const btn = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const click = (el: Element) =>
  act(async () => {
    (el as HTMLElement).click();
    await Promise.resolve();
  });

test("the Id row shows the short form and Copy session id puts the full id on the clipboard, with a toast", async () => {
  await mount();
  const row = btn("Copy session id")!.closest(".info-row")!;
  expect(row.querySelector(".info-val")!.textContent).toBe("043dd176");
  await click(btn("Copy session id")!);
  expect(written).toEqual([ID]);
  const toast = document.querySelector(".toast-ok")!;
  expect(toast.textContent).toContain("Copied session id");
  expect(toast.textContent).toContain(ID);
});

test("the folder path and the model id copy their full values, not what the row shows", async () => {
  await mount();
  await click(btn("Copy folder path")!);
  await click(btn("Copy model id")!);
  expect(written).toEqual(["/Users/me/work/app", "claude-opus-5-5"]);
});

test("a failed copy says so in an error toast", async () => {
  failCopy = true;
  await mount();
  await click(btn("Copy session id")!);
  await act(() => Promise.resolve());
  expect(document.querySelector(".toast-error")!.textContent).toContain("Could not copy the session id");
});

test("Info identifies the SSH host and shows the last call against its context limit", async () => {
  await mount(ID, "geekom", { used: 80, size: 200, call: null, turn: null, session: null });
  expect(host.querySelector('[aria-label="Runtime"]')?.textContent).toContain("SSH · geekom");
  expect(host.querySelector('[aria-label="Context"] .info-val')?.textContent).toBe("80 / 200 tokens · 40%");
});

test("with no session there is no Id row and no session id copy button", async () => {
  await mount(null);
  expect(btn("Copy session id")).toBeNull();
});

test("info values are on the selectable allowlist", async () => {
  const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  const allow = css.slice(css.indexOf("/* Content people read or copy stays selectable. */"), css.indexOf("user-select: text"));
  expect(allow).toContain(".info-val");
});

test("Info reads the current checkout while busy and copies the complete commit id", async () => {
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  execFileSync(process.execPath, [fileURLToPath(new URL("../test/session-info-git.fixture.tsx", import.meta.url))], { timeout: 8000 });
});

test("Agent follows the shown session's model, effort and permission mode, including older ACP metadata", async () => {
  const model = {
    ...MODEL, id: "engine", currentValue: "openrouter/vendor/model",
    options: [{ group: "models", name: "Available models", options: [{ value: "openrouter/vendor/model", name: "Vendor model" }] }],
    _meta: { keryx: { reasoningEffort: "high" } },
  };
  const effort = { id: "thinking", type: "select", category: "thought_level", name: "Thinking", currentValue: "low",
    options: [{ value: "low", name: "Light" }] };
  const permission = { id: "access", type: "select", category: "mode", name: "Permissions", currentValue: "ask",
    options: [{ value: "ask", name: "Ask first" }] };
  const render = async (configOptions: import("../acp/types").ConfigOption[], modes: import("../acp/types").SessionModeState | null) => {
    const state = { ...reducer.shownView(reducer.initialState), sessionId: ID, configOptions, modes };
    await act(async () => root.render(React.createElement(ToastProvider, null,
      React.createElement(SessionInfoPanel, { git: null, state, permissions: [], asks: [], onShowSubagent: () => {}, cwd: "/work/app", projectName: "app" }))));
    return Object.fromEntries([...host.querySelectorAll('[aria-label="Agent"] .info-row')].map(row => [
      row.querySelector(".info-key")?.textContent, row.querySelector(".info-val")?.textContent,
    ]));
  };
  expect(await render([model, effort, permission], null)).toMatchObject({
    Provider: "openrouter", Model: "Vendor model", "Reasoning effort": "Light", "Permission mode": "Ask first",
  });
  expect(await render([model], { currentModeId: "auto", availableModes: [{ id: "auto", name: "Auto approve" }] })).toMatchObject({
    "Reasoning effort": "high", "Permission mode": "Auto approve",
  });
  expect(await render([MODEL], null)).toMatchObject({
    Provider: "—", Model: "Opus 5.5", "Reasoning effort": "—", "Permission mode": "—",
  });
  // keryx's own option: the level the model gets for a stored `minimal` is `low`, and that is what Info shows.
  const keryxEffort = { id: "thought_level", type: "select", category: "thought_level", name: "Reasoning", currentValue: "low",
    options: [{ value: "off", name: "Off" }, { value: "low", name: "Low" }, { value: "high", name: "High" }] };
  expect(await render([{ ...model, _meta: { keryx: { reasoningEffort: "minimal" } } }, keryxEffort], null)).toMatchObject({
    "Reasoning effort": "Low",
  });
});

test("REG-R4-W3-F-001: an account's models show its name as the Provider, and the id in the tooltip", async () => {
  const model = {
    ...MODEL, currentValue: "deepseek-2/deepseek-chat",
    options: [{ value: "deepseek-2/deepseek-chat", name: "deepseek-chat", description: "Work" }],
  };
  const state = { ...reducer.shownView(reducer.initialState), sessionId: ID, configOptions: [model] };
  await act(async () => root.render(React.createElement(ToastProvider, null,
    React.createElement(SessionInfoPanel, { git: null, state, permissions: [], asks: [], onShowSubagent: () => {}, cwd: "/work/app", projectName: "app" }))));
  const val = [...host.querySelectorAll('[aria-label="Agent"] .info-row')].find(r => r.querySelector(".info-key")?.textContent === "Provider")!.querySelector(".info-val")!;
  expect(val.textContent).toBe("Work");
  expect(val.getAttribute("title")).toBe("deepseek-2");
});
