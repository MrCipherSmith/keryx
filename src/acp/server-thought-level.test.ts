// `runAcpServer` in-process: the `thought_level` session config option (ADR-0001 model profiles, P3). It lists `off`
// and the levels the session's model accepts, names the level the next turn sends, is the same store as
// `/reasoning <level>`, follows a model switch (clamped), and is not published for a model with no known levels.
//
// The models are picked for their curated rows: `anthropic/claude-opus-5` accepts low..max, `anthropic/claude-opus-4-6`
// has no `xhigh` (clamped to `high`), `test/test-model` has no known levels. Each test reads the profile store from an
// empty temp dir, so the operator's own `model-profiles.json` cannot change what a test sees.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import type { ReasoningEffortLevel } from "../lib/reasoning-effort";
import type { NormalizedEvent, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import { acpModelChoice, type AcpModelChoice, type AcpModelSource } from "./models";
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
  descriptor: { providerId: "server-thought-level-test" },
};

function textProvider(): ProviderPort {
  return {
    describe: () => description,
    stream: (_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> =>
      (async function* (): AsyncGenerator<NormalizedEvent> {
        yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "ok." } as NormalizedEvent;
        yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
      })(),
  };
}

const OPUS_5 = acpModelChoice("anthropic", "claude-opus-5");
const OPUS_4_6 = acpModelChoice("anthropic", "claude-opus-4-6");
const UNKNOWN = acpModelChoice("test", "test-model");

const source: AcpModelSource = {
  choices: async () => [OPUS_5, OPUS_4_6, UNKNOWN],
  bind: async (choice: AcpModelChoice) => ({ provider: textProvider(), providerId: choice.providerId, modelId: choice.modelId, turnSettings: {} }),
};

interface Option {
  id: string;
  category?: string;
  type: string;
  currentValue: string;
  options: { value: string; name: string }[];
}

type Harness = ReturnType<typeof harness>;

const tempConfigDir = (): string => realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-acp-thought-level-")));

function start(launch: AcpModelChoice = OPUS_5, extra: Partial<Parameters<typeof harness>[0]> = {}): Harness {
  return harness({ providerId: launch.providerId, modelId: launch.modelId, provider: textProvider(), models: source, shellConfigDir: tempConfigDir(), ...extra });
}

/** A saver like the CLI's: records each level and answers it as the saved tier. */
function saver(): { saved: ReasoningEffortLevel[]; rememberReasoningEffort: (level: ReasoningEffortLevel) => { reasoningEffort: ReasoningEffortLevel; reasoningEffortSource: "global" } } {
  const saved: ReasoningEffortLevel[] = [];
  return { saved, rememberReasoningEffort: (level) => { saved.push(level); return { reasoningEffort: level, reasoningEffortSource: "global" }; } };
}

const initialized = new WeakSet<Harness>();
async function open(h: Harness): Promise<{ sessionId: string; options: Option[] }> {
  if (!initialized.has(h)) {
    initialized.add(h);
    const initId = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
    await h.waitFor((f) => f.id === initId);
  }
  const newId = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
  const reply = await h.waitFor((f) => f.id === newId);
  if (reply.error !== undefined) throw new Error(JSON.stringify(reply.error));
  return { sessionId: String(reply.result?.["sessionId"]), options: reply.result?.["configOptions"] as Option[] };
}

async function setOption(h: Harness, sessionId: string, configId: string, value: string): Promise<{ options?: Option[]; error?: { code: number; message: string } }> {
  const id = h.request("session/set_config_option", { sessionId, configId, value });
  const reply = await h.waitFor((f) => f.id === id);
  return reply.error !== undefined ? { error: reply.error } : { options: reply.result?.["configOptions"] as Option[] };
}

async function say(h: Harness, sessionId: string, text: string): Promise<string> {
  const before = h.frames.length;
  const id = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
  await h.waitFor((f) => f.id === id);
  return h.frames
    .slice(before)
    .filter((f) => f.params?.sessionId === sessionId && f.params?.update?.sessionUpdate === "agent_message_chunk")
    .map((f) => f.params?.update?.content?.text ?? "")
    .join("");
}

const thoughtLevel = (options: Option[] | undefined): Option | undefined => options?.find((option) => option.category === "thought_level");
const values = (option: Option | undefined): string[] | undefined => option?.options.map((entry) => entry.value);

describe("the thought_level config option", () => {
  test("session/new publishes it next to the model option: off first, then the model's levels, current = the level sent", async () => {
    const h = start();
    try {
      const { options } = await open(h);
      expect(options.map((option) => option.category)).toEqual(["model", "thought_level"]);
      const option = thoughtLevel(options);
      expect(option?.id).toBe("thought_level");
      expect(option?.type).toBe("select");
      expect(values(option)).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
      expect(option?.currentValue).toBe("off");
    } finally {
      await h.end();
    }
  });

  test("a model with unknown levels gets no thought_level option", async () => {
    const h = start(UNKNOWN);
    try {
      const { options } = await open(h);
      expect(options.map((option) => option.id)).toEqual(["model"]);
    } finally {
      await h.end();
    }
  });

  test("set_config_option is /reasoning <level>: the same session level, shown by /reasoning, from the next turn", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      const set = await setOption(h, sessionId, "thought_level", "high");
      expect(set.error).toBeUndefined();
      expect(thoughtLevel(set.options)?.currentValue).toBe("high");
      // The complete list, as the spec asks: the model option is still there.
      expect(set.options?.map((option) => option.id)).toEqual(["model", "thought_level"]);
      expect(await say(h, sessionId, "/reasoning")).toContain("Reasoning effort: high (set for this session)");
    } finally {
      await h.end();
    }
  });

  test("a level /reasoning takes but the model does not offer is stored as asked and shown as the level the model gets", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      const set = await setOption(h, sessionId, "thought_level", "minimal");
      expect(thoughtLevel(set.options)?.currentValue).toBe("low");
      expect(await say(h, sessionId, "/reasoning")).toContain("Reasoning effort: minimal (set for this session)");
    } finally {
      await h.end();
    }
  });

  test("a value that is no reasoning level is refused with the levels, and nothing changes", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      const set = await setOption(h, sessionId, "thought_level", "turbo");
      expect(set.error?.code).toBe(-32602);
      expect(set.error?.message).toContain('unknown reasoning effort "turbo"');
      expect(await say(h, sessionId, "/reasoning")).not.toContain("set for this session");
    } finally {
      await h.end();
    }
  });

  test("/reasoning <level> pushes a config_option_update with the new current value", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      await say(h, sessionId, "/reasoning medium");
      const updates = h.frames.filter((f) => f.params?.sessionId === sessionId && f.params?.update?.sessionUpdate === "config_option_update");
      const last = updates.at(-1)?.params?.update as { configOptions?: Option[] } | undefined;
      expect(thoughtLevel(last?.configOptions)?.currentValue).toBe("medium");
      // Resent with the choices the session already had: the model list is intact.
      expect(values(last?.configOptions?.find((option) => option.id === "model"))).toEqual([OPUS_5.value, OPUS_4_6.value, UNKNOWN.value]);
    } finally {
      await h.end();
    }
  });

  test("a model switch rebuilds the levels and clamps a stored level the new model does not accept", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      await setOption(h, sessionId, "thought_level", "xhigh");
      const switched = await setOption(h, sessionId, "model", OPUS_4_6.value);
      const option = thoughtLevel(switched.options);
      expect(values(option)).toEqual(["off", "low", "medium", "high", "max"]);
      expect(option?.currentValue).toBe("high");
      // The stored level itself was clamped, so switching back does not bring xhigh back.
      expect(await say(h, sessionId, "/reasoning")).toContain("Reasoning effort: high (set for this session)");
      const back = await setOption(h, sessionId, "model", OPUS_5.value);
      expect(thoughtLevel(back.options)?.currentValue).toBe("high");
    } finally {
      await h.end();
    }
  });

  test("/model to a model with unknown levels drops the option in its config_option_update; the level is kept", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      await setOption(h, sessionId, "thought_level", "max");
      await say(h, sessionId, `/model ${UNKNOWN.value}`);
      const updates = h.frames.filter((f) => f.params?.sessionId === sessionId && f.params?.update?.sessionUpdate === "config_option_update");
      const last = updates.at(-1)?.params?.update as { configOptions?: Option[] } | undefined;
      expect(last?.configOptions?.map((option) => option.id)).toEqual(["model"]);
      expect(await say(h, sessionId, "/reasoning")).toContain("Reasoning effort: max (set for this session)");
    } finally {
      await h.end();
    }
  });

  test("an unknown config id names both options", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      const set = await setOption(h, sessionId, "mood", "calm");
      expect(set.error?.message).toContain('its options are "model" and "thought_level"');
    } finally {
      await h.end();
    }
  });
});

describe("the level is remembered like the terminal's /reasoning", () => {
  test("set_config_option saves it; a session opened afterwards starts from it, one already open keeps its own", async () => {
    const save = saver();
    const h = start(OPUS_5, { rememberReasoningEffort: save.rememberReasoningEffort });
    try {
      const first = await open(h);
      const before = await open(h);
      const set = await setOption(h, first.sessionId, "thought_level", "high");
      expect(thoughtLevel(set.options)?.currentValue).toBe("high");
      expect(save.saved).toEqual(["high"]);
      const later = await open(h);
      expect(thoughtLevel(later.options)?.currentValue).toBe("high");
      expect(await say(h, later.sessionId, "/reasoning")).toContain("Reasoning effort: high (keryx shell's saved setting");
      expect(await say(h, before.sessionId, "/reasoning")).toContain("Reasoning effort: off");
    } finally {
      await h.end();
    }
  });

  test("/reasoning <level> saves it too and says so", async () => {
    const save = saver();
    const h = start(OPUS_5, { rememberReasoningEffort: save.rememberReasoningEffort });
    try {
      const { sessionId } = await open(h);
      expect(await say(h, sessionId, "/reasoning medium")).toContain("Reasoning effort: medium, from the next turn (saved for new sessions).");
      expect(save.saved).toEqual(["medium"]);
    } finally {
      await h.end();
    }
  });

  test("a model with its own default effort: both paths say that default applies again after a restart", async () => {
    const configDir = tempConfigDir();
    await setModelCapabilityField("anthropic", "claude-opus-5", { path: "reasoning.defaultEffort", value: "low" }, configDir);
    const save = saver();
    const h = start(OPUS_5, { rememberReasoningEffort: save.rememberReasoningEffort, shellConfigDir: configDir });
    try {
      const { sessionId } = await open(h);
      const before = h.frames.length;
      await setOption(h, sessionId, "thought_level", "high");
      const notes = h.frames
        .slice(before)
        .filter((f) => f.params?.sessionId === sessionId && f.params?.update?.sessionUpdate === "agent_message_chunk")
        .map((f) => f.params?.update?.content?.text ?? "");
      expect(notes).toEqual(["keryx: reasoning effort high saved as the global default; after a restart this model's own default (low) applies.\n"]);
      expect(await say(h, sessionId, "/reasoning max")).toContain("after a restart this model's own default (low) applies");
    } finally {
      await h.end();
    }
  });

  test("a save that fails is logged and the level stays this session's", async () => {
    const h = start(OPUS_5, { rememberReasoningEffort: () => { throw new Error("config locked"); } });
    try {
      const { sessionId } = await open(h);
      expect(await say(h, sessionId, "/reasoning high")).toContain("(this session only)");
      expect(h.stderr.join("\n")).toContain("could not save reasoning effort high as the default (config locked)");
      const later = await open(h);
      expect(thoughtLevel(later.options)?.currentValue).toBe("off");
    } finally {
      await h.end();
    }
  });

  test("with no saver the level is the session's only", async () => {
    const h = start();
    try {
      const { sessionId } = await open(h);
      expect(await say(h, sessionId, "/reasoning high")).toContain("(this session only)");
      const later = await open(h);
      expect(thoughtLevel(later.options)?.currentValue).toBe("off");
    } finally {
      await h.end();
    }
  });
});
