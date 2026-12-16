import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { MetaprojectCatalog, MetaprojectNeighbors, MetaprojectNode } from "../../../../src/integrations/metaproject-explorer-contract";
import { MAX_SIDE_QUESTION_LENGTH } from "../../../../src/acp/side-question-contract";
import type { FileDiff, Settings } from "../platform/commands";
import type { LineComment } from "../session/lineComments";
import type { SideEntry } from "../session/SideQuestionsPanel";
import type { AffectedClient } from "./affected";
import type { ReviewApi, ReviewSlotContext } from "./ReviewMode";
import type { ReviewAsk } from "./ReviewDiff";
import type { BaseRef, CompareBases, CompareChanges } from "./types";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let ReviewMode: typeof import("./ReviewMode").ReviewMode;
let AffectedColumn: typeof import("./AffectedColumn").AffectedColumn;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ ReviewMode } = await import("./ReviewMode"));
  ({ AffectedColumn } = await import("./AffectedColumn"));
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});
beforeEach(async () => {
  await act(() => root.render(null));
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const MERGE_BASE = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const TWO_HUNKS = ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -20,2 +20,2 @@", " c", "-d", "+D"].join("\n");
const diffOf = (path: string): FileDiff => ({ path, status: "M", binary: false, tooLarge: false, text: TWO_HUNKS });
const SETTINGS = { load: async () => ({ changesReview: { layout: "unified", wrap: false, blame: false } }) as unknown as Settings, save: async (next: unknown) => ({ changesReview: next }) as unknown as Settings };
const bases = (suggested: "local" | "branch"): CompareBases => ({
  suggested,
  local: { available: true, changed: 1 },
  branch: { available: true, upstream: "origin/main", ahead: 1, mergeBase: MERGE_BASE },
  pr: { available: false } as unknown as CompareBases["pr"],
});
const apiOf = (suggested: "local" | "branch"): ReviewApi => ({
  bases: async () => bases(suggested),
  changes: async (_cwd, base: BaseRef): Promise<CompareChanges> => ({ base, files: [{ path: "src/a.ts", status: "M", added: 2, removed: 2, binary: false }], truncated: false }),
  fileDiff: async (_cwd, _base, path) => diffOf(path),
  blame: async (_cwd, rev) => ({ rev, lines: {}, timedOut: false }),
  settings: SETTINGS,
});

const flush = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button"));
const buttonText = (text: string) => buttons().find((b) => b.textContent!.trim() === text);

interface Sent { side: string[]; prompt: string[]; comments: LineComment[] }
function askOf(sent: Sent, turnRunning: boolean, sideEntries: readonly SideEntry[] = []): ReviewAsk {
  return {
    turnRunning,
    askSide: (text) => (sent.side.push(text), true),
    sendPrompt: (text) => (sent.prompt.push(text), true),
    sideEntries,
  };
}
function show(sent: Sent, ask: ReviewAsk, suggested: "local" | "branch" = "local", renderAffected?: (ctx: never) => unknown) {
  return act(async () => {
    root.render(React.createElement(ReviewMode, {
      cwd: "/p",
      onClose: () => {},
      api: apiOf(suggested),
      canComment: true,
      onComment: (c: LineComment) => (sent.comments.push(c), true),
      ask,
      diffWidth: 1200,
      ...(renderAffected ? { renderAffected: renderAffected as never } : {}),
    }));
  });
}
const fresh = (): Sent => ({ side: [], prompt: [], comments: [] });

async function selectOldLine2AndType(question: string) {
  await click(host.querySelector<HTMLButtonElement>("[aria-label=\"Comment on old line 2\"]")!);
  const area = host.querySelector<HTMLTextAreaElement>(".changes-comment textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, question);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("AC10: asking while a turn runs sends a side question with the change context and the selected hunk", async () => {
  const sent = fresh();
  await show(sent, askOf(sent, true));
  await flush();
  await selectOldLine2AndType("why was b removed?");
  await click(buttonText("Ask")!);
  await flush();
  expect(sent.prompt).toHaveLength(0);
  expect(sent.side).toHaveLength(1);
  const text = sent.side[0]!;
  expect(text).toContain("why was b removed?");
  expect(text).toContain("Change context:");
  expect(text).toContain("- path: src/a.ts");
  expect(text).toContain("- lines: 2 (old side)");
  expect(text).toContain("excerpt from diff");
  expect(text).toContain("@@ -1,2 +1,2 @@");
  expect(text).toContain("-b");
  expect(text).toContain("+B");
  expect(text).not.toContain("@@ -20,2 +20,2 @@");
});

test("AC10: asking with no turn running starts a new turn, labelled so, without the excerpt", async () => {
  const sent = fresh();
  await show(sent, askOf(sent, false));
  await flush();
  await selectOldLine2AndType("why was b removed?");
  expect(buttonText("Ask (new turn)") === undefined).toBeFalse();
  await click(buttonText("Ask (new turn)")!);
  await flush();
  expect(sent.side).toHaveLength(0);
  expect(sent.prompt).toHaveLength(1);
  expect(sent.prompt[0]).toContain("Change context:");
  expect(sent.prompt[0]).not.toContain("excerpt from diff");
});

test("AC10: a question too long for a side question is disabled with its reason and sends nothing", async () => {
  const sent = fresh();
  await show(sent, askOf(sent, true));
  await flush();
  await selectOldLine2AndType("q".repeat(MAX_SIDE_QUESTION_LENGTH));
  expect(host.querySelector("[data-testid=ask-disabled]")!.textContent).toContain("limited to");
  const ask = buttonText("Ask")!;
  expect(ask.disabled).toBeTrue();
  await click(ask);
  expect(sent.side).toHaveLength(0);
});

test("AC10: \"To comment\" turns the question and its answer into a line comment for the same lines, with the rev rule", async () => {
  const sent = fresh();
  await show(sent, askOf(sent, true), "branch");
  await flush();
  await selectOldLine2AndType("why?");
  await click(buttonText("Ask")!);
  await flush();
  expect(host.querySelector("[data-testid=ask-answer]")!.textContent).toContain("Answering");
  const entry: SideEntry = { id: 1, sessionId: "s", question: sent.side[0]!, status: "answered", text: "because it moved" };
  await show(sent, askOf(sent, true, [entry]), "branch");
  expect(host.querySelector("[data-testid=ask-answer]")!.textContent).toContain("because it moved");
  await click(buttonText("To comment")!);
  expect(sent.comments).toEqual([{ path: "src/a.ts", startLine: 2, endLine: 2, side: "old", text: "Q: why?\nA: because it moved", rev: MERGE_BASE.slice(0, 7) }]);
});

// ---- Affected (AC11) ----
const node = (id: string, path: string): MetaprojectNode => ({ id, kind: "file", title: path, path });
function affectedClient(graph: MetaprojectCatalog["graph"]): AffectedClient {
  return {
    catalog: async () => ({
      schemaVersion: 1, snapshotId: "s", nodes: [], edges: [], truncated: false, graph, graphReason: "3 files changed",
      hasWikiLayer: false, hasSymbolLayer: false, counts: { files: 1, wiki: 0, modules: 0 },
    }) as unknown as MetaprojectCatalog,
    neighbors: async (request): Promise<MetaprojectNeighbors> => {
      const importer = node("file:src/b.ts", "src/b.ts");
      return { schemaVersion: 1, snapshotId: "s", root: request.id, nodes: [node(request.id, "src/a.ts"), importer], edges: [{ from: importer.id, to: request.id, kind: "imports" }], truncated: false };
    },
  };
}
function affectedSlot(opened: string[], extra: { onRebuildGraph?: () => Promise<boolean> } = {}) {
  const client = affectedClient("stale");
  return (ctx: ReviewSlotContext) =>
    React.createElement(AffectedColumn, { ctx, client, onOpenFile: (p: string) => void opened.push(p), ...extra });
}

test("AC11: a stale graph shows its warning; clicking an importer opens that file", async () => {
  const sent = fresh();
  const opened: string[] = [];
  await show(sent, askOf(sent, false), "local", affectedSlot(opened) as never);
  await flush();
  expect(host.querySelector(".affected-warning")!.textContent).toContain("stale");
  const importer = host.querySelector<HTMLButtonElement>(".affected-importers .affected-ref")!;
  expect(importer.textContent).toBe("src/b.ts");
  await click(importer);
  expect(opened).toEqual(["src/b.ts"]);
});

test("AC11: Rebuild graph runs the build only on the click; without a build action it shows the command", async () => {
  const sent = fresh();
  const opened: string[] = [];
  let builds = 0;
  await show(sent, askOf(sent, false), "local", affectedSlot(opened, { onRebuildGraph: async () => (builds++, true) }) as never);
  await flush();
  expect(builds).toBe(0);
  await click(buttonText("Rebuild graph")!);
  await flush();
  expect(builds).toBe(1);

  await act(() => root.render(null));
  await show(sent, askOf(sent, false), "local", affectedSlot(opened) as never);
  await flush();
  await click(buttonText("Rebuild graph")!);
  expect(host.querySelector(".affected-command")!.textContent).toContain("keryx gdgraph build");
});
