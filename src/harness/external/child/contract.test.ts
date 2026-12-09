// AC33: the four managed-child schemas are JSON Schema 2020-12 documents the
// project's validator fully enforces, and every fixture is accepted or rejected
// as its file name says.

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { CONTRACTS, contractPath, validateJson } from "../../../gdskills/contracts";
import { checkChildContract, duplicateIds, type ChildContractName } from "./contract";

const repoRoot = path.join(import.meta.dir, "..", "..", "..", "..");
const FIXTURES = path.join(repoRoot, "src", "gdskills", "contracts", "fixtures");
const PACKAGE_SCHEMAS = path.join(repoRoot, "docs", "requirements", "keryx-external-child-channel", "schemas");
const NAMES: readonly ChildContractName[] = ["child-task", "child-message", "child-report", "child-envelope"];

/**
 * The 2020-12 keywords these schemas may use. Validation keywords here are
 * also implemented by `validateValue`, which `contract-keywords.test.ts`
 * checks for every registered contract; this list adds the check that a
 * keyword is a real 2020-12 keyword at all, so a typo (`minItem`) is caught
 * instead of being ignored by both.
 */
const KEYWORDS_2020_12 = new Set([
  "$schema", "$id", "$ref", "$comment", "$defs", "title", "description", "default", "examples", "format",
  "type", "enum", "const", "properties", "additionalProperties", "required", "items", "minItems", "maxItems",
  "uniqueItems", "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "allOf", "oneOf",
  "anyOf", "not", "if", "then", "else", "contains",
]);

function keywordsOf(node: unknown, into: Set<string>): void {
  if (Array.isArray(node)) {
    for (const entry of node) keywordsOf(entry, into);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "properties" || key === "$defs") {
      for (const child of Object.values(value as Record<string, unknown>)) keywordsOf(child, into);
      continue;
    }
    into.add(key);
    keywordsOf(value, into);
  }
}

function fixtures(name: ChildContractName): { file: string; valid: boolean; value: unknown }[] {
  const dir = path.join(FIXTURES, name);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => ({
      file,
      valid: file.startsWith("valid-"),
      value: JSON.parse(readFileSync(path.join(dir, file), "utf8")) as unknown,
    }));
}

describe("the four child schemas (AC33)", () => {
  for (const name of NAMES) {
    describe(name, () => {
      const contract = CONTRACTS.find((c) => c.name === name);

      test("is registered with the project's contracts and shipped in src/gdskills/contracts", () => {
        expect(contract).toBeDefined();
        expect(path.relative(repoRoot, contractPath(contract!))).toBe(path.join("src", "gdskills", "contracts", `${name}.schema.json`));
      });

      test("is a JSON Schema 2020-12 document using only 2020-12 keywords", () => {
        const schema = JSON.parse(readFileSync(contractPath(contract!), "utf8")) as Record<string, unknown>;
        expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
        expect(schema.$id).toBe(`https://keryx.dev/schemas/${name}.schema.json`);
        const used = new Set<string>();
        keywordsOf(schema, used);
        expect([...used].filter((k) => !KEYWORDS_2020_12.has(k))).toEqual([]);
      });

      test("the shipped copy is byte-identical to the requirements package's copy", () => {
        expect(readFileSync(contractPath(contract!), "utf8")).toBe(readFileSync(path.join(PACKAGE_SCHEMAS, `${name}.schema.json`), "utf8"));
      });

      const all = fixtures(name);
      test("has valid and invalid fixtures", () => {
        expect(all.filter((f) => f.valid).length).toBeGreaterThanOrEqual(2);
        expect(all.filter((f) => !f.valid).length).toBeGreaterThanOrEqual(5);
        expect(all.every((f) => f.file.startsWith("valid-") || f.file.startsWith("invalid-"))).toBe(true);
      });

      for (const fixture of all) {
        test(`${fixture.file} is ${fixture.valid ? "accepted" : "rejected"}`, async () => {
          const result = await checkChildContract(name, fixture.value);
          if (fixture.valid) expect(result).toEqual({ ok: true, value: fixture.value });
          else {
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
          }
        });
      }
    });
  }

  test("some invalid fixtures fail only on maxLength, oneOf, uniqueItems or format, so each keyword is proven to bite", async () => {
    const onlyOn: { name: ChildContractName; file: string; message: RegExp }[] = [
      { name: "child-task", file: "invalid-title-too-long.json", message: /^Expected string length <= 120$/ },
      { name: "child-envelope", file: "invalid-raw-text-too-long.json", message: /^Expected string length <= 8192$/ },
      { name: "child-envelope", file: "invalid-nested-report.json", message: /^Expected exactly one oneOf branch to match, 0 matched$/ },
      { name: "child-envelope", file: "invalid-duplicate-reasons.json", message: /^Expected unique array items$/ },
      { name: "child-envelope", file: "invalid-timestamp-not-date-time.json", message: /^Expected an RFC 3339 date-time$/ },
    ];
    for (const { name, file, message } of onlyOn) {
      const fixture = fixtures(name).find((f) => f.file === file);
      expect(fixture).toBeDefined();
      const errors = await validateJson(fixture!.value, JSON.parse(readFileSync(contractPath(CONTRACTS.find((c) => c.name === name)!), "utf8")), undefined, { assertFormats: true });
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.filter((e) => !message.test(e.message))).toEqual([]);
    }
  });

  test("a contract_version keryx does not know is refused, not guessed at", async () => {
    const value = { ...(fixtures("child-message").find((f) => f.file === "valid-continue.json")!.value as object), contract_version: "2.0.0" };
    const result = await checkChildContract("child-message", value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toContain("unknown contract version 2.0.0");
  });
});

describe("validator keywords the child schemas brought in", () => {
  test("maxLength rejects a longer string and accepts one at the limit", async () => {
    const schema = { type: "string", maxLength: 3 };
    expect(await validateJson("abc", schema)).toEqual([]);
    expect((await validateJson("abcd", schema))[0]?.message).toContain("<= 3");
  });

  test("oneOf needs exactly one branch to match", async () => {
    const schema = { oneOf: [{ type: "integer" }, { type: "number", minimum: 10 }] };
    expect(await validateJson(3, schema)).toEqual([]);
    expect(await validateJson(3.5, schema)).toHaveLength(1); // none
    expect(await validateJson(12, schema)).toHaveLength(1); // both
  });

  test("format date-time asserts RFC 3339 only when opted in; any other format is an annotation", async () => {
    const schema = { type: "string", format: "date-time" };
    const strict = { assertFormats: true };
    for (const ok of ["2026-12-07T10:00:00Z", "2026-12-07T10:00:00.123+03:00", "2024-02-29t23:59:60z"]) expect(await validateJson(ok, schema, undefined, strict)).toEqual([]);
    for (const bad of ["2026-12-07", "2026-12-07 10:00:00Z", "2026-02-30T10:00:00Z", "2026-12-07T24:00:00Z", "2026-12-07T10:00:00+25:00", "yesterday"]) {
      expect((await validateJson(bad, schema, undefined, strict))[0]?.message).toBe("Expected an RFC 3339 date-time");
      // Without the opt-in the format is an annotation: older contracts keep validating as before.
      expect(await validateJson(bad, schema)).toEqual([]);
    }
    expect(await validateJson("not a uri", { type: "string", format: "uri" })).toEqual([]);
  });

  test("uniqueItems rejects a repeated item, by value", async () => {
    const schema = { type: "array", uniqueItems: true };
    expect(await validateJson(["a", "b"], schema)).toEqual([]);
    expect(await validateJson(["a", "a"], schema)).toHaveLength(1);
    expect(await validateJson([{ x: 1 }, { x: 1 }], schema)).toHaveLength(1);
  });
});

test("duplicateIds names each repeated id once", () => {
  expect(duplicateIds(["AC1", "AC2", "AC1", "AC1", "AC3", "AC2"])).toEqual(["AC1", "AC2"]);
  expect(duplicateIds([])).toEqual([]);
});
