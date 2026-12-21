// A `general` child under the parent's gate reports its own tool calls to `parentGate.observeTool` (assistant v2 P4
// slice 2, ADR-0003): the host that audits its gate (the assistant chat) hears what the child ran, with who the child
// is, and the child names itself on the approvals it asks through that gate. The observer only listens: a throwing
// one never reaches the child, and a child without the parent's gate reports nothing.
//
// Flow 555: an "allow always" answer (`{approved: true, fingerprint}`) the parent's approver gives a child's call runs
// it, as it runs the parent's own; a fingerprint of another call, or an answer after the child was abandoned, does not.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ApprovalMeta, ApprovalResponse } from "../../../commands/agent";
import type { PermissionMode } from "../../../commands/permission-mode";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../../provider/types";
import type { InteractiveToolResult, SubagentIdentity, SubagentToolObserver } from "./interactive-tools";
import { createSpawnSubagentTool } from "./spawn-subagent-tool";

const CAPABILITIES = {
  streaming: true,
  toolCalls: true,
  parallelToolCalls: false,
  structuredOutput: false,
  reasoningMetadata: false,
  promptCaching: false,
  vision: false,
  tokenCounting: false,
  modelListing: false,
};

/** Request 1 calls shell_exec with `command`, the next answers with text. */
function childProvider(command: string): ProviderPort {
  let calls = 0;
  return {
    describe: () => ({ capabilities: CAPABILITIES, descriptor: { providerId: "child" } }),
    async *stream(_request, opts: StreamOptions): AsyncGenerator<NormalizedEvent> {
      calls += 1;
      const base = { attemptId: opts.attemptId };
      if (calls === 1) {
        yield { ...base, sequence: 0, kind: "tool_call_start", toolCallId: "t1", toolName: "shell_exec" } as NormalizedEvent;
        yield { ...base, sequence: 1, kind: "tool_call_end", toolCallId: "t1", input: JSON.stringify({ command }) } as NormalizedEvent;
        yield { ...base, sequence: 2, kind: "model_end" };
        return;
      }
      yield { ...base, sequence: 0, kind: "text_delta", text: "done" };
      yield { ...base, sequence: 1, kind: "model_end" };
    },
  };
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function home(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-subagent-audit-")));
  dirs.push(dir);
  return dir;
}

function spawnTool(cwd: string, provider: ProviderPort) {
  return createSpawnSubagentTool({
    cwd,
    getParentModel: () => ({ providerId: "ollama", modelId: "fake" }),
    makeProvider: () => provider,
    getDetectedProviders: () => [{ name: "ollama" }],
  });
}

interface Heard {
  readonly calls: Array<{ name: string; input: string; who: SubagentIdentity }>;
  readonly results: Array<{ name: string; result: InteractiveToolResult; who: SubagentIdentity }>;
  readonly observer: SubagentToolObserver;
}

function listener(): Heard {
  const calls: Heard["calls"] = [];
  const results: Heard["results"] = [];
  return {
    calls,
    results,
    observer: {
      onToolCall: (name, input, who) => calls.push({ name, input, who }),
      onToolResult: (name, result, who) => results.push({ name, result, who }),
    },
  };
}

function gate(mode: PermissionMode, answer: boolean, observer?: SubagentToolObserver) {
  const asks: Array<ApprovalMeta | undefined> = [];
  const autos: Array<{ subagent?: true; subagentId?: string } | undefined> = [];
  return {
    asks,
    autos,
    parentGate: {
      requestApproval: async (_tool: string, _input: string, meta?: ApprovalMeta) => {
        asks.push(meta);
        return answer;
      },
      onAutoApproved: (_tool: string, _input: string, meta: { subagent?: true; subagentId?: string }) => {
        autos.push(meta);
      },
      permissionMode: () => mode,
      ...(observer !== undefined ? { observeTool: observer } : {}),
    },
  };
}

test("a general child under the gate reports its shell_exec call and result with who it is, and names itself on the auto-approval", async () => {
  const cwd = await home();
  const heard = listener();
  const { autos, parentGate } = gate("trust", true, heard.observer);
  const result = await spawnTool(cwd, childProvider("echo audited")).invoke(
    { task: "run it", mode: "general", label: "fixer" },
    { parentGate, toolCallId: "spawn-call-7" },
  );
  expect(result.isError).toBe(false);
  expect(heard.calls.map((call) => call.name)).toEqual(["shell_exec"]);
  expect(JSON.parse(heard.calls[0]!.input)).toEqual({ command: "echo audited" });
  const who = heard.calls[0]!.who;
  expect(who).toMatchObject({ label: "fixer", mode: "general", cwd, spawnToolCallId: "spawn-call-7" });
  expect(who.id).toMatch(/^sub:/);
  expect(heard.results).toHaveLength(1);
  expect(heard.results[0]).toMatchObject({ name: "shell_exec", who, result: { isError: false, shellRun: { status: "exited", exitCode: 0 } } });
  expect(autos).toEqual([expect.objectContaining({ subagent: true, subagentId: who.id })]);
});

test("a call asked on the parent's card carries the child's id; a refused one still reports its result", async () => {
  const cwd = await home();
  const heard = listener();
  const { asks, parentGate } = gate("ask", false, heard.observer);
  await spawnTool(cwd, childProvider("touch never")).invoke({ task: "run it", mode: "general" }, { parentGate });
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({ subagent: true, subagentId: heard.calls[0]!.who.id });
  expect(heard.results).toHaveLength(1);
  expect(heard.results[0]!.result.isError).toBe(true);
});

test("an observer that throws never reaches the child", async () => {
  const cwd = await home();
  const throwing: SubagentToolObserver = {
    onToolCall: () => { throw new Error("audit down"); },
    onToolResult: () => { throw new Error("audit down"); },
  };
  const { parentGate } = gate("trust", true, throwing);
  const result = await spawnTool(cwd, childProvider("echo still")).invoke({ task: "run it", mode: "general" }, { parentGate });
  expect(result.isError).toBe(false);
  expect(result.output).toContain("done");
});

test("a read_only child reports nothing: it is not under the parent's gate", async () => {
  const cwd = await home();
  const heard = listener();
  const { parentGate } = gate("trust", true, heard.observer);
  await spawnTool(cwd, childProvider("echo nope")).invoke({ task: "look", mode: "read_only" }, { parentGate });
  expect(heard.calls).toEqual([]);
  expect(heard.results).toEqual([]);
});

/** A gate whose approver answers with `answer(meta)`, for the "allow always" shape. */
function answering(answer: (meta: ApprovalMeta | undefined) => ApprovalResponse | Promise<ApprovalResponse>) {
  const asks: Array<ApprovalMeta | undefined> = [];
  return {
    asks,
    parentGate: {
      requestApproval: async (_tool: string, _input: string, meta?: ApprovalMeta) => {
        asks.push(meta);
        return answer(meta);
      },
      permissionMode: () => "ask" as PermissionMode,
    },
  };
}

test("allow always for the child's call runs it, as it runs the parent's own (flow 555)", async () => {
  const cwd = await home();
  const { asks, parentGate } = answering((meta) => ({ approved: true, fingerprint: meta!.fingerprint }));
  const result = await spawnTool(cwd, childProvider("touch always-ran")).invoke({ task: "run it", mode: "general" }, { parentGate });
  expect(result.isError).toBe(false);
  expect(asks).toHaveLength(1);
  expect(existsSync(path.join(cwd, "always-ran"))).toBe(true);
});

test("allow always carrying another call's fingerprint is still refused", async () => {
  const cwd = await home();
  const { parentGate } = answering(() => ({ approved: true, fingerprint: "fp-of-some-other-call" }));
  await spawnTool(cwd, childProvider("touch mismatched")).invoke({ task: "run it", mode: "general" }, { parentGate });
  expect(existsSync(path.join(cwd, "mismatched"))).toBe(false);
});

test("allow always that arrives after the parent turn was interrupted does not run the child's call", async () => {
  const cwd = await home();
  const controller = new AbortController();
  const { asks, parentGate } = answering((meta) => {
    controller.abort();
    return { approved: true, fingerprint: meta!.fingerprint };
  });
  await spawnTool(cwd, childProvider("touch too-late")).invoke({ task: "run it", mode: "general" }, { parentGate, signal: controller.signal });
  expect(asks).toHaveLength(1);
  expect(existsSync(path.join(cwd, "too-late"))).toBe(false);
});
