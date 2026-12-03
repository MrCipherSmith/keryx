import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readProjectMetadata } from "./project-metadata";

const roots: string[] = [];

async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-project-metadata-"));
  roots.push(root);
  return root;
}

async function put(root: string, file: string, text: string): Promise<string> {
  const target = path.join(root, ".metaproject", file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
  return target;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("distinguishes absent and unreadable project manifests", async () => {
  const root = await fixture();
  expect(await readProjectMetadata(root)).toMatchObject({ schemaVersion: 1, project: "absent" });
  await put(root, "metaproject.json", "null");
  expect(await readProjectMetadata(root)).toMatchObject({ schemaVersion: 1, project: "incomplete" });
});

test("skips disabled modules and identifies an enabled graph without a build", async () => {
  const root = await fixture();
  await put(root, "metaproject.json", JSON.stringify({ modules: { gdgraph: { enabled: true }, gdwiki: { enabled: false } } }));
  expect(await readProjectMetadata(root)).toMatchObject({ project: "ready", graph: { state: "missing" }, wiki: { state: "disabled" } });
});

test("reports a pending Wiki queue without modifying the report or consuming the queue", async () => {
  const root = await fixture();
  const now = new Date("2026-01-05T00:00:00Z");
  await put(root, "metaproject.json", JSON.stringify({ modules: { gdwiki: { enabled: true } } }));
  expect(await readProjectMetadata(root, now)).toMatchObject({ wiki: { state: "missing" } });
  const report = JSON.stringify({ generatedAt: now.toISOString(), totals: { pagesTotal: 1, pagesFresh: 1 }, pages: [], limitations: [] });
  const latest = await put(root, "data/wiki/freshness/latest.json", report);
  const backlog = "{\"rev\":\"pending\"}\n";
  const queue = await put(root, "data/wiki/freshness-queue.jsonl", backlog);
  expect(await readProjectMetadata(root, now)).toMatchObject({ wiki: { state: "stale", pending: true } });
  expect(await readFile(latest, "utf8")).toBe(report);
  expect(await readFile(queue, "utf8")).toBe(backlog);
  await writeFile(latest, "null");
  expect(await readProjectMetadata(root, now)).toMatchObject({ wiki: { state: "unknown" } });
});

test("counts actionable references independently of prose and advisory rows", async () => {
  const root = await fixture();
  const now = new Date("2026-01-05T00:00:00Z");
  await put(root, "metaproject.json", JSON.stringify({ modules: { gdwiki: { enabled: true } } }));
  await put(root, "data/wiki/freshness/latest.json", JSON.stringify({
    generatedAt: now.toISOString(),
    totals: { pagesTotal: 3, pagesFresh: 0 },
    pages: [
      { category: "stale-reference", confidence: "review-suggested" },
      { category: "stale-prose", confidence: "review-suggested" },
      { category: "stale-reference", confidence: "fyi" },
    ],
  }));
  expect(await readProjectMetadata(root, now)).toMatchObject({ wiki: { state: "stale", actionable: 2, references: 1 } });
});

test("missing enabled module artifacts are actionable without running the modules", async () => {
  const root = await fixture();
  await put(root, "metaproject.json", JSON.stringify({ modules: { health: { enabled: true }, testing: { enabled: true }, memory: { enabled: true } } }));
  expect(await readProjectMetadata(root)).toMatchObject({
    health: { state: "missing" }, testing: { state: "missing" }, memory: { state: "missing" },
  });
  await put(root, "data/health/artifacts/latest.json", "null");
  await put(root, "data/testing/context.json", "{}");
  await put(root, "data/memory/index/index.json", "{}");
  expect(await readProjectMetadata(root)).toMatchObject({
    health: { state: "unknown" }, testing: { state: "unknown" }, memory: { state: "unknown" },
  });
});
