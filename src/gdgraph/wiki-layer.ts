// LWG wiki layer builder (flow 223, phase 0).
//
// Turns wiki pages into `WikiPageNode`s and their describe-sets into
// `DescribesEdge`s, written to `storage/wiki-pages.jsonl` /
// `storage/describes.jsonl`. Mirrors the tree-sitter symbol layer: an
// additive pass AFTER the unchanged file-level build, into its own files.
// `nodes.jsonl` and `edges.jsonl` are never touched (flow 223 AC13) —
// see the "why a separate layer" note in `types.ts` for the regression that
// forced this.
//
// Also writes `storage/build-manifest.json`: the layout version of this storage,
// which `src/metrics/inventory.ts` reads.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gdgraphStorageDir } from "./data-dir";
import { collectPages } from "../wiki/collect";
import { computeModuleKeyFiles } from "../wiki/collect";
import { resolveDescribeSet } from "../wiki/describes";
import { resolveWikiPageIdentity, type PageIdentity } from "../wiki/section-index";
import type { DescribesEdge, GraphData, WikiLayer, WikiPageNode } from "./types";

export const WIKI_PAGES_FILE = "wiki-pages.jsonl";
export const DESCRIBES_FILE = "describes.jsonl";
export const BUILD_MANIFEST_FILE = "build-manifest.json";

function storageDir(projectRoot: string, dataDir?: string): string {
  return gdgraphStorageDir(projectRoot, dataDir);
}

/**
 * Path-derived page id. **Not stable across a rename**, despite what this
 * function's doc comment claimed for two phases.
 *
 * Measured on a real page of this repository's wiki (flow 235, T5), before any
 * change: renaming `architecture/os-sandbox.md` to
 * `architecture/operating-system-sandbox.md` with byte-identical content turned
 * `wiki:architecture/os-sandbox.md` into
 * `wiki:architecture/operating-system-sandbox.md`, and a DIFFERENT page written
 * at the vacated path then answered to the old id — a stale reference resolving
 * to whatever now occupies the position, with no diagnostic anywhere.
 *
 * Kept because it is the correct answer for a page that has never been given an
 * identity, and because it is the id shape already written into
 * `storage/wiki-pages.jsonl`. Use {@link wikiPageIdFor} when the page's content
 * is available: it prefers the authored `keryx:page` marker, which does survive
 * a rename.
 */
export function wikiPageId(relativePath: string): string {
  return `wiki:${relativePath}`;
}

/**
 * The page's identity, preferring the authored marker over the path.
 *
 * This is the single resolver — `../wiki/section-index.ts`'s
 * `resolveWikiPageIdentity` — rather than a second copy of the rule living in
 * the graph layer. A page with a `keryx:page` marker keeps its id through a
 * file rename; a page without one is still addressed by path, and the returned
 * `stability` says so out loud instead of letting a caller assume otherwise.
 */
export function wikiPageIdFor(relativePath: string, content: string): PageIdentity {
  return resolveWikiPageIdentity(relativePath, content);
}

export interface BuildWikiLayerInput {
  graph: GraphData;
  /**
   * The current module set, from `validModuleNames`. `undefined` means the
   * graph has not been built — see {@link buildWikiLayer} for why that is not
   * the same as an empty set.
   */
  validModules: Set<string> | undefined;
  /** Page contents keyed by wiki-relative path. Injected for testability. */
  pageContents: ReadonlyMap<string, string>;
  pages: Array<{
    relativePath: string;
    title: string;
    pageType: string;
    status: string | null;
    version: string | null;
  }>;
}

/**
 * Build the layer in memory. Pure apart from its inputs.
 *
 * **Graph-unavailable posture.** `validModules === undefined` means the graph
 * has not been built yet, and the layer is skipped entirely — an empty layer
 * is emitted, not a layer full of "describes nothing" pages. This inherits
 * the rule `validModuleNames` states in its own doc comment: an empty module
 * set would make every scoped item look orphaned, so callers must read
 * "graph unavailable" as *nothing to say yet*, never as *everything is
 * invalid* (flow 223 AC6).
 */
export function buildWikiLayer(input: BuildWikiLayerInput): WikiLayer {
  if (input.validModules === undefined) {
    return { pages: [], describes: [] };
  }

  // Explicitly `=== "file"`, not `!== "asset"`. The negative form is exactly
  // the over-broad filter that made putting wiki nodes into `nodes.jsonl`
  // dangerous in the first place (see `types.ts`); repeating it here would
  // silently admit any future node kind as a describable target.
  const knownPaths = new Set(
    input.graph.nodes.filter((node) => node.kind === "file").map((node) => node.path),
  );
  const keyFilesIndex = computeModuleKeyFiles(input.graph);

  const pages: WikiPageNode[] = [];
  const describes: DescribesEdge[] = [];

  for (const page of input.pages) {
    const content = input.pageContents.get(page.relativePath) ?? "";
    const resolved = resolveDescribeSet({
      page: { relativePath: page.relativePath },
      content,
      knownPaths,
      keyFilesIndex,
    });

    const id = wikiPageId(page.relativePath);
    pages.push({
      id,
      path: page.relativePath,
      title: page.title,
      pageType: page.pageType,
      status: page.status,
      version: page.version,
      undecidable: resolved.undecidable,
    });

    for (const entry of resolved.entries) {
      for (const target of entry.resolvedPaths) {
        describes.push({
          id: `describes:${describes.length + 1}`,
          from: id,
          to: target,
          pattern: entry.pattern,
          origin: entry.origin,
        });
      }
    }
  }

  pages.sort((a, b) => a.path.localeCompare(b.path));
  describes.sort((a, b) => (a.from === b.from ? a.to.localeCompare(b.to) : a.from.localeCompare(b.from)));
  return { pages, describes };
}

async function writeJsonl(filePath: string, rows: unknown[]): Promise<void> {
  const body = rows.map((row) => JSON.stringify(row)).join("\n");
  await writeFile(filePath, rows.length > 0 ? `${body}\n` : "", "utf8");
}

/**
 * Collect pages, build the layer and persist it. Called from `buildGraph`
 * behind a defensive dynamic import, exactly as the symbol layer is: any
 * failure here degrades to "no wiki layer", never to a failed graph build.
 */
export async function enrichBuildWithWikiLayer(input: {
  projectRoot: string;
  graph: GraphData;
  /** Injected in tests; defaults to the real `validModuleNames`. */
  validModules?: Set<string> | undefined;
  loadValidModules?: (projectRoot: string) => Promise<Set<string> | undefined>;
  /** A gdgraph data directory other than the project's own (a review package's graph). */
  dataDir?: string;
}): Promise<WikiLayer> {
  const dir = storageDir(input.projectRoot, input.dataDir);
  await mkdir(dir, { recursive: true });

  await writeFile(path.join(dir, BUILD_MANIFEST_FILE), `${JSON.stringify({ version: 1 }, null, 2)}\n`, "utf8");

  const validModules =
    input.validModules !== undefined
      ? input.validModules
      : await (input.loadValidModules ?? ((root) => defaultLoadValidModules(root, input.dataDir)))(input.projectRoot);

  const wikiPages = await collectPages(input.projectRoot);
  const contents = new Map<string, string>();
  for (const page of wikiPages) {
    try {
      contents.set(page.relativePath, await Bun.file(page.absolutePath).text());
    } catch {
      contents.set(page.relativePath, "");
    }
  }

  const layer = buildWikiLayer({
    graph: input.graph,
    validModules,
    pageContents: contents,
    pages: wikiPages.map((page) => ({
      relativePath: page.relativePath,
      title: page.title,
      pageType: page.pageType,
      status: page.status,
      version: page.version,
    })),
  });

  await writeJsonl(path.join(dir, WIKI_PAGES_FILE), layer.pages);
  await writeJsonl(path.join(dir, DESCRIBES_FILE), layer.describes);
  return layer;
}

async function defaultLoadValidModules(projectRoot: string, dataDir?: string): Promise<Set<string> | undefined> {
  // Dynamic so `gdgraph` keeps no static dependency on `wiki/service`, which
  // reads the graph itself — the same cycle-avoidance the symbol layer uses.
  const { validModuleNames } = await import("../wiki/service");
  return validModuleNames(projectRoot, dataDir);
}
