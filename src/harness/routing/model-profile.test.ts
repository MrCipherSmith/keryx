// Flow 327 (Routing A2) — model profiles: curated seed (AC4), generic
// pricing/context parsing (AC2), guessed tier reuse (AC5), never-fabricated
// unknown (AC6), auto-priority (AC7), diff-refresh keeping unavailable
// entries (AC9), catalogue growth for any provider (AC15), and operator
// corrections surviving a refresh (AC8/AC18). Hermetic: every store-touching
// test uses a fresh `mkdtemp` dir, never the real `~/.local/share/keryx`.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  availablePredicateFromProfiles,
  computeAutoPriority,
  curatedSeedProfiles,
  guessStrengthTier,
  isFreeVariantModelId,
  isModelDerivable,
  isNonChatModelId,
  isProfileComparable,
  loadModelProfiles,
  loadStoredModelProfiles,
  modelProfilesFilePath,
  parseModelProfileFieldsFromBody,
  PRIORITY_UNKNOWN_PRICE,
  profileKey,
  refreshModelProfiles,
  resolveChatCapable,
  setModelProfileField,
  stripModelProfilesFromAuthJsonUnlocked,
  type AuthStripRacePoint,
  type ModelProfile,
} from "./model-profile";
import { addProviderAccount } from "../../lib/provider-accounts";
import { saveShellConfig, shellConfigPath } from "../../lib/shell-config";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

test("editing metadata does not verify availability until a live listing", async () => {
  const dir = await tempDir("keryx-model-profile-unverified-");
  const models = ["claude-sonnet-5", "custom-model"];
  for (const model of models) {
    await setModelProfileField("anthropic", model, { field: "priority", value: 42 }, dir);
    expect(loadStoredModelProfiles(dir)[profileKey("anthropic", model)]?.availabilityUnverified).toBe(true);
  }
  await refreshModelProfiles("anthropic", models, {}, { dir });
  for (const model of models) {
    const stored = loadStoredModelProfiles(dir)[profileKey("anthropic", model)];
    expect(stored?.available).toBe(true);
    expect(stored?.availabilityUnverified).toBeUndefined();
  }
});

// ---------------------------------------------------------------------------
// AC4 — curated seed: exactly anthropic/openai/gemini.
// ---------------------------------------------------------------------------

test("curatedSeedProfiles: exactly the three curated providers, each field sourced 'curated'", () => {
  const seed = curatedSeedProfiles("2026-09-25T00:00:00.000Z");
  const providers = new Set(Object.values(seed).map((p) => p.providerId));
  expect(providers).toEqual(new Set(["anthropic", "openai", "gemini"]));
  const sonnet = seed[profileKey("anthropic", "claude-sonnet-5")];
  expect(sonnet).toBeDefined();
  expect(sonnet!.strengthTier).toEqual({ value: "standard", source: "curated" });
  expect(sonnet!.priceInputPerMillion).toEqual({ value: 2, source: "curated" });
  expect(sonnet!.available).toBe(true);
});

test("loadModelProfiles: curated seed shows up on the FIRST read, no write required (AC4 'seeds on first use')", async () => {
  const dir = await tempDir("keryx-model-profile-seed-");
  const profiles = loadModelProfiles(dir);
  expect(profiles[profileKey("anthropic", "claude-opus-4-8")]).toBeDefined();
  // Nothing was persisted by a bare read.
  expect(loadStoredModelProfiles(dir)).toEqual({});
});

test("loadModelProfiles: a stored entry (however it got there) always wins over the curated seed for the same id — never overwritten", async () => {
  const dir = await tempDir("keryx-model-profile-seed-override-");
  await setModelProfileField("anthropic", "claude-sonnet-5", { field: "priority", value: 999 }, dir);
  const profiles = loadModelProfiles(dir);
  expect(profiles[profileKey("anthropic", "claude-sonnet-5")]!.priority).toEqual({ value: 999, source: "operator" });
});

test("a live listing that reports no price or context keeps what the curated seed knows about that model", async () => {
  const dir = await tempDir("keryx-model-profile-seed-refresh-");
  const key = profileKey("openai", "gpt-5.6");
  const curated = curatedSeedProfiles("2026-09-25T00:00:00.000Z")[key]!;
  // First sighting: the model is not stored yet. A gateway's `/models` names the id and nothing else.
  await refreshModelProfiles("openai", ["gpt-5.6"], { "gpt-5.6": {} }, { dir, now: () => 1000 });
  const first = loadModelProfiles(dir)[key]!;
  expect(first.contextLength).toEqual(curated.contextLength);
  expect(first.priceInputPerMillion).toEqual(curated.priceInputPerMillion);
  expect(first.priceOutputPerMillion).toEqual(curated.priceOutputPerMillion);
  expect(first.strengthTier).toEqual(curated.strengthTier);
  expect(first.availabilityUnverified).toBeUndefined();
  // Later sightings do not erase it either.
  await refreshModelProfiles("openai", ["gpt-5.6"], {}, { dir, now: () => 2000 });
  expect(loadModelProfiles(dir)[key]!.contextLength).toEqual(curated.contextLength);
  // What the gateway does report still wins over the seed.
  await refreshModelProfiles("openai", ["gpt-5.6"], { "gpt-5.6": { contextLength: 123_000 } }, { dir, now: () => 3000 });
  expect(loadModelProfiles(dir)[key]!.contextLength).toEqual({ value: 123_000, source: "reported" });
});

// ---------------------------------------------------------------------------
// AC2 — generic pricing/context parsing off ANY gateway's `/models` body.
// ---------------------------------------------------------------------------

test("parseModelProfileFieldsFromBody: reads pricing.prompt/completion (USD/token, converted to per-million) and context_length, keyed by id", () => {
  const body = {
    data: [
      { id: "openrouter/model-a", pricing: { prompt: "0.000003", completion: "0.000015" }, context_length: 200000 },
      { id: "openrouter/model-b", pricing: { prompt: "0", completion: "0" }, context_length: 32768 },
    ],
  };
  const fields = parseModelProfileFieldsFromBody(body);
  expect(fields["openrouter/model-a"]).toEqual({ priceInputPerMillion: 3, priceOutputPerMillion: 15, contextLength: 200000 });
  expect(fields["openrouter/model-b"]).toEqual({ priceInputPerMillion: 0, priceOutputPerMillion: 0, contextLength: 32768 });
});

test("parseModelProfileFieldsFromBody: a gateway body with neither field produces no entries — falls through, never fabricated", () => {
  const body = { data: [{ id: "plain/model" }] };
  expect(parseModelProfileFieldsFromBody(body)).toEqual({});
});

test("parseModelProfileFieldsFromBody: malformed pricing/context is ignored per-field, not thrown", () => {
  const body = { data: [{ id: "m", pricing: { prompt: "not-a-number" }, context_length: "not-a-number" }] };
  expect(parseModelProfileFieldsFromBody(body)).toEqual({});
});

test("parseModelProfileFieldsFromBody: falls back to `name` when `id` is absent, matching fetchOpenAiCompatModelsDetailed's own id resolution", () => {
  const body = { data: [{ name: "named-model", context_length: 4096 }] };
  expect(parseModelProfileFieldsFromBody(body)).toEqual({ "named-model": { contextLength: 4096 } });
});

// ---------------------------------------------------------------------------
// AC5 — guessed tier reuses rankModelId/MODEL_RANK_HINTS.
// ---------------------------------------------------------------------------

test("guessStrengthTier: rank < 0 -> light, 0 -> standard, > 0 -> deep, no hint -> standard, source always 'guessed'", () => {
  expect(guessStrengthTier("deepseek-chat-mini")).toEqual({ value: "light", source: "guessed" });
  expect(guessStrengthTier("some-sonnet-variant")).toEqual({ value: "standard", source: "guessed" });
  expect(guessStrengthTier("giant-opus-model")).toEqual({ value: "deep", source: "guessed" });
  expect(guessStrengthTier("codename-with-no-size-word")).toEqual({ value: "standard", source: "guessed" });
});

// ---------------------------------------------------------------------------
// AC6 — unknown price/context is never 0 or fabricated.
// ---------------------------------------------------------------------------

test("refreshModelProfiles: a brand-new model with no reported pricing gets price/context 'unknown', never 0", async () => {
  const dir = await tempDir("keryx-model-profile-unknown-");
  await refreshModelProfiles("deepseek", ["deepseek-chat"], {}, { dir, now: () => 1000 });
  const stored = loadStoredModelProfiles(dir);
  const profile = stored[profileKey("deepseek", "deepseek-chat")]!;
  expect(profile.priceInputPerMillion).toEqual({ value: "unknown", source: "unknown" });
  expect(profile.priceOutputPerMillion).toEqual({ value: "unknown", source: "unknown" });
  expect(profile.contextLength).toEqual({ value: "unknown", source: "unknown" });
});

// ---------------------------------------------------------------------------
// AC7 — auto-priority.
// ---------------------------------------------------------------------------

test("computeAutoPriority: -price when known, a fixed sentinel below every known price when unknown", () => {
  expect(computeAutoPriority({ value: 3, source: "reported" })).toBe(-3);
  expect(computeAutoPriority({ value: "unknown", source: "unknown" })).toBe(PRIORITY_UNKNOWN_PRICE);
  expect(PRIORITY_UNKNOWN_PRICE).toBeLessThan(-1_000_000 + 1);
});

test("refreshModelProfiles: two profiles with known, different prices auto-rank cheaper-first by priority.value", async () => {
  const dir = await tempDir("keryx-model-profile-priority-");
  await refreshModelProfiles(
    "openrouter",
    ["cheap-model", "pricey-model"],
    { "cheap-model": { priceInputPerMillion: 1 }, "pricey-model": { priceInputPerMillion: 10 } },
    { dir, now: () => 1000 },
  );
  const stored = loadStoredModelProfiles(dir);
  const cheap = stored[profileKey("openrouter", "cheap-model")]!;
  const pricey = stored[profileKey("openrouter", "pricey-model")]!;
  expect(cheap.priority.value).toBeGreaterThan(pricey.priority.value);
});

test("refreshModelProfiles: an operator-set priority survives a refresh that changes that model's price", async () => {
  const dir = await tempDir("keryx-model-profile-priority-survives-");
  await refreshModelProfiles("openrouter", ["m"], { m: { priceInputPerMillion: 5 } }, { dir, now: () => 1000 });
  await setModelProfileField("openrouter", "m", { field: "priority", value: 42 }, dir, () => 2000);
  await refreshModelProfiles("openrouter", ["m"], { m: { priceInputPerMillion: 500 } }, { dir, now: () => 3000 });
  const stored = loadStoredModelProfiles(dir);
  expect(stored[profileKey("openrouter", "m")]!.priority).toEqual({ value: 42, source: "operator" });
  // The price itself DID update (non-operator field refreshes freely).
  expect(stored[profileKey("openrouter", "m")]!.priceInputPerMillion).toEqual({ value: 500, source: "reported" });
});

// ---------------------------------------------------------------------------
// AC9 — diff-not-replace refresh: added / updated / kept-but-unavailable.
// ---------------------------------------------------------------------------

test("refreshModelProfiles: a shrunk-then-grown live list — vanished ids marked unavailable and KEPT, reappearing ids marked available again", async () => {
  const dir = await tempDir("keryx-model-profile-diff-");
  const first = await refreshModelProfiles("prov", ["a", "b", "c"], {}, { dir, now: () => 1000 });
  expect(first).toEqual({ added: 3, changed: 0, unavailable: 0 });

  const second = await refreshModelProfiles("prov", ["a"], {}, { dir, now: () => 2000 });
  expect(second.unavailable).toBe(2);
  let stored = loadStoredModelProfiles(dir);
  expect(stored[profileKey("prov", "b")]!.available).toBe(false);
  expect(stored[profileKey("prov", "c")]!.available).toBe(false);
  // Kept, not deleted.
  expect(stored[profileKey("prov", "b")]).toBeDefined();

  const third = await refreshModelProfiles("prov", ["a", "b"], {}, { dir, now: () => 3000 });
  expect(third.added).toBe(0); // "b" was seen before — not a brand-new id.
  stored = loadStoredModelProfiles(dir);
  expect(stored[profileKey("prov", "b")]!.available).toBe(true);
  expect(stored[profileKey("prov", "c")]!.available).toBe(false); // still gone
});

test("refreshModelProfiles: a refresh for one provider never touches another provider's stored entries", async () => {
  const dir = await tempDir("keryx-model-profile-cross-provider-");
  await refreshModelProfiles("provA", ["x"], {}, { dir, now: () => 1000 });
  await refreshModelProfiles("provB", ["y"], {}, { dir, now: () => 1000 });
  await refreshModelProfiles("provA", [], {}, { dir, now: () => 2000 }); // provA's "x" vanishes
  const stored = loadStoredModelProfiles(dir);
  expect(stored[profileKey("provA", "x")]!.available).toBe(false);
  expect(stored[profileKey("provB", "y")]!.available).toBe(true);
});

// ---------------------------------------------------------------------------
// AC15 — catalogue growth: ANY connected provider adds to the SAME store.
// ---------------------------------------------------------------------------

test("connecting a non-seeded provider adds its profiles to the SAME catalogue the curated seed lives in, each field keeping its own source", async () => {
  const dir = await tempDir("keryx-model-profile-growth-");
  await refreshModelProfiles("zai", ["glm-mini"], { "glm-mini": { priceInputPerMillion: 0.5 } }, { dir, now: () => 1000 });
  const effective = loadModelProfiles(dir);
  expect(effective[profileKey("anthropic", "claude-sonnet-5")]!.strengthTier.source).toBe("curated");
  const glm = effective[profileKey("zai", "glm-mini")]!;
  expect(glm.priceInputPerMillion).toEqual({ value: 0.5, source: "reported" });
  expect(glm.strengthTier.source).toBe("guessed"); // no curated entry for zai
});

// ---------------------------------------------------------------------------
// AC8/AC18 — operator corrections.
// ---------------------------------------------------------------------------

test("setModelProfileField: an operator correction is stored with source 'operator' and other fields keep their prior value", async () => {
  const dir = await tempDir("keryx-model-profile-operator-");
  await refreshModelProfiles("prov", ["m"], { m: { priceInputPerMillion: 2, contextLength: 8000 } }, { dir, now: () => 1000 });
  const updated = await setModelProfileField("prov", "m", { field: "tier", value: "deep" }, dir, () => 2000);
  expect(updated.strengthTier).toEqual({ value: "deep", source: "operator" });
  expect(updated.contextLength).toEqual({ value: 8000, source: "reported" }); // untouched
});

test("setModelProfileField on an id with no prior profile materializes a full profile, not a sparse row", async () => {
  const dir = await tempDir("keryx-model-profile-operator-fresh-");
  const profile: ModelProfile = await setModelProfileField("brandnew", "model-x", { field: "priceInputPerMillion", value: 7 }, dir, () => 1000);
  expect(profile.priceInputPerMillion).toEqual({ value: 7, source: "operator" });
  expect(profile.available).toBe(true);
  expect(profile.strengthTier.value).toBeDefined();
});

// ---------------------------------------------------------------------------
// Availability predicate + comparability helper used by `derive-default-table.ts`.
// ---------------------------------------------------------------------------

test("availablePredicateFromProfiles: true for an unavailable-marked profile is false, true when no profile exists at all", () => {
  const profiles: Record<string, ModelProfile> = {
    [profileKey("p", "m")]: {
      providerId: "p",
      modelId: "m",
      strengthTier: { value: "standard", source: "guessed" },
      priceInputPerMillion: { value: "unknown", source: "unknown" },
      priceOutputPerMillion: { value: "unknown", source: "unknown" },
      contextLength: { value: "unknown", source: "unknown" },
      priority: { value: PRIORITY_UNKNOWN_PRICE, source: "auto" },
      available: false,
      chatCapable: true,
      lastSeenAt: "x",
      refreshedAt: "x",
    },
  };
  const available = availablePredicateFromProfiles(profiles);
  expect(available("p", "m")).toBe(false);
  expect(available("p", "no-such-model")).toBe(true);
});

test("isProfileComparable: excluded only when price is unknown AND the name is unranked", () => {
  const unrankedUnknown: ModelProfile = {
    providerId: "p",
    modelId: "codename-with-no-size-word",
    strengthTier: { value: "standard", source: "guessed" },
    priceInputPerMillion: { value: "unknown", source: "unknown" },
    priceOutputPerMillion: { value: "unknown", source: "unknown" },
    contextLength: { value: "unknown", source: "unknown" },
    priority: { value: PRIORITY_UNKNOWN_PRICE, source: "auto" },
    available: true,
    chatCapable: true,
    lastSeenAt: "x",
    refreshedAt: "x",
  };
  expect(isProfileComparable("codename-with-no-size-word", unrankedUnknown)).toBe(false);
  const rankedUnknownPrice: ModelProfile = { ...unrankedUnknown, modelId: "some-mini-model" };
  expect(isProfileComparable("some-mini-model", rankedUnknownPrice)).toBe(true);
  expect(isProfileComparable("anything", undefined)).toBe(false);
});

// ---------------------------------------------------------------------------
// Item 3 — non-chat / `:free` detection, never auto-derived (review of PR
// #718, operator decision 2026-09-25).
// ---------------------------------------------------------------------------

test("isNonChatModelId: id-pattern detection of embedding/image/tts/whisper/audio/moderation/rerank", () => {
  expect(isNonChatModelId("text-embedding-3-small")).toBe(true);
  expect(isNonChatModelId("dall-e-3")).toBe(true);
  expect(isNonChatModelId("tts-1")).toBe(true);
  expect(isNonChatModelId("whisper-1")).toBe(true);
  expect(isNonChatModelId("gpt-4o-audio-preview")).toBe(true); // conservative: excluded on `audio` alone, even though this id is a real chat model
  expect(isNonChatModelId("omni-moderation-latest")).toBe(true);
  expect(isNonChatModelId("cohere-rerank-3")).toBe(true);
  expect(isNonChatModelId("claude-sonnet-5")).toBe(false);
  expect(isNonChatModelId("gpt-6")).toBe(false);
});

// ---------------------------------------------------------------------------
// Round 2 item 3 — image-GENERATION id patterns (imagen/flux/
// stable-diffusion/sdxl/midjourney), boundary-safe.
// ---------------------------------------------------------------------------

test("isNonChatModelId: image-generation patterns (imagen/flux/stable-diffusion/sdxl/midjourney)", () => {
  expect(isNonChatModelId("imagen-3")).toBe(true);
  expect(isNonChatModelId("imagen-4-ultra")).toBe(true);
  expect(isNonChatModelId("black-forest-labs/flux-schnell")).toBe(true);
  expect(isNonChatModelId("flux-1-pro")).toBe(true);
  expect(isNonChatModelId("stabilityai/stable-diffusion-xl-base-1.0")).toBe(true);
  expect(isNonChatModelId("stabilityai/sdxl-turbo")).toBe(true);
  expect(isNonChatModelId("midjourney-v6")).toBe(true);
});

test("isNonChatModelId: the new patterns are boundary-safe — never a false positive on an unrelated chat id that merely contains the substring", () => {
  // "imagen" must not fire on the pre-existing "image" alternative reaching
  // past its own word, and vice versa — the regex requires the FULL word.
  expect(isNonChatModelId("claude-sonnet-5")).toBe(false);
  expect(isNonChatModelId("some-fluxcapacitor-model")).toBe(false); // "flux" is a substring, not a whole word
  expect(isNonChatModelId("sdxlite-chat-model")).toBe(false); // "sdxl" is a substring, not a whole word
  expect(isNonChatModelId("imagenette-classifier")).toBe(false); // "imagen" is a substring, not a whole word
});

test("isFreeVariantModelId: OpenRouter's :free suffix only", () => {
  expect(isFreeVariantModelId("meta-llama/llama-3-70b:free")).toBe(true);
  expect(isFreeVariantModelId("meta-llama/llama-3-70b")).toBe(false);
  expect(isFreeVariantModelId("some-model:freedom")).toBe(false);
});

test("resolveChatCapable: id pattern wins false, metadata can only sharpen true->false, never override an id false back to true", () => {
  expect(resolveChatCapable("claude-sonnet-5")).toBe(true);
  expect(resolveChatCapable("claude-sonnet-5", true)).toBe(true);
  expect(resolveChatCapable("claude-sonnet-5", false)).toBe(false);
  expect(resolveChatCapable("text-embedding-3-small", true)).toBe(false); // id pattern still wins
  expect(resolveChatCapable("some-vendor-codename")).toBe(true); // no signal either way -> default true
});

test("parseModelProfileFieldsFromBody: OpenRouter architecture.output_modalities/modality classify chatCapable", () => {
  const body = {
    data: [
      { id: "vendor/chat-model", architecture: { output_modalities: ["text"] } },
      { id: "vendor/embed-model", architecture: { output_modalities: ["embedding"] } },
      { id: "vendor/legacy-model", architecture: { modality: "text->text" } },
      { id: "vendor/image-model", architecture: { modality: "text+image->image" } },
      { id: "vendor/no-architecture" },
    ],
  };
  const fields = parseModelProfileFieldsFromBody(body);
  expect(fields["vendor/chat-model"]?.chatCapable).toBe(true);
  expect(fields["vendor/embed-model"]?.chatCapable).toBe(false);
  expect(fields["vendor/legacy-model"]?.chatCapable).toBe(true);
  expect(fields["vendor/image-model"]?.chatCapable).toBe(false);
  expect(fields["vendor/no-architecture"]).toBeUndefined();
});

test("refreshModelProfiles: a non-chat/free live id is stored chatCapable false / true(free) but excluded from derivation via isModelDerivable", async () => {
  const dir = await tempDir("keryx-model-profile-nonchat-");
  await refreshModelProfiles("openrouter", ["text-embedding-3-small", "vendor/model:free", "claude-sonnet-5"], {}, { dir, now: () => 1000 });
  const stored = loadStoredModelProfiles(dir);
  const embedding = stored[profileKey("openrouter", "text-embedding-3-small")]!;
  const free = stored[profileKey("openrouter", "vendor/model:free")]!;
  const chat = stored[profileKey("openrouter", "claude-sonnet-5")]!;
  expect(embedding.chatCapable).toBe(false);
  expect(isModelDerivable(embedding)).toBe(false);
  expect(free.chatCapable).toBe(true); // :free is still a real chat model...
  expect(isModelDerivable(free)).toBe(false); // ...just never auto-derived
  expect(chat.chatCapable).toBe(true);
  expect(isModelDerivable(chat)).toBe(true);
});

// ---------------------------------------------------------------------------
// Item 6 — OpenRouter's "-1" price sentinel (not-available) is never
// fabricated into a negative per-million price.
// ---------------------------------------------------------------------------

test("parseModelProfileFieldsFromBody: OpenRouter's -1 price sentinel is dropped, never stored as a negative price", () => {
  const body = { data: [{ id: "vendor/priceless-model", pricing: { prompt: "-1", completion: "-1" }, context_length: 8000 }] };
  const fields = parseModelProfileFieldsFromBody(body);
  expect(fields["vendor/priceless-model"]).toEqual({ contextLength: 8000 });
});

test("refreshModelProfiles: OpenRouter's -1 price sentinel stores 'unknown', never -1", async () => {
  const dir = await tempDir("keryx-model-profile-negative-price-");
  await refreshModelProfiles("openrouter", ["priceless"], { priceless: {} }, { dir, now: () => 1000 });
  const stored = loadStoredModelProfiles(dir)[profileKey("openrouter", "priceless")]!;
  expect(stored.priceInputPerMillion).toEqual({ value: "unknown", source: "unknown" });
});

// ---------------------------------------------------------------------------
// Item 4 — storage moved out of `auth.json` into its own file, locked,
// migrated (review of PR #718: 500+ profiles inside the credentials file
// and an unlocked read-modify-write race).
// ---------------------------------------------------------------------------

test("model profiles persist to model-profiles.json, mode 0600, NOT inside auth.json", async () => {
  const dir = await tempDir("keryx-model-profile-own-file-");
  await refreshModelProfiles("prov", ["m"], { m: { priceInputPerMillion: 2 } }, { dir, now: () => 1000 });
  const filePath = modelProfilesFilePath(dir);
  const raw = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
  expect(raw[profileKey("prov", "m")]).toBeDefined();
  const mode = (await stat(filePath)).mode & 0o777;
  expect(mode).toBe(0o600);
  // auth.json either does not exist yet or, if it does (nothing else in this
  // test wrote it), never carries `modelProfiles`.
  const authPath = shellConfigPath(dir);
  const authStat = await stat(authPath).catch(() => undefined);
  if (authStat !== undefined) {
    const authRaw = JSON.parse(await readFile(authPath, "utf8")) as Record<string, unknown>;
    expect("modelProfiles" in authRaw).toBe(false);
  }
});

test("migration: an existing auth.json.modelProfiles is moved into model-profiles.json and removed from auth.json, preserving every other key byte-for-byte apart from that field", async () => {
  const dir = await tempDir("keryx-model-profile-migrate-");
  await mkdir(dir, { recursive: true });
  const legacyProfile: ModelProfile = {
    providerId: "legacy",
    modelId: "old-model",
    strengthTier: { value: "standard", source: "guessed" },
    priceInputPerMillion: { value: 2, source: "reported" },
    priceOutputPerMillion: { value: 10, source: "reported" },
    contextLength: { value: 32000, source: "reported" },
    priority: { value: -2, source: "auto" },
    available: true,
    chatCapable: true,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    refreshedAt: "2026-01-01T00:00:00.000Z",
  };
  const authJsonBefore = {
    provider: "anthropic",
    model: "claude-sonnet-5",
    apiKeys: { DEEPSEEK_API_KEY: "shh" },
    oauthGrants: { grok: { method: "device-code", access: "tok", obtainedAt: "2026-01-01T00:00:00.000Z" } },
    modelProfiles: { [profileKey("legacy", "old-model")]: legacyProfile },
  };
  await writeFile(shellConfigPath(dir), `${JSON.stringify(authJsonBefore, null, 2)}\n`, { mode: 0o600 });

  // A pure read sees the legacy entry even before anything writes.
  const readBefore = loadModelProfiles(dir);
  expect(readBefore[profileKey("legacy", "old-model")]).toEqual(legacyProfile);
  // A bare read never mutates auth.json.
  const authStillHasField = JSON.parse(await readFile(shellConfigPath(dir), "utf8")) as Record<string, unknown>;
  expect("modelProfiles" in authStillHasField).toBe(true);

  // A locked write (`refreshModelProfiles`) performs the physical migration.
  await refreshModelProfiles("newprov", ["new-model"], {}, { dir, now: () => 2000 });

  const authAfter = JSON.parse(await readFile(shellConfigPath(dir), "utf8")) as Record<string, unknown>;
  expect("modelProfiles" in authAfter).toBe(false);
  const { modelProfiles: _removed, ...expectedRest } = authJsonBefore;
  expect(authAfter).toEqual(expectedRest);

  const fileProfiles = JSON.parse(await readFile(modelProfilesFilePath(dir), "utf8")) as Record<string, unknown>;
  expect(fileProfiles[profileKey("legacy", "old-model")]).toEqual(legacyProfile);
  expect(fileProfiles[profileKey("newprov", "new-model")]).toBeDefined();
});

// ---------------------------------------------------------------------------
// Round 2 item 2 added, then round 3 removed, a shared `auth.json` sync lock
// between `saveShellConfig` and the migration strip. `saveShellConfig`'s
// read-modify-write and the migration strip's own read-modify-write of the
// same file must still not clobber each other — round 3 achieves that with
// a narrow, lock-free read/verify/write in the strip alone (see
// `stripModelProfilesFromAuthJsonUnlocked`'s own doc), not a shared mutex.
// ---------------------------------------------------------------------------

// This test exercises the INTEGRATION: `saveShellConfig` running
// concurrently with `refreshModelProfiles` (which performs the migration
// strip internally). Both operations here are wholly synchronous critical
// sections, so Node's microtask-before-I/O-callback ordering makes
// `saveShellConfig` deterministically complete before the migration's own
// profiles-lock `mkdir` resolves — there is no TORN write to observe either
// way, and the strip's own single read/verify/write attempt sees the
// already-patched file with nothing left to collide with. What this test
// still guards against is a REGRESSION in the merge logic itself: that
// `saveShellConfig`'s patch and the migration's own `auth.json` rewrite
// (stripping `modelProfiles`) both end up reflected in the final file, not
// one silently overwriting the other's already-applied change. The
// retry-on-collision path itself (a GENUINE interleaving, forced via
// `stripModelProfilesFromAuthJsonUnlocked`'s test-only `raceHook`) is
// covered separately, below.
test("concurrency: saveShellConfig racing the modelProfiles migration strip — neither change is lost", async () => {
  const dir = await tempDir("keryx-model-profile-auth-lock-race-");
  await mkdir(dir, { recursive: true });
  const legacyProfile: ModelProfile = {
    providerId: "legacy",
    modelId: "old-model",
    strengthTier: { value: "standard", source: "guessed" },
    priceInputPerMillion: { value: 2, source: "reported" },
    priceOutputPerMillion: { value: 10, source: "reported" },
    contextLength: { value: 32000, source: "reported" },
    priority: { value: -2, source: "auto" },
    available: true,
    chatCapable: true,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    refreshedAt: "2026-01-01T00:00:00.000Z",
  };
  await writeFile(
    shellConfigPath(dir),
    `${JSON.stringify(
      { provider: "anthropic", model: "claude-sonnet-5", modelProfiles: { [profileKey("legacy", "old-model")]: legacyProfile } },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  await Promise.all([
    Promise.resolve().then(() => saveShellConfig({ model: "claude-opus-4-8" }, dir)),
    refreshModelProfiles("newprov", ["new-model"], {}, { dir, now: () => 2000 }),
  ]);

  const authAfter = JSON.parse(await readFile(shellConfigPath(dir), "utf8")) as Record<string, unknown>;
  expect(authAfter.model).toBe("claude-opus-4-8"); // saveShellConfig's patch landed...
  expect(authAfter.provider).toBe("anthropic"); // ...an untouched field survives...
  expect("modelProfiles" in authAfter).toBe(false); // ...and the migration's strip ALSO landed, not lost

  const fileProfiles = JSON.parse(await readFile(modelProfilesFilePath(dir), "utf8")) as Record<string, unknown>;
  expect(fileProfiles[profileKey("legacy", "old-model")]).toBeDefined(); // migrated
  expect(fileProfiles[profileKey("newprov", "new-model")]).toBeDefined(); // the live refresh's own entry
});

// ---------------------------------------------------------------------------
// Round 3 — `stripModelProfilesFromAuthJsonUnlocked`'s own retry/verify
// window, exercised directly via its test-only `raceHook` (the codebase's
// established pattern for forcing a genuine interleaving in a
// single-process test — see `src/lib/fs.ts`'s `raceHook`).
// ---------------------------------------------------------------------------

function legacyProfileFixture(): ModelProfile {
  return {
    providerId: "legacy",
    modelId: "old-model",
    strengthTier: { value: "standard", source: "guessed" },
    priceInputPerMillion: { value: 2, source: "reported" },
    priceOutputPerMillion: { value: 10, source: "reported" },
    contextLength: { value: 32000, source: "reported" },
    priority: { value: -2, source: "auto" },
    available: true,
    chatCapable: true,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    refreshedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("stripModelProfilesFromAuthJsonUnlocked: a concurrent write caught by the pre-write check is retried once and then succeeds — every other original key survives byte-for-byte, plus the concurrent write's own change", async () => {
  const dir = await tempDir("keryx-strip-retry-");
  const before = {
    provider: "anthropic",
    model: "claude-sonnet-5",
    apiKeys: { DEEPSEEK_API_KEY: "shh" },
    oauthGrants: { grok: { method: "device-code", access: "tok", obtainedAt: "2026-01-01T00:00:00.000Z" } },
    modelProfiles: { [profileKey("legacy", "old-model")]: legacyProfileFixture() },
  };
  await writeFile(shellConfigPath(dir), `${JSON.stringify(before, null, 2)}\n`, { mode: 0o600 });

  let hookCalls = 0;
  const raceHook = (point: AuthStripRacePoint) => {
    if (point !== "pre-write-check") return;
    hookCalls += 1;
    if (hookCalls === 1) {
      // Simulate a concurrent `saveShellConfig` write landing between the
      // strip's own read and this pre-write check — different content the
      // first attempt must detect (by an exact re-read compare) and abort
      // on, rather than clobber.
      const concurrent = { ...before, model: "claude-opus-4-8" };
      writeFileSync(shellConfigPath(dir), `${JSON.stringify(concurrent, null, 2)}\n`, { mode: 0o600 });
    }
    // The retry (2nd call): no further interference, so it succeeds.
  };

  stripModelProfilesFromAuthJsonUnlocked(dir, raceHook);

  expect(hookCalls).toBe(2); // first attempt aborted on the collision, one retry ran
  const after = JSON.parse(await readFile(shellConfigPath(dir), "utf8")) as Record<string, unknown>;
  expect("modelProfiles" in after).toBe(false); // the retry's strip landed
  expect(after.model).toBe("claude-opus-4-8"); // ...on top of the concurrent write, never clobbering it
  expect(after.provider).toBe("anthropic"); // every other original key survives byte-for-byte
  expect(after.apiKeys).toEqual({ DEEPSEEK_API_KEY: "shh" });
  expect(after.oauthGrants).toEqual({ grok: { method: "device-code", access: "tok", obtainedAt: "2026-01-01T00:00:00.000Z" } });
});

test("stripModelProfilesFromAuthJsonUnlocked: a collision on EVERY attempt gives up — modelProfiles stays in auth.json (harmless; the next locked write re-migrates it), and the last writer's content is never clobbered", async () => {
  const dir = await tempDir("keryx-strip-giveup-");
  const before = { provider: "anthropic", modelProfiles: { [profileKey("legacy", "old-model")]: legacyProfileFixture() } };
  await writeFile(shellConfigPath(dir), `${JSON.stringify(before, null, 2)}\n`, { mode: 0o600 });

  let hookCalls = 0;
  const raceHook = (point: AuthStripRacePoint) => {
    if (point !== "pre-write-check") return;
    hookCalls += 1;
    // Persistent contention: every attempt collides.
    const concurrent = { ...before, model: `race-${hookCalls}` };
    writeFileSync(shellConfigPath(dir), `${JSON.stringify(concurrent, null, 2)}\n`, { mode: 0o600 });
  };

  stripModelProfilesFromAuthJsonUnlocked(dir, raceHook);

  // Bounded retries (`updateConfigFile`'s attempt cap), then it gives up.
  expect(hookCalls).toBeGreaterThan(1);
  expect(hookCalls).toBeLessThanOrEqual(8);
  const after = JSON.parse(await readFile(shellConfigPath(dir), "utf8")) as Record<string, unknown>;
  expect("modelProfiles" in after).toBe(true); // gave up — never wrote, left in place
  expect(after.model).toBe(`race-${hookCalls}`); // the last concurrent write is exactly what's on disk, untouched by the strip
});

test("concurrency: two providers refreshing at the same time both persist their entries — neither clobbers the other", async () => {
  const dir = await tempDir("keryx-model-profile-concurrent-");
  await Promise.all([
    refreshModelProfiles("provA", ["a1", "a2"], {}, { dir, now: () => 1000 }),
    refreshModelProfiles("provB", ["b1", "b2"], {}, { dir, now: () => 1000 }),
  ]);
  const stored = loadStoredModelProfiles(dir);
  expect(stored[profileKey("provA", "a1")]).toBeDefined();
  expect(stored[profileKey("provA", "a2")]).toBeDefined();
  expect(stored[profileKey("provB", "b1")]).toBeDefined();
  expect(stored[profileKey("provB", "b2")]).toBeDefined();
});

test("concurrency: a routing profile set racing a refresh — both writes land", async () => {
  const dir = await tempDir("keryx-model-profile-concurrent-set-");
  await refreshModelProfiles("prov", ["m1"], {}, { dir, now: () => 1000 });
  const [, corrected] = await Promise.all([
    refreshModelProfiles("prov", ["m1", "m2"], {}, { dir, now: () => 2000 }),
    setModelProfileField("prov", "m1", { field: "priority", value: 777 }, dir, () => 2000),
  ]);
  expect(corrected.priority).toEqual({ value: 777, source: "operator" });
  const stored = loadStoredModelProfiles(dir);
  expect(stored[profileKey("prov", "m2")]).toBeDefined();
  expect(stored[profileKey("prov", "m1")]!.priority).toEqual({ value: 777, source: "operator" });
});

// ---------------------------------------------------------------------------
// Flow 542 (review-logic w4 F-013): an operator correction on a further account
// starts from that account's aliased profile and keeps the rest of its aliases.
// ---------------------------------------------------------------------------

test("a tier set on one model of a further anthropic account keeps its curated price and every sibling alias", async () => {
  const dir = await tempDir("keryx-model-profile-account-set-");
  const account = addProviderAccount("anthropic", { apiKey: "test-only-second" }, dir);
  const before = Object.values(loadModelProfiles(dir)).filter((p) => p.providerId === account);
  const priced = before.filter((p) => p.priceInputPerMillion.value !== "unknown");
  expect(priced.length).toBeGreaterThan(1);
  const target = priced[0]!;
  const sibling = priced[1]!;
  const newTier = target.strengthTier.value === "deep" ? "light" : "deep";

  const corrected = await setModelProfileField(account, target.modelId, { field: "tier", value: newTier }, dir);
  expect(corrected.strengthTier).toEqual({ value: newTier, source: "operator" });
  expect(corrected.priceInputPerMillion).toEqual(target.priceInputPerMillion);
  expect(corrected.contextLength).toEqual(target.contextLength);

  const after = loadModelProfiles(dir);
  expect(Object.values(after).filter((p) => p.providerId === account).map((p) => p.modelId).sort()).toEqual(
    before.map((p) => p.modelId).sort(),
  );
  expect(after[profileKey(account, target.modelId)]!.priceInputPerMillion).toEqual(target.priceInputPerMillion);
  expect(after[profileKey(account, sibling.modelId)]!.priceInputPerMillion).toEqual(sibling.priceInputPerMillion);
  expect(after[profileKey(account, sibling.modelId)]!.strengthTier).toEqual(sibling.strengthTier);
  // The first account is untouched: its curated seed is not materialized into the store.
  expect(Object.values(loadStoredModelProfiles(dir)).some((p) => p.providerId === "anthropic")).toBe(false);
  expect(after[profileKey("anthropic", target.modelId)]!.strengthTier).toEqual(target.strengthTier);
});

test("a correction on a model the further account's type does not list still keeps the account's aliases", async () => {
  const dir = await tempDir("keryx-model-profile-account-new-model-");
  const account = addProviderAccount("anthropic", { apiKey: "test-only-second" }, dir);
  const aliased = Object.values(loadModelProfiles(dir)).filter((p) => p.providerId === account).length;
  await setModelProfileField(account, "claude-not-curated", { field: "priority", value: 5 }, dir);
  const after = Object.values(loadModelProfiles(dir)).filter((p) => p.providerId === account);
  expect(after).toHaveLength(aliased + 1);
  expect(after.find((p) => p.modelId === "claude-not-curated")?.priority).toEqual({ value: 5, source: "operator" });
});

// Round 2 (TST-R2-W2-F-006): `aliasesToMaterialize` is empty for the first account of a type, so a
// correction on `anthropic/<model>` stores exactly that one profile, never the whole curated list.
test("a correction on the first account of a type stores only the corrected profile", async () => {
  const dir = await tempDir("keryx-model-profile-first-set-");
  const model = Object.values(curatedSeedProfiles(new Date(0).toISOString())).find((p) => p.providerId === "anthropic")!.modelId;
  await setModelProfileField("anthropic", model, { field: "priority", value: 5 }, dir);
  const stored = loadStoredModelProfiles(dir);
  expect(Object.keys(stored).filter((key) => stored[key]!.providerId === "anthropic")).toEqual([profileKey("anthropic", model)]);
});

// Round 2 (LOG-R2-W2-F-002): a live refresh of a further account fills the fields the gateway omits
// from its TYPE's curated seed, like the first account does.
test("a live refresh of a further openai account keeps the type's curated price, context and tier", async () => {
  const dir = await tempDir("keryx-model-profile-account-refresh-");
  const curated = Object.values(curatedSeedProfiles(new Date(0).toISOString())).find(
    (p) => p.providerId === "openai" && p.priceInputPerMillion.value !== "unknown",
  )!;
  const account = addProviderAccount("openai", { apiKey: "test-only-second" }, dir);
  await refreshModelProfiles("openai", [curated.modelId], {}, { dir });
  await refreshModelProfiles(account, [curated.modelId], {}, { dir });
  const stored = loadStoredModelProfiles(dir);
  const first = stored[profileKey("openai", curated.modelId)]!;
  const second = stored[profileKey(account, curated.modelId)]!;
  expect(second.priceInputPerMillion.value).toBe(curated.priceInputPerMillion.value);
  expect(second.priceInputPerMillion).toEqual(first.priceInputPerMillion);
  expect(second.contextLength).toEqual(first.contextLength);
  expect(second.strengthTier).toEqual(first.strengthTier);
  // A second refresh (the update path) keeps it too.
  await refreshModelProfiles(account, [curated.modelId], {}, { dir });
  expect(loadStoredModelProfiles(dir)[profileKey(account, curated.modelId)]!.priceInputPerMillion).toEqual(first.priceInputPerMillion);
});

// ---------------------------------------------------------------------------
// ADR-0001: curated values live in code. A row written by an earlier build holds
// copies of the old seed figures; they read as the seed's current ones.
// ---------------------------------------------------------------------------

/** A stored `claude-opus-5-5` row as written over the former seed figures, plus `over`. */
async function writeStaleRow(dir: string, providerId: string, over: Partial<ModelProfile> = {}): Promise<string> {
  const seed = curatedSeedProfiles("2026-09-25T00:00:00.000Z")[profileKey("anthropic", "claude-opus-5-5")]!;
  const key = profileKey(providerId, "claude-opus-5-5");
  const row: ModelProfile = {
    ...seed,
    providerId,
    priceInputPerMillion: { value: 15, source: "curated" },
    priceOutputPerMillion: { value: 75, source: "curated" },
    contextLength: { value: 200_000, source: "curated" },
    priority: { value: -15, source: "auto" },
    ...over,
  };
  await writeFile(modelProfilesFilePath(dir), JSON.stringify({ [key]: row }));
  return key;
}

const currentFigures = {
  priceInputPerMillion: { value: 4, source: "curated" },
  priceOutputPerMillion: { value: 20, source: "curated" },
  contextLength: { value: 1_000_000, source: "curated" },
} as const;

test("a stored curated column reads as the seed's current figure, and auto priority follows it", async () => {
  const dir = await tempDir("keryx-model-profile-stale-seed-");
  const key = await writeStaleRow(dir, "anthropic");

  expect(loadModelProfiles(dir)[key]).toMatchObject({ ...currentFigures, priority: { value: -4, source: "auto" } });
  // A read never writes.
  expect(loadStoredModelProfiles(dir)[key]!.contextLength.value).toBe(200_000);
  // The next write starts from the current figures.
  await setModelProfileField("anthropic", "claude-opus-5-5", { field: "tier", value: "light" }, dir);
  expect(loadStoredModelProfiles(dir)[key]).toMatchObject({ ...currentFigures, strengthTier: { value: "light", source: "operator" } });
});

test("operator, reported and measured columns are never replaced by the seed", async () => {
  const dir = await tempDir("keryx-model-profile-stale-kept-");
  const kept = {
    priceInputPerMillion: { value: 15, source: "operator" },
    priceOutputPerMillion: { value: 75, source: "reported" },
    contextLength: { value: 200_000, source: "measured" },
    priority: { value: 999, source: "operator" },
  } as const;
  const key = await writeStaleRow(dir, "anthropic", kept);
  expect(loadModelProfiles(dir)[key]).toMatchObject(kept);
});

test("an operator priority survives, and auto priority uses an operator price beside a stale curated column", async () => {
  const dir = await tempDir("keryx-model-profile-stale-priority-");
  let key = await writeStaleRow(dir, "anthropic", { priority: { value: 999, source: "operator" } });
  expect(loadModelProfiles(dir)[key]).toMatchObject({ ...currentFigures, priority: { value: 999, source: "operator" } });

  key = await writeStaleRow(dir, "anthropic", { priceInputPerMillion: { value: 7, source: "operator" } });
  expect(loadModelProfiles(dir)[key]!.priority).toEqual({ value: -7, source: "auto" });
});

test("a further account's stored curated columns follow its type's seed", async () => {
  const dir = await tempDir("keryx-model-profile-stale-account-");
  const account = addProviderAccount("anthropic", { apiKey: "test-only-second" }, dir);
  const key = await writeStaleRow(dir, account);
  expect(loadModelProfiles(dir)[key]).toMatchObject(currentFigures);
});
