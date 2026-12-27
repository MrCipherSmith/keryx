import {
  builtinMetaprojectTools,
  makeKeryxRunner,
} from "../../src/harness/tool/builtin/metaproject-tools";
import type { InteractiveTool } from "../../src/harness/tool/builtin/interactive-tools";
import { createMetaprojectAdapter } from "../../src/harness/tool/metaproject-adapter";

/** The project tools the benchmarks' context-on arm offers; the system instructions name exactly these. */
const CONTEXT_TOOLS: ReadonlySet<string> = new Set(["search_code", "graph_affected", "memory_search"]);

/** The benchmark subset of the metaproject tools, bound to `root`. */
export function benchmarkContextTools(root: string): InteractiveTool[] {
  return builtinMetaprojectTools(root, makeKeryxRunner(root), createMetaprojectAdapter(root)).filter((tool) =>
    CONTEXT_TOOLS.has(tool.definition.name),
  );
}
