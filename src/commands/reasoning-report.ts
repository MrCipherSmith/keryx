// Flow 550 (ADR-0001 P3, AC7): what `/reasoning` says in every host (readline shell,
// TUI, ACP). Two facts, each from the place the request takes it from:
//   - the level on the wire: the provider the session sends with
//     (`ProviderPort.reasoningEffortSent`), the code that builds the request;
//   - the model's own default effort (the `model` tier): its capability profile,
//     loaded WITHOUT the global effort from the store the agent loop reads
//     (`AgentDeps.modelProfileDir`), once per command.
// The wording is the hosts'; the routing layer keeps only the shape of the answer.
import type { ProviderPort } from "../harness/provider/types";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import type { ReasoningEffortNotSentReason, ReasoningEffortSupport } from "../harness/routing/reasoning-effort-support";
import type { ReasoningEffortLevel } from "../lib/reasoning-effort";

const NOT_SENT_TEXT: Readonly<Record<ReasoningEffortNotSentReason, string>> = {
  off: "reasoning effort is off",
  "no-levels": "keryx knows no effort levels for this model",
  "no-wire": "keryx knows no effort field for this model on its API",
  "reserved-path": "the model's effort field names a request field keryx never lets a profile write",
};

/**
 * The one line every host prints for a level: `<label> gets <level>` (with the ask and
 * the accepted levels when it was clamped), why nothing is sent, or that the provider's
 * `reasoning.requestParams` sets the field instead.
 */
export function formatReasoningEffortSupport(label: string, requested: ReasoningEffortLevel, support: ReasoningEffortSupport): string {
  if (support.kind === "overridden") {
    return `${label}: the provider's reasoning.requestParams sets ${support.key} on every request, so /reasoning does not change what is sent`;
  }
  if (support.kind === "not-sent") return `${label}: no effort is sent — ${NOT_SENT_TEXT[support.reason]}`;
  if (support.clampedFrom === undefined) return `${label} gets ${support.level}`;
  const accepts = support.accepted !== undefined && support.accepted.length > 0 ? `; accepts ${support.accepted.join(", ")}` : "";
  return `${label} gets ${support.level} (asked ${requested}${accepts})`;
}

/** The model a host's `/reasoning` speaks about, and the provider its requests go through. */
export interface ReasoningCommandModel {
  readonly providerId: string;
  readonly modelId: string;
  /** Config dir holding `model-profiles.json`: the one the agent loop reads (`AgentDeps.modelProfileDir`). */
  readonly dir?: string | undefined;
  /** The provider the session sends with; the only source of what is sent. */
  readonly provider?: Pick<ProviderPort, "reasoningEffortSent"> | undefined;
}

/** The model a host's agent deps run, or `undefined` while they name none. */
export function reasoningCommandModelOf(deps: {
  readonly provider?: Pick<ProviderPort, "reasoningEffortSent"> | undefined;
  readonly providerId?: string | undefined;
  readonly modelId?: string | undefined;
  readonly modelProfileDir?: string | undefined;
}): ReasoningCommandModel | undefined {
  return deps.providerId === undefined || deps.modelId === undefined
    ? undefined
    : { providerId: deps.providerId, modelId: deps.modelId, dir: deps.modelProfileDir, provider: deps.provider };
}

/** What one `/reasoning` command reads. Build one per command: it loads the profile at most once. */
export interface ReasoningCommandReport {
  /** The model's own default effort (the `model` tier), `undefined` when it has none or no profile loads. */
  ownDefault(): ReasoningEffortLevel | undefined;
  /** The support line for `level`, `undefined` when the provider cannot say what it sends. */
  supportLine(level: ReasoningEffortLevel): string | undefined;
  /**
   * The lines after `/reasoning <level>`: what the model gets, and, when the level was
   * saved as the global default (readline shell, TUI) while the model has its own
   * default, that the model's default applies again after a restart.
   */
  setLines(level: ReasoningEffortLevel, options: { readonly saved: boolean }): string[];
}

/** A {@link ReasoningCommandReport} for `model` (`undefined`: no model, so no lines and no default). `load` is a test seam. */
export function reasoningCommandReport(
  model: ReasoningCommandModel | undefined,
  load: typeof loadModelCapabilityProfile = loadModelCapabilityProfile,
): ReasoningCommandReport {
  let loaded = false;
  let own: ReasoningEffortLevel | undefined;
  const ownDefault = (): ReasoningEffortLevel | undefined => {
    if (!loaded && model !== undefined) {
      loaded = true;
      try {
        const { defaultEffort } = load(model.providerId, model.modelId, model.dir === undefined ? {} : { dir: model.dir }).reasoning;
        own = defaultEffort.value === "unknown" ? undefined : defaultEffort.value;
      } catch {
        own = undefined;
      }
    }
    return own;
  };
  const supportLine = (level: ReasoningEffortLevel): string | undefined => {
    const support = model?.provider?.reasoningEffortSent?.(model.modelId, level);
    return support === undefined || model === undefined ? undefined : formatReasoningEffortSupport(`${model.providerId}/${model.modelId}`, level, support);
  };
  return {
    ownDefault,
    supportLine,
    setLines: (level, options) => {
      const lines: string[] = [];
      const support = supportLine(level);
      if (support !== undefined) lines.push(support);
      const modelDefault = options.saved ? ownDefault() : undefined;
      if (modelDefault !== undefined) lines.push(`saved as the global default; after a restart this model's own default (${modelDefault}) applies`);
      return lines;
    },
  };
}
