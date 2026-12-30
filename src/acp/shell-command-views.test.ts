// The structured views of the picker and modal commands of `keryx acp --profile shell`
// (Keryx Desktop Client M2a, specification §3.9.1 "Views", decision D-10; task T10b).
//
// Two layers. The runner layer builds each view from a temp project fixture and checks its
// shape (title, rows, the command line behind every action, `confirm` on destructive and
// costly ones). The wire layer drives the real server over the in-process harness and sends
// each action back through `_keryx/command`, so a view's action is proved to be a command
// the server really runs.

import { loadTriggersConfig } from "../trigger/config";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRouting } from "../harness/routing/settings";
import type { TierSettingsSnapshot } from "../harness/routing/model-class";
import { ROUTING_CATEGORIES } from "../harness/routing/table";
import { RECOMMENDED_JEV_PROFILE } from "../review/jev-profile";
import { loadShellConfig } from "../lib/shell-config";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { findShellCommand } from "./shell-commands";
import { runShellTextCommand, type ShellCommandHost, type ShellCommandOutcome } from "./shell-command-runners";
import { scheduleActions } from "./shell-views-ops";
import { SCHEDULE_HOUR_STEPS, SCHEDULE_MINUTE_STEPS, toShellScheduleLine } from "./schedule-form";
import { parseCadence } from "../trigger/cron";
import { shellHarness, type ShellHarness } from "./shell-profile.test-helpers";
import { viewText, type ShellView } from "./shell-views";

const TIMEOUT_MS = 30_000;
const COMMAND = KERYX_ACP_EXTENSION_METHODS.command;

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project root with `.metaproject/`, as the loaders expect. */
function project(): string {
  const root = tempDir("keryx-acp-views-");
  mkdirSync(path.join(root, ".metaproject"), { recursive: true });
  return root;
}

function writeTriggers(root: string, triggers: readonly unknown[]): void {
  mkdirSync(path.join(root, ".metaproject"), { recursive: true });
  writeFileSync(path.join(root, ".metaproject", "triggers.json"), JSON.stringify({ schemaVersion: 1, triggers }, null, 2), "utf8");
}

/** A minimal flow package on disk, enough for the read-only views. */
function writeFlow(root: string, id: string, status: string, extra: Record<string, unknown> = {}): void {
  const dir = path.join(root, ".metaproject", "flows", `${id}-2026-12-22-x`);
  mkdirSync(dir, { recursive: true });
  const at = "2026-12-22T10:00:00.000Z";
  writeFileSync(path.join(dir, "flow.json"), JSON.stringify({
    schemaVersion: 2, id, slug: "x", title: `Flow ${id}`, status, createdAt: at, updatedAt: at, source: { type: "description", ref: null },
    acChecksum: null, acConfirmed: {}, pr: { url: null }, tasks: [], history: [], ...extra,
  }), "utf8");
}
const CLOSURE = { kind: "abandoned", reason: "vendor left", closedAt: "2026-12-22T10:00:00.000Z" };

/** The slice of the host a view command reads: the project, the config directory and the session's model. */
function fakeHost(cwd: string, configDir: string, overrides: Partial<ShellCommandHost> = {}): ShellCommandHost {
  return {
    cwd,
    configDir,
    session: {
      modelIds: () => ({ providerId: "anthropic", modelId: "claude-x" }),
      handle: () => ({ summary: { id: "session-1" } }),
    },
    sessionDir: () => undefined,
    ...overrides,
  } as unknown as ShellCommandHost;
}

async function run(host: ShellCommandHost, name: string, args = ""): Promise<ShellCommandOutcome> {
  const row = findShellCommand(name);
  if (row === undefined) throw new Error(`no row for /${name}`);
  const outcome = await runShellTextCommand(host, row, args);
  if (outcome === undefined) throw new Error(`/${name} ${args} was not answered`);
  return outcome;
}

function viewOf(outcome: ShellCommandOutcome): ShellView {
  if (outcome.view === undefined) throw new Error(`no view in: ${outcome.text}`);
  return outcome.view;
}

const commandsOf = (view: ShellView): string[] => view.rows.flatMap((row) => row.actions.map((item) => item.command));

describe("every served view command answers a view bare", () => {
  const NAMES = ["routing", "jevprofile", "guard", "editguard", "projectctx", "mcp", "bus", "triggers", "schedules", "governance", "autoreview", "task", "decisions", "review", "product", "ac", "workspace"];
  test("each has title, a plain-text rendering with the same title, and surface view", async () => {
    const root = project();
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    for (const name of NAMES) {
      expect(findShellCommand(name)?.surface).toBe("view");
      const outcome = await run(host, name);
      expect(outcome.refused).toBeUndefined();
      const view = viewOf(outcome);
      expect(view.title.length).toBeGreaterThan(0);
      expect(outcome.text).toBe(viewText(view));
      expect(outcome.text.startsWith(view.title)).toBe(true);
    }
  }, TIMEOUT_MS);

  test("every action command is a slash command line of a served command", async () => {
    const root = project();
    writeTriggers(root, [{ name: "sync", on: { kind: "event", event: "post-merge" }, action: { kind: "rebuild" } }]);
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    for (const name of NAMES) {
      for (const line of commandsOf(viewOf(await run(host, name)))) {
        expect(line.startsWith("/")).toBe(true);
        expect(findShellCommand(line.slice(1).split(/\s+/)[0] ?? "")).toBeDefined();
      }
    }
  }, TIMEOUT_MS);
});

describe("/routing", () => {
  test("Desktop tiers persist several models and reject a stale write", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-tier-settings-"));
    await run(host, "routing", "set subagents baseline");
    const read = async (): Promise<TierSettingsSnapshot> => JSON.parse((await run(host, "routing", "tiers")).text);
    const { revision, enabled, projectEnabled } = await read();
    expect(enabled).toBe(false);
    expect(projectEnabled).toBeNull();
    const models = [{ provider: "openrouter", model: "vendor/one" }, { provider: "openai", model: "two" }];
    const modelPools = { strong: [], middle: models, light: [] };
    const save = `tiers ${revision} ${JSON.stringify({ modelPools, enabled: true, replaceOverrides: false }, null, 1)}`;
    expect((await run(host, "routing", save)).refused).toBeUndefined();
    expect((await read()).tiers.find(row => row.tier === "middle")?.user).toEqual([
      { providerId: "openrouter", modelId: "vendor/one" }, { providerId: "openai", modelId: "two" },
    ]);
    const config = loadRouting(host.cwd, host.configDir);
    expect(config.categories.subagents).toEqual({ mode: "baseline" });
    expect(config.classes.standard.candidates.map(candidate => candidate.target.modelId)).toEqual(["vendor/one", "two"]);
    expect(await run(host, "routing", save)).toMatchObject({ refused: true, text: expect.stringContaining("revision conflict") });
    const old = await read();
    expect(old.personalOverrides).toBe(true);
    expect((await run(host, "routing", `tiers ${old.revision} ${JSON.stringify({ modelPools, enabled: true, replaceOverrides: true })}`)).refused).toBeUndefined();
    expect((await read()).personalOverrides).toBe(false);
    expect(loadRouting(host.cwd, host.configDir).categories).toMatchObject({
      subagents: { mode: "auto" }, review: { mode: "baseline" }, default: { mode: "baseline" },
    });
    const active = await read();
    expect((await run(host, "routing", `tiers ${active.revision} ${JSON.stringify({ modelPools, enabled: false, replaceOverrides: false })}`)).refused).toBeUndefined();
    expect((await read()).enabled).toBe(false);
    expect(loadRouting(host.cwd, host.configDir).categories.subagents).toEqual({ mode: "baseline" });
    expect(loadRouting(host.cwd, host.configDir).classes.standard.candidates).toHaveLength(2);
  });

  test("Desktop preserves existing pools outside the dialog's limits", async () => {
    const configDir = tempDir("keryx-acp-tier-large-pool-");
    const host = fakeHost(project(), configDir);
    const strong = Array.from({ length: 33 }, (_, i) => ({ provider: "openai", model: `existing ${i}` }));
    const candidates = strong.map(({ provider, model }, i) => ({
      target: { providerId: provider, modelId: model }, priority: strong.length - i, enabled: true,
    }));
    writeFileSync(path.join(configDir, "auth.json"), JSON.stringify({
      modelRouting: { schemaVersion: 2, classes: { expert: { candidates, selection: "priority", fallbackClasses: [] } } },
    }), { mode: 0o600 });
    const { revision }: TierSettingsSnapshot = JSON.parse((await run(host, "routing", "tiers")).text);
    const modelPools = { strong, middle: [], light: [{ provider: "openai", model: "new-model" }] };
    const saved = await run(host, "routing", `tiers ${revision} ${JSON.stringify({ modelPools, enabled: true, replaceOverrides: false })}`);
    expect(saved.refused).toBeUndefined();
    expect(loadRouting(host.cwd, configDir).classes.expert.candidates).toEqual(candidates);
  });

  test("Desktop can save models projected from a canonical category assignment", async () => {
    const configDir = tempDir("keryx-acp-tier-category-pool-");
    const host = fakeHost(project(), configDir);
    const target = { providerId: "openai", modelId: "older model" };
    writeFileSync(path.join(configDir, "auth.json"), JSON.stringify({
      modelRouting: { schemaVersion: 2, categories: { quick: { mode: "model", target } } },
    }), { mode: 0o600 });
    const settings: TierSettingsSnapshot = JSON.parse((await run(host, "routing", "tiers")).text);
    expect(settings.tiers.find(t => t.tier === "light")?.user).toEqual([target]);
    const modelPools = { strong: [], middle: [], light: [{ provider: target.providerId, model: target.modelId }] };
    const saved = await run(host, "routing", `tiers ${settings.revision} ${JSON.stringify({ modelPools, enabled: false, replaceOverrides: false })}`);
    expect(saved.refused).toBeUndefined();
    expect(loadRouting(host.cwd, configDir).categories.quick).toEqual({ mode: "model", target });
  });

  test("one row per category with its source, a set action, and a form for a model pick", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "routing"));
    expect(view.title).toBe("Routing");
    expect(viewOf(await run(host, "routing", "status"))).toEqual(view);
    expect(view.rows.map((row) => row.id)).toEqual([...ROUTING_CATEGORIES]);
    for (const row of view.rows) {
      expect(row.status).toBeDefined();
      expect(row.actions.map((item) => item.command)).toEqual([`/routing set ${row.id} baseline`]);
    }
    expect(view.form?.submit).toBe("/routing set {category} {model}");
    expect(view.form?.fields.find((field) => field.id === "category")?.options).toEqual([...ROUTING_CATEGORIES]);
  });

  test("set writes the user layer and the next view shows it; bad input is refused with usage", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    const category = ROUTING_CATEGORIES[0];
    const set = await run(host, "routing", `set ${category} openai/gpt-x`);
    expect(set.refused).toBeUndefined();
    expect(set.effects).toEqual(["config"]);
    const row = viewOf(await run(host, "routing")).rows.find((candidate) => candidate.id === category);
    expect(row?.detail).toContain("openai");
    expect(row?.status).toBe("user");
    expect((await run(host, "routing", `set ${category} nonsense`)).refused).toBe(true);
    expect((await run(host, "routing", "set no-such-category openai/x")).text).toContain("Unknown routing category");
    expect((await run(host, "routing", "trust")).text).toContain("nothing to approve");
    expect((await run(host, "routing", "wat")).refused).toBe(true);
  });
});

describe("/schedule form", () => {
  const modelHost = (modelId: string) =>
    fakeHost(project(), tempDir("keryx-acp-views-config-"), {
      session: { modelIds: () => ({ providerId: "anthropic", modelId }), handle: () => ({ summary: { id: "session-1" } }) },
    } as unknown as Partial<ShellCommandHost>);

  const fieldOf = (form: ShellView["form"], id: string) => form?.fields.find((candidate) => candidate.id === id);
  const valuesOf = (options: unknown): string[] => (options as Array<string | { value: string }>).map((o) => (typeof o === "string" ? o : o.value));

  test("cadence is a selector whose values are the ones the shell's parser accepts", async () => {
    const form = viewOf(await run(modelHost("claude-x"), "schedule")).form;
    expect(valuesOf(fieldOf(form, "repeat")?.options)).toEqual(["minutes", "hours", "daily", "weekdays", "once", "cron"]);
    expect(valuesOf(fieldOf(form, "minutes")?.options)).toEqual(["5", "6", "10", "12", "15", "20", "30"]); // what parseCadence accepts (its refusal text lists only 5,10,15,20,30)
    expect(valuesOf(fieldOf(form, "hours")?.options)).toEqual(["1", "2", "3", "4", "6", "8", "12"]);
    expect(fieldOf(form, "minutes")?.showWhen).toEqual({ field: "repeat", equals: ["minutes"] });
    expect(fieldOf(form, "hours")?.showWhen).toEqual({ field: "repeat", equals: ["hours"] });
    expect(fieldOf(form, "at")).toMatchObject({ kind: "time", showWhen: { field: "repeat", equals: ["daily", "weekdays"] } });
    expect(fieldOf(form, "cron")?.showWhen).toEqual({ field: "repeat", equals: ["cron"] });
    expect(fieldOf(form, "every")).toBeUndefined();
    expect(form?.submit).toContain("--repeat {repeat} --minutes {minutes} --hours {hours} --at {at}");
  });

  test("rates and the ceiling are optional number fields; the ceiling is not prefilled (owner decision 2026-11-18)", async () => {
    const form = viewOf(await run(modelHost("claude-x"), "schedule")).form;
    for (const id of ["rateIn", "rateOut", "ceiling"]) {
      expect(fieldOf(form, id)).toMatchObject({ kind: "number" });
      expect(fieldOf(form, id)?.required).not.toBe(true);
    }
    expect(fieldOf(form, "ceiling")).toMatchObject({ min: 0.01 });
    expect(fieldOf(form, "ceiling")?.value).toBeUndefined();
    // An unpriced model gets an empty field, not a guess.
    expect(fieldOf(form, "rateIn")?.value).toBeUndefined();
    expect(fieldOf(form, "rateOut")?.value).toBeUndefined();
  });

  test("where it runs is a required choice: a project session by default, or the sandbox in one of three modes", async () => {
    const form = viewOf(await run(modelHost("claude-x"), "schedule")).form;
    const mode = fieldOf(form, "mode");
    expect(mode).toMatchObject({ label: "Where it runs", kind: "choice", required: true, value: "session" });
    expect(valuesOf(mode?.options)).toEqual(["session", "ask", "trust", "auto"]);
    const options = (mode?.options as Array<{ value: string; label: string }>).slice(1);
    expect(options[0]!.label).toContain("denied");
    expect(options[1]!.label).toContain("non-destructive");
    expect(options[2]!.label).toContain("credential");
    // What it may send belongs to a session, and starts as nothing.
    expect(fieldOf(form, "allow")).toMatchObject({ value: "", showWhen: { field: "mode", equals: ["session"] } });
    expect(form?.submit).toContain("--run-in {mode} --allow {allow}");
  });

  test("rates are prefilled from keryx's known pricing for the session model", async () => {
    const form = viewOf(await run(modelHost("claude-sonnet-5-5"), "schedule")).form;
    expect(fieldOf(form, "rateIn")?.value).toBe("2");
    expect(fieldOf(form, "rateOut")?.value).toBe("10");
  });

  test("every connected provider is offered, usage-reporting or not; the session's is the default", async () => {
    const choice = (providerId: string, modelId: string) => ({ value: `${providerId}/${modelId}`, name: modelId, providerId, modelId });
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"), {
      session: { modelIds: () => ({ providerId: "openai", modelId: "gpt-b" }), handle: () => ({ summary: { id: "session-1" } }) },
      modelChoices: async () => [choice("anthropic", "claude-a"), choice("openai-codex", "codex-x"), choice("openai", "gpt-a"), choice("openai", "gpt-b"), choice("mystery", "m1")],
    } as unknown as Partial<ShellCommandHost>);
    const form = viewOf(await run(host, "schedule")).form;
    expect(valuesOf(fieldOf(form, "provider")?.options)).toEqual(["openai", "anthropic", "openai-codex", "mystery"]);
    expect(fieldOf(form, "provider")?.value).toBe("openai");
    expect(valuesOf(fieldOf(form, "model:openai")?.options)).toEqual(["gpt-b", "gpt-a"]);
    expect(fieldOf(form, "model:openai")).toMatchObject({ value: "gpt-b", showWhen: { field: "provider", equals: ["openai"] } });
    expect(valuesOf(fieldOf(form, "model:anthropic")?.options)).toEqual(["claude-a"]);
    expect(valuesOf(fieldOf(form, "model:openai-codex")?.options)).toEqual(["codex-x"]);
    expect(form?.submit).toContain("--model {model:openai} --model {model:anthropic} --model {model:openai-codex} --model {model:mystery}");
  });

  test("a session provider that reports no token usage is still offered, and the form is enabled", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"), {
      session: { modelIds: () => ({ providerId: "openai-codex", modelId: "codex-x" }), handle: () => ({ summary: { id: "session-1" } }) },
      modelChoices: async () => [{ value: "gemini/g1", name: "g1", providerId: "gemini", modelId: "g1" }],
    } as unknown as Partial<ShellCommandHost>);
    const view = viewOf(await run(host, "schedule"));
    expect(valuesOf(fieldOf(view.form, "provider")?.options)).toEqual(["openai-codex", "gemini"]);
    expect(fieldOf(view.form, "provider")?.value).toBe("openai-codex");
    expect(view.form?.disabled).toBeUndefined();
    expect(view.body).not.toContain("not known to report token usage");
  });

  test("the other forms mark their required fields", async () => {
    const routing = viewOf(await run(fakeHost(project(), tempDir("keryx-acp-views-config-")), "routing")).form;
    expect(routing?.fields.every((field) => field.required === true)).toBe(true);
    expect(routing?.fields.find((field) => field.id === "model")?.placeholder).toBeDefined();
  });
});

describe("/jevprofile", () => {
  test("a row per review.jev key with an opposite-value action, and a confirmed apply", async () => {
    const root = project();
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "jevprofile"));
    expect(view.rows.filter((row) => row.id !== "apply").map((row) => row.id)).toEqual(RECOMMENDED_JEV_PROFILE.map((entry) => entry.key));
    const apply = view.rows.find((row) => row.id === "apply");
    expect(apply?.actions[0]?.command).toBe("/jevprofile apply");
    expect(apply?.actions[0]?.confirm).toContain("tasks.config.json");

    const key = RECOMMENDED_JEV_PROFILE[0]?.key ?? "ci_triage";
    expect((await run(host, "jevprofile", `set ${key} on`)).effects).toEqual(["config"]);
    const after = viewOf(await run(host, "jevprofile")).rows.find((row) => row.id === key);
    expect(after?.status).toBe("on");
    expect(after?.actions[0]?.command).toBe(`/jevprofile set ${key} off`);
    expect((await run(host, "jevprofile", `set ${key} on`)).text).toContain("already on");
    expect(JSON.parse(readFileSync(path.join(root, ".metaproject", "tasks.config.json"), "utf8"))).toBeDefined();

    expect((await run(host, "jevprofile", "set bogus on")).refused).toBe(true);
    expect((await run(host, "jevprofile", `set ${key} maybe`)).text).toContain("Usage");
    expect((await run(host, "jevprofile", "apply")).refused).toBeUndefined();
  });
});

describe("/guard, /editguard, /projectctx", () => {
  test("guard and editguard views carry their on/off toggle as a text subcommand", async () => {
    const configDir = tempDir("keryx-acp-views-config-");
    const host = fakeHost(project(), configDir);
    expect(commandsOf(viewOf(await run(host, "guard")))).toEqual(["/guard on"]);
    await run(host, "guard", "on");
    expect(loadShellConfig(configDir).turnGuard?.enabled).toBe(true);
    expect(commandsOf(viewOf(await run(host, "guard")))).toEqual(["/guard off"]);

    const edit = viewOf(await run(host, "editguard"));
    expect(edit.title).toBe("Edit guard");
    expect(edit.rows[0]?.actions[0]?.command).toMatch(/^\/editguard (on|off)$/);
    expect(edit.body).toContain("No flags recorded yet.");
  });

  test("projectctx opens its status, switches enforcement through a subcommand, and refs opens the references", async () => {
    const root = project();
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "projectctx"));
    expect(view.title).toBe("Project context");
    expect(view.rows[0]?.actions[0]?.command).toMatch(/^\/projectctx (warn|block)$/);
    expect(view.body).toContain("Enforcement:");
    expect((await run(host, "projectctx", "block")).effects).toEqual(["config"]);
    expect(viewOf(await run(host, "projectctx")).rows[0]?.status).toBe("block");
    expect(viewOf(await run(host, "projectctx", "refs")).title).toBe("Project references");
  });
});

describe("/mcp, /bus", () => {
  test("mcp lists the configured servers without a live connection; trust forms are the text runner's", async () => {
    const configDir = tempDir("keryx-acp-views-config-");
    writeFileSync(path.join(configDir, "mcp-servers.json"), JSON.stringify({ servers: { local: { command: "echo", args: ["hi"] } } }), "utf8");
    const view = viewOf(await run(fakeHost(project(), configDir), "mcp"));
    expect(view.title).toBe("MCP servers");
    expect(view.rows.map((row) => row.id)).toContain("local");
    expect(view.body).toContain("keryx mcp");
    expect((await run(fakeHost(project(), configDir), "mcp", "wat")).refused).toBe(true);
  });

  test("bus is off over keryx acp: the view says so and every bus subcommand is refused", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    expect(viewOf(await run(host, "bus")).body).toContain("not joined");
    for (const args of ["send @x hi", "pause @x --ttl 1h why", "resume", "override"]) {
      const outcome = await run(host, "bus", args);
      expect(outcome.refused).toBe(true);
    }
  });
});

describe("/triggers", () => {
  test("lists event triggers with a confirmed run-now, hides it for a disabled one, and opens a detail", async () => {
    const root = project();
    writeTriggers(root, [
      { name: "sync", on: { kind: "event", event: "post-merge" }, action: { kind: "rebuild" } },
      { name: "off", enabled: false, on: { kind: "event", event: "post-merge" }, action: { kind: "rebuild" } },
    ]);
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "triggers"));
    const sync = view.rows.find((row) => row.id === "sync");
    expect(sync?.status).toBe("enabled");
    expect(sync?.actions[0]?.command).toBe("/triggers run sync");
    expect(sync?.actions[0]?.confirm).toContain("keryx trigger run sync");
    expect(view.rows.find((row) => row.id === "off")?.actions).toEqual([]);

    const detail = viewOf(await run(host, "triggers", "sync"));
    expect(detail.title).toBe("Trigger sync");
    expect(detail.body).toContain("post-merge");
    expect((await run(host, "triggers", "off-and-missing")).refused).toBe(true);
    expect((await run(host, "triggers", "run off")).text).toContain("disabled");
    expect((await run(host, "triggers", "run nosuch")).text).toContain("No trigger or schedule named 'nosuch'");
    expect((await run(host, "triggers", "run")).text).toContain("Usage: /triggers run");
  });
});

describe("/schedules", () => {
  test("a schedule declared in triggers.json is listed read-only: run-now only, with a confirm", async () => {
    const root = project();
    writeTriggers(root, [{ name: "nightly", on: { kind: "schedule", cron: "0 2 * * *" }, action: { kind: "rebuild" } }]);
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "schedules"));
    const row = view.rows.find((candidate) => candidate.id === "nightly");
    expect(row?.status).toBe("active");
    expect(row?.detail).toContain("declared in triggers.json (read-only)");
    expect(row?.actions.map((item) => item.command)).toEqual(["/schedules run nightly"]);
    expect(row?.actions[0]?.confirm).toContain("keryx trigger run --schedule nightly");
    expect(viewOf(await run(host, "schedules", "nightly")).title).toBe("Schedule nightly");
  });

  test("a local schedule offers pause or resume, run-now and delete; delete and run-now confirm", () => {
    const local = (enabled: boolean) =>
      ({
        entry: {
          name: "check",
          enabled,
          source: "store",
          fire: { kind: "schedule", cron: "0 * * * *" },
          action: { kind: "agent-task", dispatch: { permissionMode: "trust", ceilingUsd: 2 } },
        },
      }) as never;
    const active = scheduleActions(local(true));
    expect(active.map((item) => item.command)).toEqual(["/schedules pause check", "/schedules run check", "/schedule edit check", "/schedules delete check"]);
    expect(active[1]?.confirm).toContain("Permission mode trust");
    expect(active[1]?.confirm).toContain("cost is reported, not limited");
    expect(active[3]?.confirm).toContain("Delete schedule check");
    const paused = scheduleActions(local(false));
    expect(paused.map((item) => item.command)).toEqual(["/schedules resume check", "/schedule edit check", "/schedules delete check"]);
    expect(paused[2]?.confirm).toBeDefined();
  });

  test("the subcommands refuse an unknown schedule, a missing name and an event trigger", async () => {
    const root = project();
    writeTriggers(root, [{ name: "sync", on: { kind: "event", event: "post-merge" }, action: { kind: "rebuild" } }]);
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    for (const args of ["pause nosuch", "resume nosuch", "delete nosuch", "run nosuch", "run sync", "pause", "nosuch"]) {
      expect((await run(host, "schedules", args)).refused).toBe(true);
    }
    expect((await run(host, "schedules", "run sync")).text).toContain("event trigger");
  });
});

describe("/schedules runs and run-log", () => {
  test("runs is a view whose rows open run-log; run-log carries the report and the log as rows", async () => {
    const root = project();
    writeTriggers(root, [{ name: "nightly", on: { kind: "schedule", cron: "0 2 * * *" }, action: { kind: "rebuild" } }]);
    const { appendTriggerRunRecord } = await import("../trigger/record");
    await appendTriggerRunRecord(root, {
      at: "2026-11-18T02:00:05.000Z",
      trigger: "nightly",
      firedBy: { kind: "schedule", cron: "0 2 * * *" },
      action: { kind: "rebuild" },
      outcome: "ok",
      detail: "rebuilt",
      cost: { recorded: false, reason: "no model" },
    } as never);
    const logDir = path.join(root, ".metaproject", "data", "trigger", "run-now");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(path.join(logDir, "nightly-2026-11-18T02-00-00-000Z.log"), "building\n");
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const list = viewOf(await run(host, "schedules", "runs nightly"));
    expect(list.title).toBe("Runs of nightly");
    expect(list.rows.map((row) => row.status)).toEqual(["ok"]);
    const open = list.rows[0]?.actions[0]?.command ?? "";
    expect(open).toBe("/schedules run-log nightly 2026-11-18T02:00:05.000Z");
    const detail = viewOf(await run(host, "schedules", open.replace("/schedules ", "")));
    expect(detail.rows.map((row) => row.id)).toEqual(["report", "log"]);
    expect(detail.rows[1]?.detail).toBe("building\n");
    expect(detail.rows[0]?.status).toBe("missing");
  });

  test("a missing name, an unknown schedule and an unknown run are refused", async () => {
    const root = project();
    writeTriggers(root, [{ name: "nightly", on: { kind: "schedule", cron: "0 2 * * *" }, action: { kind: "rebuild" } }]);
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    for (const args of ["runs nosuch", "run-log", "run-log nightly", "run-log nightly nope", "run-log nosuch x"]) {
      expect((await run(host, "schedules", args)).refused).toBe(true);
    }
    expect(viewOf(await run(host, "schedules", "runs")).rows).toEqual([]);
  });
});

describe("/schedule", () => {
  let keyHome = "";
  const saved = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"] };
  beforeEach(() => {
    keyHome = tempDir("keryx-acp-schedule-key-");
    process.env["HOME"] = keyHome;
    process.env["XDG_DATA_HOME"] = path.join(keyHome, ".local", "share");
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const LINE = '--name check --every "every 4 hours" --rates 3,15 --ceiling 0.5 --max-seconds 300 -- Summarise my open pull requests';

  function scheduleHost(root: string, unitDir: string): ShellCommandHost {
    const program = path.join(keyHome, "bin", "true");
    mkdirSync(path.dirname(program), { recursive: true });
    copyFileSync(Bun.which("true") ?? "/usr/bin/true", program);
    chmodSync(program, 0o755);
    return fakeHost(root, tempDir("keryx-acp-views-config-"), {
      scheduleOverrides: {
        env: {},
        host: {
          backend: "systemd",
          unitDir,
          user: "someone",
          invocation: { execPath: "/opt/node/bin/node", scriptPath: "/opt/keryx/cli.js" },
          run: async (command: string) => (command === "loginctl" ? { code: 0, stdout: "Linger=yes\n", stderr: "" } : { code: 0, stdout: "", stderr: "" }),
        },
        now: () => new Date(2026, 8, 23, 5, 7, 0),
        resolveProgram: () => program,
        accountOf: async () => "someone",
        checkCredential: async () => ({ ok: true }),
      } as never,
    });
  }

  test("bare opens the creation form; a draft writes nothing and answers a confirmAction carrying the card and the exact confirmed command", async () => {
    const root = project();
    const unitDir = tempDir("keryx-acp-schedule-units-");
    const host = scheduleHost(root, unitDir);
    const form = viewOf(await run(host, "schedule"));
    expect(form.form?.submit).toContain("/schedule --name {name}");
    expect(form.form?.fields.map((field) => field.id)).toEqual(["name", "repeat", "minutes", "hours", "at", "when", "cron", "provider", "model:anthropic", "effort:anthropic:0", "mode", "allow", "rateIn", "rateOut", "ceiling", "prompt"]);

    expect(form.form?.submitLabel).toBe("Create");

    const draft = await run(host, "schedule", LINE);
    expect(draft.view).toBeUndefined();
    expect(draft.confirmAction?.label).toBe("Confirm");
    expect(draft.confirmAction?.command).toBe(`/schedule confirmed ${LINE}`);
    expect(draft.confirmAction?.confirm).toContain("cadence: 0 */4 * * * (every 4 hours)");
    // An editor that cannot ask reads the text: the card and the line to run.
    expect(draft.text).toContain(draft.confirmAction!.confirm);
    expect(draft.text).toContain(`/schedule confirmed ${LINE}`);
    expect(await readdir(unitDir)).toEqual([]);
    expect(existsSync(path.join(root, ".metaproject", "data", "schedules"))).toBe(false);
  });

  test("the form's own flags become the shell's cadence and rates, for every allowed combination", async () => {
    const base = "--name check --provider anthropic --model claude-x --rate-in 3 --rate-out 15 --ceiling 0.5 --max-seconds 300";
    const phrases: string[] = [];
    for (const n of SCHEDULE_MINUTE_STEPS) phrases.push(`--repeat minutes --minutes ${n}`);
    for (const n of SCHEDULE_HOUR_STEPS) phrases.push(`--repeat hours --hours ${n}`);
    phrases.push("--repeat daily --at 08:30", "--repeat weekdays --at 09:00", '--repeat cron --cron "0 9 * * 1-5"');
    for (const part of phrases) {
      const converted = toShellScheduleLine(`${base} ${part} -- Summarise my open pull requests`);
      if ("error" in converted) throw new Error(converted.error);
      expect(converted.line).toContain("--rates 3,15");
      expect(converted.line).not.toMatch(/--(repeat|minutes|hours|at|rate-in|rate-out)\b/);
      expect(converted.line.endsWith("-- Summarise my open pull requests")).toBe(true);
      const every = /--every ("[^"]*"|\S+)/.exec(converted.line)?.[1]?.replace(/"/g, "") ?? "";
      expect(parseCadence(every).ok).toBe(true);
    }
    expect(toShellScheduleLine('--name a --repeat once --when "2027-01-05 10:00" --cron "" -- x')).toEqual({ line: '--name a --every "once 2027-01-05 10:00" -- x' });
    expect(toShellScheduleLine('--name a --repeat once --when "" --cron "" -- x')).toEqual({ error: "When is required" });
    expect(toShellScheduleLine("--name a --repeat daily -- x")).toEqual({ error: "At (HH:MM) is required" });
    // A hand-typed line, `--cron` included, is the shell's own and is left alone.
    const typed = '--name a --cron "0 9 * * *" --rates 1,2 -- x';
    expect(toShellScheduleLine(typed)).toEqual({ line: typed });
  });

  test("a draft from the form's line succeeds for an allowed provider and carries the shell's own line in confirmAction", async () => {
    const root = project();
    const host = scheduleHost(root, tempDir("keryx-acp-schedule-units-"));
    const line = '--name check --repeat hours --hours 4 --provider anthropic --model claude-x --rate-in 3 --rate-out 15 --ceiling 0.5 --max-seconds 300 -- Summarise my open pull requests';
    const draft = (await run(host, "schedule", line)).confirmAction;
    const create = draft;
    expect(create?.confirm).toContain("cadence: 0 */4 * * * (every 4 hours)");
    expect(create?.command).toBe(`/schedule confirmed --name check --provider anthropic --model claude-x --ceiling 0.5 --max-seconds 300 --every "every 4 hours" --rates 3,15 -- Summarise my open pull requests`);
    expect((await run(host, "schedule", create!.command.replace("/schedule ", ""))).text).toContain('"check" stored and installed');
  });

  test("a form line with its optional rates and ceiling left empty drafts, and the mode choice reaches the stored schedule (owner decision 2026-11-18)", async () => {
    const root = project();
    const host = scheduleHost(root, tempDir("keryx-acp-schedule-units-"));
    // What the client sends when Input $/1M, Output $/1M and the ceiling are empty: the flags with no value.
    const line = "--name check --repeat hours --hours 4 --at  --cron  --provider anthropic --model claude-x --mode auto --rate-in  --rate-out  --ceiling  -- Summarise my open pull requests";
    const converted = toShellScheduleLine(line);
    if ("error" in converted) throw new Error(converted.error);
    expect(converted.line).not.toContain("--rates");
    expect(converted.line).not.toContain("--ceiling");
    expect(converted.line).toContain("--mode auto");
    const draft = (await run(host, "schedule", line)).confirmAction;
    expect(draft?.confirm).toContain("permission mode auto");
    expect(draft?.confirm).toContain('no rates, so the cost reads "cost unknown"');
    expect((await run(host, "schedule", draft!.command.replace("/schedule ", ""))).text).toContain('"check" stored and installed');
    const stored = loadTriggersConfig(root).triggers.find((t) => t.name === "check");
    const dispatch = stored?.action.kind === "agent-task" ? stored.action.dispatch : undefined;
    expect(dispatch?.permissionMode).toBe("auto");
    expect(dispatch?.rates).toBeUndefined();
    expect(dispatch?.ceilingUsd).toBeUndefined();
  });

  test("/schedules shows the permission mode in the row and the detail (owner decision 2026-11-18)", async () => {
    const root = project();
    const host = scheduleHost(root, tempDir("keryx-acp-schedule-units-"));
    const created = await run(host, "schedule", `confirmed ${LINE.replace(" -- ", " --mode auto -- ")}`);
    expect(created.refused).toBeUndefined();
    const row = viewOf(await run(host, "schedules")).rows.find((candidate) => candidate.id === "check");
    expect(row?.detail).toContain("mode auto");
    const detail = viewOf(await run(host, "schedules", "check"));
    expect(detail.body).toMatch(/mode\s+auto \(/);
  });

  test("the form keeps a prompt of several lines with quotes and apostrophes, and Edit opens it filled in and changes only what differs", async () => {
    const root = project();
    const host = scheduleHost(root, tempDir("keryx-acp-schedule-units-"));
    const prompt = `Don't miss "urgent" PRs.\n\n- list them -- newest first\n- say who's waiting`;
    const draft = (await run(host, "schedule", `--name check --repeat hours --hours 4 --at  --provider anthropic --model claude-x --mode trust --rate-in  --rate-out  --ceiling  -- ${prompt}`)).confirmAction!;
    expect(draft.confirm).toContain(`prompt:\n  | Don't miss "urgent" PRs.\n  | \n  | - list them -- newest first`);
    await run(host, "schedule", draft.command.replace("/schedule ", ""));
    const stored = () => loadTriggersConfig(root).triggers.find((t) => t.name === "check")!;
    expect(stored().action).toMatchObject({ prompt });

    const row = viewOf(await run(host, "schedules")).rows.find((candidate) => candidate.id === "check");
    expect(row?.actions.map((a) => a.command)).toContain("/schedule edit check");
    const form = viewOf(await run(host, "schedule", "edit check")).form!;
    const valueOf = (id: string) => form.fields.find((field) => field.id === id)?.value;
    expect([valueOf("repeat"), valueOf("hours"), valueOf("mode"), valueOf("prompt")]).toEqual(["hours", "4", "trust", prompt]);
    expect(form.fields.map((field) => field.id)).not.toContain("name");
    expect(form.submit).toStartWith("/schedule edit check --repeat");

    const edit = (await run(host, "schedule", `edit check --repeat minutes --minutes 30 --provider anthropic --model claude-x --mode trust --ceiling  -- ${prompt}`)).confirmAction!;
    expect(edit.confirm).toContain("+ cadence: */30 * * * *");
    expect(edit.confirm).not.toContain("urgent");
    expect((await run(host, "schedule", edit.command.replace("/schedule ", ""))).text).toContain('"check" changed (cadence)');
    expect(stored().fire).toEqual({ kind: "schedule", cron: "*/30 * * * *" });
    expect(stored().action).toMatchObject({ prompt });
    // One time opens as one time, and saving it unchanged is no change.
    const once = (await run(host, "schedule", `edit check --repeat once --when "in 3 days" -- ${prompt}`)).confirmAction!;
    await run(host, "schedule", once.command.replace("/schedule ", ""));
    const fields = viewOf(await run(host, "schedule", "edit check")).form!.fields;
    const when = fields.find((field) => field.id === "when")?.value;
    expect(fields.find((field) => field.id === "repeat")?.value).toBe("once");
    expect(stored().fire).toMatchObject({ once: String(when).replace(" ", "T") });
    expect((await run(host, "schedule", `edit check --repeat once --when "${when}" --cron "" -- ${prompt}`)).text).toContain("nothing changes");
    expect((await run(host, "schedule", "edit nobody")).refused).toBe(true);
  });

  test("an emptied optional field clears the stored one on an edit, and is only left out on a creation", () => {
    expect(toShellScheduleLine("edit a --repeat hours --hours 4 --effort  --ceiling  -- x")).toEqual({ line: 'edit a --no-effort --no-ceiling --every "every 4 hours" -- x' });
    expect(toShellScheduleLine("--name a --repeat hours --hours 4 --effort  --ceiling  -- x")).toEqual({ line: '--name a --every "every 4 hours" -- x' });
    // The client drops the flag of a hidden field, and keeps the flag of an empty one.
    const ran = (rest: string) => toShellScheduleLine(`${rest} -- x`);
    expect(ran("--name a --repeat hours --hours 4 --run-in session --allow")).toEqual({ line: '--name a --session --every "every 4 hours" -- x' });
    expect(ran("edit a --repeat hours --hours 4 --run-in session --allow")).toEqual({ line: 'edit a --session --no-allow --every "every 4 hours" -- x' });
    expect(ran("edit a --repeat hours --hours 4 --run-in session --allow push-branches,post-comments")).toEqual({ line: 'edit a --session --allow push-branches,post-comments --every "every 4 hours" -- x' });
    expect(ran("edit a --repeat hours --hours 4 --run-in ask")).toEqual({ line: 'edit a --sandbox --mode ask --every "every 4 hours" -- x' });
  });

  test("giving only one of the two rates is refused; both empty is fine", () => {
    const one = toShellScheduleLine("--name a --repeat hours --hours 4 --rate-in 3 --rate-out -- x");
    expect("error" in one && one.error).toContain("both Input $/1M and Output $/1M");
    expect("error" in toShellScheduleLine("--name a --repeat hours --hours 4 --rate-in --rate-out -- x")).toBe(false);
  });

  test("a form line missing its cadence part is refused with the field's name", async () => {
    const host = scheduleHost(project(), tempDir("keryx-acp-schedule-units-"));
    const outcome = await run(host, "schedule", "--name a --repeat minutes --rate-in 1 --rate-out 2 --ceiling 1 -- x");
    expect(outcome.refused).toBe(true);
    expect(outcome.text).toContain("Every (minutes) is required");
  });

  test("confirmed stores and installs; a bad line is refused before any card", async () => {
    const root = project();
    const unitDir = tempDir("keryx-acp-schedule-units-");
    const host = scheduleHost(root, unitDir);
    const created = await run(host, "schedule", `confirmed ${LINE}`);
    expect(created.refused).toBeUndefined();
    expect(created.text).toContain('"check" stored and installed');
    expect((await readdir(unitDir)).length).toBeGreaterThan(0);
    const listed = viewOf(await run(host, "schedules"));
    const row = listed.rows.find((candidate) => candidate.id === "check");
    expect(row?.actions.map((item) => item.command)).toEqual(["/schedules pause check", "/schedules run check", "/schedule edit check", "/schedules delete check"]);
    expect(row?.actions[3]?.confirm).toContain("Delete schedule check");

    const bad = await run(host, "schedule", "--every nonsense");
    expect(bad.refused).toBe(true);
    expect(bad.view).toBeUndefined();
    expect((await run(host, "schedule", `confirmed --every nonsense`)).refused).toBe(true);
  });
});

describe("/governance, /autoreview, /task", () => {
  test("governance runs the report in process, lists it, and check/close refuse an unknown flow", async () => {
    const root = project();
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const first = viewOf(await run(host, "governance"));
    expect(first.rows[0]?.actions[0]?.command).toBe("/governance run");
    expect(first.body).toContain("No governance report yet");
    expect((await run(host, "governance", "run")).text).toContain("Governance report written");
    const second = viewOf(await run(host, "governance"));
    expect(second.rows[0]?.status).toBe("stored");
    expect(second.rows[0]?.actions[0]?.label).toBe("Re-run");
    expect((await run(host, "governance", "check nosuch")).refused).toBe(true);
    expect((await run(host, "governance", "close nosuch")).refused).toBe(true);
    expect((await run(host, "governance", "check")).text).toContain("Usage: /governance check");
  }, TIMEOUT_MS);

  test("flow 565: governance shows why a flow was closed and offers no action on it", async () => {
    const root = project();
    writeFlow(root, "001", "done");
    writeFlow(root, "002", "closed", { closure: CLOSURE });
    writeFlow(root, "003", "in-progress");
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    await run(host, "governance", "run");
    const view = viewOf(await run(host, "governance"));
    const row = (id: string) => view.rows.find((item) => item.id === id);
    expect(row("002")?.status).toBe("closed:abandoned");
    expect(row("002")?.detail).toContain("closed abandoned: vendor left");
    expect(row("002")?.actions).toEqual([]);
    expect(row("001")?.actions).toEqual([]);
    expect(row("003")?.actions.map((item) => item.label)).toEqual(["Check", "Complete"]);
    expect(row("003")?.detail).not.toContain("closed");
    // The live summary's own wording: the stored report below it words the same count differently.
    expect(view.body).toContain("closed (not done): abandoned 1");
  }, TIMEOUT_MS);

  test("flow 565: /ac lists a closed flow no more than a done one", async () => {
    const root = project();
    writeFlow(root, "001", "done");
    writeFlow(root, "002", "closed", { closure: CLOSURE });
    writeFlow(root, "003", "in-progress");
    const view = viewOf(await run(fakeHost(root, tempDir("keryx-acp-views-config-")), "ac"));
    expect(view.rows.map((item) => item.id)).toEqual(["003"]);
  }, TIMEOUT_MS);

  test("autoreview lists runs, reads an arbiter log, and refuses start and stop with the reason", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    expect(viewOf(await run(host, "autoreview")).body).toContain("No autonomous reviews yet");
    expect((await run(host, "autoreview", "arbiter")).text).toContain("no autonomous review yet");
    for (const args of ["start https://github.com/o/r/pull/1", "stop"]) {
      const outcome = await run(host, "autoreview", args);
      expect(outcome.refused).toBe(true);
      expect(outcome.text).toContain("does not start or stop autonomous reviews");
    }
    expect((await run(host, "autoreview", "bogus")).refused).toBe(true);
  });

  test("task opens a form over the five Hub modes; submitting without a Hub connection is refused with the reason", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "task"));
    expect(view.form?.fields.find((field) => field.id === "mode")?.options).toEqual(["quick", "bug", "task", "epic", "refactor"]);
    expect(view.form?.submit).toBe("/task {mode} {description} || {criteria}");
    const refused = await run(host, "task", "bug the login page is broken || it loads; it validates");
    expect(refused.refused).toBe(true);
    expect(refused.text).toContain("/task:");
    expect((await run(host, "task", "nonsense words")).text).toContain("Usage: /task");
  });
});

describe("/review, /ci, /conform, /ac, /decisions, /product, /workspace", () => {
  test("bare /review lists nothing to review; accept, accept-ack and decline need a workspace and a proposal", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    expect(viewOf(await run(host, "review")).body).toContain("Nothing needs review right now.");
    for (const verb of ["accept", "accept-ack", "decline"]) {
      const outcome = await run(host, "review", `${verb} only-one-arg`);
      expect(outcome.refused).toBe(true);
      expect(outcome.text).toContain("Usage: /review accept|accept-ack|decline");
    }
    expect((await run(host, "review", "banana")).refused).toBe(true);
  });

  test("/review doctor answers the all-reviews report as text; a bad flag or two pull requests are refused with the usage", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    const all = await run(host, "review", "doctor");
    expect(all.refused).toBeUndefined();
    expect(all.text).toContain("review doctor: every reviewed pull request");
    expect(all.text).toContain("(no review.json in this project)");
    const bad = await run(host, "review", "doctor --bogus");
    expect(bad.refused).toBe(true);
    expect(bad.text).toContain("Usage: /review doctor");
    expect((await run(host, "review", "doctor 1 2")).refused).toBe(true);
    expect((await run(host, "review", "doctor not-a-pr")).text).toContain("is not a pull request URL or number");
  });

  test("/review doctor --repair diagnoses first and asks before repairing; nothing repairable asks nothing", async () => {
    const root = project();
    const host = fakeHost(root, tempDir("keryx-acp-views-config-"));
    const clean = await run(host, "review", "doctor --repair");
    expect(clean.confirmAction).toBeUndefined();
    expect(clean.text).toContain("Nothing to repair.");
    const stray = `${root}/.metaproject/reviews/.metaproject`;
    mkdirSync(`${stray}/reviews`, { recursive: true });
    writeFileSync(`${stray}/reviews/x`, "x");
    const draft = await run(host, "review", "doctor --repair");
    expect(draft.confirmAction?.command).toBe("/review doctor confirmed --repair");
    expect(draft.confirmAction?.confirm).toContain("safe repairs");
    expect(draft.effects).toBeUndefined();
    expect(existsSync(stray)).toBe(true);
    const applied = await run(host, "review", draft.confirmAction?.command.replace("/review ", "") ?? "");
    expect(applied.confirmAction).toBeUndefined();
    expect(applied.effects).toBeUndefined();
    expect(existsSync(stray)).toBe(false);
  });

  test("ac, product and workspace read their sources and say what is missing; they take no unknown arguments", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    expect(viewOf(await run(host, "ac")).body).toContain("No open flows with frozen acceptance criteria.");
    expect((await run(host, "ac", "recheck nosuch")).refused).toBe(true);
    expect((await run(host, "ac", "recheck")).text).toContain("Usage: /ac recheck");
    expect(viewOf(await run(host, "workspace")).body).toContain("No workspace bound to this session yet");
    expect(viewOf(await run(host, "product")).title).toContain("Product");
    expect((await run(host, "product", "x")).refused).toBe(true);
  });

  test("ci and conform refuse an unknown subcommand; triage and run name what they need", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    expect((await run(host, "ci", "wat")).refused).toBe(true);
    expect((await run(host, "ci", "triage")).text).toContain("Usage: /ci triage");
    expect((await run(host, "conform", "wat")).refused).toBe(true);
    expect((await run(host, "conform", "run")).text).toContain("Usage: /conform run");
  });

  test("decisions opens its report with an arms action and a reason form; reason and change refuse without a decision", async () => {
    const host = fakeHost(project(), tempDir("keryx-acp-views-config-"));
    const view = viewOf(await run(host, "decisions"));
    expect(view.rows[0]?.actions[0]?.command).toBe("/decisions arms");
    expect(view.form?.submit).toBe("/decisions reason {reason}");
    expect((await run(host, "decisions", "arms")).refused).toBeUndefined();
    expect((await run(host, "decisions", "change")).refused).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Over the wire: every action is a command the server runs
// ---------------------------------------------------------------------------

async function send(h: ShellHarness, sessionId: string, name: string, args?: string) {
  const id = h.request(COMMAND, { sessionId, name, ...(args !== undefined ? { args } : {}) });
  const reply = await h.waitFor((f) => f.id === id);
  if (reply.result === undefined) throw new Error(`${name}: ${JSON.stringify(reply.error)}`);
  const keryx = ((reply.result["_meta"] as { keryx?: { effects?: string[]; refused?: boolean } } | undefined)?.keryx ?? {}) as {
    effects?: string[];
    refused?: boolean;
  };
  return { text: reply.result["text"] as string, effects: keryx.effects, refused: keryx.refused === true };
}

/** Sends one action's command line (`/name args`) the way a client does. */
function sendLine(h: ShellHarness, sessionId: string, line: string) {
  const [name = "", ...rest] = line.trim().split(/\s+/);
  return send(h, sessionId, name, rest.length > 0 ? rest.join(" ") : undefined);
}

describe("a view's actions round-trip through _keryx/command", () => {
  test("settings family: routing, jevprofile, guard, editguard and projectctx actions write what the next view shows", async () => {
    const configDir = tempDir("keryx-acp-views-config-");
    const h = shellHarness({ serverOptions: { shellConfigDir: configDir } });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const category = ROUTING_CATEGORIES[0];
      const set = await sendLine(h, sessionId, `/routing set ${category} openai/gpt-x`);
      expect(set).toMatchObject({ refused: false, effects: ["config"] });
      expect(await send(h, sessionId, "routing")).toMatchObject({ refused: false });
      expect((await send(h, sessionId, "routing")).text).toContain("openai");

      const key = RECOMMENDED_JEV_PROFILE[0]?.key ?? "ci_triage";
      expect((await sendLine(h, sessionId, `/jevprofile set ${key} on`)).effects).toEqual(["config"]);
      expect(existsSync(path.join(h.projectDir, ".metaproject", "tasks.config.json"))).toBe(true);
      expect((await send(h, sessionId, "jevprofile")).text).toContain("[on]");

      expect((await sendLine(h, sessionId, "/guard on")).effects).toEqual(["config"]);
      expect((await sendLine(h, sessionId, "/editguard on")).effects).toEqual(["config"]);
      expect((await sendLine(h, sessionId, "/projectctx block")).effects).toEqual(["config"]);
      expect((await send(h, sessionId, "projectctx")).text).toContain("[block]");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("operations family: governance run, trigger and schedule refusals, autoreview and bus refusals, and the Hub-less /task", async () => {
    const h = shellHarness();
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      writeTriggers(h.projectDir, [
        { name: "sync", on: { kind: "event", event: "post-merge" }, action: { kind: "rebuild" } },
        { name: "off", enabled: false, on: { kind: "event", event: "post-merge" }, action: { kind: "rebuild" } },
      ]);
      expect((await sendLine(h, sessionId, "/governance run")).text).toContain("Governance report written");
      expect((await send(h, sessionId, "governance")).text).toContain("[stored]");
      expect((await send(h, sessionId, "triggers")).text).toContain("/triggers run sync");
      expect(await sendLine(h, sessionId, "/triggers run off")).toMatchObject({ refused: true });
      expect(await sendLine(h, sessionId, "/schedules pause nosuch")).toMatchObject({ refused: true });
      expect(await sendLine(h, sessionId, "/autoreview start https://github.com/o/r/pull/1")).toMatchObject({ refused: true });
      expect(await sendLine(h, sessionId, "/bus pause @x why")).toMatchObject({ refused: true });
      expect((await sendLine(h, sessionId, "/task bug the page is broken")).refused).toBe(true);
      expect((await send(h, sessionId, "schedule")).text).toContain("form:");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("review family: every subcommand answers over the wire, and a view command never answers 'not served yet'", async () => {
    const h = shellHarness();
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      for (const line of ["/review", "/ac", "/product", "/workspace", "/decisions", "/decisions arms", "/ci wat", "/conform wat", "/ac recheck nosuch", "/review decline a"]) {
        const reply = await sendLine(h, sessionId, line);
        expect(reply.text).not.toContain("not served yet");
      }
      expect((await sendLine(h, sessionId, "/review decline a")).refused).toBe(true);
      expect((await sendLine(h, sessionId, "/decisions")).refused).toBe(false);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});
