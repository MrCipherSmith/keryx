// The external child channel's wiring (keryx-external-child-channel §5.1, §6.1,
// §7): the three drains of `runAgentTurn`, the managed branch of
// `spawn_subagent`, and the channel inside a real in-process
// `keryx acp --profile shell` connection. No vendor CLI is started: the child is
// a scripted fake process.

import { describe, expect, test } from "bun:test";
import { CHILD_CHANNEL_TOOL_NAMES, runAgentTurn, type AgentDeps, type AgentIO } from "../commands/agent";
import { buildSessionSpawnDeps } from "../commands/spawn-deps";
import type { NormalizedEvent, NormalizedMessage, NormalizedRequest, ProviderDescription } from "../harness/provider/types";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { createSpawnSubagentTool } from "../harness/tool/builtin/spawn-subagent-tool";
import { CHILD_MESSAGE_BANNER } from "./child-channel";
import { BRIEF, claudeSessionOf, claudeTurn, gate, report, scriptedSpawn, testConfig } from "./child-channel.test-helpers";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { driveTurn, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";

const T = 60_000;

function scriptedProvider(scripts: Partial<NormalizedEvent>[][]): { provider: AgentDeps["provider"]; requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  let call = 0;
  const description: ProviderDescription = {
    capabilities: {
      streaming: true,
      toolCalls: true,
      parallelToolCalls: true,
      structuredOutput: false,
      reasoningMetadata: false,
      promptCaching: false,
      vision: false,
      tokenCounting: false,
      modelListing: false,
    },
    descriptor: { providerId: "scripted" },
  };
  return {
    requests,
    provider: {
      describe: () => description,
      stream: (request, opts) => {
        requests.push(request);
        const events = scripts[call] ?? [];
        call += 1;
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          let sequence = 0;
          for (const partial of events) yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        })();
      },
    } as AgentDeps["provider"],
  };
}

function makeDeps(over: Record<string, unknown>): AgentDeps {
  let n = 0;
  return { providerId: "scripted", modelId: "m", systemInstruction: "sys", idSeq: () => `id-${n++}`, ...over } as unknown as AgentDeps;
}

const io: AgentIO = { write: () => {}, onToolResult: () => {}, onSystem: () => {} };

function inbox(texts: string[]): { drain: () => string | undefined; drains: number } {
  const state = {
    drains: 0,
    drain: (): string | undefined => {
      state.drains += 1;
      return texts.shift();
    },
  };
  return state;
}

const MESSAGE = `${CHILD_MESSAGE_BANNER}\n<child-message name="claude-1" kind="turn" turn="1" status="DONE" reasons="final">\n{}\n</child-message>`;
const childMessages = (history: NormalizedMessage[]) => history.filter((m) => typeof m.content === "string" && m.content.includes("<child-message"));

const readTool: InteractiveTool = {
  definition: { name: "alpha", description: "", inputSchema: { type: "object", properties: {} }, risk: "read" },
  invoke: async () => ({ output: "alpha ok", isError: false }),
};

describe("the child inbox in runAgentTurn (§6.1)", () => {
  test("AC9 turn start of origin child-message: a non-empty drain is the turn's input, as provenance tool", async () => {
    const { provider, requests } = scriptedProvider([[{ kind: "text_delta", text: "noted" }, { kind: "model_end" }]]);
    const history: NormalizedMessage[] = [];
    const box = inbox([MESSAGE]);
    await runAgentTurn(io, makeDeps({ provider, tools: [], childInbox: box }), history, "", { origin: "child-message" });
    expect(childMessages(history)).toHaveLength(1);
    expect(history[0]!.role).toBe("user");
    expect(history[0]!.provenance).toBe("tool");
    expect(history[0]!.content).toContain(CHILD_MESSAGE_BANNER);
    expect(requests.length).toBe(1);
  });

  test("turn start of origin child-message: an empty drain ends the turn with no model call", async () => {
    const { provider, requests } = scriptedProvider([]);
    const history: NormalizedMessage[] = [];
    const result = await runAgentTurn(io, makeDeps({ provider, tools: [], childInbox: inbox([]) }), history, "", { origin: "child-message" });
    expect(result).toEqual({});
    expect(requests.length).toBe(0);
    expect(history).toEqual([]);
  });

  test("AC9 the round-boundary drain delivers a message once, after the round's tool results", async () => {
    const { provider, requests } = scriptedProvider([
      [{ kind: "tool_call_start", toolCallId: "c1", toolName: "alpha" }, { kind: "tool_call_end", toolCallId: "c1", input: "{}" }, { kind: "model_end" }],
      [{ kind: "text_delta", text: "done" }, { kind: "model_end" }],
    ]);
    const history: NormalizedMessage[] = [];
    await runAgentTurn(io, makeDeps({ provider, tools: [readTool], childInbox: inbox([MESSAGE]) }), history, "go");
    expect(childMessages(history)).toHaveLength(1);
    const at = history.findIndex((m) => typeof m.content === "string" && m.content.includes("<child-message"));
    expect(history[at - 1]!.role).toBe("tool");
    expect(history[at]!.provenance).toBe("tool");
    expect(requests.length).toBe(2);
  });

  test("AC9 the drain after a plain-text answer continues the turn with the message", async () => {
    const { provider, requests } = scriptedProvider([
      [{ kind: "text_delta", text: "first" }, { kind: "model_end" }],
      [{ kind: "text_delta", text: "second" }, { kind: "model_end" }],
    ]);
    const history: NormalizedMessage[] = [];
    await runAgentTurn(io, makeDeps({ provider, tools: [], childInbox: inbox([MESSAGE]) }), history, "status");
    expect(requests.length).toBe(2);
    expect(childMessages(history)).toHaveLength(1);
    expect(childMessages(history)[0]!.provenance).toBe("tool");
  });
});

describe("D-27 the channel's own tools after a child message", () => {
  const call = (id: string, name: string, input: Record<string, unknown> = {}): Partial<NormalizedEvent>[] => [
    { kind: "tool_call_start", toolCallId: id, toolName: name },
    { kind: "tool_call_end", toolCallId: id, input: JSON.stringify(input) },
    { kind: "model_end" },
  ];
  const text = (t: string): Partial<NormalizedEvent>[] => [{ kind: "text_delta", text: t }, { kind: "model_end" }];
  const recordingTool = (name: string, risk: "read" | "write" | "shell", ran: string[], untrusted = false): InteractiveTool => ({
    definition: { name, description: "", inputSchema: { type: "object", properties: {} }, risk },
    invoke: async () => {
      ran.push(name);
      return { output: `${name} ok`, isError: false, ...(untrusted ? { untrusted: true } : {}) };
    },
  });
  const askingIo = (mode: "ask" | "trust" | "auto", asked: string[]): AgentIO => ({
    ...io,
    permissionMode: () => mode,
    requestApproval: async (tool) => {
      asked.push(tool);
      return false;
    },
  });
  const answer = { to: "@claude-1", message: { contract_version: "1.0.0", kind: "answer", body: "teal", answers: [{ question_id: "Q1", answer: "teal" }] } };

  test("a wake turn in trust answers and stops a child without the operator; another command in the same turn still asks", async () => {
    const { provider } = scriptedProvider([call("c1", "child_send", answer), call("c2", "child_stop", { to: "@claude-2" }), call("c3", "probe_shell", { command: "ls" }), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    const tools = [recordingTool("child_send", "write", ran), recordingTool("child_stop", "write", ran), recordingTool("probe_shell", "shell", ran)];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools, childInbox: inbox([MESSAGE]) }), [], "", { origin: "child-message" });
    expect(ran).toEqual(["child_send", "child_stop"]);
    expect(asked).toEqual(["probe_shell"]);
  });

  test("child_wait's envelopes do not make child_send ask; a child message arriving at a round boundary does not either", async () => {
    const { provider } = scriptedProvider([call("c1", "child_wait"), call("c2", "child_send", answer), call("c3", "alpha"), call("c4", "child_send", answer), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    const tools = [recordingTool("child_wait", "read", ran, true), recordingTool("child_send", "write", ran), readTool];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools, childInbox: inbox([MESSAGE]) }), [], "wait for the child");
    expect(ran).toEqual(["child_wait", "child_send", "child_send"]);
    expect(asked).toEqual([]);
  });

  test("other untrusted content still gates the channel's tools: after a web page, child_send asks", async () => {
    const { provider } = scriptedProvider([call("c1", "web_fetch"), call("c2", "child_send", answer), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    const tools = [recordingTool("web_fetch", "read", ran, true), recordingTool("child_send", "write", ran)];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools, childInbox: inbox([MESSAGE]) }), [], "read the page");
    expect(asked).toEqual(["child_send"]);
    expect(ran).toEqual(["web_fetch"]);
  });

  test("ask mode is unchanged: after a child message, child_send asks; spawn_subagent is not one of the channel's tools", async () => {
    const { provider } = scriptedProvider([call("c1", "child_send", answer), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    await runAgentTurn(askingIo("ask", asked), makeDeps({ provider, tools: [recordingTool("child_send", "write", ran)], childInbox: inbox([MESSAGE]) }), [], "", { origin: "child-message" });
    expect(asked).toEqual(["child_send"]);
    expect(ran).toEqual([]);
    expect(CHILD_CHANNEL_TOOL_NAMES.has("spawn_subagent")).toBe(false);
  });
});

describe("the managed branch of spawn_subagent (§5.1)", () => {
  const spawnBase = {
    cwd: "/tmp",
    getParentModel: () => ({ providerId: "test", modelId: "test-model" }),
    providerFactory: () => {
      throw new Error("no provider");
    },
    getDetectedProviders: () => [],
  };

  test("AC23 a managed start goes to the host's channel, without a task and without a terminal capability", async () => {
    const seen: { runtime: Record<string, unknown>; brief: unknown; workerId: string }[] = [];
    const tool = createSpawnSubagentTool(
      buildSessionSpawnDeps({
        ...spawnBase,
        nativeOnly: true,
        startManagedChild: async (request) => {
          seen.push(request);
          return { status: "Completed", output: "started @claude-1", isError: false };
        },
      }),
    );
    const result = await tool.invoke({ brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } });
    expect(result.output).toBe("started @claude-1");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.runtime["agent"]).toBe("claude-cli");
    expect(seen[0]!.brief).toEqual(BRIEF);
    expect(seen[0]!.workerId.length).toBeGreaterThan(0);
  });

  test("AC23 a start without managed behaves as before; a host with no channel refuses a managed start by name", async () => {
    const tool = createSpawnSubagentTool(buildSessionSpawnDeps({ ...spawnBase, nativeOnly: true }));
    const plain = await tool.invoke({ task: "look", runtime: { kind: "external", agent: "claude", sandbox: "read-only" } });
    expect(plain.output).toBe("external-runtime-not-authorized: this host supports native children only");
    const managed = await tool.invoke({ brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } });
    expect(managed.isError).toBe(true);
    expect(managed.output).toContain("external-runtime-not-authorized");
  });
});

describe("the channel in a keryx acp shell-profile connection (§7)", () => {
  const managedStart = { task: "notes", brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } };

  test("AC23 without managedChildren the client is told no child methods, and a managed start is refused with client-cannot-show-children", async () => {
    const spawn = scriptedSpawn(() => ({}));
    const h = shellHarness({
      storedMode: "trust",
      rounds: [toolRound("c1", "spawn_subagent", managedStart), textRound("ok")],
      serverOptions: { childChannelDeps: { spawn, gate: async () => ({ ok: true, config: testConfig({ isolation: "shared" }) }) } },
    });
    const init = await h.initialize();
    const extensions = ((init.result?.["_meta"] as { keryx?: { extensions?: string[] } } | undefined)?.keryx?.extensions ?? []) as string[];
    expect(extensions).not.toContain(KERYX_ACP_EXTENSION_METHODS.childSend);
    expect(extensions).not.toContain(KERYX_ACP_EXTENSION_METHODS.childWake);
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    expect(JSON.stringify(h.frames)).toContain("client-cannot-show-children");
    expect(spawn.calls.length).toBe(0);
    await h.end();
  }, T);

  test("AC25 with managedChildren: the child methods are listed, the child runs, its fleet rows carry the managed fields, and the client's requests take the channel's path", async () => {
    // Held until the starting turn has ended, so the child's answer reaches the NEXT turn's drains.
    const hold = gate();
    const spawn = scriptedSpawn((call) =>
      claudeTurn(claudeSessionOf(call.argv) ?? "s", JSON.stringify(report("NEEDS_CONTEXT")), { hold: hold.promise }),
    );
    const h = shellHarness({
      storedMode: "trust",
      clientCapabilities: { _meta: { keryx: { managedChildren: true } } },
      rounds: [toolRound("c1", "spawn_subagent", managedStart), textRound("started"), textRound("read it"), textRound("thanks")],
      serverOptions: { childChannelDeps: { spawn, env: { PATH: process.env.PATH ?? "" }, gate: async () => ({ ok: true, config: testConfig({ isolation: "shared" }) }) } },
    });
    const init = await h.initialize();
    const extensions = ((init.result?.["_meta"] as { keryx?: { extensions?: string[] } } | undefined)?.keryx?.extensions ?? []) as string[];
    for (const method of ["_keryx/child_send", "_keryx/child_stop", "_keryx/child_log", "_keryx/child_resume_command", "_keryx/child_wake"]) expect(extensions).toContain(method);
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    expect(JSON.stringify(h.frames)).toContain("started @claude-1 (gated)");
    hold.open();

    type Fleet = { method?: string; params?: { event?: Record<string, unknown> } };
    const idle = (await h.waitFor((f) => {
      const event = (f as Fleet).params?.event;
      return f.method === KERYX_ACP_EXTENSION_METHODS.subagent && event?.["kind"] === "upsert" && event["status"] === "idle";
    })) as Fleet;
    const event = idle.params!.event!;
    expect(event).toMatchObject({ managed: true, name: "claude-1", tier: "gated", parent: "session", branch: null, turns: 1, queued: 0, agentId: "claude-cli" });
    const runId = event["id"] as string;

    // The session is idle, so keryx wakes it for the escalated envelope (§6.3, lane 3C); the operator's next
    // prompt waits for that wake turn to end.
    await h.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.childWake && (f.params as Record<string, unknown> | undefined)?.["finished"] === true);
    const before = h.frames.length;
    await driveTurn(h, sessionId, "anything new?");
    expect(h.frames.length).toBeGreaterThan(before);

    const logId = h.request(KERYX_ACP_EXTENSION_METHODS.childLog, { sessionId, runId, limit: 50 });
    const log = await h.waitFor((f) => f.id === logId);
    expect(Array.isArray(log.result?.["entries"])).toBe(true);
    expect((log.result?.["entries"] as unknown[]).length).toBeGreaterThan(0);

    const sendId = h.request(KERYX_ACP_EXTENSION_METHODS.childSend, { sessionId, runId: "no-such-run", text: "hi" });
    expect((await h.waitFor((f) => f.id === sendId)).result).toMatchObject({ refused: "unknown-child" });

    const stopId = h.request(KERYX_ACP_EXTENSION_METHODS.childStop, { sessionId, runId });
    expect((await h.waitFor((f) => f.id === stopId)).result).toEqual({ state: "stopped" });
    const stopped = await h.waitFor((f) => {
      const e = (f as Fleet).params?.event;
      return f.method === KERYX_ACP_EXTENSION_METHODS.subagent && e?.["status"] === "done" && e["detail"] === "stopped";
    });
    expect(stopped).toBeDefined();
    await h.end();
  }, T);
});
