// ADR-0001 model profiles, flow P5 — what `/status` says about the selected
// model's capability profile, and when it suggests `keryx model probe`.
//
// Reads the stored profile only: no network call, and no import of the probe
// itself (owner decision 3: `/status` suggests the probe, never runs it).
import type { CapabilityField, ModelCapabilityProfile } from "../harness/routing/model-capability";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import { OPENAI_CODEX_TYPE } from "../lib/codex-type";
import { providerTypeOf } from "../lib/provider-accounts";
import { providerByName } from "./providers";

/** The profile fields `keryx model probe` can fill. */
export const PROBE_MEASURABLE_FIELDS = ["context.window", "reasoning.levels", "cache.mode", "quirks"] as const;
export type ProbeMeasurableField = (typeof PROBE_MEASURABLE_FIELDS)[number];

/** Provider types with their own adapter and no OpenAI-compatible endpoint the probe could call. */
const NATIVE_TYPES: ReadonlySet<string> = new Set(["anthropic", "gemini", "ollama", "fake", OPENAI_CODEX_TYPE]);

/** True when `keryx model probe` can reach this provider: an OpenAI-compatible registry or custom entry. */
export function isProbeableProvider(providerId: string, dir?: string): boolean {
  if (NATIVE_TYPES.has(providerTypeOf(providerId, dir))) return false;
  return providerByName(providerId, dir) !== undefined;
}

function fieldOf(profile: ModelCapabilityProfile, path: ProbeMeasurableField): CapabilityField<unknown> {
  switch (path) {
    case "context.window":
      return profile.context.window;
    case "reasoning.levels":
      return profile.reasoning.levels;
    case "cache.mode":
      return profile.cache.mode;
    case "quirks":
      return profile.quirks;
  }
}

/** The probe measures two of the quirks; a curated row that states another one leaves them unknown. */
function knowsProbedQuirk({ quirks: { value } }: ModelCapabilityProfile): boolean {
  return value !== "unknown" && (value.maxTokensField !== undefined || value.rejectsUnknownFields !== undefined);
}

/** The probe-measurable fields no layer knows for this model. */
export function unknownProbeFields(profile: ModelCapabilityProfile): ProbeMeasurableField[] {
  return PROBE_MEASURABLE_FIELDS.filter((path) => (path === "quirks" ? !knowsProbedQuirk(profile) : fieldOf(profile, path).source === "unknown"));
}

function formatValue(value: unknown): string {
  if (Array.isArray(value)) return value.length === 0 ? "none" : value.join(",");
  if (typeof value === "number") return value.toLocaleString("en-US");
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
}

/** `value (source)`, or `unknown`. */
export function formatCapabilityField(field: CapabilityField<unknown>): string {
  return field.source === "unknown" ? "unknown" : `${formatValue(field.value)} (${field.source})`;
}

export interface ModelProfileRow {
  readonly label: string;
  readonly value: string;
}

/**
 * `/status` rows for a resolved profile: the effective API, effort levels,
 * window, compaction point and cache mode with their sources, and — only when a
 * probe-measurable field is unknown and the provider can be probed — the command
 * that would measure it.
 */
export function modelProfileStatusRows(profile: ModelCapabilityProfile, probeable: boolean): ModelProfileRow[] {
  const summary = [
    `api ${formatCapabilityField(profile.api)}`,
    `effort ${formatCapabilityField(profile.reasoning.levels)}`,
    `window ${formatCapabilityField(profile.context.window)}`,
    `compact at ${formatCapabilityField(profile.context.compactAt)}`,
    `cache ${formatCapabilityField(profile.cache.mode)}`,
  ].join(" · ");
  const rows: ModelProfileRow[] = [{ label: "Model profile", value: summary }];
  const unknown = unknownProbeFields(profile);
  if (probeable && unknown.length > 0) {
    rows.push({
      label: "Probe",
      value: `${unknown.join(", ")} unknown: run \`keryx model probe ${profile.providerId}/${profile.modelId}\` to measure (about a dozen short requests)`,
    });
  }
  return rows;
}

export interface ModelProfileStatusInput {
  readonly providerId: string;
  readonly modelId: string;
  /** The window `/status` already shows (live or the loop's), so a known window is not reported as unknown. */
  readonly contextWindow?: number | undefined;
  /** Config dir holding `model-profiles.json`; default = the real one. */
  readonly dir?: string | undefined;
}

/** {@link modelProfileStatusRows} over the stored profile. Empty when it cannot be read. Never throws. */
export function loadModelProfileStatusRows(input: ModelProfileStatusInput): ModelProfileRow[] {
  const { providerId, modelId, contextWindow, dir } = input;
  if (providerId.length === 0 || modelId.length === 0) return [];
  try {
    const profile = loadModelCapabilityProfile(providerId, modelId, {
      ...(dir !== undefined ? { dir } : {}),
      ...(contextWindow !== undefined ? { reported: { "context.window": contextWindow } } : {}),
    });
    return modelProfileStatusRows(profile, isProbeableProvider(providerId, dir));
  } catch {
    return [];
  }
}
