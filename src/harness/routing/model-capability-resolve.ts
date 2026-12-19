// ADR-0001 (docs/decisions/model-profiles) flow P1 — the layered resolver.
// Highest layer wins, per field:
//
//   session -> operator -> measured -> reported -> curated -> family default -> unknown
//
// "curated" and "family default" are both rows shipped in code; they differ only
// in how specific the match is (an exact id beats a pattern), so both report
// `curated` and name the row in `pattern`.
//
// `resolveModelCapability` is pure. `loadModelCapabilityProfile` is the thin
// disk-reading wrapper. No consumer reads either yet (P2+).
import type { ReasoningEffortLevel } from "../../commands/agent";
import { providerTypeOf } from "../../lib/provider-accounts";
import { OPENAI_COMPAT_PROVIDERS } from "../../lib/provider-registry";
import type {
  CapabilityField,
  CapabilityFieldPath,
  CapabilityValues,
  ModelCapabilityProfile,
  PartialCapabilities,
  ResolvedSource,
  StoredCapabilityFieldPath,
} from "./model-capability";
import {
  CURATED_CAPABILITY_ROWS,
  GATEWAY_PROVIDERS,
  GATEWAY_VENDOR_FAMILIES,
  type CuratedCapabilityRow,
} from "./model-capability-curated";
import { loadModelProfiles, profileKey, type ModelProfile, type NumericProfileField } from "./model-profile";

export interface ResolveCapabilityInput {
  readonly providerId: string;
  readonly modelId: string;
  /** The provider TYPE curated rows are keyed by; defaults to `providerId` (an account `openai-2` has type `openai`). */
  readonly providerType?: string;
  /** Base URL the provider is called at; host-matched rows need it. */
  readonly baseUrl?: string;
  /** The effective stored profile (`loadModelProfiles`): operator, measured and reported values, plus the curated window and price. */
  readonly stored?: ModelProfile;
  /** Fields a live `/models` call reported just now. */
  readonly reported?: PartialCapabilities;
  /** This session's own overrides (`/reasoning`, `/context`). */
  readonly session?: PartialCapabilities;
  /** `ShellConfig.reasoningEffort` / `KERYX_REASONING_EFFORT`: the default for a model with none of its own. */
  readonly globalEffort?: ReasoningEffortLevel;
  /** Test seam; production uses {@link CURATED_CAPABILITY_ROWS}. */
  readonly rows?: readonly CuratedCapabilityRow[];
}

// --- Pattern matching ---------------------------------------------------------

function globRegExp(glob: string): RegExp {
  const source = glob
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "i");
}

interface MatchTarget {
  readonly provider: string;
  readonly model: string;
  readonly host: string | undefined;
}

function rowMatches(row: CuratedCapabilityRow, target: MatchTarget): boolean {
  if (row.host !== undefined && row.host !== target.host) return false;
  if (!globRegExp(row.provider).test(target.provider) || !globRegExp(row.model).test(target.model)) return false;
  return row.modelTest === undefined || row.modelTest.test(target.model);
}

const literalLength = (glob: string): number => glob.replaceAll("*", "").length;

/** Compared left to right; the higher tuple is the more specific row. */
function specificity(row: CuratedCapabilityRow): readonly number[] {
  return [
    row.model.includes("*") ? 0 : 1,
    literalLength(row.model),
    // Only between equal globs: a regex narrows `*`, it does not outrank a longer literal pattern.
    row.modelTest === undefined ? 0 : 1,
    row.provider.includes("*") ? 0 : 1,
    literalLength(row.provider),
    row.host === undefined ? 0 : 1,
  ];
}

function compareSpecificity(a: CuratedCapabilityRow, b: CuratedCapabilityRow): number {
  const left = specificity(a);
  const right = specificity(b);
  for (let i = 0; i < left.length; i += 1) {
    const diff = (right[i] ?? 0) - (left[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The rows matching a provider/model, most specific first. Rows of equal
 * specificity keep their declared order, so the first one declared wins.
 */
export function matchCapabilityRows(
  target: { readonly provider: string; readonly model: string; readonly host?: string | undefined },
  rows: readonly CuratedCapabilityRow[] = CURATED_CAPABILITY_ROWS,
): CuratedCapabilityRow[] {
  const full: MatchTarget = { provider: target.provider, model: target.model, host: target.host };
  return rows.filter((row) => rowMatches(row, full)).sort(compareSpecificity);
}

function hostOf(baseUrl: string | undefined): string | undefined {
  if (baseUrl === undefined) return undefined;
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return undefined;
  }
}

/** The vendor family a gateway model inherits `reasoning.*` and `quirks` from, or `undefined`. */
function gatewayFamilyTarget(providerType: string, modelId: string): MatchTarget | undefined {
  if (!GATEWAY_PROVIDERS.has(providerType)) return undefined;
  const slash = modelId.indexOf("/");
  if (slash <= 0) return undefined;
  const vendor = modelId.slice(0, slash).toLowerCase();
  if (!Object.hasOwn(GATEWAY_VENDOR_FAMILIES, vendor)) return undefined;
  const family = GATEWAY_VENDOR_FAMILIES[vendor]!;
  const bare = modelId.slice(slash + 1);
  return { provider: family.provider, model: family.modelId?.(bare) ?? bare, host: family.host };
}

const isInheritedPath = (path: CapabilityFieldPath): boolean => path === "quirks" || path.startsWith("reasoning.");

function patternOf(row: CuratedCapabilityRow): string {
  return `${row.provider}/${row.model}${row.host === undefined ? "" : `@${row.host}`}`;
}

// --- Layers -------------------------------------------------------------------

const unknownField = { value: "unknown", source: "unknown" } as const;

interface Resolved<T> {
  readonly value: T;
  readonly source: Exclude<ResolvedSource, "unknown">;
  readonly pattern?: string;
}

function columnOf(stored: ModelProfile | undefined, path: CapabilityFieldPath): NumericProfileField | undefined {
  if (path === "context.window") return stored?.contextLength;
  if (path === "price.input") return stored?.priceInputPerMillion;
  if (path === "price.output") return stored?.priceOutputPerMillion;
  return undefined;
}

/** The stored value of `path` if it came from `source`. */
function storedFrom<K extends CapabilityFieldPath>(
  stored: ModelProfile | undefined,
  path: K,
  source: "operator" | "measured" | "reported" | "curated",
): Resolved<CapabilityValues[K]> | undefined {
  const column = columnOf(stored, path);
  if (column !== undefined) {
    return column.value !== "unknown" && column.source === source ? { value: column.value as CapabilityValues[K], source } : undefined;
  }
  const entry = stored?.capabilities?.[path as StoredCapabilityFieldPath];
  return entry !== undefined && entry.source === source ? { value: entry.value as CapabilityValues[K], source } : undefined;
}

export function resolveModelCapability(input: ResolveCapabilityInput): ModelCapabilityProfile {
  const providerType = input.providerType ?? input.providerId;
  const rows = input.rows ?? CURATED_CAPABILITY_ROWS;
  const own = matchCapabilityRows({ provider: providerType, model: input.modelId, host: hostOf(input.baseUrl) }, rows);
  const familyTarget = gatewayFamilyTarget(providerType, input.modelId);
  const family = familyTarget === undefined ? [] : matchCapabilityRows(familyTarget, rows);
  // The universal `*/*` row is in both lists; a second copy changes nothing.
  const fromRows = <K extends CapabilityFieldPath>(path: K): Resolved<CapabilityValues[K]> | undefined => {
    const candidates = isInheritedPath(path) ? [...own, ...family] : own;
    for (const row of candidates) {
      const value = row.values[path] as CapabilityValues[K] | undefined;
      if (value !== undefined) return { value, source: "curated", pattern: patternOf(row) };
    }
    return undefined;
  };

  const field = <K extends CapabilityFieldPath>(path: K): CapabilityField<CapabilityValues[K]> => {
    const session = input.session?.[path] as CapabilityValues[K] | undefined;
    if (session !== undefined) return { value: session, source: "session" };
    const live = input.reported?.[path] as CapabilityValues[K] | undefined;
    return (
      storedFrom(input.stored, path, "operator") ??
      storedFrom(input.stored, path, "measured") ??
      (live !== undefined ? { value: live, source: "reported" as const } : undefined) ??
      storedFrom(input.stored, path, "reported") ??
      storedFrom(input.stored, path, "curated") ??
      fromRows(path) ??
      (path === "reasoning.defaultEffort" && input.globalEffort !== undefined
        ? { value: input.globalEffort as CapabilityValues[K], source: "operator" as const }
        : unknownField)
    );
  };

  return {
    providerId: input.providerId,
    modelId: input.modelId,
    api: field("api"),
    context: {
      window: field("context.window"),
      maxOutput: field("context.maxOutput"),
      compactAt: field("context.compactAt"),
    },
    reasoning: {
      levels: field("reasoning.levels"),
      defaultEffort: field("reasoning.defaultEffort"),
      clamp: field("reasoning.clamp"),
      wire: field("reasoning.wire"),
      replay: field("reasoning.replay"),
    },
    cache: {
      mode: field("cache.mode"),
      keyTransport: field("cache.keyTransport"),
      readRatio: field("cache.readRatio"),
      writeRatio: field("cache.writeRatio"),
      rewriteReadRatio: field("cache.rewriteReadRatio"),
    },
    price: { input: field("price.input"), output: field("price.output") },
    quirks: field("quirks"),
  };
}

/**
 * The cached/uncached ratio the rewrite gate should use: a ratio someone set or
 * measured for this model, else the gate's own curated assumption, else the
 * billing ratio. `undefined` when none is known — today's fallback is then 0.5.
 */
export function rewriteGateReadRatio(profile: ModelCapabilityProfile): number | undefined {
  const { readRatio, rewriteReadRatio } = profile.cache;
  if (readRatio.source !== "unknown" && readRatio.source !== "curated" && rewriteReadRatio.source === "curated") return readRatio.value;
  if (rewriteReadRatio.value !== "unknown") return rewriteReadRatio.value;
  return readRatio.value === "unknown" ? undefined : readRatio.value;
}

export interface LoadCapabilityOptions {
  /** Config dir seam (tests); default = the real one. */
  readonly dir?: string;
  readonly baseUrl?: string;
  readonly reported?: PartialCapabilities;
  readonly session?: PartialCapabilities;
  readonly globalEffort?: ReasoningEffortLevel;
}

/** {@link resolveModelCapability} over the stored profiles. An unreadable store means curated and unknown only. */
export function loadModelCapabilityProfile(providerId: string, modelId: string, options: LoadCapabilityOptions = {}): ModelCapabilityProfile {
  const { dir, baseUrl, ...layers } = options;
  const providerType = providerTypeOf(providerId, dir);
  const registryBaseUrl = OPENAI_COMPAT_PROVIDERS.find((p) => p.name === providerType)?.baseUrl;
  const resolvedBaseUrl = baseUrl ?? registryBaseUrl;
  let stored: ModelProfile | undefined;
  try {
    stored = loadModelProfiles(dir)[profileKey(providerId, modelId)];
  } catch {
    stored = undefined;
  }
  return resolveModelCapability({
    providerId,
    modelId,
    providerType,
    ...(resolvedBaseUrl !== undefined ? { baseUrl: resolvedBaseUrl } : {}),
    ...(stored !== undefined ? { stored } : {}),
    ...layers,
  });
}
