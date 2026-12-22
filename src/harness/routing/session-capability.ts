// ADR-0001 model profiles, flow P2: what a running session reads from the
// capability profile — the context window, the compaction point and the profile
// behind them — from one place, so the agent loop and `/status` show the same
// figures.
import { statSync } from "node:fs";
import { DEFAULT_COMPACT_AT } from "../provider/context-guard";
import type { ModelCapabilityProfile } from "./model-capability";
import { loadModelCapabilityProfile } from "./model-capability-resolve";
import { modelProfilesFilePath } from "./model-profile";
import { modelOwnDefaultEffort } from "./reasoning-effort-turn";
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";

export interface SessionCapabilityInput {
  readonly providerId: string;
  readonly modelId: string;
  /** What the host's live probe (or its own setting) says now; `undefined` while unknown. */
  readonly liveWindow?: number | undefined;
  /** Config dir holding `model-profiles.json`; default = the real one. */
  readonly dir?: string | undefined;
}

export interface SessionCapability {
  /** `undefined` when no layer knows it: nothing compacts on a guessed window. */
  readonly contextWindow: number | undefined;
  readonly compactAt: number;
  /** Absent when the stored profiles could not be loaded. */
  readonly profile: ModelCapabilityProfile | undefined;
}

// The window is asked for many times per round and from TUI rendering, and the
// store is large, so one answer is kept per owner until an input changes, the
// store file included: `keryx routing profile set` may write it mid-session.
const cache = new WeakMap<object, { readonly key: string; readonly value: SessionCapability }>();

/**
 * Modification time and size of `model-profiles.json`; `null` when it cannot be read,
 * missing included. A cache of a profile keys on it, so a mid-session write is read.
 */
export function modelProfilesStoreStamp(dir: string | undefined): readonly [number, number] | null {
  try {
    const stat = statSync(modelProfilesFilePath(dir), { throwIfNoEntry: false });
    return stat === undefined ? null : [stat.mtimeMs, stat.size];
  } catch {
    return null;
  }
}

export function resolveSessionCapability(
  owner: object,
  input: SessionCapabilityInput,
  load: typeof loadModelCapabilityProfile = loadModelCapabilityProfile,
): SessionCapability {
  const { providerId, modelId, liveWindow, dir } = input;
  const key = JSON.stringify([providerId, modelId, dir ?? null, liveWindow ?? null, modelProfilesStoreStamp(dir)]);
  const cached = cache.get(owner);
  if (cached?.key === key) return cached.value;

  let value: SessionCapability;
  try {
    const profile = load(providerId, modelId, {
      ...(dir !== undefined ? { dir } : {}),
      ...(liveWindow !== undefined ? { reported: { "context.window": liveWindow } } : {}),
    });
    const { window, compactAt } = profile.context;
    value = {
      contextWindow: window.value === "unknown" ? undefined : window.value,
      compactAt: compactAt.value === "unknown" ? DEFAULT_COMPACT_AT : compactAt.value,
      profile,
    };
  } catch {
    value = { contextWindow: liveWindow, compactAt: DEFAULT_COMPACT_AT, profile: undefined };
  }
  cache.set(owner, { key, value });
  return value;
}

/**
 * Flow 550 (review r4 architecture F-002): the one reader of a model's own `reasoning.defaultEffort` that a host keeps for the
 * life of its sessions. It reads the store at `dir` (the one the host's turns read) through {@link resolveSessionCapability}'s
 * stamp-keyed cache, with one owner per model, so a read costs a stat of `model-profiles.json` while the store is unchanged,
 * not a load of it. The native runtime and ACP each build one; `load` is a test seam.
 */
export function createModelDefaultEffortReader(
  options: { readonly dir?: string | undefined; readonly load?: typeof loadModelCapabilityProfile | undefined } = {},
): (providerId: string, modelId: string) => ReasoningEffortLevel | undefined {
  const profileOf = createModelProfileReader(options);
  return (providerId, modelId) => modelOwnDefaultEffort(profileOf(providerId, modelId));
}

/**
 * A model's capability profile through the same stamp-keyed cache, one owner per model: what a host reads for every
 * held session (ACP's `thought_level` option reads the model's levels) without loading `model-profiles.json` each time.
 * `undefined` when the stored profiles could not be loaded.
 */
export function createModelProfileReader(
  options: { readonly dir?: string | undefined; readonly load?: typeof loadModelCapabilityProfile | undefined } = {},
): (providerId: string, modelId: string) => ModelCapabilityProfile | undefined {
  const owners = new Map<string, object>();
  return (providerId, modelId) => {
    const key = JSON.stringify([providerId, modelId]);
    let owner = owners.get(key);
    if (owner === undefined) { owner = {}; owners.set(key, owner); }
    return resolveSessionCapability(owner, { providerId, modelId, dir: options.dir }, options.load).profile;
  };
}

type WindowLimits = { contextWindow?: number; contextSource?: unknown };

/**
 * A live `/status` limits snapshot showing `contextWindow` (absent when unknown) instead of
 * its own. `contextSource` stays only while it still describes the figure shown. A host with a
 * running agent loop passes the loop's window: the snapshot's probe is a separate request.
 */
export function withContextWindow<L extends WindowLimits>(limits: L, contextWindow: number | undefined): L {
  if (contextWindow === limits.contextWindow) return limits;
  const { contextWindow: _window, contextSource: _source, ...rest } = limits;
  return (contextWindow === undefined ? rest : { ...rest, contextWindow }) as L;
}

/** {@link withContextWindow} for a host with no agent loop: the window resolved from this snapshot's probe. */
export function withSessionContextWindow<L extends WindowLimits>(
  limits: L,
  input: Omit<SessionCapabilityInput, "liveWindow">,
): L {
  return withContextWindow(limits, resolveSessionCapability(limits, { ...input, liveWindow: limits.contextWindow }).contextWindow);
}
