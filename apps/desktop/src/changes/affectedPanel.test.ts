import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  MetaprojectCatalog, MetaprojectEdge, MetaprojectNeighbors, MetaprojectNode, MetaprojectRequest,
} from "../../../../src/integrations/metaproject-explorer-contract";
import { AffectedPanel } from "./AffectedPanel";
import {
  CALLERS_CONCURRENCY, MAX_NEIGHBOR_REQUESTS, POOL_RETRY_MS, fileNodeId, loadAffected, loadAffectedCatalog, type AffectedCatalog, type AffectedClient,
} from "./affected";

type Neighbors = Extract<MetaprojectRequest, { action: "neighbors" }>;

const FILE = "src/core.ts";
const fileNode = (path: string): MetaprojectNode => ({ id: fileNodeId(path), kind: "file", title: path, path });
const symbolNode = (name: string, line: number): MetaprojectNode =>
  ({ id: `symbol:${FILE}#${name}`, kind: "symbol", title: name, path: FILE, line });

function projection(root: string, nodes: MetaprojectNode[], edges: MetaprojectEdge[]): MetaprojectNeighbors {
  return { schemaVersion: 1, snapshotId: "s", root, nodes, edges, truncated: false };
}

function catalogOf(overrides: Partial<MetaprojectCatalog> = {}): MetaprojectCatalog {
  return {
    schemaVersion: 1, snapshotId: "s", nodes: [], edges: [], truncated: false, graph: "ready",
    hasWikiLayer: false, hasSymbolLayer: true, counts: { files: 1, wiki: 0, modules: 0 }, ...overrides,
  };
}

/** A graph of `FILE` with its symbols, one importer, and one caller per symbol. */
function fakeClient(symbols: MetaprojectNode[], catalog = catalogOf()): { client: AffectedClient; requests: Neighbors[]; catalogCalls: () => number } {
  const requests: Neighbors[] = [];
  let catalogCalls = 0;
  const client: AffectedClient = {
    catalog: async () => { catalogCalls += 1; return catalog; },
    neighbors: async (request) => {
      requests.push(request);
      if (request.kinds[0] === "imports") {
        const importer = fileNode("src/app.ts");
        return projection(request.id, [fileNode(FILE), importer], [{ from: importer.id, to: request.id, kind: "imports" }]);
      }
      if (request.kinds[0] === "defines") {
        return projection(request.id, [fileNode(FILE), ...symbols],
          symbols.map((symbol) => ({ from: request.id, to: symbol.id, kind: "defines" as const })));
      }
      const caller = { id: `symbol:src/use.ts#use-${request.id}`, kind: "symbol" as const, title: "use", path: "src/use.ts", line: 3 };
      return projection(request.id, [caller], [{ from: caller.id, to: request.id, kind: "calls" }]);
    },
  };
  return { client, requests, catalogCalls: () => catalogCalls };
}

const render = (result: Parameters<typeof AffectedPanel>[0]["result"]) => renderToStaticMarkup(
  createElement(AffectedPanel, { result, onOpenFile: () => undefined, onRebuildGraph: () => undefined }));

test("catalog is read through one call and only reports freshness and the symbol layer", async () => {
  const { client, catalogCalls } = fakeClient([], catalogOf({ graph: "stale", graphReason: "files changed" }));
  expect(await loadAffectedCatalog(client)).toEqual({ graph: "stale", graphReason: "files changed", hasSymbolLayer: true });
  expect(catalogCalls()).toBe(1);
});

test("a stale graph carries a warning and is never presented as current", async () => {
  const { client } = fakeClient([symbolNode("a", 1)]);
  const result = await loadAffected(client, { graph: "stale", graphReason: "3 files changed", hasSymbolLayer: true },
    { path: FILE, changedRanges: [] });
  expect(result.current).toBe(false);
  expect(result.warning).toContain("stale");
  expect(result.warning).toContain("3 files changed");
  const html = render(result);
  expect(html).toContain("affected-warning");
  expect(html).toContain("Rebuild graph");
});

test("a missing graph makes no requests, warns, and offers a rebuild without running it", async () => {
  const { client, requests } = fakeClient([symbolNode("a", 1)]);
  const catalog: AffectedCatalog = { graph: "missing", hasSymbolLayer: false };
  const result = await loadAffected(client, catalog, { path: FILE, changedRanges: [] });
  expect(requests).toHaveLength(0);
  expect(result.current).toBe(false);
  expect(result.warning).toContain("not been built");
  let rebuilds = 0;
  const html = renderToStaticMarkup(createElement(AffectedPanel, {
    result, onOpenFile: () => undefined, onRebuildGraph: () => { rebuilds += 1; },
  }));
  expect(html).toContain("Rebuild graph");
  expect(rebuilds).toBe(0);
});

test("a ready graph has no warning", async () => {
  const { client } = fakeClient([]);
  const result = await loadAffected(client, { graph: "ready", hasSymbolLayer: true }, { path: FILE, changedRanges: [] });
  expect(result.current).toBe(true);
  expect(result.warning).toBeUndefined();
  expect(render(result)).not.toContain("affected-warning");
});

test("without a symbol layer only importers are requested and shown", async () => {
  const { client, requests } = fakeClient([symbolNode("a", 1)], catalogOf({ hasSymbolLayer: false }));
  const result = await loadAffected(client, { graph: "ready", hasSymbolLayer: false }, { path: FILE, changedRanges: [{ start: 1, end: 5 }] });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toEqual({ action: "neighbors", id: fileNodeId(FILE), depth: 1, direction: "incoming", kinds: ["imports"] });
  expect(result.importers.map((item) => item.path)).toEqual(["src/app.ts"]);
  expect(result.symbols).toEqual([]);
  const html = render(result);
  expect(html).toContain("src/app.ts");
  expect(html).toContain("only importers are shown");
});

test("with a symbol layer symbols carry callers and the changed ones come first", async () => {
  const symbols = [symbolNode("early", 5), symbolNode("late", 80), symbolNode("middle", 40)];
  const { client, requests } = fakeClient(symbols);
  const result = await loadAffected(client, { graph: "ready", hasSymbolLayer: true },
    { path: FILE, changedRanges: [{ start: 78, end: 90 }, { start: 40, end: 40 }] });
  expect(result.symbols.map((symbol) => [symbol.title, symbol.changed])).toEqual([
    ["middle", true], ["late", true], ["early", false],
  ]);
  expect(result.symbols.every((symbol) => symbol.callers !== null && symbol.callers.length === 1)).toBe(true);
  expect(requests).toHaveLength(2 + symbols.length);
  expect(requests.filter((request) => request.kinds[0] === "calls").every((request) => request.direction === "incoming")).toBe(true);
  const html = render(result);
  expect(html.indexOf("middle") < html.indexOf("early")).toBeTrue();
  expect(html).toContain("affected-changed-mark");
});

test("a symbol starting on a hunk boundary is changed, one just outside is not", async () => {
  const { client } = fakeClient([symbolNode("edge", 10), symbolNode("outside", 11)]);
  const result = await loadAffected(client, { graph: "ready", hasSymbolLayer: true }, { path: FILE, changedRanges: [{ start: 8, end: 10 }] });
  expect(result.symbols.map((symbol) => [symbol.title, symbol.changed])).toEqual([["edge", true], ["outside", false]]);
});

test("a file with many symbols stays within 20 requests and loads callers only for changed symbols", async () => {
  const symbols = Array.from({ length: 40 }, (_, index) => symbolNode(`fn${String(index).padStart(2, "0")}`, index * 10 + 1));
  const { client, requests } = fakeClient(symbols);
  const result = await loadAffected(client, { graph: "ready", hasSymbolLayer: true },
    { path: FILE, changedRanges: [{ start: 1, end: 1 }, { start: 101, end: 101 }] });
  expect(requests.length).toBeLessThanOrEqual(MAX_NEIGHBOR_REQUESTS);
  expect(result.requests).toBe(requests.length);
  expect(result.callersDeferred).toBe(true);
  const withCallers = result.symbols.filter((symbol) => symbol.callers !== null).map((symbol) => symbol.title);
  expect(withCallers).toEqual(["fn00", "fn10"]);
  expect(result.symbols.slice(0, 2).every((symbol) => symbol.changed)).toBe(true);
  expect(render(result)).toContain("Callers not loaded");
});

test("many changed symbols are capped at the request budget", async () => {
  const symbols = Array.from({ length: 30 }, (_, index) => symbolNode(`fn${index}`, index + 1));
  const { client, requests } = fakeClient(symbols);
  const result = await loadAffected(client, { graph: "ready", hasSymbolLayer: true }, { path: FILE, changedRanges: [{ start: 1, end: 30 }] });
  expect(requests.length).toBe(MAX_NEIGHBOR_REQUESTS);
  expect(result.symbols.filter((symbol) => symbol.callers !== null)).toHaveLength(MAX_NEIGHBOR_REQUESTS - 2);
});

test("callers load through a bounded pool below the host's read pool", async () => {
  const symbols = Array.from({ length: 12 }, (_, i) => symbolNode(`s${i}`, i + 1));
  const { client } = fakeClient(symbols);
  let inFlight = 0;
  let peak = 0;
  const inner = client.neighbors;
  const bounded: AffectedClient = {
    ...client,
    neighbors: async (request) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      try { return await inner(request); } finally { inFlight -= 1; }
    },
  };
  const result = await loadAffected(bounded, { graph: "ready", hasSymbolLayer: true }, { path: FILE, changedRanges: [] });
  expect(peak).toBeLessThanOrEqual(CALLERS_CONCURRENCY);
  expect(peak).toBeLessThan(8);
  expect(result.symbols.every((symbol) => symbol.callers !== null && symbol.callersFailed !== true)).toBe(true);
});

test("a read refused because the host pool is full is retried once", async () => {
  const { client } = fakeClient([symbolNode("a", 1)]);
  const inner = client.neighbors;
  let refused = 0;
  const flaky: AffectedClient = {
    ...client,
    neighbors: async (request) => {
      if (request.kinds[0] === "calls" && refused === 0) {
        refused += 1;
        throw new Error("unavailable: Too many Review reads are running. Retry shortly.");
      }
      return inner(request);
    },
  };
  const result = await loadAffected(flaky, { graph: "ready", hasSymbolLayer: true }, { path: FILE, changedRanges: [] });
  expect(POOL_RETRY_MS).toBeLessThan(1000);
  expect(refused).toBe(1);
  expect(result.symbols[0]!.callersFailed).toBeUndefined();
  expect(result.symbols[0]!.callers).toHaveLength(1);
});

test("a superseded load stops issuing requests", async () => {
  const symbols = Array.from({ length: 10 }, (_, i) => symbolNode(`s${i}`, i + 1));
  const { client, requests } = fakeClient(symbols);
  let stale = false;
  const inner = client.neighbors;
  const watched: AffectedClient = {
    ...client,
    neighbors: async (request) => {
      const r = await inner(request);
      if (request.kinds[0] === "defines") stale = true;
      return r;
    },
  };
  await loadAffected(watched, { graph: "ready", hasSymbolLayer: true }, { path: FILE, changedRanges: [], isStale: () => stale });
  expect(requests.filter((request) => request.kinds[0] === "calls")).toHaveLength(0);
});
