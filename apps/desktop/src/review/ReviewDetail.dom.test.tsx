import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { ReviewDetailSnapshot } from "./ReviewDetailTypes";
import type { ReviewCard } from "./types";

let root: Root;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let ReviewDetail: typeof import("./ReviewDetail").ReviewDetail;
let trigger: HTMLButtonElement;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ReviewDetail = (await import("./ReviewDetail")).ReviewDetail;
  const host = document.createElement("div");
  trigger = document.createElement("button");
  document.body.append(trigger, host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await act(async () => root.unmount());
  await unregisterDom();
});

const time = "2026-05-03T01:00:00Z";
function card(number: number): ReviewCard {
  return { number, title: "Pull request " + number, url: "https://github.com/org/repo/pull/" + number, state: "open",
    draft: false, author: "author", assignees: [], reviewers: [], decision: null, ci: "passed", baseSha: "base", headSha: "head", updatedAt: time };
}

test("read receipts preserve existing reads and independent acknowledgements from another view", async () => {
  const { markRepliesRead, readReplies } = await import("./reviewReadState");
  localStorage.setItem(JSON.stringify(["keryx.review.read", "me", "test-repo", 4]), JSON.stringify(["old"]));
  markRepliesRead("me", "test-repo", 4, ["reply-a"]);
  markRepliesRead("me", "test-repo", 4, ["reply-b"]);
  const ids = ["old", "reply-a", "reply-b"];
  expect(readReplies("me", "test-repo", 4, ids)).toEqual(new Set(ids));
  expect(readReplies("someone", "test-repo", 4, ids).size).toBe(0);
});

function detail(number: number): ReviewDetailSnapshot {
  const comment = { id: "comment", body: "Comment for PR " + number, author: "author", own: false, createdAt: time, url: "https://example.com/comment" };
  return {
    version: 1, viewer: "me", repositoryId: "repo-node", number, fetchedAt: time, headSha: "head",
    comments: [comment], reviews: [], threads: [{ id: "thread", path: "file.ts", line: 3, resolved: true, outdated: false,
      messages: [{ ...comment, id: "thread-root" }, { ...comment, id: "reply", body: "My reply", own: true, author: "me" }] }],
    checks: [{ id: "check", name: "Verify", status: "SUCCESS", url: "javascript:alert(1)" }], warnings: [],
  };
}

async function show(number: number, load: NonNullable<ComponentProps<typeof ReviewDetail>["load"]>) {
  await act(async () => root.render(createElement(ReviewDetail, {
    cwd: "/project", repo: "org/repo", repositoryId: "repo-node", viewer: "me", card: card(number), load, onClose: () => root.render(null),
  })));
}

const button = (name: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent === name)!;

test("own replies, local unread markers and GitHub resolution remain independent", async () => {
  trigger.focus();
  await show(1, async () => detail(1));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Close details");
  expect(document.body.textContent).toContain("You");
  expect(document.body.textContent).toContain("Resolved");
  const ownReply = [...document.querySelectorAll(".review-detail-message")].find(el => el.textContent?.includes("My reply"));
  expect(ownReply?.textContent).toContain("Reply");
  expect(ownReply?.textContent).not.toContain("Unread");
  await act(async () => button("Mark 2 as read").click());
  expect(document.body.textContent).not.toContain("Unread");
  expect(document.body.textContent).toContain("Resolved");
  await act(async () => button("Checks").click());
  expect(document.body.textContent).toContain("Verify");
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close details"]')!.click());
  expect(document.activeElement).toBe(trigger);
});

test("the launch form does not start with a closed Flow", async () => {
  const flow = (id: string, status: string): FlowCard => ({
    id, dir: id + "-work", idValid: true, commandRef: null, title: "Work " + id, status, previousStatus: null, blocked: false,
    owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
    completionExceptions: false, error: null,
  });
  const launch = async (own: FlowCard) => {
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(ReviewDetail, {
      cwd: "/project", repo: "org/repo", repositoryId: "repo-node", viewer: "me", card: card(9), load: async () => detail(9),
      flow: own, projectFlows: [own], reviewModels: [{ provider: "p", model: "m", label: "M" }],
      runCommand: async () => ({ version: 1 as const, runs: [] }), onClose: () => root.render(null),
    })));
    expect(document.querySelector(".review-associated-flow")?.textContent).toBe(`Flow #${own.id} · ${own.title}`);
    await act(async () => document.querySelector<HTMLButtonElement>(".review-detail-actions .btn-primary")!.click());
    const picker = [...document.querySelectorAll("label")].find(l => l.textContent?.startsWith("Associated Flow"));
    return picker!.querySelector("select")!.value;
  };
  expect(await launch(flow("020", "in-progress"))).toBe("020");
  expect(await launch(flow("010", "closed"))).toBe("");
  await act(async () => root.render(null));
});

test("late PR detail and identity mismatches never expose another request's discussion", async () => {
  let finish!: (data: ReviewDetailSnapshot) => void;
  await show(2, () => new Promise(resolve => { finish = resolve; }));
  await show(3, async () => detail(3));
  await act(async () => finish(detail(2)));
  expect(document.body.textContent).toContain("Comment for PR 3");
  expect(document.body.textContent).not.toContain("Comment for PR 2");
  await show(3, async () => ({ ...detail(3), repositoryId: "replacement" }));
  // The detail read's error sits in the body; the header holds the run-status banner next to the primary action.
  expect(document.querySelector('.sheet-body [role="alert"]')?.textContent).toContain("Refresh the board");
  expect(document.body.textContent).not.toContain("Comment for PR 3");
});

test("an authenticated detail exposes primary-checkout Flow evidence and an agent command for standalone PRs", async () => {
  await show(4, async () => ({ ...detail(4), projectContext: { totalFlows: 1, flows: [{
    id: "007", title: "Migrate rows", status: "done", checkout: "primary", directory: "007-migrate", documents: { "plan.md": "copy rows" },
  }] } }));
  expect(document.querySelector(".review-flow-context summary")?.textContent).toContain("1 linked Flow");
  expect(document.querySelector(".review-flow-context article")?.textContent).toContain("copy rows");
  await show(5, async () => ({ ...detail(5), projectContext: { totalFlows: 0, flows: [] } }));
  expect(document.querySelector(".review-flow-context summary")?.textContent).toBe("Standalone review context");
  expect(document.querySelector(".review-flow-context code")?.textContent).toBe("keryx review pr-context --pr https://github.com/org/repo/pull/5");
  expect(document.body.textContent).not.toContain("copy rows");
});

test("Discussion formats Markdown and groups inline replies without exposing session actions", async () => {
  const data = detail(6);
  const body = [
    "**Release notes**", "", "> Check these", "", "- One", "- Two", "",
    "\u0060\u0060\u0060sh", "echo hello", "\u0060\u0060\u0060", "",
    "[Guide](https://example.com/docs) [Local](file:///tmp/preview.png)",
  ].join("\n");
  await show(6, async () => ({ ...data, comments: [{ ...data.comments[0]!, body }] }));
  const article = document.querySelector(".discussion-conversation .discussion-markdown")!;
  expect(article.querySelector("strong")?.textContent).toBe("Release notes");
  expect(article.querySelector("blockquote")?.textContent).toContain("Check these");
  expect(article.querySelectorAll("li")).toHaveLength(2);
  expect(article.querySelector("pre code")?.textContent).toContain("echo hello");
  expect(article.querySelector("a")?.getAttribute("href")).toBe("https://example.com/docs");
  expect(article.querySelector('a[href^="file:"], button, img')).toBeNull();
  expect(document.querySelectorAll(".review-detail-thread .review-detail-message")).toHaveLength(2);
});

test("Discussion shows the PR description even when the conversation is empty", async () => {
  await show(8, async () => ({
    ...detail(8), description: "**Change overview**", comments: [], reviews: [], threads: [],
  }));
  expect(document.querySelector(".discussion-description strong")?.textContent).toBe("Change overview");
  expect(document.querySelector(".pr-discussion")?.textContent).toContain("No discussion yet.");
});

test("PR, discussion and check links open externally and keep details visible", async () => {
  const urls: string[] = [];
  let closed = 0;
  const number = 7;
  const data = detail(number);
  const openBrowser = async (url: string) => {
    urls.push(url);
  };
  const load = async () => ({ ...data, comments: [{ ...data.comments[0]!, body: "[Guide](https://example.com/docs)" }],
    checks: [{ id: "build", name: "Build Linux", status: "FAILURE", url: "https://example.com/job" }] });
  const onClose = () => { closed++; root.render(null); };
  const openSheet = () => act(async () => root.render(createElement(ReviewDetail, {
    cwd: "/browser-project", repo: "org/repo", repositoryId: "repo-node", viewer: "me", card: card(number),
    load, openBrowser, onClose, runCommand: async () => ({version: 1 as const, runs: []}),
  })));
  const follow = async (selector: string) => act(async () => { document.querySelector<HTMLAnchorElement>(selector)!.click(); });
  await openSheet();
  const prLink = document.querySelector<HTMLAnchorElement>(".review-pr-link")!;
  expect(prLink.getAttribute("aria-label")).toBe("Open pull request");
  expect(prLink.previousElementSibling?.getAttribute("aria-label")).toBe("Refresh details");
  await follow(".review-pr-link");
  await openSheet(); await follow(".discussion-markdown a");
  await openSheet(); await follow(".discussion-byline a");
  await openSheet(); await act(async () => button("Checks").click());
  expect(document.querySelector(".review-checks .check-tone-danger")).not.toBeNull();
  await follow(".review-check-name a");
  expect(closed).toBe(0);
  expect(urls).toEqual([card(number).url, "https://example.com/docs", "https://example.com/comment", "https://example.com/job"]);
});

test("Refresh details retries review history after a failed first read without closing the PR", async () => {
  let details = 0;
  let history = 0;
  await act(async () => root.render(createElement(ReviewDetail, {
    cwd: "/project", repo: "org/repo", repositoryId: "repo-node", viewer: "me", card: card(8),
    onClose: () => root.render(null),
    load: async () => { details++; return detail(8); },
    runCommand: async (_cwd, _key, action) => {
      expect(action.kind).toBe("status");
      if (++history === 1) throw new Error("unavailable: temporary failure");
      return { version: 1 as const, runs: [] };
    },
  })));
  expect(button("Start review").disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("temporary failure");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refresh details"]')!.click());
  expect(details).toBe(2);
  expect(history).toBe(2);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(button("Start review").disabled).toBe(false);
  expect(document.querySelector('aside[aria-label="Pull request #8"]')).not.toBeNull();
});

/** Presses Escape on `target`; true when a handler took it (called preventDefault). */
async function escape(target: EventTarget): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

test("Esc in a form dialog opened from the detail closes that dialog and keeps the detail", async () => {
  const closed: string[] = [];
  await act(async () => root.render(createElement(ReviewDetail, {
    cwd: "/project", repo: "org/repo", repositoryId: "repo-node", viewer: "me", card: card(9), reviewModels: [],
    load: async () => detail(9), runCommand: async () => ({ version: 1 as const, runs: [] }),
    onClose: () => { closed.push("detail"); },
  })));
  await act(async () => button("Start review").click());
  const launch = () => Array.from(document.querySelectorAll('[role="dialog"]')).find(dialog => dialog.textContent?.includes("Run review")) ?? null;
  expect(launch()).not.toBeNull();
  expect(await escape(launch()!)).toBe(true);
  expect(launch()).toBeNull();
  expect(closed).toEqual([]);
  expect(document.querySelector('aside[aria-label="Pull request #9"]')).not.toBeNull();
});

test("inside a dialog that holds the detail (the board modal), Esc closes the detail and leaves the dialog open", async () => {
  const { Dialog } = await import("../components/ui");
  const closed: string[] = [];
  await act(async () => root.render(createElement(Dialog, {
    size: "full", title: "Pull requests", onClose: () => { closed.push("modal"); },
    children: createElement(ReviewDetail, {
      cwd: "/project", repo: "org/repo", repositoryId: "repo-node", viewer: "me", card: card(10),
      load: async () => detail(10), runCommand: async () => ({ version: 1 as const, runs: [] }),
      onClose: () => { closed.push("detail"); },
    }),
  })));
  const close = document.querySelector<HTMLButtonElement>('aside[aria-label="Pull request #10"] [aria-label="Close details"]')!;
  await act(async () => { close.focus(); });
  expect(await escape(close)).toBe(true);
  expect(closed).toEqual(["detail"]);
  await act(async () => root.render(null));
});
