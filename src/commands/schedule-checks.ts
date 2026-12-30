// The checks every surface that drafts a schedule makes against this machine: the CLI, the
// shell's `/schedule`, the agent's tools and Keryx Desktop. `draftSchedule` (core) takes them as
// injected functions, because the provider construction and the model profiles behind them are
// client code. Tests inject fakes to stay hermetic.

import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import { REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../lib/reasoning-effort";
import type { DraftContext } from "../trigger/schedules";
import { providerHasUsableCredential } from "./trigger-dispatch";

/** Flow 302: the same credential resolution `keryx trigger run` makes, so a draft agrees with what a run would do. */
export async function defaultCheckCredential(provider: string, model: string): ReturnType<NonNullable<DraftContext["checkCredential"]>> {
  return providerHasUsableCredential({ provider, model });
}

/** The effort levels a schedule may name for this model: `off`, then what its profile accepts. Empty when keryx knows none. */
export function scheduleEffortLevels(provider: string, model: string, configDir?: string): readonly ReasoningEffortLevel[] {
  try {
    const levels = loadModelCapabilityProfile(provider, model, configDir !== undefined ? { dir: configDir } : {}).reasoning.levels.value;
    if (levels === "unknown" || levels.length === 0) return [];
    return REASONING_EFFORT_LEVELS.filter((level) => level === "off" || levels.includes(level));
  } catch {
    return [];
  }
}

export const defaultCheckEffort: NonNullable<DraftContext["checkEffort"]> = (provider, model, effort) => {
  const levels = scheduleEffortLevels(provider, model);
  if (levels.includes(effort)) return undefined;
  return levels.length === 0
    ? `keryx knows no reasoning effort levels for ${provider}/${model}, so leave the effort out and the model uses its own default`
    : `${provider}/${model} does not accept "${effort}" (it accepts ${levels.join(", ")})`;
};
