import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TaskTierModel } from "../gdskills/task-tier-model";
import { refreshModelProfiles, setModelProfileField } from "../harness/routing/model-profile";
import { GROUP_SUBCOMMANDS } from "../lib/group-subcommands";
import * as routingProviders from "./routing-providers";
import { skillsCommand } from "./skills";
import { discoverSessionCatalogue } from "./session-catalogue";
import { detectTaskTierHost, skillsTierModelCommand, taskTierModelHere } from "./skills-tier-model";

const SESSION = ["--session-provider", "ollama", "--session-model", "acme-mini-2"];
const ENV_SESSION = { KERYX_SESSION_PROVIDER: "ollama", KERYX_SESSION_MODEL: "acme-mini-2" };
/** What a command run by a keryx shell sees. */
const SHELL = { KERYX_TOOL_CALL: "1", ...ENV_SESSION };
const realFetch = globalThis.fetch;
let dir: string;
let logs: string[];
let errors: string[];
let spies: { mockRestore(): void }[];
let exitCode: typeof process.exitCode;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-tier-model-"));
  logs = [];
  errors = [];
  spies = [
    spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.join(" "))),
    spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.join(" "))),
  ];
  exitCode = process.exitCode;
  process.exitCode = 0;
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  globalThis.fetch = realFetch;
  process.exitCode = exitCode ?? 0;
  rmSync(dir, { recursive: true, force: true });
});

function catalogFile(...models: string[]): string {
  const file = path.join(dir, "catalog.json");
  writeFileSync(file, JSON.stringify(models.length === 0 ? [] : [{ name: "ollama", models }]));
  return file;
}
async function run(args: string[], env: Record<string, string> = {}): Promise<TaskTierModel> {
  logs.length = 0;
  await skillsTierModelCommand([...args, "--json"], env);
  return JSON.parse(logs.join("\n")) as TaskTierModel;
}

/**
 * The model of the tier's own size class. Without routing settings a keryx shell keeps every subagent on the session's
 * model, so `model` says that one; `subagent-routing.test.ts` covers the settings that let a tier's model be used.
 */
const own = (record: TaskTierModel): string | null | undefined => record.placement?.tiers[record.tier];

test("resolves against a supplied catalogue and exits 0", async () => {
  const catalog = catalogFile("acme-mini-2", "acme-medium-3", "acme-large-5");
  const at = (tier: string) => run(["--tier", tier, "--host", "keryx-shell", ...SESSION, "--catalog", catalog]);
  expect(own(await at("deep"))).toBe("acme-large-5");
  expect(own(await at("standard"))).toBe("acme-medium-3");
  expect(own(await at("light"))).toBe("acme-mini-2");
  expect(process.exitCode).toBe(0);
});

test("a fallback is an answer: exit 0, the session's model and the reason", async () => {
  const empty = catalogFile();
  expect(await run(["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", empty])).toMatchObject({
    source: "session-fallback", model: "acme-mini-2", inherit: true, reason_id: "no-models",
  });
  expect((await run(["--tier", "deep", "--host", "other", ...SESSION])).reason_id).toBe("host-unknown");
  expect((await run(["--tier", "deep", "--host", "keryx-shell"])).reason_id).toBe("no-session");
  expect(process.exitCode).toBe(0);
});

test("the text form prints the placement", async () => {
  await skillsTierModelCommand(["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", catalogFile("acme-mini-2", "acme-large-5")], {});
  expect(logs.join("\n")).toContain("model: acme-mini-2 (inherited from the session)");
  expect(logs.join("\n")).toContain('the tier\'s own model is "acme-large-5"');
  expect(logs.join("\n")).toContain("placement: light=acme-mini-2 standard=acme-large-5 deep=acme-large-5");
  expect(logs.join("\n")).not.toContain("set aside");

  logs.length = 0;
  await skillsTierModelCommand(["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", catalogFile("acme-mini-2", "acme-large-5:free")], {});
  expect(logs.join("\n")).toContain("set aside: acme-large-5:free");
});

test("bad arguments and an unreadable catalogue are refused, not recorded", async () => {
  for (const args of [
    [],
    ["--tier", "enormous"],
    ["--tier"],
    ["--tier", "deep", "--host"],
    ["--tier", "deep", "--session-model"],
    ["--tier", "deep", "--catalog"],
    ["--tier", "deep", "-x"],
    ["--tier", "deep", "--host", "elsewhere"],
    ["--tier", "deep", "--unknown"],
    ["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", path.join(dir, "missing.json")],
  ]) {
    process.exitCode = 0;
    await skillsTierModelCommand(args, {});
    expect(process.exitCode).toBe(1);
  }
  expect(logs).toEqual([]);
  expect(errors.length).toBe(10);
  for (const flag of ["--tier", "--host", "--session-model", "--catalog"]) {
    expect(errors.some((line) => line.includes(`${flag} requires a value`))).toBe(true);
  }
});

test("`--catalog -` reads the catalogue from stdin", async () => {
  const stdin = spyOn(Bun.stdin, "text").mockResolvedValue(JSON.stringify([{ name: "ollama", models: ["acme-large-5", "acme-mini-2"] }]));
  spies.push(stdin);
  expect(own(await run(["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", "-"]))).toBe("acme-large-5");
});

test("the host comes from its own marker; session variables set by hand are no host", async () => {
  expect(detectTaskTierHost({ CLAUDECODE: "1", ...ENV_SESSION })).toBe("claude-code");
  expect(detectTaskTierHost({ KERYX_TOOL_CALL: "1" })).toBe("keryx-shell");
  expect(detectTaskTierHost(ENV_SESSION)).toBe("other");
  expect(detectTaskTierHost({ CODEX_SANDBOX: "seatbelt", ...ENV_SESSION })).toBe("other");
  expect(detectTaskTierHost({})).toBe("other");

  let discoveries = 0;
  const { record } = await taskTierModelHere({
    tier: "deep",
    env: { CODEX_SANDBOX: "seatbelt", ...ENV_SESSION },
    configDir: dir,
    discover: async () => { discoveries += 1; return []; },
  });
  expect(record).toMatchObject({ model: "acme-mini-2", inherit: true, reason_id: "host-unknown" });
  expect(discoveries).toBe(0);
});

test("Claude Code takes the alias without discovery, and the project setting turns it off", async () => {
  const input = {
    tier: "deep" as const,
    cwd: dir,
    env: { CLAUDECODE: "1" },
    discover: () => { throw new Error("discovery must not run here"); },
  };
  expect((await taskTierModelHere(input)).record).toMatchObject({ provider: "anthropic", model: "opus", source: "host-alias" });

  mkdirSync(path.join(dir, ".metaproject"));
  const config = path.join(dir, ".metaproject", "tasks.config.json");
  writeFileSync(config, JSON.stringify({ modelGuidance: { claudeSubagentAliases: false } }));
  expect((await taskTierModelHere(input)).record).toMatchObject({ inherit: true, reason_id: "host-aliases-off" });

  writeFileSync(config, "not json");
  const unreadable = await taskTierModelHere(input);
  expect(unreadable.record.model).toBe("opus");
  expect(unreadable.notes.length).toBe(1);

  const cwd = process.cwd();
  process.chdir(dir);
  try {
    await skillsTierModelCommand(["--tier", "deep"], { CLAUDECODE: "1" });
  } finally {
    process.chdir(cwd);
  }
  expect(errors).toEqual([`note: ${unreadable.notes[0]}`]);
});

test("the session comes from the environment, and a discovery that throws is a reason", async () => {
  const input = { tier: "deep" as const, env: SHELL, configDir: dir };
  const found = await taskTierModelHere({ ...input, discover: async () => [{ name: "ollama", models: ["acme-large-5", "acme-mini-2"] }] });
  expect(own(found.record)).toBe("acme-large-5");
  expect(found.record).toMatchObject({ provider: "ollama", model: "acme-mini-2", inherit: true, reason_id: "routing-baseline" });
  const failed = await taskTierModelHere({ ...input, discover: async () => { throw new Error("socket closed"); } });
  expect(failed.record).toMatchObject({ model: "acme-mini-2", inherit: true, reason_id: "discovery-failed" });
});

test("an operator's stored tier places a model whose name carries no size", async () => {
  const input = { tier: "deep" as const, env: SHELL, configDir: dir, discover: async () => [{ name: "ollama", models: ["acme-nova", "acme-mini-2"] }] };
  expect((await taskTierModelHere(input)).record.reason_id).toBe("class-unknown");
  await setModelProfileField("ollama", "acme-nova", { field: "tier", value: "deep" }, dir);
  expect(own((await taskTierModelHere(input)).record)).toBe("acme-nova");
});

test("an embedding, speech or free-variant model is not picked for a tier, whatever size its name carries", async () => {
  const reported = ["text-embedding-9-large", "acme-large-6:free", "acme-large-5", "acme-medium-3", "acme-mini-2", "acme-9-nano-tts"];
  const at = async (tier: "deep" | "standard" | "light") =>
    own((await taskTierModelHere({ tier, env: SHELL, configDir: dir, discover: async () => [{ name: "ollama", models: reported }] })).record);
  expect([await at("deep"), await at("standard"), await at("light")]).toEqual(["acme-large-5", "acme-medium-3", "acme-mini-2"]);

  const only = await taskTierModelHere({ tier: "deep", env: SHELL, configDir: dir, discover: async () => [{ name: "ollama", models: ["text-embedding-9-large"] }] });
  expect(only.record).toMatchObject({ model: "acme-mini-2", inherit: true, reason_id: "no-eligible-models" });
});

test("a stored profile that says non-chat excludes a model, and an operator's tier keeps one", async () => {
  const at = async (providerId = "ollama") =>
    own((await taskTierModelHere({ tier: "deep", env: SHELL, session: { providerId, modelId: "acme-mini-2" }, configDir: dir, discover: async () => [{ name: "ollama", models: ["acme-ultra-1", "acme-large-5:free", "acme-large-4", "acme-mini-2"] }] })).record);
  expect(await at()).toBe("acme-ultra-1");
  await refreshModelProfiles("ollama", ["acme-ultra-1"], { "acme-ultra-1": { chatCapable: false } }, { dir });
  expect(await at()).toBe("acme-large-4");
  expect(await at("Ollama")).toBe("acme-large-4");
  await setModelProfileField("ollama", "acme-large-5:free", { field: "tier", value: "deep" }, dir);
  expect(await at()).toBe("acme-large-5:free");
});

test("the session, the catalogue and the stored profiles may each spell an id their own way", async () => {
  await setModelProfileField("Ollama", "Acme-Nova", { field: "tier", value: "light" }, dir);
  await refreshModelProfiles("ollama", ["acme-ultra-1", "acme-nova"], { "acme-ultra-1": { chatCapable: false } }, { dir });
  for (const provider of ["ollama", "Ollama"]) {
    for (const row of ["ollama", "OLLAMA"]) {
      const at = async (tier: "deep" | "light") =>
        (await taskTierModelHere({ tier, env: SHELL, session: { providerId: provider, modelId: "acme-large-3" }, configDir: dir, discover: async () => [{ name: provider, models: [] }, { name: row, models: ["ACME-Ultra-1", "acme-large-4", "acme-nova"] }] })).record;
      expect(await at("deep")).toMatchObject({ placement: { tiers: { deep: "acme-large-4" } }, excluded: ["ACME-Ultra-1"] });
      expect(await at("light")).toMatchObject({ placement: { tiers: { light: "acme-nova" } } });
    }
  }
});

test("of two spellings of one stored model, the operator's tier counts, then the one that cannot chat", async () => {
  const deep = async () =>
    own((await taskTierModelHere({ tier: "deep", env: SHELL, configDir: dir, discover: async () => [{ name: "ollama", models: ["acme-ultra-1", "acme-large-4", "acme-mini-2"] }] })).record);
  await refreshModelProfiles("ollama", ["acme-ultra-1"], { "acme-ultra-1": { chatCapable: false } }, { dir });
  await setModelProfileField("Ollama", "Acme-Ultra-1", { field: "priceInputPerMillion", value: 1 }, dir);
  expect(await deep()).toBe("acme-large-4");
  await setModelProfileField("OLLAMA", "ACME-Ultra-1", { field: "tier", value: "deep" }, dir);
  expect(await deep()).toBe("acme-ultra-1");
});

test("an operator's tier stored in another case keeps a :free model eligible", async () => {
  await setModelProfileField("Ollama", "Acme-Large-5:free", { field: "tier", value: "deep" }, dir);
  const { record } = await taskTierModelHere({ tier: "deep", env: SHELL, configDir: dir, discover: async () => [{ name: "ollama", models: ["acme-large-5:free", "acme-large-4", "acme-mini-2"] }] });
  expect(own(record)).toBe("acme-large-5:free");
  expect(record.excluded).toEqual([]);
});

test("a malformed id in a catalogue file is skipped, not reported as failed discovery", async () => {
  const file = path.join(dir, "mixed.json");
  writeFileSync(file, JSON.stringify([{ name: "ollama", models: [null, 7, "acme-large-5", "acme-mini-2"] }]));
  expect(own(await run(["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", file]))).toBe("acme-large-5");
});

test("a command inside a keryx acp session reads that session's shared catalogue", async () => {
  globalThis.fetch = (async () => { throw new Error("detection must not run here"); }) as unknown as typeof fetch;
  const load = spyOn(routingProviders, "loadRoutingProviders").mockResolvedValue([
    { name: "ollama", label: "ollama", models: ["acme-large-5", "acme-mini-2"], observedAt: new Date().toISOString() },
  ] as unknown as Awaited<ReturnType<typeof routingProviders.loadRoutingProviders>>);
  spies.push(load);
  const env = { ...SHELL, KERYX_REVIEW_SESSION_ID: "session-1" };
  expect(own((await taskTierModelHere({ tier: "deep", env, configDir: dir })).record)).toBe("acme-large-5");
  expect(load).toHaveBeenCalledTimes(1);
});

test("the list a keryx shell hands over is read from the caller's env, before any detection", async () => {
  globalThis.fetch = (async () => { throw new Error("detection must not run here"); }) as unknown as typeof fetch;
  const env = { ...SHELL, KERYX_SESSION_CATALOG: catalogFile("acme-large-5", "acme-mini-2") };
  expect(own((await taskTierModelHere({ tier: "deep", env, configDir: dir })).record)).toBe("acme-large-5");
});

test("without a catalogue the models are discovered live", async () => {
  globalThis.fetch = (async () => Response.json({ models: [{ name: "acme-large-5" }, { name: "acme-mini-2" }] })) as unknown as typeof fetch;
  const { record } = await taskTierModelHere({
    tier: "deep",
    env: { KERYX_TOOL_CALL: "1", KERYX_SESSION_PROVIDER: "ollama", KERYX_SESSION_MODEL: "acme-mini-2" },
    configDir: dir,
  });
  expect(own(record)).toBe("acme-large-5");
});

test("a local listener that accepts and never answers does not hold discovery", async () => {
  // Settles only when its own signal aborts, so an unbounded probe would time this test out.
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
  })) as unknown as typeof fetch;
  const rows = await discoverSessionCatalogue({ providerId: "deepseek", modelId: "deepseek-chat" }, { env: {}, configDir: dir, timeoutMs: 20 });
  expect(rows.map((row) => row.name)).toContain("deepseek");
  expect(rows.map((row) => row.name)).not.toContain("ollama");
});

test("`keryx skills` routes to it and its --help resolves nothing", async () => {
  expect(GROUP_SUBCOMMANDS.get("skills")).toContain("tier-model");
  await skillsCommand(["tier-model", "--tier", "deep", "--host", "other", "--json"]);
  expect((JSON.parse(logs.join("\n")) as TaskTierModel).reason_id).toBe("host-unknown");
  logs.length = 0;
  await skillsCommand(["tier-model", "--help"]);
  expect(process.exitCode).toBe(0);
  expect(logs.join("\n")).toContain("Exit codes: 0 for every resolution");
  expect(logs.join("\n")).not.toContain("# skills tier-model");
});
