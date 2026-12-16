import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { FileDiff, Settings } from "../platform/commands";
import type { ReviewPlace } from "./reviewDetach";
import type { ReviewApi } from "./ReviewMode";
import type { BaseRef, CompareBases, CompareChanges } from "./types";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let DetachedReview: typeof import("./DetachedReview").DetachedReview;
let ReviewMode: typeof import("./ReviewMode").ReviewMode;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ DetachedReview } = await import("./DetachedReview"));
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
const TWO_HUNKS = ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -20,2 +20,2 @@", " c", "-d", "+D"].join("\n");
const BASES: CompareBases = {
  suggested: "local",
  local: { available: true, changed: 2 },
  branch: { available: true, upstream: "origin/main", ahead: 1, mergeBase: MERGE_BASE },
  pr: { available: false, reason: "No pull request linked to this branch" },
};
const SETTINGS = {
  load: async () => ({ changesReview: { layout: "unified", wrap: false, blame: false } }) as unknown as Settings,
  save: async (next: unknown) => ({ changesReview: next }) as unknown as Settings,
};

function api(listed: BaseRef[]): ReviewApi {
  return {
    bases: async () => BASES,
    changes: async (_cwd, base): Promise<CompareChanges> => {
      listed.push(base);
      return {
        base,
        files: ["src/a.ts", "src/b.ts"].map((path) => ({ path, status: "M" as const, added: 2, removed: 2, binary: false })),
        truncated: false,
      };
    },
    fileDiff: async (_cwd, _base, path): Promise<FileDiff> => ({ path, status: "M", binary: false, tooLarge: false, text: TWO_HUNKS }),
    blame: async (_cwd, rev) => ({ rev, lines: {}, timedOut: false }),
    settings: SETTINGS,
  };
}

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);
const labelled = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);
const noTheme = () => () => {};

test("review_detach AC17: the detached window opens at the base, file and change it was handed, and Reattach sends them back", async () => {
  const listed: BaseRef[] = [];
  const sent: ReviewPlace[] = [];
  const place: ReviewPlace = { cwd: "/p", baseKind: "branch", path: "src/b.ts", hunkPosition: 2 };
  await act(async () => {
    root.render(React.createElement(DetachedReview, {
      place,
      api: api(listed),
      watchTheme: noTheme,
      reattach: async (p: ReviewPlace) => { sent.push(p); },
      close: async () => {},
    }));
  });
  await flush();
  expect(listed[0]?.kind).toBe("branch");
  expect(host.querySelector(".changes-diff-head")?.textContent).toBe("src/b.ts");
  expect(button("Detach")).toBeUndefined();
  const reattach = button("Reattach");
  expect(reattach).not.toBeUndefined();
  // The change position goes back as it was handed over only if the view really landed on it.
  await act(async () => reattach?.click());
  await flush();
  expect(sent).toEqual([place]);
});

test("review_detach: a window without a place says so instead of showing an empty review", async () => {
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: null, watchTheme: noTheme }));
  });
  expect(host.querySelector("[role='alert']")?.textContent).toContain("no review to show");
});

test("review_detach: Detach in the project window hands over the current base, file and change", async () => {
  const listed: BaseRef[] = [];
  const detached: ReviewPlace[] = [];
  await act(async () => {
    root.render(React.createElement(ReviewMode, {
      cwd: "/p",
      initialPath: "src/a.ts",
      onClose: () => {},
      api: api(listed),
      diffWidth: 1200,
      onDetach: (p: ReviewPlace) => { detached.push(p); },
    }));
  });
  await flush();
  await act(async () => labelled("Next change")?.click());
  await flush();
  const detach = button("Detach");
  expect(detach).not.toBeUndefined();
  await act(async () => detach?.click());
  expect(detached).toEqual([{ cwd: "/p", baseKind: "local", path: "src/a.ts", hunkPosition: 2 }]);
});
