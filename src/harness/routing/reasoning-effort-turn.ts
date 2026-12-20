// ADR-0001 model profiles, flow P3: the effort a round asks for.
// Precedence (owner decision 1), highest first: this session's `/reasoning`
// level > the model's own `reasoning.defaultEffort` > `KERYX_REASONING_EFFORT` >
// `ShellConfig.reasoningEffort` > off. The host resolves the last three into one
// `effort` (see `resolveReasoningEffort`) and says which tier it came from; the
// model's default can only be read here, because the model can change mid-session.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ModelCapabilityProfile } from "./model-capability";

export interface TurnReasoningEffortInput {
  /** The host's resolved effort; `undefined` when it set none. */
  readonly effort: string | undefined;
  /** Which tier `effort` came from; only `"session"` outranks the model's default. */
  readonly source: "session" | "env" | "global" | "default" | undefined;
  /**
   * The model's profile, loaded WITHOUT the global effort, so its
   * `reasoning.defaultEffort` is the model's own (operator, measured, reported
   * or curated layer) or `unknown`. `undefined` when no profile could be resolved.
   */
  readonly profile: ModelCapabilityProfile | undefined;
}

/** The effort level (or the host's own value, untouched) one round requests. */
export function resolveTurnReasoningEffort(input: TurnReasoningEffortInput): string | undefined {
  const { effort, source, profile } = input;
  if (source === "session") return effort;
  const modelDefault: ReasoningEffortLevel | undefined =
    profile !== undefined && profile.reasoning.defaultEffort.source !== "unknown" ? profile.reasoning.defaultEffort.value : undefined;
  return modelDefault ?? effort;
}
