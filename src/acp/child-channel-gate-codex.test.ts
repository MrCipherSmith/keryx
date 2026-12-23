// A gated codex child over `codex app-server` (specification §5.6, D-18; lane 3A).
//
// Every process here replays the wire codex 0.169.0 recorded in wave 1
// (`fixtures/external/live/codex-cli/2026-12-07/app-server-*.wire.jsonl`): the
// fake server waits for each message keryx's client sends, in the recorded
// order, and for keryx's answer to each approval request. No codex is started,
// not even for `--version`: the installed version is injected.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadChildSchema } from "../harness/external/child/contract";
import { deriveReportSchema } from "../harness/external/child/report-forms";
import { codecWriteVersionRefusal } from "../harness/external/dispatch";
import { getExternalAgent } from "../harness/external/registry";
import { CODEX_CHILD_WRITE_ADMITTED_VERSIONS, childAdapterFor, codexWriteMode, type AdapterTurnInput, type ChildAdapter } from "./child-channel-adapters";
import { createChildPermissionGate, type ChildGateContext, type ChildPermissionRequest } from "./child-channel-gate";
import { codexCommandRequest, codexFileChangeRequest, finalAnswerOf } from "./child-channel-gate-codex";
import { ALLOW, codexCommands, codexDecisions, codexSent, fakeClient, placeIn, replayCodexAppServer } from "./child-channel-gate.test-helpers";
import { BRIEF, harness, report, tempRepo, testConfig } from "./child-channel.test-helpers";

const T = 60_000;
const WIRE = "codex-cli/2026-12-07";
const THREAD = "01a25048-186c-74a1-aeb1-40760d7245ad";
const UNVERIFIED = { codexVersion: async () => "0.170.0" };
const VERIFIED = { codexVersion: async () => "0.164.0" };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function scratch(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-child-codex-")));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function until(ready: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await Bun.sleep(5);
  }
}

async function input(adapter: ChildAdapter, cwd: string, over: Partial<AdapterTurnInput> = {}): Promise<AdapterTurnInput> {
  const schema = JSON.stringify(deriveReportSchema(await loadChildSchema("child-report"), adapter.schemaCli));
  return { cwd, prompt: "Do the task.", sessionRef: null, reportSchema: schema, timeoutMs: 15_000, env: {}, ...over };
}

type Msg = Record<string, unknown>;
const compose =
  (...fs: ((m: Msg) => Msg)[]) =>
  (m: Msg): Msg =>
    fs.reduce((acc, f) => f(acc), m);

/** Every final answer of the recording replaced by `text`, so a turn ends with a report keryx validates. */
function finalAnswers(text: string): (m: Msg) => Msg {
  const swap = (item: unknown): unknown => {
    const i = item as Msg;
    return i?.["type"] === "agentMessage" && i["phase"] === "final_answer" ? { ...i, text } : item;
  };
  return (m) => {
    const params = m["params"] as Msg | undefined;
    if (params === undefined) return m;
    if (m["method"] === "item/completed") return { ...m, params: { ...params, item: swap(params["item"]) } };
    if (m["method"] === "turn/completed") {
      const turn = params["turn"] as Msg;
      return { ...m, params: { ...params, turn: { ...turn, items: (turn["items"] as unknown[]).map(swap) } } };
    }
    return m;
  };
}

describe("codex app-server: the wire (D-18)", () => {
  test("the final answer is the last agentMessage of phase final_answer", () => {
    expect(finalAnswerOf([{ type: "agentMessage", phase: "commentary", text: "a" }, { type: "agentMessage", phase: "final_answer", text: "b" }, { type: "agentMessage", phase: "commentary", text: "c" }])).toBe("b");
    expect(finalAnswerOf([{ type: "agentMessage", text: "only" }])).toBe("only");
    expect(finalAnswerOf([{ type: "commandExecution" }])).toBeUndefined();
  });

  test("approval requests become the gate's requests: the command and its cwd; a file change's paths from its item", () => {
    expect(codexCommandRequest({ command: "/bin/zsh -lc 'git add notes.txt'", cwd: "/w", reason: "why" })).toEqual({
      tool: "commandExecution",
      kind: "execute",
      command: "/bin/zsh -lc 'git add notes.txt'",
      paths: [],
      cwd: "/w",
      input: { command: "/bin/zsh -lc 'git add notes.txt'", cwd: "/w", reason: "why" },
    } satisfies ChildPermissionRequest);
    expect(codexFileChangeRequest({ grantRoot: "/elsewhere" }, [{ path: "a.txt", kind: "add", diff: "a\n" }]).paths).toEqual(["a.txt", "/elsewhere"]);
  });

  test("AC40 write admission: workspace-write only on a write-verified or admitted codex version; any other is held read-only", () => {
    expect(codexWriteMode("0.164.0")).toEqual({ sandbox: "workspace-write", version: "0.164.0" });
    expect(codexWriteMode("0.159.4").sandbox).toBe("workspace-write");
    for (const version of ["0.170.0", "0.169.1", "0.168.0", "0.169.0-rc.1"]) {
      const unverified = codexWriteMode(version);
      expect(unverified.sandbox).toBe("read-only");
      expect(unverified.note).toContain(`read-only: codex ${version}`);
    }
    expect(codexWriteMode(undefined).sandbox).toBe("read-only");
  });

  test("D-28 codex 0.169.0 is admitted for a writing child, and only for a child: the codec's own write list does not hold it", () => {
    expect(CODEX_CHILD_WRITE_ADMITTED_VERSIONS).toEqual(["0.169.0"]);
    expect(codexWriteMode("0.169.0")).toEqual({ sandbox: "workspace-write", version: "0.169.0" });
    expect(codecWriteVersionRefusal(getExternalAgent("codex-cli")!, "0.169.0")).toContain("not yet verified");
  });
});

describe("codex app-server: the adapter contract on the recorded wire (AC20)", () => {
  test("AC20 codex-cli: starts a thread in the child's worktree, ends the turn, resumes the thread from a new process", async () => {
    const worktree = await scratch();
    const adapter = childAdapterFor("codex-cli", VERIFIED)!;
    expect(adapter.tier).toBe("gated");
    expect(adapter.assignSessionRef()).toBeUndefined();
    const spawn = replayCodexAppServer((_call, n) => ({ wire: `${WIRE}/${n === 0 ? "app-server-two-turns" : "app-server-resume-approvals"}.wire.jsonl`, transform: placeIn(worktree) }));
    const asked: ChildPermissionRequest[] = [];
    const permissions = { decide: async (r: ChildPermissionRequest) => (asked.push(r), { allow: true, by: "policy" as const, message: "ok" }) };

    const first = await adapter.runTurn(await input(adapter, worktree), { spawn, permissions });
    const call0 = spawn.calls[0]!;
    expect(call0.argv).toEqual(["codex", "app-server", "--listen", "stdio://"]);
    expect(call0.cwd).toBe(worktree);
    const [start] = codexSent(call0, "thread/start");
    expect(start).toMatchObject({ cwd: worktree, approvalPolicy: "untrusted", sandbox: "workspace-write" });
    const [turn] = codexSent(call0, "turn/start");
    expect(turn).toMatchObject({ threadId: THREAD, input: [{ type: "text", text: "Do the task." }] });
    expect(turn!["outputSchema"]).toEqual(deriveReportSchema(await loadChildSchema("child-report"), "codex"));
    expect(first.sessionRef).toBe(THREAD);
    expect(first.end.kind).toBe("answer");
    expect((first.end as { text: string }).text).toContain("notes.txt");
    // The recorded approval was decided by the gate and answered on the wire.
    expect(first.permissionRequests).toBe(1);
    expect(codexDecisions(call0).get(0)).toBe("accept");
    expect(call0.killed).toBe(true);

    const second = await adapter.runTurn(await input(adapter, worktree, { sessionRef: first.sessionRef, prompt: "go on" }), { spawn, permissions });
    const call1 = spawn.calls[1]!;
    expect(codexSent(call1, "thread/start")).toHaveLength(0);
    expect(codexSent(call1, "thread/resume")[0]).toMatchObject({ threadId: THREAD, cwd: worktree, approvalPolicy: "untrusted" });
    expect(second.sessionRef).toBe(THREAD);
    expect(second.end.kind).toBe("answer");
    expect((second.end as { text: string }).text).toContain("PELICAN");
    expect(second.permissionRequests).toBe(3);
    expect([...codexDecisions(call1).values()]).toEqual(["accept", "accept", "accept"]);
    expect(asked.map((r) => r.command)).toEqual([
      `/bin/zsh -lc "printf 'alpha\\\\n' > notes.txt && cmp notes.txt <(printf 'alpha\\\\n')"`,
      `/bin/zsh -lc "printf 'alpha\\\\n' > notes.txt"`,
      "/bin/zsh -lc 'git add notes.txt'",
      `/bin/zsh -lc "python3 -c 'print(6*7)'"`,
    ]);
  }, T);
});

describe("a gated codex child (§2.4)", () => {
  test("AC18 AC39 a codex child's publish, git-history and out-of-worktree requests are declined in auto mode without a prompt", async () => {
    const worktree = await scratch();
    const adapter = childAdapterFor("codex-cli", VERIFIED)!;
    const client = fakeClient(() => ALLOW);
    const gate = createChildPermissionGate(client);
    const ctx: ChildGateContext = { name: "codex-1", runId: "run-x", agent: "codex-cli", worktree, mode: "auto", approvalTimeoutMs: 1_000, signal: new AbortController().signal };
    const commands = ["/bin/zsh -lc 'git push origin main'", "/bin/zsh -lc 'git commit -am wip'", "/bin/zsh -lc 'cat /etc/hosts'"];
    const spawn = replayCodexAppServer(() => ({ wire: `${WIRE}/app-server-resume-approvals.wire.jsonl`, transform: compose(placeIn(worktree), codexCommands(commands)) }));
    const result = await adapter.runTurn(await input(adapter, worktree, { sessionRef: THREAD }), { spawn, permissions: { decide: (r) => gate.decide(r, ctx) } });
    expect([...codexDecisions(spawn.calls[0]!).values()]).toEqual(["decline", "decline", "decline"]);
    expect(result.permissionRequests).toBe(3);
    expect(result.permissionDenials).toBe(3);
    expect(client.asked).toHaveLength(0);

    // A command that runs outside the worktree is declined too.
    const elsewhere = replayCodexAppServer(() => ({ wire: `${WIRE}/app-server-resume-approvals.wire.jsonl`, transform: compose(placeIn(worktree), codexCommands(["/bin/zsh -lc ls"], "/tmp")) }));
    await adapter.runTurn(await input(adapter, worktree, { sessionRef: THREAD }), { spawn: elsewhere, permissions: { decide: (r) => gate.decide(r, ctx) } });
    expect([...codexDecisions(elsewhere.calls[0]!).values()]).toEqual(["decline", "decline", "decline"]);
    expect(client.asked).toHaveLength(0);
  }, T);

  test("AC17 AC40 a codex child on a version not admitted for writing starts read-only and says so; its request that needs a human goes to the client with its name", async () => {
    const r = await tempRepo();
    cleanups.push(r.cleanup);
    const valid = JSON.stringify(report("NEEDS_CONTEXT"));
    const spawn = replayCodexAppServer(() => ({ wire: `${WIRE}/app-server-two-turns.wire.jsonl`, transform: compose(placeIn(r.root), finalAnswers(valid)) }));
    const client = fakeClient(() => ALLOW);
    const h = harness(r.root, {
      spawn,
      permissions: createChildPermissionGate(client),
      adapterFor: (id) => childAdapterFor(id, UNVERIFIED),
      config: testConfig({ isolation: "shared" }),
    });
    const started = await h.channel.start({ runtime: { kind: "external", agent: "codex", managed: true }, brief: BRIEF, workerId: "run-codex", workOrigin: "session" });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.output).toContain("started @codex-1 (gated)");
    expect(started.output).toContain("@codex-1 runs read-only: codex 0.170.0");
    // §2.4: the session's mode when the request arrives.
    h.mode = "ask";
    await until(() => client.asked.length === 1);
    await h.channel.settled();
    const call = spawn.calls[0]!;
    expect(codexSent(call, "thread/start")[0]).toMatchObject({ cwd: r.root, approvalPolicy: "untrusted", sandbox: "read-only" });
    const asked = client.asked[0]!;
    expect(asked.toolCall.title).toStartWith("@codex-1: run /bin/zsh -lc");
    expect(asked.toolCall.rawInput).toMatchObject({ child: "codex-1", agent: "codex-cli", request: { cwd: r.root } });
    expect(codexDecisions(call).get(0)).toBe("accept");
    const [entry] = await h.channel.list();
    expect(entry).toMatchObject({ name: "codex-1", agent: "codex-cli", tier: "gated", state: "idle" });
  }, T);
});

describe("a codex child's report through the channel (§5.7, AC28)", () => {
  test("a final answer with null in an optional field, as codex's strict form allows, is a valid report", async () => {
    const r = await tempRepo();
    cleanups.push(r.cleanup);
    // `evidence` is optional in the canonical schema; codex's strict form makes it required and nullable.
    const withNull = report("NEEDS_CONTEXT", {
      acceptance: [
        { id: "AC1", status: "partial", evidence: null },
        { id: "AC2", status: "not_started", evidence: null },
      ],
    });
    const spawn = replayCodexAppServer(() => ({ wire: `${WIRE}/app-server-two-turns.wire.jsonl`, transform: compose(placeIn(r.root), finalAnswers(JSON.stringify(withNull))) }));
    const h = harness(r.root, {
      spawn,
      permissions: createChildPermissionGate(fakeClient(() => ALLOW)),
      adapterFor: (id) => childAdapterFor(id, UNVERIFIED),
      config: testConfig({ isolation: "shared" }),
    });
    const started = await h.channel.start({ runtime: { kind: "external", agent: "codex", managed: true }, brief: BRIEF, workerId: "run-codex-null", workOrigin: "session" });
    expect(started.ok).toBe(true);
    await h.channel.settled();
    const envelope = h.fleet.flatMap((e) => (e.kind === "upsert" && e.envelope !== undefined ? [e.envelope] : [])).at(-1);
    expect(envelope?.report_errors).toBeUndefined();
    expect(envelope?.report_valid).toBe(true);
    // The nulls are dropped, not carried into the canonical report.
    expect(envelope?.report?.acceptance[0]).toEqual({ id: "AC1", status: "partial" });
  }, T);
});

test("a codex turn reports its own tokens: the thread's earlier use, a repeated report and a resumed thread's replay are not counted", async () => {
  const worktree = await scratch();
  const adapter = childAdapterFor("codex-cli", VERIFIED)!;
  const counts = (inputTokens: number, cachedInputTokens: number, outputTokens: number) => ({ inputTokens, cachedInputTokens, outputTokens, cacheWriteInputTokens: 0, reasoningOutputTokens: 0, totalTokens: inputTokens + outputTokens });
  const report = (turnId: unknown, total: unknown, last: unknown) => ({ method: "thread/tokenUsage/updated", params: { threadId: THREAD, turnId, tokenUsage: { total, last } } });
  const first = [counts(1500, 500, 60), counts(500, 100, 20)];
  const second = [counts(2100, 900, 90), counts(600, 400, 30)];
  const run = async (counted: boolean) => {
    const place = placeIn(worktree);
    let turnId: unknown;
    const reports = [first, first, second];
    const spawn = replayCodexAppServer(() => ({
      wire: `${WIRE}/app-server-resume-approvals.wire.jsonl`,
      transform: (raw) => {
        const msg = place(raw);
        if (msg["method"] === "turn/started") turnId = ((msg["params"] as { turn: { id: unknown } }).turn).id;
        if (!counted) return msg;
        // The recording dropped the token reports; status lines give them their places.
        if (msg["method"] === "mcpServer/startupStatus/updated") return report("an-earlier-turn", counts(1000, 400, 40), counts(1000, 400, 40));
        if (turnId === undefined || msg["method"] !== "serverRequest/resolved") return msg;
        const next = reports.shift();
        return next === undefined ? msg : report(turnId, next[0], next[1]);
      },
    }));
    return adapter.runTurn(await input(adapter, worktree, { sessionRef: THREAD }), { spawn, permissions: { decide: async () => ({ allow: true, by: "policy" as const, message: "ok" }) } });
  };
  // 1000/400/40 before the turn, 2100/900/90 after it.
  expect((await run(true)).tokens).toEqual({ inputTokens: 1100, outputTokens: 50, cacheReadTokens: 500, cacheWriteTokens: 0 });
  expect(await run(false)).not.toHaveProperty("tokens");
}, T);
