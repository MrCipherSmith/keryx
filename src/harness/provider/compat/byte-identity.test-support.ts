// Flow 563 (ADR-0001 P4): the providers whose requests this step must not change, each run through one tool
// loop. `fixtures/p4-byte-identity.json` holds what commit 503a1f4cd (before the step) sent and yielded.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { OPENAI_COMPAT_PROVIDERS } from "../../../lib/provider-registry";
import { makeProvider } from "../make-provider";
import { chatStream, runToolLoop, toolCallDelta, type LoopRun } from "./replay-loop.test-support";

interface ByteIdentityCase {
  readonly name: string;
  readonly provider: string;
  readonly model: string;
  readonly streams: readonly string[];
}

const FIELD_ROUNDS = [
  chatStream([{ reasoning_content: "First " }, { reasoning_content: "thought.\n" }, { content: "Looking." }, toolCallDelta("call_1")], "tool_calls"),
  chatStream([toolCallDelta("call_2")], "tool_calls"),
  chatStream([{ reasoning_content: "Last thought." }, { content: "All read." }]),
];

const MINIMAX_ROUNDS = [
  chatStream(
    [
      { reasoning_details: [{ type: "reasoning.text", id: "r1", format: "MiniMax-response-v1", index: 0, text: "First " }] },
      { reasoning_details: [{ type: "reasoning.text", id: "r1", format: "MiniMax-response-v1", index: 0, text: "thought.", signature: "late" }] },
      { content: "</think>" },
      { content: "Looking." },
      toolCallDelta("call_1"),
    ],
    "tool_calls",
  ),
  chatStream([{ reasoning_content: "beside", reasoning_details: [{ index: 0, text: "beside" }] }, toolCallDelta("call_2")], "tool_calls"),
  chatStream([{ content: "<think>inline</think>All read." }]),
];

export const BYTE_IDENTITY_CASES: readonly ByteIdentityCase[] = [
  { name: "deepseek", provider: "deepseek", model: "deepseek-v4-pro", streams: FIELD_ROUNDS },
  { name: "deepseek, a model no row names", provider: "deepseek", model: "deepseek-chat", streams: FIELD_ROUNDS },
  { name: "minimax", provider: "p4-minimax", model: "MiniMax-M4", streams: MINIMAX_ROUNDS },
  { name: "grok", provider: "grok", model: "grok-4.7", streams: FIELD_ROUNDS },
  { name: "groq", provider: "groq", model: "openai/gpt-oss-120b", streams: FIELD_ROUNDS },
  { name: "custom without a profile", provider: "p4-custom", model: "m", streams: FIELD_ROUNDS },
  { name: "custom with an explicit deepseek config", provider: "p4-explicit-deepseek", model: "m", streams: FIELD_ROUNDS },
  { name: "custom with an explicit minimax config", provider: "p4-explicit-minimax", model: "m", streams: MINIMAX_ROUNDS },
];

const custom = (name: string, baseUrl: string, reasoning?: Record<string, unknown>): Record<string, unknown> => ({
  name,
  label: name,
  baseUrl,
  requiresApiKey: false,
  models: ["m"],
  ...(reasoning === undefined ? {} : { reasoning }),
});

/** Writes the custom providers the cases name into `configDir`. */
export function writeByteIdentityProviders(configDir: string): void {
  const providers = {
    "p4-minimax": custom("p4-minimax", "https://api.minimax.io"),
    "p4-custom": custom("p4-custom", "https://gateway.example.com"),
    "p4-explicit-deepseek": custom("p4-explicit-deepseek", "https://gateway.example.com", { format: "field", replay: "deepseek" }),
    "p4-explicit-minimax": custom("p4-explicit-minimax", "https://gateway.example.com", { format: "inline-tags", replay: "minimax", requestParams: { top_k: 3 } }),
  };
  writeFileSync(path.join(configDir, "llm-providers.json"), JSON.stringify({ schemaVersion: 1, providers }));
}

/** A fixture key for every built-in provider, so `makeProvider` never falls back to the offline one. */
export function fixtureKeys(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const provider of OPENAI_COMPAT_PROVIDERS) if (provider.envKey !== undefined) env[provider.envKey] = "fixture-key";
  return env;
}

export function byteIdentityRun(c: ByteIdentityCase, configDir: string): Promise<LoopRun> {
  return runToolLoop((fetchImpl) => makeProvider(c.provider, c.model, { fetch: fetchImpl, env: fixtureKeys(), configDir }), c.provider, c.model, c.streams);
}
