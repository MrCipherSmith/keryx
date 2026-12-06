import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSecurityConfig } from "../security/config";
import { createHubImportScanner } from "./hub-import-scan";

// Assembled at run time so no credential-shaped literal sits in the source.
const CREDENTIAL = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const roots: string[] = [];

async function checkout(config?: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hub-import-scan-"));
  roots.push(root);
  await mkdir(join(root, ".metaproject"));
  if (config !== undefined) await writeFile(join(root, ".metaproject", "security.config.json"), JSON.stringify(config));
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("createHubImportScanner", () => {
  test("flags a document holding a credential by policy id and passes clean prose", async () => {
    const scan = await createHubImportScanner(await checkout());
    const flagged = await scan({ path: ".metaproject/wiki/deploy.md", kind: "wiki", content: `# Deploy\n\nUse the key ${CREDENTIAL} for the bucket.\n` });
    expect(flagged.policies.length).toBeGreaterThan(0);
    expect(flagged.policies.every((policy) => /^[a-z][a-z0-9.-]*$/.test(policy))).toBe(true);
    expect(new Set(flagged.policies).size).toBe(flagged.policies.length);
    expect(await scan({ path: ".metaproject/wiki/overview.md", kind: "wiki", content: "# Overview\n\nThe service reads its settings at startup.\n" })).toEqual({ policies: [] });
  });

  test("returns no part of the credential", async () => {
    const scan = await createHubImportScanner(await checkout());
    const serialized = JSON.stringify(await scan({ path: ".metaproject/memory/lessons/l.md", kind: "memory", content: `token: ${CREDENTIAL}\n` }));
    expect(serialized).not.toContain(CREDENTIAL);
    for (let start = 0; start + 6 <= CREDENTIAL.length; start++) expect(serialized).not.toContain(CREDENTIAL.slice(start, start + 6));
  });

  test("still flags when the project's security config disables the secrets policy", async () => {
    const root = await checkout({ policies: { secrets: { enabled: false, action: "allow" } } });
    // The fixture must really switch the policy off, or this test proves nothing.
    expect((await loadSecurityConfig(root)).policies.secrets.enabled).toBe(false);
    const scan = await createHubImportScanner(root);
    expect((await scan({ path: ".metaproject/rules/keys.mdc", kind: "rule", content: `key = ${CREDENTIAL}\n` })).policies.length).toBeGreaterThan(0);
  });

  test("still flags when the project's security config disables the rules backend", async () => {
    const root = await checkout({ backends: { rules: { enabled: false } } });
    // The fixture must really switch the backend off, or this test proves nothing.
    expect((await loadSecurityConfig(root)).backends.rules.enabled).toBe(false);
    const scan = await createHubImportScanner(root);
    expect((await scan({ path: ".metaproject/rules/keys.mdc", kind: "rule", content: `key = ${CREDENTIAL}\n` })).policies.length).toBeGreaterThan(0);
  });

  test("writes no security state into the checkout", async () => {
    const root = await checkout();
    const scan = await createHubImportScanner(root);
    await scan({ path: "openspec/specs/a/spec.md", kind: "spec", content: `key = ${CREDENTIAL}\n` });
    expect(await readdir(join(root, ".metaproject"))).toEqual([]);
  });
});
