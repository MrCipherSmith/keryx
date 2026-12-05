import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import { waitFor } from "./testWait";

let React: typeof import("react");
let root: Root;
let MenuDecision: typeof import("./MenuDecision").MenuDecision;
let ipc: typeof import("@tauri-apps/api/mocks");

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ipc = await import("@tauri-apps/api/mocks");
  ({ MenuDecision } = await import("./MenuDecision"));
  root = (await import("react-dom/client")).createRoot(document.body.appendChild(document.createElement("div")));
});
beforeEach(async () => {
  await React.act(() => root.render(null));
  ipc.clearMocks();
});
afterAll(async () => {
  await React.act(() => root.unmount());
  ipc.clearMocks();
  await unregisterDom();
});

const request = {
  id: "original", reasonStep: false,
  source: "shell", kind: "question", title: "Release", project: "/repo",
  detail: "Which branch?", options: [{ id: "release", label: "Release branch", description: "" }],
  allowFreeform: true,
};

async function open(decision = request) {
  let current: typeof request | null = decision;
  const answers: unknown[] = [];
  let closes = 0;
  let received!: () => void;
  const receipt = new Promise<void>(resolve => { received = resolve; });
  ipc.mockIPC(async (command, args) => {
    switch (command) {
      case "menu_decision_read": return current;
      case "menu_decision_close": closes++; return;
      case "menu_decision_answer": answers.push(args); await receipt; return;
      default: throw new Error(`Unexpected IPC command: ${command}`);
    }
  });
  await React.act(() => root.render(<MenuDecision />));
  return { update: (next: typeof request) => { current = next; }, answers, closes: () => closes, received, expire: () => { current = null; } };
}

function button(text: string) {
  return [...document.querySelectorAll("button")].find(b => b.textContent === text);
}

test("an approval needs a deliberate choice and one submit, and waits for its receipt", async () => {
  const session = await open({
    ...request, source: "serve", kind: "permission", detail: "Write report.md",
    options: [{ id: "allow-once", label: "Allow once", description: "This call only" }], allowFreeform: false,
  });
  const choice = document.querySelector<HTMLInputElement>('input[type="radio"]')!;
  expect(choice.checked).toBe(false);
  expect(button("Send answer")?.disabled).toBe(true);
  await React.act(() => choice.click());
  expect(session.answers).toHaveLength(0);
  const send = button("Send answer")!;
  await React.act(() => { send.click(); send.click(); });
  expect(session.answers).toEqual([{ answer: { kind: "option", choice: "allow-once" } }]);
  expect(button("Sending…")?.disabled).toBe(true);
  expect(document.body.textContent).not.toContain("The session received your answer.");
  await React.act(() => { session.received(); });
  expect(document.querySelector('[role="status"]')?.textContent).toBe("The session received your answer.");
});

test("free text goes to the owner exactly as entered and closing only dismisses", async () => {
  const session = await open();
  await React.act(() => document.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1]!.click());
  expect(button("Send answer")?.disabled).toBe(true);
  const area = document.querySelector("textarea")!;
  const text = "Use release/2.\nKeep both commits.";
  await React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("Send answer")?.disabled).toBe(false);
  await React.act(() => button("Send answer")!.click());
  expect(session.answers).toEqual([{ answer: { kind: "own", text } }]);
  await React.act(() => { session.received(); });
  await React.act(() => button("Close")!.click());
  expect(session.closes()).toBe(1);
  expect(session.answers).toHaveLength(1);
});

test("dismissing a selected but unsent answer leaves it pending in its session", async () => {
  const session = await open();
  await React.act(() => document.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
  await React.act(() => button("Close")!.click());
  expect(session.closes()).toBe(1);
  expect(session.answers).toEqual([]);
});

test("an answer completed elsewhere removes the action even after a local choice", async () => {
  const session = await open();
  await React.act(() => document.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
  session.expire();
  await waitFor(() => document.querySelector('[role="status"]')?.textContent === "This decision is no longer pending.",
    async fn => { await React.act(fn); }, 4000);
  expect(button("Send answer")).toBeUndefined();
  expect(session.answers).toEqual([]);
});

for (const reason of ["Checked both tabs", ""]) {
  test(`a received answer opens its reason in the same dialog and can ${reason ? "send text" : "skip"}`, async () => {
    const session = await open();
    await React.act(() => document.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    await React.act(() => button("Send answer")!.click());
    await React.act(() => session.received());
    session.update({ ...request, id: "original-reason", reasonStep: true, detail: "Why this choice?",
      options: [{ id: "skip", label: "No reason", description: "" }] });
    await waitFor(() => !!button("Skip"), async fn => { await React.act(fn); }, 4000);
    expect(button("Send reason")?.disabled).toBe(true);
    expect(button("Send answer")).toBeUndefined();
    if (reason) {
      const area = document.querySelector("textarea")!;
      await React.act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, reason);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await React.act(() => button(reason ? "Send reason" : "Skip")!.click());
    expect(session.answers).toEqual([
      { answer: { kind: "option", choice: "release" } },
      { reasonStep: true, answer: reason ? { kind: "own", text: reason } : { kind: "option", choice: "skip" } },
    ]);
    expect(session.closes()).toBe(0);
  });
}
