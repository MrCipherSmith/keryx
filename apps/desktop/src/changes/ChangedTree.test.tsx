import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { CompareFile } from "./types";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let ChangedTree: typeof import("./ChangedTree").ChangedTree;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ ChangedTree } = await import("./ChangedTree"));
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

const file = (path: string, over: Partial<CompareFile> = {}): CompareFile => ({ path, status: "M", added: 3, removed: 1, binary: false, ...over });
const FILES: CompareFile[] = [
  file("README.md", { status: "A", added: 12, removed: 0 }),
  file("src/app.ts"),
  file("src/components/Button.tsx", { status: "D", added: 0, removed: 20 }),
  file("src/components/new.ts", { status: "?", added: 5, removed: 0 }),
];

async function mount(opts: { selectedPath?: string | null; onSelect?: (path: string) => void; files?: CompareFile[] } = {}) {
  await act(async () => {
    root.render(React.createElement(ChangedTree, {
      files: opts.files ?? FILES,
      selectedPath: opts.selectedPath ?? null,
      onSelect: opts.onSelect ?? (() => {}),
    }));
  });
}
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const button = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === text);
const fileRow = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button.changes-file:not(.changes-folder)")).find((b) => b.textContent!.includes(name));
const folder = (path: string) => host.querySelector<HTMLButtonElement>(`[aria-label="Folder ${path}"]`);

test("nested paths render as folders, with the files inside them indented one level deeper", async () => {
  await mount();
  expect(folder("src")?.getAttribute("aria-expanded")).toBe("true");
  expect(folder("src/components")?.getAttribute("aria-expanded")).toBe("true");
  expect(folder("src/components")?.style.paddingLeft).toBe("22px");
  expect(fileRow("Button.tsx")?.style.paddingLeft).toBe("36px");
  expect(fileRow("README.md")?.style.paddingLeft).toBe("8px");
});

test("Collapse all hides every file under a folder, Expand all shows them again, and a folder button toggles one folder", async () => {
  await mount();
  await click(button("Collapse all")!);
  expect(fileRow("README.md")).not.toBeUndefined();
  expect(fileRow("app.ts")).toBeUndefined();
  expect(fileRow("Button.tsx")).toBeUndefined();
  expect(folder("src")?.getAttribute("aria-expanded")).toBe("false");

  await click(button("Expand all")!);
  expect(fileRow("app.ts")).not.toBeUndefined();
  expect(fileRow("Button.tsx")).not.toBeUndefined();

  await click(folder("src/components")!);
  expect(folder("src/components")?.getAttribute("aria-expanded")).toBe("false");
  expect(fileRow("Button.tsx")).toBeUndefined();
  expect(fileRow("app.ts")).not.toBeUndefined();
  await click(folder("src/components")!);
  expect(fileRow("Button.tsx")).not.toBeUndefined();
});

test("each file shows its status letter, with untracked as U, and its added and removed counts", async () => {
  await mount();
  const readme = fileRow("README.md")!;
  expect(readme.querySelector(".changes-status")!.textContent).toBe("A");
  expect(readme.textContent).toContain("+12");
  expect(readme.textContent).toContain("−0");

  const deleted = fileRow("Button.tsx")!;
  expect(deleted.querySelector(".changes-status")!.textContent).toBe("D");
  expect(deleted.textContent).toContain("+0");
  expect(deleted.textContent).toContain("−20");

  const untracked = fileRow("new.ts")!;
  expect(untracked.querySelector(".changes-status")!.textContent).toBe("U");
  expect(untracked.querySelector(".changes-status-U")).not.toBeNull();
  expect(untracked.textContent).toContain("+5");
});

test("an untracked file whose lines were not counted shows +? and says so, while an empty counted one shows +0", async () => {
  await mount({
    files: [
      file("big.log", { status: "?", added: 0, removed: 0, uncounted: true }),
      file("empty.txt", { status: "?", added: 0, removed: 0 }),
    ],
  });
  const skipped = fileRow("big.log")!;
  expect(skipped.textContent).toContain("+?");
  expect(skipped.textContent).not.toContain("+0");
  expect(skipped.getAttribute("aria-label")).toContain("line count skipped");
  expect(skipped.getAttribute("aria-label")).not.toContain("0 added");
  const empty = fileRow("empty.txt")!;
  expect(empty.textContent).toContain("+0");
  expect(empty.getAttribute("aria-label")).toContain("0 added");
});

test("selecting a file calls onSelect with its full path and marks the selected row", async () => {
  const picked: string[] = [];
  await mount({ selectedPath: "src/app.ts", onSelect: (p) => picked.push(p) });
  expect(fileRow("app.ts")!.getAttribute("aria-current")).toBe("true");
  expect(fileRow("README.md")!.getAttribute("aria-current")).toBeNull();

  await click(fileRow("Button.tsx")!);
  expect(picked).toEqual(["src/components/Button.tsx"]);
});
