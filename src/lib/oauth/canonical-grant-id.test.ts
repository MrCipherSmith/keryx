import { describe, expect, test } from "bun:test";
import { OPENAI_CODEX_TYPE } from "../codex-type";
import { canonicalGrantId } from "./grants";

describe("canonicalGrantId", () => {
  test("the legacy key `openai` is the first ChatGPT account; every other id is itself", () => {
    expect(canonicalGrantId("openai")).toBe(OPENAI_CODEX_TYPE);
    for (const id of [OPENAI_CODEX_TYPE, "openai-2", "openai-codex-2", "grok", "github-copilot-2"]) {
      expect(canonicalGrantId(id)).toBe(id);
    }
  });
});
