// `flow.max_task_workers` in `.metaproject/tasks.config.json`: how many task
// workers may run at once, as `flow next --ready` reports it.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { uniqueTestRoot } from "../lib/test-tmp";
import { REVIEW_GATE_CONFIG_PATH } from "./review-gate";
import { readMaxTaskWorkers } from "./task-workers";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(config?: string): Promise<string> {
  const root = uniqueTestRoot(tmpdir(), "keryx-task-workers");
  roots.push(root);
  await mkdir(path.join(root, ".metaproject"), { recursive: true });
  if (config !== undefined) await writeFile(path.join(root, REVIEW_GATE_CONFIG_PATH), config, "utf8");
  return root;
}

describe("readMaxTaskWorkers", () => {
  test("is 3 without a config file", async () => {
    expect(await readMaxTaskWorkers(await project())).toBe(3);
  });

  test.each([1, 2, 3, 12])("reads the whole number %d", async (value) => {
    const root = await project(JSON.stringify({ flow: { max_task_workers: value } }));
    expect(await readMaxTaskWorkers(root)).toBe(value);
  });

  test.each([
    ["no flow section", "{}"],
    ["no key", '{"flow":{}}'],
    ["a flow section that is not an object", '{"flow":5}'],
    ["a null flow section", '{"flow":null}'],
    ["a config that is not an object", "null"],
    ["a file that does not parse", "{ not json"],
    ["zero", '{"flow":{"max_task_workers":0}}'],
    ["a negative number", '{"flow":{"max_task_workers":-2}}'],
    ["a fraction", '{"flow":{"max_task_workers":2.5}}'],
    ["a number too large to hold", '{"flow":{"max_task_workers":1e999}}'],
    ["a string", '{"flow":{"max_task_workers":"5"}}'],
    ["a boolean", '{"flow":{"max_task_workers":true}}'],
    ["null", '{"flow":{"max_task_workers":null}}'],
  ])("is 3 for %s", async (_case, config) => {
    expect(await readMaxTaskWorkers(await project(config))).toBe(3);
  });
});
