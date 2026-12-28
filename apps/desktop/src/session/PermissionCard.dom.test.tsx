// A permission request docked above the message box: it never takes focus, and only keys aimed at it answer it.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { PermissionOutcome } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";
import { ENTER_GUARD_MS } from "./enterGuard";
import type { PendingPermission } from "./useAcpSession";

let root: Root;
let host: HTMLElement;
let field: HTMLTextAreaElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let PermissionCard: typeof import("./Approvals").PermissionCard;
let answers: PermissionOutcome[];

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  PermissionCard = (await import("./Approvals")).PermissionCard;
  // Stands in for the message box: a sibling of the card, focused while the user types.
  field = document.createElement("textarea");
  host = document.createElement("div");
  document.body.append(field, host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await act(() => root.render(null));
  answers = [];
});

const OPTIONS = [
  { optionId: "reject", name: "Reject", kind: "reject_once" },
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
];

function pending(toolCall: Record<string, unknown>): PendingPermission {
  return {
    id: 1,
    sessionId: "s1",
    req: { sessionId: "s1", toolCall: { toolCallId: "t1", ...toolCall }, options: OPTIONS },
    resolve: () => {},
  } as unknown as PendingPermission;
}

const COMMAND = pending({ title: "List files", kind: "execute", rawInput: { command: "ls -la" } });
const OPERATOR = pending({ title: "Close round", kind: "other", _meta: { keryx: { card: { title: "Close review round 2?", lines: ["3 findings stay open."] } } } });

async function show(p: PendingPermission) {
  await act(() => root.render(React.createElement(PermissionCard, { pending: p, modeId: "ask", queued: 0, onAnswer: (_p, o) => void answers.push(o) })));
  return host.querySelector<HTMLElement>("[data-permission-card]")!;
}

async function press(target: Element, key: string) {
  await act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the request is a card in the page, not a modal dialog", async () => {
  const card = await show(COMMAND);
  expect(card.closest(".overlay")).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(card.textContent).toContain("Allow keryx to run a command?");
  expect(card.textContent).toContain("ls -la");
  expect(card.querySelector('[aria-label="Request details"]')).not.toBeNull();
});

test("the card does not take focus, and Enter or Esc typed in the message box never answers it", async () => {
  field.focus();
  await show(COMMAND);
  expect(document.activeElement).toBe(field);
  await wait(ENTER_GUARD_MS + 20);
  await press(field, "Enter");
  await press(field, "Escape");
  expect(answers).toEqual([]);
});

test("Esc inside the card rejects; Enter on the focused card approves once the guard has passed", async () => {
  const card = await show(COMMAND);
  card.focus();
  await press(card, "Escape");
  expect(answers).toEqual([{ outcome: "selected", optionId: "reject" }]);

  await act(() => root.render(null));
  const next = await show(COMMAND);
  next.focus();
  await press(next, "Enter");
  expect(answers).toHaveLength(1);
  await wait(ENTER_GUARD_MS + 20);
  await press(next, "Enter");
  expect(answers.at(-1)).toEqual({ outcome: "selected", optionId: "allow" });
});

test("Enter on the request details never approves", async () => {
  const card = await show(COMMAND);
  await wait(ENTER_GUARD_MS + 20);
  await press(card.querySelector('[aria-label="Request details"]')!, "Enter");
  expect(answers).toEqual([]);
});

test("Esc in the card belongs to the card: the full-width review view above it does not close", async () => {
  const { reviewKeyAction } = await import("../changes/reviewOpen");
  const esc = { code: "Escape", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const card = await show(COMMAND);
  expect(reviewKeyAction(esc, card, true)).toBeNull();
  expect(reviewKeyAction(esc, card.querySelector("button"), true)).toBeNull();
  expect(reviewKeyAction(esc, document.body, true)).toBe("close");
});

test("a reveal finds only the revealed session's card, and none in a hidden view", async () => {
  const { shownPermissionCard } = await import("./Approvals");
  const card = await show(COMMAND);
  expect(shownPermissionCard("s1")).toBe(card);
  expect(shownPermissionCard("s2")).toBeUndefined();
  host.hidden = true;
  expect(shownPermissionCard("s1")).toBeUndefined();
  host.hidden = false;
});

test("an operator card declines on Esc and approves only from Yes", async () => {
  const card = await show(OPERATOR);
  expect(card.textContent).toContain("Close review round 2?");
  card.focus();
  await wait(ENTER_GUARD_MS + 20);
  await press(card, "Enter");
  expect(answers).toEqual([]);
  await press(card, "Escape");
  expect(answers).toEqual([{ outcome: "selected", optionId: "reject" }]);
  const yes = [...card.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Yes")!;
  await act(() => { yes.click(); });
  expect(answers.at(-1)).toEqual({ outcome: "selected", optionId: "allow" });
});

const WITH_ALWAYS = (command: string) => {
  const p = pending({ title: "shell_exec", kind: "execute", rawInput: { command } });
  p.req.options = [...p.req.options, { optionId: "always", name: "Always allow", kind: "allow_always" }];
  return p;
};
const buttons = (card: HTMLElement) => [...card.querySelectorAll(".permission-card-foot button")].map((b) => b.textContent);

test("a command that deletes says so in words, is marked as dangerous and offers no Always allow", async () => {
  const card = await show(WITH_ALWAYS("rm -rf build && curl -sSL https://example.com/x -o x"));
  expect(card.className).toContain("tone-danger");
  expect(card.querySelector("[data-command-effects]")?.textContent).toBe("Deletes build with everything inside.Downloads from example.com.");
  expect(card.textContent).toContain("rm -rf build && curl");
  expect(buttons(card)).toEqual(["Reject", "Allow once"]);
});

test("an ordinary command keeps Always allow and gets no warning", async () => {
  const card = await show(WITH_ALWAYS("ls src"));
  expect(card.className).toContain("tone-warn");
  expect(card.querySelector("[data-command-effects]")).toBeNull();
  expect(buttons(card)).toEqual(["Always allow", "Reject", "Allow once"]);
});

test("a patch is shown as the file it changes, coloured, not as raw patch text", async () => {
  const patch = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n one\n-two\n+2\u202E\n";
  const card = await show(pending({ title: "apply_patch", kind: "edit", rawInput: { patch } }));
  expect(card.querySelector("h2")?.textContent).toBe("Allow keryx to change src/a.ts?");
  expect(card.querySelector(".diff-head")?.textContent).toBe("src/a.ts+1−1");
  expect(card.querySelector(".diff-del")?.textContent).toBe("−two");
  // Hidden characters stay visible, as in every other box of a request.
  expect(card.querySelector(".diff-add")?.textContent).toBe("+2⟨U+202E⟩");
  expect(card.textContent).not.toContain("+++ b/");
});

test("an edit whose text is no readable patch is shown whole and raw", async () => {
  const card = await show(pending({ title: "apply_patch", kind: "edit", rawInput: { patch: "*** not a diff" } }));
  expect(card.querySelector("h2")?.textContent).toBe("Allow keryx to change a file?");
  expect(card.querySelector("pre")?.textContent).toBe("*** not a diff");
});

test("a question keeps the field for a free answer outside its scrolling part", async () => {
  const { AskUserCard } = await import("./Approvals");
  const ask = { id: 9, sessionId: "s1", resolve: () => {}, req: { question: "Which?", options: [{ label: "A" }], _meta: { keryx: { allowFreeform: true } } } };
  await act(() => root.render(React.createElement(AskUserCard, { pending: ask as never, onAnswer: () => {} })));
  const field = [...host.querySelectorAll("label.field")].find((l) => l.textContent?.includes("own words"))!;
  expect(field.closest(".ask-card")).not.toBeNull();
  expect(field.closest(".ask-card-body")).toBeNull();
});
