import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { FileDiff, Settings } from "../platform/commands";
import type { LineComment } from "../session/lineComments";
import type { OwnerLink } from "./DetachedReview";
import type { ReviewComment, ReviewPlace } from "./reviewDetach";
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

/** The owner link with its events in the test's hands: `can` is what the owner answers, "gone" when it is closed. */
function stubLink(can: boolean | "gone", withResult = false) {
  const sent: ReviewComment[] = [];
  let onState: ((can: boolean) => void) | null = null;
  let onTurnEnded: (() => void) | null = null;
  let onResult: ((payload: unknown) => void) | null = null;
  let unlistened = 0;
  let refuse: string | null = null;
  const link: OwnerLink = {
    canComment: async () => {
      if (can === "gone") throw new Error("The project of this review is closed.");
      return can;
    },
    comment: async (c) => {
      if (refuse !== null) throw new Error(refuse);
      sent.push(c);
    },
    ...(withResult ? { onCommentResult: async (h: (payload: unknown) => void) => { onResult = h; return () => void unlistened++; } } : {}),
    onState: async (h) => {
      onState = h;
      return () => void unlistened++;
    },
    onTurnEnded: async (h) => {
      onTurnEnded = h;
      return () => void unlistened++;
    },
  };
  return {
    link,
    sent,
    setState: (value: boolean) => onState?.(value),
    endTurn: () => onTurnEnded?.(),
    result: (payload: unknown) => onResult?.(payload),
    refuseWith: (message: string) => void (refuse = message),
    answer: (value: boolean | "gone") => void (can = value),
    unlistened: () => unlistened,
  };
}

async function commentOnOldLine(text: string) {
  await act(async () => host.querySelector<HTMLButtonElement>("[aria-label='Comment on old line 2']")?.click());
  const form = host.querySelector<HTMLFormElement>(".changes-comment");
  const area = form?.querySelector("textarea");
  if (!form || !area) throw new Error("no comment form");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await flush();
}

const LOCAL_PLACE: ReviewPlace = { cwd: "/p", baseKind: "local", path: "src/a.ts", hunkPosition: 1 };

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
      link: stubLink(false).link,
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

test("review_detach: a line comment in the detached window goes to the owner's composer while its session takes one", async () => {
  const owner = stubLink(false);
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: LOCAL_PLACE, api: api([]), watchTheme: noTheme, link: owner.link, close: async () => {} }));
  });
  await flush();
  // The owner's session cannot take a comment: no line can be picked, and the window says why.
  expect(host.querySelector("[aria-label='Comment on old line 2']")).toBeNull();
  expect(host.querySelector(".detached-review-hint")?.textContent).toContain("cannot take one now");
  await act(async () => owner.setState(true));
  expect(host.querySelector(".detached-review-hint")).toBeNull();
  await commentOnOldLine("why was b removed");
  const expected: LineComment = { path: "src/a.ts", startLine: 2, endLine: 2, side: "old", text: "why was b removed" };
  expect(owner.sent).toHaveLength(1);
  const { id, ...forwarded } = owner.sent[0]!;
  expect(forwarded).toEqual({ cwd: "/p", comment: expected });
  expect(typeof id).toBe("string");
  expect(id).not.toBe("");
  // The owner stops taking comments: the window follows.
  await act(async () => owner.setState(false));
  expect(host.querySelector("[aria-label='Comment on old line 2']")).toBeNull();
});

test("review_detach: a comment the host refuses is reported and the owner's state is asked again", async () => {
  const owner = stubLink(true);
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: LOCAL_PLACE, api: api([]), watchTheme: noTheme, link: owner.link, close: async () => {} }));
  });
  await flush();
  owner.refuseWith("The project of this review is closed.");
  owner.answer("gone");
  await commentOnOldLine("still here?");
  expect(owner.sent).toEqual([]);
  expect(host.querySelector("[role='alert']")?.textContent).toContain("was not added");
  expect(host.querySelector(".detached-review-hint")?.textContent).toContain("project window of this review is closed");
  expect(host.querySelector("[aria-label='Comment on old line 2']")).toBeNull();
});

test("review_detach: a window whose owner is gone offers no comments and says so", async () => {
  const owner = stubLink("gone");
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: LOCAL_PLACE, api: api([]), watchTheme: noTheme, link: owner.link, close: async () => {} }));
  });
  await flush();
  expect(host.querySelector("[aria-label='Comment on old line 2']")).toBeNull();
  expect(host.querySelector(".detached-review-hint")?.textContent).toContain("project window of this review is closed");
});

test("review_detach: a turn that ends in the owner re-reads the detached view, and closing the window stops listening", async () => {
  const owner = stubLink(true);
  let reads = 0;
  const counted: ReviewApi = { ...api([]), bases: async () => (reads++, BASES) };
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: LOCAL_PLACE, api: counted, watchTheme: noTheme, link: owner.link, close: async () => {} }));
  });
  await flush();
  expect(reads).toBe(1);
  await act(async () => owner.endTurn());
  await flush();
  expect(reads).toBe(2);
  // Esc is not the detached window's close.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })));
  expect(host.querySelector(".detached-review") !== null).toBeTrue();
  await act(async () => root.render(null));
  await flush();
  expect(owner.unlistened()).toBe(2);
});

test("review_detach: a comment the owner refuses keeps its text in the form and shows the refusal", async () => {
  const owner = stubLink(true, true);
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: LOCAL_PLACE, api: api([]), watchTheme: noTheme, link: owner.link, close: async () => {} }));
  });
  await flush();
  await commentOnOldLine("keep this text");
  // Delivered to the owner, not yet answered: the form and its text stay.
  expect(owner.sent).toHaveLength(1);
  expect(host.querySelector<HTMLTextAreaElement>(".changes-comment textarea")?.value).toBe("keep this text");
  await act(async () => owner.result({ accepted: false, reason: "The session cannot take a comment now.", id: owner.sent[0]?.id }));
  await flush();
  expect(host.querySelector("[role='alert']")?.textContent).toContain("cannot take a comment now");
  expect(host.querySelector<HTMLTextAreaElement>(".changes-comment textarea")?.value).toBe("keep this text");
  // Asked again once it takes one: the answer closes the form.
  const form = host.querySelector<HTMLFormElement>(".changes-comment")!;
  await act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await flush();
  await act(async () => owner.result({ accepted: true, reason: null, id: owner.sent[1]?.id }));
  await flush();
  expect(host.querySelector(".changes-comment")).toBeNull();
});

test("review_detach: each forwarded comment has an id, and an answer with another id does not settle it", async () => {
  const owner = stubLink(true, true);
  await act(async () => {
    root.render(React.createElement(DetachedReview, { place: LOCAL_PLACE, api: api([]), watchTheme: noTheme, link: owner.link, close: async () => {} }));
  });
  await flush();
  await commentOnOldLine("wait for my id");
  const id = owner.sent[0]?.id;
  expect(typeof id).toBe("string");
  // A late answer for an older request, and an answer with no id: neither closes the form.
  await act(async () => owner.result({ accepted: true, reason: null, id: "an-older-request" }));
  await act(async () => owner.result({ accepted: true, reason: null }));
  await flush();
  expect(host.querySelector(".changes-comment")).not.toBeNull();
  await act(async () => owner.result({ accepted: true, reason: null, id }));
  await flush();
  expect(host.querySelector(".changes-comment")).toBeNull();
});
