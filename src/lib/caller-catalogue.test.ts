import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { callerCatalogueEnv, ENV_SESSION_CATALOG, readCallerCatalogue, removeCallerCatalogue } from "./caller-catalogue";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-caller-catalogue-"));
  file = path.join(dir, "catalogue.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a command reads the catalogue its host routes from, as it was when the command started", () => {
  let rows = [{ name: "anthropic", models: [] as string[] }, { name: "ollama", models: ["model-a"], observedAt: "2026-12-07T10:00:00.000Z" }];
  const first = callerCatalogueEnv(() => rows, file);
  expect(first).toEqual({ [ENV_SESSION_CATALOG]: file });
  expect(readCallerCatalogue(first)).toEqual(rows);
  // The host's list moved on (a model switch, a live list arriving): the next command sees the new one.
  rows = [{ name: "openai-codex", models: ["model-b"] }];
  expect(readCallerCatalogue(callerCatalogueEnv(() => rows, file))).toEqual(rows);
  removeCallerCatalogue(file);
  expect(existsSync(file)).toBe(false);
  removeCallerCatalogue(file);
});

test("a host with nothing to hand over, or nowhere to write, names no catalogue", () => {
  expect(callerCatalogueEnv(() => undefined, file)).toEqual({});
  expect(callerCatalogueEnv(() => [{ name: "ollama" }], path.join(dir, "absent", "catalogue.json"))).toEqual({});
  expect(callerCatalogueEnv(() => { throw new Error("detection failed"); }, file)).toEqual({});
  expect(readCallerCatalogue({})).toBeUndefined();
});

test("a file that is not a list of provider rows is no catalogue", () => {
  const env = { [ENV_SESSION_CATALOG]: file };
  expect(readCallerCatalogue(env)).toBeUndefined();
  for (const body of ["not json", "{}", JSON.stringify([{ models: ["model-a"] }]), JSON.stringify([{ name: "ollama", models: "model-a" }]),
    JSON.stringify([{ name: "ollama", models: [1] }]), JSON.stringify(["ollama"])]) {
    writeFileSync(file, body);
    expect(readCallerCatalogue(env)).toBeUndefined();
  }
  writeFileSync(file, JSON.stringify([{ name: "ollama" }]));
  expect(readCallerCatalogue(env)).toEqual([{ name: "ollama" }]);
});
