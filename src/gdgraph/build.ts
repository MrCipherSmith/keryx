import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { gdgraphArtifactsDir, gdgraphStorageDir } from "./data-dir";
import type { FileCache } from "./file-cache";
import type { GraphData, GraphEdge, GraphNode, ImportKind, TranspilerImportKind } from "./types";
import { TYPE_ONLY_IMPORT_KIND, UNKNOWN_IMPORT_KIND } from "./types";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".java", ".py"];
const SOURCE_RESOLUTION_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".d.ts", ".java", ".py"];
const ASSET_EXTENSIONS = [
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".json",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".hbs",
  ".html",
  ".glsl",
  ".md",
  ".wasm",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
];
const IGNORE_DIRS = new Set([
  ".git",
  // Agent-harness scratch space. `.claude/worktrees/**` holds full git worktrees
  // — checked-out copies of THIS repository. Walking into them indexes every
  // source file once per worktree, so a single module shows up N+1 times, the
  // one real cycle is reported N+1 times, and `affected` can resolve a target to
  // a stale copy. Never source-index a nested checkout of ourselves.
  ".claude",
  // Repo-root `.worktrees/<name>/` holds more nested checkouts of this repository
  // (same failure as `.claude/worktrees`: one checkout is ~3k files, thirteen of
  // them turned a 3k-file graph into 45k and dirtied the artifacts every build).
  ".worktrees",
  ".metaproject",
  "node_modules",
  ".cache",
  ".docusaurus",
  ".next",
  ".turbo",
  "dist",
  "build",
  "coverage",
  "generated",
  "out",
  "public",
  "storybook-static",
]);

type BuildResult = {
  nodes: number;
  edges: number;
  summaryPath: string;
  /** How many files had their imports extracted and their symbols parsed; the others came from the per-file cache. */
  extracted: { imports: number; symbols: number };
};

export const IMPORT_CACHE_FILE = "imports.cache";
/** Raise it when `extractImportRecords` or anything it calls returns something else for the same text. */
export const IMPORT_CACHE_VERSION = 1;

type SourceCollection = {
  files: string[];
  skippedDirectories: string[];
  checkoutBoundaries: Map<string, boolean>;
};

type PathMapping = {
  pattern: string;
  targets: string[];
  // GDGRAPH-3 fix round 2 (R2-2): the project-root-relative directory these
  // targets resolve against — the EFFECTIVE `baseUrl` of the whole `extends`
  // chain when ANY config in that chain sets one (child's own `baseUrl` wins
  // over an inherited one, per field-level override), otherwise the directory
  // of whichever config in the chain declares the (wholesale, nearest-wins)
  // `paths` map that ended up effective (TS 4.1 `pathsBasePath`). This can
  // only be known once the ENTIRE chain has been walked, so it is filled in
  // after `resolveTsconfigOptions` returns — never at the point a config's own
  // `paths`/`baseUrl` is first read. "" means the project root itself.
  // `paths` is taken wholesale (never merged) from the nearest config in the
  // chain that declares it, so every mapping in a given resolved set shares
  // this same `base` — it is carried per-mapping only so `createTsconfigResolver`
  // does not need a second parameter to learn it.
  base: string;
};

// A per-language import resolver, selected by the importing file's language.
// TS/JS keeps the tsconfig/relative logic; Java/Python get source-layout aware
// resolvers. `candidateBases` receives `fromFile` so language-specific resolvers
// (e.g. Python relative imports) can resolve against the importing file.
type ImportResolver = {
  matchesAlias(specifier: string): boolean;
  candidateBases(specifier: string, fromFile: string): string[];
};

// All resolvers are constructed ONCE per build (source roots parsed once, cached)
// and selected per file by `pickResolver`.
type ResolverSet = {
  tsconfig: ImportResolver;
  java: ImportResolver;
  python: ImportResolver;
};

export async function buildGraph(projectRoot: string, options: { dataDir?: string; cache?: boolean } = {}): Promise<BuildResult> {
  const { dataDir, cache = true } = options;
  const collection = await collectSourceFiles(projectRoot);
  const files = collection.files;
  const fileSet = new Set(files);
  const resolvers = await loadResolvers(projectRoot);
  const nodes: GraphNode[] = files.map((file) => ({
    id: file,
    kind: "file",
    path: file,
    language: getLanguage(file),
  }));

  const edges: GraphEdge[] = [];
  const assetNodes = new Map<string, GraphNode>();
  const importCache = cache ? await openImportCache(projectRoot, dataDir) : null;
  const extracted = { imports: 0, symbols: 0 };
  // Texts are not kept: a later layer that needs one reads it again.
  const sources: Array<{ path: string; contentHash: string; read: () => Promise<SourceText> }> = [];
  for (const file of files) {
    const { bytes, contentHash } = await readSource(projectRoot, file);
    sources.push({ path: file, contentHash, read: () => readSourceText(projectRoot, file) });
    const language = getLanguage(file);
    const resolver = pickResolver(resolvers, language);
    // Java/Python imports are always real module references — a non-relative one
    // that fails to resolve must be recorded as `unresolved` (never silently
    // dropped), so the resolution metric is honest. TS/JS keeps the exact
    // original guard (relative + tsconfig alias only) ⇒ byte-identical output.
    const isLanguageAware = language === "java" || language === "python";
    const cached = importCache?.get(file, contentHash)?.[0];
    let records: ImportRecord[];
    if (cached) {
      records = JSON.parse(cached.toString("utf8")) as ImportRecord[];
    } else {
      records = extractImportRecords(bytes.toString("utf8"), language, file);
      extracted.imports += 1;
      importCache?.put(file, contentHash, [JSON.stringify(records)]);
    }

    for (const { specifier, kind: importKind } of records) {
      const resolved = resolveImport(projectRoot, file, specifier, fileSet, resolver);
      const asset = resolved ? null : resolveAssetImport(projectRoot, file, specifier, resolver, collection.checkoutBoundaries);
      const shouldTrackUnresolved =
        specifier.startsWith(".") || resolver.matchesAlias(specifier) || isLanguageAware;
      if (!resolved && !asset && !shouldTrackUnresolved) {
        continue;
      }
      if (asset && !assetNodes.has(asset)) {
        assetNodes.set(asset, {
          id: asset,
          kind: "asset",
          path: asset,
          language: "asset",
        });
      }

      edges.push({
        id: `edge:${edges.length + 1}`,
        from: file,
        to: resolved ?? asset ?? specifier,
        kind: resolved ? "imports" : asset ? "asset" : "unresolved",
        specifier,
        importKind,
      });
    }
  }

  const graph = { nodes: [...nodes, ...assetNodes.values()].sort((a, b) => a.path.localeCompare(b.path)), edges };
  await writeGraph(projectRoot, graph, dataDir);
  const summaryPath = await writeSummary(projectRoot, graph, collection, dataDir);
  // The graph is already written; a cache that cannot be saved only costs the next build its head start.
  await importCache?.save().catch(() => {});

  // B1: after the UNCHANGED file-level build, optionally enrich with the
  // tree-sitter symbol layer behind the Block 0 capability seam. Loaded
  // DYNAMICALLY + defensively so an environment lacking the seam (e.g. the
  // copied core runner) degrades cleanly to file-level output. When the
  // capability is disabled/unavailable this is a no-op and the four legacy
  // artifacts stay byte-identical (the golden rule, B-1/C0-7/F-3).
  try {
    const { enrichBuildWithSymbols } = await import("./enrich");
    const enriched = await enrichBuildWithSymbols(projectRoot, sources, { cache, ...(dataDir === undefined ? {} : { dataDir }) });
    extracted.symbols = enriched.extracted;
  } catch {
    // Enrichment module or seam unavailable ⇒ file-level graph only.
  }

  // LWG wiki layer (flow 223): the same additive shape as the symbol layer
  // above — after the unchanged file-level build, into its OWN storage files,
  // dynamically imported and defensively wrapped so a failure degrades to
  // "no wiki layer" rather than a failed graph build. `nodes.jsonl` and
  // `edges.jsonl` written above are never revisited (AC13).
  try {
    const { enrichBuildWithWikiLayer } = await import("./wiki-layer");
    await enrichBuildWithWikiLayer({ projectRoot, graph, ...(dataDir === undefined ? {} : { dataDir }) });
  } catch {
    // Wiki absent, unreadable, or the layer module unavailable ⇒ no layer.
  }

  return {
    nodes: nodes.length,
    edges: edges.length,
    summaryPath,
    extracted,
  };
}

type SourceText = { content: string; contentHash: string };

/** A file's bytes and the sha256 of its text, which for valid UTF-8 is the sha256 of the bytes. */
async function readSource(projectRoot: string, file: string): Promise<{ bytes: Buffer; contentHash: string }> {
  const bytes = await readFile(path.join(projectRoot, file));
  const contentHash = createHash("sha256").update(isUtf8(bytes) ? bytes : bytes.toString("utf8")).digest("hex");
  return { bytes, contentHash };
}

async function readSourceText(projectRoot: string, file: string): Promise<SourceText> {
  const { bytes, contentHash } = await readSource(projectRoot, file);
  return { content: bytes.toString("utf8"), contentHash };
}

/** Null in the copied core runner, which has no cache module and extracts every file on every build. */
async function openImportCache(projectRoot: string, dataDir?: string): Promise<FileCache | null> {
  try {
    const { openFileCache } = await import("./file-cache");
    return await openFileCache(path.join(gdgraphStorageDir(projectRoot, dataDir), IMPORT_CACHE_FILE), [`imports:${IMPORT_CACHE_VERSION}`]);
  } catch {
    return null;
  }
}

/** Whether a build indexes a file at this project-relative path, going by its name and folders alone. */
export function isIndexedSourcePath(file: string): boolean {
  return SOURCE_EXTENSIONS.includes(path.extname(file)) && !path.posix.dirname(file).split("/").some((dir) => IGNORE_DIRS.has(dir));
}

/** The source files a build indexes, or only those under `startDir` (project-relative). */
export async function collectSourceFiles(projectRoot: string, startDir = "."): Promise<SourceCollection> {
  const result: string[] = [];
  const skippedDirectories: string[] = [];
  const checkoutBoundaries = new Map<string, boolean>();

  async function walk(relativeDir: string): Promise<void> {
    const absoluteDir = path.join(projectRoot, relativeDir);
    const entries = await readdir(absoluteDir, { withFileTypes: true });
    // A linked worktree or submodule has a .git file. An independent
    // checkout usually has a .git directory. The selected root owns its marker.
    const nestedCheckout = relativeDir !== "."
      && entries.some((entry) => entry.name === ".git" && (entry.isFile() || entry.isDirectory()));
    checkoutBoundaries.set(relativeDir, nestedCheckout);
    if (nestedCheckout) {
      skippedDirectories.push(relativeDir);
      return;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) {
          skippedDirectories.push(normalizePath(path.posix.join(relativeDir, entry.name)).replace(/^\.\//, ""));
          continue;
        }
        await walk(normalizePath(path.posix.join(relativeDir, entry.name)));
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (!SOURCE_EXTENSIONS.includes(path.extname(entry.name))) {
        continue;
      }

      result.push(
        normalizePath(path.posix.join(relativeDir, entry.name)).replace(/^\.\//, ""),
      );
    }
  }

  await walk(startDir);
  return { files: result.sort(), skippedDirectories: skippedDirectories.sort(), checkoutBoundaries };
}

type ImportRecord = { specifier: string; kind: ImportKind };

// P1 remediation (flow 140): union the transpiler and fallback extractors as
// before, but keep the transpiler's per-specifier kind alive instead of
// collapsing everything to a bare specifier string. `build()`'s edge-writing
// loop reads `record.kind` straight onto the edge, so cycle detection can
// later tell a load-order `import-statement` from a call-time `dynamic-import`
// instead of the previous single "imports" bucket.
function extractImportRecords(content: string, language: string, filePath: string): ImportRecord[] {
  // Java/Python are not TS/JS syntax — the tsx transpiler cannot scan them
  // (it throws today, which is why they already reach the fallback). Route them
  // explicitly to the regex fallback that carries the java/python patterns,
  // rather than depending on the transpiler always throwing. TS/JS keep the
  // exact original transpiler-then-fallback path ⇒ byte-identical output.
  // The fallback is a plain regex with no notion of import kind, so every
  // Java/Python edge is marked UNKNOWN_IMPORT_KIND — never guessed (AC4).
  if (language === "java" || language === "python") {
    return extractImportSpecifiersFallback(content).map((specifier) => ({
      specifier,
      kind: UNKNOWN_IMPORT_KIND,
    }));
  }
  // `Bun.Transpiler#scanImports` ERASES type-only imports: `import type {X} from
  // "./m"` and `export type {X} from "./m"` are compiled away, so the transpiler
  // never reports them. Using the regex fallback only as a catch handler meant
  // every type-only edge was silently missing from the graph — a module imported
  // exclusively for its types (e.g. `src/security/types.ts`) reported zero
  // dependents and showed up as a false orphan. UNION the two extractors: the
  // transpiler contributes the specifiers a regex cannot see (dynamic/`require`,
  // odd formatting), the fallback contributes the type-only ones.
  const scanResult = scanImportsOrEmpty(content, filePath);
  const scanned = scanResult.imports;
  const fallback = extractImportSpecifiersFallback(content);

  const kindBySpecifier = new Map<string, ImportKind>();
  for (const { specifier, kind } of scanned) {
    const existing = kindBySpecifier.get(specifier);
    // The same specifier can appear more than once in a file (a static import
    // plus a separate `await import()` of the same path). A real static edge
    // makes it a load-order dependency regardless of what else also imports
    // it dynamically elsewhere in the file, so a non-dynamic kind always wins
    // over a dynamic one already recorded for the same specifier.
    if (!existing || (existing === "dynamic-import" && kind !== "dynamic-import")) {
      kindBySpecifier.set(specifier, kind);
    }
  }
  // Fallback-only specifiers (not seen by the transpiler for THIS statement)
  // split into two provenances (AFC-11, flow 234):
  //   * the scan RAN and simply omitted the specifier — that only happens
  //     because the statement carries no runtime binding (`import type`,
  //     `export type … from`, or every named specifier is `type`-prefixed).
  //     That is a KNOWN classification, `TYPE_ONLY_IMPORT_KIND`, never
  //     "unknown" — it still becomes a real edge for impact analysis
  //     (getOrphans/getAffected/computeAffected all read `edge.kind`, not
  //     `importKind`, so they are unaffected), but `getCycles` excludes it
  //     from load-order adjacency the same way it already excludes
  //     `dynamic-import`.
  //   * the scan did not run at all (unparseable source, or a
  //     transpiler-unsupported language routed here) — genuinely unknown
  //     provenance, so it keeps the pre-existing conservative default,
  //     `UNKNOWN_IMPORT_KIND`, which `getCycles` still treats as load-order
  //     (AC4 of flow 140 — never silently exclude a real cycle when we
  //     cannot tell).
  // A specifier the transpiler DID see keeps its real kind; the fallback
  // never overrides it.
  for (const specifier of fallback) {
    if (!kindBySpecifier.has(specifier)) {
      kindBySpecifier.set(specifier, scanResult.succeeded ? TYPE_ONLY_IMPORT_KIND : UNKNOWN_IMPORT_KIND);
    }
  }

  return [...kindBySpecifier.entries()]
    .map(([specifier, kind]) => ({ specifier, kind }))
    .sort((a, b) => a.specifier.localeCompare(b.specifier));
}

type ScannedImport = { specifier: string; kind: TranspilerImportKind };

// `succeeded: false` means the transpiler could not even parse the file —
// distinct from `succeeded: true, imports: []` (a parseable file with no
// scannable imports, e.g. one containing only type-only imports). The caller
// needs that distinction to tell "known type-only" apart from "genuinely
// unknown provenance" (AFC-11, flow 234) when a specifier turns up only in
// the regex fallback.
type ScanResult = { succeeded: boolean; imports: ScannedImport[] };

// T19 finding 2 (flow 234 review): the `tsx` loader was hardcoded for every
// TS/JS file. Under `tsx`, ordinary valid `.ts` syntax that collides with JSX
// grammar throws — a generic arrow function (`<T>(x: T): T => x`) and an
// angle-bracket cast (`<string>value`) are both ambiguous with a JSX opening
// tag. `.ts` (never `.tsx`) is the only extension that can carry that
// syntax AND can never legally contain real JSX, so it is the only one safe
// to parse with JSX grammar disabled. `.tsx`/`.jsx` (and plain `.js`, which
// may itself contain JSX) keep the original `tsx` loader unchanged.
function loaderForFile(filePath: string): "ts" | "tsx" {
  return filePath.endsWith(".ts") ? "ts" : "tsx";
}

const importScanners = new Map<"ts" | "tsx", Bun.Transpiler>();

function importScanner(loader: "ts" | "tsx"): Bun.Transpiler {
  let scanner = importScanners.get(loader);
  if (!scanner) {
    scanner = new Bun.Transpiler({ loader });
    importScanners.set(loader, scanner);
  }
  return scanner;
}

function scanImportsOrEmpty(content: string, filePath: string): ScanResult {
  try {
    const imports = importScanner(loaderForFile(filePath))
      .scanImports(content)
      .filter(
        (entry): entry is { path: string; kind: TranspilerImportKind } =>
          typeof entry.path === "string" && entry.path.length > 0,
      )
      .map((entry) => ({ specifier: entry.path, kind: entry.kind }));
    return { succeeded: true, imports };
  } catch {
    // Unparseable source ⇒ the regex fallback alone still yields the imports.
    return { succeeded: false, imports: [] };
  }
}

function extractImportSpecifiersFallback(content: string): string[] {
  const specifiers = new Set<string>();

  // Remove comments (JavaScript/TypeScript/Java style)
  const withoutLineComments = content.replace(/\/\/.*$/gm, "");
  const withoutBlockComments = withoutLineComments.replace(/\/\*[\s\S]*?\*\//g, "");
  // Python-style comments
  const cleaned = withoutBlockComments.replace(/#.*$/gm, "");

  // JavaScript/TypeScript patterns
  const jsPatterns = [
    /\bimport\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:type\s+)?[^'"]*?\s+from\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  // Java patterns (import com.example.Class;)
  const javaPatterns = [
    /\bimport\s+(?:static\s+)?([a-zA-Z_][a-zA-Z0-9_.]*(?:.*)?)\s*;/g,
  ];

  // Python patterns (import module, from module import name).
  // - `import` is anchored to statement start so the `import` in
  //   `from . import mod` is not mis-read as importing a module named `mod`.
  // - The relative form (`from . import x`, `from ..a.b import c`) was dropped
  //   before because the module regex required a leading letter; the third
  //   pattern captures the leading-dot forms.
  const pythonPatterns = [
    /^[ \t]*import\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gm,
    /\bfrom\s+([a-zA-Z_][a-zA-Z0-9_.]*)\s+import/g,
    /\bfrom\s+(\.+[a-zA-Z0-9_.]*)\s+import/g,
  ];

  for (const pattern of [...jsPatterns, ...javaPatterns, ...pythonPatterns]) {
    for (const match of cleaned.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier) {
        specifiers.add(specifier);
      }
    }
  }

  return [...specifiers].sort();
}

function resolveImport(
  projectRoot: string,
  fromFile: string,
  specifier: string,
  fileSet: Set<string>,
  resolver: ImportResolver,
): string | null {
  for (const base of importCandidateBases(projectRoot, fromFile, specifier, resolver)) {
    const resolved = resolveSourceCandidate(base, fileSet);
    if (resolved) {
      return resolved;
    }
  }
  return null;
}

/**
 * The graph as if the files a change removes (deleted, or renamed away) were still there: every import that names one
 * points at it. A graph built after the change holds such an import as `unresolved`, one built before it as `imports`;
 * both come out the same, by the resolution the build itself uses, so "nobody imports it" is never just the graph's age.
 */
export async function withRemovedFiles(projectRoot: string, graph: GraphData, removedFiles: readonly string[]): Promise<GraphData> {
  if (removedFiles.length === 0) return graph;
  const removed = new Set(removedFiles);
  const fileSet = new Set([...graph.nodes.map((node) => node.path), ...removed]);
  const resolvers = await loadResolvers(projectRoot);
  const imported = new Set<string>();
  const edges = graph.edges.map((edge) => {
    const target = resolveImport(projectRoot, edge.from, edge.specifier, fileSet, pickResolver(resolvers, getLanguage(edge.from)));
    if (target === null || !removed.has(target)) return edge;
    imported.add(target);
    return { ...edge, to: target, kind: "imports" as const };
  });
  const known = new Set(graph.nodes.map((node) => node.path));
  const added = [...removed].filter((file) => !known.has(file) && imported.has(file))
    .map((file): GraphNode => ({ id: file, kind: "file", path: file, language: getLanguage(file) }));
  return { ...graph, nodes: [...graph.nodes, ...added], edges };
}

function resolveAssetImport(
  projectRoot: string,
  fromFile: string,
  specifier: string,
  resolver: ImportResolver,
  checkoutBoundaries: Map<string, boolean>,
): string | null {
  for (const candidate of importCandidateBases(projectRoot, fromFile, specifier, resolver)) {
    const extension = path.posix.extname(candidate);
    if (ASSET_EXTENSIONS.includes(extension) && existsSync(path.join(projectRoot, candidate))
      && !inNestedCheckout(projectRoot, candidate, checkoutBoundaries)) {
      return candidate;
    }
  }
  return null;
}

function inNestedCheckout(projectRoot: string, candidate: string, boundaries: Map<string, boolean>): boolean {
  let parent = path.posix.dirname(candidate);
  while (parent !== "." && parent !== ".." && !parent.startsWith("../") && parent !== "/") {
    let isCheckout = boundaries.get(parent);
    if (isCheckout === undefined) {
      // An asset may live in a directory ignored by the source-file walk.
      try {
        const marker = lstatSync(path.join(projectRoot, parent, ".git"), { throwIfNoEntry: false });
        isCheckout = marker?.isFile() === true || marker?.isDirectory() === true;
        boundaries.set(parent, isCheckout);
      } catch {
        return true;
      }
    }
    if (isCheckout) return true;
    parent = path.posix.dirname(parent);
  }
  return false;
}

function importCandidateBases(
  projectRoot: string,
  fromFile: string,
  specifier: string,
  resolver: ImportResolver,
): string[] {
  const normalizedSpecifier = stripImportSuffix(specifier);
  // Relative specifiers are filesystem-relative for TS/JS, but Python uses
  // dotted-level semantics (`.x`, `..a.b`) — hand those to the Python resolver.
  if (normalizedSpecifier.startsWith(".") && getLanguage(fromFile) !== "python") {
    const fromDir = path.posix.dirname(fromFile);
    return [normalizePath(path.posix.normalize(path.posix.join(fromDir, normalizedSpecifier)))];
  }
  return resolver.candidateBases(normalizedSpecifier, fromFile)
    .map((candidate) => normalizePath(path.relative(projectRoot, path.join(projectRoot, candidate))));
}

function resolveSourceCandidate(base: string, fileSet: Set<string>): string | null {
  const candidates = [
    base,
    ...SOURCE_RESOLUTION_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...SOURCE_RESOLUTION_EXTENSIONS.map((extension) => path.posix.join(base, `index${extension}`)),
    // Python package: `pkg` → `pkg/__init__.py`. Harmless for other languages
    // (never present in their file sets), so TS/JS resolution is unchanged.
    path.posix.join(base, "__init__.py"),
  ];

  return candidates.find((candidate) => fileSet.has(candidate)) ?? null;
}

function stripImportSuffix(specifier: string): string {
  const queryIndex = specifier.indexOf("?");
  const hashIndex = specifier.indexOf("#", 1);
  const cutIndex = [queryIndex, hashIndex].filter((index) => index >= 0).sort((a, b) => a - b)[0];
  return cutIndex === undefined ? specifier : specifier.slice(0, cutIndex);
}

// Build every per-language resolver once. Source roots for Java are parsed a
// single time here and captured in the resolver closure (no per-file re-parse).
async function loadResolvers(projectRoot: string): Promise<ResolverSet> {
  const tsconfig = await loadTsconfigResolver(projectRoot);
  const java = await loadJavaResolver(projectRoot);
  const python = loadPythonResolver(projectRoot);
  return { tsconfig, java, python };
}

function pickResolver(resolvers: ResolverSet, language: string): ImportResolver {
  if (language === "java") {
    return resolvers.java;
  }
  if (language === "python") {
    return resolvers.python;
  }
  return resolvers.tsconfig;
}

// Java resolver — maps a fully-qualified name `a.b.C` to `<sourceRoot>/a/b/C`
// (dots→slashes) for each discovered source root; `resolveSourceCandidate`
// appends `.java`. Source roots come from `pom.xml` (Gradle: T5), defaulting to
// the Maven conventions when build config is absent/unparseable.
async function loadJavaResolver(projectRoot: string): Promise<ImportResolver> {
  const roots = await discoverJavaSourceRoots(projectRoot);
  return createJavaResolver(roots);
}

async function discoverJavaSourceRoots(projectRoot: string): Promise<string[]> {
  const pomPath = path.join(projectRoot, "pom.xml");
  if (existsSync(pomPath)) {
    try {
      const roots = parseMavenSourceRoots(await readFile(pomPath, "utf8"));
      if (roots.length > 0) {
        return roots;
      }
    } catch {
      // Unparseable pom ⇒ fall back to conventions.
    }
  }
  for (const gradleName of ["build.gradle", "build.gradle.kts"]) {
    const gradlePath = path.join(projectRoot, gradleName);
    if (existsSync(gradlePath)) {
      try {
        const roots = parseGradleSourceRoots(await readFile(gradlePath, "utf8"));
        if (roots.length > 0) {
          return roots;
        }
      } catch {
        // Unparseable build script ⇒ fall back to conventions.
      }
    }
  }
  return ["src/main/java", "src/test/java"];
}

function createJavaResolver(sourceRoots: string[]): ImportResolver {
  return {
    matchesAlias() {
      return false;
    },
    candidateBases(specifier) {
      // Wildcard `import a.b.*;` is a package reference, not a file — never
      // fabricate a file edge for it (it is tracked as `unresolved` instead).
      if (specifier.endsWith(".*")) {
        return [];
      }
      const relative = specifier.split(".").join("/");
      return sourceRoots.map((root) => normalizePath(path.posix.join(root, relative)));
    },
  };
}

// Python resolver — resolves dotted modules against the project root (and `src/`
// when present), plus relative imports against the importing file's package.
// `resolveSourceCandidate` appends `.py` / `__init__.py`.
function loadPythonResolver(projectRoot: string): ImportResolver {
  const hasSrc = existsSync(path.join(projectRoot, "src"));
  return createPythonResolver(hasSrc);
}

function createPythonResolver(hasSrc: boolean): ImportResolver {
  const roots = hasSrc ? ["", "src"] : [""];
  return {
    matchesAlias() {
      return false;
    },
    candidateBases(specifier, fromFile) {
      if (specifier.startsWith(".")) {
        // Relative import: leading dots = level. 1 dot = the importing file's
        // package; each extra dot walks one package up. The remaining dotted
        // path (if any) is appended as sub-packages.
        const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
        const rest = specifier.slice(dots);
        let baseDir = path.posix.dirname(fromFile);
        for (let level = 1; level < dots; level += 1) {
          baseDir = path.posix.dirname(baseDir);
        }
        const suffix = rest ? rest.split(".").join("/") : "";
        const base = suffix ? path.posix.join(baseDir, suffix) : baseDir;
        return [normalizePath(base)];
      }
      const relative = specifier.split(".").join("/");
      return roots.map((root) =>
        normalizePath(root ? path.posix.join(root, relative) : relative),
      );
    },
  };
}

// Parse Maven source roots from a `pom.xml` string (repo-relative, POSIX).
// - single module: honors `<build><sourceDirectory>` / `<testSourceDirectory>`,
//   defaulting to `src/main/java` / `src/test/java`.
// - multi-module: unions each `<module>`'s conventional roots.
// Lightweight string/regex scan — no XML dependency, graceful on malformed input.
export function parseMavenSourceRoots(pomXml: string): string[] {
  // Always try the Maven conventions — real poms often only reference the source
  // dir via a `${project.build.sourceDirectory}` property inside a plugin config
  // (which resolves to `src/main/java`), so the conventions must be present even
  // when an explicit-looking `<sourceDirectory>` tag exists.
  const roots = new Set<string>(["src/main/java", "src/test/java"]);

  for (const match of pomXml.matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)) {
    const moduleDir = match[1]?.trim();
    if (moduleDir && !moduleDir.includes("${")) {
      roots.add(normalizePath(path.posix.join(moduleDir, "src/main/java")));
      roots.add(normalizePath(path.posix.join(moduleDir, "src/test/java")));
    }
  }

  // Union any explicit, literal source-dir overrides. Skip Maven property
  // placeholders (`${...}`) — they cannot be statically resolved to a real path.
  for (const tag of ["sourceDirectory", "testSourceDirectory"]) {
    const pattern = new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "g");
    for (const match of pomXml.matchAll(pattern)) {
      const dir = match[1]?.trim();
      if (dir && !dir.includes("${")) {
        roots.add(normalizePath(dir));
      }
    }
  }

  return [...roots];
}

// Parse Gradle source roots from a `build.gradle`/`build.gradle.kts` string.
// Reads `srcDirs` entries from `sourceSets { … { java { srcDirs … } } }` in both
// the Groovy DSL (`srcDirs 'a', 'b'`) and the Kotlin DSL (`srcDirs("a", "b")`).
// Falls back to the Maven-layout conventions when no `srcDirs` are declared.
export function parseGradleSourceRoots(buildGradle: string): string[] {
  const roots = new Set<string>();
  for (const match of buildGradle.matchAll(/srcDirs\s*\(?\s*([^)\n]+)/g)) {
    for (const quoted of (match[1] ?? "").matchAll(/['"]([^'"]+)['"]/g)) {
      const dir = quoted[1]?.trim();
      if (dir) {
        roots.add(normalizePath(dir));
      }
    }
  }
  if (roots.size === 0) {
    roots.add("src/main/java");
    roots.add("src/test/java");
  }
  return [...roots];
}

// GDGRAPH-3 (W7): the root `tsconfig.json` may itself declare no
// `paths`/`baseUrl` and instead `extends` a shared base config (common in a
// monorepo with one `tsconfig.base.json` carrying the alias map for every
// package). Before this fix, only the root config's own `compilerOptions`
// were read — an inherited alias resolved to nothing, silently, with no
// error. `resolveTsconfigOptions` below walks the `extends` chain, merging
// `baseUrl`/`paths` so an inherited alias resolves the same way `tsc` itself
// would for it.
const TSCONFIG_EXTENDS_MAX_DEPTH = 10;

// GDGRAPH-3 fix round 2 (R2-2): `baseUrl` and `paths` are tracked as two
// SEPARATE properties of the whole `extends` chain, matching `tsc`'s actual
// resolution (verified against `tsc --traceResolution`):
//   - `baseUrl`: the EFFECTIVE baseUrl of the chain — the nearest (most
//     child-ward) config that sets one, full stop. It does not matter which
//     config declared the `paths` that ended up effective; ANY config in the
//     chain setting `baseUrl` makes every mapping resolve against it.
//   - `pathsBasePath`: the directory of whichever config declares the
//     (wholesale, nearest-wins) `paths` map that ended up effective. This is
//     the fallback used ONLY when NO config anywhere in the chain sets
//     `baseUrl`.
// Each mapping's final `base` (`effectiveBaseUrl ?? pathsBasePath`) can only
// be computed once the whole chain is known, so `resolveTsconfigOptions`
// leaves it unset and `loadTsconfigResolver` fills it in on the fully merged
// result below.
type TsconfigOptions = {
  baseUrl: string | null;
  paths: Array<{ pattern: string; targets: string[] }>;
  pathsBasePath: string | null;
};

async function loadTsconfigResolver(projectRoot: string): Promise<ImportResolver> {
  const empty = createTsconfigResolver(null, []);
  const tsconfigPath = path.join(projectRoot, "tsconfig.json");
  if (!existsSync(tsconfigPath)) {
    return empty;
  }

  const resolved = await resolveTsconfigOptions(tsconfigPath, new Set<string>(), 0, projectRoot);
  if (!resolved) {
    return empty;
  }
  const base = resolved.baseUrl ?? resolved.pathsBasePath ?? "";
  const paths: PathMapping[] = resolved.paths.map((mapping) => ({ ...mapping, base }));
  return createTsconfigResolver(resolved.baseUrl, paths);
}

// GDGRAPH-3 fix round 1 (F6): `baseUrl` and `paths` are each resolved relative
// to the config file that DECLARES them, not relative to the project root —
// the same rule `tsc` itself follows. A config in a subdirectory
// (`config/tsconfig.base.json`) declaring `baseUrl: ".."` means "one level up
// from `config/`" (the project root), never a literal `".."` measured from the
// project root (which would escape it entirely). `toProjectRelativeDir` below
// converts an absolute directory into this resolver's project-root-relative,
// posix, no-leading-"./" convention ("" means the project root itself) so
// every `baseUrl`/mapping `base` this module carries is expressed in the same
// coordinate space regardless of which file in the `extends` chain declared
// it.
function toProjectRelativeDir(projectRoot: string, absoluteDir: string): string {
  const relative = normalizePath(path.relative(projectRoot, absoluteDir)).replace(/^\.\//, "");
  return relative === "." ? "" : relative;
}

async function readTsconfigJson(
  configPath: string,
): Promise<{ compilerOptions?: { baseUrl?: unknown; paths?: unknown }; extends?: unknown } | null> {
  try {
    const raw = await readFile(configPath, "utf8");
    return JSON.parse(stripJsonComments(raw)) as {
      compilerOptions?: { baseUrl?: unknown; paths?: unknown };
      extends?: unknown;
    };
  } catch {
    return null;
  }
}

// A relative/local `extends` ("./tsconfig.base.json", "../base.json") is
// resolved against the EXTENDING config's own directory — the same rule
// `tsc` uses — and gets a `.json` suffix when the specifier omits one. A
// bare package specifier (no leading "." or "/", e.g. "@tsconfig/node20")
// is intentionally left unresolved here: following it would mean
// replicating node_modules package resolution inside this cheap, dependency-
// light graph-build resolver. It is skipped, not treated as an error — the
// chain simply stops contributing inherited `paths`/`baseUrl` from that link.
function resolveTsconfigExtendsPath(configDir: string, extendsSpecifier: string): string | null {
  if (!extendsSpecifier.startsWith(".") && !extendsSpecifier.startsWith("/")) {
    return null;
  }
  const resolved = path.resolve(configDir, extendsSpecifier);
  return resolved.endsWith(".json") ? resolved : `${resolved}.json`;
}

// Depth-capped (10 hops — no real project chains that deep) and cycle-guarded
// (a config that `extends` back to one already on the current chain stops
// walking rather than looping forever). `baseUrl`/`paths` are each replaced
// wholesale by a child that declares them (TS's own `extends` semantics —
// not a deep merge), inherited unchanged from the base otherwise. Any parse
// failure at any link degrades that link to "nothing inherited", never a
// thrown error that would take the whole graph build down.
async function resolveTsconfigOptions(
  configPath: string,
  visited: Set<string>,
  depth: number,
  projectRoot: string,
): Promise<TsconfigOptions | null> {
  const resolvedPath = path.resolve(configPath);
  if (depth > TSCONFIG_EXTENDS_MAX_DEPTH || visited.has(resolvedPath)) {
    return null;
  }
  visited.add(resolvedPath);

  const parsed = await readTsconfigJson(resolvedPath);
  if (!parsed) {
    return null;
  }

  let inherited: TsconfigOptions | null = null;
  if (typeof parsed.extends === "string") {
    const basePath = resolveTsconfigExtendsPath(path.dirname(resolvedPath), parsed.extends);
    if (basePath) {
      inherited = await resolveTsconfigOptions(basePath, visited, depth + 1, projectRoot);
    }
  }

  // R2-2: `baseUrl` resolves relative to THIS config's own directory when
  // THIS config sets one — never the project root and never some other
  // config's directory. `declaringDir` is this config's own directory,
  // already expressed in the resolver's project-root-relative convention;
  // it is the `pathsBasePath` candidate when THIS config declares `paths`.
  const configDir = path.dirname(resolvedPath);
  const declaringDir = toProjectRelativeDir(projectRoot, configDir);

  const options = parsed.compilerOptions ?? {};
  const ownBaseUrl = typeof options.baseUrl === "string"
    ? toProjectRelativeDir(projectRoot, path.resolve(configDir, options.baseUrl))
    : null;
  // Child overrides parent per field: this config's own `baseUrl` wins when
  // present, otherwise the (already-resolved) inherited one, otherwise none.
  // This is the EFFECTIVE baseUrl of the chain as seen from this level —
  // since a config's own fields are computed only after its `extends`
  // ancestor has already been fully resolved, the outermost caller's return
  // value carries the true effective baseUrl for the whole chain.
  const baseUrl = ownBaseUrl ?? inherited?.baseUrl ?? null;

  const ownPaths = isRecord(options.paths)
    ? Object.entries(options.paths)
        .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]))
        .map(([pattern, targets]) => ({
          pattern,
          targets: targets.filter((target): target is string => typeof target === "string"),
        }))
    : null;
  // `paths` is replaced wholesale by a child that declares its own (never
  // merged with the parent's). Crucially, the `base` those mappings resolve
  // against is NOT decided here: whether it ends up being THIS config's
  // directory depends on whether ANY config anywhere in the chain (including
  // ones not yet visited further up) sets `baseUrl`, which isn't known until
  // the whole chain unwinds. So only `pathsBasePath` (this declaring config's
  // own directory) is tracked here, and the real `base` is filled in once by
  // `loadTsconfigResolver` from the final `baseUrl ?? pathsBasePath`.
  const paths = ownPaths ?? inherited?.paths ?? [];
  const pathsBasePath = ownPaths ? declaringDir : (inherited?.pathsBasePath ?? null);
  return { baseUrl, paths, pathsBasePath };
}

function createTsconfigResolver(baseUrl: string | null, mappings: PathMapping[]): ImportResolver {
  return {
    matchesAlias(specifier) {
      const normalizedSpecifier = stripImportSuffix(specifier);
      return mappings.some((mapping) => matchPathPattern(mapping.pattern, normalizedSpecifier) !== null);
    },
    candidateBases(specifier) {
      const normalizedSpecifier = stripImportSuffix(specifier);
      const candidates: string[] = [];
      for (const mapping of mappings) {
        const match = matchPathPattern(mapping.pattern, normalizedSpecifier);
        if (match === null) {
          continue;
        }
        for (const target of mapping.targets) {
          candidates.push(applyPathTarget(mapping.base, target, match));
        }
      }
      if (baseUrl !== null) {
        candidates.push(normalizePath(path.posix.join(baseUrl, normalizedSpecifier)));
      }
      return [...new Set(candidates.map((candidate) => candidate.replace(/^\.\//, "")))];
    },
  };
}

function matchPathPattern(pattern: string, specifier: string): string | null {
  const starIndex = pattern.indexOf("*");
  if (starIndex < 0) {
    return pattern === specifier ? "" : null;
  }

  const prefix = pattern.slice(0, starIndex);
  const suffix = pattern.slice(starIndex + 1);
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) {
    return null;
  }
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

function applyPathTarget(base: string, target: string, wildcard: string): string {
  const replaced = target.includes("*") ? target.replace("*", wildcard) : target;
  return normalizePath(path.posix.normalize(path.posix.join(base, replaced)));
}

function stripJsonComments(source: string): string {
  let out = "";
  let i = 0;
  let quote: '"' | "'" | null = null;

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (quote) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (char === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      i += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }

    out += char;
    i += 1;
  }

  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function writeGraph(projectRoot: string, graph: GraphData, dataDir?: string): Promise<void> {
  const storageDir = gdgraphStorageDir(projectRoot, dataDir);
  const artifactsDir = gdgraphArtifactsDir(projectRoot, dataDir);
  await mkdir(storageDir, { recursive: true });
  await mkdir(artifactsDir, { recursive: true });

  await writeFile(
    path.join(storageDir, "nodes.jsonl"),
    graph.nodes.map((node) => JSON.stringify(node)).join("\n") + "\n",
    "utf8",
  );
  await writeFile(
    path.join(storageDir, "edges.jsonl"),
    graph.edges.map((edge) => JSON.stringify(edge)).join("\n") + "\n",
    "utf8",
  );
  await writeFile(
    path.join(artifactsDir, "module-map.json"),
    JSON.stringify(buildModuleMap(graph), null, 2) + "\n",
    "utf8",
  );
}

async function writeSummary(
  projectRoot: string,
  graph: GraphData,
  collection: SourceCollection,
  dataDir?: string,
): Promise<string> {
  const artifactsDir = gdgraphArtifactsDir(projectRoot, dataDir);
  await mkdir(artifactsDir, { recursive: true });

  const unresolved = graph.edges.filter((edge) => edge.kind === "unresolved");
  const imports = graph.edges.filter((edge) => edge.kind === "imports");
  const assets = graph.edges.filter((edge) => edge.kind === "asset");
  const codeNodes = graph.nodes.filter((node) => node.kind === "file");
  const assetNodes = graph.nodes.filter((node) => node.kind === "asset");
  // Resolution is measured over ALL extracted specifiers (resolved + unresolved).
  // Non-relative Java/Python imports that fail to resolve are now recorded as
  // `unresolved` edges (not dropped), so this denominator is honest. When zero
  // imports were extracted the rate is `n/a` — never a false `100%` from `0/0`.
  const importTotal = imports.length + unresolved.length;
  const resolutionDisplay = importTotal > 0
    ? `${Math.round((imports.length / importTotal) * 1000) / 10}%`
    : "n/a";
  const moduleRows = Object.entries(buildModuleMap({ nodes: codeNodes, edges: graph.edges }))
    .map(([moduleName, files]) => ({ moduleName, files: files.length }))
    .sort((a, b) => b.files - a.files)
    .slice(0, 20)
    .map((item) => `| ${item.moduleName} | ${item.files} |`)
    .join("\n");
  const unresolvedRows = Object.entries(groupBy(unresolved, (edge) => unresolvedType(edge.specifier)))
    .sort((a, b) => b[1].length - a[1].length)
    .map(([type, items]) => `| ${type} | ${items.length} |`)
    .join("\n");
  const skippedList = collection.skippedDirectories.length > 0
    ? collection.skippedDirectories.slice(0, 30).map((dir) => `- \`${dir}\``).join("\n")
    : "- none";
  const summaryPath = path.join(artifactsDir, "summary.md");
  const content = `# gdgraph Summary

## Stats

- Source files indexed: ${codeNodes.length}
- Imported asset files indexed: ${assetNodes.length}
- Total nodes: ${graph.nodes.length}
- Edges: ${graph.edges.length}
- Import edges: ${imports.length}
- Asset edges: ${assets.length}
- Unresolved imports: ${unresolved.length}
- Import resolution: ${resolutionDisplay}
- Skipped generated/static directories: ${collection.skippedDirectories.length}

## Top Modules

| Module | Source Files |
|---|---:|
${moduleRows || "| _none_ | 0 |"}

## Unresolved By Type

| Type | Count |
|---|---:|
${unresolvedRows || "| _none_ | 0 |"}

## Skipped Directories

${skippedList}

## Generated Files

- \`.metaproject/data/gdgraph/storage/nodes.jsonl\`
- \`.metaproject/data/gdgraph/storage/edges.jsonl\`
- \`.metaproject/data/gdgraph/artifacts/module-map.json\`

## Next Commands

\`\`\`bash
keryx gdgraph query cycles
keryx gdgraph query orphans
keryx gdgraph affected <file>
\`\`\`
`;

  await writeFile(summaryPath, content, "utf8");
  return summaryPath;
}

function buildModuleMap(graph: GraphData): Record<string, string[]> {
  const modules: Record<string, string[]> = {};
  for (const node of graph.nodes.filter((item) => item.kind === "file")) {
    const [first, second] = node.path.split("/");
    const moduleName = first === "src" && second ? second : first ?? "root";
    modules[moduleName] ??= [];
    modules[moduleName].push(node.path);
  }
  return modules;
}

function getLanguage(file: string): "typescript" | "javascript" | "java" | "python" {
  if (file.endsWith(".ts") || file.endsWith(".tsx")) {
    return "typescript";
  }
  if (file.endsWith(".java")) {
    return "java";
  }
  if (file.endsWith(".py")) {
    return "python";
  }
  return "javascript";
}

function groupBy<T>(items: T[], getKey: (item: T) => string): Record<string, T[]> {
  const grouped: Record<string, T[]> = {};
  for (const item of items) {
    const key = getKey(item);
    grouped[key] ??= [];
    grouped[key].push(item);
  }
  return grouped;
}

function unresolvedType(specifier: string): string {
  const stripped = stripImportSuffix(specifier);
  const extension = path.posix.extname(stripped);
  if (extension) {
    return extension;
  }
  if (specifier.startsWith(".")) {
    return "relative-code";
  }
  return "package";
}

function normalizePath(value: string): string {
  return value.split(path.sep).join("/");
}
