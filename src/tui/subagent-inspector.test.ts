// Flow 162 — subagent inspector modal (AC2, AC4, AC6).
import { expect, test } from "bun:test";
import { MODAL_PANEL_INNER_WIDTH, formatModalFooter } from "./modal-host";
import {
  SUBAGENT_INSPECTOR_FOOTER,
  presentSubagentInspector,
  type OpenModalFn,
} from "./subagent-inspector";
import { SubagentSessionStore } from "./subagent-session";

test("AC2: presentSubagentInspector opens host modal with Work + Meta tabs", () => {
  const store = new SubagentSessionStore();
  store.apply({
    kind: "upsert",
    id: "sub:1",
    label: "review-logic",
    status: "running",
    model: "ollama/fake",
    task: "Review auth",
  });
  const calls: unknown[] = [];
  const openModal: OpenModalFn = (_otui, _chrome, input) => {
    calls.push(input);
    return { close: () => {}, setTab: () => {}, activeTab: () => input.initialTab ?? "work" };
  };
  const handle = presentSubagentInspector(openModal, {}, {}, { store, id: "sub:1" });
  expect(handle).toBeDefined();
  expect(calls).toHaveLength(1);
  const input = calls[0] as { title: string; tabs: { id: string; label: string }[]; initialTab?: string };
  expect(input.title).toContain("review-logic");
  expect(input.tabs.map((t) => t.id)).toEqual(["work", "meta"]);
  expect(input.initialTab).toBe("work");
  expect((input as { footer?: { key: string }[] }).footer?.map((item) => item.key)).toEqual(["←/→", "esc"]);
  expect(formatModalFooter(SUBAGENT_INSPECTOR_FOOTER).length).toBeLessThanOrEqual(MODAL_PANEL_INNER_WIDTH);
});

test("presentSubagentInspector is a no-op for an unknown id", () => {
  const store = new SubagentSessionStore();
  let opened = 0;
  const openModal: OpenModalFn = () => {
    opened += 1;
    return { close: () => {}, setTab: () => {}, activeTab: () => "work" };
  };
  expect(presentSubagentInspector(openModal, {}, {}, { store, id: "missing" })).toBeUndefined();
  expect(opened).toBe(0);
});

test("AC4: store updates after open repaint the Work tab body", () => {
  const store = new SubagentSessionStore();
  store.apply({ kind: "upsert", id: "sub:1", label: "one", status: "running", task: "go" });
  let body: { content: string } | undefined;
  const openModal: OpenModalFn = (_otui, _chrome, input) => {
    const node = { content: "" };
    body = node;
    input.renderTab("work", {
      add: (child: { content: string }) => {
        body = child;
      },
    });
    return { close: () => {}, setTab: () => {}, activeTab: () => "work" };
  };
  presentSubagentInspector(
    openModal,
    { TextRenderable: class { content = ""; constructor(_r: unknown, opts: { content: string }) { this.content = opts.content; } } },
    { renderer: {} },
    { store, id: "sub:1" },
  );
  expect(body?.content).toContain("go");
  store.apply({ kind: "log", id: "sub:1", entry: { kind: "tool", text: "search_code" } });
  expect(body?.content).toContain("search_code");
});

test("review finding: a bulk clear() while the inspector is open repaints the gone-state, not frozen stale content", () => {
  const store = new SubagentSessionStore();
  store.apply({ kind: "upsert", id: "sub:1", label: "one", status: "running", task: "go" });
  let workBody: { content: string } | undefined;
  const openModal: OpenModalFn = (_otui, _chrome, input) => {
    input.renderTab("work", {
      add: (child: { content: string }) => {
        workBody = child;
      },
    });
    return { close: () => {}, setTab: () => {}, activeTab: () => "work" };
  };
  presentSubagentInspector(
    openModal,
    { TextRenderable: class { content = ""; constructor(_r: unknown, opts: { content: string }) { this.content = opts.content; } } },
    { renderer: {} },
    { store, id: "sub:1" },
  );
  expect(workBody?.content).toContain("go");

  // /clear or a new turn wipes the whole sidebar (wildcard id "*") while
  // this inspector is still open on a subagent that no longer exists.
  store.clear();

  expect(workBody?.content).toBe("Subagent is gone.");
});
