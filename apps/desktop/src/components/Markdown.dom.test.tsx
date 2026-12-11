import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let Markdown: typeof import("./Markdown").Markdown;
let createElement: typeof import("react").createElement;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  Markdown = (await import("./Markdown")).Markdown;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

test("PR references open externally on click and offer the internal browser on right-click", async () => {
  const opened: string[][] = [];
  await act(() => root.render(createElement(Markdown, {
    text: "Published in PR #9130. `PR #12` is code. [other PR](https://github.com/other/repo/pull/8).",
    prLinks: {
      repository: "example/project",
      openExternal: (url: string) => { opened.push(["external", url]); },
      openInternal: (url: string) => { opened.push(["internal", url]); },
    },
  })));
  const links = Array.from(host.querySelectorAll<HTMLAnchorElement>(".md a"));
  expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["PR #9130", "https://github.com/example/project/pull/9130"],
    ["other PR", "https://github.com/other/repo/pull/8"],
  ]);
  const link = links[0];
  await act(() => link?.click());
  expect(opened).toEqual([["external", "https://github.com/example/project/pull/9130"]]);
  const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(() => { link?.dispatchEvent(menu); });
  expect(menu.defaultPrevented).toBe(true);
  const internal = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((b) => b.textContent?.includes("Open in Keryx Browser"));
  await act(() => internal?.click());
  expect(opened.at(-1)).toEqual(["internal", "https://github.com/example/project/pull/9130"]);
});

test("repository changes preserve unchanged links and close menus anchored on replaced links", async () => {
  const props = (repository: string) => ({ repository, openExternal: () => {} });
  const text = "[Explicit](https://github.com/example/proj/pull/1).";
  await act(() => root.render(createElement(Markdown, { text, prLinks: props("example/old") })));
  const explicit = host.querySelector(".md a");
  await act(() => root.render(createElement(Markdown, { text, prLinks: props("example/new") })));
  expect(host.querySelector(".md a")).toBe(explicit);
  const bare = "Published in PR #9130.";
  await act(() => root.render(createElement(Markdown, { key: "bare", text: bare, prLinks: props("example/old") })));
  const anchor = host.querySelector(".md a");
  await act(() => { anchor?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  await act(() => root.render(createElement(Markdown, { key: "bare", text: bare, prLinks: props("example/new") })));
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(host.querySelector(".md a")?.getAttribute("href")).toBe("https://github.com/example/new/pull/9130");
});

test("soft-wrapped and inline-formatted PR references become links", async () => {
  const text = "See PR\n#1254 and **PR** #77, but `PR #5` stays code.";
  await act(() => root.render(createElement(Markdown, { text, prLinks: { repository: "example/project", openExternal: () => {} } })));
  const hrefs = Array.from(host.querySelectorAll<HTMLAnchorElement>(".md a")).map((a) => a.getAttribute("href"));
  expect(hrefs).toEqual([
    "https://github.com/example/project/pull/1254",
    "https://github.com/example/project/pull/77",
    "https://github.com/example/project/pull/77",
  ]);
  const anchors = Array.from(host.querySelectorAll<HTMLAnchorElement>(".md a"));
  expect(anchors.length).toBe(3);
  expect(anchors[1]?.getAttribute("aria-hidden")).toBeNull();
  expect(anchors[1]?.getAttribute("aria-label")).toBe("PR #77");
  expect(anchors[1]?.getAttribute("tabindex")).not.toBe("-1");
  expect(anchors[2]?.getAttribute("tabindex")).toBe("-1");
  expect(anchors[2]?.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelector(".md code")?.querySelector("a")).toBeNull();
});

test("the PR link menu opens above a link at the bottom edge and stays on screen", async () => {
  const original = Element.prototype.getBoundingClientRect;
  const offsetDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return this.classList.contains("menu") ? 70 : 0; } });
  const viewport = window.innerHeight;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 10, right: 110, width: 100, height, x: 10, y: top, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return this.classList.contains("menu") ? rect(0, 70) : this.tagName === "A" ? rect(viewport - 5, 14) : original.call(this);
  };
  try {
    await act(() => root.render(createElement(Markdown, { text: "See PR #1254", prLinks: { repository: "example/project", openExternal: () => {}, openInternal: () => {} } })));
    await act(() => { host.querySelector(".md a")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    const menu = host.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    const top = parseFloat(menu?.style.top ?? "NaN");
    expect(top >= 8).toBe(true);
    expect(top + 70 <= viewport - 8).toBe(true);
    expect(top + 70 <= viewport - 5 - 4).toBe(true);
  } finally {
    Element.prototype.getBoundingClientRect = original;
    if (offsetDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
  }
});

test("the PR link menu opens below a link at the top edge", async () => {
  await act(() => root.render(null));
  const original = Element.prototype.getBoundingClientRect;
  const offsetDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return this.classList.contains("menu") ? 70 : 0; } });
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 10, right: 110, width: 100, height, x: 10, y: top, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return this.classList.contains("menu") ? rect(0, 70) : this.tagName === "A" ? rect(5, 14) : original.call(this);
  };
  try {
    await act(() => root.render(createElement(Markdown, { text: "See PR #1254", prLinks: { repository: "example/project", openExternal: () => {}, openInternal: () => {} } })));
    await act(() => { host.querySelector(".md a")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    const menu = host.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    const top = parseFloat(menu?.style.top ?? "NaN");
    expect(top >= 5 + 14 + 4).toBe(true);
  } finally {
    Element.prototype.getBoundingClientRect = original;
    if (offsetDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
  }
});

test("the PR link menu closes on scroll only once its link has moved", async () => {
  await act(() => root.render(null));
  const original = Element.prototype.getBoundingClientRect;
  let linkTop = 100;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 10, right: 110, width: 100, height, x: 10, y: top, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return this.tagName === "A" ? rect(linkTop, 14) : original.call(this);
  };
  try {
    await act(() => root.render(createElement(Markdown, { text: "See PR #1254", prLinks: { repository: "example/project", openExternal: () => {}, openInternal: () => {} } })));
    await act(() => { host.querySelector(".md a")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    await act(() => { window.dispatchEvent(new Event("scroll")); });
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    linkTop = 120;
    await act(() => { window.dispatchEvent(new Event("scroll")); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  } finally {
    Element.prototype.getBoundingClientRect = original;
  }
});

test("an explicit PR link of another repository opens like any other, whatever the project's remote is", async () => {
  const opened: string[] = [];
  await act(() => root.render(createElement(Markdown, {
    text: "[other PR](https://github.com/other/repo/pull/8)",
    prLinks: { repository: "example/project", openExternal: (url: string) => { opened.push(url); }, openInternal: (url: string) => { opened.push(url); } },
  })));
  const link = host.querySelector<HTMLAnchorElement>(".md a");
  expect(link?.getAttribute("href")).toBe("https://github.com/other/repo/pull/8");
  await act(() => { link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  expect(opened).toEqual(["https://github.com/other/repo/pull/8"]);
});

test("hostile markup beside a PR reference never keeps an event-handler attribute", async () => {
  await act(() => root.render(createElement(Markdown, {
    text: "<svg><style><img src=x onerror=alert(1)> PR #1",
    prLinks: { repository: "example/project", openExternal: () => {} },
  })));
  expect(host.querySelector("[onerror]")).toBeNull();
  const attrs = Array.from(host.querySelectorAll("*")).flatMap((el) => el.getAttributeNames());
  expect(attrs.some((name) => name.toLowerCase().startsWith("on"))).toBe(false);
});

test("without a repository only explicit GitHub PR links open as pull requests; a lookalike is an ordinary web link", async () => {
  const opened: string[] = [];
  const web: string[] = [];
  await act(() => root.render(createElement(Markdown, {
    text: "Bare PR #5. [real PR](https://github.com/owner/repo/pull/6) and [other](https://github.com.example/owner/repo/pull/7).",
    prLinks: { openExternal: (url: string) => { opened.push(url); } },
    onOpenLink: (url: string) => { web.push(url); },
  })));
  const md = host.querySelector(".md");
  expect(md?.textContent).toContain("Bare PR #5.");
  const links = Array.from(md?.querySelectorAll<HTMLAnchorElement>("a") ?? []);
  expect(links.map((a) => a.textContent)).toEqual(["real PR", "other"]);
  for (const link of links) {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(() => { link.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
  }
  expect(opened).toEqual(["https://github.com/owner/repo/pull/6"]);
  expect(web).toEqual(["https://github.com.example/owner/repo/pull/7"]);
});

test("a web link in a message opens in the browser, shows where it goes, and never navigates the web view", async () => {
  const web: string[] = [];
  const pulls: string[] = [];
  await act(() => root.render(createElement(Markdown, {
    text: "Closed [#6382](https://github.com/owner/repo/issues/6382). See [the docs](https://example.test/guide?a=1#top), [a file](src/app.ts), [a section](#usage) and [mail](mailto:someone@example.test).",
    prLinks: { repository: "owner/repo", openExternal: (url: string) => { pulls.push(url); } },
    onOpenLink: (url: string) => { web.push(url); },
  })));
  const links = Array.from(host.querySelectorAll<HTMLAnchorElement>(".md a"));
  expect(links.map((a) => a.textContent)).toEqual(["#6382", "the docs", "a file", "a section", "mail"]);
  for (const link of links) {
    await act(() => { link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(() => { link.dispatchEvent(click); });
    // Whatever the link is, the web view stays where it is.
    expect(click.defaultPrevented).toBe(true);
  }
  // An issue is not a pull request: it opens as a web link, with the address as written.
  expect(web).toEqual(["https://github.com/owner/repo/issues/6382", "https://example.test/guide?a=1#top"]);
  expect(pulls).toEqual([]);
  // Hovering names the destination of a web link; a path or a fragment gets no promise of opening.
  expect(links.map((a) => a.title)).toEqual(["https://github.com/owner/repo/issues/6382", "https://example.test/guide?a=1#top", "", "", ""]);
});

test("the pointer cursor is promised only to links that open", async () => {
  const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  expect(css).toContain('.md a[href^="http"], .md-inline a[href^="http"] { cursor: pointer; }');
});

test("a rendered code block shows the escape marker and Copy writes the raw text", async () => {
  const raw = "let a = 1;‮ // evil";
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: (t: string) => (written.push(t), Promise.resolve()) },
  });

  // happy-dom quirk: DOMPurify drops the first top-level element it parses, so the block follows a lead-in paragraph.
  await act(() => root.render(createElement(Markdown, { text: "lead-in\n\n```js\n" + raw + "\n```" })));

  const code = host.querySelector(".code-block pre code");
  expect(code).not.toBeNull();
  expect(code!.textContent).toContain("⟨U+202E⟩");
  expect(code!.textContent).not.toContain("‮");

  const btn = host.querySelector<HTMLButtonElement>("button.code-copy");
  expect(btn).not.toBeNull();
  await act(async () => {
    btn!.click();
  });
  expect(written).toEqual([`${raw}\n`]);
});

test("a fenced block in a known language is highlighted; its text and Copy stay the source", async () => {
  await act(() => root.render(createElement(Markdown, { text: "lead-in\n\n```ts\nconst a: number = 1; // one\n```" })));
  const code = host.querySelector(".code-block pre code");
  expect(code?.classList.contains("hljs")).toBe(true);
  expect(code?.querySelector(".hljs-keyword")?.textContent).toBe("const");
  expect(code?.querySelector(".hljs-comment")?.textContent).toBe("// one");
  expect(code?.textContent).toBe("const a: number = 1; // one\n");
});

test("source that looks like markup is escaped by the highlighter, never parsed", async () => {
  await act(() => root.render(createElement(Markdown, { text: "lead-in\n\n```html\n<img src=x onerror=alert(1)>\n```" })));
  expect(host.querySelector(".code-block img")).toBeNull();
  expect(host.querySelector(".code-block code")?.textContent).toContain("<img src=x onerror=alert(1)>");
});

test("a diff fence shows coloured lines with counts, and Copy writes the patch as it was", async () => {
  const patch = "--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n";
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: (t: string) => (written.push(t), Promise.resolve()) },
  });
  await act(() => root.render(createElement(Markdown, { text: "lead-in\n\n```diff\n" + patch + "```" })));
  const block = host.querySelector(".code-block.is-diff");
  expect(block).not.toBeNull();
  const kinds = Array.from(block!.querySelectorAll(".diff-line")).map((l) => l.className.replace("diff-line diff-", ""));
  expect(kinds).toEqual(["meta", "meta", "hunk", "ctx", "del", "add"]);
  expect(block!.querySelector(".diff-stat.add")?.textContent).toBe("+1");
  expect(block!.querySelector(".diff-stat.del")?.textContent).toBe("\u22121");
  await act(async () => {
    block!.querySelector<HTMLButtonElement>("button.code-copy")!.click();
  });
  expect(written).toEqual([patch]);
});

test("an unlabelled fence holding a unified diff is shown as one", async () => {
  await act(() => root.render(createElement(Markdown, { text: "lead-in\n\n```\n@@ -1 +1 @@\n-a\n+b\n```" })));
  expect(host.querySelector(".code-block.is-diff .code-lang")?.textContent).toBe("diff");
});
