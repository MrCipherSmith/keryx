import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { HubFolio } from "../platform/folios";
import type { FolioApi } from "./FolioPanel";
import { notifyWorktreeChanged } from "./useWorktreeRefresh";

// The panel takes its host calls as a prop, so no module mock is needed.
let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let FolioPanel: typeof import("./FolioPanel").FolioPanel;
let bus: typeof import("./folioBus");
let prefs: typeof import("../lib/prefs");

const PLAN = ".keryx/folios/plan.html";

beforeAll(async () => {
  registerDom();
  // The addresses below are blank pages, which the test DOM can load.
  Object.assign((window as unknown as { happyDOM: { settings: object } }).happyDOM.settings, { enableIframePageLoading: true });
  React = await import("react");
  act = React.act as unknown as typeof act;
  ({ FolioPanel } = await import("./FolioPanel"));
  bus = await import("./folioBus");
  prefs = await import("../lib/prefs");
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});
beforeEach(async () => {
  await act(() => root.render(null));
});

const unexpected = async (): Promise<never> => { throw new Error("unexpected Hub call"); };
const api = (over: Partial<FolioApi> = {}): FolioApi => ({
  list: async () => [{ path: PLAN, title: "Q1 plan", modified: 1_800_000_000_000 }],
  open: async () => ({ url: "about:blank#1", title: "Q1 plan" }),
  save: async () => null,
  hub: { find: async () => null, publish: unexpected, setAccess: unexpected, unpublish: unexpected },
  ...over,
});
const mount = (a: FolioApi, visible = true) =>
  act(async () => root.render(React.createElement(FolioPanel, { cwd: "/p", visible, api: a })));
const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name)!;
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const frame = () => host.querySelector("iframe");

test("lists the folios and shows the chosen one in a frame that only runs scripts", async () => {
  await mount(api());
  const row = host.querySelector(".folio-row")!;
  expect(row.querySelector(".folio-row-title")!.textContent).toBe("Q1 plan");
  await click(row);
  expect(frame()!.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame()!.getAttribute("src")).toBe("about:blank#1");
  expect(frame()!.getAttribute("title")).toBe("Q1 plan");
  await click(button("All folios"));
  expect(frame()).toBeNull();
  expect(host.querySelector(".folio-row")).not.toBeNull();
});

test("an empty project says how to get a folio, and a failed listing can be retried", async () => {
  await mount(api({ list: async () => [] }));
  expect(host.textContent).toContain("No folios yet");
  let fail = true;
  await mount(api({ list: async () => { if (fail) throw new Error("no host"); return []; } }));
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("no host");
  fail = false;
  await click(button("Retry"));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("a requested folio opens, also when the request came before the panel", async () => {
  const opened: string[] = [];
  const a = api({ open: async (_cwd, path) => (opened.push(path), { url: "about:blank#1", title: path }) });
  bus.openFolio(PLAN);
  expect(prefs.getPrefs().sidePanel).toBe("folios");
  await mount(a);
  expect(opened).toEqual([PLAN]);
  await act(async () => bus.openFolio(".keryx/folios/b.html"));
  expect(opened.at(-1)).toBe(".keryx/folios/b.html");
});

test("after a turn the folio is read again, and the frame is replaced only when its address changed", async () => {
  let url = "about:blank#1";
  await mount(api({ open: async () => ({ url, title: "Plan" }) }));
  await click(host.querySelector(".folio-row")!);
  const first = frame();
  await act(async () => notifyWorktreeChanged("/p"));
  expect(frame()).toBe(first);
  expect(frame()!.getAttribute("src")).toBe("about:blank#1");
  url = "about:blank#2";
  await act(async () => notifyWorktreeChanged("/p"));
  expect(frame()!.getAttribute("src")).toBe("about:blank#2");
});

test("saving says where the file went, says nothing when cancelled, and shows a failure", async () => {
  const answers: Array<() => Promise<string | null>> = [async () => "/tmp/plan.html", async () => null, async () => { throw "Saving a PDF needs Google Chrome."; }];
  const formats: string[] = [];
  await mount(api({ save: (_cwd, _path, format) => (formats.push(format), answers.shift()!()) }));
  await click(host.querySelector(".folio-row")!);
  await click(button("Save HTML"));
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Saved to /tmp/plan.html");
  await click(button("Save PDF"));
  expect(host.querySelector('[role="status"]')).toBeNull();
  await click(button("Save PDF"));
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Saving a PDF needs Google Chrome.");
  expect(formats).toEqual(["html", "pdf", "pdf"]);
  expect(button("Save PDF").hasAttribute("disabled")).toBe(false);
});

test("filling the window keeps the same frame, and Escape goes back", async () => {
  await mount(api());
  await click(host.querySelector(".folio-row")!);
  const before = frame();
  await click(button("Fill the window"));
  expect(host.querySelector(".folio-view")!.getAttribute("data-expanded")).toBe("true");
  expect(button("Fill the window").getAttribute("aria-pressed")).toBe("true");
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
  expect(host.querySelector(".folio-view")!.getAttribute("data-expanded")).toBe("false");
  expect(frame()).toBe(before);
});

const HUB_FOLIO: HubFolio = { id: "f1", name: "plan.html", access: "private", url: "https://hub.example/?folio=f1", mine: true, sharedOwner: false };
const choose = (access: string) => click(host.querySelector(`input[type="radio"][value="${access}"]`)!);
const linkShown = () => host.querySelector<HTMLInputElement>('input[aria-label="Link"]')?.value;

test("sharing publishes only on the button, privately unless a wider level is chosen, and shows the link", async () => {
  const calls: unknown[][] = [];
  await mount(api({ hub: {
    find: async () => null,
    publish: async (...args) => (calls.push(["publish", ...args]), { ...HUB_FOLIO, access: args[2] ?? "link", url: "https://hub.example/f/abc" }),
    setAccess: async (...args) => (calls.push(["access", ...args]), { ...HUB_FOLIO, access: args[2] }),
    unpublish: async (...args) => void calls.push(["unpublish", ...args]),
  } }));
  await click(host.querySelector(".folio-row")!);
  await click(button("Share"));
  expect(host.querySelector<HTMLInputElement>('input[value="private"]')!.checked).toBe(true);
  expect(calls).toEqual([]);
  await choose("link");
  await click(button("Publish to the Hub"));
  expect(linkShown()).toBe("https://hub.example/f/abc");

  // While another level is chosen but not applied, the link that is about to change is not offered.
  await choose("private");
  expect(linkShown()).toBeUndefined();
  expect(host.textContent).toContain("stops working for good");
  await click(button("Change access"));
  await click(button("Update the page"));
  await click(button("Remove from the Hub"));
  expect(button("Publish to the Hub").hasAttribute("disabled")).toBe(false);
  expect(calls).toEqual([["publish", "/p", PLAN, "link"], ["access", "/p", "f1", "private"], ["publish", "/p", PLAN, "private"], ["unpublish", "/p", "f1"]]);
});

test("a project without a Hub says why and can be asked again; a shared token is named", async () => {
  const answers: Array<() => Promise<HubFolio | null>> = [async () => { throw "This checkout is not connected to a Team Hub."; }, async () => ({ ...HUB_FOLIO, sharedOwner: true })];
  await mount(api({ hub: { find: () => answers.shift()!(), publish: async () => { throw "The Hub did not answer"; }, setAccess: unexpected, unpublish: unexpected } }));
  await click(host.querySelector(".folio-row")!);
  await click(button("Share"));
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("not connected");
  await click(button("Retry"));
  expect(host.textContent).toContain("everyone who holds the same Hub token");
  await click(button("Update the page"));
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("The Hub did not answer");
  expect(linkShown()).toBe(HUB_FOLIO.url);
});

test("only HTML files directly in the folder are folios", () => {
  expect(bus.isFolioPath(PLAN)).toBe(true);
  for (const path of ["plan.html", ".keryx/folios/a/b.html", ".keryx/folios/.html", ".keryx/folios/a.md", "x/.keryx/folios/a.html"]) expect(bus.isFolioPath(path)).toBe(false);
});
