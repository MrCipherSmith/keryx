import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "bun:test";
import { validateAgainstSchemaObject } from "../../contracts/validator";
import { toMcpTools } from "../../mcp/metaproject-tools";
import { exceedsSpillThreshold } from "./output-spill";
import type { MetaprojectPort, SkillsResolveContextResult } from "./metaproject-port";
import {
  formatMemory,
  formatTestRelated,
  METAPROJECT_OPERATIONS,
  type MetaprojectOperation,
  toInteractiveTools,
  toToolDefinitions,
} from "./metaproject-operations";

// The frozen operation descriptor schema (src/harness/tool/ -> repo root).
const OPERATION_SCHEMA = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dir,
      "..",
      "..",
      "..",
      "docs",
      "requirements",
      "keryx-metaproject-native",
      "schemas",
      "metaproject-operation.schema.json",
    ),
    "utf8",
  ),
) as Record<string, unknown>;

const EXPECTED_NAMES = [
  "flow_status",
  "graph_affected",
  // AFC (flow 240): `keryx gdgraph find`'s explainable outcome — code, reason,
  // bounded next actions, per-candidate matched/discriminating — was CLI-only
  // until this descriptor existed. See `graph-find-projection.test.ts`.
  "graph_find",
  "graph_path",
  "graph_query",
  "graph_symbol",
  "health_status",
  "memory_search",
  "read_wiki",
  "repomap",
  "search_code",
  "skill_load",
  "skills_catalog",
  "skills_resolve_context",
  "test_related",
  "wiki_ask",
  "wiki_backlinks",
  // AFC (flow 240): the AFC-W04 evidence envelope, whose only caller was its
  // own test. See `wiki-evidence-projection.test.ts`.
  "wiki_evidence",
  "wiki_freshness",
  // Flow 242 (forgetting) lane C / AC5: `keryx wiki sections resolve`'s
  // named-outcome vocabulary (found/tombstoned/pending-tombstone/reoccupied/
  // unknown/registry-unreadable, plus store-unreadable) had no agent or MCP
  // equivalent — this closes that gap. See `metaproject-adapter.test.ts` and
  // `mcp.test.ts` for the store-unreadable proof (a real `chmod`, not a fake).
  "wiki_resolve",
];

interface PortCalls {
  searchCode: unknown[];
  graphAffected: unknown[];
  graphQuery: unknown[];
  memorySearch: unknown[];
  readWiki: unknown[];
  describeContext: unknown[];
}

/** A fake port that records the calls it received and returns canned structured results. */
function recordingPort(): {
  port: MetaprojectPort;
  calls: PortCalls;
} {
  const calls: PortCalls = {
    searchCode: [],
    graphAffected: [],
    graphQuery: [],
    memorySearch: [],
    readWiki: [],
    describeContext: [],
  };
  const port: MetaprojectPort = {
    async searchCode(input) {
      calls.searchCode.push(input);
      return { pattern: input.pattern, output: "rg output", isError: false };
    },
    async graphAffected(input) {
      calls.graphAffected.push(input);
      return {
        target: input.target,
        depth: 1,
        ranked: true,
        affected: [{ id: "src/b.ts", path: "src/b.ts", hop: 1, fanIn: 2 }],
      };
    },
    async graphQuery(input) {
      calls.graphQuery.push(input);
      return { query: input.query, orphans: ["src/orphan.ts"] };
    },
    async memorySearch(input) {
      calls.memorySearch.push(input);
      return {
        query: input.query,
        hits: [{ path: "decisions/x.md", title: "Offline", type: "decision", status: "accepted", score: 0.5 }],
      };
    },
    async readWiki(input) {
      calls.readWiki.push(input);
      return { path: input.path, content: "# Architecture", isError: false };
    },
    async describeContext() {
      calls.describeContext.push({});
      return { root: "/proj", graphNodes: 0, graphEdges: 0, hasWikiIndex: false };
    },
  };
  return { port, calls };
}

// --- AC1: descriptors + schema validation ------------------------------------

test("METAPROJECT_OPERATIONS covers the five metaproject read operations", () => {
  expect(METAPROJECT_OPERATIONS.map((op) => op.name).sort()).toEqual(EXPECTED_NAMES);
  for (const op of METAPROJECT_OPERATIONS) {
    expect(op.risk).toBe("read");
    expect(op.inputSchema.type).toBe("object");
    expect(op.outputSchema.type).toBe("object");
  }
});

test("every descriptor validates against metaproject-operation.schema.json", () => {
  for (const op of METAPROJECT_OPERATIONS) {
    const descriptor = {
      name: op.name,
      module: op.module,
      description: op.description,
      risk: op.risk,
      inputSchema: op.inputSchema,
      outputSchema: op.outputSchema,
    };
    const result = validateAgainstSchemaObject(OPERATION_SCHEMA, descriptor);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  }
});

// --- AC2: toInteractiveTools projection ---------------------------------------

test("toInteractiveTools produces one InteractiveTool per descriptor with matching name + risk read", () => {
  const { port } = recordingPort();
  const tools = toInteractiveTools(METAPROJECT_OPERATIONS, port);
  expect(tools).toHaveLength(METAPROJECT_OPERATIONS.length);
  expect(tools.map((t) => t.definition.name).sort()).toEqual(EXPECTED_NAMES);
  for (const tool of tools) {
    expect(tool.definition.risk).toBe("read");
    expect(tool.definition.inputSchema.type).toBe("object");
  }
});

test("an InteractiveTool invoke delegates to the descriptor's invoke against the fake port", async () => {
  const { port, calls } = recordingPort();
  const tools = toInteractiveTools(METAPROJECT_OPERATIONS, port);

  const affected = tools.find((t) => t.definition.name === "graph_affected");
  const affectedResult = await affected?.invoke({ file: "src/a.ts" });
  expect(calls.graphAffected).toEqual([{ target: "src/a.ts" }]);
  expect(affectedResult?.isError).toBe(false);
  expect(affectedResult?.output).toContain("Blast radius of src/a.ts");

  const query = tools.find((t) => t.definition.name === "graph_query");
  const queryResult = await query?.invoke({ query: "orphans" });
  expect(calls.graphQuery).toEqual([{ query: "orphans" }]);
  expect(queryResult?.output).toContain("src/orphan.ts");

  const wiki = tools.find((t) => t.definition.name === "read_wiki");
  const wikiResult = await wiki?.invoke({ path: "index.md" });
  expect(calls.readWiki).toEqual([{ path: "index.md" }]);
  expect(wikiResult?.output).toContain("# Architecture");
});

test("toInteractiveTools binds a different port per projection", async () => {
  const first = recordingPort();
  const second = recordingPort();
  const firstTools = toInteractiveTools(METAPROJECT_OPERATIONS, first.port);
  const secondTools = toInteractiveTools(METAPROJECT_OPERATIONS, second.port);

  await firstTools.find((t) => t.definition.name === "memory_search")?.invoke({ query: "offline" });
  expect(first.calls.memorySearch).toEqual([{ query: "offline" }]);
  expect(second.calls.memorySearch).toEqual([]);

  await secondTools.find((t) => t.definition.name === "memory_search")?.invoke({ query: "other" });
  expect(second.calls.memorySearch).toEqual([{ query: "other" }]);
});

// --- AC2: toToolDefinitions projection ----------------------------------------

test("toToolDefinitions produces one ToolDefinition per descriptor with matching toolId/risk/schemas", () => {
  const defs = toToolDefinitions(METAPROJECT_OPERATIONS);
  expect(defs).toHaveLength(METAPROJECT_OPERATIONS.length);
  for (const op of METAPROJECT_OPERATIONS) {
    const def = defs.find((d) => d.toolId === `metaproject:${op.name}`);
    expect(def).toBeDefined();
    expect(def?.risk).toBe("read");
    expect(def?.version).toBe("0.1.0");
    expect(def?.schemaVersion).toBe(1);
    expect(def?.inputSchema).toBe(op.inputSchema);
    expect(def?.outputSchema).toBe(op.outputSchema);
    expect(def?.limits.timeoutMs).toBeGreaterThan(0);
    expect(def?.limits.maxOutputBytes).toBeGreaterThan(0);
    expect(def?.limits.concurrencyKey).toBe(`metaproject:${op.name}`);
    expect(def?.replay).toEqual({ deterministic: true, recordedResultSupported: true });
    expect(def?.capabilities).toEqual(["read"]);
  }
});

test("toToolDefinitions is pure — no port and no reference sharing beyond schemas", () => {
  const a = toToolDefinitions(METAPROJECT_OPERATIONS);
  const b = toToolDefinitions(METAPROJECT_OPERATIONS);
  expect(a.map((d) => d.toolId)).toEqual(b.map((d) => d.toolId));
  // Distinct definition objects per call.
  expect(a[0]).not.toBe(b[0]);
});

// --- descriptor invoke edge cases (offline, deterministic) --------------------

test("a descriptor invoke returns an error result for a missing required arg", async () => {
  const { port, calls } = recordingPort();
  const graphAffected = METAPROJECT_OPERATIONS.find(
    (op): op is MetaprojectOperation => op.name === "graph_affected",
  );
  const result = await graphAffected?.invoke(port, {});
  expect(result?.isError).toBe(true);
  expect(calls.graphAffected).toEqual([]); // the port was NOT consulted
});

// --- flow 043: new operations (graph_path / test_related / health_status) ------

function op(name: string): MetaprojectOperation {
  const found = METAPROJECT_OPERATIONS.find((o) => o.name === name);
  if (found === undefined) {
    throw new Error(`operation not found: ${name}`);
  }
  return found;
}

test("new operations return 'unavailable' when the optional port method is absent", async () => {
  const { port } = recordingPort(); // has no graphPath/testRelated/healthStatus
  for (const name of ["graph_path", "test_related", "health_status"]) {
    const result = await op(name).invoke(port, { from: "a", to: "b", file: "a.ts" });
    expect(result.isError).toBe(true);
    expect(result.output).toMatch(/not available/);
  }
});

test("new operations format the structured port result when the method is present", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    graphPath: async ({ from, to }) => ({ from, to, nodes: [from, "mid", to] }),
    testRelated: async ({ file }) => ({ file, tests: ["a.test.ts", "b.test.ts"] }),
    healthStatus: async () => ({
      enabled: true,
      lastRunAt: "2026-07-17",
      gate: "warn",
      sources: [],
      projectScore: 82,
      regressions: 1,
    }),
  };
  const pathResult = await op("graph_path").invoke(port, { from: "a", to: "b" });
  expect(pathResult.isError).toBe(false);
  expect(pathResult.output).toContain("a -> mid -> b");

  const testResult = await op("test_related").invoke(port, { file: "src/x.ts" });
  expect(testResult.output).toContain("a.test.ts");

  const healthResult = await op("health_status").invoke(port, {});
  expect(healthResult.output).toContain("gate: warn");
});

test("toToolDefinitions and MCP-shape names include the new operations", () => {
  const ids = toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId);
  expect(ids).toContain("metaproject:graph_path");
  expect(ids).toContain("metaproject:test_related");
  expect(ids).toContain("metaproject:health_status");
});

// --- flow 044: batch-2 operations (graph_symbol / repomap / wiki_ask) ---------

test("batch-2 operations return 'unavailable' when the optional port method is absent", async () => {
  const { port } = recordingPort(); // has no graphSymbol/repomap/wikiAsk
  for (const name of ["graph_symbol", "repomap", "wiki_ask"]) {
    const result = await op(name).invoke(port, { name: "foo", question: "why", budget: 100 });
    expect(result.isError).toBe(true);
    expect(result.output).toMatch(/not available/);
  }
});

test("batch-2 operations format the structured port result when the method is present", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    graphSymbol: async ({ name }) => ({
      name,
      definitions: [
        { id: "src/a.ts#foo", name: "foo", kind: "function", path: "src/a.ts", startLine: 3, container: null },
      ],
      callers: ["bar (src/b.ts:9)"],
      callees: ["baz (src/c.ts:1)"],
    }),
    repomap: async ({ budget }) => ({
      budget: budget ?? 1000,
      files: [{ path: "src/a.ts", score: 0.1234, symbols: ["function foo()"] }],
      tokens: 42,
      omitted: 2,
    }),
    wikiAsk: async ({ question }) => ({
      question,
      citations: [{ path: "wiki/arch.md", title: "Arch", excerpt: "e", score: 0.5, source: "wiki" }],
      answer: "# Answer\n\nBased on the project's own wiki.",
    }),
  };

  const symbolResult = await op("graph_symbol").invoke(port, { name: "foo" });
  expect(symbolResult.isError).toBe(false);
  expect(symbolResult.output).toContain("foo (function) at src/a.ts:3");
  expect(symbolResult.output).toContain("bar (src/b.ts:9)");

  const repomapResult = await op("repomap").invoke(port, { budget: 500 });
  expect(repomapResult.isError).toBe(false);
  expect(repomapResult.output).toContain("src/a.ts");
  expect(repomapResult.output).toContain("2 omitted");

  const wikiResult = await op("wiki_ask").invoke(port, { question: "why offline" });
  expect(wikiResult.isError).toBe(false);
  expect(wikiResult.output).toContain("# Answer");
});

test("toToolDefinitions includes the batch-2 operation toolIds", () => {
  const ids = toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId);
  expect(ids).toContain("metaproject:graph_symbol");
  expect(ids).toContain("metaproject:repomap");
  expect(ids).toContain("metaproject:wiki_ask");
});

// --- flow 122 (AC3): wiki_backlinks operation --------------------------------

test("wiki_backlinks returns 'unavailable' when the optional port method is absent", async () => {
  const { port } = recordingPort(); // has no wikiBacklinks
  const result = await op("wiki_backlinks").invoke(port, { file: "src/x.ts" });
  expect(result.isError).toBe(true);
  expect(result.output).toMatch(/not available/);
});

test("wiki_backlinks formats the structured port result when the method is present", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    wikiBacklinks: async ({ file }) => ({
      file,
      backlinks: [".metaproject/wiki/architecture/harness.md", ".metaproject/wiki/domain/policy.md"],
    }),
  };
  const result = await op("wiki_backlinks").invoke(port, { file: "src/harness/run/run.ts" });
  expect(result.isError).toBe(false);
  expect(result.output).toContain("Wiki pages referencing src/harness/run/run.ts");
  expect(result.output).toContain(".metaproject/wiki/architecture/harness.md");
});

test("wiki_backlinks is a wiki-module read op present in all three projections (agent/harness/MCP)", () => {
  const descriptor = METAPROJECT_OPERATIONS.find((o) => o.name === "wiki_backlinks");
  expect(descriptor?.module).toBe("wiki");
  expect(descriptor?.risk).toBe("read");

  const { port } = recordingPort();
  const interactive = toInteractiveTools(METAPROJECT_OPERATIONS, port).map((t) => t.definition.name);
  expect(interactive).toContain("wiki_backlinks");

  const harness = toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId);
  expect(harness).toContain("metaproject:wiki_backlinks");

  const mcp = toMcpTools(METAPROJECT_OPERATIONS, () => port).map((t) => t.name);
  expect(mcp).toContain("wiki_backlinks");
});

test("flow_status formats the structured port result when the method is present", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    flowStatus: async ({ id }) => ({
      flows:
        id === undefined
          ? [
              { id: "1", status: "in-progress", title: "Do X", tasksDone: 1, tasksTotal: 3, dir: "1-do-x" },
              { id: "2", status: "done", title: "Do Y", tasksDone: 2, tasksTotal: 2, dir: "2-do-y" },
            ]
          : [{ id, status: "done", title: "Do Y", tasksDone: 2, tasksTotal: 2, dir: "2-do-y" }],
    }),
  };
  const result = await op("flow_status").invoke(port, {});
  expect(result.isError).toBe(false);
  expect(result.output).toContain("Flows (2)");
  expect(result.output).toContain("1 [in-progress] Do X (1/3 tasks)");

  const filtered = await op("flow_status").invoke(port, { id: "2" });
  expect(filtered.output).toContain("Flows (1)");
  expect(filtered.output).toContain("2 [done] Do Y (2/2 tasks)");
});

// `keryx flow list` marks a shared id and the tool did not, so one registry
// produced two answers — and silence here is worst, because the id is unusable
// as a reference everywhere else.
test("flow_status marks a shared id and names the directories, like `keryx flow list`", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    flowStatus: async () => ({
      flows: [
        { id: "265", status: "done", title: "P1", tasksDone: 12, tasksTotal: 12, dir: ".metaproject/flows/265-2026-09-16-p1", duplicateId: true },
        { id: "265", status: "in-progress", title: "Plan toggle", tasksDone: 5, tasksTotal: 5, dir: ".metaproject/flows/265-2026-09-16-read-only-plan-toggle", duplicateId: true },
        { id: "266", status: "done", title: "Unaffected", tasksDone: 1, tasksTotal: 1, dir: ".metaproject/flows/266-2026-09-16-unaffected", duplicateId: false },
      ],
    }),
  };
  const result = await op("flow_status").invoke(port, {});
  expect(result.isError).toBe(false);
  expect(result.output.match(/✗ duplicate id/g)).toHaveLength(2);
  expect(result.output).toContain("265 ✗ duplicate id");
  // A row whose id is unique keeps the old line exactly: no marker, no note.
  expect(result.output).toContain("266 [done] Unaffected (1/1 tasks)");
  expect(result.output).toContain("1 duplicated id(s)");
  // The repair takes a DIRECTORY: `renumber 265` is refused as ambiguous.
  expect(result.output).toContain(".metaproject/flows/265-2026-09-16-read-only-plan-toggle");
  expect(result.output).toContain('keryx flow renumber <dir> --to <free id> --reason "<why>"');
});

test("flow_status adds no collision note when the source reports none", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    flowStatus: async () => ({
      flows: [
        { id: "1", status: "done", title: "Do X", tasksDone: 1, tasksTotal: 1, dir: ".metaproject/flows/1-do-x", duplicateId: false },
      ],
    }),
  };
  const result = await op("flow_status").invoke(port, {});
  expect(result.isError).toBe(false);
  expect(result.output).not.toContain("duplicate");
  expect(result.output).toContain("1 [done] Do X (1/1 tasks)");
});

test("flow_status reports 'not available' when the port omits the method (never throws)", async () => {
  const { port } = recordingPort();
  const result = await op("flow_status").invoke(port, {});
  expect(result.isError).toBe(true);
  expect(result.output).toMatch(/not available/);
});

test("flow_status is a flow-module read op present in all three projections (agent/harness/MCP)", () => {
  const descriptor = METAPROJECT_OPERATIONS.find((o) => o.name === "flow_status");
  expect(descriptor?.module).toBe("flow");
  expect(descriptor?.risk).toBe("read");

  const { port } = recordingPort();
  const interactive = toInteractiveTools(METAPROJECT_OPERATIONS, port).map((t) => t.definition.name);
  expect(interactive).toContain("flow_status");

  const harness = toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId);
  expect(harness).toContain("metaproject:flow_status");

  const mcp = toMcpTools(METAPROJECT_OPERATIONS, () => port).map((t) => t.name);
  expect(mcp).toContain("flow_status");
});

test("a wiki_backlinks result validates against wiki-backlinks-result.schema.json", () => {
  const schema = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dir,
        "..",
        "..",
        "..",
        "docs",
        "requirements",
        "keryx-metaproject-native",
        "schemas",
        "wiki-backlinks-result.schema.json",
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
  const result = { file: "src/harness/run/run.ts", backlinks: [".metaproject/wiki/architecture/harness.md"] };
  const validation = validateAgainstSchemaObject(schema, result);
  expect(validation.errors).toEqual([]);
  expect(validation.valid).toBe(true);
});

// --- skills_catalog / skill_load (docs/requirements/keryx-skills-runtime-tools) ---

test("skills_catalog formats the structured port result when the method is present", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    skillsCatalog: async () => ({
      skills: [
        { name: "flow-orchestrator", path: ".metaproject/skills/gdskills/orchestration/flow-orchestrator/SKILL.md", category: "orchestration", description: "Task Manager orchestrator.", triggers: ["создай фло"], source: "bundled" },
        { name: "gdgraph-router", path: ".metaproject/skills/gdskills/core/gdgraph-router/SKILL.md", category: "core", description: "", source: "bundled" },
      ],
      generatedAt: "2026-08-20T00:00:00.000Z",
    }),
  };
  const result = await op("skills_catalog").invoke(port, {});
  expect(result.isError).toBe(false);
  expect(result.output).toContain("Skills (2)");
  expect(result.output).toContain("flow-orchestrator (orchestration) — Task Manager orchestrator.");
  expect(result.output).toContain("[triggers: создай фло]");
  expect(result.output).toContain("gdgraph-router (core) — (no description)");
});

test("a cut description is announced, and never ends in half a character", async () => {
  const skills = Array.from({ length: 80 }, (_, index) => ({
    name: `house-${index}`,
    path: `.metaproject/project-skills/review/house-${index}/SKILL.md`,
    category: "review",
    // One unit before the pairs: every cut at an even length falls inside one.
    description: `x${"\u{1F600}".repeat(600)}`,
    triggers: ["\u{1F600}".repeat(600)],
    source: "project" as const,
  }));
  const port: MetaprojectPort = { ...recordingPort().port, skillsCatalog: async () => ({ skills, generatedAt: "" }) };
  const { output } = await op("skills_catalog").invoke(port, {});
  expect(output.split("\n")[0]).toMatch(/^Skills \(80\); descriptions and triggers longer than \d+ characters are cut .*skill_load/);
  // A lone surrogate does not survive UTF-8.
  expect(Buffer.from(output, "utf8").toString("utf8")).toBe(output);
  expect(op("skills_catalog").description).toContain("the first line says so");
});

test("skills_catalog keeps every skill and stays under the shell's spill limit when descriptions are long", async () => {
  const entry = (name: string, source: "bundled" | "project", description: string) => ({
    name,
    path: `.metaproject/${source === "bundled" ? "skills/gdskills/orchestration" : "project-skills/review"}/${name}/SKILL.md`,
    category: "review",
    description,
    triggers: Array.from({ length: 30 }, (_, index) => `trigger phrase ${index} of an ordinary length`),
    source,
  });
  const skills = [
    ...Array.from({ length: 76 }, (_, index) => entry(`bundled-skill-${index}`, "bundled", "d".repeat(450))),
    ...Array.from({ length: 20 }, (_, index) => entry(`review-house-${index}`, "project", "p".repeat(1024))),
  ];
  const port: MetaprojectPort = { ...recordingPort().port, skillsCatalog: async () => ({ skills, generatedAt: "" }) };
  const { output } = await op("skills_catalog").invoke(port, {});
  expect(exceedsSpillThreshold(output)).toBe(false);
  for (const skill of skills) {
    expect(output).toContain(`- ${skill.name} (review${skill.source === "project" ? ", project" : ""}) — `);
    expect(output).toContain(skill.path);
  }

  // Nothing is cut while the whole text fits.
  const few = { ...port, skillsCatalog: async () => ({ skills: skills.slice(-3), generatedAt: "" }) };
  const whole = (await op("skills_catalog").invoke(few, {})).output;
  expect(whole).toContain("p".repeat(1024));
  expect(whole.split("\n")[0]).toBe("Skills (3):");
});

test("skills_catalog reports an empty catalog distinctly from 'not available'", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    skillsCatalog: async () => ({ skills: [], generatedAt: "2026-08-20T00:00:00.000Z" }),
  };
  const result = await op("skills_catalog").invoke(port, {});
  expect(result.isError).toBe(false);
  expect(result.output).toContain("No skills found under .metaproject/skills/gdskills/ or .metaproject/project-skills/.");
});

test("skills_catalog reports 'not available' when the port omits the method (never throws)", async () => {
  const { port } = recordingPort();
  const result = await op("skills_catalog").invoke(port, {});
  expect(result.isError).toBe(true);
  expect(result.output).toMatch(/not available/);
});

test("skills_catalog is a gdskills-module read op present in all three projections (agent/harness/MCP)", () => {
  const descriptor = METAPROJECT_OPERATIONS.find((o) => o.name === "skills_catalog");
  expect(descriptor?.module).toBe("gdskills");
  expect(descriptor?.risk).toBe("read");

  const { port } = recordingPort();
  const interactive = toInteractiveTools(METAPROJECT_OPERATIONS, port).map((t) => t.definition.name);
  expect(interactive).toContain("skills_catalog");

  const harness = toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId);
  expect(harness).toContain("metaproject:skills_catalog");

  const mcp = toMcpTools(METAPROJECT_OPERATIONS, () => port).map((t) => t.name);
  expect(mcp).toContain("skills_catalog");
});

test("skill_load returns the content verbatim as output when found", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    loadSkill: async ({ name }) => ({
      name,
      path: ".metaproject/skills/gdskills/orchestration/flow-orchestrator/SKILL.md",
      content: "---\nname: flow-orchestrator\n---\n\n# Flow Orchestrator\n",
      found: true,
    }),
  };
  const result = await op("skill_load").invoke(port, { name: "flow-orchestrator" });
  expect(result.isError).toBe(false);
  expect(result.output).toBe("---\nname: flow-orchestrator\n---\n\n# Flow Orchestrator\n");
});

test("skill_load reports 'no skill found' when found is false (never throws)", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    loadSkill: async ({ name }) => ({ name, path: "", content: "", found: false }),
  };
  const result = await op("skill_load").invoke(port, { name: "does-not-exist" });
  expect(result.isError).toBe(true);
  expect(result.output).toContain("no skill found for 'does-not-exist'");
});

test("skill_load requires a non-empty 'name' input", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    loadSkill: async ({ name }) => ({ name, path: "", content: "", found: false }),
  };
  const result = await op("skill_load").invoke(port, {});
  expect(result.isError).toBe(true);
  expect(result.output).toContain("requires a non-empty 'name'");
});

test("skill_load reports 'not available' when the port omits the method (never throws)", async () => {
  const { port } = recordingPort();
  const result = await op("skill_load").invoke(port, { name: "flow-orchestrator" });
  expect(result.isError).toBe(true);
  expect(result.output).toMatch(/not available/);
});

test("skill_load is a gdskills-module read op present in all three projections (agent/harness/MCP)", () => {
  const descriptor = METAPROJECT_OPERATIONS.find((o) => o.name === "skill_load");
  expect(descriptor?.module).toBe("gdskills");
  expect(descriptor?.risk).toBe("read");

  const { port } = recordingPort();
  const interactive = toInteractiveTools(METAPROJECT_OPERATIONS, port).map((t) => t.definition.name);
  expect(interactive).toContain("skill_load");

  const harness = toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId);
  expect(harness).toContain("metaproject:skill_load");

  const mcp = toMcpTools(METAPROJECT_OPERATIONS, () => port).map((t) => t.name);
  expect(mcp).toContain("skill_load");
});

test("a skills_catalog result validates against skills-catalog-result.schema.json", () => {
  const schema = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dir,
        "..",
        "..",
        "..",
        "docs",
        "requirements",
        "keryx-skills-runtime-tools",
        "schemas",
        "skills-catalog-result.schema.json",
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
  const result = {
    skills: [
      { name: "flow-orchestrator", path: ".metaproject/skills/gdskills/orchestration/flow-orchestrator/SKILL.md", category: "orchestration", description: "Task Manager orchestrator.", source: "bundled" },
    ],
    generatedAt: "2026-08-20T00:00:00.000Z",
  };
  const validation = validateAgainstSchemaObject(schema, result);
  expect(validation.errors).toEqual([]);
  expect(validation.valid).toBe(true);
});

test("a skill_load result validates against skill-load-result.schema.json", () => {
  const schema = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dir,
        "..",
        "..",
        "..",
        "docs",
        "requirements",
        "keryx-skills-runtime-tools",
        "schemas",
        "skill-load-result.schema.json",
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
  const result = { name: "flow-orchestrator", path: ".metaproject/skills/gdskills/orchestration/flow-orchestrator/SKILL.md", content: "# Flow Orchestrator\n", found: true };
  const validation = validateAgainstSchemaObject(schema, result);
  expect(validation.errors).toEqual([]);
  expect(validation.valid).toBe(true);
});

// --- skills_resolve_context (docs/requirements/keryx-project-implementation-rules) ---

const RESOLVED: SkillsResolveContextResult = {
  schema: 1,
  for: "implement",
  files: ["src/a.ts"],
  entries: [
    {
      kind: "rule",
      source: "project",
      path: ".metaproject/rules/project/styling.mdc",
      sha256: "abcdef0123456789abcdef",
      bytes: 100,
      reason: "glob:src/**",
      tier: "must_read",
    },
  ],
  budget: { limitBytes: 131072, usedBytes: 100, exceeded: false, limitSource: "default" },
  warnings: [],
};

test("skills_resolve_context passes the validated input to the port and prints the CLI Markdown", async () => {
  const seen: unknown[] = [];
  const port: MetaprojectPort = {
    ...recordingPort().port,
    skillsResolveContext: async (input) => {
      seen.push(input);
      return RESOLVED;
    },
  };
  const result = await op("skills_resolve_context").invoke(port, {
    files: ["src/a.ts", "", 3],
    for: "implement",
    task_type: "ui_component",
    max_bytes: 4096,
  });
  expect(result.isError).toBe(false);
  expect(seen).toEqual([{ files: ["src/a.ts"], for: "implement", taskType: "ui_component", maxBytes: 4096 }]);
  expect(result.output).toContain("# skills resolve-context (implement)");
  expect(result.output).toContain(".metaproject/rules/project/styling.mdc — project rule, glob:src/**, 100 bytes, sha256 abcdef012345");
});

test("skills_resolve_context passes task_text to the port as taskText and drops a blank one", async () => {
  const seen: unknown[] = [];
  const port: MetaprojectPort = {
    ...recordingPort().port,
    skillsResolveContext: async (input) => {
      seen.push(input);
      return RESOLVED;
    },
  };
  await op("skills_resolve_context").invoke(port, { files: ["src/a.ts"], for: "implement", task_text: "Adjust the theme tokens" });
  await op("skills_resolve_context").invoke(port, { files: ["src/a.ts"], for: "implement", task_text: "   " });
  expect(seen).toEqual([
    { files: ["src/a.ts"], for: "implement", taskText: "Adjust the theme tokens" },
    { files: ["src/a.ts"], for: "implement" },
  ]);
});

test("skills_resolve_context refuses a missing 'files' or a bad 'for' without calling the port", async () => {
  let calls = 0;
  const port: MetaprojectPort = {
    ...recordingPort().port,
    skillsResolveContext: async () => {
      calls += 1;
      return RESOLVED;
    },
  };
  expect((await op("skills_resolve_context").invoke(port, { for: "implement" })).output).toContain("'files'");
  expect((await op("skills_resolve_context").invoke(port, { files: [], for: "implement" })).isError).toBe(true);
  expect((await op("skills_resolve_context").invoke(port, { files: ["a.ts"], for: "deploy" })).output).toContain("implement, test or review");
  expect(calls).toBe(0);
});

test("skills_resolve_context surfaces a port error as an error result, and an absent method as 'not available'", async () => {
  const failing: MetaprojectPort = {
    ...recordingPort().port,
    skillsResolveContext: async () => ({ ...RESOLVED, entries: [], error: "boom" }),
  };
  const failed = await op("skills_resolve_context").invoke(failing, { files: ["a.ts"], for: "test" });
  expect(failed).toEqual({ output: "skills_resolve_context failed: boom", isError: true });

  const missing = await op("skills_resolve_context").invoke(recordingPort().port, { files: ["a.ts"], for: "test" });
  expect(missing.isError).toBe(true);
  expect(missing.output).toMatch(/not available/);
});

test("skills_resolve_context is a gdskills-module read op present in all three projections (agent/harness/MCP)", () => {
  const descriptor = METAPROJECT_OPERATIONS.find((o) => o.name === "skills_resolve_context");
  expect(descriptor?.module).toBe("gdskills");
  expect(descriptor?.risk).toBe("read");

  const { port } = recordingPort();
  expect(toInteractiveTools(METAPROJECT_OPERATIONS, port).map((t) => t.definition.name)).toContain("skills_resolve_context");
  expect(toToolDefinitions(METAPROJECT_OPERATIONS).map((d) => d.toolId)).toContain("metaproject:skills_resolve_context");
  expect(toMcpTools(METAPROJECT_OPERATIONS, () => port).map((t) => t.name)).toContain("skills_resolve_context");
});

test("a skills_resolve_context result validates against the mirrored schema, and the in-code output schema names the same fields", () => {
  const mirrored = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dir,
        "..",
        "..",
        "..",
        "docs",
        "requirements",
        "keryx-project-implementation-rules",
        "schemas",
        "skills-resolve-context-result.schema.json",
      ),
      "utf8",
    ),
  ) as { required: string[]; properties: Record<string, unknown> };
  const validation = validateAgainstSchemaObject(mirrored as Record<string, unknown>, RESOLVED);
  expect(validation.errors).toEqual([]);
  expect(validation.valid).toBe(true);
  expect(validateAgainstSchemaObject(mirrored as Record<string, unknown>, { ...RESOLVED, for: "deploy" }).valid).toBe(false);

  const schema = op("skills_resolve_context").outputSchema as { required: string[]; properties: Record<string, unknown> };
  expect([...schema.required].sort()).toEqual([...mirrored.required].sort());
  expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(mirrored.properties).sort());
});

test("a resolve result with a promoted declared reference and an undeclared list validates against the mirrored schema", () => {
  const mirrored = JSON.parse(
    readFileSync(
      path.join(import.meta.dir, "..", "..", "..", "docs", "requirements", "keryx-project-implementation-rules", "schemas", "skills-resolve-context-result.schema.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;
  const promoted = {
    kind: "contract",
    source: "project",
    path: "docs/STYLING.md",
    sha256: "a".repeat(64),
    bytes: 900,
    reason: "condition:glob:src/**/*.css",
    tier: "must_read",
    description: "Tokens and spacing for every stylesheet.",
    anchor: "Tokens",
    section_bytes: 300,
    condition: { globs: ["src/**/*.css"], keywords: ["styling"] },
  };
  const result = { ...RESOLVED, entries: [...RESOLVED.entries, promoted], undeclared: ["docs/THEMING.md"] };
  expect(validateAgainstSchemaObject(mirrored, result).errors).toEqual([]);
  expect(validateAgainstSchemaObject(mirrored, { ...result, entries: [{ ...promoted, condition: { globs: [] } }] }).valid).toBe(false);
});

// --- F-002 / F-007 (flow 234 review): the memory formatter's rendered text --
// is the thing a model actually reads. Before this, nothing anywhere
// asserted its output, so the boundary could (and did) silently drop every
// provenance field with no test noticing.

test("formatMemory renders version/provenance/author/confirmedBy/caveat for a fully sourced hit", () => {
  const result = formatMemory({
    query: "offline",
    hits: [
      {
        path: "decisions/x.md",
        title: "Offline determinism",
        type: "decision",
        status: "accepted",
        score: 0.75,
        excerpt: "Keep the harness core offline and deterministic.",
        version: "v3",
        provenance: { source: "docs/adr/017.md#L12-20", link: "https://example.com/adr/017" },
        author: "alice",
        confirmedBy: "council:2026-01-09",
        caveat: "superseded once the migration lands",
      },
    ],
  });
  expect(result.isError).toBe(false);
  expect(result.output).toContain("version: v3");
  expect(result.output).toContain("source=docs/adr/017.md#L12-20");
  expect(result.output).toContain("link=https://example.com/adr/017");
  expect(result.output).toContain("author=alice");
  expect(result.output).toContain("confirmedBy=council:2026-01-09");
  expect(result.output).toContain("caveat: superseded once the migration lands");
});

test("formatMemory renders the explicit 'unknown' sentinel for an entry with no captured source, and it reads as distinguishable from a sourced one", () => {
  const sourced = formatMemory({
    query: "x",
    hits: [
      {
        path: "decisions/sourced.md",
        title: "Sourced",
        score: 1,
        version: "v1",
        provenance: { source: "docs/a.md", link: "https://example.com/a" },
        author: "alice",
        confirmedBy: "bob",
        caveat: null,
      },
    ],
  });
  const unsourced = formatMemory({
    query: "x",
    hits: [
      {
        path: "decisions/unsourced.md",
        title: "Unsourced",
        score: 1,
        version: "unknown",
        provenance: { source: "unknown", link: "unknown" },
        author: "unknown",
        confirmedBy: "unknown",
        caveat: null,
      },
    ],
  });
  expect(unsourced.output).toContain("source=unknown");
  expect(unsourced.output).toContain("author=unknown");
  // The two renders must not collapse to the same text — a council-confirmed,
  // sourced entry must read as distinguishable from an unsourced one.
  expect(sourced.output).not.toBe(unsourced.output);
  expect(sourced.output).toContain("source=docs/a.md");
  expect(sourced.output).not.toContain("caveat:"); // null caveat renders no caveat line
});

// --- F-003 (flow 234 review): the related-tests formatter must surface an --
// incomplete testing-context refresh, not a silent empty result.

test("formatTestRelated reports INCOMPLETE before the empty branch, naming the unreadable path", () => {
  const result = formatTestRelated({
    file: "src/locked/a.ts",
    tests: [],
    context: { status: "incomplete", incompleteReasons: ["src/locked: EACCES: permission denied"] },
  });
  expect(result.output).toContain("INCOMPLETE");
  expect(result.output).toContain("src/locked: EACCES: permission denied");
  expect(result.output).toContain("No related tests found for src/locked/a.ts.");
});

test("formatTestRelated renders normally (no INCOMPLETE banner) for a complete context", () => {
  const result = formatTestRelated({
    file: "src/a.ts",
    tests: ["src/a.test.ts"],
    context: { status: "complete", incompleteReasons: [] },
  });
  expect(result.output).not.toContain("INCOMPLETE");
  expect(result.output).toContain("src/a.test.ts");
});

test("skills_catalog marks a project skill in the listed text and leaves a bundled one unmarked", async () => {
  const port: MetaprojectPort = {
    ...recordingPort().port,
    skillsCatalog: async () => ({
      skills: [
        { name: "gdgraph-router", path: ".metaproject/skills/gdskills/core/gdgraph-router/SKILL.md", category: "core", description: "", source: "bundled" },
        { name: "house-style", path: ".metaproject/project-skills/acme/house-style/SKILL.md", category: "acme", description: "House style.", source: "project" },
      ],
      generatedAt: "2026-08-20T00:00:00.000Z",
    }),
  };
  const result = await op("skills_catalog").invoke(port, {});
  expect(result.output).toContain("gdgraph-router (core) — ");
  expect(result.output).toContain("house-style (acme, project) — House style.");
});

test("skills_catalog and skill_load describe project skills", () => {
  expect(METAPROJECT_OPERATIONS.find((o) => o.name === "skills_catalog")?.description).toContain(".metaproject/project-skills/");
  expect(METAPROJECT_OPERATIONS.find((o) => o.name === "skill_load")?.description).toContain("bundled");
});

test("skill_load says an ambiguous name is ambiguous and gives the paths, and the result validates", async () => {
  const paths = [
    ".metaproject/project-skills/acme/house-style/SKILL.md",
    ".metaproject/project-skills/house/house-style/SKILL.md",
  ];
  const loaded = { name: "house-style", path: "", content: "", found: false, ambiguousPaths: paths };
  const port: MetaprojectPort = { ...recordingPort().port, loadSkill: async () => loaded };
  const result = await op("skill_load").invoke(port, { name: "house-style" });
  expect(result.isError).toBe(true);
  expect(result.output).toContain("'house-style' is ambiguous");
  expect(result.output).not.toContain("no skill found");
  for (const skillPath of paths) expect(result.output).toContain(skillPath);

  const schema = JSON.parse(
    readFileSync(
      path.join(import.meta.dir, "../../../docs/requirements/keryx-skills-runtime-tools/schemas/skill-load-result.schema.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;
  expect(validateAgainstSchemaObject(schema, loaded).errors).toEqual([]);
  expect(METAPROJECT_OPERATIONS.find((o) => o.name === "skill_load")?.description).toContain("ambiguous");
});
