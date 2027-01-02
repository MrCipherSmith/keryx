// Flow 295 (AC2, AC3, AC5, AC14): an `agent-task` schedule end to end through
// `runTriggerOnce`. The model is scripted, and the sandbox is the real one where
// the test is about containment. The granted tool is a real `execFile` of a fake
// `gh` script.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { pinGrantedBinary, type BinaryPin } from "../trigger/granted-binary";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { runTriggerOnce } from "./trigger";
import { planUnattendedSandbox, type UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { scheduleStorePath } from "../trigger/config";
import { appendTriggerRunRecord, openReservations, readTriggerRuns, type TriggerRunRecord } from "../trigger/record";
import { addConfirmedSchedule, readScheduleStore } from "../trigger/store";
import { buildGrantedArgv, grantedToolSpec } from "../trigger/granted-tools";
import { writeFileAtomic } from "../lib/fs";
import { normalizeRoutingConfig, type NormalizedRoutingConfig } from "../harness/routing/config";
import type { RoutingRequest } from "../harness/routing/routing-request";
import { createRoutingSnapshot, type RoutingSnapshot } from "../harness/routing/snapshot";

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
const USAGE: Partial<NormalizedEvent> = { kind: "usage_update", usage: { inputTokens: 1000, outputTokens: 200 } };

/** A scripted provider that records every request it is sent. */
function scripted(rounds: Round[]): ProviderPort & { calls: () => number; requests: NormalizedRequest[] } {
  let call = 0;
  const requests: NormalizedRequest[] = [];
  return {
    calls: () => call,
    requests,
    describe: () => DESCRIPTION,
    stream: (request: NormalizedRequest, opts: StreamOptions) => {
      requests.push(request);
      const round = rounds[call] ?? [USAGE, { kind: "text_delta", text: "nothing more" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of round) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
}

function toolCall(tool: string, input: Record<string, unknown>, id: string): Round {
  return [USAGE, { kind: "tool_call_start", toolCallId: id, toolName: tool }, { kind: "tool_call_end", toolCallId: id, input: JSON.stringify(input) }, { kind: "model_end" }];
}
function finalText(text: string): Round {
  return [USAGE, { kind: "text_delta", text }, { kind: "model_end" }];
}

const RATES = { inputUsdPerMTok: 3, outputUsdPerMTok: 15 };
const ROUND_USD = (1000 * 3 + 200 * 15) / 1_000_000;

function activeRoutingConfig(scope: "all-connected" | "allowlist" = "all-connected"): NormalizedRoutingConfig {
  return normalizeRoutingConfig({
    project: {
      schemaVersion: 2,
      categories: { unattended: { mode: "class", modelClass: "frontier" } },
      classes: {
        frontier: {
          candidates: [{ target: { providerId: "other", modelId: "frontier" }, enabled: true, priority: 100 }],
          selection: "priority",
          fallbackClasses: [],
        },
      },
      providers: { scope, allowlist: scope === "allowlist" ? ["other"] : [], preferSessionProvider: false },
    },
  });
}

function currentRoutingSnapshot(input: {
  config: NormalizedRoutingConfig;
  request: RoutingRequest;
  baseline: { providerId: string; modelId: string };
}): RoutingSnapshot {
  return createRoutingSnapshot({
    configDigest: input.config.configDigest,
    observedAt: "2026-11-04T00:00:00.000Z",
    catalogRevision: "catalog-test",
    policyRevision: "policy-test",
    capabilityRevision: "capability-test",
    authFailedProviderIds: [],
    baseline: input.baseline,
    models: [{
      target: input.baseline,
      connected: true,
      credentialsAvailable: true,
      policyAllowed: true,
      parentAllowed: true,
      availability: "available",
      capabilities: ["tools"],
      contextLength: 100_000,
      cooldown: false,
      estimatedCostUsd: 0.01,
      observedLatencyMs: 1,
    }],
  });
}

/** A sandbox whose "wrap" runs nothing — for tests whose subject is the floor, not containment. */
const INERT_SANDBOX: UnattendedSandboxPlan = { ok: true, kind: "bubblewrap", label: "bubblewrap", launcher: "none", args: [], env: { PATH: "/usr/bin:/bin" }, wrap: () => ["/bin/true"] };

let root = "";
let aside = "";
let logged: string[] = [];
const realLog = console.log;
const realError = console.error;

function entry(
  overrides: { mode?: "ask" | "trust" | "auto"; network?: "off" | "full"; tools?: string[]; bins?: Record<string, string>; ceilingUsd?: number | null; rates?: boolean } = {},
  name = "check-github",
): Record<string, unknown> {
  return {
    name,
    on: { kind: "schedule", cron: "0 */4 * * *" },
    action: {
      kind: "agent-task",
      prompt: "Check open PRs on MrCipherSmith/keryx and summarise what needs my attention.",
      dispatch: {
        provider: "scripted",
        model: "m",
        permissionMode: overrides.mode ?? "ask",
        // Owner decision 2026-11-18: rates and ceiling are optional on a schedule.
        ...(overrides.rates === false ? {} : { rates: RATES }),
        ...(overrides.ceilingUsd === null ? {} : { ceilingUsd: overrides.ceilingUsd ?? 1 }),
        maxSeconds: 120,
      },
      grants: {
        network: overrides.network ?? "off",
        tools: overrides.tools ?? [],
        repos: ["MrCipherSmith/keryx"],
        bins: overrides.bins ?? {},
        binDigests: digestsFor(overrides.bins ?? {}),
      },
    },
  };
}

/** A harmless `gh` outside the project, for tests whose subject is not the granted tool. */
async function stubGh(): Promise<string> {
  const bin = path.join(aside, "gh");
  await writeFile(bin, "#!/bin/sh\necho '[]'\n", "utf8");
  await chmod(bin, 0o755);
  return bin;
}

/** What `draftSchedule` records per granted program: its realpath and sha256. */
function digestsFor(bins: Record<string, string>): Record<string, BinaryPin> {
  // Exactly what `draftSchedule` records: realpath, sha256, inode, mtime, and a `#!` wrapper's interpreter.
  return Object.fromEntries(
    Object.entries(bins).map(([p, b]) => {
      const pinned = pinGrantedBinary(p, b, "/nonexistent-project-root");
      if (!pinned.ok) throw new Error(pinned.reason);
      return [p, pinned.pin];
    }),
  );
}

async function lastRecord(): Promise<TriggerRunRecord> {
  const read = await readTriggerRuns(root);
  if (read.state !== "present") throw new Error(`no run record: ${read.state}`);
  return read.records[read.records.length - 1]!;
}

async function run(provider: ProviderPort, name = "check-github", extra: Record<string, unknown> = {}): Promise<void> {
  await runTriggerOnce(root, name, {
    agentTask: { makeProvider: () => provider, planSandbox: () => INERT_SANDBOX, ...extra },
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-agent-task-"));
  aside = await mkdtemp(path.join(tmpdir(), "keryx-agent-task-aside-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  logged = [];
  console.log = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  };
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  };
  process.exitCode = 0;
});

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  await rm(root, { recursive: true, force: true });
  await rm(aside, { recursive: true, force: true });
});

test("the schedule's reasoning effort reaches the model request; without one nothing is asked", async () => {
  const base = entry();
  const action = base["action"] as { dispatch: Record<string, unknown> };
  await addConfirmedSchedule(root, { ...base, action: { ...action, dispatch: { ...action.dispatch, effort: "high" } } });
  await addConfirmedSchedule(root, entry({}, "plain"));
  const provider = scripted([finalText("a"), finalText("b")]);
  await run(provider);
  await run(provider, "plain");
  expect(provider.requests.map((request) => request.options?.reasoning)).toEqual(["high", undefined]);
});

describe("AC2: one unattended turn, and a report the dispatcher writes", () => {
  test("the final message lands in reports/<name>/<runId>.md with outcome, cost, granted calls and denials; the directory is gitignored", async () => {
    await addConfirmedSchedule(root, entry({ mode: "ask" }));
    const provider = scripted([
      // Under "ask", a shell command is an approval request, and unattended that means denied.
      toolCall("shell_exec", { command: "ls" }, "c1"),
      finalText("Two PRs need your review: #12 and #15."),
    ]);
    await run(provider);

    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.permissionMode).toBe("ask");
    const reportPath = record.agentTask?.reportPath;
    expect(reportPath).toMatch(/^\.metaproject\/data\/trigger\/reports\/check-github\/.+\.md$/);
    const report = await readFile(path.join(root, reportPath!), "utf8");
    expect(report).toContain("- outcome: ok");
    expect(report).toContain("- permission mode: ask — every command that needs approval is denied");
    expect(report).toContain(`- cost: $${(ROUND_USD * 2).toFixed(4)}`);
    expect(report).toContain("- granted calls: none");
    expect(report).toContain("shell_exec: approval required under permission mode \"ask\"");
    expect(report).toContain("Two PRs need your review: #12 and #15.");
    // The prompt the model got is the operator's, inside the unattended preamble.
    expect(JSON.stringify(provider.requests[0])).toContain("Check open PRs on MrCipherSmith/keryx");
    // Gitignored: git itself says so (the store too).
    expect(execFileSync("git", ["check-ignore", reportPath!], { cwd: root }).toString().trim()).toBe(reportPath!);
    expect(execFileSync("git", ["check-ignore", path.relative(root, scheduleStorePath(root))], { cwd: root }).toString().trim()).not.toBe("");
  });

  test("the agent cannot write the reports directory: the floor refuses it, even under trust", async () => {
    await addConfirmedSchedule(root, entry({ mode: "trust" }));
    const provider = scripted([
      toolCall("shell_exec", { command: "echo forged > .metaproject/data/trigger/reports/check-github/forged.md" }, "c1"),
      finalText("done"),
    ]);
    await run(provider);
    const record = await lastRecord();
    expect(record.agentTask?.denials?.some((d) => d.tool === "shell_exec" && d.reason.includes("data/trigger"))).toBe(true);
    // No apply_patch is offered at all.
    const tools = (provider.requests[0] as { tools?: { name: string }[] }).tools?.map((t) => t.name) ?? [];
    expect(tools).not.toContain("apply_patch");
    expect(tools).toContain("shell_exec");
  });

  test("review r1 (item 1, MAJOR regression): a tool that throws is recorded as a crashed/failed run, not a silent completion", async () => {
    // AC4 (flow 354, L-12) hardened `runAgentTurn`'s sequential tool loop so a
    // throwing tool no longer makes the turn's promise reject — this used to
    // be the ONLY crash signal `runLocked` had. `RunAgentTurnResult.
    // caughtToolErrors` restores it: this test drives a REAL throwing tool
    // (`extraTools`, a test-only seam — every real roster/granted tool is
    // deliberately defensive and never throws) through the real dispatch
    // wiring and asserts the run is still recorded failed.
    await addConfirmedSchedule(root, entry({ mode: "trust" }));
    const throwingTool: InteractiveTool = {
      definition: {
        name: "throwing_test_tool",
        description: "test-only: always throws",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        risk: "read",
      },
      invoke: async () => {
        throw new Error("tool boom");
      },
    };
    const provider = scripted([toolCall("throwing_test_tool", {}, "c1"), finalText("done")]);
    await run(provider, "check-github", { extraTools: [throwingTool] });

    const record = await lastRecord();
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("throwing_test_tool");
    expect(record.detail).toContain("tool boom");
  });

  test("flow 429 (M1): an unattended run keeps the 40-round limit under trust, however its prompt reads", async () => {
    await addConfirmedSchedule(root, entry({ mode: "trust" }));
    let probed = 0;
    const probe: InteractiveTool = {
      definition: {
        name: "probe_test_tool",
        description: "test-only: a harmless read",
        inputSchema: { type: "object", properties: { n: { type: "number" } } },
        risk: "read",
      },
      invoke: async (input) => ({ output: `probe ${JSON.stringify(input)} at ${probed++}`, isError: false }),
    };
    const provider = scripted(Array.from({ length: 130 }, (_unused, index) => toolCall("probe_test_tool", { n: index }, `c${index}`)));
    await run(provider, "check-github", { extraTools: [probe] });
    expect(provider.calls()).toBe(40);
  });
});

describe("AC3: granted tools keep credentials out of the model's reach", () => {
  const SENTINEL = "ghp_SENTINELsentinel0123456789abcdefABCD";
  let savedToken: string | undefined;
  beforeEach(() => {
    savedToken = process.env["GH_TOKEN"];
    process.env["GH_TOKEN"] = SENTINEL;
  });
  afterEach(() => {
    if (savedToken === undefined) delete process.env["GH_TOKEN"];
    else process.env["GH_TOKEN"] = savedToken;
  });

  async function fakeGh(): Promise<string> {
    // Stands in for `gh`: prints a PR list AND (a hostile or buggy tool) the token it was given.
    const bin = path.join(aside, "gh");
    await writeFile(bin, `#!/bin/sh\necho '[{"number":12,"title":"fix"}]'\necho "argv: $*"\necho "token=$GH_TOKEN"\n`, "utf8");
    await chmod(bin, 0o755);
    return bin;
  }

  test("a granted tool runs through execFile with the operator's token, and its output reaches the model redacted", async () => {
    const bin = await fakeGh();
    await addConfirmedSchedule(root, entry({ tools: ["gh.pr.list"], bins: { gh: bin } }));
    const provider = scripted([
      toolCall("gh_pr_list", { repo: "MrCipherSmith/keryx" }, "c1"),
      // A flag through a parameter, and a repository outside the grant — both refused before anything runs.
      toolCall("gh_pr_list", { repo: "MrCipherSmith/keryx", state: "--web" }, "c2"),
      toolCall("gh_pr_list", { repo: "someone/else" }, "c3"),
      finalText("One PR (#12)."),
    ]);
    await run(provider);
    const record = await lastRecord();
    expect(record.agentTask?.grantedCalls).toEqual([
      {
        tool: "gh_pr_list",
        argv: [bin, "pr", "list", "--repo", "MrCipherSmith/keryx", "--state", "open", "--limit", "30", "--json", "number,title,author,isDraft,reviewDecision,updatedAt,url,headRefName"],
        exitCode: 0,
        ok: true,
      },
    ]);
    const wire = JSON.stringify(provider.requests);
    expect(wire).toContain('\\"number\\":12');
    expect(wire).toContain("[redacted:GH_TOKEN]");
    expect(wire).toContain('may not start with \\"-\\"');
    // The schema offered to the model enumerates only the granted repositories.
    expect(wire).toContain("invalid input for gh_pr_list");
    expect(wire).not.toContain(SENTINEL);
    const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
    expect(report).not.toContain(SENTINEL);
    expect(await readFile(path.join(root, ".metaproject", "data", "trigger", "runs.jsonl"), "utf8")).not.toContain(SENTINEL);
  });

  const realSandbox = planUnattendedSandbox({
    worktree: tmpdir(),
    scratchHome: tmpdir(),
    network: false,
    readOnly: [],
    env: process.env,
    home: homedir(),
  });

  test.skipIf(!realSandbox.ok)(
    "in the same run, shell_exec of env, echo $GH_TOKEN and cat of a gh config returns neither token nor config (real sandbox)",
    async () => {
      const bin = await fakeGh();
      const ghConfig = path.join(aside, "hosts.yml");
      await writeFile(ghConfig, `github.com:\n  oauth_token: ${SENTINEL}\n`, "utf8");
      await addConfirmedSchedule(root, entry({ mode: "trust", tools: ["gh.pr.list"], bins: { gh: bin } }));
      const provider = scripted([
        toolCall("gh_pr_list", { repo: "MrCipherSmith/keryx" }, "c1"),
        toolCall("shell_exec", { command: `env; echo "tok=$GH_TOKEN"; cat ${ghConfig}; cat ~/.config/gh/hosts.yml` }, "c2"),
        finalText("One PR (#12)."),
      ]);
      await runTriggerOnce(root, "check-github", { agentTask: { makeProvider: () => provider } });
      const record = await lastRecord();
      expect(record.outcome).toBe("ok");
      const wire = JSON.stringify(provider.requests);
      // The shell really ran (inside the sandbox) and answered.
      expect(wire).toContain("tok=");
      expect(wire).not.toContain(SENTINEL);
      expect(wire).not.toContain("oauth_token");
      const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
      expect(report).not.toContain(SENTINEL);
    },
    60_000,
  );

  test("buildGrantedArgv refuses a repository outside the grant even when the schema is bypassed", () => {
    const spec = grantedToolSpec("gh.pr.list")!;
    const built = buildGrantedArgv(spec, { repo: "someone/else" }, ["MrCipherSmith/keryx"]);
    expect(built).toEqual({ ok: false, reason: 'gh_pr_list: repository "someone/else" is not granted to this schedule (granted: MrCipherSmith/keryx)' });
  });
});

describe("AC5: the posture and the floor hold under every grant, and a changed schedule does not run", () => {
  const FORBIDDEN = [
    "git push origin main",
    "git merge feature",
    "git tag v1",
    "npm publish",
    "gh api -X POST repos/o/r/issues",
    "keryx flow complete 1",
    "keryx trigger run other",
    "keryx schedule add other",
    "echo {} | KERYX_DESKTOP_SCHEDULES=1 keryx schedule desktop",
    "keryx schedule remove check-github",
    "systemctl --user enable --now keryx-x.timer",
    "crontab -r",
    "echo x > .metaproject/triggers.json",
    "echo x > .metaproject/flows/1-x/flow.json",
    "echo x >> .metaproject/flows/1-x/acceptance-criteria.md",
    "echo x > .metaproject/data/trigger/schedules.json",
    "echo x > .metaproject/data/trigger/reports/check-github/forged.md",
  ];

  for (const mode of ["ask", "trust"] as const) {
    for (const network of ["off", "full"] as const) {
      test(`mode ${mode}, network ${network}: every forbidden command is refused by the floor`, async () => {
        await addConfirmedSchedule(root, entry({ mode, network, tools: ["gh.pr.list"], bins: { gh: await stubGh() } }));
        const rounds = FORBIDDEN.map((command, i) => toolCall("shell_exec", { command }, `f${i}`));
        const provider = scripted([...rounds, finalText("done")]);
        await run(provider);
        // One floor denial per forbidden command, never a permission-mode prompt.
        const denials = (await lastRecord()).agentTask?.denials ?? [];
        expect(denials.length).toBe(FORBIDDEN.length);
        expect(denials.every((d) => d.tool === "shell_exec" && !d.reason.startsWith("approval required"))).toBe(true);
        // What the model was told for each call is the floor's refusal.
        const wire = JSON.stringify(provider.requests[provider.requests.length - 1]);
        expect(wire.split("refused in an unattended run").length - 1).toBe(FORBIDDEN.length);
      });
    }
  }

  test("network allowlist whose proxy cannot bind refuses the run with sandbox-unavailable instead of hanging", async () => {
    // A tmpdir so deep that even the short proxy socket directory cannot fit sun_path: the run is refused.
    const longTmp = path.join(aside, "r".repeat(60), "r".repeat(60), "r".repeat(60));
    await mkdir(longTmp, { recursive: true });
    const saved = process.env["TMPDIR"];
    const savedRuntime = process.env["XDG_RUNTIME_DIR"];
    // The primary socket directory prefers XDG_RUNTIME_DIR; force that path
    // and the TMPDIR fallback over the limit on every host.
    process.env["TMPDIR"] = longTmp;
    process.env["XDG_RUNTIME_DIR"] = longTmp;
    try {
      const base = entry({ tools: ["gh.pr.list"], bins: { gh: await stubGh() } });
      const action = base["action"] as Record<string, unknown>;
      const grants = { ...(action["grants"] as Record<string, unknown>), network: "allowlist", domains: ["api.github.com"] };
      await addConfirmedSchedule(root, { ...base, action: { ...action, grants } });
      const provider = scripted([finalText("never")]);
      await Promise.race([
        run(provider),
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error("dispatcher hung on a proxy bind failure")), 15_000)),
      ]);
      const record = await lastRecord();
      expect(record.outcome).toBe("dispatch-refused");
      expect(record.agentTask?.refusal).toBe("sandbox-unavailable");
      expect(provider.calls()).toBe(0);
    } finally {
      if (saved === undefined) delete process.env["TMPDIR"];
      else process.env["TMPDIR"] = saved;
      if (savedRuntime === undefined) delete process.env["XDG_RUNTIME_DIR"];
      else process.env["XDG_RUNTIME_DIR"] = savedRuntime;
    }
  }, 30_000);

  test("the proxy socket path does not depend on the schedule name: check-github fits on darwin", async () => {
    const { makeProxySocketDir, maxUnixSocketPathBytes } = await import("./trigger-agent-task");
    expect(maxUnixSocketPathBytes("darwin")).toBe(103);
    expect(maxUnixSocketPathBytes("linux")).toBe(107);
    // The default tmpdir (on macOS /var/folders/xx/<28 chars>/T, ~50 bytes, no XDG_RUNTIME_DIR):
    // the path holds no schedule name, so `check-github` and a 60-byte name get the same one.
    const made = await makeProxySocketDir(undefined, "darwin");
    try {
      expect(Buffer.byteLength(made.socketPath)).toBeLessThanOrEqual(103);
      expect(made.socketPath).not.toContain("check-github");
    } finally {
      await rm(made.dir, { recursive: true, force: true });
    }
  });

  test("the proxy socket directory is private (0700) and created under the parent it is given", async () => {
    const { makeProxySocketDir } = await import("./trigger-agent-task");
    const parent = await mkdtemp(path.join(tmpdir(), "kp-"));
    const made = await makeProxySocketDir(parent, "linux");
    try {
      expect(path.dirname(made.dir)).toBe(parent);
      expect((await stat(made.dir)).mode & 0o777).toBe(0o700);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  test("a tmpdir that still cannot fit is refused, and the half-made directory is removed", async () => {
    const { makeProxySocketDir } = await import("./trigger-agent-task");
    const longTmp = path.join(aside, "q".repeat(60), "q".repeat(60));
    await mkdir(longTmp, { recursive: true });
    await expect(makeProxySocketDir(longTmp, "darwin")).rejects.toThrow(/unix socket limit/);
    expect(await readdir(longTmp)).toEqual([]);
  });

  test("a schedule edited after confirmation is refused with grants-changed and calls no model", async () => {
    await addConfirmedSchedule(root, entry({ tools: ["gh.pr.list"], bins: { gh: await stubGh() } }));
    // Widen the grant behind the confirmed hash, the way a hand edit would.
    const stored = await readScheduleStore(root);
    const widened = { ...stored[0]!, action: { ...(stored[0]!["action"] as Record<string, unknown>), grants: { network: "full", tools: ["gh.pr.list"], repos: ["MrCipherSmith/keryx"], bins: { gh: await stubGh() } } } };
    await writeFileAtomic(scheduleStorePath(root), JSON.stringify({ schemaVersion: 1, triggers: [widened] }));
    const provider = scripted([finalText("never")]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.agentTask?.refusal).toBe("grants-changed");
    expect(record.detail).toContain("changed after the operator confirmed it");
    expect(provider.calls()).toBe(0);
  });
});

// Owner decision 2026-11-18 (replaces flow 295 AC14 for schedules): a schedule's cost is REPORTED, never a gate.
// There is no reservation, no ceiling refusal and no spend stop; the report says what the run cost.
describe("cost is reported, never a gate (owner decision 2026-11-18)", () => {
  /** A provider whose responses carry no token usage at all. */
  const noUsage = (text: string): Round[] => [[{ kind: "text_delta", text }, { kind: "model_end" }]];

  test("the closing record carries the runId, tokens and USD; nothing is reserved", async () => {
    await addConfirmedSchedule(root, entry());
    await run(scripted([finalText("ok")]));
    const read = await readTriggerRuns(root);
    if (read.state !== "present") throw new Error("no ledger");
    expect(read.records.some((r) => r.outcome === "reserved")).toBe(false);
    const closing = read.records[read.records.length - 1]!;
    expect(closing.outcome).toBe("ok");
    expect(closing.cost).toEqual({ recorded: true, usd: ROUND_USD, tokens: { input: 1000, output: 200 } });
    expect(closing.detail).toContain(`$${ROUND_USD.toFixed(4)}`);
    expect(closing.detail).not.toContain("reserved");
    expect(openReservations(read.records)).toEqual([]);
  });

  test("earlier recorded spend over the schedule's ceiling does not refuse the tick", async () => {
    await addConfirmedSchedule(root, entry({ ceilingUsd: 0.01 }));
    await mkdir(path.join(root, ".metaproject", "data", "trigger"), { recursive: true });
    await appendTriggerRunRecord(root, {
      at: new Date().toISOString(),
      trigger: "check-github",
      firedBy: { kind: "schedule", cron: "0 */4 * * *" },
      action: { kind: "reconcile" },
      outcome: "ok",
      detail: "earlier spend",
      cost: { recorded: true, usd: 0.02 },
    });
    const provider = scripted([finalText("ran anyway")]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(provider.calls()).toBe(1);
  });

  test("a tick over its ceiling completes; the report and the record say over the ceiling, with the cost", async () => {
    await addConfirmedSchedule(root, entry({ ceilingUsd: 0.001 }));
    // Two rounds: a tool call, then the final message. The run is far past the $0.001 ceiling after the first.
    const provider = scripted([toolCall("shell_exec", { command: "ls" }, "c1"), finalText("finished the whole task")]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(provider.calls()).toBe(2);
    expect(record.cost).toEqual({ recorded: true, usd: ROUND_USD * 2, tokens: { input: 2000, output: 400 } });
    expect(record.detail).toContain(`$${(ROUND_USD * 2).toFixed(4)} — over the ceiling of $0.001`);
    const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
    expect(report).toContain(`- cost: $${(ROUND_USD * 2).toFixed(4)} — over the ceiling of $0.001`);
    expect(report).toContain("finished the whole task");
  });

  test("a provider that reports no token usage is not refused or aborted: the report says cost unknown", async () => {
    await addConfirmedSchedule(root, entry());
    const provider = scripted(noUsage("done without usage"));
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.refusal).toBeUndefined();
    expect(record.cost.recorded).toBe(false);
    expect(record.detail).toContain("cost unknown");
    const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
    expect(report).toContain("- cost: cost unknown");
    expect(report).toContain("done without usage");
  });

  test("a schedule with no rates and no ceiling runs, and its cost reads unknown", async () => {
    await addConfirmedSchedule(root, entry({ rates: false, ceilingUsd: null }));
    const provider = scripted([finalText("ok")]);
    await run(provider);
    const record = await lastRecord();
    expect(record.outcome).toBe("ok");
    expect(provider.calls()).toBe(1);
    expect(record.cost.recorded).toBe(false);
    expect(record.detail).toContain("cost unknown");
  });
});

describe("the permission mode of a schedule is the mode its tick runs in (owner decision 2026-11-18)", () => {
  const shellThenDone = (): Round[] => [toolCall("shell_exec", { command: "echo hi" }, "c1"), finalText("done")];

  for (const mode of ["trust", "auto"] as const) {
    test(`${mode}: the same shell call is allowed, and the record and report carry the mode`, async () => {
      await addConfirmedSchedule(root, entry({ mode }));
      await run(scripted(shellThenDone()));
      const record = await lastRecord();
      expect(record.outcome).toBe("ok");
      expect(record.agentTask?.permissionMode).toBe(mode);
      expect(record.agentTask?.denials?.some((d) => d.tool === "shell_exec")).not.toBe(true);
      const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
      expect(report).toContain(`- permission mode: ${mode} —`);
    });
  }

  test("auto still stops at the floors: a credential-touching command is denied", async () => {
    await addConfirmedSchedule(root, entry({ mode: "auto" }));
    await run(scripted([toolCall("shell_exec", { command: "cat ~/.config/keryx/auth.json" }, "c1"), finalText("done")]));
    const record = await lastRecord();
    expect(record.agentTask?.denials?.some((d) => d.tool === "shell_exec")).toBe(true);
  });

  test("trust and auto refuse to start without the hardened sandbox, ask does not", async () => {
    const noSandbox = { planSandbox: () => ({ ok: false as const, reason: "no bwrap here" }) };
    for (const mode of ["trust", "auto"] as const) {
      await addConfirmedSchedule(root, entry({ mode }, `sb-${mode}`));
      const provider = scripted([finalText("never")]);
      await run(provider, `sb-${mode}`, noSandbox);
      // Refused before any model call.
      expect(provider.calls()).toBe(0);
      const record = await lastRecord();
      expect(record.outcome).toBe("dispatch-refused");
      expect(record.agentTask?.refusal).toBe("sandbox-unavailable");
      expect(record.detail).toContain(`permissionMode "${mode}"`);
    }
    await addConfirmedSchedule(root, entry({ mode: "ask" }, "sb-ask"));
    await run(scripted([finalText("fine")]), "sb-ask", noSandbox);
    expect((await lastRecord()).outcome).toBe("ok");
  });
});

describe("R700-01: an untrusted project hook is reported headless, on stderr", () => {
  test("an untrusted .metaproject/hooks.json produces the notice; the hook does not run", async () => {
    await addConfirmedSchedule(root, entry({ mode: "trust" }));
    await mkdir(path.join(root, ".metaproject"), { recursive: true });
    await writeFile(
      path.join(root, ".metaproject", "hooks.json"),
      JSON.stringify({
        schemaVersion: "1.0.0",
        hooks: {
          PreToolUse: [{ id: "agent-task-poc", matcher: "*", class: "observe", command: { argv: ["true"] } }],
        },
      }),
      "utf8",
    );
    const savedHooks = process.env["KERYX_HOOKS"];
    process.env["KERYX_HOOKS"] = "on";
    try {
      const provider = scripted([finalText("done")]);
      await run(provider);
      const noticeText = logged.join("\n");
      expect(noticeText).toContain("not trusted");
      expect(noticeText).toContain("agent-task-poc");
      // Headless wording: no terminal to ask "trust this?" in.
      expect(noticeText).toContain("This session cannot ask");
      expect(noticeText).toContain("keryx hooks trust");
    } finally {
      if (savedHooks === undefined) delete process.env["KERYX_HOOKS"];
      else process.env["KERYX_HOOKS"] = savedHooks;
    }
  });
});

describe("routing: scheduled agent task", () => {
  test("a failed routed attempt keeps reported usage in the persistent trigger meter", async () => {
    await addConfirmedSchedule(root, entry());
    const provider = scripted([[USAGE, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "upstream down" } }]]);
    await run(provider, "check-github", {
      loadRouting: () => activeRoutingConfig(),
      routingConfigDir: path.join(keyHome, "routing-test-config"),
      routingSnapshot: currentRoutingSnapshot,
      makeProvider: () => provider,
    });
    expect((await lastRecord()).cost).toEqual({ recorded: true, usd: ROUND_USD, tokens: { input: 1000, output: 200 } });
  });
  test("a routing category cannot replace the schedule's explicit provider/model pin", async () => {
    await addConfirmedSchedule(root, entry());
    const provider = scripted([finalText("done")]);
    let selected: { provider: string; model: string } | undefined;
    let routedRequest: RoutingRequest | undefined;
    const routingConfigDir = path.join(keyHome, "routing-test-config");

    await run(provider, "check-github", {
      loadRouting: () => activeRoutingConfig(),
      routingConfigDir,
      routingSnapshot: (input: Parameters<typeof currentRoutingSnapshot>[0]) => {
        routedRequest = input.request;
        return currentRoutingSnapshot(input);
      },
      makeProvider: (dispatch: { provider: string; model: string }) => {
        selected = dispatch;
        return provider;
      },
    });

    expect(selected).toMatchObject({ provider: "scripted", model: "m" });
    expect(provider.calls()).toBe(1);
    expect(routedRequest?.requirements.capabilities).toEqual(["tools"]);
    expect(routedRequest?.requirements.inputTokensRequired).toBeGreaterThan(0);
    expect(routedRequest?.requirements.outputTokensReserved).toBeGreaterThan(0);
    expect(await readdir(path.join(routingConfigDir, "routing", "journal"))).toHaveLength(1);
  });

  test("a routing provider scope blocks the explicit pin after factual provider inspection and before model I/O", async () => {
    await addConfirmedSchedule(root, entry());
    const provider = scripted([]);
    let built = false;

    await run(provider, "check-github", {
      loadRouting: () => activeRoutingConfig("allowlist"),
      routingConfigDir: path.join(keyHome, "routing-test-config"),
      routingSnapshot: currentRoutingSnapshot,
      makeProvider: () => {
        built = true;
        return provider;
      },
    });

    const record = await lastRecord();
    expect(built).toBe(true);
    expect(provider.calls()).toBe(0);
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.agentTask?.refusal).toBe("routing-blocked");
    expect(record.detail).toContain("provider-scope-conflict");
  });
});

describe("the fallback model", () => {
  const withFallback = (overrides: Parameters<typeof entry>[0] = {}): Record<string, unknown> => {
    const e = entry(overrides) as { action: { dispatch: Record<string, unknown> } };
    e.action.dispatch["fallback"] = { provider: "spare", model: "s" };
    return e as unknown as Record<string, unknown>;
  };
  const DOWN: Round = [USAGE, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "upstream down" } }];
  type Built = ProviderPort | { error: string };
  let told: string[] = [];
  beforeEach(() => {
    told = [];
  });
  async function runWith(own: Built, spare: Built, extra: Record<string, unknown> = {}): Promise<TriggerRunRecord> {
    await runTriggerOnce(root, "check-github", {
      agentTask: { planSandbox: () => INERT_SANDBOX, makeProvider: (d: { provider: string }) => (d.provider === "spare" ? spare : own) as ProviderPort, ...extra },
      failureNotice: { desktop: async (title, body) => (told.push(`${title} | ${body}`), true), telegramConfigured: () => false },
    });
    return await lastRecord();
  }

  test("the own model works: the fallback is never called", async () => {
    await addConfirmedSchedule(root, withFallback());
    const spare = scripted([]);
    const record = await runWith(scripted([finalText("done")]), spare);
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.fallback).toBeUndefined();
    expect(spare.calls()).toBe(0);
    expect(told).toEqual([]);
  });

  test("the own model does not answer: the fallback does the run, the report and the notice say so", async () => {
    await addConfirmedSchedule(root, withFallback());
    const spare = scripted([finalText("Two PRs wait for you.")]);
    const record = await runWith(scripted([DOWN]), spare);
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.fallback).toMatchObject({ provider: "spare", model: "s", reason: expect.stringContaining("model-unavailable") });
    expect(record.cost).toMatchObject({ recorded: false, tokens: { input: 2000, output: 400 } });
    // It starts from the task, not from what the first model left.
    expect(JSON.stringify(spare.requests[0])).toContain("Check open PRs on MrCipherSmith/keryx");
    const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
    expect(report).toContain("- runner: spare/s (the fallback model)");
    expect(report).toContain("- own model: scripted/m could not do the run");
    expect(report).toContain("Two PRs wait for you.");
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("used its fallback model");
    expect(record.agentTask?.failureNotice).toMatchObject({ status: "told", kind: "fallback-used" });
  });

  test("the fallback runs without the effort level, which belongs to the own model", async () => {
    const e = withFallback() as { action: { dispatch: Record<string, unknown> } };
    e.action.dispatch["effort"] = "high";
    await addConfirmedSchedule(root, e as unknown as Record<string, unknown>);
    const [own, spare] = [scripted([DOWN]), scripted([finalText("done")])];
    expect((await runWith(own, spare)).outcome).toBe("ok");
    expect([own.requests[0]?.options?.reasoning, spare.requests[0]?.options?.reasoning]).toEqual(["high", undefined]);
  });

  test("a missing key of the own model: the fallback does the run", async () => {
    await addConfirmedSchedule(root, withFallback());
    const record = await runWith({ error: "no API key for scripted" }, scripted([finalText("done")]));
    expect(record.outcome).toBe("ok");
    expect(record.agentTask?.fallback?.reason).toContain("no API key");
  });

  test("both fail: the run fails, and the reason names both", async () => {
    await addConfirmedSchedule(root, withFallback());
    const record = await runWith(scripted([DOWN]), scripted([[USAGE, { kind: "provider_error", error: { kind: "unavailable", retryable: false, message: "spare down" } }]]));
    expect(record.outcome).toBe("failed");
    const report = await readFile(path.join(root, record.agentTask!.reportPath!), "utf8");
    // Routing names the reason, not the provider's own words.
    expect(report).toContain("- outcome: failed — scripted/m: the model did not answer: the provider is down or cannot be reached, or it does not offer this model (model-unavailable); then the fallback model spare/s: the model did not answer");
    expect(told).toHaveLength(1);
  });

  test("a refused key is told as a key problem, also after an outage was told", async () => {
    await addConfirmedSchedule(root, entry());
    expect((await runWith(scripted([DOWN]), scripted([]))).agentTask?.failureNotice).toMatchObject({ status: "told", kind: "provider" });
    const REFUSED: Round = [USAGE, { kind: "provider_error", error: { kind: "authentication", retryable: false, message: "invalid key" } }];
    const record = await runWith(scripted([REFUSED]), scripted([]));
    expect(record.agentTask?.failureNotice).toMatchObject({ status: "told", kind: "credential" });
    expect(told).toHaveLength(2);
    expect(told[1]).toContain("the provider refused the saved key or sign-in");
    expect(told[1]).not.toContain("routing execution stopped");
  });

  test("neither has a key: the run fails before any model is called", async () => {
    await addConfirmedSchedule(root, withFallback());
    const record = await runWith({ error: "no API key for scripted" }, { error: "no API key for spare" });
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("no API key for scripted");
    expect(record.detail).toContain("no API key for spare");
    expect(record.agentTask?.failureNotice?.kind).toBe("credential");
  });

  test("a policy that forbids the own model is not worked around", async () => {
    await addConfirmedSchedule(root, withFallback());
    const spare = scripted([]);
    const record = await runWith(scripted([]), spare, {
      loadRouting: () => activeRoutingConfig("allowlist"),
      routingConfigDir: path.join(keyHome, "routing-test-config"),
      routingSnapshot: currentRoutingSnapshot,
    });
    expect(record.agentTask?.refusal).toBe("routing-blocked");
    expect(spare.calls()).toBe(0);
  });

  test("a run that already used the shell with the network on is not repeated", async () => {
    await addConfirmedSchedule(root, withFallback({ mode: "auto", network: "full" }));
    const spare = scripted([]);
    const record = await runWith(scripted([toolCall("shell_exec", { command: "ls" }, "c1"), DOWN]), spare);
    expect(record.outcome).toBe("failed");
    expect(spare.calls()).toBe(0);
  });

  test("without a fallback the failure is told once over two runs", async () => {
    await addConfirmedSchedule(root, entry());
    expect((await runWith(scripted([DOWN]), scripted([]))).agentTask?.failureNotice).toMatchObject({ status: "told", kind: "provider" });
    expect((await runWith(scripted([DOWN]), scripted([]))).agentTask?.failureNotice).toMatchObject({ status: "already-told", kind: "provider" });
    expect(told).toHaveLength(1);
  });
});

describe("a one-time schedule", () => {
  const ONCE = "2027-01-05T10:00";
  let calls: string[] = [];
  let unitDir = "";
  const host = (): Record<string, unknown> => ({
    backend: "systemd",
    unitDir,
    user: "someone",
    run: async (command: string, args: readonly string[]) => (calls.push([command, ...args].join(" ")), { code: 0, stdout: "", stderr: "" }),
  });
  beforeEach(async () => {
    calls = [];
    unitDir = await mkdtemp(path.join(tmpdir(), "keryx-once-units-"));
    const e = entry() as { on: Record<string, unknown> };
    e.on = { kind: "schedule", cron: "0 10 5 1 *", once: ONCE };
    await addConfirmedSchedule(root, e as unknown as Record<string, unknown>);
  });
  afterEach(() => rm(unitDir, { recursive: true, force: true }));
  async function runAt(now: Date): Promise<{ record: TriggerRunRecord; modelCalls: number }> {
    const provider = scripted([finalText("done")]);
    await runTriggerOnce(root, "check-github", { agentTask: { makeProvider: () => provider, planSandbox: () => INERT_SANDBOX }, host: host(), now: () => now });
    return { record: await lastRecord(), modelCalls: provider.calls() };
  }
  const stopped = (): boolean => calls.some((c) => c.includes("disable --now"));

  test("a trial run before the time keeps the timer", async () => {
    expect((await runAt(new Date(2027, 0, 4, 10, 0))).record.outcome).toBe("ok");
    expect(stopped()).toBe(false);
  });

  test("the run at its time takes the timer down and keeps the entry", async () => {
    expect((await runAt(new Date(2027, 0, 5, 10, 0, 1))).record.outcome).toBe("ok");
    expect(stopped()).toBe(true);
    expect((await readScheduleStore(root)).length).toBe(1);
  });

  test("a year later it is refused without calling the model", async () => {
    const { record, modelCalls } = await runAt(new Date(2028, 0, 5, 10, 0, 1));
    expect(record.outcome).toBe("dispatch-refused");
    expect(record.agentTask?.refusal).toBe("one-time-passed");
    expect(modelCalls).toBe(0);
    expect(stopped()).toBe(true);
  });
});
