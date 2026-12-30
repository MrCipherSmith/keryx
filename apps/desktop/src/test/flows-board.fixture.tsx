import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";
import type { FlowCard } from "../platform/commands";

registerDom();
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { FlowsBoard } = await import("../flows/FlowsBoard");
const { ToastProvider } = await import("../components/Toasts");
const { useFlows } = await import("../flows/useFlows");

const cwd = "/fixture";
const card: FlowCard = {
  id: "001", idValid: true, dir: "001-first-flow", commandRef: "001-first-flow",
  title: "First flow", status: "initializing", previousStatus: null, blocked: false, owner: null,
  prUrl: "https://github.com/example/repo/pull/42", baseBranch: null, tasksDone: 0, tasksTotal: 0,
  acTotal: 0, acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null,
};
const journal = ["2026-11-30T01:15:00Z", "2026-11-29T22:30:00Z", "2026-11-29T15:00:00Z"]
  .map(at => ({ at, event: "recorded", detail: null }));
let created = false;
let failCreate = true;
mockWindows("flow-board");
mockIPC((command, args) => {
  if (command === "flows_create") {
    assert.deepEqual(args, { cwd, title: card.title });
    if (failCreate) return { ok: false, exitCode: 1, stdout: "", stderr: "Could not write package" };
    created = true;
    return { ok: true, exitCode: 0, stdout: "", stderr: "" };
  }
  if (command === "flows_list") return created ? [card] : [];
  if (command === "flows_get") return { card, journal, tasks: [], criteria: [], docs: {}, signatures: [], completionAttempts: [] };
  return null;
}, { shouldMockEvents: true });

let discussed = 0;
function ProjectFlows() {
  const [filters, setFilters] = React.useState({ query: "", owner: "" });
  return <FlowsBoard cwd={cwd} flows={useFlows(cwd)} filters={filters} onFiltersChange={setFilters}
    linkedSessions={() => []} onWorkOn={() => {}} onOpenSession={() => {}} onDiscuss={() => { discussed += 1; }} />;
}
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
function button(selector: string, scope: ParentNode = host) {
  const element = scope.querySelector<HTMLButtonElement>(selector);
  assert.ok(element, selector + ": " + host.textContent);
  return element;
}
const press = (selector: string) => React.act(async () => { button(selector).click(); });

try {
  await React.act(async () => { root.render(<ToastProvider><ProjectFlows /></ToastProvider>); });
  const deadline = Date.now() + 2000;
  while (!host.querySelector(".empty-actions button") && Date.now() < deadline) {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  await press(".empty-actions .btn-primary");
  assert.equal(discussed, 1, "an empty board offers a discussion first");
  await press(".empty-actions button:last-child");
  const input = host.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, card.title);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(".dialog-foot .btn-primary");
  assert.ok(host.textContent?.includes("Could not write package"));
  assert.equal(input.value, card.title);
  failCreate = false;
  await press(".dialog-foot .btn-primary");
  assert.ok(created);
  assert.ok(!host.querySelector(".empty-actions"));
  await press(".flow-card-main");
  await press("#tab-journal");
  const date = (at: string) => new Date(at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  assert.equal(date(journal[0]!.at), date(journal[1]!.at), "fixture must run in Asia/Muscat");
  assert.deepEqual(Array.from(host.querySelectorAll(".journal-day"), el => el.textContent), [date(journal[0]!.at), date(journal[2]!.at)]);

  let allowCopy = false;
  let clipboard = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { async writeText(value: string) {
    if (!allowCopy) throw Error("denied");
    clipboard = value;
  } } });
  await press(".meta-row .link-btn");
  assert.ok(host.textContent?.includes("Could not copy PR link"));
  assert.ok(!host.textContent?.includes("PR link copied"));
  allowCopy = true;
  await press(".meta-row .link-btn");
  assert.equal(clipboard, card.prUrl!);
  assert.ok(host.textContent?.includes("PR link copied"));
  await press('.sheet-actions button[aria-haspopup="menu"]');
  const commands = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(item => item.textContent?.trim() === "Terminal commands");
  assert.ok(commands, "Terminal commands action");
  await React.act(async () => { commands.click(); });
  allowCopy = false;
  await press(".command-list button");
  assert.ok(host.textContent?.includes("Could not copy command"));
  assert.match(button(".command-list button").getAttribute("aria-label")!, /^Copy:/);
  allowCopy = true;
  await press(".command-list button");
  assert.equal(clipboard, host.querySelector(".command-code")?.textContent!);
  assert.match(button(".command-list button").getAttribute("aria-label")!, /^Copied:/);
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
