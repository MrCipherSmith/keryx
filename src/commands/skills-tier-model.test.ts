import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TaskTierModel } from "../gdskills/task-tier-model";
import { GROUP_SUBCOMMANDS } from "../lib/group-subcommands";
import { skillsCommand } from "./skills";
import { detectTaskTierHost, skillsTierModelCommand, taskTierModelHere } from "./skills-tier-model";

const SESSION = ["--session-provider", "acme", "--session-model", "acme-mini-2"];
const ENV_SESSION = { KERYX_SESSION_PROVIDER: "acme", KERYX_SESSION_MODEL: "acme-mini-2" };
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
  process.exitCode = exitCode ?? 0;
  rmSync(dir, { recursive: true, force: true });
});

function catalogFile(...models: string[]): string {
  const file = path.join(dir, "catalog.json");
  writeFileSync(file, JSON.stringify(models.length === 0 ? [] : [{ name: "acme", models }]));
  return file;
}
async function run(args: string[], env: Record<string, string> = {}): Promise<TaskTierModel> {
  logs.length = 0;
  await skillsTierModelCommand([...args, "--json"], env);
  return JSON.parse(logs.join("\n")) as TaskTierModel;
}

test("resolves against a supplied catalogue and exits 0", async () => {
  const catalog = catalogFile("acme-mini-2", "acme-medium-3", "acme-large-5");
  const at = (tier: string) => run(["--tier", tier, "--host", "keryx-shell", ...SESSION, "--catalog", catalog]);
  expect((await at("deep")).model).toBe("acme-large-5");
  expect((await at("standard")).model).toBe("acme-medium-3");
  expect((await at("light")).model).toBe("acme-mini-2");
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
  expect(logs.join("\n")).toContain("model: acme-large-5");
  expect(logs.join("\n")).toContain("placement: light=acme-mini-2 standard=acme-large-5 deep=acme-large-5");
});

test("bad arguments and an unreadable catalogue are refused, not recorded", async () => {
  for (const args of [
    [],
    ["--tier", "enormous"],
    ["--tier"],
    ["--tier", "deep", "--host", "elsewhere"],
    ["--tier", "deep", "--unknown"],
    ["--tier", "deep", "--host", "keryx-shell", ...SESSION, "--catalog", path.join(dir, "missing.json")],
  ]) {
    process.exitCode = 0;
    await skillsTierModelCommand(args, {});
    expect(process.exitCode).toBe(1);
  }
  expect(logs).toEqual([]);
  expect(errors.length).toBe(6);
});

test("the host is detected: Claude Code before the session variables, a named session means keryx shell", () => {
  expect(detectTaskTierHost({ CLAUDECODE: "1", ...ENV_SESSION })).toBe("claude-code");
  expect(detectTaskTierHost({ KERYX_TOOL_CALL: "1" })).toBe("keryx-shell");
  expect(detectTaskTierHost(ENV_SESSION)).toBe("keryx-shell");
  expect(detectTaskTierHost({ CODEX_SANDBOX: "seatbelt" })).toBe("other");
  expect(detectTaskTierHost({})).toBe("other");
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
});

test("the session comes from the environment, and a discovery that throws is a reason", async () => {
  const input = { tier: "deep" as const, env: ENV_SESSION, configDir: dir };
  const found = await taskTierModelHere({ ...input, discover: async () => [{ name: "acme", models: ["acme-large-5", "acme-mini-2"] }] });
  expect(found.record).toMatchObject({ provider: "acme", model: "acme-large-5", source: "discovered" });
  const failed = await taskTierModelHere({ ...input, discover: async () => { throw new Error("socket closed"); } });
  expect(failed.record).toMatchObject({ model: "acme-mini-2", inherit: true, reason_id: "discovery-failed" });
});

test("`keryx skills` routes to it and its --help resolves nothing", async () => {
  expect(GROUP_SUBCOMMANDS.get("skills")).toContain("tier-model");
  await skillsCommand(["tier-model", "--help"]);
  expect(logs.join("\n")).toContain("keryx skills tier-model --tier");
  expect(logs.join("\n")).not.toContain("# skills tier-model");
});
