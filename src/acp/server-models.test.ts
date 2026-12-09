// `runAcpServer` in-process, for the flow-288 T14/T15 review findings on
// model selection and slash commands whose evidence is an ORDER between the
// server and a model source it cannot see into:
//
//   1. a model list that never arrives cannot hold `session/new`;
//   4c. `session/cancel` during `/model` leaves the model as it was;
//   5. `session/load` after a restart continues on the recorded model;
//   6. a later switch that fails leaves an earlier successful one in effect;
//   7. a session left on the launch-only list is told once the real list
//      arrives late (T15) — never told when its own list was already
//      complete, never told twice, and never told once the late list fails
//      or the connection has closed.
//
// Every wait is on a frame or on the source being called — never a sleep,
// except the two short fixed waits in section 7 that confirm an update did
// NOT arrive (a negative outcome nothing else can signal).

import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedEvent, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import { createSession, persistHistory, type SessionRestoredFrom } from "../session/store";
import { acpModelChoice, type AcpModelBinding, type AcpModelChoice, type AcpModelSource } from "./models";
import { ACP_PROTOCOL_VERSION } from "./protocol";
import { harness } from "./server-harness.test-helpers";

const description: ProviderDescription = {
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
  descriptor: { providerId: "server-models-test" },
};

/** A provider whose every turn answers "ran on <label>." — the model a turn ran, on the wire. */
function textProvider(label: string): ProviderPort {
  return {
    describe: () => description,
    stream: (_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> =>
      (async function* (): AsyncGenerator<NormalizedEvent> {
        yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: `ran on ${label}.` } as NormalizedEvent;
        yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
      })(),
  };
}

const bindingFor = (choice: AcpModelChoice): AcpModelBinding => ({
  provider: textProvider(choice.modelId),
  providerId: choice.providerId,
  modelId: choice.modelId,
  turnSettings: {},
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Harness = ReturnType<typeof harness>;

async function open(h: Harness, cwd: string): Promise<{ sessionId: string; currentValue: string; values: string[] }> {
  const initId = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
  await h.waitFor((f) => f.id === initId);
  const newId = h.request("session/new", { cwd, mcpServers: [] });
  const reply = await h.waitFor((f) => f.id === newId);
  if (reply.error !== undefined) throw new Error(JSON.stringify(reply.error));
  return { sessionId: String(reply.result?.["sessionId"]), ...modelOf(reply.result?.["configOptions"]) };
}

function modelOf(configOptions: unknown): { currentValue: string; values: string[] } {
  const option = (configOptions as { id: string; currentValue: string; options: { value: string }[] }[]).find(
    (entry) => entry.id === "model",
  );
  if (option === undefined) throw new Error(`no model option: ${JSON.stringify(configOptions)}`);
  return { currentValue: option.currentValue, values: option.options.map((entry) => entry.value) };
}

/** The `configOptions` carried by a `session/update` notification frame (untyped in `Frame`). */
function configOptionsOf(frame: { params?: { update?: unknown } }): unknown {
  return (frame.params?.update as { configOptions?: unknown } | undefined)?.configOptions;
}

/** All `config_option_update` frames sent for `sessionId` so far. */
function configUpdatesFor(h: Harness, sessionId: string): unknown[] {
  return h.frames
    .filter((f) => f.params?.sessionId === sessionId && f.params?.update?.sessionUpdate === "config_option_update")
    .map((f) => configOptionsOf(f));
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function prompt(h: Harness, sessionId: string, text: string): Promise<{ stopReason: unknown; text: string }> {
  const before = h.frames.length;
  const id = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
  const reply = await h.waitFor((f) => f.id === id);
  const said = h.frames
    .slice(before)
    .filter((f) => f.params?.sessionId === sessionId && f.params?.update?.sessionUpdate === "agent_message_chunk")
    .map((f) => f.params?.update?.content?.text ?? "")
    .join("");
  return { stopReason: reply.result?.["stopReason"], text: said };
}

function tempRoot(): string {
  return realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-acp-server-models-")));
}

const LAUNCH = { providerId: "test", modelId: "test-model" };

describe("1 — a model list that never arrives cannot hold session/new", () => {
  test("session/new answers with the launch model once the bound passes, and says so on stderr", async () => {
    const never: AcpModelSource = { choices: () => new Promise(() => {}), bind: async (choice) => bindingFor(choice) };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: never, modelListTimeoutMs: 30 });
    try {
      const opened = await open(h, h.projectDir);
      expect(opened.values).toEqual(["test/test-model"]);
      expect(opened.currentValue).toBe("test/test-model");
      expect(h.stderr.join("\n")).toContain("the model list did not arrive within 30ms");
    } finally {
      await h.end();
    }
  });

  test("a failed list is not cached: the next session asks again and gets it", async () => {
    let failing = true;
    const flaky: AcpModelSource = {
      choices: async () => {
        if (failing) throw new Error("gateway down");
        return [acpModelChoice("test", "test-model"), acpModelChoice("test", "other")];
      },
      bind: async (choice) => bindingFor(choice),
    };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: flaky });
    try {
      const first = await open(h, h.projectDir);
      expect(first.values).toEqual(["test/test-model"]);
      expect(h.stderr.join("\n")).toContain("listing models failed (gateway down)");
      failing = false;
      const newId = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
      const second = await h.waitFor((f) => f.id === newId);
      expect(modelOf(second.result?.["configOptions"]).values).toEqual(["test/test-model", "test/other"]);
    } finally {
      await h.end();
    }
  });
});

describe("6 — overlapping switches", () => {
  test("a later switch that fails leaves the earlier successful one in effect", async () => {
    const pending = new Map<string, { resolve: (value: AcpModelBinding | string) => void }>();
    const called = new Map<string, Promise<void>>();
    const callSignals = new Map<string, () => void>();
    for (const model of ["x", "y"]) {
      called.set(model, new Promise<void>((resolve) => callSignals.set(model, resolve)));
    }
    const source: AcpModelSource = {
      choices: async () => [acpModelChoice("test", "test-model"), acpModelChoice("test", "x"), acpModelChoice("test", "y")],
      bind: (choice) => {
        const d = deferred<AcpModelBinding | string>();
        pending.set(choice.modelId, d);
        callSignals.get(choice.modelId)?.();
        return d.promise;
      },
    };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source });
    try {
      const { sessionId } = await open(h, h.projectDir);
      const toX = h.request("session/set_config_option", { sessionId, configId: "model", value: "test/x" });
      await called.get("x");
      const toY = h.request("session/set_config_option", { sessionId, configId: "model", value: "test/y" });
      await called.get("y");
      pending.get("y")?.resolve("no usable credential");
      const refused = await h.waitFor((f) => f.id === toY);
      expect(refused.error?.message).toContain("cannot switch to test/y: no usable credential");
      pending.get("x")?.resolve(bindingFor(acpModelChoice("test", "x")));
      const applied = await h.waitFor((f) => f.id === toX);
      expect(modelOf(applied.result?.["configOptions"]).currentValue).toBe("test/x");
      expect((await prompt(h, sessionId, "go")).text).toBe("ran on x.");
    } finally {
      await h.end();
    }
  });
});

describe("4c — session/cancel during /model", () => {
  test("answers cancelled, says nothing more, and the switch does not apply", async () => {
    const d = deferred<AcpModelBinding | string>();
    const bindCalled = deferred<void>();
    const source: AcpModelSource = {
      choices: async () => [acpModelChoice("test", "test-model"), acpModelChoice("test", "x")],
      // Finishes building only once the command is cancelled — the order this test is about.
      bind: (choice, signal) => {
        signal?.addEventListener("abort", () => d.resolve(bindingFor(choice)), { once: true });
        bindCalled.resolve();
        return d.promise;
      },
    };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source });
    try {
      const { sessionId } = await open(h, h.projectDir);
      const before = h.frames.length;
      const id = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "/model x" }] });
      await bindCalled.promise;
      h.notify("session/cancel", { sessionId });
      const reply = await h.waitFor((f) => f.id === id);
      expect(reply.result?.["stopReason"]).toBe("cancelled");
      const after = h.frames.slice(before).filter((f) => f.params?.sessionId === sessionId);
      expect(after.map((f) => f.params?.update?.sessionUpdate)).toEqual([]);
      expect((await prompt(h, sessionId, "go")).text).toBe("ran on test-model.");
    } finally {
      await h.end();
    }
  });
});

describe("5 — session/load after a restart", () => {
  const source: AcpModelSource = {
    choices: async () => [acpModelChoice("test", "test-model"), acpModelChoice("test", "x")],
    bind: async (choice) => bindingFor(choice),
  };

  async function sessionThatRanX(dataDir: string, cwd: string): Promise<string> {
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source, dataDir });
    try {
      const { sessionId } = await open(h, cwd);
      const setId = h.request("session/set_config_option", { sessionId, configId: "model", value: "test/x" });
      await h.waitFor((f) => f.id === setId);
      expect((await prompt(h, sessionId, "go")).text).toBe("ran on x.");
      return sessionId;
    } finally {
      await h.end();
    }
  }

  async function load(h: Harness, sessionId: string, cwd: string) {
    const initId = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
    await h.waitFor((f) => f.id === initId);
    const loadId = h.request("session/load", { sessionId, cwd, mcpServers: [] });
    return h.waitFor((f) => f.id === loadId);
  }

  test("continues on the model the session last ran, when it can still run", async () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const sessionId = await sessionThatRanX(dataDir, root);
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source, dataDir });
    try {
      const loaded = await load(h, sessionId, root);
      expect(modelOf(loaded.result?.["configOptions"]).currentValue).toBe("test/x");
      expect((await prompt(h, sessionId, "again")).text).toBe("ran on x.");
    } finally {
      await h.end();
    }
  });

  test("falls back to the launch model, and says why, when the recorded one is not available", async () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const sessionId = await sessionThatRanX(dataDir, root);
    const launchOnly: AcpModelSource = { choices: async () => [acpModelChoice("test", "test-model")], bind: source.bind };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: launchOnly, dataDir });
    try {
      const loaded = await load(h, sessionId, root);
      expect(modelOf(loaded.result?.["configOptions"]).currentValue).toBe("test/test-model");
      const notice = await h.waitFor((f) => (f.params?.update?.content?.text ?? "").includes("last ran test/x"));
      expect(notice.params?.update?.content?.text).toContain("it continues on test/test-model");
    } finally {
      await h.end();
    }
  });

  // Owner decision of 2026-12-09 (hub-session-sync): a session restored from the Hub whose recorded provider or
  // model is not configured on this machine starts on this machine's model and says the original is unavailable.
  test.each([
    ["a provider this machine does not have", "elsewhere", "model-z"],
    ["a model this machine's provider does not offer", "test", "model-z"],
  ])("a session restored from the Hub that last ran %s starts on the launch model, says so, and its turn runs", async (_what, provider, model) => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const restoredFrom: SessionRestoredFrom = {
      hubUrl: "https://hub.example.test", hubSessionId: "hub-session-1", generation: 0, seq: 2,
      originMachineLabel: "origin-machine", originProjectPath: "/work/origin-repo",
      git: { remote: "git.example.test/org/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
      restoredAt: "2026-12-08T12:00:00.000Z", withheldOutputs: 0, notePending: true,
    };
    const lines = [
      { role: "user" as const, content: "List the project files", restored: true as const },
      { role: "assistant" as const, content: "There are two files.", restored: true as const },
    ];
    // As the restore writes it: the origin's provider and model are the session's recorded ones.
    const created = createSession({ cwd: root, dataDir, title: "Restored", restoredFrom, provider, model });
    const sessionId = persistHistory(created, lines, { archive: lines, provider, model }).summary.id;
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source, dataDir });
    try {
      const loaded = await load(h, sessionId, root);
      expect(loaded.error).toBeUndefined();
      expect(modelOf(loaded.result?.["configOptions"]).currentValue).toBe("test/test-model");
      const notice = await h.waitFor((f) => (f.params?.update?.content?.text ?? "").includes(`last ran ${provider}/${model}`));
      expect(notice.params?.update?.content?.text).toContain("it is not among the models keryx can run here");
      expect(notice.params?.update?.content?.text).toContain("it continues on test/test-model");
      const turn = await prompt(h, sessionId, "again");
      expect(turn.stopReason).toBe("end_turn");
      expect(turn.text).toBe("ran on test-model.");
    } finally {
      await h.end();
    }
  });
});

describe("7 — a late model list reaches sessions left on the launch-only one", () => {
  test("a session offered only the launch model is told once, with the full list, when it arrives late", async () => {
    const list = deferred<AcpModelChoice[]>();
    const source: AcpModelSource = { choices: () => list.promise, bind: async (choice) => bindingFor(choice) };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source, modelListTimeoutMs: 20 });
    try {
      const opened = await open(h, h.projectDir);
      expect(opened.values).toEqual(["test/test-model"]);
      list.resolve([acpModelChoice("test", "test-model"), acpModelChoice("test", "x")]);
      const update = await h.waitFor(
        (f) => f.params?.sessionId === opened.sessionId && f.params?.update?.sessionUpdate === "config_option_update",
      );
      const told = modelOf(configOptionsOf(update));
      expect(told.values).toEqual(["test/test-model", "test/x"]);
      // Told, not switched: the session's current model is unchanged.
      expect(told.currentValue).toBe("test/test-model");
      // Told exactly once — no second config_option_update follows.
      await settle(20);
      expect(configUpdatesFor(h, opened.sessionId)).toHaveLength(1);
    } finally {
      await h.end();
    }
  });

  test("a session that already got the complete list is never told again", async () => {
    const source: AcpModelSource = {
      choices: async () => [acpModelChoice("test", "test-model"), acpModelChoice("test", "x")],
      bind: async (choice) => bindingFor(choice),
    };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source });
    try {
      const opened = await open(h, h.projectDir);
      expect(opened.values).toEqual(["test/test-model", "test/x"]);
      await settle(20);
      expect(configUpdatesFor(h, opened.sessionId)).toHaveLength(0);
    } finally {
      await h.end();
    }
  });

  test("a late list that fails sends nothing", async () => {
    const list = deferred<AcpModelChoice[]>();
    const source: AcpModelSource = { choices: () => list.promise, bind: async (choice) => bindingFor(choice) };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source, modelListTimeoutMs: 20 });
    try {
      const opened = await open(h, h.projectDir);
      expect(opened.values).toEqual(["test/test-model"]);
      list.reject(new Error("gateway down"));
      await settle(20);
      expect(configUpdatesFor(h, opened.sessionId)).toHaveLength(0);
    } finally {
      await h.end();
    }
  });

  test("no update once the connection has closed", async () => {
    const list = deferred<AcpModelChoice[]>();
    const source: AcpModelSource = { choices: () => list.promise, bind: async (choice) => bindingFor(choice) };
    const h = harness({ ...LAUNCH, provider: textProvider("test-model"), models: source, modelListTimeoutMs: 20 });
    const opened = await open(h, h.projectDir);
    expect(opened.values).toEqual(["test/test-model"]);
    await h.end();
    list.resolve([acpModelChoice("test", "test-model"), acpModelChoice("test", "x")]);
    await settle(20);
    expect(configUpdatesFor(h, opened.sessionId)).toHaveLength(0);
  });
});

test("the default editor profile keeps its model contract when reasoning changes", async () => {
  const h = harness({ ...LAUNCH, provider: textProvider("test-model"), turnSettings: { reasoningEffort: "medium" } });
  try {
    const { sessionId } = await open(h, h.projectDir);
    const opened = h.frames.find(frame => frame.result?.["sessionId"] === sessionId);
    expect(opened?.result?.["configOptions"]).toEqual([{
      id: "model", type: "select", category: "model", currentValue: "test/test-model", name: "Model",
      description: expect.any(String), options: [{ value: "test/test-model", name: "test-model", description: "test" }],
    }]);
    expect((await prompt(h, sessionId, "/reasoning high")).text).toContain("Reasoning effort: high");
    expect(configUpdatesFor(h, sessionId)).toEqual([]);
    expect(h.frames.some(frame => frame.params?.update?.sessionUpdate === "session_info_update")).toBe(false);
  } finally {
    await h.end();
  }
});
