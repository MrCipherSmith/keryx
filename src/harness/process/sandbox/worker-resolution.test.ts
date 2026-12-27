import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { proxyWorkerUrl } from "./network-run";

describe("proxy worker resolution", () => {
  test("resolves to the real source worker when running from src", () => {
    const resolved = fileURLToPath(proxyWorkerUrl());
    expect(resolved.endsWith("proxy-worker.ts")).toBe(true);
    expect(existsSync(resolved)).toBe(true);
  });

  // Regression guard for the bundled build: `bun build` does NOT follow the
  // dynamic `new Worker(new URL(...))` reference, so the worker is a SEPARATE
  // build entry emitted next to cli.js. If that entry is dropped, every
  // restricted-network run fails with `ModuleNotFound .../proxy-worker.ts`.
  const dist = path.join(process.cwd(), "dist");
  test.skipIf(!existsSync(path.join(dist, "cli.js")))("a built dist ships proxy-worker.js next to cli.js", () => {
    expect(existsSync(path.join(dist, "proxy-worker.js"))).toBe(true);
  });

  test("C-12: an unreadable or absent TypeScript sibling falls back to the bundled worker", () => {
    const source = readFileSync(new URL("./network-run.ts", import.meta.url), "utf8");

    expect(source).toMatch(/try\s*{\s*if \(existsSync\(fileURLToPath\(ts\)\)\) return ts;\s*}\s*catch/s);
    expect(source).toContain('return new URL("./proxy-worker.js", import.meta.url);');
  });
});
