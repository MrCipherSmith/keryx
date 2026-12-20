// Flow 550 (ADR-0001 P3): the one rule for a reasoning effort on the Chat Completions
// compat engine — whether a request asking a level carries an effort, at which path
// and which level. The engine writes what it returns (`writeReasoningEffort`) and
// reports it (`OpenAiCompatEngine.reasoningEffortSent`), so `/reasoning` and the
// payload are one decision. Pure.
import type { ReasoningEffortLevel } from "../../../lib/reasoning-effort";
import type { ModelCapabilityProfile } from "../../routing/model-capability";
import { effectiveReasoningEffort } from "../../routing/model-capability-resolve";
import { sentReasoningEffort, type ReasoningEffortSent, type ReasoningEffortSupport } from "../../routing/reasoning-effort-support";

/**
 * Top-level payload keys the request's own shape and tool wiring depend on. Neither
 * a provider's `reasoning.requestParams` nor a model's effort wire may write them.
 */
export const RESERVED_COMPAT_PAYLOAD_KEYS: ReadonlySet<string> = new Set(["model", "messages", "stream", "tools"]);

/** Keys that reach an object's prototype: never written, at any depth. */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** True when a provider-supplied top-level key may be written into the payload. */
export function isWritableCompatPayloadKey(key: string): boolean {
  return !RESERVED_COMPAT_PAYLOAD_KEYS.has(key) && !PROTOTYPE_KEYS.has(key);
}

export type CompatReasoningEffortOnWire =
  /** Write `support.level` at `path` (dotted keys, head first). */
  | { readonly kind: "write"; readonly path: readonly string[]; readonly support: ReasoningEffortSent }
  /** Write nothing; `support` says why (or that `requestParams` sets the field). */
  | { readonly kind: "skip"; readonly support: ReasoningEffortSupport };

type WirePath = { readonly ok: true; readonly path: readonly string[] } | { readonly ok: false; readonly reason: "no-wire" | "reserved-path" };

function wirePathOf(profile: ModelCapabilityProfile | undefined): WirePath {
  const wire = profile?.reasoning.wire.value;
  if (wire === undefined || wire === "unknown" || wire.kind !== "field") return { ok: false, reason: "no-wire" };
  const path = wire.path.split(".");
  const head = path[0];
  if (head === undefined || path.some((key) => key.length === 0 || PROTOTYPE_KEYS.has(key)) || RESERVED_COMPAT_PAYLOAD_KEYS.has(head)) {
    return { ok: false, reason: "reserved-path" };
  }
  return { ok: true, path };
}

/**
 * What a compat request for a model with `profile` carries when it asks `requested`.
 * Order: a `requestParams` key at the wire's head replaces the field whatever was
 * asked (`off` included); then `off`; then an unknown, non-`field` or refused wire;
 * then unknown or empty levels; else the level `effectiveReasoningEffort` picks.
 */
export function compatReasoningEffortOnWire(
  profile: ModelCapabilityProfile | undefined,
  requested: ReasoningEffortLevel,
  requestParams?: Readonly<Record<string, unknown>>,
): CompatReasoningEffortOnWire {
  const wire = wirePathOf(profile);
  if (wire.ok && requestParams !== undefined && Object.hasOwn(requestParams, wire.path[0]!)) {
    return { kind: "skip", support: { kind: "overridden", key: wire.path[0]! } };
  }
  if (requested === "off") return { kind: "skip", support: { kind: "not-sent", reason: "off" } };
  if (!wire.ok || profile === undefined) return { kind: "skip", support: { kind: "not-sent", reason: wire.ok ? "no-wire" : wire.reason } };
  const level = effectiveReasoningEffort(profile, requested);
  if (level === undefined || level === "off") return { kind: "skip", support: { kind: "not-sent", reason: "no-levels" } };
  const { levels } = profile.reasoning;
  return { kind: "write", path: wire.path, support: sentReasoningEffort(requested, level, levels.value === "unknown" ? undefined : levels.value) };
}
