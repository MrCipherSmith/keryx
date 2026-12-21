// Flow 563 (ADR-0001 P4): merging streamed `reasoning_details` fragments, and which reasoning rule a
// provider's config and a model's profile give. What goes on the wire is in
// `openai-compat-model-profile.test.ts`.
import { describe, expect, test } from "bun:test";
import type { PartialCapabilities } from "../../routing/model-capability";
import { resolveModelCapability } from "../../routing/model-capability-resolve";
import { mergeReasoningDetail, resolveCompatReasoning } from "./reasoning-replay";

type Detail = Record<string, unknown>;

function merged(...fragments: Detail[]): Detail[] {
  const blocks: Detail[] = [];
  for (const fragment of fragments) mergeReasoningDetail(blocks, fragment);
  return blocks;
}

describe("mergeReasoningDetail", () => {
  test("a block that arrives whole is kept as it came: every key, every null, in order", () => {
    const whole = { type: "reasoning.text", text: "Think.", signature: null, id: null, format: "anthropic-claude-v1", index: 0, extra: { a: [1] } };
    expect(JSON.stringify(merged(whole))).toBe(JSON.stringify([whole]));
  });

  test("text, signature and format that arrive after the first fragment all land in the block", () => {
    expect(
      merged(
        { type: "reasoning.text", text: "Let ", index: 0, signature: null },
        { type: "reasoning.text", text: "me see.", index: 0 },
        { type: "reasoning.text", signature: "sig-", index: 0, id: "rt_1" },
        { type: "reasoning.text", signature: "nature", index: 0, format: "anthropic-claude-v1" },
      ),
    ).toEqual([{ type: "reasoning.text", text: "Let me see.", index: 0, signature: "sig-nature", id: "rt_1", format: "anthropic-claude-v1" }]);
  });

  test("summary and data fragments are joined", () => {
    expect(
      merged(
        { type: "reasoning.summary", summary: "Reads ", index: 0 },
        { type: "reasoning.summary", summary: "a.ts", index: 0 },
        { type: "reasoning.encrypted", data: "abc", index: 1 },
        { type: "reasoning.encrypted", data: "def", index: 1, id: "rs_1" },
      ),
    ).toEqual([
      { type: "reasoning.summary", summary: "Reads a.ts", index: 0 },
      { type: "reasoning.encrypted", data: "abcdef", index: 1, id: "rs_1" },
    ]);
  });

  test("text after a signed block is a new block, even under the same index", () => {
    const [a, sigA, b, sigB] = [{ text: "A" }, { signature: "S1" }, { text: "B" }, { signature: "S2" }].map((part) => ({ type: "reasoning.text", index: 0, ...part }));
    expect(merged(a!, sigA!, b!, sigB!)).toEqual([
      { type: "reasoning.text", index: 0, text: "A", signature: "S1" },
      { type: "reasoning.text", index: 0, text: "B", signature: "S2" },
    ]);
  });

  test("a complete signature that is repeated is not doubled", () => {
    expect(merged({ type: "reasoning.text", text: "a", signature: "sig", index: 0 }, { type: "reasoning.text", text: "b", signature: "sig", index: 0 })).toEqual([
      { type: "reasoning.text", text: "ab", signature: "sig", index: 0 },
    ]);
  });

  test("another type or id under the same index is another block, and the order stays", () => {
    const blocks = [
      { type: "reasoning.summary", summary: "s", index: 0 },
      { type: "reasoning.encrypted", data: "x", id: "rs_1", index: 0 },
      { type: "reasoning.encrypted", data: "y", id: "rs_2", index: 0 },
    ];
    expect(merged(...blocks)).toEqual(blocks);
  });

  test("interleaved indexes go to their own blocks", () => {
    const text = (index: number, value: string): Detail => ({ type: "reasoning.text", text: value, index });
    expect(merged(text(0, "a"), text(1, "x"), text(0, "b"), text(1, "y"))).toEqual([text(0, "ab"), text(1, "xy")]);
  });

  test("without an index: text continues the last block, a signed or encrypted block is complete", () => {
    expect(
      merged(
        { type: "reasoning.text", text: "one " },
        { type: "reasoning.text", text: "two" },
        { type: "reasoning.text", signature: "sig" },
        { type: "reasoning.text", text: "next" },
        { type: "reasoning.encrypted", data: "x" },
        { type: "reasoning.encrypted", data: "y" },
      ),
    ).toEqual([
      { type: "reasoning.text", text: "one two", signature: "sig" },
      { type: "reasoning.text", text: "next" },
      { type: "reasoning.encrypted", data: "x" },
      { type: "reasoning.encrypted", data: "y" },
    ]);
  });

  test("without an index, a shared id joins fragments across another block", () => {
    expect(
      merged({ type: "reasoning.text", text: "a", id: "1" }, { type: "reasoning.text", text: "x", id: "2" }, { type: "reasoning.text", text: "b", id: "1" }),
    ).toEqual([
      { type: "reasoning.text", text: "ab", id: "1" },
      { type: "reasoning.text", text: "x", id: "2" },
    ]);
  });
});

describe("resolveCompatReasoning", () => {
  const profile = (values: PartialCapabilities) =>
    resolveModelCapability({ providerId: "fixture", modelId: "m", rows: [{ provider: "fixture", model: "*", values, mirrors: "test fixture" }] });
  const deepseek = profile({ "reasoning.replay": "reasoning-content", quirks: { requiresToolReplay: true } });

  test("split is MiniMax's shape: format, request field and replay together", () => {
    expect(resolveCompatReasoning(undefined, profile({ "reasoning.replay": "split" }))).toEqual({
      format: "split",
      requestParams: { reasoning_split: true },
      replay: "split",
      requiresToolReplay: false,
    });
  });

  test("an explicit config replaces the profile as a whole, a config without a replay included", () => {
    expect(resolveCompatReasoning({ format: "inline-tags" }, deepseek)).toEqual({ format: "inline-tags", replay: "none", requiresToolReplay: false });
    expect(resolveCompatReasoning({}, profile({ "reasoning.replay": "split" }))).toEqual({ replay: "none", requiresToolReplay: false });
    expect(resolveCompatReasoning({ replay: "minimax", requestParams: { top_k: 3 } }, deepseek)).toEqual({ requestParams: { top_k: 3 }, replay: "split", requiresToolReplay: false });
  });

  test("a mode of a native adapter, an unknown one and no profile replay nothing", () => {
    const nothing = { replay: "none", requiresToolReplay: false } as const;
    expect(resolveCompatReasoning(undefined, profile({ "reasoning.replay": "encrypted-item" }))).toEqual(nothing);
    expect(resolveCompatReasoning(undefined, profile({}))).toEqual(nothing);
    expect(resolveCompatReasoning(undefined, undefined)).toEqual(nothing);
  });
});
