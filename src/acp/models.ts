// Model selection over ACP (flow 288, AC5/AC6).
//
// ACP's mechanism is a session config option of category `model`
// ("Session Config Options", agentclientprotocol.com): returned on
// `session/new`/`session/load`, changed with `session/set_config_option`,
// pushed with `config_option_update`. There is no `session/set_model`.
//
// This file is the pure half — the choice list, the option shape, the lookup.
// WHERE the choices come from and HOW a provider is built for one is the CLI's
// business (`../commands/acp.ts`, `shellModelSource`), because both must be
// `keryx shell`'s own: the picker's detection and model listing, and the
// shell's provider factory with its grant refresh.

import type { ProviderPort } from "../harness/provider/types";
import type { AgentDeps } from "../commands/agent";
import { REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../lib/reasoning-effort";
import type { AcpSessionConfigOption } from "./protocol";

/** The subset of `AgentDeps` `keryx shell` resolves per provider (flow 287). */
export type AcpTurnSettings = Pick<AgentDeps, "modelParams" | "maxOutputTokens" | "reasoningEffort" | "reasoningEffortSource">;

/** One model a session can switch to. `value` is what goes on the wire. */
export interface AcpModelChoice {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly baseUrl?: string;
  /** The provider lists it at no cost; sent as `_meta.keryx.free` so a client can filter on it. */
  readonly free?: boolean;
}

/** What a turn runs against: the provider and the per-provider settings resolved for it. */
export interface AcpModelBinding {
  readonly provider: ProviderPort;
  readonly providerId: string;
  readonly modelId: string;
  readonly turnSettings: AcpTurnSettings;
}

export interface AcpModelSource {
  /** Every model this project can run, from the same source `keryx shell`'s picker uses. */
  readonly choices: () => Promise<readonly AcpModelChoice[]>;
  /**
   * Build the provider for `choice` through the shell's path. A string is the
   * reason it cannot run — shown to the operator, never replaced by a stand-in.
   * `signal` aborts when the `/model` command asking for it is cancelled; the
   * server applies nothing after that either way.
   */
  readonly bind: (choice: AcpModelChoice, signal?: AbortSignal) => Promise<AcpModelBinding | string>;
}

/** The config option id keryx uses for the model. */
export const ACP_MODEL_CONFIG_ID = "model";

/**
 * A choice's wire value: `<provider>/<model>`. Opaque to the client and never
 * parsed back — a value is looked up in the choice list, so a model id that
 * itself contains `/` (OpenRouter's `vendor/model`) is still exact.
 */
export function acpModelValue(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`;
}

export function acpModelChoice(providerId: string, modelId: string, baseUrl?: string): AcpModelChoice {
  return {
    value: acpModelValue(providerId, modelId),
    name: modelId,
    description: `${providerId}`,
    providerId,
    modelId,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
  };
}

/**
 * `choice` shown under `label` — an account's display name (flow 542) — instead
 * of its provider id. Only the `description` changes: the wire value and the
 * provider id stay `<accountId>/<model>` and `<accountId>`, so a client that
 * resolves the provider by the value's prefix (Keryx Desktop's `providerOf`)
 * keeps resolving the id and can show the description as the provider's name.
 * A label that is empty or the id itself leaves the choice as it was.
 */
export function withProviderLabel(choice: AcpModelChoice, label: string | undefined): AcpModelChoice {
  if (label === undefined || label.length === 0 || label === choice.providerId) return choice;
  return { ...choice, description: label };
}

/** The one `select` option of category `model`, with `currentValue` the model the session runs. */
export function acpModelConfigOption(
  choices: readonly AcpModelChoice[],
  current: AcpModelChoice,
): AcpSessionConfigOption {
  const listed = choices.some((choice) => choice.value === current.value) ? choices : [current, ...choices];
  return {
    id: ACP_MODEL_CONFIG_ID,
    name: "Model",
    description: "The model keryx runs this session's turns with. A change applies from the next turn.",
    category: "model",
    type: "select",
    currentValue: current.value,
    options: listed.map((choice) => ({
      value: choice.value,
      name: choice.name,
      ...(choice.description !== undefined ? { description: choice.description } : {}),
      ...(choice.free === true ? { _meta: { keryx: { free: true } } } : {}),
    })),
  };
}

/** The config option id keryx uses for the reasoning effort (category `thought_level`). */
export const ACP_THOUGHT_LEVEL_CONFIG_ID = "thought_level";

const THOUGHT_LEVEL_NAMES: Readonly<Record<ReasoningEffortLevel, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/**
 * The one `select` option of category `thought_level`: `off` first, then the levels the session's model accepts
 * (its capability profile's `reasoning.levels`) from lowest to highest. `currentValue` is `current`, the level the
 * next turn sends, which the caller has already clamped to those levels. `undefined` when the levels are unknown or
 * empty: keryx then has no effort control to offer for the model, and publishes no option.
 */
export function acpThoughtLevelConfigOption(
  levels: readonly ReasoningEffortLevel[] | "unknown",
  current: ReasoningEffortLevel,
): AcpSessionConfigOption | undefined {
  if (levels === "unknown" || levels.length === 0) return undefined;
  const offered = REASONING_EFFORT_LEVELS.filter((level) => level === "off" || levels.includes(level));
  return {
    id: ACP_THOUGHT_LEVEL_CONFIG_ID,
    name: "Reasoning",
    description: "How much the model thinks before it answers, as /reasoning sets it: from the next turn, and saved as the default for new sessions.",
    category: "thought_level",
    type: "select",
    currentValue: offered.includes(current) ? current : "off",
    options: offered.map((level) => ({ value: level, name: THOUGHT_LEVEL_NAMES[level] })),
  };
}

/**
 * Find the choice `requested` names: its exact wire value, or — for `/model`,
 * where a person types it — a bare model id that exactly one choice carries.
 */
export function findAcpModelChoice(
  choices: readonly AcpModelChoice[],
  requested: string,
  allowBareModelId: boolean,
): AcpModelChoice | undefined {
  const exact = choices.find((choice) => choice.value === requested);
  if (exact !== undefined || !allowBareModelId) {
    return exact;
  }
  const byModel = choices.filter((choice) => choice.modelId === requested);
  return byModel.length === 1 ? byModel[0] : undefined;
}

/**
 * Whether a recorded provider and model is one of this server's choices: the launch model, or a choice of the list
 * (`list` is awaited at most `timeoutMs` when no `listed` is at hand). With no list to ask, a list that fails, does
 * not arrive in time or names no model but the launch one, nothing is known and this throws: a caller that must not
 * guess keeps the recorded model.
 */
export async function isRecordedModelAChoice(
  recorded: { readonly provider: string; readonly model: string },
  from: {
    readonly launch: AcpModelChoice;
    readonly listed?: readonly AcpModelChoice[];
    readonly list?: () => Promise<readonly AcpModelChoice[]>;
    readonly timeoutMs: number;
  },
): Promise<boolean> {
  const value = acpModelValue(recorded.provider, recorded.model);
  if (value === from.launch.value) return true;
  // A list that holds nothing but the launch model says nothing about any other: that is "cannot tell" too.
  const judge = (choices: readonly AcpModelChoice[]): boolean => {
    if (!choices.some((choice) => choice.value !== from.launch.value)) throw new Error("the model list named no model but the launch one");
    return findAcpModelChoice(choices, value, false) !== undefined;
  };
  if (from.listed !== undefined) return judge(from.listed);
  if (from.list === undefined) throw new Error("this server has no model list to ask");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("the model list did not arrive in time")), from.timeoutMs);
  });
  try {
    return judge(await Promise.race([from.list(), timedOut]));
  } finally {
    clearTimeout(timer);
  }
}
