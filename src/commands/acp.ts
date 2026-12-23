// `keryx acp` — Agent Client Protocol agent server over stdio (flow 285).
//
// Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout (`../acp/framing.ts`)
// and answers `initialize`, `session/new`, `session/prompt`, `session/cancel`,
// `session/list`, `session/load` and `session/set_config_option`
// (`../acp/server.ts`); every other agent
// method ACP defines is refused with `-32601` (`../acp/protocol.ts`'s
// `ACP_REFUSED_AGENT_METHODS`). Nothing but protocol frames may ever reach
// stdout — every diagnostic below goes to stderr, matching the transport's
// own MUST NOT ("a stray console.log corrupts the stream", `context.md` §0).

import { randomUUID } from "node:crypto";
import { callDiagnostics, type CallDiagnostics } from "../lib/call-diagnostics";
import { ACP_PROFILES, DEFAULT_ACP_PROFILE, isAcpProfile, isShellBehaviourProfile, type AcpProfile } from "../acp/profile";
import { MAX_HELD_SESSIONS, runAcpServer } from "../acp/server";
import { loadAcpFixture } from "../acp/fixture-provider";
import { acpModelChoice, acpModelValue, withProviderLabel, type AcpModelChoice, type AcpModelSource, type AcpTurnSettings } from "../acp/models";
import type { ReasoningEffortLevel } from "../lib/reasoning-effort";
import { providerAccountName } from "../lib/provider-accounts";
import { loadAssistantConfig } from "../assistant/config";
import { setAssistantChatModel } from "../assistant/config-write";
import { loadRoutingProviders } from "./routing-providers";
import { FakeProvider } from "../harness/provider/fake-provider";
import type { ProviderPort } from "../harness/provider/types";
import { envWithSavedApiKeys, loadShellConfig, saveShellConfig, shellConfigPath, updateShellConfig, withSavedBaseUrls } from "../lib/shell-config";
import { sessionSyncExitFlush, startSessionSyncSender } from "../session/sync/sender";
import { sessionSyncOutcomeObserver } from "../session/sync/status";
import { resolveAgentMaxOutputTokens, resolveReasoningEffortFields } from "./agent";
import { resolveModelsForPicker, resolveProviderModelParamsByName } from "./providers";
import { detectProviders, type DetectedProvider } from "./select";
import { GRANT_REFRESH_TIMEOUT_MS, realMakeProvider, resolveTuiStartup } from "./shell";
import packageJson from "../../package.json" with { type: "json" };
import { SERVICE_OWNS_CHAT, serviceOwnsChat, serviceParentPids } from "../assistant/service-state";
import { ASSISTANT_ENV_FLAG } from "../acp/assistant-leg";

export interface ParsedAcpArgs {
  /** `undefined` = no flag: resolved the way `keryx shell` resolves it (see `resolveAcpProvider`). */
  provider?: string;
  model?: string;
  baseUrl?: string;
  /** Test-only: a deterministic scripted provider (`../acp/fixture-provider.ts`), never used in production. */
  fixture?: string;
  dataDir?: string;
  /**
   * `--profile <editor|shell|assistant>` exactly as given (validated by `resolveAcpProfile`).
   * `""` when the flag had no value.
   */
  profile?: string;
}

/** The profile `--profile` selects, or the usage error to exit 2 with. */
export function resolveAcpProfile(parsed: ParsedAcpArgs): { ok: true; profile: AcpProfile } | { ok: false; message: string } {
  if (parsed.profile === undefined) return { ok: true, profile: DEFAULT_ACP_PROFILE };
  if (isAcpProfile(parsed.profile)) return { ok: true, profile: parsed.profile };
  const given = parsed.profile.length === 0 ? "--profile needs a value" : `unknown --profile "${parsed.profile}"`;
  return { ok: false, message: `keryx acp: ${given}; choose one of: ${ACP_PROFILES.join(", ")}` };
}

export function parseAcpArgs(args: readonly string[]): ParsedAcpArgs {
  const parsed: ParsedAcpArgs = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const value = args[i + 1];
    if (arg === "--provider") {
      if (value !== undefined) parsed.provider = value;
      i += 1;
    } else if (arg === "--model") {
      if (value !== undefined) parsed.model = value;
      i += 1;
    } else if (arg === "--base-url") {
      if (value !== undefined) parsed.baseUrl = value;
      i += 1;
    } else if (arg === "--fixture") {
      if (value !== undefined) parsed.fixture = value;
      i += 1;
    } else if (arg === "--data-dir") {
      if (value !== undefined) parsed.dataDir = value;
      i += 1;
    } else if (arg === "--profile") {
      parsed.profile = value !== undefined && !value.startsWith("--") ? value : "";
      if (value !== undefined && !value.startsWith("--")) i += 1;
    } else if (arg !== undefined && arg.startsWith("--profile=")) {
      parsed.profile = arg.slice("--profile=".length);
    }
  }
  return parsed;
}

/**
 * What `keryx acp` will run turns against — or why it will run none.
 *
 * `unconfigured` is a first-class outcome, not an exception: the server still
 * starts and still answers `initialize` (a client that cannot even initialise
 * shows the operator nothing), and refuses `session/new`/`session/load` with
 * `message`, which names what to configure and how (flow 287, AC2).
 */
export type AcpProviderResolution =
  | {
      readonly kind: "ready";
      readonly provider: ProviderPort;
      readonly providerId: string;
      readonly modelId: string;
      /** Where the pair came from — for the stderr line and for tests. */
      readonly source: "flags" | "shell-config" | "assistant-config" | "fixture";
      /**
       * The per-turn settings `keryx shell` applies to this provider, resolved
       * by the shell's own resolvers (see `resolveAcpTurnSettings`).
       */
      readonly turnSettings: AcpTurnSettings;
      /** The models a session may switch to, and how one is built (flow 288). */
      readonly models?: AcpModelSource;
    }
  | { readonly kind: "unconfigured"; readonly message: string };

/** The provider and model the operator chose for the assistant chat (both set, or none). */
export interface AssistantChatSelection {
  readonly provider: string;
  readonly model: string;
}

/**
 * The assistant chat's own selection from `chat.provider` / `chat.model`, or `undefined` when either is unset or the
 * config cannot be used (then the chat starts on the shell's current default, and nothing is written back).
 */
export function readAssistantChatSelection(assistantDir?: string, warn?: (line: string) => void): AssistantChatSelection | undefined {
  const loaded = loadAssistantConfig(assistantDir);
  if (!loaded.ok) {
    warn?.(`the assistant config cannot be used (${loaded.reason}); the chat starts on keryx shell's current selection`);
    return undefined;
  }
  const { provider, model } = loaded.config.chat;
  return provider !== null && model !== null ? { provider, model } : undefined;
}

/**
 * The endpoint keryx shell saved for `provider`: its per-provider `baseUrls` entry, else the saved `baseUrl` when the
 * shell's saved provider is the same one. The rule `makeDeskReviewProvider` (./review-desk-provider.ts) applies; the
 * assistant chat's own selection keeps no endpoint of its own, so it is resolved by this rule (review r2 F-037).
 */
export function savedEndpointFor(provider: string, configDir?: string): string | undefined {
  const saved = loadShellConfig(configDir);
  const endpoint = saved.baseUrls?.[provider] ?? (saved.provider === provider ? saved.baseUrl : undefined);
  return typeof endpoint === "string" && endpoint.length > 0 ? endpoint : undefined;
}

/**
 * The assistant chat's selection as the model choice a new chat session starts on, with the endpoint keryx shell saved
 * for its provider (`savedEndpointFor`). Read again for every new session (review r2 F-006), so a save in Settings →
 * Assistant or with `keryx assistant config set-chat-model` applies to the next New chat without a restart (`config set`
 * refuses a lone `chat.provider` or `chat.model`). Undefined when either key is unset or the config cannot be used.
 */
export function readAssistantChatChoice(dirs: { assistantDir?: string; configDir?: string } = {}): AcpModelChoice | undefined {
  const selection = readAssistantChatSelection(dirs.assistantDir);
  return selection === undefined ? undefined : acpModelChoice(selection.provider, selection.model, savedEndpointFor(selection.provider, dirs.configDir));
}

/**
 * A model picked in the assistant chat is the chat's own choice: saved to `chat.provider` / `chat.model` of the assistant
 * config, never to keryx shell's saved provider/model (review r1 F-064). Throws with the reason when it cannot be saved.
 *
 * The save takes `config.json.lock` with a blocking wait on the ACP server's thread. That wait is bounded by another
 * writer's critical section (a few file operations): a writer that died holding the lock is recognised by its pid and
 * its lock broken at once (config-write.ts `CONFIG_LOCK_OPTIONS`). Only a lock that names no pid (left by an older
 * keryx), or a holder stopped mid-write, can still hold the switch for the whole 5 s timeout (flow 542 review,
 * highload F-001 of slice 13).
 */
export function rememberAssistantChatModel(choice: AcpModelChoice, assistantDir?: string): void {
  const saved = setAssistantChatModel({ provider: choice.providerId, model: choice.modelId }, assistantDir);
  if (!saved.ok) throw new Error(saved.reason);
}

/** The saver an ACP server of `profile` hands to `rememberModel`: the assistant keeps its own, every other profile the shell's. */
export function rememberModelFor(profile: AcpProfile, dirs: { shellConfigDir?: string; assistantDir?: string } = {}): (choice: AcpModelChoice) => void {
  return profile === "assistant" ? (choice) => rememberAssistantChatModel(choice, dirs.assistantDir) : (choice) => rememberAcpModel(choice, dirs.shellConfigDir);
}

/**
 * The saver an ACP server of `profile` hands to `rememberReasoningEffort`: a level set with `/reasoning <level>` or the
 * `thought_level` option is keryx shell's saved `reasoningEffort`, as the terminal's `/reasoning` saves it, and the answer
 * is what a new session resolves below its own level now (env > saved > off). The assistant chat keeps its level to the
 * session: its model is its own (`chat.*`), and a level picked for it is no default for the shell's sessions.
 */
export function rememberReasoningEffortFor(
  profile: AcpProfile,
  dirs: { shellConfigDir?: string } = {},
): ((level: ReasoningEffortLevel) => Pick<AcpTurnSettings, "reasoningEffort" | "reasoningEffortSource">) | undefined {
  if (profile === "assistant") return undefined;
  return (level) => {
    saveShellConfig({ reasoningEffort: level }, dirs.shellConfigDir);
    return resolveReasoningEffortFields({ globalEffort: level });
  };
}

export interface ResolveAcpProviderDeps {
  /** `auth.json`'s directory; the per-user config directory otherwise. The test seam. */
  readonly configDir?: string | undefined;
  /**
   * The assistant chat's own provider and model (`chat.provider` / `chat.model` of the assistant config, review r1
   * F-064). Used only when neither flag was given; the shell's saved selection otherwise.
   */
  readonly assistantChat?: AssistantChatSelection | undefined;
  /** Provider construction; `keryx shell`'s own factory (`realMakeProvider`) otherwise. */
  readonly makeProvider?: (name: string, model: string, baseUrl?: string) => ProviderPort;
  /**
   * Refreshes saved OAuth grants BEFORE the selection is resolved; returns
   * warnings. `provider` is the flag's provider, or `undefined` for "every
   * grant a session refreshes" — exactly the list `keryx shell` passes.
   */
  readonly refreshGrants?: (provider: string | undefined, configDir: string | undefined) => Promise<readonly string[]>;
  /** Where refresh warnings go. stderr in the CLI. */
  readonly warn?: (line: string) => void;
  /** Fixture loading, for `--fixture` only. */
  readonly loadFixture?: (path: string) => ProviderPort;
}

/**
 * Resolve the provider and model for `keryx acp` (flow 287, AC1/AC2).
 *
 * THE SAME PATH `keryx shell` TAKES, CALLED — NOT COPIED. `resolveTuiStartup`
 * (`./shell.ts`) is what the default (TUI) shell surface resolves its first
 * selection with: `--provider` + `--model` when both are given, otherwise the
 * provider/model `keryx shell` persisted in `auth.json` the last time the
 * operator picked one, with saved API keys loaded into the environment the same
 * way. The provider is then built by the shell's own factory
 * (`realMakeProvider`), which is what hands a saved OAuth grant to the
 * provider as its credential — so a login done in the shell works here too.
 *
 * The one step of the shell's path this does NOT take is its last one: with no
 * flags and no saved selection the shell DETECTS providers and asks the
 * operator to pick. There is no one to ask over this wire — an ACP client is
 * mid-`initialize` and has no picker — so `detect` answers nothing and "no
 * selection" becomes `unconfigured` with the remedy spelled out, instead of a
 * guess.
 *
 * NEVER A FAKE (AC1/AC2). `makeProvider` fails closed to the offline
 * `FakeProvider` for a name it does not know or a provider with no credential;
 * that object answers nothing and is exactly what the first live client hit.
 * Such a result is discarded here and reported as `unconfigured` — no turn is
 * ever run against it. `--provider fake` is refused the same way: the scripted
 * provider is reachable only through the explicit, test-only `--fixture`.
 */
export async function resolveAcpProvider(
  parsed: ParsedAcpArgs,
  deps: ResolveAcpProviderDeps = {},
): Promise<AcpProviderResolution> {
  if (parsed.fixture !== undefined) {
    const providerId = parsed.provider ?? "fixture";
    if (deps.loadFixture !== undefined) {
      return {
        kind: "ready",
        provider: deps.loadFixture(parsed.fixture),
        providerId,
        modelId: parsed.model ?? "fixture-model",
        source: "fixture",
        turnSettings: {},
      };
    }
    const fixture = loadAcpFixture(parsed.fixture);
    const modelId = parsed.model ?? fixture.models[0] ?? "fixture-model";
    return {
      kind: "ready",
      provider: fixture.providerFor(modelId),
      providerId,
      modelId,
      source: "fixture",
      turnSettings: {},
      // The fixture's own model list, switched through the same server path a
      // real provider is — only the provider construction is scripted.
      models: {
        choices: async () => fixture.models.map((model) => acpModelChoice(providerId, model)),
        bind: async (choice) => ({
          provider: fixture.providerFor(choice.modelId),
          providerId: choice.providerId,
          modelId: choice.modelId,
          turnSettings: {},
        }),
      },
    };
  }

  const configFile = shellConfigPath(deps.configDir);
  const remedy =
    "run `keryx shell` once in a terminal and pick a provider and model (the choice is saved to " +
    `${configFile} and reused here), or add \`--provider <name> --model <model>\` to the args your ACP client ` +
    "launches `keryx acp` with";

  // Half a pair is a selection that never existed (same rule as
  // `resolveCallerSession`). The shell would silently fall back to its saved
  // selection and ignore the flag; here the operator typed the flag into their
  // editor's agent settings, so saying so beats quietly running something else.
  if ((parsed.provider === undefined) !== (parsed.model === undefined)) {
    const given = parsed.provider !== undefined ? "--provider" : "--model";
    const missing = parsed.provider !== undefined ? "--model" : "--provider";
    return {
      kind: "unconfigured",
      message: `keryx acp: ${given} was given without ${missing}; pass both, or neither to use keryx shell's saved selection`,
    };
  }

  // REFRESH FIRST, the shell's order (`shellCommand` refreshes before any
  // surface resolves its selection). `resolveTuiStartup` below runs
  // `applySavedApiKeys`, which copies a saved grok/copilot access token into
  // `process.env` (`XAI_API_KEY`/`GITHUB_COPILOT_TOKEN`); a refresh AFTER it
  // writes the new token only to `auth.json`, the provider factory then sees a
  // non-empty env key and uses the stale token, and the first turn fails.
  const refresh = deps.refreshGrants;
  if (refresh !== undefined) {
    for (const warning of await refresh(parsed.provider, deps.configDir)) {
      deps.warn?.(warning);
    }
  }

  const chat = parsed.provider === undefined && parsed.model === undefined ? deps.assistantChat : undefined;
  const startup = await resolveTuiStartup({
    providerArg: chat?.provider ?? parsed.provider,
    modelArg: chat?.model ?? parsed.model,
    // The assistant chat's selection runs on the endpoint keryx shell saved for its provider; `--base-url` still wins.
    baseUrl: parsed.baseUrl ?? (chat !== undefined ? savedEndpointFor(chat.provider, deps.configDir) : undefined),
    // No picker over this wire — see the doc comment above.
    detect: async () => [],
    configDir: deps.configDir,
  });
  const initial = startup.initial;
  if (initial === undefined) {
    return {
      kind: "unconfigured",
      message: `keryx acp: no provider is configured — ${remedy}`,
    };
  }
  const source = chat !== undefined ? "assistant-config" : parsed.provider !== undefined ? "flags" : "shell-config";
  const sourceLabel =
    source === "flags" ? "from --provider/--model" : source === "assistant-config" ? "chosen for the assistant chat (chat.provider/chat.model)" : `saved by keryx shell in ${configFile}`;

  if (initial.provider === "fake") {
    return {
      kind: "unconfigured",
      message:
        `keryx acp: provider "fake" (${sourceLabel}) is an offline test double and is never used to answer an ` +
        `editor; ${remedy}`,
    };
  }

  const make = deps.makeProvider ?? realMakeProvider(() => {});
  const provider = make(initial.provider, initial.model, initial.baseUrl);
  if (provider instanceof FakeProvider) {
    return {
      kind: "unconfigured",
      message:
        `keryx acp: provider "${initial.provider}" (model "${initial.model}", ${sourceLabel}) has no usable ` +
        "credential or is not a provider keryx knows — export its API key, or save one with `/connect` or " +
        `\`keryx auth login ${initial.provider}\`; otherwise ${remedy}`,
    };
  }
  return {
    kind: "ready",
    provider,
    providerId: initial.provider,
    modelId: initial.model,
    source,
    turnSettings: resolveAcpTurnSettings(initial.provider, deps.configDir),
    models: shellModelSource(
      { providerId: initial.provider, modelId: initial.model, ...(initial.baseUrl !== undefined ? { baseUrl: initial.baseUrl } : {}) },
      {
        ...deps,
        makeProvider: make,
        ...(parsed.baseUrl !== undefined ? { probeBaseUrl: parsed.baseUrl } : {}),
      },
    ),
  };
}

export interface ShellModelSourceDeps extends ResolveAcpProviderDeps {
  /** `keryx shell`'s picker detection (`detectProviders` over the env with saved keys) otherwise. */
  readonly detect?: () => Promise<readonly DetectedProvider[]>;
  /** `keryx shell`'s picker model listing (`resolveModelsForPicker`) otherwise. */
  readonly modelsFor?: (provider: DetectedProvider) => Promise<readonly string[]>;
  /**
   * The `--base-url` FLAG, and only the flag: the shell's picker probes Ollama
   * at exactly that (`realSelectProviderModel`, `redetect`). Never the saved
   * launch provider's endpoint — that is a gateway's URL, not an Ollama.
   */
  readonly probeBaseUrl?: string;
}

/**
 * How long one network call behind the choice list may take — the Ollama
 * probe and each provider's live model list. The WHOLE list is bounded again
 * by the server (`AcpServerOptions.modelListTimeoutMs`), so a session is never
 * held by it for longer than that.
 */
const MODEL_LIST_TIMEOUT_MS = 5_000;

/**
 * The models an ACP session may switch to, and how one is built (flow 288,
 * AC5/AC6) — `keryx shell`'s own sources, called rather than copied.
 *
 * CHOICES are the shell picker's: `detectProviders` over the environment with
 * the saved API keys merged in (what `realSelectProviderModel` detects with),
 * then each provider's `resolveModelsForPicker` list (what the picker shows
 * after a provider is chosen). Narrowed to what this machine can actually RUN:
 * `fake` is never offered, and a provider whose factory would fall back to
 * the offline `FakeProvider` (no credential) is dropped — the picker lists
 * such a provider so the operator can enter a key; an editor has nowhere to
 * enter one. The launch provider is always included with its launch model.
 *
 * BIND is the shell's provider path as `resolveAcpProvider` takes it: grants
 * refreshed FIRST (for the chosen provider), then `realMakeProvider`, a
 * `FakeProvider` refused, and the per-turn settings resolved for the NEW
 * provider (`resolveAcpTurnSettings`) — a switch from one provider to another
 * must not keep the old one's temperature or token budget. Nothing is saved:
 * `keryx shell`'s selection in `auth.json` is left as it was.
 */
export function shellModelSource(
  launch: { readonly providerId: string; readonly modelId: string; readonly baseUrl?: string },
  deps: ShellModelSourceDeps = {},
): AcpModelSource {
  const make = deps.makeProvider ?? realMakeProvider(() => {});
  const detect =
    deps.detect ??
    (() =>
      detectProviders({
        // `detectProviders`' Ollama probe has no timeout of its own.
        fetch: ((input: string | URL | Request, init?: RequestInit) =>
          globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS) })) as typeof fetch,
        env: envWithSavedApiKeys(process.env, deps.configDir),
        platform: process.platform,
        // The accounts (flow 542) are those of this config directory.
        ...(deps.configDir !== undefined ? { configDir: deps.configDir } : {}),
        ...(deps.probeBaseUrl !== undefined ? { baseUrl: deps.probeBaseUrl } : {}),
      }));
  // `free` collects the wire values the listing itself marks free: the same response, no second request.
  const modelsFor: (provider: DetectedProvider, free: Set<string>) => Promise<readonly string[]> =
    deps.modelsFor ??
    (async (provider, free) => {
      const result = await resolveModelsForPicker(globalThis.fetch, provider, envWithSavedApiKeys(process.env, deps.configDir), {
        timeoutMs: MODEL_LIST_TIMEOUT_MS,
        ...(deps.configDir !== undefined ? { configDir: deps.configDir } : {}),
      });
      for (const id of result.free ?? []) free.add(acpModelValue(provider.name, id));
      return result.models;
    });
  // An account's choices show its name as their provider; the value stays `<accountId>/<model>`.
  const labelled = (choice: AcpModelChoice): AcpModelChoice => withProviderLabel(choice, providerAccountName(choice.providerId, deps.configDir));
  const runnable = (provider: DetectedProvider): boolean => {
    if (provider.name === "fake") return false;
    if (provider.name === launch.providerId) return true;
    const probeModel = provider.models[0] ?? launch.modelId;
    return !(make(provider.name, probeModel, provider.baseUrl) instanceof FakeProvider);
  };
  return {
    choices: async () => {
      // The endpoints the shell saved per provider, overlaid by the shell's own rule.
      const detected = withSavedBaseUrls(await detect(), loadShellConfig(deps.configDir));
      const launchEntry: DetectedProvider = detected.find((entry) => entry.name === launch.providerId) ?? {
        name: launch.providerId,
        models: [launch.modelId],
      };
      const providers = [launchEntry, ...detected.filter((entry) => entry.name !== launch.providerId && runnable(entry))];
      const free = new Set<string>();
      const listed = await Promise.all(
        providers.map(async (entry) => {
          let models: readonly string[];
          try {
            models = await modelsFor(entry, free);
          } catch {
            models = entry.models;
          }
          const baseUrl = entry.name === launch.providerId ? launch.baseUrl : entry.baseUrl;
          return models.map((model) => labelled(acpModelChoice(entry.name, model, baseUrl)));
        }),
      );
      const seen = new Set<string>();
      const choices: AcpModelChoice[] = [labelled(acpModelChoice(launch.providerId, launch.modelId, launch.baseUrl))];
      seen.add(choices[0]?.value ?? "");
      for (const choice of listed.flat()) {
        if (!seen.has(choice.value)) {
          seen.add(choice.value);
          choices.push(choice);
        }
      }
      return choices.map((choice) => (free.has(choice.value) ? { ...choice, free: true } : choice));
    },
    bind: async (choice) => {
      const refresh = deps.refreshGrants;
      if (refresh !== undefined) {
        for (const warning of await refresh(choice.providerId, deps.configDir)) {
          deps.warn?.(warning);
        }
      }
      const provider = make(choice.providerId, choice.modelId, choice.baseUrl);
      if (provider instanceof FakeProvider) {
        return (
          `provider "${choice.providerId}" has no usable credential — export its API key, or save one with ` +
          `\`/connect\` or \`keryx auth login ${choice.providerId}\``
        );
      }
      return {
        provider,
        providerId: choice.providerId,
        modelId: choice.modelId,
        turnSettings: resolveAcpTurnSettings(choice.providerId, deps.configDir),
      };
    },
  };
}

/**
 * The per-turn settings `keryx shell` applies at launch for `provider`, by the
 * same three resolvers its `makeAgentDeps` calls: per-provider
 * `temperature`/`maxOutputTokens`/`timeoutMs` (`resolveProviderModelParamsByName`),
 * the output-token budget (`resolveAgentMaxOutputTokens`: env > provider >
 * saved global > default) and the reasoning effort (`resolveReasoningEffort`:
 * env > saved global > off). A session's own `/reasoning` level is the server's
 * (`reasoningOverrides`); the level it saves reaches sessions opened later through
 * `rememberReasoningEffortFor`.
 */
export function resolveAcpTurnSettings(provider: string, configDir?: string): AcpTurnSettings {
  const saved = loadShellConfig(configDir);
  const modelParams = resolveProviderModelParamsByName(provider, saved, configDir);
  return {
    ...(Object.keys(modelParams).length > 0 ? { modelParams } : {}),
    maxOutputTokens: resolveAgentMaxOutputTokens({
      providerMaxOutputTokens: modelParams.maxOutputTokens,
      globalMaxOutputTokens: saved.maxOutputTokens,
    }),
    ...resolveReasoningEffortFields({ globalEffort: saved.reasoningEffort }),
  };
}

/**
 * The CLI's grant refresh: `keryx shell`'s own `refreshSavedGrants`, bounded
 * by the shell's own timeout, for the flag's provider or — with no flag — the
 * shell's default list. `fetchImpl` is the test seam for the token endpoint.
 */
export function shellGrantRefresh(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => globalThis.fetch(input, init),
  now?: () => number,
): NonNullable<ResolveAcpProviderDeps["refreshGrants"]> {
  return async (provider, configDir) => {
    const { refreshSavedGrants } = await import("../lib/oauth/login");
    return refreshSavedGrants(
      { fetch: fetchImpl, signal: AbortSignal.timeout(GRANT_REFRESH_TIMEOUT_MS), ...(now !== undefined ? { now } : {}) },
      configDir,
      ...(provider === undefined ? [] : [[provider]]),
    );
  };
}

/**
 * Save an explicitly chosen model as `keryx shell`'s saved provider/model (the
 * keys its `/model` writes), so the terminal and the desktop start new sessions
 * on the same one. A choice without a base URL clears a stale saved one.
 */
export function rememberAcpModel(choice: AcpModelChoice, configDir?: string): void {
  updateShellConfig(({ baseUrl: _dropped, ...rest }) => ({
    ...rest,
    provider: choice.providerId,
    model: choice.modelId,
    ...(choice.baseUrl !== undefined ? { baseUrl: choice.baseUrl } : {}),
  }), configDir);
}

/**
 * Runs the agent server with the session sync sender of this process beside it (hub-session-sync 5.2): one sender,
 * on the data directory the sessions are stored under. Every upload outcome and every change of a session's outbox
 * record goes to the status feed the server sends `_keryx/session_sync` updates from. When the server settled, having
 * finalized its sessions, the sender gets one bounded flush and is stopped; the flush never rejects.
 *
 * Only the shell-behaviour profiles (`shell`, `assistant`) get a sender: theirs are the turns that are recorded. An `editor` profile server records
 * nothing, so it sends nothing and its exit does not wait on the network. The process knows no checkout at start;
 * each recorded turn names its own.
 */
export async function serveWithSessionSync(
  run: { profile: AcpProfile; dataDir: string | undefined },
  serve: () => Promise<void>,
  start: typeof startSessionSyncSender = startSessionSyncSender,
): Promise<void> {
  if (!isShellBehaviourProfile(run.profile)) {
    await serve();
    return;
  }
  const note = sessionSyncOutcomeObserver(run.dataDir);
  const sessionSync = start({
    ...(run.dataDir !== undefined ? { dataDir: run.dataDir } : {}),
    onOutcome: note,
    onRecorded: note,
  });
  try {
    await serve();
  } finally {
    await sessionSyncExitFlush(() => sessionSync)();
    sessionSync.stop();
  }
}

/** The server options that depend on the profile: where a model switch is saved, where a new chat session's model is read, and the routing catalogue. */
export interface AcpProfileServeOptions {
  readonly rememberModel: (choice: AcpModelChoice) => void;
  readonly rememberReasoningEffort?: (level: ReasoningEffortLevel) => Pick<AcpTurnSettings, "reasoningEffort" | "reasoningEffortSource">;
  readonly newSessionModel?: () => AcpModelChoice | undefined;
  readonly routingProviders?: (force: boolean) => ReturnType<typeof loadRoutingProviders>;
}

/**
 * The profile-dependent options `acpCommand` hands the server, built in one place so a test can pin each profile's
 * wiring (review r2 F-038, r1 F-097). An explicit model switch is keryx shell's saved selection too (the keys its
 * /model saves); in the assistant chat it is the chat's own (chat.provider/chat.model), never the shell's, and the
 * chat reads that selection again for every new session (review r2 F-006). The routing catalogue goes to the
 * shell-behaviour profiles with a real provider; the editor profile and a fixture run get none.
 */
export function acpProfileServeOptions(
  profile: AcpProfile,
  resolution: Pick<Extract<AcpProviderResolution, { kind: "ready" }>, "source">,
  parsed: Pick<ParsedAcpArgs, "baseUrl">,
  dirs: { shellConfigDir?: string; assistantDir?: string; configDir?: string } = {},
): AcpProfileServeOptions {
  const rememberReasoningEffort = rememberReasoningEffortFor(profile, dirs);
  return {
    rememberModel: rememberModelFor(profile, dirs),
    ...(rememberReasoningEffort !== undefined ? { rememberReasoningEffort } : {}),
    ...(profile === "assistant" ? { newSessionModel: () => readAssistantChatChoice({ ...(dirs.assistantDir !== undefined ? { assistantDir: dirs.assistantDir } : {}), ...(dirs.configDir !== undefined ? { configDir: dirs.configDir } : {}) }) } : {}),
    ...(isShellBehaviourProfile(profile) && resolution.source !== "fixture"
      ? { routingProviders: (force: boolean) => loadRoutingProviders(force, { baseUrl: parsed.baseUrl }) }
      : {}),
  };
}

/**
 * The continuous diagnostics journal for a Keryx Desktop (ACP) process, as `keryx shell` keeps one: every
 * session this process serves runs its turns through `runAgentTurn`, whose turn trace, lease events and
 * `turn.stall` reports reach the journal only while a watcher runs. One journal per process; turn ids keep
 * its sessions apart. Its path goes to stderr, never stdout, which carries the protocol. Returns the stop.
 */
export function startAcpDiagnostics(
  logError: (line: string) => void,
  options: { diagnostics?: Pick<CallDiagnostics, "start" | "journalError" | "journalPath">; configDir?: string; sessionId?: string } = {},
): () => void {
  const diagnostics = options.diagnostics ?? callDiagnostics;
  const stop = diagnostics.start({
    sessionId: options.sessionId ?? `acp-${randomUUID()}`,
    continuous: true,
    ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
  });
  const journal = diagnostics.journalPath();
  if (diagnostics.journalError() === undefined && journal !== undefined) {
    logError(`keryx: continuous diagnostics -> ${journal}`);
  }
  return stop;
}

export async function acpCommand(args: string[]): Promise<void> {
  if (args[0] === "help" || args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  const parsed = parseAcpArgs(args);
  const logError = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  // A usage error, before anything else starts: an unknown profile is not
  // something to answer `initialize` with and then quietly ignore.
  const selectedProfile = resolveAcpProfile(parsed);
  if (!selectedProfile.ok) {
    logError(selectedProfile.message);
    process.exit(2);
  }
  const profile = selectedProfile.profile;
  // Assistant service (ADR-0002): while a live service owns the assistant chat, only its own child serves it. A chat
  // anyone else spawned (Keryx Desktop) answers `initialize`, refuses every session with the reason, and reads no
  // Telegram message (the relay is off in this process). With no service running nothing changes.
  const serviceOwned = profile === "assistant" && serviceOwnsChat(undefined, serviceParentPids(process.env, process.ppid));
  const resolution: AcpProviderResolution = serviceOwned ? { kind: "unconfigured", message: SERVICE_OWNS_CHAT } : await resolveAcpProvider(parsed, {
    // The same bounded refresh `keryx shell` runs before any surface builds a
    // provider from a stored grant (K-013).
    refreshGrants: shellGrantRefresh(),
    warn: (line) => logError(`keryx: ${line}`),
    ...(profile === "assistant" ? { assistantChat: readAssistantChatSelection(undefined, (line) => logError(`keryx: ${line}`)) } : {}),
  });
  if (resolution.kind === "unconfigured") {
    // AC2: said ONCE, at startup, on stderr — and again, on the wire, to every
    // session/new or session/load the client sends.
    logError(resolution.message);
  }

  // SIGTERM/SIGINT (flow 287): an editor stops its agent by signalling it more
  // often than by closing stdin. The default action would kill keryx at once
  // and leave every client MCP server it started running. Instead the server
  // is told to shut down — which stops those servers and waits for them — and
  // the process then exits with the conventional 128+signal status. A second
  // signal while that runs exits immediately.
  //
  // SIGKILL cannot be handled, and a process-group sweep is not cheap here: the
  // SDK spawns each server in keryx's own process group (not detached), so a
  // client that kills the GROUP takes them down too, and one that kills only
  // keryx's pid closes their stdin — a conforming stdio MCP server exits on
  // EOF. A server that ignores EOF outlives a SIGKILL; that limit is documented.
  const shutdown = new AbortController();
  let signalled: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (signalled !== undefined) {
      process.exit(signal === "SIGINT" ? 130 : 143);
    }
    signalled = signal;
    shutdown.abort();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  const stopDiagnostics = startAcpDiagnostics(logError);
  try {
    await serveWithSessionSync({ profile, dataDir: parsed.dataDir }, () => runAcpServer({
      shutdown: shutdown.signal,
      input: process.stdin,
      write: (chunk) => {
        process.stdout.write(chunk);
      },
      logError,
      ...(resolution.kind === "ready"
        ? {
            provider: resolution.provider,
            providerId: resolution.providerId,
            modelId: resolution.modelId,
            turnSettings: resolution.turnSettings,
            ...(resolution.models !== undefined ? { models: resolution.models } : {}),
            ...acpProfileServeOptions(profile, resolution, parsed),
          }
        : { providerUnavailable: resolution.message, providerId: "", modelId: "" }),
      agentInfo: { name: "keryx", version: packageJson.version },
      profile,
      ...(serviceOwned ? { assistant: { env: { ...process.env, [ASSISTANT_ENV_FLAG]: "0" } } } : {}),
      ...(profile === "shell" && process.env.KERYX_DESKTOP_TELEGRAM_PREVIEW === "1" ? { telegramSessionEnabled: true } : {}),
      // The shell profile's `spawn_subagent` builds a child's provider the way `keryx shell` does.
      makeProvider: realMakeProvider(() => {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}),
      idSeq: () => randomUUID(),
    }));
  } finally {
    stopDiagnostics();
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
  }
  if (signalled !== undefined) {
    // stdin is still being read by nothing that will return; exit explicitly.
    process.exit(signalled === "SIGINT" ? 130 : 143);
  }
}

function printHelp(): void {
  console.log(`keryx acp

Speak the Agent Client Protocol (ACP) v1 over stdio: newline-delimited
JSON-RPC 2.0 on stdin, the same framing on stdout. Launch this as a
subprocess from an ACP client (an editor, e.g.) — it answers initialize,
session/new, session/prompt (streaming session/update notifications as a
turn runs rather than only at the end), session/cancel, session/list,
session/load and session/set_config_option; every other agent method ACP
defines is refused with -32601.

Provider and model: --provider and --model (both, or neither) pick the
backend. Without them keryx acp uses the provider and model keryx shell
last saved, with the shell's saved per-provider settings — run keryx shell
once and pick one. With nothing saved or no
credential for it, initialize still works and session/new is refused with
a message saying what to configure. That is where a session starts: its
model is a configOptions entry (category "model") listing what keryx can
run here, switched from the editor (session/set_config_option) or with
/model, from the next turn on. keryx shell's saved choice is not changed.

Tools: keryx's read-only project tools (graph, wiki, memory, flow status,
skills, repomap, test_related, health status, search_code) wherever keryx
shell would offer them, plus get_cwd, list_dir, read_file, shell_exec and
apply_patch. Web tools, keryx's own MCP servers, subagents and bus tools are
not offered. Commands advertised: /help, /model, /reasoning, /status.

MCP servers: stdio entries in session/new / session/load mcpServers are
started (sessions sending the same list share one set) and stopped when
the connection closes or keryx acp gets SIGTERM/SIGINT; their
tools are offered through search_tool/use_tool, and every use_tool call is
asked through session/request_permission. http/sse entries are not started
and are reported, as is a server that fails to start.

A gated tool call is asked through session/request_permission — only an
explicit allow runs it. Writes and shell execution always stay local; there
is no fs/write_text_file or terminal/* call in this release. Nothing but
protocol frames is ever written to stdout; every diagnostic goes to stderr.

Profiles (--profile, default editor): everything above is the editor
profile. --profile shell is what the keryx desktop app launches: keryx
shell's tool roster (web_fetch/web_search, keryx's own MCP servers merged
with the client's, background shell tasks, plan tools, spawn_subagent with
native children only, ask_user when the client advertises
clientCapabilities._meta.keryx.askUser) minus the bus, scheduling and
operator-confirm tools; permission modes ask, trust and auto
(session/set_mode, /mode, starting from the project's saved default);
and plan, usage_update and session_info_update session updates. Sessions
stay live: opening or loading one releases none, and turns and shell tasks
keep running in the others; past ${MAX_HELD_SESSIONS} held sessions the least recently used
idle one is released and the client gets _keryx/session_released. The client
tells keryx which held session it is showing with the notification
_keryx/session_shown, which counts as use. _keryx/session_flags archives or
pins a stored session, links it to a flow package, or binds it to a GitHub
pull request or issue (subject); _keryx/session_trash moves one to the system
trash.
--profile assistant is the keryx desktop app's assistant chat: the shell
profile, with every session bound to the assistant workspace (~/.keryx/assistant,
created owner-only when missing) whatever cwd the client sends, also when a
parent directory is a git repository. The chat has its own model: it starts on
chat.provider/chat.model of the assistant config when both are set (flags win),
on keryx shell's saved selection otherwise, and a model picked in the chat is
saved to those keys, never to keryx shell's. Those keys are read again for every
new chat session, so a change made while the chat runs applies to its next
session; the endpoint is the one keryx shell saved for that provider.
initialize reports the profile in _meta.keryx, and _keryx/info answers
the version, profile and extensions in either profile. An unknown profile
exits with status 2.

Usage:
  keryx acp [--profile editor|shell|assistant] [--provider <p> --model <m>] [--base-url <url>] [--data-dir <dir>]
`);
}
