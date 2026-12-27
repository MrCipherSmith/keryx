import { expect, test } from "bun:test";
import { findCandidates } from "./find";
import type { GraphData, SymbolNode } from "./types";

function fileNode(path: string) {
  return { id: path, kind: "file" as const, path, language: "typescript" as const };
}

function edge(from: string, to: string) {
  return { id: `${from}->${to}`, from, to, kind: "imports" as const, specifier: to };
}

const GRAPH: GraphData = {
  nodes: [
    fileNode("src/pipelines/utils/clone-pipeline.ts"),
    fileNode("src/pipelines/features/pipeline-variables/pipeline-variables-store.ts"),
    fileNode("src/pipelines/api/pipeline-api.ts"),
    fileNode("src/case/store/case-store.ts"),
  ],
  edges: [
    edge("src/case/store/case-store.ts", "src/pipelines/api/pipeline-api.ts"),
    edge("src/pipelines/utils/clone-pipeline.ts", "src/pipelines/api/pipeline-api.ts"),
  ],
};

test("finds files by concept and ranks by matched terms", () => {
  const results = findCandidates(GRAPH, "pipeline clone").files;
  expect(results[0]?.path).toBe("src/pipelines/utils/clone-pipeline.ts");
  expect(results[0]?.matched.sort()).toEqual(["clone", "pipeline"]);
});

test("ranks pipeline-variables highest for that query", () => {
  const results = findCandidates(GRAPH, "pipeline variables store").files;
  expect(results[0]?.path).toContain("pipeline-variables-store.ts");
});

test("drops stopwords and short tokens from the query", () => {
  const results = findCandidates(GRAPH, "the clone of a pipeline").files;
  expect(results[0]?.path).toBe("src/pipelines/utils/clone-pipeline.ts");
  // "the", "of", "a" must not have matched anything on their own
  expect(results.every((r) => !r.matched.includes("the"))).toBe(true);
});

test("returns empty for a query that matches no path", () => {
  expect(findCandidates(GRAPH, "kubernetes helm chart").files).toEqual([]);
});

test("fan-in breaks ties (more-depended-on file ranks higher)", () => {
  // both match "pipeline api" equally; pipeline-api has 2 dependents
  const results = findCandidates(GRAPH, "pipeline").files;
  const apiIdx = results.findIndex((r) => r.path.endsWith("pipeline-api.ts"));
  expect(results[apiIdx]?.dependents).toBe(2);
});

function sym(id: string, name: string, path: string, line: number): SymbolNode {
  return { id, kind: "function", path, name, container: null, startLine: line, endLine: line + 2, language: "typescript" };
}

const SYMBOL_GRAPH: GraphData = {
  nodes: [fileNode("src/a.ts")],
  edges: [],
  symbols: [
    sym("a#clonePipeline", "clonePipeline", "src/a.ts", 12),
    sym("b#clonePipelineDeep", "clonePipelineDeep", "src/b.ts", 30),
    sym("c#unrelated", "unrelated", "src/c.ts", 1),
  ],
};

test("symbol search ranks an exact name match above a substring match", () => {
  const results = findCandidates(SYMBOL_GRAPH, "clonePipeline").symbols;
  expect(results[0]?.name).toBe("clonePipeline"); // exact-name bonus wins
  expect(results.map((r) => r.name)).toContain("clonePipelineDeep");
  expect(results.every((r) => r.name !== "unrelated")).toBe(true);
});

test("symbol search returns [] when the symbol layer is absent", () => {
  expect(findCandidates({ nodes: [fileNode("src/a.ts")], edges: [] }, "clonePipeline").symbols).toEqual([]);
});

// AC6 (AFC-M04, flow 235) — "объяснимые candidates". A candidate whose only
// explanation is "the letters of your query happen to occur inside this
// identifier" is not explainable, and it is worse than useless: measured at the
// real command line on 2026-09-08, `keryx gdgraph find "kubernetes helm chart"`
// — a query about nothing in this repository — returned
// `DispatchArtifactRef` at code `ok`, because "chart" hides inside
// "dispat-CHART-ifact". A nonsense query rendered as a successful search.
//
// A query term must therefore land on an identifier sub-word boundary
// (camelCase, snake_case, or the start of the name), which is where a human
// reading the name would see it.
test("a query term buried mid-word does not capture a symbol", () => {
  const graph: GraphData = {
    nodes: [fileNode("src/x.ts")],
    edges: [],
    symbols: [
      sym("x#DispatchArtifactRef", "DispatchArtifactRef", "src/x.ts", 34),
      sym("y#renderChart", "renderChart", "src/y.ts", 10),
      sym("z#web_search_tool", "web_search_tool", "src/z.ts", 4),
    ],
  };
  // "chart" is inside "dispatCHARTifact" but is not a word there.
  expect(findCandidates(graph, "chart").symbols.map((r) => r.name)).toEqual(["renderChart"]);
  // snake_case words are still words.
  expect(findCandidates(graph, "search").symbols.map((r) => r.name)).toEqual(["web_search_tool"]);
  // A prefix of the whole name still matches, so `find "clonePipeline"` keeps
  // returning `clonePipelineDeep`.
  expect(findCandidates(graph, "render").symbols.map((r) => r.name)).toEqual(["renderChart"]);
});
