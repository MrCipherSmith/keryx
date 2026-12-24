import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import type { AffectedOptions, AffectedResult } from "../../gdgraph/affected";
import type { GdgraphService } from "../../gdgraph/service";
import type { GraphData } from "../../gdgraph/types";
import type {
  MemoryEntry,
  MemorySearchInput,
  MemorySearchResult,
  MemoryService,
  ScoredEntry,
} from "../../memory/types";
import type { FlowService } from "../../flow/types";
import type { TestingContext } from "../../testing/types";
import { createMetaprojectAdapter, type MetaprojectAdapterDeps } from "./metaproject-adapter";
import { formatFlowStatus } from "./metaproject-operations";

const CWD = "/proj";

/** Minimal MemoryEntry stub for a ScoredEntry hit. */
function entry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    absolutePath: "/proj/.metaproject/memory/decisions/x.md",
    relativePath: "decisions/x.md",
    type: "decision",
    title: "Offline determinism",
    version: null,
    status: "accepted",
    confidence: "high",
    summary: "Keep the harness core offline and deterministic.",
    details: "",
    tags: [],
    scopes: { module: null, entity: null, files: [], skills: [] },
    created: null,
    updated: null,
    provenance: { source: null, link: null },
    ...overrides,
  };
}

/** Build injectable deps whose factories return fakes and record their calls. */
function fakeDeps(opts: {
  affected?: AffectedResult;
  affectedThrows?: boolean;
  query?: string[] | string[][];
  search?: MemorySearchResult;
}): {
  deps: Partial<MetaprojectAdapterDeps>;
  calls: { affected: Array<[string, string, AffectedOptions | undefined]>; search: MemorySearchInput[] };
} {
  const calls = {
    affected: [] as Array<[string, string, AffectedOptions | undefined]>,
    search: [] as MemorySearchInput[],
  };
  const gdgraph = {
    async build() {
      return { nodes: 0, edges: 0, summaryPath: "" };
    },
    async loadGraph() {
      return { nodes: [], edges: [] };
    },
    async affected(cwd: string, target: string, options?: AffectedOptions) {
      calls.affected.push([cwd, target, options]);
      if (opts.affectedThrows) {
        throw new Error("no graph on disk");
      }
      return (
        opts.affected ?? { target, depth: 1, dependencies: [], dependents: [], ranked: [] }
      );
    },
    async repomap() {
      return { path: "", nodeCount: 0, edgeCount: 0 } as never;
    },
    async query() {
      return opts.query ?? [];
    },
  } satisfies GdgraphService;

  const memory = {
    async create() {
      throw new Error("not used");
    },
    async index() {
      throw new Error("not used");
    },
    async search(input: MemorySearchInput) {
      calls.search.push(input);
      return (
        opts.search ?? {
          schemaVersion: 1,
          query: input.query,
          results: [],
        }
      );
    },
    async writeReport() {
      throw new Error("not used");
    },
    async ingest() {
      throw new Error("not used");
    },
    async supersede() {
      throw new Error("not used");
    },
    async transition() {
      throw new Error("not used");
    },
    async check() {
      throw new Error("not used");
    },
  } satisfies MemoryService;

  return {
    calls,
    deps: {
      createGdgraphService: () => gdgraph,
      createMemoryService: () => memory,
      // Flow 235 T8: every graph-backed result now carries the tri-state
      // freshness the CLI prints. Pinned here so these tests stay hermetic
      // (the real check shells out to git) and assert delegation, not the
      // state of whatever tree they happen to run in.
      checkGraphStaleness: async () => ({ status: "fresh" as const, reasons: [] }),
    },
  };
}

test("graphAffected delegates to the injected gdgraph fake and maps ranked dependents", async () => {
  const { deps, calls } = fakeDeps({
    affected: {
      target: "src/a.ts",
      depth: 2,
      dependencies: [],
      dependents: ["src/b.ts", "src/c.ts"],
      ranked: [
        { path: "src/b.ts", hop: 1, fanIn: 3 },
        { path: "src/c.ts", hop: 2, fanIn: 1 },
      ],
    },
  });
  const port = createMetaprojectAdapter(CWD, deps);
  const result = await port.graphAffected({ target: "src/a.ts" });

  expect(calls.affected).toHaveLength(1);
  expect(calls.affected[0]?.[0]).toBe(CWD);
  expect(calls.affected[0]?.[1]).toBe("src/a.ts");
  expect(calls.affected[0]?.[2]).toEqual({ ranked: true });
  expect(result.target).toBe("src/a.ts");
  expect(result.depth).toBe(2);
  expect(result.affected).toEqual([
    { id: "src/b.ts", path: "src/b.ts", hop: 1, fanIn: 3 },
    { id: "src/c.ts", path: "src/c.ts", hop: 2, fanIn: 1 },
  ]);
});

test("graphAffected returns a structured error result on a service failure (never throws)", async () => {
  const { deps } = fakeDeps({ affectedThrows: true });
  const port = createMetaprojectAdapter(CWD, deps);
  const result = await port.graphAffected({ target: "src/a.ts" });
  expect(result.affected).toEqual([]);
  expect(result.error).toContain("no graph on disk");
});

test("graphQuery delegates to the fake for orphans and cycles", async () => {
  const orphans = createMetaprojectAdapter(CWD, fakeDeps({ query: ["src/x.ts"] }).deps);
  expect(await orphans.graphQuery({ query: "orphans" })).toEqual({
    query: "orphans",
    orphans: ["src/x.ts"],
    staleness: { status: "fresh", reasons: [] },
  });

  const cycles = createMetaprojectAdapter(CWD, fakeDeps({ query: [["a", "b", "a"]] }).deps);
  expect(await cycles.graphQuery({ query: "cycles" })).toEqual({
    query: "cycles",
    cycles: [["a", "b", "a"]],
    staleness: { status: "fresh", reasons: [] },
  });
});

// K-016, found by the arena 2026-09-11: in a project that has never deleted
// anything, every memory_search miss carried the deletion journal's absolute path
// and the full scope caveat, ~700 characters. It was the first place three agents
// learned where on disk they were, the step before each walked out of its tree.
test("a memory_search miss in a project with no deletion trail is one short line, with no path in it", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "keryx-k016-"));
  try {
    const { deps } = fakeDeps({});
    const port = createMetaprojectAdapter(cwd, deps);
    const result = await port.memorySearch({ query: "perf(lint): move import cycles to oxlint" });

    expect(result.hits).toHaveLength(0);
    expect(result.removalTrail?.verdict).toBe("trail-absent");
    expect(result.removalTrail?.summary).not.toContain(cwd);
    expect(result.removalTrail?.summary).not.toContain("journal.jsonl");
    // The bound survives: "no record" is still not "never existed".
    expect(result.removalTrail?.summary).toContain("never existed");
    expect(result.removalTrail?.summary.length ?? 0).toBeLessThan(200);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("memorySearch delegates to the injected memory fake and maps ranked hits", async () => {
  const scored: ScoredEntry = {
    entry: entry(),
    score: 0.75,
    components: { relevance: 1, recency: 0, confidence: 1, status: 1, scope: 0 },
    reason: "match",
  };
  const { deps, calls } = fakeDeps({
    search: { schemaVersion: 1, query: "offline", results: [scored] },
  });
  const port = createMetaprojectAdapter(CWD, deps);
  const result = await port.memorySearch({ query: "offline", module: "harness", limit: 5 });

  expect(calls.search).toHaveLength(1);
  expect(calls.search[0]?.cwd).toBe(CWD);
  expect(calls.search[0]?.query).toBe("offline");
  expect(calls.search[0]?.filters).toMatchObject({ module: "harness", status: "accepted", limit: 5 });
  expect(calls.search[0]?.filters?.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(result.filters).toMatchObject({ module: "harness", status: "accepted" });
  expect(result.hits).toHaveLength(1);
  // T51 finding F-007 (flow 234 review, MAJOR): the OLD assertion here was
  // `toEqual` against the exact six-field object literal below — it failed
  // the moment provenance fields were added, so the F-002 omission read as
  // intentional and the correct fix looked like a regression. Pin the
  // identity fields with `toMatchObject` (which does NOT forbid additional
  // properties) instead of a shape that forbids growth.
  expect(result.hits[0]).toMatchObject({
    path: "decisions/x.md",
    title: "Offline determinism",
    type: "decision",
    status: "accepted",
    score: 0.75,
    excerpt: "Keep the harness core offline and deterministic.",
  });
  // F-002 (flow 234 review, BLOCKER): the provenance fields themselves must
  // be present, and an entry with no captured source must carry the literal
  // "unknown" sentinel rather than being silently omitted or blank.
  expect(result.hits[0]?.version).toBe("unknown");
  expect(result.hits[0]?.provenance).toEqual({ source: "unknown", link: "unknown" });
  expect(result.hits[0]?.author).toBe("unknown");
  expect(result.hits[0]?.confirmedBy).toBe("unknown");
  expect(result.hits[0]?.caveat).toBeNull();
});

test("memorySearch carries a fully provenanced entry through byte-for-byte, distinct from an unsourced one", async () => {
  const scored: ScoredEntry = {
    entry: entry({
      version: "v3",
      provenance: { source: "docs/adr/017.md#L12-20", link: "https://example.com/adr/017" },
      author: "alice",
      confirmedBy: "council:2026-01-09",
      caveat: "superseded once the migration lands",
    }),
    score: 0.9,
    components: { relevance: 1, recency: 0, confidence: 1, status: 1, scope: 0 },
    reason: "match",
  };
  const { deps } = fakeDeps({
    search: { schemaVersion: 1, query: "offline", results: [scored] },
  });
  const port = createMetaprojectAdapter(CWD, deps);
  const result = await port.memorySearch({ query: "offline" });

  expect(result.hits[0]?.version).toBe("v3");
  expect(result.hits[0]?.provenance).toEqual({ source: "docs/adr/017.md#L12-20", link: "https://example.com/adr/017" });
  expect(result.hits[0]?.author).toBe("alice");
  expect(result.hits[0]?.confirmedBy).toBe("council:2026-01-09");
  expect(result.hits[0]?.caveat).toBe("superseded once the migration lands");
});

test("memorySearch validates automatic-recall inputs at the port boundary", async () => {
  const { deps, calls } = fakeDeps({});
  const port = createMetaprojectAdapter(CWD, deps);
  for (const input of [
    { query: "" },
    { query: "x".repeat(4097) },
    { query: "x", status: "unknown" },
    { query: "x", status: "draft" },
    { query: "x", class: "unknown" },
    { query: "x", limit: 0 },
  ]) {
    const result = await port.memorySearch(input);
    expect(result.hits).toEqual([]);
    expect(result.error).toBeDefined();
  }
  expect(calls.search).toEqual([]);
});

test("readWiki rejects a path that escapes the wiki root with a structured error result", async () => {
  // Corrected expectation (T51): the old message interpolated the requested
  // path into the error string. T6's contained-reader hardening replaced it
  // with a constant, leak-safe literal that names no path — the same bar
  // `metaproject-adapter-containment.test.ts`'s `assertSafeWikiError` holds
  // readWiki to elsewhere in this file's own test suite. This is a corrected
  // assertion catching up to that deliberate change, not a weakened one.
  const port = createMetaprojectAdapter(CWD, fakeDeps({}).deps);
  const result = await port.readWiki({ path: "../../etc/passwd" });
  expect(result.isError).toBe(true);
  expect(result.content).toBe("");
  expect(result.error).toContain("wiki path is outside its root");
});

test("readWiki rejects an absolute path escape", async () => {
  const port = createMetaprojectAdapter(CWD, fakeDeps({}).deps);
  const result = await port.readWiki({ path: "/etc/passwd" });
  expect(result.isError).toBe(true);
});

// --- flow 043: new adapter methods -------------------------------------------

/** Minimal complete TestingContext stub for a testRelated fake. */
function testingContext(overrides: Partial<TestingContext> = {}): TestingContext {
  return {
    schemaVersion: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    status: "complete",
    incompleteReasons: [],
    frameworks: [],
    scripts: [],
    configs: [],
    testFiles: [],
    ciFiles: [],
    instructionFiles: [],
    conventions: [],
    recommendations: [],
    ...overrides,
  };
}

test("testRelated delegates to the injected computation + lookup and sorts the results", async () => {
  const calls: Array<{ cwd: string; target: string }> = [];
  const context = testingContext();
  const adapter = createMetaprojectAdapter("/proj", {
    computeTestingContext: async (cwd) => {
      expect(cwd).toBe("/proj");
      return context;
    },
    relatedTestsInContext: async (cwd, ctx, target) => {
      calls.push({ cwd, target });
      expect(ctx).toBe(context);
      return ["b.test.ts", "a.test.ts"];
    },
  });
  const result = await adapter.testRelated?.({ file: "src/a.ts" });
  expect(calls).toEqual([{ cwd: "/proj", target: "src/a.ts" }]);
  expect(result?.tests).toEqual(["a.test.ts", "b.test.ts"]);
  expect(result?.context).toEqual({ status: "complete", incompleteReasons: [] });
  expect(result?.error).toBeUndefined();
});

test("testRelated returns a structured error (never throws) when the computation fails", async () => {
  const adapter = createMetaprojectAdapter("/proj", {
    computeTestingContext: async () => {
      throw new Error("testing boom");
    },
  });
  const result = await adapter.testRelated?.({ file: "src/a.ts" });
  expect(result?.tests).toEqual([]);
  expect(result?.error).toMatch(/testing boom/);
});

// F-003 (flow 234 review, MAJOR) / AC2: an inability to fully refresh the
// testing context must reach this boundary as `incomplete`, not as a
// legitimate-looking empty `tests: []` result indistinguishable from "this
// file genuinely has no related tests".
test("testRelated surfaces an incomplete context refresh instead of a silent empty result", async () => {
  const incompleteContext = testingContext({
    status: "incomplete",
    incompleteReasons: ["src/locked: EACCES: permission denied"],
  });
  const adapter = createMetaprojectAdapter("/proj", {
    computeTestingContext: async () => incompleteContext,
    relatedTestsInContext: async () => [],
  });
  const result = await adapter.testRelated?.({ file: "src/locked/a.ts" });
  expect(result?.tests).toEqual([]);
  expect(result?.context).toEqual({
    status: "incomplete",
    incompleteReasons: ["src/locked: EACCES: permission denied"],
  });
  expect(result?.error).toBeUndefined();
});

// --- flow_status: Task Manager flow listing (read-risk alternative to `shell_exec`ing `keryx flow list`) ---

test("flowStatus delegates to the injected flow service and lists all flows", async () => {
  const fakeFlowService = {
    list: async () => [
      { id: "1", status: "in-progress", title: "Do X", tasksDone: 1, tasksTotal: 3, dir: "1-do-x" },
      { id: "2", status: "done", title: "Do Y", tasksDone: 2, tasksTotal: 2, dir: "2-do-y" },
    ],
  } as unknown as FlowService;
  const adapter = createMetaprojectAdapter("/proj", { createFlowService: () => fakeFlowService });

  const all = await adapter.flowStatus?.({});
  expect(all?.flows).toHaveLength(2);
  expect(all?.error).toBeUndefined();
});

test("flowStatus filters to one flow by id", async () => {
  const fakeFlowService = {
    list: async () => [
      { id: "1", status: "in-progress", title: "Do X", tasksDone: 1, tasksTotal: 3, dir: "1-do-x" },
      { id: "2", status: "done", title: "Do Y", tasksDone: 2, tasksTotal: 2, dir: "2-do-y" },
    ],
  } as unknown as FlowService;
  const adapter = createMetaprojectAdapter("/proj", { createFlowService: () => fakeFlowService });

  const filtered = await adapter.flowStatus?.({ id: "2" });
  expect(filtered?.flows).toEqual([
    { id: "2", status: "done", title: "Do Y", tasksDone: 2, tasksTotal: 2, dir: "2-do-y" },
  ]);
});

test("flow 565: flowStatus carries a closed flow's kind, reason and time, and the tool prints them", async () => {
  const closure = { kind: "landed", reason: "shipped", closedAt: "2026-12-22T10:00:00.000Z" };
  const fakeFlowService = {
    list: async () => [
      { id: "1", status: "closed", title: "Do X", tasksDone: 1, tasksTotal: 3, dir: "1-do-x", closure: { ...closure, operatorWords: "yes", gates: [] } },
      { id: "2", status: "done", title: "Do Y", tasksDone: 2, tasksTotal: 2, dir: "2-do-y" },
    ],
  } as unknown as FlowService;
  const result = await createMetaprojectAdapter("/proj", { createFlowService: () => fakeFlowService }).flowStatus!({});
  expect(result.flows[0]?.closure).toEqual(closure as never);
  expect(result.flows[1]).not.toHaveProperty("closure");
  const lines = formatFlowStatus(result).output.split("\n");
  expect(lines[1]).toBe("  - 1 [closed] Do X (1/3 tasks) closed landed: shipped");
  expect(lines[2]).toBe("  - 2 [done] Do Y (2/2 tasks)");
});

test("flowStatus returns a structured error (never throws) when the service fails", async () => {
  const fakeFlowService = {
    list: async () => {
      throw new Error("flow boom");
    },
  } as unknown as FlowService;
  const adapter = createMetaprojectAdapter("/proj", { createFlowService: () => fakeFlowService });

  const result = await adapter.flowStatus?.({});
  expect(result?.flows).toEqual([]);
  expect(result?.error).toMatch(/flow boom/);
});

// --- flow 044: batch-2 adapter methods (graph_symbol / repomap / wiki_ask) ----

/** A GdgraphService fake whose loadGraph/repomap are injectable per test. */
function graphDeps(overrides: {
  graph?: GraphData;
  loadThrows?: boolean;
  repomapResult?: RepomapServiceResult;
  repomapThrows?: boolean;
}): Partial<MetaprojectAdapterDeps> {
  const gdgraph = {
    async build() {
      return { nodes: 0, edges: 0, summaryPath: "" };
    },
    async loadGraph() {
      if (overrides.loadThrows) {
        throw new Error("no graph on disk");
      }
      return overrides.graph ?? { nodes: [], edges: [] };
    },
    async affected(_cwd: string, target: string) {
      return { target, depth: 1, dependencies: [], dependents: [], ranked: [] };
    },
    async repomap() {
      if (overrides.repomapThrows) {
        throw new Error("repomap boom");
      }
      return (overrides.repomapResult ?? {
        path: "",
        content: "",
        entries: [],
        tokens: 0,
        omitted: 0,
      }) as never;
    },
    async query() {
      return [];
    },
  } satisfies GdgraphService;
  // repomap now flows through the injectable NON-writing `repomapCompute` (flow 046),
  // not the writing gdgraph.repomap service method.
  const repomapCompute = async () => {
    if (overrides.repomapThrows) {
      throw new Error("repomap boom");
    }
    return (overrides.repomapResult ?? {
      path: "",
      content: "",
      entries: [],
      tokens: 0,
      omitted: 0,
    }) as never;
  };
  return { createGdgraphService: () => gdgraph, repomapCompute };
}

type RepomapServiceResult = {
  path: string;
  content: string;
  entries: Array<{ path: string; score: number; symbols: string[] }>;
  tokens: number;
  omitted: number;
};

test("graphSymbol loads the graph and maps querySymbol definitions/callers/callees", async () => {
  const graph: GraphData = {
    nodes: [{ id: "src/a.ts", kind: "file", path: "src/a.ts", language: "typescript" }],
    edges: [],
    symbols: [
      {
        id: "src/a.ts#foo",
        kind: "function",
        path: "src/a.ts",
        name: "foo",
        container: null,
        startLine: 3,
        endLine: 5,
        language: "typescript",
      },
      {
        id: "src/b.ts#bar",
        kind: "function",
        path: "src/b.ts",
        name: "bar",
        container: null,
        startLine: 1,
        endLine: 2,
        language: "typescript",
      },
    ],
    calls: [{ id: "c1", from: "src/b.ts#bar", to: "src/a.ts#foo", kind: "calls", resolved: true }],
  };
  const adapter = createMetaprojectAdapter(CWD, graphDeps({ graph }));
  const result = await adapter.graphSymbol?.({ name: "foo" });
  expect(result?.definitions).toEqual([
    { id: "src/a.ts#foo", name: "foo", kind: "function", path: "src/a.ts", startLine: 3, container: null },
  ]);
  expect(result?.callers).toEqual(["bar (src/b.ts:1)"]);
  expect(result?.callees).toEqual([]);
  expect(result?.error).toBeUndefined();
});

test("graphSymbol returns a structured error (never throws) when the graph load fails", async () => {
  const adapter = createMetaprojectAdapter(CWD, graphDeps({ loadThrows: true }));
  const result = await adapter.graphSymbol?.({ name: "foo" });
  expect(result?.definitions).toEqual([]);
  expect(result?.error).toContain("no graph on disk");
});

test("repomap delegates to the gdgraph facade and maps ranked entries", async () => {
  const adapter = createMetaprojectAdapter(
    CWD,
    graphDeps({
      repomapResult: {
        path: "/proj/.metaproject/data/gdgraph/artifacts/repomap.md",
        content: "# map",
        entries: [{ path: "src/a.ts", score: 0.5, symbols: ["function foo()"] }],
        tokens: 12,
        omitted: 3,
      },
    }),
  );
  const result = await adapter.repomap?.({ budget: 100 });
  expect(result?.budget).toBe(100);
  expect(result?.files).toEqual([{ path: "src/a.ts", score: 0.5, symbols: ["function foo()"] }]);
  expect(result?.tokens).toBe(12);
  expect(result?.omitted).toBe(3);
  expect(result?.error).toBeUndefined();
});

test("repomap returns a structured error (never throws) when the facade fails", async () => {
  const adapter = createMetaprojectAdapter(CWD, graphDeps({ repomapThrows: true }));
  const result = await adapter.repomap?.({ budget: 50 });
  expect(result?.files).toEqual([]);
  expect(result?.budget).toBe(50);
  expect(result?.error).toContain("repomap boom");
});

test("wikiAsk delegates to the injected resolver and maps citations + answer", async () => {
  const adapter = createMetaprojectAdapter(CWD, {
    wikiAsk: async ({ cwd, question }) => {
      expect(cwd).toBe(CWD);
      return {
        question,
        citations: [{ path: "wiki/arch.md", title: "Arch", excerpt: "e", score: 0.5, source: "wiki" }],
        answerMarkdown: "# Answer",
      };
    },
  });
  const result = await adapter.wikiAsk?.({ question: "why offline" });
  expect(result?.question).toBe("why offline");
  expect(result?.citations).toEqual([
    { path: "wiki/arch.md", title: "Arch", excerpt: "e", score: 0.5, source: "wiki" },
  ]);
  expect(result?.answer).toBe("# Answer");
  expect(result?.error).toBeUndefined();
});

test("wikiAsk returns a structured error (never throws) when the resolver fails", async () => {
  const adapter = createMetaprojectAdapter(CWD, {
    wikiAsk: async () => {
      throw new Error("wiki boom");
    },
  });
  const result = await adapter.wikiAsk?.({ question: "q" });
  expect(result?.citations).toEqual([]);
  expect(result?.answer).toBe("");
  expect(result?.error).toMatch(/wiki boom/);
});

// --- flow 122: wikiBacklinks adapter method (MP-5a) ---------------------------

test("wikiBacklinks delegates to the injected wikiPagesForFile facade and sorts the results", async () => {
  const calls: Array<[string, string]> = [];
  const adapter = createMetaprojectAdapter(CWD, {
    wikiPagesForFile: async (cwd, target) => {
      calls.push([cwd, target]);
      return [".metaproject/wiki/domain/policy.md", ".metaproject/wiki/architecture/harness.md"];
    },
  });
  const result = await adapter.wikiBacklinks?.({ file: "src/harness/run/run.ts" });
  expect(calls).toEqual([[CWD, "src/harness/run/run.ts"]]);
  expect(result?.file).toBe("src/harness/run/run.ts");
  expect(result?.backlinks).toEqual([
    ".metaproject/wiki/architecture/harness.md",
    ".metaproject/wiki/domain/policy.md",
  ]);
  expect(result?.error).toBeUndefined();
});

test("wikiBacklinks returns a structured error (never throws) when the facade fails", async () => {
  const adapter = createMetaprojectAdapter(CWD, {
    wikiPagesForFile: async () => {
      throw new Error("backlinks boom");
    },
  });
  const result = await adapter.wikiBacklinks?.({ file: "src/x.ts" });
  expect(result?.backlinks).toEqual([]);
  expect(result?.error).toMatch(/backlinks boom/);
});

// --- skillsCatalog / loadSkill (docs/requirements/keryx-skills-runtime-tools) -----
// Real filesystem, mkdtemp-isolated (matches src/gdskills/install.test.ts's own
// convention for testing real fs walks rather than mocking one).

/** Build a temp project root with a small synthetic .metaproject/skills/gdskills/ tree. */
async function withSkillsFixture(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-skills-catalog-"));
  try {
    const gdskillsRoot = path.join(root, ".metaproject", "skills", "gdskills");

    const flowOrchestratorDir = path.join(gdskillsRoot, "orchestration", "flow-orchestrator");
    await mkdir(flowOrchestratorDir, { recursive: true });
    await writeFile(
      path.join(flowOrchestratorDir, "SKILL.md"),
      '---\nname: flow-orchestrator\ndescription: "Task Manager-aware implementation orchestrator."\ntriggers:\n  - "создай фло"\n  - "create flow"\n---\n\n# Flow Orchestrator\n',
    );
    // A per-assistant variant that must NOT become its own catalog entry.
    await writeFile(
      path.join(flowOrchestratorDir, "SKILL.opencode.md"),
      "---\nname: flow-orchestrator\n---\nopencode-only variant body\n",
    );
    // A non-SKILL.md file in the same directory, to prove loadSkill only ever
    // resolves catalog-discovered paths, never an arbitrary sibling file.
    await writeFile(path.join(flowOrchestratorDir, "orchestrator-prompt.md"), "not a skill file\n");

    const noFrontmatterDir = path.join(gdskillsRoot, "core", "gdgraph-router");
    await mkdir(noFrontmatterDir, { recursive: true });
    await writeFile(path.join(noFrontmatterDir, "SKILL.md"), "no frontmatter here, just a plain body\n");

    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("skillsCatalog discovers every skill, excluding per-assistant SKILL.*.md variants", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.skillsCatalog?.({});
    expect(result?.skills).toHaveLength(2);

    const byName = new Map(result?.skills.map((s) => [s.name, s]));
    const flowOrchestrator = byName.get("flow-orchestrator");
    expect(flowOrchestrator?.category).toBe("orchestration");
    expect(flowOrchestrator?.path).toBe(path.join(".metaproject", "skills", "gdskills", "orchestration", "flow-orchestrator", "SKILL.md"));
    expect(flowOrchestrator?.description).toBe("Task Manager-aware implementation orchestrator.");
    expect(flowOrchestrator?.triggers).toEqual(["создай фло", "create flow"]);

    // No entry sourced from the SKILL.opencode.md variant or the sibling non-skill file.
    expect([...byName.keys()].sort()).toEqual(["flow-orchestrator", "gdgraph-router"]);
  });
});

test("skillsCatalog degrades a skill with no/malformed frontmatter instead of failing the whole catalog", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.skillsCatalog?.({});
    const noFrontmatter = result?.skills.find((s) => s.name === "gdgraph-router");
    expect(noFrontmatter?.description).toBe("");
    expect(noFrontmatter?.triggers).toBeUndefined();
  });
});

test("skillsCatalog reads a description written as a YAML block scalar, not its indicator", async () => {
  // Regression: the frontmatter parse read only the `description:` line, so a
  // block scalar yielded the indicator itself. 15 bundled skills rendered in
  // the catalog with the description "|", and the four that also lack
  // `triggers:` were left with no routing signal at all.
  const root = await mkdtemp(path.join(tmpdir(), "keryx-skills-blockscalar-"));
  try {
    const gdskillsRoot = path.join(root, ".metaproject", "skills", "gdskills");

    const pipeDir = path.join(gdskillsRoot, "review", "review-core-boundaries");
    await mkdir(pipeDir, { recursive: true });
    await writeFile(
      path.join(pipeDir, "SKILL.md"),
      [
        "---",
        "name: review-core-boundaries",
        "description: |",
        "  Use when reviewing shared core/infrastructure module changes for dependency",
        "  direction, feature-boundary leakage, and blast-radius risks.",
        "metadata:",
        '  category: "review"',
        "---",
        "",
        "# Review: Core Boundaries",
        "",
      ].join("\n"),
    );

    // A folded scalar with a chomping indicator, and triggers after it — the
    // block must end at `triggers:`, not swallow it.
    const foldedDir = path.join(gdskillsRoot, "review", "review-flow-graph");
    await mkdir(foldedDir, { recursive: true });
    await writeFile(
      path.join(foldedDir, "SKILL.md"),
      [
        "---",
        "name: review-flow-graph",
        "description: >-",
        "  Use when reviewing generic ReactFlow or graph-surface abstraction changes.",
        "triggers:",
        '  - "review flow graph"',
        "---",
        "",
        "# Review: Flow Graph",
        "",
      ].join("\n"),
    );

    // A plain scalar, to prove the common path is untouched.
    const plainDir = path.join(gdskillsRoot, "review", "review-logic");
    await mkdir(plainDir, { recursive: true });
    await writeFile(
      path.join(plainDir, "SKILL.md"),
      '---\nname: review-logic\ndescription: "Use when reviewing code for logic correctness."\n---\n\n# Review: Logic\n',
    );

    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.skillsCatalog?.({});
    const byName = new Map(result?.skills.map((s) => [s.name, s]));

    expect(byName.get("review-core-boundaries")?.description).toBe(
      "Use when reviewing shared core/infrastructure module changes for dependency direction, feature-boundary leakage, and blast-radius risks.",
    );
    expect(byName.get("review-flow-graph")?.description).toBe(
      "Use when reviewing generic ReactFlow or graph-surface abstraction changes.",
    );
    expect(byName.get("review-flow-graph")?.triggers).toEqual(["review flow graph"]);
    expect(byName.get("review-logic")?.description).toBe("Use when reviewing code for logic correctness.");

    // The defect this test exists for: no entry may carry a bare block indicator.
    for (const skill of result?.skills ?? []) {
      expect(skill.description).not.toBe("|");
      expect(skill.description).not.toBe(">-");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("skillsCatalog falls back to catalog.md's one-line summary when a SKILL.md has no description", async () => {
  await withSkillsFixture(async (root) => {
    await mkdir(path.join(root, ".metaproject", "skills"), { recursive: true });
    await writeFile(
      path.join(root, ".metaproject", "skills", "catalog.md"),
      [
        "# Metaproject Skills Catalog",
        "",
        "| Skill | Category | Purpose | Entry |",
        "|---|---|---|---|",
        "| gdgraph-router | core | Route graph questions to gdgraph. | gdskills/core/gdgraph-router/SKILL.md |",
        "",
      ].join("\n"),
    );
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.skillsCatalog?.({});
    const noFrontmatter = result?.skills.find((s) => s.name === "gdgraph-router");
    expect(noFrontmatter?.description).toBe("Route graph questions to gdgraph.");
    // The skill WITH its own frontmatter description is unaffected by catalog.md.
    const flowOrchestrator = result?.skills.find((s) => s.name === "flow-orchestrator");
    expect(flowOrchestrator?.description).toBe("Task Manager-aware implementation orchestrator.");
  });
});

test("skillsCatalog returns an empty list, not an error, when the gdskills root does not exist", async () => {
  const emptyRoot = await mkdtemp(path.join(tmpdir(), "keryx-skills-empty-"));
  try {
    const adapter = createMetaprojectAdapter(emptyRoot);
    const result = await adapter.skillsCatalog?.({});
    expect(result?.skills).toEqual([]);
  } finally {
    await rm(emptyRoot, { recursive: true, force: true });
  }
});

test("skillsCatalog's generatedAt comes from the injected clock, never a bare Date.now call", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root, { now: () => "FIXED-TIMESTAMP" });
    const result = await adapter.skillsCatalog?.({});
    expect(result?.generatedAt).toBe("FIXED-TIMESTAMP");
  });
});

test("loadSkill by bare name returns byte-identical content to the real file", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.loadSkill?.({ name: "flow-orchestrator" });
    expect(result?.found).toBe(true);
    expect(result?.path).toBe(path.join(".metaproject", "skills", "gdskills", "orchestration", "flow-orchestrator", "SKILL.md"));
    expect(result?.content).toBe(
      '---\nname: flow-orchestrator\ndescription: "Task Manager-aware implementation orchestrator."\ntriggers:\n  - "создай фло"\n  - "create flow"\n---\n\n# Flow Orchestrator\n',
    );
  });
});

test("loadSkill by exact catalog path returns the same content as by name", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const catalogPath = path.join(".metaproject", "skills", "gdskills", "orchestration", "flow-orchestrator", "SKILL.md");
    const result = await adapter.loadSkill?.({ name: catalogPath });
    expect(result?.found).toBe(true);
    expect(result?.path).toBe(catalogPath);
    expect(result?.content).toContain("# Flow Orchestrator");
  });
});

test("loadSkill returns found:false for an unknown name (never throws)", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.loadSkill?.({ name: "does-not-exist" });
    expect(result?.found).toBe(false);
    expect(result?.path).toBe("");
    expect(result?.content).toBe("");
  });
});

test("loadSkill rejects a path-traversal attempt and never reads outside the gdskills root", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.loadSkill?.({ name: "../../../../../../../../etc/passwd" });
    expect(result?.found).toBe(false);
    expect(result?.content).toBe("");
  });
});

test("loadSkill rejects a real on-disk path that the catalog walk never discovered (not a SKILL.md)", async () => {
  await withSkillsFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    // This file genuinely exists on disk, inside the gdskills root — but it is
    // not a SKILL.md, so the walk never listed it as a catalog entry. loadSkill
    // must refuse it rather than falling back to a bare confine+read.
    const strayPath = path.join(".metaproject", "skills", "gdskills", "orchestration", "flow-orchestrator", "orchestrator-prompt.md");
    const result = await adapter.loadSkill?.({ name: strayPath });
    expect(result?.found).toBe(false);
    expect(result?.content).toBe("");
  });
});

// --- flow 242 (forgetting) lane C: readWiki / memorySearch / wikiResolve ----
// named outcomes (AC3 + AC5). Real filesystem, real `chmod` — a fake catching
// a hand-picked error code would prove nothing about the actual EACCES this
// was measured on.

const SKIP_PERMISSION_TESTS = process.getuid?.() === 0 || process.platform === "win32";

/** Build a temp project root with one real wiki page under architecture/. */
async function withWikiFixture(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-wiki-forgetting-"));
  try {
    const dir = path.join(root, ".metaproject", "wiki", "architecture");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "foo.md"), "<!-- keryx:page id=\"architecture-foo\" v=1 -->\n# Foo\n\nBody.\n", "utf8");
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Register `architecture/foo.md`'s stable page identity in the section registry (mirrors `keryx wiki sections sync`). */
async function syncWikiRegistry(root: string): Promise<void> {
  const { collectPages } = await import("../../wiki/collect");
  const { buildSectionIndex } = await import("../../wiki/section-index");
  const { syncSectionRegistry } = await import("../../wiki/section-tombstone");
  const pages = await collectPages(root);
  const index = buildSectionIndex(
    await Promise.all(pages.map(async (page) => ({ page, content: await Bun.file(page.absolutePath).text() }))),
  );
  const result = await syncSectionRegistry(root, index);
  if (result.status !== "synced") {
    throw new Error(`test setup: sync refused: ${result.reason}`);
  }
}

test("readWiki: a page that never existed reports outcome absent", async () => {
  await withWikiFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.readWiki({ path: "architecture/never-existed.md" });
    expect(result.isError).toBe(true);
    expect(result.outcome).toBe("absent");
  });
});

test("readWiki: a registered page deleted but not yet synced reports outcome pending-tombstone, not absent", async () => {
  await withWikiFixture(async (root) => {
    await syncWikiRegistry(root);
    await rm(path.join(root, ".metaproject", "wiki", "architecture", "foo.md"));
    const adapter = createMetaprojectAdapter(root);
    const result = await adapter.readWiki({ path: "architecture/foo.md" });
    expect(result.isError).toBe(true);
    expect(result.outcome).toBe("pending-tombstone");
  });
});

test("readWiki: a page removed AND synced reports outcome tombstoned, distinct from a page that never existed", async () => {
  await withWikiFixture(async (root) => {
    await syncWikiRegistry(root);
    await rm(path.join(root, ".metaproject", "wiki", "architecture", "foo.md"));
    await syncWikiRegistry(root); // writes the tombstone
    const adapter = createMetaprojectAdapter(root);

    const removed = await adapter.readWiki({ path: "architecture/foo.md" });
    expect(removed.isError).toBe(true);
    expect(removed.outcome).toBe("tombstoned");

    const neverExisted = await adapter.readWiki({ path: "architecture/never-existed.md" });
    expect(neverExisted.isError).toBe(true);
    expect(neverExisted.outcome).toBe("absent");

    // The defect this lane exists to close: these must not be the same string.
    expect(removed.error).not.toBe(neverExisted.error);
  });
});

test("readWiki: a genuinely unreadable wiki store reports outcome store-unreadable, exit-code-equivalent to \"cannot tell\" (real chmod)", async () => {
  if (SKIP_PERMISSION_TESTS) return;
  await withWikiFixture(async (root) => {
    const wikiDir = path.join(root, ".metaproject", "wiki");
    await chmod(wikiDir, 0o000);
    try {
      const adapter = createMetaprojectAdapter(root);
      const result = await adapter.readWiki({ path: "architecture/foo.md" });
      expect(result.isError).toBe(true);
      expect(result.outcome).toBe("store-unreadable");
      expect(result.content).toBe("");
    } finally {
      await chmod(wikiDir, 0o755);
    }
  });
});

test("readWiki: an unreadable PAGE FOLDER (registry elsewhere still readable) is store-unreadable, not absent — isolates the direct stat guard from the registry-unreadable fallback", async () => {
  if (SKIP_PERMISSION_TESTS) return;
  await withWikiFixture(async (root) => {
    await syncWikiRegistry(root); // .sections.json lives at the wiki ROOT, untouched below.
    const archDir = path.join(root, ".metaproject", "wiki", "architecture");
    await chmod(archDir, 0o000);
    try {
      const adapter = createMetaprojectAdapter(root);
      const result = await adapter.readWiki({ path: "architecture/foo.md" });
      expect(result.isError).toBe(true);
      expect(result.outcome).toBe("store-unreadable");
    } finally {
      await chmod(archDir, 0o755);
    }
  });
});

test("memorySearch: a genuinely unreadable memory store reports a distinguishable error and never calls the backing service (real chmod)", async () => {
  if (SKIP_PERMISSION_TESTS) return;
  const root = await mkdtemp(path.join(tmpdir(), "keryx-memory-forgetting-"));
  try {
    const lessonsDir = path.join(root, ".metaproject", "memory", "lessons");
    await mkdir(lessonsDir, { recursive: true });
    await writeFile(path.join(lessonsDir, "kept.md"), "# Kept\nStatus: accepted\n", "utf8");
    await chmod(lessonsDir, 0o000);
    try {
      const { deps, calls } = fakeDeps({});
      const port = createMetaprojectAdapter(root, deps);
      const result = await port.memorySearch({ query: "kept" });
      expect(result.hits).toEqual([]);
      expect(result.error).toBeDefined();
      expect(result.error).toMatch(/memory store could not be read/);
      // Before this fix, the backing service silently swallowed the same
      // EACCES as "no entries" — proving the fix means proving the probe
      // short-circuits BEFORE the (fake, would-have-lied) service is called.
      expect(calls.search).toEqual([]);
    } finally {
      await chmod(lessonsDir, 0o755);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("wikiResolve: matches the SAME kinds `resolveSectionIdentity` (keryx wiki sections resolve) produces — tombstoned vs unknown vs store-unreadable", async () => {
  await withWikiFixture(async (root) => {
    const adapter = createMetaprojectAdapter(root);

    // Never registered at all -> unknown (never existed).
    const neverExisted = await adapter.wikiResolve?.({ ref: "keryx:page/does-not-exist" });
    expect(neverExisted?.resolution.kind).toBe("unknown");

    await syncWikiRegistry(root);
    await rm(path.join(root, ".metaproject", "wiki", "architecture", "foo.md"));
    await syncWikiRegistry(root);

    const removed = await adapter.wikiResolve?.({ ref: "keryx:page/architecture-foo" });
    expect(removed?.resolution.kind).toBe("tombstoned");
  });
});

test("wikiResolve: a genuinely unreadable wiki store reports store-unreadable rather than throwing across the port (real chmod)", async () => {
  if (SKIP_PERMISSION_TESTS) return;
  await withWikiFixture(async (root) => {
    const wikiDir = path.join(root, ".metaproject", "wiki");
    await chmod(wikiDir, 0o000);
    try {
      const adapter = createMetaprojectAdapter(root);
      // Never throws across the port — a read-only MCP-facing operation must
      // return a structured refusal, not a stack trace crossing the transport.
      const result = await adapter.wikiResolve?.({ ref: "keryx:page/architecture-foo" });
      expect(result?.resolution.kind).toBe("store-unreadable");
    } finally {
      await chmod(wikiDir, 0o755);
    }
  });
});

// --- project skills in the catalog (flow 575, AC1) ----------------------------

const BUNDLED_PATH = path.join(".metaproject", "skills", "gdskills", "orchestration", "flow-orchestrator", "SKILL.md");

/** Write one project skill and return its project-relative SKILL.md path. */
async function writeProjectSkill(root: string, moduleName: string, name: string, content: string): Promise<string> {
  const relativeDir = path.join(".metaproject", "project-skills", moduleName, name);
  await mkdir(path.join(root, relativeDir), { recursive: true });
  await writeFile(path.join(root, relativeDir, "SKILL.md"), content);
  return path.join(relativeDir, "SKILL.md");
}

test("skillsCatalog lists a project skill with its module as category and source project", async () => {
  await withSkillsFixture(async (root) => {
    const skillPath = await writeProjectSkill(root, "acme", "house-style", '---\ndescription: "House style."\n---\nbody\n');
    await writeFile(path.join(root, ".metaproject", "project-skills", "overlay.json"), "{}\n");

    const result = await createMetaprojectAdapter(root).skillsCatalog?.({});

    expect(result?.skills.find((s) => s.name === "house-style")).toEqual({
      name: "house-style",
      path: skillPath,
      category: "acme",
      description: "House style.",
      source: "project",
    });
    expect(result?.skills.find((s) => s.name === "flow-orchestrator")?.source).toBe("bundled");
    expect(result?.skills).toHaveLength(3);
  });
});

test("skillsCatalog lists project skills when no bundled tree is installed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-skills-project-only-"));
  try {
    await writeProjectSkill(root, "acme", "house-style", "body\n");
    const result = await createMetaprojectAdapter(root).skillsCatalog?.({});
    expect(result?.skills.map((s) => [s.name, s.source])).toEqual([["house-style", "project"]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("skillsCatalog does not describe a project skill with a catalog.md row of the same name", async () => {
  await withSkillsFixture(async (root) => {
    await writeProjectSkill(root, "acme", "house-style", "no frontmatter\n");
    await writeFile(
      path.join(root, ".metaproject", "skills", "catalog.md"),
      "| house-style | core | A row about something else. | x |\n",
    );
    const result = await createMetaprojectAdapter(root).skillsCatalog?.({});
    expect(result?.skills.find((s) => s.name === "house-style")?.description).toBe("");
  });
});

test("loadSkill loads a project skill by name and by path", async () => {
  await withSkillsFixture(async (root) => {
    const content = '---\ndescription: "House style."\n---\nbody\n';
    const skillPath = await writeProjectSkill(root, "acme", "house-style", content);
    const adapter = createMetaprojectAdapter(root);

    for (const name of ["house-style", skillPath]) {
      expect(await adapter.loadSkill?.({ name })).toEqual({ name, path: skillPath, content, found: true });
    }
  });
});

test("loadSkill resolves a name in both trees to the bundled skill; the project one loads by path", async () => {
  await withSkillsFixture(async (root) => {
    const projectPath = await writeProjectSkill(root, "acme", "flow-orchestrator", "project body\n");
    const adapter = createMetaprojectAdapter(root);

    const byName = await adapter.loadSkill?.({ name: "flow-orchestrator" });
    expect(byName?.path).toBe(BUNDLED_PATH);
    expect(byName?.content).not.toContain("project body");

    const byPath = await adapter.loadSkill?.({ name: projectPath });
    expect(byPath?.content).toBe("project body\n");

    const listed = (await adapter.skillsCatalog?.({}))?.skills.filter((s) => s.name === "flow-orchestrator");
    expect(listed?.map((s) => s.source).sort()).toEqual(["bundled", "project"]);
  });
});

test("loadSkill takes the first of two bundled skills that share a name, a project one or not", async () => {
  await withSkillsFixture(async (root) => {
    for (const category of ["core", "orchestration"]) {
      const directory = path.join(root, ".metaproject/skills/gdskills", category, "shared-name");
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "SKILL.md"), `${category} body\n`);
    }
    await writeProjectSkill(root, "acme", "shared-name", "project body\n");
    expect((await createMetaprojectAdapter(root).loadSkill?.({ name: "shared-name" }))?.content).toBe("core body\n");
  });
});

test("loadSkill refuses a bare name held by several project skills and lists their paths", async () => {
  await withSkillsFixture(async (root) => {
    const first = await writeProjectSkill(root, "acme", "house-style", "acme body\n");
    const second = await writeProjectSkill(root, "house", "house-style", "house body\n");
    const adapter = createMetaprojectAdapter(root);

    expect(await adapter.loadSkill?.({ name: "house-style" })).toEqual({
      name: "house-style",
      path: "",
      content: "",
      found: false,
      ambiguousPaths: [first, second],
    });
    expect((await adapter.loadSkill?.({ name: second }))?.content).toBe("house body\n");
  });
});

test("loadSkill prefers the bundled skill over several project skills of the same name", async () => {
  await withSkillsFixture(async (root) => {
    await writeProjectSkill(root, "acme", "flow-orchestrator", "acme body\n");
    await writeProjectSkill(root, "house", "flow-orchestrator", "house body\n");
    const result = await createMetaprojectAdapter(root).loadSkill?.({ name: "flow-orchestrator" });
    expect(result?.path).toBe(BUNDLED_PATH);
    expect(result?.ambiguousPaths).toBeUndefined();
  });
});
