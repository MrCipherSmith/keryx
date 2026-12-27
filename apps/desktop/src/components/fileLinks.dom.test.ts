import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let act: (fn: () => void | Promise<void>) => Promise<void>;
let md: typeof import("./Markdown");
let bus: typeof import("../panels/openFileBus");
let opened: Array<[string, number | undefined]> = [];
let off = () => {};

beforeAll(async () => {
  registerDom();
  React = await import("react");
  act = React.act as unknown as typeof act;
  md = await import("./Markdown");
  bus = await import("../panels/openFileBus");
  off = bus.onOpenFileRequest((path, line) => { opened.push([path, line]); });
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => {
  off();
  await act(() => root.unmount());
  await unregisterDom();
});
beforeEach(async () => {
  opened = [];
  await act(() => root.render(null));
});

const render = (text: string, files: string | null) =>
  act(() => root.render(React.createElement(md.ProjectFilesContext.Provider, { value: files }, React.createElement(md.Markdown, { text }))));
const links = () => Array.from(host.querySelectorAll<HTMLAnchorElement>(".md a"));
async function press(el: Element, type = "click"): Promise<boolean> {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  await act(() => { el.dispatchEvent(e); });
  return e.defaultPrevented;
}

const TEXT = "See [app](src/app.ts), [line](app.ts:42), [abs](/p/docs/a%20b.md#L7) and [url](file:///p/x.rs).";

test("a session's links to project files open in the Files tab at their line and never navigate", async () => {
  await render(TEXT, "/p");
  expect(links().map((a) => a.getAttribute("href"))).toEqual(["./src/app.ts", "./app.ts#L42", "./docs/a%20b.md#L7", "./x.rs"]);
  expect(links().map((a) => a.title)).toEqual([
    "Open src/app.ts in Files", "Open app.ts, line 42 in Files", "Open docs/a b.md, line 7 in Files", "Open x.rs in Files",
  ]);
  for (const a of links()) {
    expect(await press(a)).toBe(true);
    expect(await press(a, "auxclick")).toBe(true);
    expect(await press(a, "contextmenu")).toBe(true);
  }
  expect(opened).toEqual([["src/app.ts", undefined], ["app.ts", 42], ["docs/a b.md", 7], ["x.rs", undefined]]);
});

test("links that leave the project or use another scheme keep no href and open nothing", async () => {
  await render('Not [up](../x.ts), [abs](/etc/passwd), [js](javascript:42), [enc](%2e%2e/x.ts), <a class="file-link" href="../../etc/hosts">raw</a>.', "/p");
  expect(links().length).toBe(5);
  for (const a of links()) {
    expect(a.getAttribute("href")).toBeNull();
    expect(a.classList.contains("file-link")).toBe(false);
    expect(await press(a)).toBe(true);
  }
  expect(opened).toEqual([]);
});

// DOMPurify does not strip URIs under happy-dom (see imagePreview.dom.test.ts), so the missing href is not checked here.
test("outside a session no link is a file link and nothing opens", async () => {
  await render(TEXT, null);
  expect(host.querySelector(".file-link")).toBeNull();
  for (const a of links()) expect(await press(a)).toBe(true);
  expect(opened).toEqual([]);
});

test("repository Markdown (PRs, issues) never marks a file link", () => {
  const html = md.renderRepositoryMarkdown("lead\n\n[a](src/app.ts)");
  expect(html).toContain('href="src/app.ts"');
  expect(html).not.toContain("file-link");
});

test("web, image and fragment links in a session keep their own hrefs", async () => {
  await render("[w](https://example.test/a.ts) [i](pictures/file-link.png) [f](#usage)", "/p");
  expect(links().map((a) => [a.getAttribute("href"), a.classList.contains("file-link")])).toEqual([
    ["https://example.test/a.ts", false], ["pictures/file-link.png", false], ["#usage", false],
  ]);
});

test("a link works while its message streams in", async () => {
  await render("Start", "/p");
  await render("Start [app](src/app.ts:3) and", "/p");
  await act(() => new Promise((r) => requestAnimationFrame(() => r())));
  expect(links().length).toBe(1);
  await press(links()[0]!);
  expect(opened).toEqual([["src/app.ts", 3]]);
});

test("a request made before the Files tab mounts is delivered with its line", () => {
  off();
  bus.openFileInSidePanel("late.ts", 5);
  off = bus.onOpenFileRequest((path, line) => { opened.push([path, line]); });
  expect(opened).toEqual([["late.ts", 5]]);
});

test("only links that open get the pointer", async () => {
  const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  expect(css).toContain(".md a.file-link { cursor: pointer; }");
});
