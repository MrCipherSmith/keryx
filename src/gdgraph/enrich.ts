// Symbol-layer enrichment behind the capability seam (specification.md §7, §8.1;
// T-B13). Called by `build.ts` AFTER the unchanged file-level build. When
// `gdgraph.treesitter` resolves to an adapter it writes `storage/symbols.jsonl`
// and `storage/calls.jsonl` ADDITIVELY; when it degrades to `null` (default /
// dep or grammar missing) nothing is written and the four legacy artifacts stay
// byte-identical (the golden rule, B-1/C0-7/F-3).
//
// `build.ts` imports this module DYNAMICALLY inside a try/catch, so an
// environment that lacks the seam (e.g. the copied `.metaproject/core/gdgraph`
// runner) simply falls back to file-level output — the exact degraded behavior.

import path from "node:path";
import {
  runCapabilityOrFallback,
  type CapabilityAdapter,
  type CapabilitySpec,
} from "../capability/seam";
import { warnCapabilityDegraded } from "../capability/warn-once";
import { loadGdgraphConfig } from "./config";
import { gdgraphStorageDir } from "./data-dir";
import { openFileCache, writeJsonLines } from "./file-cache";
import {
  createTreesitterSpec,
  isIncrementalSymbolAdapter,
  resolveTreesitterCapability,
  type BuildInput,
  type FileRecord,
  type SymbolExtraction,
} from "./treesitter/adapter";
import { compareCalls, resolveCallsByName, SymbolNames } from "./treesitter/extract";
import type { CallEdge, SymbolLayer, SymbolNode } from "./types";

export const SYMBOL_CACHE_FILE = "symbols.cache";
/** Raise it when `extractSymbolLayer`, the grammar choice, or the stored fields below change what a file yields. */
export const SYMBOL_CACHE_VERSION = 1;

/** A source file by its hash. Its text is read only when its symbols have to be extracted. */
export interface SourceFile {
  path: string;
  contentHash: string;
  /** The text on disk now, with the hash of exactly that text. */
  read(): Promise<{ content: string; contentHash: string }>;
}

export interface EnrichOptions {
  // Absent (the default) selects the T6 literal-import fast path via
  // `resolveTreesitterCapability`; tests pass an explicit `CapabilityResolver`
  // (e.g. a mock adapter, or the raw seam) to bypass it.
  resolve?: CapabilityResolver;
  dataDir?: string;
  /** False neither reads nor writes the per-file cache. */
  cache?: boolean;
}

export interface EnrichResult {
  enriched: boolean;
  symbols: number;
  calls: number;
  /** How many files were parsed; the others came from the cache. */
  extracted: number;
}

// Seam resolver, injectable for tests so the availability-true write path can be
// proven with a mock adapter (the real optional dep is not installed offline).
export type CapabilityResolver = (
  cwd: string,
  spec: CapabilitySpec<BuildInput, SymbolLayer>,
) => Promise<CapabilityAdapter<BuildInput, SymbolLayer> | null>;

export async function enrichBuildWithSymbols(
  cwd: string,
  files: readonly SourceFile[],
  { resolve, dataDir, cache = true }: EnrichOptions = {},
): Promise<EnrichResult> {
  const config = await loadGdgraphConfig(cwd);
  const treesitterConfig = {
    languages: config.treesitter.languages,
    grammarsPath: config.treesitter.grammarsPath,
  };

  // Gate 1 (manifest-enabled) + dep + grammar + isAvailable. `null` ⇒ degrade
  // with NO symbol files written; the seam emits the single warn-once on an
  // enabled-but-unavailable ceiling. The default resolver additionally tries a
  // literal `await import("web-tree-sitter")` fast path first (T6) so a
  // `bun build --compile` binary can genuinely parse instead of always
  // degrading — see `resolveTreesitterCapability`.
  //
  // `createTreesitterSpec` is only built here when an injected `resolve` is
  // supplied (tests): `resolveTreesitterCapability` builds its own equivalent
  // spec internally from `treesitterConfig`, so building one unconditionally
  // on the default path would be dead work on every real `gdgraph build` call.
  const adapter = resolve
    ? await resolve(cwd, createTreesitterSpec(cwd, treesitterConfig))
    : await resolveTreesitterCapability(cwd, treesitterConfig);
  if (!adapter) {
    return { enriched: false, symbols: 0, calls: 0, extracted: 0 };
  }

  const storageDir = gdgraphStorageDir(cwd, dataDir);
  if (!isIncrementalSymbolAdapter(adapter)) {
    const records: FileRecord[] = await Promise.all(
      files.map(async (file) => ({ path: file.path, content: (await file.read()).content })),
    );
    const layer = await runCapabilityOrFallback<BuildInput, SymbolLayer>(adapter, { files: records }, emptyLayer);
    await writeSymbolLayer(storageDir, layer);
    return { enriched: true, symbols: layer.symbols.length, calls: layer.calls.length, extracted: records.length };
  }

  let extraction: SymbolExtraction | null;
  try {
    extraction = await adapter.openExtraction();
  } catch {
    warnCapabilityDegraded(adapter.id, "adapter run() threw");
    extraction = null;
  }
  if (!extraction) {
    await writeSymbolLayer(storageDir, emptyLayer());
    return { enriched: true, symbols: 0, calls: 0, extracted: 0 };
  }
  return writeLayerPerFile(storageDir, files, extraction, cache);
}

/**
 * The same two files `adapter.run` over every file would give, holding one file's rows at a time. The first pass writes
 * the symbols and learns every name; only then can the second one tell which symbol a call in another file means.
 */
async function writeLayerPerFile(
  storageDir: string,
  files: readonly SourceFile[],
  extraction: SymbolExtraction,
  useCache: boolean,
): Promise<EnrichResult> {
  const cache = useCache
    ? await openFileCache(path.join(storageDir, SYMBOL_CACHE_FILE), [`symbols:${SYMBOL_CACHE_VERSION}`, extraction.version])
    : null;
  const names = new SymbolNames();
  const callsByFile: Array<{ path: string; calls: Buffer }> = [];
  const result = { enriched: true, symbols: 0, calls: 0, extracted: 0 };

  const extractFields = async (file: SourceFile): Promise<readonly Buffer[] | null> => {
    const source = await file.read().catch(() => null); // Gone since the build listed it: a file without symbols.
    if (source === null) return null;
    result.extracted += 1;
    const layer = extraction.extract({ path: file.path, content: source.content });
    if (!layer) return null;
    const fields = encodeLayer(file.path, layer);
    return cache?.put(file.path, source.contentHash, fields) ?? fields.map((field) => Buffer.from(field, "utf8"));
  };

  await writeJsonLines(path.join(storageDir, "symbols.jsonl"), async (row) => {
    for (const file of [...files].sort((a, b) => compareText(a.path, b.path))) {
      if (!extraction.handles(file.path)) continue;
      const fields = cache?.get(file.path, file.contentHash) ?? (await extractFields(file));
      const [symbolField, callField] = fields ?? [];
      if (symbolField === undefined || callField === undefined) continue;
      for (const symbol of decodeSymbols(file.path, symbolField)) {
        names.add(symbol);
        row(symbol);
        result.symbols += 1;
      }
      callsByFile.push({ path: file.path, calls: callField });
    }
  });

  await writeJsonLines(path.join(storageDir, "calls.jsonl"), (row) => {
    for (const group of groupsInCallOrder(callsByFile)) {
      const calls = group.flatMap((file) => decodeCalls(file.path, file.calls));
      for (const call of resolveCallsByName(names, calls).sort(compareCalls)) {
        row(call);
        result.calls += 1;
      }
    }
  });
  await cache?.save();
  return result;
}

/**
 * Splits path-ordered files so that sorting each group by `from` sorts the whole. A `from` is the path itself or
 * `<path>#…`, so one file is one group, except when another path continues it with a character up to `#`
 * (`a.ts` and `a.ts copy.ts`): those rows interleave and must be sorted together.
 */
export function groupsInCallOrder<T extends { path: string }>(files: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const file of files) {
    const group = groups.at(-1);
    const head = group?.[0]?.path;
    if (group && head !== undefined && file.path.startsWith(head) && file.path.charAt(head.length) <= "#") group.push(file);
    else groups.push([file]);
  }
  return groups;
}

// The stored form of one file's layer. Ids start with the file's own path, which is left out, and calls are grouped by
// `from`. Neither the order of the calls nor their ids are stored: the output sorts them and an id follows from its row.
type StoredSymbols = {
  language: SymbolNode["language"];
  rows: Array<[SymbolNode["kind"], string, string | null, number, number, string | null, string]>;
};
type StoredCalls = { defines: string[]; from: Array<[from: string, calls: string[], unresolved: string[]]> };

function encodeLayer(filePath: string, layer: SymbolLayer): [symbols: string, calls: string] {
  const local = (id: string): string => id.slice(filePath.length);
  const symbols: StoredSymbols = {
    language: layer.symbols[0]?.language ?? "typescript",
    rows: layer.symbols.map((s) => [s.kind, s.name, s.container, s.startLine, s.endLine, s.signature ?? null, local(s.id)]),
  };
  const calls: StoredCalls = { defines: [], from: [] };
  const byFrom = new Map<string, StoredCalls["from"][number]>();
  for (const call of layer.calls) {
    if (call.kind === "defines") {
      calls.defines.push(local(call.to));
      continue;
    }
    let row = byFrom.get(call.from);
    if (!row) {
      row = [local(call.from), [], []];
      byFrom.set(call.from, row);
      calls.from.push(row);
    }
    if (call.kind === "calls") row[1].push(local(call.to));
    else row[2].push(call.to);
  }
  return [JSON.stringify(symbols), JSON.stringify(calls)];
}

function decodeSymbols(filePath: string, field: Buffer): SymbolNode[] {
  const { language, rows } = JSON.parse(field.toString("utf8")) as StoredSymbols;
  return rows.map(([kind, name, container, startLine, endLine, signature, id]) => ({
    id: filePath + id,
    kind,
    path: filePath,
    name,
    container,
    startLine,
    endLine,
    language,
    ...(signature === null ? {} : { signature }),
  }));
}

function decodeCalls(filePath: string, field: Buffer): CallEdge[] {
  const stored = JSON.parse(field.toString("utf8")) as StoredCalls;
  const edge = (kind: CallEdge["kind"], from: string, to: string): CallEdge => ({
    id: `${kind}:${from}=>${to}`,
    from,
    to,
    kind,
    resolved: kind !== "unresolved-call",
  });
  const calls = stored.defines.map((to) => edge("defines", filePath, filePath + to));
  for (const [localFrom, resolved, unresolved] of stored.from) {
    const from = filePath + localFrom;
    for (const to of resolved) calls.push(edge("calls", from, filePath + to));
    for (const to of unresolved) calls.push(edge("unresolved-call", from, to));
  }
  return calls;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyLayer(): SymbolLayer {
  return { symbols: [], calls: [] };
}

async function writeSymbolLayer(storageDir: string, layer: SymbolLayer): Promise<void> {
  await writeJsonLines(path.join(storageDir, "symbols.jsonl"), (row) => layer.symbols.forEach(row));
  await writeJsonLines(path.join(storageDir, "calls.jsonl"), (row) => layer.calls.forEach(row));
}
