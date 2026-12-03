import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { ProjectMetadata, ProjectMetadataLayer as Layer } from "../contracts/project-metadata";
import { checkGraphStaleness } from "../gdgraph/service";
import { readWikiFreshnessMetric } from "../health/service";
import { readMetaprojectManifest, readMetaprojectState } from "../lib/metaproject-state";

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

async function fileSize(file: string): Promise<number | undefined> {
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error(`${path.basename(file)} is not a file`);
    return info.size;
  } catch (error) {
    if (record(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function graphStatus(cwd: string): Promise<Layer> {
  const nodes = path.join(cwd, ".metaproject/data/gdgraph/storage/nodes.jsonl");
  if (await fileSize(nodes) === undefined) return { state: "missing", reason: "The code graph has not been built." };
  const result = await checkGraphStaleness(cwd);
  return result.status === "fresh" ? { state: "current" } : { state: result.status, reason: result.reasons.join("; ") };
}

async function countCurrentReferences(cwd: string, paths: readonly string[]): Promise<number> {
  try {
    const { refreshPages } = await import("../wiki/refresh");
    const { resolveGitHead } = await import("../sync/provenance");
    const result = await refreshPages({ cwd, head: await resolveGitHead(cwd), dryRun: true, onlyPages: new Set(paths) });
    return result.source.status === "fresh" ? result.unchanged : 0;
  } catch {
    // Optional recheck failed; keep the original findings visible.
    return 0;
  }
}

async function wikiStatus(cwd: string, now: Date, graph: Promise<Layer>): Promise<Layer> {
  const root = path.join(cwd, ".metaproject/data/wiki");
  const [size, queue, rotated] = await Promise.all(["freshness/latest.json", "freshness-queue.jsonl", "freshness-queue.1.jsonl"]
    .map((file) => fileSize(path.join(root, file))));
  const pending = (queue ?? 0) > 0 || (rotated ?? 0) > 0;
  if (size === undefined) return { state: "missing", pending, reason: "No Wiki freshness report yet." };
  const metric = await readWikiFreshnessMetric(cwd, { now: () => now });
  const actionable = metric.actionable ?? 0;
  if (metric.status === "no-report" || metric.status === "unreadable-report") return { state: "unknown", pending, reason: "Cannot read the Wiki freshness report." };
  if (pending) return { state: "stale", pending, actionable, reason: "Wiki changes are waiting to be checked." };
  if (metric.status === "stale-evidence") return { state: "stale", pending, actionable, reportExpired: true, reason: "The Wiki freshness report is out of date." };
  const paths = metric.referencePaths ?? [];
  const resolved = paths.length > 0 && (await graph).state === "current" ? await countCurrentReferences(cwd, paths) : 0;
  const remaining = actionable - resolved;
  if (remaining > 0) return {
    state: "stale", pending, actionable: remaining, references: (metric.references ?? 0) - resolved,
    reason: "The Wiki report lists pages needing attention.",
  };
  const confirmed = (metric.pagesFresh ?? 0) + resolved;
  return { state: confirmed > 0 && confirmed === metric.pagesTotal && !metric.pagesUndecidable ? "current" : "unknown", pending, actionable: remaining };
}

async function readArtifact(cwd: string, relative: string): Promise<unknown> {
  const file = path.join(cwd, ".metaproject/data", relative);
  if (await fileSize(file) === undefined) return undefined;
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

async function healthStatus(cwd: string): Promise<Layer> {
  const artifact = await readArtifact(cwd, "health/artifacts/latest.json");
  if (artifact === undefined) return { state: "missing", reason: "No Code Health report has been generated." };
  const revision = record(artifact) ? artifact.commit ?? artifact.gitRef : undefined;
  if (typeof revision !== "string" || !/^[a-f0-9]{7,40}$/i.test(revision)) return { state: "unknown", reason: "The Code Health report has no usable revision." };
  const { resolveGitHead } = await import("../sync/provenance");
  const head = await resolveGitHead(cwd);
  if (head.kind !== "resolved") return { state: "unknown", reason: "Cannot compare the Code Health report to Git HEAD." };
  return head.commit.startsWith(revision.toLowerCase())
    ? { state: "current", reason: "The report matches the Git revision; uncommitted changes are not checked." }
    : { state: "stale", reason: "The Code Health report is for a different Git revision." };
}

async function testingStatus(cwd: string): Promise<Layer> {
  const artifact = await readArtifact(cwd, "testing/context.json");
  if (artifact === undefined) return { state: "missing", reason: "No saved test context." };
  if (!record(artifact) || artifact.schemaVersion !== 1 || artifact.status !== "complete") {
    return { state: "unknown", reason: "The saved test context is unreadable or incomplete." };
  }
  const { computeTestingContext } = await import("../testing/service");
  const current = await computeTestingContext(cwd);
  if (current.status !== "complete") return { state: "unknown", reason: "The current test context could not be fully inspected." };
  const inputs = ["frameworks", "scripts", "configs", "testFiles", "ciFiles", "instructionFiles", "conventions"] as const;
  return inputs.every((key) => JSON.stringify(artifact[key]) === JSON.stringify(current[key]))
    ? { state: "current" } : { state: "stale", reason: "The detected test configuration differs from the saved context." };
}

async function memoryStatus(cwd: string): Promise<Layer> {
  const artifact = await readArtifact(cwd, "memory/index/index.json");
  if (artifact === undefined) return { state: "missing", reason: "No memory catalog has been generated." };
  if (!record(artifact) || artifact.catalogVersion !== 1 || typeof artifact.sourceFingerprint !== "string") {
    return { state: "unknown", reason: "The memory catalog has no usable fingerprint." };
  }
  const { checkMemoryCatalogFingerprint } = await import("../memory/service");
  const state = await checkMemoryCatalogFingerprint(cwd, artifact.sourceFingerprint);
  return { state, reason: state === "stale" ? "Memory entries changed since indexing." : state === "unknown" ? "Could not fully inspect memory entries." : undefined };
}

async function readLayer(config: unknown, check: () => Promise<Layer>): Promise<Layer> {
  if (!record(config) || config.enabled !== true) return { state: "disabled" };
  try {
    return await check();
  } catch (error) {
    return { state: "unknown", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Inspect the checkout without writing reports or touching the Wiki queue. */
export async function readProjectMetadata(cwd: string, now = new Date()): Promise<ProjectMetadata> {
  const state = readMetaprojectState(cwd);
  if (state.state === "absent") return { schemaVersion: 1, project: "absent" };
  if (state.state === "incomplete") return { schemaVersion: 1, project: "incomplete", reason: state.detail };
  const modules = readMetaprojectManifest(cwd)?.modules ?? {};
  if (!record(modules)) return { schemaVersion: 1, project: "incomplete", reason: "Invalid manifest module configuration." };
  const graphRead = readLayer(modules.gdgraph, () => graphStatus(cwd));
  const [graph, wiki, health, testing, memory] = await Promise.all([
    graphRead,
    readLayer(modules.gdwiki, () => wikiStatus(cwd, now, graphRead)),
    readLayer(modules.health, () => healthStatus(cwd)),
    readLayer(modules.testing, () => testingStatus(cwd)),
    readLayer(modules.memory, () => memoryStatus(cwd)),
  ]);
  return { schemaVersion: 1, project: "ready", graph, wiki, health, testing, memory };
}
