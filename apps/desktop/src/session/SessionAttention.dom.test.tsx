import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import { initialState, newConv, reducer, shownView } from "./reducer";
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
  expect(links.map(button => document.getElementById(button.getAttribute("aria-labelledby")!)?.textContent))
    .toEqual(["Reviewer failed · first", "Reviewer failed · second"]);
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

test("rewinding keeps archived children inspectable without presenting the discarded failure as current", async () => {
  const sessionId = "current";
  const old = { ...newConv(sessionId, { replaying: false }), parentTurn: 2, subagents: [agent("obsolete", 2)] };
  let window = reducer({ ...initialState, shownId: sessionId, convs: { [sessionId]: old } }, { t: "loadStart", sessionId });
  window = reducer(window, { t: "updates", updates: [
    { sessionId, at: 1, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Original turn" } } },
    { sessionId, at: 2, update: { sessionUpdate: "tool_call", toolCallId: "call", title: "spawn_subagent", status: "in_progress" } },
    { sessionId, at: 3, update: { sessionUpdate: "tool_call_update", toolCallId: "call", status: "failed",
      rawOutput: "status: timeout\nsubagent retained (sub:1) stopped" } },
  ] });
  window = reducer(window, { t: "loadDone", sessionId, show: true });
  const replay = shownView(window);
  expect(replay.subagents.map(a => a.id)).toContain("obsolete");
  const opened: string[] = [];
  await React.act(() => root.render(<SessionAttention state={replay} permissions={[]} asks={[]} onShowSubagent={id => opened.push(id)} />));
  const failures = host.querySelectorAll("button");
  expect(failures.length).toBe(1);
  await React.act(() => failures[0]!.click());
  expect(opened).toEqual(["sub:1"]);

  window = reducer(window, { t: "userSent", sessionId, text: "Next turn" });
  await React.act(() => root.render(<SessionAttention state={shownView(window)} permissions={[]} asks={[]} onShowSubagent={() => {}} />));
  expect(host.textContent).toContain("Nothing needs attention");
});

test("repeated failures of the same task expose their distinct IDs in the button names", async () => {
  const selected: string[] = [];
  const subagents = [
    { ...agent("attempt-1", 3), task: "Check release" },
    { ...agent("attempt-2", 3), task: "Check release" },
    { ...agent("attempt-3", 3), task: "Review docs" },
  ];
  await React.act(() => root.render(<SessionAttention state={{ ...state, subagents }} permissions={[]} asks={[]}
    onShowSubagent={id => selected.push(id)} />));
  const buttons = [...host.querySelectorAll("button")];
  const names = buttons.map(button => document.getElementById(button.getAttribute("aria-labelledby")!)?.textContent);
  expect(names).toEqual(["Reviewer failed · Check release · attempt-1", "Reviewer failed · Check release · attempt-2", "Reviewer failed · Review docs"]);
  for (const button of buttons) await React.act(() => button.click());
  expect(selected).toEqual(["attempt-1", "attempt-2", "attempt-3"]);
});

test("an agent that stopped with its turn is no failure to look at", async () => {
  await React.act(() => root.render(<SessionAttention
    state={{ ...state, subagents: [{ ...agent("stopped", 3), detail: "interrupted" }] }} permissions={[]} asks={[]} onShowSubagent={() => {}}
  />));
  expect(host.textContent).toContain("Nothing needs attention");
});
