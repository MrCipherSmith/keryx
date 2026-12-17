// Review fix round (flow 543): Esc from the composer, a comment form that survives a re-read, the Changes button
// while the view is open, Ask while a turn runs without side questions, and the revision a comment carries.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { FileDiff, Settings } from "../platform/commands";
import type { ReviewAsk } from "./ReviewDiff";
import type { ReviewApi } from "./ReviewMode";
import { WORKTREE, type BaseRef, type CompareBases, type CompareChanges } from "./types";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let ReviewMode: typeof import("./ReviewMode").ReviewMode;
let store: typeof import("./reviewOpen");
let comments: typeof import("./reviewComments");

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ ReviewMode } = await import("./ReviewMode"));
  store = await import("./reviewOpen");
  comments = await import("./reviewComments");
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});
beforeEach(async () => {
  // The test-type shim has no afterEach: reset the review store before each test instead.
  await act(async () => store.closeReview());
  await act(() => root.render(null));
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const MERGE_BASE = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const HEAD_REV = "9f8e7d6c5b4a39281706f5e4d3c2b1a099887766";
const TWO_HUNKS = ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -20,2 +20,2 @@", " c", "-d", "+D"].join("\n");
const SETTINGS = { load: async () => ({ changesReview: { layout: "unified", wrap: false, blame: false } }) as unknown as Settings, save: async (next: unknown) => ({ changesReview: next }) as unknown as Settings };
const BASES: CompareBases = {
  suggested: "local",
  local: { available: true, changed: 2 },
  branch: { available: true, upstream: "origin/main", ahead: 1, mergeBase: MERGE_BASE },
  pr: { available: false } as unknown as CompareBases["pr"],
};
const file = (path: string) => ({ path, status: "M" as const, added: 2, removed: 2, binary: false });

function apiOf(counts: { diffs: number } = { diffs: 0 }): ReviewApi {
  return {
    bases: async () => BASES,
    changes: async (_cwd, base: BaseRef): Promise<CompareChanges> => ({ base, files: [file("src/a.ts"), file("src/b.ts")], truncated: false }),
    fileDiff: async (_cwd, _base, path): Promise<FileDiff> => (counts.diffs++, { path, status: "M", binary: false, tooLarge: false, text: TWO_HUNKS }),
    blame: async (_cwd, rev) => ({ rev, lines: {}, timedOut: false }),
    settings: SETTINGS,
  };
}

const flush = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const buttonText = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent!.trim() === text);
const escapeOn = (el: Element) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })));
const typeInto = (area: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
  area.dispatchEvent(new Event("input", { bubbles: true }));
});
const commentOnOldLine2 = () => click(host.querySelector<HTMLButtonElement>("[aria-label=\"Comment on old line 2\"]")!);

let composerEscapes = 0;
let menuOpen = false;
function Harness({ api }: { api: ReviewApi }) {
  store.useReviewShortcuts("/p", true);
  const r = store.useReviewOpen("/p");
  return React.createElement(
    React.Fragment,
    null,
    r.open
      ? React.createElement(ReviewMode, { cwd: "/p", initialPath: r.path, openKey: r.req, onClose: store.closeReview, api, canComment: true, onComment: () => true, diffWidth: 1200 })
      : null,
    React.createElement(
      "div",
      { className: "composer" },
      React.createElement("textarea", { className: "composer-input", "aria-expanded": menuOpen ? "true" : undefined, onKeyDown: (e: { key: string }) => { if (e.key === "Escape") composerEscapes++; } }),
    ),
    React.createElement("input", { className: "side-search" }),
  );
}

async function mountHarness(api: ReviewApi) {
  composerEscapes = 0;
  menuOpen = false;
  store.openReview("/p");
  await act(async () => root.render(React.createElement(Harness, { api })));
  await flush();
}

test("F1: Esc from the composer closes the review and does not reach the composer", async () => {
  await mountHarness(apiOf());
  expect(host.querySelector("[data-testid=review-mode]") !== null).toBeTrue();
  await escapeOn(host.querySelector(".composer-input")!);
  expect(host.querySelector("[data-testid=review-mode]")).toBeNull();
  expect(composerEscapes).toBe(0);
});

test("F1: Esc from the composer with its menu open is left to the composer; Esc from another field outside the view is left to it", async () => {
  menuOpen = true;
  composerEscapes = 0;
  store.openReview("/p");
  await act(async () => root.render(React.createElement(Harness, { api: apiOf() })));
  await flush();
  await escapeOn(host.querySelector(".composer-input")!);
  expect(host.querySelector("[data-testid=review-mode]") !== null).toBeTrue();
  expect(composerEscapes).toBe(1);
  await escapeOn(host.querySelector(".side-search")!);
  expect(host.querySelector("[data-testid=review-mode]") !== null).toBeTrue();
  menuOpen = false;
});

test("F12: Esc from outside the view leaves it open while a comment form is open; Esc in the form only closes the form", async () => {
  await mountHarness(apiOf());
  await commentOnOldLine2();
  expect(host.querySelector(".changes-comment") !== null).toBeTrue();
  await escapeOn(host.querySelector(".composer-input")!);
  expect(host.querySelector("[data-testid=review-mode]") !== null).toBeTrue();
  await escapeOn(host.querySelector(".changes-comment textarea")!);
  expect(host.querySelector(".changes-comment")).toBeNull();
  expect(host.querySelector("[data-testid=review-mode]") !== null).toBeTrue();
  await escapeOn(host.querySelector(".composer-input")!);
  expect(host.querySelector("[data-testid=review-mode]")).toBeNull();
});

test("F2: a typed comment survives a re-read of the same diff", async () => {
  const counts = { diffs: 0 };
  await mountHarness(apiOf(counts));
  await commentOnOldLine2();
  await typeInto(host.querySelector<HTMLTextAreaElement>(".changes-comment textarea")!, "why was b removed");
  const before = counts.diffs;
  await click(host.querySelector("[aria-label=\"Refresh review\"]")!);
  await flush();
  expect(counts.diffs > before).toBeTrue();
  expect(host.querySelector<HTMLTextAreaElement>(".changes-comment textarea")!.value).toBe("why was b removed");
});

test("F7: the Changes panel asking for another file while the view is open selects it", async () => {
  const api = apiOf();
  const show = (path: string, key: number) => act(async () => root.render(React.createElement(ReviewMode, { cwd: "/p", initialPath: path, openKey: key, onClose: () => {}, api, diffWidth: 1200 })));
  await show("src/a.ts", 1);
  await flush();
  expect(host.querySelector(".changes-diff-head")!.textContent).toBe("src/a.ts");
  await show("src/b.ts", 2);
  await flush();
  expect(host.querySelector(".changes-diff-head")!.textContent).toBe("src/b.ts");
});

test("F5: the hunk keys are not taken while the session view is hidden", async () => {
  const api = apiOf();
  await act(async () => root.render(React.createElement(ReviewMode, { cwd: "/p", onClose: () => {}, api, diffWidth: 1200, visible: false })));
  await flush();
  const before = host.querySelector("[data-testid=hunk-position]")!.textContent;
  const f7 = new KeyboardEvent("keydown", { key: "F7", code: "F7", bubbles: true, cancelable: true });
  await act(async () => void window.dispatchEvent(f7));
  expect(f7.defaultPrevented).toBeFalse();
  expect(host.querySelector("[data-testid=hunk-position]")!.textContent).toBe(before);
});

test("F11: a busy session that takes no side questions disables Ask with its reason", async () => {
  const sent: string[] = [];
  const ask: ReviewAsk = { turnRunning: false, busy: true, askSide: () => true, sendPrompt: (t) => (sent.push(t), true), sideEntries: [] };
  await act(async () => root.render(React.createElement(ReviewMode, { cwd: "/p", onClose: () => {}, api: apiOf(), canComment: true, onComment: () => true, ask, diffWidth: 1200 })));
  await flush();
  await commentOnOldLine2();
  await typeInto(host.querySelector<HTMLTextAreaElement>(".changes-comment textarea")!, "why?");
  expect(host.querySelector("[data-testid=ask-disabled]")!.textContent).toContain("does not take side questions");
  const button = buttonText("Ask (new turn)")!;
  expect(button.disabled).toBeTrue();
  await click(button);
  expect(sent).toHaveLength(0);
});

test("F4: a new-side comment on a pull request base names the head; other bases name nothing", () => {
  const pr: BaseRef = { kind: "pr", fromRev: MERGE_BASE, toRev: HEAD_REV };
  expect(comments.commentRev(pr, "new")).toBe(HEAD_REV.slice(0, 7));
  expect(comments.commentRev(pr, "old")).toBe(MERGE_BASE.slice(0, 7));
  expect(comments.commentRev({ kind: "branch", fromRev: MERGE_BASE, toRev: WORKTREE }, "new")).toBeUndefined();
  expect(comments.commentRev({ kind: "local", fromRev: "HEAD", toRev: WORKTREE }, "new")).toBeUndefined();
});

test("F3: closeReviewFor closes the view of that project only", async () => {
  store.openReview("/p");
  store.closeReviewFor("/other");
  expect(store.reviewOpenState().open).toBeTrue();
  store.closeReviewFor("/p");
  expect(store.reviewOpenState().open).toBeFalse();
});

test("GX4: the old-side blame under the Local base is read again when HEAD moves and the diff is re-read", async () => {
  const blamed: string[] = [];
  let reads = 0;
  const api: ReviewApi = {
    ...apiOf(),
    fileDiff: async (_cwd, _base, path): Promise<FileDiff> => ({ path, status: "M", binary: false, tooLarge: false, text: TWO_HUNKS + "\n".repeat(reads++) }),
    blame: async (_cwd, rev) => (void blamed.push(rev), { rev, lines: {}, timedOut: false }),
    settings: { load: async () => ({ changesReview: { layout: "unified", wrap: false, blame: true } }) as unknown as Settings, save: SETTINGS.save },
  };
  await act(async () => root.render(React.createElement(ReviewMode, { cwd: "/p", onClose: () => {}, api, diffWidth: 1200 })));
  await flush();
  const before = blamed.filter((rev) => rev === "HEAD").length;
  expect(before > 0).toBeTrue();
  await click(host.querySelector("[aria-label=\"Refresh review\"]")!);
  await flush();
  expect(blamed.filter((rev) => rev === "HEAD").length > before).toBeTrue();
});
