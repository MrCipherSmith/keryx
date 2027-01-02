// Flow 115 / finding 5: the whole isolation of a subagent rests on invariants
// that were never pinned by a test.
//
// `mode` comes from the MODEL's tool input, and the TUI auto-approves
// `read_only` with no prompt — so the model chooses its own privilege level.
// That is only safe because a child cannot execute shell in ANY mode. Nothing
// asserted that. These tests are the guard: if a future change hands a child
// `shell_exec`, or lets a requested mode widen the tool set, they fail.
//
// Also pins the flow-115 stress finding M3: a child returned 1.5 MB verbatim
// into the parent's history, because nothing capped a child summary.

import { expect, test } from "bun:test";
import { createSpawnSubagentTool } from "./spawn-subagent-tool";
import type {
  NormalizedEvent,
  NormalizedRequest,
  ProviderDescription,
  ProviderPort,
} from "../../provider/types";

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

/** A child provider replaying scripted rounds. */
function childProvider(rounds: Partial<NormalizedEvent>[][], onRequest?: (request: NormalizedRequest) => void): ProviderPort {
  let call = 0;
  return {
    describe: () => DESCRIPTION,
    stream: (request, opts) => {
      onRequest?.(request);
      const events = rounds[call] ?? [{ kind: "text_delta", text: "child done" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of events) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
}

function spawnTool(rounds: Partial<NormalizedEvent>[][], onRequest?: (request: NormalizedRequest) => void) {
  let seq = 0;
  return createSpawnSubagentTool({
    cwd: process.cwd(),
    getParentModel: () => ({ providerId: "anthropic", modelId: "claude-sonnet-5" }),
    makeProvider: () => childProvider(rounds, onRequest),
    getDetectedProviders: () => [{ name: "anthropic" }],
    idSeq: () => `id-${seq++}`,
    clock: () => "2026-07-21T00:00:00.000Z",
  });
}

// --- SECURITY INVARIANT: a child's tool set ---------------------------------
// Without the parent's approval gate: no shell, no further delegation, no SAC
// workspace lifecycle tools (SLATE-19 / AC-32) and no agent bus (specification
// §7.1), in either mode.

for (const mode of ["read_only", "general"] as const) {
  test(`a ${mode} child is offered no shell, spawn, workspace or bus tool`, async () => {
    const offered: string[] = [];
    const tool = spawnTool([], (request) => offered.push(...(request.tools ?? []).map((t) => t.name)));
    await tool.invoke({ task: "inspect the tool set", mode });
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.filter((name) => /^(shell_|spawn_subagent|workspace_|bus_)/.test(name))).toEqual([]);
  });
}

test("the reported mode is the requested mode — the transcript cannot understate privilege", async () => {
  const ro = await spawnTool([]).invoke({ task: "t", mode: "read_only" });
  expect(ro.output).toMatch(/read_only/);
  const gen = await spawnTool([]).invoke({ task: "t", mode: "general" });
  expect(gen.output).toMatch(/general/);
  // An unknown/absent mode falls back to the RESTRICTED one, never the wider one.
  const missing = await spawnTool([]).invoke({ task: "t" });
  expect(missing.output).toMatch(/read_only/);
  const bogus = await spawnTool([]).invoke({ task: "t", mode: "root" });
  expect(bogus.output).toMatch(/read_only/);
});

// --- M3: a child summary is bounded ----------------------------------------

test("a child summary is capped before it reaches the parent's history", async () => {
  const huge = Array.from({ length: 200_000 }, (_, i) => `line ${i * 7919}`).join("\n");
  const tool = spawnTool([[{ kind: "text_delta", text: huge }, { kind: "model_end" }]]);
  const result = await tool.invoke({ task: "flood the parent" });
  expect(result.output.length).toBeLessThan(64_000);
  expect(result.output).toMatch(/truncated/i);
});

test("a normal-sized summary is passed through untouched", async () => {
  const tool = spawnTool([[{ kind: "text_delta", text: "a short factual summary" }, { kind: "model_end" }]]);
  const result = await tool.invoke({ task: "normal" });
  expect(result.output).toMatch(/a short factual summary/);
  expect(result.output).not.toMatch(/truncated/i);
});
