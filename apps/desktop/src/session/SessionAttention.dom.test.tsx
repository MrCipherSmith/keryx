import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import { initialState, newConv, shownView } from "./reducer";
import type { Subagent } from "./activity";

let React: typeof import("react");
let root: Root;
let host: HTMLElement;
let SessionAttention: typeof import("./SessionAttention").SessionAttention;
beforeAll(async () => {
  registerDom();
  React = await import("react");
  const { createRoot } = await import("react-dom/client");
  ({ SessionAttention } = await import("./SessionAttention"));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

const state = shownView({
  ...initialState, shownId: "current",
  convs: { current: { ...newConv("current", { replaying: false }), parentTurn: 3 } },
});
const agent = (id: string, turn: number, status = "failed"): Subagent => ({
  id, turn, label: "Reviewer", status, detail: "Provider timed out", entries: [],
});

test("shows pending requests, queued messages and links each current failure to its own Activity detail", async () => {
  const selected: string[] = [];
  await React.act(() => root.render(<SessionAttention
    state={{ ...state, queue: [{ id: 1, text: "Later" }], subagents: [
      agent("old", 2), agent("done", 3, "done"), agent("first", 3), agent("second", 3),
    ] }}
    permissions={[{ id: 1, sessionId: "current", req: { sessionId: "current", toolCall: { toolCallId: "t", title: "Run checks" }, options: [] }, resolve: () => {} }]}
    asks={[{ id: 2, sessionId: "current", req: { sessionId: "current", question: "Which branch?" }, resolve: () => {} }]}
    onShowSubagent={id => selected.push(id)}
  />));
  expect(host.textContent).toContain("Run checks");
  expect(host.textContent).toContain("Which branch?");
  expect(host.textContent).toContain("1 queued message");
  expect(host.textContent).toContain("Provider timed out");
  const links = [...host.querySelectorAll("button")];
  expect(links.length).toBe(2);
  for (const button of links) await React.act(() => button.click());
  expect(selected).toEqual(["first", "second"]);
});

test("an old failure does not need attention in a new turn with no subagents", async () => {
  await React.act(() => root.render(<SessionAttention
    state={{ ...state, subagents: [agent("old", 2)] }} permissions={[]} asks={[]} onShowSubagent={() => {}}
  />));
  expect(host.textContent).toContain("Nothing needs attention");
  expect(host.querySelector("button")).toBeNull();
});
