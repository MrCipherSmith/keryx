// Flow 542 fix round 4, lane D: `keryx review tier` and further accounts. The
// config dir is threaded end to end (ARC-R3-W1-F-002) and the type-based gates
// of the tier catalogue are pinned (TST-R3-W1-F-004). Temp dirs, a stubbed global
// fetch (the local Ollama probe finds nothing) and the catalogue file seam only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setModelProfileField } from "../harness/routing/model-profile";
import { replaceRoutingLayer } from "../harness/routing/settings";
import { externalProvidersConfigPath } from "../lib/external-providers";
import { writeUserExternalSetting } from "../lib/external-switch";
import { addProviderAccount } from "../lib/provider-accounts";
import { childModelAuthorized, reviewCommand, tierCatalog } from "./review";

const ORIGINAL_CWD = process.cwd();
const REAL_XDG = process.env.XDG_DATA_HOME;
const realFetch = globalThis.fetch;
const realError = console.error;
const realLog = console.log;
let ROOT = "";
let logs: string[] = [];

beforeEach(async () => {
  ROOT = await mkdtemp(path.join(tmpdir(), "gd-review-tier-accounts-"));
  await mkdir(path.join(ROOT, ".metaproject"), { recursive: true });
  process.chdir(ROOT);
  process.env.XDG_DATA_HOME = path.join(ROOT, "xdg");
  delete process.env.KERYX_SESSION_PROVIDER;
  delete process.env.KERYX_SESSION_MODEL;
  // No local Ollama answers.
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  logs = [];
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  console.error = () => {};
  process.exitCode = 0;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.error = realError;
  if (REAL_XDG === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = REAL_XDG;
  process.chdir(ORIGINAL_CWD);
  process.exitCode = 0;
  await rm(ROOT, { recursive: true, force: true });
});

test("the tier catalogue lists a further anthropic account only with its own key, by type and not by name (TST-R3-W1-F-004)", async () => {
  const dir = path.join(ROOT, "config");
  const signedOut = addProviderAccount("anthropic", {}, dir);
  const keyed = addProviderAccount("anthropic", { apiKey: "test-only-second" }, dir);
  const session = { providerId: "ollama", modelId: "llama3.2" };

  const catalog = await tierCatalog([], session, dir);
  const names = catalog.map((row) => row.name);

  expect(names).toContain(keyed);
  expect(names).not.toContain(signedOut);
});

test("`review tier` plans in the config dir it is given: the account's credential, class and profile come from there (ARC-R3-W1-F-002)", async () => {
  const dir = path.join(ROOT, "config");
  const account = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
  await setModelProfileField(account, "deepseek-chat", { field: "contextLength", value: 100_000 }, dir);
  await setModelProfileField("ollama", "llama3.2", { field: "contextLength", value: 100_000 });
  await replaceRoutingLayer("user", { cwd: ROOT }, {
    schemaVersion: 2,
    categories: { review: { mode: "model", target: { providerId: account, modelId: "deepseek-chat" } } },
  });
  await writeFile(
    path.join(ROOT, "catalog.json"),
    JSON.stringify([{ name: "ollama", models: ["llama3.2"] }, { name: account, models: ["deepseek-chat"] }]),
    "utf8",
  );
  const args = ["tier", "--session-provider", "ollama", "--session-model", "llama3.2", "--catalog", "catalog.json", "--json"];

  await reviewCommand(args, { configDir: dir });
  const withDir = JSON.parse(logs.join("\n")) as { model: Record<string, unknown>; routing: { decision: { status: string } } };
  expect(withDir.routing.decision.status).toBe("selected");
  expect(withDir.model).toMatchObject({ provider: account, model: "deepseek-chat" });

  // The account is unknown to the user's own config dir (empty here), so nothing can authorize it.
  logs.length = 0;
  await reviewCommand(args);
  const without = JSON.parse(logs.join("\n")) as { model: Record<string, unknown>; routing: { decision: { status: string } } };
  expect(without.routing.decision.status).not.toBe("selected");
  expect(without.model.provider).not.toBe(account);
});

test("without a catalogue file the tier catalogue is detected in the same config dir", async () => {
  const dir = path.join(ROOT, "config");
  const account = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
  await setModelProfileField(account, "deepseek-chat", { field: "contextLength", value: 100_000 }, dir);
  await replaceRoutingLayer("user", { cwd: ROOT }, {
    schemaVersion: 2,
    categories: { review: { mode: "model", target: { providerId: account, modelId: "deepseek-chat" } } },
  });

  await reviewCommand(["tier", "--session-provider", account, "--session-model", "deepseek-chat", "--json"], { configDir: dir });

  const parsed = JSON.parse(logs.join("\n")) as { model: Record<string, unknown>; routing: { decision: { status: string } } };
  expect(parsed.routing.decision.status).toBe("selected");
  expect(parsed.model).toMatchObject({ provider: account, model: "deepseek-chat" });
});

// TST-R4-W1-F-001: the config dir is what the external policy and the child classifier read.
async function planFromExternalDir(setup: (dir: string, account: string) => Promise<void>): Promise<{ model: Record<string, unknown>; routing: { decision: { status: string } } }> {
  const dir = path.join(ROOT, "config");
  const account = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
  await setModelProfileField(account, "deepseek-chat", { field: "contextLength", value: 100_000 }, dir);
  await setModelProfileField("ollama", "llama3.2", { field: "contextLength", value: 100_000 });
  await replaceRoutingLayer("user", { cwd: ROOT }, {
    schemaVersion: 2,
    categories: { review: { mode: "model", target: { providerId: account, modelId: "deepseek-chat" } } },
  });
  await writeFile(
    path.join(ROOT, "catalog.json"),
    JSON.stringify([{ name: "ollama", models: ["llama3.2"] }, { name: account, models: ["deepseek-chat"] }]),
    "utf8",
  );
  await setup(dir, account);
  await reviewCommand(
    ["tier", "--session-provider", "ollama", "--session-model", "llama3.2", "--catalog", "catalog.json", "--json"],
    { configDir: dir },
  );
  return JSON.parse(logs.join("\n")) as { model: Record<string, unknown>; routing: { decision: { status: string } } };
}

test("`review tier` reads the external setting and the type-based block list from the config dir (TST-R4-W1-F-001)", async () => {
  // external is off in the dir and its default block list names deepseek: an account of that type is refused.
  const blocked = await planFromExternalDir(async (dir) => {
    writeUserExternalSetting("off", dir);
  });
  expect(blocked.routing.decision.status).not.toBe("selected");
});

test("`review tier` takes the block list from the config dir, not the default one (TST-R4-W1-F-001)", async () => {
  const allowed = await planFromExternalDir(async (dir) => {
    writeUserExternalSetting("off", dir);
    await writeFile(externalProvidersConfigPath(dir), JSON.stringify({ version: 1, providers: [], modelPatterns: [], notes: "" }), "utf8");
  });
  expect(allowed.routing.decision.status).toBe("selected");
  expect(allowed.model).toMatchObject({ model: "deepseek-chat" });
});

test("childModelAuthorized classifies an account's provider in the config dir it is given (TST-R4-W1-F-001)", () => {
  const dir = path.join(ROOT, "config");
  const account = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
  const session = { providerId: "ollama", modelId: "llama3.2" };
  const target = { providerId: account, modelId: "deepseek-chat" };
  const listed = new Set(["ollama", account]);

  expect(childModelAuthorized(session, listed, target, dir)).toBe(true);
  expect(childModelAuthorized(session, listed, target)).toBe(false);
});
