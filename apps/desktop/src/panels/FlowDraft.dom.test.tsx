import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { FlowDraftState } from "../platform/commands";
import type { Item } from "../session/reducer";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let FlowDraftActions: typeof import("./FlowDraftActions").FlowDraftActions;
let useFlowDraftPage: typeof import("./useFlowDraftPage").useFlowDraftPage;
let bus: typeof import("./folioBus");

const PAGE = ".keryx/folios/flow-runs.html";

beforeAll(async () => {
  registerDom();
  React = await import("react");
  act = React.act as unknown as typeof act;
  ({ FlowDraftActions } = await import("./FlowDraftActions"));
  ({ useFlowDraftPage } = await import("./useFlowDraftPage"));
  bus = await import("./folioBus");
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});
beforeEach(async () => {
  await act(() => root.render(null));
});

const call = (id: number, over: Partial<Extract<Item, { kind: "tool" }>> = {}): Item => ({
  kind: "tool", id, toolCallId: `c${id}`, title: "flow_draft", toolKind: "edit", status: "completed", content: [], autoApproved: false,
  startedAt: 1, endedAt: 2, rawInput: { draft: "runs", changes: [{ op: "title", text: "Runs" }] }, ...over,
});
function Watch({ items, session = "s1" }: { items: Item[]; session?: string }) {
  useFlowDraftPage(session, items);
  return null;
}
const watch = (items: Item[], session?: string) => act(() => root.render(React.createElement(Watch, { items, ...(session ? { session } : {}) })));

test("the draft's page is told apart from other folios", () => {
  expect(bus.flowDraftOf(PAGE)).toBe("runs");
  for (const path of [null, ".keryx/folios/plan.html", ".keryx/folios/flow-.html", "docs/flow-runs.html"]) expect(bus.flowDraftOf(path)).toBeUndefined();
});

test("the first change opens the page; later ones refresh it only while it is on screen", async () => {
  const requests: string[] = [];
  const stop = bus.onOpenFolioRequest((path) => { requests.push(path); bus.setShownFolio(path); });
  await watch([call(1, { status: "in_progress", endedAt: null })]);
  expect(requests).toEqual([]);
  await watch([call(1)]);
  expect(requests).toEqual([PAGE]);
  await watch([call(1), call(2)]);
  expect(requests).toEqual([PAGE, PAGE]);
  bus.setShownFolio(null);
  await watch([call(1), call(2), call(3)]);
  expect(requests).toHaveLength(2);
  stop();
});

test("a replayed call, a failed one, and one that only read open nothing", async () => {
  const requests: string[] = [];
  const stop = bus.onOpenFolioRequest((path) => requests.push(path));
  await watch([call(1, { endedAt: null }), call(2, { status: "failed" }), call(3, { rawInput: { draft: "runs", look: "cron" } }), call(4, { title: "folio_show" })], "s2");
  expect(requests).toEqual([]);
  stop();
});

const state = (over: Partial<FlowDraftState["readiness"]>, flow?: string): FlowDraftState =>
  ({ ...(flow === undefined ? {} : { flow }), readiness: { ready: false, problems: [], openQuestions: 0, assumptions: 0, ...over } });
const ok = (stdout: string) => ({ ok: true, stdout, stderr: "" });
const button = () => host.querySelector("button");

test("Create flow waits for the draft to be ready, then leads to the flow", async () => {
  let now = state({ problems: ["Q1 is open: When?", "no task is planned"], openQuestions: 1 });
  const ran: string[] = [];
  const opened: string[] = [];
  const run = (async (_cwd: string, _draft: string, action: "state" | "create") => {
    ran.push(action);
    if (action === "create") now = state({ ready: true }, "012-runs");
    return ok(JSON.stringify(now));
  }) as never;
  const mount = (version: string) => act(async () => root.render(React.createElement(FlowDraftActions, { cwd: "/p", draft: "runs", version, onOpenFlow: (dir: string) => opened.push(dir), run })));
  await mount("1");
  expect(host.textContent).toContain("1 open question");
  expect(button()!.disabled).toBe(true);
  now = state({ ready: true });
  await mount("2");
  expect(button()!.disabled).toBe(false);
  await act(async () => button()!.click());
  expect(button()!.textContent).toBe("Open flow 012");
  await act(async () => button()!.click());
  expect(opened).toEqual(["012-runs"]);
  expect(ran.filter((action) => action === "create")).toHaveLength(1);
});

test("a refusal is shown and the button stays; a keryx without drafts shows nothing", async () => {
  const run = (async (_cwd: string, _draft: string, action: "state" | "create") =>
    action === "create" ? { ok: false, stdout: "", stderr: "the freeze gate refused\n" } : ok(JSON.stringify(state({ ready: true })))) as never;
  await act(async () => root.render(React.createElement(FlowDraftActions, { cwd: "/p", draft: "runs", version: "1", run })));
  await act(async () => button()!.click());
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("the freeze gate refused");
  expect(button()!.textContent).toBe("Create flow");

  const old = (async () => ({ ok: false, stdout: "", stderr: "unknown command" })) as never;
  await act(async () => root.render(React.createElement(FlowDraftActions, { cwd: "/p", draft: "other", version: "1", run: old })));
  expect(host.innerHTML).toBe("");
});
