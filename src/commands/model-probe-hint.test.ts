// `/status`'s model profile rows and probe suggestion (ADR-0001 model
// profiles, flow P5; owner decision 3: suggest, never run).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import { isProbeableProvider, loadModelProfileStatusRows, unknownProbeFields } from "./model-probe-hint";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function configDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-probe-hint-"));
  roots.push(dir);
  return dir;
}

const repoRoot = path.resolve(import.meta.dir, "../..");

describe("loadModelProfileStatusRows", () => {
  test("an OpenAI-compatible model with unknown measurable fields gets the probe command", async () => {
    const dir = await configDir();
    const rows = loadModelProfileStatusRows({ providerId: "grok", modelId: "grok-unlisted", dir });
    expect(rows[0]?.label).toBe("Model profile");
    expect(rows[0]?.value).toContain("api chat-completions (curated)");
    const probe = rows.find((row) => row.label === "Probe");
    expect(probe?.value).toContain("run `keryx model probe grok/grok-unlisted` to measure");
    expect(probe?.value).toContain("reasoning.levels");
  });

  test("a window /status already shows is not reported unknown", async () => {
    const dir = await configDir();
    const rows = loadModelProfileStatusRows({ providerId: "grok", modelId: "grok-unlisted", contextWindow: 256_000, dir });
    expect(rows[0]?.value).toContain("window 256,000 (reported)");
    expect(rows.find((row) => row.label === "Probe")?.value).not.toContain("context.window");
  });

  test("no suggestion once every measurable field is known", async () => {
    const dir = await configDir();
    for (const update of [
      { path: "reasoning.levels", value: ["low", "high"] },
      { path: "cache.mode", value: "auto-prefix" },
      { path: "quirks", value: { rejectsUnknownFields: false } },
      { path: "context.window", value: 128_000 },
    ] as const) {
      await setModelCapabilityField("grok", "grok-unlisted", { ...update, source: "measured" } as Parameters<typeof setModelCapabilityField>[2], dir);
    }
    const rows = loadModelProfileStatusRows({ providerId: "grok", modelId: "grok-unlisted", dir });
    expect(rows.map((row) => row.label)).toEqual(["Model profile"]);
    expect(rows[0]?.value).toContain("effort low,high (measured)");
    expect(rows[0]?.value).toContain("cache auto-prefix (measured)");
  });

  test("a provider the probe cannot reach shows the profile but never the suggestion", async () => {
    const dir = await configDir();
    expect(isProbeableProvider("anthropic", dir)).toBe(false);
    expect(isProbeableProvider("gemini", dir)).toBe(false);
    expect(isProbeableProvider("grok", dir)).toBe(true);
    const rows = loadModelProfileStatusRows({ providerId: "anthropic", modelId: "claude-unlisted", dir });
    expect(rows.map((row) => row.label)).toEqual(["Model profile"]);
  });

  test("no provider or model, no rows", () => {
    expect(loadModelProfileStatusRows({ providerId: "", modelId: "" })).toEqual([]);
  });

  test("a quirk the probe does not measure leaves its quirks unknown", async () => {
    const dir = await configDir();
    const profile = loadModelCapabilityProfile("deepseek", "deepseek-v4-pro", { dir });
    expect(profile.quirks.value).toEqual({ requiresToolReplay: true });
    expect(unknownProbeFields(profile)).toContain("quirks");
  });

  test("unknownProbeFields lists only the measurable fields no layer knows", async () => {
    const dir = await configDir();
    const profile = loadModelCapabilityProfile("grok", "grok-4.7", { dir });
    expect(unknownProbeFields(profile)).not.toContain("context.window");
  });
});

describe("where the probe can run", () => {
  test("every /status host passes the model profile rows", () => {
    for (const file of ["src/commands/shell.ts", "src/tui/tui-shell.ts", "src/tui/chat-shell.ts"]) {
      const text = readFileSync(path.join(repoRoot, file), "utf8");
      expect(text).toContain("modelProfileRows: loadModelProfileStatusRows(");
    }
    // The readline shell has two /status paths (chat and agent mode).
    expect(readFileSync(path.join(repoRoot, "src/commands/shell.ts"), "utf8").split("modelProfileRows: loadModelProfileStatusRows(").length - 1).toBe(2);
  });

  test("the /status helper never imports the probe or makes a request", () => {
    const text = readFileSync(path.join(repoRoot, "src/commands/model-probe-hint.ts"), "utf8");
    expect(text).not.toContain("./model-probe\"");
    expect(text).not.toContain("fetch(");
  });
});
