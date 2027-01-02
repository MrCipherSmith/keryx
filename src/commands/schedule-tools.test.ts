import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
// Flow 295 (AC7): `schedule_create` from plain language, through the REAL agent
// loop. The model is scripted. The approval must ask in EVERY permission mode,
// `auto` included, and show the card. A declined card writes and installs nothing.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAgentTurn, type AgentDeps, type AgentIO, type ApprovalMeta } from "./agent";
import { requestFromToolInput, scheduleTools, type ScheduleEditorDraft } from "./schedule-tools";
import { buildUnattendedRoster } from "./trigger-dispatch";
import type { NormalizedEvent, NormalizedMessage, ProviderDescription, ProviderPort, StreamOptions, NormalizedRequest } from "../harness/provider/types";
import type { CommandResult, ScheduleHost } from "../trigger/install";
import { loadTriggersConfig, scheduleStorePath } from "../trigger/config";
import type { WorkOrigin } from "../harness/tool/builtin/work-origin";
import { UNATTENDED_EXCLUDED_TOOLS, unattendedRefusal } from "../trigger/unattended";

// Flow 295 (F1): confirming a schedule creates the per-machine signing key in keryx's
// user-global directory. Point HOME and XDG_DATA_HOME at a throwaway directory so no
// test ever writes the developer's real key.
let keyHome = "";
const savedKeyEnv = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"] };
beforeEach(async () => {
  keyHome = await mkdtemp(path.join(tmpdir(), "keryx-schedule-key-home-"));
  process.env["HOME"] = keyHome;
  process.env["XDG_DATA_HOME"] = path.join(keyHome, ".local", "share");
});
afterEach(async () => {
  for (const [name, value] of Object.entries(savedKeyEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(keyHome, { recursive: true, force: true });
});

/** A real, executable stand-in for a granted program, outside every project root. */
function fakeProgram(program: string): string {
  const dir = path.join(keyHome, "bin");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, program);
  // A real binary, not a `#!` script: drafting refuses scripts and shims (flow 295 N2).
  // `true` lives in /bin on Linux and in /usr/bin on macOS (flow 295: macOS CI).
  copyFileSync(Bun.which("true") ?? "/usr/bin/true", file);
  chmodSync(file, 0o755);
  return file;
}


const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: false,
    structuredOutput: false,
    reasoningMetadata: false,
    promptCaching: false,
    vision: false,
    tokenCounting: false,
    modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

type Round = Partial<NormalizedEvent>[];
function scripted(rounds: Round[]): ProviderPort {
  let call = 0;
  return {
    describe: () => DESCRIPTION,
    stream: (_request: NormalizedRequest, opts: StreamOptions) => {
      const round = rounds[call] ?? [{ kind: "text_delta", text: "ok" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of round) yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
      })();
    },
  };
}

const REQUEST = {
  name: "check-github",
  cadence: "every 4 hours",
  prompt: "Check open PRs on MrCipherSmith/keryx and summarise what needs my attention",
  rates: { inputUsdPerMTok: 3, outputUsdPerMTok: 15 },
  ceilingUsd: 0.5,
  sandbox: true,
  tools: ["gh.pr.list"],
  repos: ["MrCipherSmith/keryx"],
};

let root = "";
let unitDir = "";
let hostCalls: string[] = [];

function host(): ScheduleHost {
  return {
    backend: "systemd",
    unitDir,
    user: "someone",
    invocation: { execPath: "/bin/true", scriptPath: "/bin/true" },
    run: async (command, args): Promise<CommandResult> => {
      hostCalls.push([command, ...args].join(" "));
      return command === "loginctl" ? { code: 0, stdout: "Linger=yes\n", stderr: "" } : { code: 0, stdout: "", stderr: "" };
    },
  };
}

async function turn(mode: "ask" | "trust" | "auto", answer: boolean, env: NodeJS.ProcessEnv = {}): Promise<{ asked: { tool: string; meta: ApprovalMeta | undefined }[]; autoApproved: string[]; toolOutput: string }> {
  const tools = scheduleTools({
    projectRoot: root,
    defaults: () => ({ provider: "anthropic", model: "claude-x" }),
    host: host(),
    // Isolate only the fake caller; never modify the runner's agent marker.
    env,
    now: () => new Date(2026, 8, 23, 5, 7, 0),
    resolveProgram: (p) => fakeProgram(p),
    accountOf: async () => "MrCipherSmith",
    // Flow 302: no model is ever called in this suite, so the two new draft-time checks
    // are stubbed to stay out of its way; they get their own dedicated tests.
    checkCredential: async () => ({ ok: true }),
  });
  const asked: { tool: string; meta: ApprovalMeta | undefined }[] = [];
  const autoApproved: string[] = [];
  const history: NormalizedMessage[] = [];
  const deps: AgentDeps = {
    provider: scripted([
      [
        { kind: "tool_call_start", toolCallId: "c1", toolName: "schedule_create" },
        { kind: "tool_call_end", toolCallId: "c1", input: JSON.stringify(REQUEST) },
        { kind: "model_end" },
      ],
    ]),
    providerId: "scripted",
    modelId: "m",
    tools,
    systemInstruction: "test",
    idSeq: (() => {
      let n = 0;
      return () => `id${n++}`;
    })(),
  };
  const io: AgentIO = {
    write: () => {},
    permissionMode: () => mode,
    readOnly: () => false,
    requestApproval: async (tool, _input, meta) => {
      asked.push({ tool, meta });
      return answer;
    },
    onAutoApproved: (tool) => {
      autoApproved.push(tool);
    },
  };
  await runAgentTurn(io, deps, history, "schedule me a task every 4 hours to check GitHub");
  const toolOutput = history.filter((m) => m.role === "tool").map((m) => m.content).join("\n");
  return { asked, autoApproved, toolOutput };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-schedule-tool-"));
  unitDir = await mkdtemp(path.join(tmpdir(), "keryx-schedule-tool-units-"));
  hostCalls = [];
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(unitDir, { recursive: true, force: true });
});

describe("AC7: schedule_create always asks and shows the card", () => {
  for (const mode of ["auto", "trust", "ask"] as const) {
    test(`under "${mode}", an agent-origin caller is refused before approval or installation`, async () => {
      const result = await turn(mode, true, { KERYX_TOOL_CALL: "1" });
      expect(result.asked).toEqual([]);
      expect(result.autoApproved).toEqual([]);
      expect(result.toolOutput).toContain("KERYX_TOOL_CALL=1");
      expect(existsSync(scheduleStorePath(root))).toBe(false);
      expect(await readdir(unitDir)).toEqual([]);
      expect(hostCalls).toEqual([]);
    });
  }

  for (const mode of ["auto", "trust", "ask"] as const) {
    test(`under "${mode}", a declined card writes nothing and installs nothing`, async () => {
      const result = await turn(mode, false);
      expect(result.autoApproved).toEqual([]);
      expect(result.asked).toHaveLength(1);
      const meta = result.asked[0]!.meta!;
      expect(meta.alwaysAsk).toBe(true);
      // "credentials"-class floor: never remembered, never offered "always".
      expect(meta.card?.[0]).toBe('Schedule "check-github" — confirm to store it and install a background timer');
      expect(meta.card).toContain("cadence: 0 */4 * * * (every 4 hours)");
      expect(meta.card?.join("\n")).toContain(`  - gh.pr.list: ${path.join(keyHome, "bin", "gh")}`);
      expect(result.toolOutput).toContain("not confirmed by the operator; nothing was written or installed");
      expect(existsSync(scheduleStorePath(root))).toBe(false);
      expect(await readdir(unitDir)).toEqual([]);
      expect(hostCalls.filter((c) => c.startsWith("systemctl"))).toEqual([]);
    });
  }

  test("a confirmed card stores exactly the drafted entry and installs its timer", async () => {
    const result = await turn("auto", true);
    expect(result.toolOutput).toContain('Schedule "check-github" is stored and installed (systemd');
    const entry = loadTriggersConfig(root).triggers.find((t) => t.name === "check-github");
    expect(entry?.confirmedHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await readdir(unitDir)).length).toBe(2);
  });

  test("schedule_create is not in any unattended roster, and the floor refuses it by name", () => {
    expect(UNATTENDED_EXCLUDED_TOOLS).toContain("schedule_create");
    expect(unattendedRefusal("schedule_create", {})).toContain("is not offered to an unattended run");
    expect(buildUnattendedRoster(root).map((t) => t.definition.name)).not.toContain("schedule_create");
  });
});

describe("where a task runs", () => {
  const binding = { projectRoot: "/nowhere", defaults: () => ({ provider: "p", model: "m" }) };
  const input = { name: "a", cadence: "hourly", prompt: "x" };

  test("a project session that sends nothing is the default; the sandbox's settings without the sandbox are an error, never dropped", () => {
    expect(requestFromToolInput(input, binding)).toMatchObject({ session: { allow: [] } });
    expect(requestFromToolInput({ ...input, permissionMode: "auto", session: { allow: ["post-comments"] } }, binding)).toEqual({ ...input, provider: "p", model: "m", session: { allow: ["post-comments"] } } as never);
    expect(requestFromToolInput({ ...input, permissionMode: "ask", tools: ["gh.pr.list"] }, binding)).toMatchObject({ error: expect.stringContaining("permissionMode, tools: only for a task in the sandbox") });
    expect(requestFromToolInput({ ...input, sandbox: true, permissionMode: "trust" }, binding)).toEqual({ ...input, provider: "p", model: "m", permissionMode: "trust", tools: [], repos: [] } as never);
    expect(requestFromToolInput({ ...input, sandbox: true, session: {} }, binding)).toMatchObject({ error: expect.stringContaining("either") });
    expect(requestFromToolInput({ ...input, work: { sources: ["prs"] } }, binding)).not.toHaveProperty("session");
  });
});

describe("schedule_edit: the same floor, only what changes", () => {
  const editTool = () => {
    const tools = scheduleTools({
      projectRoot: root,
      host: host(),
      env: {},
      now: () => new Date(2026, 8, 23, 5, 7, 0),
      resolveProgram: (p) => fakeProgram(p),
      accountOf: async () => "MrCipherSmith",
      checkCredential: async () => ({ ok: true }),
    });
    return tools.find((t) => t.definition.name === "schedule_edit")!;
  };

  test("the card shows the change, the yes stores exactly that, and nothing is stored without it", async () => {
    await turn("auto", true);
    const edit = editTool();
    const input = { name: "check-github", permissionMode: "trust", clear: ["rates"] };
    const shown = await edit.confirmation!(input);
    if (!("card" in shown)) throw new Error(JSON.stringify(shown));
    expect(shown.title).toBe("Change schedule check-github?");
    expect(shown.card.join("\n")).toContain("unchanged: cadence, prompt, network, granted tools, timer");
    expect((await edit.invoke(input)).isError).toBe(true);
    expect((await edit.invoke(input, { confirmationToken: shown.token! })).output).toContain("changed (runner, cost and time limit)");
    const action = loadTriggersConfig(root).triggers[0]!.action;
    expect(action.kind === "agent-task" && [action.dispatch.permissionMode, action.dispatch.rates]).toEqual(["trust", undefined]);
  });

  test("a fallback takes the stored provider, and `clear` takes it away", async () => {
    await turn("auto", true);
    const edit = editTool();
    const apply = async (input: Record<string, unknown>) => {
      const shown = await edit.confirmation!(input);
      if (!("card" in shown)) throw new Error(JSON.stringify(shown));
      expect((await edit.invoke(input, { confirmationToken: shown.token! })).isError).toBe(false);
      const action = loadTriggersConfig(root).triggers[0]!.action;
      return action.kind === "agent-task" ? action.dispatch : undefined;
    };
    const dispatch = await apply({ name: "check-github", fallback: { model: "spare-model" } });
    expect(dispatch?.fallback).toEqual({ provider: dispatch!.provider, model: "spare-model" });
    expect((await apply({ name: "check-github", clear: ["fallback"] }))?.fallback).toBeUndefined();
  });

  test("an unknown schedule, an unknown field to clear and an unattended run are refused", async () => {
    expect(await editTool().confirmation!({ name: "nobody", permissionMode: "ask" })).toMatchObject({ error: expect.stringContaining("no schedule named") });
    await turn("auto", true);
    expect(await editTool().confirmation!({ name: "check-github", clear: ["prompt"] })).toMatchObject({ error: expect.stringContaining("must name only") });
    expect(unattendedRefusal("schedule_edit", {})).toContain("is not offered to an unattended run");
  });
});

// --- flow 302: the "Known" gap in 0.2.158's CHANGELOG ------------------------------------
// Drafting used to accept any provider name, so a confirmed schedule could install a timer
// whose every fire refused at run time with `dispatch-refused (provider-usage-unknown)`, or
// with no usable credential. `schedule_create`'s confirmation IS `draftSchedule`, so these
// three cases exercise the tool path the same way the CLI-path tests in `schedule.test.ts`
// exercise `keryx schedule add`.

describe("flow 302: schedule_create refuses a missing credential before drafting (an unpriced provider is allowed)", () => {
  const input = { name: "check-github", cadence: "every 4 hours", prompt: "check github", rates: { inputUsdPerMTok: 3, outputUsdPerMTok: 15 }, ceilingUsd: 0.5 };

  // Owner decision 2026-11-18: cost is reported, never a gate, so an unpriced provider is NOT refused.
  test("a provider that reports no token usage is NOT refused: it drafts", async () => {
    const [create] = scheduleTools({
      projectRoot: root,
      defaults: () => ({ provider: "some-unpriced-gateway", model: "m" }),
      host: host(),
      env: {},
      checkCredential: async () => ({ ok: true }),
    });
    const result = await create!.confirmation!(input);
    if ("error" in result) throw new Error(result.error);
    expect(result.card.join("\n")).not.toContain("not known to report token usage");
  });

  test("permissionMode auto is accepted; rates and ceilingUsd are optional", async () => {
    const [create] = scheduleTools({
      projectRoot: root,
      defaults: () => ({ provider: "anthropic", model: "m" }),
      host: host(),
      env: {},
      checkCredential: async () => ({ ok: true }),
    });
    const result = await create!.confirmation!({ name: "check-github", cadence: "every 4 hours", prompt: "check github", permissionMode: "auto" });
    if ("error" in result) throw new Error(result.error);
    expect(result.card.join("\n")).toContain("permission mode auto");
    expect(result.card.join("\n")).toContain('no rates, so the cost reads "cost unknown"');
    // Asked for in a message to the assistant: the same card, which says nobody is asked in the run. Outside text is refused.
    const from = (origin: "assistant" | "telegram") => create!.confirmation!({ name: "check-github", cadence: "every 4 hours", prompt: "check github", permissionMode: "auto" }, { workOrigin: { current: () => origin, join: () => undefined } });
    expect(result.card.join("\n")).not.toContain("acts without asking you");
    expect(JSON.stringify(await from("assistant"))).toContain("in auto mode this run acts without asking you");
    expect(await from("telegram")).toMatchObject({ error: expect.stringContaining("acts without asking") });
  });

  test("a provider with no usable credential is refused, and nothing is written or installed", async () => {
    const [create] = scheduleTools({
      projectRoot: root,
      defaults: () => ({ provider: "anthropic", model: "m" }),
      host: host(),
      env: {},
      checkCredential: async () => ({ ok: false, reason: 'provider "anthropic" has no usable credential in this environment' }),
    });
    const result = await create!.confirmation!(input);
    expect(result).toMatchObject({ error: expect.stringContaining("no usable credential") });
    expect(existsSync(scheduleStorePath(root))).toBe(false);
    expect(await readdir(unitDir)).toEqual([]);
  });

  test("a gate script is on the card in full, new items only by default; a malformed gate is refused, never dropped", async () => {
    const [create] = scheduleTools({
      projectRoot: root,
      defaults: () => ({ provider: "anthropic", model: "m" }),
      host: host(),
      env: {},
      checkCredential: async () => ({ ok: true }),
    });
    const ask = { name: "watch", cadence: "every 10 minutes", prompt: "explain the failure" };
    const withGate = { ...ask, gate: { script: "set -eu\necho red\n", fallbackIntervalMinutes: 1440 } };
    const shown = await create!.confirmation!(withGate);
    if ("error" in shown) throw new Error(shown.error);
    const card = shown.card.join("\n");
    expect(card).toContain("1| set -eu");
    expect(card).toContain("2| echo red");
    expect(card).toContain("only new items");
    expect(card).toContain("at most every 1440 min");
    const done = await create!.invoke(withGate, { confirmationToken: shown.token! });
    expect(done.isError).toBe(false);
    const stored = loadTriggersConfig(root).triggers.find((t) => t.name === "watch");
    expect(stored?.action.kind === "agent-task" ? stored.action.gate : undefined).toMatchObject({ script: "set -eu\necho red\n", onlyNew: true });

    // It acts without asking in any mode, so a message from outside may not bring one.
    expect(await create!.confirmation!({ ...withGate, name: "other", sandbox: true }, { workOrigin: { current: () => "telegram", join: () => undefined } })).toMatchObject({ error: expect.stringContaining("runs outside the sandbox without asking") });
    for (const gate of ["echo x", {}, { script: "" }, { script: "echo x", interpreter: "perl" }, { script: "echo x", onlyNew: "yes" }, { script: "echo x", command: ["sh"] }, { script: "echo x", timeoutSeconds: "60" }]) {
      expect(await create!.confirmation!({ ...ask, name: "other", gate })).toMatchObject({ error: expect.stringContaining("gate") });
    }
  });

  test("work: its permissions are kept as asked, a malformed one is refused, and a message from outside may not bring it", async () => {
    const binding = { projectRoot: root, defaults: () => ({ provider: "anthropic", model: "m" }), host: host(), env: {}, checkCredential: async () => ({ ok: true as const }) };
    const ask = { name: "watch", cadence: "hourly", prompt: "fix my pull requests", repos: ["o/r"] };
    expect(requestFromToolInput({ ...ask, work: { sources: ["prs"], allow: ["push-fixes"] } }, binding)).toMatchObject({ permissionMode: "trust", work: { sources: ["prs"], allow: ["push-fixes"] } });
    const [create] = scheduleTools(binding);
    for (const work of ["prs", {}, { sources: ["prs"], merge: true }, { sources: ["prs"], allow: ["merge"] }]) {
      expect(await create!.confirmation!({ ...ask, work })).toMatchObject({ error: expect.stringContaining("work") });
    }
    expect(await create!.confirmation!({ ...ask, work: { sources: ["prs"] } }, { workOrigin: { current: () => "telegram", join: () => undefined } })).toMatchObject({ error: expect.stringContaining("acts without asking") });
  });

  test("work: schedule_edit changes one field and keeps the rest; a message from outside may not widen it", async () => {
    const binding = { projectRoot: root, defaults: () => ({ provider: "anthropic", model: "m" }), host: host(), env: {}, resolveProgram: (p: string) => fakeProgram(p), accountOf: async () => "me", checkCredential: async () => ({ ok: true as const }) };
    const [create, edit] = scheduleTools(binding);
    const input = { name: "watch", cadence: "hourly", prompt: "small changes only", repos: ["o/r"], work: { sources: ["prs", "reviews"], maxItems: 2 } };
    const made = await create!.confirmation!(input);
    if (!("card" in made)) throw new Error(JSON.stringify(made));
    expect((await create!.invoke(input, { confirmationToken: made.token! })).isError).toBe(false);
    const widen = { name: "watch", work: { allow: ["push-fixes"] } };
    expect(await edit!.confirmation!(widen, { workOrigin: { current: () => "telegram", join: () => undefined } })).toMatchObject({ error: expect.stringContaining("acts without asking") });
    const shown = await edit!.confirmation!(widen);
    if (!("card" in shown)) throw new Error(JSON.stringify(shown));
    expect(shown.card.join("\n")).toContain("+ sends WITHOUT asking you: PUSH a fix");
    expect((await edit!.invoke(widen, { confirmationToken: shown.token! })).isError).toBe(false);
    const action = loadTriggersConfig(root).triggers[0]!.action;
    expect(action.kind === "agent-task" && [action.prompt, action.work]).toEqual(["small changes only", { repo: "o/r", sources: ["prs", "reviews"], maxItems: 2, allow: ["push-fixes"] }]);
  });
});

describe("schedule_editor: opens the app's form and stores nothing", () => {
  let opened: ScheduleEditorDraft[] = [];
  let takes = true;
  const NOW = new Date(2027, 0, 4, 12, 0);
  let accountsAsked = 0;
  const tools = () => scheduleTools({
    projectRoot: root, host: host(), now: () => NOW, defaults: () => ({ provider: "deepseek", model: "chat" }),
    resolveProgram: fakeProgram, accountOf: async () => { accountsAsked += 1; return "octocat"; }, checkCredential: async () => ({ ok: true }), checkEffort: () => undefined,
    openEditor: async (draft) => { opened.push(draft); return takes; },
  });
  const tool = (name: string) => tools().find((t) => t.definition.name === name)!;
  const call = (input: Record<string, unknown>, origin?: WorkOrigin) =>
    tool("schedule_editor").invoke(input, origin === undefined ? undefined : { workOrigin: { current: () => origin, join: () => {} } });
  beforeEach(async () => {
    opened = [];
    takes = true;
    accountsAsked = 0;
    hostCalls = [];
    root = await mkdtemp(path.join(tmpdir(), "keryx-schedule-editor-"));
    unitDir = path.join(root, "units");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("is offered only to a client that has an editor, and never to an unattended run", () => {
    expect(scheduleTools({ projectRoot: root }).map((t) => t.definition.name)).not.toContain("schedule_editor");
    expect(tool("schedule_editor").definition.risk).toBe("read");
    expect(UNATTENDED_EXCLUDED_TOOLS).toContain("schedule_editor");
  });

  test("the app gets the whole request with a cadence its form reads; nothing is written or installed", async () => {
    const { sandbox: _sandbox, ...stored } = REQUEST;
    const result = await call(REQUEST, "session");
    expect(result.isError).toBe(false);
    expect(result.output).toContain("Nothing is stored yet");
    expect(result.output).not.toContain("will not save");
    expect(opened).toEqual([{ project: root, request: { ...stored, cadence: "0 */4 * * *", provider: "deepseek", model: "chat" } }]);
    await call({ ...REQUEST, cadence: "tomorrow at 10:00" });
    expect(opened[1]?.request.cadence).toBe("2027-01-05T10:00");
    expect(existsSync(scheduleStorePath(root))).toBe(false);
    expect(hostCalls.filter((c) => c.includes("enable"))).toEqual([]);
  });

  test("a stored schedule opens as itself with only the named changes", async () => {
    const instances = tools();
    const card = await instances[0]!.confirmation!(REQUEST);
    if ("error" in card) throw new Error(card.error);
    expect((await instances[0]!.invoke(REQUEST, { confirmationToken: card.token! })).isError).toBe(false);
    await call({ name: "check-github", prompt: "Only the failing ones", clear: ["ceilingUsd"] });
    expect(opened[0]).toMatchObject({ project: root, replaces: "check-github", request: { cadence: "0 */4 * * *", prompt: "Only the failing ones", tools: ["gh.pr.list"] } });
    expect(opened[0]?.request.ceilingUsd).toBeUndefined();
  });

  test("the form never waits for GitHub to name the account, and a stored schedule opened as it is still says that nothing changes", async () => {
    const inSession = { name: "in-session", cadence: "every 4 hours", prompt: "Look at the open pull requests." };
    for (const request of [REQUEST, inSession]) {
      const instances = tools();
      await call(request);
      expect(accountsAsked).toBe(0);
      const card = await instances[0]!.confirmation!(request);
      if ("error" in card) throw new Error(card.error);
      expect(card.card.join("\n")).toContain("octocat");
      expect((await instances[0]!.invoke(request, { confirmationToken: card.token! })).isError).toBe(false);
      accountsAsked = 0;
      expect((await call({ name: request.name })).output).toContain("nothing changes");
      expect(accountsAsked).toBe(0);
    }
    expect(opened).toHaveLength(4);
  });

  test("a task keryx would refuse still opens, and the agent hears why; an unreadable time does not open", async () => {
    const result = await call({ ...REQUEST, tools: ["gh.pr.list"], repos: [] });
    expect(opened).toHaveLength(1);
    expect(result.output).toContain("keryx will not save it as it is");
    expect(await call({ ...REQUEST, cadence: "every so often" })).toMatchObject({ isError: true, output: expect.stringContaining("cadence") });
    expect(await call({ name: "x" })).toMatchObject({ isError: true, output: expect.stringContaining("missing cadence, prompt") });
    expect(opened).toHaveLength(1);
  });

  test("a request that came from outside the app opens nothing, and a client that could not open it is not reported as open", async () => {
    for (const origin of ["assistant", "telegram", "hub", "unknown"] as const) expect(await call(REQUEST, origin)).toMatchObject({ isError: true, output: expect.stringContaining("schedule_create") });
    expect(opened).toEqual([]);
    takes = false;
    expect(await call(REQUEST)).toMatchObject({ isError: true, output: expect.stringContaining("Nothing was stored") });
  });
});
