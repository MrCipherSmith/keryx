// The external-agent operator loop (flow 176, T18).
// Package: docs/requirements/keryx-external-agent-runtime §8.2;
// prd R17, R25.
//
// Headless throughout: a fake `runExternal` hook, a fake `ExternalRunHandle`,
// and no renderer. Nothing here spawns a vendor CLI or spends a subscription.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExternalRunHandle } from "../harness/external/supervise";
import type { StructuredSubagentResult } from "../harness/tool/builtin/spawn-subagent-tool";
import type { ExternalRunSignal } from "./external-bridge";
import {
  approveExternalSpawn,
  NO_EXTERNAL_APPROVER_REASON,
  setExternalRunListener,
  setExternalSpawnApprover,
} from "./external-bridge";
import { attachExternalOperator, delegateReport, ExternalOperator } from "./external-operator";
import { setSubagentFleetListener, type SubagentFleetEvent } from "./subagent-bridge";

function handle(): ExternalRunHandle & { kills: number } {
  let kills = 0;
  return {
    streaming: true,
    get kills() {
      return kills;
    },
    writeStdin: () => true,
    kill() {
      kills += 1;
    },
  };
}

function start(id: string, agentId: string): ExternalRunSignal {
  return { kind: "start", id, run: { runId: id, agentId, label: "probe", task: "look at the flake" } };
}

const OK: StructuredSubagentResult = { status: "Completed", output: "done", isError: false };

describe("bridge signals fold into the run store", () => {
  test("start registers the run with its registry label and cost posture", () => {
    const op = new ExternalOperator();
    op.apply(start("r1", "codex-cli"));
    const view = op.store.get("r1");
    expect(view?.agentId).toBe("codex-cli");
    expect(view?.agentLabel).toBe("Codex");
    // codex reports no monetary cost; the Meta view turns that into an EXPLAINED
    // missing rather than a zero.
    expect(view?.reportsCost).toBe(false);
  });

  test("the launch command is on the record while the run is still going", () => {
    const op = new ExternalOperator();
    op.apply(start("r1", "codex-cli"));
    op.apply({ kind: "start", id: "r1", run: { runId: "r1", agentId: "codex-cli", label: "probe", task: "t", argv: ["codex", "exec"] } });
    expect(op.store.get("r1")?.status).toBe("running");
    expect(op.store.get("r1")?.argv).toEqual(["codex", "exec"]);
  });

  test("events, warnings and the outcome all land on the same record", () => {
    const op = new ExternalOperator();
    op.apply(start("r1", "codex-cli"));
    op.apply({ kind: "event", id: "r1", event: { kind: "child_started", sessionRef: "thread-7" } });
    op.apply({ kind: "warning", id: "r1", warning: "version below the recorded minimum" });
    op.apply({
      kind: "outcome",
      id: "r1",
      outcome: {
        status: "Completed",
        output: "done",
        isError: false,
        argv: ["codex", "exec"],
        worktreePath: "/tmp/wt",
        skippedLines: 1,
      },
    });
    const view = op.store.get("r1");
    expect(view?.sessionRef).toBe("thread-7");
    expect(view?.warnings).toEqual(["version below the recorded minimum"]);
    expect(view?.status).toBe("Completed");
    expect(view?.argv).toEqual(["codex", "exec"]);
    expect(op.store.isRunning("r1")).toBe(false);
  });

  test("a refusal that never reached the runtime still closes the run and records why", () => {
    const op = new ExternalOperator();
    op.apply(start("r1", "codex-cli"));
    op.apply({
      kind: "result",
      id: "r1",
      result: { status: "Denied", output: "the capability is disabled", isError: true },
    });
    expect(op.store.isRunning("r1")).toBe(false);
    expect(op.store.get("r1")?.status).toBe("Denied");
    // Silent no-ops are the one failure mode security-policy §5 forbids.
    expect(op.store.get("r1")?.warnings).toContain("the capability is disabled");
  });

  test("a result arriving after an outcome does not overwrite the real status", () => {
    const op = new ExternalOperator();
    op.apply(start("r1", "codex-cli"));
    op.apply({
      kind: "outcome",
      id: "r1",
      outcome: { status: "Timeout", output: "", isError: true },
    });
    op.apply({ kind: "result", id: "r1", result: { status: "Timeout", output: "", isError: true } });
    expect(op.store.get("r1")?.status).toBe("Timeout");
    expect(op.store.get("r1")?.warnings ?? []).toHaveLength(0);
  });
});

describe("kill", () => {
  test("a run with a live handle is killed; one without is refused by name", () => {
    const op = new ExternalOperator();
    op.apply(start("r1", "codex-cli"));
    expect(op.kill("r1").ok).toBe(false);
    const h = handle();
    op.apply({ kind: "spawned", id: "r1", handle: h });
    expect(op.kill("r1").ok).toBe(true);
    expect(h.kills).toBe(1);
    // An ended run has no process left, so its handle must not be used again.
    op.apply({ kind: "outcome", id: "r1", outcome: { status: "Completed", output: "", isError: false } });
    expect(op.kill("r1").ok).toBe(false);
    expect(h.kills).toBe(1);
  });
});

describe("/delegate", () => {
  test("starts a run through the same runExternal hook the model uses", async () => {
    const seen: unknown[] = [];
    const op = new ExternalOperator({
      idSeq: () => "abc",
      runExternal: async (request) => {
        seen.push(request);
        return OK;
      },
    });
    const outcome = await op.delegate({ agentId: "codex-cli", task: "find the flake" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.runId).toBe("ext:abc");
    expect(seen[0]).toMatchObject({
      runtime: { kind: "external", agent: "codex-cli", sandbox: "read-only" },
      task: "find the flake",
      mode: "read_only",
      workerId: "ext:abc",
    });
  });

  test("an unknown agent is refused with a pointer at the listing command", async () => {
    const op = new ExternalOperator({ runExternal: async () => OK });
    const outcome = await op.delegate({ agentId: "gpt-cli", task: "t" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toContain("keryx agents external list");
  });

  test("a session with no runtime wired refuses instead of pretending", async () => {
    const op = new ExternalOperator();
    const outcome = await op.delegate({ agentId: "codex-cli", task: "t" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toContain("keryx agents external list");
    expect(outcome.reason).toContain("/external-agents on");
    expect(outcome.reason).toContain("keryx agents external enable");
  });

  test("a short agent name starts the canonical agent (flow 373)", async () => {
    const seen: unknown[] = [];
    const op = new ExternalOperator({
      idSeq: () => "abc",
      runExternal: async (request) => {
        seen.push(request);
        return OK;
      },
    });
    const outcome = await op.delegate({ agentId: "Codex", task: "t" });
    expect(outcome.ok).toBe(true);
    expect(seen[0]).toMatchObject({ runtime: { kind: "external", agent: "codex-cli" } });
  });

  test("the run appears in the subagent sidebar marked as external (§8.2)", async () => {
    const events: SubagentFleetEvent[] = [];
    setSubagentFleetListener((e) => events.push(e));
    try {
      const op = new ExternalOperator({ idSeq: () => "abc", runExternal: async () => OK });
      await op.delegate({ agentId: "codex-cli", task: "t" });
      const upserts = events.filter((e) => e.kind === "upsert");
      expect(upserts).toHaveLength(2);
      for (const event of upserts) {
        expect(event).toMatchObject({ id: "ext:abc", runtime: "external", agentId: "codex-cli" });
      }
      expect(upserts[1]).toMatchObject({ status: "done" });
    } finally {
      setSubagentFleetListener(undefined);
    }
  });

  test("a throwing hook is a keryx bug and never surfaces as the vendor refusing", async () => {
    const op = new ExternalOperator({
      idSeq: () => "abc",
      runExternal: async () => {
        throw new Error("port exploded");
      },
    });
    const outcome = await op.delegate({ agentId: "codex-cli", task: "t" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toContain("port exploded");
  });
});

describe("the spawn approver", () => {
  test("an operator-initiated run is never re-asked; a model-initiated one always is", async () => {
    const asked: string[] = [];
    let operatorWorkerId = "";
    const op = new ExternalOperator({
      idSeq: () => "abc",
      runExternal: async (request) => {
        // Runs INSIDE `delegate`, i.e. while the id is registered as
        // operator-initiated — exactly when the factory would call the approver.
        operatorWorkerId = request.workerId;
        return OK;
      },
    });
    const approve = op.approver(async (request) => {
      asked.push(request.workerId);
      return true;
    });

    await op.delegate({ agentId: "codex-cli", task: "t" });

    const model = await approve({
      agentId: "codex-cli",
      label: "l",
      task: "t",
      sandbox: "read-only",
      workerId: "sub:model-initiated",
    });
    expect(model).toBe(true);
    expect(asked).toEqual(["sub:model-initiated"]);
    expect(operatorWorkerId).toBe("ext:abc");
  });

  test("an operator-initiated id IS auto-approved while its run is in flight", async () => {
    let verdict: unknown;
    const op = new ExternalOperator({
      idSeq: () => "abc",
      runExternal: async (request) => {
        verdict = await op.approver(async () => false)({
          agentId: "codex-cli",
          label: "l",
          task: "t",
          sandbox: "read-only",
          workerId: request.workerId,
        });
        return OK;
      },
    });
    await op.delegate({ agentId: "codex-cli", task: "t" });
    expect(verdict).toEqual({ ok: true });
  });
});

describe("the module-level bridge", () => {
  test("with no host registered, approval is REFUSED with a named reason", async () => {
    setExternalSpawnApprover(undefined);
    const answer = await approveExternalSpawn({
      agentId: "codex-cli",
      label: "l",
      task: "t",
      sandbox: "read-only",
      workerId: "sub:1",
    });
    // A host that cannot ask must not self-approve (security-policy §6).
    expect(answer).toEqual({ ok: false, reason: NO_EXTERNAL_APPROVER_REASON });
  });

  test("an approver that throws has not approved anything, and says so", async () => {
    setExternalSpawnApprover(async () => {
      throw new Error("modal closed");
    });
    try {
      const answer = await approveExternalSpawn({
        agentId: "codex-cli",
        label: "l",
        task: "t",
        sandbox: "read-only",
        workerId: "sub:1",
      });
      expect(answer).toMatchObject({ ok: false });
      expect(JSON.stringify(answer)).toContain("modal closed");
    } finally {
      setExternalSpawnApprover(undefined);
    }
  });

  test("attach registers both channels and detach removes both", async () => {
    setExternalRunListener(undefined);
    setExternalSpawnApprover(undefined);
    const attached = attachExternalOperator({
      cwd: "/tmp",
      ask: async () => true,
      // Injected so attaching resolves no capability and reads no config.
      makeRunExternal: () => async () => OK,
    });
    expect(
      await approveExternalSpawn({
        agentId: "codex-cli",
        label: "l",
        task: "t",
        sandbox: "read-only",
        workerId: "sub:1",
      }),
    ).toBe(true);
    attached.detach();
    expect(
      await approveExternalSpawn({
        agentId: "codex-cli",
        label: "l",
        task: "t",
        sandbox: "read-only",
        workerId: "sub:1",
      }),
    ).toEqual({ ok: false, reason: NO_EXTERNAL_APPROVER_REASON });
  });
});

// Review of flow 387, L-2: a /delegate sent from the Telegram topic must be answered with how the
// agent ended, and its reaction must follow. The shell collects that through `trackCommandWork`.
describe("/delegate ends in the topic (review of flow 387, L-2)", () => {
  test("a finished run prints the agent's status and output and does not fail the command", () => {
    const report = delegateReport("codex-cli", {
      ok: true,
      runId: "ext:1",
      label: "codex",
      result: { status: "Completed", output: "found it", isError: false },
    });
    expect(report.text).toBe("◇ codex-cli Completed: found it\n");
    expect(report.failed).toBe(false);
  });

  test("a run that ended in error fails the command", () => {
    const report = delegateReport("codex-cli", {
      ok: true,
      runId: "ext:1",
      label: "codex",
      result: { status: "Error", output: "exit 2", isError: true },
    });
    expect(report.text).toContain("exit 2");
    expect(report.failed).toBe(true);
  });

  test("a refusal fails the command and says why", () => {
    const report = delegateReport("codex-cli", { ok: false, reason: "no runtime wired" });
    expect(report.text).toBe("◇ /delegate refused: no runtime wired\n");
    expect(report.failed).toBe(true);
  });

  // The shell's closure cannot be run without a terminal, so the wiring is held at the source: the
  // run is registered as command work and its end is printed through `delegateReport`.
  test("the shell registers the delegated run as command work, so a topic command waits for its end", () => {
    const source = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
    const start = source.indexOf("const runDelegate = (line: string): void => {");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = source.slice(start, source.indexOf("\n    };\n", start));
    expect(body).toContain("trackCommandWork(async () => {");
    expect(body).toContain("delegateReport(parsed.agentId, outcome)");
    expect(body).toContain("if (report.failed)");
    expect(body).not.toContain("void (async");
  });
});
