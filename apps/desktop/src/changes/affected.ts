// "Affected" block of the change review (specification.md §1 graph row, §6 "Затронуто", AC8/AC11):
// who imports a changed file and which symbols it defines with their callers, from the Metaproject graph.
// Pure logic plus an async loader over an injected client, so it is testable without Tauri.
import type {
  MetaprojectCatalog, MetaprojectNeighbors, MetaprojectNode, MetaprojectRequest,
} from "../../../../src/integrations/metaproject-explorer-contract";

type NeighborsRequest = Extract<MetaprojectRequest, { action: "neighbors" }>;

/** The two Metaproject calls the loader makes; `affectedClient.ts` binds them to a checkout. */
export interface AffectedClient {
  catalog(): Promise<MetaprojectCatalog>;
  neighbors(request: NeighborsRequest): Promise<MetaprojectNeighbors>;
}

/** At most this many `neighbors` requests per file (importers and symbols included). */
export const MAX_NEIGHBOR_REQUESTS = 20;

/** A changed line range on the new side of the diff, 1-based and inclusive. */
export interface LineRange { start: number; end: number }

export interface AffectedRef { id: string; path: string; title: string; line?: number }

export interface AffectedSymbol extends AffectedRef {
  /** The symbol starts inside a changed hunk of the new side. */
  changed: boolean;
  /** `null`: not loaded yet (on demand); `[]`: loaded, no callers. */
  callers: AffectedRef[] | null;
  callersFailed?: boolean;
}

export type GraphFreshness = MetaprojectCatalog["graph"];

/** The part of the catalog this block needs; read once per view open. */
export interface AffectedCatalog {
  graph: GraphFreshness;
  graphReason?: string;
  hasSymbolLayer: boolean;
}

export interface AffectedResult {
  path: string;
  graph: GraphFreshness;
  /** Only `ready` is current; stale, missing and unknown results are never presented as current. */
  current: boolean;
  /** Set whenever `current` is false. */
  warning?: string;
  hasSymbolLayer: boolean;
  importers: AffectedRef[];
  importersDepth: 1 | 2;
  symbols: AffectedSymbol[];
  /** `neighbors` requests made for this file. */
  requests: number;
  /** Callers of some symbols are left for on-demand loading. */
  callersDeferred: boolean;
  /** A neighbors request failed or the host truncated a projection. */
  partial: boolean;
}

/** The node id the Metaproject explorer gives a file (`src/integrations/metaproject-explorer.ts` `fileId`). */
export const fileNodeId = (path: string): string => `file:${path}`;

export function inRanges(line: number | undefined, ranges: readonly LineRange[]): boolean {
  if (line === undefined) return false;
  return ranges.some((range) => line >= range.start && line <= range.end);
}

export function freshnessWarning(graph: GraphFreshness, reason?: string): string | undefined {
  if (graph === "ready") return undefined;
  const why = reason ? ` (${reason})` : "";
  switch (graph) {
    case "missing": return `The code graph has not been built${why}. The list below is empty or incomplete; it does not show what is affected.`;
    case "stale": return `The code graph is stale${why}. These results may not match the current code; rebuild the graph to refresh them.`;
    default: return `The state of the code graph is unknown${why}. These results may not be current.`;
  }
}

const toRef = (node: MetaprojectNode): AffectedRef =>
  ({ id: node.id, path: node.path, title: node.title, ...(node.line !== undefined ? { line: node.line } : {}) });

/** Changed first, then by start line, then by name; a stable order for a stable list. */
export function sortSymbols(symbols: readonly AffectedSymbol[]): AffectedSymbol[] {
  return [...symbols].sort((a, b) =>
    Number(b.changed) - Number(a.changed)
    || (a.line ?? Infinity) - (b.line ?? Infinity)
    || a.title.localeCompare(b.title));
}

/** Nodes at the far end of `kind` edges that touch `rootId`, in the given direction, deduplicated. */
function neighborsOf(projection: MetaprojectNeighbors, rootId: string, kind: "defines" | "calls",
  side: "incoming" | "outgoing", nodeKind: MetaprojectNode["kind"]): MetaprojectNode[] {
  const nodes = new Map(projection.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const found: MetaprojectNode[] = [];
  for (const edge of projection.edges) {
    if (edge.kind !== kind) continue;
    const otherId = side === "incoming" ? (edge.to === rootId ? edge.from : null) : (edge.from === rootId ? edge.to : null);
    if (otherId === null || otherId === rootId || seen.has(otherId)) continue;
    const node = nodes.get(otherId);
    if (!node || node.kind !== nodeKind) continue;
    seen.add(otherId);
    found.push(node);
  }
  return found;
}

export async function loadAffectedCatalog(client: AffectedClient): Promise<AffectedCatalog> {
  const catalog = await client.catalog();
  return {
    graph: catalog.graph,
    ...(catalog.graphReason !== undefined ? { graphReason: catalog.graphReason } : {}),
    hasSymbolLayer: catalog.hasSymbolLayer,
  };
}

/** Importers of a file; depth 2 adds the importers of importers (on demand). */
export async function loadImporters(client: AffectedClient, path: string, depth: 1 | 2 = 1): Promise<{ importers: AffectedRef[]; truncated: boolean }> {
  const id = fileNodeId(path);
  const projection = await client.neighbors({ action: "neighbors", id, depth, direction: "incoming", kinds: ["imports"] });
  // Depth 2 also returns edges between further files, so follow `imports` edges back from the root.
  const nodes = new Map(projection.nodes.map((node) => [node.id, node]));
  const reached = new Set<string>([id]);
  const importers: AffectedRef[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const edge of projection.edges) {
      if (edge.kind !== "imports" || !reached.has(edge.to) || reached.has(edge.from)) continue;
      const node = nodes.get(edge.from);
      reached.add(edge.from);
      grew = true;
      if (node && node.kind === "file") importers.push(toRef(node));
    }
  }
  return { importers, truncated: projection.truncated };
}

/** Callers of one symbol; also the on-demand query behind a symbol whose callers were deferred. */
export async function loadCallers(client: AffectedClient, symbolId: string): Promise<{ callers: AffectedRef[]; truncated: boolean }> {
  const projection = await client.neighbors({ action: "neighbors", id: symbolId, depth: 1, direction: "incoming", kinds: ["calls"] });
  return { callers: neighborsOf(projection, symbolId, "calls", "incoming", "symbol").map(toRef), truncated: projection.truncated };
}

export interface LoadAffectedInput {
  path: string;
  /** Changed line ranges of the new side of this file's diff. */
  changedRanges: readonly LineRange[];
  /** True once the caller no longer wants this answer (another file opened); no further request is issued then. */
  isStale?: () => boolean;
}

/** Callers are read by this many workers at a time: below the host's pool of 8 Review reads, which refuses rather than queues. */
export const CALLERS_CONCURRENCY = 4;
/** Pause before the one retry of a read the host refused because its pool was full. */
export const POOL_RETRY_MS = 150;
const isPoolRefusal = (e: unknown): boolean => /too many .*reads/i.test(e instanceof Error ? e.message : String(e));

async function loadCallersRetrying(client: AffectedClient, symbolId: string, isStale: () => boolean) {
  try {
    return await loadCallers(client, symbolId);
  } catch (e) {
    if (!isPoolRefusal(e) || isStale()) throw e;
    await new Promise((resolve) => setTimeout(resolve, POOL_RETRY_MS));
    if (isStale()) throw e;
    return loadCallers(client, symbolId);
  }
}

/**
 * One file's affected set. `catalog` is read once per view open by the caller and passed in.
 * A missing graph makes no requests at all. Request budget: importers (1) + symbols (1) + callers per
 * symbol, 20 in total; when the symbols do not fit, callers load only for the "changed" ones.
 */
export async function loadAffected(client: AffectedClient, catalog: AffectedCatalog, input: LoadAffectedInput): Promise<AffectedResult> {
  const warning = freshnessWarning(catalog.graph, catalog.graphReason);
  const result: AffectedResult = {
    path: input.path, graph: catalog.graph, current: catalog.graph === "ready",
    ...(warning !== undefined ? { warning } : {}),
    hasSymbolLayer: catalog.hasSymbolLayer, importers: [], importersDepth: 1, symbols: [],
    requests: 0, callersDeferred: false, partial: false,
  };
  if (catalog.graph === "missing") return result;
  const isStale = input.isStale ?? (() => false);

  try {
    result.requests += 1;
    const { importers, truncated } = await loadImporters(client, input.path, 1);
    result.importers = importers;
    if (truncated) result.partial = true;
  } catch {
    result.partial = true;
  }
  if (!catalog.hasSymbolLayer || isStale()) return result;

  let symbols: AffectedSymbol[] = [];
  const root = fileNodeId(input.path);
  try {
    result.requests += 1;
    const projection = await client.neighbors({ action: "neighbors", id: root, depth: 1, direction: "outgoing", kinds: ["defines"] });
    if (projection.truncated) result.partial = true;
    symbols = sortSymbols(neighborsOf(projection, root, "defines", "outgoing", "symbol").map((node) => ({
      ...toRef(node), changed: inRanges(node.line, input.changedRanges), callers: null,
    })));
  } catch {
    result.partial = true;
  }

  if (isStale()) return result;
  const budget = MAX_NEIGHBOR_REQUESTS - result.requests;
  const targets = symbols.length <= budget ? symbols : symbols.filter((symbol) => symbol.changed).slice(0, budget);
  result.callersDeferred = targets.length < symbols.length;
  result.requests += targets.length;
  const loaded = new Map<string, AffectedSymbol>();
  let next = 0;
  const worker = async () => {
    while (next < targets.length && !isStale()) {
      const symbol = targets[next++]!;
      try {
        const { callers, truncated } = await loadCallersRetrying(client, symbol.id, isStale);
        if (truncated) result.partial = true;
        loaded.set(symbol.id, { ...symbol, callers });
      } catch {
        result.partial = true;
        loaded.set(symbol.id, { ...symbol, callersFailed: true });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CALLERS_CONCURRENCY, targets.length) }, worker));
  result.symbols = symbols.map((symbol) => loaded.get(symbol.id) ?? symbol);
  return result;
}
