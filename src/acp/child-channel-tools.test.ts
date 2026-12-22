// The parent agent's tools of the external child channel (keryx-external-child-channel
// specification §5.2–§5.5), as the model calls them: what a refusal looks like in a
// tool result, how `child_wait` bounds its timeout and marks what it returns, and
// which clients are offered the tools at all. The channel's own behaviour is in
// `child-channel.test.ts`; here the tool layer over it is driven directly, and the
// roster through an in-process `keryx acp --profile shell` connection. No vendor
// CLI is started.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeFileSync } from "node:fs";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import { CHILD_MESSAGE_BANNER, type ChildChannel, type Refused, type WaitResult } from "./child-channel";
import { BRIEF, claudeSessionOf, claudeTurn, harness, report, scriptedSpawn, testConfig } from "./child-channel.test-helpers";
import { CHILD_WAIT_DEFAULT_SEC, childChannelTools } from "./child-channel-tools";
import { loadAcpFixtureProvider } from "./fixture-provider";
import { driveTurn, shellHarness, textRound, type Round } from "./shell-profile.test-helpers";

const T = 60_000;
const TOOL_NAMES = ["child_list", "child_send", "child_wait", "child_stop"];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-child-tools-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function toolsOver(channel: ChildChannel, maxWaitMs = 600_000): Map<string, InteractiveTool> {
  return new Map(childChannelTools(() => channel, () => maxWaitMs).map((tool) => [tool.definition.name, tool]));
}

/** A channel that answers every `wait` with `result` and records what it was asked. */
function waitRecorder(result: WaitResult | Refused): { channel: ChildChannel; waits: { of: readonly string[] | undefined; timeoutMs: number; signal: AbortSignal | undefined }[] } {
  const waits: { of: readonly string[] | undefined; timeoutMs: number; signal: AbortSignal | undefined }[] = [];
  const channel = {
    wait: async (of: readonly string[] | undefined, timeoutMs: number, signal?: AbortSignal) => {
      waits.push({ of, timeoutMs, signal });
      return result;
    },
  } as unknown as ChildChannel;
  return { channel, waits };
}

const refusalOf = (result: InteractiveToolResult): { refused?: string; message?: string; errors?: string[] } =>
  JSON.parse(result.output) as { refused?: string; message?: string; errors?: string[] };

describe("the parent tools of the child channel (§5.2–§5.5)", () => {
  test("the four tools are child_list, child_send, child_wait and child_stop, with the risks the approval gate reads", () => {
    const tools = childChannelTools(() => ({}) as ChildChannel, () => 1);
    expect(tools.map((t) => t.definition.name)).toEqual(TOOL_NAMES);
    expect(Object.fromEntries(tools.map((t) => [t.definition.name, t.definition.risk]))).toEqual({
      child_list: "read",
      child_send: "write",
      child_wait: "read",
      child_stop: "write",
    });
  });

  test("AC7 a refusal of child_send, child_stop and child_wait is an error result that carries the refusal's name and message", async () => {
    const root = await tempDir();
    const h = harness(root, { spawn: scriptedSpawn(() => ({})) });
    const tools = toolsOver(h.channel);
    const message = { contract_version: "1.0.0", kind: "continue", body: "go on" };

    const sent = await tools.get("child_send")!.invoke({ to: "@nobody-9", message });
    expect(sent.isError).toBe(true);
    expect(refusalOf(sent)).toEqual({ refused: "unknown-child", message: "unknown-child: no child @nobody-9 in this session" });

    const stopped = await tools.get("child_stop")!.invoke({ to: "@nobody-9" });
    expect(stopped.isError).toBe(true);
    expect(refusalOf(stopped)).toEqual({ refused: "unknown-child", message: "unknown-child: no child @nobody-9 in this session" });

    const waited = await tools.get("child_wait")!.invoke({ of: ["@nobody-9"] });
    expect(waited.isError).toBe(true);
    expect(waited.untrusted).toBeUndefined();
    expect(refusalOf(waited)).toEqual({ refused: "unknown-child", message: "unknown-child: no child @nobody-9 in this session" });
  }, T);

  test("AC7 a refusal with validation errors lists them; a call without `to` is refused as an unknown child, never thrown", async () => {
    const invalid: Refused = { refused: "invalid-message", message: "invalid-message: the message does not validate", errors: ["/kind: must be one of the allowed values"] };
    const channel = { send: async () => invalid } as unknown as ChildChannel;
    const result = await toolsOver(channel).get("child_send")!.invoke({ to: "@claude-1", message: { kind: "nope" } });
    expect(result.isError).toBe(true);
    expect(refusalOf(result)).toEqual({ refused: "invalid-message", message: invalid.message, errors: ["/kind: must be one of the allowed values"] });

    const root = await tempDir();
    const real = toolsOver(harness(root, { spawn: scriptedSpawn(() => ({})) }).channel);
    const noTarget = await real.get("child_send")!.invoke({ message: {} });
    expect(noTarget.isError).toBe(true);
    expect(refusalOf(noTarget).refused).toBe("unknown-child");
  }, T);

  test("AC4 child_list answers with the channel's list as JSON, and is not an error when there is no child", async () => {
    const root = await tempDir();
    const result = await toolsOver(harness(root, { spawn: scriptedSpawn(() => ({})) }).channel).get("child_list")!.invoke({});
    expect(result).toEqual({ output: JSON.stringify({ children: [] }), isError: false });
  }, T);

  test("AC11 child_wait uses its default timeout when none is given, and passes the awaited names and the turn's signal on", async () => {
    const { channel, waits } = waitRecorder({ stopped: true });
    const wait = toolsOver(channel).get("child_wait")!;
    const controller = new AbortController();
    await wait.invoke({}, { signal: controller.signal });
    await wait.invoke({ of: ["@claude-1", 7, "@agy-2"], timeoutSec: 0 });
    await wait.invoke({ timeoutSec: "soon" });
    expect(waits.map((w) => w.timeoutMs)).toEqual([CHILD_WAIT_DEFAULT_SEC * 1000, CHILD_WAIT_DEFAULT_SEC * 1000, CHILD_WAIT_DEFAULT_SEC * 1000]);
    expect(waits[0]!.of).toBeUndefined();
    expect(waits[0]!.signal).toBe(controller.signal);
    expect(waits[1]!.of).toEqual(["@claude-1", "@agy-2"]);
  });

  test("AC11 child_wait clamps a longer timeout, and its own default, to the configured maximum", async () => {
    const { channel, waits } = waitRecorder({ stopped: true });
    const wait = toolsOver(channel, 45_000).get("child_wait")!;
    await wait.invoke({ timeoutSec: 3600 });
    await wait.invoke({});
    await wait.invoke({ timeoutSec: 10 });
    expect(waits.map((w) => w.timeoutMs)).toEqual([45_000, 45_000, 10_000]);
  });

  test("AC11 child_wait marks the children's messages untrusted, and nothing else it returns", async () => {
    const text = `${CHILD_MESSAGE_BANNER}\n<child-message name="claude-1" kind="turn" turn="1" status="DONE" reasons="final">\n{}\n</child-message>`;
    const messages = await toolsOver(waitRecorder({ text, names: ["claude-1"], origin: "session" }).channel).get("child_wait")!.invoke({});
    expect(messages).toEqual({ output: text, isError: false, untrusted: true });

    const timedOut = await toolsOver(waitRecorder({ timedOut: true, children: [] }).channel).get("child_wait")!.invoke({});
    expect(timedOut).toEqual({ output: JSON.stringify({ timedOut: true, children: [] }), isError: false });
    const nothing = await toolsOver(waitRecorder({ nothingToWaitFor: true, children: [] }).channel).get("child_wait")!.invoke({});
    expect(nothing.untrusted).toBeUndefined();
    expect(nothing.isError).toBe(false);
  });

  test("AC11 child_wait over a real channel returns the child's envelope as untrusted text", async () => {
    const root = await tempDir();
    const spawn = scriptedSpawn((call) => claudeTurn(claudeSessionOf(call.argv) ?? "s", JSON.stringify(report("DONE"))));
    const h = harness(root, { spawn, config: testConfig({ isolation: "shared" }) });
    const started = await h.channel.start({ runtime: { kind: "external", agent: "claude", managed: true }, brief: BRIEF, workerId: "run-tools-1", workOrigin: "session" });
    expect(started.ok).toBe(true);
    const result = await toolsOver(h.channel).get("child_wait")!.invoke({ of: ["@claude-1"], timeoutSec: 30 });
    expect(result.isError).toBe(false);
    expect(result.untrusted).toBe(true);
    expect(result.output.startsWith(CHILD_MESSAGE_BANNER)).toBe(true);
    expect(result.output).toContain('<child-message name="claude-1"');
    await h.channel.settled();
  }, T);

  test("child_stop passes a trimmed reason on, and leaves an empty one to the channel's own default", async () => {
    const stops: { to: string; reason: string | undefined }[] = [];
    const channel = {
      stop: async (to: string, reason?: string) => {
        stops.push({ to, reason });
        return { state: "stopped" };
      },
    } as unknown as ChildChannel;
    const stop = toolsOver(channel).get("child_stop")!;
    expect(await stop.invoke({ to: "@claude-1", reason: "  wrong branch  " })).toEqual({ output: JSON.stringify({ state: "stopped" }), isError: false });
    await stop.invoke({ to: "@claude-1", reason: "   " });
    expect(stops).toEqual([
      { to: "@claude-1", reason: "wrong branch" },
      { to: "@claude-1", reason: undefined },
    ]);
  });
});

/** The fixture provider over `rounds`, with every request it was sent. */
function capturingProvider(rounds: readonly Round[]): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const file = path.join(tmpdir(), `keryx-child-tools-fixture-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ turns: rounds }), "utf8");
  const base = loadAcpFixtureProvider(file);
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    provider: {
      describe: () => base.describe(),
      stream: (request, opts) => {
        requests.push(request);
        return base.stream(request, opts);
      },
    },
  };
}

describe("the child tools in a keryx acp shell-profile session's roster (§5, §7.1)", () => {
  async function offered(clientCapabilities: Record<string, unknown>): Promise<string[]> {
    const { provider, requests } = capturingProvider([textRound("hello")]);
    const h = shellHarness({ storedMode: "trust", clientCapabilities, serverOptions: { provider } });
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "hi");
    await h.end();
    expect(requests.length).toBeGreaterThan(0);
    return (requests[0]!.tools ?? []).map((tool) => tool.name);
  }

  test("AC23 a client that declared managedChildren is offered child_list, child_send, child_wait and child_stop", async () => {
    const names = await offered({ _meta: { keryx: { managedChildren: true } } });
    for (const name of TOOL_NAMES) expect(names).toContain(name);
    expect(names).toContain("spawn_subagent");
  }, T);

  test("AC23 a client that did not declare managedChildren is offered none of the child tools", async () => {
    for (const capabilities of [{}, { _meta: { keryx: { managedChildren: false } } }]) {
      const names = await offered(capabilities);
      for (const name of TOOL_NAMES) expect(names).not.toContain(name);
      expect(names).toContain("spawn_subagent");
    }
  }, T);
});
