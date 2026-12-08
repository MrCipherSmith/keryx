// The Desktop surface of the External Child Channel (spec §8), driven from the dev fixture.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { applySubagentEvent, type Subagent } from "./activity";
import { CHILD_EXTENSIONS, CHILD_PERMISSION, childLog, childRecord, childUpserts, envelope, fakeChildServer, refusal, stoppedUpsert } from "./childChannel.fixture";
import type { SessionMark } from "./reducer";
import type { PermissionOutcome } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let ActivityPanel: typeof import("./ActivityPanel").ActivityPanel;
let SessionSidebar: typeof import("./SessionSidebar").SessionSidebar;
let PermissionDialog: typeof import("./Approvals").PermissionDialog;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ActivityPanel = (await import("./ActivityPanel")).ActivityPanel;
  SessionSidebar = (await import("./SessionSidebar")).SessionSidebar;
  PermissionDialog = (await import("./Approvals")).PermissionDialog;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

interface Call { method: string; params: Record<string, unknown> }
let calls: Call[];
let handler: (method: string, params: Record<string, unknown>) => unknown;
let opened: Array<[string, string, string]>;

beforeEach(async () => {
  await act(() => root.render(null));
  calls = [];
  opened = [];
  handler = fakeChildServer(childRecord(250));
});

const fold = (...events: unknown[]) => events.reduce<readonly Subagent[]>((l, e) => applySubagentEvent(l, e), []);
const click = (el: Element) => act(async () => void (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent!.trim() === label);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

async function renderDetail(subagents: readonly Subagent[], o: { extensions?: string[]; terminal?: boolean } = {}) {
  const api = {
    extensions: o.extensions ?? CHILD_EXTENSIONS,
    request: (async (method: string, params?: unknown) => {
      calls.push({ method, params: params as Record<string, unknown> });
      return handler(method, params as Record<string, unknown>);
    }) as <T>(method: string, params?: unknown) => Promise<T>,
    ...(o.terminal === false ? {} : { continueInTerminal: async (sid: string, runId: string, title: string) => void opened.push([sid, runId, title]) }),
  };
  await act(() =>
    root.render(React.createElement(ActivityPanel, {
      sessionId: "s1", subagents, tasks: [], api, tab: "subagents", onTab: () => {},
      subagentId: subagents[0]!.id, onSubagent: () => {}, onRefreshTasks: () => {},
    })),
  );
}

test("the Subagents tab shows the child's facts, brief, last report as a criteria table, and signals", async () => {
  await renderDetail(fold(...childUpserts()));
  const detail = host.querySelector("[data-subagent-detail='run-1']")!;
  expect(detail.querySelector(".subagent-title")!.textContent).toContain("@claude-1");
  expect(detail.querySelector(".child-tier")!.textContent).toBe("gated");
  const facts = detail.querySelector("[data-child-facts]")!.textContent!;
  for (const part of ["keryx/child/ab12/claude-1", "2 ahead", "Turns2", "$0.42"]) expect(facts).toContain(part);
  expect(detail.querySelector("[data-child-brief]")!.textContent).toContain("Add retry to the fetch helper");
  const rows = Array.from(detail.querySelectorAll(".child-criteria tbody tr")).map((r) => `${r.getAttribute("data-criterion")}:${r.getAttribute("data-status")}`);
  expect(rows).toEqual(["AC1:met", "AC2:not_started", "AC3:partial"]);
  expect(detail.querySelector(".child-report-head")!.textContent).toContain("IN_PROGRESS");
  expect(detail.querySelector("[data-child-signals]")!.textContent).toContain("keryx continued the child by itself.");
  // A managed child has no terminal tab: no "Open terminal".
  expect(detail.querySelector("[data-open-terminal]")).toBeNull();
});

test("an escalated envelope names its reasons; an invalid report shows its errors instead of a table", async () => {
  await renderDetail(fold(...childUpserts(), { kind: "upsert", id: "run-1", envelope: envelope({ turn: 3, escalated: true, reasons: ["needs_context", "no_change"], report: null }) }));
  const detail = host.querySelector("[data-subagent-detail='run-1']")!;
  expect(detail.querySelector("[data-escalated]")!.textContent).toContain("needs context, no change");
  expect(detail.querySelector(".child-report-head")!.textContent).toContain("no valid report");
  expect(detail.querySelector(".child-report .field-error")!.textContent).toContain("/status");
  // No report: the criteria still come from the brief, each "not reported".
  expect(Array.from(detail.querySelectorAll(".child-criteria tbody tr")).map((r) => r.getAttribute("data-status"))).toEqual(["not reported", "not reported", "not reported"]);
});

test("the message box sends _keryx/child_send and says what keryx answered (AC25, client half)", async () => {
  await renderDetail(fold(...childUpserts()));
  const box = host.querySelector("textarea.child-message") as HTMLTextAreaElement;
  expect(button("Send")!.disabled).toBe(true);
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(box, "Skip the 404 case for now");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Send")!);
  await flush();
  expect(calls).toEqual([{ method: "_keryx/child_send", params: { sessionId: "s1", runId: "run-1", text: "Skip the 404 case for now" } }]);
  expect(host.querySelector("[data-child-controls] [role='status']")!.textContent).toBe("Queued at position 1.");
  expect((host.querySelector("textarea.child-message") as HTMLTextAreaElement).value).toBe("");
});

test("a refused send keeps the text and says why", async () => {
  handler = fakeChildServer([], { sendAnswer: { refused: "child-ended" } });
  await renderDetail(fold(...childUpserts()));
  const box = host.querySelector("textarea.child-message") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "hello");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Send")!);
  await flush();
  expect(host.querySelector("[data-child-controls] [role='alert']")!.textContent).toBe("Refused: the child has ended.");
  expect(box.value).toBe("hello");
});

test("stop asks first, then sends _keryx/child_stop", async () => {
  await renderDetail(fold(...childUpserts()));
  await click(button("Stop")!);
  expect(calls).toEqual([]);
  expect(document.body.textContent).toContain("Stop @claude-1?");
  const confirm = Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent === "Stop")!;
  await click(confirm);
  await flush();
  expect(calls).toEqual([{ method: "_keryx/child_stop", params: { sessionId: "s1", runId: "run-1" } }]);
  expect(host.querySelector("[data-child-controls]")!.textContent).toContain("Stopped (stopped).");
});

test("without the extensions there is no message box and no stop", async () => {
  await renderDetail(fold(...childUpserts()), { extensions: [] });
  expect(host.querySelector("[data-child-controls]")).toBeNull();
  expect(host.querySelector("[data-child-older]")).toBeNull();
});

test("older entries load on request from _keryx/child_log, page by page, before the live feed", async () => {
  // The live feed holds the record's last two entries already.
  await renderDetail(fold(...childUpserts(), childLog("run-1", "event 248"), childLog("run-1", "event 249")));
  await click(button("Load older entries")!);
  await flush();
  expect(calls[0]).toEqual({ method: "_keryx/child_log", params: { sessionId: "s1", runId: "run-1", limit: 100 } });
  let seqs = Array.from(host.querySelectorAll("[data-child-older] [data-seq]")).map((e) => Number(e.getAttribute("data-seq")));
  expect(seqs[0]).toBe(150);
  expect(seqs.at(-1)).toBe(247); // 248 and 249 are the live feed's
  await click(button("Load more")!);
  await flush();
  expect(calls[1]!.params.before).toBe(150);
  await click(button("Load more")!);
  await flush();
  seqs = Array.from(host.querySelectorAll("[data-child-older] [data-seq]")).map((e) => Number(e.getAttribute("data-seq")));
  expect(seqs[0]).toBe(0);
  expect(new Set(seqs).size).toBe(seqs.length);
  expect(button("Load more")).toBeUndefined();
  expect(host.querySelector("[data-child-older]")!.textContent).toContain("Start of the record.");
});

test("a stopped child offers Continue in terminal and no controls", async () => {
  await renderDetail(fold(...childUpserts(), stoppedUpsert()));
  expect(host.querySelector("[data-child-controls]")).toBeNull();
  await click(host.querySelector("[data-continue-terminal='run-1']")!);
  await flush();
  expect(opened).toEqual([["s1", "run-1", "@claude-1"]]);
});

test("Continue in terminal is offered only for a stopped child, and only where a terminal can open", async () => {
  await renderDetail(fold(...childUpserts()));
  expect(host.querySelector("[data-continue-terminal]")).toBeNull();
  await act(() => root.render(null));
  await renderDetail(fold(...childUpserts(), stoppedUpsert()), { terminal: false });
  expect(host.querySelector("[data-continue-terminal]")).toBeNull();
});

test("the session tree shows the child's name, tier and branch state", async () => {
  const kids = fold(...childUpserts());
  const mark: SessionMark = { busy: false, waiting: false, held: true, lostReason: null, title: null, running: 0, subagents: kids };
  await act(() =>
    root.render(React.createElement(SessionSidebar, {
      sessions: [{ sessionId: "a", cwd: "/p", title: "Alpha", updatedAt: new Date().toISOString() }],
      marks: { a: mark }, loadingIds: [], currentId: "a", ready: true, canOrganize: true,
      onNew: () => {}, onOpenArchive: () => {}, onShowSubagent: () => {}, onLoad: () => {}, onCollapse: () => {},
      onSetFlags: () => {}, onTrash: async () => true,
    })),
  );
  // An idle child is active but not running: the tree stays folded until opened.
  const toggle = host.querySelector(".session-agents") as HTMLButtonElement;
  if (toggle.getAttribute("aria-expanded") !== "true") await click(toggle);
  const row = host.querySelector("[data-child='claude-1']")!;
  expect(row.querySelector(".session-child-label")!.textContent).toBe("@claude-1");
  expect(row.querySelector(".child-tier")!.textContent).toBe("gated");
  expect(row.querySelector("[data-branch-state]")!.textContent).toBe("2 ahead");
});

test("a child's permission request is shown with the child's name and its own request", async () => {
  const answers: PermissionOutcome[] = [];
  await act(() =>
    root.render(React.createElement(PermissionDialog, {
      pending: { id: 1, sessionId: "s1", req: CHILD_PERMISSION, resolve: () => {} },
      modeId: "trust", queued: 0, onAnswer: (_p, o) => void answers.push(o),
    })),
  );
  expect(document.body.textContent).toContain("Allow @claude-1 to run a command?");
  expect(document.querySelector("[data-child-request='claude-1']")!.textContent).toContain("(claude-cli)");
  // The command shown is the child's request, not the wrapper's fields.
  expect(document.body.textContent).toContain("bun test src/lib/fetch.test.ts");
  expect(document.body.textContent).not.toContain('"child"');
  // keryx marks every child request untrusted; the child's own banner is the one shown.
  expect(document.querySelectorAll(".approval-content .inline-banner")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("untrusted source");
  await act(() => root.render(null));
});

test("a refused stop says keryx's reason, not that a stop was sent", async () => {
  handler = fakeChildServer([], { stopAnswer: refusal("unknown-child", "no child run-1 in this session") });
  await renderDetail(fold(...childUpserts()));
  await click(button("Stop")!);
  await click(Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent === "Stop")!);
  await flush();
  const alert = host.querySelector("[data-child-controls] [role='alert']")!;
  expect(alert.textContent).toBe("Refused: unknown-child: no child run-1 in this session");
  expect(host.querySelector("[data-child-controls]")!.textContent).not.toContain("Stop sent");
});

test("with live entries numbered by keryx, the first page ends where the live feed starts", async () => {
  // The live feed holds lines 248 and 249; their texts need not match the record's for the join to hold.
  await renderDetail(fold(...childUpserts(), childLog("run-1", "Bash: bun test", 248), childLog("run-1", "Bash: ls", 249)));
  await click(button("Load older entries")!);
  await flush();
  expect(calls[0]).toEqual({ method: "_keryx/child_log", params: { sessionId: "s1", runId: "run-1", limit: 100, before: 248 } });
  const seqs = Array.from(host.querySelectorAll("[data-child-older] [data-seq]")).map((e) => Number(e.getAttribute("data-seq")));
  expect(seqs[0]).toBe(148);
  expect(seqs.at(-1)).toBe(247);
});
