// ADR-0001 model profiles, flow P3: the shape of "what a requested reasoning effort
// becomes on the wire" for one model. Pure: no I/O and no wording.
//
// The answer itself comes from the provider that builds the request
// (`ProviderPort.reasoningEffortSent`): the compat engine reports from the same rule
// it writes the payload with (`compatReasoningEffortOnWire`), and each native
// adapter reports its own clamp. So `/reasoning` and the request read one source and
// cannot disagree. The host wording lives in `src/commands/reasoning-report.ts`.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";

/**
 * Why a request carries no effort: it was `off`, the model's levels are unknown, its
 * effort field is unknown, or the field it names is one keryx never lets a profile
 * write (a payload key the request depends on, or a prototype key).
 */
export type ReasoningEffortNotSentReason = "off" | "no-levels" | "no-wire" | "reserved-path";

export type ReasoningEffortSupport =
  | {
      readonly kind: "sent";
      /** The level on the wire. */
      readonly level: ReasoningEffortLevel;
      /** Set only when `level` differs from what was asked. */
      readonly clampedFrom?: ReasoningEffortLevel;
      /** The levels the model accepts, when the provider knows them. */
      readonly accepted?: readonly ReasoningEffortLevel[];
    }
  | { readonly kind: "not-sent"; readonly reason: ReasoningEffortNotSentReason }
  /**
   * The provider's own `reasoning.requestParams` sets `key`, the field the effort
   * would be written to, and replaces it on every request: the operator's value is
   * sent whatever level was asked.
   */
  | { readonly kind: "overridden"; readonly key: string };

/** A {@link ReasoningEffortSupport} that puts a level on the wire. */
export type ReasoningEffortSent = Extract<ReasoningEffortSupport, { readonly kind: "sent" }>;

/** The `sent` answer for `requested` going out as `level`. */
export function sentReasoningEffort(
  requested: ReasoningEffortLevel,
  level: ReasoningEffortLevel,
  accepted?: readonly ReasoningEffortLevel[],
): ReasoningEffortSent {
  return {
    kind: "sent",
    level,
    ...(level !== requested ? { clampedFrom: requested } : {}),
    ...(accepted !== undefined && accepted.length > 0 ? { accepted } : {}),
  };
}
