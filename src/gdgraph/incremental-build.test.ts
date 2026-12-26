// A build that reuses per-file results must write what a build without them writes, byte for byte.
//
// Every case builds twice from the same tree: warm, on the cache an earlier build left, and with the cache off in an
// empty directory. The symbol layer runs on a small fake extractor (the real grammars are an optional install), and its
// reference is the whole-graph path — an adapter with only `run` — so the per-file writer is held to it as well.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CapabilityAdapter } from "../capability/seam";
import { buildGraph, IMPORT_CACHE_FILE, IMPORT_CACHE_VERSION } from "./build";
import { GDGRAPH_CORE_SOURCES } from "./core-sources";
import { enrichBuildWithSymbols, groupsInCallOrder, SYMBOL_CACHE_FILE, SYMBOL_CACHE_VERSION, type SourceFile } from "./enrich";
import { openFileCache } from "./file-cache";
import type { BuildInput, FileRecord, IncrementalSymbolAdapter } from "./treesitter/adapter";
import { compareCalls, compareSymbols, resolveCrossFileCalls } from "./treesitter/extract";
import type { CallEdge, SymbolLayer, SymbolNode } from "./types";

const FILES: Record<string, string> = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["src/lib/*"] } } }),
  "src/app.ts": 'import { helper } from "@lib/helper";\nimport type { Shape } from "./shape";\nimport "./missing";\nfunction main() { helper(); later(); shared(); }\n',
  "src/lib/helper.ts": "export function helper() { inner(); }\nfunction inner() {}\n",
  "src/alt/helper.ts": "export function other() {}\n",
  "src/shape.ts": "export type Shape = { name: string };\nfunction shared() {}\n",
  // Two symbols with one name, so ids carry a line number, and text beyond ASCII.
  "src/twice.ts": 'function twin() { helper(); }\nfunction twin() { "привет".at(0); }\n',
  // Sorts between `src/app.ts` and `src/app.ts#main`.
  "src/app.ts copy.ts": "function copied() { main(); }\n",
  "tool.py": "from src import x\n",
  ".metaproject/wiki/components/src-lib.md": "# lib\nVersion: 1.0.0\nType: component\nStatus: accepted\nDescribes:\n  - src/lib/**\n",
};
const SOURCE_COUNT = Object.keys(FILES).filter((file) => /\.(ts|py)$/.test(file)).length;

let base: string;
let root: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "gdgraph-incremental-"));
  root = path.join(base, "project");
  for (const [file, content] of Object.entries(FILES)) await write(file, content);
});
afterEach(() => rm(base, { recursive: true, force: true }));

async function write(file: string, content: string | Uint8Array): Promise<void> {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

function fakeExtract({ path: filePath, content }: FileRecord): SymbolLayer {
  const declarations = [...content.matchAll(/function (\w+)\(\) \{(.*)\}/g)];
  const names = declarations.map((match) => match[1] ?? "");
  const symbols = declarations.map((match, index): SymbolNode => {
    const name = match[1] ?? "";
    const line = content.slice(0, match.index).split("\n").length;
    const repeated = names.indexOf(name) !== names.lastIndexOf(name);
    return {
      id: `${filePath}#${name}${repeated ? `@${line}` : ""}`,
      kind: index % 2 === 0 ? "function" : "method",
      path: filePath,
      name,
      container: null,
      startLine: line,
      endLine: line,
      language: filePath.endsWith(".py") ? "python" : "typescript",
      signature: `${name}()`,
    };
  });
  const calls = new Map<string, CallEdge>();
  const add = (kind: CallEdge["kind"], from: string, to: string): void => {
    const id = `${kind}:${from}=>${to}`;
    calls.set(id, { id, from, to, kind, resolved: kind !== "unresolved-call" });
  };
  for (const symbol of symbols) add("defines", filePath, symbol.id);
  for (const [index, match] of declarations.entries()) {
    for (const call of (match[2] ?? "").matchAll(/([^\s(]+)\(/g)) {
      const own = symbols.find((symbol) => symbol.name === call[1]);
      const from = `${filePath}#${names[index]}`;
      if (own) add("calls", from, own.id);
      else add("unresolved-call", from, call[1] ?? "");
    }
  }
  return { symbols: symbols.sort(compareSymbols), calls: [...calls.values()].sort(compareCalls) };
}

function wholeGraphAdapter(): CapabilityAdapter<BuildInput, SymbolLayer> {
  return {
    id: "fake",
    isAvailable: async () => true,
    async run({ files }) {
      const layers = files.map(fakeExtract);
      const symbols = layers.flatMap((layer) => layer.symbols).sort(compareSymbols);
      return { symbols, calls: resolveCrossFileCalls(symbols, layers.flatMap((layer) => layer.calls)).sort(compareCalls) };
    },
  };
}

function perFileAdapter(parsed: string[], version: string): IncrementalSymbolAdapter {
  return {
    ...wholeGraphAdapter(),
    openExtraction: async () => ({
      version,
      handles: (filePath) => filePath.endsWith(".ts"),
      extract(file) {
        parsed.push(file.path);
        return fakeExtract(file);
      },
    }),
  };
}

async function sourceFiles(): Promise<SourceFile[]> {
  const files = (await readdir(root, { recursive: true })).filter((file) => file.endsWith(".ts"));
  return files.map((file) => {
    const content = readFileSync(path.join(root, file), "utf8");
    const source = { content, contentHash: createHash("sha256").update(content).digest("hex") };
    return { path: file, contentHash: source.contentHash, read: async () => source };
  });
}

type Built = { output: Record<string, string>; imports: number; parsed: string[] };

async function outputOf(dataDir: string): Promise<Record<string, string>> {
  const files = (await readdir(dataDir, { recursive: true })).filter((file) => /\.(jsonl|json|md)$/.test(file)).sort();
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, await readFile(path.join(dataDir, file), "utf8")] as const)));
}

async function warmBuild(dataDir = path.join(base, "data"), version = "v1"): Promise<Built> {
  const { extracted } = await buildGraph(root, { dataDir });
  const parsed: string[] = [];
  await enrichBuildWithSymbols(root, await sourceFiles(), { dataDir, resolve: async () => perFileAdapter(parsed, version) });
  return { output: await outputOf(dataDir), imports: extracted.imports, parsed: parsed.sort() };
}

async function coldOutput(): Promise<Record<string, string>> {
  const dataDir = await mkdtemp(path.join(base, "cold-"));
  await buildGraph(root, { dataDir, cache: false });
  await enrichBuildWithSymbols(root, await sourceFiles(), { dataDir, cache: false, resolve: async () => wholeGraphAdapter() });
  expect((await readdir(path.join(dataDir, "storage"))).filter((file) => !/\.jsonl?$/.test(file))).toEqual([]);
  return outputOf(dataDir);
}

describe("a build on an earlier build's cache", () => {
  const cases: Array<{ name: string; change: () => Promise<void>; reextracted: string[]; differs: boolean }> = [
    { name: "nothing changed", change: async () => {}, reextracted: [], differs: false },
    {
      name: "a file edited",
      change: () => write("src/lib/helper.ts", "export function helper() {}\nfunction inner2() { main(); }\n"),
      reextracted: ["src/lib/helper.ts"],
      differs: true,
    },
    {
      // `./missing` in app.ts now resolves, `later()` finds its target and `shared()` loses its only one.
      name: "a file added that unchanged files refer to",
      change: () => write("src/missing.ts", "function later() {}\nfunction shared() {}\n"),
      reextracted: ["src/missing.ts"],
      differs: true,
    },
    { name: "a file deleted", change: () => rm(path.join(root, "src/lib/helper.ts")), reextracted: [], differs: true },
    {
      name: "a file renamed",
      change: () => rename(path.join(root, "src/shape.ts"), path.join(root, "src/form.ts")),
      reextracted: ["src/form.ts"],
      differs: true,
    },
    {
      name: "the tsconfig paths changed",
      change: () => write("tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@lib/*": ["src/alt/*"] } } })),
      reextracted: [],
      differs: true,
    },
    {
      name: "a file that is not valid UTF-8",
      change: () => write("src/shape.ts", Buffer.from([0x2f, 0x2f, 0xff, 0xfe, 0x0a])),
      reextracted: ["src/shape.ts"],
      differs: true,
    },
  ];
  test.each(cases)("writes the same bytes as a cold one: $name", async ({ change, reextracted, differs }) => {
    const first = await warmBuild();
    expect(first.imports).toBe(SOURCE_COUNT);
    expect(first.parsed).toHaveLength(SOURCE_COUNT - 1); // tool.py has no grammar here.
    expect(Object.keys(first.output)).toContain("storage/calls.jsonl");

    await change();
    const second = await warmBuild();
    expect(second.output).toEqual(await coldOutput());
    expect(second.imports).toBe(reextracted.length);
    expect(second.parsed).toEqual(reextracted);
    expect(second.output["storage/edges.jsonl"] !== first.output["storage/edges.jsonl"]
      || second.output["storage/calls.jsonl"] !== first.output["storage/calls.jsonl"]).toBe(differs);

    const third = await warmBuild();
    expect([third.imports, third.parsed]).toEqual([0, []]);
    expect(third.output).toEqual(second.output);
  });

  test("the entry of a deleted file is dropped", async () => {
    await warmBuild();
    await rm(path.join(root, "src/twice.ts"));
    await warmBuild();
    for (const file of [IMPORT_CACHE_FILE, SYMBOL_CACHE_FILE]) {
      const stored = await readFile(path.join(base, "data", "storage", file), "utf8");
      expect(stored).toContain("src/app.ts");
      expect(stored).not.toContain("src/twice.ts");
    }
  });
});

describe("a cache that cannot be trusted", () => {
  const damage: Array<[string, (content: string) => string | null]> = [
    ["missing", () => null],
    ["empty", () => ""],
    ["cut short", (content) => content.slice(0, -40)],
    ["not a cache", () => "{}\nnonsense\n"],
    ["changed but still well-formed", (content) => content.replaceAll("helper", "hacker")],
    ["of another version", (content) => content.replace(/(imports|symbols):\d+/, "$1:0")],
  ];
  test.each(damage)("%s: every file is extracted again", async (_name, damaged) => {
    const first = await warmBuild();
    for (const file of [IMPORT_CACHE_FILE, SYMBOL_CACHE_FILE]) {
      const cachePath = path.join(base, "data", "storage", file);
      const before = await readFile(cachePath, "utf8");
      const content = damaged(before);
      expect(content).not.toBe(before);
      if (content === null) await rm(cachePath);
      else await writeFile(cachePath, content);
    }
    const second = await warmBuild();
    expect(second.output).toEqual(first.output);
    expect(second.imports).toBe(SOURCE_COUNT);
    expect(second.parsed).toEqual(first.parsed);
    expect((await warmBuild()).imports).toBe(0);
  });

  test("other grammars parse every file again", async () => {
    const first = await warmBuild();
    const second = await warmBuild(undefined, "v2");
    expect(second.parsed).toEqual(first.parsed);
    expect(second.imports).toBe(0);
  });
});

test("the cache lives in the storage directory of the given data dir, and no temporary file stays behind", async () => {
  const other = path.join(base, "elsewhere");
  await warmBuild(other);
  expect((await readdir(path.join(other, "storage"))).filter((file) => !/\.jsonl?$/.test(file)).sort()).toEqual([IMPORT_CACHE_FILE, SYMBOL_CACHE_FILE]);
  expect(existsSync(path.join(root, ".metaproject", "data"))).toBe(false);

  await buildGraph(root);
  expect(existsSync(path.join(root, ".metaproject", "data", "gdgraph", "storage", IMPORT_CACHE_FILE))).toBe(true);
});

test("the copied core runner, which has no cache module, builds the same file graph cold every time", async () => {
  const core = path.join(base, "core");
  await mkdir(core);
  for (const file of GDGRAPH_CORE_SOURCES) await copyFile(path.join(import.meta.dir, file), path.join(core, file));
  const copied = (await import(path.join(core, "build.ts"))) as { buildGraph: typeof buildGraph };
  const dataDir = path.join(base, "copied");
  for (let run = 0; run < 2; run += 1) {
    expect((await copied.buildGraph(root, { dataDir })).extracted.imports).toBe(SOURCE_COUNT);
  }
  const cold = await coldOutput();
  const output = await outputOf(dataDir);
  expect(Object.keys(output).sort()).toEqual(["artifacts/module-map.json", "artifacts/summary.md", "storage/edges.jsonl", "storage/nodes.jsonl"]);
  for (const [file, content] of Object.entries(output)) expect(content).toBe(cold[file] ?? "");
  expect(existsSync(path.join(dataDir, "storage", IMPORT_CACHE_FILE))).toBe(false);
});

test("a cache entry answers only for its own path and content", async () => {
  const file = path.join(base, "unit.cache");
  const cache = await openFileCache(file, ["k"]);
  cache.put('odd\t"path"\n.ts', "h1", ['{"a":"\\t"}', "[]"]);
  await cache.save();

  const reopened = await openFileCache(file, ["k"]);
  expect(reopened.get('odd\t"path"\n.ts', "h1")?.map(String)).toEqual(['{"a":"\\t"}', "[]"]);
  expect(reopened.get('odd\t"path"\n.ts', "h2")).toBeNull();
  expect(reopened.get("other.ts", "h1")).toBeNull();
  expect((await openFileCache(file, ["k2"])).get('odd\t"path"\n.ts', "h1")).toBeNull();
});

test("only a path that sorts before another file's symbols shares its group", () => {
  const files = ["a.ts", "a.ts copy.ts", "a.ts#b.ts", "a.ts.ts", "a.tsx", "b.ts"].map((file) => ({ path: file }));
  expect(groupsInCallOrder(files).map((group) => group.map((file) => file.path))).toEqual([
    ["a.ts", "a.ts copy.ts", "a.ts#b.ts"], ["a.ts.ts"], ["a.tsx"], ["b.ts"],
  ]);
});

// A cache written by yesterday's extractor is wrong today. If this fails you changed code that decides what one file
// yields: raise the version next to it (unless the result is provably the same), then pin the new digest.
test("the extractors are the ones the cache versions stand for", () => {
  const digest = (...texts: string[]): string => {
    const code = texts.join("\n").split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("//"));
    return createHash("sha256").update(code.join("\n")).digest("hex").slice(0, 16);
  };
  const source = (file: string): string => readFileSync(path.join(import.meta.dir, file), "utf8");
  const between = (text: string, from: string, to: string): string => {
    const [start, end] = [text.indexOf(from), text.indexOf(to)];
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return text.slice(start, end);
  };
  const imports = between(source("build.ts"), "function extractImportRecords(", "function resolveImport(");
  const stored = between(source("enrich.ts"), "type StoredSymbols =", "function compareText(");
  expect({
    imports: [IMPORT_CACHE_VERSION, digest(imports)],
    symbols: [SYMBOL_CACHE_VERSION, digest(source("treesitter/extract.ts"), source("treesitter/grammars.ts"), stored)],
  }).toEqual({ imports: [1, "3800a7f0eccfcc78"], symbols: [1, "15550eb1efd59b3b"] });
});
