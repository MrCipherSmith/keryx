// Static check that no production file in `src/mcp-client/` reads
// `process.env` or names a known credential variable. The module receives a
// child environment through `McpSpawnOptions.env`; building that environment
// without credentials is the caller's job (`buildExternalChildEnv`, covered by
// `src/harness/external/env.test.ts`).
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const MCP_CLIENT_DIR = path.dirname(fileURLToPath(import.meta.url));

async function productionTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

describe("AC7: no file in src/mcp-client/ (production code) reads process.env", () => {
  test("no `process.env` reference in any non-test file under src/mcp-client/", async () => {
    const files = await productionTsFiles(MCP_CLIENT_DIR);
    expect(files.length).toBeGreaterThan(0);
    const violations: string[] = [];
    for (const file of files) {
      const content = await readFile(file, "utf8");
      if (/process\.env/.test(content)) {
        violations.push(path.basename(file));
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("AC7: no credential-shaped identifier is read by name in this module", () => {
  const CREDENTIAL_IDENTIFIERS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_HOME"];

  test("none of the known credential env-var names appear in src/mcp-client/ production code", async () => {
    const files = await productionTsFiles(MCP_CLIENT_DIR);
    const violations: string[] = [];
    for (const file of files) {
      const content = await readFile(file, "utf8");
      for (const id of CREDENTIAL_IDENTIFIERS) {
        if (content.includes(id)) violations.push(`${path.basename(file)}: ${id}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
