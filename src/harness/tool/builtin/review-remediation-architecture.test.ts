import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

const source = (relativePath: string): Promise<string> => readFile(new URL(relativePath, import.meta.url), "utf8");

/**
 * Extracts runtime ES-module dependencies from source text. `import type` is
 * intentionally excluded: it is erased by TypeScript and cannot form a
 * runtime SCC.
 */
function runtimeImports(text: string): string[] {
  const result: string[] = [];
  const expression = /^\s*import\s+(type\s+)?(?:(?:[\s\S]*?)\s+from\s+)?["']([^"']+)["'];?/gm;
  for (const match of text.matchAll(expression)) {
    const specifier = match[2];
    if (match[1] === undefined && specifier !== undefined) result.push(specifier);
  }
  return result;
}

function hasRuntimeCycle(graph: ReadonlyMap<string, readonly string[]>): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): boolean => {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const dependency of graph.get(node) ?? []) {
      if (visit(dependency)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  };
  return [...graph.keys()].some(visit);
}

test("review remediation keeps shell and SAC runtime boundaries acyclic", async () => {
  const [backgroundRegistry, shellSpawn, spawnSubagent, machineWrapUp, proposalLifecycle, sessionWrapUp] = await Promise.all([
    source("./background-job-registry.ts"),
    source("../../process/shell-spawn.ts"),
    source("./spawn-subagent-tool.ts"),
    source("../../../sac/machine-wrap-up.ts"),
    source("../../../sac/proposal-lifecycle.ts"),
    source("../../../sac/session-wrap-up.ts"),
  ]);

  const backgroundImports = runtimeImports(backgroundRegistry);
  expect(backgroundImports).toContain("../../process/shell-spawn");
  expect(backgroundImports).not.toContain("./shell-exec-tool");
  expect(runtimeImports(shellSpawn)).not.toContain("../tool/builtin/shell-exec-tool");

  const spawnImports = runtimeImports(spawnSubagent);
  expect(spawnImports.some((specifier) => specifier.includes("/tui/") || specifier.startsWith("../../../tui/"))).toBe(false);
  expect(runtimeImports('import type { OnlyAtCompileTime } from "./type-only";')).toEqual([]);

  const sacImports = new Map<string, readonly string[]>([
    ["machine-wrap-up", runtimeImports(machineWrapUp).filter((specifier) => specifier.startsWith("./"))],
    ["proposal-lifecycle", runtimeImports(proposalLifecycle).filter((specifier) => specifier.startsWith("./"))],
    ["session-wrap-up", runtimeImports(sessionWrapUp).filter((specifier) => specifier.startsWith("./"))],
  ]);
  const sacGraph = new Map<string, readonly string[]>(
    [...sacImports].map(([module, dependencies]) => [
      module,
      dependencies
        .map((specifier) => specifier.replace(/^\.\//, ""))
        .filter((dependency) => sacImports.has(dependency)),
    ]),
  );
  expect(hasRuntimeCycle(sacGraph)).toBe(false);

  for (const dependencies of sacImports.values()) {
    expect(dependencies.some((specifier) => /(?:^|\/)commands\/workspace(?:\.ts)?$/.test(specifier))).toBe(false);
  }
});
