import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { ConfigOption } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";
let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let Composer: typeof import("./Composer").Composer;
let createElement: typeof import("react").createElement;
beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  Composer = (await import("./Composer")).Composer;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});
const opt = (provider: string, model: string) => ({ value: `${provider}/${model}`, name: model, description: provider });
const modelOption = (current: string, options = [opt("anthropic", "sonnet"), opt("anthropic", "opus"), opt("grok", "grok-4")]): ConfigOption =>
  ({ id: "model", name: "Model", category: "model", type: "select", currentValue: current, options }) as unknown as ConfigOption;

function mount(calls: string[]) {
  return (m: ConfigOption) =>
    root.render(
      createElement(Composer, {
        sessionId: "s1",
        busy: false,
        disabledReason: null,
        commands: [],
        modes: null,
        model: m,
        sendKey: "enter",
        onSend: () => true,
        onStop: () => {},
        onMode: () => {},
        onModel: (id: string, v: string) => calls.push(`${id}=${v}`),
        onProviders: () => calls.push("providers"),
      }),
    );
}
const click = (el: Element) => act(() => (el as HTMLElement).click());
const chip = () => host.querySelector<HTMLElement>('button[aria-label^="Model:"]')!;
const picker = () => document.querySelector<HTMLElement>(".model-picker");
const rows = (group: string) => Array.from(document.querySelectorAll<HTMLElement>(`.model-picker [aria-label="${group}"] button`));
const manage = () => document.querySelector<HTMLElement>(".model-picker-manage")!;
const names = (group: string) => rows(group).map((e) => (e.textContent ?? "").trim());
const pressed = (group: string) => rows(group).filter((e) => e.getAttribute("aria-pressed") === "true").map((e) => (e.textContent ?? "").trim());
const row = (group: string, name: string) => rows(group).find((e) => e.textContent?.trim() === name)!;
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const key = (el: Element, name: string) =>
  act(() => void el.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }) as unknown as Event));

test("one chip opens provider and model together; the last provider row opens the providers dialog", async () => {
  const calls: string[] = [];
  await act(() => mount(calls)(modelOption("anthropic/sonnet")));
  expect(chip().textContent).toContain("sonnet");
  expect(chip().getAttribute("aria-label")).toBe("Model: anthropic · sonnet");
  expect(host.querySelector('button[aria-label="Provider"]')).toBeNull();
  await click(chip());
  expect(names("Provider")).toEqual(["anthropic", "grok"]);
  expect(names("Model")).toEqual(["sonnet", "opus"]);
  expect(pressed("Model")).toEqual(["sonnet"]);
  await click(manage());
  expect(calls).toEqual(["providers"]);
  expect(picker()).toBeNull();
});

test("a provider only narrows the list; the session changes when a model is picked, and the picker stays open", async () => {
  const calls: string[] = [];
  const render = mount(calls);
  await act(() => render(modelOption("anthropic/opus")));
  await click(chip());
  await click(row("Provider", "grok"));
  expect(calls).toEqual([]);
  expect(pressed("Provider")).toEqual(["grok"]);
  expect(names("Model")).toEqual(["grok-4"]);
  await click(row("Model", "grok-4"));
  expect(calls).toEqual(["model=grok/grok-4"]);
  await act(() => render(modelOption("grok/grok-4")));
  expect(picker()).not.toBeNull();
  expect(pressed("Model")).toEqual(["grok-4"]);
  // The model already in use is not sent again.
  await click(row("Model", "grok-4"));
  expect(calls).toHaveLength(1);
  // A new opening starts at the provider in use.
  await click(chip());
  expect(picker()).toBeNull();
  await act(() => render(modelOption("anthropic/opus")));
  await click(chip());
  expect(pressed("Provider")).toEqual(["anthropic"]);
  await click(chip());
});

test("a config_option_update refreshes the picker; a provider that is gone falls back to the one in use", async () => {
  const render = mount([]);
  await act(() => render(modelOption("anthropic/sonnet")));
  await click(chip());
  await click(row("Provider", "grok"));
  await act(() => render(modelOption("anthropic/sonnet", [opt("anthropic", "sonnet")])));
  expect(names("Provider")).toEqual(["anthropic"]);
  expect(names("Model")).toEqual(["sonnet"]);
  await click(chip());
});

test("the search covers every provider and names each row's; Free only narrows to free models", async () => {
  const flagged = { ...opt("openrouter", "vendor/priced-zero"), _meta: { keryx: { free: true } } };
  const options = [opt("openrouter", "vendor/paid"), opt("openrouter", "vendor/small:free"), flagged, opt("grok", "grok-4")];
  await act(() => mount([])(modelOption("openrouter/vendor/paid", options)));
  await click(chip());
  expect(document.activeElement).toBe(search());
  expect(names("Model").length).toBe(3);
  await type(search(), "grok");
  expect(names("Model")).toEqual(["grok-4grok"]);
  expect(pressed("Provider")).toEqual([]);
  await type(search(), "small vendor");
  expect(names("Model")).toEqual(["vendor/small:freeopenrouterfree"]);
  await type(search(), "");
  await click(document.querySelector('.model-picker input[type="checkbox"]')!);
  expect(names("Model").length).toBe(2);
  await type(search(), "paid");
  expect(names("Model")).toEqual([]);
  expect(picker()?.textContent).toContain("No model matches.");
  await click(chip());
});

test("the provider filter matches the name and the id, leaves the models alone and Enter shows the first match", async () => {
  const calls: string[] = [];
  const work = { value: "deepseek-2/chat", name: "chat", description: "Work" };
  await act(() => mount(calls)(modelOption("anthropic/sonnet", [opt("anthropic", "sonnet"), opt("deepseek", "chat"), work, opt("grok", "grok-4")])));
  await click(chip());
  const filter = document.querySelector<HTMLInputElement>('input[aria-label="Filter providers"]')!;
  await type(filter, "deep");
  expect(names("Provider")).toEqual(["deepseek", "Work"]);
  expect(names("Model")).toEqual(["sonnet"]);
  await type(filter, "work");
  await key(filter, "Enter");
  expect(pressed("Provider")).toEqual(["Work"]);
  expect(names("Model")).toEqual(["chat"]);
  expect(document.activeElement).toBe(search());
  expect(calls).toEqual([]);
  await type(filter, "nothing");
  expect(names("Provider")).toEqual([]);
  expect(picker()?.textContent).toContain("No provider matches.");
  expect(manage()).not.toBeNull();
  // Each opening starts with an empty filter.
  await click(chip());
  await click(chip());
  expect(names("Provider")).toHaveLength(4);
  await click(chip());
});

test("keyboard: Enter takes the first match and closes, arrows walk the lists, Escape gives focus back to the chip", async () => {
  const calls: string[] = [];
  await act(() => mount(calls)(modelOption("anthropic/sonnet")));
  await click(chip());
  // With nothing typed Enter must not switch to whichever model is listed first.
  await key(search(), "Enter");
  expect(calls).toEqual([]);
  expect(picker()).toBeNull();
  await click(chip());
  await type(search(), "grok");
  await key(search(), "Enter");
  expect(calls).toEqual(["model=grok/grok-4"]);
  expect(picker()).toBeNull();

  await click(chip());
  await key(search(), "ArrowDown");
  expect(document.activeElement?.textContent).toBe("sonnet");
  await key(document.activeElement!, "ArrowDown");
  expect(document.activeElement?.textContent).toBe("opus");
  await key(document.activeElement!, "ArrowLeft");
  expect(document.activeElement).toBe(row("Provider", "anthropic"));
  await key(document.activeElement!, "ArrowRight");
  await key(document.activeElement!, "ArrowUp");
  expect(document.activeElement).toBe(search());
  await key(search(), "Escape");
  expect(picker()).toBeNull();
  expect(document.activeElement).toBe(chip());
});

test("another surface can open it below its button and word the effort note itself", async () => {
  const { ModelPicker } = await import("./ModelPicker");
  const anchor = document.createElement("button");
  anchor.getBoundingClientRect = () => ({ left: 100, right: 200, top: 40, bottom: 64, width: 100, height: 24, x: 100, y: 40, toJSON: () => ({}) });
  document.body.append(anchor);
  const level = { id: "thought_level", name: "Reasoning", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }] } as unknown as ConfigOption;
  const base = { anchor, model: modelOption("anthropic/sonnet"), thoughtLevel: level, freeOnly: false, onFreeOnly: () => {}, onPick: () => {}, onClose: () => {} };
  await act(() => root.render(createElement(ModelPicker, { ...base, placement: "below", effortNote: "Used for every run." })));
  expect(picker()!.style.top).toBe("68px");
  expect(picker()!.style.bottom).toBe("");
  expect(picker()!.style.maxHeight).toBe(`${window.innerHeight - 64 - 12}px`);
  expect(picker()!.textContent).toContain("Used for every run.");
  await act(() => root.render(createElement(ModelPicker, base)));
  expect(picker()!.style.bottom).toBe(`${window.innerHeight - 40 + 4}px`);
  expect(picker()!.style.top).toBe("");
  expect(picker()!.textContent).toContain("remembered for new sessions");
  await act(() => root.render(null));
  anchor.remove();
});
