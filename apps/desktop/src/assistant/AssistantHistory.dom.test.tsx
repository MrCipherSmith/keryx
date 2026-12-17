import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantHistoryEntry } from "../platform/assistant";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AssistantHistory: typeof import("./AssistantHistory").AssistantHistory;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AssistantHistory = (await import("./AssistantHistory")).AssistantHistory;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

const entry: AssistantHistoryEntry = {
  id: "a1", at: new Date().toISOString(), project: "keryx", projectPath: "/work/keryx", session: "Fix login", what: "bun test",
  tool: "shell_exec", outcome: "allowed", answeredBy: "you", via: "Telegram", answerText: null, revoked: false,
};

async function mount(load: () => Promise<{ entries: AssistantHistoryEntry[] }>) {
  await React.act(async () => { root.render(null); });
  await React.act(async () => { root.render(<AssistantHistory load={load} />); });
}

test("shows the project, what was asked, the outcome and who answered where", async () => {
  await mount(async () => ({ entries: [entry, { ...entry, id: "a2", outcome: "settled", answeredBy: null, via: "session" }] }));
  const rows = [...host.querySelectorAll("li")].map((row) => row.textContent ?? "");
  expect(rows[0]).toContain("keryx · Fix login");
  expect(rows[0]).toContain("bun test");
  expect(rows[0]).toContain("You, in Telegram");
  expect(rows[0]).toContain("allowed");
  expect(rows[1]).toContain("In the session");
});

test("says when there is nothing yet and when it cannot be read", async () => {
  await mount(async () => ({ entries: [] }));
  expect(host.textContent).toContain("No relayed requests yet.");
  await mount(async () => { throw new Error("The assistant history reader failed."); });
  expect(host.textContent).toContain("The assistant history reader failed.");
});
