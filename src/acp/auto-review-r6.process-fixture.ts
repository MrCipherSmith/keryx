// Offline child process for auto-review-r6.process.test.ts. No CLI or external provider.
import { writeSync } from "node:fs";
import { createInterface } from "node:readline";

import type { ProviderPort } from "../harness/provider/types";
import { SESSION_LEASE_STALE_MS } from "../session/lease";
import { runAcpServer } from "./server";
import { buildAcpShellSessionTools } from "./shell-roster";

const [phase, dataDir, storeRoot] = process.argv.slice(2);
const home = process.env.HOME;
if (!phase || !dataDir || !storeRoot || !home || process.env.KERYX_R6_TEST !== "1") throw new Error("Expected isolated R6 test process");
const ref = ".metaproject/reviews/r6-fixture/raw/review-logic-w1.txt";
const signalEvent = (event: string) => writeSync(1, `${JSON.stringify({ event, pid: process.pid })}\n`);
const park = (event: string) => {
  signalEvent(event);
  // Only the test parent kills this process. Pin the atomic-write boundary without a timer.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
const describe: ProviderPort["describe"] = () => ({
  descriptor: { providerId: "ollama" },
  capabilities: { streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false,
    reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false },
});
let parentCalls = 0;
const provider: ProviderPort = {
  describe,
  async *stream(_request, { attemptId }) {
    let sequence = 0;
    const stamp = () => ({ attemptId, sequence: sequence++ });
    const n = parentCalls++;
    signalEvent("parent-request");
    const setup = !["recover", "overlap"].includes(phase) && n === 0;
    const dispatch = !setup && (phase === "recover" ? n < 2 : phase === "overlap" ? n === 0 : n === 1);
    if (dispatch) {
      const file = phase === "recover" && n === 1 ? ref.replace("w1", "w2") : ref;
      yield { ...stamp(), kind: "tool_call_start", toolCallId: `fixture-${n}`, toolName: "spawn_subagent" };
      yield { ...stamp(), kind: "tool_call_end", toolCallId: `fixture-${n}`, input: JSON.stringify({
        task: "Inspect this test assignment.", mode: "read_only", save_result_to: file,
      }) };
    } else yield { ...stamp(), kind: "text_delta", text: setup ? "Fixture setup." : "Fixture settled." };
    yield { ...stamp(), kind: "usage_update", usage: { inputTokens: 10, outputTokens: 5 } };
    yield { ...stamp(), kind: "model_end" };
  },
};
const reviewer: ProviderPort = {
  describe,
  async *stream(_request, { signal, attemptId }) {
    let sequence = 0;
    const stamp = () => ({ attemptId, sequence: sequence++ });
    signalEvent("child-request");
    if (["intent", "stop", "pause"].includes(phase)) {
      if (signal && !signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      if (signal?.aborted) signalEvent("child-aborted");
      return;
    }
    yield { ...stamp(), kind: "text_delta", text: `Result from ${phase}.` };
    yield { ...stamp(), kind: "usage_update", usage: { inputTokens: 11, outputTokens: 7 } };
    yield { ...stamp(), kind: "model_end" };
  },
};

await runAcpServer({
  input: (async function* () {
    for await (const line of createInterface({ input: process.stdin })) {
      if (line === "fixture:advance-past-session-lease") {
        const now = Date.now;
        Date.now = () => now() + SESSION_LEASE_STALE_MS + 1;
        signalEvent("clock-advanced");
      } else yield `${line}\n`;
    }
  })(),
  write: chunk => { writeSync(1, chunk); },
  logError: message => process.stderr.write(`${message}\n`),
  profile: "shell", providerId: "ollama", modelId: "fixture", provider,
  makeProvider: () => reviewer, dataDir, hooksEnv: { KERYX_HOOKS: "off" },
  shellConfigDir: home,
  permissionModeDefault: () => "trust",
  keryxMcp: { configured: () => false, start: () => undefined },
  automaticReviewContinuation: { storeRoot, verifyTarget: async () => true },
  buildShellRoster: input => buildAcpShellSessionTools(input).filter(tool => tool.definition.name === "spawn_subagent").map(tool => ({
    ...tool,
    invoke(args, ctx) {
      const begin = ctx?.beginAutoReviewAssignment;
      if (!begin) return tool.invoke(args, ctx);
      return tool.invoke(args, { ...ctx, beginAutoReviewAssignment: async (...parameters) => {
        const assignment = await begin(...parameters);
        return {
          settled() {
            if ("settled" in assignment && typeof assignment.settled === "function") assignment.settled();
          },
          beforeWrite(text, final) {
            assignment.beforeWrite(text, final);
            if (phase === "before-result") park(phase);
          },
          committed(final) {
            if (phase === "before-confirmation") park(phase);
            assignment.committed(final);
            if (phase === "after-confirmation") park(phase);
          },
        };
      } });
    },
  })),
});
