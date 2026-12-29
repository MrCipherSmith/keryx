import { attachmentTag } from "../../../../src/assistant/attachment-tag";
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import { reviewStartTurn } from "../review/reviewTurn";
import type { Item } from "./reducer";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Transcript: typeof import("./Transcript").Transcript;
let unansweredIds: typeof import("./Transcript").unansweredIds;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ Transcript, unansweredIds } = await import("./Transcript"));
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const show = (items: Item[]) => act(() => root.render(createElement(Transcript, { items, busy: false, replaying: false, empty: null })));

test("a live or replayed review launch shows pinned facts and keeps the exact technical request collapsed", async () => {
  const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
  const text = reviewStartTurn({ key: { repo: "org/repo", number: 42, viewer: "operator", repositoryId: "repo" },
    revision, sessionId: "reviewer", options: { mode: "manual", adaptive: false, orchestrator: false, maxMinutes: 12,
      modelPools: { strong: [], middle: [], light: [] } } });
  await show([{ kind: "user", id: 1, text }]);
  const receipt = host.querySelector('section[aria-label="Review request"]')!;
  expect(Array.from(receipt.querySelectorAll("dd"), value => value.textContent)).toEqual([
    "aaaaaaaaa → bbbbbbbbb", "Manual", "1 reviewer", "12 min · No added token limit", "Automatic publication off",
  ]);
  expect(receipt.querySelector("strong")?.textContent).toBe("Review org/repo #42");
  expect(receipt.querySelector("code:last-child")?.getAttribute("title")).toBe(revision.headSha);
  const technical = receipt.querySelector("details")!;
  expect(technical.open).toBe(false);
  expect(technical.querySelector("summary")?.textContent).toBe("Technical request");
  expect(technical.querySelector(".review-returned-text")?.textContent).toBe(text);
});

test("keryx's gate note renders apart from the reply, with its tag and its list of reasons", async () => {
  await show([
    { kind: "agent", id: 1, text: "The blocker stays." },
    {
      kind: "notice",
      id: 2,
      level: "warn",
      text: "Review r02 is not complete. Refused on:\n- census incomplete\n- observations not reconciled",
      system: { tag: "review-gate" },
    },
    { kind: "agent", id: 3, text: "Blocker: the router." },
  ]);
  const replies = Array.from(host.querySelectorAll(".turn-agent > .md")).map((m) => m.textContent?.trim());
  expect(replies).toEqual(["The blocker stays.", "Blocker: the router."]);
  const note = host.querySelector(".notice.notice-system.notice-warn");
  expect(note?.querySelector(".notice-tag")?.textContent).toBe("review-gate");
  expect(Array.from(note?.querySelectorAll("li") ?? []).map((li) => li.textContent)).toEqual(["census incomplete", "observations not reconciled"]);
});

test("a Telegram-origin user message shows a chip with the topic and a voice mark, not the bracket text", async () => {
  const voice = "[Voice note from Telegram, transcribed. A short spoken recap of your reply is sent back as a voice note automatically: answer in text as usual and do not say you cannot reply by voice.]";
  await show([
    { kind: "user", id: 1, text: `[Telegram, project topic "keryx-demo" — /Users/x/.cache/keryx-demo] ${voice} Пришли мне ответ` },
    { kind: "user", id: 2, text: "plain message" },
  ]);
  const bubbles = host.querySelectorAll(".user-msg");
  const first = bubbles[0]!;
  expect(first.querySelector('[aria-label="From Telegram"]')).not.toBeNull();
  expect(first.querySelector(".tg-origin-topic")?.textContent).toBe("keryx-demo");
  expect(first.querySelector('[aria-label="Voice note"]')).not.toBeNull();
  expect(first.textContent).toContain("Пришли мне ответ");
  expect(first.textContent).not.toContain("[Telegram");
  expect(first.textContent).not.toContain("Voice note from Telegram");
  expect(bubbles[1]!.querySelector(".tg-origin")).toBeNull();
  expect(bubbles[1]!.textContent).toBe("plain message");
});

test("a message forwarded in Telegram says so, and hides the bracket text", async () => {
  await show([{ kind: "user", id: 1, text: "[Forwarded in Telegram: somebody else wrote it.] the server is down" }]);
  const bubble = host.querySelector(".user-msg")!;
  expect(bubble.querySelector(".tg-origin")?.textContent).toContain("Forwarded");
  expect(bubble.textContent).toContain("the server is down");
  expect(bubble.textContent).not.toContain("[Forwarded");
});

test("a file sent in Telegram shows as a label above its caption, not as the bracket text", async () => {
  await show([{ kind: "user", id: 1, text: `${attachmentTag([{ kind: "photo", path: "/w/a.jpg" }])} look at this` }]);
  const bubble = host.querySelector(".user-msg")!;
  expect(bubble.querySelector(".sent-image-label")?.textContent).toBe("Photo");
  expect(bubble.querySelector(".sent-image-label")?.getAttribute("title")).toBe("/w/a.jpg");
  expect(bubble.textContent).toContain("look at this");
  expect(bubble.textContent).not.toContain("[Files sent");
});

test("the app's own notice stays plain text", async () => {
  await show([{ kind: "notice", id: 1, level: "error", text: "**not** markdown" }]);
  const note = host.querySelector(".notice.notice-error");
  expect(note?.classList.contains("notice-system")).toBe(false);
  expect(note?.textContent).toBe("**not** markdown");
});

test("an image block shows as a picture; an svg one as a label", async () => {
  await show([
    { kind: "block", id: 1, role: "agent", block: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" } },
    { kind: "block", id: 2, role: "agent", block: { type: "image", mimeType: "image/svg+xml", data: "PHN2Zz4=" } },
  ]);
  const imgs = host.querySelectorAll(".feed-image img");
  expect(imgs.length).toBe(1);
  expect(imgs[0]?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(host.querySelector(".feed-chip.is-muted")?.textContent).toBe("image (image/svg+xml) not shown");
});

test("copy uses the original text and editing sends without changing history", async () => {
  const sent: string[] = [];
  const copied: string[] = [];
  const original = Object.getOwnPropertyDescriptor(navigator.clipboard, "writeText");
  Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (text: string) => { copied.push(text); } });
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 1, text: "original message" }],
    busy: false,
    replaying: false,
    empty: null,
    onEditMessage: (text: string) => { sent.push(text); return true; },
  })));
  const actions = host.querySelector(".user-msg + .user-msg-actions");
  try {
    await act(async () => actions?.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')?.click());
    expect(copied).toEqual(["original message"]);
  } finally {
    if (original) Object.defineProperty(navigator.clipboard, "writeText", original);
    else Reflect.deleteProperty(navigator.clipboard, "writeText");
  }
  await act(() => actions?.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  expect(host.querySelector("textarea")?.value).toBe("original message");
  await act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
  expect(sent).toEqual(["original message"]);
  expect(host.querySelector(".user-msg")?.textContent).toBe("original message");
});

test("resend keeps exact indentation and the original attachment blocks", async () => {
  const context = {
    images: [], local: [], pickedCount: 1,
    blocks: [{ type: "resource", resource: { uri: "keryx-desktop:picked-elements", text: "page data" } }],
  };
  const sent: unknown[] = [];
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 1, text: " /help", context }],
    busy: false, replaying: false, empty: null,
    onEditMessage: (...args: unknown[]) => { sent.push(args); return true; },
  })));
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  await act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
  expect(sent).toEqual([[" /help", context, 1]]);
});

test("copy of a picked-elements-only message copies the count, never page data", async () => {
  const copied: string[] = [];
  const original = Object.getOwnPropertyDescriptor(navigator.clipboard, "writeText");
  Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (text: string) => { copied.push(text); } });
  try {
    for (const [id, count] of [[11, 1], [12, 2]] as const) {
      const context = {
        images: [], local: [], pickedCount: count,
        blocks: [{ type: "resource", resource: { uri: "keryx-desktop:picked-elements", text: "page data" } }],
      };
      await show([{ kind: "user", id, text: "", context }]);
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')?.click());
    }
  } finally {
    if (original) Object.defineProperty(navigator.clipboard, "writeText", original);
    else Reflect.deleteProperty(navigator.clipboard, "writeText");
  }
  expect(copied).toEqual(["1 picked page element", "2 picked page elements"]);
});

test("focus returns to the Edit button after a successful resend", async () => {
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 21, text: "hello" }],
    busy: false, replaying: false, empty: null,
    onEditMessage: () => true,
  })));
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  expect(host.querySelector("textarea")).not.toBeNull();
  await act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
  expect(host.querySelector("textarea")).toBeNull();
  const edit = host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]');
  expect(edit).not.toBeNull();
  expect(document.activeElement).toBe(edit);
});

test("a flattened replay shows an inline note and cannot be edited", async () => {
  const text = "[external content abc-1 from keryx-desktop:picked-elements:\npage data";
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 31, text }],
    busy: false, replaying: false, empty: null,
    onEditMessage: () => true,
  })));
  expect(host.querySelector(".user-msg-note")?.textContent).toBe("Cannot resend: the saved history does not keep the original attachments. Send a new message with fresh attachments.");
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.disabled).toBe(true);
});

test("a failed message shows an alert note that goes away while the editor is open", async () => {
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 41, text: "hello", failed: true } as Item],
    busy: false, replaying: false, empty: null,
    onEditMessage: () => true,
  })));
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("Not sent — edit to retry");
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  expect(host.querySelector("textarea")).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).not.toContain("Not sent");
});

test("Escape in the editor returns focus to the Edit button", async () => {
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 51, text: "hello" }],
    busy: false, replaying: false, empty: null,
    onEditMessage: () => true,
  })));
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  const area = host.querySelector<HTMLTextAreaElement>("textarea");
  expect(area).not.toBeNull();
  await act(() => { area?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(host.querySelector("textarea")).toBeNull();
  const edit = host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]');
  expect(edit).not.toBeNull();
  expect(document.activeElement).toBe(edit);
});

test("the unavailable note is linked to the disabled Edit button by aria-describedby", async () => {
  const text = "[external content abc-1 from keryx-desktop:picked-elements:\npage data";
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 61, text }],
    busy: false, replaying: false, empty: null,
    onEditMessage: () => true,
  })));
  const edit = host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]');
  expect(edit?.disabled).toBe(true);
  const id = edit?.getAttribute("aria-describedby");
  expect(Boolean(id)).toBe(true);
  const note = document.getElementById(id ?? "");
  expect(note).not.toBeNull();
  expect(note).toBe(host.querySelector(".user-msg-note"));
  expect(note?.getAttribute("role")).toBe("note");
});

test("an edit names the message it replaces, and the not-sent note follows the state, not the row", async () => {
  const calls: unknown[][] = [];
  const failed = { kind: "user", id: 71, text: "hello", failed: true } as Item;
  await act(() => root.render(createElement(Transcript, {
    items: [failed], busy: false, replaying: false, empty: null,
    onEditMessage: (...args: unknown[]) => { calls.push(args); return true; },
  })));
  const note = host.querySelector('[role="alert"]');
  expect(note?.textContent).toBe("Not sent — edit to retry");
  expect(host.querySelector('[aria-label="Edit message"]')?.getAttribute("aria-describedby")).toBe(note?.id);
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]')?.click());
  await act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
  expect(calls).toEqual([["hello", undefined, 71]]);
  // The state (not the row) clears the flag: the same item without it shows no note, and a remount keeps it that way.
  await act(() => root.render(createElement(Transcript, { items: [{ kind: "user", id: 71, text: "hello" } as Item], busy: false, replaying: false, empty: null, onEditMessage: () => true })));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("the not-sent note without an Edit action says only that the message was not sent", async () => {
  await act(() => root.render(createElement(Transcript, { items: [{ kind: "user", id: 72, text: "hello", failed: true } as Item], busy: false, replaying: false, empty: null })));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Not sent");
});

test("a message from outside the app that nothing answered says so, and offers no Retry", async () => {
  const props = { busy: false, replaying: false, empty: null, onEditMessage: () => true };
  const error = { kind: "notice", id: 92, level: "error", text: "the model call failed" } as Item;
  for (const source of ["telegram", "team-hub", "assistant"]) {
    await act(() => root.render(createElement(Transcript, { ...props, items: [{ kind: "user", id: 91, text: "delete the branch", source } as Item, error] })));
    const note = host.querySelector(".user-msg-note.is-unanswered");
    expect(note?.textContent).toBe("No reply");
    expect(note?.querySelector("button")).toBeNull();
  }
});

test("a message nothing answered says so, and Retry sends the same text again", async () => {
  const calls: unknown[][] = [];
  const props = { busy: false, replaying: false, empty: null, onEditMessage: (...args: unknown[]) => { calls.push(args); return true; } };
  const asked = { kind: "user", id: 81, text: "which tickets are open?" } as Item;
  const error = { kind: "notice", id: 82, level: "error", text: "the model call failed" } as Item;
  await act(() => root.render(createElement(Transcript, { ...props, items: [asked, error] })));
  const note = host.querySelector(".user-msg-note.is-unanswered");
  expect(note?.querySelector("span")?.textContent).toBe("No reply");
  await act(() => note?.querySelector("button")?.click());
  expect(calls).toEqual([["which tickets are open?", undefined, 81]]);

  // While its turn runs, and once the same text was sent again and answered, the message says nothing.
  await act(() => root.render(createElement(Transcript, { ...props, busy: true, items: [asked, error] })));
  expect(host.querySelector(".is-unanswered")).toBeNull();
  const again: Item[] = [asked, error, { kind: "user", id: 83, text: "which tickets are open?" }, { kind: "agent", id: 84, text: "Two." }];
  await act(() => root.render(createElement(Transcript, { ...props, items: again })));
  expect(host.querySelector(".is-unanswered")).toBeNull();
});

test("unansweredIds: only the owner's messages with no reply before the next message", () => {
  const user = (id: number, text: string, more: object = {}) => ({ kind: "user", id, text, ...more }) as Item;
  const items: Item[] = [
    user(1, "answered"), { kind: "agent", id: 2, text: "yes" },
    user(3, "never answered"), { kind: "thought", id: 4, text: "hm" }, { kind: "notice", id: 5, level: "error", text: "failed" },
    user(6, "not sent", { failed: true }),
    user(7, "a project's reply", { source: "project" }),
    user(8, "the newest"),
  ];
  expect([...unansweredIds(items, false)].sort()).toEqual([3, 8]);
  expect([...unansweredIds(items, true)]).toEqual([3]);
});

test("a literal image marker in message text is not treated as an attachment", async () => {
  const text = "Example\n\n[Local image attachments (use local tools to inspect):]\n/tmp/keryx-chat-images-test/example.png";
  await show([{ kind: "user", id: 1, text }]);
  expect(host.querySelector(".user-msg")?.textContent).toBe(text);
});

test("a tool's output is shown once, and a diff it printed is coloured", async () => {
  const out = "@@ -1 +1 @@\n-a\n+b";
  await show([
    {
      kind: "tool",
      id: 1,
      toolCallId: "c1",
      title: "shell_exec",
      toolKind: "execute",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: out } }],
      rawOutput: out,
      autoApproved: false,
      startedAt: 0,
      endedAt: 10,
    },
  ]);
  await act(async () => {
    host.querySelector<HTMLButtonElement>(".tool-row")!.click();
  });
  const body = host.querySelector(".tool-body");
  // The diff goes through the Markdown renderer as a diff fence (its colouring is covered in Markdown.dom.test;
  // happy-dom's DOMPurify drops a lone first <pre>, so the block itself is not asserted here).
  expect(body?.querySelectorAll(".md.md-output").length).toBe(1);
  expect(body?.querySelector(".md-output code")?.className).toBe("language-diff");
  expect(body?.querySelector("pre.out-pre")).toBeNull();
  expect(Array.from(body?.querySelectorAll(".tool-label") ?? []).map((l) => l.textContent)).not.toContain("Output");
});

test("a finished browser test has a card of its own, also when its call is folded with others", async () => {
  const call = (id: number, title: string, rawOutput: string): Item => ({
    kind: "tool", id, toolCallId: `t${id}`, title, toolKind: "other", status: "completed",
    content: [{ type: "content", content: { type: "text", text: rawOutput } }], rawOutput, autoApproved: false, startedAt: 0, endedAt: 10,
  });
  const failed = "FAILED at step 2 of 3 after 900 ms; the steps after it were not done\n1 ok navigate http://localhost:1/ (9 ms)\n2 FAILED click button \"Save\" (800 ms): not found\nnothing changed on the page\nvideo of the run for the user: /p/.keryx/browser/recordings/run-a-tab-1.mp4 (1.0 s, 9 KB)";
  await show([call(1, "read_file", "x"), call(2, "mcp__keryx-panels__browser_run", failed)]);
  const card = host.querySelector(".browser-run-card");
  expect(card?.getAttribute("data-outcome")).toBe("failed");
  expect(card?.textContent).toContain("at step 2 of 3");
  expect(card?.textContent).toContain("not found");
  expect([...card!.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Watch video", "Show in Finder"]);
});

test("a disabled Edit button says why: a turn is running", async () => {
  await act(() => root.render(createElement(Transcript, {
    items: [{ kind: "user", id: 1, text: "original message" }],
    busy: true, replaying: false, empty: null,
    editBlocked: "keryx is working — you can edit and resend when it finishes",
  })));
  const edit = host.querySelector<HTMLButtonElement>('[aria-label="Edit message"]');
  expect(edit?.disabled).toBe(true);
  expect(edit?.title).toBe("keryx is working — you can edit and resend when it finishes");
});

test("a card that comes up under the transcript keeps its end in view; a reader who scrolled up is left there", async () => {
  const g = globalThis as { ResizeObserver?: unknown };
  const native = g.ResizeObserver;
  const observers: Array<{ observed: Element[]; fire: () => void }> = [];
  g.ResizeObserver = class {
    observed: Element[] = [];
    constructor(callback: () => void) { observers.push({ observed: this.observed, fire: () => callback() }); }
    observe(target: Element) { this.observed.push(target); }
    unobserve() {}
    disconnect() {}
  };
  const place = document.createElement("div");
  document.body.append(place);
  const { createRoot } = await import("react-dom/client");
  const own = createRoot(place);
  try {
    await act(() => own.render(createElement(Transcript, { items: [{ kind: "agent", id: 1, text: "the last answer" }], busy: false, replaying: false, empty: null })));
    const box = place.querySelector<HTMLElement>(".transcript")!;
    const size = { box: 600 };
    Object.defineProperty(box, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(box, "clientHeight", { configurable: true, get: () => size.box });
    const observer = observers.find((o) => o.observed.includes(place.querySelector(".transcript-inner")!))!;
    expect(observer.observed).toContain(box);
    const scrolled = (top: number) => act(() => { box.scrollTop = top; box.dispatchEvent(new Event("scroll")); });
    const jump = () => place.querySelector(".jump-latest");
    await act(() => observer.fire());
    await scrolled(1400);
    expect(jump()).toBeNull();

    // The card takes 230px. The scroll event of the pin before it arrives first, then the browser reports the new size.
    size.box = 370;
    await scrolled(1400);
    expect(jump()).toBeNull();
    box.scrollTop = 0;
    await act(() => observer.fire());
    expect(box.scrollTop).toBe(2000);

    // The reader goes up; the card's going away and coming back does not pull them down.
    await scrolled(300);
    expect(jump()).not.toBeNull();
    size.box = 600;
    await act(() => observer.fire());
    size.box = 370;
    await act(() => observer.fire());
    expect(box.scrollTop).toBe(300);
  } finally {
    await act(() => own.unmount());
    place.remove();
    g.ResizeObserver = native;
  }
});

const call = (id: number, toolKind: string, status: string, rawInput: unknown, output = "", title = "tool"): Item => ({
  kind: "tool", id, toolCallId: `call-${id}`, title, toolKind, status, rawInput, autoApproved: false, startedAt: 0, endedAt: 0,
  content: output ? [{ type: "content", content: { type: "text", text: output } }] : [],
}) as unknown as Item;

test("several calls in a row are one line that opens to their rows", async () => {
  await show([
    { kind: "user", id: 1, text: "go" },
    call(2, "read", "completed", { path: "a.ts" }), call(3, "search", "completed", { query: "q" }), call(4, "execute", "failed", { command: "x" }, "exit 1"),
  ]);
  const line = host.querySelector<HTMLButtonElement>(".tool-fold-row")!;
  expect(line.textContent).toBe("Read 1 file, searched, ran 1 command1 failed");
  expect(host.querySelectorAll(".tool-row")).toHaveLength(0);
  await act(() => line.click());
  expect(host.querySelectorAll(".tool-row")).toHaveLength(3);
});

test("a call the user refused is their answer, not a failure", async () => {
  await show([{ kind: "user", id: 11, text: "go" }, call(12, "execute", "failed", { command: "rm x" }, "command not approved by the user; not executed")]);
  const row = host.querySelector(".tool-row")!;
  expect(row.textContent).toContain("Rejected by you");
  expect(row.textContent).not.toContain("failed");
  expect(row.querySelector(".status-failed")).toBeNull();
});

test("a turn that waits for the user does not say keryx is working", async () => {
  const items: Item[] = [{ kind: "user", id: 21, text: "go" }];
  const render = (waitingFor?: "permission" | "question") =>
    act(() => root.render(createElement(Transcript, { items, busy: true, waitingFor, replaying: false, empty: null })));
  await render("permission");
  expect(host.querySelector(".working")?.textContent).toBe("Waiting for you to allow or reject the request below");
  await render("question");
  expect(host.querySelector(".working")?.textContent).toBe("Waiting for your answer below");
  await render();
  expect(host.querySelector(".working")?.textContent).toContain("keryx is working");
});
