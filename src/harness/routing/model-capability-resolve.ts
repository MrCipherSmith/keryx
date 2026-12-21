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
// disk-reading wrapper. The cost estimate, the rewrite gate, the context window,
// `/status` and the Chat Completions engine read the result.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import { providerTypeOf } from "../../lib/provider-accounts";
import { OPENAI_COMPAT_PROVIDERS } from "../../lib/provider-registry";
import {
  CAPABILITY_EFFORT_LEVELS,
  type CapabilityField,
  type CapabilityFieldPath,
  type CapabilityValues,
  type ModelCapabilityProfile,
  type ModelQuirks,
  type PartialCapabilities,
  type ResolvedSource,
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

function globRegExp(glob: string, flags: string): RegExp {
  const source = glob
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, flags);
}

interface MatchTarget {
  readonly provider: string;
  readonly model: string;
  readonly host: string | undefined;
}

function rowMatches(row: CuratedCapabilityRow, target: MatchTarget): boolean {
  if (row.host !== undefined && row.host !== target.host) return false;
  // Model ids match in any case, as the adapters' own family regexes do. Provider
  // ids are compared exactly by `makeProvider` and the cost estimate.
  if (!globRegExp(row.provider, row.providerAnyCase === true ? "i" : "").test(target.provider)) return false;
  if (!globRegExp(row.model, "i").test(target.model)) return false;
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
  // OpenRouter spells an alias that follows a vendor's newest model `~anthropic/claude-opus-latest`.
  const vendor = modelId.slice(0, slash).toLowerCase().replace(/^~/, "");
  if (!Object.hasOwn(GATEWAY_VENDOR_FAMILIES, vendor)) return undefined;
  const family = GATEWAY_VENDOR_FAMILIES[vendor]!;
  const bare = modelId.slice(slash + 1);
  if (family.models !== undefined && !family.models.test(bare)) return undefined;
  return { provider: family.provider, model: family.modelId?.(bare) ?? bare, host: family.host };
}

const isInheritedPath = (path: CapabilityFieldPath): boolean => path === "quirks" || path.startsWith("reasoning.");

/**
 * A family row's value for a gateway model. Two quirks are rules of the vendor's own API
 * endpoint, not of the model, so they do not pass through: a gateway takes a temperature,
 * and a tool round without its reasoning, for every model it serves.
 */
function inheritedValue<K extends CapabilityFieldPath>(row: CuratedCapabilityRow, path: K): CapabilityValues[K] | undefined {
  const value = row.values[path] as CapabilityValues[K] | undefined;
  if (path !== "quirks" || value === undefined) return value;
  const { temperature: _temperature, requiresToolReplay: _requiresToolReplay, ...rest } = value as ModelQuirks;
  return Object.keys(rest).length === 0 ? undefined : (rest as CapabilityValues[K]);
}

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

/** The stored value of `path` if it came from `source`: its `capabilities` entry, else its column. */
function storedFrom<K extends CapabilityFieldPath>(
  stored: ModelProfile | undefined,
  path: K,
  source: "operator" | "measured" | "reported" | "curated",
): Resolved<CapabilityValues[K]> | undefined {
  const entry = stored?.capabilities?.[path];
  if (entry !== undefined && entry.source === source) return { value: entry.value as CapabilityValues[K], source };
  const column = columnOf(stored, path);
  return column !== undefined && column.value !== "unknown" && column.source === source ? { value: column.value as CapabilityValues[K], source } : undefined;
}

export function resolveModelCapability(input: ResolveCapabilityInput): ModelCapabilityProfile {
  const providerType = input.providerType ?? input.providerId;
  const rows = input.rows ?? CURATED_CAPABILITY_ROWS;
  const own = matchCapabilityRows({ provider: providerType, model: input.modelId, host: hostOf(input.baseUrl) }, rows);
  const familyTarget = gatewayFamilyTarget(providerType, input.modelId);
  const family = familyTarget === undefined ? [] : matchCapabilityRows(familyTarget, rows);
  // Every value any layer holds for `path`, highest first. The universal `*/*`
  // row is in both row lists; a second copy changes nothing.
  const layered = <K extends CapabilityFieldPath>(path: K): Resolved<CapabilityValues[K]>[] => {
    const session = input.session?.[path] as CapabilityValues[K] | undefined;
    const live = input.reported?.[path] as CapabilityValues[K] | undefined;
    const found: (Resolved<CapabilityValues[K]> | undefined)[] = [
      session === undefined ? undefined : { value: session, source: "session" },
      storedFrom(input.stored, path, "operator"),
      storedFrom(input.stored, path, "measured"),
      live === undefined ? undefined : { value: live, source: "reported" },
      storedFrom(input.stored, path, "reported"),
      storedFrom(input.stored, path, "curated"),
    ];
    const addRow = (row: CuratedCapabilityRow, value: CapabilityValues[K] | undefined): void => {
      if (value !== undefined) found.push({ value, source: "curated", pattern: patternOf(row) });
    };
    for (const row of own) addRow(row, row.values[path] as CapabilityValues[K] | undefined);
    if (isInheritedPath(path)) for (const row of family) addRow(row, inheritedValue(row, path));
    if (path === "reasoning.defaultEffort" && input.globalEffort !== undefined) {
      found.push({ value: input.globalEffort as CapabilityValues[K], source: "operator" });
    }
    return found.filter((entry) => entry !== undefined);
  };

  const field = <K extends CapabilityFieldPath>(path: K): CapabilityField<CapabilityValues[K]> => layered(path)[0] ?? unknownField;

  // Quirks are independent flags, so a higher layer overrides only the keys it
  // sets; the source is the highest layer that contributed.
  const quirks = (): CapabilityField<ModelQuirks> => {
    const found = layered("quirks");
    const top = found[0];
    if (top === undefined) return unknownField;
    return { ...top, value: found.reduceRight<ModelQuirks>((merged, entry) => ({ ...merged, ...entry.value }), {}) };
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
    quirks: quirks(),
  };
}

/**
 * The level to send for a requested one. `levels` and `clamp` resolve on their
 * own, so a higher layer can widen or narrow `levels` while a curated `clamp`
 * stays; `levels` wins. A consumer must use this, never `clamp` alone:
 * the request if accepted, else its clamp target if accepted, else the nearest
 * accepted level below it, else the lowest. `undefined` when the levels are
 * unknown or empty (no effort control) — send what is sent today.
 */
export function effectiveReasoningEffort(profile: ModelCapabilityProfile, requested: ReasoningEffortLevel): ReasoningEffortLevel | undefined {
  if (requested === "off") return "off";
  const { levels, clamp } = profile.reasoning;
  if (levels.value === "unknown" || levels.value.length === 0) return undefined;
  const accepted = levels.value;
  if (accepted.includes(requested)) return requested;
  const clamped = clamp.value === "unknown" ? undefined : clamp.value[requested];
  if (clamped !== undefined && accepted.includes(clamped)) return clamped;
  const rank = (level: ReasoningEffortLevel): number => CAPABILITY_EFFORT_LEVELS.indexOf(level);
  const ordered = [...accepted].sort((a, b) => rank(a) - rank(b));
  return ordered.filter((level) => rank(level) < rank(requested)).at(-1) ?? ordered[0];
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
  /**
   * The URL the provider is actually called at. Default: the built-in registry's,
   * which misses an env override, an account's saved endpoint and a custom
   * provider; a consumer that constructs the adapter passes its own.
   */
  readonly baseUrl?: string;
  readonly reported?: PartialCapabilities;
  readonly session?: PartialCapabilities;
  readonly globalEffort?: ReasoningEffortLevel;
}

/** {@link resolveModelCapability} over the stored profiles. A malformed store reads as empty, leaving curated and unknown. */
export function loadModelCapabilityProfile(providerId: string, modelId: string, options: LoadCapabilityOptions = {}): ModelCapabilityProfile {
  const { dir, baseUrl, ...layers } = options;
  const providerType = providerTypeOf(providerId, dir);
  const registryBaseUrl = OPENAI_COMPAT_PROVIDERS.find((p) => p.name === providerType)?.baseUrl;
  const resolvedBaseUrl = baseUrl ?? registryBaseUrl;
  const stored: ModelProfile | undefined = loadModelProfiles(dir)[profileKey(providerId, modelId)];
  return resolveModelCapability({
    providerId,
    modelId,
    providerType,
    ...(resolvedBaseUrl !== undefined ? { baseUrl: resolvedBaseUrl } : {}),
    ...(stored !== undefined ? { stored } : {}),
    ...layers,
  });
}
