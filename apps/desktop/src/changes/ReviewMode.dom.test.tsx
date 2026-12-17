import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { FileDiff, Settings } from "../platform/commands";
import type { LineComment } from "../session/lineComments";
import type { ReviewApi } from "./ReviewMode";
import { WORKTREE, type BaseRef, type CompareBases, type CompareChanges, type FetchPrHead } from "./types";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let ReviewMode: typeof import("./ReviewMode").ReviewMode;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ ReviewMode } = await import("./ReviewMode"));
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

const MERGE_BASE = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const HEAD_REV = "9f8e7d6c5b4a39281706f5e4d3c2b1a099887766";

const TWO_HUNKS = ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -20,2 +20,2 @@", " c", "-d", "+D"].join("\n");
const diffOf = (path: string): FileDiff => ({ path, status: "M", binary: false, tooLarge: false, text: TWO_HUNKS });

const READY_PR: CompareBases["pr"] = { available: true, number: 7, baseRef: "main", headRev: HEAD_REV, mergeBase: MERGE_BASE };
function bases(over: Partial<CompareBases> = {}): CompareBases {
  return {
    suggested: "local",
    local: { available: true, changed: 1 },
    branch: { available: true, upstream: "origin/main", ahead: 1, mergeBase: MERGE_BASE },
    pr: READY_PR,
    ...over,
  };
}

interface Fake {
  bases: CompareBases;
  baseReads: number;
  listBases: BaseRef[];
  fetches: number[];
  fetchResults: FetchPrHead[];
}
function fake(over: Partial<Fake> = {}): Fake {
  return { bases: bases(), baseReads: 0, listBases: [], fetches: [], fetchResults: [{ ok: true }], ...over };
}
const SETTINGS = { load: async () => ({ changesReview: { layout: "unified", wrap: false, blame: false } }) as unknown as Settings, save: async (next: unknown) => ({ changesReview: next }) as unknown as Settings };
const apiOf = (f: Fake): ReviewApi => ({
  bases: async () => (f.baseReads++, f.bases),
  changes: async (_cwd, base): Promise<CompareChanges> => {
    f.listBases.push(base);
    return { base, files: [{ path: "src/a.ts", status: "M", added: 2, removed: 2, binary: false }], truncated: false };
  },
  fileDiff: async (_cwd, _base, path) => diffOf(path),
  fetchPrHead: async (_cwd, n) => {
    f.fetches.push(n);
    return f.fetchResults.shift() ?? { ok: true };
  },
  blame: async (_cwd, rev) => ({ rev, lines: {}, timedOut: false }),
  settings: SETTINGS,
});

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
async function mount(f: Fake, extra: { onComment?: (c: LineComment) => boolean } = {}) {
  const added: LineComment[] = [];
  await act(async () => {
    root.render(React.createElement(ReviewMode, {
      cwd: "/p",
      onClose: () => {},
      api: apiOf(f),
      canComment: true,
      onComment: extra.onComment ?? ((c: LineComment) => (added.push(c), true)),
      diffWidth: 1200,
    }));
  });
  await flush();
  return added;
}
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const buttonText = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent!.includes(text))!;
const position = () => host.querySelector("[data-testid=hunk-position]")!.textContent;
const press = (init: KeyboardEventInit) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));

test("AC4: a missing PR head shows a warning and a fetch; a failed fetch stays inline and keeps the button", async () => {
  const f = fake({ bases: bases({ pr: { available: true, number: 7, baseRef: "main", headMissingLocally: true } }), fetchResults: [{ ok: false, message: "network down" }] });
  await mount(f);
  expect(host.querySelector("[data-testid=pr-head-missing]")!.textContent).toContain("#7");
  expect(buttonText("PR #7").disabled).toBeTrue();
  await click(buttonText("Fetch PR head"));
  await flush();
  expect(f.fetches).toEqual([7]);
  expect(host.querySelector("[data-testid=pr-head-missing] [role=alert]")!.textContent).toBe("network down");
  expect(buttonText("Fetch PR head").disabled).toBeFalse();
  expect(f.baseReads).toBe(1);
});

test("AC4: a successful fetch re-reads the bases and moves to the PR base from the merge-base to the head", async () => {
  const f = fake({ bases: bases({ pr: { available: true, number: 7, baseRef: "main", headMissingLocally: true } }) });
  await mount(f);
  f.bases = bases();
  await click(buttonText("Fetch PR head"));
  await flush();
  expect(f.baseReads).toBe(2);
  expect(host.querySelector("[data-testid=pr-head-missing]")).toBeNull();
  const last = f.listBases[f.listBases.length - 1];
  expect(last).toEqual({ kind: "pr", fromRev: MERGE_BASE, toRev: HEAD_REV });
});

test("AC3: a PR whose head differs from the local HEAD shows the divergence mark with its diff", async () => {
  const f = fake({ bases: bases({ suggested: "pr", pr: { ...READY_PR, differsFromLocalHead: true } }) });
  await mount(f);
  expect(host.querySelector("[data-testid=pr-diverges]") !== null).toBeTrue();
  expect(host.querySelector("[aria-label=\"Diff of src/a.ts\"]") !== null).toBeTrue();
  await click(buttonText("Local"));
  await flush();
  expect(host.querySelector("[data-testid=pr-diverges]")).toBeNull();
});

test("a PR whose base tip is not local shows the stale-base mark, only on the PR base", async () => {
  const f = fake({ bases: bases({ suggested: "pr", pr: { ...READY_PR, baseStale: true } }) });
  await mount(f);
  expect(host.querySelector("[data-testid=pr-base-stale]") !== null).toBeTrue();
  await click(buttonText("Local"));
  await flush();
  expect(host.querySelector("[data-testid=pr-base-stale]")).toBeNull();
});

async function commentOnOldLine(added: LineComment[]) {
  await click(host.querySelector<HTMLButtonElement>("[aria-label=\"Comment on old line 2\"]")!);
  const form = host.querySelector<HTMLFormElement>(".changes-comment")!;
  const area = form.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "why was b removed");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  return added;
}

test("AC8: an old-side comment on a branch base carries the merge-base's short id", async () => {
  const f = fake({ bases: bases({ suggested: "branch" }) });
  const added = await mount(f);
  expect(await commentOnOldLine(added)).toEqual([{ path: "src/a.ts", startLine: 2, endLine: 2, side: "old", text: "why was b removed", rev: MERGE_BASE.slice(0, 7) }]);
});

test("AC8: an old-side comment on the local base has no revision", async () => {
  const added = await mount(fake());
  expect(await commentOnOldLine(added)).toEqual([{ path: "src/a.ts", startLine: 2, endLine: 2, side: "old", text: "why was b removed" }]);
});

test("AC7: F7 steps through the hunks and a base switch returns to change 1", async () => {
  await mount(fake());
  expect(position()).toBe("1 of 2");
  await press({ key: "F7", code: "F7" });
  expect(position()).toBe("2 of 2");
  await press({ key: "F7", code: "F7", shiftKey: true });
  expect(position()).toBe("1 of 2");
  await press({ key: "F7", code: "F7" });
  expect(position()).toBe("2 of 2");
  await click(buttonText("Branch"));
  await flush();
  expect(position()).toBe("1 of 2");
});

test("AC8: split is drawn at 960 px and wider, and shows as unified, with a note, when narrower", async () => {
  const f = fake();
  const split = { load: async () => ({ changesReview: { layout: "split", wrap: false, blame: false } }) as unknown as Settings, save: SETTINGS.save };
  const render = async (width: number) => {
    await act(async () => {
      root.render(React.createElement(ReviewMode, { cwd: "/p", onClose: () => {}, api: { ...apiOf(f), settings: split }, diffWidth: width }));
    });
    await flush();
  };
  await render(1200);
  expect(host.querySelector(".changes-split") !== null).toBeTrue();
  expect(host.querySelector("[data-testid=temporarily-unified]")).toBeNull();
  await render(800);
  expect(host.querySelector(".changes-split")).toBeNull();
  expect(host.querySelector("[data-testid=temporarily-unified]") !== null).toBeTrue();
});

test("the WORKTREE name is the new side of a local base", async () => {
  const f = fake();
  await mount(f);
  expect(f.listBases[0]).toEqual({ kind: "local", fromRev: "HEAD", toRev: WORKTREE });
});
