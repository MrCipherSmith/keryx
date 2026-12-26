import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import { notifyWorktreeChanged } from "./useWorktreeRefresh";
import { openFileInSidePanel } from "./openFileBus";
import type { FilesApi } from "./FilesPanel";

// The panel takes its host calls as a prop, so no module mock is needed (those hold for the whole run).
let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let FilesPanel: typeof import("./FilesPanel").FilesPanel;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  FilesPanel = (await import("./FilesPanel")).FilesPanel;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await act(() => root.render(null));
});

const tick = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)));
const rowsText = () => Array.from(host.querySelectorAll(".files-row")).map((r) => r.textContent!.trim());
const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".files-row")).find((r) => r.textContent!.trim() === name)!;
const click = (el: Element) => act(async () => void (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const type = (value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(".files-search input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function api(over: Partial<FilesApi> = {}): FilesApi {
  return {
    list: async (_cwd, query) =>
      query ? { files: ["src/match.ts"], truncated: false } : { files: ["README.md", "src/a.ts", "src/lib/b.ts"], truncated: false },
    read: async (_cwd, path) => ({ path, text: `content of ${path}`, binary: false, size: 10 }),
    ...over,
  };
}

const mount = (a: FilesApi, props: { cwd?: string; visible?: boolean } = {}) =>
  act(async () => root.render(React.createElement(FilesPanel, { cwd: props.cwd ?? "/p", visible: props.visible ?? true, api: a })));

test("loads when first visible and shows folders first, collapsed until clicked", async () => {
  const calls: Array<string | undefined> = [];
  const a = api({ list: async (_c, q) => (calls.push(q), { files: ["README.md", "src/a.ts"], truncated: false }) });
  await mount(a, { visible: false });
  await tick();
  expect(calls).toEqual([]);
  await mount(a, { visible: true });
  await tick();
  expect(calls).toEqual([undefined]);
  expect(rowsText()).toEqual(["src", "README.md"]);
  await click(row("src"));
  expect(rowsText()).toEqual(["src", "a.ts", "README.md"]);
  expect(row("src").getAttribute("aria-expanded")).toBe("true");
  await click(row("src"));
  expect(rowsText()).toEqual(["src", "README.md"]);
});

test("search debounces, lists flat results, and clearing it returns to the tree", async () => {
  const queries: Array<string | undefined> = [];
  const a = api({ list: async (_c, q) => (queries.push(q), q ? { files: ["src/match.ts"], truncated: false } : { files: ["README.md"], truncated: false }) });
  await mount(a);
  await tick();
  await type("mat");
  await tick(20);
  expect(queries).toEqual([undefined]); // still inside the debounce
  await tick(200);
  expect(queries).toEqual([undefined, "mat"]);
  expect(rowsText()).toEqual(["src/match.ts"]);
  await type("");
  expect(rowsText()).toEqual(["README.md"]);
});

test("opening a file shows its text; a binary file shows its size", async () => {
  const a = api({
    list: async () => ({ files: ["a.txt", "b.png"], truncated: false }),
    read: async (_c, path) => (path === "b.png" ? { path, text: null, binary: true, size: 2048 } : { path, text: "hello\nworld", binary: false, size: 11 }),
  });
  await mount(a);
  await tick();
  await click(row("a.txt"));
  await tick();
  expect(host.querySelector(".files-viewer-body")!.textContent).toBe("hello\nworld");
  await click(row("b.png"));
  await tick();
  expect(host.querySelector(".files-viewer")!.textContent).toContain("Binary file, 2048 bytes");
});

test("a long file is cut to 2000 lines with a note", async () => {
  const text = Array.from({ length: 2500 }, (_, i) => `line ${i}`).join("\n");
  await mount(api({ list: async () => ({ files: ["big.txt"], truncated: false }), read: async (_c, path) => ({ path, text, binary: false, size: text.length }) }));
  await tick();
  await click(row("big.txt"));
  await tick();
  expect(host.querySelector(".files-viewer")!.textContent).toContain("Showing first 2000 lines");
  expect(host.querySelector(".files-viewer-body")!.textContent!.split("\n")).toHaveLength(2000);
});

test("a list error shows inline with Retry, and Retry loads the list", async () => {
  let fail = true;
  await mount(api({ list: async () => (fail ? Promise.reject("boom: no such folder") : { files: ["ok.ts"], truncated: false }) }));
  await tick();
  expect(host.querySelector(".files-error")!.textContent).toContain("boom: no such folder");
  fail = false;
  await click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Retry")!);
  await tick();
  expect(host.querySelector(".files-error")).toBeNull();
  expect(rowsText()).toEqual(["ok.ts"]);
});

test("a failed refresh keeps the last list", async () => {
  let calls = 0;
  await mount(api({ list: async () => (++calls === 1 ? { files: ["keep.ts"], truncated: false } : Promise.reject("later failure")) }));
  await tick();
  await act(() => void host.querySelector<HTMLInputElement>("input")!.focus());
  await type("x");
  await tick(250);
  await type("");
  expect(rowsText()).toEqual(["keep.ts"]);
});

test("a read error shows in the viewer, not the list", async () => {
  await mount(api({ list: async () => ({ files: ["a.txt"], truncated: false }), read: async () => Promise.reject("permission denied") }));
  await tick();
  await click(row("a.txt"));
  await tick();
  expect(host.querySelector(".files-viewer .files-error")!.textContent).toBe("permission denied");
  expect(rowsText()).toEqual(["a.txt"]);
});

test("a stale file read does not replace a newer one", async () => {
  const slow = deferred<{ path: string; text: string; binary: boolean; size: number }>();
  const a = api({
    list: async () => ({ files: ["slow.txt", "fast.txt"], truncated: false }),
    read: (_c, path) => (path === "slow.txt" ? slow.promise : Promise.resolve({ path, text: "fast body", binary: false, size: 9 })),
  });
  await mount(a);
  await tick();
  await click(row("slow.txt"));
  await click(row("fast.txt"));
  await tick();
  await act(async () => slow.resolve({ path: "slow.txt", text: "slow body", binary: false, size: 9 }));
  await tick();
  expect(host.querySelector(".files-viewer-body")!.textContent).toBe("fast body");
  expect(host.querySelector(".files-viewer-path")!.textContent).toBe("fast.txt");
});

test("a stale search response is dropped", async () => {
  const first = deferred<{ files: string[]; truncated: boolean }>();
  const a = api({
    list: (_c, q) => (q === "a" ? first.promise : q === "ab" ? Promise.resolve({ files: ["ab.ts"], truncated: false }) : Promise.resolve({ files: ["x"], truncated: false })),
  });
  await mount(a);
  await tick();
  await type("a");
  await tick(200);
  await type("ab");
  await tick(200);
  await act(async () => first.resolve({ files: ["old.ts"], truncated: false }));
  await tick();
  expect(rowsText()).toEqual(["ab.ts"]);
});

test("a cwd change resets the panel; a response after unmount is ignored", async () => {
  const late = deferred<{ files: string[]; truncated: boolean }>();
  const a = api({ list: (cwd) => (cwd === "/late" ? late.promise : Promise.resolve({ files: [`${cwd.slice(1)}.ts`], truncated: false })) });
  await mount(a, { cwd: "/one" });
  await tick();
  expect(rowsText()).toEqual(["one.ts"]);
  await click(row("one.ts"));
  await mount(a, { cwd: "/two" });
  await tick();
  expect(rowsText()).toEqual(["two.ts"]);
  expect(host.querySelector(".files-viewer")).toBeNull();
  await mount(a, { cwd: "/late" });
  await act(() => root.render(null));
  await act(async () => late.resolve({ files: ["z.ts"], truncated: false }));
  await tick();
  expect(host.textContent).toBe("");
});

const tabTitles = () => Array.from(host.querySelectorAll(".panel-tabs [role=tab]")).map((t) => t.textContent!.trim());
const activeTab = () => host.querySelector(".panel-tabs [role=tab][aria-selected=true]")!.textContent!.trim();
const tab = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".panel-tabs [role=tab]")).find((t) => t.textContent!.trim() === name)!;

test("the tree is the first tab; each opened file gets its own tab and the tree gives way to it", async () => {
  await mount(api({ list: async () => ({ files: ["a.txt", "src/b.ts"], truncated: false }) }));
  await tick();
  expect(tabTitles()).toEqual(["Files"]);
  expect(host.querySelector<HTMLElement>(".files-tree")!.hidden).toBe(false);
  await click(row("a.txt"));
  await click(row("src"));
  await click(row("b.ts"));
  await tick();
  expect(tabTitles()).toEqual(["Files", "a.txt", "b.ts"]);
  expect(activeTab()).toBe("b.ts");
  expect(host.querySelector<HTMLElement>(".files-tree")!.hidden).toBe(true);
  expect(host.querySelector(".files-viewer-path")!.textContent).toBe("src/b.ts");
  // Switching tabs shows the other file without opening a second tab for it.
  await click(tab("a.txt"));
  expect(host.querySelector(".files-viewer-path")!.textContent).toBe("a.txt");
  await click(tab("Files"));
  expect(host.querySelector(".files-viewer")).toBeNull();
  expect(host.querySelector<HTMLElement>(".files-tree")!.hidden).toBe(false);
  // The tree kept its open folder, and opening a file again reuses its tab.
  await click(row("b.ts"));
  await tick();
  expect(tabTitles()).toEqual(["Files", "a.txt", "b.ts"]);
});

test("closing a file tab shows its neighbour, and the tree once no file is left", async () => {
  await mount(api({ list: async () => ({ files: ["a.txt", "b.txt"], truncated: false }) }));
  await tick();
  await click(row("a.txt"));
  await click(row("b.txt"));
  await tick();
  await click(host.querySelector('[aria-label="Close b.txt"]')!);
  expect(tabTitles()).toEqual(["Files", "a.txt"]);
  expect(activeTab()).toBe("a.txt");
  await click(host.querySelector('[aria-label="Close a.txt"]')!);
  expect(tabTitles()).toEqual(["Files"]);
  expect(activeTab()).toBe("Files");
  expect(host.querySelector<HTMLElement>(".files-tree")!.hidden).toBe(false);
});

test("code is syntax-highlighted beside a line-number gutter; the body still holds exactly the file's text", async () => {
  const source = "const answer = 42;\nexport default answer;";
  await mount(api({ list: async () => ({ files: ["a.ts"], truncated: false }), read: async (_c, path) => ({ path, text: source, binary: false, size: source.length }) }));
  await tick();
  await click(row("a.ts"));
  await tick();
  const body = host.querySelector(".files-viewer-body")!;
  expect(body.textContent).toBe(source);
  expect(body.querySelector(".hljs-keyword")!.textContent).toBe("const");
  expect(host.querySelector(".files-code-gutter")!.textContent).toBe("1\n2");
});

test("a response for a closed tab does not reopen it", async () => {
  const slow = deferred<{ path: string; text: string; binary: boolean; size: number }>();
  await mount(api({ list: async () => ({ files: ["slow.txt"], truncated: false }), read: () => slow.promise }));
  await tick();
  await click(row("slow.txt"));
  await click(host.querySelector('[aria-label="Close slow.txt"]')!);
  await act(async () => slow.resolve({ path: "slow.txt", text: "late", binary: false, size: 4 }));
  await tick();
  expect(tabTitles()).toEqual(["Files"]);
  expect(host.querySelector(".files-viewer")).toBeNull();
});

test("a return, a completed project turn and Refresh update the open file and its expanded folder", async () => {
  let revision = 0;
  let reads = 0;
  const a = api({
    list: async () => ({ files: ["src/a.txt", `src/sibling-${revision}.txt`], truncated: false }),
    read: async (_cwd, path) => { reads++; return { path, text: `revision ${revision}`, binary: false, size: 10 }; },
  });
  await mount(a);
  await click(row("src"));
  await click(row("a.txt"));
  await mount(a, { visible: false });
  revision++;
  await act(async () => notifyWorktreeChanged("/p"));
  expect(reads).toBe(1);
  await mount(a);
  expect(host.querySelector(".files-viewer-body")?.textContent).toBe("revision 1");
  revision++;
  await act(async () => notifyWorktreeChanged("/p"));
  expect(host.querySelector(".files-viewer-body")?.textContent).toBe("revision 2");
  revision++;
  await click(host.querySelector('[aria-label="Refresh files"]')!);
  expect(host.querySelector(".files-viewer-body")?.textContent).toBe("revision 3");
  await click(tab("Files"));
  expect(rowsText()).toContain("sibling-3.txt");
  revision++;
  await click(tab("a.txt"));
  expect(host.querySelector(".files-viewer-body")?.textContent).toBe("revision 4");
});

test("a refreshed search drops old results, including replies arriving late", async () => {
  const delayed = deferred<{ files: string[]; truncated: boolean }>();
  let queries = 0;
  const a = api({ list: async (_cwd, q) => {
    if (!q) return { files: [], truncated: false };
    if (++queries === 1) return delayed.promise;
    return { files: ["new-match.txt"], truncated: false };
  } });
  await mount(a);
  await type("match");
  await tick(200);
  await click(host.querySelector('[aria-label="Refresh files"]')!);
  await tick(200);
  await act(async () => delayed.resolve({ files: ["old-match.txt"], truncated: false }));
  expect(rowsText()).toEqual(["new-match.txt"]);
  await type("match ");
  expect(rowsText()).toEqual(["new-match.txt"]);
});

test("a late read of a removed file cannot restore obsolete text after returning to the window", async () => {
  const stale = deferred<{ path: string; text: string; binary: boolean; size: number }>();
  let read = 0;
  const a = api({
    list: async () => ({ files: ["a.txt"], truncated: false }),
    read: async (_cwd, path) => {
      read++;
      if (read === 1) return { path, text: "first", binary: false, size: 5 };
      if (read === 2) return stale.promise;
      throw new Error("File no longer exists");
    },
  });
  await mount(a);
  await click(row("a.txt"));
  await act(async () => notifyWorktreeChanged("/another-project"));
  expect(read).toBe(1);
  await act(async () => notifyWorktreeChanged("/p"));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(host.querySelector(".files-viewer [role=alert]")?.textContent).toBe("File no longer exists");
  await act(async () => stale.resolve({ path: "a.txt", text: "obsolete", binary: false, size: 8 }));
  expect(host.querySelector(".files-viewer-body")).toBeNull();
});

test("a request with a line marks it in the gutter and scrolls to it once; a re-read keeps the reader's place", async () => {
  const text = Array.from({ length: 100 }, (_, i) => `l${i + 1}`).join("\n");
  const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
  Object.defineProperty(HTMLElement.prototype, "offsetTop", { configurable: true, get(this: HTMLElement) { return this.tagName === "MARK" ? Number(this.textContent) * 10 : 0; } });
  try {
    await mount(api({ read: async (_c, path) => ({ path, text, binary: false, size: 1 }) }));
    await act(async () => openFileInSidePanel("src/a.ts", 42));
    await tick();
    const scroller = () => host.querySelector<HTMLElement>(".files-code")!;
    const gutter = () => host.querySelector(".files-code-gutter")!;
    expect(gutter().querySelector("mark")?.textContent).toBe("42");
    expect(gutter().textContent).toBe(Array.from({ length: 100 }, (_, i) => i + 1).join("\n"));
    expect(scroller().scrollTop).toBe(420);

    scroller().scrollTop = 5;
    await act(async () => notifyWorktreeChanged("/p"));
    await tick();
    expect(scroller().scrollTop).toBe(5);

    await act(async () => openFileInSidePanel("src/a.ts", 42));
    await tick();
    expect(scroller().scrollTop).toBe(420);

    await act(async () => openFileInSidePanel("src/a.ts"));
    expect(gutter().querySelector("mark")).toBeNull();
  } finally {
    if (offsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", offsetTop);
    else Reflect.deleteProperty(HTMLElement.prototype, "offsetTop");
  }
});

test("a line past the shown part of a long file is named instead of marked", async () => {
  await mount(api({ read: async (_c, path) => ({ path, text: "x\n".repeat(3000), binary: false, size: 1 }) }));
  await act(async () => openFileInSidePanel("src/a.ts", 2500));
  await tick();
  expect(host.querySelector(".files-note")?.textContent).toBe("Showing first 2000 lines; line 2500 is not among them");
  expect(host.querySelector(".files-code-gutter mark")).toBeNull();
});
