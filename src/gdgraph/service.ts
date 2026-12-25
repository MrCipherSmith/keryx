// Canonical in-process gdgraph service facade (specification.md §7; T-B1, M-2).
//
// `createGdgraphService()` is the transport-independent contract Block A's MCP
// Tools wrap (`gdgraph.affected`, etc.) — no new logic lives in `mcp/`. Every
// method is pure over storage + config (no network, no optional dep on the
// default path) and unit-testable without any transport (T-1).

import { buildGraph } from "./build";
import { computeAffected, type AffectedOptions, type AffectedResult } from "./affected";
import { loadGdgraphConfig } from "./config";
import { bunfigPreloadRoots, getCycles, getOrphans, loadGraph } from "./query";
import { writeRepomap, type RepomapOptions, type RepomapResult } from "./repomap";
import type { GraphData } from "./types";

// Re-exported so a client (`commands/gdgraph.ts`) can build the shared
// `--json` report through this facade rather than reaching past it into
// `gdgraph/affected-report.ts` directly (`src/lib/import-policy.ts`'s
// facade rule).
export { buildAffectedReport, type AffectedReport, type AffectedReportOptions } from "./affected-report";

// Flow 353 (P0 W5, AC1): re-exported so `commands/doctor.ts`'s aggregate
// "graph/wiki freshness" check can ask the SAME staleness question
// `commands/gdgraph.ts` already does, through this facade rather than a
// second direct edge into `gdgraph/staleness.ts` (the same facade rule
// `buildAffectedReport` above already follows).
export { checkGraphStaleness, type StalenessCheck, type StalenessStatus } from "./staleness";

// Flow 393: the shared token estimator, re-exported so session code that sizes the
// slate frame goes through this facade instead of a direct edge into
// `gdgraph/repomap.ts`.
export { estimateTokens } from "./repomap";

// Flow 457: the symbol-reach source readers and diff-hunk parser, re-exported so
// `commands/review.ts`'s blast radius reaches them through this facade.
export { gitSourceReader, parseDiffHunks, workingTreeSourceReader } from "./symbol-reach";
/** The review blast radius walks the importers of files a change removes. */
export { withRemovedFiles } from "./build";

export interface GdgraphService {
  build(cwd: string): Promise<{ nodes: number; edges: number; summaryPath: string }>;
  loadGraph(cwd: string): Promise<GraphData>;
  affected(cwd: string, target: string, options?: AffectedOptions): Promise<AffectedResult>;
  repomap(cwd: string, options?: RepomapOptions): Promise<RepomapResult>;
  query(cwd: string, q: "cycles" | "orphans"): Promise<string[] | string[][]>;
}

// AFC-10 (flow 234, phase 2, frozen AC3): "an unknown target differs from
// indexed/no edges." Before this, `affected()` for a target the graph never
// heard of resolved (via `target.ts`'s `resolveGraphTarget`, by contract:
// "Returns the normalized target unchanged when nothing matches") to the
// exact same `{dependencies: [], dependents: [], ranked: []}` shape as a
// target the graph DID index but legitimately has no edges for — a failure
// rendered as an empty success, the same defect class phase 1 closed at
// eight other sites. `target.ts`/`affected.ts` are owned by a concurrent
// agent this task must not edit, so the distinguishing check lives here: the
// facade already loads the graph, so it can cheaply confirm the RESOLVED
// target is a real node before handing back a result callers would
// otherwise read as a legitimate (if boring) answer.
export class UnknownGraphTargetError extends Error {
  constructor(public readonly target: string) {
    super(
      `gdgraph: "${target}" is not a node in the built graph (never indexed, or the ` +
        `path/symbol does not exist) — this is not the same as an indexed target with ` +
        `zero edges. Run \`keryx gdgraph build\` if the file is new, or double-check the path.`,
    );
    this.name = "UnknownGraphTargetError";
  }
}

export function createGdgraphService(): GdgraphService {
  return {
    async build(cwd) {
      return buildGraph(cwd);
    },

    async loadGraph(cwd) {
      return loadGraph(cwd);
    },

    async affected(cwd, target, options = {}) {
      const config = await loadGdgraphConfig(cwd);
      const graph = await loadGraph(cwd);
      const depth = options.depth ?? config.affected.defaultDepth;
      const result = computeAffected(graph, target, { ...options, depth });
      // `result.target` is the RESOLVED target (exact/suffix match), or —
      // per target.ts's own contract — the normalized input unchanged when
      // nothing matched. Membership in the loaded node set is exactly the
      // signal that distinguishes the two.
      const isKnownNode = graph.nodes.some((node) => node.path === result.target);
      if (!isKnownNode) {
        throw new UnknownGraphTargetError(target);
      }
      return result;
    },

    async repomap(cwd, options = {}) {
      const config = await loadGdgraphConfig(cwd);
      const graph = await loadGraph(cwd);
      return writeRepomap(cwd, graph, config, options);
    },

    async query(cwd, q) {
      const graph = await loadGraph(cwd);
      if (q === "cycles") {
        return getCycles(graph);
      }
      // A-8 (flow 356): same roots as `commands/gdgraph.ts` — a `bunfig.toml`
      // `preload` entry is a real caller this graph's scan cannot see.
      const roots = await bunfigPreloadRoots(cwd);
      return getOrphans(graph, roots);
    },
  };
}
