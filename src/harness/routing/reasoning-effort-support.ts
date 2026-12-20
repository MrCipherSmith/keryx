// ADR-0001 model profiles, flow P3: what a requested reasoning effort actually does
// for one model. Pure and read-only, and it mirrors what the request builders
// send, so `/reasoning` in every host can say it instead of promising it:
// the native adapters (anthropic-messages, responses, gemini) always send a level
// (`effectiveReasoningEffort(profile, requested) ?? requested`); the
// chat-completions compat engine sends one only where the profile declares a
// `field` wire AND knows the levels (see `writeReasoningEffort` in
// `openai-compat-provider.ts`). Nothing else is sent.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ModelCapabilityProfile } from "./model-capability";
import { effectiveReasoningEffort, loadModelCapabilityProfile } from "./model-capability-resolve";

export type ReasoningEffortNotSentReason = "off" | "no-levels" | "no-wire" | "unknown-api";

export type ReasoningEffortSupport =
  | {
      readonly kind: "sent";
      /** The level on the wire. */
      readonly level: ReasoningEffortLevel;
      /** Set only when `level` differs from what was asked. */
      readonly clampedFrom?: ReasoningEffortLevel;
      /** The levels the model accepts, when the profile knows them. */
      readonly accepted?: readonly ReasoningEffortLevel[];
    }
  | { readonly kind: "not-sent"; readonly reason: ReasoningEffortNotSentReason };

function knownLevels(profile: ModelCapabilityProfile): readonly ReasoningEffortLevel[] | undefined {
  const { value } = profile.reasoning.levels;
  return value === "unknown" || value.length === 0 ? undefined : value;
}

/** What a request asking `requested` sends for this model. */
export function reasoningEffortSupport(profile: ModelCapabilityProfile, requested: ReasoningEffortLevel): ReasoningEffortSupport {
  if (requested === "off") return { kind: "not-sent", reason: "off" };
  const api = profile.api.value;
  const accepted = knownLevels(profile);
  const withClamp = (level: ReasoningEffortLevel): ReasoningEffortSupport => ({
    kind: "sent",
    level,
    ...(level !== requested ? { clampedFrom: requested } : {}),
    ...(accepted !== undefined ? { accepted } : {}),
  });
  if (api === "anthropic-messages" || api === "responses" || api === "gemini") {
    return withClamp(effectiveReasoningEffort(profile, requested) ?? requested);
  }
  if (api === "chat-completions") {
    const wire = profile.reasoning.wire.value;
    if (wire === "unknown" || wire.kind !== "field") return { kind: "not-sent", reason: "no-wire" };
    const level = effectiveReasoningEffort(profile, requested);
    return level === undefined ? { kind: "not-sent", reason: "no-levels" } : withClamp(level);
  }
  // `ollama` is the Chat Completions engine today; an api this module does not know sends nothing it can vouch for.
  return { kind: "not-sent", reason: api === "ollama" ? "no-wire" : "unknown-api" };
}

const NOT_SENT_TEXT: Readonly<Record<ReasoningEffortNotSentReason, string>> = {
  off: "reasoning effort is off",
  "no-levels": "keryx knows no effort levels for this model",
  "no-wire": "keryx knows no effort field for this model on its API",
  "unknown-api": "keryx does not know which API this model uses",
};

/**
 * The one line every host prints after `/reasoning`: `<label> gets <level>` (with the
 * ask and the accepted levels when it was clamped), or why nothing is sent.
 */
export function formatReasoningEffortSupport(label: string, requested: ReasoningEffortLevel, support: ReasoningEffortSupport): string {
  if (support.kind === "not-sent") return `${label}: no effort is sent — ${NOT_SENT_TEXT[support.reason]}`;
  if (support.clampedFrom === undefined) return `${label} gets ${support.level}`;
  const accepts = support.accepted !== undefined && support.accepted.length > 0 ? `; accepts ${support.accepted.join(", ")}` : "";
  return `${label} gets ${support.level} (asked ${requested}${accepts})`;
}

/** {@link reasoningEffortSupport} and {@link formatReasoningEffortSupport} in one step, labelled `provider/model`. */
export function describeReasoningEffortSupport(profile: ModelCapabilityProfile, requested: ReasoningEffortLevel): string {
  return formatReasoningEffortSupport(`${profile.providerId}/${profile.modelId}`, requested, reasoningEffortSupport(profile, requested));
}

/** The model a host's `/reasoning` speaks about; `dir` is the config dir holding `model-profiles.json`. */
export interface ReasoningModelRef {
  readonly providerId: string;
  readonly modelId: string;
  readonly dir?: string | undefined;
}

/** The model a host's deps run, or `undefined` while they name none. */
export function reasoningModelOf(deps: {
  readonly providerId?: string | undefined;
  readonly modelId?: string | undefined;
  readonly modelProfileDir?: string | undefined;
}): ReasoningModelRef | undefined {
  return deps.providerId === undefined || deps.modelId === undefined
    ? undefined
    : { providerId: deps.providerId, modelId: deps.modelId, dir: deps.modelProfileDir };
}

/**
 * The model's profile WITHOUT the global effort, so `reasoning.defaultEffort` is the
 * model's own (the tier `/reasoning` names `model`). `undefined` when it cannot be loaded.
 */
function ownProfile(model: ReasoningModelRef): ModelCapabilityProfile | undefined {
  try {
    return loadModelCapabilityProfile(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir });
  } catch {
    return undefined;
  }
}

/** The model's own default effort, `undefined` when it has none (or no profile). Feed it to `describeReasoningEffortSource` as `modelDefault`. */
export function modelOwnDefaultEffort(model: ReasoningModelRef | undefined): ReasoningEffortLevel | undefined {
  if (model === undefined) return undefined;
  const { defaultEffort } = ownProfile(model)?.reasoning ?? {};
  return defaultEffort === undefined || defaultEffort.value === "unknown" ? undefined : defaultEffort.value;
}

/** The support line for `requested` on this model, or `undefined` when its profile cannot be loaded. */
export function reasoningSupportLine(model: ReasoningModelRef | undefined, requested: ReasoningEffortLevel): string | undefined {
  const profile = model === undefined ? undefined : ownProfile(model);
  return profile === undefined ? undefined : describeReasoningEffortSupport(profile, requested);
}

/**
 * The lines every host prints after `/reasoning <level>`: what the current model gets,
 * and, when the level was saved as the global default (readline shell, TUI) while the
 * model has its own default, that the model's default applies again after a restart.
 */
export function reasoningSetLines(model: ReasoningModelRef | undefined, level: ReasoningEffortLevel, options: { readonly saved: boolean }): string[] {
  const lines: string[] = [];
  const support = reasoningSupportLine(model, level);
  if (support !== undefined) lines.push(support);
  const own = modelOwnDefaultEffort(model);
  if (options.saved && own !== undefined) {
    lines.push(`saved as the global default; after a restart this model's own default (${own}) applies`);
  }
  return lines;
}
