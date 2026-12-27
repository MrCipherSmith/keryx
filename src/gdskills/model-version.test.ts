// Tests for the model-id parsing in `model-version.ts`: `familyKey` and
// `parseModelVersion`. Pure, no fs/network.
import { expect, test } from "bun:test";
import { familyKey, parseModelVersion } from "./model-version";

// ---------------------------------------------------------------------------
// familyKey / parseModelVersion — the version-within-family parsing (item 2).
// ---------------------------------------------------------------------------

test("familyKey: strips version tokens, keeps size/vendor words, same family across versions", () => {
  expect(familyKey("claude-opus-5.5")).toBe(familyKey("claude-opus-4.7"));
  expect(familyKey("gpt-6")).toBe(familyKey("gpt-5"));
  expect(familyKey("gemini-3.8-flash")).toBe(familyKey("gemini-3.1-flash"));
  expect(familyKey("claude-opus-5.5")).not.toBe(familyKey("claude-sonnet-5"));
});

test("familyKey: a hyphenated version (claude-opus-4-8) strips to the SAME family as its dotted spelling", () => {
  expect(familyKey("claude-opus-4-8")).toBe(familyKey("claude-opus-5.5"));
  expect(familyKey("claude-haiku-4-5")).toBe("claude-haiku");
});

test("familyKey: gpt-4o and gpt-4.1 land in the same family", () => {
  expect(familyKey("gpt-4o")).toBe(familyKey("gpt-4.1"));
  expect(familyKey("gpt-4o")).toBe("gpt");
});

test("parseModelVersion: a single dotted-or-bare numeric token is the version", () => {
  expect(parseModelVersion("claude-opus-5.5")).toBe(5.5);
  expect(parseModelVersion("claude-opus-4.7")).toBe(4.7);
  expect(parseModelVersion("gpt-6")).toBe(6);
  expect(parseModelVersion("gemini-3.8-flash")).toBe(3.8);
});

test("parseModelVersion: real hyphenated Anthropic ids (claude-opus-4-8, claude-haiku-4-5, claude-sonnet-5) parse as dotted versions", () => {
  expect(parseModelVersion("claude-opus-4-8")).toBe(4.8);
  expect(parseModelVersion("claude-haiku-4-5")).toBe(4.5);
  expect(parseModelVersion("claude-sonnet-5")).toBe(5);
});

test("parseModelVersion: conservative — no numeric token, more than one version group, a too-long run, or a date-like token all yield undefined, never a guess", () => {
  expect(parseModelVersion("claude-sonnet")).toBeUndefined(); // no version at all
  expect(parseModelVersion("claude-opus-4-8-2-1")).toBeUndefined(); // four adjacent short tokens — too long a run
  expect(parseModelVersion("claude-opus-20250514")).toBeUndefined(); // date-like (8 digits), still refused
  expect(parseModelVersion("model-4-5-and-6-7")).toBeUndefined(); // two SEPARATE version groups — ambiguous
});

test("parseModelVersion: a trailing snapshot date is ignored, so dated Anthropic ids parse to their version", () => {
  expect(parseModelVersion("claude-sonnet-4-20250514")).toBe(4);
  expect(parseModelVersion("claude-sonnet-4-5-20250929")).toBe(4.5);
  expect(parseModelVersion("claude-opus-4-1-20250805")).toBe(4.1);
  expect(parseModelVersion("claude-3-5-haiku-20241022")).toBe(3.5);
  expect(parseModelVersion("claude-opus-4-8-20250514")).toBe(4.8);
  expect(parseModelVersion("claude-sonnet-4-250514")).toBe(4);
  // Undated spellings are untouched.
  expect(parseModelVersion("claude-sonnet-5-5")).toBe(5.5);
  expect(parseModelVersion("claude-opus-4.8")).toBe(4.8);
  expect(parseModelVersion("gpt-5.1-mini")).toBe(5.1);
  expect(parseModelVersion("claude-sonnet")).toBeUndefined();
  // A dated newer model outranks a dated older one in the same family.
  expect(parseModelVersion("claude-sonnet-4-5-20250929")!).toBeGreaterThan(parseModelVersion("claude-sonnet-4-20250514")!);
  expect(parseModelVersion("claude-opus-4-1-20250805")!).toBeGreaterThan(parseModelVersion("claude-opus-4-20250514")!);
  expect(familyKey("claude-sonnet-4-5-20250929")).toBe(familyKey("claude-sonnet-4-20250514"));
});

test("parseModelVersion: gpt-4o parses as version 4 (the trailing letter is a variant tag, never part of the number)", () => {
  expect(parseModelVersion("gpt-4o")).toBe(4);
  expect(parseModelVersion("gpt-4.1")).toBe(4.1);
  // Deliberate non-goal, documented and locked in: gpt-4.1 (a real dotted
  // minor version) outranks gpt-4o (the bare "4" the variant tag is stripped
  // to) within the SAME family — an older-looking bare number never beats a
  // genuinely newer dotted one.
  expect(parseModelVersion("gpt-4.1")).toBeGreaterThan(parseModelVersion("gpt-4o")!);
});

// ---------------------------------------------------------------------------
// Round 3 — parameter-size tokens (`7b`, `32b`, `70b`, `34b`, `8x7b`) were
// misread as versions by the old, unrestricted `LETTER_VARIANT_TOKEN`
// (`/^(\d{1,2})([a-z])$/`, any trailing lowercase letter). Fixed by
// restricting it to the letter `o` only and adding an explicit `SIZE_TOKEN`
// exclusion. Reviewer's exact ids.
// ---------------------------------------------------------------------------

test("familyKey: parameter-size tokens (7b/32b/70b/34b) are KEPT, not stripped as a version — same-model-family/different-size ids key to different families", () => {
  expect(familyKey("qwen2.5-coder-7b")).not.toBe(familyKey("qwen2.5-coder-32b"));
  expect(familyKey("llama-3.3-70b")).not.toBe(familyKey("llama-3.3-8b"));
  // The size token itself survives in the key.
  expect(familyKey("mistral-7b")).toBe("mistral-7b");
  expect(familyKey("llama-70b")).toBe("llama-70b");
  expect(familyKey("codellama-34b")).toBe("codellama-34b");
  expect(familyKey("mixtral-8x7b")).toBe("mixtral-8x7b");
});

test("parseModelVersion: a bare size-only id never yields a version from the size token (7b/32b/70b/1.5b/8x7b are not version numbers)", () => {
  expect(parseModelVersion("mistral-7b")).toBeUndefined();
  expect(parseModelVersion("llama-70b")).toBeUndefined();
  expect(parseModelVersion("codellama-34b")).toBeUndefined();
  expect(parseModelVersion("mixtral-8x7b")).toBeUndefined();
});

test("familyKey/parseModelVersion: gpt-4o (the ONE real letter-variant id) is unaffected by restricting LETTER_VARIANT_TOKEN to 'o' — still a version-4 variant, same family as gpt-4.1", () => {
  expect(familyKey("gpt-4o")).toBe(familyKey("gpt-4.1"));
  expect(parseModelVersion("gpt-4o")).toBe(4);
});

test("familyKey/parseModelVersion: the reviewer's full re-run table (claude-*, gpt-*, o3, gemini-*, deepseek-v4-*, grok-4.7, MiniMax-M2) never throws and keeps its pre-fix family/version shape", () => {
  const ids = [
    "claude-opus-5.5",
    "claude-opus-4-8",
    "claude-haiku-4-5",
    "claude-sonnet-5",
    "claude-3-7-sonnet-latest",
    "gpt-6",
    "gpt-5.6",
    "gpt-4o",
    "gpt-4.1",
    "gpt-4o-audio-preview",
    "o3",
    "gemini-3.8-flash",
    "gemini-3.1-flash",
    "gemini-2.5-pro",
    "deepseek-v4-flash",
    "deepseek-v4",
    "grok-4.7",
    "minimax-m2",
  ];
  for (const id of ids) {
    expect(() => familyKey(id)).not.toThrow();
    expect(() => parseModelVersion(id)).not.toThrow();
  }
  // Spot checks that pre-existing behaviour did not regress.
  expect(parseModelVersion("gpt-6")).toBe(6);
  expect(parseModelVersion("grok-4.7")).toBe(4.7);
  expect(parseModelVersion("gemini-3.8-flash")).toBe(3.8);
  expect(parseModelVersion("deepseek-v4-flash")).toBeUndefined(); // "v4" is letter-then-digit, never a recognised version shape
  expect(parseModelVersion("o3")).toBeUndefined(); // letter-then-digit, not digit-then-'o'
  expect(parseModelVersion("minimax-m2")).toBeUndefined(); // "m2" is letter-then-digit, not a size or version token
  expect(familyKey("claude-opus-5.5")).toBe(familyKey("claude-opus-4-8"));
  expect(familyKey("gpt-4o-audio-preview")).not.toBe(familyKey("gpt-4o")); // "audio" keeps it a distinct family, not merged with the plain chat model
});

// ---------------------------------------------------------------------------
// Round 3 (optional, item 1) — a trailing `-latest`/`-preview` alias word is
// stripped from `familyKey` ONLY, never from the id itself.
// ---------------------------------------------------------------------------

test("familyKey: a trailing -latest/-preview alias word joins the base family, but the id itself is untouched", () => {
  expect(familyKey("claude-3-7-sonnet-latest")).toBe(familyKey("claude-sonnet-5"));
  expect(familyKey("claude-3-7-sonnet-latest")).toBe("claude-sonnet");
  expect(familyKey("gpt-4o-audio-preview")).toBe("gpt-audio");
});
