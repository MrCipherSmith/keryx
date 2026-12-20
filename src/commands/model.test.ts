// `keryx model probe` / `keryx model show` (ADR-0001 model profiles, flow P5):
// what lands in `model-profiles.json`, and which providers and hosts are refused.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import { loadStoredModelProfiles, modelProfilesFilePath, setModelCapabilityField } from "../harness/routing/model-profile";
import { modelCommand, type ModelCommandDeps } from "./model";
import { counterNonce, fakeOpenAiServer, type FakeServerOptions } from "./model-probe.fake-server";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function configDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-model-cli-"));
  roots.push(dir);
  return dir;
}

async function capture(run: () => Promise<void>): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origExit = process.exitCode ?? 0;
  console.log = (...args: unknown[]) => stdout.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => stderr.push(args.map(String).join(" "));
  process.exitCode = 0;
  let exitCode: number;
  try {
    await run();
  } finally {
    exitCode = Number(process.exitCode ?? 0);
    console.log = origLog;
    console.error = origErr;
    process.exitCode = origExit;
  }
  return { stdout: stdout.join("\n"), stderr: stderr.join("\n"), exitCode };
}

// The built-in `grok` provider, pointed at the fake server through its endpoint override.
async function grokDeps(options: FakeServerOptions, env: Record<string, string> = {}): Promise<ModelCommandDeps & { configDir: string; requests: ReturnType<typeof fakeOpenAiServer>["requests"] }> {
  const server = fakeOpenAiServer({ modelId: "grok-test", ...options });
  return {
    configDir: await configDir(),
    fetch: server.fetch,
    env: { XAI_API_KEY: "xai-test-key", KERYX_GROK_BASE_URL: "https://api.x.example", ...env },
    nonce: counterNonce(),
    now: () => Date.parse("2026-12-20T10:00:00Z"),
    requests: server.requests,
  };
}

describe("keryx model probe", () => {
  test("stores measured fields as `measured` and the /models window as `reported`, never `api`", async () => {
    const deps = await grokDeps({ window: 500_000, efforts: ["low", "medium", "high", "xhigh"], cache: "key", responses: true });
    const { stdout, exitCode } = await capture(() => modelCommand(["probe", "grok/grok-test"], deps));
    expect(exitCode).toBe(0);
    expect(stdout).toContain("Probing grok/grok-test at https://api.x.example");
    expect(stdout).toContain("Responses API: available");
    expect(stdout).toContain("reasoning.levels = [\"low\",\"medium\",\"high\",\"xhigh\"] (measured)");

    const stored = loadStoredModelProfiles(deps.configDir)["grok/grok-test"]?.capabilities;
    expect(stored?.["reasoning.levels"]).toEqual({ value: ["low", "medium", "high", "xhigh"], source: "measured", at: "2026-12-20T10:00:00.000Z" });
    expect(stored?.["reasoning.wire"]?.value).toEqual({ kind: "field", path: "reasoning_effort" });
    expect(stored?.["cache.mode"]).toMatchObject({ value: "key", source: "measured" });
    expect(stored?.["cache.keyTransport"]).toMatchObject({ value: { body: "prompt_cache_key" }, source: "measured" });
    expect(stored?.quirks).toMatchObject({ value: { maxTokensField: "max_tokens", rejectsUnknownFields: false }, source: "measured" });
    expect(stored?.["context.window"]).toMatchObject({ value: 500_000, source: "reported" });
    expect(stored?.api).toBeUndefined();

    const profile = loadModelCapabilityProfile("grok", "grok-test", { dir: deps.configDir });
    expect(profile.reasoning.levels).toMatchObject({ source: "measured" });
    expect(profile.cache.mode).toMatchObject({ value: "key", source: "measured" });
    expect(profile.context.window).toMatchObject({ value: 500_000, source: "reported" });
    // Every request went to the overridden endpoint with the provider's key.
    expect(deps.requests.every((request) => request.authorization === "Bearer xai-test-key")).toBe(true);
  });

  test("--no-save measures and stores nothing; --json prints the report", async () => {
    const deps = await grokDeps({ efforts: ["low"] });
    const { stdout, exitCode } = await capture(() => modelCommand(["probe", "grok/grok-test", "--json", "--no-save"], deps));
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as { saved: boolean; report: { measured: Record<string, unknown> } };
    expect(parsed.saved).toBe(false);
    expect(parsed.report.measured["reasoning.levels"]).toEqual(["low"]);
    expect(existsSync(modelProfilesFilePath(deps.configDir))).toBe(false);
  });

  test("a server that accepts a bogus effort value gets no levels or wire stored", async () => {
    const deps = await grokDeps({ efforts: "ignore" });
    await capture(() => modelCommand(["probe", "grok/grok-test"], deps));
    const stored = loadStoredModelProfiles(deps.configDir)["grok/grok-test"]?.capabilities;
    expect(stored?.["reasoning.levels"]).toBeUndefined();
    expect(stored?.["reasoning.wire"]).toBeUndefined();
    expect(stored?.["cache.mode"]?.value).toBe("auto-prefix");
  });

  test("an operator value keeps its place; the probe says it was not applied", async () => {
    const deps = await grokDeps({ efforts: ["low", "high"] });
    await setModelCapabilityField("grok", "grok-test", { path: "reasoning.levels", value: ["high"] }, deps.configDir);
    const { stdout } = await capture(() => modelCommand(["probe", "grok/grok-test"], deps));
    expect(stdout).toContain("reasoning.levels = [\"low\",\"high\"] (measured) — not applied: an operator value takes precedence");
    expect(loadStoredModelProfiles(deps.configDir)["grok/grok-test"]?.capabilities?.["reasoning.levels"]).toMatchObject({ value: ["high"], source: "operator" });
  });

  test("a first chat request that fails writes nothing and exits 1", async () => {
    const deps = await grokDeps({ chat: "unauthorized" });
    const { stderr, exitCode } = await capture(() => modelCommand(["probe", "grok/grok-test"], deps));
    expect(exitCode).toBe(1);
    expect(stderr).toContain("the first chat request failed (401 invalid api key)");
    expect(existsSync(modelProfilesFilePath(deps.configDir))).toBe(false);
  });

  test("a provider with its own adapter is refused by name, with no request", async () => {
    const deps = await grokDeps({});
    const { stderr, exitCode } = await capture(() => modelCommand(["probe", "anthropic/claude-sonnet-5"], deps));
    expect(exitCode).toBe(1);
    expect(stderr).toContain("anthropic has no OpenAI-compatible endpoint keryx can probe");
    expect(deps.requests).toHaveLength(0);
  });

  test("a metadata or loopback endpoint is refused without the provider's opt-in", async () => {
    for (const host of ["http://169.254.169.254", "http://127.0.0.1:9"]) {
      const deps = await grokDeps({}, { KERYX_GROK_BASE_URL: host });
      const { stderr, exitCode } = await capture(() => modelCommand(["probe", "grok/grok-test"], deps));
      expect(exitCode).toBe(1);
      expect(stderr).toContain("egress to a private/loopback/link-local/metadata host is denied");
      expect(deps.requests).toHaveLength(0);
    }
  });

  test("a missing API key is refused before any request", async () => {
    const deps = await grokDeps({}, { XAI_API_KEY: "" });
    const { stderr, exitCode } = await capture(() => modelCommand(["probe", "grok/grok-test"], deps));
    expect(exitCode).toBe(1);
    expect(stderr).toContain("No API key for grok (set XAI_API_KEY");
    expect(deps.requests).toHaveLength(0);
  });

  test("a malformed target and an unknown flag are refused", async () => {
    const deps = await grokDeps({});
    expect((await capture(() => modelCommand(["probe", "grok"], deps))).stderr).toContain("Usage: keryx model probe");
    await expect(modelCommand(["probe", "grok/grok-test", "--yes"], deps)).rejects.toThrow("Unknown option");
  });
});

describe("keryx model show", () => {
  test("prints every field with its source and the curated row behind it", async () => {
    const dir = await configDir();
    await setModelCapabilityField("grok", "grok-4.7", { path: "cache.mode", value: "key", source: "measured" }, dir);
    const { stdout } = await capture(() => modelCommand(["show", "grok/grok-4.7"], { configDir: dir }));
    expect(stdout).toContain("# grok/grok-4.7");
    expect(stdout).toMatch(/cache\.mode\s+key \(measured\)/);
    expect(stdout).toMatch(/context\.window\s+500,000 \(curated, grok\/grok-4\.7\)/);
    expect(stdout).toMatch(/reasoning\.replay\s+(unknown|.+\(curated)/);
  });

  test("--json prints the resolved profile", async () => {
    const dir = await configDir();
    const { stdout } = await capture(() => modelCommand(["show", "grok/grok-4.7", "--json"], { configDir: dir }));
    const profile = JSON.parse(stdout) as { providerId: string; context: { window: { value: number } } };
    expect(profile.providerId).toBe("grok");
    expect(profile.context.window.value).toBe(500_000);
  });

  test("an unknown subcommand prints usage and exits 1", async () => {
    const { stdout, stderr, exitCode } = await capture(() => modelCommand(["measure"], {}));
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Unknown model command: measure");
    expect(stdout).toContain("keryx model probe");
  });
});
